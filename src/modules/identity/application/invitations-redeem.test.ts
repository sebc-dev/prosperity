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
  invitationHarness,
  issue,
} from '../../../../test/support/invitation-harness.ts';
import type {
  InvitationHarness,
  InvitationHarnessOptions,
} from '../../../../test/support/invitation-harness.ts';
import { redeemInvitation, revokeInvitation } from './invitations.ts';

const CONTEXTS: readonly (readonly [string, Record<string, unknown>])[] = [
  ['sans flux', { memberId: NEW_MEMBER, codeHash: 'a'.repeat(64) }],
  ['d’un autre flux', { flow: 'other', memberId: NEW_MEMBER, codeHash: 'a'.repeat(64) }],
  ['sans identifiant de membre', { flow: 'invitation', codeHash: 'a'.repeat(64) }],
  [
    'avec un identifiant non textuel',
    { flow: 'invitation', memberId: 7, codeHash: 'a'.repeat(64) },
  ],
  ['sans condensat', { flow: 'invitation', memberId: NEW_MEMBER }],
  ['avec un condensat non textuel', { flow: 'invitation', memberId: NEW_MEMBER, codeHash: 7 }],
  ['avec un condensat trop court', { flow: 'invitation', memberId: NEW_MEMBER, codeHash: 'aa' }],
  [
    'avec un condensat non hexadécimal',
    { flow: 'invitation', memberId: NEW_MEMBER, codeHash: 'z'.repeat(64) },
  ],
  [
    'avec un condensat en majuscules',
    { flow: 'invitation', memberId: NEW_MEMBER, codeHash: 'A'.repeat(64) },
  ],
];

async function redeemWithContext(
  h: InvitationHarness,
  context: Record<string, unknown>,
  purpose: 'registration' | 'authentication' | 'bootstrap' = 'registration',
) {
  await h.deps.challenges.save({
    challenge: 'forged',
    purpose,
    context,
    expiresAt: NOW.add({ minutes: 5 }),
  });
  return redeemInvitation(h.deps, enrolment('forged'), PUBLIC_ORIGIN);
}

describe('redeemInvitation : défi invalide', () => {
  it('refuse une réponse dont clientDataJSON ne désigne aucun défi', async () => {
    const h = invitationHarness();
    const response = enrolment('challenge-1');

    const result = await redeemInvitation(
      h.deps,
      { ...response, response: { ...response.response, clientDataJSON: '!!!' } },
      PUBLIC_ORIGIN,
    );

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.verifications).toEqual([]);
    expect(h.transactions.opened).toBe(0);
  });

  it('refuse un défi inconnu, sans vérifier ni écrire', async () => {
    const h = invitationHarness();

    const result = await redeemInvitation(h.deps, enrolment('inconnu'), PUBLIC_ORIGIN);

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.verifications).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('refuse un défi expiré', async () => {
    const h = invitationHarness();
    const challenge = await challengeFor(h, await issue(h));
    h.clock.advance({ minutes: 5 });

    const result = await redeemInvitation(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
  });

  it.each(CONTEXTS)('refuse un défi dont le contexte est %s', async (_name, context) => {
    const h = invitationHarness();

    const result = await redeemWithContext(h, context);

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.verifications).toEqual([]);
    expect(h.transactions.opened).toBe(0);
  });

  it.each(['authentication', 'bootstrap'] as const)(
    'refuse un défi émis pour l’usage `%s`',
    async (purpose) => {
      const h = invitationHarness();
      const context = { flow: 'invitation', memberId: NEW_MEMBER, codeHash: 'a'.repeat(64) };

      const result = await redeemWithContext(h, context, purpose);

      expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    },
  );
});

describe('redeemInvitation : refus', () => {
  const FAILED: InvitationHarnessOptions = { verification: { verified: false } };

  it('refuse un enrôlement non vérifié : rien n’est consommé ni créé', async () => {
    const h = invitationHarness(FAILED);
    const code = await issue(h);
    h.writes.length = 0;
    h.transactions.opened = 0;

    const result = await enrol(h, code);

    expect(result).toEqual({ ok: false, error: 'verification-failed' });
    expect(h.consumptions).toEqual([]);
    expect(h.transactions.opened).toBe(0);
    expect(h.stored[0]?.consumedAt).toBeUndefined();
    expect(h.writes).toEqual([]);
  });

  it.each([
    [
      'expirée entre le contrôle et la consommation',
      (h: InvitationHarness) => {
        h.clock.advance({ minutes: 2 });
        return Promise.resolve();
      },
    ],
    [
      'révoquée entre le contrôle et la consommation',
      async (h: InvitationHarness) => {
        await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-1');
      },
    ],
  ])('refuse une invitation %s, sans membre', async (_name, interfere) => {
    const h = invitationHarness();
    const code = await issue(h);
    // Une minute avant l'échéance : l'invitation est encore utilisable, et le défi (5 minutes)
    // survit à l'échéance.
    h.clock.advance({ hours: 167, minutes: 59 });
    const challenge = await challengeFor(h, code);
    await interfere(h);
    const before = h.writes.length;

    const result = await redeemInvitation(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual(UNUSABLE);
    expect(h.consumptions).toHaveLength(1);
    expect(h.writes).toHaveLength(before);
  });
});
