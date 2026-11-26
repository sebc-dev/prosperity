import { createHash, timingSafeEqual } from 'node:crypto';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Égalité de deux secrets en temps constant : les condensats SHA-256 ont toujours 32 octets, donc
 * `timingSafeEqual` ne lève jamais et la longueur du secret attendu ne fuit pas par le temps.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}
