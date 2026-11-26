import type { Kysely } from 'kysely';
import type { MemberDirectory, MemberRoster } from '../../application/ports.ts';
import type { IdentityTables } from './tables.ts';

const UUID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Annuaire des membres lu en base à chaque appel (révocation immédiate, CONN-07). Requêtes Kysely
 * paramétrées seulement. Un identifiant qui n'est pas un UUID ne cible aucun membre : on rend
 * « inconnu » au lieu de laisser PostgreSQL lever une erreur de syntaxe.
 */
export function createMemberDirectory(db: Kysely<unknown>): MemberDirectory {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async findActiveMember(memberId) {
      if (!UUID_FORMAT.test(memberId)) {
        return undefined;
      }
      const row = await tables
        .selectFrom('prosperity.members')
        .select(['id', 'display_name', 'email', 'role', 'locale', 'timezone'])
        .where('id', '=', memberId)
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (row === undefined) {
        return undefined;
      }
      return {
        id: row.id,
        displayName: row.display_name,
        email: row.email,
        role: row.role,
        locale: row.locale,
        timezone: row.timezone,
      };
    },
    async listOtherActiveMembers(memberId) {
      if (!UUID_FORMAT.test(memberId)) {
        return [];
      }
      const rows = await tables
        .selectFrom('prosperity.members')
        .select(['id', 'display_name'])
        .where('id', '<>', memberId)
        .where('status', '=', 'active')
        .execute();
      return rows.map((row) => ({ id: row.id, displayName: row.display_name }));
    },
    async getHousehold() {
      const row = await tables
        .selectFrom('prosperity.household')
        .select(['name', 'currency'])
        .executeTakeFirst();
      return row === undefined ? undefined : { name: row.name, currency: row.currency };
    },
  };
}

/**
 * Liste des membres pour l'écran d'admin : tous, révoqués compris, avec email-étiquette, rôle et
 * statut. Requête Kysely sans paramètre, triée par nom affiché puis par identifiant (ordre total).
 */
export function createMemberRoster(db: Kysely<unknown>): MemberRoster {
  const tables = db.$extendTables<IdentityTables>();
  return {
    async listMembers() {
      const rows = await tables
        .selectFrom('prosperity.members')
        .select(['id', 'display_name', 'email', 'role', 'status'])
        .orderBy('display_name')
        .orderBy('id')
        .execute();
      return rows.map((row) => ({
        id: row.id,
        displayName: row.display_name,
        email: row.email,
        role: row.role,
        status: row.status,
      }));
    },
  };
}
