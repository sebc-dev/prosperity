import { readFileSync } from 'node:fs';
import type { Express } from 'express';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import { createMcpAuth, createTokenVerifier } from '../mcp/auth.ts';
import { createMcpRequestHandler } from '../mcp/server.ts';
import type { McpAppsSpike } from '../mcp/server.ts';
import {
  createChallengeStore,
  createGrantIndex,
  createIdentityServices,
  createIdentityUnitOfWork,
  createInvitationStore,
  createMemberDirectory,
  createMemberPasskeys,
  createOidcAdapterFactory,
  createPasskeyStore,
  createReattachmentStore,
  createReattachmentUnitOfWork,
  createSimpleWebAuthnCeremonies,
} from '../modules/identity/public.ts';
import type { IdentityServices, ReattachmentDeps } from '../modules/identity/public.ts';
import { createProvider } from '../oauth/provider.ts';
import type { ProviderDeps } from '../oauth/provider.ts';
import type { Clock } from '../shared/clock.ts';
import { createInteractionRoutes } from '../web/interactions.ts';
import { createPublicApp } from '../web/public-app.ts';

/** Nom du site affiché par les gestionnaires de passkeys. */
const RP_NAME = 'Prosperity';

/**
 * Spike MCP Apps : `undefined` si le drapeau vaut `off`. Le HTML est lu au démarrage (ou injecté par
 * les tests) ; s'il manque, l'application refuse de démarrer, sans repli silencieux.
 */
function spikeOf(config: Config, injectedHtml: string | undefined): McpAppsSpike | undefined {
  if (config.mcpAppsSpike === 'off') {
    return undefined;
  }
  let html = injectedHtml;
  if (html === undefined) {
    try {
      html = readFileSync(config.mcpAppsSpikeHtml, 'utf8');
    } catch (error) {
      throw new Error(
        `spike MCP Apps actif mais le HTML est illisible (${config.mcpAppsSpikeHtml}) : ` +
          'lancer « pnpm build:ui » ou désactiver PROSPERITY_MCP_APPS_SPIKE',
        { cause: error },
      );
    }
  }
  return { mode: config.mcpAppsSpike, mcpUrl: config.mcpUrl, html };
}

/** Coutures de test du client CIMD : hôtes acceptés et requêtes sortantes. Jamais définies en production. */
export type CimdOverrides = Pick<ProviderDeps, 'cimdHosts' | 'fetch'>;

/** Serveur d'autorisation : un jeton n'est émis ni renouvelé que pour un membre actif (relu en base). */
function composeProvider(deps: {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly identity: IdentityServices;
  readonly clientName: string | undefined;
  readonly cimd: CimdOverrides | undefined;
}) {
  const grants = createGrantIndex(deps.db, deps.clock);
  return createProvider({
    config: deps.config,
    adapterFactory: createOidcAdapterFactory(deps.db, deps.clock),
    grantIds: (accountId, clientId) => grants.liveGrantIds(accountId, clientId),
    findAccount: async (_ctx, memberId) =>
      (await deps.identity.resolveActivePrincipal(memberId)) === undefined
        ? undefined
        : { accountId: memberId, claims: () => ({ sub: memberId }) },
    logger: deps.logger,
    ...(deps.clientName === undefined ? {} : { clientName: deps.clientName }),
    ...deps.cimd,
  });
}

/** Services de rattachement : nouvel appareil et réactivation (D-08, D-12), sur la base et l'horloge communes. */
function reattachmentDeps(base: {
  readonly ceremonies: ReattachmentDeps['ceremonies'];
  readonly challenges: ReattachmentDeps['challenges'];
  readonly directory: ReattachmentDeps['directory'];
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
}): ReattachmentDeps {
  const { ceremonies, challenges, directory, db, clock } = base;
  return {
    ceremonies,
    challenges,
    directory,
    passkeys: createMemberPasskeys(db),
    reattachments: createReattachmentStore(db),
    unitOfWork: createReattachmentUnitOfWork(db),
    clock,
  };
}

/**
 * Composition de l'application publique : services d'identité sur l'annuaire en base, vérifieur de
 * jetons (qui relit le membre à chaque requête), son gate, le transport MCP, le serveur
 * d'autorisation (adapter Postgres, cérémonie passkey de l'identité), les services d'invitation de
 * l'entrée par code (D-07) et du rattachement (D-08, D-12), puis l'application.
 */
export function composePublicApp(deps: {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** HTML du spike injecté (tests) ; sinon lu depuis `config.mcpAppsSpikeHtml`. */
  readonly spikeHtml?: string;
  /** `client_name` du client statique (tests de l'écran de consentement) ; jamais défini en production. */
  readonly oauthClientName?: string;
  /** Hôtes CIMD et `fetch` injectés (tests du client CIMD) ; jamais définis en production. */
  readonly cimd?: CimdOverrides;
}): Express {
  const { config, db, clock, logger } = deps;
  const directory = createMemberDirectory(db);
  const identity = createIdentityServices({ directory });
  const ceremonies = createSimpleWebAuthnCeremonies({ rpId: config.rpId, rpName: RP_NAME });
  const challenges = createChallengeStore(db);
  const provider = composeProvider({
    config,
    db,
    clock,
    logger,
    identity,
    clientName: deps.oauthClientName,
    cimd: deps.cimd,
  });
  const verifier = createTokenVerifier({
    publicJwks: config.publicJwks,
    issuer: config.issuer,
    mcpUrl: config.mcpUrl,
    clock,
    identity,
  });
  return createPublicApp({
    config,
    auth: createMcpAuth({ verifier, mcpUrl: config.mcpUrl }),
    mcp: createMcpRequestHandler({ identity, clock }, spikeOf(config, deps.spikeHtml)),
    interactions: createInteractionRoutes({
      provider,
      publicOrigin: config.publicOrigin,
      passkeyLogin: {
        ceremonies,
        challenges,
        passkeys: createPasskeyStore(db),
        directory,
        clock,
      },
      invitations: {
        ceremonies,
        challenges,
        directory,
        invitations: createInvitationStore(db),
        unitOfWork: createIdentityUnitOfWork(db),
        clock,
      },
      reattachments: reattachmentDeps({ ceremonies, challenges, directory, db, clock }),
    }),
    oauth: provider.callback(),
    logger,
  });
}
