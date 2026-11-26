import { createHash, randomBytes } from 'node:crypto';
import { fail, judge, mcpUrlOf, probe } from './check-kit.ts';
import type { CheckSpec, Context, Outcome, Probe } from './check-kit.ts';

const STATIC_CLIENT = 'claude-web';
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const SCOPE = 'household:read household:write';
const INTERACTION_PATH = /^\/interaction\/[A-Za-z0-9_-]+$/;

interface AuthorizeParams {
  readonly clientId: string;
  readonly redirectUri: string;
}

/** Chemin de `/authorize` tel que claude.ai l'émet : PKCE S256 (aléa neuf), `resource` = URL MCP. */
function authorizePath(ctx: Context, { clientId, redirectUri }: AuthorizeParams): string {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPE,
    state: randomBytes(16).toString('base64url'),
    resource: mcpUrlOf(ctx),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return `/authorize?${query.toString()}`;
}

/** C06 : aucune route d'enregistrement dynamique de client (DCR) n'existe. */
async function checkRegistrationClosed(ctx: Context): Promise<Outcome> {
  const problems: string[] = [];
  for (const path of ['/reg', '/register']) {
    const found = await probe(ctx, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [CLAUDE_CALLBACK] }),
    });
    if (found.status !== 404 || found.headers.has('location')) {
      problems.push(`POST ${path} répond ${String(found.status)} au lieu de 404`);
    }
  }
  return judge(problems, 'POST /reg et POST /register répondent 404');
}

/** C07 : un client étranger ou inconnu reçoit une erreur 400 rendue par le serveur, jamais une redirection. */
async function checkForeignClients(ctx: Context): Promise<Outcome> {
  const cases: [string, AuthorizeParams][] = [
    [
      'client_id sur un hôte étranger',
      { clientId: 'https://evil.example/cimd', redirectUri: CLAUDE_CALLBACK },
    ],
    ['client_id inconnu', { clientId: 'client-inconnu', redirectUri: CLAUDE_CALLBACK }],
    ['redirect_uri étrangère', { clientId: STATIC_CLIENT, redirectUri: 'https://evil.example/cb' }],
  ];
  const problems: string[] = [];
  for (const [name, params] of cases) {
    const found = await probe(ctx, authorizePath(ctx, params));
    if (found.status !== 400 || found.headers.has('location')) {
      problems.push(`${name} : statut ${String(found.status)} au lieu de 400 sans Location`);
    }
  }
  return judge(problems, 'les trois clients refusés reçoivent 400 sans Location');
}

/** `Cookie` à rejouer d'après les `Set-Cookie` reçus (nom=valeur seulement : un pot à cookies minimal). */
function cookieHeader(found: Probe): string {
  return found.setCookies.map((cookie) => cookie.split(';')[0] ?? '').join('; ');
}

function pageProblems(page: Probe): string[] {
  const checks: [boolean, string][] = [
    [page.status !== 200, `page d interaction : statut ${String(page.status)} au lieu de 200`],
    [!page.headers.has('content-security-policy'), 'page sans Content-Security-Policy'],
    [
      !(page.headers.get('cache-control') ?? '').includes('no-store'),
      'page sans Cache-Control: no-store',
    ],
    [page.text.includes('cdn-cgi'), 'script cdn-cgi injecté dans la page'],
  ];
  return checks.filter(([broken]) => broken).map(([, message]) => message);
}

/** C08 : un client valide arrive à la page d'interaction du même hôte (jointe avec ses cookies). */
async function checkValidClient(ctx: Context): Promise<Outcome> {
  const clientId = ctx.options.cimdClientId ?? STATIC_CLIENT;
  const start = await probe(ctx, authorizePath(ctx, { clientId, redirectUri: CLAUDE_CALLBACK }));
  const location = start.headers.get('location');
  const target = location === null ? null : URL.parse(location, ctx.base);
  if (start.status !== 303 || target?.origin !== ctx.base.origin) {
    return fail(
      `/authorize répond ${String(start.status)} au lieu d un 303 vers ${ctx.base.origin}`,
    );
  }
  if (!INTERACTION_PATH.test(target.pathname)) {
    return fail(`redirection vers ${target.pathname} au lieu de /interaction/<uid>`);
  }
  const cookie = cookieHeader(start);
  const page = await probe(ctx, `${target.pathname}${target.search}`, {
    headers: cookie === '' ? {} : { cookie },
  });
  return judge(pageProblems(page), `client ${clientId} : 303 puis page d interaction conforme`);
}

export const OAUTH_CHECKS: Record<'C06' | 'C07' | 'C08', CheckSpec> = {
  C06: { id: 'C06', title: 'DCR fermé : /reg et /register en 404', run: checkRegistrationClosed },
  C07: { id: 'C07', title: 'Clients étrangers refusés en 400', run: checkForeignClients },
  C08: {
    id: 'C08',
    title: 'Client valide : page d interaction du même hôte',
    run: checkValidClient,
  },
};
