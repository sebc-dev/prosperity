import { buildOAuthProtectedResourceMetadata } from '@modelcontextprotocol/server';
import type { OAuthProtectedResourceMetadata } from '@modelcontextprotocol/server';
import type { Config } from '../config/index.ts';
import { REQUIRED_SCOPES } from './auth.ts';

/**
 * Document PRM (RFC 9728) : `resource` = URL MCP canonique exacte, `authorization_servers[0]` =
 * issuer sans chemin (Claude n'utilise que la première entrée).
 */
export function protectedResourceMetadata(
  config: Pick<Config, 'issuer' | 'mcpUrl'>,
): OAuthProtectedResourceMetadata {
  return buildOAuthProtectedResourceMetadata({
    // Seul `issuer` est lu par le SDK ; les métadonnées complètes de l'AS sont servies par le
    // serveur d'autorisation (plan 02-10).
    oauthMetadata: {
      issuer: config.issuer,
      authorization_endpoint: `${config.issuer}/auth`,
      token_endpoint: `${config.issuer}/token`,
      response_types_supported: ['code'],
    },
    resourceServerUrl: new URL(config.mcpUrl),
    scopesSupported: REQUIRED_SCOPES,
    resourceName: 'Prosperity',
  });
}
