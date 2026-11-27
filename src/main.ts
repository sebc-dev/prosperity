import { createServer } from 'node:https';
import { loadConfigFromProcess } from './config/index.ts';
import { composeAdminApp } from './composition/admin.ts';
import { createDatabase } from './composition/database.ts';
import { createLogger } from './composition/logger.ts';
import { composePublicApp } from './composition/public.ts';
import { systemClock } from './shared/clock.ts';
import { loadTlsMaterial, reloadTlsOnSignal } from './web/admin/tls.ts';
import { createHealthApp } from './web/health-app.ts';

const config = await loadConfigFromProcess();
const logger = createLogger(config);
const db = createDatabase(config.databaseUrl, logger);
const app = composePublicApp({ config, db, clock: systemClock, logger });
const adminApp = composeAdminApp({ config, db, clock: systemClock, logger });

const server = app.listen(config.publicListen.port, config.publicListen.host, () => {
  logger.info({ listen: config.publicListen }, 'application publique à l écoute');
});

// L'écoute d'admin est en HTTPS : certificat et clé sont lus au démarrage, puis relus sur SIGHUP
// sans redémarrer (renouvellement ACME).
const tlsFiles = { certFile: config.adminTlsCertFile, keyFile: config.adminTlsKeyFile };
const adminServer = createServer(loadTlsMaterial(tlsFiles), adminApp);
adminServer.listen(config.adminListen.port, config.adminListen.host, () => {
  logger.info({ listen: config.adminListen }, 'application d admin à l écoute');
});
reloadTlsOnSignal(adminServer, tlsFiles, 'SIGHUP', logger);

// L'écoute de santé est un troisième serveur HTTP, sur la boucle locale : hors de l'allowlist
// publique et de l'ingress du tunnel.
const healthServer = createHealthApp({ db }).listen(
  config.healthListen.port,
  config.healthListen.host,
  () => {
    logger.info({ listen: config.healthListen }, 'application de santé à l écoute');
  },
);

function closed(listener: { close(done: () => void): unknown }): Promise<void> {
  return new Promise((resolve) => {
    listener.close(resolve);
  });
}

process.once('SIGTERM', () => {
  logger.info('arrêt demandé (SIGTERM)');
  void Promise.all([closed(server), closed(adminServer), closed(healthServer)])
    .then(() => db.destroy())
    .finally(() => {
      process.exit(0);
    });
});
