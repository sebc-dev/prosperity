import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { IdentityTables } from '../src/modules/identity/adapters/db/tables.ts';
import { adminClient, adminLogin, adminStepUp, startAdminApp } from './support/admin.ts';
import type { AdminSession, RunningAdminApp } from './support/admin.ts';
import { TEST_ORIGIN } from './support/config.ts';
import { send } from './support/http.ts';
import { seedMember, seedPasskey } from './support/members.ts';
import { startOAuthFixture } from './support/oauth-fixture.ts';
import type { OAuthFixture } from './support/oauth-fixture.ts';
import { CLAUDE_CLIENT_ID, createPkce, postToken } from './support/oauth-flow.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';

const PUBLIC_HOST = 'prosperity.test';

const Tokens = z.object({ access_token: z.string(), refresh_token: z.string() });

interface Household {
  readonly fixture: OAuthFixture;
  readonly app: RunningAdminApp;
  /** Carole, admin connectée à la page d'admin. */
  readonly admin: AdminSession;
  readonly adminId: string;
  /** Bruno, membre ordinaire : c'est lui que l'admin révoque (le membre du fixture OAuth). */
  readonly memberId: string;
}

/** Foyer d'un admin (Carole) et d'un membre (Bruno) ; les deux applications partagent la base et l'horloge. */
async function withHousehold(run: (household: Household) => Promise<void>): Promise<void> {
  const fixture = await startOAuthFixture();
  const { db, config, memberId } = fixture;
  const app = await startAdminApp({ config, db, clock: fixture.app.clock });
  try {
    const authenticator = createVirtualAuthenticator({
      rpId: config.rpId,
      origin: config.adminOrigin,
    });
    const adminId = await seedMember(db, {
      displayName: 'Carole',
      email: 'carole@example.test',
      role: 'admin',
    });
    await seedPasskey(db, adminId, authenticator);
    // Le membre du fixture est amorcé admin : il redevient un membre ordinaire une fois Carole en place.
    await db
      .$extendTables<IdentityTables>()
      .updateTable('prosperity.members')
      .set({ role: 'member' })
      .where('id', '=', memberId)
      .execute();
    const admin = await adminLogin(adminClient(app, config), authenticator);
    await run({ fixture, app, admin, adminId, memberId });
  } finally {
    await app.close();
    await fixture.close();
  }
}

/** Jetons de Bruno : le flux OAuth complet (passkey, consentement, échange du code). */
async function tokensOf(fixture: OAuthFixture) {
  const browser = fixture.newBrowser();
  const pkce = createPkce();
  const code = (await fixture.authorize(browser, pkce)).get('code') ?? '';
  const response = await fixture.exchange(browser, pkce, code);
  expect(response.status).toBe(200);
  return { browser, tokens: Tokens.parse(JSON.parse(response.text)) };
}

/** `POST /mcp` (initialize) avec ce jeton d'accès : seul le statut HTTP compte ici. */
async function mcpStatus(fixture: OAuthFixture, accessToken: string): Promise<number> {
  const initialize = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    },
  };
  const response = await send({
    port: fixture.app.port,
    method: 'POST',
    path: '/mcp',
    host: PUBLIC_HOST,
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(initialize),
  });
  return response.status;
}

/** L'admin révoque `memberId` par la page : step-up lié à l'acte, puis `POST /members/:id/revoke`. */
async function revokeByPage(session: AdminSession, memberId: string) {
  const assertion = await adminStepUp(session, 'member.revoke', { memberId });
  return session.client.post(
    `/members/${memberId}/revoke`,
    { assertion },
    { cookie: session.cookie },
  );
}

async function scalar(db: Kysely<unknown>, query: ReturnType<typeof sql<{ n: number }>>) {
  const result = await query.execute(db);
  return result.rows[0]?.n ?? 0;
}

describe('traceur : la révocation par l’admin coupe l’accès du membre', () => {
  it('[revocation:tracer] jeton d’accès, refresh, passkey et payloads de Bruno sont morts dès l’appel suivant', async () => {
    await withHousehold(async ({ fixture, admin, adminId, memberId }) => {
      const { db } = fixture;
      const { browser, tokens } = await tokensOf(fixture);
      expect(await mcpStatus(fixture, tokens.access_token)).toBe(200);

      const revoked = await revokeByPage(admin, memberId);

      expect(revoked.status).toBe(200);
      expect(await mcpStatus(fixture, tokens.access_token)).toBe(401);
      const refresh = await postToken(browser, TEST_ORIGIN, {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: CLAUDE_CLIENT_ID,
        resource: `${TEST_ORIGIN}/mcp`,
      });
      expect(JSON.parse(refresh.text)).toMatchObject({ error: 'invalid_grant' });
      const login = await fixture.reachConsent(fixture.newBrowser(), createPkce());
      expect(login.page.status).not.toBe(200);
      expect(login.external).toBeUndefined();

      expect(
        await scalar(
          db,
          sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.oidc_payloads
            WHERE account_id = ${memberId}`,
        ),
      ).toBe(0);
      const member = await sql<{ status: string; revoked_at: string | null }>`
        SELECT status, revoked_at::text AS revoked_at FROM prosperity.members
        WHERE id = ${memberId}`.execute(db);
      expect(member.rows.map((row) => row.status)).toEqual(['revoked']);
      expect(member.rows.map((row) => row.revoked_at === null)).toEqual([false]);
      expect(
        await scalar(
          db,
          sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.passkeys
            WHERE member_id = ${memberId} AND disabled_at IS NULL`,
        ),
      ).toBe(0);
      const audit = await sql<{ actor_member_id: string; target_member_id: string }>`
        SELECT actor_member_id, target_member_id FROM prosperity.audit_log
        WHERE action = 'member.revoke'`.execute(db);
      expect(audit.rows).toEqual([{ actor_member_id: adminId, target_member_id: memberId }]);
    });
  });
});

async function memberRow(db: Kysely<unknown>, memberId: string) {
  const result = await sql<{ status: string }>`
    SELECT status FROM prosperity.members WHERE id = ${memberId}`.execute(db);
  return result.rows.map((row) => row.status);
}

async function revokeAudits(db: Kysely<unknown>): Promise<number> {
  return scalar(
    db,
    sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.audit_log
      WHERE action = 'member.revoke'`,
  );
}

describe('refus : aucune écriture ni audit', () => {
  it('[revocation:no-step-up] sans assertion, ou avec le nonce d’un autre acte ou d’une autre cible, la révocation est refusée (403)', async () => {
    await withHousehold(async ({ fixture, admin, memberId }) => {
      const { db } = fixture;
      const path = `/members/${memberId}/revoke`;
      const missing = await admin.client.post(path, {}, { cookie: admin.cookie });
      const otherAction = await adminStepUp(admin, 'invitation.revoke', { memberId });
      const wrongAction = await admin.client.post(
        path,
        { assertion: otherAction },
        { cookie: admin.cookie },
      );
      const otherTarget = await adminStepUp(admin, 'member.revoke', {
        memberId: '01900000-0000-7000-8000-000000000999',
      });
      const wrongTarget = await admin.client.post(
        path,
        { assertion: otherTarget },
        { cookie: admin.cookie },
      );

      expect([missing.status, wrongAction.status, wrongTarget.status]).toEqual([403, 403, 403]);
      expect(await memberRow(db, memberId)).toEqual(['active']);
      expect(await revokeAudits(db)).toBe(0);
    });
  });

  it('[revocation:last-admin] le seul admin ne peut pas se révoquer (409), rien ne change', async () => {
    await withHousehold(async ({ fixture, admin, adminId }) => {
      const { db } = fixture;

      const refused = await revokeByPage(admin, adminId);

      expect(refused.status).toBe(409);
      expect(JSON.parse(refused.text)).toEqual({ error: 'last_admin' });
      expect(await memberRow(db, adminId)).toEqual(['active']);
      expect(await revokeAudits(db)).toBe(0);
    });
  });

  it('[revocation:twice] révoquer un membre déjà révoqué est refusé (409) sans second audit', async () => {
    await withHousehold(async ({ fixture, admin, memberId }) => {
      expect((await revokeByPage(admin, memberId)).status).toBe(200);

      const again = await revokeByPage(admin, memberId);

      expect(again.status).toBe(409);
      expect(JSON.parse(again.text)).toEqual({ error: 'already_revoked' });
      expect(await revokeAudits(fixture.db)).toBe(1);
    });
  });

  it('[revocation:unknown] une cible inconnue, ou qui n’est pas un UUID, répond 404 après un step-up valable', async () => {
    await withHousehold(async ({ admin }) => {
      for (const id of ['01900000-0000-7000-8000-000000000999', 'pas-un-uuid']) {
        const refused = await revokeByPage(admin, id);
        expect(refused.status).toBe(404);
      }
    });
  });
});

describe('révocation d’un admin : ses sessions d’admin sont révoquées', () => {
  it('[revocation:admin-session] l’admin révoqué perd sa session ; le membre garde sa ligne', async () => {
    await withHousehold(async ({ fixture, app, admin, adminId }) => {
      const { db, config } = fixture;
      const authenticator = createVirtualAuthenticator({
        rpId: config.rpId,
        origin: config.adminOrigin,
      });
      const doraId = await seedMember(db, {
        displayName: 'Dora',
        email: 'dora@example.test',
        role: 'admin',
      });
      await seedPasskey(db, doraId, authenticator);
      const dora = await adminLogin(adminClient(app, config), authenticator);
      expect((await dora.client.get('/', { cookie: dora.cookie })).status).toBe(200);

      expect((await revokeByPage(admin, doraId)).status).toBe(200);

      const afterwards = await dora.client.get('/', { cookie: dora.cookie });
      expect(afterwards.status).toBe(303);
      expect(afterwards.headers['location']).toBe('/login');
      expect(
        await scalar(
          db,
          sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.admin_sessions
            WHERE member_id = ${doraId} AND revoked_at IS NULL`,
        ),
      ).toBe(0);
      expect(await memberRow(db, doraId)).toEqual(['revoked']);
      expect(await memberRow(db, adminId)).toEqual(['active']);
    });
  });
});
