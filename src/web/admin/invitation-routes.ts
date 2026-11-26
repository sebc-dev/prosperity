import express from 'express';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  createInvitation,
  listInvitations,
  revokeInvitation,
  verifyStepUp,
} from '../../modules/identity/public.ts';
import type { InvitationDeps } from '../../modules/identity/public.ts';
import { parseAssertion } from '../assertion-body.ts';
import { nonceOf } from './admin-headers.ts';
import { renderInvitationsPage } from './pages/invitations-page.ts';
import type { CreatedInvitation } from './pages/invitations-page.ts';
import { adminOf, requireAdminSession } from './session-routes.ts';
import type { AdminActDeps } from './stepup-routes.ts';

/** Dépendances des routes d'invitation : la garde, le step-up et les services d'invitation. */
export interface InvitationRoutesDeps extends AdminActDeps {
  readonly invitations: InvitationDeps;
}

const MAX_BODY = '32kb';

/** Actions de step-up liées aux actes d'invitation. */
const CREATE_ACTION = 'invitation.create';
const REVOKE_ACTION = 'invitation.revoke';

const CreateBody = z.object({
  emailLabel: z.string().max(500),
  displayName: z.string().max(500),
  assertion: z.unknown().optional(),
});

const RevokeBody = z.object({ assertion: z.unknown().optional() });

function refuseStepUp(res: Response): void {
  res.status(403).json({ error: 'step_up_required' });
}

async function showInvitations(
  deps: InvitationRoutesDeps,
  _req: Request,
  res: Response,
): Promise<void> {
  // La garde a relu le rôle d'admin en base ; `listInvitations` ne le vérifie pas lui-même.
  const invitations = await listInvitations(deps.invitations);
  res.type('html').send(renderInvitationsPage(nonceOf(res), invitations).toString());
}

/** Page qui rend le code créé, une seule fois : jamais mise en cache, jamais dans la liste. */
async function renderCreated(
  deps: InvitationRoutesDeps,
  res: Response,
  created: CreatedInvitation,
): Promise<void> {
  const invitations = await listInvitations(deps.invitations);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(renderInvitationsPage(nonceOf(res), invitations, created).toString());
}

async function create(deps: InvitationRoutesDeps, req: Request, res: Response): Promise<void> {
  const body = CreateBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const assertion = parseAssertion(body.data.assertion);
  if (assertion === undefined) {
    refuseStepUp(res);
    return;
  }
  const admin = adminOf(res);
  const { emailLabel, displayName } = body.data;
  const input = { emailLabel, displayName };
  const stepUp = await verifyStepUp(
    deps.stepUp,
    admin,
    { action: CREATE_ACTION, params: input },
    assertion,
  );
  if (!stepUp.ok) {
    refuseStepUp(res);
    return;
  }
  const created = await createInvitation(deps.invitations, admin, input);
  if (created.ok) {
    await renderCreated(deps, res, created.value);
  } else if (created.error === 'not-admin') {
    res.status(403).json({ error: 'forbidden' });
  } else if (created.error === 'email-taken') {
    res.status(409).json({ error: 'email_taken' });
  } else {
    res.status(400).json({ error: 'invalid_input' });
  }
}

async function revoke(deps: InvitationRoutesDeps, req: Request, res: Response): Promise<void> {
  const body = RevokeBody.safeParse(req.body);
  const invitationId = req.params['id'];
  if (!body.success || typeof invitationId !== 'string') {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  const assertion = parseAssertion(body.data.assertion);
  if (assertion === undefined) {
    refuseStepUp(res);
    return;
  }
  const admin = adminOf(res);
  const stepUp = await verifyStepUp(
    deps.stepUp,
    admin,
    { action: REVOKE_ACTION, params: { invitationId } },
    assertion,
  );
  if (!stepUp.ok) {
    refuseStepUp(res);
    return;
  }
  const revoked = await revokeInvitation(deps.invitations, admin, invitationId);
  if (revoked.ok) {
    res.json({ ok: true });
  } else if (revoked.error === 'not-admin') {
    res.status(403).json({ error: 'forbidden' });
  } else if (revoked.error === 'not-found') {
    res.status(404).json({ error: 'not_found' });
  } else {
    res.status(409).json({ error: 'invitation_final' });
  }
}

/**
 * Routes d'invitation de l'admin (D-06, D-10), toutes derrière une session d'admin. La liste ne
 * montre jamais de code. Création et révocation exigent chacune un step-up lié à l'action et à ses
 * paramètres (le nonce tient lieu de jeton CSRF) : sans assertion valable, 403 et aucune écriture.
 * Aucun de ces actes n'existe comme outil MCP : le code ne transite jamais par le modèle.
 */
export function createInvitationRoutes(deps: InvitationRoutesDeps): Router {
  const router = express.Router();
  const guard = requireAdminSession(deps.sessions);
  const json = express.json({ limit: MAX_BODY });
  router.get('/invitations', guard, (req, res) => showInvitations(deps, req, res));
  router.post('/invitations', guard, json, (req, res) => create(deps, req, res));
  router.post('/invitations/:id/revoke', guard, json, (req, res) => revoke(deps, req, res));
  return router;
}
