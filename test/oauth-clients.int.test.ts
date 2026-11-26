import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CIMD_HOSTS } from '../src/oauth/client-policy.ts';
import { CLAUDE_CIMD_CLIENT_ID, claudeCimdDocument, createCimdDocuments } from './support/cimd.ts';
import { TEST_ORIGIN } from './support/config.ts';
import { createTestFetch } from './support/http.ts';
import { authorizeUrl, createPkce } from './support/oauth-flow.ts';
import { MCP_URL, STATE, startOAuthFixture } from './support/oauth-fixture.ts';
import type { OAuthFixture } from './support/oauth-fixture.ts';

const HOST = 'prosperity.test';
const EVIL_CLIENT_ID = 'https://claude.ai.evil.example/cimd';
const FOREIGN_REDIRECT_CLIENT_ID = 'https://claude.ai/oauth/document-redirect-etrangere';

const TokenResponse = z.object({ access_token: z.string(), refresh_token: z.string() });

const documents = createCimdDocuments();
let fixture: OAuthFixture;

beforeAll(async () => {
  fixture = await startOAuthFixture({ cimd: { cimdHosts: CIMD_HOSTS, fetch: documents.fetch } });
  documents.serve(CLAUDE_CIMD_CLIENT_ID, claudeCimdDocument());
  // Même document valide servi depuis un hôte étranger : sa présence ne doit rien changer.
  documents.serve(EVIL_CLIENT_ID, claudeCimdDocument(EVIL_CLIENT_ID));
  documents.serve(
    FOREIGN_REDIRECT_CLIENT_ID,
    claudeCimdDocument(FOREIGN_REDIRECT_CLIENT_ID, ['https://evil.example/cb']),
  );
});

afterAll(async () => {
  await fixture.close();
});

beforeEach(async () => {
  await fixture.forgetConsents();
});

describe('traceur : le client CIMD de claude.ai obtient un jeton accepté par /mcp', () => {
  it('suit le flux complet jusqu à get_household_context avec le client_id = URL du document', async () => {
    const browser = fixture.newBrowser();
    const pkce = createPkce();
    const code = (await fixture.authorize(browser, pkce, CLAUDE_CIMD_CLIENT_ID)).get('code') ?? '';
    expect(code).not.toBe('');
    expect(documents.requests).toContain(CLAUDE_CIMD_CLIENT_ID);

    const response = await fixture.exchange(browser, pkce, code, CLAUDE_CIMD_CLIENT_ID);
    expect(response.status).toBe(200);
    const tokens = TokenResponse.parse(JSON.parse(response.text));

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
});

describe('refus : rien d autre que claude.ai ne fait récupérer un document', () => {
  it('un hôte en préfixe d un hôte étranger est refusé en 400, sans aucune requête sortante', async () => {
    const before = documents.requests.length;
    const start = await fixture
      .newBrowser()
      .navigate(
        authorizeUrl(TEST_ORIGIN, { pkce: createPkce(), state: STATE, clientId: EVIL_CLIENT_ID }),
      );
    expect(start.page.status).toBe(400);
    expect(start.page.headers['location']).toBeUndefined();
    expect(start.external).toBeUndefined();
    expect(documents.requests.length - before).toBe(0);
    expect(documents.requests).not.toContain(EVIL_CLIENT_ID);
  });

  it('un document aux redirect URIs étrangères est refusé en 400 sans redirection', async () => {
    const start = await fixture.newBrowser().navigate(
      authorizeUrl(TEST_ORIGIN, {
        pkce: createPkce(),
        state: STATE,
        clientId: FOREIGN_REDIRECT_CLIENT_ID,
        redirectUri: 'https://evil.example/cb',
      }),
    );
    expect(start.page.status).toBe(400);
    expect(start.page.headers['location']).toBeUndefined();
    expect(start.external).toBeUndefined();
  });

  it('un document valide appelé avec une redirect URI hors du document est refusé en 400', async () => {
    const start = await fixture.newBrowser().navigate(
      authorizeUrl(TEST_ORIGIN, {
        pkce: createPkce(),
        state: STATE,
        clientId: CLAUDE_CIMD_CLIENT_ID,
        redirectUri: 'https://evil.example/cb',
      }),
    );
    expect(start.page.status).toBe(400);
    expect(start.page.headers['location']).toBeUndefined();
  });
});
