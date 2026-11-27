import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fixedClock } from '../src/shared/clock.ts';
import { createGrantIndex } from '../src/modules/identity/public.ts';
import type { IdentityTables } from '../src/modules/identity/adapters/db/tables.ts';
import { REFRESH_IDLE_SECONDS } from '../src/oauth/provider-ttl.ts';
import { TEST_ORIGIN } from './support/config.ts';
import { createTestFetch } from './support/http.ts';
import { seedMember } from './support/members.ts';
import { MCP_URL, startOAuthFixture } from './support/oauth-fixture.ts';
import type { OAuthFixture } from './support/oauth-fixture.ts';
import { CLAUDE_CLIENT_ID, createPkce, postToken } from './support/oauth-flow.ts';
import type { Browser } from './support/oauth-flow.ts';

const HOST = 'prosperity.test';
/** Budget d'un `POST /token` : claude.ai en tolère 10 s (30 s au refresh), on exige bien moins. */
const TOKEN_BUDGET_MS = 2000;
const SECONDS_PER_DAY = 86_400;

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

// Chaque test part d'un consentement non accordé : la mémorisation (D-09) ne doit pas fuir entre tests.
beforeEach(async () => {
  await fixture.forgetConsents();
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

/** Rend le nouveau couple de jetons d'un refresh qui doit réussir. */
async function refreshed(browser: Browser, refreshToken: string) {
  const { response } = await refresh(browser, refreshToken);
  expect(response.status).toBe(200);
  return TokenResponse.parse(JSON.parse(response.text));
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
    const rotated = await refreshed(browser, first.refresh_token);

    const replay = await refresh(browser, first.refresh_token);
    expect(replay.response.status).toBe(400);
    expect(JSON.parse(replay.response.text)).toMatchObject({ error: 'invalid_grant' });
    expect(replay.elapsedMs).toBeLessThan(TOKEN_BUDGET_MS);

    const afterRevocation = await refresh(browser, rotated.refresh_token);
    expect(JSON.parse(afterRevocation.response.text)).toMatchObject({ error: 'invalid_grant' });
  });
});

function tables() {
  return fixture.db.$extendTables<IdentityTables>();
}

/** Écart (ms) entre l'expiration stockée d'un refresh token et `clock.now() + seconds`. */
async function expiryDrift(refreshToken: string, seconds: number): Promise<number> {
  const row = await tables()
    .selectFrom('prosperity.oidc_payloads')
    .select('expires_at')
    .where('model', '=', 'RefreshToken')
    .where('id', '=', refreshToken)
    .executeTakeFirstOrThrow();
  const expected = fixture.app.clock.now().add({ seconds }).epochMilliseconds;
  return Math.abs((row.expires_at?.getTime() ?? Number.NaN) - expected);
}

describe('précision de l adaptateur (sonde CONN-03) et durées D-14', () => {
  it('stocke expires_at = instant d écriture + durée en secondes entières', async () => {
    const first = await firstTokens(fixture.newBrowser());
    expect(await expiryDrift(first.refresh_token, REFRESH_IDLE_SECONDS)).toBeLessThanOrEqual(1);
  });

  it('un refresh token expiré n est plus renvoyé : refresh refusé en invalid_grant', async () => {
    const browser = fixture.newBrowser();
    const first = await firstTokens(browser);
    await tables()
      .updateTable('prosperity.oidc_payloads')
      .set({ expires_at: '2020-01-01T00:00:00Z' })
      .where('model', '=', 'RefreshToken')
      .where('id', '=', first.refresh_token)
      .execute();
    const expired = await refresh(browser, first.refresh_token);
    expect(JSON.parse(expired.response.text)).toMatchObject({ error: 'invalid_grant' });
  });

  it('une rotation tardive est rognée par le plafond de 90 jours', async () => {
    const browser = fixture.newBrowser();
    const first = await firstTokens(browser);
    const seventyFiveDaysAgo =
      fixture.app.clock.now().epochMilliseconds / 1000 - 75 * SECONDS_PER_DAY;
    await sql`UPDATE prosperity.oidc_payloads
      SET payload = jsonb_set(payload, '{iiat}', to_jsonb(${Math.floor(seventyFiveDaysAgo)}::bigint))
      WHERE model = 'RefreshToken' AND id = ${first.refresh_token}`.execute(fixture.db);
    const renewed = await refreshed(browser, first.refresh_token);
    expect(await expiryDrift(renewed.refresh_token, 15 * SECONDS_PER_DAY)).toBeLessThan(60_000);
  });
});

describe('membre révoqué', () => {
  it('le refresh suivant d un membre passé revoked échoue en invalid_grant', async () => {
    const browser = fixture.newBrowser();
    const first = await firstTokens(browser);
    // Le membre du fixture est le seul admin : un second admin garde le foyer valable (garde SQL).
    const otherAdminId = await seedMember(fixture.db, {
      displayName: 'Dora',
      email: 'dora@example.test',
      role: 'admin',
    });
    await tables()
      .updateTable('prosperity.members')
      .set({ status: 'revoked', revoked_at: '2026-02-01T00:00:00Z' })
      .where('id', '=', fixture.memberId)
      .execute();
    try {
      const revoked = await refresh(browser, first.refresh_token);
      expect(JSON.parse(revoked.response.text)).toMatchObject({ error: 'invalid_grant' });
    } finally {
      await tables()
        .updateTable('prosperity.members')
        .set({ status: 'active', revoked_at: null })
        .where('id', '=', fixture.memberId)
        .execute();
      await tables().deleteFrom('prosperity.members').where('id', '=', otherAdminId).execute();
    }
  });
});

describe('consentement mémorisé (D-09) et passkey à chaque autorisation (D-15)', () => {
  it('la seconde autorisation redemande la passkey mais n affiche plus le consentement', async () => {
    const browser = fixture.newBrowser();
    await firstTokens(browser);
    const before = browser.log.length;

    const second = await fixture.reachConsent(browser, createPkce());
    expect(second.options.status).toBe(200);
    expect(second.external?.searchParams.get('code')).not.toBeNull();
    const pages = browser.log.slice(before).filter((hit) => hit.url.includes('/interaction/'));
    expect(pages.some((hit) => hit.text.includes('data-action="consent-accept"'))).toBe(false);
    expect(pages.some((hit) => hit.text.includes('data-action="passkey-login"'))).toBe(true);
  });

  it('un autre client, ou un consentement expiré, n est pas considéré comme accordé', async () => {
    await firstTokens(fixture.newBrowser());
    const grants = createGrantIndex(fixture.db, fixture.app.clock);
    const known = await grants.liveGrantIds(fixture.memberId, CLAUDE_CLIENT_ID);
    expect(known.length).toBeGreaterThan(0);
    expect(await grants.liveGrantIds(fixture.memberId, 'autre-client')).toEqual([]);

    const later = fixedClock(fixture.app.clock.now().add({ hours: 91 * 24 }));
    const expired = createGrantIndex(fixture.db, later);
    expect(await expired.liveGrantIds(fixture.memberId, CLAUDE_CLIENT_ID)).toEqual([]);
  });
});
