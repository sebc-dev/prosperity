import { exportJWK, generateKeyPair } from 'jose';
import { loadConfig } from '../../src/config/index.ts';
import type { Config, Env } from '../../src/config/index.ts';

/** Origine publique injectée par les tests : le hostname réel ne vit jamais dans le dépôt. */
export const TEST_ORIGIN = 'https://prosperity.test';

// Une seule paire de clés par processus de test : un jeton signé par un test reste vérifiable
// par l'application, quel que soit le nombre d'appels à `testConfig`.
const { privateKey } = await generateKeyPair('ES256', { extractable: true });
const TEST_SIGNING_JWKS = JSON.stringify({ keys: [await exportJWK(privateKey)] });

/** Valeurs par défaut des tests : un environnement complet, valide pour `loadConfig`. */
export const TEST_ENV: Env = {
  PROSPERITY_PUBLIC_ORIGIN: TEST_ORIGIN,
  PROSPERITY_DATABASE_URL: 'postgres://prosperity_app:test@127.0.0.1:5432/prosperity_test',
  PROSPERITY_SIGNING_JWKS: TEST_SIGNING_JWKS,
  PROSPERITY_LOG_LEVEL: 'silent',
  PROSPERITY_COOKIE_KEYS: `${'a'.repeat(32)},${'b'.repeat(32)}`,
  PROSPERITY_ADMIN_ORIGIN: 'https://admin.prosperity.test:8443',
  PROSPERITY_ADMIN_TLS_CERT_FILE: '/nonexistent/admin.crt',
  PROSPERITY_ADMIN_TLS_KEY_FILE: '/nonexistent/admin.key',
};

/** Configuration de test complète ; `overrides` remplace des variables avant validation. */
export function testConfig(overrides: Env = {}): Promise<Config> {
  return loadConfig({ ...TEST_ENV, ...overrides });
}
