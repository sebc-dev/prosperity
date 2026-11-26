import express from 'express';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { revokeMember } from '../../modules/identity/public.ts';
import type { GovernanceDeps } from '../../modules/identity/public.ts';
import { requireAdminSession } from './session-routes.ts';
import { confirmStepUp } from './stepup-routes.ts';
import type { AdminActDeps } from './stepup-routes.ts';

/** Dépendances des actes de gouvernance : la garde, le step-up et les transactions de gouvernance. */
export interface MemberRoutesDeps extends AdminActDeps {
  readonly governance: GovernanceDeps;
}

const MAX_BODY = '32kb';

/** Action de step-up de la révocation : un nonce émis pour un autre acte ne la débloque pas. */
const REVOKE_ACTION = 'member.revoke';

const ActBody = z.object({ assertion: z.unknown().optional() });

/**
 * Refus rendus en JSON : le script d'admin les affiche par `textContent`, jamais en HTML. `last-admin`
 * et `already-revoked` sont des conflits d'état (409), l'acteur non admin un refus (403).
 */
const REVOKE_REFUSALS = {
  'not-admin': { status: 403, error: 'forbidden' },
  'target-not-found': { status: 404, error: 'not_found' },
  'already-revoked': { status: 409, error: 'already_revoked' },
  'last-admin': { status: 409, error: 'last_admin' },
} as const;

async function revoke(deps: MemberRoutesDeps, req: Request, res: Response): Promise<void> {
  const body = ActBody.safeParse(req.body);
  const memberId = req.params['id'];
  if (!body.success || typeof memberId !== 'string') {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const admin = await confirmStepUp(
    deps,
    res,
    { action: REVOKE_ACTION, params: { memberId } },
    body.data.assertion,
  );
  if (admin === undefined) {
    return;
  }
  const revoked = await revokeMember(deps.governance, admin, memberId);
  if (revoked.ok) {
    res.json({ ok: true });
    return;
  }
  const refusal = REVOKE_REFUSALS[revoked.error];
  res.status(refusal.status).json({ error: refusal.error });
}

/**
 * Actes de gouvernance des membres (D-12), derrière une session d'admin. Chaque acte exige un
 * step-up lié à son action et à l'identifiant de la cible (le nonce tient lieu de jeton CSRF) :
 * sans assertion valable, 403 et aucune écriture. Aucun de ces actes n'existe comme outil MCP.
 */
export function createMemberRoutes(deps: MemberRoutesDeps): Router {
  const router = express.Router();
  const guard = requireAdminSession(deps.sessions);
  const json = express.json({ limit: MAX_BODY });
  router.post('/members/:id/revoke', guard, json, (req, res) => revoke(deps, req, res));
  return router;
}
