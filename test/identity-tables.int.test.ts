import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDENTITY_COLUMNS } from '../src/modules/identity/adapters/db/tables.ts';
import { createTestDatabase } from './db.ts';

/** Colonnes réelles de `prosperity.<table>`, triées. */
async function actualColumns(db: Kysely<unknown>, table: string): Promise<string[]> {
  const result = await sql<{ column_name: string }>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'prosperity' AND table_name = ${table}
    ORDER BY column_name`.execute(db);
  return result.rows.map((row) => row.column_name);
}

// Les types de tables sont écrits à la main : ce test les empêche de dériver du schéma réel.
// Il itère sur `IDENTITY_COLUMNS` : une table ajoutée par un plan suivant est couverte sans retouche.
describe('types de tables d’identité contre information_schema', () => {
  let db: Kysely<unknown>;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  afterAll(async () => {
    await drop();
  });

  it('[identity:tables-drift] chaque table de IDENTITY_COLUMNS a exactement les colonnes de la base', async () => {
    const tables = Object.entries(IDENTITY_COLUMNS);
    expect(tables.length).toBeGreaterThan(0);
    for (const [table, columns] of tables) {
      expect(await actualColumns(db, table), `table ${table}`).toEqual(columns.toSorted());
    }
  });

  it('[identity:tables-drift-detects] une table inconnue de la base n’a aucune colonne (la comparaison échoue)', async () => {
    expect(await actualColumns(db, 'table_inexistante')).toEqual([]);
  });
});
