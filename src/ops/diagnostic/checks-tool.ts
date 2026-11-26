import { z } from 'zod';
import { judge, probe, skip } from './check-kit.ts';
import type { CheckSpec, Context, Outcome, Probe } from './check-kit.ts';

const PROTOCOL_VERSION = '2025-06-18';
const TOOL = 'get_household_context';

const Initialized = z.looseObject({ result: z.looseObject({ protocolVersion: z.string() }) });
const ToolResult = z.looseObject({
  result: z.looseObject({
    isError: z.boolean().optional(),
    structuredContent: z.looseObject({
      member: z.looseObject({ id: z.string(), display_name: z.string() }),
    }),
  }),
});
const Claims = z.looseObject({ sub: z.string() });

function safeJson(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

/** Dernier événement `data:` d'un flux SSE (la réponse JSON-RPC d'un appel POST). */
function lastSseData(text: string): string {
  const events = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim());
  return events.at(-1) ?? '';
}

/** Charge JSON-RPC d'une réponse MCP, qu'elle soit servie en JSON ou en flux SSE. */
function rpcPayload(found: Probe): unknown {
  const streamed = (found.headers.get('content-type') ?? '').includes('text/event-stream');
  return safeJson(streamed ? lastSseData(found.text) : found.text);
}

/** `sub` du jeton si c'est un JWT lisible (sans le vérifier : le serveur s'en charge), sinon `undefined`. */
function subjectOf(token: string): string | undefined {
  const payload = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
  const claims = Claims.safeParse(safeJson(payload));
  return claims.success ? claims.data.sub : undefined;
}

/** Appel JSON-RPC vers `/mcp` : le seul endroit de l'outil qui envoie le jeton. */
function rpc(ctx: Context, token: string, body: unknown): Promise<Probe> {
  return probe(ctx, '/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL_VERSION,
    },
    body: JSON.stringify(body),
  });
}

function initializeProblems(found: Probe): string[] {
  const ok = found.status === 200 && Initialized.safeParse(rpcPayload(found)).success;
  return ok ? [] : [`initialize : statut ${String(found.status)} ou réponse illisible`];
}

function callProblems(found: Probe, token: string): string[] {
  const result = ToolResult.safeParse(rpcPayload(found));
  if (found.status !== 200 || !result.success) {
    return [`${TOOL} : statut ${String(found.status)} ou réponse illisible`];
  }
  const { isError, structuredContent } = result.data.result;
  const subject = subjectOf(token);
  const checks: [boolean, string][] = [
    [isError === true, `${TOOL} a répondu isError`],
    [
      subject !== undefined && structuredContent.member.id !== subject,
      'le membre renvoyé n est pas celui du jeton',
    ],
  ];
  return checks.filter(([broken]) => broken).map(([, message]) => message);
}

/** C12 : avec un jeton, l'initialisation puis l'appel de l'outil d'identité réussissent, sans session. */
async function checkToolCall(ctx: Context): Promise<Outcome> {
  const { token } = ctx.options;
  if (token === undefined) {
    return skip('aucun jeton fourni (--token-file)');
  }
  const init = await rpc(ctx, token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'prosperity-diagnostic', version: '1.0.0' },
    },
  });
  const call = await rpc(ctx, token, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: TOOL, arguments: {} },
  });
  const session = init.headers.has('mcp-session-id') || call.headers.has('mcp-session-id');
  const problems = [
    ...initializeProblems(init),
    ...callProblems(call, token),
    ...(session ? ['en-tête Mcp-Session-Id présent'] : []),
  ];
  return judge(problems, `${TOOL} répond pour le membre du jeton`);
}

export const TOOL_CHECK: CheckSpec = {
  id: 'C12',
  title: 'Appel d outil authentifié (optionnel)',
  run: checkToolCall,
};
