import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { AppResourceDefinition } from '../define-tool.ts';
import { claudeUiDomain } from './ui-domain.ts';

/** URI de la ressource de l'app du spike, référencée par `_meta.ui.resourceUri` des outils. */
export const SPIKE_RESOURCE_URI = 'ui://prosperity/spike.html';

/** Bras du protocole du spike : `ui.domain` calculé depuis l'URL canonique, ou absent. */
export type SpikeMode = 'computed' | 'absent';

/**
 * Ressource de l'app du spike. `_meta.ui` porte `csp: {}` (aucune origine externe) et, dans le bras
 * `computed` seulement, le `domain` calculé ; dans le bras `absent`, la clé n'existe pas.
 */
export function createSpikeResource(options: {
  readonly mode: SpikeMode;
  readonly mcpUrl: string;
  readonly html: string;
}): AppResourceDefinition {
  const { mode, mcpUrl, html } = options;
  return {
    name: 'Essai MCP Apps',
    uri: SPIKE_RESOURCE_URI,
    config: { description: 'Page de vérification MCP Apps (spike, lecture seule).' },
    read: () => ({
      contents: [
        {
          uri: SPIKE_RESOURCE_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              csp: {},
              prefersBorder: true,
              ...(mode === 'computed' ? { domain: claudeUiDomain(mcpUrl) } : {}),
            },
          },
        },
      ],
    }),
  };
}
