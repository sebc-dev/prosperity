import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { loadConfigFromProcess } from './config/index.ts';
import { composeAdminApp } from './composition/admin.ts';
import { createDatabase } from './composition/database.ts';
import { createLogger } from './composition/logger.ts';
import { composePublicApp } from './composition/public.ts';
import { systemClock } from './shared/clock.ts';

const config = await loadConfigFromProcess();
const logger = createLogger(config);
const db = createDatabase(config.databaseUrl, logger);
const app = composePublicApp({ config, db, clock: systemClock, logger });
const adminApp = composeAdminApp({ config, db, clock: systemClock, logger });

const server = app.listen(config.publicListen.port, config.publicListen.host, () => {
  logger.info({ listen: config.publicListen }, 'application publique à l écoute');
});

// L'écoute d'admin est en HTTPS : certificat et clé sont lus une fois au démarrage (le rechargement
// sur SIGHUP viendra avec le renouvellement ACME).
const adminServer = createServer(
  { cert: readFileSync(config.adminTlsCertFile), key: readFileSync(config.adminTlsKeyFile) },
  adminApp,
);
adminServer.listen(config.adminListen.port, config.adminListen.host, () => {
  logger.info({ listen: config.adminListen }, 'application d admin à l écoute');
});

function closed(listener: { close(done: () => void): unknown }): Promise<void> {
  return new Promise((resolve) => {
    listener.close(resolve);
  });
}

process.once('SIGTERM', () => {
  logger.info('arrêt demandé (SIGTERM)');
  void Promise.all([closed(server), closed(adminServer)])
    .then(() => db.destroy())
    .finally(() => {
      process.exit(0);
    });
});
