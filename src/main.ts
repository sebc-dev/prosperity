import { loadConfigFromProcess } from './config/index.ts';
import { createDatabase } from './composition/database.ts';
import { createLogger } from './composition/logger.ts';
import { composePublicApp } from './composition/public.ts';
import { systemClock } from './shared/clock.ts';

const config = await loadConfigFromProcess();
const logger = createLogger(config);
const db = createDatabase(config.databaseUrl, logger);
const app = composePublicApp({ config, db, clock: systemClock, logger });

const server = app.listen(config.publicListen.port, config.publicListen.host, () => {
  logger.info({ listen: config.publicListen }, 'application publique à l écoute');
});

process.once('SIGTERM', () => {
  logger.info('arrêt demandé (SIGTERM)');
  server.close(() => {
    void db.destroy().finally(() => {
      process.exit(0);
    });
  });
});
