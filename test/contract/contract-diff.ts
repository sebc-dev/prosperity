type Json = Record<string, unknown>;
type Direction = 'input' | 'output';

/** Changements d'un contrat d'outils, classés : `breaking` casse les conversations existantes. */
interface Collector {
  readonly additive: string[];
  readonly breaking: string[];
}

/** Où l'on se trouve dans la comparaison : chemin lisible, sens du schéma, collecteur. */
interface Site {
  readonly path: string;
  readonly direction: Direction;
  readonly out: Collector;
}

const COMBINATORS = ['anyOf', 'oneOf', 'allOf'] as const;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function namesOf(value: unknown): string[] {
  return listOf(value).filter((item): item is string => typeof item === 'string');
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function enumValues(schema: Json): unknown[] | undefined {
  if (Array.isArray(schema['enum'])) {
    return listOf(schema['enum']);
  }
  return 'const' in schema ? [schema['const']] : undefined;
}

const below = (site: Site, segment: string): Site => ({ ...site, path: `${site.path}${segment}` });

function compareType(site: Site, before: Json, after: Json): void {
  if (!sameJson(before['type'], after['type'])) {
    const change = `${JSON.stringify(before['type'])} -> ${JSON.stringify(after['type'])}`;
    site.out.breaking.push(`type changé en ${site.path} : ${change}`);
  }
}

function compareEnum(site: Site, before: Json, after: Json): void {
  const was = enumValues(before);
  const now = enumValues(after);
  if (was === undefined || now === undefined) {
    return;
  }
  const kept = new Set(now.map((value) => JSON.stringify(value)));
  const known = new Set(was.map((value) => JSON.stringify(value)));
  for (const value of was.filter((item) => !kept.has(JSON.stringify(item)))) {
    site.out.breaking.push(
      `valeur d'énumération retirée en ${site.path} : ${JSON.stringify(value)}`,
    );
  }
  for (const value of now.filter((item) => !known.has(JSON.stringify(item)))) {
    site.out.additive.push(
      `valeur d'énumération ajoutée en ${site.path} : ${JSON.stringify(value)}`,
    );
  }
}

function compareKnownProperties(site: Site, was: Json, now: Json): void {
  for (const name of Object.keys(was)) {
    if (name in now) {
      walk(below(site, `.${name}`), was[name], now[name]);
    } else {
      site.out.breaking.push(
        `propriété retirée du schéma ${site.direction} : ${site.path}.${name}`,
      );
    }
  }
}

function compareAddedProperties(site: Site, was: Json, now: Json, required: string[]): void {
  for (const name of Object.keys(now).filter((key) => !(key in was))) {
    if (site.direction === 'input' && required.includes(name)) {
      site.out.breaking.push(`entrée requise ajoutée : ${site.path}.${name}`);
    } else {
      site.out.additive.push(
        `propriété optionnelle ajoutée au schéma ${site.direction} : ${site.path}.${name}`,
      );
    }
  }
}

function comparePromoted(site: Site, before: Json, after: Json): void {
  const known = recordOf(before['properties']);
  const wasRequired = namesOf(before['required']);
  for (const name of namesOf(after['required'])) {
    if (!wasRequired.includes(name) && name in known) {
      site.out.breaking.push(`entrée devenue requise : ${site.path}.${name}`);
    }
  }
}

function compareProperties(site: Site, before: Json, after: Json): void {
  const was = recordOf(before['properties']);
  const now = recordOf(after['properties']);
  compareKnownProperties(site, was, now);
  compareAddedProperties(site, was, now, namesOf(after['required']));
  if (site.direction === 'input') {
    comparePromoted(site, before, after);
  }
}

function compareCombinator(site: Site, key: string, before: Json, after: Json): void {
  const was = listOf(before[key]);
  const now = listOf(after[key]);
  was.slice(0, now.length).forEach((schema, index) => {
    walk(below(site, `.${key}[${String(index)}]`), schema, now[index]);
  });
  if (now.length < was.length) {
    site.out.breaking.push(`variante retirée en ${site.path}.${key}`);
  } else if (now.length > was.length) {
    site.out.additive.push(`variante ajoutée en ${site.path}.${key}`);
  }
}

function compareChildren(site: Site, before: Json, after: Json): void {
  if ('items' in before || 'items' in after) {
    walk(below(site, '[]'), before['items'], after['items']);
  }
  if (isRecord(before['additionalProperties']) && isRecord(after['additionalProperties'])) {
    walk(below(site, '.*'), before['additionalProperties'], after['additionalProperties']);
  }
  for (const key of COMBINATORS) {
    compareCombinator(site, key, before, after);
  }
}

/** Compare deux sous-schémas JSON Schema au même chemin. */
function walk(site: Site, before: unknown, after: unknown): void {
  if (!isRecord(before) || !isRecord(after)) {
    if (!sameJson(before, after)) {
      site.out.breaking.push(`schéma remplacé en ${site.path}`);
    }
    return;
  }
  compareType(site, before, after);
  compareEnum(site, before, after);
  compareProperties(site, before, after);
  compareChildren(site, before, after);
}

function byName(tools: readonly unknown[]): Map<string, Json> {
  const index = new Map<string, Json>();
  for (const tool of tools) {
    if (isRecord(tool) && typeof tool['name'] === 'string') {
      index.set(tool['name'], tool);
    }
  }
  return index;
}

/**
 * Classe l'écart entre deux contrats `tools/list` normalisés. Cassant : outil retiré, propriété
 * retirée d'un schéma, entrée requise ajoutée, `type` changé, valeur d'énumération retirée.
 * Additif : outil ajouté, propriété optionnelle ajoutée, valeur d'énumération ajoutée.
 */
export function contractChanges(
  before: readonly unknown[],
  after: readonly unknown[],
): { additive: string[]; breaking: string[] } {
  const out: Collector = { additive: [], breaking: [] };
  const was = byName(before);
  const now = byName(after);
  for (const [name, tool] of was) {
    const next = now.get(name);
    if (next === undefined) {
      out.breaking.push(`outil retiré : ${name}`);
      continue;
    }
    const input: Site = { path: `${name}.input`, direction: 'input', out };
    walk(input, tool['inputSchema'], next['inputSchema']);
    const output: Site = { path: `${name}.output`, direction: 'output', out };
    walk(output, tool['outputSchema'], next['outputSchema']);
  }
  for (const name of now.keys()) {
    if (!was.has(name)) {
      out.additive.push(`outil ajouté : ${name}`);
    }
  }
  return out;
}
