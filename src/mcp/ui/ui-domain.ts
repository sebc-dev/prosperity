import { createHash } from 'node:crypto';

/**
 * `ui.domain` que Claude attend pour une MCP App : 32 premiers hex du SHA-256 de l'URL exacte du
 * connecteur (schéma, chemin, absence de slash final comprise) + `.claudemcpcontent.com`. Une valeur
 * approchée empêche l'iframe de se créer : on la calcule depuis la configuration, ou on l'omet.
 */
export function claudeUiDomain(mcpUrl: string): string {
  const hash = createHash('sha256').update(mcpUrl).digest('hex').slice(0, 32);
  return `${hash}.claudemcpcontent.com`;
}
