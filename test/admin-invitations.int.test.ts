import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { adminClient, adminLogin, adminStepUp, startAdminApp } from './support/admin.ts';
import type { AdminSession, RunningAdminApp } from './support/admin.ts';
import { openAppDatabase } from './support/app.ts';
import { testConfig } from './support/config.ts';
import { seedHousehold, seedMember, seedPasskey } from './support/members.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';

const CODE_FORMAT = /INV-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/u;

interface Fixture {
  readonly db: Kysely<unknown>;
  readonly app: RunningAdminApp;
  readonly session: AdminSession;
  readonly adminId: string;
}

/** Foyer d'Alice (admin connectée par passkey), application d'admin devant la base. */
async function withAdmin(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const config = await testConfig();
  const database = await openAppDatabase();
  const app = await startAdminApp({ config, db: database.db });
  try {
    await seedHousehold(database.db);
    const authenticator = createVirtualAuthenticator({
      rpId: config.rpId,
      origin: config.adminOrigin,
    });
    const adminId = await seedMember(database.db, {
      displayName: 'Alice',
      email: 'alice@example.test',
      role: 'admin',
    });
    await seedPasskey(database.db, adminId, authenticator);
    const session = await adminLogin(adminClient(app, config), authenticator);
    await run({ db: database.db, app, session, adminId });
  } finally {
    await app.close();
    await database.drop();
  }
}

async function count(
  db: Kysely<unknown>,
  table: 'prosperity.invitations' | 'prosperity.admin_stepups',
) {
  const result = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM ${sql.table(table)}`.execute(db);
  return result.rows[0]?.n ?? 0;
}

async function auditActions(db: Kysely<unknown>): Promise<string[]> {
  const result = await sql<{ action: string }>`
    SELECT action FROM prosperity.audit_log WHERE action LIKE 'invitation.%'
    ORDER BY occurred_at, id`.execute(db);
  return result.rows.map((row) => row.action);
}

const BRUNO = { emailLabel: 'bruno@example.test', displayName: 'Bruno' };

describe('traceur : session d’admin, step-up, invitation affichée une fois', () => {
  it('[admin-invitations:tracer] un acte lié à un step-up crée l’invitation ; le code n’est affiché qu’une fois', async () => {
    await withAdmin(async ({ db, session }) => {
      const assertion = await adminStepUp(session, 'invitation.create', BRUNO);

      const created = await session.client.post(
        '/invitations',
        { ...BRUNO, assertion },
        { cookie: session.cookie },
      );

      expect(created.status).toBe(200);
      expect(created.headers['cache-control']).toBe('no-store');
      const code = CODE_FORMAT.exec(created.text)?.[0] ?? '';
      expect(code).toMatch(CODE_FORMAT);
      expect(created.text).toContain('Bruno');

      const listed = await session.client.get('/invitations', { cookie: session.cookie });
      expect(listed.status).toBe(200);
      expect(listed.text).toContain('bruno@example.test');
      expect(listed.text).toContain('utilisable');
      expect(listed.text).not.toContain('INV-');
      expect(listed.text).not.toContain(code);

      expect(await count(db, 'prosperity.invitations')).toBe(1);
      expect(await auditActions(db)).toEqual(['invitation.create']);
    });
  });

  it('[admin-invitations:no-step-up] sans assertion de step-up, la création est refusée (403) et n’écrit rien', async () => {
    await withAdmin(async ({ db, session }) => {
      const missing = await session.client.post('/invitations', BRUNO, { cookie: session.cookie });
      const forged = await session.client.post(
        '/invitations',
        {
          ...BRUNO,
          assertion: session.authenticator.authenticate({ challenge: 'defi-jamais-emis' }),
        },
        { cookie: session.cookie },
      );

      expect(missing.status).toBe(403);
      expect(forged.status).toBe(403);
      expect(forged.text).not.toContain('INV-');
      expect(await count(db, 'prosperity.invitations')).toBe(0);
      expect(await auditActions(db)).toEqual([]);
    });
  });
});
