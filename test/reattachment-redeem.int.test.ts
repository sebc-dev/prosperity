import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import {
  auditActions,
  enrolWithLink,
  issueLink,
  passkeysOf,
  withReattachmentFixture,
} from './support/reattachment-fixture.ts';

describe('rattachement contre PostgreSQL', () => {
  it('[reattachment:tracer] un lien de l’admin ajoute une seconde passkey au même membre', async () => {
    await withReattachmentFixture(async (fixture) => {
      const link = await issueLink(fixture, 'new_device');
      expect(link.code).toMatch(/^ATT(-[0-9A-HJKMNP-TV-Z]{4}){4}$/u);

      const redeemed = await enrolWithLink(fixture, link.code);

      expect(redeemed).toEqual({ ok: true, value: { memberId: fixture.memberId } });
      const passkeys = await passkeysOf(fixture.app, fixture.memberId);
      expect(passkeys).toHaveLength(2);
      expect(passkeys.map((row) => row.disabled_at)).toEqual([null, null]);
      expect(passkeys[0]?.credential_id).toBe(fixture.existing.credentialId);
      const member = await fixture.deps.directory.findActiveMember(fixture.memberId);
      expect(member).toMatchObject({ id: fixture.memberId, role: 'member', displayName: 'Bob' });
      const members = await sql<{
        n: number;
      }>`SELECT count(*)::int AS n FROM prosperity.members`.execute(fixture.app);
      expect(members.rows[0]?.n).toBe(2);
      expect(await auditActions(fixture.app)).toEqual([
        'reattachment.issue',
        'reattachment.consume',
      ]);
    });
  });
});
