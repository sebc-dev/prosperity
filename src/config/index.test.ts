import { calculateJwkThumbprint } from 'jose';
import { describe, expect, it } from 'vitest';
import { TEST_ENV, TEST_ORIGIN, testConfig } from '../../test/support/config.ts';
import {
  ConfigError,
  loadConfig,
  loadConfigFromProcess,
  loadMigrateConfig,
  loadMigrateConfigFromProcess,
  loadRescueConfig,
  loadRescueConfigFromProcess,
} from './index.ts';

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

describe('clés de cookies', () => {
  it('refuse une clé de 31 caractères', async () => {
    await expect(testConfig({ PROSPERITY_COOKIE_KEYS: 'k'.repeat(31) })).rejects.toThrow(
      /PROSPERITY_COOKIE_KEYS/,
    );
  });

  it('refuse la liste dès qu une de ses clés est trop courte', async () => {
    const keys = `${'a'.repeat(32)},${'b'.repeat(31)}`;
    await expect(testConfig({ PROSPERITY_COOKIE_KEYS: keys })).rejects.toThrow(
      /PROSPERITY_COOKIE_KEYS/,
    );
  });

  it('accepte deux clés de 32 caractères et les conserve dans l ordre', async () => {
    const first = 'a'.repeat(32);
    const second = 'b'.repeat(32);
    const config = await testConfig({ PROSPERITY_COOKIE_KEYS: `${first}, ${second}` });
    expect(config.cookieKeys).toEqual([first, second]);
  });
});

describe('origine d admin', () => {
  it('refuse une origine d admin en http', async () => {
    await expect(
      testConfig({ PROSPERITY_ADMIN_ORIGIN: 'http://admin.prosperity.test:8443' }),
    ).rejects.toThrow(/PROSPERITY_ADMIN_ORIGIN/);
  });

  it('refuse un hôte d admin qui n a pas le RP ID pour suffixe de domaine', async () => {
    await expect(
      testConfig({ PROSPERITY_ADMIN_ORIGIN: 'https://admin.evil.test:8443' }),
    ).rejects.toThrow(/PROSPERITY_ADMIN_ORIGIN/);
  });

  it('refuse un hôte qui ne fait que finir par la même chaîne que le RP ID', async () => {
    await expect(
      testConfig({ PROSPERITY_ADMIN_ORIGIN: 'https://adminprosperity.test:8443' }),
    ).rejects.toThrow(/PROSPERITY_ADMIN_ORIGIN/);
  });

  it('accepte un sous-domaine du RP ID, port compris, et en dérive adminHostname', async () => {
    const config = await testConfig({
      PROSPERITY_ADMIN_ORIGIN: 'https://admin.prosperity.test:8443',
    });
    expect(config.adminOrigin).toBe('https://admin.prosperity.test:8443');
    expect(config.adminHostname).toBe('admin.prosperity.test');
  });

  it('accepte l hôte public lui-même (le RP ID est l hôte de l origine)', async () => {
    const config = await testConfig({ PROSPERITY_ADMIN_ORIGIN: 'https://prosperity.test:8443' });
    expect(config.adminHostname).toBe('prosperity.test');
  });
});

describe('secret de bootstrap', () => {
  it('est indéfini quand la variable est absente', async () => {
    expect((await testConfig()).bootstrapSecret).toBeUndefined();
  });

  it('refuse 31 caractères', async () => {
    await expect(testConfig({ PROSPERITY_BOOTSTRAP_SECRET: 's'.repeat(31) })).rejects.toThrow(
      /PROSPERITY_BOOTSTRAP_SECRET/,
    );
  });

  it('accepte 32 caractères', async () => {
    const secret = 's'.repeat(32);
    expect((await testConfig({ PROSPERITY_BOOTSTRAP_SECRET: secret })).bootstrapSecret).toBe(
      secret,
    );
  });

  it('ne reproduit jamais la valeur refusée dans le message d erreur', async () => {
    const secret = 'secret-trop-court-31-caracteres';
    expect(secret).toHaveLength(31);
    const failure = testConfig({ PROSPERITY_BOOTSTRAP_SECRET: secret });
    await expect(failure).rejects.toThrow(/PROSPERITY_BOOTSTRAP_SECRET/);
    await expect(failure).rejects.not.toThrow(secret);
  });
});

describe('spike MCP Apps et écoutes', () => {
  it('refuse une valeur de spike inconnue', async () => {
    await expect(testConfig({ PROSPERITY_MCP_APPS_SPIKE: 'maybe' })).rejects.toThrow(
      /PROSPERITY_MCP_APPS_SPIKE/,
    );
  });

  it.each(['off', 'computed', 'absent'] as const)('accepte le mode de spike %s', async (mode) => {
    expect((await testConfig({ PROSPERITY_MCP_APPS_SPIKE: mode })).mcpAppsSpike).toBe(mode);
  });

  it('applique les défauts : spike off, HTML du spike et trois écoutes', async () => {
    const config = await testConfig();
    expect(config.mcpAppsSpike).toBe('off');
    expect(config.mcpAppsSpikeHtml).toBe('ui/dist/spike/index.html');
    expect(config.publicListen).toEqual({ host: '127.0.0.1', port: 3000 });
    expect(config.adminListen).toEqual({ host: '0.0.0.0', port: 8443 });
    expect(config.healthListen).toEqual({ host: '127.0.0.1', port: 3001 });
    expect(config.logLevel).toBe('silent');
  });

  it.each(['3000', 'localhost:0', 'localhost:65536', 'localhost:abc'])(
    'refuse l écoute %s',
    async (value) => {
      await expect(testConfig({ PROSPERITY_PUBLIC_LISTEN: value })).rejects.toThrow(
        /PROSPERITY_PUBLIC_LISTEN/,
      );
    },
  );

  it('accepte une écoute explicite', async () => {
    const config = await testConfig({ PROSPERITY_HEALTH_LISTEN: '0.0.0.0:65535' });
    expect(config.healthListen).toEqual({ host: '0.0.0.0', port: 65_535 });
  });
});

describe('configuration de la commande de secours', () => {
  const MINIMAL = {
    PROSPERITY_DATABASE_URL: 'postgres://prosperity_app:test@127.0.0.1:5432/prosperity_test',
    PROSPERITY_PUBLIC_ORIGIN: TEST_ORIGIN,
  };

  it('n exige que l URL de base de données et l origine publique', () => {
    expect(loadRescueConfig(MINIMAL)).toEqual({
      databaseUrl: MINIMAL.PROSPERITY_DATABASE_URL,
      publicOrigin: TEST_ORIGIN,
    });
  });

  it('ignore les autres variables, valides ou non : la commande n en a pas besoin', () => {
    const config = loadRescueConfig({
      ...MINIMAL,
      PROSPERITY_SIGNING_JWKS: 'illisible',
      PROSPERITY_COOKIE_KEYS: 'court',
    });
    expect(config.publicOrigin).toBe(TEST_ORIGIN);
  });

  it.each(['PROSPERITY_DATABASE_URL', 'PROSPERITY_PUBLIC_ORIGIN'] as const)(
    'refuse %s absente ou vide en la nommant',
    (name) => {
      const rest = Object.fromEntries(Object.entries(MINIMAL).filter(([key]) => key !== name));
      expect(() => loadRescueConfig(rest)).toThrow(name);
      expect(() => loadRescueConfig({ ...MINIMAL, [name]: '' })).toThrow(name);
    },
  );

  it('applique les mêmes règles que la configuration complète à l origine publique', () => {
    for (const origin of ['http://prosperity.test', 'https://prosperity.test/', 'x']) {
      expect(() => loadRescueConfig({ ...MINIMAL, PROSPERITY_PUBLIC_ORIGIN: origin })).toThrow(
        ConfigError,
      );
    }
  });

  it('ne reproduit pas l URL de la base dans le message d erreur', () => {
    expect(() =>
      loadRescueConfig({ ...MINIMAL, PROSPERITY_PUBLIC_ORIGIN: 'http://secret-hote.test' }),
    ).not.toThrow(/prosperity_app:test/);
  });

  it('lit l environnement du processus', () => {
    expect(() => loadRescueConfigFromProcess()).toThrow(/PROSPERITY_DATABASE_URL/);
  });
});

describe('configuration de la commande de migration', () => {
  const MIGRATOR_URL = 'postgres://prosperity_migrator:test@127.0.0.1:5432/prosperity_test';

  it('ne lit que l URL du rôle de migration', () => {
    expect(loadMigrateConfig({ PROSPERITY_MIGRATOR_DATABASE_URL: MIGRATOR_URL })).toEqual({
      migratorDatabaseUrl: MIGRATOR_URL,
    });
  });

  it('ignore l URL du rôle applicatif et les autres variables, valides ou non', () => {
    const config = loadMigrateConfig({
      PROSPERITY_MIGRATOR_DATABASE_URL: MIGRATOR_URL,
      PROSPERITY_DATABASE_URL: 'postgres://prosperity_app:test@127.0.0.1:5432/prosperity_test',
      PROSPERITY_SIGNING_JWKS: 'illisible',
    });
    expect(config.migratorDatabaseUrl).toBe(MIGRATOR_URL);
  });

  it('refuse l URL absente ou vide en la nommant, sans prendre l URL applicative pour repli', () => {
    const app = { PROSPERITY_DATABASE_URL: 'postgres://prosperity_app:test@127.0.0.1/x' };
    expect(() => loadMigrateConfig(app)).toThrow(ConfigError);
    expect(() => loadMigrateConfig(app)).toThrow(/PROSPERITY_MIGRATOR_DATABASE_URL/);
    expect(() => loadMigrateConfig({ PROSPERITY_MIGRATOR_DATABASE_URL: '' })).toThrow(
      /PROSPERITY_MIGRATOR_DATABASE_URL/,
    );
  });

  it('lit l environnement du processus', () => {
    expect(() => loadMigrateConfigFromProcess()).toThrow(/PROSPERITY_MIGRATOR_DATABASE_URL/);
  });
});
