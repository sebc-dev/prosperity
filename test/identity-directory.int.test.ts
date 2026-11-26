import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { DatabaseError } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createIdentityServices, createMemberDirectory } from '../src/modules/identity/public.ts';
import type {
  HouseholdContextError,
  HouseholdContextView,
  IdentityServices,
  Principal,
} from '../src/modules/identity/public.ts';
import type { Result } from '../src/shared/result.ts';
import { createTestDatabase, databaseUri, openDatabase } from './db.ts';
import { seedHousehold, seedMember } from './support/members.ts';

const APP_ROLE = 'prosperity_app';
const UNKNOWN_MEMBER = '01900000-0000-7000-8000-000000000000';

interface Fixture {
  readonly app: Kysely<unknown>;
  readonly services: IdentityServices;
  readonly ids: { admin: string; bea: string; carl: string; revoked: string };
  readonly drop: () => Promise<void>;
}

/** SQLSTATE de l'erreur PostgreSQL qui rejette `attempt`, `undefined` si elle réussit. */
async function sqlStateOf(attempt: Promise<unknown>): Promise<string | undefined> {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    return error instanceof DatabaseError ? error.code : 'not-a-database-error';
  }
}

function principalOf(memberId: string, role: Principal['role']): Principal {
  return { memberId, role };
}

/** Vue du contexte, ou échec du test avec la raison rendue par le service. */
function viewOf(result: Result<HouseholdContextView, HouseholdContextError>): HouseholdContextView {
  if (!result.ok) {
    throw new Error(`contexte attendu, reçu ${result.error}`);
  }
  return result.value;
}

/** Base de test ouverte sous le rôle applicatif, sans aucune donnée d'identité. */
async function openEmpty(): Promise<Fixture> {
  const created = await createTestDatabase();
  const app = openDatabase(databaseUri(inject('pgAdminUri'), created.name), APP_ROLE);
  return {
    app,
    services: createIdentityServices({ directory: createMemberDirectory(app) }),
    ids: { admin: '', bea: '', carl: '', revoked: '' },
    drop: async () => {
      await app.destroy();
      await created.drop();
    },
  };
}

/** Foyer, admin Alice, membres Béa (en-GB) et Carl, membre Denis révoqué. */
async function openSeeded(): Promise<Fixture> {
  const fixture = await openEmpty();
  const { app, ids } = fixture;
  await seedHousehold(app, { name: 'Foyer Dupont' });
  ids.admin = await seedMember(app, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  ids.bea = await seedMember(app, {
    displayName: 'Béa',
    email: 'bea@example.test',
    role: 'member',
    locale: 'en-GB',
    timezone: 'Europe/London',
  });
  ids.carl = await seedMember(app, {
    displayName: 'Carl',
    email: 'carl@example.test',
    role: 'member',
  });
  ids.revoked = await seedMember(app, {
    displayName: 'Denis',
    email: 'denis@example.test',
    role: 'member',
    status: 'revoked',
  });
  return fixture;
}

describe('identité sans foyer amorcé', () => {
  it('[identity:household-not-initialized] le contexte rend household-not-initialized', async () => {
    const fixture = await openEmpty();
    try {
      const result = await fixture.services.getHouseholdContext({
        memberId: UNKNOWN_MEMBER,
        role: 'member',
      });
      expect(result).toEqual({ ok: false, error: 'household-not-initialized' });
    } finally {
      await fixture.drop();
    }
  });
});

describe('résolution du principal sous prosperity_app sur PostgreSQL 18 réel', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openSeeded();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[identity:principal-from-db] un membre actif est résolu avec son rôle, un révoqué ou un inconnu non', async () => {
    const { services, ids } = fixture;
    expect(await services.resolveActivePrincipal(ids.admin)).toEqual({
      memberId: ids.admin,
      role: 'admin',
    });
    expect(await services.resolveActivePrincipal(ids.bea)).toEqual({
      memberId: ids.bea,
      role: 'member',
    });
    expect(await services.resolveActivePrincipal(ids.carl)).toEqual({
      memberId: ids.carl,
      role: 'member',
    });
    expect(await services.resolveActivePrincipal(ids.revoked)).toBeUndefined();
    expect(await services.resolveActivePrincipal(UNKNOWN_MEMBER)).toBeUndefined();
    expect(await services.resolveActivePrincipal('pas-un-uuid')).toBeUndefined();
  });

  it('[identity:revocation-immediate] le statut est relu à chaque appel : une révocation prend effet tout de suite', async () => {
    const { services, app } = fixture;
    const erwan = await seedMember(app, {
      displayName: 'Erwan',
      email: 'erwan@example.test',
      role: 'member',
    });
    expect(await services.resolveActivePrincipal(erwan)).toEqual({
      memberId: erwan,
      role: 'member',
    });
    await sql`UPDATE prosperity.members
      SET status = 'revoked', revoked_at = ${'2026-02-01T00:00:00.000Z'}::timestamptz
      WHERE id = ${erwan}::uuid`.execute(app);
    expect(await services.resolveActivePrincipal(erwan)).toBeUndefined();
    const context = await services.getHouseholdContext({ memberId: erwan, role: 'member' });
    expect(context).toEqual({ ok: false, error: 'member-not-found' });
  });
});

describe('contexte du foyer sous prosperity_app sur PostgreSQL 18 réel', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openSeeded();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[identity:household-context] le contexte de Béa porte ses données et les noms des autres membres actifs seulement', async () => {
    const { services, ids } = fixture;
    const view = viewOf(await services.getHouseholdContext(principalOf(ids.bea, 'member')));
    expect(view).toEqual({
      member: { id: ids.bea, display_name: 'Béa', email: 'bea@example.test', role: 'member' },
      household: { name: 'Foyer Dupont', currency: 'EUR' },
      other_members: [{ display_name: 'Alice' }, { display_name: 'Carl' }],
      preferences: { locale: 'en-GB', timezone: 'Europe/London' },
      accounts: [],
      write_policy: { status: 'not_configured' },
    });
    expect(view.other_members).toHaveLength(2);
    for (const other of view.other_members) {
      expect(Object.keys(other)).toEqual(['display_name']);
    }
  });

  it('[identity:context-per-principal] chaque principal reçoit son propre contexte, avec les préférences par défaut', async () => {
    const { services, ids } = fixture;
    const admin = viewOf(await services.getHouseholdContext(principalOf(ids.admin, 'admin')));
    const carl = viewOf(await services.getHouseholdContext(principalOf(ids.carl, 'member')));
    expect(admin.member).toEqual({
      id: ids.admin,
      display_name: 'Alice',
      email: 'alice@example.test',
      role: 'admin',
    });
    expect(admin.other_members).toEqual([{ display_name: 'Béa' }, { display_name: 'Carl' }]);
    expect(carl.member.id).toBe(ids.carl);
    expect(carl.preferences).toEqual({ locale: 'fr-FR', timezone: 'Europe/Paris' });
    expect(carl.other_members).toEqual([{ display_name: 'Alice' }, { display_name: 'Béa' }]);
  });
});

describe('invariants SQL de l’identité sous prosperity_app', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await openSeeded();
  });

  afterAll(async () => {
    await fixture.drop();
  });

  it('[identity:household-singleton-eur] un second foyer et une devise USD sont rejetés par SQL', async () => {
    const { app } = fixture;
    const secondFixedId = await sqlStateOf(seedHousehold(app, { name: 'Autre foyer' }));
    const otherId = await sqlStateOf(
      sql`INSERT INTO prosperity.household (id, name, initialized_at)
        VALUES (uuidv7(), 'Autre', ${'2026-01-01T00:00:00.000Z'}::timestamptz)`.execute(app),
    );
    const usd = await sqlStateOf(
      sql`UPDATE prosperity.household SET currency = 'USD'`.execute(app),
    );
    expect(secondFixedId).toBe('23505');
    expect(otherId).toBe('23514');
    expect(usd).toBe('23514');
  });

  it('[identity:member-invariants] statut et revoked_at cohérents, email unique sans casse, rôle borné', async () => {
    const { app, ids } = fixture;
    const inconsistent = await sqlStateOf(
      sql`UPDATE prosperity.members SET status = 'revoked' WHERE id = ${ids.carl}::uuid`.execute(
        app,
      ),
    );
    const duplicateEmail = await sqlStateOf(
      seedMember(app, { displayName: 'Faux Carl', email: 'CARL@example.test', role: 'member' }),
    );
    const badRole = await sqlStateOf(
      sql`UPDATE prosperity.members SET role = 'owner' WHERE id = ${ids.carl}::uuid`.execute(app),
    );
    expect(inconsistent).toBe('23514');
    expect(duplicateEmail).toBe('23505');
    expect(badRole).toBe('23514');
  });
});
