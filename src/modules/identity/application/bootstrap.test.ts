import { describe, expect, it } from 'vitest';
import {
  ADMIN_ORIGIN,
  INPUT,
  NEW_MEMBER,
  NOW,
  SECRET,
  WRONG_SECRET,
  enrolment,
  harness,
  start,
} from '../../../../test/support/bootstrap-harness.ts';
import type { HarnessOptions } from '../../../../test/support/bootstrap-harness.ts';
import { finishBootstrap, startBootstrap } from './bootstrap.ts';

describe('startBootstrap : succès', () => {
  it('relaie les options d’enrôlement avec l’id réservé et stocke un défi `bootstrap` de 5 minutes', async () => {
    const h = harness();

    const result = await startBootstrap(h.deps, {
      secret: SECRET,
      input: { householdName: ' Foyer ', displayName: ' Alice ', email: ' alice@example.test ' },
    });

    expect(result.ok && result.value.challenge).toBe('challenge-1');
    expect(h.registrations).toEqual([
      {
        memberId: NEW_MEMBER,
        userName: 'alice@example.test',
        displayName: 'Alice',
        existingCredentialIds: [],
      },
    ]);
    expect(h.issued).toEqual([
      {
        challenge: 'challenge-1',
        purpose: 'bootstrap',
        context: {
          memberId: NEW_MEMBER,
          householdName: 'Foyer',
          displayName: 'Alice',
          email: 'alice@example.test',
        },
        expiresAt: NOW.add({ minutes: 5 }),
        consumed: false,
      },
    ]);
    expect(h.reservations.count).toBe(1);
    expect(h.writes).toEqual([]);
  });
});

const REFUSALS: readonly {
  readonly name: string;
  readonly options: HarnessOptions;
  readonly secret: string;
  readonly error: string;
}[] = [
  {
    name: 'foyer existant',
    options: { household: true },
    secret: SECRET,
    error: 'already-initialized',
  },
  {
    name: 'foyer existant et secret faux',
    options: { household: true },
    secret: WRONG_SECRET,
    error: 'already-initialized',
  },
  {
    name: 'foyer existant et secret non configuré',
    options: { household: true, secret: null },
    secret: SECRET,
    error: 'already-initialized',
  },
  {
    name: 'secret non configuré',
    options: { secret: null },
    secret: SECRET,
    error: 'bootstrap-disabled',
  },
  { name: 'secret faux', options: {}, secret: WRONG_SECRET, error: 'invalid-secret' },
  { name: 'secret vide', options: {}, secret: '', error: 'invalid-secret' },
];

describe('startBootstrap : refus', () => {
  it.each(REFUSALS)('$name : $error, sans défi ni réservation ni écriture', async (refusal) => {
    const h = harness(refusal.options);

    const result = await start(h, refusal.secret);

    expect(result).toEqual({ ok: false, error: refusal.error });
    expect(h.issued).toEqual([]);
    expect(h.reservations.count).toBe(0);
    expect(h.registrations).toEqual([]);
  });

  it('ne rend ni ne cite jamais le secret, ni celui configuré ni celui fourni', async () => {
    for (const refusal of REFUSALS) {
      const result = await start(harness(refusal.options), refusal.secret);
      const json = JSON.stringify(result);
      expect(json).not.toContain(SECRET);
      expect(json).not.toContain(WRONG_SECRET);
    }
  });

  it('valide la saisie après le secret : un secret faux prime sur une saisie invalide', async () => {
    const h = harness();

    const result = await startBootstrap(h.deps, {
      secret: WRONG_SECRET,
      input: { householdName: '', displayName: '', email: '' },
    });

    expect(result).toEqual({ ok: false, error: 'invalid-secret' });
  });

  it('refuse une saisie invalide avec le bon secret, sans défi ni réservation', async () => {
    const h = harness();

    const result = await startBootstrap(h.deps, {
      secret: SECRET,
      input: { ...INPUT, email: 'sans-arobase' },
    });

    expect(result).toEqual({ ok: false, error: 'invalid-email' });
    expect(h.issued).toEqual([]);
    expect(h.reservations.count).toBe(0);
  });
});

describe('finishBootstrap : succès', () => {
  it('crée foyer, admin, passkey et audit en une seule transaction, dans cet ordre', async () => {
    const h = harness();
    const started = await start(h);
    expect(started.ok).toBe(true);

    const result = await finishBootstrap(h.deps, enrolment('challenge-1'));

    expect(result).toEqual({ ok: true, value: { memberId: NEW_MEMBER } });
    expect(h.transactions.opened).toBe(1);
    expect(h.verifications).toHaveLength(1);
    expect(h.verifications[0]?.expectedChallenge).toBe('challenge-1');
    expect(h.verifications[0]?.expectedOrigin).toBe(ADMIN_ORIGIN);
    expect(h.writes).toEqual([
      { household: { name: 'Foyer', at: NOW.toString() } },
      {
        member: {
          id: NEW_MEMBER,
          displayName: 'Alice',
          email: 'alice@example.test',
          role: 'admin',
          createdAt: NOW.toString(),
        },
      },
      {
        passkey: {
          memberId: NEW_MEMBER,
          credentialId: 'credential-alice',
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 0,
          transports: ['internal'],
          backedUp: true,
          deviceType: 'multiDevice',
          createdAt: NOW.toString(),
        },
      },
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'bootstrap' },
          action: 'household.bootstrap',
          targetMemberId: NEW_MEMBER,
          details: { householdName: 'Foyer' },
        },
      },
    ]);
  });

  it('n’écrit aucune trace du secret dans l’audit', async () => {
    const h = harness();
    await start(h);
    await finishBootstrap(h.deps, enrolment('challenge-1'));

    expect(JSON.stringify(h.writes)).not.toContain(SECRET);
  });
});

describe('finishBootstrap : refus', () => {
  it('refuse une réponse dont clientDataJSON ne désigne aucun défi, sans rien consommer', async () => {
    const h = harness();
    await start(h);
    const response = enrolment('challenge-1');

    const result = await finishBootstrap(h.deps, {
      ...response,
      response: { ...response.response, clientDataJSON: '!!!' },
    });

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.issued[0]?.consumed).toBe(false);
    expect(h.transactions.opened).toBe(0);
  });

  it('refuse un défi inconnu', async () => {
    const h = harness();

    const result = await finishBootstrap(h.deps, enrolment('inconnu'));

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.verifications).toEqual([]);
  });

  it('refuse un défi rejoué : la seconde finalisation n’écrit rien', async () => {
    const h = harness();
    await start(h);
    await finishBootstrap(h.deps, enrolment('challenge-1'));
    const writesAfterFirst = h.writes.length;

    const replay = await finishBootstrap(h.deps, enrolment('challenge-1'));

    expect(replay).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.writes).toHaveLength(writesAfterFirst);
    expect(h.transactions.opened).toBe(1);
  });

  it('refuse un défi expiré', async () => {
    const h = harness();
    await start(h);
    h.clock.advance({ minutes: 5 });

    const result = await finishBootstrap(h.deps, enrolment('challenge-1'));

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
  });
});

describe('finishBootstrap : défi d’un autre usage ou mal formé', () => {
  it('refuse un défi émis pour un autre usage', async () => {
    const h = harness();
    await h.deps.challenges.save({
      challenge: 'autre',
      purpose: 'registration',
      context: { memberId: NEW_MEMBER, ...INPUT },
      expiresAt: NOW.add({ minutes: 5 }),
    });

    const result = await finishBootstrap(h.deps, enrolment('autre'));

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
  });

  it.each(['memberId', 'householdName', 'displayName', 'email'])(
    'refuse un défi dont le contexte n’a pas `%s` textuel',
    async (field) => {
      const h = harness();
      await h.deps.challenges.save({
        challenge: 'mal-forme',
        purpose: 'bootstrap',
        context: { memberId: NEW_MEMBER, ...INPUT, [field]: 42 },
        expiresAt: NOW.add({ minutes: 5 }),
      });

      const result = await finishBootstrap(h.deps, enrolment('mal-forme'));

      expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
      expect(h.transactions.opened).toBe(0);
    },
  );
});

describe('finishBootstrap : vérification et foyer déjà créé', () => {
  it('refuse un enrôlement non vérifié, sans écrire, et brûle le défi', async () => {
    const h = harness({ verification: { verified: false } });
    await start(h);

    const result = await finishBootstrap(h.deps, enrolment('challenge-1'));

    expect(result).toEqual({ ok: false, error: 'verification-failed' });
    expect(h.transactions.opened).toBe(0);
    expect(h.issued[0]?.consumed).toBe(true);
  });

  it('rend already-initialized, sans membre ni passkey ni audit, si un foyer existe déjà', async () => {
    const h = harness({ householdTaken: true });
    await start(h);

    const result = await finishBootstrap(h.deps, enrolment('challenge-1'));

    expect(result).toEqual({ ok: false, error: 'already-initialized' });
    expect(h.writes).toEqual([]);
  });
});
