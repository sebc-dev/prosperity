import { describe, expect, it } from 'vitest';
import { canonicalJson } from './canonical-json.ts';
import { normalizeTools, structuralViolations } from './contract-guards.ts';
import type { ContractTool } from './contract-guards.ts';

describe('canonicalJson', () => {
  it('trie les clés récursivement, garde l’ordre des tableaux et termine par un saut de ligne', () => {
    const rendered = canonicalJson({ b: [{ z: 1, a: 2 }, 'x'], a: { d: null, c: true } });
    expect(rendered).toBe(
      '{\n  "a": {\n    "c": true,\n    "d": null\n  },\n  "b": [\n    {\n      "a": 2,\n      "z": 1\n    },\n    "x"\n  ]\n}\n',
    );
  });

  it('met un tableau de scalaires sur une ligne s’il tient dans 100 colonnes, sinon un élément par ligne', () => {
    expect(canonicalJson({ a: ['x', 'y'], e: [], o: {} })).toBe(
      '{\n  "a": ["x", "y"],\n  "e": [],\n  "o": {}\n}\n',
    );
    const long = Array.from({ length: 8 }, (_, index) => `valeur_longue_${String(index)}`);
    const rendered = canonicalJson({ a: long });
    expect(rendered.split('\n')).toHaveLength(long.length + 5);
    expect(rendered).toContain('    "valeur_longue_0",\n');
  });

  it('rend deux octets identiques pour deux ordres de clés différents', () => {
    expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(
      canonicalJson({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });
});

const annotated = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const valid = (name: string): ContractTool => ({
  name,
  inputSchema: { type: 'object', properties: {} },
  outputSchema: { type: 'object', properties: {} },
  annotations: annotated,
});
const withInput = (properties: Record<string, unknown>): ContractTool => ({
  ...valid('a_tool'),
  inputSchema: { type: 'object', properties },
});

describe('garde-fous du contrat (sondes UI-09)', () => {
  it('[ordering] trie les outils par nom et rend un fichier identique d’une exécution à l’autre', () => {
    const shuffled = [valid('b_tool'), valid('a_tool'), valid('c_tool')];
    expect(normalizeTools(shuffled).map((tool) => tool['name'])).toEqual([
      'a_tool',
      'b_tool',
      'c_tool',
    ]);
    expect(canonicalJson(normalizeTools(shuffled))).toBe(
      canonicalJson(normalizeTools([...shuffled].reverse())),
    );
  });

  it('[empty] refuse une liste d’outils vide et un outil sans outputSchema', () => {
    expect(structuralViolations([])).toEqual(['tools/list est vide']);
    const withoutOutput = Object.fromEntries(
      Object.entries(valid('a_tool')).filter(([key]) => key !== 'outputSchema'),
    );
    expect(structuralViolations([withoutOutput])).toEqual(['a_tool : outputSchema absent']);
  });

  it('[adjacency] refuse deux outils de même nom ou dont les noms ne diffèrent que par la casse', () => {
    expect(structuralViolations([valid('a_tool'), valid('a_tool')])).toEqual([
      'nom en double (casse ignorée) : a_tool',
    ]);
    expect(structuralViolations([valid('get_x'), valid('Get_X')])).toEqual([
      'nom en double (casse ignorée) : get_x',
    ]);
  });

  it('refuse un outil dont une annotation manque ou n’est pas booléenne', () => {
    const tool = {
      ...valid('a_tool'),
      annotations: { readOnlyHint: true, destructiveHint: 'non', idempotentHint: true },
    };
    expect(structuralViolations([tool])).toEqual([
      'a_tool : annotation destructiveHint absente',
      'a_tool : annotation openWorldHint absente',
    ]);
  });
});

describe('garde-fou d’identité (CONN-04)', () => {
  it.each(['member', 'user_id', 'ownerId', 'Principal', 'household', 'HOUSEHOLD_ID', 'member_id'])(
    "refuse l'argument d'identité %s, en tête comme à toute profondeur",
    (name) => {
      expect(structuralViolations([withInput({ [name]: { type: 'string' } })])).toEqual([
        `a_tool.inputSchema.properties.${name} : argument d'identité interdit`,
      ]);
      const nested = withInput({
        filter: {
          type: 'array',
          items: { anyOf: [{ type: 'object', properties: { [name]: { type: 'string' } } }] },
        },
      });
      expect(structuralViolations([nested])).toHaveLength(1);
    },
  );

  it('accepte des noms d’entrée voisins mais légitimes', () => {
    expect(
      structuralViolations([withInput({ memberships: {}, usernames: {}, owner_note: {} })]),
    ).toEqual([]);
  });
});
