import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type {
  GovernanceUnitOfWork,
  IdentityTransaction,
  NewPasskey,
  ReattachmentUnitOfWork,
  UnitOfWork,
} from '../../application/ports.ts';
import { createAuditStore } from './audit-store.ts';
import { createInvitationStore } from './invitation-store.ts';
import { createMemberGovernanceStore } from './member-governance-store.ts';
import { createReattachmentStore } from './reattachment-store.ts';
import type { IdentityTables } from './tables.ts';

/** Ajoute une passkey active au membre, dans la transaction de `trx`. */
async function insertPasskey(trx: Kysely<unknown>, passkey: NewPasskey): Promise<void> {
  await trx
    .$extendTables<IdentityTables>()
    .insertInto('prosperity.passkeys')
    .values({
      credential_id: passkey.credentialId,
      member_id: passkey.memberId,
      public_key: passkey.publicKey,
      counter: passkey.counter,
      transports: [...passkey.transports],
      backed_up: passkey.backedUp,
      device_type: passkey.deviceType,
      created_at: passkey.createdAt.toString(),
      last_used_at: null,
      disabled_at: null,
    })
    .execute();
}

/** Écritures d'identité liées à une transaction Kysely ; requêtes paramétrées seulement. */
function bindTransaction(trx: Kysely<unknown>): IdentityTransaction {
  const tables = trx.$extendTables<IdentityTables>();
  return {
    async createHousehold({ name, initializedAt }) {
      // Clé primaire singleton : `ON CONFLICT DO NOTHING` attend la fin d'une insertion concurrente
      // non validée, puis ne rend aucune ligne si celle-ci a abouti.
      const row = await tables
        .insertInto('prosperity.household')
        .values({ name, initialized_at: initializedAt.toString() })
        .onConflict((conflict) => conflict.doNothing())
        .returning('id')
        .executeTakeFirst();
      return row !== undefined;
    },
    async createMember({ id, displayName, email, role, createdAt }) {
      await tables
        .insertInto('prosperity.members')
        .values({
          id,
          display_name: displayName,
          email,
          role,
          created_at: createdAt.toString(),
          revoked_at: null,
        })
        .execute();
    },
    addPasskey: (passkey) => insertPasskey(trx, passkey),
    audit: createAuditStore(trx),
    invitations: createInvitationStore(trx),
  };
}

/**
 * Unité de travail d'identité : `transact(work)` ouvre une transaction, passe à `work` des dépôts
 * liés à elle et la valide si `work` aboutit, l'annule s'il lève.
 */
export function createIdentityUnitOfWork(db: Kysely<unknown>): UnitOfWork {
  return {
    async reserveMemberId() {
      const result = await sql<{ id: string }>`SELECT uuidv7() AS id`.execute(db);
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('uuidv7() n’a rendu aucune ligne');
      }
      return row.id;
    },
    transact: (work) => db.transaction().execute((trx) => work(bindTransaction(trx))),
  };
}

/**
 * Unité de travail de gouvernance (révocation, promotion) : le store et l'audit partagent la même
 * transaction, validée si `work` aboutit, annulée s'il lève. Un refus rendu sans lever valide donc
 * une transaction qui n'a rien écrit.
 */
export function createGovernanceUnitOfWork(db: Kysely<unknown>): GovernanceUnitOfWork {
  return {
    transact: (work) =>
      db
        .transaction()
        .execute((trx) =>
          work({ members: createMemberGovernanceStore(trx), audit: createAuditStore(trx) }),
        ),
  };
}

/**
 * Unité de travail du rattachement (nouvel appareil, réactivation) : le lien, la passkey ajoutée et
 * l'audit partagent la même transaction, validée si `work` aboutit, annulée s'il lève.
 */
export function createReattachmentUnitOfWork(db: Kysely<unknown>): ReattachmentUnitOfWork {
  return {
    transact: (work) =>
      db.transaction().execute((trx) =>
        work({
          reattachments: createReattachmentStore(trx),
          addPasskey: (passkey) => insertPasskey(trx, passkey),
          audit: createAuditStore(trx),
        }),
      ),
  };
}
