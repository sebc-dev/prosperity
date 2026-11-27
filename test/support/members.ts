import type { Kysely } from 'kysely';
import type { IdentityTables } from '../../src/modules/identity/adapters/db/tables.ts';
import type { MemberStatus, Role } from '../../src/modules/identity/domain/member.ts';
import type { VirtualAuthenticator } from './virtual-authenticator.ts';

/** Instant ISO fixe : les tests ne lisent jamais l'horloge ambiante. */
const SEED_INSTANT = '2026-01-01T00:00:00.000Z';

export interface SeedMemberInput {
  readonly displayName: string;
  readonly email: string;
  readonly role: Role;
  readonly status?: MemberStatus;
  /** Obligatoire en pratique pour un membre `revoked` (CHECK SQL) ; défaut `SEED_INSTANT`. */
  readonly revokedAt?: string;
  readonly locale?: string;
  readonly timezone?: string;
  readonly createdAt?: string;
}

/** Amorce le foyer singleton ; rend son nom. */
export async function seedHousehold(
  db: Kysely<unknown>,
  input: { readonly name?: string; readonly initializedAt?: string } = {},
): Promise<string> {
  const name = input.name ?? 'Foyer Test';
  await db
    .$extendTables<IdentityTables>()
    .insertInto('prosperity.household')
    .values({ name, initialized_at: input.initializedAt ?? SEED_INSTANT })
    .execute();
  return name;
}

/** Insère un membre et rend son identifiant (UUIDv7 généré par PostgreSQL). */
export async function seedMember(db: Kysely<unknown>, input: SeedMemberInput): Promise<string> {
  const status = input.status ?? 'active';
  const row = await db
    .$extendTables<IdentityTables>()
    .insertInto('prosperity.members')
    .values({
      display_name: input.displayName,
      email: input.email,
      role: input.role,
      status,
      created_at: input.createdAt ?? SEED_INSTANT,
      revoked_at: status === 'revoked' ? (input.revokedAt ?? SEED_INSTANT) : null,
      ...(input.locale === undefined ? {} : { locale: input.locale }),
      ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Un admin actif de plus : le foyer garde toujours au moins un admin actif (garde SQL), donc un test
 * qui révoque ou rétrograde le seul admin en amorce un autre d'abord.
 */
export async function seedStandingAdmin(db: Kysely<unknown>): Promise<string> {
  return seedMember(db, {
    displayName: 'Admin du foyer',
    email: 'admin-foyer@example.test',
    role: 'admin',
  });
}

export interface SeedPasskeyInput {
  readonly counter?: number;
  readonly disabledAt?: string;
  readonly createdAt?: string;
}

/** Enregistre en base la passkey d'un authentificateur logiciel pour `memberId` ; rend son id WebAuthn. */
export async function seedPasskey(
  db: Kysely<unknown>,
  memberId: string,
  authenticator: Pick<VirtualAuthenticator, 'credentialId' | 'publicKey'>,
  input: SeedPasskeyInput = {},
): Promise<string> {
  await db
    .$extendTables<IdentityTables>()
    .insertInto('prosperity.passkeys')
    .values({
      credential_id: authenticator.credentialId,
      member_id: memberId,
      public_key: authenticator.publicKey,
      counter: input.counter ?? 0,
      device_type: 'singleDevice',
      created_at: input.createdAt ?? SEED_INSTANT,
      last_used_at: null,
      disabled_at: input.disabledAt ?? null,
    })
    .execute();
  return authenticator.credentialId;
}
