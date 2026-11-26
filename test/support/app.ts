import type { AddressInfo } from 'node:net';
import { createLogger } from '../../src/composition/logger.ts';
import { composePublicApp } from '../../src/composition/public.ts';
import type { Config } from '../../src/config/index.ts';
import { fixedClock } from '../../src/shared/clock.ts';
import type { FixedClock } from '../../src/shared/clock.ts';

/** Application publique démarrée sur un port éphémère de `127.0.0.1`. */
export interface RunningPublicApp {
  readonly port: number;
  readonly clock: FixedClock;
  close(): Promise<void>;
}

/** Démarre le vrai serveur HTTP de l'application publique, avec une horloge figée injectée. */
export async function startPublicApp(deps: {
  readonly config: Config;
  readonly clock?: FixedClock;
}): Promise<RunningPublicApp> {
  const clock = deps.clock ?? fixedClock(Temporal.Now.instant());
  const app = composePublicApp({
    config: deps.config,
    clock,
    logger: createLogger(deps.config),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('adresse d écoute inattendue');
  }
  const { port }: AddressInfo = address;
  return {
    port,
    clock,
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
