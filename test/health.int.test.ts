import type { Server } from 'node:http';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHealthApp } from '../src/web/health-app.ts';
import { openDatabase } from './db.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import { testConfig } from './support/config.ts';
import { send } from './support/http.ts';

// La santé interne (D-04) : un écouteur de la boucle locale, jamais l'application publique.

/** Démarre `server` sur un port éphémère de la boucle locale et rend ce port. */
async function listening(server: Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.once('listening', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('adresse d écoute inattendue');
  }
  return address.port;
}

function closed(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

let db: Kysely<unknown>;
let drop: () => Promise<void>;
let server: Server;
let port: number;

beforeAll(async () => {
  const database = await openAppDatabase();
  db = database.db;
  drop = database.drop;
  server = createHealthApp({ db }).listen(0, '127.0.0.1');
  port = await listening(server);
});

afterAll(async () => {
  await closed(server);
  await drop();
});

function get(path: string, method = 'GET') {
  return send({ port, path, method, host: '127.0.0.1' });
}

describe('GET /healthz', () => {
  it('répond 200 avec un état ok quand la base répond', async () => {
    const response = await get('/healthz');
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({ status: 'ok' });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('ne sert que /healthz : tout autre chemin ou méthode est refusé', async () => {
    expect((await get('/')).status).toBe(404);
    expect((await get('/healthz/extra')).status).toBe(404);
    expect((await get('/metrics')).status).toBe(404);
    expect((await get('/healthz', 'POST')).status).toBe(404);
  });
});

describe('/healthz hors de l application publique', () => {
  it('n est pas servi par l écoute publique', async () => {
    const publicApp = await startPublicApp({ config: await testConfig(), db });
    try {
      const response = await send({
        port: publicApp.port,
        path: '/healthz',
        host: 'prosperity.test',
      });
      expect(response.status).toBe(404);
    } finally {
      await publicApp.close();
    }
  });
});

describe('base injoignable', () => {
  it('répond 503 sans exposer la cause quand la connexion à la base est refusée', async () => {
    const unreachable = openDatabase('postgres://prosperity_app:secret-test@127.0.0.1:1/none');
    const app = createHealthApp({ db: unreachable }).listen(0, '127.0.0.1');
    const unreachablePort = await listening(app);
    try {
      const response = await send({ port: unreachablePort, path: '/healthz', host: '127.0.0.1' });
      expect(response.status).toBe(503);
      expect(JSON.parse(response.text)).toEqual({ status: 'unavailable' });
      expect(response.text).not.toContain('ECONNREFUSED');
      expect(response.text).not.toContain('secret-test');
    } finally {
      await closed(app);
      await unreachable.destroy();
    }
  });
});
