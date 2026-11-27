import { readFileSync } from 'node:fs';
import type { Logger } from 'pino';

/** Fichiers du certificat et de la clé de l'écoute d'admin (lus sur le disque, jamais en variable). */
export interface TlsFiles {
  readonly certFile: string;
  readonly keyFile: string;
}

/** Certificat et clé en mémoire, tels que les attendent `https.createServer` et `setSecureContext`. */
export interface TlsMaterial {
  readonly cert: Buffer;
  readonly key: Buffer;
}

/** Le serveur dont on remplace le contexte TLS à chaud (`https.Server`). */
export interface ReloadableServer {
  setSecureContext(options: TlsMaterial): void;
}

/** Les deux fichiers sont lus ensemble : une lecture qui échoue ne rend rien (pas de moitié de paire). */
export function loadTlsMaterial(files: TlsFiles): TlsMaterial {
  return { cert: readFileSync(files.certFile), key: readFileSync(files.keyFile) };
}

/**
 * Recharge le certificat et la clé sur `signal` (SIGHUP après un renouvellement ACME) : les
 * connexions suivantes reçoivent le nouveau certificat, sans redémarrage. Une lecture ou une paire
 * invalide est journalisée et l'ancien certificat reste en service ; le serveur ne s'arrête jamais.
 * Rend la fonction qui retire l'écoute du signal.
 */
export function reloadTlsOnSignal(
  server: ReloadableServer,
  files: TlsFiles,
  signal: NodeJS.Signals,
  logger: Pick<Logger, 'info' | 'error'>,
): () => void {
  const reload = (): void => {
    try {
      server.setSecureContext(loadTlsMaterial(files));
      logger.info('certificat et clé d admin rechargés');
    } catch (error) {
      logger.error(
        { err: error },
        'rechargement du certificat d admin impossible, ancien conservé',
      );
    }
  };
  process.on(signal, reload);
  return () => {
    process.off(signal, reload);
  };
}
