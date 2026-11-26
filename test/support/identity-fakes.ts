import type {
  HouseholdRecord,
  MemberDirectory,
  MemberRecord,
  OtherMemberRecord,
} from '../../src/modules/identity/application/ports.ts';
import type { MemberStatus, Role } from '../../src/modules/identity/domain/member.ts';

export interface FakeMember {
  readonly id: string;
  readonly displayName: string;
  readonly email?: string;
  readonly role?: Role;
  readonly status?: MemberStatus;
  readonly locale?: string;
  readonly timezone?: string;
}

export interface FakeDirectoryOptions {
  readonly household?: HouseholdRecord;
  readonly members?: readonly FakeMember[];
  /** Simule un annuaire fautif qui renvoie aussi l'appelant parmi « les autres » membres. */
  readonly includeCallerInOthers?: boolean;
}

/** Faux en mémoire du `MemberDirectory` : jamais de PostgreSQL, jamais de `vi.mock`. */
export function createFakeMemberDirectory(options: FakeDirectoryOptions = {}): MemberDirectory {
  const members = options.members ?? [];
  const active = members.filter((member) => (member.status ?? 'active') === 'active');
  return {
    findActiveMember(memberId): Promise<MemberRecord | undefined> {
      const found = active.find((member) => member.id === memberId);
      return Promise.resolve(
        found === undefined
          ? undefined
          : {
              id: found.id,
              displayName: found.displayName,
              email: found.email ?? `${found.displayName.toLowerCase()}@example.test`,
              role: found.role ?? 'member',
              locale: found.locale ?? 'fr-FR',
              timezone: found.timezone ?? 'Europe/Paris',
            },
      );
    },
    listOtherActiveMembers(memberId): Promise<readonly OtherMemberRecord[]> {
      const others = active.filter(
        (member) => options.includeCallerInOthers === true || member.id !== memberId,
      );
      return Promise.resolve(others.map(({ id, displayName }) => ({ id, displayName })));
    },
    getHousehold(): Promise<HouseholdRecord | undefined> {
      return Promise.resolve(options.household);
    },
  };
}
