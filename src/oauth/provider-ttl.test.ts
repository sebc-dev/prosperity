import { describe, expect, it } from 'vitest';
import { REFRESH_ABSOLUTE_SECONDS, REFRESH_IDLE_SECONDS, refreshTokenTtl } from './provider-ttl.ts';

const DAY = 86_400;

describe('refreshTokenTtl : 30 jours glissants, 90 jours au plus depuis la première émission', () => {
  it('expose les durées de D-14 en secondes', () => {
    expect(REFRESH_IDLE_SECONDS).toBe(30 * DAY);
    expect(REFRESH_ABSOLUTE_SECONDS).toBe(90 * DAY);
  });

  it.each([
    ['à la première émission', 0, 30 * DAY],
    ['à 60 jours (dernière fenêtre pleine)', 60 * DAY, 30 * DAY],
    ['à 75 jours (le plafond rogne la fenêtre)', 75 * DAY, 15 * DAY],
    ['à 89 jours', 89 * DAY, 1 * DAY],
    ['à 90 jours (plafond atteint)', 90 * DAY, 1],
    ['au-delà du plafond', 120 * DAY, 1],
  ])('%s', (_label, totalLifetime, expected) => {
    expect(refreshTokenTtl(totalLifetime)).toBe(expected);
  });

  it('ne rend jamais zéro ni une durée négative, même pour une durée de vie aberrante', () => {
    expect(refreshTokenTtl(Number.MAX_SAFE_INTEGER)).toBe(1);
    expect(refreshTokenTtl(-5)).toBe(REFRESH_IDLE_SECONDS);
  });

  it('rend la dernière seconde avant le plafond pour une durée de vie à une seconde du plafond', () => {
    expect(refreshTokenTtl(90 * DAY - 1)).toBe(1);
    expect(refreshTokenTtl(60 * DAY + 1)).toBe(30 * DAY - 1);
  });
});
