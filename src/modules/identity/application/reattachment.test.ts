import { describe, expect, it } from 'vitest';
import { RESCUE_LINK_HOURS } from '../domain/reattachment.ts';
import {
  ADMIN,
  ADMIN_ISSUER,
  BOB,
  CAROL,
  CLI_ISSUER,
  NOW,
  issue,
  reattachmentHarness,
} from '../../../../test/support/reattachment-harness.ts';
import { hexHash } from '../../../../test/support/invitation-harness.ts';
import { issueReattachmentLink, revokeReattachmentLink } from './reattachment.ts';

const CODE_FORMAT =
  /^ATT-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/u;

describe('issueReattachmentLink : émission', () => {
  it('émet un lien de nouvel appareil de 24 h par défaut, haché, avec son audit', async () => {
    const h = reattachmentHarness();

    const result = await issueReattachmentLink(h.deps, ADMIN_ISSUER, BOB, {
      purpose: 'new_device',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.code).toMatch(CODE_FORMAT);
    expect(result.value.id).toBe('link-1');
    expect(result.value.expiresAt.toString()).toBe('2026-06-02T12:00:00Z');
    expect(h.transactions.opened).toBe(1);
    expect(h.links).toHaveLength(1);
    expect(h.links[0]).toMatchObject({
      hash: hexHash(result.value.code),
      memberId: BOB,
      issuedBy: ADMIN,
      issuedVia: 'admin_page',
      purpose: 'new_device',
      createdAt: NOW,
      expiresAt: NOW.add({ hours: 24 }),
    });
    expect(h.writes).toEqual([
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'member', memberId: ADMIN },
          action: 'reattachment.issue',
          targetMemberId: BOB,
          details: { linkId: 'link-1', purpose: 'new_device', issuedVia: 'admin_page' },
        },
      },
    ]);
    expect(JSON.stringify(h.writes)).not.toContain(result.value.code.slice(4, 8));
  });

  it('émet un lien de réactivation pour un membre révoqué', async () => {
    const h = reattachmentHarness();

    const result = await issueReattachmentLink(h.deps, ADMIN_ISSUER, CAROL, {
      purpose: 'reactivation',
      hours: 168,
    });

    expect(result.ok).toBe(true);
    expect(h.links[0]).toMatchObject({
      memberId: CAROL,
      purpose: 'reactivation',
      expiresAt: NOW.add({ hours: 168 }),
    });
  });
});

describe('issueReattachmentLink : codes et commande de secours', () => {
  it('tire un code différent à chaque émission', async () => {
    const h = reattachmentHarness();

    const first = await issue(h, 'new_device');
    const second = await issue(h, 'new_device');

    expect(first).not.toBe(second);
    expect(h.links.map((link) => link.hash)).toEqual([hexHash(first), hexHash(second)]);
  });

  it('la commande de secours émet sans membre émetteur, avec l’acteur `cli`', async () => {
    const h = reattachmentHarness();

    const result = await issueReattachmentLink(h.deps, CLI_ISSUER, BOB, {
      purpose: 'new_device',
      hours: RESCUE_LINK_HOURS,
    });

    expect(result.ok).toBe(true);
    expect(h.links[0]).toMatchObject({
      issuedBy: undefined,
      issuedVia: 'cli',
      expiresAt: NOW.add({ hours: 1 }),
    });
    expect(h.writes).toEqual([
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'cli' },
          action: 'reattachment.issue',
          targetMemberId: BOB,
          details: { linkId: 'link-1', purpose: 'new_device', issuedVia: 'cli' },
        },
      },
    ]);
  });
});

describe('issueReattachmentLink : refus', () => {
  it('refuse les durées hors de 1 h à 168 h, sans transaction', async () => {
    const h = reattachmentHarness();

    for (const hours of [0, 169]) {
      const result = await issueReattachmentLink(h.deps, ADMIN_ISSUER, BOB, {
        purpose: 'new_device',
        hours,
      });
      expect(result).toEqual({ ok: false, error: 'invalid-duration' });
    }

    expect(h.transactions.opened).toBe(0);
  });

  it('refuse un émetteur qui n’est pas admin actif en base, quel que soit le rôle de son jeton', async () => {
    const h = reattachmentHarness();
    const issuers = [BOB, 'revoked-admin', 'inconnu'].map(
      (memberId) => ({ kind: 'member', actor: { memberId, role: 'admin' } }) as const,
    );

    for (const issuer of issuers) {
      const result = await issueReattachmentLink(h.deps, issuer, BOB, { purpose: 'new_device' });
      expect(result).toEqual({ ok: false, error: 'not-admin' });
    }

    expect(h.transactions.opened).toBe(0);
    expect(h.links).toHaveLength(0);
  });
});

describe('issueReattachmentLink : objet du lien et membre', () => {
  it('refuse un lien de nouvel appareil pour un membre révoqué', async () => {
    const h = reattachmentHarness();

    const result = await issueReattachmentLink(h.deps, ADMIN_ISSUER, CAROL, {
      purpose: 'new_device',
    });

    expect(result).toEqual({ ok: false, error: 'member-revoked' });
    expect(h.links).toHaveLength(0);
    expect(h.writes).toEqual([]);
  });

  it('refuse un lien de réactivation pour un membre actif', async () => {
    const h = reattachmentHarness();

    const result = await issueReattachmentLink(h.deps, ADMIN_ISSUER, BOB, {
      purpose: 'reactivation',
    });

    expect(result).toEqual({ ok: false, error: 'member-active' });
    expect(h.links).toHaveLength(0);
    expect(h.writes).toEqual([]);
  });

  it('refuse un membre inconnu', async () => {
    const h = reattachmentHarness();

    const result = await issueReattachmentLink(h.deps, ADMIN_ISSUER, 'inconnu', {
      purpose: 'new_device',
    });

    expect(result).toEqual({ ok: false, error: 'not-found' });
    expect(h.writes).toEqual([]);
  });
});

describe('revokeReattachmentLink', () => {
  it('révoque un lien en attente et écrit l’audit dans la transaction', async () => {
    const h = reattachmentHarness();
    await issue(h, 'new_device');

    const result = await revokeReattachmentLink(h.deps, ADMIN_ISSUER, 'link-1');

    expect(result).toEqual({ ok: true, value: { id: 'link-1' } });
    expect(h.links[0]?.revokedAt).toEqual(NOW);
    expect(h.writes.slice(1)).toEqual([
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'member', memberId: ADMIN },
          action: 'reattachment.revoke',
          details: { linkId: 'link-1' },
        },
      },
    ]);
  });

  it('la commande de secours peut révoquer, sous l’acteur `cli`', async () => {
    const h = reattachmentHarness();
    await issue(h, 'new_device');

    const result = await revokeReattachmentLink(h.deps, CLI_ISSUER, 'link-1');

    expect(result).toEqual({ ok: true, value: { id: 'link-1' } });
    expect(h.writes.at(-1)).toMatchObject({ audit: { actor: { kind: 'cli' } } });
  });
});

describe('revokeReattachmentLink : refus', () => {
  it('refuse un lien déjà révoqué, déjà consommé ou inconnu, sans audit', async () => {
    const h = reattachmentHarness();
    await issue(h, 'new_device');
    await issue(h, 'new_device');
    await revokeReattachmentLink(h.deps, ADMIN_ISSUER, 'link-1');
    const consumed = h.links[1];
    if (consumed !== undefined) {
      consumed.consumedAt = NOW;
    }
    const writesBefore = h.writes.length;

    expect(await revokeReattachmentLink(h.deps, ADMIN_ISSUER, 'link-1')).toEqual({
      ok: false,
      error: 'already-revoked',
    });
    expect(await revokeReattachmentLink(h.deps, ADMIN_ISSUER, 'link-2')).toEqual({
      ok: false,
      error: 'already-consumed',
    });
    expect(await revokeReattachmentLink(h.deps, ADMIN_ISSUER, 'link-9')).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(h.writes).toHaveLength(writesBefore);
  });

  it('refuse un membre qui n’est pas admin, sans transaction', async () => {
    const h = reattachmentHarness();
    await issue(h, 'new_device');
    const opened = h.transactions.opened;

    const result = await revokeReattachmentLink(
      h.deps,
      { kind: 'member', actor: { memberId: BOB, role: 'admin' } },
      'link-1',
    );

    expect(result).toEqual({ ok: false, error: 'not-admin' });
    expect(h.transactions.opened).toBe(opened);
    expect(h.links[0]?.revokedAt).toBeUndefined();
  });
});
