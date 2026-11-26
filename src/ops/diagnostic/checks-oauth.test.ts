import { describe, expect, it } from 'vitest';
import {
  CLAUDE_CALLBACK,
  ORIGIN,
  authorize,
  healthyRoutes,
  reply,
  verdictOf,
  withRoutes,
} from '../../../test/support/diagnostic-fakes.ts';
import type { FakeRequest } from '../../../test/support/diagnostic-fakes.ts';
import { OAUTH_CHECKS } from './checks-oauth.ts';

const { C06, C07, C08 } = OAUTH_CHECKS;

const COOKIE = '_interaction=xyz; path=/interaction/abc123; httponly';
const redirectToPage = () =>
  reply(303, { headers: { location: '/interaction/abc123' }, cookies: [COOKIE] });
const PAGE_HEADERS = {
  'content-security-policy': "default-src 'none'",
  'cache-control': 'no-store, no-transform',
};

describe('C06 : DCR fermé', () => {
  it('passe quand /reg et /register répondent 404', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(C06, { log });
    expect(verdict.status).toBe('pass');
    expect(log.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([
      'POST /reg',
      'POST /register',
    ]);
  });

  it.each(['/reg', '/register'])('échoue quand POST %s est ouvert', async (path) => {
    const verdict = await verdictOf(
      C06,
      withRoutes({ [`POST ${path}`]: () => reply(201, { body: {} }) }),
    );
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(`POST ${path} répond 201`);
  });

  it('échoue sur un 404 qui porte un en-tête Location', async () => {
    const verdict = await verdictOf(
      C06,
      withRoutes({
        'POST /reg': () => reply(404, { headers: { location: 'https://autre.example/reg' } }),
      }),
    );
    expect(verdict.status).toBe('fail');
  });

  it('échoue sur une redirection', async () => {
    const verdict = await verdictOf(C06, withRoutes({ 'POST /register': () => reply(307) }));
    expect(verdict.status).toBe('fail');
  });
});

describe('C07 : clients étrangers refusés', () => {
  it('passe quand les trois cas reçoivent 400, avec PKCE S256 et la ressource MCP', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(C07, { log });
    expect(verdict.status).toBe('pass');
    expect(log.map((request) => request.url.searchParams.get('client_id'))).toEqual([
      'https://evil.example/cimd',
      'client-inconnu',
      'claude-web',
    ]);
    expect(log.map((request) => request.url.searchParams.get('redirect_uri'))).toEqual([
      CLAUDE_CALLBACK,
      CLAUDE_CALLBACK,
      'https://evil.example/cb',
    ]);
    for (const { url } of log) {
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('code_challenge')).toHaveLength(43);
      expect(url.searchParams.get('resource')).toBe(`${ORIGIN}/mcp`);
      expect(url.searchParams.get('response_type')).toBe('code');
    }
  });
});

describe('C07 : clients étrangers acceptés à tort', () => {
  const acceptedWhen = (clientId: string, response: () => Response) => ({
    'GET /authorize': (request: FakeRequest) =>
      request.url.searchParams.get('client_id') === clientId ? response() : authorize(request),
  });

  it.each([
    ['le client d un hôte étranger', 'https://evil.example/cimd'],
    ['le client inconnu', 'client-inconnu'],
  ])('échoue quand %s est redirigé vers le client', async (name, clientId) => {
    const verdict = await verdictOf(
      C07,
      withRoutes(
        acceptedWhen(clientId, () => reply(303, { headers: { location: CLAUDE_CALLBACK } })),
      ),
    );
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(name === 'le client inconnu' ? 'inconnu' : 'hôte étranger');
  });

  it('échoue quand la redirect_uri étrangère est acceptée (200)', async () => {
    const verdict = await verdictOf(
      C07,
      withRoutes({
        'GET /authorize': (request) =>
          request.url.searchParams.get('redirect_uri') === 'https://evil.example/cb'
            ? reply(200, { body: 'ok' })
            : authorize(request),
      }),
    );
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('redirect_uri étrangère');
  });

  it('échoue sur une erreur 400 qui porte un Location', async () => {
    const verdict = await verdictOf(
      C07,
      withRoutes({
        'GET /authorize': () => reply(400, { headers: { location: CLAUDE_CALLBACK } }),
      }),
    );
    expect(verdict.status).toBe('fail');
  });

  it.each([302, 401, 500])('échoue sur un statut %i au lieu de 400', async (status) => {
    const verdict = await verdictOf(C07, withRoutes({ 'GET /authorize': () => reply(status) }));
    expect(verdict.status).toBe('fail');
  });
});

describe('C08 : client valide jusqu à la page d interaction', () => {
  it('passe en 303 puis page conforme, en rejouant les cookies reçus', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(C08, { log });
    expect(verdict.status).toBe('pass');
    expect(log.map((request) => request.url.pathname)).toEqual([
      '/authorize',
      '/interaction/abc123',
    ]);
    expect(log[0]?.url.searchParams.get('client_id')).toBe('claude-web');
    expect(log[0]?.url.searchParams.get('redirect_uri')).toBe(CLAUDE_CALLBACK);
    expect(log[1]?.headers.get('cookie')).toBe('_interaction=xyz');
  });

  it('essaie le client CIMD demandé par --cimd-client-id', async () => {
    const seen: (string | null)[] = [];
    const verdict = await verdictOf(C08, {
      options: { local: false, cimdClientId: 'https://claude.ai/cimd-de-test' },
      routes: {
        ...healthyRoutes(),
        'GET /authorize': (request) => {
          seen.push(request.url.searchParams.get('client_id'));
          return redirectToPage();
        },
      },
    });
    expect(verdict.status).toBe('pass');
    expect(seen).toEqual(['https://claude.ai/cimd-de-test']);
  });
});

describe('C08 : redirections refusées', () => {
  it.each([
    ['un 400', () => reply(400), '400'],
    ['un 302', () => reply(302, { headers: { location: '/interaction/abc123' } }), '302'],
    ['sans Location', () => reply(303), '303'],
    [
      'une redirection vers claude.ai',
      () => reply(303, { headers: { location: CLAUDE_CALLBACK } }),
      '303',
    ],
    [
      'une redirection vers un autre chemin',
      () => reply(303, { headers: { location: '/login' } }),
      '/login',
    ],
    [
      'une redirection vers un sous-chemin d interaction',
      () => reply(303, { headers: { location: '/interaction/abc/def' } }),
      '/interaction/abc/def',
    ],
  ])('échoue sur %s à /authorize', async (_name, response, fragment) => {
    const verdict = await verdictOf(C08, withRoutes({ 'GET /authorize': response }));
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(fragment);
  });

  it('échoue quand les cookies ne sont pas rejoués (la page refuse la session)', async () => {
    const verdict = await verdictOf(
      C08,
      withRoutes({
        'GET /authorize': () => reply(303, { headers: { location: '/interaction/abc123' } }),
      }),
    );
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('statut 400');
  });
});

describe('C08 : pages d interaction refusées', () => {
  it.each([
    ['un statut 500', () => reply(500, { headers: PAGE_HEADERS, body: 'x' }), '500'],
    [
      'sans CSP',
      () => reply(200, { headers: { 'cache-control': 'no-store' }, body: 'x' }),
      'Content-Security-Policy',
    ],
    [
      'sans Cache-Control',
      () => reply(200, { headers: { 'content-security-policy': "default-src 'none'" }, body: 'x' }),
      'Cache-Control',
    ],
    [
      'un Cache-Control public',
      () =>
        reply(200, {
          headers: { ...PAGE_HEADERS, 'cache-control': 'public, max-age=60' },
          body: 'x',
        }),
      'Cache-Control',
    ],
    [
      'un script cdn-cgi injecté',
      () =>
        reply(200, {
          headers: PAGE_HEADERS,
          body: '<script src="/cdn-cgi/challenge-platform/x.js"></script>',
        }),
      'cdn-cgi',
    ],
  ])('échoue sur une page avec %s', async (_name, page, fragment) => {
    const verdict = await verdictOf(
      C08,
      withRoutes({ 'GET /authorize': redirectToPage, 'GET /interaction/abc123': page }),
    );
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(fragment);
  });

  it('ne rejoue que le nom et la valeur des cookies, jamais leurs attributs', async () => {
    const log: FakeRequest[] = [];
    await verdictOf(C08, { log });
    expect(log[1]?.headers.get('cookie')).not.toContain('httponly');
  });
});
