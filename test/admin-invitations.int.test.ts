import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import {
  checkCode,
  createChallengeStore,
  createIdentityUnitOfWork,
  createInvitationStore,
  createMemberDirectory,
  createSimpleWebAuthnCeremonies,
} from '../src/modules/identity/public.ts';
import type { InvitationDeps } from '../src/modules/identity/public.ts';
import type { Config } from '../src/config/index.ts';
import { adminClient, adminLogin, adminStepUp, startAdminApp } from './support/admin.ts';
import type { AdminSession, RunningAdminApp } from './support/admin.ts';
import { openAppDatabase } from './support/app.ts';
import { testConfig } from './support/config.ts';
import { seedHousehold, seedMember, seedPasskey } from './support/members.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';

const CODE_FORMAT = /INV-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/u;

interface Fixture {
  readonly config: Config;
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
    await run({ config, db: database.db, app, session, adminId });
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

/** Services d'invitation sur la même base et la même horloge que l'application d'admin. */
function invitationDeps(fixture: Fixture): InvitationDeps {
  const { db } = fixture;
  return {
    ceremonies: createSimpleWebAuthnCeremonies({ rpId: fixture.config.rpId, rpName: 'Prosperity' }),
    challenges: createChallengeStore(db),
    directory: createMemberDirectory(db),
    invitations: createInvitationStore(db),
    unitOfWork: createIdentityUnitOfWork(db),
    clock: fixture.app.clock,
  };
}

/** Crée l'invitation de Bruno par la page, step-up compris ; rend son code et son identifiant. */
async function inviteBruno(fixture: Fixture) {
  const { session, db } = fixture;
  const assertion = await adminStepUp(session, 'invitation.create', BRUNO);
  const created = await session.client.post(
    '/invitations',
    { ...BRUNO, assertion },
    { cookie: session.cookie },
  );
  const rows = await sql<{ id: string }>`SELECT id FROM prosperity.invitations`.execute(db);
  return { code: CODE_FORMAT.exec(created.text)?.[0] ?? '', id: rows.rows[0]?.id ?? '' };
}

async function revokedAt(db: Kysely<unknown>): Promise<(string | null)[]> {
  const result = await sql<{ revoked_at: string | null }>`
    SELECT revoked_at::text AS revoked_at FROM prosperity.invitations`.execute(db);
  return result.rows.map((row) => row.revoked_at);
}

describe('révocation par la page', () => {
  it('[admin-invitations:revoke] un step-up `invitation.revoke` révoque ; le code est ensuite refusé', async () => {
    await withAdmin(async (fixture) => {
      const { db, session } = fixture;
      const { code, id } = await inviteBruno(fixture);
      expect(await checkCode(invitationDeps(fixture), code)).toMatchObject({ ok: true });

      const assertion = await adminStepUp(session, 'invitation.revoke', { invitationId: id });
      const revoked = await session.client.post(
        `/invitations/${id}/revoke`,
        { assertion },
        { cookie: session.cookie },
      );

      expect(revoked.status).toBe(200);
      expect(await auditActions(db)).toEqual(['invitation.create', 'invitation.revoke']);
      expect(await checkCode(invitationDeps(fixture), code)).toEqual({
        ok: false,
        error: 'invitation-unusable',
      });
      const listed = await session.client.get('/invitations', { cookie: session.cookie });
      expect(listed.text).toContain('révoquée');
      expect(listed.text).not.toContain('data-action="revoke-invitation"');
    });
  });

  it('[admin-invitations:wrong-action] un nonce émis pour `invitation.create` est refusé (403) par la révocation', async () => {
    await withAdmin(async (fixture) => {
      const { db, session } = fixture;
      const { code, id } = await inviteBruno(fixture);

      const assertion = await adminStepUp(session, 'invitation.create', { invitationId: id });
      const refused = await session.client.post(
        `/invitations/${id}/revoke`,
        { assertion },
        { cookie: session.cookie },
      );

      expect(refused.status).toBe(403);
      expect(await revokedAt(db)).toEqual([null]);
      expect(await auditActions(db)).toEqual(['invitation.create']);
      expect(await checkCode(invitationDeps(fixture), code)).toMatchObject({ ok: true });
    });
  });
});

describe('révocation : nonce lié à l’acte', () => {
  it('[admin-invitations:wrong-target] un nonce émis pour une invitation ne révoque pas une autre', async () => {
    await withAdmin(async (fixture) => {
      const { db, session } = fixture;
      const { id } = await inviteBruno(fixture);

      const assertion = await adminStepUp(session, 'invitation.revoke', {
        invitationId: '01900000-0000-7000-8000-000000000999',
      });
      const refused = await session.client.post(
        `/invitations/${id}/revoke`,
        { assertion },
        { cookie: session.cookie },
      );

      expect(refused.status).toBe(403);
      expect(await revokedAt(db)).toEqual([null]);
    });
  });

  it('[admin-invitations:revoke-unknown] une invitation inconnue répond 404 après un step-up valable', async () => {
    await withAdmin(async ({ session }) => {
      const id = '01900000-0000-7000-8000-000000000999';
      const assertion = await adminStepUp(session, 'invitation.revoke', { invitationId: id });

      const response = await session.client.post(
        `/invitations/${id}/revoke`,
        { assertion },
        { cookie: session.cookie },
      );

      expect(response.status).toBe(404);
    });
  });
});

describe('refus du step-up aux bornes', () => {
  it('[admin-invitations:replay] une assertion rejouée ne crée pas une seconde invitation', async () => {
    await withAdmin(async ({ db, session }) => {
      const assertion = await adminStepUp(session, 'invitation.create', BRUNO);
      const first = await session.client.post(
        '/invitations',
        { ...BRUNO, assertion },
        { cookie: session.cookie },
      );

      const replay = await session.client.post(
        '/invitations',
        { emailLabel: 'chloe@example.test', displayName: 'Chloé', assertion },
        { cookie: session.cookie },
      );

      expect(first.status).toBe(200);
      expect(replay.status).toBe(403);
      expect(await count(db, 'prosperity.invitations')).toBe(1);
    });
  });

  it('[admin-invitations:params] des paramètres modifiés après le step-up sont refusés (403)', async () => {
    await withAdmin(async ({ db, session }) => {
      const assertion = await adminStepUp(session, 'invitation.create', BRUNO);

      const refused = await session.client.post(
        '/invitations',
        { emailLabel: 'intrus@example.test', displayName: 'Intrus', assertion },
        { cookie: session.cookie },
      );

      expect(refused.status).toBe(403);
      expect(await count(db, 'prosperity.invitations')).toBe(0);
    });
  });
});

describe('refus du step-up : échéance, session et origine', () => {
  it('[admin-invitations:expired] un nonce de plus de 2 minutes est refusé (403)', async () => {
    await withAdmin(async ({ app, db, session }) => {
      const assertion = await adminStepUp(session, 'invitation.create', BRUNO);
      app.clock.advance({ minutes: 2, seconds: 1 });

      const refused = await session.client.post(
        '/invitations',
        { ...BRUNO, assertion },
        { cookie: session.cookie },
      );

      expect(refused.status).toBe(403);
      expect(await count(db, 'prosperity.invitations')).toBe(0);
    });
  });

  it('[admin-invitations:no-session] sans session, ni le step-up ni les actes ne sont servis', async () => {
    await withAdmin(async ({ db, session }) => {
      const options = await session.client.post('/stepup/options', {
        action: 'invitation.create',
        params: BRUNO,
      });
      const create = await session.client.post('/invitations', BRUNO);
      const list = await session.client.get('/invitations');

      for (const response of [options, create, list]) {
        expect(response.status).toBe(303);
        expect(response.headers['location']).toBe('/login');
      }
      expect(await count(db, 'prosperity.admin_stepups')).toBe(0);
      expect(await count(db, 'prosperity.invitations')).toBe(0);
    });
  });

  it('[admin-invitations:origin] un acte hors de l’origine d’admin est refusé avant tout step-up', async () => {
    await withAdmin(async ({ db, session }) => {
      const assertion = await adminStepUp(session, 'invitation.create', BRUNO);

      const refused = await session.client.post(
        '/invitations',
        { ...BRUNO, assertion },
        { cookie: session.cookie, origin: 'https://autre.example.test' },
      );

      expect(refused.status).toBe(403);
      expect(await count(db, 'prosperity.invitations')).toBe(0);
    });
  });
});
