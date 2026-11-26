import type { Result } from '../../../shared/result.ts';

/** Saisie du bootstrap : jamais lue dans l'environnement (seul le secret y est). */
export interface BootstrapInput {
  readonly householdName: string;
  readonly displayName: string;
  readonly email: string;
}

export type BootstrapInputError =
  | 'invalid-household-name'
  | 'invalid-display-name'
  | 'invalid-email';

const HOUSEHOLD_NAME_MAX = 100;
const DISPLAY_NAME_MAX = 80;
const EMAIL_MIN = 3;
const EMAIL_MAX = 254;

/** Longueur en points de code, comme `char_length` de PostgreSQL. */
function length(value: string): number {
  return Array.from(value).length;
}

function within(value: string, min: number, max: number): boolean {
  const size = length(value);
  return size >= min && size <= max;
}

/**
 * Valide et normalise la saisie du premier admin : espaces rognés, nom du foyer de 1 à 100
 * caractères, nom affiché de 1 à 80, email-étiquette de 3 à 254 caractères contenant un `@`
 * (étiquette non vérifiée, mêmes bornes que les contraintes de la base).
 */
export function validateBootstrapInput(
  raw: BootstrapInput,
): Result<BootstrapInput, BootstrapInputError> {
  const householdName = raw.householdName.trim();
  const displayName = raw.displayName.trim();
  const email = raw.email.trim();
  if (!within(householdName, 1, HOUSEHOLD_NAME_MAX)) {
    return { ok: false, error: 'invalid-household-name' };
  }
  if (!within(displayName, 1, DISPLAY_NAME_MAX)) {
    return { ok: false, error: 'invalid-display-name' };
  }
  if (!within(email, EMAIL_MIN, EMAIL_MAX) || !email.includes('@')) {
    return { ok: false, error: 'invalid-email' };
  }
  return { ok: true, value: { householdName, displayName, email } };
}
