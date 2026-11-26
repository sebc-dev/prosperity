import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  authorizeUrl,
  createPkce,
} from './support/oauth-flow.ts';
import { TEST_ORIGIN } from './support/config.ts';
import { send } from './support/http.ts';
import { STATE, startOAuthFixture } from './support/oauth-fixture.ts';
import type { OAuthFixture } from './support/oauth-fixture.ts';

// Conformité claude.ai côté serveur : tout ce qui se vérifie sans Internet (docs « connectors/building »).
// Une erreur ici est silencieuse chez Claude (« Couldn't reach the MCP server ») ou ouvre une porte.

const HOST = 'prosperity.test';
const AS_METADATA_PATHS = [
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
];
const PRM_PATHS = [
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-protected-resource',
];

const AuthorizationServerMetadata = z.looseObject({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
  client_id_metadata_document_supported: z.boolean(),
  authorization_response_iss_parameter_supported: z.boolean(),
});
const ProtectedResourceMetadata = z.looseObject({
  resource: z.string(),
  authorization_servers: z.array(z.string()),
});

let fixture: OAuthFixture;

beforeAll(async () => {
  fixture = await startOAuthFixture();
});

afterAll(async () => {
  await fixture.close();
});

function get(path: string, headers: Record<string, string> = {}) {
  return send({ port: fixture.app.port, path, host: HOST, headers });
}

async function metadataAt(path: string): Promise<Record<string, unknown>> {
  const response = await get(path);
  expect(response.status).toBe(200);
  const parsed: unknown = JSON.parse(response.text);
  return z.record(z.string(), z.unknown()).parse(parsed);
}

describe('401 du premier contact : le défi qui déclenche l OAuth chez Claude', () => {
  it('POST /mcp sans jeton : 401 avec le défi Bearer complet, sans session ni redirection', async () => {
    const response = await send({
      port: fixture.app.port,
      method: 'POST',
      path: '/mcp',
      host: HOST,
      body: '{}',
    });
    const challenge = String(response.headers['www-authenticate']);
    expect(response.status).toBe(401);
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(
      `resource_metadata="${TEST_ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(challenge).toContain('scope="household:read household:write"');
    expect(response.headers['mcp-session-id']).toBeUndefined();
    expect(response.headers['location']).toBeUndefined();
  });
});

describe('PRM : la ressource exacte et son serveur d autorisation', () => {
  it.each(PRM_PATHS)(
    '%s désigne l URL MCP canonique et l issuer en première entrée',
    async (path) => {
      const prm = ProtectedResourceMetadata.parse(await metadataAt(path));
      expect(prm.resource).toBe(`${TEST_ORIGIN}/mcp`);
      expect(prm.authorization_servers[0]).toBe(fixture.config.issuer);
    },
  );
});

describe('métadonnées du serveur d autorisation', () => {
  it('sont identiques aux deux chemins .well-known', async () => {
    const [oauth, openid] = await Promise.all(AS_METADATA_PATHS.map(metadataAt));
    expect(oauth).toEqual(openid);
  });

  it.each(AS_METADATA_PATHS)(
    '%s annonce l issuer, S256, la méthode none et le CIMD',
    async (path) => {
      const raw = await metadataAt(path);
      const metadata = AuthorizationServerMetadata.parse(raw);
      expect(metadata.issuer).toBe(TEST_ORIGIN);
      expect(metadata.code_challenge_methods_supported).toEqual(['S256']);
      expect(metadata.token_endpoint_auth_methods_supported).toContain('none');
      expect(metadata.client_id_metadata_document_supported).toBe(true);
      expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
      expect('registration_endpoint' in raw).toBe(false);
    },
  );

  it.each(AS_METADATA_PATHS)(
    '%s n annonce aucune méthode d authentification à secret',
    async (path) => {
      const methods = AuthorizationServerMetadata.parse(
        await metadataAt(path),
      ).token_endpoint_auth_methods_supported;
      for (const secret of ['client_secret_basic', 'client_secret_post', 'private_key_jwt']) {
        expect(methods).not.toContain(secret);
      }
    },
  );

  it('place chaque endpoint annoncé sur l origine publique https', async () => {
    const metadata = AuthorizationServerMetadata.parse(
      await metadataAt(AS_METADATA_PATHS[0] ?? ''),
    );
    for (const endpoint of [
      metadata.authorization_endpoint,
      metadata.token_endpoint,
      metadata.jwks_uri,
    ]) {
      expect(endpoint.startsWith(`${TEST_ORIGIN}/`)).toBe(true);
      expect(endpoint.startsWith('https://')).toBe(true);
    }
  });
});

describe('DCR refusé : aucune route d enregistrement', () => {
  it.each(['/reg', '/register'])('POST %s répond 404, jamais une redirection', async (path) => {
    const response = await send({
      port: fixture.app.port,
      method: 'POST',
      path,
      host: HOST,
      body: JSON.stringify({ redirect_uris: [CLAUDE_CALLBACK] }),
    });
    expect(response.status).toBe(404);
    expect(response.headers['location']).toBeUndefined();
  });
});

describe('clients refusés : erreur 400 rendue par le serveur, jamais une redirection', () => {
  it('un client_id inconnu reçoit 400 sans Location', async () => {
    const response = await get(
      authorizeUrl(TEST_ORIGIN, { pkce: createPkce(), state: STATE, clientId: 'inconnu' }).replace(
        TEST_ORIGIN,
        '',
      ),
    );
    expect(response.status).toBe(400);
    expect(response.headers['location']).toBeUndefined();
  });

  it('claude-web avec une redirect_uri étrangère reçoit 400 sans Location', async () => {
    const response = await get(
      authorizeUrl(TEST_ORIGIN, {
        pkce: createPkce(),
        state: STATE,
        clientId: CLAUDE_CLIENT_ID,
        redirectUri: 'https://evil.example/cb',
      }).replace(TEST_ORIGIN, ''),
    );
    expect(response.status).toBe(400);
    expect(response.headers['location']).toBeUndefined();
  });
});

describe('routes hors allowlist : 404 avant tout autre middleware (D-03, couche applicative)', () => {
  it.each([
    '/',
    '/admin',
    '/bootstrap',
    '/healthz',
    '/metrics',
    '/me',
    '/session/end',
    '/token/introspection',
  ])('GET %s répond 404 JSON', async (path) => {
    const response = await get(path);
    expect(response.status).toBe(404);
    expect(JSON.parse(response.text)).toEqual({ error: 'not_found' });
  });

  it('une route du serveur d autorisation appelée avec une méthode hors allowlist répond 404', async () => {
    const response = await get('/token');
    expect(response.status).toBe(404);
    expect(JSON.parse(response.text)).toEqual({ error: 'not_found' });
  });
});
