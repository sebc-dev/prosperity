import { describe, expect, it } from 'vitest';
import {
  ADMIN_ISSUER,
  BOB,
  CAROL,
  NOW,
  UNUSABLE,
  challengeFor,
  issue,
  reattachmentHarness,
} from '../../../../test/support/reattachment-harness.ts';
import { hexHash } from '../../../../test/support/invitation-harness.ts';
import { checkReattachmentCode, revokeReattachmentLink } from './reattachment.ts';

describe('checkReattachmentCode', () => {
  it('rend les options d’enrôlement du membre existant et un défi qui porte condensat et objet', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');

    const checked = await checkReattachmentCode(h.deps, code);

    expect(checked.ok).toBe(true);
    expect(h.registrations).toEqual([
      {
        memberId: BOB,
        userName: 'bob@example.test',
        displayName: 'Bob',
        existingCredentialIds: ['credential-bob'],
      },
    ]);
    expect(h.issued).toEqual([
      {
        challenge: 'challenge-1',
        purpose: 'registration',
        context: {
          flow: 'reattachment',
          memberId: BOB,
          codeHash: hexHash(code),
          purpose: 'new_device',
        },
        expiresAt: NOW.add({ minutes: 5 }),
        consumed: false,
      },
    ]);
  });

  it('accepte un code saisi en minuscules, avec espaces', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');

    const checked = await checkReattachmentCode(
      h.deps,
      ` ${code.toLowerCase().replaceAll('-', ' ')} `,
    );

    expect(checked.ok).toBe(true);
  });
});

describe('checkReattachmentCode : refus', () => {
  it('refuse un code mal formé ou d’une autre nature sans rien émettre', async () => {
    const h = reattachmentHarness();

    for (const code of ['', 'ATT-1', 'INV-0000-0000-0000-0000', 'ATT-UUUU-0000-0000-0000']) {
      expect(await checkReattachmentCode(h.deps, code)).toEqual({
        ok: false,
        error: 'invalid-code',
      });
    }

    expect(h.registrations).toEqual([]);
    expect(h.issued).toEqual([]);
  });

  it('refuse par la même erreur un code inconnu, expiré, révoqué, consommé ou devenu sans objet', async () => {
    const h = reattachmentHarness();
    const expired = await issue(h, 'new_device', BOB, 1);
    const revoked = await issue(h, 'new_device');
    const consumed = await issue(h, 'new_device');
    const stale = await issue(h, 'reactivation');
    await revokeReattachmentLink(h.deps, ADMIN_ISSUER, 'link-2');
    const consumedLink = h.links[2];
    if (consumedLink !== undefined) {
      consumedLink.consumedAt = NOW;
    }
    h.members.set(CAROL, { id: CAROL, displayName: 'Carol', email: 'c@e.test', status: 'active' });
    h.clock.advance({ hours: 1 });

    const results = [];
    for (const code of [expired, revoked, consumed, stale, 'ATT-0000-0000-0000-0000']) {
      results.push(await checkReattachmentCode(h.deps, code));
    }

    for (const result of results) {
      expect(result).toEqual(UNUSABLE);
    }
    expect(h.registrations).toEqual([]);
  });
});

describe('checkReattachmentCode : échéance et réactivation', () => {
  it('refuse un lien dont le membre a disparu', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    h.members.delete(BOB);

    expect(await checkReattachmentCode(h.deps, code)).toEqual(UNUSABLE);
  });

  it('le lien reste utilisable une milliseconde avant l’échéance et ne l’est plus à l’échéance', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'new_device');
    h.clock.advance({ hours: 23, minutes: 59, seconds: 59, milliseconds: 999 });

    expect((await checkReattachmentCode(h.deps, code)).ok).toBe(true);
    h.clock.advance({ milliseconds: 1 });

    expect(await checkReattachmentCode(h.deps, code)).toEqual(UNUSABLE);
  });

  it('défi émis pour un lien de réactivation : membre révoqué, objet `reactivation`', async () => {
    const h = reattachmentHarness();
    const code = await issue(h, 'reactivation');

    expect(await challengeFor(h, code)).toBe('challenge-1');

    expect(h.registrations[0]).toMatchObject({ memberId: CAROL, userName: 'carol@example.test' });
    expect(h.issued[0]?.context).toMatchObject({ memberId: CAROL, purpose: 'reactivation' });
  });
});
