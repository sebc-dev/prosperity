import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HouseholdContextSchema } from '../src/mcp/contracts/household-context.ts';
import type { Config } from '../src/config/index.ts';
import { mintAccessToken } from './support/access-token.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { createTestFetch, send } from './support/http.ts';
import { seedHousehold, seedMember } from './support/members.ts';

const HOST = 'prosperity.test';

interface Seeded {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
}

let config: Config;
let app: RunningPublicApp;
let drop: () => Promise<void>;
let alice: Seeded;
let bea: Seeded;
let carl: Seeded;
let denis: Seeded;

beforeAll(async () => {
  config = await testConfig();
  const database = await openAppDatabase();
  drop = database.drop;
  await seedHousehold(database.db, { name: 'Foyer Dupont' });
  const seed = async (
    displayName: string,
    role: 'admin' | 'member',
    status: 'active' | 'revoked' = 'active',
  ): Promise<Seeded> => {
    const email = `${displayName.toLowerCase()}@example.test`;
    const id = await seedMember(database.db, { displayName, email, role, status });
    return { id, displayName, email };
  };
  alice = await seed('Alice', 'admin');
  bea = await seed('Béa', 'member');
  carl = await seed('Carl', 'member');
  denis = await seed('Denis', 'member', 'revoked');
  app = await startPublicApp({ config, db: database.db });
});

afterAll(async () => {
  await app.close();
  await drop();
});

async function tokenFor(member: Seeded): Promise<string> {
  return mintAccessToken(config, { sub: member.id }, { clock: app.clock });
}

/** Appelle `get_household_context` par le vrai serveur HTTP, avec le seul jeton du membre. */
async function callAs(member: Seeded): Promise<unknown> {
  const token = await tokenFor(member);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${TEST_ORIGIN}/mcp`), {
    fetch: createTestFetch({ port: app.port, host: HOST }),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({ name: 'get_household_context', arguments: {} });
    expect(result.isError).toBeUndefined();
    return result.structuredContent;
  } finally {
    await client.close();
  }
}

describe('traceur : chaque membre ne voit que sa propre identité et le nom des autres (D-16)', () => {
  it.each([
    ['Alice', 'admin', ['Béa', 'Carl']],
    ['Béa', 'member', ['Alice', 'Carl']],
    ['Carl', 'member', ['Alice', 'Béa']],
  ] as const)(
    '[tracer:other-members] %s (%s) voit son identité et le nom des deux autres membres actifs',
    async (name, role, expectedOthers) => {
      const caller = { Alice: alice, Béa: bea, Carl: carl }[name];
      const content = HouseholdContextSchema.parse(await callAs(caller));
      expect(content.member).toEqual({
        id: caller.id,
        display_name: caller.displayName,
        email: caller.email,
        role,
      });
      expect(content.household).toEqual({ name: 'Foyer Dupont', currency: 'EUR' });
      expect(content.other_members.map((other) => other.display_name)).toEqual(expectedOthers);
      for (const other of content.other_members) {
        expect(Object.keys(other)).toEqual(['display_name']);
      }
      expect(content.accounts).toEqual([]);
      expect(content.write_policy).toEqual({ status: 'not_configured' });
    },
  );

  it('[tracer:no-leak] aucun email, identifiant ni rôle d un autre membre ne sort de la réponse', async () => {
    const raw = JSON.stringify(await callAs(bea));
    for (const other of [alice, carl, denis]) {
      expect(raw).not.toContain(other.email);
      expect(raw).not.toContain(other.id);
    }
    expect(raw).not.toContain('Denis');
  });

  it('[tracer:revoked] le jeton d un membre révoqué est refusé en 401 par le gate', async () => {
    const token = await tokenFor(denis);
    const res = await send({
      port: app.port,
      method: 'POST',
      path: '/mcp',
      host: HOST,
      headers: { authorization: `Bearer ${token}` },
      body: '{}',
    });
    expect(res.status).toBe(401);
  });
});
