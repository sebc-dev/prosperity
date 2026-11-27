import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderCloudflaredIngress } from './cloudflared-ingress.ts';
import { PUBLIC_ROUTES } from './public-routes.ts';

// D-03 : la couche 1 (ingress `cloudflared`, versionnée sous deploy/) et la couche 2 (allowlist de
// l'app, `PUBLIC_ROUTES`) ne peuvent pas diverger. Le fichier se régénère par :
//   node --input-type=module -e "import { PUBLIC_ROUTES } from './src/web/public-routes.ts';
//   import { renderCloudflaredIngress } from './src/web/cloudflared-ingress.ts';
//   process.stdout.write(renderCloudflaredIngress(PUBLIC_ROUTES, { service: 'http://127.0.0.1:3000',
//   credentialsFile: '/etc/cloudflared/credentials.json' }))" > deploy/cloudflared/config.yml

const ROOT = join(import.meta.dirname, '..', '..');
const CONFIG = readFileSync(join(ROOT, 'deploy', 'cloudflared', 'config.yml'), 'utf8');
const QUADLET_DIR = join(ROOT, 'deploy', 'quadlet');

interface DeployFile {
  readonly name: string;
  readonly text: string;
}

const UNITS: readonly DeployFile[] = readdirSync(QUADLET_DIR).map((name) => ({
  name,
  text: readFileSync(join(QUADLET_DIR, name), 'utf8'),
}));
const TIMER: DeployFile = {
  name: 'prosperity-admin-cert.timer',
  text: readFileSync(join(ROOT, 'deploy', 'systemd', 'prosperity-admin-cert.timer'), 'utf8'),
};
const DEPLOY_FILES: readonly DeployFile[] = [{ name: 'config.yml', text: CONFIG }, ...UNITS, TIMER];

const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', 'prosperity.example']);
const TAILNET_IP = /(?:^|\D)100\.\d{1,3}\.\d{1,3}\.\d{1,3}/;
const PASSWORD_URL = /postgres(?:ql)?:\/\/[^\s@]*@/;
const URL_HOST = /https?:\/\/([A-Za-z0-9.-]+)/g;

/** Lignes (sans retrait) de `text` qui répondent à `predicate`. */
function linesWhere(text: string, predicate: (line: string) => boolean): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(predicate);
}

/** Fichiers de `files` dont au moins une ligne répond à `predicate` (nom du fichier : ligne). */
function offenders(files: readonly DeployFile[], predicate: (line: string) => boolean): string[] {
  return files.flatMap(({ name, text }) =>
    linesWhere(text, predicate).map((line) => `${name} : ${line}`),
  );
}

describe('ingress cloudflared versionné (D-03, couche 1 = couche 2)', () => {
  it('est exactement la sortie de renderCloudflaredIngress(PUBLIC_ROUTES)', () => {
    expect(CONFIG).toBe(
      renderCloudflaredIngress(PUBLIC_ROUTES, {
        service: 'http://127.0.0.1:3000',
        credentialsFile: '/etc/cloudflared/credentials.json',
      }),
    );
  });

  it('ne porte ni clé hostname ni identifiant de tunnel', () => {
    const keys = linesWhere(CONFIG, (line) => /^(?:- )?(?:hostname|tunnel):/.test(line));
    expect(keys).toEqual([]);
  });

  it('se termine par la règle 404', () => {
    expect(CONFIG.trimEnd().split('\n').at(-1)).toBe('  - service: http_status:404');
  });

  it("ne route ni la santé, ni l'administration, ni le bootstrap", () => {
    const routed = linesWhere(CONFIG, (line) => /healthz|admin|bootstrap/i.test(line));
    expect(routed).toEqual([]);
  });
});

describe('unités de déploiement versionnées', () => {
  it("ne publient aucun port : ni PostgreSQL, ni l'app (la publication d'admin est hors dépôt)", () => {
    expect(offenders(UNITS, (line) => line.startsWith('PublishPort='))).toEqual([]);
  });

  it("n'embarquent aucune adresse tailnet ni mot de passe dans une URL", () => {
    const leaks = offenders(
      DEPLOY_FILES,
      (line) => TAILNET_IP.test(line) || PASSWORD_URL.test(line) || line.includes('.ts.net'),
    );
    expect(leaks).toEqual([]);
  });

  it("n'embarquent aucun hostname réel (seuls prosperity.example, localhost et 127.0.0.1)", () => {
    const hosts = DEPLOY_FILES.flatMap(({ name, text }) =>
      [...text.matchAll(URL_HOST)].map((match) => `${name} : ${String(match[1])}`),
    );
    const foreign = hosts.filter((entry) => !ALLOWED_HOSTS.has(entry.split(' : ')[1] ?? ''));
    expect(foreign).toEqual([]);
  });

  it('épinglent chaque image distante par digest', () => {
    const unpinned = offenders(
      UNITS,
      (line) =>
        line.startsWith('Image=') &&
        !line.startsWith('Image=localhost/') &&
        !/@sha256:[0-9a-f]{64}$/.test(line),
    );
    expect(unpinned).toEqual([]);
  });

  it("durcissent l'app et le tunnel : lecture seule, sans capacité ni élévation", () => {
    const required = ['ReadOnly=true', 'NoNewPrivileges=true', 'DropCapability=all'];
    const missing = ['prosperity-app.container', 'prosperity-cloudflared.container'].flatMap(
      (name) => {
        const lines = linesWhere(UNITS.find((unit) => unit.name === name)?.text ?? '', () => true);
        return required.filter((line) => !lines.includes(line)).map((line) => `${name} : ${line}`);
      },
    );
    expect(missing).toEqual([]);
  });
});
