import { oneTimeCodeState } from './one-time-code.ts';
import type { OneTimeCodeLifecycle, OneTimeCodeState } from './one-time-code.ts';

/** Durée de validité d'une invitation, en jours. */
export const INVITATION_TTL_DAYS = 7;

const HOURS_PER_DAY = 24;

export type InvitationState = OneTimeCodeState;

export type InvitationLifecycle = OneTimeCodeLifecycle;

/** Échéance d'une invitation créée à `createdAt` : à cet instant précis, elle n'est plus utilisable. */
export function invitationExpiry(createdAt: Temporal.Instant): Temporal.Instant {
  return createdAt.add({ hours: INVITATION_TTL_DAYS * HOURS_PER_DAY });
}

export function invitationState(
  invitation: InvitationLifecycle,
  now: Temporal.Instant,
): InvitationState {
  return oneTimeCodeState(invitation, now);
}
