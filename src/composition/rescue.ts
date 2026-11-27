import type { Kysely } from 'kysely';
import {
  RESCUE_LINK_HOURS,
  createMemberDirectory,
  createMemberRoster,
  createReattachmentUnitOfWork,
  issueReattachmentLink,
} from '../modules/identity/public.ts';
import type { Clock } from '../shared/clock.ts';
import type { Result } from '../shared/result.ts';

/** Pourquoi la commande de secours n'émet rien : membre inconnu, membre révoqué, ou autre refus. */
type RescueError = 'unknown-member' | 'member-revoked' | 'refused';

/**
 * Commande de secours du serveur (D-13) : l'unique acte est d'émettre un lien de rattachement
 * `new_device` de 1 h pour un membre actif, retrouvé par `lower(email)`, au nom de l'acteur `cli`
 * (aucun membre émetteur : la racine de confiance est l'accès shell). Le code est rendu une fois ;
 * seul son condensat est stocké. Un email inconnu ou un membre révoqué ne produit ni lien ni audit.
 */
export async function issueRescueLink(input: {
  readonly db: Kysely<unknown>;
  readonly clock: Clock;
  readonly email: string;
}): Promise<Result<{ readonly code: string; readonly expiresAt: Temporal.Instant }, RescueError>> {
  const { db, clock } = input;
  const wanted = input.email.toLowerCase();
  const roster = await createMemberRoster(db).listMembers();
  const member = roster.find((entry) => entry.email.toLowerCase() === wanted);
  if (member === undefined) {
    return { ok: false, error: 'unknown-member' };
  }
  const issued = await issueReattachmentLink(
    { directory: createMemberDirectory(db), unitOfWork: createReattachmentUnitOfWork(db), clock },
    { kind: 'cli' },
    member.id,
    { purpose: 'new_device', hours: RESCUE_LINK_HOURS },
  );
  if (issued.ok) {
    return { ok: true, value: { code: issued.value.code, expiresAt: issued.value.expiresAt } };
  }
  return { ok: false, error: issued.error === 'member-revoked' ? 'member-revoked' : 'refused' };
}
