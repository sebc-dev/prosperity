import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { BootstrapDeps, PasskeyLoginDeps } from '../src/modules/identity/public.ts';
import {
  createAuditStore,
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
  webauthn_challenges: sql<{
    n: number;
  }>`SELECT count(*)::int AS n FROM prosperity.webauthn_challenges`,
};

async function count(db: Kysely<unknown>, table: keyof typeof COUNT_QUERIES): Promise<number> {
  const result = await COUNT_QUERIES[table].execute(db);
  return result.rows[0]?.n ?? 0;
}

interface Fixture {
  readonly app: Kysely<unknown>;
  /** Connexion d'administration de la base de test (propriétaire du schéma). */
  readonly admin: Kysely<unknown>;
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
    admin: created.db,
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

/** Un fixture neuf (base sans foyer) par test, détruit à la fin. */
async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const fixture = await openFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.drop();
  }
}

/** Démarre un bootstrap avec le bon secret et rend la réponse d'enrôlement d'un authentificateur neuf. */
async function enrolment(fixture: Fixture) {
  const authenticator = createVirtualAuthenticator({
    rpId: fixture.rpId,
    origin: fixture.adminOrigin,
  });
  const started = await startBootstrap(fixture.deps, { secret: SECRET, input: INPUT });
  if (!started.ok) {
    throw new Error(`bootstrap refusé : ${started.error}`);
  }
  return authenticator.register(started.value);
}

describe('verrouillage du bootstrap contre PostgreSQL', () => {
  it('[bootstrap:reuse] refuse toute nouvelle tentative après succès', async () => {
    await withFixture(async (fixture) => {
      const first = await finishBootstrap(fixture.deps, await enrolment(fixture));
      expect(first.ok).toBe(true);

      const again = await startBootstrap(fixture.deps, { secret: SECRET, input: INPUT });

      expect(again).toEqual({ ok: false, error: 'already-initialized' });
      expect(await count(fixture.app, 'webauthn_challenges')).toBe(1);
    });
  });

  it('[bootstrap:race] deux finalisations concurrentes ne créent qu’un foyer', async () => {
    await withFixture(async (fixture) => {
      const [responseA, responseB] = [await enrolment(fixture), await enrolment(fixture)];

      const results = await Promise.all([
        finishBootstrap(fixture.deps, responseA),
        finishBootstrap(fixture.deps, responseB),
      ]);

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([
        { ok: false, error: 'already-initialized' },
      ]);
      expect(await count(fixture.app, 'household')).toBe(1);
      expect(await count(fixture.app, 'members')).toBe(1);
      expect(await count(fixture.app, 'passkeys')).toBe(1);
      expect(await count(fixture.app, 'audit_log')).toBe(1);
    });
  });

  it('[bootstrap:wrong-secret] un secret faux est refusé sans aucune écriture', async () => {
    await withFixture(async (fixture) => {
      const result = await startBootstrap(fixture.deps, { secret: `${SECRET}x`, input: INPUT });

      expect(result).toEqual({ ok: false, error: 'invalid-secret' });
      expect(JSON.stringify(result)).not.toContain(SECRET);
      expect(await count(fixture.app, 'webauthn_challenges')).toBe(0);
      expect(await count(fixture.app, 'household')).toBe(0);
      expect(await count(fixture.app, 'members')).toBe(0);
    });
  });

  it('[bootstrap:disabled] sans secret configuré, le bootstrap est indisponible', async () => {
    await withFixture(async (fixture) => {
      const deps = { ...fixture.deps, bootstrapSecret: undefined };

      const result = await startBootstrap(deps, { secret: SECRET, input: INPUT });

      expect(result).toEqual({ ok: false, error: 'bootstrap-disabled' });
      expect(await count(fixture.app, 'webauthn_challenges')).toBe(0);
    });
  });
});

describe('audit en ajout seul contre PostgreSQL', () => {
  it('[bootstrap:audit-append-only] l’audit refuse UPDATE et DELETE au rôle applicatif et au propriétaire', async () => {
    await withFixture(async (fixture) => {
      const finished = await finishBootstrap(fixture.deps, await enrolment(fixture));
      if (!finished.ok) {
        throw new Error(`bootstrap refusé : ${finished.error}`);
      }
      // L'ajout reste permis au rôle applicatif, pour les trois sortes d'acteur.
      const audit = createAuditStore(fixture.app);
      await audit.append({
        occurredAt: NOW,
        actor: { kind: 'cli' },
        action: 'test.cli',
        details: {},
      });
      await audit.append({
        occurredAt: NOW,
        actor: { kind: 'member', memberId: finished.value.memberId },
        action: 'test.member',
        details: { note: 'ok' },
      });
      expect(await count(fixture.app, 'audit_log')).toBe(3);

      const update = sql`UPDATE prosperity.audit_log SET action = 'x'`;
      const remove = sql`DELETE FROM prosperity.audit_log`;
      await expect(update.execute(fixture.app)).rejects.toThrow(/permission denied/);
      await expect(remove.execute(fixture.app)).rejects.toThrow(/permission denied/);
      await expect(update.execute(fixture.admin)).rejects.toThrow(/audit_log est en ajout seul/);
      await expect(remove.execute(fixture.admin)).rejects.toThrow(/audit_log est en ajout seul/);
      expect(await count(fixture.app, 'audit_log')).toBe(3);
    });
  });
});
