/** `consumed` et `revoked` priment sur `expired` : un code utilisé reste « utilisé » après l'échéance. */
export type OneTimeCodeState = 'usable' | 'expired' | 'revoked' | 'consumed';

/** Cycle de vie d'un code à usage unique (invitation, lien de rattachement). */
export interface OneTimeCodeLifecycle {
  readonly expiresAt: Temporal.Instant;
  readonly revokedAt: Temporal.Instant | undefined;
  readonly consumedAt: Temporal.Instant | undefined;
}

/** État d'un code à `now` : à l'échéance pile, il n'est plus utilisable. */
export function oneTimeCodeState(
  code: OneTimeCodeLifecycle,
  now: Temporal.Instant,
): OneTimeCodeState {
  if (code.consumedAt !== undefined) {
    return 'consumed';
  }
  if (code.revokedAt !== undefined) {
    return 'revoked';
  }
  return Temporal.Instant.compare(now, code.expiresAt) >= 0 ? 'expired' : 'usable';
}
