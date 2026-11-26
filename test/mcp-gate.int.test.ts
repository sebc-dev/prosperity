import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config/index.ts';
import { mintAccessToken } from './support/access-token.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { createTestFetch, send } from './support/http.ts';
import { seedHousehold, seedMember } from './support/members.ts';

const HOST = 'prosperity.test';

let config: Config;
let app: RunningPublicApp;
let drop: () => Promise<void>;
let memberId: string;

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
  app = await startPublicApp({ config, db: database.db });
});

afterAll(async () => {
  await app.close();
  await drop();
});

function signToken(options: { audience?: string; lifetimeSeconds?: number } = {}): Promise<string> {
  return mintAccessToken(config, { sub: memberId }, { clock: app.clock, ...options });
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
  it('[gate:aud] un jeton d audience différente est refusé en 401', async () => {
    const token = await signToken({ audience: 'https://prosperity.test/autre' });
    const res = await postMcp({ authorization: `Bearer ${token}` });
    expect(res.status).toBe(401);
  });

  it('[gate:exp] un jeton expiré selon l horloge injectée est refusé en 401', async () => {
    const token = await signToken({ lifetimeSeconds: 60 });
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

describe('traceur : get_household_context sous l identité du jeton', () => {
  it('[tracer:household-context] un jeton valide donne le membre du jeton, relu en base (D-16)', async () => {
    const token = await signToken();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${TEST_ORIGIN}/mcp`), {
      fetch: createTestFetch({ port: app.port, host: HOST }),
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    try {
      const result = await client.callTool({ name: 'get_household_context', arguments: {} });
      // Claude peut omettre `arguments` pour un outil sans paramètre : même identité.
      const bare = await client.callTool({ name: 'get_household_context' });
      expect(bare.structuredContent).toEqual(result.structuredContent);
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({
        member: {
          id: memberId,
          display_name: 'Alice',
          email: 'alice@example.test',
          role: 'admin',
        },
        household: { name: 'Foyer Dupont', currency: 'EUR' },
        other_members: [],
        accounts: [],
        write_policy: { status: 'not_configured' },
      });
    } finally {
      await client.close();
    }
  });
});
