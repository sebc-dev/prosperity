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
