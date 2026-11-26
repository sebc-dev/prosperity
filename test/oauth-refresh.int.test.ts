import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TEST_ORIGIN } from './support/config.ts';
import { createTestFetch } from './support/http.ts';
import { MCP_URL, startOAuthFixture } from './support/oauth-fixture.ts';
import type { OAuthFixture } from './support/oauth-fixture.ts';
import { CLAUDE_CLIENT_ID, createPkce, postToken } from './support/oauth-flow.ts';
import type { Browser } from './support/oauth-flow.ts';

const HOST = 'prosperity.test';
/** Budget d'un `POST /token` : claude.ai en tolère 10 s (30 s au refresh), on exige bien moins. */
const TOKEN_BUDGET_MS = 2000;

const TokenResponse = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  expires_in: z.number(),
});

let fixture: OAuthFixture;

beforeAll(async () => {
  fixture = await startOAuthFixture();
});

afterAll(async () => {
  await fixture.close();
});

/** Premier couple de jetons : le flux complet (login passkey, consentement, échange du code). */
async function firstTokens(browser: Browser) {
  const pkce = createPkce();
  const code = (await fixture.authorize(browser, pkce)).get('code') ?? '';
  const response = await fixture.exchange(browser, pkce, code);
  expect(response.status).toBe(200);
  return TokenResponse.parse(JSON.parse(response.text));
}

/** `POST /token` en `grant_type=refresh_token`, avec la durée mesurée. */
async function refresh(browser: Browser, refreshToken: string) {
  const started = performance.now();
  const response = await postToken(browser, TEST_ORIGIN, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: CLAUDE_CLIENT_ID,
    resource: MCP_URL,
  });
  return { response, elapsedMs: performance.now() - started };
}

/** Appelle `get_household_context` sur `/mcp` avec ce jeton d'accès ; rend l'identité vue par le serveur. */
async function memberSeenBy(accessToken: string): Promise<unknown> {
  const mcp = new Client({ name: 'test-client', version: '1.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: createTestFetch({ port: fixture.app.port, host: HOST }),
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    }),
  );
  try {
    const result = await mcp.callTool({ name: 'get_household_context', arguments: {} });
    return result.structuredContent;
  } finally {
    await mcp.close();
  }
}

describe('traceur : refresh rotatif jusqu à un appel MCP', () => {
  it('rend un nouveau jeton d accès accepté par /mcp et un nouveau refresh token', async () => {
    const browser = fixture.newBrowser();
    const first = await firstTokens(browser);

    const renewed = await refresh(browser, first.refresh_token);
    expect(renewed.response.status).toBe(200);
    const second = TokenResponse.parse(JSON.parse(renewed.response.text));
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(second.access_token).not.toBe(first.access_token);
    expect(renewed.elapsedMs).toBeLessThan(TOKEN_BUDGET_MS);

    expect(await memberSeenBy(second.access_token)).toMatchObject({
      member: { id: fixture.memberId },
    });
  });

  it('le rejeu d un refresh token déjà utilisé est refusé et révoque tout le grant', async () => {
    const browser = fixture.newBrowser();
    const first = await firstTokens(browser);
    const rotated = TokenResponse.parse(
      JSON.parse((await refresh(browser, first.refresh_token)).response.text),
    );

    const replay = await refresh(browser, first.refresh_token);
    expect(replay.response.status).toBe(400);
    expect(JSON.parse(replay.response.text)).toMatchObject({ error: 'invalid_grant' });
    expect(replay.elapsedMs).toBeLessThan(TOKEN_BUDGET_MS);

    const afterRevocation = await refresh(browser, rotated.refresh_token);
    expect(JSON.parse(afterRevocation.response.text)).toMatchObject({ error: 'invalid_grant' });
  });
});
