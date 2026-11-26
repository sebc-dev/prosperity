import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hostHeaderValidation } from '@modelcontextprotocol/express';
import express from 'express';
import type { Express, NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { Logger } from 'pino';
import type { Config } from '../config/index.ts';
import { protectedResourceMetadata } from '../mcp/prm.ts';
import { createAssetRoutes } from './assets.ts';
import { PUBLIC_ROUTES, publicRouteGuard } from './public-routes.ts';

/** Chemins PRM servis : avec le chemin de la ressource (RFC 9728) et à la racine (repli). */
const PRM_PATHS = [
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-protected-resource',
];
const MAX_BODY = '256kb';
const RATE_WINDOW_MS = 60_000;
const TOKEN_LIMIT = 60;
const PASSKEY_LIMIT = 30;
/** Essais de code d'invitation par minute et par IP : un invité en fait quelques-uns, un devineur en fait des milliers. */
const CODE_CHECK_LIMIT = 10;

/**
 * Chemins servis par `oidc-provider` (routes par défaut, `authorization` ramenée à `/authorize`).
 * Une liste fermée plutôt qu'un montage en dernier : toute autre route garde la réponse 404 JSON.
 */
const PROVIDER_PATHS = [
  '/authorize',
  '/authorize/:uid',
  '/token',
  '/token/revocation',
  '/jwks',
  '/.well-known/openid-configuration',
  '/.well-known/oauth-authorization-server',
];

/**
 * Scripts des pages d'autorisation, table fixe résolue au chargement du module : le bundle UMD de
 * `@simplewebauthn/browser` (le paquet n'exporte que son point d'entrée ESM, d'où la dérivation depuis
 * lui) et le script d'interaction du dépôt. Aucun CDN : la CSP n'autorise que l'origine.
 */
const INTERACTION_SCRIPTS = {
  'webauthn-browser.js': fileURLToPath(
    new URL('../dist/bundle/index.umd.min.js', import.meta.resolve('@simplewebauthn/browser')),
  ),
  'interaction.js': fileURLToPath(new URL('./assets/interaction.js', import.meta.url)),
};

/** Dépendances de l'application publique. */
export interface PublicAppDeps {
  readonly config: Pick<Config, 'publicHostname' | 'issuer' | 'mcpUrl'>;
  /** Gate d'authentification de `/mcp` (`createMcpAuth`). */
  readonly auth: RequestHandler;
  /** Handler du transport MCP (`createMcpRequestHandler`), monté derrière le gate. */
  readonly mcp: RequestHandler;
  /** Routes `/interaction/:uid…` (`createInteractionRoutes`), montées sous `/interaction`. */
  readonly interactions: Router;
  /** `provider.callback()` : lit lui-même ses corps de requête, donc aucun analyseur en amont. */
  readonly oauth: RequestHandler;
  readonly logger: Logger;
}

/**
 * Pages d'autorisation : CSP à nonce (scripts et style de l'origine seulement, aucun formulaire
 * qui suivrait une redirection vers claude.ai, aucun cadrage), jamais de cache, pas de `Referer`.
 */
function pageHeaders(_req: Request, res: Response, next: NextFunction): void {
  const nonce = randomBytes(16).toString('base64');
  res.locals['cspNonce'] = nonce;
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      `script-src 'self' 'nonce-${nonce}'`,
      `style-src 'self' 'nonce-${nonce}'`,
      "connect-src 'self'",
      "img-src 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join('; '),
  );
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

function limiter(limit: number): RequestHandler {
  return rateLimit({
    windowMs: RATE_WINDOW_MS,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  });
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
 * puis le gate d'authentification puis le transport MCP, la PRM, les pages d'interaction OAuth et
 * le serveur d'autorisation (routes listées). Toute paire méthode/chemin absente de `PUBLIC_ROUTES`
 * répond 404 JSON avant tout autre middleware ; la même liste engendre l'ingress `cloudflared`.
 */
export function createPublicApp(deps: PublicAppDeps): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  // Allowlist applicative (D-03, couche 2) : premier middleware, avant tout autre traitement.
  app.use(publicRouteGuard(PUBLIC_ROUTES));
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

  app.use('/assets', createAssetRoutes(INTERACTION_SCRIPTS));
  app.use('/token', limiter(TOKEN_LIMIT));
  app.use('/interaction/:uid/passkey', limiter(PASSKEY_LIMIT));
  app.use('/interaction/:uid/code/check', limiter(CODE_CHECK_LIMIT));
  app.use('/interaction', pageHeaders, deps.interactions);
  app.all(PROVIDER_PATHS, deps.oauth);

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
