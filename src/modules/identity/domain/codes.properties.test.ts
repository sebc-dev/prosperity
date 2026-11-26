import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import { CODE_BYTES, formatCode, parseCode } from './codes.ts';

const tenBytes = fc.uint8Array({ minLength: CODE_BYTES, maxLength: CODE_BYTES });
const kinds = fc.constantFrom('INV', 'ATT');
const FORMAT =
  /^(INV|ATT)-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/u;

test.prop([kinds, tenBytes])(
  'parseCode(formatCode(kind, b)) rend le même type et la même forme canonique',
  (kind, b) => {
    const code = formatCode(kind, b);
    expect(parseCode(code)).toEqual({ ok: true, value: { kind, canonical: code } });
  },
);

test.prop([kinds, tenBytes])('la lecture ignore la casse et les tirets', (kind, b) => {
  const code = formatCode(kind, b);
  const expected = { ok: true, value: { kind, canonical: code } };
  expect(parseCode(code.toLowerCase())).toEqual(expected);
  expect(parseCode(code.replaceAll('-', ''))).toEqual(expected);
  expect(parseCode(code.replaceAll('-', ' ').toLowerCase())).toEqual(expected);
});

test.prop([kinds, tenBytes])(
  'un code formaté a toujours la forme PRÉFIXE-XXXX-XXXX-XXXX-XXXX',
  (kind, b) => {
    expect(formatCode(kind, b)).toMatch(FORMAT);
  },
);

test.prop([kinds, tenBytes, tenBytes])(
  'deux tirages différents donnent deux codes différents (injectivité sur 80 bits)',
  (kind, a, b) => {
    fc.pre(a.some((byte, index) => byte !== b.at(index)));
    expect(formatCode(kind, a)).not.toBe(formatCode(kind, b));
  },
);
