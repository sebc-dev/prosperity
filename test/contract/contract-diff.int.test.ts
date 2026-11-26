import { describe, expect, it } from 'vitest';
import { contractChanges } from './contract-diff.ts';

// Ces cas portent le suffixe `.int.test.ts` : un `*.test.ts` sans `.int` ne serait ramassé par
// aucun des deux projets de `vitest.config.ts`.

const tool = (name: string, input: unknown, output: unknown) => ({
  name,
  inputSchema: input,
  outputSchema: output,
});
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const text = { type: 'string' };

describe('contractChanges : outils', () => {
  it('classe un outil retiré en cassant et un outil ajouté en additif', () => {
    const base = [tool('a', object({}), object({}))];
    expect(contractChanges(base, [])).toEqual({ additive: [], breaking: ['outil retiré : a'] });
    expect(contractChanges([], base)).toEqual({ additive: ['outil ajouté : a'], breaking: [] });
  });

  it('ne rapporte rien pour deux contrats identiques', () => {
    const same = [tool('a', object({ p: text }, ['p']), object({ x: { const: 1 } }))];
    expect(contractChanges(same, same)).toEqual({ additive: [], breaking: [] });
  });

  it('classe une propriété optionnelle ajoutée en additif', () => {
    const before = [tool('a', object({}), object({ x: text }))];
    const after = [tool('a', object({ opt: text }), object({ x: text, y: { type: 'number' } }))];
    const changes = contractChanges(before, after);
    expect(changes.breaking).toEqual([]);
    expect(changes.additive).toEqual([
      'propriété optionnelle ajoutée au schéma input : a.input.opt',
      'propriété optionnelle ajoutée au schéma output : a.output.y',
    ]);
  });

  it('classe en cassant une propriété de sortie retirée', () => {
    const before = [tool('a', object({}), object({ x: text, y: text }))];
    const after = [tool('a', object({}), object({ x: text }))];
    expect(contractChanges(before, after).breaking).toEqual([
      'propriété retirée du schéma output : a.output.y',
    ]);
  });
});

describe('contractChanges : schémas', () => {
  it('classe en cassant une entrée requise ajoutée, neuve ou devenue requise', () => {
    const before = [tool('a', object({ p: text }), object({}))];
    const added = [tool('a', object({ p: text, q: text }, ['q']), object({}))];
    const promoted = [tool('a', object({ p: text }, ['p']), object({}))];
    expect(contractChanges(before, added).breaking).toEqual(['entrée requise ajoutée : a.input.q']);
    expect(contractChanges(before, promoted).breaking).toEqual([
      'entrée devenue requise : a.input.p',
    ]);
  });

  it('classe en cassant un type changé, y compris dans un tableau ou une variante', () => {
    const shape = (item: string, variant: string) => [
      tool(
        'a',
        object({}),
        object({
          list: { type: 'array', items: { type: item } },
          v: { anyOf: [{ type: variant }] },
        }),
      ),
    ];
    expect(contractChanges(shape('string', 'string'), shape('number', 'boolean')).breaking).toEqual(
      [
        'type changé en a.output.list[] : "string" -> "number"',
        'type changé en a.output.v.anyOf[0] : "string" -> "boolean"',
      ],
    );
  });

  it("classe une valeur d'énumération retirée en cassant, ajoutée en additif", () => {
    const status = (values: string[]) => [tool('a', object({}), object({ s: { enum: values } }))];
    const removed = contractChanges(status(['x', 'y']), status(['x']));
    expect(removed.breaking).toEqual([`valeur d'énumération retirée en a.output.s : "y"`]);
    const added = contractChanges(status(['x']), status(['x', 'y']));
    expect(added.additive).toEqual([`valeur d'énumération ajoutée en a.output.s : "y"`]);
    expect(added.breaking).toEqual([]);
  });

  it('classe une variante retirée en cassant et ajoutée en additif', () => {
    const variants = (count: number) => [
      tool('a', object({}), object({ v: { oneOf: Array.from({ length: count }, () => text) } })),
    ];
    expect(contractChanges(variants(2), variants(1)).breaking).toEqual([
      'variante retirée en a.output.v.oneOf',
    ]);
    expect(contractChanges(variants(1), variants(2)).additive).toEqual([
      'variante ajoutée en a.output.v.oneOf',
    ]);
  });
});
