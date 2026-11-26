import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Config } from '../../src/config/index.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { adminClient, adminLogin, adminStepUp, startAdminApp } from './admin.ts';
import type { AdminSession, RunningAdminApp } from './admin.ts';
import { openAppDatabase, startPublicApp } from './app.ts';
import type { RunningPublicApp } from './app.ts';
import { TEST_ORIGIN, testConfig } from './config.ts';
import { createTestFetch } from './http.ts';
import { seedHousehold, seedMember, seedPasskey } from './members.ts';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  authorizeUrl,
  createBrowser,
  postToken,
} from './oauth-flow.ts';
import type { Browser, Pkce } from './oauth-flow.ts';
import { createVirtualAuthenticator } from './virtual-authenticator.ts';
import type { VirtualAuthenticator } from './virtual-authenticator.ts';

const STATE = 'etat-invitation-7';
const MCP_URL = `${TEST_ORIGIN}/mcp`;
const HOST = 'prosperity.test';
const CODE_FORMAT = /INV-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/u;
const Tokens = z.object({ access_token: z.string() });

/** Invitation créée par la page d'admin : son code (affiché une fois) et son identifiant. */
interface IssuedInvitation {
  readonly code: string;
  readonly id: string;
}

/**
 * Foyer d'Alice (admin connectée à l'application d'admin) et application publique devant la même
 * base et la même horloge : le parcours d'un invité de bout en bout, sans intervention du modèle.
 */
export interface InvitationJourney {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock: FixedClock;
  readonly publicApp: RunningPublicApp;
  readonly adminApp: RunningAdminApp;
  readonly admin: AdminSession;
  readonly adminId: string;
  /** Crée une invitation par la page d'admin (step-up compris) ; le code est celui de la réponse. */
  invite(input: {
    readonly emailLabel: string;
    readonly displayName: string;
  }): Promise<IssuedInvitation>;
  /** Révoque une invitation par la page d'admin (step-up compris) ; rend le statut HTTP. */
  revoke(id: string): Promise<number>;
  newBrowser(): Browser;
  /** Authentificateur logiciel d'un invité, annonçant l'origine publique. */
  newAuthenticator(): VirtualAuthenticator;
  /** `/authorize` jusqu'à l'écran de login : l'URL de l'interaction. */
  startAuthorization(browser: Browser, pkce: Pkce): Promise<string>;
  /** Jeton d'accès obtenu en échangeant le code d'autorisation de la redirection finale. */
  exchange(browser: Browser, pkce: Pkce, code: string): Promise<string>;
  /** `get_household_context` appelé avec ce jeton, par le vrai transport MCP. */
  householdContext(accessToken: string): Promise<unknown>;
  close(): Promise<void>;
}

const COUNTS = {
  members: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.members`,
  passkeys: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.passkeys`,
  unconsumed: sql<{ n: number }>`
    SELECT count(*)::int AS n FROM prosperity.invitations WHERE consumed_at IS NULL`,
};

/** Décompte des lignes d'une table ; `unconsumed` : invitations jamais consommées. */
export async function countRows(db: Kysely<unknown>, table: keyof typeof COUNTS): Promise<number> {
  const result = await COUNTS[table].execute(db);
  return result.rows[0]?.n ?? 0;
}

type AdminActions = Pick<InvitationJourney, 'invite' | 'revoke'>;

/** Actes d'invitation de la page d'admin, chacun précédé de son step-up. */
function adminActions(admin: AdminSession, db: Kysely<unknown>): AdminActions {
  return {
    async invite(input) {
      const assertion = await adminStepUp(admin, 'invitation.create', input);
      const created = await admin.client.post(
        '/invitations',
        { ...input, assertion },
        { cookie: admin.cookie },
      );
      const code = CODE_FORMAT.exec(created.text)?.[0];
      const rows = await sql<{ id: string }>`
        SELECT id FROM prosperity.invitations WHERE email_label = ${input.emailLabel}`.execute(db);
      const id = rows.rows[0]?.id;
      if (code === undefined || id === undefined) {
        throw new Error(`invitation non créée (${String(created.status)})`);
      }
      return { code, id };
    },
    async revoke(id) {
      const assertion = await adminStepUp(admin, 'invitation.revoke', { invitationId: id });
      const response = await admin.client.post(
        `/invitations/${id}/revoke`,
        { assertion },
        { cookie: admin.cookie },
      );
      return response.status;
    },
  };
}

type PublicSteps = Pick<
  InvitationJourney,
  'newBrowser' | 'newAuthenticator' | 'startAuthorization' | 'exchange' | 'householdContext'
>;

/** Ce que fait un invité côté public : navigateur, authentificateur, autorisation, jeton, MCP. */
function publicSteps(publicApp: RunningPublicApp, config: Config): PublicSteps {
  return {
    newBrowser: () => createBrowser({ port: publicApp.port, origin: TEST_ORIGIN }),
    newAuthenticator: () =>
      createVirtualAuthenticator({ rpId: config.rpId, origin: config.publicOrigin }),
    async startAuthorization(browser, pkce) {
      const start = await browser.navigate(authorizeUrl(TEST_ORIGIN, { pkce, state: STATE }));
      return start.page.url;
    },
    async exchange(browser, pkce, code) {
      const response = await postToken(browser, TEST_ORIGIN, {
        grant_type: 'authorization_code',
        code,
        code_verifier: pkce.verifier,
        redirect_uri: CLAUDE_CALLBACK,
        client_id: CLAUDE_CLIENT_ID,
        resource: MCP_URL,
      });
      return Tokens.parse(JSON.parse(response.text)).access_token;
    },
    async householdContext(accessToken) {
      const mcp = new Client({ name: 'test-client', version: '1.0.0' });
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL(MCP_URL), {
          fetch: createTestFetch({ port: publicApp.port, host: HOST }),
          requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
        }),
      );
      try {
        const result = await mcp.callTool({ name: 'get_household_context', arguments: {} });
        return result.structuredContent;
      } finally {
        await mcp.close();
      }
    },
  };
}

/** Foyer d'Alice, admin enrôlée par passkey sur l'origine d'admin. */
async function seedAdmin(db: Kysely<unknown>, config: Config) {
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
  return { adminId, authenticator };
}

export async function startInvitationJourney(): Promise<InvitationJourney> {
  const config = await testConfig();
  const database = await openAppDatabase();
  const { db } = database;
  const clock = fixedClock(Temporal.Now.instant());
  const { adminId, authenticator } = await seedAdmin(db, config);
  const adminApp = await startAdminApp({ config, db, clock });
  const publicApp = await startPublicApp({ config, db, clock, captureLogs: true });
  const admin = await adminLogin(adminClient(adminApp, config), authenticator);
  return {
    config,
    db,
    clock,
    publicApp,
    adminApp,
    admin,
    adminId,
    ...adminActions(admin, db),
    ...publicSteps(publicApp, config),
    async close() {
      await Promise.all([publicApp.close(), adminApp.close()]);
      await database.drop();
    },
  };
}
