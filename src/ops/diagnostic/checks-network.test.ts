import { describe, expect, it } from 'vitest';
import {
  PUBLIC_IP,
  ip,
  publicTls,
  reply,
  verdictOf,
  HOST,
  NOW,
} from '../../../test/support/diagnostic-fakes.ts';
import type { FakeRequest } from '../../../test/support/diagnostic-fakes.ts';
import type { FetchLike } from './types.ts';
import { NETWORK_CHECKS } from './checks-network.ts';

const LOCAL = { local: true };
const PRIVATE_IP = ip(192, 168, 1, 20);
const PLAIN_URL = `http://${HOST}/mcp`;

describe('C01 : A record IPv4 globalement routable', () => {
  const dns = (answer: readonly string[]) => ({ resolve4: () => Promise.resolve(answer) });

  it('est sauté en mode local explicite, même si le DNS est injoignable', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C01, {
      options: LOCAL,
      deps: { resolve4: () => Promise.reject(new Error('NXDOMAIN')) },
    });
    expect(verdict.status).toBe('skip');
  });

  it('passe avec un seul A public', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C01, { deps: dns([PUBLIC_IP]) });
    expect(verdict.status).toBe('pass');
  });

  it('échoue sans aucun enregistrement A', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C01, { deps: dns([]) });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('aucun');
  });

  it('échoue avec un A public et un A privé, en nommant l adresse fautive', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C01, {
      deps: dns([PUBLIC_IP, PRIVATE_IP]),
    });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain(PRIVATE_IP);
    expect(verdict.detail).not.toContain(PUBLIC_IP);
  });

  it('échoue pour une adresse CGNAT (100.64/10)', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C01, { deps: dns([ip(100, 101, 102, 103)]) });
    expect(verdict.status).toBe('fail');
  });

  it('échoue quand la résolution échoue', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C01, {
      deps: { resolve4: () => Promise.reject(new Error('ENOTFOUND')) },
    });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('ENOTFOUND');
  });

  it('résout l hôte de l URL de base', async () => {
    const asked: string[] = [];
    await verdictOf(NETWORK_CHECKS.C01, {
      deps: {
        resolve4: (host) => {
          asked.push(host);
          return Promise.resolve([PUBLIC_IP]);
        },
      },
    });
    expect(asked).toEqual([HOST]);
  });
});

/** `fetch` qui n'est joué que pour `http://` : la requête reçue est gardée pour inspection. */
function plainFetch(
  respond: () => Response | Promise<Response>,
  seen: { init?: RequestInit; url?: string } = {},
): FetchLike {
  return (url, init) => {
    seen.url = url;
    if (init !== undefined) {
      seen.init = init;
    }
    return Promise.resolve(respond());
  };
}

const refused = (code: string) => () =>
  Promise.reject(
    new Error('fetch failed', { cause: Object.assign(new Error(`connect ${code}`), { code }) }),
  );

describe('C10 : HTTP en clair refusé ou redirigé vers https', () => {
  const run = (fetch: FetchLike, options = { local: false }) =>
    verdictOf(NETWORK_CHECKS.C10, { deps: { fetch }, options });

  it('passe sur une 301 vers https du même hôte', async () => {
    const seen: { init?: RequestInit; url?: string } = {};
    const verdict = await run(
      plainFetch(() => reply(301, { headers: { location: `https://${HOST}/mcp` } }), seen),
    );
    expect(verdict.status).toBe('pass');
    expect(seen.url).toBe(PLAIN_URL);
    expect(seen.init?.redirect).toBe('manual');
  });

  it('échoue sur une 301 vers un autre hôte', async () => {
    const verdict = await run(
      plainFetch(() => reply(301, { headers: { location: 'https://autre.example/mcp' } })),
    );
    expect(verdict.status).toBe('fail');
  });

  it('échoue sur une redirection qui reste en http', async () => {
    const verdict = await run(plainFetch(() => reply(301, { headers: { location: PLAIN_URL } })));
    expect(verdict.status).toBe('fail');
  });

  it('échoue sur une redirection sans Location', async () => {
    const verdict = await run(plainFetch(() => reply(302)));
    expect(verdict.status).toBe('fail');
  });

  it('passe quand la connexion est refusée', async () => {
    const verdict = await run(plainFetch(refused('ECONNREFUSED')));
    expect(verdict.status).toBe('pass');
  });

  it('échoue sur une autre erreur réseau (délai, reset) : jamais de pass par défaut', async () => {
    const verdict = await run(plainFetch(refused('ETIMEDOUT')));
    expect(verdict.status).toBe('fail');
  });

  it('échoue sur une erreur sans cause', async () => {
    const verdict = await run(plainFetch(() => Promise.reject(new Error('réseau coupé'))));
    expect(verdict.status).toBe('fail');
  });

  it.each([200, 401, 500])('échoue quand le service répond %i en clair', async (status) => {
    const verdict = await run(plainFetch(() => reply(status)));
    expect(verdict.status).toBe('fail');
  });

  it.each([403, 404])('passe quand l accès est refusé par un %i', async (status) => {
    const verdict = await run(plainFetch(() => reply(status)));
    expect(verdict.status).toBe('pass');
  });

  it('s exécute aussi en mode local', async () => {
    const verdict = await run(plainFetch(refused('ECONNREFUSED')), LOCAL);
    expect(verdict.status).toBe('pass');
  });

  it('ne touche à aucune autre route que /mcp en http', async () => {
    const log: FakeRequest[] = [];
    await verdictOf(NETWORK_CHECKS.C10, { log });
    expect(log.map((request) => request.url.protocol)).toEqual(['http:']);
  });
});

describe('C11 : TLS, chaîne valide et expiration au-delà de 14 jours', () => {
  const probeOf = (authorized: boolean, validTo: Temporal.Instant | undefined) => ({
    tlsProbe: () => Promise.resolve({ authorized, validTo }),
  });

  it('est sauté en mode local explicite', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C11, {
      options: LOCAL,
      deps: { tlsProbe: () => Promise.reject(new Error('inutile')) },
    });
    expect(verdict.status).toBe('skip');
  });

  it('passe pour un certificat valide 60 jours', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C11, {
      deps: { tlsProbe: () => Promise.resolve(publicTls(60)) },
    });
    expect(verdict.status).toBe('pass');
  });

  it('échoue pour un certificat qui expire dans 10 jours', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C11, {
      deps: { tlsProbe: () => Promise.resolve(publicTls(10)) },
    });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('10');
  });

  it('échoue à exactement 14 jours et passe une seconde au-delà', async () => {
    const exact = await verdictOf(NETWORK_CHECKS.C11, {
      deps: probeOf(true, NOW.add({ hours: 14 * 24 })),
    });
    const above = await verdictOf(NETWORK_CHECKS.C11, {
      deps: probeOf(true, NOW.add({ hours: 14 * 24, seconds: 1 })),
    });
    expect([exact.status, above.status]).toEqual(['fail', 'pass']);
  });
});

describe('C11 : cas d échec de la sonde', () => {
  const probeOf = (authorized: boolean, validTo: Temporal.Instant | undefined) => ({
    tlsProbe: () => Promise.resolve({ authorized, validTo }),
  });

  it('échoue pour un certificat déjà expiré', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C11, {
      deps: probeOf(true, NOW.subtract({ hours: 24 })),
    });
    expect(verdict.status).toBe('fail');
  });

  it('échoue quand la chaîne n est pas autorisée', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C11, {
      deps: probeOf(false, NOW.add({ hours: 60 * 24 })),
    });
    expect(verdict.status).toBe('fail');
  });

  it('échoue quand aucun certificat n est présenté', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C11, { deps: probeOf(true, undefined) });
    expect(verdict.status).toBe('fail');
  });

  it('échoue quand la poignée de main échoue', async () => {
    const verdict = await verdictOf(NETWORK_CHECKS.C11, {
      deps: { tlsProbe: () => Promise.reject(new Error('ECONNRESET')) },
    });
    expect(verdict.status).toBe('fail');
    expect(verdict.detail).toContain('ECONNRESET');
  });

  it('sonde l hôte de l URL de base', async () => {
    const asked: string[] = [];
    await verdictOf(NETWORK_CHECKS.C11, {
      deps: {
        tlsProbe: (host) => {
          asked.push(host);
          return Promise.resolve(publicTls(60));
        },
      },
    });
    expect(asked).toEqual([HOST]);
  });
});
