import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_ID,
  ADMIN_ORIGIN,
  MEMBER_ID,
  REVOKED_ADMIN_ID,
  ROSTER,
  START,
  adminSessionHarness,
  assertionFor,
} from '../../../../test/support/admin-session-harness.ts';
import type { AdminSessionHarness } from '../../../../test/support/admin-session-harness.ts';
import {
  endAdminSession,
  finishAdminLogin,
  listMembersForAdmin,
  openAdminSession,
  resolveAdminSession,
  startAdminLogin,
} from './admin-sessions.ts';

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

function sha256Hex(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Émet un défi puis soumet l'assertion du membre `memberId` qui y répond. */
async function loginAs(h: AdminSessionHarness, memberId: string) {
  const options = await startAdminLogin(h.deps);
  return finishAdminLogin(h.deps, assertionFor(options.challenge, memberId));
}

/** Ouvre une session d'admin ; rend son jeton. */
async function tokenOfAdmin(h: AdminSessionHarness): Promise<string> {
  const login = await loginAs(h, ADMIN_ID);
  if (!login.ok) {
    throw new Error(`connexion d'admin refusée : ${login.error}`);
  }
  return login.value.token;
}

describe('startAdminLogin', () => {
  it('relaie les options de la cérémonie d’authentification', async () => {
    const h = adminSessionHarness();

    expect(await startAdminLogin(h.deps)).toEqual({ challenge: 'challenge-1' });
  });
});

describe('finishAdminLogin', () => {
  it('rend un jeton, stocke son seul condensat et vérifie contre l’origine d’admin', async () => {
    const h = adminSessionHarness();

    const result = await loginAs(h, ADMIN_ID);

    expect(result.ok).toBe(true);
    const token = result.ok ? result.value.token : '';
    expect(token).toMatch(TOKEN_FORMAT);
    expect(h.sessions).toHaveLength(1);
    expect(h.sessions[0]).toMatchObject({
      memberId: ADMIN_ID,
      tokenHash: sha256Hex(token),
      createdAt: START,
      lastSeenAt: START,
      revokedAt: undefined,
    });
    expect(h.verifications[0]?.expectedOrigin).toBe(ADMIN_ORIGIN);
  });

  it('refuse un membre `member` même avec une passkey valide : aucune session', async () => {
    const h = adminSessionHarness();

    expect(await loginAs(h, MEMBER_ID)).toEqual({ ok: false, error: 'not-admin' });
    expect(h.sessions).toHaveLength(0);
  });

  it('refuse un admin révoqué : aucune session', async () => {
    const h = adminSessionHarness();

    expect(await loginAs(h, REVOKED_ADMIN_ID)).toEqual({ ok: false, error: 'member-inactive' });
    expect(h.sessions).toHaveLength(0);
  });

  it('refuse une assertion qui ne se vérifie pas : aucune session', async () => {
    const h = adminSessionHarness({ verification: { verified: false } });

    expect(await loginAs(h, ADMIN_ID)).toEqual({ ok: false, error: 'verification-failed' });
    expect(h.sessions).toHaveLength(0);
  });

  it('refuse une assertion sans défi émis', async () => {
    const h = adminSessionHarness();

    const result = await finishAdminLogin(h.deps, assertionFor('jamais-emis', ADMIN_ID));

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.sessions).toHaveLength(0);
  });

  it('rend un jeton différent à chaque connexion', async () => {
    const h = adminSessionHarness();

    const first = await tokenOfAdmin(h);
    const second = await tokenOfAdmin(h);

    expect(first).not.toBe(second);
    expect(h.sessions.map((session) => session.tokenHash)).toEqual([
      sha256Hex(first),
      sha256Hex(second),
    ]);
  });
});

describe('openAdminSession', () => {
  it('écrit la session à l’instant courant, avec le seul condensat du jeton rendu', async () => {
    const h = adminSessionHarness();

    const { token } = await openAdminSession(h.deps, ADMIN_ID);

    expect(token).toMatch(TOKEN_FORMAT);
    expect(h.sessions).toEqual([
      {
        id: 'session-1',
        tokenHash: sha256Hex(token),
        memberId: ADMIN_ID,
        createdAt: START,
        lastSeenAt: START,
        revokedAt: undefined,
      },
    ]);
  });
});

describe('resolveAdminSession', () => {
  it('résout le jeton en admin et met à jour la dernière activité', async () => {
    const h = adminSessionHarness();
    const token = await tokenOfAdmin(h);
    h.clock.advance({ minutes: 4 });

    const principal = await resolveAdminSession(h.deps, token);

    expect(principal).toEqual({ memberId: ADMIN_ID, role: 'admin' });
    expect(h.touches).toEqual([START.add({ minutes: 4 }).toString()]);
  });

  it('refuse un jeton inconnu sans rien écrire', async () => {
    const h = adminSessionHarness();
    await tokenOfAdmin(h);

    expect(await resolveAdminSession(h.deps, 'jeton-inconnu')).toBeUndefined();
    expect(h.touches).toEqual([]);
  });

  it('refuse après 10 min d’inactivité et n’écrit rien', async () => {
    const h = adminSessionHarness();
    const token = await tokenOfAdmin(h);
    h.clock.advance({ minutes: 10 });

    expect(await resolveAdminSession(h.deps, token)).toBeUndefined();
    expect(h.touches).toEqual([]);
  });

  it('une session active reste valide à 27 min et expire à 30 min d’âge', async () => {
    const h = adminSessionHarness();
    const token = await tokenOfAdmin(h);
    for (let step = 0; step < 3; step += 1) {
      h.clock.advance({ minutes: 9 });
      expect((await resolveAdminSession(h.deps, token))?.memberId).toBe(ADMIN_ID);
    }
    h.clock.advance({ minutes: 3 });

    expect(await resolveAdminSession(h.deps, token)).toBeUndefined();
  });

  it('refuse une session révoquée', async () => {
    const h = adminSessionHarness();
    const token = await tokenOfAdmin(h);
    await endAdminSession(h.deps, token);

    expect(await resolveAdminSession(h.deps, token)).toBeUndefined();
  });

  it('refuse la session d’un membre devenu simple membre ou révoqué, sans écrire', async () => {
    const h = adminSessionHarness();
    for (const memberId of [MEMBER_ID, REVOKED_ADMIN_ID]) {
      const { token } = await openAdminSession(h.deps, memberId);

      expect(await resolveAdminSession(h.deps, token)).toBeUndefined();
    }
    expect(h.touches).toEqual([]);
  });
});

describe('endAdminSession', () => {
  it('révoque la session du jeton à l’instant courant et pas les autres', async () => {
    const h = adminSessionHarness();
    const token = await tokenOfAdmin(h);
    const other = await tokenOfAdmin(h);
    h.clock.advance({ minutes: 2 });

    await endAdminSession(h.deps, token);

    expect(h.sessions[0]?.revokedAt).toEqual(START.add({ minutes: 2 }));
    expect(h.sessions[1]?.revokedAt).toBeUndefined();
    expect((await resolveAdminSession(h.deps, other))?.memberId).toBe(ADMIN_ID);
  });

  it('ne lève pas pour un jeton inconnu', async () => {
    const h = adminSessionHarness();

    await expect(endAdminSession(h.deps, 'jeton-inconnu')).resolves.toBeUndefined();
  });
});

describe('listMembersForAdmin', () => {
  it('rend la liste complète, dans l’ordre du port, à un admin actif', async () => {
    const h = adminSessionHarness();

    const listed = await listMembersForAdmin(h.deps, { memberId: ADMIN_ID, role: 'admin' });

    expect(listed).toEqual({ ok: true, value: ROSTER });
  });

  it.each([
    ['un membre', { memberId: MEMBER_ID, role: 'member' as const }],
    ['un membre qui se dit admin', { memberId: MEMBER_ID, role: 'admin' as const }],
    ['un admin révoqué', { memberId: REVOKED_ADMIN_ID, role: 'admin' as const }],
    ['un inconnu', { memberId: 'inconnu', role: 'admin' as const }],
  ])('refuse %s sans lire la liste', async (_label, actor) => {
    const h = adminSessionHarness();

    expect(await listMembersForAdmin(h.deps, actor)).toEqual({ ok: false, error: 'not-admin' });
    expect(h.rosterCalls.count).toBe(0);
  });
});
