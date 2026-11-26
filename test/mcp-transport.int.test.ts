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
const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1.0.0' },
  },
});

let config: Config;
let app: RunningPublicApp;
let drop: () => Promise<void>;
let members: { alice: string; bea: string };

beforeAll(async () => {
  config = await testConfig();
  const database = await openAppDatabase();
  drop = database.drop;
  await seedHousehold(database.db);
  members = {
    alice: await seedMember(database.db, {
      displayName: 'Alice',
      email: 'alice@example.test',
      role: 'admin',
    }),
    bea: await seedMember(database.db, {
      displayName: 'Béa',
      email: 'bea@example.test',
      role: 'member',
    }),
  };
  app = await startPublicApp({ config, db: database.db });
});

afterAll(async () => {
  await app.close();
  await drop();
});

/** Jeton d'un membre. */
function tokenOf(memberId: string): Promise<string> {
  return mintAccessToken(config, { sub: memberId });
}

/** Client MCP (ère 2025) connecté sous le jeton donné ; `sessionHeaders` collecte `Mcp-Session-Id`. */
async function connect(token: string, sessionHeaders: (string | null)[]): Promise<Client> {
  const base = createTestFetch({ port: app.port, host: HOST });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${TEST_ORIGIN}/mcp`), {
      fetch: async (url, init) => {
        const response = await base(url, init);
        sessionHeaders.push(response.headers.get('mcp-session-id'));
        return response;
      },
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function whoAmI(client: Client): Promise<unknown> {
  const result = await client.callTool({ name: 'get_household_context', arguments: {} });
  return result.structuredContent;
}

describe('transport sans état (CONN-05)', () => {
  it('[transport:no-session] aucune réponse ne porte Mcp-Session-Id, initialize compris', async () => {
    const res = await send({
      port: app.port,
      method: 'POST',
      path: '/mcp',
      host: HOST,
      headers: {
        authorization: `Bearer ${await tokenOf(members.alice)}`,
        accept: 'application/json, text/event-stream',
      },
      body: INITIALIZE,
    });
    expect(res.status).toBe(200);
    expect(res.headers['mcp-session-id']).toBeUndefined();
  });

  it.each(['GET', 'DELETE'])(
    '[transport:405] %s /mcp avec un jeton valide répond 405',
    async (method) => {
      const res = await send({
        port: app.port,
        method,
        path: '/mcp',
        host: HOST,
        headers: {
          authorization: `Bearer ${await tokenOf(members.alice)}`,
          accept: 'text/event-stream',
        },
      });
      expect(res.status).toBe(405);
      expect(res.headers['mcp-session-id']).toBeUndefined();
    },
  );

  it('[transport:interleaved] deux clients entrelacés (A, B, A) obtiennent chacun leur identité', async () => {
    const sessions: (string | null)[] = [];
    const alice = await connect(await tokenOf(members.alice), sessions);
    const bea = await connect(await tokenOf(members.bea), sessions);
    try {
      const first = await whoAmI(alice);
      const second = await whoAmI(bea);
      const third = await whoAmI(alice);
      expect(first).toMatchObject({ member: { id: members.alice, display_name: 'Alice' } });
      expect(second).toMatchObject({ member: { id: members.bea, display_name: 'Béa' } });
      expect(third).toEqual(first);
      expect(sessions.length).toBeGreaterThan(0);
      expect(sessions.every((id) => id === null)).toBe(true);
    } finally {
      await alice.close();
      await bea.close();
    }
  });
});
