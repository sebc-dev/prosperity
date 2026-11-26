import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { Logger } from 'pino';

/**
 * Ouvre la base du rôle applicatif. Une erreur d'une connexion inactive est journalisée : sans
 * écouteur, `pg` la relancerait en exception non gérée et arrêterait le processus.
 */
export function createDatabase(url: string, logger: Logger): Kysely<unknown> {
  const pool = new Pool({ connectionString: url });
  pool.on('error', (error) => {
    logger.error({ err: error }, 'erreur sur une connexion inactive de la base');
  });
  return new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });
}
