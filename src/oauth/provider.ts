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
import {
  CIMD_HOSTS,
  HOSTED_CALLBACKS,
  hasOnlyHostedRedirects,
  isAllowedCimdClientId,
} from './client-policy.ts';
import { createInteractionPolicy } from './interaction-policy.ts';
import { REFRESH_ABSOLUTE_SECONDS, refreshTokenTtl } from './provider-ttl.ts';

/** Client statique « filet » : saisi par le membre via « Use your own OAuth client » (CONN-03). */
const STATIC_CLIENT_ID = 'claude-web';
const RESOURCE_SCOPE_LIST = ['household:read', 'household:write'];
const RESOURCE_SCOPES = RESOURCE_SCOPE_LIST.join(' ');
const ACCESS_TOKEN_TTL_SECONDS = 900;
/** Durée de cache des documents CIMD récupérés (secondes) : bornes appliquées aux en-têtes HTTP. */
const CIMD_CACHE_SECONDS = { min: 60, max: 3600 };

/** Requête sortante du serveur d'autorisation (signature de `fetch`). */
type OutgoingFetch = NonNullable<Configuration['fetch']>;

/** Dépendances du serveur d'autorisation : tout vient de la configuration validée et de la composition. */
export interface ProviderDeps {
  readonly config: Pick<Config, 'issuer' | 'mcpUrl' | 'signingJwks' | 'cookieKeys'>;
  readonly adapterFactory: (name: string) => Adapter;
  /** `undefined` pour un membre non actif : le jeton n'est alors ni émis ni renouvelé. */
  readonly findAccount: FindAccount;
  /** Grants de consentement vivants d'un membre pour un client (D-09), lus en base par la composition. */
  readonly grantIds: (accountId: string, clientId: string) => Promise<readonly string[]>;
  readonly logger: Logger;
  /** `client_name` auto-déclaré du client statique : sert aux tests, jamais affiché (D-09). */
  readonly clientName?: string;
  /** Hôtes dont un document CIMD est récupéré ; production : `CIMD_HOSTS`. Couture de test. */
  readonly cimdHosts?: readonly string[];
  /** Requêtes sortantes (récupération des documents CIMD) ; production : le `fetch` du runtime. */
  readonly fetch?: OutgoingFetch;
}

/** Scopes de ressource demandés par la requête d'autorisation en cours (ceux que le serveur connaît). */
function requestedResourceScopes(ctx: KoaContextWithOIDC): string[] {
  const scope = ctx.oidc.params?.['scope'];
  return typeof scope === 'string'
    ? scope.split(' ').filter((requested) => RESOURCE_SCOPE_LIST.includes(requested))
    : [];
}

/**
 * Grant à réutiliser (D-09, D-15) :
 * 1. celui que l'interaction de consentement vient de créer ou d'étendre (`result.consent.grantId`) :
 *    sans cette relecture le provider reboucle sur l'écran de consentement ;
 * 2. sinon, un consentement déjà accordé par ce membre à ce client, non expiré, dont les scopes de
 *    ressource couvrent la demande : le consentement n'est plus redemandé. La passkey, elle, l'est
 *    toujours (`passkey_each_authorization`) : un grant mémorisé ne tient lieu d'aucune session.
 */
function grantLoader(deps: Pick<ProviderDeps, 'config' | 'grantIds'>) {
  return async (ctx: KoaContextWithOIDC) => {
    const { Grant } = ctx.oidc.provider;
    const justGranted = ctx.oidc.result?.consent?.grantId;
    if (justGranted !== undefined) {
      return Grant.find(justGranted);
    }
    const accountId = ctx.oidc.account?.accountId;
    const clientId = ctx.oidc.client?.clientId;
    if (accountId === undefined || clientId === undefined) {
      return undefined;
    }
    const requested = requestedResourceScopes(ctx);
    for (const grantId of await deps.grantIds(accountId, clientId)) {
      const grant = await Grant.find(grantId);
      const granted = grant?.getResourceScope(deps.config.mcpUrl).split(' ') ?? [];
      if (grant !== undefined && requested.every((scope) => granted.includes(scope))) {
        return grant;
      }
    }
    return undefined;
  };
}

function staticClient(clientName: string | undefined): ClientMetadata {
  return {
    client_id: STATIC_CLIENT_ID,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    redirect_uris: [...HOSTED_CALLBACKS],
    ...(clientName === undefined ? {} : { client_name: clientName }),
  };
}

/**
 * Fonctionnalités : tout ce qui n'est pas nécessaire au flux est désactivé (DCR compris) ; les jetons
 * d'accès sont des JWT ES256 à audience l'URL MCP, la seule ressource connue.
 */
function featuresOf(
  mcpUrl: string,
  cimdHosts: readonly string[],
): NonNullable<Configuration['features']> {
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
    // CIMD (draft-03) : le serveur ne télécharge qu'un document hébergé par claude.ai / claude.com
    // (`allowFetch`, avant toute requête sortante) et ne sert qu'un client dont les redirect URIs sont
    // les callbacks hébergés (`allowClient`, à chaque usage, cache compris).
    clientIdMetadataDocument: {
      enabled: true,
      ack: 'draft-03',
      allowFetch: (_ctx, clientId) => isAllowedCimdClientId(clientId, cimdHosts),
      allowClient: (_ctx, client) => hasOnlyHostedRedirects(client.redirectUris, HOSTED_CALLBACKS),
      cacheDuration: CIMD_CACHE_SECONDS,
    },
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
    features: featuresOf(config.mcpUrl, deps.cimdHosts ?? CIMD_HOSTS),
    ttl: {
      AccessToken: ACCESS_TOKEN_TTL_SECONDS,
      // Le grant borne le refresh token : 90 jours, plafond absolu d'une session de Claude (D-14).
      Grant: REFRESH_ABSOLUTE_SECONDS,
      // 30 jours glissants, 90 jours au plus depuis la première émission ; l'âge survit aux rotations.
      RefreshToken: (_ctx, token) => refreshTokenTtl(token.totalLifetime()),
    },
    // Rotation à chaque usage : le rejeu d'un refresh token consommé révoque tout le grant (T-02-15).
    rotateRefreshToken: true,
    // Jetons indépendants de la session de navigateur, qui est transitoire (D-15).
    expiresWithSession: () => false,
    // Sans surcharge aucun refresh token n'est émis : `offline_access` est retiré hors `prompt=consent`.
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    findAccount: deps.findAccount,
    loadExistingGrant: grantLoader(deps),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    interactions: {
      url: (_ctx, interaction) => `/interaction/${interaction.uid}`,
      policy: createInteractionPolicy(),
    },
  };
}

/**
 * Trace de chaque autorisation : `client_id` et hostname de la redirect URI, jamais un code ni un
 * jeton. C'est ainsi que l'identifiant réellement présenté par claude.ai est relevé en fin de phase.
 */
function logAuthorization(logger: Logger, ctx: KoaContextWithOIDC): void {
  const clientId = ctx.oidc.params?.['client_id'];
  const redirectUri = ctx.oidc.params?.['redirect_uri'];
  logger.info(
    {
      event: 'oauth.authorization',
      clientId: typeof clientId === 'string' ? clientId : undefined,
      redirectHost: typeof redirectUri === 'string' ? URL.parse(redirectUri)?.hostname : undefined,
    },
    'autorisation OAuth accordée',
  );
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
  provider.on('authorization.success', (ctx) => {
    logAuthorization(deps.logger, ctx);
  });
  provider.on('server_error', (_ctx, error) => {
    deps.logger.error({ err: error }, 'erreur du serveur d autorisation');
  });
  return provider;
}
