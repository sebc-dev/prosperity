import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import type { RequestHandler } from 'express';
import { registerAppResources, registerTools } from './define-tool.ts';
import type { ToolDefinition, ToolServices } from './define-tool.ts';
import { getHouseholdContext } from './tools/get-household-context.ts';
import { SPIKE_TOOLS } from './tools/spike-tools.ts';
import { createSpikeResource } from './ui/spike-resource.ts';
import type { SpikeMode } from './ui/spike-resource.ts';

const SERVER_INFO = { name: 'prosperity', version: '0.1.0' };
const UI_EXTENSION = 'io.modelcontextprotocol/ui';
const UI_MIME_TYPE = 'text/html;profile=mcp-app';

/** Outils exposés : toute nouvelle entrée change `tools/list`, donc le snapshot UI-09 (plan 02-07). */
const TOOLS: readonly ToolDefinition[] = [getHouseholdContext];

/**
 * Spike MCP Apps (critère 5), actif seulement si `PROSPERITY_MCP_APPS_SPIKE` n'est pas `off` : mode
 * du bras `ui.domain`, URL MCP canonique (source du domaine) et HTML de l'app, lu au démarrage.
 */
export interface McpAppsSpike {
  readonly mode: SpikeMode;
  readonly mcpUrl: string;
  readonly html: string;
}

/**
 * Un serveur frais par requête : le transport est sans état, rien n'est partagé entre appelants.
 * Sans `spike` (défaut), ni outil, ni ressource, ni extension d'app : `tools/list` reste le contrat.
 */
export function buildMcpServer(services: ToolServices, spike?: McpAppsSpike): McpServer {
  if (spike === undefined) {
    const server = new McpServer(SERVER_INFO);
    registerTools(server, TOOLS, services);
    return server;
  }
  const server = new McpServer(SERVER_INFO, {
    capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME_TYPE] } } },
  });
  registerTools(server, [...TOOLS, ...SPIKE_TOOLS], services);
  registerAppResources(server, [createSpikeResource(spike)]);
  return server;
}

/**
 * Handler Express du transport MCP, à monter derrière le gate (`req.auth` est posé par
 * `requireBearerAuth`). Ère 2025 sans état : ni `Mcp-Session-Id`, `GET`/`DELETE` répondent 405.
 */
export function createMcpRequestHandler(
  services: ToolServices,
  spike?: McpAppsSpike,
): RequestHandler {
  const handle = toNodeHandler(
    createMcpHandler(() => buildMcpServer(services, spike), { responseMode: 'json' }),
  );
  return (req, res) => handle(req, res, req.body);
}
