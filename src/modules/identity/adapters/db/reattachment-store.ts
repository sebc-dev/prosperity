import { sql } from 'kysely';
import type { Kysely, Selectable } from 'kysely';
import { z } from 'zod';
import type {
  ReattachmentMember,
  ReattachmentRecord,
  ReattachmentStore,
} from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

const Uuid = z.uuid();

type Tables = Kysely<IdentityTables>;
type LinkRow = Selectable<IdentityTables['prosperity.reattachment_links']>;

function instantOf(value: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(value.getTime());
}

function optionalInstantOf(value: Date | null): Temporal.Instant | undefined {
  return value === null ? undefined : instantOf(value);
}

function recordOf(row: LinkRow): ReattachmentRecord {
  return {
    id: row.id,
    memberId: row.member_id,
    issuedBy: row.issued_by ?? undefined,
    issuedVia: row.issued_via,
    purpose: row.purpose,
    createdAt: instantOf(row.created_at),
    expiresAt: instantOf(row.expires_at),
    revokedAt: optionalInstantOf(row.revoked_at),
    consumedAt: optionalInstantOf(row.consumed_at),
  };
}

async function selectMember(
  tables: Tables,
  memberId: string,
  lock: boolean,
): Promise<ReattachmentMember | undefined> {
  if (!Uuid.safeParse(memberId).success) {
    return undefined;
  }
  const query = tables
    .selectFrom('prosperity.members')
    .select(['id', 'display_name', 'email', 'status'])
    .where('id', '=', memberId);
  const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
  return row === undefined
    ? undefined
    : { id: row.id, displayName: row.display_name, email: row.email, status: row.status };
}

/** Lectures et création. */
function readsAndCreate(
  tables: Tables,
): Pick<ReattachmentStore, 'findMember' | 'lockMember' | 'create' | 'findById' | 'findByCodeHash'> {
  return {
    findMember: (memberId) => selectMember(tables, memberId, false),
    lockMember: (memberId) => selectMember(tables, memberId, true),
    async create({ codeHash, memberId, issuedBy, issuedVia, purpose, createdAt, expiresAt }) {
      return tables
        .insertInto('prosperity.reattachment_links')
        .values({
          code_hash: codeHash,
          member_id: memberId,
          issued_by: issuedBy ?? null,
          issued_via: issuedVia,
          purpose,
          created_at: createdAt.toString(),
          expires_at: expiresAt.toString(),
          revoked_at: null,
          consumed_at: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    },
    async findById(id) {
      if (!Uuid.safeParse(id).success) {
        return undefined;
      }
      const row = await tables
        .selectFrom('prosperity.reattachment_links')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row === undefined ? undefined : recordOf(row);
    },
    async findByCodeHash(codeHash) {
      const row = await tables
        .selectFrom('prosperity.reattachment_links')
        .selectAll()
        .where('code_hash', '=', codeHash)
        .executeTakeFirst();
      return row === undefined ? undefined : recordOf(row);
    },
  };
}

/** Transitions atomiques : chacune est un seul `UPDATE` conditionnel. */
function transitions(tables: Tables): Pick<ReattachmentStore, 'revoke' | 'consume' | 'reactivate'> {
  return {
    async revoke(id, now) {
      if (!Uuid.safeParse(id).success) {
        return false;
      }
      const row = await tables
        .updateTable('prosperity.reattachment_links')
        .set({ revoked_at: now.toString() })
        .where('id', '=', id)
        .where('consumed_at', 'is', null)
        .where('revoked_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      return row !== undefined;
    },
    async consume(codeHash, memberId, now) {
      const instant = now.toString();
      // Deux consommations simultanées ne peuvent pas réussir toutes les deux : la seconde attend la
      // première, puis ne trouve plus de ligne à mettre à jour.
      return tables
        .updateTable('prosperity.reattachment_links')
        .set({ consumed_at: instant })
        .where('code_hash', '=', codeHash)
        .where('member_id', '=', memberId)
        .where('consumed_at', 'is', null)
        .where('revoked_at', 'is', null)
        .where(sql<boolean>`expires_at > ${instant}::timestamptz`)
        .returning(['id', 'purpose'])
        .executeTakeFirst();
    },
    async reactivate(memberId) {
      await tables
        .updateTable('prosperity.members')
        .set({ status: 'active', revoked_at: null })
        .where('id', '=', memberId)
        .where('status', '=', 'revoked')
        .execute();
    },
  };
}

/**
 * Liens de rattachement en base ; requêtes Kysely paramétrées seulement. Passer une transaction pour
 * que la consommation, la passkey ajoutée, la réactivation et l'audit soient validés ou annulés
 * ensemble. Aucune requête ne lit, ne renvoie ni ne journalise un code : seul son condensat SHA-256
 * est connu de la base.
 */
export function createReattachmentStore(db: Kysely<unknown>): ReattachmentStore {
  const tables = db.$extendTables<IdentityTables>();
  return { ...readsAndCreate(tables), ...transitions(tables) };
}
