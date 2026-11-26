import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssetRoutes } from '../src/web/assets.ts';
import { TEST_ORIGIN } from './support/config.ts';
import { send } from './support/http.ts';
import { STATE, startOAuthFixture } from './support/oauth-fixture.ts';
import type { OAuthFixture } from './support/oauth-fixture.ts';
import { authorizeUrl, createPkce } from './support/oauth-flow.ts';

const HOST = 'prosperity.test';
const SCRIPTS = ['/assets/webauthn-browser.js', '/assets/interaction.js'];

let fixture: OAuthFixture;

beforeAll(async () => {
  fixture = await startOAuthFixture();
});

afterAll(async () => {
  await fixture.close();
});

function get(path: string) {
  return send({ port: fixture.app.port, path, host: HOST });
}

describe('scripts des pages d autorisation, servis par l application', () => {
  it.each(SCRIPTS)('%s répond 200 en JavaScript non vide, sans cache ni sniffing', async (path) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toBe('text/javascript; charset=utf-8');
    expect(String(res.headers['cache-control'])).toContain('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.text.length).toBeGreaterThan(100);
  });

  it('le bundle expose SimpleWebAuthnBrowser et le script pilote les routes JSON de l interaction', async () => {
    expect((await get('/assets/webauthn-browser.js')).text).toContain('SimpleWebAuthnBrowser');
    const script = (await get('/assets/interaction.js')).text;
    for (const route of ['/passkey/options', '/passkey/verify', '/consent', '/abort']) {
      expect(script).toContain(route);
    }
    expect(script).not.toMatch(/console\./);
  });

  it('une traversée de dossier et un nom inconnu répondent 404', async () => {
    const traversal = await get('/assets/../package.json');
    const encoded = await get('/assets/%2e%2e/package.json');
    const unknown = await get('/assets/inconnu.js');
    expect([traversal.status, encoded.status, unknown.status]).toEqual([404, 404, 404]);
    expect(traversal.text).not.toContain('"name"');
    expect(encoded.text).not.toContain('"name"');
  });

  it('la page de login charge exactement ces deux scripts, depuis la même origine', async () => {
    const browser = fixture.newBrowser();
    const start = await browser.navigate(
      authorizeUrl(TEST_ORIGIN, { pkce: createPkce(), state: STATE }),
    );
    const sources = [...start.page.text.matchAll(/<script[^>]*\ssrc="([^"]*)"/g)].map(
      (match) => match[1],
    );
    expect(sources).toEqual(SCRIPTS);
    for (const source of sources) {
      expect(source?.startsWith('/')).toBe(true);
      expect(source?.startsWith('//')).toBe(false);
    }
    expect(String(start.page.headers['content-security-policy'])).toContain("script-src 'self'");
  });
});

describe('table fixe de scripts', () => {
  it('refuse de démarrer si un fichier est introuvable', () => {
    expect(() =>
      createAssetRoutes({ 'absent.js': join(tmpdir(), 'prosperity-absent.js') }),
    ).toThrow(/absent\.js/);
  });

  it('ne sert que les noms de la table', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prosperity-assets-'));
    writeFileSync(join(dir, 'a.js'), 'void 0;');
    writeFileSync(join(dir, 'secret.txt'), 'confidentiel');
    const server = express()
      .use('/assets', createAssetRoutes({ 'a.js': join(dir, 'a.js') }))
      .listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('adresse d écoute inattendue');
      }
      const { port }: AddressInfo = address;
      const served = await send({ port, path: '/assets/a.js', host: HOST });
      const sibling = await send({ port, path: '/assets/secret.txt', host: HOST });
      expect([served.status, sibling.status]).toEqual([200, 404]);
      expect(served.text).toBe('void 0;');
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
