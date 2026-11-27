import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/composition/logger.ts';
import { loadTlsMaterial, reloadTlsOnSignal } from '../src/web/admin/tls.ts';

// Rechargement à chaud du certificat d'admin (renouvellement ACME) : deux certificats auto-signés
// générés par openssl, l'empreinte servie change après SIGHUP sans que le serveur redémarre.
// `process.emit('SIGHUP')` appelle les écouteurs sans envoyer de vrai signal au processus de test.

/** Chemin absolu : le PATH n'est pas un lieu sûr pour lancer une commande (sonarjs). */
const OPENSSL = '/usr/bin/openssl';

let dir: string;
let server: Server;
let port: number;
let release: () => void;
const logLines: string[] = [];

const files = () => ({ certFile: join(dir, 'admin.crt'), keyFile: join(dir, 'admin.key') });

/** Génère un certificat auto-signé et sa clé EC dans `name.crt` / `name.key`. */
function generate(name: string): void {
  execFileSync(
    OPENSSL,
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      `/CN=${name}.admin.test`,
      '-keyout',
      join(dir, `${name}.key`),
      '-out',
      join(dir, `${name}.crt`),
    ],
    { stdio: 'ignore' },
  );
}

/** Empreinte SHA-256 du certificat que le serveur présente à une nouvelle connexion. */
function servedFingerprint(): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
      const { fingerprint256 } = socket.getPeerCertificate();
      socket.end();
      resolve(fingerprint256);
    });
    socket.once('error', reject);
  });
}

function install(name: string): void {
  copyFileSync(join(dir, `${name}.crt`), files().certFile);
  copyFileSync(join(dir, `${name}.key`), files().keyFile);
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'prosperity-tls-'));
  generate('first');
  generate('second');
});

// Les tests s'exécutent dans un ordre aléatoire : chacun démarre un serveur neuf sur le premier
// certificat, avec sa propre écoute de SIGHUP.
beforeEach(async () => {
  logLines.length = 0;
  install('first');
  server = createServer(loadTlsMaterial(files()));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('adresse d écoute inattendue');
  }
  port = address.port;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString('utf8'));
      callback();
    },
  });
  release = reloadTlsOnSignal(server, files(), 'SIGHUP', createLogger({ logLevel: 'info' }, sink));
});

afterEach(async () => {
  release();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('reloadTlsOnSignal', () => {
  it('sert le nouveau certificat après SIGHUP sans redémarrer le serveur', async () => {
    const before = await servedFingerprint();
    install('second');
    expect(await servedFingerprint()).toBe(before);

    process.emit('SIGHUP');

    const after = await servedFingerprint();
    expect(after).not.toBe(before);
    expect(logLines.some((line) => line.includes('rechargés'))).toBe(true);
  });

  it('journalise une erreur de lecture et conserve le certificat en service', async () => {
    const serving = await servedFingerprint();
    writeFileSync(files().keyFile, 'pas une clé');

    process.emit('SIGHUP');

    expect(await servedFingerprint()).toBe(serving);
    expect(
      logLines.some((line) => line.includes('rechargement') && line.includes('"level":50')),
    ).toBe(true);
  });

  it('cesse d écouter le signal une fois la fonction de retrait appelée', async () => {
    const serving = await servedFingerprint();
    release();
    install('second');

    process.emit('SIGHUP');

    expect(await servedFingerprint()).toBe(serving);
    expect(logLines).toEqual([]);
  });
});

describe('loadTlsMaterial', () => {
  it('lit le certificat et la clé ensemble et échoue si l un manque', () => {
    const material = loadTlsMaterial(files());
    expect(material.cert.toString('utf8')).toContain('BEGIN CERTIFICATE');
    expect(material.key.toString('utf8')).toContain('PRIVATE KEY');
    expect(() => loadTlsMaterial({ ...files(), keyFile: join(dir, 'absente.key') })).toThrow(
      /ENOENT/,
    );
  });
});
