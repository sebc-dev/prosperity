import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { migrateToLatest } from '../db/migrate.ts';
import { MIGRATOR_ROLE } from '../db/provision.ts';

/**
 * Applique les migrations de `migrationsDir` sous le rôle de migration et rend les noms appliqués
 * (liste vide quand la base est à jour). La session doit tourner sous `prosperity_migrator` : une
 * connexion d'un autre rôle (le rôle applicatif, un superutilisateur) est refusée avant toute
 * migration (D-10), pour que les objets créés appartiennent toujours au rôle de migration.
 */
export async function runMigrations(
  db: Kysely<unknown>,
  migrationsDir: string,
): Promise<readonly string[]> {
  const identity = await sql<{ current_user: string }>`SELECT current_user`.execute(db);
  if (identity.rows[0]?.current_user !== MIGRATOR_ROLE) {
    throw new Error(`les migrations doivent tourner sous le rôle ${MIGRATOR_ROLE}`);
  }
  return migrateToLatest(db, migrationsDir);
}
