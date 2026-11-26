import type { Express } from 'express';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import { createMcpAuth, createTokenVerifier } from '../mcp/auth.ts';
import type { Clock } from '../shared/clock.ts';
import { createPublicApp } from '../web/public-app.ts';

/** Composition de l'application publique : le vérifieur de jetons, son gate, puis l'application. */
export function composePublicApp(deps: {
  readonly config: Config;
  readonly clock: Clock;
  readonly logger: Logger;
}): Express {
  const { config, clock, logger } = deps;
  const verifier = createTokenVerifier({
    publicJwks: config.publicJwks,
    issuer: config.issuer,
    mcpUrl: config.mcpUrl,
    clock,
  });
  return createPublicApp({
    config,
    auth: createMcpAuth({ verifier, mcpUrl: config.mcpUrl }),
    logger,
  });
}
