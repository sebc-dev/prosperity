import type { Express } from 'express';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import { createMcpAuth, createTokenVerifier } from '../mcp/auth.ts';
import { createMcpRequestHandler } from '../mcp/server.ts';
import { createIdentityServices, createMemberDirectory } from '../modules/identity/public.ts';
import type { Clock } from '../shared/clock.ts';
import { createPublicApp } from '../web/public-app.ts';

/**
 * Composition de l'application publique : services d'identité sur l'annuaire en base, vérifieur de
 * jetons (qui relit le membre à chaque requête), son gate, le transport MCP, puis l'application.
 */
export function composePublicApp(deps: {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
  readonly logger: Logger;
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
    mcp: createMcpRequestHandler({ identity }),
    logger,
  });
}
