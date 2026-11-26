import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Config } from '../../src/config/index.ts';
import { HouseholdContextSchema } from '../../src/mcp/contracts/household-context.ts';
import { mintAccessToken } from '../support/access-token.ts';
import { openAppDatabase, startPublicApp } from '../support/app.ts';
import type { RunningPublicApp } from '../support/app.ts';
import { TEST_ORIGIN, testConfig } from '../support/config.ts';
import { createTestFetch } from '../support/http.ts';
import { seedHousehold, seedMember } from '../support/members.ts';
import { canonicalJson } from './canonical-json.ts';
import { contractChanges } from './contract-diff.ts';
import { isRecord, normalizeTools, structuralViolations } from './contract-guards.ts';
import type { ContractTool } from './contract-guards.ts';

const HOST = 'prosperity.test';
/** Contrat committé, relu par l'humain : jamais régénéré par un mécanisme automatique (UI-09). */
const SNAPSHOT_PATH = resolve(import.meta.dirname, 'tools-list.snapshot.json');
/** Sortie réelle en cas d'écart, pour que l'humain la compare puis la copie à la main (non versionnée). */
const ACTUAL_PATH = resolve(import.meta.dirname, '../../reports/contract/tools-list.actual.json');
const ACTUAL_RELATIVE_PATH = 'reports/contract/tools-list.actual.json';

let app: RunningPublicApp;
let drop: () => Promise<void>;
let client: Client;
let actualTools: ContractTool[];

async function connect(config: Config, memberId: string): Promise<Client> {
  const base = createTestFetch({ port: app.port, host: HOST });
  const token = await mintAccessToken(config, { sub: memberId });
  const connected = new Client({ name: 'contract-test', version: '1.0.0' });
  await connected.connect(
    new StreamableHTTPClientTransport(new URL(`${TEST_ORIGIN}/mcp`), {
      fetch: (url, init) => base(url, init),
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return connected;
}

/** Contrat de `tools/list`, toutes pages confondues (une seule attendue), sous forme normalisée. */
async function listContract(): Promise<ContractTool[]> {
  const listed = await client.listTools();
  if (listed.nextCursor !== undefined) {
    throw new Error('tools/list est paginé : le contrat attend une page unique');
  }
  return normalizeTools(listed.tools);
}

beforeAll(async () => {
  const config = await testConfig();
  const database = await openAppDatabase();
  drop = database.drop;
  await seedHousehold(database.db);
  const memberId = await seedMember(database.db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  // Configuration par défaut : le drapeau du spike MCP Apps (plan 02-08) n'est pas posé.
  app = await startPublicApp({ config, db: database.db });
  client = await connect(config, memberId);
  actualTools = await listContract();
});

afterAll(async () => {
  await client.close();
  await app.close();
  await drop();
});

/** Écarts entre le contrat réel et le snapshot committé ; vide si identiques octet pour octet. */
async function snapshotProblems(actualText: string): Promise<string[]> {
  const expectedText = await readFile(SNAPSHOT_PATH, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
  if (actualText === expectedText) {
    return [];
  }
  await mkdir(dirname(ACTUAL_PATH), { recursive: true });
  await writeFile(ACTUAL_PATH, actualText, 'utf8');
  const previous =
    expectedText === undefined ? [] : z.array(z.unknown()).parse(JSON.parse(expectedText));
  const { additive, breaking } = contractChanges(previous, actualTools);
  return [
    expectedText === undefined
      ? 'snapshot absent : test/contract/tools-list.snapshot.json'
      : 'tools/list diffère du snapshot committé',
    `sortie réelle écrite dans ${ACTUAL_RELATIVE_PATH}`,
    ...breaking.map((change) => `CASSANT : ${change}`),
    ...additive.map((change) => `additif : ${change}`),
    ...(breaking.length + additive.length === 0
      ? ['aucun changement de structure : titre, description, annotations ou _meta modifiés']
      : []),
    'seul l’humain met le snapshot à jour (relire la sortie réelle, la copier, committer)',
  ];
}

/** Sorties hors `outputSchema` annoncé, pour chaque outil en lecture appelé avec une entrée vide. */
async function readToolFailures(): Promise<string[]> {
  const failures: string[] = [];
  const readTools = actualTools.filter(
    (tool) => isRecord(tool['annotations']) && tool['annotations']['readOnlyHint'] === true,
  );
  for (const tool of readTools) {
    const name = String(tool['name']);
    const result = await client.callTool({ name, arguments: {} });
    const schema = z.fromJSONSchema(z.record(z.string(), z.unknown()).parse(tool['outputSchema']));
    if (result.isError === true) {
      failures.push(`${name} : appel en erreur`);
    } else if (!schema.safeParse(result.structuredContent).success) {
      failures.push(`${name} : sortie hors outputSchema`);
    }
  }
  return failures;
}

describe('tools/list de la configuration par défaut', () => {
  it('respecte les garde-fous : non vide, noms uniques, quatre annotations, sortie typée, aucune identité en entrée', () => {
    expect(structuralViolations(actualTools)).toEqual([]);
  });

  it('n’expose aucun outil du spike MCP Apps (derrière un drapeau, snapshot séparé)', () => {
    const names = actualTools.map((tool) => String(tool['name']));
    expect(names.filter((name) => name.startsWith('spike_'))).toEqual([]);
  });

  it('rend le même contrat canonique à deux appels successifs', async () => {
    expect(canonicalJson(await listContract())).toBe(canonicalJson(actualTools));
  });

  it('valide la sortie de chaque outil en lecture, appelé avec une entrée vide, par son outputSchema', async () => {
    expect(await readToolFailures()).toEqual([]);
  });

  it('get_household_context rend une sortie conforme au contrat D-16', async () => {
    const result = await client.callTool({ name: 'get_household_context', arguments: {} });
    expect(HouseholdContextSchema.safeParse(result.structuredContent).success).toBe(true);
  });

  it('est identique, octet pour octet, au snapshot committé (UI-09)', async () => {
    expect(await snapshotProblems(canonicalJson(actualTools))).toEqual([]);
  });
});
