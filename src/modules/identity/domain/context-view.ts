import type { Role } from './member.ts';

/** Contexte du foyer rendu à Claude (D-16) : forme additive, jamais de champ retiré. */
export interface HouseholdContextView {
  readonly member: {
    readonly id: string;
    readonly display_name: string;
    readonly email: string;
    readonly role: Role;
  };
  readonly household: { readonly name: string; readonly currency: 'EUR' };
  readonly other_members: readonly { readonly display_name: string }[];
  readonly preferences: { readonly locale: string; readonly timezone: string };
  readonly accounts: readonly { readonly id: string; readonly name: string }[];
  readonly write_policy: { readonly status: 'not_configured' };
}

/** Membre qui appelle : seul à voir son email et son rôle. */
interface ViewSelf {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: Role;
  readonly locale: string;
  readonly timezone: string;
}

/** Membre du foyer vu par un autre : l'identifiant ne sert qu'à l'ordre et à exclure l'appelant. */
interface ViewOther {
  readonly id: string;
  readonly displayName: string;
}

/**
 * Ordre stable des autres membres : nom affiché (collation française), puis identifiant
 * (UUIDv7 en hexadécimal minuscule : l'ordre lexical suit l'ordre de création) pour départager
 * deux homonymes. Ne modifie pas la liste reçue.
 */
export function orderOtherMembers(others: readonly ViewOther[]): ViewOther[] {
  return others.toSorted(
    (a, b) => a.displayName.localeCompare(b.displayName, 'fr') || a.id.localeCompare(b.id, 'en'),
  );
}

/**
 * Assemble la vue D-16 : l'identité complète de l'appelant, le seul nom affiché des autres membres.
 * L'appelant est retiré de `other_members` même si la liste reçue le contient.
 */
export function buildContextView(
  household: { readonly name: string },
  self: ViewSelf,
  others: readonly ViewOther[],
): HouseholdContextView {
  return {
    member: {
      id: self.id,
      display_name: self.displayName,
      email: self.email,
      role: self.role,
    },
    household: { name: household.name, currency: 'EUR' },
    other_members: orderOtherMembers(others.filter((other) => other.id !== self.id)).map(
      (other) => ({ display_name: other.displayName }),
    ),
    preferences: { locale: self.locale, timezone: self.timezone },
    accounts: [],
    write_policy: { status: 'not_configured' },
  };
}
