import { createHash } from 'node:crypto';
import type { CodeHash } from './ports.ts';

const HASH_HEX = /^[0-9a-f]{64}$/u;

/** SHA-256 du code canonique : seul ce condensat est stocké. */
export function hashCode(canonical: string): CodeHash {
  return new Uint8Array(createHash('sha256').update(canonical, 'utf8').digest());
}

/** Condensat relu depuis son hexadécimal minuscule de 64 caractères ; `undefined` si la forme est fausse. */
export function hashFromHex(hex: unknown): CodeHash | undefined {
  return typeof hex === 'string' && HASH_HEX.test(hex)
    ? new Uint8Array(Buffer.from(hex, 'hex'))
    : undefined;
}
