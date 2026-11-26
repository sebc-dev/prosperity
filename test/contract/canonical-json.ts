/** Largeur de ligne de Biome (`biome.json`) : le snapshot doit déjà être au format que le formateur de la gate impose. */
const LINE_WIDTH = 100;
const INDENT = '  ';

/** Ordre des unités de code : déterministe, indépendant de la locale. */
export function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): boolean {
  return !Array.isArray(value) && !isRecord(value);
}

/**
 * Rend `value` à partir de la colonne `column` ; `tail` vaut 1 si une virgule suit. Même mise en page
 * que Biome : objets toujours développés, tableau de scalaires sur une ligne s'il y tient, sinon un
 * élément par ligne. Clés triées récursivement, ordre des tableaux gardé.
 */
function render(value: unknown, depth: number, column: number, tail: number): string {
  if (Array.isArray(value)) {
    return renderArray(value, depth, column, tail);
  }
  if (isRecord(value)) {
    return renderObject(value, depth);
  }
  return JSON.stringify(value);
}

function renderArray(
  items: readonly unknown[],
  depth: number,
  column: number,
  tail: number,
): string {
  if (items.length === 0) {
    return '[]';
  }
  if (items.every(isScalar)) {
    const flat = `[${items.map((item) => render(item, depth, 0, 0)).join(', ')}]`;
    if (column + flat.length + tail <= LINE_WIDTH) {
      return flat;
    }
  }
  const inner = INDENT.repeat(depth + 1);
  const lines = items.map(
    (item, index) =>
      `${inner}${render(item, depth + 1, inner.length, index === items.length - 1 ? 0 : 1)}`,
  );
  return `[\n${lines.join(',\n')}\n${INDENT.repeat(depth)}]`;
}

function renderObject(record: Record<string, unknown>, depth: number): string {
  const keys = Object.keys(record).sort(compareText);
  if (keys.length === 0) {
    return '{}';
  }
  const inner = INDENT.repeat(depth + 1);
  const lines = keys.map((key, index) => {
    const head = `${inner}${JSON.stringify(key)}: `;
    return `${head}${render(record[key], depth + 1, head.length, index === keys.length - 1 ? 0 : 1)}`;
  });
  return `{\n${lines.join(',\n')}\n${INDENT.repeat(depth)}}`;
}

/**
 * Sérialisation canonique du contrat : clés triées récursivement, deux espaces, saut de ligne final,
 * mise en page identique à celle de Biome (le fichier committé passe donc le contrôle de formatage).
 * Deux exécutions sur le même contrat donnent un fichier identique octet pour octet.
 */
export function canonicalJson(value: unknown): string {
  return `${render(value, 0, 0, 0)}\n`;
}
