import { readFile } from 'node:fs/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { claudeUiDomain } from '../../src/mcp/ui/ui-domain.ts';
import { mintAccessToken } from '../support/access-token.ts';
import { openAppDatabase, startPublicApp } from '../support/app.ts';
import type { RunningPublicApp } from '../support/app.ts';
import { TEST_ORIGIN, testConfig } from '../support/config.ts';
import { createTestFetch } from '../support/http.ts';
import { seedHousehold, seedMember } from '../support/members.ts';

const HOST = 'prosperity.test';
const MCP_URL = `${TEST_ORIGIN}/mcp`;
const RESOURCE_URI = 'ui://prosperity/spike.html';
const SPIKE_HTML = '<!doctype html><title>spike</title><p>spike test</p>';
const SNAPSHOT_URL = new URL('./tools-list.spike.snapshot.json', import.meta.url);

type Arm = 'computed' | 'absent' | 'off';

interface Fixture {
  readonly apps: Record<Arm, RunningPublicApp>;
  readonly members: { readonly alice: string; readonly bea: string };
  readonly tokens: Record<string, string>;
}

let fixture: Fixture;
let drop: () => Promise<void>;

async function startArm(
  arm: Arm,
  db: Awaited<ReturnType<typeof openAppDatabase>>['db'],
): Promise<RunningPublicApp> {
  const config = await testConfig({ PROSPERITY_MCP_APPS_SPIKE: arm });
  return startPublicApp({ config, db, spikeHtml: SPIKE_HTML });
}

beforeAll(async () => {
  const database = await openAppDatabase();
  drop = database.drop;
  await seedHousehold(database.db);
  const alice = await seedMember(database.db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  const bea = await seedMember(database.db, {
    displayName: 'Béa',
    email: 'bea@example.test',
    role: 'member',
  });
  const config = await testConfig();
  fixture = {
    apps: {
      computed: await startArm('computed', database.db),
      absent: await startArm('absent', database.db),
      off: await startArm('off', database.db),
    },
    members: { alice, bea },
    tokens: {
      [alice]: await mintAccessToken(config, { sub: alice }),
      [bea]: await mintAccessToken(config, { sub: bea }),
    },
  };
});

afterAll(async () => {
  await Promise.all(Object.values(fixture.apps).map((app) => app.close()));
  await drop();
});

async function connect(arm: Arm, memberId: string): Promise<Client> {
  const token = fixture.tokens[memberId];
  if (token === undefined) {
    throw new Error('membre de test inconnu');
  }
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: createTestFetch({ port: fixture.apps[arm].port, host: HOST }),
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

/** Tri récursif des clés : une sortie canonique comparable octet à octet. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => a.localeCompare(b, 'en'))
        .map(([key, inner]) => [key, canonical(inner)]),
    );
  }
  return value;
}

const MetaSchema = z.object({ ui: z.record(z.string(), z.unknown()) });

function uiMeta(meta: unknown): Record<string, unknown> {
  return MetaSchema.parse(meta).ui;
}

describe.each(['computed', 'absent'] as const)('spike MCP Apps, bras %s (CONN-04)', (arm) => {
  it('[spike:tools] tools/list expose les deux outils avec leurs _meta.ui', async () => {
    const client = await connect(arm, fixture.members.alice);
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(uiMeta(byName['spike_show_app']?._meta)).toEqual({
      resourceUri: RESOURCE_URI,
      visibility: ['model', 'app'],
    });
    expect(uiMeta(byName['spike_app_ping']?._meta)).toEqual({
      resourceUri: RESOURCE_URI,
      visibility: ['app'],
    });
    expect(byName['spike_app_ping']?._meta?.['ui/resourceUri']).toBe(RESOURCE_URI);
    expect(Object.keys(byName)).toContain('get_household_context');
    await client.close();
  });

  it('[spike:resource] resources/read rend le MIME attendu et ui.domain exact ou absent', async () => {
    const client = await connect(arm, fixture.members.alice);
    const { contents } = await client.readResource({ uri: RESOURCE_URI });
    expect(contents).toHaveLength(1);
    const [content] = contents;
    expect(content?.mimeType).toBe('text/html;profile=mcp-app');
    expect(content).toMatchObject({ text: SPIKE_HTML });
    const ui = uiMeta(content?._meta);
    expect(ui['csp']).toEqual({});
    // Bras `computed` : valeur exacte ; bras `absent` : la clé n'existe pas (jamais une valeur approchée).
    expect(Object.keys(ui).includes('domain')).toBe(arm === 'computed');
    expect(ui['domain']).toBe(arm === 'computed' ? claudeUiDomain(MCP_URL) : undefined);
    await client.close();
  });

  it('[spike:identity] spike_app_ping rend l id du membre du jeton, pour deux membres', async () => {
    for (const [memberId, name] of [
      [fixture.members.alice, 'Alice'],
      [fixture.members.bea, 'Béa'],
    ] as const) {
      const client = await connect(arm, memberId);
      const ping = await client.callTool({ name: 'spike_app_ping', arguments: {} });
      expect(ping.structuredContent).toMatchObject({
        member: { id: memberId, display_name: name },
      });
      const show = await client.callTool({ name: 'spike_show_app', arguments: {} });
      expect(show.structuredContent).toEqual({ member: { id: memberId, display_name: name } });
      await client.close();
    }
  });
});

describe('spike MCP Apps (CONN-04)', () => {
  it('[spike:off] sans le drapeau, ni outil ni ressource du spike', async () => {
    const client = await connect('off', fixture.members.alice);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['get_household_context']);
    await expect(client.readResource({ uri: RESOURCE_URI })).rejects.toThrow(/Method not found/);
    await client.close();
  });

  it('[spike:snapshot] tools/list du mode computed égale le snapshot du spike (hors contrat)', async () => {
    const client = await connect('computed', fixture.members.alice);
    const { tools } = await client.listTools();
    await client.close();
    const expected: unknown = JSON.parse(await readFile(SNAPSHOT_URL, 'utf8'));
    expect(canonical(tools)).toEqual(expected);
  });
});
