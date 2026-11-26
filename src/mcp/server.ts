import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import type { RequestHandler } from 'express';
import { registerTools } from './define-tool.ts';
import type { ToolDefinition, ToolServices } from './define-tool.ts';
import { getHouseholdContext } from './tools/get-household-context.ts';

const SERVER_INFO = { name: 'prosperity', version: '0.1.0' };

/** Outils exposés : toute nouvelle entrée change `tools/list`, donc le snapshot UI-09 (plan 02-07). */
const TOOLS: readonly ToolDefinition[] = [getHouseholdContext];

/** Un serveur frais par requête : le transport est sans état, rien n'est partagé entre appelants. */
export function buildMcpServer(services: ToolServices): McpServer {
  const server = new McpServer(SERVER_INFO);
  registerTools(server, TOOLS, services);
  return server;
}

/**
 * Handler Express du transport MCP, à monter derrière le gate (`req.auth` est posé par
 * `requireBearerAuth`). Ère 2025 sans état : ni `Mcp-Session-Id`, `GET`/`DELETE` répondent 405.
 */
export function createMcpRequestHandler(services: ToolServices): RequestHandler {
  const handle = toNodeHandler(
    createMcpHandler(() => buildMcpServer(services), { responseMode: 'json' }),
  );
  return (req, res) => handle(req, res, req.body);
}
