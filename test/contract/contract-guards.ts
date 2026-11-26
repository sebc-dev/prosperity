import { compareText } from './canonical-json.ts';

/** Un outil réduit aux champs du contrat. */
export type ContractTool = Record<string, unknown>;

const KEPT_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'title',
  'description',
  'inputSchema',
  'outputSchema',
  'annotations',
  '_meta',
]);
const ANNOTATION_HINTS = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
] as const;
/** Un argument d'identité n'a pas sa place dans une entrée d'outil : l'identité vient du jeton (CONN-04). */
const IDENTITY_ARGUMENT = /^(member|user|owner|principal|household)(_?id)?$/i;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Ne garde que les champs du contrat, tri par nom : la forme comparée au snapshot. */
export function normalizeTools(tools: readonly object[]): ContractTool[] {
  return tools
    .map((tool) =>
      Object.fromEntries(
        Object.entries(tool).filter(([key, value]) => KEPT_FIELDS.has(key) && value !== undefined),
      ),
    )
    .sort((left, right) => compareText(String(left['name']), String(right['name'])));
}

/** Chemins de toute propriété d'identité, à toute profondeur d'un schéma d'entrée. */
function identityArguments(schema: unknown, path: string): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap((item: unknown, index) =>
      identityArguments(item, `${path}[${String(index)}]`),
    );
  }
  if (!isRecord(schema)) {
    return [];
  }
  const own = isRecord(schema['properties'])
    ? Object.keys(schema['properties'])
        .filter((name) => IDENTITY_ARGUMENT.test(name))
        .map((name) => `${path}.properties.${name}`)
    : [];
  const nested = Object.entries(schema).flatMap(([key, value]) =>
    identityArguments(value, `${path}.${key}`),
  );
  return [...own, ...nested];
}

function missingHints(annotations: unknown): string[] {
  const record = isRecord(annotations) ? annotations : {};
  return ANNOTATION_HINTS.filter((hint) => typeof record[hint] !== 'boolean');
}

function duplicateNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const name of names.map((item) => item.toLowerCase())) {
    if (seen.has(name)) {
      duplicated.add(name);
    }
    seen.add(name);
  }
  return [...duplicated];
}

function toolViolations(tool: ContractTool): string[] {
  const name = String(tool['name']);
  const violations = missingHints(tool['annotations']).map(
    (hint) => `${name} : annotation ${hint} absente`,
  );
  if (!isRecord(tool['outputSchema'])) {
    violations.push(`${name} : outputSchema absent`);
  }
  violations.push(
    ...identityArguments(tool['inputSchema'], `${name}.inputSchema`).map(
      (path) => `${path} : argument d'identité interdit`,
    ),
  );
  return violations;
}

/** Garde-fous structurels du contrat (liste vide, doublons, annotations, sortie, identité). */
export function structuralViolations(tools: readonly ContractTool[]): string[] {
  if (tools.length === 0) {
    return ['tools/list est vide'];
  }
  const names = tools.map((tool) => String(tool['name']));
  return [
    ...duplicateNames(names).map((name) => `nom en double (casse ignorée) : ${name}`),
    ...tools.flatMap(toolViolations),
  ];
}
