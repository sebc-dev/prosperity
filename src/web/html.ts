/** Fragment HTML déjà sûr : inséré tel quel par `html`. Seul `html` en construit. */
export class SafeHtml {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  toString(): string {
    return this.#value;
  }
}

/** Valeur interpolable : une chaîne ou un nombre (échappés), un fragment sûr ou une liste de fragments. */
type Interpolation = string | number | SafeHtml | readonly SafeHtml[];

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);

function escapeHtml(text: string): string {
  return text.replaceAll(/[&<>"']/g, (char) => ESCAPES.get(char) ?? char);
}

function render(value: Interpolation): string {
  if (value instanceof SafeHtml) {
    return value.toString();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return escapeHtml(String(value));
  }
  return value.map((part) => part.toString()).join('');
}

/**
 * Littéral étiqueté : le texte littéral du gabarit est de confiance, toute valeur interpolée est
 * échappée (`& < > " '`) sauf un `SafeHtml` (composition de fragments). Aucune page n'assemble de
 * HTML par concaténation.
 */
export function html(strings: TemplateStringsArray, ...values: readonly Interpolation[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((value, index) => {
    out += render(value) + (strings[index + 1] ?? '');
  });
  return new SafeHtml(out);
}
