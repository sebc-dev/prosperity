import { createEnv } from '@t3-oss/env-core';
import type { StandardSchemaV1 } from '@t3-oss/env-core';
import { calculateJwkThumbprint } from 'jose';
import { z } from 'zod';

/**
 * Seul lecteur de l'environnement du processus de tout `src/` (`quality/layout.json`, clé `config`).
 * Toutes les valeurs de la phase sont validées ici, une fois, au démarrage ; le reste du code reçoit
 * un `Config` immuable. Une valeur refusée n'apparaît jamais dans un message d'erreur : elle peut
 * être un secret.
 */

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const SPIKE_MODES = ['off', 'computed', 'absent'] as const;
const LISTEN = /^([^:\s]+):(\d{1,5})$/;
const MAX_PORT = 65_535;

/** Écoute TCP `host:port`. */
interface Listen {
  readonly host: string;
  readonly port: number;
}

/** Clé publique de signature ES256, telle que publiée et utilisée pour vérifier les jetons. */
interface PublicJwk {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
  readonly kid: string;
  readonly alg: 'ES256';
  readonly use: 'sig';
}

/** Clé de signature ES256 privée : la clé publique plus le scalaire `d`. */
interface PrivateJwk extends PublicJwk {
  readonly d: string;
}

/** Configuration validée de la phase. */
export interface Config {
  /** Origine publique, sans slash final (`https://<hôte>`), figée par la décision D-01. */
  readonly publicOrigin: string;
  readonly publicHostname: string;
  /** Issuer OAuth : l'origine publique, sans chemin. */
  readonly issuer: string;
  /** URL MCP canonique : `resource` de la PRM, `aud` des jetons, base du hash `ui.domain`. */
  readonly mcpUrl: string;
  readonly databaseUrl: string;
  /** Clés privées de signature (serveur d'autorisation), `kid` = empreinte RFC 7638. */
  readonly signingJwks: { readonly keys: readonly PrivateJwk[] };
  /** Les mêmes clés sans `d` : vérification des jetons côté serveur de ressources. */
  readonly publicJwks: { readonly keys: readonly PublicJwk[] };
  readonly publicListen: Listen;
  readonly logLevel: (typeof LOG_LEVELS)[number];
  readonly cookieKeys: readonly string[];
  /**
   * RP ID WebAuthn (D-11), option retenue `public-host` : l'hôte de l'origine publique, sans
   * variable supplémentaire. Le périmètre des passkeys se limite ainsi à cet hôte et à ses
   * sous-domaines, dont l'hôte d'admin. Un changement de RP ID invalide toutes les passkeys.
   */
  readonly rpId: string;
  readonly adminOrigin: string;
  readonly adminHostname: string;
  readonly adminListen: Listen;
  readonly adminTlsCertFile: string;
  readonly adminTlsKeyFile: string;
  readonly bootstrapSecret: string | undefined;
  readonly mcpAppsSpike: (typeof SPIKE_MODES)[number];
  readonly mcpAppsSpikeHtml: string;
  readonly healthListen: Listen;
}

/** Variables d'environnement brutes (forme de `process.env`). */
export type Env = Readonly<Record<string, string | undefined>>;

/** Erreur de configuration : le message nomme la variable fautive, jamais sa valeur. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function canonicalHttpsOrigin(value: string): boolean {
  return (
    URL.canParse(value) && new URL(value).protocol === 'https:' && new URL(value).origin === value
  );
}

const httpsOrigin = z
  .string()
  .refine(
    canonicalHttpsOrigin,
    'doit être une origine https canonique (minuscules, sans slash final ni chemin)',
  );

const listen = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx): Listen => {
      const match = LISTEN.exec(value);
      const port = Number.parseInt(match?.[2] ?? '', 10);
      if (match?.[1] === undefined || !(port >= 1 && port <= MAX_PORT)) {
        ctx.addIssue({
          code: 'custom',
          message: 'doit avoir la forme hôte:port (port de 1 à 65535)',
        });
        return z.NEVER;
      }
      return { host: match[1], port };
    });

const privateJwk = z.looseObject({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string().min(1),
  y: z.string().min(1),
  d: z.string().min(1),
});

const signingJwks = z.string().transform((value, ctx) => {
  try {
    return z.object({ keys: z.array(privateJwk).min(1) }).parse(JSON.parse(value));
  } catch {
    ctx.addIssue({
      code: 'custom',
      message: 'doit être une JWKS JSON (objet `keys` non vide de clés EC P-256 privées)',
    });
    return z.NEVER;
  }
});

const MIN_SECRET_LENGTH = 32;

const cookieKeys = z
  .string()
  .transform((value) => value.split(',').map((key) => key.trim()))
  .pipe(z.array(z.string().min(MIN_SECRET_LENGTH)).min(1));

const SHAPE = {
  PROSPERITY_PUBLIC_ORIGIN: httpsOrigin,
  PROSPERITY_DATABASE_URL: z.string().min(1),
  PROSPERITY_SIGNING_JWKS: signingJwks,
  PROSPERITY_PUBLIC_LISTEN: listen('127.0.0.1:3000'),
  PROSPERITY_LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  PROSPERITY_COOKIE_KEYS: cookieKeys,
  PROSPERITY_ADMIN_ORIGIN: httpsOrigin,
  PROSPERITY_ADMIN_LISTEN: listen('0.0.0.0:8443'),
  PROSPERITY_ADMIN_TLS_CERT_FILE: z.string().min(1),
  PROSPERITY_ADMIN_TLS_KEY_FILE: z.string().min(1),
  PROSPERITY_BOOTSTRAP_SECRET: z.string().min(MIN_SECRET_LENGTH).optional(),
  PROSPERITY_MCP_APPS_SPIKE: z.enum(SPIKE_MODES).default('off'),
  PROSPERITY_MCP_APPS_SPIKE_HTML: z.string().min(1).default('ui/dist/spike/index.html'),
  PROSPERITY_HEALTH_LISTEN: listen('127.0.0.1:3001'),
};

function failValidation(issues: readonly StandardSchemaV1.Issue[]): never {
  const lines = issues.map((issue) => {
    const name = (issue.path ?? []).map((part) =>
      String(typeof part === 'object' ? part.key : part),
    );
    return `${name.join('.')} : ${issue.message}`;
  });
  throw new ConfigError(`Configuration invalide :\n${lines.join('\n')}`);
}

async function completeKeys(
  keys: readonly z.infer<typeof privateJwk>[],
): Promise<{ priv: PrivateJwk[]; pub: PublicJwk[] }> {
  const priv: PrivateJwk[] = [];
  const pub: PublicJwk[] = [];
  for (const key of keys) {
    const kid = await calculateJwkThumbprint({ kty: key.kty, crv: key.crv, x: key.x, y: key.y });
    const shared = {
      kty: key.kty,
      crv: key.crv,
      x: key.x,
      y: key.y,
      kid,
      alg: 'ES256',
      use: 'sig',
    } as const;
    pub.push(shared);
    priv.push({ ...shared, d: key.d });
  }
  return { priv, pub };
}

/** L'hôte d'admin est le RP ID ou l'un de ses sous-domaines : sinon les passkeys y seraient refusées. */
function assertAdminUnderRpId(adminHostname: string, rpId: string): void {
  if (adminHostname !== rpId && !adminHostname.endsWith(`.${rpId}`)) {
    throw new ConfigError(
      'PROSPERITY_ADMIN_ORIGIN : l hôte doit être le RP ID (hôte de PROSPERITY_PUBLIC_ORIGIN) ou l un de ses sous-domaines',
    );
  }
}

/**
 * Valide `env` et en dérive la configuration. Pure vis-à-vis du processus : ne lit que `env`.
 * Lève `ConfigError` (message sans valeur) à la première configuration invalide.
 */
export async function loadConfig(env: Env): Promise<Config> {
  const raw = createEnv({
    server: SHAPE,
    runtimeEnv: env,
    emptyStringAsUndefined: true,
    onValidationError: failValidation,
  });
  const { priv, pub } = await completeKeys(raw.PROSPERITY_SIGNING_JWKS.keys);
  const publicHostname = new URL(raw.PROSPERITY_PUBLIC_ORIGIN).hostname;
  const adminHostname = new URL(raw.PROSPERITY_ADMIN_ORIGIN).hostname;
  assertAdminUnderRpId(adminHostname, publicHostname);
  return {
    publicOrigin: raw.PROSPERITY_PUBLIC_ORIGIN,
    publicHostname,
    issuer: raw.PROSPERITY_PUBLIC_ORIGIN,
    mcpUrl: `${raw.PROSPERITY_PUBLIC_ORIGIN}/mcp`,
    databaseUrl: raw.PROSPERITY_DATABASE_URL,
    signingJwks: { keys: priv },
    publicJwks: { keys: pub },
    publicListen: raw.PROSPERITY_PUBLIC_LISTEN,
    logLevel: raw.PROSPERITY_LOG_LEVEL,
    cookieKeys: raw.PROSPERITY_COOKIE_KEYS,
    rpId: publicHostname,
    adminOrigin: raw.PROSPERITY_ADMIN_ORIGIN,
    adminHostname,
    adminListen: raw.PROSPERITY_ADMIN_LISTEN,
    adminTlsCertFile: raw.PROSPERITY_ADMIN_TLS_CERT_FILE,
    adminTlsKeyFile: raw.PROSPERITY_ADMIN_TLS_KEY_FILE,
    bootstrapSecret: raw.PROSPERITY_BOOTSTRAP_SECRET,
    mcpAppsSpike: raw.PROSPERITY_MCP_APPS_SPIKE,
    mcpAppsSpikeHtml: raw.PROSPERITY_MCP_APPS_SPIKE_HTML,
    healthListen: raw.PROSPERITY_HEALTH_LISTEN,
  };
}

/** Point d'entrée du processus : l'unique lecture de `process.env` de l'application. */
export function loadConfigFromProcess(): Promise<Config> {
  return loadConfig(process.env);
}

/** Ce que lit la commande de secours : la base et l'origine publique, rien d'autre. */
export type RescueConfig = Pick<Config, 'databaseUrl' | 'publicOrigin'>;

/**
 * Configuration minimale de la commande de secours (D-13) : `PROSPERITY_DATABASE_URL` et
 * `PROSPERITY_PUBLIC_ORIGIN`, validées comme la configuration complète. Les secrets de signature, de
 * cookies et d'admin ne sont ni exigés ni lus. Lève `ConfigError` (message sans valeur).
 */
export function loadRescueConfig(env: Env): RescueConfig {
  const raw = createEnv({
    server: {
      PROSPERITY_DATABASE_URL: SHAPE.PROSPERITY_DATABASE_URL,
      PROSPERITY_PUBLIC_ORIGIN: SHAPE.PROSPERITY_PUBLIC_ORIGIN,
    },
    runtimeEnv: env,
    emptyStringAsUndefined: true,
    onValidationError: failValidation,
  });
  return {
    databaseUrl: raw.PROSPERITY_DATABASE_URL,
    publicOrigin: raw.PROSPERITY_PUBLIC_ORIGIN,
  };
}

/** Point d'entrée de la commande de secours : lecture de `process.env` limitée à ses deux variables. */
export function loadRescueConfigFromProcess(): RescueConfig {
  return loadRescueConfig(process.env);
}

/** Ce que lit la commande de migration : l'URL du rôle de migration, rien d'autre. */
export interface MigrateConfig {
  readonly migratorDatabaseUrl: string;
}

/**
 * Configuration minimale de la commande de migration (D-04) : `PROSPERITY_MIGRATOR_DATABASE_URL`
 * seulement, l'URL du rôle de migration (jamais celle du rôle applicatif). Aucun secret de signature,
 * de cookies ni d'admin n'est exigé ni lu. Lève `ConfigError` (message sans valeur).
 */
export function loadMigrateConfig(env: Env): MigrateConfig {
  const raw = createEnv({
    server: { PROSPERITY_MIGRATOR_DATABASE_URL: z.string().min(1) },
    runtimeEnv: env,
    emptyStringAsUndefined: true,
    onValidationError: failValidation,
  });
  return { migratorDatabaseUrl: raw.PROSPERITY_MIGRATOR_DATABASE_URL };
}

/** Point d'entrée de la commande de migration : lecture de `process.env` limitée à sa variable. */
export function loadMigrateConfigFromProcess(): MigrateConfig {
  return loadMigrateConfig(process.env);
}
