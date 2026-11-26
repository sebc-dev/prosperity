import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { createInvitation } from '../src/modules/identity/public.ts';
import { count, enrolWithCode, withInvitationFixture } from './support/invitation-fixture.ts';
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

/** Crée une invitation par l'admin du fixture et rend son code, rendu une seule fois. */
async function invite(fixture: InvitationFixture, emailLabel = 'bob@example.test') {
  const created = await createInvitation(
    fixture.deps,
    { memberId: fixture.adminId, role: 'admin' },
    { emailLabel, displayName: 'Bob' },
  );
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
