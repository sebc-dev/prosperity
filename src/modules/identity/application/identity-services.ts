import type { Result } from '../../../shared/result.ts';
import type { Principal, Role } from '../domain/member.ts';
import type { MemberDirectory, OtherMemberRecord } from './ports.ts';

/** Contexte du foyer rendu à Claude (D-16) : forme additive, jamais de champ retiré. */
export interface HouseholdContextView {
  readonly member: {
    readonly id: string;
    readonly display_name: string;
    readonly email: string;
    readonly role: Role;
  };
  readonly household: { readonly name: string; readonly currency: 'EUR' };
  readonly other_members: readonly { readonly display_name: string }[];
  readonly preferences: { readonly locale: string; readonly timezone: string };
  readonly accounts: readonly { readonly id: string; readonly name: string }[];
  readonly write_policy: { readonly status: 'not_configured' };
}

export type HouseholdContextError = 'household-not-initialized' | 'member-not-found';

export interface IdentityServices {
  /** Principal d'un membre actif relu en base ; `undefined` si révoqué ou inconnu. */
  resolveActivePrincipal(memberId: string): Promise<Principal | undefined>;
  getHouseholdContext(
    principal: Principal,
  ): Promise<Result<HouseholdContextView, HouseholdContextError>>;
}

function compareText(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function byNameThenId(a: OtherMemberRecord, b: OtherMemberRecord): number {
  return a.displayName.localeCompare(b.displayName, 'fr') || compareText(a.id, b.id);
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
      return {
        ok: true,
        value: {
          member: {
            id: member.id,
            display_name: member.displayName,
            email: member.email,
            role: member.role,
          },
          household: { name: household.name, currency: 'EUR' },
          other_members: others
            .filter((other) => other.id !== member.id)
            .toSorted(byNameThenId)
            .map((other) => ({ display_name: other.displayName })),
          preferences: { locale: member.locale, timezone: member.timezone },
          accounts: [],
          write_policy: { status: 'not_configured' },
        },
      };
    },
  };
}
