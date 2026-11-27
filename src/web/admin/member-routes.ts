import express from 'express';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  issueReattachmentLink,
  promoteMember,
  revokeMember,
} from '../../modules/identity/public.ts';
import type {
  GovernanceDeps,
  IssueLinkError,
  Principal,
  ReattachmentDeps,
} from '../../modules/identity/public.ts';
import { nonceOf } from './admin-headers.ts';
import { renderCreatedLinkPage } from './pages/members-page.ts';
import { requireAdminSession } from './session-routes.ts';
import { confirmStepUp } from './stepup-routes.ts';
import type { AdminActDeps } from './stepup-routes.ts';

/**
 * Dépendances des actes sur les membres : la garde, le step-up, les transactions de gouvernance et
 * les services de rattachement (lien de nouvel appareil, réactivation).
 */
export interface MemberRoutesDeps extends AdminActDeps {
  readonly governance: GovernanceDeps;
  readonly reattachments: ReattachmentDeps;
}

const MAX_BODY = '32kb';

const ActBody = z.object({ assertion: z.unknown().optional() });

/** Durée du lien en heures, en chiffres seulement : la chaîne signée par le step-up est celle lue ici. */
const LinkBody = z.object({
  hours: z.string().regex(/^\d{1,3}$/u),
  assertion: z.unknown().optional(),
});

/** Actions de step-up de l'émission d'un lien de rattachement et de la réactivation (D-08, D-12). */
const ISSUE_LINK_ACTION = 'reattachment.issue';
const REACTIVATE_ACTION = 'member.reactivate';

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

/** Un acte sur un membre : le corps attendu, son action de step-up et les paramètres qu'elle lie. */
interface MemberAct<Body> {
  readonly schema: z.ZodType<Body>;
  readonly action: string;
  readonly paramsOf: (body: Body, memberId: string) => Record<string, string>;
}

/** L'admin dont le step-up est vérifié pour cet acte, la cible de l'URL et le corps validé. */
interface Authorised<Body> {
  readonly admin: Principal;
  readonly memberId: string;
  readonly body: Body;
}

/**
 * Prélude commun des actes : corps et identifiant valides (400 sinon), puis step-up lié à l'action et
 * à ses paramètres (403 sinon). Rend `undefined` quand la réponse a déjà été envoyée : l'appelant
 * n'écrit alors rien.
 */
async function authorised<Body extends { readonly assertion?: unknown }>(
  deps: MemberRoutesDeps,
  req: Request,
  res: Response,
  act: MemberAct<Body>,
): Promise<Authorised<Body> | undefined> {
  const body = act.schema.safeParse(req.body);
  const memberId = req.params['id'];
  if (!body.success || typeof memberId !== 'string') {
    res.status(400).json({ error: 'invalid_request' });
    return undefined;
  }
  const admin = await confirmStepUp(
    deps,
    res,
    { action: act.action, params: act.paramsOf(body.data, memberId) },
    body.data.assertion,
  );
  return admin === undefined ? undefined : { admin, memberId, body: body.data };
}

/** Acte lié au seul identifiant de la cible (révocation, promotion, réactivation). */
function memberAct(action: string): MemberAct<z.infer<typeof ActBody>> {
  return { schema: ActBody, action, paramsOf: (_body, memberId) => ({ memberId }) };
}

async function perform<Reason extends string>(
  deps: MemberRoutesDeps,
  act: GovernanceAct<Reason>,
  req: Request,
  res: Response,
): Promise<void> {
  const allowed = await authorised(deps, req, res, memberAct(act.action));
  if (allowed === undefined) {
    return;
  }
  const outcome = await act.run(deps.governance, allowed.admin, allowed.memberId);
  if (outcome.ok) {
    res.json({ ok: true });
    return;
  }
  const refusal = act.refusals[outcome.error];
  res.status(refusal.status).json({ error: refusal.error });
}

const LINK_REFUSALS: Readonly<Record<IssueLinkError, Refusal>> = {
  'not-admin': { status: 403, error: 'forbidden' },
  'not-found': { status: 404, error: 'not_found' },
  'invalid-duration': { status: 400, error: 'invalid_duration' },
  'member-revoked': { status: 409, error: 'member_revoked' },
  'member-active': { status: 409, error: 'member_active' },
};

/**
 * Émet le lien et rend la page qui l'affiche une seule fois (jamais mise en cache). Le step-up a déjà
 * été vérifié : l'émission relit de toute façon le rôle de l'admin en base.
 */
async function issueLink(
  deps: MemberRoutesDeps,
  res: Response,
  admin: Principal,
  request: {
    readonly memberId: string;
    readonly purpose: 'new_device' | 'reactivation';
    readonly hours?: number;
  },
): Promise<void> {
  const { memberId, purpose, hours } = request;
  const issued = await issueReattachmentLink(
    deps.reattachments,
    { kind: 'member', actor: admin },
    memberId,
    { purpose, ...(hours === undefined ? {} : { hours }) },
  );
  if (!issued.ok) {
    const refusal = LINK_REFUSALS[issued.error];
    res.status(refusal.status).json({ error: refusal.error });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res
    .type('html')
    .send(renderCreatedLinkPage(nonceOf(res), { ...issued.value, purpose }).toString());
}

/** Le lien de nouvel appareil lie aussi la durée choisie : changer la durée change l'acte signé. */
const ISSUE_LINK: MemberAct<z.infer<typeof LinkBody>> = {
  schema: LinkBody,
  action: ISSUE_LINK_ACTION,
  paramsOf: (body, memberId) => ({ memberId, hours: body.hours }),
};

/** `POST /members/:id/reattachment-link` : lien pour un nouvel appareil d'un membre actif, durée choisie. */
async function reattachmentLink(
  deps: MemberRoutesDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const allowed = await authorised(deps, req, res, ISSUE_LINK);
  if (allowed !== undefined) {
    const { admin, memberId, body } = allowed;
    await issueLink(deps, res, admin, {
      memberId,
      purpose: 'new_device',
      hours: Number.parseInt(body.hours, 10),
    });
  }
}

/** `POST /members/:id/reactivate` : lien de réactivation (durée par défaut) pour un membre révoqué. */
async function reactivate(deps: MemberRoutesDeps, req: Request, res: Response): Promise<void> {
  const allowed = await authorised(deps, req, res, memberAct(REACTIVATE_ACTION));
  if (allowed !== undefined) {
    await issueLink(deps, res, allowed.admin, {
      memberId: allowed.memberId,
      purpose: 'reactivation',
    });
  }
}

/**
 * Actes sur les membres (D-12), derrière une session d'admin. Chaque acte, révocation ou
 * promotion, émission d'un lien de rattachement ou réactivation, est séparé et exige un step-up lié à son action et à l'identifiant de la cible (le
 * nonce tient lieu de jeton CSRF) : sans assertion valable, 403 et aucune écriture. Aucun de ces
 * actes n'existe comme outil MCP.
 */
export function createMemberRoutes(deps: MemberRoutesDeps): Router {
  const router = express.Router();
  const guard = requireAdminSession(deps.sessions);
  const json = express.json({ limit: MAX_BODY });
  router.post('/members/:id/revoke', guard, json, (req, res) => perform(deps, REVOKE, req, res));
  router.post('/members/:id/promote', guard, json, (req, res) => perform(deps, PROMOTE, req, res));
  router.post('/members/:id/reattachment-link', guard, json, (req, res) =>
    reattachmentLink(deps, req, res),
  );
  router.post('/members/:id/reactivate', guard, json, (req, res) => reactivate(deps, req, res));
  return router;
}
