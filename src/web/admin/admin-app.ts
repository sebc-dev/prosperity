import { fileURLToPath } from 'node:url';
import { hostHeaderValidation } from '@modelcontextprotocol/express';
import express from 'express';
import type { ErrorRequestHandler, Express, Request, Response } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Config } from '../../config/index.ts';
import type { AdminSessionDeps, BootstrapDeps } from '../../modules/identity/public.ts';
import { createAssetRoutes } from '../assets.ts';
import { pageHeaders, sameOriginWrites } from './admin-headers.ts';
import { createBootstrapRoutes } from './bootstrap-routes.ts';
import { createInvitationRoutes } from './invitation-routes.ts';
import type { InvitationRoutesDeps } from './invitation-routes.ts';
import { createMemberRoutes } from './member-routes.ts';
import type { MemberRoutesDeps } from './member-routes.ts';
import { createMembersRoutes } from './members-routes.ts';
import { createSessionRoutes } from './session-routes.ts';
import { createStepUpRoutes } from './stepup-routes.ts';

/**
 * Scripts des pages d'admin, table fixe résolue au chargement du module : le bundle UMD de
 * `@simplewebauthn/browser` (dérivé de son point d'entrée, le seul exporté) et le script d'admin du
 * dépôt. Aucun CDN : la CSP n'autorise que l'origine.
 */
const ADMIN_SCRIPTS = {
  'webauthn-browser.js': fileURLToPath(
    new URL('../dist/bundle/index.umd.min.js', import.meta.resolve('@simplewebauthn/browser')),
  ),
  'admin.js': fileURLToPath(new URL('../assets/admin.js', import.meta.url)),
};

/** Dépendances de l'application d'admin. */
export interface AdminAppDeps {
  readonly config: Pick<Config, 'adminHostname' | 'adminOrigin'>;
  /** Services du bootstrap du premier admin (écoute d'admin seulement, D-10). */
  readonly bootstrap: BootstrapDeps;
  /** Connexion par passkey, sessions et liste des membres de l'admin (D-10, D-11). */
  readonly sessions: AdminSessionDeps;
  /** Actes d'admin : step-up par acte et invitations (D-06, D-10). */
  readonly acts: InvitationRoutesDeps;
  /** Gouvernance des membres : révocation (et, plus tard, promotion), derrière le même step-up. */
  readonly governance: MemberRoutesDeps;
  readonly logger: Logger;
}

const ClientError = z.object({ status: z.number().int().min(400).max(499) });

/** Statut 4xx porté par l'erreur (corps JSON illisible, trop gros), sinon 500. */
function statusOf(error: unknown): number {
  const parsed = ClientError.safeParse(error);
  return parsed.success ? parsed.data.status : 500;
}

function notFound(_req: Request, res: Response): void {
  res.status(404).json({ error: 'not_found' });
}

/** Réponse aux erreurs : le 4xx porté par l'erreur ou un 500 journalisé (jamais le corps de la requête). */
function failureReply(logger: Logger): ErrorRequestHandler {
  return (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = statusOf(error);
    const clientFault = status < 500;
    if (!clientFault) {
      logger.error({ err: error }, 'erreur non gérée sur l application d admin');
    }
    res.status(status).json({ error: clientFault ? 'invalid_request' : 'server_error' });
  };
}

/**
 * Application HTTP de l'écoute d'admin (D-10, D-11), distincte de l'application publique : ni `/mcp`
 * ni le serveur d'autorisation n'y existent, et ses routes n'existent pas sur l'application publique.
 * Un `Host` autre que l'hôte d'admin est refusé (DNS rebinding), tout acte d'écriture exige
 * l'origine d'admin, les pages portent une CSP à nonce. Tout le reste répond 404 JSON.
 */
export function createAdminApp(deps: AdminAppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(hostHeaderValidation([deps.config.adminHostname]));
  app.use(helmet());
  app.use(pageHeaders);
  app.use(sameOriginWrites(deps.config.adminOrigin));

  app.use('/assets', createAssetRoutes(ADMIN_SCRIPTS));
  app.use(createBootstrapRoutes(deps.bootstrap));
  app.use(createSessionRoutes(deps.sessions));
  app.use(createMembersRoutes(deps.sessions));
  app.use(createStepUpRoutes(deps.acts));
  app.use(createInvitationRoutes(deps.acts));
  app.use(createMemberRoutes(deps.governance));

  app.use(notFound);
  app.use(failureReply(deps.logger));
  return app;
}
