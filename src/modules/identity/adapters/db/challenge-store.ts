import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { ChallengeContext, ChallengeStore } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

function isRecord(value: unknown): value is ChallengeContext {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Défis WebAuthn en base. La consommation est un seul `UPDATE … WHERE consumed_at IS NULL AND
 * expires_at > $now RETURNING` : deux appels simultanés ne peuvent pas recevoir le même défi.
 */
export function createChallengeStore(db: Kysely<unknown>): ChallengeStore {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async save({ challenge, purpose, context, expiresAt }) {
      await tables
        .insertInto('prosperity.webauthn_challenges')
        .values({
          challenge,
          purpose,
          context: JSON.stringify(context),
          expires_at: expiresAt.toString(),
        })
        .execute();
    },
    async consume(challenge, purpose, now) {
      const instant = now.toString();
      const row = await tables
        .updateTable('prosperity.webauthn_challenges')
        .set({ consumed_at: instant })
        .where('challenge', '=', challenge)
        .where('purpose', '=', purpose)
        .where('consumed_at', 'is', null)
        .where(sql<boolean>`expires_at > ${instant}::timestamptz`)
        .returning('context')
        .executeTakeFirst();
      if (row === undefined) {
        return undefined;
      }
      return isRecord(row.context) ? row.context : {};
    },
  };
}
