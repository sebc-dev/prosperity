import { describe, expect, it } from 'vitest';
import { enrolment } from '../../../../test/support/bootstrap-harness.ts';
import {
  ADMIN_ACTOR,
  NEW_MEMBER,
  NOW,
  PUBLIC_ORIGIN,
  UNUSABLE,
  challengeFor,
  enrol,
  hexHash,
  invitationHarness,
  issue,
} from '../../../../test/support/invitation-harness.ts';
import { checkCode, redeemInvitation, revokeInvitation } from './invitations.ts';

describe('checkCode', () => {
  it('relaie les options pour un identifiant réservé et stocke un défi sans le code', async () => {
    const h = invitationHarness();
    const code = await issue(h);

    const result = await checkCode(h.deps, code.toLowerCase().replaceAll('-', ' '));

    expect(result.ok && result.value.challenge).toBe('challenge-1');
    expect(h.registrations).toEqual([
      {
        memberId: NEW_MEMBER,
        userName: 'bob@example.test',
        displayName: 'Bob',
        existingCredentialIds: [],
      },
    ]);
    expect(h.issued).toEqual([
      {
        challenge: 'challenge-1',
        purpose: 'registration',
        context: { flow: 'invitation', memberId: NEW_MEMBER, codeHash: hexHash(code) },
        expiresAt: NOW.add({ minutes: 5 }),
        consumed: false,
      },
    ]);
    expect(JSON.stringify(h.issued)).not.toContain(code.slice(4, 8));
  });

  it('ne consomme rien : l’invitation reste utilisable et aucune écriture n’a lieu', async () => {
    const h = invitationHarness();
    const code = await issue(h);
    h.writes.length = 0;

    await checkCode(h.deps, code);
    await checkCode(h.deps, code);

    expect(h.consumptions).toEqual([]);
    expect(h.stored[0]?.consumedAt).toBeUndefined();
    expect(h.writes).toEqual([]);
    expect(h.reservations.count).toBe(2);
  });
});

describe('checkCode : refus', () => {
  it.each([
    ['vide', ''],
    ['mal formé', 'INV-1234'],
    ['de type ATT', 'ATT-0000-0000-0000-0000'],
    ['de préfixe inconnu', 'ZZZ-0000-0000-0000-0000'],
  ])('refuse un code %s comme invalide, sans défi', async (_name, code) => {
    const h = invitationHarness();

    const result = await checkCode(h.deps, code);

    expect(result).toEqual({ ok: false, error: 'invalid-code' });
    expect(h.issued).toEqual([]);
    expect(h.reservations.count).toBe(0);
  });

  it('refuse un code inconnu comme inutilisable, sans défi ni réservation', async () => {
    const h = invitationHarness();

    const result = await checkCode(h.deps, 'INV-0000-0000-0000-0000');

    expect(result).toEqual(UNUSABLE);
    expect(h.issued).toEqual([]);
    expect(h.reservations.count).toBe(0);
  });

  it('est utilisable une milliseconde avant l’échéance, inutilisable à 7 jours pile', async () => {
    const h = invitationHarness();
    const code = await issue(h);

    h.clock.advance({ hours: 167, minutes: 59, seconds: 59, milliseconds: 999 });
    expect((await checkCode(h.deps, code)).ok).toBe(true);
    h.clock.advance({ milliseconds: 1 });

    expect(await checkCode(h.deps, code)).toEqual(UNUSABLE);
  });

  it('rend exactement la même erreur pour un code expiré, révoqué, consommé ou inconnu', async () => {
    const h = invitationHarness();
    const expired = await issue(h, { emailLabel: 'e@example.test', displayName: 'E' });
    h.clock.advance({ hours: 7 * 24 });
    const revoked = await issue(h, { emailLabel: 'r@example.test', displayName: 'R' });
    await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-2');
    const consumed = await issue(h, { emailLabel: 'c@example.test', displayName: 'C' });
    await enrol(h, consumed);

    const results = await Promise.all(
      [expired, revoked, consumed, 'INV-0000-0000-0000-0000'].map((code) =>
        checkCode(h.deps, code),
      ),
    );

    for (const result of results) {
      expect(result).toEqual(UNUSABLE);
    }
  });
});

describe('redeemInvitation : succès', () => {
  it('consomme l’invitation puis crée membre, passkey et audit en une seule transaction', async () => {
    const h = invitationHarness();
    const code = await issue(h);
    h.writes.length = 0;
    h.transactions.opened = 0;
    const challenge = await challengeFor(h, code);

    const result = await redeemInvitation(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual({ ok: true, value: { memberId: NEW_MEMBER } });
    expect(h.transactions.opened).toBe(1);
    expect(h.verifications).toHaveLength(1);
    expect(h.verifications[0]?.expectedChallenge).toBe(challenge);
    expect(h.verifications[0]?.expectedOrigin).toBe(PUBLIC_ORIGIN);
    expect(h.consumptions).toEqual([
      { codeHash: hexHash(code), consumedBy: NEW_MEMBER, now: NOW.toString() },
    ]);
    expect(h.writes).toEqual([
      {
        member: {
          id: NEW_MEMBER,
          displayName: 'Bob',
          email: 'bob@example.test',
          role: 'member',
          createdAt: NOW.toString(),
        },
      },
      {
        passkey: {
          memberId: NEW_MEMBER,
          credentialId: 'credential-bob',
          publicKey: new Uint8Array([4, 5, 6]),
          counter: 0,
          transports: ['internal'],
          backedUp: false,
          deviceType: 'singleDevice',
          createdAt: NOW.toString(),
        },
      },
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'member', memberId: NEW_MEMBER },
          action: 'invitation.consume',
          targetMemberId: NEW_MEMBER,
          details: { invitationId: 'invitation-1' },
        },
      },
    ]);
    expect(h.stored[0]?.consumedAt).toBe(NOW);
  });
});

describe('redeemInvitation : code consommé', () => {
  it('un code consommé ne sert plus : ni contrôle ni nouvelle consommation', async () => {
    const h = invitationHarness();
    const code = await issue(h);
    const challenge = await challengeFor(h, code);
    await redeemInvitation(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(await checkCode(h.deps, code)).toEqual(UNUSABLE);
    expect(await redeemInvitation(h.deps, enrolment(challenge), PUBLIC_ORIGIN)).toEqual({
      ok: false,
      error: 'challenge-invalid',
    });
  });
});
