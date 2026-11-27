import express from 'express';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { promoteMember, revokeMember } from '../../modules/identity/public.ts';
import type { GovernanceDeps, Principal } from '../../modules/identity/public.ts';
import { requireAdminSession } from './session-routes.ts';
import { confirmStepUp } from './stepup-routes.ts';
import type { AdminActDeps } from './stepup-routes.ts';

/** Dépendances des actes de gouvernance : la garde, le step-up et les transactions de gouvernance. */
export interface MemberRoutesDeps extends AdminActDeps {
  readonly governance: GovernanceDeps;
}

const MAX_BODY = '32kb';

const ActBody = z.object({ assertion: z.unknown().optional() });

/** Refus rendu en JSON : le script d'admin l'affiche par `textContent`, jamais en HTML. */
interface Refusal {
  readonly status: number;
  readonly error: string;
}

/**
 * Un acte de gouvernance : son action de step-up (un nonce émis pour un autre acte ne le débloque
 * pas) et la transaction qui l'exécute. `refusals` traduit chaque refus du domaine : un conflit
 * d'état est un 409, l'acteur non admin un 403, la cible inconnue un 404.
 */
interface GovernanceAct<Reason extends string> {
  readonly action: string;
  readonly run: (
    deps: GovernanceDeps,
    actor: Principal,
    targetId: string,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: Reason }>;
  readonly refusals: Readonly<Record<Reason, Refusal>>;
}

const REVOKE: GovernanceAct<'not-admin' | 'target-not-found' | 'already-revoked' | 'last-admin'> = {
  action: 'member.revoke',
  run: revokeMember,
  refusals: {
    'not-admin': { status: 403, error: 'forbidden' },
    'target-not-found': { status: 404, error: 'not_found' },
    'already-revoked': { status: 409, error: 'already_revoked' },
    'last-admin': { status: 409, error: 'last_admin' },
  },
};

const PROMOTE: GovernanceAct<
  'not-admin' | 'target-not-found' | 'target-revoked' | 'already-admin'
> = {
  action: 'member.promote',
  run: promoteMember,
  refusals: {
    'not-admin': { status: 403, error: 'forbidden' },
    'target-not-found': { status: 404, error: 'not_found' },
    'target-revoked': { status: 409, error: 'target_revoked' },
    'already-admin': { status: 409, error: 'already_admin' },
  },
};

async function perform<Reason extends string>(
  deps: MemberRoutesDeps,
  act: GovernanceAct<Reason>,
  req: Request,
  res: Response,
): Promise<void> {
  const body = ActBody.safeParse(req.body);
  const memberId = req.params['id'];
  if (!body.success || typeof memberId !== 'string') {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const admin = await confirmStepUp(
    deps,
    res,
    { action: act.action, params: { memberId } },
    body.data.assertion,
  );
  if (admin === undefined) {
    return;
  }
  const outcome = await act.run(deps.governance, admin, memberId);
  if (outcome.ok) {
    res.json({ ok: true });
    return;
  }
  const refusal = act.refusals[outcome.error];
  res.status(refusal.status).json({ error: refusal.error });
}

/**
 * Actes de gouvernance des membres (D-12), derrière une session d'admin. Chaque acte, révocation ou
 * promotion, est séparé et exige un step-up lié à son action et à l'identifiant de la cible (le
 * nonce tient lieu de jeton CSRF) : sans assertion valable, 403 et aucune écriture. Aucun de ces
 * actes n'existe comme outil MCP.
 */
export function createMemberRoutes(deps: MemberRoutesDeps): Router {
  const router = express.Router();
  const guard = requireAdminSession(deps.sessions);
  const json = express.json({ limit: MAX_BODY });
  router.post('/members/:id/revoke', guard, json, (req, res) => perform(deps, REVOKE, req, res));
  router.post('/members/:id/promote', guard, json, (req, res) => perform(deps, PROMOTE, req, res));
  return router;
}
