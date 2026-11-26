import { calculateJwkThumbprint } from 'jose';
import { describe, expect, it } from 'vitest';
import { TEST_ENV, TEST_ORIGIN, testConfig } from '../../test/support/config.ts';
import { ConfigError, loadConfig, loadConfigFromProcess } from './index.ts';

describe('origine publique et valeurs dérivées', () => {
  it('dérive issuer, URL MCP, hôte public et RP ID d une seule origine', async () => {
    const config = await testConfig();
    expect(config.publicOrigin).toBe(TEST_ORIGIN);
    expect(config.issuer).toBe('https://prosperity.test');
    expect(config.mcpUrl).toBe('https://prosperity.test/mcp');
    expect(config.publicHostname).toBe('prosperity.test');
    expect(config.rpId).toBe('prosperity.test');
  });

  it.each([
    ['http://prosperity.test', 'schéma http'],
    ['https://prosperity.test/', 'slash final'],
    ['https://Prosperity.test', 'majuscules'],
    ['https://prosperity.test/mcp', 'chemin'],
  ])('refuse l origine %s (%s) en nommant la variable', async (origin) => {
    await expect(testConfig({ PROSPERITY_PUBLIC_ORIGIN: origin })).rejects.toThrow(
      /PROSPERITY_PUBLIC_ORIGIN/,
    );
  });

  it('refuse une variable obligatoire absente ou vide', async () => {
    const rest = Object.fromEntries(
      Object.entries(TEST_ENV).filter(([name]) => name !== 'PROSPERITY_DATABASE_URL'),
    );
    await expect(loadConfig(rest)).rejects.toThrow(/PROSPERITY_DATABASE_URL/);
    await expect(testConfig({ PROSPERITY_DATABASE_URL: '' })).rejects.toThrow(
      /PROSPERITY_DATABASE_URL/,
    );
  });

  it('l erreur est une ConfigError', async () => {
    await expect(testConfig({ PROSPERITY_PUBLIC_ORIGIN: 'x' })).rejects.toBeInstanceOf(ConfigError);
  });
});

describe('clés de signature', () => {
  it('complète chaque clé d un kid égal à son empreinte RFC 7638 et retire d de la JWKS publique', async () => {
    const config = await testConfig();
    const [priv] = config.signingJwks.keys;
    const [pub] = config.publicJwks.keys;
    expect(priv?.kty).toBe('EC');
    expect(pub?.kid).toBe(priv?.kid);
    expect(pub?.kid).toBe(
      await calculateJwkThumbprint({ kty: 'EC', crv: 'P-256', x: pub?.x ?? '', y: pub?.y ?? '' }),
    );
    expect(priv?.d).toMatch(/^[\w-]{43}$/);
    expect(Object.keys(pub ?? {})).not.toContain('d');
  });

  it('refuse une JWKS illisible sans en reproduire le contenu', async () => {
    await expect(testConfig({ PROSPERITY_SIGNING_JWKS: 'pas-du-json-secret' })).rejects.toThrow(
      /PROSPERITY_SIGNING_JWKS/,
    );
    await expect(testConfig({ PROSPERITY_SIGNING_JWKS: 'pas-du-json-secret' })).rejects.not.toThrow(
      /pas-du-json-secret/,
    );
  });
});

describe('loadConfigFromProcess', () => {
  it('lit l environnement du processus', async () => {
    await expect(loadConfigFromProcess()).rejects.toThrow(/PROSPERITY_PUBLIC_ORIGIN/);
  });
});
