import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import {
  checkCode,
  createInvitation,
  listInvitations,
  redeemInvitation,
  revokeInvitation,
} from '../src/modules/identity/public.ts';
import { createVirtualAuthenticator } from './support/virtual-authenticator.ts';
import {
  count,
  enrolWithCode,
  newAuthenticator,
  withInvitationFixture,
} from './support/invitation-fixture.ts';
import type { InvitationFixture } from './support/invitation-fixture.ts';

async function invitationRows(db: Kysely<unknown>) {
  const result = await sql<Record<string, unknown>>`SELECT * FROM prosperity.invitations`.execute(
    db,
  );
  return result.rows;
}

async function auditRows(db: Kysely<unknown>) {
  const result = await sql<{
    action: string;
    actor_kind: string;
    actor_member_id: string | null;
    target_member_id: string | null;
  }>`SELECT action, actor_kind, actor_member_id, target_member_id
    FROM prosperity.audit_log ORDER BY occurred_at, id`.execute(db);
  return result.rows;
}

function adminActor(fixture: InvitationFixture) {
  return { memberId: fixture.adminId, role: 'admin' } as const;
}

async function membersByEmail(db: Kysely<unknown>, email: string): Promise<number> {
  const result = await sql<{
    n: number;
  }>`SELECT count(*)::int AS n FROM prosperity.members WHERE email = ${email}`.execute(db);
  return result.rows[0]?.n ?? 0;
}

/** Crée une invitation par l'admin du fixture et rend son code, rendu une seule fois. */
async function invite(fixture: InvitationFixture, emailLabel = 'bob@example.test') {
  const created = await createInvitation(fixture.deps, adminActor(fixture), {
    emailLabel,
    displayName: 'Bob',
  });
  if (!created.ok) {
    throw new Error(`invitation refusée : ${created.error}`);
  }
  return created.value;
}

describe('invitation contre PostgreSQL', () => {
  it('[invitation:tracer] de l’invitation créée par un admin au nouveau membre en base', async () => {
    await withInvitationFixture(async (fixture) => {
      const invitation = await invite(fixture);
      expect(invitation.code).toMatch(/^INV(-[0-9A-HJKMNP-TV-Z]{4}){4}$/u);

      const redeemed = await enrolWithCode(fixture, invitation.code);
      expect(redeemed.ok).toBe(true);
      if (!redeemed.ok) {
        return;
      }

      const member = await fixture.deps.directory.findActiveMember(redeemed.value.memberId);
      expect(member).toMatchObject({
        displayName: 'Bob',
        email: 'bob@example.test',
        role: 'member',
      });
      expect(await count(fixture.app, 'passkeys')).toBe(1);
      expect(await listInvitations(fixture.deps)).toEqual([
        {
          id: invitation.id,
          emailLabel: 'bob@example.test',
          displayName: 'Bob',
          createdAt: fixture.clock.now(),
          expiresAt: invitation.expiresAt,
          state: 'consumed',
        },
      ]);
      expect(await auditRows(fixture.app)).toEqual([
        {
          action: 'invitation.create',
          actor_kind: 'member',
          actor_member_id: fixture.adminId,
          target_member_id: null,
        },
        {
          action: 'invitation.consume',
          actor_kind: 'member',
          actor_member_id: redeemed.value.memberId,
          target_member_id: redeemed.value.memberId,
        },
      ]);
    });
  });
});

describe('stockage des codes contre PostgreSQL', () => {
  it('[invitation:hash-only] seul le SHA-256 du code canonique est stocké, jamais le code', async () => {
    await withInvitationFixture(async (fixture) => {
      const invitation = await invite(fixture);

      const rows = await invitationRows(fixture.app);

      expect(rows).toHaveLength(1);
      const hash = createHash('sha256').update(invitation.code, 'utf8').digest();
      expect(rows[0]?.['code_hash']).toEqual(hash);
      const serialized = JSON.stringify(rows);
      expect(serialized).not.toContain(invitation.code);
      expect(serialized).not.toContain(invitation.code.slice(4).replaceAll('-', ''));
      const auditDetails = await sql<{
        details: unknown;
      }>`SELECT details FROM prosperity.audit_log WHERE action = 'invitation.create'`.execute(
        fixture.app,
      );
      expect(JSON.stringify(auditDetails.rows)).not.toContain(invitation.code.slice(4, 8));
      expect(rows[0]).toMatchObject({
        role: 'member',
        email_label: 'bob@example.test',
        display_name: 'Bob',
        created_by: fixture.adminId,
        consumed_at: null,
        revoked_at: null,
      });
    });
  });
});

const UNUSABLE = { ok: false, error: 'invitation-unusable' };

async function consumedAt(db: Kysely<unknown>, id: string): Promise<unknown> {
  const result = await sql<{
    consumed_at: Date | null;
  }>`SELECT consumed_at FROM prosperity.invitations WHERE id = ${id}`.execute(db);
  return result.rows[0]?.consumed_at;
}

describe('refus des invitations inutilisables contre PostgreSQL', () => {
  it('[invitation:unusable] expirée, révoquée, consommée ou inconnue : la même erreur, sans nouveau membre', async () => {
    await withInvitationFixture(async (fixture) => {
      const expired = await invite(fixture, 'expired@example.test');
      fixture.clock.advance({ hours: 7 * 24 });
      const revoked = await invite(fixture, 'revoked@example.test');
      const consumed = await invite(fixture, 'consumed@example.test');
      expect(await revokeInvitation(fixture.deps, adminActor(fixture), revoked.id)).toEqual({
        ok: true,
        value: { id: revoked.id },
      });
      expect((await enrolWithCode(fixture, consumed.code)).ok).toBe(true);

      const results = [];
      for (const code of [expired.code, revoked.code, consumed.code, 'INV-0000-0000-0000-0000']) {
        results.push(await enrolWithCode(fixture, code));
      }

      for (const result of results) {
        expect(result).toEqual(UNUSABLE);
      }
      expect(await count(fixture.app, 'members')).toBe(2);
      expect(await count(fixture.app, 'passkeys')).toBe(1);
      expect(await consumedAt(fixture.app, expired.id)).toBeNull();
      expect(await consumedAt(fixture.app, revoked.id)).toBeNull();
    });
  });

  it('[invitation:boundary] utilisable une milliseconde avant l’échéance, inutilisable à 7 jours pile', async () => {
    await withInvitationFixture(async (fixture) => {
      const last = await invite(fixture, 'last@example.test');
      const late = await invite(fixture, 'late@example.test');
      fixture.clock.advance({ hours: 167, minutes: 59, seconds: 59, milliseconds: 999 });
      const authenticator = newAuthenticator(fixture);
      const checked = await checkCode(fixture.deps, late.code);
      if (!checked.ok) {
        throw new Error(`code refusé : ${checked.error}`);
      }
      const response = authenticator.register(checked.value);

      expect((await enrolWithCode(fixture, last.code)).ok).toBe(true);
      fixture.clock.advance({ milliseconds: 1 });
      const refused = await redeemInvitation(fixture.deps, response, fixture.origin);

      expect(refused).toEqual(UNUSABLE);
      expect(await count(fixture.app, 'members')).toBe(2);
      expect(await consumedAt(fixture.app, late.id)).toBeNull();
    });
  });
});

describe('consommation unique contre PostgreSQL', () => {
  it('[invitation:race] deux consommations simultanées ne créent qu’un membre', async () => {
    await withInvitationFixture(async (fixture) => {
      const { code, id } = await invite(fixture);
      const responses = [];
      for (const authenticator of [newAuthenticator(fixture), newAuthenticator(fixture)]) {
        const checked = await checkCode(fixture.deps, code);
        if (!checked.ok) {
          throw new Error(`code refusé : ${checked.error}`);
        }
        responses.push(authenticator.register(checked.value));
      }

      const results = await Promise.all(
        responses.map((response) => redeemInvitation(fixture.deps, response, fixture.origin)),
      );

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([UNUSABLE]);
      expect(await membersByEmail(fixture.app, 'bob@example.test')).toBe(1);
      expect(await count(fixture.app, 'members')).toBe(2);
      expect(await count(fixture.app, 'passkeys')).toBe(1);
      const consumes = (await auditRows(fixture.app)).filter(
        (row) => row.action === 'invitation.consume',
      );
      expect(consumes).toHaveLength(1);
      expect(await consumedAt(fixture.app, id)).not.toBeNull();
    });
  });

  it('[invitation:passkey-fails] une passkey refusée ne consomme rien et le code reste utilisable', async () => {
    await withInvitationFixture(async (fixture) => {
      const { code, id } = await invite(fixture);
      const elsewhere = createVirtualAuthenticator({
        rpId: fixture.rpId,
        origin: 'https://autre-origine.test',
      });

      const refused = await enrolWithCode(fixture, code, elsewhere);

      expect(refused).toEqual({ ok: false, error: 'verification-failed' });
      expect(await consumedAt(fixture.app, id)).toBeNull();
      expect(await count(fixture.app, 'members')).toBe(1);
      expect(await count(fixture.app, 'passkeys')).toBe(0);
      expect((await enrolWithCode(fixture, code)).ok).toBe(true);
      expect(await count(fixture.app, 'members')).toBe(2);
    });
  });
});

const INSERT_ROLE = (role: string) =>
  sql`INSERT INTO prosperity.invitations (code_hash, email_label, display_name, role, created_by, created_at, expires_at)
    SELECT decode(repeat('ab', 32), 'hex'), 'x@example.test', 'X', ${role}, id, now(), now() + interval '1 day'
    FROM prosperity.members LIMIT 1`;

describe('garanties de la base et de l’audit', () => {
  it('[invitation:role-fixed] aucune invitation ne peut porter un autre rôle que `member`', async () => {
    await withInvitationFixture(async (fixture) => {
      await expect(INSERT_ROLE('admin').execute(fixture.app)).rejects.toThrow(
        /invitations_role_check/,
      );
      await INSERT_ROLE('member').execute(fixture.app);
      expect(await count(fixture.app, 'invitations')).toBe(1);
    });
  });

  it('[invitation:revoke] la révocation écrit son audit ; consommée ou inconnue, elle est refusée', async () => {
    await withInvitationFixture(async (fixture) => {
      const pending = await invite(fixture, 'pending@example.test');
      const used = await invite(fixture, 'used@example.test');
      expect((await enrolWithCode(fixture, used.code)).ok).toBe(true);

      const revoked = await revokeInvitation(fixture.deps, adminActor(fixture), pending.id);
      const consumed = await revokeInvitation(fixture.deps, adminActor(fixture), used.id);
      const unknown = await revokeInvitation(fixture.deps, adminActor(fixture), 'pas-un-uuid');

      expect(revoked).toEqual({ ok: true, value: { id: pending.id } });
      expect(consumed).toEqual({ ok: false, error: 'already-consumed' });
      expect(unknown).toEqual({ ok: false, error: 'not-found' });
      const revokes = (await auditRows(fixture.app)).filter(
        (row) => row.action === 'invitation.revoke',
      );
      expect(revokes).toEqual([
        {
          action: 'invitation.revoke',
          actor_kind: 'member',
          actor_member_id: fixture.adminId,
          target_member_id: null,
        },
      ]);
    });
  });

  it('[invitation:not-admin] un membre simple ne crée ni ne révoque d’invitation', async () => {
    await withInvitationFixture(async (fixture) => {
      const pending = await invite(fixture);
      const redeemed = await enrolWithCode(fixture, pending.code);
      if (!redeemed.ok) {
        throw new Error(`enrôlement refusé : ${redeemed.error}`);
      }
      const member = { memberId: redeemed.value.memberId, role: 'admin' } as const;

      const created = await createInvitation(fixture.deps, member, {
        emailLabel: 'eve@example.test',
        displayName: 'Eve',
      });
      const revoked = await revokeInvitation(fixture.deps, member, pending.id);

      expect(created).toEqual({ ok: false, error: 'not-admin' });
      expect(revoked).toEqual({ ok: false, error: 'not-admin' });
      expect(await count(fixture.app, 'invitations')).toBe(1);
    });
  });
});
