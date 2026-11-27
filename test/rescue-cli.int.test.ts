import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, inject } from 'vitest';
import { z } from 'zod';
import { issueRescueLink } from '../src/composition/rescue.ts';
import { fixedClock } from '../src/shared/clock.ts';
import { createTestDatabase, databaseUri, openDatabase } from './db.ts';
import { TEST_ORIGIN } from './support/config.ts';
import { seedHousehold, seedMember } from './support/members.ts';

const run = promisify(execFile);
/** Sortie d'une commande qui a échoué : `execFile` rejette avec le code de sortie et les deux flux. */
const Failure = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });
const COMMAND = 'src/cli/issue-reattachment-link.ts';
const CODE = /ATT-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/u;
const EVERY_CODE = new RegExp(CODE.source, 'gu');
const USAGE_EXIT = 2;
const REFUSED_EXIT = 1;

interface Rescue {
  readonly db: Kysely<unknown>;
  /** Variables d'environnement de la commande : la base de test sous le rôle applicatif. */
  readonly env: NodeJS.ProcessEnv;
  readonly bobId: string;
  readonly caroleId: string;
  drop(): Promise<void>;
}

let rescue: Rescue;

// Une base neuve par test : chacun compte les liens et les lignes d'audit.
beforeEach(async () => {
  const created = await createTestDatabase();
  const uri = new URL(databaseUri(inject('pgAdminUri'), created.name));
  uri.searchParams.set('options', '-c role=prosperity_app');
  const db = openDatabase(databaseUri(inject('pgAdminUri'), created.name), 'prosperity_app');
  await seedHousehold(db);
  const bobId = await seedMember(db, {
    displayName: 'Bob',
    email: 'Bob@Example.test',
    role: 'member',
  });
  const caroleId = await seedMember(db, {
    displayName: 'Carole',
    email: 'carole@example.test',
    role: 'member',
    status: 'revoked',
  });
  rescue = {
    db,
    env: {
      PATH: process.env['PATH'],
      PROSPERITY_DATABASE_URL: uri.toString(),
      PROSPERITY_PUBLIC_ORIGIN: TEST_ORIGIN,
    },
    bobId,
    caroleId,
    async drop() {
      await db.destroy();
      await created.drop();
    },
  };
});

afterEach(async () => {
  await rescue.drop();
});

interface LinkRow {
  readonly member_id: string;
  readonly issued_via: string;
  readonly issued_by: string | null;
  readonly purpose: string;
  readonly hours: number;
}

async function linkRows(db: Kysely<unknown>): Promise<LinkRow[]> {
  const result = await sql<LinkRow>`
    SELECT member_id, issued_via, issued_by, purpose,
      extract(epoch FROM expires_at - created_at)::int / 3600 AS hours
    FROM prosperity.reattachment_links ORDER BY created_at, id`.execute(db);
  return result.rows;
}

async function auditRows(db: Kysely<unknown>) {
  const result = await sql<{
    action: string;
    actor_kind: string;
    actor_member_id: string | null;
    target_member_id: string | null;
  }>`SELECT action, actor_kind, actor_member_id, target_member_id
    FROM prosperity.audit_log ORDER BY id`.execute(db);
  return result.rows;
}

/** Lance la vraie commande dans un processus Node ; rend le code de sortie et les deux sorties. */
async function launch(args: readonly string[], env: NodeJS.ProcessEnv) {
  try {
    const done = await run('node', [COMMAND, ...args], { env });
    return { code: 0, stdout: done.stdout, stderr: done.stderr };
  } catch (error) {
    return Failure.parse(error);
  }
}

describe('issueRescueLink : fonction unique de la commande de secours', () => {
  it('[rescue:issue] membre actif trouvé par lower(email) : lien new_device de 1 h, origine cli, audit d’acteur cli', async () => {
    const clock = fixedClock(Temporal.Instant.from('2026-06-01T12:00:00Z'));

    const issued = await issueRescueLink({ db: rescue.db, clock, email: 'bOb@example.TEST' });

    expect(issued.ok).toBe(true);
    expect(issued.ok && issued.value.code).toMatch(CODE);
    expect(issued.ok && issued.value.expiresAt.toString()).toBe('2026-06-01T13:00:00Z');
    expect(await linkRows(rescue.db)).toEqual([
      {
        member_id: rescue.bobId,
        issued_via: 'cli',
        issued_by: null,
        purpose: 'new_device',
        hours: 1,
      },
    ]);
    expect(await auditRows(rescue.db)).toEqual([
      {
        action: 'reattachment.issue',
        actor_kind: 'cli',
        actor_member_id: null,
        target_member_id: rescue.bobId,
      },
    ]);
  });

  it('[rescue:refusals] email inconnu ou membre révoqué : refus sans lien ni audit', async () => {
    const clock = fixedClock(Temporal.Instant.from('2026-06-01T12:00:00Z'));

    const unknown = await issueRescueLink({ db: rescue.db, clock, email: 'personne@example.test' });
    const revoked = await issueRescueLink({ db: rescue.db, clock, email: 'carole@example.test' });

    expect(unknown).toEqual({ ok: false, error: 'unknown-member' });
    expect(revoked).toEqual({ ok: false, error: 'member-revoked' });
    expect(await linkRows(rescue.db)).toEqual([]);
    expect(await auditRows(rescue.db)).toEqual([]);
  });
});

describe('commande node src/cli/issue-reattachment-link.ts', () => {
  it('[rescue:cli] --member d’un membre actif : code ATT- sur la sortie standard, sortie 0, lien et audit cli de 1 h', async () => {
    const result = await launch(['--member', 'bob@example.test'], rescue.env);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(CODE);
    expect([...result.stdout.matchAll(EVERY_CODE)]).toHaveLength(1);
    expect(result.stderr).toBe('');
    expect(await linkRows(rescue.db)).toMatchObject([
      { member_id: rescue.bobId, issued_via: 'cli', purpose: 'new_device', hours: 1 },
    ]);
    expect(await auditRows(rescue.db)).toMatchObject([
      { action: 'reattachment.issue', actor_kind: 'cli', target_member_id: rescue.bobId },
    ]);
  });

  it('[rescue:cli-refusals] membre révoqué ou inconnu : sortie 1, aucun code, aucun lien', async () => {
    const revoked = await launch(['--member', 'carole@example.test'], rescue.env);
    const unknown = await launch(['--member', 'personne@example.test'], rescue.env);

    expect([revoked.code, unknown.code]).toEqual([REFUSED_EXIT, REFUSED_EXIT]);
    expect(revoked.stdout + unknown.stdout).not.toMatch(CODE);
    expect(await linkRows(rescue.db)).toEqual([]);
  });

  it.each([
    ['aucune option', []],
    ['--member sans valeur', ['--member']],
    ['une autre option', ['--member', 'bob@example.test', '--hours', '48']],
    ['un argument positionnel', ['bob@example.test']],
    ['une action étrangère', ['--promote', 'bob@example.test']],
  ])('[rescue:usage] %s : sortie 2, rien n’est émis', async (_name, args) => {
    const result = await launch(args, rescue.env);

    expect(result.code).toBe(USAGE_EXIT);
    expect(result.stdout).not.toMatch(CODE);
    expect(await linkRows(rescue.db)).toEqual([]);
    expect(await auditRows(rescue.db)).toEqual([]);
  });

  it('[rescue:config] sans base ni origine configurées, la commande échoue en nommant la variable', async () => {
    const result = await launch(['--member', 'bob@example.test'], { PATH: process.env['PATH'] });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('PROSPERITY_DATABASE_URL');
    expect(result.stdout).toBe('');
  });
});
