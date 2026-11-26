import { describe, expect, it } from 'vitest';
import {
  ADMIN,
  ADMIN_ACTOR,
  INPUT,
  MEMBER,
  NOW,
  enrol,
  hexHash,
  invitationHarness,
  issue,
} from '../../../../test/support/invitation-harness.ts';
import { createInvitation, listInvitations, revokeInvitation } from './invitations.ts';

const CODE_FORMAT =
  /^INV-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/u;

describe('createInvitation : succès', () => {
  it('stocke le condensat du code, une échéance à 7 jours et l’audit, en une transaction', async () => {
    const h = invitationHarness();

    const created = await createInvitation(h.deps, ADMIN_ACTOR, {
      emailLabel: ' bob@example.test ',
      displayName: ' Bob ',
    });

    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const { id, code, expiresAt } = created.value;
    expect(id).toBe('invitation-1');
    expect(code).toMatch(CODE_FORMAT);
    expect(expiresAt.toString()).toBe('2026-06-08T12:00:00Z');
    expect(h.transactions.opened).toBe(1);
    expect(h.stored).toEqual([
      {
        id: 'invitation-1',
        hash: hexHash(code),
        emailLabel: 'bob@example.test',
        displayName: 'Bob',
        createdBy: ADMIN,
        createdAt: NOW,
        expiresAt,
        revokedAt: undefined,
        consumedAt: undefined,
      },
    ]);
    expect(h.writes).toEqual([
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'member', memberId: ADMIN },
          action: 'invitation.create',
          details: { invitationId: 'invitation-1', emailLabel: 'bob@example.test' },
        },
      },
    ]);
  });

  it('ne stocke ni ne journalise jamais le code en clair', async () => {
    const h = invitationHarness();

    const code = await issue(h);

    const body = code.slice(4);
    for (const dump of [JSON.stringify(h.stored), JSON.stringify(h.writes)]) {
      expect(dump).not.toContain(code);
      expect(dump).not.toContain(body);
      expect(dump).not.toContain(body.replaceAll('-', ''));
    }
  });

  it('tire un code différent à chaque invitation', async () => {
    const h = invitationHarness();

    const first = await issue(h);
    const second = await issue(h, { emailLabel: 'carl@example.test', displayName: 'Carl' });

    expect(first).not.toBe(second);
  });
});

describe('createInvitation : refus', () => {
  const NOT_ADMINS = [
    ['un membre simple', MEMBER],
    ['un admin révoqué', 'revoked-admin'],
    ['un inconnu', '01900000-0000-7000-8000-00000000ffff'],
  ] as const;

  it.each(NOT_ADMINS)('refuse %s, sans transaction ni écriture', async (_name, memberId) => {
    const h = invitationHarness();

    const result = await createInvitation(h.deps, { memberId, role: 'admin' }, INPUT);

    expect(result).toEqual({ ok: false, error: 'not-admin' });
    expect(h.transactions.opened).toBe(0);
    expect(h.stored).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('relit le rôle en base : un `Principal` qui se dit admin ne suffit pas', async () => {
    const h = invitationHarness();

    const result = await createInvitation(h.deps, { memberId: MEMBER, role: 'admin' }, INPUT);

    expect(result).toEqual({ ok: false, error: 'not-admin' });
  });

  it('refuse d’abord l’acteur, puis la saisie', async () => {
    const h = invitationHarness();

    const result = await createInvitation(
      h.deps,
      { memberId: MEMBER, role: 'member' },
      { emailLabel: '', displayName: '' },
    );

    expect(result).toEqual({ ok: false, error: 'not-admin' });
  });

  it.each([
    [
      'un nom affiché vide',
      { emailLabel: 'bob@example.test', displayName: '  ' },
      'invalid-display-name',
    ],
    ['un email sans arobase', { emailLabel: 'bob', displayName: 'Bob' }, 'invalid-email'],
    ['un email trop court', { emailLabel: 'a@', displayName: 'Bob' }, 'invalid-email'],
  ] as const)('refuse %s, sans transaction', async (_name, input, error) => {
    const h = invitationHarness();

    const result = await createInvitation(h.deps, ADMIN_ACTOR, input);

    expect(result).toEqual({ ok: false, error });
    expect(h.transactions.opened).toBe(0);
    expect(h.stored).toEqual([]);
  });

  it('refuse une étiquette déjà portée par un membre, sans invitation ni audit', async () => {
    const h = invitationHarness({ takenEmail: 'bob@example.test' });

    const result = await createInvitation(h.deps, ADMIN_ACTOR, INPUT);

    expect(result).toEqual({ ok: false, error: 'email-taken' });
    expect(h.stored).toEqual([]);
    expect(h.writes).toEqual([]);
  });
});

describe('listInvitations', () => {
  it('rend l’état courant de chaque invitation, sans code ni condensat', async () => {
    const h = invitationHarness();
    const usable = await issue(h, { emailLabel: 'a@example.test', displayName: 'A' });
    await issue(h, { emailLabel: 'b@example.test', displayName: 'B' });
    await issue(h, { emailLabel: 'c@example.test', displayName: 'C' });
    await issue(h, { emailLabel: 'd@example.test', displayName: 'D' });
    await enrol(h, usable);
    await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-2');
    h.clock.advance({ hours: 7 * 24 });

    const listed = await listInvitations(h.deps);

    expect(listed.map((entry) => [entry.id, entry.state])).toEqual([
      ['invitation-4', 'expired'],
      ['invitation-3', 'expired'],
      ['invitation-2', 'revoked'],
      ['invitation-1', 'consumed'],
    ]);
    expect(Object.keys(listed[0] ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'createdAt',
      'displayName',
      'emailLabel',
      'expiresAt',
      'id',
      'state',
    ]);
    expect(JSON.stringify(listed)).not.toContain(usable);
  });

  it('rend `usable` avant l’échéance', async () => {
    const h = invitationHarness();
    await issue(h);

    const listed = await listInvitations(h.deps);

    expect(listed).toEqual([
      {
        id: 'invitation-1',
        emailLabel: 'bob@example.test',
        displayName: 'Bob',
        createdAt: NOW,
        expiresAt: NOW.add({ hours: 7 * 24 }),
        state: 'usable',
      },
    ]);
  });
});

describe('revokeInvitation', () => {
  it('révoque et écrit l’audit dans la même transaction', async () => {
    const h = invitationHarness();
    await issue(h);
    h.writes.length = 0;
    h.transactions.opened = 0;

    const result = await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-1');

    expect(result).toEqual({ ok: true, value: { id: 'invitation-1' } });
    expect(h.transactions.opened).toBe(1);
    expect(h.stored[0]?.revokedAt).toBe(NOW);
    expect(h.writes).toEqual([
      {
        audit: {
          occurredAt: NOW.toString(),
          actor: { kind: 'member', memberId: ADMIN },
          action: 'invitation.revoke',
          details: { invitationId: 'invitation-1' },
        },
      },
    ]);
  });

  it('refuse un acteur non admin, sans rien révoquer', async () => {
    const h = invitationHarness();
    await issue(h);

    const result = await revokeInvitation(
      h.deps,
      { memberId: MEMBER, role: 'member' },
      'invitation-1',
    );

    expect(result).toEqual({ ok: false, error: 'not-admin' });
    expect(h.stored[0]?.revokedAt).toBeUndefined();
  });

  it('refuse une invitation inconnue, sans audit', async () => {
    const h = invitationHarness();

    const result = await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-9');

    expect(result).toEqual({ ok: false, error: 'not-found' });
    expect(h.writes).toEqual([]);
  });

  it('refuse une invitation déjà consommée, sans audit supplémentaire', async () => {
    const h = invitationHarness();
    await enrol(h, await issue(h));
    const before = h.writes.length;

    const result = await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-1');

    expect(result).toEqual({ ok: false, error: 'already-consumed' });
    expect(h.stored[0]?.revokedAt).toBeUndefined();
    expect(h.writes).toHaveLength(before);
  });

  it('refuse une invitation déjà révoquée, sans audit supplémentaire', async () => {
    const h = invitationHarness();
    await issue(h);
    await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-1');
    const before = h.writes.length;

    const result = await revokeInvitation(h.deps, ADMIN_ACTOR, 'invitation-1');

    expect(result).toEqual({ ok: false, error: 'already-revoked' });
    expect(h.writes).toHaveLength(before);
  });
});
