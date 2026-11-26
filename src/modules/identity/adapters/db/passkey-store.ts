import type { Kysely } from 'kysely';
import type { MemberPasskeys, PasskeyStore } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

/** Passkeys lues et mises à jour en base ; requêtes Kysely paramétrées seulement. */
export function createPasskeyStore(db: Kysely<unknown>): PasskeyStore {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async findByCredentialId(credentialId) {
      const row = await tables
        .selectFrom('prosperity.passkeys')
        .select([
          'credential_id',
          'member_id',
          'public_key',
          'counter',
          'transports',
          'disabled_at',
        ])
        .where('credential_id', '=', credentialId)
        .executeTakeFirst();
      if (row === undefined) {
        return undefined;
      }
      return {
        id: row.credential_id,
        memberId: row.member_id,
        publicKey: new Uint8Array(row.public_key),
        // `bigint` arrive en chaîne ; un compteur WebAuthn est un entier non signé de 32 bits.
        counter: Number.parseInt(row.counter, 10),
        transports: row.transports,
        disabledAt:
          row.disabled_at === null
            ? undefined
            : Temporal.Instant.fromEpochMilliseconds(row.disabled_at.getTime()),
      };
    },
    async recordUse(credentialId, counter, usedAt) {
      await tables
        .updateTable('prosperity.passkeys')
        .set({ counter, last_used_at: usedAt.toString() })
        .where('credential_id', '=', credentialId)
        .execute();
    },
  };
}

/** Passkeys actives d'un membre (jamais une passkey désactivée), requête paramétrée. */
export function createMemberPasskeys(db: Kysely<unknown>): MemberPasskeys {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async listActiveCredentialIds(memberId) {
      const rows = await tables
        .selectFrom('prosperity.passkeys')
        .select('credential_id')
        .where('member_id', '=', memberId)
        .where('disabled_at', 'is', null)
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      return rows.map((row) => row.credential_id);
    },
  };
}
