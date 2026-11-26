import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { DatabaseError } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MIGRATOR_ROLE } from '../src/db/provision.ts';
import { createAuditStore } from '../src/modules/identity/public.ts';
import { createTestDatabase, databaseUri, openDatabase } from './db.ts';

const APP_ROLE = 'prosperity_app';
/** SQLSTATE `insufficient_privilege` : le droit est retiré au rôle. */
const INSUFFICIENT_PRIVILEGE = '42501';
/** SQLSTATE `integrity_constraint_violation` : levé par le déclencheur d'ajout seul. */
const INTEGRITY_CONSTRAINT_VIOLATION = '23000';

/** SQLSTATE de l'erreur PostgreSQL qui rejette `attempt`, `undefined` si elle réussit. */
async function sqlStateOf(attempt: Promise<unknown>): Promise<string | undefined> {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    return error instanceof DatabaseError ? error.code : 'not-a-database-error';
  }
}

/** Les trois façons de défaire une ligne d'audit. */
async function tamperStates(db: Kysely<unknown>) {
  return {
    update: await sqlStateOf(sql`UPDATE prosperity.audit_log SET action = 'falsifiée'`.execute(db)),
    delete: await sqlStateOf(sql`DELETE FROM prosperity.audit_log`.execute(db)),
    truncate: await sqlStateOf(sql`TRUNCATE prosperity.audit_log`.execute(db)),
  };
}

interface Connections {
  /** Propriétaire du schéma de la base de test : ne sert qu'à relire l'état. */
  readonly owner: Kysely<unknown>;
  /** Rôle sous lequel l'application tourne : INSERT et SELECT seulement sur l'audit. */
  readonly app: Kysely<unknown>;
  /** Rôle sous lequel les migrations tournent : propriétaire de la table, tous les privilèges. */
  readonly migrator: Kysely<unknown>;
}

let connections: Connections;
let dropDatabase: () => Promise<void>;

beforeAll(async () => {
  const created = await createTestDatabase();
  const uri = databaseUri(inject('pgAdminUri'), created.name);
  connections = {
    owner: created.db,
    app: openDatabase(uri, APP_ROLE),
    migrator: openDatabase(uri, MIGRATOR_ROLE),
  };
  dropDatabase = async () => {
    await connections.app.destroy();
    await connections.migrator.destroy();
    await created.drop();
  };
  await createAuditStore(connections.app).append({
    occurredAt: Temporal.Instant.from('2026-06-01T12:00:00Z'),
    actor: { kind: 'cli' },
    action: 'test.cli',
    details: {},
  });
});

afterAll(async () => {
  await dropDatabase();
});

async function auditActions(): Promise<string[]> {
  const result = await sql<{
    action: string;
  }>`SELECT action FROM prosperity.audit_log`.execute(connections.owner);
  return result.rows.map((row) => row.action);
}

describe('l’audit est en ajout seul sous les deux rôles de production', () => {
  it('[audit-log:app-role] le rôle applicatif ajoute mais ne modifie, ne supprime ni ne tronque (privilège)', async () => {
    const before = await auditActions();
    expect(await tamperStates(connections.app)).toEqual({
      update: INSUFFICIENT_PRIVILEGE,
      delete: INSUFFICIENT_PRIVILEGE,
      truncate: INSUFFICIENT_PRIVILEGE,
    });
    expect(await auditActions()).toEqual(before);
  });

  it('[audit-log:migrator-role] le rôle de migration, propriétaire de la table, est arrêté par le déclencheur', async () => {
    const before = await auditActions();
    expect(await tamperStates(connections.migrator)).toEqual({
      update: INTEGRITY_CONSTRAINT_VIOLATION,
      delete: INTEGRITY_CONSTRAINT_VIOLATION,
      truncate: INTEGRITY_CONSTRAINT_VIOLATION,
    });
    expect(await auditActions()).toEqual(before);
  });

  it('[audit-log:append] l’ajout reste permis au rôle applicatif, qui lit ce qu’il a écrit', async () => {
    await createAuditStore(connections.app).append({
      occurredAt: Temporal.Instant.from('2026-06-01T12:00:01Z'),
      actor: { kind: 'bootstrap' },
      action: 'test.bootstrap',
      details: { note: 'ok' },
    });

    const seen = await sql<{
      action: string;
    }>`SELECT action FROM prosperity.audit_log ORDER BY occurred_at`.execute(connections.app);
    expect(seen.rows.map((row) => row.action)).toEqual(
      expect.arrayContaining(['test.cli', 'test.bootstrap']),
    );
  });
});
