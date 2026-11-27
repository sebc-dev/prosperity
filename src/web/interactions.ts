import express from 'express';
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import type Provider from 'oidc-provider';
import { z } from 'zod';
import {
  checkCode,
  checkReattachmentCode,
  finishPasskeyLogin,
  parseCode,
  redeemCodeEnrolment,
  startPasskeyLogin,
} from '../modules/identity/public.ts';
import type {
  InvitationDeps,
  PasskeyLoginDeps,
  ReattachmentDeps,
} from '../modules/identity/public.ts';
import { parseAssertion } from './assertion-body.ts';
import type { SafeHtml } from './html.ts';
import { renderConsentPage } from './pages/consent-page.ts';
import { renderLoginPage } from './pages/login-page.ts';
import { parseRegistration } from './registration-body.ts';

const MAX_BODY = '16kb';

type Interaction = Awaited<ReturnType<Provider['interactionDetails']>>;

/** Dépendances des routes d'interaction. */
export interface InteractionDeps {
  readonly provider: Pick<Provider, 'interactionDetails' | 'interactionResult' | 'Grant'>;
  /** Origine publique : la seule origine acceptée sur les POST et attendue dans l'assertion. */
  readonly publicOrigin: string;
  readonly passkeyLogin: PasskeyLoginDeps;
  /** Services d'invitation : contrôle du code puis consommation à l'enrôlement (D-07). */
  readonly invitations: InvitationDeps;
  /** Services de rattachement : nouvel appareil et réactivation, par la même saisie de code (D-08, D-12). */
  readonly reattachments: ReattachmentDeps;
}

/** Taille maximale d'un code saisi : bien au-dessus d'un `INV-XXXX-XXXX-XXXX-XXXX`, bien en dessous d'un abus. */
const MAX_CODE_LENGTH = 64;

/** Le code saisi : une chaîne bornée, ou rien. */
const CodeBody = z.object({ code: z.string().min(1).max(MAX_CODE_LENGTH) });

const MissingScopes = z.object({
  missingOIDCScope: z.array(z.string()).optional(),
  missingOIDCClaims: z.array(z.string()).optional(),
  missingResourceScopes: z.record(z.string(), z.array(z.string())).optional(),
});

function nonceOf(res: Response): string {
  const nonce: unknown = res.locals['cspNonce'];
  if (typeof nonce !== 'string') {
    throw new Error('nonce CSP absent : le middleware des pages n est pas monté');
  }
  return nonce;
}

function refuse(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}

/**
 * Un POST d'interaction vient de la page servie par cette origine : `Origin` égal à l'origine
 * publique et `Sec-Fetch-Site: same-origin`, les deux exigés (T-02-20).
 */
function sameOriginOnly(publicOrigin: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.get('origin') !== publicOrigin || req.get('sec-fetch-site') !== 'same-origin') {
      refuse(res, 403, 'forbidden_origin');
      return;
    }
    next();
  };
}

/** Interaction en cours, liée au cookie du navigateur et à l'identifiant de l'URL, au prompt attendu. */
async function interactionFor(
  deps: InteractionDeps,
  req: Request,
  res: Response,
): Promise<Interaction | undefined> {
  const interaction = await deps.provider.interactionDetails(req, res);
  return interaction.uid === req.params['uid'] ? interaction : undefined;
}

/** Ce que le prompt de consentement signale comme manquant ; rien si la forme est inattendue. */
function missingOf(interaction: Interaction): z.infer<typeof MissingScopes> {
  const missing = MissingScopes.safeParse(interaction.prompt.details);
  return missing.success ? missing.data : {};
}

function consentView(interaction: Interaction): { clientHostname: string; scopes: string[] } {
  const detail = missingOf(interaction);
  const redirectUri = interaction.params['redirect_uri'];
  return {
    clientHostname:
      typeof redirectUri === 'string' ? (URL.parse(redirectUri)?.hostname ?? '?') : '?',
    scopes: [
      ...(detail.missingOIDCScope ?? []),
      ...Object.values(detail.missingResourceScopes ?? {}).flat(),
    ],
  };
}

function page(res: Response, content: SafeHtml): void {
  res.type('html').send(content.toString());
}

async function showInteraction(deps: InteractionDeps, req: Request, res: Response): Promise<void> {
  const interaction = await interactionFor(deps, req, res);
  const context = { nonce: nonceOf(res), uid: interaction?.uid ?? '' };
  if (interaction?.prompt.name === 'login') {
    page(res, renderLoginPage(context));
  } else if (interaction?.prompt.name === 'consent') {
    page(res, renderConsentPage(context, consentView(interaction)));
  } else {
    refuse(res, 400, 'invalid_request');
  }
}

async function passkeyOptions(deps: InteractionDeps, req: Request, res: Response): Promise<void> {
  const interaction = await interactionFor(deps, req, res);
  if (interaction?.prompt.name !== 'login') {
    refuse(res, 400, 'invalid_request');
    return;
  }
  res.json(await startPasskeyLogin(deps.passkeyLogin));
}

/** Clôt le login de l'interaction sans session persistante (`remember: false`, D-15) et rend `{ redirectTo }`. */
async function completeLogin(
  deps: InteractionDeps,
  req: Request,
  res: Response,
  accountId: string,
): Promise<void> {
  const redirectTo = await deps.provider.interactionResult(
    req,
    res,
    { login: { accountId, remember: false } },
    { mergeWithLastSubmission: true },
  );
  res.json({ redirectTo });
}

/**
 * Vérifie l'assertion puis clôt le login sans session persistante (`remember: false`, D-15). Le
 * refus est volontairement grossier : aucune raison n'est renvoyée au navigateur.
 */
async function passkeyVerify(deps: InteractionDeps, req: Request, res: Response): Promise<void> {
  const interaction = await interactionFor(deps, req, res);
  const assertion = parseAssertion(req.body);
  if (interaction?.prompt.name !== 'login' || assertion === undefined) {
    refuse(res, 400, 'invalid_request');
    return;
  }
  const outcome = await finishPasskeyLogin(deps.passkeyLogin, assertion, deps.publicOrigin);
  if (!outcome.ok) {
    refuse(res, 401, 'authentication_failed');
    return;
  }
  await completeLogin(deps, req, res, outcome.value.memberId);
}

/**
 * Refus unique d'un code inutilisable : même statut, même corps, quelle que soit la cause (inconnu,
 * mal formé, expiré, révoqué, consommé) ; la cause n'est jamais ni renvoyée ni journalisée (T-02-37).
 */
function refuseInvitation(res: Response): void {
  refuse(res, 400, 'invitation_unusable');
}

/**
 * Contrôle un code sans le consommer et rend les options d'enrôlement de la passkey. Le préfixe
 * analysé aiguille : `ATT` vers le rattachement, tout le reste vers les invitations (qui refusent un
 * code mal formé). Le code n'est ni journalisé ni conservé : seul son condensat entre dans le défi.
 */
async function codeCheck(deps: InteractionDeps, req: Request, res: Response): Promise<void> {
  const interaction = await interactionFor(deps, req, res);
  const body = CodeBody.safeParse(req.body);
  if (interaction?.prompt.name !== 'login' || !body.success) {
    refuse(res, 400, 'invalid_request');
    return;
  }
  const { code } = body.data;
  const parsed = parseCode(code);
  const checked =
    parsed.ok && parsed.value.kind === 'ATT'
      ? await checkReattachmentCode(deps.reattachments, code)
      : await checkCode(deps.invitations, code);
  if (!checked.ok) {
    refuseInvitation(res);
    return;
  }
  res.json(checked.value);
}

/**
 * Vérifie l'enrôlement, consomme le code en une transaction (invitation : création du membre ;
 * rattachement : passkey ajoutée au membre existant, réactivé si besoin) selon le flux que porte le
 * défi, puis clôt le login du
 * membre (`remember: false`, D-15). Un défi périmé, un code devenu inutilisable et un code concurrent
 * déjà consommé rendent le refus unique ; un enrôlement refusé par le navigateur ou l'authentificateur
 * laisse le code intact.
 */
async function codeRegister(deps: InteractionDeps, req: Request, res: Response): Promise<void> {
  const interaction = await interactionFor(deps, req, res);
  const registration = parseRegistration(req.body);
  if (interaction?.prompt.name !== 'login' || registration === undefined) {
    refuse(res, 400, 'invalid_request');
    return;
  }
  const outcome = await redeemCodeEnrolment(
    { invitations: deps.invitations, reattachments: deps.reattachments },
    registration,
    deps.publicOrigin,
  );
  if (!outcome.ok) {
    if (outcome.error === 'verification-failed') {
      refuse(res, 400, 'registration_failed');
    } else {
      refuseInvitation(res);
    }
    return;
  }
  await completeLogin(deps, req, res, outcome.value.memberId);
}

/** Grant du consentement : tout ce que le prompt signale comme manquant est accordé, rien d'autre. */
async function grantConsent(deps: InteractionDeps, interaction: Interaction): Promise<string> {
  const accountId = interaction.session?.accountId;
  const clientId = interaction.params['client_id'];
  if (accountId === undefined || typeof clientId !== 'string') {
    throw new Error('interaction de consentement sans compte ou sans client');
  }
  const existing =
    interaction.grantId === undefined
      ? undefined
      : await deps.provider.Grant.find(interaction.grantId);
  const grant = existing ?? new deps.provider.Grant({ accountId, clientId });
  const detail = missingOf(interaction);
  if (detail.missingOIDCScope !== undefined) {
    grant.addOIDCScope(detail.missingOIDCScope);
  }
  if (detail.missingOIDCClaims !== undefined) {
    grant.addOIDCClaims(detail.missingOIDCClaims);
  }
  for (const [indicator, scopes] of Object.entries(detail.missingResourceScopes ?? {})) {
    grant.addResourceScope(indicator, scopes);
  }
  return grant.save();
}

async function consent(deps: InteractionDeps, req: Request, res: Response): Promise<void> {
  const interaction = await interactionFor(deps, req, res);
  if (interaction?.prompt.name !== 'consent') {
    refuse(res, 400, 'invalid_request');
    return;
  }
  const grantId = await grantConsent(deps, interaction);
  const redirectTo = await deps.provider.interactionResult(
    req,
    res,
    { consent: interaction.grantId === undefined ? { grantId } : {} },
    { mergeWithLastSubmission: true },
  );
  res.json({ redirectTo });
}

async function abort(deps: InteractionDeps, req: Request, res: Response): Promise<void> {
  const interaction = await interactionFor(deps, req, res);
  if (interaction === undefined) {
    refuse(res, 400, 'invalid_request');
    return;
  }
  const redirectTo = await deps.provider.interactionResult(
    req,
    res,
    { error: 'access_denied', error_description: 'refus de l utilisateur' },
    { mergeWithLastSubmission: false },
  );
  res.json({ redirectTo });
}

/**
 * Routes `/interaction/:uid…` (à monter sous `/interaction`) : page de login ou de consentement
 * selon le prompt, options et vérification de la passkey, entrée par code (invitation ou rattachement : contrôle
 * puis enrôlement), consentement, refus. Les réponses des POST
 * sont du JSON `{ redirectTo }` : la page navigue elle-même, un `<form>` suivrait une redirection
 * vers claude.ai que la CSP `form-action 'self'` bloque. Le corps JSON n'est lu que sur ces routes.
 */
export function createInteractionRoutes(deps: InteractionDeps): Router {
  const router = express.Router();
  const post = express.json({ limit: MAX_BODY });
  const guard = sameOriginOnly(deps.publicOrigin);
  router.get('/:uid', (req, res) => showInteraction(deps, req, res));
  router.post('/:uid/passkey/options', guard, post, (req, res) => passkeyOptions(deps, req, res));
  router.post('/:uid/passkey/verify', guard, post, (req, res) => passkeyVerify(deps, req, res));
  router.post('/:uid/code/check', guard, post, (req, res) => codeCheck(deps, req, res));
  router.post('/:uid/code/register', guard, post, (req, res) => codeRegister(deps, req, res));
  router.post('/:uid/consent', guard, post, (req, res) => consent(deps, req, res));
  router.post('/:uid/abort', guard, post, (req, res) => abort(deps, req, res));
  return router;
}
