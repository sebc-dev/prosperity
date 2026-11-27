import express from 'express';
import type { Express } from 'express';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';

/** Dépendances de l'application de santé. */
export interface HealthAppDeps {
  readonly db: Kysely<unknown>;
}

const OK = 200;
const UNAVAILABLE = 503;

/**
 * Application de santé interne (D-04), servie par un troisième écouteur lié à la boucle locale
 * (`Config.healthListen`) : jamais par l'application publique ni par l'ingress `cloudflared`. Une
 * seule route, `GET /healthz` : 200 `{ "status": "ok" }` quand la base répond à `SELECT 1`, 503
 * `{ "status": "unavailable" }` sinon. La cause de l'échec n'est pas rendue (aucune fuite) ; tout
 * autre chemin ou méthode est refusé par le 404 d'Express.
 */
export function createHealthApp(deps: HealthAppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.get('/healthz', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    sql`SELECT 1`
      .execute(deps.db)
      .then(() => {
        res.status(OK).json({ status: 'ok' });
      })
      .catch(() => {
        res.status(UNAVAILABLE).json({ status: 'unavailable' });
      });
  });
  return app;
}
