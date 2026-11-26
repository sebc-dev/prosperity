import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

// Valeurs CBOR (RFC 8949) que sait encoder ce fichier : entiers, octets, textes, cartes.
type Cbor = number | string | Uint8Array | ReadonlyMap<Cbor, Cbor>;

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_ATTESTED_CREDENTIAL = 0x40;
const COSE_KEY_TYPE_EC2 = 2;
const COSE_ALG_ES256 = -7;
const COSE_CURVE_P256 = 1;
const CBOR_UNSIGNED = 0;
const CBOR_NEGATIVE = 1;
const CBOR_BYTES = 2;
const CBOR_TEXT = 3;
const CBOR_MAP = 5;

/** En-tête CBOR : type majeur et longueur (jusqu'à 65 535, suffisant pour les données de test). */
function cborHead(major: number, length: number): Buffer {
  const lead = major << 5;
  if (length < 24) {
    return Buffer.from([lead | length]);
  }
  if (length < 256) {
    return Buffer.from([lead | 24, length]);
  }
  return Buffer.from([lead | 25, length >> 8, length & 0xff]);
}

function cbor(value: Cbor): Buffer {
  if (typeof value === 'number') {
    return value >= 0 ? cborHead(CBOR_UNSIGNED, value) : cborHead(CBOR_NEGATIVE, -1 - value);
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([cborHead(CBOR_TEXT, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) {
    return Buffer.concat([cborHead(CBOR_BYTES, value.length), value]);
  }
  const parts = [cborHead(CBOR_MAP, value.size)];
  for (const [key, entry] of value) {
    parts.push(cbor(key), cbor(entry));
  }
  return Buffer.concat(parts);
}

function sha256(data: Uint8Array | string): Buffer {
  return createHash('sha256').update(data).digest();
}

function counterBytes(counter: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(counter);
  return bytes;
}

export interface VirtualAuthenticatorOptions {
  /** RP ID attendu (hash dans les données d'authentificateur). */
  readonly rpId: string;
  /** Origine annoncée dans `clientDataJSON`. */
  readonly origin: string;
  /** `zero` : compteur toujours à 0, comme une passkey synchronisée. Défaut `increment`. */
  readonly counterMode?: 'increment' | 'zero';
}

/** Écarts à une assertion honnête, pour provoquer un refus. */
export interface AssertionOverrides {
  readonly userVerified?: boolean;
  readonly userPresent?: boolean;
  readonly origin?: string;
}

export interface VirtualAuthenticator {
  /** Identifiant de la passkey, en base64url. */
  readonly credentialId: string;
  /** Clé publique COSE, telle que stockée dans `prosperity.passkeys.public_key`. */
  readonly publicKey: Uint8Array<ArrayBuffer>;
  /** Compteur de la dernière assertion produite (0 avant la première). */
  readonly counter: number;
  /** Seul le défi des options est lu : un test peut passer le défi décodé d'une réponse HTTP. */
  register(
    options: Pick<PublicKeyCredentialCreationOptionsJSON, 'challenge'>,
  ): RegistrationResponseJSON;
  authenticate(
    options: PublicKeyCredentialRequestOptionsJSON,
    overrides?: AssertionOverrides,
  ): AuthenticationResponseJSON;
}

/** Matériel d'une passkey : clé privée, clé publique COSE, identifiant. */
interface Credential {
  readonly privateKey: KeyObject;
  readonly cose: Buffer;
  readonly credentialId: Buffer;
}

function generateCredential(): Credential {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  if (x === undefined || y === undefined) {
    throw new Error('clé publique ES256 sans coordonnées');
  }
  const cose = cbor(
    new Map<Cbor, Cbor>([
      [1, COSE_KEY_TYPE_EC2],
      [3, COSE_ALG_ES256],
      [-1, COSE_CURVE_P256],
      [-2, Buffer.from(x, 'base64url')],
      [-3, Buffer.from(y, 'base64url')],
    ]),
  );
  return { privateKey, cose, credentialId: randomBytes(32) };
}

function clientData(type: string, challenge: string, origin: string): Buffer {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

/** Enrôlement : attestation `none`, drapeaux UP, UV et AT, compteur 0. */
function registrationResponse(
  credential: Credential,
  rpIdHash: Buffer,
  origin: string,
  challenge: string,
): RegistrationResponseJSON {
  const { credentialId, cose } = credential;
  const flags = FLAG_USER_PRESENT | FLAG_USER_VERIFIED | FLAG_ATTESTED_CREDENTIAL;
  const authData = Buffer.concat([
    rpIdHash,
    Buffer.from([flags]),
    counterBytes(0),
    Buffer.alloc(16),
    Buffer.from([credentialId.length >> 8, credentialId.length & 0xff]),
    credentialId,
    cose,
  ]);
  const attestationObject = cbor(
    new Map<Cbor, Cbor>([
      ['fmt', 'none'],
      ['attStmt', new Map<Cbor, Cbor>()],
      ['authData', authData],
    ]),
  );
  return {
    id: credentialId.toString('base64url'),
    rawId: credentialId.toString('base64url'),
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: clientData('webauthn.create', challenge, origin).toString('base64url'),
      attestationObject: attestationObject.toString('base64url'),
      transports: ['internal'],
    },
  };
}

/** Assertion : données d'authentificateur (UP/UV et compteur) signées avec le hash de `clientDataJSON`. */
function assertionResponse(
  credential: Credential,
  rpIdHash: Buffer,
  input: {
    readonly challenge: string;
    readonly origin: string;
    readonly counter: number;
    readonly present: boolean;
    readonly verified: boolean;
  },
): AuthenticationResponseJSON {
  const flags = (input.present ? FLAG_USER_PRESENT : 0) | (input.verified ? FLAG_USER_VERIFIED : 0);
  const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), counterBytes(input.counter)]);
  const clientDataJSON = clientData('webauthn.get', input.challenge, input.origin);
  const signature = sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), {
    key: credential.privateKey,
    dsaEncoding: 'der',
  });
  return {
    id: credential.credentialId.toString('base64url'),
    rawId: credential.credentialId.toString('base64url'),
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: clientDataJSON.toString('base64url'),
      authenticatorData: authData.toString('base64url'),
      signature: signature.toString('base64url'),
    },
  };
}

/**
 * Authentificateur WebAuthn logiciel : une paire ES256 de `node:crypto`, attestation `none`, réponses
 * au format JSON de `@simplewebauthn`. Sert de « navigateur » à tous les tests de passkey de la phase.
 */
export function createVirtualAuthenticator(
  options: VirtualAuthenticatorOptions,
): VirtualAuthenticator {
  const credential = generateCredential();
  const rpIdHash = sha256(options.rpId);
  let counter = 0;
  return {
    credentialId: credential.credentialId.toString('base64url'),
    publicKey: new Uint8Array(credential.cose),
    get counter() {
      return counter;
    },
    register: (creation) =>
      registrationResponse(credential, rpIdHash, options.origin, creation.challenge),
    authenticate(request, overrides = {}) {
      counter = options.counterMode === 'zero' ? 0 : counter + 1;
      return assertionResponse(credential, rpIdHash, {
        challenge: request.challenge,
        origin: overrides.origin ?? options.origin,
        counter,
        present: overrides.userPresent ?? true,
        verified: overrides.userVerified ?? true,
      });
    },
  };
}
