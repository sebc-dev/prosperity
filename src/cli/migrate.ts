import { resolve } from 'node:path';
import { createDatabase } from '../composition/database.ts';
import { createLogger } from '../composition/logger.ts';
import { runMigrations } from '../composition/migration.ts';
import { loadMigrateConfigFromProcess } from '../config/index.ts';

// Commande de migration (D-04), lancée avec l'image avant chaque démarrage de l'app :
// node src/cli/migrate.ts
// Elle se connecte avec PROSPERITY_MIGRATOR_DATABASE_URL (rôle de migration, jamais le rôle
// applicatif), applique les migrations de db/migrations en attente et écrit sur la sortie standard
// le nom de chacune, une par ligne (rien si la base est à jour). Codes de sortie : 0 base à jour,
// 1 échec (configuration, connexion, rôle ou migration).

const FAILED_EXIT = 1;
const MIGRATIONS_DIR = resolve(import.meta.dirname, '..', '..', 'db', 'migrations');

async function migrate(): Promise<void> {
  const config = loadMigrateConfigFromProcess();
  const logger = createLogger({ logLevel: 'error' }, process.stderr);
  const db = createDatabase(config.migratorDatabaseUrl, logger);
  try {
    const applied = await runMigrations(db, MIGRATIONS_DIR);
    process.stdout.write(applied.map((name) => `${name}\n`).join(''));
  } finally {
    await db.destroy();
  }
}

try {
  await migrate();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'erreur inattendue'}\n`);
  process.exitCode = FAILED_EXIT;
}
