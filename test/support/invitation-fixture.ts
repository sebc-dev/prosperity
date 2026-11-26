import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { inject } from 'vitest';
import {
  checkCode,
  createChallengeStore,
  createIdentityUnitOfWork,
  createInvitationStore,
  createMemberDirectory,
  createSimpleWebAuthnCeremonies,
  redeemInvitation,
} from '../../src/modules/identity/public.ts';
import type {
  CheckCodeError,
  InvitationDeps,
  RedeemInvitationError,
} from '../../src/modules/identity/public.ts';
import type { Result } from '../../src/shared/result.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { createTestDatabase, databaseUri, openDatabase } from '../db.ts';
import { testConfig } from './config.ts';
import { seedHousehold, seedMember } from './members.ts';
import { createVirtualAuthenticator } from './virtual-authenticator.ts';

const APP_ROLE = 'prosperity_app';
export const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');

/** Base migrée avec un foyer et un admin, ouverte sous le rôle applicatif, horloge figée. */
export interface InvitationFixture {
  readonly app: Kysely<unknown>;
  /** Connexion d'administration de la base de test (propriétaire du schéma). */
  readonly owner: Kysely<unknown>;
  readonly deps: InvitationDeps;
  readonly clock: FixedClock;
  readonly adminId: string;
  readonly rpId: string;
  /** Origine publique : celle de l'enrôlement par invitation. */
  readonly origin: string;
  readonly drop: () => Promise<void>;
}

export async function openInvitationFixture(): Promise<InvitationFixture> {
  const config = await testConfig();
  const created = await createTestDatabase();
  const app = openDatabase(databaseUri(inject('pgAdminUri'), created.name), APP_ROLE);
  await seedHousehold(created.db);
  const adminId = await seedMember(created.db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  const clock = fixedClock(NOW);
  return {
    app,
    owner: created.db,
    clock,
    adminId,
    rpId: config.rpId,
    origin: config.publicOrigin,
    deps: {
      ceremonies: createSimpleWebAuthnCeremonies({ rpId: config.rpId, rpName: 'Prosperity' }),
      challenges: createChallengeStore(app),
      directory: createMemberDirectory(app),
      invitations: createInvitationStore(app),
      unitOfWork: createIdentityUnitOfWork(app),
      clock,
    },
    drop: async () => {
      await app.destroy();
      await created.drop();
    },
  };
}

/** Un fixture neuf par test, détruit à la fin. */
export async function withInvitationFixture(
  run: (fixture: InvitationFixture) => Promise<void>,
): Promise<void> {
  const fixture = await openInvitationFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.drop();
  }
}

/** Nouvel authentificateur logiciel annonçant l'origine publique. */
export function newAuthenticator(fixture: Pick<InvitationFixture, 'rpId' | 'origin'>) {
  return createVirtualAuthenticator({ rpId: fixture.rpId, origin: fixture.origin });
}

/** Contrôle puis consomme `code` avec un authentificateur neuf (ou `authenticator`) sur l'origine publique. */
export async function enrolWithCode(
  fixture: InvitationFixture,
  code: string,
  authenticator = newAuthenticator(fixture),
): Promise<Result<{ readonly memberId: string }, CheckCodeError | RedeemInvitationError>> {
  const checked = await checkCode(fixture.deps, code);
  if (!checked.ok) {
    return checked;
  }
  return redeemInvitation(fixture.deps, authenticator.register(checked.value), fixture.origin);
}

const COUNT_QUERIES = {
  members: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.members`,
  passkeys: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.passkeys`,
  audit_log: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.audit_log`,
  invitations: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.invitations`,
};

export async function count(
  db: Kysely<unknown>,
  table: keyof typeof COUNT_QUERIES,
): Promise<number> {
  const result = await COUNT_QUERIES[table].execute(db);
  return result.rows[0]?.n ?? 0;
}
