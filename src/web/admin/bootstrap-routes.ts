import express from 'express';
import type { NextFunction, Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { finishBootstrap, startBootstrap } from '../../modules/identity/public.ts';
import type { BootstrapDeps } from '../../modules/identity/public.ts';
import { parseRegistration } from '../registration-body.ts';
import { nonceOf } from './admin-headers.ts';
import { renderBootstrapPage } from './pages/bootstrap-page.ts';

const MAX_BODY = '32kb';
const ATTEMPT_WINDOW_MS = 60_000;
const ATTEMPT_LIMIT = 10;
/** Bornes de forme avant le domaine, qui borne ensuite chaque champ (`validateBootstrapInput`). */
const MAX_SECRET = 256;
const MAX_FIELD = 400;

const StartBody = z.object({
  secret: z.string().max(MAX_SECRET),
  householdName: z.string().max(MAX_FIELD),
  displayName: z.string().max(MAX_FIELD),
  email: z.string().max(MAX_FIELD),
});

function notFound(res: Response): void {
  res.status(404).json({ error: 'not_found' });
}

/**
 * Le bootstrap n'existe que tant qu'aucun foyer n'est créé **et** qu'un secret est configuré :
 * sinon les trois routes répondent comme une route inconnue (404), sans rien révéler.
 */
function whileOpen(deps: BootstrapDeps) {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    const open =
      deps.bootstrapSecret !== undefined && (await deps.directory.getHousehold()) === undefined;
    if (open) {
      next();
    } else {
      notFound(res);
    }
  };
}

function showPage(_req: Request, res: Response): void {
  res.type('html').send(renderBootstrapPage(nonceOf(res)).toString());
}

/** Options d'enrôlement du premier admin. Aucun refus ne renvoie ni ne journalise le secret. */
async function options(deps: BootstrapDeps, req: Request, res: Response): Promise<void> {
  const body = StartBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const { secret, ...input } = body.data;
  const started = await startBootstrap(deps, { secret, input });
  if (started.ok) {
    res.json(started.value);
  } else if (started.error === 'invalid-secret') {
    res.status(403).json({ error: 'invalid_secret' });
  } else if (started.error === 'already-initialized' || started.error === 'bootstrap-disabled') {
    notFound(res);
  } else {
    res.status(400).json({ error: 'invalid_input', field: started.error });
  }
}

/** Finalise le bootstrap : foyer, admin, passkey et audit en une transaction. */
async function verify(deps: BootstrapDeps, req: Request, res: Response): Promise<void> {
  const registration = parseRegistration(req.body);
  if (registration === undefined) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const finished = await finishBootstrap(deps, registration);
  if (finished.ok) {
    res.json({ ok: true });
  } else if (finished.error === 'already-initialized') {
    notFound(res);
  } else {
    res.status(400).json({
      error: finished.error === 'challenge-invalid' ? 'invalid_challenge' : 'verification_failed',
    });
  }
}

/**
 * Routes `/bootstrap` (à monter à la racine de l'application d'admin) : la page, les options
 * d'enrôlement (essais de secret limités) et la vérification. Le corps JSON n'est lu que sur les POST.
 */
export function createBootstrapRoutes(deps: BootstrapDeps): Router {
  const router = express.Router();
  const post = express.json({ limit: MAX_BODY });
  const attempts = rateLimit({
    windowMs: ATTEMPT_WINDOW_MS,
    limit: ATTEMPT_LIMIT,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  });
  const open = whileOpen(deps);
  router.get('/bootstrap', open, showPage);
  router.post('/bootstrap/options', open, attempts, post, (req, res) => options(deps, req, res));
  router.post('/bootstrap/verify', open, post, (req, res) => verify(deps, req, res));
  return router;
}
