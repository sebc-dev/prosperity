import type { Kysely } from 'kysely';
import type { Config } from '../../src/config/index.ts';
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
  reachConsent(browser: Browser, pkce: Pkce): ReturnType<typeof loginWithPasskey>;
  /** Le flux complet : paramètres de la redirection vers claude.ai (`code`, `state`, `iss`). */
  authorize(browser: Browser, pkce: Pkce): Promise<URLSearchParams>;
  exchange(browser: Browser, pkce: Pkce, code: string): ReturnType<typeof postToken>;
  close(): Promise<void>;
}

export async function startOAuthFixture(): Promise<OAuthFixture> {
  const config = await testConfig();
  const database = await openAppDatabase();
  const { db } = database;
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
  const app = await startPublicApp({ config, db });
  const extra: RunningPublicApp[] = [];

  const newBrowser = (target: RunningPublicApp = app): Browser =>
    createBrowser({ port: target.port, origin: TEST_ORIGIN });
  const reachConsent: OAuthFixture['reachConsent'] = async (browser, pkce) => {
    const start = await browser.navigate(authorizeUrl(TEST_ORIGIN, { pkce, state: STATE }));
    return loginWithPasskey(browser, start.page.url, authenticator);
  };
  return {
    config,
    app,
    db,
    memberId,
    authenticator,
    newBrowser,
    reachConsent,
    async startWithClientName(name) {
      const started = await startPublicApp({ config, db, oauthClientName: name });
      extra.push(started);
      return started;
    },
    async authorize(browser, pkce) {
      const login = await reachConsent(browser, pkce);
      const done = await answerConsent(browser, login.page.url, 'consent');
      if (done.external === undefined) {
        throw new Error('aucune redirection vers le client');
      }
      return done.external.searchParams;
    },
    exchange: (browser, pkce, code) =>
      postToken(browser, TEST_ORIGIN, {
        grant_type: 'authorization_code',
        code,
        code_verifier: pkce.verifier,
        redirect_uri: CLAUDE_CALLBACK,
        client_id: CLAUDE_CLIENT_ID,
        resource: MCP_URL,
      }),
    async close() {
      await Promise.all([app, ...extra].map((running) => running.close()));
      await database.drop();
    },
  };
}
