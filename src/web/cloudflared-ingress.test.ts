import { describe, expect, it } from 'vitest';
import { renderCloudflaredIngress } from './cloudflared-ingress.ts';
import { PUBLIC_ROUTES, isPublicRoute } from './public-routes.ts';
import type { PublicRoute } from './public-routes.ts';

const SERVICE = 'http://127.0.0.1:3000';
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

interface Rule {
  readonly path: string | undefined;
  readonly service: string;
}

/** Relit le YAML rendu (une règle par motif) comme le ferait `cloudflared` : de haut en bas. */
function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  let pending: string | undefined;
  for (const line of text.split('\n')) {
    const path = /^ {2}- path: (.+)$/.exec(line)?.[1];
    const service = /^ {4}service: (.+)$/.exec(line)?.[1];
    const fallback = /^ {2}- service: (.+)$/.exec(line)?.[1];
    if (path !== undefined) {
      pending = path;
    } else if (service !== undefined && pending !== undefined) {
      rules.push({ path: pending, service });
      pending = undefined;
    } else if (fallback !== undefined) {
      rules.push({ path: undefined, service: fallback });
    }
  }
  return rules;
}

/** Service atteint par un chemin : celui de la première règle dont le motif correspond. */
function serviceFor(rules: readonly Rule[], path: string): string | undefined {
  return rules.find((rule) => rule.path === undefined || new RegExp(rule.path).test(path))?.service;
}

const rendered = renderCloudflaredIngress(PUBLIC_ROUTES, { service: SERVICE });
const rules = parseRules(rendered);

// Corpus d'équivalence : chemins acceptés, refusés, variantes encodées, traversées, slash final,
// préfixes et suffixes.
const PROBES = [
  '/mcp',
  '/mcp/',
  '/mcp/x',
  '/x/mcp/y',
  '/MCP',
  '//mcp',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-protected-resource/other',
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
  '/.well-known/foo',
  '/.well-known/',
  '/authorize',
  '/authorize/Ab_c-123',
  '/authorize/',
  '/authorize/a/b',
  '/token',
  '/token/revocation',
  '/token/revocation/x',
  '/token/introspection',
  '/jwks',
  '/jwks/',
  '/jwks.json',
  '/interaction/Ab_c-123',
  '/interaction/Ab_c-123/passkey/options',
  '/interaction/Ab_c-123/passkey/verify',
  '/interaction/Ab_c-123/code/check',
  '/interaction/Ab_c-123/code/register',
  '/interaction/Ab_c-123/consent',
  '/interaction/Ab_c-123/abort',
  '/interaction/Ab_c-123/unknown',
  '/interaction/abc%2F..%2Fadmin',
  '/interaction/../admin',
  '/interaction/',
  '/interaction',
  '/assets/webauthn-browser.js',
  '/assets/interaction.js',
  '/assets/interaction.jsx',
  '/assets/other.js',
  '/assets/../package.json',
  '/assets/%2e%2e/package.json',
  '/',
  '/admin',
  '/admin/members',
  '/bootstrap',
  '/healthz',
  '/metrics',
  '/me',
  '/session/end',
  '/reg',
  '/register',
  '/api/mcp/auth_callback',
];

describe('renderCloudflaredIngress : forme du fichier généré', () => {
  it('commence par l en-tête « généré, ne pas éditer » puis credentials-file et ingress', () => {
    const lines = rendered.split('\n');
    expect(lines[0]).toBe('# généré par src/web/cloudflared-ingress.ts, ne pas éditer');
    expect(lines).toContain('credentials-file: /etc/cloudflared/credentials.json');
    expect(lines).toContain('ingress:');
  });

  it('chaque path est ancré, sans lookaround ni référence arrière (RE2)', () => {
    const anchored = rules.filter((rule) => rule.path !== undefined);
    expect(anchored.length).toBeGreaterThan(0);
    for (const { path = '' } of anchored) {
      expect(path.startsWith('^')).toBe(true);
      expect(path.endsWith('$')).toBe(true);
      expect(path).not.toMatch(/\(\?[=!<]/);
      expect(path).not.toMatch(/\\[1-9]/);
    }
  });

  it('la dernière ligne non vide est la règle http_status:404', () => {
    const lines = rendered.split('\n').filter((line) => line.trim() !== '');
    expect(lines.at(-1)).toBe('  - service: http_status:404');
    expect(rules.at(-1)).toEqual({ path: undefined, service: 'http_status:404' });
  });

  it('est déterministe et ne rend qu une règle par motif distinct, dans l ordre de PUBLIC_ROUTES', () => {
    expect(renderCloudflaredIngress(PUBLIC_ROUTES, { service: SERVICE })).toBe(rendered);
    const distinct = [...new Set(PUBLIC_ROUTES.map((route) => route.pattern))];
    expect(rules.map((rule) => rule.path)).toEqual([...distinct, undefined]);
    expect(rules.slice(0, -1).every((rule) => rule.service === SERVICE)).toBe(true);
  });

  it('prend le fichier d identifiants et le service demandés', () => {
    const text = renderCloudflaredIngress(PUBLIC_ROUTES, {
      service: 'http://127.0.0.1:4000',
      credentialsFile: '/run/secrets/tunnel.json',
    });
    expect(text).toContain('credentials-file: /run/secrets/tunnel.json');
    expect(text).toContain('    service: http://127.0.0.1:4000');
    expect(text).not.toContain(SERVICE);
  });

  it('fusionne deux routes de même motif en une seule règle', () => {
    const twice: PublicRoute[] = [
      { methods: ['GET'], pattern: '^/a$' },
      { methods: ['POST'], pattern: '^/a$' },
    ];
    const text = renderCloudflaredIngress(twice, { service: SERVICE });
    expect(parseRules(text).map((rule) => rule.path)).toEqual(['^/a$', undefined]);
  });

  it.each([
    ['sans ancre de début', '/mcp$'],
    ['sans ancre de fin', '^/mcp'],
    ['avec anticipation positive', '^/a(?=b)$'],
    ['avec anticipation négative', '^/a(?!b)$'],
    ['avec rétrospection', '^/(?<=a)b$'],
    ['avec référence arrière', '^/(a)\\1$'],
    ['avec un deux-points suivi d une espace (YAML)', '^/a: b$'],
    ['avec un retour à la ligne', '^/a\nb$'],
  ])('refuse un motif %s', (_label, pattern) => {
    expect(() =>
      renderCloudflaredIngress([{ methods: ['GET'], pattern }], { service: SERVICE }),
    ).toThrow('motif');
  });
});

describe('équivalence des deux couches : l ingress et le garde applicatif rendent le même verdict', () => {
  it('le corpus compte au moins 30 sondes', () => {
    expect(PROBES.length).toBeGreaterThanOrEqual(30);
  });

  it.each(PROBES)(
    '%j : même verdict (service atteint ssi le garde accepte une méthode)',
    (path) => {
      const reachesService = serviceFor(rules, path) === SERVICE;
      const guardAccepts = HTTP_METHODS.some((method) => isPublicRoute(method, path));
      expect(reachesService).toBe(guardAccepts);
    },
  );

  it('au moins une sonde est acceptée et au moins une refusée (le corpus discrimine)', () => {
    const verdicts = PROBES.map((path) => serviceFor(rules, path) === SERVICE);
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });
});
