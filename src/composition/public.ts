import { readFileSync } from 'node:fs';
import type { Express } from 'express';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import { createMcpAuth, createTokenVerifier } from '../mcp/auth.ts';
import { createMcpRequestHandler } from '../mcp/server.ts';
import type { McpAppsSpike } from '../mcp/server.ts';
import { createIdentityServices, createMemberDirectory } from '../modules/identity/public.ts';
import type { Clock } from '../shared/clock.ts';
import { createPublicApp } from '../web/public-app.ts';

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

/**
 * Composition de l'application publique : services d'identité sur l'annuaire en base, vérifieur de
 * jetons (qui relit le membre à chaque requête), son gate, le transport MCP, puis l'application.
 */
export function composePublicApp(deps: {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
  readonly logger: Logger;
  /** HTML du spike injecté (tests) ; sinon lu depuis `config.mcpAppsSpikeHtml`. */
  readonly spikeHtml?: string;
}): Express {
  const { config, db, clock, logger } = deps;
  const identity = createIdentityServices({ directory: createMemberDirectory(db) });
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
    logger,
  });
}
