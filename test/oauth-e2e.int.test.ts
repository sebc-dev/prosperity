import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TEST_ORIGIN } from './support/config.ts';
import { createTestFetch, send } from './support/http.ts';
import {
  CLAUDE_CALLBACK,
  answerConsent,
  authorizeUrl,
  createPkce,
  loginWithPasskey,
} from './support/oauth-flow.ts';
import { MCP_URL, STATE, startOAuthFixture } from './support/oauth-fixture.ts';
import type { OAuthFixture } from './support/oauth-fixture.ts';

const HOST = 'prosperity.test';
const TRAP_NAME = '<script>alert(1)</script>Banque Officielle';

const TokenResponse = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  expires_in: z.number(),
  scope: z.string(),
});

let fixture: OAuthFixture;

beforeAll(async () => {
  fixture = await startOAuthFixture();
});

afterAll(async () => {
  await fixture.close();
});

// Ces tests exercent l'écran de consentement : aucun consentement mémorisé (D-09) ne doit le masquer.
beforeEach(async () => {
  await fixture.forgetConsents();
});

describe('traceur : de /authorize à get_household_context par passkey et consentement', () => {
  it('le flux complet rend un jeton à audience MCP et un refresh token acceptés par /mcp', async () => {
    const browser = fixture.newBrowser();
    const pkce = createPkce();
    const login = await fixture.reachConsent(browser, pkce);

    expect(JSON.parse(login.options.text)).toMatchObject({ userVerification: 'required' });
    expect(login.page.status).toBe(200);
    expect(login.page.text).toContain('Accepter');

    const done = await answerConsent(browser, login.page.url, 'consent');
    const callback = done.external;
    expect(callback?.origin).toBe(new URL(CLAUDE_CALLBACK).origin);
    expect(callback?.pathname).toBe(new URL(CLAUDE_CALLBACK).pathname);
    expect(callback?.searchParams.get('state')).toBe(STATE);
    expect(callback?.searchParams.get('iss')).toBe(fixture.config.issuer);

    const response = await fixture.exchange(
      browser,
      pkce,
      callback?.searchParams.get('code') ?? '',
    );
    expect(response.status).toBe(200);
    const tokens = TokenResponse.parse(JSON.parse(response.text));
    expect(tokens.refresh_token).not.toBe('');
    expect(tokens.expires_in).toBe(900);
    expect(tokens.scope).toBe('household:read household:write');

    expect(decodeProtectedHeader(tokens.access_token).typ).toBe('at+jwt');
    const claims = decodeJwt(tokens.access_token);
    expect(claims.aud).toBe(MCP_URL);
    expect(claims.iss).toBe(fixture.config.issuer);
    expect(claims.sub).toBe(fixture.memberId);

    const mcp = new Client({ name: 'test-client', version: '1.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(MCP_URL), {
        fetch: createTestFetch({ port: fixture.app.port, host: HOST }),
        requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
      }),
    );
    try {
      const result = await mcp.callTool({ name: 'get_household_context', arguments: {} });
      expect(result.structuredContent).toMatchObject({ member: { id: fixture.memberId } });
    } finally {
      await mcp.close();
    }
  });

  it('le code d autorisation ne s échange que contre son vérificateur PKCE, et une seule fois', async () => {
    const browser = fixture.newBrowser();
    const pkce = createPkce();
    const code = (await fixture.authorize(browser, pkce)).get('code') ?? '';
    const wrong = await fixture.exchange(browser, createPkce(), code);
    expect(JSON.parse(wrong.text)).toMatchObject({ error: 'invalid_grant' });
    const first = await fixture.exchange(browser, pkce, code);
    expect(first.status).toBe(200);
    const replay = await fixture.exchange(browser, pkce, code);
    expect(JSON.parse(replay.text)).toMatchObject({ error: 'invalid_grant' });
  });
});

describe('pages sûres : consentement honnête, session transitoire, en-têtes', () => {
  it('la page de login porte la CSP, le nonce et l interdiction de cache', async () => {
    const browser = fixture.newBrowser();
    const start = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, { pkce: createPkce(), state: STATE }),
    );
    const csp = String(start.page.headers['content-security-policy']);
    const nonce = /<style nonce="([^"]+)"/.exec(start.page.text)?.[1] ?? '';
    expect(nonce).not.toBe('');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect(String(start.page.headers['cache-control'])).toContain('no-store');
    expect(start.page.headers['referrer-policy']).toBe('no-referrer');
  });

  it('le consentement affiche l hôte et les scopes, jamais le client_name auto-déclaré', async () => {
    const trap = await fixture.startWithClientName(TRAP_NAME);
    const browser = fixture.newBrowser(trap);
    const login = await fixture.reachConsent(browser, createPkce());
    expect(login.page.text).toContain('claude.ai');
    expect(login.page.text).toContain('household:read');
    expect(login.page.text).not.toContain('Banque Officielle');
    expect(login.page.text).not.toContain('<script>alert');
  });

  it('aucun cookie de session persistant : ni Expires ni Max-Age sur le cookie de session', async () => {
    const browser = fixture.newBrowser();
    await fixture.authorize(browser, createPkce());
    const sessions = browser.setCookies().filter((cookie) => cookie.startsWith('_session='));
    expect(sessions.length).toBeGreaterThan(0);
    for (const cookie of sessions) {
      expect(cookie).not.toMatch(/expires=|max-age=/i);
    }
  });
});

describe('refus à l écran de login', () => {
  it('un POST d interaction hors de l origine publique est refusé', async () => {
    const browser = fixture.newBrowser();
    const start = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, { pkce: createPkce(), state: STATE }),
    );
    const foreign = await browser.request(`${start.page.url}/passkey/options`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      body: '{}',
    });
    const crossSite = await browser.request(`${start.page.url}/passkey/options`, {
      method: 'POST',
      headers: { origin: TEST_ORIGIN, 'sec-fetch-site': 'cross-site' },
      body: '{}',
    });
    expect([foreign.status, crossSite.status]).toEqual([403, 403]);
  });

  it('une assertion sans vérification d utilisateur est refusée sans reconnaître le membre', async () => {
    const browser = fixture.newBrowser();
    const start = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, { pkce: createPkce(), state: STATE }),
    );
    const unverified = {
      authenticate: (options: { readonly challenge: string }) =>
        fixture.authenticator.authenticate(options, { userVerified: false }),
    };
    const login = await loginWithPasskey(browser, start.page.url, unverified);
    expect(login.page.status).toBe(401);
    expect(JSON.parse(login.page.text)).toEqual({ error: 'authentication_failed' });
  });
});

describe('surface du serveur d autorisation', () => {
  it('annonce PKCE S256, aucune authentification à secret, RFC 9207 et aucune fonctionnalité inutile', async () => {
    const res = await send({
      port: fixture.app.port,
      path: '/.well-known/oauth-authorization-server',
      host: HOST,
    });
    const meta: unknown = JSON.parse(res.text);
    expect(meta).toMatchObject({
      issuer: fixture.config.issuer,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    });
    for (const absent of [
      'registration_endpoint',
      'userinfo_endpoint',
      'end_session_endpoint',
      'pushed_authorization_request_endpoint',
      'dpop_signing_alg_values_supported',
    ]) {
      expect(meta).not.toHaveProperty(absent);
    }
  });

  it('refuse une demande sans PKCE, une ressource étrangère et une redirection non déclarée', async () => {
    const browser = fixture.newBrowser();
    const pkce = createPkce();
    const noPkce = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, { pkce, state: STATE, withPkce: false }),
    );
    const foreign = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, { pkce, state: STATE, resource: 'https://autre.example/mcp' }),
    );
    const rogue = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, { pkce, state: STATE, redirectUri: 'https://evil.example/cb' }),
    );
    expect(noPkce.external?.searchParams.get('error')).toBe('invalid_request');
    expect(foreign.external?.searchParams.get('error')).toBe('invalid_target');
    expect(rogue.external).toBeUndefined();
    expect(rogue.page.status).toBe(400);
  });

  it('n expose pas l enregistrement dynamique de clients', async () => {
    const res = await send({
      port: fixture.app.port,
      method: 'POST',
      path: '/reg',
      host: HOST,
      body: '{}',
    });
    expect(res.status).toBe(404);
  });
});
