import type { AddressInfo } from 'node:net';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { createLogger } from '../../src/composition/logger.ts';
import { composeAdminApp } from '../../src/composition/admin.ts';
import type { Config } from '../../src/config/index.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';
import { send } from './http.ts';
import type { TestResponse } from './http.ts';
import type { VirtualAuthenticator } from './virtual-authenticator.ts';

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

const Challenge = z.object({ challenge: z.string() });

/** Nom du cookie de session d'admin (plan 02-16). */
const ADMIN_COOKIE = '__Host-prosperity_admin';

/** Admin connecté vu par un test : son client, son cookie de session et sa passkey logicielle. */
export interface AdminSession {
  readonly client: AdminClient;
  /** Valeur `nom=jeton` à renvoyer dans l'en-tête `Cookie`. */
  readonly cookie: string;
  readonly authenticator: VirtualAuthenticator;
}

/** Connexion par passkey : options, assertion, vérification ; rend la session ou lève. */
export async function adminLogin(
  client: AdminClient,
  authenticator: VirtualAuthenticator,
): Promise<AdminSession> {
  const options = await client.post('/login/options', {});
  const verified = await client.post(
    '/login/verify',
    authenticator.authenticate(Challenge.parse(JSON.parse(options.text))),
  );
  const header = verified.headers['set-cookie'];
  const line = (Array.isArray(header) ? header : [header]).find(
    (candidate) => candidate?.startsWith(`${ADMIN_COOKIE}=`) === true,
  );
  const cookie = line?.split(';')[0];
  if (verified.status !== 200 || cookie === undefined) {
    throw new Error(`connexion d admin refusée (${String(verified.status)})`);
  }
  return { client, cookie, authenticator };
}

/**
 * Cérémonie de step-up d'un navigateur : demande les options de l'acte (`action`, `params`) avec la
 * session, puis répond au défi avec la passkey logicielle de l'admin. Rend l'assertion à joindre à
 * l'acte.
 */
export async function adminStepUp(
  session: AdminSession,
  action: string,
  params: Readonly<Record<string, string>>,
): Promise<AuthenticationResponseJSON> {
  const options = await session.client.post(
    '/stepup/options',
    { action, params },
    { cookie: session.cookie },
  );
  if (options.status !== 200) {
    throw new Error(`options de step-up refusées (${String(options.status)})`);
  }
  return session.authenticator.authenticate(Challenge.parse(JSON.parse(options.text)));
}
