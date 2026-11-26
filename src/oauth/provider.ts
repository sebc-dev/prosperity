import Provider, { errors } from 'oidc-provider';
import type {
  Adapter,
  ClientMetadata,
  Configuration,
  FindAccount,
  KoaContextWithOIDC,
} from 'oidc-provider';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import { createInteractionPolicy } from './interaction-policy.ts';

/** Client statique « filet » : saisi par le membre via « Use your own OAuth client » (CONN-03). */
const STATIC_CLIENT_ID = 'claude-web';
const STATIC_CLIENT_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];
const RESOURCE_SCOPES = 'household:read household:write';
const ACCESS_TOKEN_TTL_SECONDS = 900;
/** Durée de vie du grant (D-14) : plafond absolu d'une session de Claude, 90 jours. */
const GRANT_TTL_SECONDS = 90 * 24 * 60 * 60;

/** Dépendances du serveur d'autorisation : tout vient de la configuration validée et de la composition. */
export interface ProviderDeps {
  readonly config: Pick<Config, 'issuer' | 'mcpUrl' | 'signingJwks' | 'cookieKeys'>;
  readonly adapterFactory: (name: string) => Adapter;
  /** `undefined` pour un membre non actif : le jeton n'est alors ni émis ni renouvelé. */
  readonly findAccount: FindAccount;
  readonly logger: Logger;
  /** `client_name` auto-déclaré du client statique : sert aux tests, jamais affiché (D-09). */
  readonly clientName?: string;
}

/**
 * Consentement demandé à chaque autorisation : le seul grant relu est celui que l'interaction de
 * consentement vient de créer (sans quoi le provider reboucle sur l'écran). La mémorisation d'un
 * consentement déjà accordé (D-09) est ajoutée par le plan 02-11.
 */
async function loadConsentedGrant(ctx: KoaContextWithOIDC) {
  const grantId = ctx.oidc.result?.consent?.grantId;
  return grantId === undefined ? undefined : ctx.oidc.provider.Grant.find(grantId);
}

function staticClient(clientName: string | undefined): ClientMetadata {
  return {
    client_id: STATIC_CLIENT_ID,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    redirect_uris: STATIC_CLIENT_REDIRECT_URIS,
    ...(clientName === undefined ? {} : { client_name: clientName }),
  };
}

/**
 * Fonctionnalités : tout ce qui n'est pas nécessaire au flux est désactivé (DCR compris) ; les jetons
 * d'accès sont des JWT ES256 à audience l'URL MCP, la seule ressource connue.
 */
function featuresOf(mcpUrl: string): Configuration['features'] {
  const resourceServer = {
    scope: RESOURCE_SCOPES,
    audience: mcpUrl,
    accessTokenFormat: 'jwt',
    accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
    jwt: { sign: { alg: 'ES256' } },
  } as const;
  return {
    devInteractions: { enabled: false },
    userinfo: { enabled: false },
    rpInitiatedLogout: { enabled: false },
    dPoP: { enabled: false },
    pushedAuthorizationRequests: { enabled: false },
    registration: { enabled: false },
    revocation: { enabled: true },
    resourceIndicators: {
      enabled: true,
      defaultResource: () => mcpUrl,
      useGrantedResource: () => true,
      getResourceServerInfo: (_ctx, indicator) => {
        if (indicator !== mcpUrl) {
          throw new errors.InvalidTarget();
        }
        return resourceServer;
      },
    },
  };
}

function configurationOf(deps: ProviderDeps): Configuration {
  const { config } = deps;
  const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax' } as const;
  return {
    adapter: deps.adapterFactory,
    clients: [staticClient(deps.clientName)],
    clientAuthMethods: ['none'],
    scopes: ['openid'],
    routes: { authorization: '/authorize' },
    jwks: { keys: config.signingJwks.keys.map((key) => ({ ...key })) },
    cookies: { keys: [...config.cookieKeys], long: cookieOptions, short: cookieOptions },
    clientDefaults: { id_token_signed_response_alg: 'ES256' },
    features: featuresOf(config.mcpUrl),
    ttl: { AccessToken: ACCESS_TOKEN_TTL_SECONDS, Grant: GRANT_TTL_SECONDS },
    // Rotation à chaque usage : le rejeu d'un refresh token consommé révoque tout le grant (T-02-15).
    rotateRefreshToken: true,
    // Jetons indépendants de la session de navigateur, qui est transitoire (D-15).
    expiresWithSession: () => false,
    // Sans surcharge aucun refresh token n'est émis : `offline_access` est retiré hors `prompt=consent`.
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    findAccount: deps.findAccount,
    loadExistingGrant: loadConsentedGrant,
    interactions: {
      url: (_ctx, interaction) => `/interaction/${interaction.uid}`,
      policy: createInteractionPolicy(),
    },
  };
}

/**
 * Serveur d'autorisation OAuth 2.1 embarqué : DCR, interactions de démonstration, `userinfo`,
 * déconnexion RP, DPoP et PAR sont désactivés ; seul le client statique `claude-web` (sans secret,
 * PKCE obligatoire) est connu ; le jeton d'accès est un JWT ES256 à audience l'URL MCP, signé avec
 * la même JWKS que celle que vérifie le serveur de ressources.
 */
export function createProvider(deps: ProviderDeps): Provider {
  const provider = new Provider(deps.config.issuer, configurationOf(deps));
  provider.proxy = true;
  provider.on('server_error', (_ctx, error) => {
    deps.logger.error({ err: error }, 'erreur du serveur d autorisation');
  });
  return provider;
}
