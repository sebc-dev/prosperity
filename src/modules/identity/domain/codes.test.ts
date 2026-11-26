import { describe, expect, it } from 'vitest';
import { CODE_BYTES, formatCode, parseCode } from './codes.ts';

/** Vecteurs calculés par un encodeur base32 indépendant (alphabet de Crockford). */
const VECTORS: readonly { readonly hex: string; readonly body: string }[] = [
  { hex: '00000000000000000000', body: '0000-0000-0000-0000' },
  { hex: 'ffffffffffffffffffff', body: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ' },
  { hex: '00010203040506070809', body: '000G-40R4-0M30-E209' },
  { hex: '80000000000000000000', body: 'G000-0000-0000-0000' },
  { hex: '00000000000000000001', body: '0000-0000-0000-0001' },
  { hex: '0123456789abcdeffedc', body: '04HM-ASW9-NF6Y-ZZPW' },
];

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

describe('formatCode', () => {
  it.each(VECTORS)('encode $hex en $body', ({ hex, body }) => {
    expect(formatCode('INV', bytes(hex))).toBe(`INV-${body}`);
    expect(formatCode('ATT', bytes(hex))).toBe(`ATT-${body}`);
  });

  it('demande exactement 10 octets', () => {
    expect(CODE_BYTES).toBe(10);
    expect(() => formatCode('INV', new Uint8Array(9))).toThrow('un code demande 10 octets, reçu 9');
    expect(() => formatCode('INV', new Uint8Array(11))).toThrow(
      'un code demande 10 octets, reçu 11',
    );
  });
});

const CANONICAL = 'INV-04HM-ASW9-NF6Y-ZZPW';

describe('parseCode : normalisation', () => {
  it.each([
    ['la forme canonique', CANONICAL],
    ['des minuscules', 'inv-04hm-asw9-nf6y-zzpw'],
    ['sans tirets', 'INV04HMASW9NF6YZZPW'],
    ['avec des espaces', '  INV 04HM ASW9 NF6Y ZZPW  '],
    ['avec des tabulations et retours', 'INV\t04HM\nASW9-NF6Y\r\nZZPW'],
    ['des tirets mal placés', 'I-N-V-04HMA-SW9NF-6YZZPW'],
  ])('lit %s', (_name, input) => {
    expect(parseCode(input)).toEqual({ ok: true, value: { kind: 'INV', canonical: CANONICAL } });
  });

  it('lit les alias de Crockford du corps : O comme 0, I et L comme 1', () => {
    expect(parseCode('INV-OOOO-OOOO-OOOO-OOO1')).toEqual({
      ok: true,
      value: { kind: 'INV', canonical: 'INV-0000-0000-0000-0001' },
    });
    expect(parseCode('inv-ooo0-iiii-llll-i1l1')).toEqual({
      ok: true,
      value: { kind: 'INV', canonical: 'INV-0000-1111-1111-1111' },
    });
  });

  it('ne traite pas le I du préfixe comme un alias', () => {
    expect(parseCode('1NV-0000-0000-0000-0000')).toEqual({ ok: false, error: 'invalid-code' });
  });

  it('reconnaît le préfixe ATT', () => {
    expect(parseCode('att-04hm-asw9-nf6y-zzpw')).toEqual({
      ok: true,
      value: { kind: 'ATT', canonical: 'ATT-04HM-ASW9-NF6Y-ZZPW' },
    });
  });
});

describe('parseCode : refus', () => {
  it.each([
    ['vide', ''],
    ['préfixe seul', 'INV'],
    ['préfixe inconnu', 'XXX-04HM-ASW9-NF6Y-ZZPW'],
    ['sans préfixe', '04HM-ASW9-NF6Y-ZZPW'],
    ['corps trop court (15)', 'INV-04HM-ASW9-NF6Y-ZZP'],
    ['corps trop long (17)', 'INV-04HM-ASW9-NF6Y-ZZPW0'],
    ['corps vide', 'INV-'],
    ['caractère U hors alphabet', 'INV-04HM-ASW9-NF6Y-ZZPU'],
    ['ponctuation', 'INV-04HM-ASW9-NF6Y-ZZP!'],
    ['accent', 'INV-04HM-ASW9-NF6Y-ZZPÉ'],
    ['émoji', 'INV-04HM-ASW9-NF6Y-ZZP😀'],
  ])('refuse un code %s', (_name, input) => {
    expect(parseCode(input)).toEqual({ ok: false, error: 'invalid-code' });
  });
});
