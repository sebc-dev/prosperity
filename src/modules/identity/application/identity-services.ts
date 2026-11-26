import type { Result } from '../../../shared/result.ts';
import { buildContextView } from '../domain/context-view.ts';
import type { HouseholdContextView } from '../domain/context-view.ts';
import type { Principal } from '../domain/member.ts';
import type { MemberDirectory } from './ports.ts';

export type HouseholdContextError = 'household-not-initialized' | 'member-not-found';

export interface IdentityServices {
  /** Principal d'un membre actif relu en base ; `undefined` si révoqué ou inconnu. */
  resolveActivePrincipal(memberId: string): Promise<Principal | undefined>;
  getHouseholdContext(
    principal: Principal,
  ): Promise<Result<HouseholdContextView, HouseholdContextError>>;
}

export function createIdentityServices(deps: { directory: MemberDirectory }): IdentityServices {
  const { directory } = deps;
  return {
    async resolveActivePrincipal(memberId) {
      const member = await directory.findActiveMember(memberId);
      return member === undefined ? undefined : { memberId: member.id, role: member.role };
    },
    async getHouseholdContext(principal) {
      const household = await directory.getHousehold();
      if (household === undefined) {
        return { ok: false, error: 'household-not-initialized' };
      }
      const member = await directory.findActiveMember(principal.memberId);
      if (member === undefined) {
        return { ok: false, error: 'member-not-found' };
      }
      const others = await directory.listOtherActiveMembers(member.id);
      return { ok: true, value: buildContextView(household, member, others) };
    },
  };
}
