import { z } from 'zod';
import {
  DEFAULT_TIMEOUT_MS,
  fail,
  judge,
  mcpUrlOf,
  parseJson,
  pass,
  probe,
  warn,
} from './check-kit.ts';
import type { CheckSpec, Context, Outcome, Probe } from './check-kit.ts';

const PRM_MCP_PATH = '/.well-known/oauth-protected-resource/mcp';
const PRM_PATHS = [PRM_MCP_PATH, '/.well-known/oauth-protected-resource'];
const AS_OAUTH_PATH = '/.well-known/oauth-authorization-server';
const AS_PATHS = [AS_OAUTH_PATH, '/.well-known/openid-configuration'];
/** Routes qui ne doivent jamais traverser le tunnel (D-03). */
const CLOSED_PATHS = [
  '/',
  '/admin',
  '/bootstrap',
  '/setup',
  '/metrics',
  '/healthz',
  '/docs',
  '/openapi.json',
  '/me',
  '/session/end',
  '/token/introspection',
];
/** Méthodes d'authentification d'un client qui détient un secret : aucune ne doit être annoncée. */
const SECRET_AUTH_METHODS = [
  'client_secret_basic',
  'client_secret_post',
  'client_secret_jwt',
  'private_key_jwt',
  'tls_client_auth',
  'self_signed_tls_client_auth',
];
const SLOW_MS = 3000;

const ProtectedResource = z.looseObject({
  resource: z.string(),
  authorization_servers: z.array(z.string()),
});
const AuthorizationServer = z.looseObject({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
  client_id_metadata_document_supported: z.boolean(),
  authorization_response_iss_parameter_supported: z.boolean(),
});

const get = (ctx: Context, path: string): Promise<Probe> => probe(ctx, path);

/** Applique `inspect` à chaque chemin et préfixe chaque problème relevé par le chemin concerné. */
async function inspectPaths(
  ctx: Context,
  paths: readonly string[],
  inspect: (found: Probe) => readonly string[],
): Promise<string[]> {
  const problems: string[] = [];
  for (const path of paths) {
    const found = await get(ctx, path);
    problems.push(...inspect(found).map((problem) => `${path} : ${problem}`));
  }
  return problems;
}

/** C02 : le premier contact sans jeton reçoit le défi qui déclenche l'OAuth chez Claude. */
function challengeProblems(found: Probe, prm: string): string[] {
  const challenge = found.headers.get('www-authenticate') ?? '';
  const checks: [boolean, string][] = [
    [found.status !== 401, `statut ${String(found.status)} au lieu de 401`],
    [!challenge.startsWith('Bearer'), 'WWW-Authenticate absent ou sans schéma Bearer'],
    [!challenge.includes(`resource_metadata="${prm}"`), 'resource_metadata absent ou inexact'],
    [!challenge.includes('scope="'), 'scope absent du défi'],
    [found.headers.has('mcp-session-id'), 'en-tête Mcp-Session-Id présent'],
    [found.headers.has('location'), 'en-tête Location présent'],
  ];
  return checks.filter(([broken]) => broken).map(([, message]) => message);
}

async function checkChallenge(ctx: Context): Promise<Outcome> {
  const found = await probe(ctx, '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  const prm = new URL(PRM_MCP_PATH, ctx.base).href;
  return judge(
    challengeProblems(found, prm),
    '401 avec défi Bearer complet, sans session ni redirection',
  );
}

/** Problèmes de statut communs aux documents `.well-known` : 200 et JSON attendus. */
function wellKnownProblems<T>(found: Probe, schema: z.ZodType<T>): { problems: string[]; doc?: T } {
  if (found.status !== 200) {
    return { problems: [`statut ${String(found.status)} au lieu de 200`] };
  }
  const doc = parseJson(found, schema);
  return doc === undefined
    ? { problems: ['corps JSON illisible ou incomplet'] }
    : { problems: [], doc };
}

function resourceProblems(found: Probe, base: URL, mcpUrl: string): string[] {
  const { problems, doc } = wellKnownProblems(found, ProtectedResource);
  if (doc === undefined) {
    return problems;
  }
  if (doc.resource !== mcpUrl) {
    problems.push(`resource ${doc.resource} au lieu de ${mcpUrl}`);
  }
  if (doc.authorization_servers[0] !== base.origin) {
    problems.push(`première entrée de authorization_servers ≠ ${base.origin}`);
  }
  return problems;
}

async function checkResourceMetadata(ctx: Context): Promise<Outcome> {
  const problems = await inspectPaths(ctx, PRM_PATHS, (found) =>
    resourceProblems(found, ctx.base, mcpUrlOf(ctx)),
  );
  return judge(problems, 'ressource et serveur d autorisation exacts aux deux chemins');
}

function metadataRules(doc: z.infer<typeof AuthorizationServer>, base: URL): [boolean, string][] {
  const methods = doc.token_endpoint_auth_methods_supported;
  const onOrigin = [doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri].every(
    (endpoint) => endpoint.startsWith(`${base.origin}/`),
  );
  return [
    [doc.issuer !== base.origin, `issuer ${doc.issuer} au lieu de ${base.origin}`],
    [
      doc.code_challenge_methods_supported.join() !== 'S256',
      'code_challenge_methods_supported ≠ [S256]',
    ],
    [!methods.includes('none'), 'méthode d authentification none non annoncée'],
    [methods.some((method) => SECRET_AUTH_METHODS.includes(method)), 'méthode à secret annoncée'],
    [!doc.client_id_metadata_document_supported, 'CIMD non annoncé'],
    [!doc.authorization_response_iss_parameter_supported, 'paramètre iss (RFC 9207) non annoncé'],
    ['registration_endpoint' in doc, 'registration_endpoint annoncé (DCR doit rester fermé)'],
    [!onOrigin, `endpoint hors de ${base.origin}/`],
  ];
}

function authorizationServerProblems(found: Probe, base: URL): string[] {
  const { problems, doc } = wellKnownProblems(found, AuthorizationServer);
  if (doc === undefined) {
    return problems;
  }
  return metadataRules(doc, base)
    .filter(([broken]) => broken)
    .map(([, message]) => message);
}

async function checkAuthorizationServer(ctx: Context): Promise<Outcome> {
  const problems = await inspectPaths(ctx, AS_PATHS, (found) =>
    authorizationServerProblems(found, ctx.base),
  );
  return judge(problems, 'métadonnées conformes aux deux chemins, sans registration_endpoint');
}

/** C05 : les quatre premiers échanges d'une connexion répondent assez vite pour claude.ai. */
async function timed(
  ctx: Context,
  send: () => Promise<Probe>,
): Promise<{ found: Probe; ms: number }> {
  const startedAt = ctx.deps.clock.now().epochMilliseconds;
  const found = await send();
  return { found, ms: ctx.deps.clock.now().epochMilliseconds - startedAt };
}

async function checkLatency(ctx: Context): Promise<Outcome> {
  const limit = ctx.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const exchanges: [string, () => Promise<Probe>][] = [
    [
      '401 de /mcp',
      () =>
        probe(ctx, '/mcp', {
          method: 'POST',
          body: '{}',
          headers: { 'content-type': 'application/json' },
        }),
    ],
    ['PRM', () => get(ctx, PRM_MCP_PATH)],
    ['AS', () => get(ctx, AS_OAUTH_PATH)],
    [
      'POST /token invalide',
      () =>
        probe(ctx, '/token', {
          method: 'POST',
          body: 'grant_type=invalide',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }),
    ],
  ];
  const slow: string[] = [];
  const broken: string[] = [];
  for (const [name, send] of exchanges) {
    const { found, ms } = await timed(ctx, send);
    if (ms >= limit || found.status >= 500) {
      broken.push(`${name} : ${String(ms)} ms, statut ${String(found.status)}`);
    } else if (ms > SLOW_MS) {
      slow.push(`${name} : ${String(ms)} ms`);
    }
  }
  if (broken.length > 0) {
    return fail(broken.join(' ; '));
  }
  return slow.length > 0
    ? warn(`lent (> ${String(SLOW_MS)} ms) : ${slow.join(' ; ')}`)
    : pass('toutes les réponses sous 3 s');
}

/** C09 : aucune route hors allowlist ne traverse le tunnel. */
async function checkClosedRoutes(ctx: Context): Promise<Outcome> {
  const problems: string[] = [];
  for (const path of CLOSED_PATHS) {
    const found = await get(ctx, path);
    if (found.status !== 404) {
      problems.push(`${path} répond ${String(found.status)} au lieu de 404`);
    }
  }
  return judge(problems, `${String(CLOSED_PATHS.length)} routes fermées répondent 404`);
}

export const METADATA_CHECKS: Record<'C02' | 'C03' | 'C04' | 'C05' | 'C09', CheckSpec> = {
  C02: { id: 'C02', title: 'POST /mcp sans jeton : 401 et défi Bearer', run: checkChallenge },
  C03: {
    id: 'C03',
    title: 'PRM : ressource et serveur d autorisation',
    run: checkResourceMetadata,
  },
  C04: { id: 'C04', title: 'Métadonnées du serveur d autorisation', run: checkAuthorizationServer },
  C05: { id: 'C05', title: 'Latence des endpoints (< 10 s)', run: checkLatency },
  C09: { id: 'C09', title: 'Routes fermées : 404', run: checkClosedRoutes },
};
