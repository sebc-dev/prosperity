import {
  getOAuthProtectedResourceMetadataUrl,
  requireBearerAuth,
} from '@modelcontextprotocol/express';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { RequestHandler } from 'express';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Config } from '../config/index.ts';
import type { IdentityServices } from '../modules/identity/public.ts';
import type { Clock } from '../shared/clock.ts';

/** Scopes exigés par le gate : ils figurent dans le défi `WWW-Authenticate` (Claude ne demande que ceux-là). */
export const REQUIRED_SCOPES = ['household:read', 'household:write'];

const AccessClaims = z.object({
  sub: z.uuid(),
  scope: z.string(),
  exp: z.number().int(),
  client_id: z.string().min(1),
});

/** Dépendances du vérifieur : tout vient de la configuration validée et de l'horloge injectée. */
export interface TokenVerifierDeps {
  readonly publicJwks: Config['publicJwks'];
  readonly issuer: string;
  readonly mcpUrl: string;
  readonly clock: Clock;
  /** Relit le membre en base à chaque requête (statut, rôle) : jamais lu dans le jeton. */
  readonly identity: Pick<IdentityServices, 'resolveActivePrincipal'>;
}

function invalidToken(reason: string): OAuthError {
  return new OAuthError(OAuthErrorCode.InvalidToken, reason);
}

/**
 * Vérifieur de jetons d'accès (JWT RFC 9068). Accepte uniquement ES256, `typ: at+jwt`, l'issuer et
 * l'audience exacts, une expiration non échue. Le `sub` validé n'est qu'une clé : le membre actif
 * est relu en base à CHAQUE requête (révocation immédiate, CONN-07) et devient `extra.principal`.
 * Ni le rôle ni le statut ne sont lus dans le jeton. Tout échec (jeton invalide, membre révoqué
 * ou inconnu) lève `invalid_token`, que le gate HTTP traduit en 401.
 */
export function createTokenVerifier(deps: TokenVerifierDeps): OAuthTokenVerifier {
  const keys = createLocalJWKSet({ keys: deps.publicJwks.keys.map((key) => ({ ...key })) });
  return {
    async verifyAccessToken(token) {
      const { payload } = await jwtVerify(token, keys, {
        issuer: deps.issuer,
        audience: deps.mcpUrl,
        algorithms: ['ES256'],
        typ: 'at+jwt',
        currentDate: deps.clock.toDate(),
      }).catch(() => {
        throw invalidToken('jeton invalide');
      });
      const claims = AccessClaims.safeParse(payload);
      if (!claims.success) {
        throw invalidToken('jeton invalide');
      }
      const principal = await deps.identity.resolveActivePrincipal(claims.data.sub);
      if (principal === undefined) {
        throw invalidToken('membre inactif');
      }
      return {
        token,
        clientId: claims.data.client_id,
        scopes: claims.data.scope.split(' '),
        expiresAt: claims.data.exp,
        resource: new URL(deps.mcpUrl),
        extra: { principal },
      };
    },
  };
}

/**
 * Gate HTTP de `/mcp` : `401` + `WWW-Authenticate: Bearer … resource_metadata=… scope=…` sans jeton
 * valide, `403` si un scope manque. Aucun refus d'authentification ne passe par un handler d'outil.
 */
export function createMcpAuth(deps: {
  readonly verifier: OAuthTokenVerifier;
  readonly mcpUrl: string;
}): RequestHandler {
  const resource = new URL(deps.mcpUrl);
  return requireBearerAuth({
    verifier: deps.verifier,
    requiredScopes: REQUIRED_SCOPES,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
    expectedResource: resource,
  });
}
