import express from 'express';
import type { Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { startStepUp, verifyStepUp } from '../../modules/identity/public.ts';
import type {
  AdminSessionDeps,
  Principal,
  StepUpAct,
  StepUpDeps,
} from '../../modules/identity/public.ts';
import { parseAssertion } from '../assertion-body.ts';
import { adminOf, requireAdminSession } from './session-routes.ts';

/** Dépendances des actes d'admin : la garde de session et le step-up qui lie chaque acte. */
export interface AdminActDeps {
  readonly sessions: Pick<AdminSessionDeps, 'sessions' | 'directory' | 'clock'>;
  readonly stepUp: StepUpDeps;
}

const MAX_BODY = '32kb';
const STEP_UP_WINDOW_MS = 60_000;
const STEP_UP_LIMIT = 30;
const MAX_PARAMS = 10;

/** Action de la forme `objet.verbe` (`invitation.create`) : jamais un texte libre. */
const Action = z
  .string()
  .regex(/^[a-z]+(?:\.[a-z]+)+$/u)
  .max(100);

const StepUpRequest = z.object({
  action: Action,
  params: z
    .record(z.string().max(100), z.string().max(500))
    .refine((params) => Object.keys(params).length <= MAX_PARAMS),
});

async function options(deps: AdminActDeps, req: Request, res: Response): Promise<void> {
  const parsed = StepUpRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const { action, params } = parsed.data;
  const started = await startStepUp(deps.stepUp, adminOf(res), { action, params });
  if (!started.ok) {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  res.json(started.value);
}

/**
 * Vérifie le step-up d'un acte : l'assertion jointe à la requête doit répondre à un nonce émis pour
 * cet admin, cette action et ces paramètres. Rend l'admin qui agit ; sinon répond 403 (sans dire
 * pourquoi) et rend `undefined` : l'appelant n'écrit alors rien.
 */
export async function confirmStepUp(
  deps: AdminActDeps,
  res: Response,
  act: StepUpAct,
  rawAssertion: unknown,
): Promise<Principal | undefined> {
  const admin = adminOf(res);
  const assertion = parseAssertion(rawAssertion);
  const verified =
    assertion === undefined ? undefined : await verifyStepUp(deps.stepUp, admin, act, assertion);
  if (verified?.ok !== true) {
    res.status(403).json({ error: 'step_up_required' });
    return undefined;
  }
  return admin;
}

/**
 * `POST /stepup/options` (session d'admin exigée) : demande d'assertion pour un acte précis. Le
 * nonce rendu est le défi de l'assertion ; il n'autorise que cette action avec ces paramètres, une
 * fois, pendant 2 minutes. Débit limité par IP : chaque appel écrit un nonce.
 */
export function createStepUpRoutes(deps: AdminActDeps): Router {
  const router = express.Router();
  const attempts = rateLimit({
    windowMs: STEP_UP_WINDOW_MS,
    limit: STEP_UP_LIMIT,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  });
  router.post(
    '/stepup/options',
    attempts,
    requireAdminSession(deps.sessions),
    express.json({ limit: MAX_BODY }),
    (req, res) => options(deps, req, res),
  );
  return router;
}
