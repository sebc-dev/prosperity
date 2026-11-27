import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import {
  checkReattachmentCode,
  createGovernanceUnitOfWork,
  issueReattachmentLink,
  redeemReattachmentLink,
  revokeMember,
  revokeReattachmentLink,
} from '../src/modules/identity/public.ts';
import { newAuthenticator } from './support/invitation-fixture.ts';
import {
  auditActions,
  enrolWithLink,
  issueLink,
  passkeysOf,
  withReattachmentFixture,
} from './support/reattachment-fixture.ts';
import type { ReattachmentFixture } from './support/reattachment-fixture.ts';

const UNUSABLE = { ok: false, error: 'invitation-unusable' };

async function memberRow(db: Kysely<unknown>, id: string) {
  const result = await sql<{ status: string; revoked_at: Date | null; role: string }>`
    SELECT status, revoked_at, role FROM prosperity.members WHERE id = ${id}`.execute(db);
  return result.rows[0];
}

/** Révoque Bob (par l'admin du fixture) : passkeys désactivées, jetons supprimés. */
async function revokeBob(fixture: ReattachmentFixture): Promise<void> {
  const governance = { unitOfWork: createGovernanceUnitOfWork(fixture.app), clock: fixture.clock };
  const admin = { memberId: fixture.adminId, role: 'admin' } as const;
  const revoked = await revokeMember(governance, admin, fixture.memberId);
  expect(revoked.ok).toBe(true);
  fixture.clock.advance({ minutes: 1 });
}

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
      expect(await memberRow(fixture.app, fixture.memberId)).toMatchObject({
        role: 'member',
        status: 'active',
      });
      expect(await auditActions(fixture.app)).toEqual([
        'reattachment.issue',
        'reattachment.consume',
      ]);
    });
  });

  it('[reattachment:hash-only] seul le SHA-256 du code est stocké, jamais le code', async () => {
    await withReattachmentFixture(async (fixture) => {
      const link = await issueLink(fixture, 'new_device');

      const rows = await sql<Record<string, unknown>>`
        SELECT * FROM prosperity.reattachment_links`.execute(fixture.app);

      expect(rows.rows).toHaveLength(1);
      const hash = createHash('sha256').update(link.code, 'utf8').digest();
      expect(rows.rows[0]?.['code_hash']).toEqual(hash);
      expect(rows.rows[0]).toMatchObject({
        member_id: fixture.memberId,
        issued_by: fixture.adminId,
        issued_via: 'admin_page',
        purpose: 'new_device',
        consumed_at: null,
        revoked_at: null,
      });
      const audit = await sql`SELECT details FROM prosperity.audit_log`.execute(fixture.app);
      const stored = JSON.stringify([rows.rows, audit.rows]);
      expect(stored).not.toContain(link.code);
      expect(stored).not.toContain(link.code.slice(4, 8));
    });
  });
});

describe('réactivation contre PostgreSQL', () => {
  it('[reattachment:reactivation] remet le membre en activité sans rendre ses anciennes passkeys', async () => {
    await withReattachmentFixture(async (fixture) => {
      await revokeBob(fixture);
      expect(await memberRow(fixture.app, fixture.memberId)).toMatchObject({ status: 'revoked' });
      const link = await issueLink(fixture, 'reactivation');

      const redeemed = await enrolWithLink(fixture, link.code);

      expect(redeemed).toEqual({ ok: true, value: { memberId: fixture.memberId } });
      const member = await memberRow(fixture.app, fixture.memberId);
      expect(member).toEqual({ status: 'active', revoked_at: null, role: 'member' });
      const passkeys = await passkeysOf(fixture.app, fixture.memberId);
      expect(passkeys).toHaveLength(2);
      expect(passkeys[0]?.credential_id).toBe(fixture.existing.credentialId);
      expect(passkeys[0]?.disabled_at).not.toBeNull();
      expect(passkeys[1]?.disabled_at).toBeNull();
      expect(await auditActions(fixture.app)).toEqual([
        'member.revoke',
        'reattachment.issue',
        'reattachment.consume',
        'member.reactivate',
      ]);
    });
  });

  it('[reattachment:purpose] un lien ne s’émet que pour l’état du membre qui lui correspond', async () => {
    await withReattachmentFixture(async (fixture) => {
      const admin = {
        kind: 'member',
        actor: { memberId: fixture.adminId, role: 'admin' },
      } as const;
      const active = await issueReattachmentLink(fixture.reattach, admin, fixture.memberId, {
        purpose: 'reactivation',
      });
      await revokeBob(fixture);
      const revoked = await issueReattachmentLink(fixture.reattach, admin, fixture.memberId, {
        purpose: 'new_device',
      });

      expect(active).toEqual({ ok: false, error: 'member-active' });
      expect(revoked).toEqual({ ok: false, error: 'member-revoked' });
      expect(await auditActions(fixture.app)).toEqual(['member.revoke']);
    });
  });
});

describe('membre révoqué après l’émission contre PostgreSQL', () => {
  it('[reattachment:revoked-after-issue] un membre révoqué après l’émission ne reçoit pas de passkey', async () => {
    await withReattachmentFixture(async (fixture) => {
      const link = await issueLink(fixture, 'new_device');
      const checked = await checkReattachmentCode(fixture.reattach, link.code);
      if (!checked.ok) {
        throw new Error(`code refusé : ${checked.error}`);
      }
      const response = newAuthenticator(fixture).register(checked.value);
      await revokeBob(fixture);

      const result = await redeemReattachmentLink(fixture.reattach, response, fixture.origin);

      expect(result).toEqual(UNUSABLE);
      const passkeys = await passkeysOf(fixture.app, fixture.memberId);
      expect(passkeys.map((row) => row.disabled_at !== null)).toEqual([true]);
      expect(await memberRow(fixture.app, fixture.memberId)).toMatchObject({ status: 'revoked' });
    });
  });
});

describe('refus des liens inutilisables contre PostgreSQL', () => {
  it('[reattachment:unusable] consommé, expiré (25 h), révoqué ou inconnu : la même erreur', async () => {
    await withReattachmentFixture(async (fixture) => {
      const expired = await issueLink(fixture, 'new_device');
      fixture.clock.advance({ hours: 25 });
      const revoked = await issueLink(fixture, 'new_device');
      const consumed = await issueLink(fixture, 'new_device');
      const admin = {
        kind: 'member',
        actor: { memberId: fixture.adminId, role: 'admin' },
      } as const;
      expect(await revokeReattachmentLink(fixture.reattach, admin, revoked.id)).toEqual({
        ok: true,
        value: { id: revoked.id },
      });
      expect((await enrolWithLink(fixture, consumed.code)).ok).toBe(true);

      const results = [];
      for (const code of [expired.code, revoked.code, consumed.code, 'ATT-0000-0000-0000-0000']) {
        results.push(await enrolWithLink(fixture, code));
      }

      for (const result of results) {
        expect(result).toEqual(UNUSABLE);
      }
      expect(await passkeysOf(fixture.app, fixture.memberId)).toHaveLength(2);
      expect(await auditActions(fixture.app)).toContain('reattachment.revoke');
    });
  });
});

describe('concurrence et passkey refusée contre PostgreSQL', () => {
  it('[reattachment:race] deux consommations simultanées ne rendent qu’une passkey', async () => {
    await withReattachmentFixture(async (fixture) => {
      const link = await issueLink(fixture, 'new_device');
      const responses = [];
      for (const authenticator of [newAuthenticator(fixture), newAuthenticator(fixture)]) {
        const checked = await checkReattachmentCode(fixture.reattach, link.code);
        if (!checked.ok) {
          throw new Error(`code refusé : ${checked.error}`);
        }
        responses.push(authenticator.register(checked.value));
      }

      const results = await Promise.all(
        responses.map((response) =>
          redeemReattachmentLink(fixture.reattach, response, fixture.origin),
        ),
      );

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([UNUSABLE]);
      expect(await passkeysOf(fixture.app, fixture.memberId)).toHaveLength(2);
      const consumes = (await auditActions(fixture.app)).filter(
        (action) => action === 'reattachment.consume',
      );
      expect(consumes).toHaveLength(1);
    });
  });

  it('[reattachment:passkey-fails] une passkey refusée ne consomme rien et le lien reste utilisable', async () => {
    await withReattachmentFixture(async (fixture) => {
      const link = await issueLink(fixture, 'new_device');
      const elsewhere = newAuthenticator({
        rpId: fixture.rpId,
        origin: 'https://autre-origine.test',
      });

      const refused = await enrolWithLink(fixture, link.code, elsewhere);

      expect(refused).toEqual({ ok: false, error: 'verification-failed' });
      expect(await passkeysOf(fixture.app, fixture.memberId)).toHaveLength(1);
      expect((await enrolWithLink(fixture, link.code)).ok).toBe(true);
    });
  });
});

describe('garanties de la base contre PostgreSQL', () => {
  it('[reattachment:cli] la commande de secours émet sans membre émetteur ; la base lie origine et émetteur', async () => {
    await withReattachmentFixture(async (fixture) => {
      const issued = await issueReattachmentLink(
        fixture.reattach,
        { kind: 'cli' },
        fixture.memberId,
        { purpose: 'new_device', hours: 1 },
      );

      expect(issued.ok).toBe(true);
      const row = await sql<{ issued_by: string | null; issued_via: string; a: Date; b: Date }>`
        SELECT issued_by, issued_via, created_at AS a, expires_at AS b
        FROM prosperity.reattachment_links`.execute(fixture.app);
      expect(row.rows[0]).toMatchObject({ issued_by: null, issued_via: 'cli' });
      expect((row.rows[0]?.b.getTime() ?? 0) - (row.rows[0]?.a.getTime() ?? 0)).toBe(3_600_000);
      const audit = await sql<{ actor_kind: string; actor_member_id: string | null }>`
        SELECT actor_kind, actor_member_id FROM prosperity.audit_log`.execute(fixture.app);
      expect(audit.rows).toEqual([{ actor_kind: 'cli', actor_member_id: null }]);
      const bad = sql`INSERT INTO prosperity.reattachment_links
        (code_hash, member_id, issued_by, issued_via, purpose, created_at, expires_at)
        VALUES (decode(repeat('cd', 32), 'hex'), ${fixture.memberId}, ${fixture.adminId}, 'cli',
          'new_device', now(), now() + interval '1 hour')`;
      await expect(bad.execute(fixture.app)).rejects.toThrow(/issuer_matches_origin/);
    });
  });
});

describe('voie unique d’ajout contre PostgreSQL', () => {
  it('[reattachment:no-free-add] ni un membre simple ni un défi d’enrôlement ordinaire n’ajoutent de passkey', async () => {
    await withReattachmentFixture(async (fixture) => {
      const self = {
        kind: 'member',
        actor: { memberId: fixture.memberId, role: 'admin' },
      } as const;

      const issued = await issueReattachmentLink(fixture.reattach, self, fixture.memberId, {
        purpose: 'new_device',
      });
      const options = await fixture.reattach.ceremonies.registrationOptions({
        memberId: fixture.memberId,
        userName: 'bob@example.test',
        displayName: 'Bob',
        existingCredentialIds: [],
      });
      await fixture.reattach.challenges.save({
        challenge: options.challenge,
        purpose: 'registration',
        context: { memberId: fixture.memberId },
        expiresAt: fixture.clock.now().add({ minutes: 5 }),
      });
      const response = newAuthenticator(fixture).register(options);
      const added = await redeemReattachmentLink(fixture.reattach, response, fixture.origin);

      expect(issued).toEqual({ ok: false, error: 'not-admin' });
      expect(added).toEqual({ ok: false, error: 'challenge-invalid' });
      expect(await passkeysOf(fixture.app, fixture.memberId)).toHaveLength(1);
      expect(await auditActions(fixture.app)).toEqual([]);
    });
  });
});
