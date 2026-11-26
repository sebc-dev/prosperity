import { hostHeaderValidation } from '@modelcontextprotocol/express';
import express from 'express';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import { protectedResourceMetadata } from '../mcp/prm.ts';

/** Chemins PRM servis : avec le chemin de la ressource (RFC 9728) et à la racine (repli). */
const PRM_PATHS = [
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-protected-resource',
];
const MAX_BODY = '256kb';

/** Dépendances de l'application publique. */
export interface PublicAppDeps {
  readonly config: Pick<Config, 'publicHostname' | 'issuer' | 'mcpUrl'>;
  /** Gate d'authentification de `/mcp` (`createMcpAuth`). */
  readonly auth: RequestHandler;
  /** Handler du transport MCP (`createMcpRequestHandler`), monté derrière le gate. */
  readonly mcp: RequestHandler;
  readonly logger: Logger;
}

function statusOf(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const { status } = error;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return status;
    }
  }
  return 500;
}

/**
 * Application HTTP exposée par le tunnel : `/mcp` derrière `hostHeaderValidation` (DNS rebinding)
 * puis le gate d'authentification puis le transport MCP, et la PRM. Tout le reste répond 404 JSON.
 */
export function createPublicApp(deps: PublicAppDeps): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());

  const prm = protectedResourceMetadata(deps.config);
  app.get(PRM_PATHS, (_req: Request, res: Response) => {
    res.json(prm);
  });

  app.all(
    '/mcp',
    hostHeaderValidation([deps.config.publicHostname]),
    express.json({ limit: MAX_BODY }),
    deps.auth,
    deps.mcp,
  );

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = statusOf(error);
    if (status === 500) {
      deps.logger.error({ err: error }, 'erreur non gérée sur l application publique');
    }
    res.status(status).json({ error: status === 500 ? 'server_error' : 'invalid_request' });
  });
  return app;
}
