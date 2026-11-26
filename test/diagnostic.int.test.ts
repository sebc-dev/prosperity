import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderJson } from '../src/ops/diagnostic/report.ts';
import { runDiagnostic } from '../src/ops/diagnostic/run.ts';
import type { FetchLike, Verdict } from '../src/ops/diagnostic/types.ts';
import { mintAccessToken } from './support/access-token.ts';
import { openAppDatabase, startPublicApp } from './support/app.ts';
import type { RunningPublicApp } from './support/app.ts';
import { TEST_ORIGIN, testConfig } from './support/config.ts';
import { send } from './support/http.ts';
import { seedHousehold, seedMember } from './support/members.ts';

// Le diagnostic de D-05 joué contre l'application publique locale : le même code que celui lancé
// depuis Internet en fin de phase, avec un `fetch` qui réécrit l'origine publique vers l'écoute locale.

let app: RunningPublicApp;
let drop: () => Promise<void>;
let token: string;
let verdicts: Verdict[];

/** Tunnel simulé : l'origine publique est réécrite vers l'écoute locale ; aucun port 80 n'est ouvert. */
function tunnelFetch(port: number): FetchLike {
  return async (url, init) => {
    const target = new URL(url);
    if (target.protocol !== 'https:') {
      throw new Error('connexion refusée', {
        cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      });
    }
    const response = await send({
      port,
      method: init?.method ?? 'GET',
      path: `${target.pathname}${target.search}`,
      host: target.host,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      ...(typeof init?.body === 'string' ? { body: init.body } : {}),
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      for (const single of [value ?? []].flat()) {
        headers.append(name, single);
      }
    }
    return new Response(response.text === '' ? null : response.text, {
      status: response.status,
      headers,
    });
  };
}

beforeAll(async () => {
  const config = await testConfig();
  const database = await openAppDatabase();
  drop = database.drop;
  await seedHousehold(database.db, { name: 'Foyer Dupont' });
  const memberId = await seedMember(database.db, {
    displayName: 'Alice',
    email: 'alice@example.test',
    role: 'admin',
  });
  app = await startPublicApp({ config, db: database.db });
  token = await mintAccessToken(config, { sub: memberId }, { clock: app.clock });
  verdicts = await runDiagnostic(
    TEST_ORIGIN,
    {
      fetch: tunnelFetch(app.port),
      resolve4: () => Promise.reject(new Error('DNS public injoignable en mode local')),
      tlsProbe: () => Promise.reject(new Error('TLS public injoignable en mode local')),
      clock: app.clock,
    },
    { local: true, token },
  );
});

afterAll(async () => {
  await app.close();
  await drop();
});

function statusOf(id: string): string | undefined {
  return verdicts.find((verdict) => verdict.id === id)?.status;
}

describe('diagnostic de conformité contre l application locale (D-05)', () => {
  it('rend douze verdicts C01 à C12, dans l ordre', () => {
    expect(verdicts.map((verdict) => verdict.id)).toEqual([
      'C01',
      'C02',
      'C03',
      'C04',
      'C05',
      'C06',
      'C07',
      'C08',
      'C09',
      'C10',
      'C11',
      'C12',
    ]);
  });

  it.each(['C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C12'])(
    '%s passe',
    (id) => {
      const verdict = verdicts.find((found) => found.id === id);
      expect(verdict?.detail).toBeTypeOf('string');
      expect(verdict?.status).toBe('pass');
    },
  );

  it.each(['C01', 'C11'])('%s est sauté en mode local explicite', (id) => {
    expect(statusOf(id)).toBe('skip');
  });

  it('le rapport JSON ne contient pas la valeur du jeton', () => {
    const json = renderJson(verdicts);
    expect(json).not.toContain(token);
    expect(JSON.parse(json)).toEqual({ verdicts });
  });
});

describe('commande node src/cli/diagnose.ts', () => {
  it('sans argument : code de sortie 2 et usage sur stderr', () => {
    const run = spawnSync(process.execPath, ['src/cli/diagnose.ts'], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('usage');
  });
});
