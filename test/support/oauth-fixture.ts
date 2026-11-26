import type { Kysely } from 'kysely';
import type { CimdOverrides } from '../../src/composition/public.ts';
import type { Config } from '../../src/config/index.ts';
import type { IdentityTables } from '../../src/modules/identity/adapters/db/tables.ts';
import { openAppDatabase, startPublicApp } from './app.ts';
import type { RunningPublicApp } from './app.ts';
import { TEST_ORIGIN, testConfig } from './config.ts';
import { seedHousehold, seedMember, seedPasskey } from './members.ts';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  answerConsent,
  authorizeUrl,
  createBrowser,
  loginWithPasskey,
  postToken,
} from './oauth-flow.ts';
import type { Browser, Pkce } from './oauth-flow.ts';
import { createVirtualAuthenticator } from './virtual-authenticator.ts';
import type { VirtualAuthenticator } from './virtual-authenticator.ts';

export const STATE = 'etat-opaque-42';
export const MCP_URL = `${TEST_ORIGIN}/mcp`;

/** Un membre enrôlé (passkey en base) et l'application publique démarrée devant sa base. */
export interface OAuthFixture {
  readonly config: Config;
  readonly app: RunningPublicApp;
  readonly db: Kysely<unknown>;
  readonly memberId: string;
  readonly authenticator: VirtualAuthenticator;
  /** Application supplémentaire sur la même base, dont le client statique porte ce `client_name`. */
  startWithClientName(name: string): Promise<RunningPublicApp>;
  newBrowser(app?: RunningPublicApp): Browser;
  /** Jusqu'à l'écran de consentement : `/authorize`, page de login, passkey. */
  reachConsent(
    browser: Browser,
    pkce: Pkce,
    clientId?: string,
  ): ReturnType<typeof loginWithPasskey>;
  /**
   * Le flux complet : paramètres de la redirection vers claude.ai (`code`, `state`, `iss`). Si le
   * consentement est déjà accordé (D-09), la passkey seule suffit et aucun consentement n'est posté.
   */
  authorize(browser: Browser, pkce: Pkce, clientId?: string): Promise<URLSearchParams>;
  /** Oublie les consentements accordés : la prochaine autorisation redemande le consentement. */
  forgetConsents(): Promise<void>;
  exchange(
    browser: Browser,
    pkce: Pkce,
    code: string,
    clientId?: string,
  ): ReturnType<typeof postToken>;
  close(): Promise<void>;
}

/** Foyer, membre administrateur et passkey de son authentificateur logiciel. */
async function seedEnrolledMember(db: Kysely<unknown>, config: Config) {
  await seedHousehold(db, { name: 'Foyer Dupont' });
  const memberId = await seedMember(db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  const authenticator = createVirtualAuthenticator({
    rpId: config.rpId,
    origin: config.publicOrigin,
  });
  await seedPasskey(db, memberId, authenticator);
  return { memberId, authenticator };
}

type FlowSteps = Pick<OAuthFixture, 'reachConsent' | 'authorize' | 'exchange'>;

/** Les étapes du flux OAuth jouées par le navigateur de test avec la passkey du membre. */
function flowSteps(authenticator: VirtualAuthenticator): FlowSteps {
  const reachConsent: FlowSteps['reachConsent'] = async (browser, pkce, clientId) => {
    const start = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, {
        pkce,
        state: STATE,
        ...(clientId === undefined ? {} : { clientId }),
      }),
    );
    return loginWithPasskey(browser, start.page.url, authenticator);
  };
  return {
    reachConsent,
    async authorize(browser, pkce, clientId) {
      const login = await reachConsent(browser, pkce, clientId);
      if (login.external !== undefined) {
        return login.external.searchParams;
      }
      const done = await answerConsent(browser, login.page.url, 'consent');
      if (done.external === undefined) {
        throw new Error('aucune redirection vers le client');
      }
      return done.external.searchParams;
    },
    exchange: (browser, pkce, code, clientId = CLAUDE_CLIENT_ID) =>
      postToken(browser, TEST_ORIGIN, {
        grant_type: 'authorization_code',
        code,
        code_verifier: pkce.verifier,
        redirect_uri: CLAUDE_CALLBACK,
        client_id: clientId,
        resource: MCP_URL,
      }),
  };
}

/** `cimd` : hôtes et `fetch` du serveur d'autorisation pour un client CIMD (tests de `oauth-clients`). */
export async function startOAuthFixture(
  options: { readonly cimd?: CimdOverrides } = {},
): Promise<OAuthFixture> {
  const config = await testConfig();
  const database = await openAppDatabase();
  const { db } = database;
  const { memberId, authenticator } = await seedEnrolledMember(db, config);
  const app = await startPublicApp({
    config,
    db,
    ...(options.cimd === undefined ? {} : { cimd: options.cimd }),
  });
  const extra: RunningPublicApp[] = [];
  return {
    config,
    app,
    db,
    memberId,
    authenticator,
    ...flowSteps(authenticator),
    newBrowser: (target: RunningPublicApp = app): Browser =>
      createBrowser({ port: target.port, origin: TEST_ORIGIN }),
    async startWithClientName(name) {
      const started = await startPublicApp({ config, db, oauthClientName: name });
      extra.push(started);
      return started;
    },
    async forgetConsents() {
      await db
        .$extendTables<IdentityTables>()
        .deleteFrom('prosperity.oidc_payloads')
        .where('model', '=', 'Grant')
        .execute();
    },
    async close() {
      await Promise.all([app, ...extra].map((running) => running.close()));
      await database.drop();
    },
  };
}
