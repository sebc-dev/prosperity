import { createHash } from 'node:crypto';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/server';
import type { Clock } from '../../../shared/clock.ts';
import type { Result } from '../../../shared/result.ts';
import type { Principal } from '../domain/member.ts';
import { acceptsSignCounter, challengeFromClientData, passkeyState } from '../domain/passkey.ts';
import { constantTimeEqual } from './secrets.ts';
import type {
  MemberDirectory,
  MemberPasskeys,
  PasskeyStore,
  StepUpStore,
  WebAuthnCeremonies,
} from './ports.ts';

/** Durée de vie d'un nonce de step-up, en minutes : il est consommé dès l'acte qu'il autorise. */
const STEP_UP_TTL_MINUTES = 2;

/**
 * Dépendances du step-up : les cérémonies WebAuthn (UV exigée), les passkeys (propriétaire d'une
 * assertion, compteur), la liste des passkeys d'un membre, les nonces en base et l'origine d'admin,
 * la seule contre laquelle une assertion de step-up est vérifiée.
 */
export interface StepUpDeps {
  readonly ceremonies: WebAuthnCeremonies;
  readonly passkeys: PasskeyStore;
  readonly memberPasskeys: MemberPasskeys;
  readonly directory: MemberDirectory;
  readonly stepUps: StepUpStore;
  readonly clock: Clock;
  readonly adminOrigin: string;
}

/** Paramètres d'un acte tels que la page les envoie : des chaînes, rien d'autre. */
type StepUpParams = Readonly<Record<string, string>>;

/** Acte à confirmer : son action (`invitation.create`) et ses paramètres, liés au nonce. */
export interface StepUpAct {
  readonly action: string;
  readonly params: StepUpParams;
}

type StartStepUpError = 'not-admin' | 'no-passkey';

/** Raisons de refus d'une assertion de step-up ; la couche web les rend toutes par un même 403. */
type VerifyStepUpError =
  | 'not-admin'
  | 'challenge-invalid'
  | 'wrong-member'
  | 'action-mismatch'
  | 'params-mismatch'
  | 'unknown-passkey'
  | 'passkey-disabled'
  | 'passkey-not-owned'
  | 'verification-failed'
  | 'counter-regression';

/**
 * Condensat d'un acte : SHA-256 du JSON canonique des paramètres (clés triées). Deux objets de
 * mêmes entrées, quel que soit l'ordre des clés, donnent le même condensat.
 */
function hashParams(params: StepUpParams): Uint8Array<ArrayBuffer> {
  const sorted = Object.entries(params).sort(([a], [b]) => {
    if (a === b) {
      return 0;
    }
    return a < b ? -1 : 1;
  });
  const canonical = JSON.stringify(Object.fromEntries(sorted));
  return new Uint8Array(createHash('sha256').update(canonical, 'utf8').digest());
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

async function isActiveAdmin(deps: StepUpDeps, actor: Principal): Promise<boolean> {
  const member = await deps.directory.findActiveMember(actor.memberId);
  return member?.role === 'admin';
}

/**
 * Options d'assertion à relayer au navigateur de l'admin pour un acte précis. Le défi est le nonce :
 * aléatoire, stocké 2 minutes avec le membre, l'action et le condensat des paramètres, à usage
 * unique. La demande est limitée aux passkeys actives de l'admin, UV exigée. Le rôle de l'acteur est
 * relu en base : le `Principal` n'est jamais cru.
 */
export async function startStepUp(
  deps: StepUpDeps,
  actor: Principal,
  act: StepUpAct,
): Promise<Result<PublicKeyCredentialRequestOptionsJSON, StartStepUpError>> {
  if (!(await isActiveAdmin(deps, actor))) {
    return { ok: false, error: 'not-admin' };
  }
  const credentialIds = await deps.memberPasskeys.listActiveCredentialIds(actor.memberId);
  if (credentialIds.length === 0) {
    return { ok: false, error: 'no-passkey' };
  }
  const options = await deps.ceremonies.authenticationOptions(credentialIds);
  await deps.stepUps.save({
    nonce: options.challenge,
    memberId: actor.memberId,
    action: act.action,
    paramsHash: hashParams(act.params),
    expiresAt: deps.clock.now().add({ minutes: STEP_UP_TTL_MINUTES }),
  });
  return { ok: true, value: options };
}

/**
 * Consomme le nonce annoncé par `clientDataJSON` et vérifie qu'il a été émis à ce membre, pour cette
 * action et ces paramètres (condensats comparés en temps constant). Rend le nonce, qui est le défi.
 */
async function redeemNonce(
  deps: StepUpDeps,
  actor: Principal,
  act: StepUpAct,
  assertion: AuthenticationResponseJSON,
): Promise<Result<string, VerifyStepUpError>> {
  const nonce = challengeFromClientData(assertion.response.clientDataJSON);
  const grant =
    nonce === undefined ? undefined : await deps.stepUps.consume(nonce, deps.clock.now());
  if (nonce === undefined || grant === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  if (grant.memberId !== actor.memberId) {
    return { ok: false, error: 'wrong-member' };
  }
  if (grant.action !== act.action) {
    return { ok: false, error: 'action-mismatch' };
  }
  if (!constantTimeEqual(toHex(grant.paramsHash), toHex(hashParams(act.params)))) {
    return { ok: false, error: 'params-mismatch' };
  }
  return { ok: true, value: nonce };
}

/**
 * Vérifie l'assertion contre le nonce : passkey active du même membre, vérifiée contre l'origine
 * d'admin avec UV, compteur de signature accepté, usage enregistré.
 */
async function verifyAssertion(
  deps: StepUpDeps,
  actor: Principal,
  nonce: string,
  assertion: AuthenticationResponseJSON,
): Promise<Result<undefined, VerifyStepUpError>> {
  const passkey = await deps.passkeys.findByCredentialId(assertion.id);
  if (passkey === undefined) {
    return { ok: false, error: 'unknown-passkey' };
  }
  if (passkeyState(passkey.disabledAt) === 'disabled') {
    return { ok: false, error: 'passkey-disabled' };
  }
  if (passkey.memberId !== actor.memberId) {
    return { ok: false, error: 'passkey-not-owned' };
  }
  const verification = await deps.ceremonies.verifyAuthentication({
    response: assertion,
    expectedChallenge: nonce,
    expectedOrigin: deps.adminOrigin,
    credential: passkey,
  });
  if (!verification.verified) {
    return { ok: false, error: 'verification-failed' };
  }
  if (!acceptsSignCounter(passkey.counter, verification.newCounter)) {
    return { ok: false, error: 'counter-regression' };
  }
  await deps.passkeys.recordUse(passkey.id, verification.newCounter, deps.clock.now());
  return { ok: true, value: undefined };
}

/**
 * Vérifie l'assertion de step-up d'un acte. Le rôle d'admin est relu en base, puis le nonce annoncé
 * par `clientDataJSON` est consommé **avant** toute autre vérification (une assertion refusée brûle
 * son nonce). Un acte d'admin ne s'exécute qu'après un `ok`.
 */
export async function verifyStepUp(
  deps: StepUpDeps,
  actor: Principal,
  act: StepUpAct,
  assertion: AuthenticationResponseJSON,
): Promise<Result<undefined, VerifyStepUpError>> {
  if (!(await isActiveAdmin(deps, actor))) {
    return { ok: false, error: 'not-admin' };
  }
  const redeemed = await redeemNonce(deps, actor, act, assertion);
  if (!redeemed.ok) {
    return redeemed;
  }
  return verifyAssertion(deps, actor, redeemed.value, assertion);
}
