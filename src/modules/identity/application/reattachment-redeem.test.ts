import { describe, expect, it } from 'vitest';
import { enrolment } from '../../../../test/support/bootstrap-harness.ts';
import { hexHash } from '../../../../test/support/invitation-harness.ts';
import {
  BOB,
  CAROL,
  NOW,
  PUBLIC_ORIGIN,
  UNUSABLE,
  challengeFor,
  enrol,
  issue,
  reattachmentHarness,
} from '../../../../test/support/reattachment-harness.ts';
import type { ReattachmentHarness } from '../../../../test/support/reattachment-harness.ts';
import { redeemReattachmentLink } from './reattachment.ts';

const PASSKEY = {
  credentialId: 'credential-new',
  publicKey: new Uint8Array([7, 8, 9]),
  counter: 0,
  transports: ['usb'],
  backedUp: false,
  deviceType: 'singleDevice',
  createdAt: NOW.toString(),
};

function consumeAudit(memberId: string, purpose: string) {
  return {
    audit: {
      occurredAt: NOW.toString(),
      actor: { kind: 'member', memberId },
      action: 'reattachment.consume',
      targetMemberId: memberId,
      details: { linkId: 'link-1', purpose },
    },
  };
}

describe('redeemReattachmentLink : nouvel appareil', () => {
  it('ajoute la passkey au même membre, dans une transaction, dans cet ordre', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    h.writes.length = 0;
    const opened = h.transactions.opened;

    const result = await enrol(h, code);

    expect(result).toEqual({ ok: true, value: { memberId: BOB } });
    expect(h.transactions.opened - opened).toBe(1);
    expect(h.writes).toEqual([
      { lock: BOB },
      { consume: { hash: hexHash(code), memberId: BOB, now: NOW.toString() } },
      { passkey: { memberId: BOB, ...PASSKEY } },
      consumeAudit(BOB, 'new_device'),
    ]);
    expect(h.verifications).toHaveLength(1);
    expect(h.verifications[0]).toMatchObject({
      expectedChallenge: 'challenge-1',
      expectedOrigin: PUBLIC_ORIGIN,
    });
    expect(h.members.get(BOB)?.status).toBe('active');
  });
});

describe('redeemReattachmentLink : réactivation', () => {
  it('remet le membre en activité, ajoute la nouvelle passkey et écrit les deux audits', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'reactivation');
    h.writes.length = 0;

    const result = await enrol(h, code);

    expect(result).toEqual({ ok: true, value: { memberId: CAROL } });
    expect(h.writes).toEqual([
      { lock: CAROL },
      { consume: { hash: hexHash(code), memberId: CAROL, now: NOW.toString() } },
      { reactivate: CAROL },
      { passkey: { memberId: CAROL, ...PASSKEY } },
      consumeAudit(CAROL, 'reactivation'),
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'member', memberId: CAROL },
          action: 'member.reactivate',
          targetMemberId: CAROL,
          details: { linkId: 'link-1' },
        },
      },
    ]);
    expect(h.members.get(CAROL)?.status).toBe('active');
  });

  it('ne réactive rien et n’audite pas de réactivation pour un lien de nouvel appareil', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');

    await enrol(h, code);

    expect(JSON.stringify(h.writes)).not.toContain('reactivate');
  });
});

const CONTEXTS: readonly (readonly [string, Record<string, unknown>])[] = [
  ['sans flux', { memberId: BOB, codeHash: 'a'.repeat(64), purpose: 'new_device' }],
  [
    'du flux des invitations',
    { flow: 'invitation', memberId: BOB, codeHash: 'a'.repeat(64), purpose: 'new_device' },
  ],
  ['sans membre', { flow: 'reattachment', codeHash: 'a'.repeat(64), purpose: 'new_device' }],
  [
    'avec un membre non textuel',
    { flow: 'reattachment', memberId: 7, codeHash: 'a'.repeat(64), purpose: 'new_device' },
  ],
  ['sans condensat', { flow: 'reattachment', memberId: BOB, purpose: 'new_device' }],
  [
    'avec un condensat invalide',
    { flow: 'reattachment', memberId: BOB, codeHash: 'A'.repeat(64), purpose: 'new_device' },
  ],
  ['sans objet', { flow: 'reattachment', memberId: BOB, codeHash: 'a'.repeat(64) }],
  [
    'avec un objet inconnu',
    { flow: 'reattachment', memberId: BOB, codeHash: 'a'.repeat(64), purpose: 'admin' },
  ],
];

async function redeemWithContext(
  h: ReattachmentHarness,
  context: Record<string, unknown>,
  purpose: 'registration' | 'authentication' | 'bootstrap' = 'registration',
) {
  await h.deps.challenges.save({
    challenge: 'forged',
    purpose,
    context,
    expiresAt: NOW.add({ minutes: 5 }),
  });
  return redeemReattachmentLink(h.deps, enrolment('forged'), PUBLIC_ORIGIN);
}

describe('redeemReattachmentLink : défi invalide', () => {
  it('refuse une réponse dont clientDataJSON ne désigne aucun défi', async () => {
    const h = reattachmentHarness();
    const response = enrolment('challenge-1');

    const result = await redeemReattachmentLink(
      h.deps,
      { ...response, response: { ...response.response, clientDataJSON: 'e30' } },
      PUBLIC_ORIGIN,
    );

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.verifications).toEqual([]);
    expect(h.transactions.opened).toBe(0);
  });

  it('refuse un défi inconnu, déjà consommé ou expiré', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    const challenge = await challengeFor(h, code);
    const response = enrolment(challenge);
    expect((await redeemReattachmentLink(h.deps, response, PUBLIC_ORIGIN)).ok).toBe(true);

    const replay = await redeemReattachmentLink(h.deps, response, PUBLIC_ORIGIN);
    const unknown = await redeemReattachmentLink(h.deps, enrolment('inconnu'), PUBLIC_ORIGIN);

    expect(replay).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(unknown).toEqual({ ok: false, error: 'challenge-invalid' });
  });

  it('refuse un défi expiré (5 minutes)', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    const challenge = await challengeFor(h, code);
    h.clock.advance({ minutes: 5 });

    const result = await redeemReattachmentLink(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.links[0]?.consumedAt).toBeUndefined();
  });

  it('refuse un défi d’un autre usage que l’enrôlement', async () => {
    const h = reattachmentHarness();
    const context = {
      flow: 'reattachment',
      memberId: BOB,
      codeHash: 'a'.repeat(64),
      purpose: 'new_device',
    };

    for (const purpose of ['authentication', 'bootstrap'] as const) {
      expect(await redeemWithContext(h, context, purpose)).toEqual({
        ok: false,
        error: 'challenge-invalid',
      });
    }
  });

  it.each(CONTEXTS)('refuse un contexte forgé %s', async (_label, context) => {
    const h = reattachmentHarness();

    const result = await redeemWithContext(h, context);

    expect(result).toEqual({ ok: false, error: 'challenge-invalid' });
    expect(h.verifications).toEqual([]);
    expect(h.transactions.opened).toBe(0);
  });
});

describe('redeemReattachmentLink : refus sans effet', () => {
  it('une passkey refusée ne consomme rien et le lien reste utilisable', async () => {
    const h = reattachmentHarness({ verification: { verified: false } });
    const code = await issue(h, 'new_device');
    const opened = h.transactions.opened;

    const result = await enrol(h, code);

    expect(result).toEqual({ ok: false, error: 'verification-failed' });
    expect(h.transactions.opened).toBe(opened);
    expect(h.links[0]?.consumedAt).toBeUndefined();
  });

  it('un lien consommé entre le contrôle et la consommation est refusé, sans passkey ni audit', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    const challenge = await challengeFor(h, code);
    const link = h.links[0];
    if (link !== undefined) {
      link.consumedAt = NOW;
    }
    h.writes.length = 0;

    const result = await redeemReattachmentLink(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual(UNUSABLE);
    expect(h.writes).toEqual([
      { lock: BOB },
      { consume: { hash: hexHash(code), memberId: BOB, now: NOW.toString() } },
    ]);
  });
});

describe('redeemReattachmentLink : lien ou membre changé depuis le contrôle', () => {
  it('un lien échu entre le contrôle et la consommation est refusé à l’échéance pile', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device', BOB, 1);
    h.clock.advance({ minutes: 59 });
    const challenge = await challengeFor(h, code);
    h.clock.advance({ minutes: 1 });

    const result = await redeemReattachmentLink(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual(UNUSABLE);
    expect(h.links[0]?.consumedAt).toBeUndefined();
  });

  it('un membre révoqué après le contrôle ne reçoit pas de passkey et le lien reste intact', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    const challenge = await challengeFor(h, code);
    h.members.set(BOB, {
      id: BOB,
      displayName: 'Bob',
      email: 'bob@example.test',
      status: 'revoked',
    });
    h.writes.length = 0;

    const result = await redeemReattachmentLink(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual(UNUSABLE);
    expect(h.writes).toEqual([{ lock: BOB }]);
    expect(h.links[0]?.consumedAt).toBeUndefined();
  });

  it('un membre déjà réactivé par ailleurs ne sert plus un lien de réactivation', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'reactivation');
    const challenge = await challengeFor(h, code);
    h.members.set(CAROL, { id: CAROL, displayName: 'Carol', email: 'c@e.test', status: 'active' });
    h.writes.length = 0;

    const result = await redeemReattachmentLink(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual(UNUSABLE);
    expect(h.writes).toEqual([{ lock: CAROL }]);
  });

  it('un membre disparu rend le même refus', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    const challenge = await challengeFor(h, code);
    h.members.delete(BOB);

    const result = await redeemReattachmentLink(h.deps, enrolment(challenge), PUBLIC_ORIGIN);

    expect(result).toEqual(UNUSABLE);
  });
});
