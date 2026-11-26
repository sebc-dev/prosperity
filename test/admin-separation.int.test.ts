import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config/index.ts';
import { adminClient, startAdminApp } from './support/admin.ts';
import type { AdminClient, RunningAdminApp } from './support/admin.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { testConfig } from './support/config.ts';
import { send } from './support/http.ts';

const PUBLIC_HOST = 'prosperity.test';
const SECRET = 'amorcage-'.repeat(5);
/** Routes d'admin : absentes de l'écoute publique. */
const ADMIN_ONLY_ROUTES = ['/bootstrap', '/login', '/members', '/'];
/** Routes publiques : absentes de l'écoute d'admin. */
const PUBLIC_ONLY_ROUTES = [
  '/mcp',
  '/authorize',
  '/token',
  '/.well-known/openid-configuration',
  '/interaction/x',
];

let config: Config;
let publicApp: RunningPublicApp;
let admin: RunningAdminApp;
let client: AdminClient;
let drop: () => Promise<void>;

beforeAll(async () => {
  config = await testConfig({ PROSPERITY_BOOTSTRAP_SECRET: SECRET });
  const database = await openAppDatabase();
  drop = database.drop;
  publicApp = await startPublicApp({ config, db: database.db });
  admin = await startAdminApp({ config, db: database.db });
  client = adminClient(admin, config);
});

afterAll(async () => {
  await publicApp.close();
  await admin.close();
  await drop();
});

describe('l’écoute publique ne sert rien de l’admin', () => {
  it.each(ADMIN_ONLY_ROUTES)('[admin-separation:public-404] GET %s répond 404', async (path) => {
    const response = await send({ port: publicApp.port, path, host: PUBLIC_HOST });

    expect(response.status).toBe(404);
  });

  it('[admin-separation:public-404-post] un POST de bootstrap sur l’écoute publique répond 404', async () => {
    const response = await send({
      port: publicApp.port,
      method: 'POST',
      path: '/bootstrap/options',
      host: PUBLIC_HOST,
      headers: { origin: config.publicOrigin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ secret: SECRET }),
    });

    expect(response.status).toBe(404);
  });
});

describe('l’écoute d’admin ne sert rien du connecteur', () => {
  it.each(PUBLIC_ONLY_ROUTES)('[admin-separation:admin-404] GET %s répond 404', async (path) => {
    const response = await client.get(path);

    expect(response.status).toBe(404);
    expect(JSON.parse(response.text)).toEqual({ error: 'not_found' });
  });

  it('[admin-separation:admin-404-post] POST /mcp et POST /token répondent 404 même depuis l’origine d’admin', async () => {
    const mcp = await client.post('/mcp', { jsonrpc: '2.0', method: 'tools/list', id: 1 });
    const token = await client.post('/token', {});

    expect([mcp.status, token.status]).toEqual([404, 404]);
  });

  it('[admin-separation:host] un Host public ou inconnu envoyé à l’écoute d’admin est refusé', async () => {
    const asPublic = await client.get('/bootstrap', { host: PUBLIC_HOST });
    const asOther = await client.get('/bootstrap', { host: 'autre.example.test' });

    expect([asPublic.status, asOther.status]).toEqual([403, 403]);
    expect(asPublic.text).not.toContain('Créer le foyer');
  });

  it('[admin-separation:csp] la page d’admin porte la CSP à nonce et refuse le cache', async () => {
    const page = await client.get('/bootstrap');
    const csp = String(page.headers['content-security-policy']);
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? '';

    expect(page.status).toBe(200);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(nonce).not.toBe('');
    expect(page.text).toContain(`nonce="${nonce}"`);
    expect(String(page.headers['cache-control'])).toContain('no-store');
  });
});

describe('tout POST d’admin vient d’une page de l’origine d’admin', () => {
  const body = { secret: SECRET };

  it('[admin-separation:origin-missing] sans Origin, refusé (403)', async () => {
    const response = await client.post('/bootstrap/options', body, { origin: null });

    expect(response.status).toBe(403);
  });

  it('[admin-separation:origin-foreign] avec l’origine publique ou une autre origine, refusé (403)', async () => {
    const asPublic = await client.post('/bootstrap/options', body, { origin: config.publicOrigin });
    const asOther = await client.post('/bootstrap/options', body, {
      origin: 'https://autre.example.test',
    });

    expect([asPublic.status, asOther.status]).toEqual([403, 403]);
  });

  it('[admin-separation:cross-site] avec Sec-Fetch-Site cross-site, same-site ou absent, refusé (403)', async () => {
    const crossSite = await client.post('/bootstrap/options', body, { secFetchSite: 'cross-site' });
    const sameSite = await client.post('/bootstrap/options', body, { secFetchSite: 'same-site' });
    const absent = await client.post('/bootstrap/options', body, { secFetchSite: null });

    expect([crossSite.status, sameSite.status, absent.status]).toEqual([403, 403, 403]);
    expect(crossSite.text).not.toContain(SECRET);
  });
});
