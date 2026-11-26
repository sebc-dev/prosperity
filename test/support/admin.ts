import type { AddressInfo } from 'node:net';
import type { Kysely } from 'kysely';
import { createLogger } from '../../src/composition/logger.ts';
import { composeAdminApp } from '../../src/composition/admin.ts';
import type { Config } from '../../src/config/index.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { send } from './http.ts';
import type { TestResponse } from './http.ts';

/** Application d'admin démarrée en HTTP local sur un port éphémère de `127.0.0.1`. */
export interface RunningAdminApp {
  readonly port: number;
  readonly clock: FixedClock;
  /** Lignes pino écrites depuis le démarrage (niveau `trace` : tout ce que l'application journalise). */
  readonly logLines: readonly string[];
  close(): Promise<void>;
}

/**
 * Démarre le vrai serveur HTTP de l'application d'admin. Le TLS et l'écoute d'admin sont ceux de
 * `src/main.ts` (non testés ici) ; l'origine d'admin est simulée par les en-têtes de `adminClient`.
 */
export async function startAdminApp(deps: {
  readonly config: Config;
  readonly db: Kysely<unknown>;
  readonly clock?: FixedClock;
}): Promise<RunningAdminApp> {
  const clock = deps.clock ?? fixedClock(Temporal.Now.instant());
  const logLines: string[] = [];
  const logger = createLogger(
    { logLevel: 'trace' },
    {
      write: (line: string) => {
        logLines.push(line);
      },
    },
  );
  const app = composeAdminApp({ config: deps.config, db: deps.db, clock, logger });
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

/** Écarts à une requête honnête de la page d'admin, pour provoquer un refus. */
interface AdminRequestOverrides {
  /** `null` : l'en-tête est omis. Défaut : l'origine d'admin. */
  readonly origin?: string | null;
  /** `null` : l'en-tête est omis. Défaut : `same-origin`. */
  readonly secFetchSite?: string | null;
  /** `Host` envoyé. Défaut : l'hôte d'admin (avec son port). */
  readonly host?: string;
  /** En-tête `Cookie` envoyé (session d'admin). Défaut : aucun. */
  readonly cookie?: string;
}

/** Client de l'application d'admin : requêtes telles que les ferait une page servie par l'origine d'admin. */
export interface AdminClient {
  get(path: string, overrides?: AdminRequestOverrides): Promise<TestResponse>;
  post(path: string, body: unknown, overrides?: AdminRequestOverrides): Promise<TestResponse>;
}

export function adminClient(
  app: Pick<RunningAdminApp, 'port'>,
  config: Pick<Config, 'adminOrigin'>,
): AdminClient {
  const headersOf = (overrides: AdminRequestOverrides): Record<string, string> => {
    const origin = overrides.origin === undefined ? config.adminOrigin : overrides.origin;
    const site = overrides.secFetchSite === undefined ? 'same-origin' : overrides.secFetchSite;
    return {
      ...(origin === null ? {} : { origin }),
      ...(site === null ? {} : { 'sec-fetch-site': site }),
      ...(overrides.cookie === undefined ? {} : { cookie: overrides.cookie }),
    };
  };
  const host = (overrides: AdminRequestOverrides): string =>
    overrides.host ?? new URL(config.adminOrigin).host;
  return {
    get: (path, overrides = {}) =>
      send({ port: app.port, path, host: host(overrides), headers: headersOf(overrides) }),
    post: (path, body, overrides = {}) =>
      send({
        port: app.port,
        method: 'POST',
        path,
        host: host(overrides),
        headers: headersOf(overrides),
        body: JSON.stringify(body),
      }),
  };
}
