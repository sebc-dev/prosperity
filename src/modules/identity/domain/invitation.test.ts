import { describe, expect, it } from 'vitest';
import { INVITATION_TTL_DAYS, invitationExpiry, invitationState } from './invitation.ts';
import type { InvitationLifecycle } from './invitation.ts';

const CREATED = Temporal.Instant.from('2026-06-01T12:00:00Z');
const EXPIRES = Temporal.Instant.from('2026-06-08T12:00:00Z');

function lifecycle(override: Partial<InvitationLifecycle> = {}): InvitationLifecycle {
  return { expiresAt: EXPIRES, revokedAt: undefined, consumedAt: undefined, ...override };
}

describe('invitationExpiry', () => {
  it('échoit 7 jours pile après la création', () => {
    expect(INVITATION_TTL_DAYS).toBe(7);
    expect(invitationExpiry(CREATED).toString()).toBe('2026-06-08T12:00:00Z');
  });
});

describe('invitationState : bornes de l’échéance', () => {
  it('est utilisable à 6 j 23 h 59 min', () => {
    const now = CREATED.add({ hours: 6 * 24 + 23, minutes: 59 });
    expect(invitationState(lifecycle(), now)).toBe('usable');
  });

  it('est utilisable une milliseconde avant l’échéance', () => {
    expect(invitationState(lifecycle(), EXPIRES.subtract({ milliseconds: 1 }))).toBe('usable');
  });

  it('est expirée à 7 j pile', () => {
    expect(invitationState(lifecycle(), CREATED.add({ hours: 7 * 24 }))).toBe('expired');
  });

  it('reste expirée après l’échéance', () => {
    expect(invitationState(lifecycle(), EXPIRES.add({ hours: 1 }))).toBe('expired');
  });
});

describe('invitationState : priorités', () => {
  const afterExpiry = EXPIRES.add({ hours: 1 });

  it('`revoked` prime sur `expired`', () => {
    expect(invitationState(lifecycle({ revokedAt: CREATED }), afterExpiry)).toBe('revoked');
  });

  it('`consumed` prime sur `expired`', () => {
    expect(invitationState(lifecycle({ consumedAt: CREATED }), afterExpiry)).toBe('consumed');
  });

  it('`revoked` et `consumed` priment sur `usable`', () => {
    const now = CREATED.add({ hours: 1 });
    expect(invitationState(lifecycle({ revokedAt: CREATED }), now)).toBe('revoked');
    expect(invitationState(lifecycle({ consumedAt: CREATED }), now)).toBe('consumed');
  });

  it('`consumed` prime sur `revoked` (cas que la base interdit, ordre déterministe)', () => {
    const both = lifecycle({ revokedAt: CREATED, consumedAt: CREATED });
    expect(invitationState(both, CREATED)).toBe('consumed');
  });
});
