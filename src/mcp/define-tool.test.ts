import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { createFakeMemberDirectory } from '../../test/support/identity-fakes.ts';
import { createIdentityServices } from '../modules/identity/public.ts';
import { systemClock } from '../shared/clock.ts';
import { buildMcpServer } from './server.ts';

const MEMBER_ID = '0199ab3c-7d4e-7a21-9c3b-5f6d8e1a2b34';

/** Client relié au serveur par un transport en mémoire : aucun jeton, donc aucun `authInfo`. */
async function connectInMemory(): Promise<Client> {
  const directory = createFakeMemberDirectory({
    household: { name: 'Foyer Test', currency: 'EUR' },
    members: [{ id: MEMBER_ID, displayName: 'Alice' }],
  });
  const server = buildMcpServer({
    identity: createIdentityServices({ directory }),
    clock: systemClock,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientSide);
  return client;
}

describe('defineTool', () => {
  it('[tool:annotations] chaque outil porte ses quatre annotations et aucune entrée d identité', async () => {
    const client = await connectInMemory();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['get_household_context']);
    const [tool] = tools;
    expect(tool?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(tool?.inputSchema.properties ?? {}).toEqual({});
    await client.close();
  });

  it('[tool:no-principal] un outil appelé sans identité du gate échoue fermé, sans deviner un membre', async () => {
    const client = await connectInMemory();
    const outcome = await client
      .callTool({ name: 'get_household_context', arguments: {} })
      .then((result) => ({ failed: result.isError === true, text: JSON.stringify(result) }))
      .catch((error: unknown) => ({ failed: true, text: String(error) }));
    expect(outcome.failed).toBe(true);
    expect(outcome.text).not.toContain('Alice');
    await client.close();
  });
});
