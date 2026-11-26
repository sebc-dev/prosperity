import type { Kysely } from 'kysely';
import type { AdminSessionStore } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

function instantOf(value: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(value.getTime());
}

/**
 * Sessions d'admin en base : seul le condensat SHA-256 du jeton est écrit (colonne `token_hash`,
 * unique). Requêtes Kysely paramétrées seulement ; les instants viennent de l'horloge injectée.
 */
export function createAdminSessionStore(db: Kysely<unknown>): AdminSessionStore {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async create({ tokenHash, memberId, now }) {
      await tables
        .insertInto('prosperity.admin_sessions')
        .values({
          token_hash: tokenHash,
          member_id: memberId,
          created_at: now.toString(),
          last_seen_at: now.toString(),
          revoked_at: null,
        })
        .execute();
    },
    async findByTokenHash(tokenHash) {
      const row = await tables
        .selectFrom('prosperity.admin_sessions')
        .select(['id', 'member_id', 'created_at', 'last_seen_at', 'revoked_at'])
        .where('token_hash', '=', tokenHash)
        .executeTakeFirst();
      if (row === undefined) {
        return undefined;
      }
      return {
        id: row.id,
        memberId: row.member_id,
        createdAt: instantOf(row.created_at),
        lastSeenAt: instantOf(row.last_seen_at),
        revokedAt: row.revoked_at === null ? undefined : instantOf(row.revoked_at),
      };
    },
    async touch(id, now) {
      await tables
        .updateTable('prosperity.admin_sessions')
        .set({ last_seen_at: now.toString() })
        .where('id', '=', id)
        .where('revoked_at', 'is', null)
        .execute();
    },
    async revoke(tokenHash, now) {
      await tables
        .updateTable('prosperity.admin_sessions')
        .set({ revoked_at: now.toString() })
        .where('token_hash', '=', tokenHash)
        .where('revoked_at', 'is', null)
        .execute();
    },
  };
}
