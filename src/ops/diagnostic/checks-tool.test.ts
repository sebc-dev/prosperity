import { describe, expect, it } from 'vitest';
import {
  BROKEN_NETWORK,
  MEMBER_ID,
  ORIGIN,
  fakeJwt,
  healthyRoutes,
  reply,
  verdictOf,
} from '../../../test/support/diagnostic-fakes.ts';
import type { FakeRequest, Handler } from '../../../test/support/diagnostic-fakes.ts';
import { TOOL_CHECK } from './checks-tool.ts';

const TOKEN = fakeJwt(MEMBER_ID);
const WITH_TOKEN = { local: false, token: TOKEN };
const INITIALIZED = {
  jsonrpc: '2.0',
  id: 1,
  result: { protocolVersion: '2025-06-18', capabilities: {} },
};
const CALLED = {
  jsonrpc: '2.0',
  id: 2,
  result: { content: [], structuredContent: { member: { id: MEMBER_ID, display_name: 'Alice' } } },
};

/** `POST /mcp` authentifié : une réponse pour `initialize`, une autre pour `tools/call`. */
function mcpAs(initialize: () => Response, call: () => Response): { 'POST /mcp': Handler } {
  return {
    'POST /mcp': ({ body }) => (body?.includes('"initialize"') === true ? initialize() : call()),
  };
}

const sse = (payload: object, headers: Record<string, string> = {}) =>
  reply(200, {
    body: `event: message\ndata: ${JSON.stringify(payload)}\n\n`,
    headers: { 'content-type': 'text/event-stream', ...headers },
  });
const json = (payload: object, headers: Record<string, string> = {}) =>
  reply(200, { body: payload, headers });

const run = (routes: Record<string, Handler>, options = WITH_TOKEN) =>
  verdictOf(TOOL_CHECK, { options, routes: { ...healthyRoutes(), ...routes } });

describe('C12 : appel d outil authentifié', () => {
  it('est sauté sans jeton, sans aucune requête', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(TOOL_CHECK, { log });
    expect(verdict.status).toBe('skip');
    expect(log).toEqual([]);
  });

  it('passe contre une instance conforme, avec initialize puis tools/call et sans session', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(TOOL_CHECK, { options: WITH_TOKEN, log });
    expect(verdict.status).toBe('pass');
    expect(log.map((request) => request.body)).toEqual([
      expect.stringContaining('"method":"initialize"'),
      expect.stringContaining('"name":"get_household_context"'),
    ]);
  });

  it('lit les réponses servies en flux SSE', async () => {
    const verdict = await run(
      mcpAs(
        () => sse(INITIALIZED),
        () => sse(CALLED),
      ),
    );
    expect(verdict.status).toBe('pass');
  });

  it('échoue sur un flux SSE vide', async () => {
    const verdict = await run(
      mcpAs(
        () => sse(INITIALIZED),
        () => reply(200, { body: '', headers: { 'content-type': 'text/event-stream' } }),
      ),
    );
    expect(verdict.status).toBe('fail');
  });

  it('passe pour un jeton opaque : l identité n est alors pas comparée', async () => {
    const verdict = await run({}, { local: false, token: 'jeton-opaque' });
    expect(verdict.status).toBe('pass');
  });

  it('échoue quand le membre renvoyé n est pas celui du jeton', async () => {
    const verdict = await run(
      {},
      { local: false, token: fakeJwt('0190f3a2-0000-7000-8000-0000000000ff') },
    );
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('pas celui du jeton');
  });
});

describe('C12 : réponses refusées', () => {
  it.each([
    ['initialize refusé en 401', () => reply(401), () => json(CALLED), 'initialize'],
    [
      'initialize illisible',
      () => reply(200, { body: 'pas du json' }),
      () => json(CALLED),
      'initialize',
    ],
    [
      'initialize sans protocolVersion',
      () => json({ jsonrpc: '2.0', id: 1, result: {} }),
      () => json(CALLED),
      'initialize',
    ],
    [
      'tools/call refusé en 500',
      () => json(INITIALIZED),
      () => reply(500),
      'get_household_context',
    ],
    [
      'tools/call sans contenu structuré',
      () => json(INITIALIZED),
      () => json({ jsonrpc: '2.0', id: 2, result: { content: [] } }),
      'get_household_context',
    ],
    [
      'tools/call en isError',
      () => json(INITIALIZED),
      () => json({ ...CALLED, result: { ...CALLED.result, isError: true } }),
      'isError',
    ],
    [
      'un Mcp-Session-Id à initialize',
      () => json(INITIALIZED, { 'mcp-session-id': 's1' }),
      () => json(CALLED),
      'Mcp-Session-Id',
    ],
    [
      'un Mcp-Session-Id à tools/call',
      () => json(INITIALIZED),
      () => json(CALLED, { 'mcp-session-id': 's1' }),
      'Mcp-Session-Id',
    ],
  ])('échoue sur %s', async (_name, initialize, call, fragment) => {
    const verdict = await run(mcpAs(initialize, call));
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(fragment);
  });
});

describe('C12 : le jeton ne sort pas', () => {
  it('échoue fermé sur une coupure réseau', async () => {
    const verdict = await verdictOf(TOOL_CHECK, { options: WITH_TOKEN, deps: BROKEN_NETWORK });
    expect(verdict.status).toBe('fail');
  });

  it('n est envoyé qu à l URL MCP de la base, en en-tête Authorization', async () => {
    const log: FakeRequest[] = [];
    await verdictOf(TOOL_CHECK, { options: WITH_TOKEN, log });
    expect(log).toHaveLength(2);
    for (const request of log) {
      expect(request.url.href).toBe(`${ORIGIN}/mcp`);
      expect(request.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(request.body).not.toContain(TOKEN);
    }
  });

  it('ne reparaît pas dans le détail même quand une erreur le cite', async () => {
    const verdict = await verdictOf(TOOL_CHECK, {
      options: WITH_TOKEN,
      deps: { fetch: () => Promise.reject(new Error(`refus pour Bearer ${TOKEN}`)) },
    });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toBe('refus pour Bearer [jeton]');
  });
});
