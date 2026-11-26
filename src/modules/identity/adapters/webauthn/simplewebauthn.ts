import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { WebAuthnCeremonies } from '../../application/ports.ts';

type Verify<Name extends 'verifyAuthentication' | 'verifyRegistration'> = Parameters<
  WebAuthnCeremonies[Name]
>[0];

/** Octets d'un UUID (16 octets), `userID` stable d'une passkey : jamais l'email ni le nom. */
function uuidBytes(uuid: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(uuid.replaceAll('-', ''), 'hex'));
}

async function verifyAuthentication(
  rpId: string,
  { response, expectedChallenge, expectedOrigin, credential }: Verify<'verifyAuthentication'>,
): ReturnType<WebAuthnCeremonies['verifyAuthentication']> {
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID: rpId,
      credential: {
        id: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: [...credential.transports],
      },
      requireUserVerification: true,
    });
    return result.verified
      ? { verified: true, newCounter: result.authenticationInfo.newCounter }
      : { verified: false };
  } catch {
    return { verified: false };
  }
}

async function verifyRegistration(
  rpId: string,
  { response, expectedChallenge, expectedOrigin }: Verify<'verifyRegistration'>,
): ReturnType<WebAuthnCeremonies['verifyRegistration']> {
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID: rpId,
      requireUserVerification: true,
    });
    if (!result.verified) {
      return { verified: false };
    }
    const { credential, credentialBackedUp, credentialDeviceType } = result.registrationInfo;
    return {
      verified: true,
      credential: {
        id: credential.id,
        publicKey: new Uint8Array(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ?? [],
      },
      backedUp: credentialBackedUp,
      deviceType: credentialDeviceType,
    };
  } catch {
    return { verified: false };
  }
}

/**
 * Cérémonies WebAuthn adossées à `@simplewebauthn/server`. L'exigence de vérification d'utilisateur
 * (UV) est posée ici, aux quatre appels, et n'est pas configurable (D-09). Une réponse refusée par la
 * bibliothèque (qui lève) est rendue comme `{ verified: false }` : l'appelant ne voit pas de pile.
 */
export function createSimpleWebAuthnCeremonies(options: {
  readonly rpId: string;
  readonly rpName: string;
}): WebAuthnCeremonies {
  const { rpId, rpName } = options;
  return {
    authenticationOptions: (allowCredentialIds) =>
      generateAuthenticationOptions({
        rpID: rpId,
        userVerification: 'required',
        ...(allowCredentialIds === undefined
          ? {}
          : { allowCredentials: allowCredentialIds.map((id) => ({ id })) }),
      }),
    verifyAuthentication: (input) => verifyAuthentication(rpId, input),
    registrationOptions: ({ memberId, userName, displayName, existingCredentialIds }) =>
      generateRegistrationOptions({
        rpName,
        rpID: rpId,
        userID: uuidBytes(memberId),
        userName,
        userDisplayName: displayName,
        attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: existingCredentialIds.map((id) => ({ id })),
      }),
    verifyRegistration: (input) => verifyRegistration(rpId, input),
  };
}
