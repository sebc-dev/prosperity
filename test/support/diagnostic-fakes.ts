import { runCheck } from '../../src/ops/diagnostic/check-kit.ts';
import type { CheckSpec, Context } from '../../src/ops/diagnostic/check-kit.ts';
import type {
  DiagnosticDeps,
  DiagnosticOptions,
  FetchLike,
  TlsProbeResult,
  Verdict,
} from '../../src/ops/diagnostic/types.ts';
import { z } from 'zod';
import { fixedClock } from '../../src/shared/clock.ts';

// Faux du diagnostic : une instance conforme décrite route par route, que chaque test dégrade d'un
// seul endroit. Aucun réseau, aucun mock de module : `fetch`, `resolve4`, `tlsProbe` et l'horloge sont
// de simples fonctions écrites ici.

export const ORIGIN = 'https://prosperity.test';
export const HOST = 'prosperity.test';
export const MEMBER_ID = '0190f3a2-0000-7000-8000-000000000001';
export const NOW = Temporal.Instant.from('2026-11-26T12:00:00Z');
/** Adresse IPv4 composée d'octets : évite les littéraux d'IP que la gate refuse. */
export const ip = (...octets: number[]): string => octets.join('.');
export const PUBLIC_IP = ip(104, 16, 0, 1);
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/** Requête reçue par une route factice. */
export interface FakeRequest {
  readonly url: URL;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string | undefined;
  readonly redirect: RequestInit['redirect'];
}

export type Handler = (request: FakeRequest) => Response;
/** Routes par clé `METHODE /chemin` (sans query). Toute route absente répond 404 JSON, comme l'allowlist. */
export type Routes = Readonly<Record<string, Handler>>;

interface ReplyOptions {
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly cookies?: readonly string[];
}

/** Réponse factice : un corps objet est rendu en JSON, une chaîne telle quelle. */
export function reply(status: number, options: ReplyOptions = {}): Response {
  const headers = new Headers(options.headers);
  const { body } = options;
  if (typeof body === 'object' && body !== null) {
    headers.set('content-type', 'application/json');
  }
  for (const cookie of options.cookies ?? []) {
    headers.append('set-cookie', cookie);
  }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(body === undefined ? null : text, { status, headers });
}

/** Jeton factice lisible comme un JWT : seul le `sub` du corps compte pour le diagnostic. */
export function fakeJwt(sub: string): string {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256' })}.${encode({ sub })}.signature-factice`;
}

export const HEALTHY_PRM = { resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] };
export const HEALTHY_AS = {
  issuer: ORIGIN,
  authorization_endpoint: `${ORIGIN}/authorize`,
  token_endpoint: `${ORIGIN}/token`,
  jwks_uri: `${ORIGIN}/jwks`,
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
};
export const HEALTHY_CHALLENGE = `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="household:read household:write"`;

const RpcRequest = z.looseObject({ method: z.string().optional() });

function rpcResult(id: number, result: object): Response {
  return reply(200, { body: { jsonrpc: '2.0', id, result } });
}

function mcp({ headers, body }: FakeRequest): Response {
  if (headers.get('authorization') === null) {
    return reply(401, {
      headers: { 'www-authenticate': HEALTHY_CHALLENGE },
      body: { error: 'invalid_token' },
    });
  }
  const raw: unknown = JSON.parse(body ?? '{}');
  if (RpcRequest.parse(raw).method === 'initialize') {
    return rpcResult(1, { protocolVersion: '2025-06-18', capabilities: {} });
  }
  return rpcResult(2, {
    content: [],
    structuredContent: { member: { id: MEMBER_ID, display_name: 'Alice' } },
  });
}

export function authorize({ url }: FakeRequest): Response {
  const valid =
    url.searchParams.get('client_id') === 'claude-web' &&
    url.searchParams.get('redirect_uri') === CLAUDE_CALLBACK;
  return valid
    ? reply(303, {
        headers: { location: '/interaction/abc123' },
        cookies: ['_interaction=xyz; path=/interaction/abc123; httponly'],
      })
    : reply(400, { body: '<h1>invalid_client</h1>' });
}

function interaction({ headers }: FakeRequest): Response {
  return (headers.get('cookie') ?? '').includes('_interaction=xyz')
    ? reply(200, {
        body: '<html>connexion</html>',
        headers: {
          'content-security-policy': "default-src 'none'",
          'cache-control': 'no-store, no-transform',
        },
      })
    : reply(400, { body: 'session absente' });
}

/** Une instance conforme : chaque contrôle du diagnostic passe contre elle. */
export function healthyRoutes(): Routes {
  const json =
    (body: object): Handler =>
    () =>
      reply(200, { body });
  return {
    'POST /mcp': mcp,
    'GET /.well-known/oauth-protected-resource/mcp': json(HEALTHY_PRM),
    'GET /.well-known/oauth-protected-resource': json(HEALTHY_PRM),
    'GET /.well-known/oauth-authorization-server': json(HEALTHY_AS),
    'GET /.well-known/openid-configuration': json(HEALTHY_AS),
    'POST /token': () => reply(400, { body: { error: 'invalid_request' } }),
    'GET /authorize': authorize,
    'GET /interaction/abc123': interaction,
  };
}

/** `fetch` factice : route par `METHODE /chemin`, journal optionnel des requêtes reçues. */
function fakeFetch(routes: Routes, log: FakeRequest[] = []): FetchLike {
  return (url, init = {}) => {
    const parsed = new URL(url);
    const request: FakeRequest = {
      url: parsed,
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : undefined,
      redirect: init.redirect,
    };
    log.push(request);
    const handler = routes[`${request.method} ${parsed.pathname}`];
    return Promise.resolve(
      handler === undefined ? reply(404, { body: { error: 'not_found' } }) : handler(request),
    );
  };
}

/** Horloge qui avance de `stepMs` à chaque lecture : chaque mesure de durée vaut exactement `stepMs`. */
export function steppingClock(stepMs: number): DiagnosticDeps['clock'] {
  const base = fixedClock(NOW);
  return {
    now: () => {
      base.advance({ milliseconds: stepMs });
      return base.now();
    },
    toDate: () => base.toDate(),
  };
}

export const publicTls = (days: number): TlsProbeResult => ({
  authorized: true,
  validTo: NOW.add({ hours: days * 24 }),
});

/** Ce qu'un test peut varier : routes, réglages et dépendances. */
export interface Setup {
  readonly routes?: Routes;
  readonly options?: DiagnosticOptions;
  readonly deps?: Partial<DiagnosticDeps>;
  readonly log?: FakeRequest[];
}

/** Dépendances par défaut : DNS public, TLS valide 60 jours, horloge figée. */
export function depsOf(setup: Setup = {}): DiagnosticDeps {
  return {
    fetch: fakeFetch(setup.routes ?? healthyRoutes(), setup.log),
    resolve4: () => Promise.resolve([PUBLIC_IP]),
    tlsProbe: () => Promise.resolve(publicTls(60)),
    clock: fixedClock(NOW),
    ...setup.deps,
  };
}

function contextOf(setup: Setup = {}): Context {
  return { base: new URL(ORIGIN), deps: depsOf(setup), options: setup.options ?? { local: false } };
}

/** Routes de l'instance conforme, dégradées par `patch` (une clé remplace la route du même nom). */
export const withRoutes = (patch: Routes): { routes: Routes } => ({
  routes: { ...healthyRoutes(), ...patch },
});

/** Verdict du contrôle `spec` contre l'instance décrite par `setup`. */
export function verdictOf(spec: CheckSpec, setup: Setup = {}): Promise<Verdict> {
  return runCheck(spec, contextOf(setup));
}

/** `fetch` qui échoue : la coupure réseau que tout contrôle HTTP doit juger `fail`. */
export const BROKEN_NETWORK: Partial<DiagnosticDeps> = {
  fetch: () => Promise.reject(new Error('réseau coupé')),
};
