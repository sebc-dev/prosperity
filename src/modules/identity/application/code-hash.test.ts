import { describe, expect, it } from 'vitest';
import { hashCode, hashFromHex } from './code-hash.ts';

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('hashCode', () => {
  it('rend le SHA-256 du code sur 32 octets', () => {
    expect(Buffer.from(hashCode('')).toString('hex')).toBe(EMPTY_SHA256);
    expect(hashCode('ATT-0000-0000-0000-0000')).toHaveLength(32);
  });

  it('distingue deux codes', () => {
    expect(hashCode('ATT-0000-0000-0000-0000')).not.toEqual(hashCode('ATT-0000-0000-0000-0001'));
  });
});

describe('hashFromHex', () => {
  it('relit un condensat hexadécimal minuscule de 64 caractères', () => {
    expect(hashFromHex(EMPTY_SHA256)).toEqual(hashCode(''));
  });

  it('refuse tout ce qui n’est pas un hexadécimal minuscule de 64 caractères', () => {
    for (const bad of [
      undefined,
      7,
      '',
      'aa',
      'a'.repeat(63),
      'a'.repeat(65),
      'z'.repeat(64),
      'A'.repeat(64),
      ` ${'a'.repeat(63)}`,
    ]) {
      expect(hashFromHex(bad)).toBeUndefined();
    }
  });
});
