import { randomBytes } from 'node:crypto';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Clock } from '../../../shared/clock.ts';
import type { Result } from '../../../shared/result.ts';
import { CODE_BYTES, formatCode, parseCode } from '../domain/codes.ts';
import type { Principal } from '../domain/member.ts';
import { oneTimeCodeState } from '../domain/one-time-code.ts';
import { challengeExpiry } from '../domain/passkey.ts';
import {
  REATTACHMENT_DEFAULT_HOURS,
  decideLinkPurpose,
  linkExpiry,
  validateLinkDuration,
} from '../domain/reattachment.ts';
import type {
  LinkDurationError,
  LinkOrigin,
  LinkPurpose,
  LinkPurposeError,
} from '../domain/reattachment.ts';
import { consumeAnnouncedChallenge } from './challenge.ts';
import { hashCode, hashFromHex } from './code-hash.ts';
import { newPasskey } from './enrolment.ts';
import type { CheckCodeError, RedeemInvitationError } from './invitations.ts';
import type {
  ChallengeContext,
  ChallengeStore,
  CodeHash,
  MemberDirectory,
  MemberPasskeys,
  ReattachmentStore,
  ReattachmentTransaction,
  ReattachmentUnitOfWork,
  WebAuthnCeremonies,
} from './ports.ts';

/** Dépendances du rattachement ; `reattachments` sert aux lectures, `unitOfWork` aux écritures. */
export interface ReattachmentDeps {
  readonly ceremonies: WebAuthnCeremonies;
  readonly challenges: ChallengeStore;
  readonly directory: MemberDirectory;
  readonly passkeys: MemberPasskeys;
  readonly reattachments: ReattachmentStore;
  readonly unitOfWork: ReattachmentUnitOfWork;
  readonly clock: Clock;
}

/** Qui émet ou révoque un lien : un admin (relu en base) ou la commande de secours (D-13). */
export type LinkIssuer =
  | { readonly kind: 'member'; readonly actor: Principal }
  | { readonly kind: 'cli' };

export type IssueLinkError = 'not-admin' | 'not-found' | LinkDurationError | LinkPurposeError;

export type RevokeLinkError = 'not-admin' | 'not-found' | 'already-consumed' | 'already-revoked';

/** Mêmes refus que les invitations : un lien inutilisable ne dit jamais pourquoi. */
export type CheckReattachmentError = CheckCodeError;

export type RedeemReattachmentError = RedeemInvitationError;

const UNUSABLE = { ok: false, error: 'invitation-unusable' } as const;

async function mayAct(deps: ReattachmentDeps, issuer: LinkIssuer): Promise<boolean> {
  if (issuer.kind === 'cli') {
    return true;
  }
  const member = await deps.directory.findActiveMember(issuer.actor.memberId);
  return member?.role === 'admin';
}

function auditActorOf(issuer: LinkIssuer) {
  return issuer.kind === 'cli'
    ? ({ kind: 'cli' } as const)
    : ({ kind: 'member', memberId: issuer.actor.memberId } as const);
}

function originOf(issuer: LinkIssuer): LinkOrigin {
  return issuer.kind === 'cli' ? 'cli' : 'admin_page';
}

/**
 * Émet un lien de rattachement pour un membre (D-08, D-12). L'émetteur est un admin actif relu en
 * base, ou la commande de secours. `new_device` vaut pour un membre actif, `reactivation` pour un
 * membre révoqué ; la durée est de 24 h par défaut (1 h à 7 j). Le code (`ATT-…`, 80 bits tirés de
 * `randomBytes`) est rendu **une seule fois** ; seul son condensat SHA-256 est stocké, dans la même
 * transaction que la ligne d'audit `reattachment.issue`.
 */
export async function issueReattachmentLink(
  deps: ReattachmentDeps,
  issuer: LinkIssuer,
  memberId: string,
  input: { readonly purpose: LinkPurpose; readonly hours?: number },
): Promise<
  Result<
    { readonly id: string; readonly code: string; readonly expiresAt: Temporal.Instant },
    IssueLinkError
  >
> {
  if (!(await mayAct(deps, issuer))) {
    return { ok: false, error: 'not-admin' };
  }
  const duration = validateLinkDuration(input.hours ?? REATTACHMENT_DEFAULT_HOURS);
  if (!duration.ok) {
    return duration;
  }
  const now = deps.clock.now();
  const expiresAt = linkExpiry(now, duration.value);
  const code = formatCode('ATT', randomBytes(CODE_BYTES));
  return deps.unitOfWork.transact(async (tx) => {
    const member = await tx.reattachments.findMember(memberId);
    if (member === undefined) {
      return { ok: false, error: 'not-found' } as const;
    }
    const purpose = decideLinkPurpose(member.status, input.purpose);
    if (!purpose.ok) {
      return purpose;
    }
    const created = await tx.reattachments.create({
      codeHash: hashCode(code),
      memberId,
      issuedBy: issuer.kind === 'cli' ? undefined : issuer.actor.memberId,
      issuedVia: originOf(issuer),
      purpose: purpose.value,
      createdAt: now,
      expiresAt,
    });
    await tx.audit.append({
      occurredAt: now,
      actor: auditActorOf(issuer),
      action: 'reattachment.issue',
      targetMemberId: memberId,
      details: { linkId: created.id, purpose: purpose.value, issuedVia: originOf(issuer) },
    });
    return { ok: true, value: { id: created.id, code, expiresAt } } as const;
  });
}

/**
 * Révoque un lien (admin actif ou commande de secours). Un lien déjà consommé ou déjà révoqué est
 * refusé. La ligne d'audit `reattachment.revoke` est écrite dans la transaction de l'effet.
 */
export async function revokeReattachmentLink(
  deps: ReattachmentDeps,
  issuer: LinkIssuer,
  linkId: string,
): Promise<Result<{ readonly id: string }, RevokeLinkError>> {
  if (!(await mayAct(deps, issuer))) {
    return { ok: false, error: 'not-admin' };
  }
  const now = deps.clock.now();
  return deps.unitOfWork.transact(async (tx) => {
    if (await tx.reattachments.revoke(linkId, now)) {
      await tx.audit.append({
        occurredAt: now,
        actor: auditActorOf(issuer),
        action: 'reattachment.revoke',
        details: { linkId },
      });
      return { ok: true, value: { id: linkId } } as const;
    }
    const found = await tx.reattachments.findById(linkId);
    if (found === undefined) {
      return { ok: false, error: 'not-found' } as const;
    }
    const error = found.consumedAt === undefined ? 'already-revoked' : 'already-consumed';
    return { ok: false, error } as const;
  });
}

/** Contexte du défi d'enrôlement d'un lien : jamais le code, seulement son condensat. */
interface RedeemContext {
  readonly memberId: string;
  readonly codeHash: CodeHash;
  readonly purpose: LinkPurpose;
}

function purposeOf(value: unknown): LinkPurpose | undefined {
  return value === 'new_device' || value === 'reactivation' ? value : undefined;
}

function redeemContextOf(context: ChallengeContext): RedeemContext | undefined {
  const { flow, memberId } = context;
  const codeHash = hashFromHex(context['codeHash']);
  const purpose = purposeOf(context['purpose']);
  if (flow !== 'reattachment' || typeof memberId !== 'string') {
    return undefined;
  }
  return codeHash === undefined || purpose === undefined
    ? undefined
    : { memberId, codeHash, purpose };
}

/**
 * Contrôle un code saisi sans le consommer. Un code inutilisable (inconnu, expiré, révoqué ou
 * consommé, ou dont l'objet ne correspond plus à l'état du membre) rend le même refus
 * `invitation-unusable`. Sinon : options d'enrôlement à relayer au navigateur, pour le **membre
 * existant** (`userID` = son identifiant, passkeys actives exclues) ; le défi (5 minutes, usage
 * unique) porte l'identifiant du membre, le condensat du code et l'objet du lien.
 */
export async function checkReattachmentCode(
  deps: ReattachmentDeps,
  code: string,
): Promise<Result<PublicKeyCredentialCreationOptionsJSON, CheckReattachmentError>> {
  const parsed = parseCode(code);
  if (!parsed.ok || parsed.value.kind !== 'ATT') {
    return { ok: false, error: 'invalid-code' };
  }
  const codeHash = hashCode(parsed.value.canonical);
  const now = deps.clock.now();
  const link = await deps.reattachments.findByCodeHash(codeHash);
  if (link === undefined || oneTimeCodeState(link, now) !== 'usable') {
    return UNUSABLE;
  }
  const member = await deps.reattachments.findMember(link.memberId);
  if (member === undefined || !decideLinkPurpose(member.status, link.purpose).ok) {
    return UNUSABLE;
  }
  const options = await deps.ceremonies.registrationOptions({
    memberId: member.id,
    userName: member.email,
    displayName: member.displayName,
    existingCredentialIds: await deps.passkeys.listActiveCredentialIds(member.id),
  });
  await deps.challenges.save({
    challenge: options.challenge,
    purpose: 'registration',
    context: {
      flow: 'reattachment',
      memberId: member.id,
      codeHash: Buffer.from(codeHash).toString('hex'),
      purpose: link.purpose,
    },
    expiresAt: challengeExpiry(now),
  });
  return { ok: true, value: options };
}

/** Écritures de la consommation d'un lien (membre verrouillé, état et lien déjà vérifiés). */
async function applyLink(
  tx: ReattachmentTransaction,
  input: {
    readonly memberId: string;
    readonly purpose: LinkPurpose;
    readonly linkId: string;
    readonly passkey: ReturnType<typeof newPasskey>;
    readonly now: Temporal.Instant;
  },
): Promise<void> {
  const { memberId, purpose, linkId, passkey, now } = input;
  if (purpose === 'reactivation') {
    await tx.reattachments.reactivate(memberId);
  }
  await tx.addPasskey(passkey);
  await tx.audit.append({
    occurredAt: now,
    actor: { kind: 'member', memberId },
    action: 'reattachment.consume',
    targetMemberId: memberId,
    details: { linkId, purpose },
  });
  if (purpose === 'reactivation') {
    await tx.audit.append({
      occurredAt: now,
      actor: { kind: 'member', memberId },
      action: 'member.reactivate',
      targetMemberId: memberId,
      details: { linkId },
    });
  }
}

/**
 * Finalise le rattachement : consomme le défi (avant toute autre vérification), vérifie
 * l'enrôlement contre `expectedOrigin` (l'origine publique), puis, en **une** transaction : verrou du
 * membre, objet du lien confronté à son état actuel, consommation atomique du lien (0 ligne :
 * `invitation-unusable`, rien n'est écrit), réactivation si l'objet est `reactivation`, passkey
 * ajoutée au **même** membre (son identité et son rôle ne changent pas) et audits. Si l'enrôlement
 * est refusé, le lien reste intact. Les anciennes passkeys d'un membre réactivé restent désactivées.
 */
export async function redeemReattachmentLink(
  deps: ReattachmentDeps,
  response: RegistrationResponseJSON,
  expectedOrigin: string,
): Promise<Result<{ readonly memberId: string }, RedeemReattachmentError>> {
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
  const { memberId, codeHash, purpose } = context;
  const consumed = await deps.unitOfWork.transact(async (tx) => {
    const member = await tx.reattachments.lockMember(memberId);
    if (member === undefined || !decideLinkPurpose(member.status, purpose).ok) {
      return false;
    }
    const link = await tx.reattachments.consume(codeHash, memberId, now);
    if (link === undefined) {
      return false;
    }
    const passkey = newPasskey(memberId, verification, now);
    await applyLink(tx, { memberId, purpose: link.purpose, linkId: link.id, passkey, now });
    return true;
  });
  return consumed ? { ok: true, value: { memberId } } : UNUSABLE;
}
