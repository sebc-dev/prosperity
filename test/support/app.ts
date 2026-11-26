import type { AddressInfo } from 'node:net';
import type { Kysely } from 'kysely';
import { inject } from 'vitest';
import { createLogger } from '../../src/composition/logger.ts';
import { composePublicApp } from '../../src/composition/public.ts';
import type { CimdOverrides } from '../../src/composition/public.ts';
import type { Config } from '../../src/config/index.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { createTestDatabase, databaseUri, openDatabase } from '../db.ts';

/** Rôle sous lequel l'application se connecte (jamais le propriétaire des tables). */
const APP_ROLE = 'prosperity_app';

/** Application publique démarrée sur un port éphémère de `127.0.0.1`. */
export interface RunningPublicApp {
  readonly port: number;
  readonly clock: FixedClock;
  /** Lignes pino écrites depuis le démarrage (niveau `trace`), si `captureLogs` a été demandé ; sinon vide. */
  readonly logLines: readonly string[];
  close(): Promise<void>;
}

/** Base de test vide (migrée), ouverte sous le rôle applicatif ; `drop` la détruit. */
export async function openAppDatabase(): Promise<{
  readonly db: Kysely<unknown>;
  readonly drop: () => Promise<void>;
}> {
  const created = await createTestDatabase();
  const db = openDatabase(databaseUri(inject('pgAdminUri'), created.name), APP_ROLE);
  return {
    db,
    drop: async () => {
      await db.destroy();
      await created.drop();
    },
  };
}

/** Démarre le vrai serveur HTTP de l'application publique, avec une horloge figée injectée. */
export async function startPublicApp(deps: {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock?: FixedClock;
  /** HTML du spike MCP Apps (évite de dépendre de `ui/dist`). */
  readonly spikeHtml?: string;
  /** `client_name` du client OAuth statique (écran de consentement) ; défaut : aucun. */
  readonly oauthClientName?: string;
  /** Hôtes CIMD et `fetch` du serveur d'autorisation (tests du client CIMD). */
  readonly cimd?: CimdOverrides;
  /** Capture tout ce que l'application journalise (niveau `trace`) dans `logLines`, au lieu de la sortie standard. */
  readonly captureLogs?: boolean;
}): Promise<RunningPublicApp> {
  const clock = deps.clock ?? fixedClock(Temporal.Now.instant());
  const logLines: string[] = [];
  const logger =
    deps.captureLogs === true
      ? createLogger(
          { logLevel: 'trace' },
          {
            write: (line: string) => {
              logLines.push(line);
            },
          },
        )
      : createLogger(deps.config);
  const app = composePublicApp({
    config: deps.config,
    db: deps.db,
    clock,
    logger,
    ...(deps.spikeHtml === undefined ? {} : { spikeHtml: deps.spikeHtml }),
    ...(deps.oauthClientName === undefined ? {} : { oauthClientName: deps.oauthClientName }),
    ...(deps.cimd === undefined ? {} : { cimd: deps.cimd }),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('adresse d écoute inattendue');
  }
  const { port }: AddressInfo = address;
  return {
    port,
    clock,
    logLines,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
      }),
  };
}
