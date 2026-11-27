import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_ROUTES, isPublicRoute, publicRouteGuard } from './public-routes.ts';

const PUBLIC = [
  ['POST', '/mcp'],
  ['GET', '/mcp'],
  ['DELETE', '/mcp'],
  ['GET', '/.well-known/oauth-protected-resource'],
  ['GET', '/.well-known/oauth-protected-resource/mcp'],
  ['GET', '/.well-known/oauth-authorization-server'],
  ['GET', '/.well-known/openid-configuration'],
  ['GET', '/authorize'],
  ['GET', '/authorize/Ab_c-123'],
  ['POST', '/token'],
  ['POST', '/token/revocation'],
  ['GET', '/jwks'],
  ['GET', '/interaction/Ab_c-123'],
  ['POST', '/interaction/Ab_c-123/passkey/options'],
  ['POST', '/interaction/Ab_c-123/passkey/verify'],
  ['POST', '/interaction/Ab_c-123/code/check'],
  ['POST', '/interaction/Ab_c-123/code/register'],
  ['POST', '/interaction/Ab_c-123/consent'],
  ['POST', '/interaction/Ab_c-123/abort'],
  ['GET', '/assets/webauthn-browser.js'],
  ['GET', '/assets/interaction.js'],
];

const WRONG_METHOD = [
  ['PUT', '/mcp'],
  ['PATCH', '/mcp'],
  ['GET', '/token'],
  ['GET', '/token/revocation'],
  ['POST', '/jwks'],
  ['POST', '/authorize'],
  ['POST', '/.well-known/openid-configuration'],
  ['POST', '/interaction/Ab_c-123'],
  ['GET', '/interaction/Ab_c-123/consent'],
  ['GET', '/interaction/Ab_c-123/code/check'],
  ['PUT', '/interaction/Ab_c-123/code/register'],
  ['POST', '/assets/interaction.js'],
  ['get', '/jwks'],
];

// Corpus de chemins refusés pour toute méthode : variantes de chemin, encodages, traversées,
// slashs finaux, préfixes et suffixes de chemins publics, routes internes.
const REFUSED = [
  '/',
  '/admin',
  '/admin/members',
  '/bootstrap',
  '/healthz',
  '/metrics',
  '/me',
  '/session/end',
  '/token/introspection',
  '/token/revocation/x',
  '/reg',
  '/register',
  '/x/mcp/y',
  '/mcp/',
  '/mcp/x',
  '/MCP',
  '//mcp',
  '/me/../mcp',
  '/authorize/',
  '/authorize/a/b',
  '/jwks/',
  '/jwks.json',
  '/.well-known/',
  '/.well-known/foo',
  '/.well-known/oauth-protected-resource/other',
  '/.well-known/oauth-protected-resource/',
  '/interaction',
  '/interaction/',
  '/interaction/abc/unknown',
  '/interaction/abc/passkey',
  '/interaction/abc/passkey/options/x',
  '/interaction/abc/code',
  '/interaction/abc/code/',
  '/interaction/abc/code/check/x',
  '/interaction/abc/code/redeem',
  '/interaction/abc%2F..%2Fadmin',
  '/interaction/../admin',
  '/interaction/abc/../../admin',
  '/assets',
  '/assets/',
  '/assets/other.js',
  '/assets/interaction.js/',
  '/assets/interaction.jsx',
  '/assets/../package.json',
  '/assets/%2e%2e/package.json',
  '/api/mcp/auth_callback',
  '',
  'mcp',
];

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

describe('isPublicRoute : seules les paires méthode/chemin de l allowlist sont publiques', () => {
  it.each(PUBLIC)('%s %s est public', (method, path) => {
    expect(isPublicRoute(method, path)).toBe(true);
  });

  it.each(WRONG_METHOD)('%s %s n est pas public (mauvaise méthode)', (method, path) => {
    expect(isPublicRoute(method, path)).toBe(false);
  });

  it('le corpus refusé compte au moins 30 chemins', () => {
    expect(REFUSED.length).toBeGreaterThanOrEqual(30);
  });

  it.each(REFUSED)('refuse %j quelle que soit la méthode', (path) => {
    for (const method of METHODS) {
      expect(isPublicRoute(method, path)).toBe(false);
    }
  });
});

describe('PUBLIC_ROUTES : forme de l allowlist', () => {
  it('chaque motif est ancré, sans lookaround ni référence arrière (sous-ensemble RE2)', () => {
    expect(PUBLIC_ROUTES.length).toBeGreaterThan(0);
    for (const { pattern } of PUBLIC_ROUTES) {
      expect(pattern.startsWith('^/')).toBe(true);
      expect(pattern.endsWith('$')).toBe(true);
      expect(pattern).not.toMatch(/\(\?[=!<]/);
      expect(pattern).not.toMatch(/\\[1-9]/);
    }
  });

  it('chaque route déclare au moins une méthode, en majuscules', () => {
    for (const { methods } of PUBLIC_ROUTES) {
      expect(methods.length).toBeGreaterThan(0);
      for (const method of methods) {
        expect(method).toBe(method.toUpperCase());
      }
    }
  });
});

/** Application minimale : le garde, puis un handler qui répond « ok » à ce que le garde laisse passer. */
async function startGuardedApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(publicRouteGuard(PUBLIC_ROUTES));
  app.use((_req, res) => {
    res.status(200).send('ok');
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => {
    server.once('listening', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('adresse d écoute inattendue');
  }
  const { port }: AddressInfo = address;
  return {
    base: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
      }),
  };
}

describe('publicRouteGuard : 404 avant tout autre middleware', () => {
  let guarded: Awaited<ReturnType<typeof startGuardedApp>>;

  beforeAll(async () => {
    guarded = await startGuardedApp();
  });

  afterAll(async () => {
    await guarded.close();
  });

  it('laisse passer une route publique', async () => {
    const response = await fetch(`${guarded.base}/jwks`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });

  it.each([
    ['GET', '/admin'],
    ['GET', '/'],
    ['POST', '/mcp/'],
    ['GET', '/token'],
    ['PUT', '/mcp'],
  ])('répond 404 JSON à %s %s sans atteindre la suite', async (method, path) => {
    const response = await fetch(`${guarded.base}${path}`, { method });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });
});
