import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import {
  checkReattachmentCode,
  createMemberPasskeys,
  createReattachmentStore,
  createReattachmentUnitOfWork,
  issueReattachmentLink,
  redeemReattachmentLink,
} from '../../src/modules/identity/public.ts';
import type {
  CheckReattachmentError,
  RedeemReattachmentError,
  ReattachmentDeps,
} from '../../src/modules/identity/public.ts';
import type { Result } from '../../src/shared/result.ts';
import { newAuthenticator, withInvitationFixture } from './invitation-fixture.ts';
import type { InvitationFixture } from './invitation-fixture.ts';
import { seedMember, seedPasskey } from './members.ts';
import type { VirtualAuthenticator } from './virtual-authenticator.ts';

/** Fixture des invitations, avec un membre actif `Bob` (une passkey) et les services de rattachement. */
export interface ReattachmentFixture extends InvitationFixture {
  readonly reattach: ReattachmentDeps;
  readonly memberId: string;
  /** Authentificateur de la passkey que Bob possède déjà. */
  readonly existing: VirtualAuthenticator;
}

export async function withReattachmentFixture(
  run: (fixture: ReattachmentFixture) => Promise<void>,
): Promise<void> {
  await withInvitationFixture(async (base) => {
    const memberId = await seedMember(base.owner, {
      displayName: 'Bob',
      email: 'bob@example.test',
      role: 'member',
    });
    const existing = newAuthenticator(base);
    await seedPasskey(base.owner, memberId, existing);
    await run({
      ...base,
      memberId,
      existing,
      reattach: {
        ceremonies: base.deps.ceremonies,
        challenges: base.deps.challenges,
        directory: base.deps.directory,
        passkeys: createMemberPasskeys(base.app),
        reattachments: createReattachmentStore(base.app),
        unitOfWork: createReattachmentUnitOfWork(base.app),
        clock: base.clock,
      },
    });
  });
}

/** Émet un lien par l'admin du fixture ; lève si l'émission est refusée. */
export async function issueLink(
  fixture: ReattachmentFixture,
  purpose: 'new_device' | 'reactivation',
  hours?: number,
) {
  const issuer = {
    kind: 'member',
    actor: { memberId: fixture.adminId, role: 'admin' },
  } as const;
  const issued = await issueReattachmentLink(fixture.reattach, issuer, fixture.memberId, {
    purpose,
    ...(hours === undefined ? {} : { hours }),
  });
  if (!issued.ok) {
    throw new Error(`lien refusé : ${issued.error}`);
  }
  return issued.value;
}

/** Contrôle puis consomme `code` avec un authentificateur neuf (ou `authenticator`). */
export async function enrolWithLink(
  fixture: ReattachmentFixture,
  code: string,
  authenticator = newAuthenticator(fixture),
): Promise<
  Result<{ readonly memberId: string }, CheckReattachmentError | RedeemReattachmentError>
> {
  const checked = await checkReattachmentCode(fixture.reattach, code);
  if (!checked.ok) {
    return checked;
  }
  return redeemReattachmentLink(
    fixture.reattach,
    authenticator.register(checked.value),
    fixture.origin,
  );
}

export interface PasskeyRow {
  readonly member_id: string;
  readonly credential_id: string;
  readonly disabled_at: Date | null;
}

export async function passkeysOf(db: Kysely<unknown>, memberId: string): Promise<PasskeyRow[]> {
  const result = await sql<PasskeyRow>`SELECT member_id, credential_id, disabled_at
    FROM prosperity.passkeys WHERE member_id = ${memberId} ORDER BY created_at, id`.execute(db);
  return result.rows;
}

export async function auditActions(db: Kysely<unknown>): Promise<string[]> {
  const result = await sql<{
    action: string;
  }>`SELECT action FROM prosperity.audit_log ORDER BY occurred_at, id`.execute(db);
  return result.rows.map((row) => row.action);
}
