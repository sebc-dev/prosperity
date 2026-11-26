import { describe, expect, it } from 'vitest';
import {
  ADMIN_SESSION_ABSOLUTE,
  ADMIN_SESSION_IDLE,
  isAdminSessionValid,
} from './admin-session.ts';

const OPENED = Temporal.Instant.from('2026-06-01T12:00:00Z');

function session(overrides: { lastSeenAt?: Temporal.Instant; revokedAt?: Temporal.Instant } = {}) {
  return {
    createdAt: OPENED,
    lastSeenAt: overrides.lastSeenAt ?? OPENED,
    revokedAt: overrides.revokedAt,
  };
}

describe('bornes de la session d’admin', () => {
  it('l’inactivité tolérée est de 10 minutes et l’âge absolu de 30 minutes', () => {
    expect(Temporal.Duration.from(ADMIN_SESSION_IDLE).total('minutes')).toBe(10);
    expect(Temporal.Duration.from(ADMIN_SESSION_ABSOLUTE).total('minutes')).toBe(30);
  });
});

describe('isAdminSessionValid : inactivité', () => {
  it('est valide dès l’ouverture', () => {
    expect(isAdminSessionValid(session(), OPENED)).toBe(true);
  });

  it('est valide à 9 min 59 s d’inactivité', () => {
    expect(isAdminSessionValid(session(), OPENED.add({ minutes: 9, seconds: 59 }))).toBe(true);
  });

  it('est expirée à 10 min d’inactivité pile', () => {
    expect(isAdminSessionValid(session(), OPENED.add({ minutes: 10 }))).toBe(false);
  });

  it('compte l’inactivité depuis la dernière activité, pas depuis l’ouverture', () => {
    const active = session({ lastSeenAt: OPENED.add({ minutes: 9 }) });

    expect(isAdminSessionValid(active, OPENED.add({ minutes: 18, seconds: 59 }))).toBe(true);
    expect(isAdminSessionValid(active, OPENED.add({ minutes: 19 }))).toBe(false);
  });
});

describe('isAdminSessionValid : âge absolu', () => {
  const lastSeenAt = OPENED.add({ minutes: 29, seconds: 55 });

  it('est valide à 29 min 59 s d’âge même si elle est active', () => {
    expect(
      isAdminSessionValid(session({ lastSeenAt }), OPENED.add({ minutes: 29, seconds: 59 })),
    ).toBe(true);
  });

  it('est expirée à 30 min d’âge même si elle vient d’être active', () => {
    expect(isAdminSessionValid(session({ lastSeenAt }), OPENED.add({ minutes: 30 }))).toBe(false);
  });
});

describe('isAdminSessionValid : révocation', () => {
  it('est refusée si elle est révoquée, même jeune et active', () => {
    const revoked = session({ revokedAt: OPENED.add({ seconds: 1 }) });

    expect(isAdminSessionValid(revoked, OPENED.add({ seconds: 2 }))).toBe(false);
  });
});
