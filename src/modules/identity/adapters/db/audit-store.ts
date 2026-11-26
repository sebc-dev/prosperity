import type { Kysely } from 'kysely';
import type { AuditStore } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

/**
 * Journal d'audit en ajout seul : l'application n'a qu'`INSERT` (le rôle applicatif n'a ni `UPDATE`
 * ni `DELETE`, et un déclencheur les refuse à tous). Passer une transaction pour écrire l'audit
 * dans la transaction de l'acte qu'il trace.
 */
export function createAuditStore(db: Kysely<unknown>): AuditStore {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async append({ occurredAt, actor, action, targetMemberId, details }) {
      await tables
        .insertInto('prosperity.audit_log')
        .values({
          occurred_at: occurredAt.toString(),
          actor_member_id: actor.kind === 'member' ? actor.memberId : null,
          actor_kind: actor.kind,
          action,
          target_member_id: targetMemberId ?? null,
          details: JSON.stringify(details),
        })
        .execute();
    },
  };
}
