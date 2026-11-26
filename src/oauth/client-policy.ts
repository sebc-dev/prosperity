/**
 * Politique de clients OAuth (CONN-03) : qui peut s'identifier auprès du serveur d'autorisation.
 * Fonctions pures, appelées par `features.clientIdMetadataDocument` (`allowFetch`, `allowClient`).
 * L'URL exacte du document de claude.ai n'est volontairement pas connue ici (Anthropic ne la
 * documente pas) : la restriction est faite par hôte.
 */

/** Hôtes dont le serveur accepte de récupérer un document de métadonnées de client (CIMD). */
export const CIMD_HOSTS: readonly string[] = ['claude.ai', 'claude.com'];

/** Seules redirect URIs d'un client hébergé par Claude (égalité exacte, aucun loopback). */
export const HOSTED_CALLBACKS: readonly string[] = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

/**
 * `allowFetch` : le `client_id` d'un CIMD est l'URL du document, que le serveur va télécharger. Il
 * n'est accepté que si c'est une URL `https:` sans port, sans identifiants, sans fragment, dont l'hôte
 * est exactement l'un de `hosts` (ni sous-domaine, ni suffixe, ni préfixe).
 */
export function isAllowedCimdClientId(clientId: string, hosts: readonly string[]): boolean {
  const url = URL.parse(clientId);
  return (
    url !== null &&
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.hash === '' &&
    hosts.includes(url.hostname)
  );
}

/**
 * `allowClient` : toutes les redirect URIs déclarées par le document doivent être, au caractère près,
 * l'un des callbacks hébergés (un slash final ou une query en trop suffit à refuser). Une liste vide
 * est refusée.
 */
export function hasOnlyHostedRedirects(
  redirectUris: readonly string[] | undefined,
  callbacks: readonly string[],
): boolean {
  return (
    redirectUris !== undefined &&
    redirectUris.length > 0 &&
    redirectUris.every((uri) => callbacks.includes(uri))
  );
}
