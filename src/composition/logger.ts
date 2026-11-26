import { pino } from 'pino';
import type { DestinationStream, Logger } from 'pino';
import type { Config } from '../config/index.ts';

/** Chemins masqués dans tout journal : jeton porteur, jetons, codes d'autorisation, secrets. */
const REDACTED_PATHS = ['req.headers.authorization', '*.token', '*.code', '*.secret'];

/** Journal JSON structuré (pino) ; `destination` n'est fourni que par les tests. */
export function createLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: DestinationStream,
): Logger {
  const options = {
    level: config.logLevel,
    redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}
