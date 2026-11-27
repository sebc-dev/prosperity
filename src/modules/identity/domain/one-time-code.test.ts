import { describe, expect, it } from 'vitest';
import { oneTimeCodeState } from './one-time-code.ts';
import type { OneTimeCodeLifecycle } from './one-time-code.ts';

const CREATED = Temporal.Instant.from('2026-06-01T12:00:00Z');
const EXPIRES = Temporal.Instant.from('2026-06-02T12:00:00Z');

function lifecycle(override: Partial<OneTimeCodeLifecycle> = {}): OneTimeCodeLifecycle {
  return { expiresAt: EXPIRES, revokedAt: undefined, consumedAt: undefined, ...override };
}

describe('oneTimeCodeState : bornes de l’échéance', () => {
  it('est utilisable dès la création', () => {
    expect(oneTimeCodeState(lifecycle(), CREATED)).toBe('usable');
  });

  it('est utilisable une milliseconde avant l’échéance', () => {
    expect(oneTimeCodeState(lifecycle(), EXPIRES.subtract({ milliseconds: 1 }))).toBe('usable');
  });

  it('est expiré à l’échéance pile', () => {
    expect(oneTimeCodeState(lifecycle(), EXPIRES)).toBe('expired');
  });

  it('reste expiré après l’échéance', () => {
    expect(oneTimeCodeState(lifecycle(), EXPIRES.add({ hours: 1 }))).toBe('expired');
  });
});

describe('oneTimeCodeState : priorités', () => {
  const afterExpiry = EXPIRES.add({ hours: 1 });

  it('`revoked` prime sur `expired`', () => {
    expect(oneTimeCodeState(lifecycle({ revokedAt: CREATED }), afterExpiry)).toBe('revoked');
  });

  it('`consumed` prime sur `expired`', () => {
    expect(oneTimeCodeState(lifecycle({ consumedAt: CREATED }), afterExpiry)).toBe('consumed');
  });

  it('`revoked` et `consumed` priment sur `usable`', () => {
    const now = CREATED.add({ hours: 1 });
    expect(oneTimeCodeState(lifecycle({ revokedAt: CREATED }), now)).toBe('revoked');
    expect(oneTimeCodeState(lifecycle({ consumedAt: CREATED }), now)).toBe('consumed');
  });

  it('`consumed` prime sur `revoked` (cas que la base interdit, ordre déterministe)', () => {
    const both = lifecycle({ revokedAt: CREATED, consumedAt: CREATED });
    expect(oneTimeCodeState(both, CREATED)).toBe('consumed');
  });
});
