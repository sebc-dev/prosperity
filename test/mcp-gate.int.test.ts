import { SignJWT, importJWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config/index.ts';
import { startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { send } from './support/http.ts';

const HOST = 'prosperity.test';
const MEMBER_ID = '0199ab3c-7d4e-7a21-9c3b-5f6d8e1a2b34';
const SCOPES = 'household:read household:write';
const TOKEN_TTL_SECONDS = 600;

let config: Config;
let app: RunningPublicApp;

beforeAll(async () => {
  config = await testConfig();
  app = await startPublicApp({ config });
});

afterAll(async () => {
  await app.close();
});

async function signToken(
  claims: { audience?: string; expiresInSeconds?: number } = {},
): Promise<string> {
  const [jwk] = config.signingJwks.keys;
  if (jwk === undefined) {
    throw new Error('aucune clé de signature de test');
  }
  const key = await importJWK({ ...jwk }, 'ES256');
  const issuedAt = Math.floor(app.clock.now().epochMilliseconds / 1000);
  return new SignJWT({ scope: SCOPES, client_id: 'claude-web' })
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: jwk.kid })
    .setIssuer(config.issuer)
    .setAudience(claims.audience ?? config.mcpUrl)
    .setSubject(MEMBER_ID)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + (claims.expiresInSeconds ?? TOKEN_TTL_SECONDS))
    .sign(key);
}

function postMcp(headers: Record<string, string> = {}, host = HOST, body = '{}') {
  return send({ port: app.port, method: 'POST', path: '/mcp', host, headers, body });
}

describe('premier contact de Claude : 401 puis PRM', () => {
  it('[gate:401] POST /mcp sans jeton renvoie 401 et le défi Bearer qui déclenche l OAuth', async () => {
    const res = await postMcp();
    const challenge = res.headers['www-authenticate'];
    expect(res.status).toBe(401);
    expect(challenge).toMatch(/^Bearer/);
    expect(challenge).toContain(
      `resource_metadata="${TEST_ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(challenge).toContain('scope="household:read household:write"');
  });

  it.each(['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'])(
    '[gate:prm] GET %s désigne la ressource MCP canonique et l issuer sans chemin',
    async (path) => {
      const res = await send({ port: app.port, path, host: HOST });
      const prm: unknown = JSON.parse(res.text);
      expect(res.status).toBe(200);
      expect(prm).toMatchObject({
        resource: 'https://prosperity.test/mcp',
        authorization_servers: ['https://prosperity.test'],
        scopes_supported: ['household:read', 'household:write'],
      });
    },
  );

  it('[gate:host] un Host étranger est refusé sur /mcp (DNS rebinding), même sans jeton', async () => {
    const res = await postMcp({}, 'evil.example');
    expect(res.status).toBe(403);
  });

  it('[gate:404] une route inconnue répond 404 JSON, sans en-tête révélateur', async () => {
    const res = await send({ port: app.port, path: '/nimporte-quoi', host: HOST });
    expect(res.status).toBe(404);
    expect(JSON.parse(res.text)).toEqual({ error: 'not_found' });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('vérifieur de jetons derrière le gate', () => {
  it('[gate:valid] un jeton valide franchit le gate (404 : le handler MCP arrive au plan 02-04)', async () => {
    const res = await postMcp({ authorization: `Bearer ${await signToken()}` });
    expect(res.status).toBe(404);
  });

  it('[gate:aud] un jeton d audience différente est refusé en 401', async () => {
    const token = await signToken({ audience: 'https://prosperity.test/autre' });
    const res = await postMcp({ authorization: `Bearer ${token}` });
    expect(res.status).toBe(401);
  });

  it('[gate:exp] un jeton expiré selon l horloge injectée est refusé en 401', async () => {
    const token = await signToken({ expiresInSeconds: 60 });
    app.clock.advance({ minutes: 5 });
    const res = await postMcp({ authorization: `Bearer ${token}` });
    expect(res.status).toBe(401);
  });

  it('[gate:garbage] un jeton non JWT est refusé en 401', async () => {
    const res = await postMcp({ authorization: 'Bearer pas-un-jwt' });
    expect(res.status).toBe(401);
  });
});

describe('corps de requête', () => {
  it('[gate:body-limit] un corps de plus de 256 ko est refusé avant le gate', async () => {
    const huge = JSON.stringify({ filler: 'x'.repeat(300_000) });
    const res = await postMcp({}, HOST, huge);
    expect(res.status).toBe(413);
  });

  it('[gate:body-json] un corps JSON invalide est refusé en 400, sans trace d erreur serveur', async () => {
    const res = await postMcp({}, HOST, '{pas du json');
    expect(res.status).toBe(400);
    expect(JSON.parse(res.text)).toEqual({ error: 'invalid_request' });
  });
});
