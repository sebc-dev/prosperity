import { sql } from 'kysely';
import type { Kysely, Selectable } from 'kysely';
import type { InvitationRecord, InvitationStore } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

const UUID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Tables = Kysely<IdentityTables>;
type InvitationRow = Selectable<IdentityTables['prosperity.invitations']>;

function instantOf(value: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(value.getTime());
}

function optionalInstantOf(value: Date | null): Temporal.Instant | undefined {
  return value === null ? undefined : instantOf(value);
}

function recordOf(row: InvitationRow): InvitationRecord {
  return {
    id: row.id,
    emailLabel: row.email_label,
    displayName: row.display_name,
    createdBy: row.created_by,
    createdAt: instantOf(row.created_at),
    expiresAt: instantOf(row.expires_at),
    revokedAt: optionalInstantOf(row.revoked_at),
    consumedAt: optionalInstantOf(row.consumed_at),
  };
}

/** Écritures de création et de lecture. */
function readsAndCreate(
  tables: Tables,
): Pick<InvitationStore, 'create' | 'list' | 'findById' | 'findByCodeHash' | 'isEmailTaken'> {
  return {
    async create({ codeHash, emailLabel, displayName, createdBy, createdAt, expiresAt }) {
      return tables
        .insertInto('prosperity.invitations')
        .values({
          code_hash: codeHash,
          email_label: emailLabel,
          display_name: displayName,
          created_by: createdBy,
          created_at: createdAt.toString(),
          expires_at: expiresAt.toString(),
          revoked_at: null,
          revoked_by: null,
          consumed_at: null,
          consumed_by: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    },
    async list() {
      const rows = await tables
        .selectFrom('prosperity.invitations')
        .selectAll()
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .execute();
      return rows.map(recordOf);
    },
    async findById(id) {
      if (!UUID_FORMAT.test(id)) {
        return undefined;
      }
      const row = await tables
        .selectFrom('prosperity.invitations')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row === undefined ? undefined : recordOf(row);
    },
    async findByCodeHash(codeHash) {
      const row = await tables
        .selectFrom('prosperity.invitations')
        .selectAll()
        .where('code_hash', '=', codeHash)
        .executeTakeFirst();
      return row === undefined ? undefined : recordOf(row);
    },
    async isEmailTaken(email) {
      const row = await tables
        .selectFrom('prosperity.members')
        .select('id')
        .where(sql<boolean>`lower(email) = lower(${email})`)
        .executeTakeFirst();
      return row !== undefined;
    },
  };
}

/** Transitions atomiques : chacune est un seul `UPDATE` conditionnel. */
function transitions(tables: Tables): Pick<InvitationStore, 'revoke' | 'consume'> {
  return {
    async revoke(id, revokedBy, now) {
      if (!UUID_FORMAT.test(id)) {
        return false;
      }
      const row = await tables
        .updateTable('prosperity.invitations')
        .set({ revoked_at: now.toString(), revoked_by: revokedBy })
        .where('id', '=', id)
        .where('consumed_at', 'is', null)
        .where('revoked_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      return row !== undefined;
    },
    async consume(codeHash, consumedBy, now) {
      const instant = now.toString();
      // Deux consommations simultanées ne peuvent pas réussir toutes les deux : la seconde attend la
      // première, puis ne trouve plus de ligne à mettre à jour.
      const row = await tables
        .updateTable('prosperity.invitations')
        .set({ consumed_at: instant, consumed_by: consumedBy })
        .where('code_hash', '=', codeHash)
        .where('consumed_at', 'is', null)
        .where('revoked_at', 'is', null)
        .where(sql<boolean>`expires_at > ${instant}::timestamptz`)
        .returning(['id', 'email_label', 'display_name'])
        .executeTakeFirst();
      return row === undefined
        ? undefined
        : { id: row.id, emailLabel: row.email_label, displayName: row.display_name };
    },
  };
}

/**
 * Invitations en base ; requêtes Kysely paramétrées seulement. Passer une transaction pour que la
 * consommation, le membre créé et l'audit soient validés ou annulés ensemble. Aucune requête ne
 * lit, ne renvoie ni ne journalise un code : seul son condensat SHA-256 est connu de la base.
 */
export function createInvitationStore(db: Kysely<unknown>): InvitationStore {
  const tables = db.$extendTables<IdentityTables>();
  return { ...readsAndCreate(tables), ...transitions(tables) };
}
