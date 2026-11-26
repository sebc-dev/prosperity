import { describe, expect, it } from 'vitest';
import { validateBootstrapInput } from './bootstrap.ts';
import type { BootstrapInput } from './bootstrap.ts';

const VALID: BootstrapInput = {
  householdName: 'Foyer',
  displayName: 'Alice',
  email: 'alice@example.test',
};

function validate(override: Partial<BootstrapInput>) {
  return validateBootstrapInput({ ...VALID, ...override });
}

describe('validateBootstrapInput : saisie valide', () => {
  it('accepte une saisie valide et la rend à l’identique', () => {
    expect(validateBootstrapInput(VALID)).toEqual({ ok: true, value: VALID });
  });

  it('rogne les espaces des trois champs', () => {
    expect(
      validateBootstrapInput({
        householdName: '  Foyer  ',
        displayName: '\tAlice\n',
        email: ' alice@example.test ',
      }),
    ).toEqual({ ok: true, value: VALID });
  });

  it('signale d’abord le nom du foyer, puis le nom affiché, puis l’email', () => {
    const allBad = { householdName: '', displayName: '', email: '' };
    expect(validateBootstrapInput(allBad)).toEqual({ ok: false, error: 'invalid-household-name' });
    expect(validateBootstrapInput({ ...allBad, householdName: 'Foyer' })).toEqual({
      ok: false,
      error: 'invalid-display-name',
    });
    expect(
      validateBootstrapInput({ householdName: 'Foyer', displayName: 'Alice', email: '' }),
    ).toEqual({ ok: false, error: 'invalid-email' });
  });
});

describe('validateBootstrapInput : nom du foyer', () => {
  it('refuse un nom vide ou fait d’espaces', () => {
    expect(validate({ householdName: '' })).toEqual({
      ok: false,
      error: 'invalid-household-name',
    });
    expect(validate({ householdName: '   ' })).toEqual({
      ok: false,
      error: 'invalid-household-name',
    });
  });

  it('accepte 1 et 100 caractères, refuse 101', () => {
    expect(validate({ householdName: 'x' }).ok).toBe(true);
    expect(validate({ householdName: 'x'.repeat(100) }).ok).toBe(true);
    expect(validate({ householdName: 'x'.repeat(101) })).toEqual({
      ok: false,
      error: 'invalid-household-name',
    });
  });

  it('compte les points de code comme PostgreSQL (100 émojis passent, 101 non)', () => {
    expect(validate({ householdName: '🏠'.repeat(100) }).ok).toBe(true);
    expect(validate({ householdName: '🏠'.repeat(101) }).ok).toBe(false);
  });

  it('mesure la longueur après rognage', () => {
    expect(validate({ householdName: ` ${'x'.repeat(100)} ` }).ok).toBe(true);
  });
});

describe('validateBootstrapInput : nom affiché', () => {
  it('refuse un nom vide ou fait d’espaces', () => {
    expect(validate({ displayName: '' })).toEqual({ ok: false, error: 'invalid-display-name' });
    expect(validate({ displayName: '  ' })).toEqual({ ok: false, error: 'invalid-display-name' });
  });

  it('accepte 1 et 80 caractères, refuse 81', () => {
    expect(validate({ displayName: 'x' }).ok).toBe(true);
    expect(validate({ displayName: 'x'.repeat(80) }).ok).toBe(true);
    expect(validate({ displayName: 'x'.repeat(81) })).toEqual({
      ok: false,
      error: 'invalid-display-name',
    });
  });
});

describe('validateBootstrapInput : email-étiquette', () => {
  it('refuse une adresse sans @', () => {
    expect(validate({ email: 'alice.example.test' })).toEqual({
      ok: false,
      error: 'invalid-email',
    });
  });

  it('refuse moins de 3 caractères même avec un @, accepte 3', () => {
    expect(validate({ email: 'a@' })).toEqual({ ok: false, error: 'invalid-email' });
    expect(validate({ email: 'a@b' }).ok).toBe(true);
  });

  it('accepte 254 caractères, refuse 255', () => {
    const padded = (total: number) => `${'x'.repeat(total - 2)}@y`;
    expect(validate({ email: padded(254) }).ok).toBe(true);
    expect(validate({ email: padded(255) })).toEqual({ ok: false, error: 'invalid-email' });
  });
});
