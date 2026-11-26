import { SignJWT, exportJWK, generateKeyPair, importJWK } from 'jose';
import type { CryptoKey, JWK } from 'jose';
import type { Config } from '../../src/config/index.ts';
import { systemClock } from '../../src/shared/clock.ts';
import type { Clock } from '../../src/shared/clock.ts';

const DEFAULT_LIFETIME_SECONDS = 600;
const SCOPES = 'household:read household:write';
const HMAC_SECRET = new TextEncoder().encode('un-secret-hmac-de-test-de-32-octets!');

/** Claims du jeton : seul `sub` est obligatoire (le membre que le jeton désigne). */
interface TokenClaims {
  readonly sub: string;
  readonly scope?: string;
  readonly clientId?: string;
}

/** Écarts volontaires par rapport à un jeton `oidc-provider` valide, pour forger les cas de refus. */
interface TokenOptions {
  readonly clock?: Clock;
  readonly audience?: string;
  readonly issuer?: string;
  /** En-tête `typ` ; défaut `at+jwt` (RFC 9068). */
  readonly typ?: string;
  readonly lifetimeSeconds?: number;
  /** Jeton sans claim `exp`. */
  readonly noExpiry?: boolean;
  /** `config` (défaut) : la clé de la configuration ; `other` : une autre clé ES256 sous le même `kid` ; `hmac` : HS256. */
  readonly signWith?: 'config' | 'other' | 'hmac';
}

interface Signer {
  readonly alg: 'ES256' | 'HS256';
  readonly kid: string | undefined;
  readonly key: CryptoKey | Uint8Array;
}

async function signerFor(config: Config, kind: TokenOptions['signWith']): Promise<Signer> {
  const [jwk] = config.signingJwks.keys;
  if (jwk === undefined) {
    throw new Error('aucune clé de signature de test');
  }
  if (kind === 'hmac') {
    return { alg: 'HS256', kid: jwk.kid, key: HMAC_SECRET };
  }
  if (kind === 'other') {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    return {
      alg: 'ES256',
      kid: jwk.kid,
      key: await importJWK(await exportJWK(privateKey), 'ES256'),
    };
  }
  const configKey: JWK = { ...jwk };
  return { alg: 'ES256', kid: jwk.kid, key: await importJWK(configKey, 'ES256') };
}

/**
 * Jeton d'accès au format d'`oidc-provider` (en-tête `typ: at+jwt`, `kid` de la clé ; claims
 * `jti, sub, iat, exp, scope, client_id, iss, aud`), signé avec la clé privée de `config.signingJwks`.
 * Les options forgent les cas de refus (audience, issuer, algorithme, `typ`, expiration, clé).
 */
export async function mintAccessToken(
  config: Config,
  claims: TokenClaims,
  options: TokenOptions = {},
): Promise<string> {
  const signer = await signerFor(config, options.signWith);
  const issuedAt = Math.floor((options.clock ?? systemClock).now().epochMilliseconds / 1000);
  const jwt = new SignJWT({
    scope: claims.scope ?? SCOPES,
    client_id: claims.clientId ?? 'claude-web',
  })
    .setProtectedHeader({
      alg: signer.alg,
      typ: options.typ ?? 'at+jwt',
      ...(signer.kid === undefined ? {} : { kid: signer.kid }),
    })
    .setJti(crypto.randomUUID())
    .setIssuer(options.issuer ?? config.issuer)
    .setAudience(options.audience ?? config.mcpUrl)
    .setSubject(claims.sub)
    .setIssuedAt(issuedAt);
  if (options.noExpiry !== true) {
    jwt.setExpirationTime(issuedAt + (options.lifetimeSeconds ?? DEFAULT_LIFETIME_SECONDS));
  }
  return jwt.sign(signer.key);
}
