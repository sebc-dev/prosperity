import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Config } from '../src/config/index.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import { adminClient, startAdminApp } from './support/admin.ts';
import type { AdminClient, RunningAdminApp } from './support/admin.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { createTestFetch } from './support/http.ts';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  answerConsent,
  authorizeUrl,
  createBrowser,
  createPkce,
  loginWithPasskey,
  postToken,
} from './support/oauth-flow.ts';
import { MCP_URL, STATE } from './support/oauth-fixture.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';
import type { VirtualAuthenticator } from './support/virtual-authenticator.ts';

const SECRET = 'amorcage-'.repeat(5);
const WRONG_SECRET = 'mauvais-'.repeat(5);
const INPUT = {
  householdName: 'Foyer des Tests',
  displayName: 'Alice',
  email: 'alice@example.test',
};

const COUNTS = {
  household: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.household`,
  members: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.members`,
  passkeys: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.passkeys`,
  audit_log: sql<{ n: number }>`SELECT count(*)::int AS n FROM prosperity.audit_log`,
  webauthn_challenges: sql<{
    n: number;
  }>`SELECT count(*)::int AS n FROM prosperity.webauthn_challenges`,
};

async function count(db: Kysely<unknown>, table: keyof typeof COUNTS): Promise<number> {
  return (await COUNTS[table].execute(db)).rows[0]?.n ?? 0;
}

interface Fixture {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly admin: RunningAdminApp;
  readonly client: AdminClient;
  readonly authenticator: VirtualAuthenticator;
}

/** Base sans foyer, application d'admin devant elle, authentificateur logiciel sur l'origine d'admin. */
async function withFixture(
  env: Record<string, string>,
  run: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const config = await testConfig(env);
  const database = await openAppDatabase();
  const admin = await startAdminApp({ config, db: database.db });
  try {
    await run({
      config,
      db: database.db,
      admin,
      client: adminClient(admin, config),
      authenticator: createVirtualAuthenticator({ rpId: config.rpId, origin: config.adminOrigin }),
    });
  } finally {
    await admin.close();
    await database.drop();
  }
}

const withSecret = (run: (fixture: Fixture) => Promise<void>) =>
  withFixture({ PROSPERITY_BOOTSTRAP_SECRET: SECRET }, run);

/** Des options d'enrôlement, l'authentificateur logiciel n'en lit que le défi. */
const CreationOptions = z.object({ challenge: z.string() });

/** Les trois routes de bootstrap, jouées comme la page : options, enrôlement, vérification. */
async function bootstrapByPage(fixture: Fixture) {
  const options = await fixture.client.post('/bootstrap/options', { secret: SECRET, ...INPUT });
  const creation = CreationOptions.parse(JSON.parse(options.text));
  const verify = await fixture.client.post(
    '/bootstrap/verify',
    fixture.authenticator.register(creation),
  );
  return { options, verify };
}

const TokenResponse = z.object({ access_token: z.string() });

/** Flux OAuth public complet avec la passkey du bootstrap, rejouée sur l'origine publique. */
async function accessTokenWith(
  fixture: Fixture,
  authenticator: VirtualAuthenticator,
): Promise<string> {
  const { config, db } = fixture;
  const publicApp = await startPublicApp({ config, db });
  try {
    const browser = createBrowser({ port: publicApp.port, origin: TEST_ORIGIN });
    const pkce = createPkce();
    const start = await browser.navigate(authorizeUrl(TEST_ORIGIN, { pkce, state: STATE }));
    const onPublicOrigin = {
      authenticate: (options: { readonly challenge: string }) =>
        authenticator.authenticate(options, { origin: config.publicOrigin }),
    };
    const login = await loginWithPasskey(browser, start.page.url, onPublicOrigin);
    const done = await answerConsent(browser, login.page.url, 'consent');
    const response = await postToken(browser, TEST_ORIGIN, {
      grant_type: 'authorization_code',
      code: done.external?.searchParams.get('code') ?? '',
      code_verifier: pkce.verifier,
      redirect_uri: CLAUDE_CALLBACK,
      client_id: CLAUDE_CLIENT_ID,
      resource: MCP_URL,
    });
    expect(response.status).toBe(200);
    return TokenResponse.parse(JSON.parse(response.text)).access_token;
  } finally {
    await publicApp.close();
  }
}

/** `get_household_context` rendu par le vrai transport MCP de l'application publique. */
async function householdContextOf(fixture: Fixture, accessToken: string) {
  const publicApp = await startPublicApp({ config: fixture.config, db: fixture.db });
  const mcp = new Client({ name: 'test-client', version: '1.0.0' });
  try {
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(MCP_URL), {
        fetch: createTestFetch({ port: publicApp.port, host: 'prosperity.test' }),
        requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
      }),
    );
    return (await mcp.callTool({ name: 'get_household_context', arguments: {} })).structuredContent;
  } finally {
    await mcp.close();
    await publicApp.close();
  }
}

describe('traceur : bootstrap par la page d’admin, puis jeton public avec la même passkey', () => {
  it('[admin-bootstrap:tracer] crée foyer, admin, passkey et audit, puis la passkey ouvre un jeton Claude', async () => {
    await withSecret(async (fixture) => {
      const page = await fixture.client.get('/bootstrap');
      expect(page.status).toBe(200);
      expect(page.text).toContain('/assets/admin.js');
      expect(page.text).toContain('/assets/webauthn-browser.js');

      const { options, verify } = await bootstrapByPage(fixture);
      expect(options.status).toBe(200);
      expect(verify.status).toBe(200);
      expect(await count(fixture.db, 'household')).toBe(1);
      expect(await count(fixture.db, 'members')).toBe(1);
      expect(await count(fixture.db, 'passkeys')).toBe(1);
      expect(await count(fixture.db, 'audit_log')).toBe(1);

      const token = await accessTokenWith(fixture, fixture.authenticator);
      expect(await householdContextOf(fixture, token)).toMatchObject({
        member: { display_name: 'Alice', email: 'alice@example.test', role: 'admin' },
        household: { name: 'Foyer des Tests' },
      });
    });
  });
});

describe('le bootstrap se ferme après succès et sans secret', () => {
  it('[admin-bootstrap:closed-after-success] GET et POST répondent 404 une fois le foyer créé', async () => {
    await withSecret(async (fixture) => {
      expect((await bootstrapByPage(fixture)).verify.status).toBe(200);

      const again = await Promise.all([
        fixture.client.get('/bootstrap'),
        fixture.client.post('/bootstrap/options', { secret: SECRET, ...INPUT }),
        fixture.client.post('/bootstrap/verify', {}),
      ]);

      expect(again.map((response) => response.status)).toEqual([404, 404, 404]);
      expect(await count(fixture.db, 'household')).toBe(1);
      // Le seul défi est celui du premier bootstrap : les routes fermées n'en écrivent aucun.
      expect(await count(fixture.db, 'webauthn_challenges')).toBe(1);
    });
  });

  it('[admin-bootstrap:disabled] sans secret configuré, les trois routes répondent 404', async () => {
    await withFixture({}, async (fixture) => {
      const responses = await Promise.all([
        fixture.client.get('/bootstrap'),
        fixture.client.post('/bootstrap/options', { secret: SECRET, ...INPUT }),
        fixture.client.post('/bootstrap/verify', {}),
      ]);

      expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
      expect(await count(fixture.db, 'household')).toBe(0);
    });
  });
});

describe('secret faux, corps invalides et limitation des essais', () => {
  it('[admin-bootstrap:wrong-secret] un secret faux est refusé sans écriture ni écho du secret', async () => {
    await withSecret(async (fixture) => {
      const response = await fixture.client.post('/bootstrap/options', {
        secret: WRONG_SECRET,
        ...INPUT,
      });

      expect(response.status).toBe(403);
      expect(response.text).not.toContain(WRONG_SECRET);
      expect(response.text).not.toContain(SECRET);
      expect(await count(fixture.db, 'webauthn_challenges')).toBe(0);
      expect(await count(fixture.db, 'household')).toBe(0);
    });
  });

  it('[admin-bootstrap:invalid-body] un corps mal formé ou une saisie invalide est refusé (400)', async () => {
    await withSecret(async (fixture) => {
      const missing = await fixture.client.post('/bootstrap/options', { secret: SECRET });
      const blank = await fixture.client.post('/bootstrap/options', {
        secret: SECRET,
        ...INPUT,
        householdName: '   ',
      });
      const verify = await fixture.client.post('/bootstrap/verify', { id: 'x' });

      expect([missing.status, blank.status, verify.status]).toEqual([400, 400, 400]);
      expect(await count(fixture.db, 'webauthn_challenges')).toBe(0);
    });
  });

  it('[admin-bootstrap:rate-limit] les essais de secret sont limités par minute', async () => {
    await withSecret(async (fixture) => {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 11; attempt += 1) {
        const response = await fixture.client.post('/bootstrap/options', {
          secret: WRONG_SECRET,
          ...INPUT,
        });
        statuses.push(response.status);
      }

      expect(statuses.slice(0, 10)).toEqual(Array.from({ length: 10 }, () => 403));
      expect(statuses[10]).toBe(429);
    });
  });
});

describe('le secret n’apparaît dans aucune ligne de journal', () => {
  it('[admin-bootstrap:no-secret-in-logs] ni en parcours nominal, ni en refus, ni sur une erreur serveur', async () => {
    await withSecret(async (fixture) => {
      await fixture.client.post('/bootstrap/options', { secret: WRONG_SECRET, ...INPUT });
      await fixture.client.post('/bootstrap/options', 'pas du JSON');
      await bootstrapByPage(fixture);
      // Erreur serveur : la base devient inaccessible pendant une requête qui porte le secret.
      await fixture.db.destroy();
      const failed = await fixture.client.post('/bootstrap/options', { secret: SECRET, ...INPUT });

      expect(failed.status).toBe(500);
      expect(fixture.admin.logLines.length).toBeGreaterThan(0);
      const everything = fixture.admin.logLines.join('\n');
      expect(everything).not.toContain(SECRET);
      expect(everything).not.toContain(WRONG_SECRET);
    });
  });
});
