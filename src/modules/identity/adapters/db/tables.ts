import type { ColumnType, Generated } from 'kysely';
import type { MemberStatus, Role } from '../../domain/member.ts';

/** `timestamptz` : lu en `Date` par `pg`, écrit en ISO (les instants viennent du `Clock`). */
type Instant = ColumnType<Date, string, string>;
type NullableInstant = ColumnType<Date | null, string | null, string | null>;

interface HouseholdTable {
  id: Generated<string>;
  name: string;
  currency: Generated<'EUR'>;
  initialized_at: Instant;
}

interface MembersTable {
  id: Generated<string>;
  display_name: string;
  email: string;
  role: Role;
  status: Generated<MemberStatus>;
  locale: Generated<string>;
  timezone: Generated<string>;
  created_at: Instant;
  revoked_at: NullableInstant;
}

interface IdentityTableMap {
  'prosperity.household': HouseholdTable;
  'prosperity.members': MembersTable;
}

/**
 * Types écrits à la main : `test/identity-tables.int.test.ts` les compare au schéma réel.
 * Alias mappé (et non interface) : `$extendTables` exige une signature d'index implicite.
 */
export type IdentityTables = { [Name in keyof IdentityTableMap]: IdentityTableMap[Name] };

type IdentityTableName = keyof IdentityTables extends `prosperity.${infer Name}` ? Name : never;

/**
 * Colonnes attendues de chaque table d'identité, comparées à `information_schema.columns`.
 * Toute nouvelle table d'identité s'ajoute ici (et dans `IdentityTables`).
 */
export const IDENTITY_COLUMNS = {
  household: ['id', 'name', 'currency', 'initialized_at'],
  members: [
    'id',
    'display_name',
    'email',
    'role',
    'status',
    'locale',
    'timezone',
    'created_at',
    'revoked_at',
  ],
} as const satisfies {
  readonly [Name in IdentityTableName]: readonly (keyof IdentityTables[`prosperity.${Name}`])[];
};
