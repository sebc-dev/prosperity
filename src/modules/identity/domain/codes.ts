import type { Result } from '../../../shared/result.ts';

/** Octets d'aléa d'un code : 80 bits, soit 16 caractères base32. */
export const CODE_BYTES = 10;

export type CodeKind = 'INV' | 'ATT';

export type CodeError = 'invalid-code';

/** Base32 de Crockford : sans `I`, `L`, `O` ni `U`. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BITS_PER_CHAR = 5;
const BODY_LENGTH = (CODE_BYTES * 8) / BITS_PER_CHAR;
const GROUP_LENGTH = 4;
const KINDS: readonly CodeKind[] = ['INV', 'ATT'];
const GROUP_COUNT = BODY_LENGTH / GROUP_LENGTH;

/** Lecture tolérante de Crockford : un caractère ambigu se lit comme son jumeau numérique. */
const ALIASES = new Map([
  ['O', '0'],
  ['I', '1'],
  ['L', '1'],
]);

/** `INV` et 16 caractères → `INV-XXXX-XXXX-XXXX-XXXX`. */
function withGroups(kind: CodeKind, body: string): string {
  const groups = Array.from({ length: GROUP_COUNT }, (_, index) =>
    body.slice(index * GROUP_LENGTH, (index + 1) * GROUP_LENGTH),
  );
  return [kind, ...groups].join('-');
}

/**
 * Code lisible `INV-XXXX-XXXX-XXXX-XXXX` à partir de `CODE_BYTES` octets tirés par l'appelant
 * (le domaine ne génère aucun aléa). Lève si le nombre d'octets est faux : erreur de programmation.
 */
export function formatCode(kind: CodeKind, bytes: Uint8Array): string {
  if (bytes.length !== CODE_BYTES) {
    throw new RangeError(
      `un code demande ${String(CODE_BYTES)} octets, reçu ${String(bytes.length)}`,
    );
  }
  let body = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= BITS_PER_CHAR) {
      bits -= BITS_PER_CHAR;
      body += ALPHABET.charAt((buffer >> bits) & 0x1f);
    }
    buffer &= (1 << bits) - 1;
  }
  return withGroups(kind, body);
}

function kindOf(prefix: string): CodeKind | undefined {
  return KINDS.find((kind) => kind === prefix);
}

/**
 * Analyse un code saisi : casse, espaces et tirets sont ignorés, `O`, `I` et `L` du corps valent
 * `0`, `1` et `1`. Rend le type et la forme canonique, celle que `formatCode` produit et dont le
 * condensat est stocké. Refuse un préfixe inconnu, une longueur fausse ou un caractère hors alphabet.
 */
export function parseCode(input: string): Result<{ kind: CodeKind; canonical: string }, CodeError> {
  const compact = input.toUpperCase().replaceAll(/[\s-]/gu, '');
  const kind = kindOf(compact.slice(0, 3));
  const body = Array.from(compact.slice(3), (char) => ALIASES.get(char) ?? char).join('');
  if (kind === undefined || body.length !== BODY_LENGTH) {
    return { ok: false, error: 'invalid-code' };
  }
  if (Array.from(body).some((char) => !ALPHABET.includes(char))) {
    return { ok: false, error: 'invalid-code' };
  }
  return { ok: true, value: { kind, canonical: withGroups(kind, body) } };
}
