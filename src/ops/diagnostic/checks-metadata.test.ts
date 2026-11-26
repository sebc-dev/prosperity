import { describe, expect, it } from 'vitest';
import {
  HEALTHY_AS,
  HEALTHY_CHALLENGE,
  HEALTHY_PRM,
  ORIGIN,
  reply,
  steppingClock,
  verdictOf,
  withRoutes,
} from '../../../test/support/diagnostic-fakes.ts';
import type { FakeRequest } from '../../../test/support/diagnostic-fakes.ts';
import { METADATA_CHECKS } from './checks-metadata.ts';

const { C02, C03, C04, C05, C09 } = METADATA_CHECKS;

const MCP = 'POST /mcp';
const PRM = 'GET /.well-known/oauth-protected-resource/mcp';
const PRM_ROOT = 'GET /.well-known/oauth-protected-resource';
const AS_OAUTH = 'GET /.well-known/oauth-authorization-server';
const AS_OIDC = 'GET /.well-known/openid-configuration';

describe('échec fermé sur un dépassement de délai', () => {
  it('échoue sur un dépassement de délai (le signal d abandon est honoré)', async () => {
    const hanging = (_url: string, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('délai dépassé'));
        });
      });
    const verdict = await verdictOf(C02, {
      deps: { fetch: hanging },
      options: { local: false, timeoutMs: 5 },
    });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toBe('délai dépassé');
  });
});

describe('C02 : 401 et défi Bearer', () => {
  it('passe contre une instance conforme, avec Accept et sans suivre de redirection', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(C02, { log });
    expect(verdict.status).toBe('pass');
    expect(log).toHaveLength(1);
    expect(log[0]?.method).toBe('POST');
    expect(log[0]?.redirect).toBe('manual');
    expect(log[0]?.headers.get('accept')).toBe('application/json, text/event-stream');
    expect(log[0]?.headers.get('authorization')).toBeNull();
  });
});

describe('C02 : défis refusés', () => {
  it.each([
    ['un 200', () => reply(200, { body: {} }), '200'],
    ['sans WWW-Authenticate', () => reply(401), 'Bearer'],
    [
      'un schéma Basic',
      () => reply(401, { headers: { 'www-authenticate': 'Basic realm="x"' } }),
      'Bearer',
    ],
    [
      'sans resource_metadata',
      () => reply(401, { headers: { 'www-authenticate': 'Bearer scope="household:read"' } }),
      'resource_metadata',
    ],
    [
      'un resource_metadata inexact',
      () =>
        reply(401, {
          headers: {
            'www-authenticate': 'Bearer resource_metadata="https://autre.example/prm", scope="a"',
          },
        }),
      'resource_metadata',
    ],
    [
      'sans scope',
      () =>
        reply(401, {
          headers: {
            'www-authenticate': `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
          },
        }),
      'scope',
    ],
    [
      'un Mcp-Session-Id',
      () =>
        reply(401, { headers: { 'www-authenticate': HEALTHY_CHALLENGE, 'mcp-session-id': 'abc' } }),
      'Mcp-Session-Id',
    ],
    [
      'une redirection 302',
      () => reply(302, { headers: { location: 'https://autre.example/mcp' } }),
      '302',
    ],
  ])('échoue sur %s', async (_name, response, fragment) => {
    const verdict = await verdictOf(C02, withRoutes({ [MCP]: response }));
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(fragment);
  });
});

describe('C03 : métadonnées de la ressource protégée', () => {
  it('passe aux deux chemins', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(C03, { log });
    expect(verdict.status).toBe('pass');
    expect(log.map((request) => request.url.pathname)).toEqual([
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource',
    ]);
  });

  it.each([
    ['un statut 500', () => reply(500, { body: HEALTHY_PRM }), '500'],
    ['un corps qui n est pas du JSON', () => reply(200, { body: 'pas du json' }), 'illisible'],
    [
      'un corps sans authorization_servers',
      () => reply(200, { body: { resource: `${ORIGIN}/mcp` } }),
      'illisible',
    ],
    [
      'une ressource inexacte',
      () => reply(200, { body: { ...HEALTHY_PRM, resource: `${ORIGIN}/mcp/` } }),
      'resource',
    ],
    [
      'un premier serveur d autorisation étranger',
      () =>
        reply(200, {
          body: { ...HEALTHY_PRM, authorization_servers: ['https://autre.example', ORIGIN] },
        }),
      'authorization_servers',
    ],
  ])('échoue sur %s, au chemin avec /mcp comme à la racine', async (_name, response, fragment) => {
    for (const route of [PRM, PRM_ROOT]) {
      const verdict = await verdictOf(C03, withRoutes({ [route]: response }));
      expect(verdict.status).toBe('fail');
      expect(verdict.detail).toContain(fragment);
    }
  });
});

describe('C04 : métadonnées du serveur d autorisation', () => {
  it('passe aux deux chemins', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(C04, { log });
    expect(verdict.status).toBe('pass');
    expect(log.map((request) => request.url.pathname)).toEqual([
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration',
    ]);
  });

  const mutated = (patch: Record<string, unknown>) => () =>
    reply(200, { body: { ...HEALTHY_AS, ...patch } });

  it.each([
    ['un issuer inexact', { issuer: `${ORIGIN}/auth` }, 'issuer'],
    [
      'PKCE plain en plus',
      { code_challenge_methods_supported: ['S256', 'plain'] },
      'code_challenge',
    ],
    ['sans PKCE', { code_challenge_methods_supported: [] }, 'code_challenge'],
    ['sans méthode none', { token_endpoint_auth_methods_supported: ['private_key_jwt'] }, 'none'],
    [
      'client_secret_basic annoncé',
      { token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'] },
      'secret',
    ],
    ['CIMD non annoncé', { client_id_metadata_document_supported: false }, 'CIMD'],
    ['iss non annoncé', { authorization_response_iss_parameter_supported: false }, 'iss'],
    [
      'un registration_endpoint',
      { registration_endpoint: `${ORIGIN}/reg` },
      'registration_endpoint',
    ],
    [
      'un authorization_endpoint étranger',
      { authorization_endpoint: 'https://autre.example/authorize' },
      'endpoint',
    ],
    ['un token_endpoint en clair', { token_endpoint: 'http://prosperity.test/token' }, 'endpoint'],
    ['un jwks_uri sans chemin', { jwks_uri: ORIGIN }, 'endpoint'],
  ])('échoue sur %s, à chaque chemin', async (_name, patch, fragment) => {
    for (const route of [AS_OAUTH, AS_OIDC]) {
      const verdict = await verdictOf(C04, withRoutes({ [route]: mutated(patch) }));
      expect(verdict.status).toBe('fail');
      expect(verdict.detail).toContain(fragment);
    }
  });
});

describe('C04 : réponses inutilisables', () => {
  it.each([
    ['un statut 404', () => reply(404, { body: HEALTHY_AS }), '404'],
    ['un corps illisible', () => reply(200, { body: '<html>' }), 'illisible'],
    [
      'un corps sans issuer',
      () => reply(200, { body: { token_endpoint: `${ORIGIN}/token` } }),
      'illisible',
    ],
  ])('échoue sur %s', async (_name, response, fragment) => {
    const verdict = await verdictOf(C04, withRoutes({ [AS_OAUTH]: response }));
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(fragment);
  });
});

describe('C05 : latence', () => {
  it('passe quand tout répond instantanément', async () => {
    const verdict = await verdictOf(C05);
    expect(verdict.status).toBe('pass');
  });

  it('mesure les quatre échanges : /mcp, PRM, AS et un POST /token invalide', async () => {
    const log: FakeRequest[] = [];
    await verdictOf(C05, { log });
    expect(log.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([
      'POST /mcp',
      'GET /.well-known/oauth-protected-resource/mcp',
      'GET /.well-known/oauth-authorization-server',
      'POST /token',
    ]);
  });

  it.each([
    [3000, 'pass'],
    [3001, 'warn'],
    [9999, 'warn'],
    [10_000, 'fail'],
  ])('une réponse en %i ms donne %s', async (ms, status) => {
    const verdict = await verdictOf(C05, { deps: { clock: steppingClock(ms) } });
    expect(verdict.status).toBe(status);
  });

  it('nomme les échanges lents', async () => {
    const verdict = await verdictOf(C05, { deps: { clock: steppingClock(4000) } });
    expect(verdict.detail).toContain('POST /token invalide : 4000 ms');
  });

  it('échoue quand le POST /token invalide répond en 5xx', async () => {
    const verdict = await verdictOf(C05, withRoutes({ 'POST /token': () => reply(502) }));
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('POST /token invalide');
  });
});

describe('C09 : routes fermées', () => {
  const CLOSED = [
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

  it('passe quand les onze routes répondent 404, sans suivre de redirection', async () => {
    const log: FakeRequest[] = [];
    const verdict = await verdictOf(C09, { log });
    expect(verdict.status).toBe('pass');
    expect(log.map((request) => request.url.pathname)).toEqual(CLOSED);
    expect(log.every((request) => request.method === 'GET' && request.redirect === 'manual')).toBe(
      true,
    );
  });

  it.each(CLOSED)('échoue quand %s est joignable', async (path) => {
    const verdict = await verdictOf(
      C09,
      withRoutes({ [`GET ${path}`]: () => reply(200, { body: 'ok' }) }),
    );
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(`${path} répond 200`);
  });

  it('échoue sur une redirection, même vers une page de connexion', async () => {
    const verdict = await verdictOf(
      C09,
      withRoutes({ 'GET /admin': () => reply(302, { headers: { location: '/login' } }) }),
    );
    expect(verdict.status).toBe('fail');
  });
});
