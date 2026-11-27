import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { createEmptyDatabase, databaseUri } from './db.ts';

// `node src/cli/migrate.ts` (D-04) : la commande que l'image lance avant l'application, sous le rôle
// de migration. Le rôle n'a pas de LOGIN en test : l'URL porte `options=-c role=…`, comme `openDatabase`.

const run = promisify(execFile);
const COMMAND = 'src/cli/migrate.ts';
const MIGRATOR_ROLE = 'prosperity_migrator';
/** Sortie d'une commande qui a échoué : `execFile` rejette avec le code de sortie et les deux flux. */
const Failure = z.object({ code: z.number(), stdout: z.string(), stderr: z.string() });
const FAILED_EXIT = 1;

let created: Awaited<ReturnType<typeof createEmptyDatabase>>;
let uri: URL;

beforeEach(async () => {
  created = await createEmptyDatabase();
  uri = new URL(databaseUri(inject('pgAdminUri'), created.name));
});

afterEach(async () => {
  await created.drop();
});

/** Noms des fichiers de `db/migrations`, sans `.sql`, dans l'ordre lexical. */
function migrationFiles(): string[] {
  return readdirSync(resolve(import.meta.dirname, '..', 'db', 'migrations'))
    .filter((file) => file.endsWith('.sql'))
    .map((file) => file.slice(0, -'.sql'.length))
    .sort((a, b) => a.localeCompare(b));
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

function migrate(url: string | undefined) {
  return run('node', [COMMAND], {
    env: {
      PATH: process.env['PATH'],
      ...(url === undefined ? {} : { PROSPERITY_MIGRATOR_DATABASE_URL: url }),
    },
  });
}

function asMigrator(): string {
  const url = new URL(uri);
  url.searchParams.set('options', `-c role=${MIGRATOR_ROLE}`);
  return url.toString();
}

describe('node src/cli/migrate.ts', () => {
  it('applique toutes les migrations de db/migrations sur une base vide, puis aucune au second lancement', async () => {
    const expected = migrationFiles();
    expect(expected.map((name) => name.slice(0, 4))).toEqual([
      '0001',
      '0002',
      '0003',
      '0004',
      '0005',
      '0006',
      '0007',
    ]);

    const first = await migrate(asMigrator());
    expect(lines(first.stdout)).toEqual(expected);

    const second = await migrate(asMigrator());
    expect(lines(second.stdout)).toEqual([]);

    const applied = await sql<{ name: string }>`
      SELECT name FROM kysely_migration ORDER BY name`.execute(created.admin);
    expect(applied.rows.map((row) => row.name)).toEqual(expected);
  });

  it('refuse une connexion qui ne tourne pas sous le rôle de migration, sans rien appliquer', async () => {
    const failure = Failure.parse(await migrate(uri.toString()).catch((error: unknown) => error));
    expect(failure.code).toBe(FAILED_EXIT);
    expect(failure.stderr).toContain(MIGRATOR_ROLE);
    expect(failure.stdout).toBe('');
    const tables = await sql<{ count: string }>`
      SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`.execute(created.admin);
    expect(tables.rows[0]?.count).toBe('0');
  });

  it('refuse l absence de PROSPERITY_MIGRATOR_DATABASE_URL en la nommant', async () => {
    const failure = Failure.parse(await migrate(undefined).catch((error: unknown) => error));
    expect(failure.code).toBe(FAILED_EXIT);
    expect(failure.stderr).toContain('PROSPERITY_MIGRATOR_DATABASE_URL');
  });
});
