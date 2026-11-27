import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HouseholdContextSchema } from '../src/mcp/contracts/household-context.ts';
import type { Config } from '../src/config/index.ts';
import { mintAccessToken } from './support/access-token.ts';
import { adminClient, adminLogin, adminStepUp, startAdminApp } from './support/admin.ts';
import type { AdminSession } from './support/admin.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { createTestFetch } from './support/http.ts';
import { seedHousehold, seedMember, seedPasskey } from './support/members.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';

const PUBLIC_HOST = 'prosperity.test';

interface Household {
  readonly db: Kysely<unknown>;
  readonly config: Config;
  readonly publicApp: RunningPublicApp;
  /** Alice, seule admin du foyer, connectée à la page d'admin. */
  readonly admin: AdminSession;
  readonly adminId: string;
  /** Bruno, membre ordinaire, que l'admin promeut. */
  readonly memberId: string;
}

/** Foyer d'une admin (Alice) et d'un membre (Bruno) ; les deux applications partagent base et horloge. */
async function withHousehold(run: (household: Household) => Promise<void>): Promise<void> {
  const config = await testConfig();
  const { db, drop } = await openAppDatabase();
  await seedHousehold(db, { name: 'Foyer Dupont' });
  const authenticator = createVirtualAuthenticator({
    rpId: config.rpId,
    origin: config.adminOrigin,
  });
  const adminId = await seedMember(db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  await seedPasskey(db, adminId, authenticator);
  const memberId = await seedMember(db, {
    displayName: 'Bruno',
    email: 'bruno@example.test',
    role: 'member',
  });
  const publicApp = await startPublicApp({ config, db });
  const adminApp = await startAdminApp({ config, db, clock: publicApp.clock });
  try {
    const admin = await adminLogin(adminClient(adminApp, config), authenticator);
    await run({ db, config, publicApp, admin, adminId, memberId });
  } finally {
    await adminApp.close();
    await publicApp.close();
    await drop();
  }
}

/** L'admin promeut `memberId` par la page : step-up lié à l'acte, puis `POST /members/:id/promote`. */
async function promoteByPage(session: AdminSession, memberId: string) {
  const assertion = await adminStepUp(session, 'member.promote', { memberId });
  return session.client.post(
    `/members/${memberId}/promote`,
    { assertion },
    { cookie: session.cookie },
  );
}

async function revokeByPage(session: AdminSession, memberId: string) {
  const assertion = await adminStepUp(session, 'member.revoke', { memberId });
  return session.client.post(
    `/members/${memberId}/revoke`,
    { assertion },
    { cookie: session.cookie },
  );
}

/** `get_household_context` par le vrai serveur HTTP, avec un jeton frais du seul membre. */
async function contextOf({ config, publicApp }: Household, memberId: string) {
  const token = await mintAccessToken(config, { sub: memberId }, { clock: publicApp.clock });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${TEST_ORIGIN}/mcp`), {
    fetch: createTestFetch({ port: publicApp.port, host: PUBLIC_HOST }),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({ name: 'get_household_context', arguments: {} });
    expect(result.isError).toBeUndefined();
    return HouseholdContextSchema.parse(result.structuredContent);
  } finally {
    await client.close();
  }
}

const ErrorBody = z.object({ error: z.string() });

async function auditCount(db: Kysely<unknown>, action: string): Promise<number> {
  const result = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM prosperity.audit_log WHERE action = ${action}`.execute(db);
  return result.rows[0]?.n ?? 0;
}

async function statusOf(db: Kysely<unknown>, memberId: string): Promise<string[]> {
  const result = await sql<{ status: string }>`
    SELECT status FROM prosperity.members WHERE id = ${memberId}`.execute(db);
  return result.rows.map((row) => row.status);
}

describe('traceur : la promotion par la page, vue par Claude', () => {
  it('[governance:tracer] Alice promeut Bruno ; son contexte rend role admin ; audit member.promote distinct d’une révocation', async () => {
    await withHousehold(async (household) => {
      const { db, admin, adminId, memberId } = household;
      const before = await contextOf(household, memberId);
      expect(before.member.role).toBe('member');

      const promoted = await promoteByPage(admin, memberId);

      expect(promoted.status).toBe(200);
      const after = await contextOf(household, memberId);
      expect(after.member.role).toBe('admin');
      const audit = await sql<{ actor_member_id: string; target_member_id: string }>`
        SELECT actor_member_id, target_member_id FROM prosperity.audit_log
        WHERE action = 'member.promote'`.execute(db);
      expect(audit.rows).toEqual([{ actor_member_id: adminId, target_member_id: memberId }]);
      expect(await auditCount(db, 'member.revoke')).toBe(0);
    });
  });

  it('[governance:last-admin-page] la seule admin qui tente de se révoquer par la page reçoit un refus et reste active', async () => {
    await withHousehold(async ({ db, admin, adminId }) => {
      const refused = await revokeByPage(admin, adminId);

      expect(refused.status).toBe(409);
      expect(JSON.parse(refused.text)).toEqual({ error: 'last_admin' });
      expect(await statusOf(db, adminId)).toEqual(['active']);
      expect(await auditCount(db, 'member.revoke')).toBe(0);
    });
  });
});

describe('actes séparés et refus de la promotion', () => {
  it('[governance:separate-acts] un nonce de step-up member.promote présenté à /revoke est refusé (403) ; la promotion sans step-up aussi', async () => {
    await withHousehold(async ({ db, admin, memberId }) => {
      const promoteNonce = await adminStepUp(admin, 'member.promote', { memberId });
      const asRevoke = await admin.client.post(
        `/members/${memberId}/revoke`,
        { assertion: promoteNonce },
        { cookie: admin.cookie },
      );
      const bare = await admin.client.post(
        `/members/${memberId}/promote`,
        {},
        { cookie: admin.cookie },
      );

      expect([asRevoke.status, bare.status]).toEqual([403, 403]);
      expect(await statusOf(db, memberId)).toEqual(['active']);
      expect(await auditCount(db, 'member.revoke')).toBe(0);
      expect(await auditCount(db, 'member.promote')).toBe(0);
    });
  });

  it('[governance:promote-refusals] promouvoir un admin (409), un révoqué (409) ou un inconnu (404) ne change rien', async () => {
    await withHousehold(async ({ db, admin, adminId, memberId }) => {
      const revokedId = await seedMember(db, {
        displayName: 'Rémi',
        email: 'remi@example.test',
        role: 'member',
        status: 'revoked',
      });
      const targets = [adminId, revokedId, '01900000-0000-7000-8000-000000000999', 'pas-un-uuid'];
      const results = [];
      for (const id of targets) {
        results.push(await promoteByPage(admin, id));
      }

      expect(results.map((r) => r.status)).toEqual([409, 409, 404, 404]);
      expect(results.slice(0, 2).map((r) => ErrorBody.parse(JSON.parse(r.text)))).toEqual([
        { error: 'already_admin' },
        { error: 'target_revoked' },
      ]);
      expect(await auditCount(db, 'member.promote')).toBe(0);
      expect(await statusOf(db, memberId)).toEqual(['active']);
    });
  });
});

/** SQLSTATE de l'erreur PostgreSQL qui rejette `attempt`, `undefined` si elle réussit. */
async function sqlStateOf(attempt: Promise<unknown>): Promise<string | undefined> {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    return error instanceof DatabaseError ? error.code : 'not-a-database-error';
  }
}

/** Base migrée, ouverte sous le rôle applicatif : un foyer et un admin actif (Alice), sans application. */
async function withDatabase(
  run: (db: Kysely<unknown>, adminId: string) => Promise<void>,
  options: { readonly household: boolean } = { household: true },
): Promise<void> {
  const { db, drop } = await openAppDatabase();
  try {
    if (options.household) {
      await seedHousehold(db, { name: 'Foyer Dupont' });
    }
    const adminId = await seedMember(db, {
      displayName: 'Alice',
      email: 'alice@example.test',
      role: 'admin',
    });
    await run(db, adminId);
  } finally {
    await drop();
  }
}

const REVOKED_AT = '2026-02-01T00:00:00Z';

/** Révocation SQL brute, dans sa propre transaction : l'erreur éventuelle est levée au `COMMIT`. */
function revokeInTransaction(db: Kysely<unknown>, memberId: string): Promise<unknown> {
  return db.transaction().execute((trx) =>
    sql`UPDATE prosperity.members SET status = 'revoked', revoked_at = ${REVOKED_AT}
      WHERE id = ${memberId}`.execute(trx),
  );
}

describe('garde SQL : le foyer ne reste jamais sans admin actif', () => {
  it('[governance:sql-last-admin] révoquer le seul admin actif échoue au COMMIT (P0001), rien ne change', async () => {
    await withDatabase(async (db, adminId) => {
      expect(await sqlStateOf(revokeInTransaction(db, adminId))).toBe('P0001');
      expect(await statusOf(db, adminId)).toEqual(['active']);
    });
  });

  it('[governance:sql-demote] rétrograder le seul admin en membre échoue aussi (P0001)', async () => {
    await withDatabase(async (db, adminId) => {
      const demote = db
        .transaction()
        .execute((trx) =>
          sql`UPDATE prosperity.members SET role = 'member' WHERE id = ${adminId}`.execute(trx),
        );
      expect(await sqlStateOf(demote)).toBe('P0001');
    });
  });

  it('[governance:sql-second-admin] avec un second admin actif, la révocation réussit', async () => {
    await withDatabase(async (db, adminId) => {
      await seedMember(db, { displayName: 'Dora', email: 'dora@example.test', role: 'admin' });
      expect(await sqlStateOf(revokeInTransaction(db, adminId))).toBeUndefined();
      expect(await statusOf(db, adminId)).toEqual(['revoked']);
    });
  });

  it('[governance:sql-deferred] révoquer l’admin puis en promouvoir un autre dans une même transaction réussit : la garde est jugée au COMMIT', async () => {
    await withDatabase(async (db, adminId) => {
      const bruno = await seedMember(db, {
        displayName: 'Bruno',
        email: 'bruno@example.test',
        role: 'member',
      });
      const swap = db.transaction().execute(async (trx) => {
        await sql`UPDATE prosperity.members SET status = 'revoked', revoked_at = ${REVOKED_AT}
          WHERE id = ${adminId}`.execute(trx);
        await sql`UPDATE prosperity.members SET role = 'admin' WHERE id = ${bruno}`.execute(trx);
      });
      expect(await sqlStateOf(swap)).toBeUndefined();
      expect(await statusOf(db, adminId)).toEqual(['revoked']);
    });
  });

  it('[governance:sql-no-household] sans foyer, la garde ne s’applique pas', async () => {
    await withDatabase(
      async (db, adminId) => {
        expect(await sqlStateOf(revokeInTransaction(db, adminId))).toBeUndefined();
      },
      { household: false },
    );
  });
});
