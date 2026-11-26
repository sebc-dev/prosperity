import { createHash, randomBytes } from 'node:crypto';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Clock } from '../../../shared/clock.ts';
import type { Result } from '../../../shared/result.ts';
import { validateMemberLabels } from '../domain/bootstrap.ts';
import type { MemberLabelsError } from '../domain/bootstrap.ts';
import { CODE_BYTES, formatCode, parseCode } from '../domain/codes.ts';
import { invitationExpiry, invitationState } from '../domain/invitation.ts';
import type { InvitationState } from '../domain/invitation.ts';
import type { Principal } from '../domain/member.ts';
import { challengeExpiry } from '../domain/passkey.ts';
import { consumeAnnouncedChallenge } from './challenge.ts';
import { newPasskey } from './enrolment.ts';
import type {
  ChallengeContext,
  ChallengeStore,
  CodeHash,
  InvitationStore,
  MemberDirectory,
  UnitOfWork,
  WebAuthnCeremonies,
} from './ports.ts';

/** Dépendances des invitations ; `invitations` sert aux lectures, `unitOfWork` aux écritures. */
export interface InvitationDeps {
  readonly ceremonies: WebAuthnCeremonies;
  readonly challenges: ChallengeStore;
  readonly directory: MemberDirectory;
  readonly invitations: InvitationStore;
  readonly unitOfWork: UnitOfWork;
  readonly clock: Clock;
}

export type CreateInvitationError = 'not-admin' | 'email-taken' | MemberLabelsError;

export type RevokeInvitationError =
  | 'not-admin'
  | 'not-found'
  | 'already-consumed'
  | 'already-revoked';

/** Refus unique d'un code expiré, révoqué, consommé ou inconnu : il ne dit jamais laquelle des causes. */
export type CheckCodeError = 'invalid-code' | 'invitation-unusable';

export type RedeemInvitationError =
  | 'challenge-invalid'
  | 'verification-failed'
  | 'invitation-unusable';

/** Invitation vue par un admin : jamais le code ni son condensat. */
export interface InvitationSummary {
  readonly id: string;
  readonly emailLabel: string;
  readonly displayName: string;
  readonly createdAt: Temporal.Instant;
  readonly expiresAt: Temporal.Instant;
  readonly state: InvitationState;
}

function hashCode(canonical: string): CodeHash {
  return new Uint8Array(createHash('sha256').update(canonical, 'utf8').digest());
}

async function isActiveAdmin(deps: InvitationDeps, actor: Principal): Promise<boolean> {
  const member = await deps.directory.findActiveMember(actor.memberId);
  return member?.role === 'admin';
}

/**
 * Crée une invitation pré-attribuée à une étiquette d'email et à un nom affichés (D-06). L'acteur
 * doit être un admin actif, relu en base. Le code (`INV-…`, 80 bits tirés de `randomBytes`) est
 * rendu **une seule fois** ; seul son condensat SHA-256 est stocké, avec une échéance à 7 jours,
 * dans la même transaction que la ligne d'audit `invitation.create`.
 */
export async function createInvitation(
  deps: InvitationDeps,
  actor: Principal,
  input: { readonly emailLabel: string; readonly displayName: string },
): Promise<
  Result<
    { readonly id: string; readonly code: string; readonly expiresAt: Temporal.Instant },
    CreateInvitationError
  >
> {
  if (!(await isActiveAdmin(deps, actor))) {
    return { ok: false, error: 'not-admin' };
  }
  const labels = validateMemberLabels({ displayName: input.displayName, email: input.emailLabel });
  if (!labels.ok) {
    return labels;
  }
  const { displayName, email } = labels.value;
  const now = deps.clock.now();
  const expiresAt = invitationExpiry(now);
  const code = formatCode('INV', randomBytes(CODE_BYTES));
  const id = await deps.unitOfWork.transact(async (tx) => {
    if (await tx.invitations.isEmailTaken(email)) {
      return undefined;
    }
    const created = await tx.invitations.create({
      codeHash: hashCode(code),
      emailLabel: email,
      displayName,
      createdBy: actor.memberId,
      createdAt: now,
      expiresAt,
    });
    await tx.audit.append({
      occurredAt: now,
      actor: { kind: 'member', memberId: actor.memberId },
      action: 'invitation.create',
      details: { invitationId: created.id, emailLabel: email },
    });
    return created.id;
  });
  return id === undefined
    ? { ok: false, error: 'email-taken' }
    : { ok: true, value: { id, code, expiresAt } };
}

/** Invitations connues avec leur état à l'instant courant, sans code ni condensat. */
export async function listInvitations(
  deps: Pick<InvitationDeps, 'invitations' | 'clock'>,
): Promise<readonly InvitationSummary[]> {
  const now = deps.clock.now();
  const records = await deps.invitations.list();
  return records.map((record) => ({
    id: record.id,
    emailLabel: record.emailLabel,
    displayName: record.displayName,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    state: invitationState(record, now),
  }));
}

/**
 * Révoque une invitation (admin actif seulement). Une invitation déjà consommée ou déjà révoquée
 * est refusée. La ligne d'audit `invitation.revoke` est écrite dans la transaction de l'effet.
 */
export async function revokeInvitation(
  deps: InvitationDeps,
  actor: Principal,
  invitationId: string,
): Promise<Result<{ readonly id: string }, RevokeInvitationError>> {
  if (!(await isActiveAdmin(deps, actor))) {
    return { ok: false, error: 'not-admin' };
  }
  const now = deps.clock.now();
  return deps.unitOfWork.transact(async (tx) => {
    if (await tx.invitations.revoke(invitationId, actor.memberId, now)) {
      await tx.audit.append({
        occurredAt: now,
        actor: { kind: 'member', memberId: actor.memberId },
        action: 'invitation.revoke',
        details: { invitationId },
      });
      return { ok: true, value: { id: invitationId } };
    }
    const found = await tx.invitations.findById(invitationId);
    if (found === undefined) {
      return { ok: false, error: 'not-found' };
    }
    return {
      ok: false,
      error: found.consumedAt === undefined ? 'already-revoked' : 'already-consumed',
    };
  });
}

/** Contexte du défi d'enrôlement d'une invitation : jamais le code, seulement son condensat. */
interface RedeemContext {
  readonly memberId: string;
  readonly codeHash: CodeHash;
}

const HASH_HEX = /^[0-9a-f]{64}$/u;

function redeemContextOf(context: ChallengeContext): RedeemContext | undefined {
  const { flow, memberId, codeHash } = context;
  if (flow !== 'invitation' || typeof memberId !== 'string') {
    return undefined;
  }
  if (typeof codeHash !== 'string' || !HASH_HEX.test(codeHash)) {
    return undefined;
  }
  return { memberId, codeHash: new Uint8Array(Buffer.from(codeHash, 'hex')) };
}

/**
 * Contrôle un code saisi sans le consommer. Un code inutilisable (inconnu, expiré, révoqué ou
 * consommé) rend le même refus `invitation-unusable`. Sinon : options d'enrôlement à relayer au
 * navigateur, pour un identifiant de membre réservé d'avance ; le défi (5 minutes, usage unique)
 * porte cet identifiant et le condensat du code.
 */
export async function checkCode(
  deps: InvitationDeps,
  code: string,
): Promise<Result<PublicKeyCredentialCreationOptionsJSON, CheckCodeError>> {
  const parsed = parseCode(code);
  if (!parsed.ok || parsed.value.kind !== 'INV') {
    return { ok: false, error: 'invalid-code' };
  }
  const codeHash = hashCode(parsed.value.canonical);
  const now = deps.clock.now();
  const invitation = await deps.invitations.findByCodeHash(codeHash);
  if (invitation === undefined || invitationState(invitation, now) !== 'usable') {
    return { ok: false, error: 'invitation-unusable' };
  }
  const memberId = await deps.unitOfWork.reserveMemberId();
  const options = await deps.ceremonies.registrationOptions({
    memberId,
    userName: invitation.emailLabel,
    displayName: invitation.displayName,
    existingCredentialIds: [],
  });
  await deps.challenges.save({
    challenge: options.challenge,
    purpose: 'registration',
    context: { flow: 'invitation', memberId, codeHash: Buffer.from(codeHash).toString('hex') },
    expiresAt: challengeExpiry(now),
  });
  return { ok: true, value: options };
}

/**
 * Finalise l'invitation : consomme le défi (avant toute autre vérification), vérifie l'enrôlement
 * contre `expectedOrigin` (l'origine publique), puis crée en **une** transaction : consommation
 * atomique de l'invitation (0 ligne : `invitation-unusable`, rien n'est écrit), membre `member` avec
 * l'email-étiquette et le nom de l'invitation, passkey et audit `invitation.consume`. Si
 * l'enrôlement est refusé, l'invitation reste intacte.
 */
export async function redeemInvitation(
  deps: InvitationDeps,
  response: RegistrationResponseJSON,
  expectedOrigin: string,
): Promise<Result<{ readonly memberId: string }, RedeemInvitationError>> {
  const now = deps.clock.now();
  const issued = await consumeAnnouncedChallenge(
    deps.challenges,
    response.response.clientDataJSON,
    'registration',
    now,
  );
  const context = issued === undefined ? undefined : redeemContextOf(issued.context);
  if (issued === undefined || context === undefined) {
    return { ok: false, error: 'challenge-invalid' };
  }
  const verification = await deps.ceremonies.verifyRegistration({
    response,
    expectedChallenge: issued.challenge,
    expectedOrigin,
  });
  if (!verification.verified) {
    return { ok: false, error: 'verification-failed' };
  }
  const { memberId, codeHash } = context;
  const consumed = await deps.unitOfWork.transact(async (tx) => {
    const invitation = await tx.invitations.consume(codeHash, memberId, now);
    if (invitation === undefined) {
      return false;
    }
    await tx.createMember({
      id: memberId,
      displayName: invitation.displayName,
      email: invitation.emailLabel,
      role: 'member',
      createdAt: now,
    });
    await tx.addPasskey(newPasskey(memberId, verification, now));
    await tx.audit.append({
      occurredAt: now,
      actor: { kind: 'member', memberId },
      action: 'invitation.consume',
      targetMemberId: memberId,
      details: { invitationId: invitation.id },
    });
    return true;
  });
  return consumed ? { ok: true, value: { memberId } } : { ok: false, error: 'invitation-unusable' };
}
