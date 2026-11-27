import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { LockedMembers, MemberGovernanceStore } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

const Uuid = z.uuid();

type Tables = Kysely<IdentityTables>;

async function lockMembers(tables: Tables, ids: readonly string[]): Promise<LockedMembers> {
  // Une chaîne qui n'est pas un UUID ne peut désigner aucun membre : elle ne doit pas lever.
  const wanted = ids.filter((id) => Uuid.safeParse(id).success);
  // Un seul `SELECT … FOR UPDATE` trié par identifiant : deux transactions concurrentes
  // verrouillent dans le même ordre (pas d'interblocage) et la seconde attend la première.
  const rows = await tables
    .selectFrom('prosperity.members')
    .select(['id', 'role', 'status'])
    .where((eb) => {
      const activeAdmin = eb.and([eb('role', '=', 'admin'), eb('status', '=', 'active')]);
      return wanted.length === 0 ? activeAdmin : eb.or([eb('id', 'in', wanted), activeAdmin]);
    })
    .orderBy('id')
    .forUpdate()
    .execute();
  return {
    requested: rows.filter((row) => wanted.includes(row.id)),
    activeAdminIds: rows
      .filter((row) => row.role === 'admin' && row.status === 'active')
      .map((row) => row.id),
  };
}

/**
 * Écritures de gouvernance liées à une transaction Kysely (D-12). La révocation est une suspension :
 * aucune ligne de `members` ni de l'audit n'est supprimée. Requêtes paramétrées seulement.
 */
export function createMemberGovernanceStore(trx: Kysely<unknown>): MemberGovernanceStore {
  const tables = trx.$extendTables<IdentityTables>();
  return {
    lockMembers: (ids) => lockMembers(tables, ids),
    async markRevoked(memberId, now) {
      await tables
        .updateTable('prosperity.members')
        .set({ status: 'revoked', revoked_at: now.toString() })
        .where('id', '=', memberId)
        .execute();
    },
    async disablePasskeys(memberId, now) {
      await tables
        .updateTable('prosperity.passkeys')
        .set({ disabled_at: now.toString() })
        .where('member_id', '=', memberId)
        .where('disabled_at', 'is', null)
        .execute();
    },
    async deleteOAuthPayloads(memberId) {
      // Les objets du membre (grants, refresh tokens, sessions) portent `account_id` ; ceux qui n'en
      // portent pas mais se rattachent à l'un de ses grants (`grant_id`) partent avec lui.
      await tables
        .deleteFrom('prosperity.oidc_payloads')
        .where((eb) =>
          eb.or([
            eb('account_id', '=', memberId),
            eb(
              'grant_id',
              'in',
              eb
                .selectFrom('prosperity.oidc_payloads')
                .select('id')
                .where('model', '=', 'Grant')
                .where('account_id', '=', memberId),
            ),
          ]),
        )
        .execute();
    },
    async revokeAdminSessions(memberId, now) {
      await tables
        .updateTable('prosperity.admin_sessions')
        .set({ revoked_at: now.toString() })
        .where('member_id', '=', memberId)
        .where('revoked_at', 'is', null)
        .execute();
    },
    async setRole(memberId, role) {
      await tables
        .updateTable('prosperity.members')
        .set({ role })
        .where('id', '=', memberId)
        .execute();
    },
  };
}
