import { BlockList, isIPv4 } from 'node:net';

/**
 * Plages IPv4 que claude.ai ne peut pas joindre (doc de dépannage des connecteurs) : « ce réseau »,
 * privées, CGNAT, loopback, link-local, benchmark, multicast et réservées. Écrites en octets et en
 * longueur de préfixe ; `BlockList` fait toute l'arithmétique d'adresses.
 */
const NON_ROUTABLE: readonly (readonly [readonly number[], number])[] = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16],
  [[172, 16, 0, 0], 12],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15],
  [[224, 0, 0, 0], 4],
  [[240, 0, 0, 0], 4],
];

const blocked = new BlockList();
for (const [octets, prefix] of NON_ROUTABLE) {
  blocked.addSubnet(octets.join('.'), prefix, 'ipv4');
}

/** Vrai si `ip` est une adresse IPv4 joignable depuis Internet ; toute entrée illisible est refusée (échec fermé). */
export function isGloballyRoutableIPv4(ip: string): boolean {
  return isIPv4(ip) && !blocked.check(ip, 'ipv4');
}
