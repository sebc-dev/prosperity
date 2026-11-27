import type { Result } from '../../../shared/result.ts';
import type { MemberStatus } from './member.ts';

/** Validité par défaut d'un lien de rattachement émis par un admin, en heures. */
export const REATTACHMENT_DEFAULT_HOURS = 24;

/** Durée minimale choisie par l'admin, en heures. */
export const REATTACHMENT_MIN_HOURS = 1;

/** Durée maximale choisie par l'admin : 7 jours, en heures. */
export const REATTACHMENT_MAX_HOURS = 168;

/** Validité d'un lien émis par la commande de secours (D-13), en heures. */
export const RESCUE_LINK_HOURS = 1;

/** `new_device` ajoute une passkey à un membre actif ; `reactivation` remet un membre révoqué en activité. */
export type LinkPurpose = 'new_device' | 'reactivation';

/** D'où le lien est émis : la page d'admin, ou la commande de secours (aucun membre émetteur). */
export type LinkOrigin = 'admin_page' | 'cli';

export type LinkDurationError = 'invalid-duration';

export type LinkPurposeError = 'member-revoked' | 'member-active';

/** Durée en heures entières, de `REATTACHMENT_MIN_HOURS` à `REATTACHMENT_MAX_HOURS` incluses. */
export function validateLinkDuration(hours: number): Result<number, LinkDurationError> {
  const valid =
    Number.isInteger(hours) && hours >= REATTACHMENT_MIN_HOURS && hours <= REATTACHMENT_MAX_HOURS;
  return valid ? { ok: true, value: hours } : { ok: false, error: 'invalid-duration' };
}

/**
 * Un lien `new_device` ne vaut que pour un membre actif, un lien `reactivation` que pour un membre
 * révoqué : l'objet demandé doit correspondre à l'état du membre.
 */
export function decideLinkPurpose(
  memberStatus: MemberStatus,
  requested: LinkPurpose,
): Result<LinkPurpose, LinkPurposeError> {
  if (requested === 'new_device' && memberStatus === 'revoked') {
    return { ok: false, error: 'member-revoked' };
  }
  if (requested === 'reactivation' && memberStatus === 'active') {
    return { ok: false, error: 'member-active' };
  }
  return { ok: true, value: requested };
}

/** Échéance d'un lien émis à `createdAt` pour `hours` heures : à cet instant précis, il n'est plus utilisable. */
export function linkExpiry(createdAt: Temporal.Instant, hours: number): Temporal.Instant {
  return createdAt.add({ hours });
}
