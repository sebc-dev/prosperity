import { describe, expect, it, vi } from 'vitest';
import type { Outcome } from './check-kit.ts';
import {
  BROKEN_NETWORK,
  MEMBER_ID,
  ORIGIN,
  depsOf,
  fakeJwt,
  steppingClock,
  verdictOf,
} from '../../../test/support/diagnostic-fakes.ts';
import type { FakeRequest } from '../../../test/support/diagnostic-fakes.ts';
import { runCheck } from './check-kit.ts';
import { METADATA_CHECKS } from './checks-metadata.ts';
import { NETWORK_CHECKS } from './checks-network.ts';
import { OAUTH_CHECKS } from './checks-oauth.ts';
import { TOOL_CHECK } from './checks-tool.ts';
import { runDiagnostic } from './run.ts';

const IDS = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C12'];
const TOKEN = fakeJwt(MEMBER_ID);

describe('runDiagnostic contre une instance conforme', () => {
  it('rend les douze verdicts dans l ordre, tout passe sauf l appel d outil sans jeton', async () => {
    const verdicts = await runDiagnostic(ORIGIN, depsOf(), { local: false });
    expect(verdicts.map((verdict) => verdict.id)).toEqual(IDS);
    expect(verdicts.map((verdict) => verdict.status)).toEqual([
      ...Array<string>(11).fill('pass'),
      'skip',
    ]);
  });

  it('en mode local saute DNS et TLS, et seulement eux', async () => {
    const verdicts = await runDiagnostic(ORIGIN, depsOf(), { local: true, token: TOKEN });
    const skipped = verdicts
      .filter((verdict) => verdict.status === 'skip')
      .map((verdict) => verdict.id);
    expect(skipped).toEqual(['C01', 'C11']);
    expect(verdicts.filter((verdict) => verdict.status === 'fail')).toEqual([]);
  });

  it('ne joint que l origine de l URL de base (chemin et query ignorés)', async () => {
    const log: FakeRequest[] = [];
    await runDiagnostic(`${ORIGIN}/un/chemin?x=1`, depsOf({ log }), { local: false });
    const origins = new Set(log.map((request) => request.url.origin));
    expect(origins).toEqual(new Set([ORIGIN, 'http://prosperity.test']));
  });

  it('ne suit jamais une redirection', async () => {
    const log: FakeRequest[] = [];
    await runDiagnostic(ORIGIN, depsOf({ log }), { local: false, token: TOKEN });
    expect(log.length).toBeGreaterThan(20);
    expect(log.every((request) => request.redirect === 'manual')).toBe(true);
  });

  it('n envoie le jeton qu à l URL MCP de la base', async () => {
    const log: FakeRequest[] = [];
    await runDiagnostic(ORIGIN, depsOf({ log }), { local: false, token: TOKEN });
    const carrying = log.filter((request) => request.headers.has('authorization'));
    expect(carrying).toHaveLength(2);
    expect(carrying.every((request) => request.url.href === `${ORIGIN}/mcp`)).toBe(true);
    expect(log.map((request) => request.url.href).join(' ')).not.toContain(TOKEN);
  });
});

describe('runDiagnostic refuse une base invalide', () => {
  it.each([
    ['http://prosperity.test', 'une origine en clair'],
    ['pas-une-url', 'un texte quelconque'],
    ['https://membre:secret@prosperity.test', 'des identifiants'],
    ['', 'une chaîne vide'],
  ])('%s (%s)', async (base) => {
    await expect(runDiagnostic(base, depsOf(), { local: false })).rejects.toThrow(
      'URL de base invalide',
    );
  });
});

describe('runDiagnostic échoue fermé', () => {
  it('une coupure réseau ne laisse passer aucun contrôle HTTP', async () => {
    const verdicts = await runDiagnostic(ORIGIN, depsOf({ deps: BROKEN_NETWORK }), {
      local: false,
      token: TOKEN,
    });
    const byId = Object.fromEntries(verdicts.map((verdict) => [verdict.id, verdict.status]));
    for (const id of ['C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C12']) {
      expect(byId[id]).toBe('fail');
    }
  });

  it('une erreur qui cite le jeton ne le laisse apparaître dans aucun verdict', async () => {
    const leaking = { fetch: () => Promise.reject(new Error(`échec pour ${TOKEN}`)) };
    const verdicts = await runDiagnostic(ORIGIN, depsOf({ deps: leaking }), {
      local: false,
      token: TOKEN,
    });
    expect(JSON.stringify(verdicts)).not.toContain(TOKEN);
    expect(JSON.stringify(verdicts)).toContain('[jeton]');
  });

  it('une sonde DNS qui lève donne un verdict, jamais une exception', async () => {
    const verdicts = await runDiagnostic(
      ORIGIN,
      depsOf({ deps: { resolve4: () => Promise.reject(new Error('SERVFAIL')) } }),
      { local: false },
    );
    expect(verdicts[0]).toMatchObject({ id: 'C01', status: 'fail', detail: 'SERVFAIL' });
  });
});

describe('chaque contrôle HTTP échoue fermé sur une coupure réseau', () => {
  const specs = [
    ...Object.values(METADATA_CHECKS),
    ...Object.values(OAUTH_CHECKS),
    NETWORK_CHECKS.C10,
    TOOL_CHECK,
  ];

  it.each(specs)('$id échoue quand fetch lève', async (spec) => {
    const verdict = await verdictOf(spec, {
      deps: BROKEN_NETWORK,
      options: { local: false, token: TOKEN },
    });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toBe('réseau coupé');
  });
});

describe('runCheck', () => {
  it('chronomètre avec l horloge injectée', async () => {
    const ctx = {
      base: new URL(ORIGIN),
      deps: depsOf({ deps: { clock: steppingClock(7) } }),
      options: { local: false },
    };
    const verdict = await runCheck(NETWORK_CHECKS.C01, ctx);
    expect(verdict.durationMs).toBe(7);
  });

  it('transforme une erreur non standard en échec', async () => {
    const run = vi.fn<() => Promise<Outcome>>().mockRejectedValue('texte');
    const throwing = { id: 'CXX', title: 'cassé', run };
    const ctx = { base: new URL(ORIGIN), deps: depsOf(), options: { local: false } };
    const verdict = await runCheck(throwing, ctx);
    expect(verdict).toMatchObject({ status: 'fail', detail: 'erreur inconnue' });
  });

  it('cite la cause d une erreur réseau', async () => {
    const throwing = {
      id: 'CXX',
      title: 'cassé',
      run: () =>
        Promise.reject(new Error('fetch failed', { cause: new Error('connect ECONNRESET') })),
    };
    const ctx = { base: new URL(ORIGIN), deps: depsOf(), options: { local: false } };
    const verdict = await runCheck(throwing, ctx);
    expect(verdict.detail).toBe('fetch failed (connect ECONNRESET)');
  });
});
