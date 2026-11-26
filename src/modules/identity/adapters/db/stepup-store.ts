import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { StepUpStore } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

/**
 * Nonces de step-up en base. La consommation est un seul `UPDATE … WHERE consumed_at IS NULL AND
 * expires_at > $now RETURNING` : deux appels simultanés ne peuvent pas recevoir le même nonce.
 */
export function createStepUpStore(db: Kysely<unknown>): StepUpStore {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async save({ nonce, memberId, action, paramsHash, expiresAt }) {
      await tables
        .insertInto('prosperity.admin_stepups')
        .values({
          nonce,
          member_id: memberId,
          action,
          params_hash: paramsHash,
          expires_at: expiresAt.toString(),
          consumed_at: null,
        })
        .execute();
    },
    async consume(nonce, now) {
      const instant = now.toString();
      const row = await tables
        .updateTable('prosperity.admin_stepups')
        .set({ consumed_at: instant })
        .where('nonce', '=', nonce)
        .where('consumed_at', 'is', null)
        .where(sql<boolean>`expires_at > ${instant}::timestamptz`)
        .returning(['member_id', 'action', 'params_hash'])
        .executeTakeFirst();
      if (row === undefined) {
        return undefined;
      }
      return {
        memberId: row.member_id,
        action: row.action,
        paramsHash: new Uint8Array(row.params_hash),
      };
    },
  };
}
