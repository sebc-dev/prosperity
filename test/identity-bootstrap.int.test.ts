import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { BootstrapDeps, PasskeyLoginDeps } from '../src/modules/identity/public.ts';
import {
  createChallengeStore,
  createIdentityUnitOfWork,
  createMemberDirectory,
  createPasskeyStore,
  createSimpleWebAuthnCeremonies,
  finishBootstrap,
  finishPasskeyLogin,
  startBootstrap,
  startPasskeyLogin,
} from '../src/modules/identity/public.ts';
import { fixedClock } from '../src/shared/clock.ts';
import { createTestDatabase, databaseUri, openDatabase } from './db.ts';
import { testConfig } from './support/config.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';

const APP_ROLE = 'prosperity_app';
const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');
const SECRET = 's3cret-'.repeat(6);
const INPUT = {
  householdName: 'Foyer des Tests',
  displayName: 'Alice',
  email: 'alice@example.test',
};

const COUNT_QUERIES = {
  household: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.household`,
  members: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.members`,
  passkeys: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.passkeys`,
  audit_log: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.audit_log`,
};

async function count(db: Kysely<unknown>, table: keyof typeof COUNT_QUERIES): Promise<number> {
  const result = await COUNT_QUERIES[table].execute(db);
  return result.rows[0]?.n ?? 0;
}

interface Fixture {
  readonly app: Kysely<unknown>;
  readonly deps: BootstrapDeps;
  readonly loginDeps: PasskeyLoginDeps;
  readonly rpId: string;
  readonly adminOrigin: string;
  readonly drop: () => Promise<void>;
}

/** Base sans foyer, ouverte sous le rôle applicatif, secret de bootstrap configuré. */
async function openFixture(): Promise<Fixture> {
  const config = await testConfig({ PROSPERITY_BOOTSTRAP_SECRET: SECRET });
  const created = await createTestDatabase();
  const app = openDatabase(databaseUri(inject('pgAdminUri'), created.name), APP_ROLE);
  const ceremonies = createSimpleWebAuthnCeremonies({ rpId: config.rpId, rpName: 'Prosperity' });
  const clock = fixedClock(NOW);
  const challenges = createChallengeStore(app);
  const directory = createMemberDirectory(app);
  return {
    app,
    rpId: config.rpId,
    adminOrigin: config.adminOrigin,
    deps: {
      ceremonies,
      challenges,
      directory,
      unitOfWork: createIdentityUnitOfWork(app),
      clock,
      bootstrapSecret: config.bootstrapSecret,
      adminOrigin: config.adminOrigin,
    },
    loginDeps: { ceremonies, challenges, passkeys: createPasskeyStore(app), directory, clock },
    drop: async () => {
      await app.destroy();
      await created.drop();
    },
  };
}

async function auditRows(db: Kysely<unknown>) {
  const result = await sql<{
    action: string;
    actor_kind: string;
    actor_member_id: string | null;
    target_member_id: string;
  }>`SELECT action, actor_kind, actor_member_id, target_member_id FROM prosperity.audit_log`.execute(
    db,
  );
  return result.rows;
}

describe('bootstrap du premier admin contre PostgreSQL', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openFixture();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[bootstrap:tracer] crée foyer, admin, passkey et audit en une transaction, puis la passkey identifie l’admin', async () => {
    const { app, deps, loginDeps, rpId, adminOrigin } = fixture;
    const authenticator = createVirtualAuthenticator({ rpId, origin: adminOrigin });

    const started = await startBootstrap(deps, { secret: SECRET, input: INPUT });
    expect(started.ok).toBe(true);
    if (!started.ok) {
      return;
    }
    const finished = await finishBootstrap(deps, authenticator.register(started.value));
    expect(finished.ok).toBe(true);
    if (!finished.ok) {
      return;
    }

    expect(await count(app, 'household')).toBe(1);
    expect(await count(app, 'members')).toBe(1);
    expect(await count(app, 'passkeys')).toBe(1);
    expect(await count(app, 'audit_log')).toBe(1);
    const member = await createMemberDirectory(app).findActiveMember(finished.value.memberId);
    expect(member).toMatchObject({
      displayName: 'Alice',
      email: 'alice@example.test',
      role: 'admin',
    });
    expect(await auditRows(app)).toEqual([
      {
        action: 'household.bootstrap',
        actor_kind: 'bootstrap',
        actor_member_id: null,
        target_member_id: finished.value.memberId,
      },
    ]);

    const options = await startPasskeyLogin(loginDeps);
    const login = await finishPasskeyLogin(
      loginDeps,
      authenticator.authenticate(options),
      adminOrigin,
    );
    expect(login).toEqual({ ok: true, value: { memberId: finished.value.memberId } });
  });
});
