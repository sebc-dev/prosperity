import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Config } from '../src/config/index.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { createTestFetch } from './support/http.ts';
import { seedHousehold, seedMember, seedPasskey } from './support/members.ts';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  answerConsent,
  authorizeUrl,
  createBrowser,
  createPkce,
  loginWithPasskey,
  postToken,
} from './support/oauth-flow.ts';
import type { Browser, Pkce } from './support/oauth-flow.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';

const HOST = 'prosperity.test';
const STATE = 'etat-opaque-42';
const MCP_URL = `${TEST_ORIGIN}/mcp`;

const TokenResponse = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  token_type: z.string(),
  expires_in: z.number(),
  scope: z.string(),
});

let config: Config;
let app: RunningPublicApp;
let drop: () => Promise<void>;
let memberId: string;
const authenticator = createVirtualAuthenticator({
  rpId: 'prosperity.test',
  origin: TEST_ORIGIN,
});

beforeAll(async () => {
  config = await testConfig();
  const database = await openAppDatabase();
  drop = database.drop;
  await seedHousehold(database.db, { name: 'Foyer Dupont' });
  memberId = await seedMember(database.db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  await seedPasskey(database.db, memberId, authenticator);
  app = await startPublicApp({ config, db: database.db });
});

afterAll(async () => {
  await app.close();
  await drop();
});

function newBrowser(): Browser {
  return createBrowser({ port: app.port, origin: TEST_ORIGIN });
}

/** Jusqu'à l'écran de consentement : `/authorize`, page de login, passkey. */
async function reachConsent(browser: Browser, pkce: Pkce) {
  const start = await browser.navigate(authorizeUrl(TEST_ORIGIN, { pkce, state: STATE }));
  const login = await loginWithPasskey(browser, start.page.url, authenticator);
  return { start, login };
}

/** Le flux complet : rend la redirection vers claude.ai, avec `code`, `state` et `iss`. */
async function authorize(browser: Browser, pkce: Pkce): Promise<URLSearchParams> {
  const { login } = await reachConsent(browser, pkce);
  const done = await answerConsent(browser, login.page.url, 'consent');
  if (done.external === undefined) {
    throw new Error('aucune redirection vers le client');
  }
  expect(`${done.external.origin}${done.external.pathname}`).toBe(CLAUDE_CALLBACK);
  return done.external.searchParams;
}

async function exchange(browser: Browser, pkce: Pkce, code: string) {
  const response = await postToken(browser, TEST_ORIGIN, {
    grant_type: 'authorization_code',
    code,
    code_verifier: pkce.verifier,
    redirect_uri: CLAUDE_CALLBACK,
    client_id: CLAUDE_CLIENT_ID,
    resource: MCP_URL,
  });
  const body: unknown = JSON.parse(response.text);
  return { response, body };
}

describe('traceur : de /authorize à get_household_context par passkey et consentement', () => {
  it('le flux complet rend un jeton à audience MCP et un refresh token acceptés par /mcp', async () => {
    const browser = newBrowser();
    const pkce = createPkce();
    const { start, login } = await reachConsent(browser, pkce);

    expect(start.page.status).toBe(200);
    expect(start.page.text).toContain('Se connecter avec une passkey');
    expect(JSON.parse(login.options.text)).toMatchObject({ userVerification: 'required' });
    expect(login.page.status).toBe(200);
    expect(login.page.text).toContain('Accepter');

    const done = await answerConsent(browser, login.page.url, 'consent');
    const callback = done.external;
    expect(callback?.origin).toBe('https://claude.ai');
    expect(callback?.pathname).toBe('/api/mcp/auth_callback');
    expect(callback?.searchParams.get('state')).toBe(STATE);
    expect(callback?.searchParams.get('iss')).toBe(config.issuer);
    const code = callback?.searchParams.get('code') ?? '';
    expect(code).not.toBe('');

    const { response, body } = await exchange(browser, pkce, code);
    expect(response.status).toBe(200);
    const tokens = TokenResponse.parse(body);
    expect(tokens.refresh_token).not.toBe('');
    expect(tokens.expires_in).toBe(900);
    expect(tokens.scope).toBe('household:read household:write');

    expect(decodeProtectedHeader(tokens.access_token).typ).toBe('at+jwt');
    const claims = decodeJwt(tokens.access_token);
    expect(claims.aud).toBe(MCP_URL);
    expect(claims.iss).toBe(config.issuer);
    expect(claims.sub).toBe(memberId);

    const mcp = new Client({ name: 'test-client', version: '1.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(MCP_URL), {
        fetch: createTestFetch({ port: app.port, host: HOST }),
        requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
      }),
    );
    try {
      const result = await mcp.callTool({ name: 'get_household_context', arguments: {} });
      expect(result.structuredContent).toMatchObject({ member: { id: memberId } });
    } finally {
      await mcp.close();
    }
  });

  it('le code d autorisation ne s échange que contre son vérificateur PKCE', async () => {
    const browser = newBrowser();
    const pkce = createPkce();
    const code = (await authorize(browser, pkce)).get('code') ?? '';
    const { response } = await exchange(browser, createPkce(), code);
    expect(response.status).toBe(400);
    expect(JSON.parse(response.text)).toMatchObject({ error: 'invalid_grant' });
  });
});
