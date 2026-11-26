import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Config } from '../src/config/index.ts';
import { openAppDatabase } from './support/app.ts';
import { adminClient, startAdminApp } from './support/admin.ts';
import type { AdminClient, RunningAdminApp } from './support/admin.ts';
import type { TestResponse } from './support/http.ts';
import { testConfig } from './support/config.ts';
import { seedHousehold, seedMember, seedPasskey } from './support/members.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';
import type { VirtualAuthenticator } from './support/virtual-authenticator.ts';

const COOKIE_NAME = '__Host-prosperity_admin';
const BOOTSTRAP_SECRET = 'amorcage-'.repeat(5);

/** Des options WebAuthn, l'authentificateur logiciel n'en lit que le défi. */
const Challenge = z.object({ challenge: z.string() });

interface Fixture {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly admin: RunningAdminApp;
  readonly client: AdminClient;
  /** Authentificateur logiciel sur l'origine d'admin. */
  readonly authenticator: () => VirtualAuthenticator;
}

/** Base vide, application d'admin devant elle ; chaque appel de `authenticator()` crée une passkey neuve. */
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
      authenticator: () =>
        createVirtualAuthenticator({ rpId: config.rpId, origin: config.adminOrigin }),
    });
  } finally {
    await admin.close();
    await database.drop();
  }
}

/** Passkey rejouée par un « navigateur » : options de connexion, assertion, vérification. */
async function login(fixture: Fixture, authenticator: VirtualAuthenticator): Promise<TestResponse> {
  const options = await fixture.client.post('/login/options', {});
  const assertion = authenticator.authenticate(Challenge.parse(JSON.parse(options.text)));
  return fixture.client.post('/login/verify', assertion);
}

/** Valeur `nom=jeton` du cookie de session posé par une réponse, sans ses attributs. */
function sessionCookie(response: TestResponse): string {
  const header = response.headers['set-cookie'];
  const line = (Array.isArray(header) ? header : [header]).find(
    (candidate) => candidate?.startsWith(`${COOKIE_NAME}=`) === true,
  );
  return line?.split(';')[0] ?? '';
}

function tokenOf(cookie: string): string {
  return cookie.slice(`${COOKIE_NAME}=`.length);
}

interface Seeded {
  readonly alice: VirtualAuthenticator;
}

/** Foyer avec Alice (admin, passkey), Bruno (membre actif) et Chloé (membre révoquée). */
async function seedHouseholdOfThree(fixture: Fixture): Promise<Seeded> {
  const { db } = fixture;
  await seedHousehold(db);
  const alice = fixture.authenticator();
  const aliceId = await seedMember(db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  await seedPasskey(db, aliceId, alice);
  await seedMember(db, { displayName: 'Bruno', email: 'bruno@example.test', role: 'member' });
  await seedMember(db, {
    displayName: 'Chloé',
    email: 'chloe@example.test',
    role: 'member',
    status: 'revoked',
  });
  return { alice };
}

async function sessionRows(db: Kysely<unknown>) {
  const result = await sql<{ hash: string; row: string }>`
    SELECT encode(token_hash, 'hex') AS hash, to_jsonb(s)::text AS row
    FROM prosperity.admin_sessions s`.execute(db);
  return result.rows;
}

describe('traceur : connexion d’admin par passkey jusqu’à la page des membres', () => {
  it('[admin-session:tracer] une passkey d’admin ouvre une session : cookie durci, condensat seul, membres listés', async () => {
    await withFixture({}, async (fixture) => {
      const { alice } = await seedHouseholdOfThree(fixture);

      const loginPage = await fixture.client.get('/login');
      const verified = await login(fixture, alice);

      expect(loginPage.status).toBe(200);
      expect(loginPage.text).toContain('data-action="login"');
      expect(verified.status).toBe(200);
      const cookie = sessionCookie(verified);
      const header = verified.headers['set-cookie'];
      const attributes = (Array.isArray(header) ? header[0] : header)?.split('; ').slice(1) ?? [];
      expect(attributes).toContain('Secure');
      expect(attributes).toContain('HttpOnly');
      expect(attributes).toContain('SameSite=Strict');
      expect(attributes).toContain('Path=/');
      expect(attributes.some((attribute) => /^domain=/i.test(attribute))).toBe(false);

      const members = await fixture.client.get('/', { cookie });
      expect(members.status).toBe(200);
      for (const text of ['Alice', 'alice@example.test', 'Bruno', 'Chloé', 'révoqué', 'actif']) {
        expect(members.text).toContain(text);
      }
      expect(members.text.indexOf('Alice')).toBeLessThan(members.text.indexOf('Bruno'));
      expect(members.text.indexOf('Bruno')).toBeLessThan(members.text.indexOf('Chloé'));

      const rows = await sessionRows(fixture.db);
      expect(rows).toHaveLength(1);
      const token = tokenOf(cookie);
      expect(rows[0]?.hash).toBe(createHash('sha256').update(token, 'utf8').digest('hex'));
      expect(rows[0]?.row).not.toContain(token);
    });
  });
});

describe('traceur : fin du bootstrap puis connexion avec la passkey créée', () => {
  it('[admin-session:after-bootstrap] `/` redirige vers `/login`, la passkey du bootstrap ouvre la session', async () => {
    await withFixture({ PROSPERITY_BOOTSTRAP_SECRET: BOOTSTRAP_SECRET }, async (fixture) => {
      const authenticator = fixture.authenticator();
      const options = await fixture.client.post('/bootstrap/options', {
        secret: BOOTSTRAP_SECRET,
        householdName: 'Foyer des Tests',
        displayName: 'Alice',
        email: 'alice@example.test',
      });
      const created = await fixture.client.post(
        '/bootstrap/verify',
        authenticator.register(Challenge.parse(JSON.parse(options.text))),
      );
      expect(created.status).toBe(200);

      const anonymous = await fixture.client.get('/');
      expect(anonymous.status).toBe(303);
      expect(anonymous.headers['location']).toBe('/login');

      const verified = await login(fixture, authenticator);
      expect(verified.status).toBe(200);
      const members = await fixture.client.get('/', { cookie: sessionCookie(verified) });
      expect(members.status).toBe(200);
      expect(members.text).toContain('Alice');
      expect(members.text).toContain('alice@example.test');
    });
  });
});
