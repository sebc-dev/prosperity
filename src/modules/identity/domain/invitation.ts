/** Durée de validité d'une invitation, en jours. */
export const INVITATION_TTL_DAYS = 7;

const HOURS_PER_DAY = 24;

/** `consumed` et `revoked` priment sur `expired` : un code utilisé reste « utilisé » après l'échéance. */
export type InvitationState = 'usable' | 'expired' | 'revoked' | 'consumed';

export interface InvitationLifecycle {
  readonly expiresAt: Temporal.Instant;
  readonly revokedAt: Temporal.Instant | undefined;
  readonly consumedAt: Temporal.Instant | undefined;
}

/** Échéance d'une invitation créée à `createdAt` : à cet instant précis, elle n'est plus utilisable. */
export function invitationExpiry(createdAt: Temporal.Instant): Temporal.Instant {
  return createdAt.add({ hours: INVITATION_TTL_DAYS * HOURS_PER_DAY });
}

export function invitationState(
  invitation: InvitationLifecycle,
  now: Temporal.Instant,
): InvitationState {
  if (invitation.consumedAt !== undefined) {
    return 'consumed';
  }
  if (invitation.revokedAt !== undefined) {
    return 'revoked';
  }
  return Temporal.Instant.compare(now, invitation.expiresAt) >= 0 ? 'expired' : 'usable';
}
