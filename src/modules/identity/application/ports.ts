import type { Role } from '../domain/member.ts';

/** Membre actif tel que relu en base. */
export interface MemberRecord {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: Role;
  readonly locale: string;
  readonly timezone: string;
}

/** Autre membre actif du foyer : ni email ni rôle (D-16). */
export interface OtherMemberRecord {
  readonly id: string;
  readonly displayName: string;
}

export interface HouseholdRecord {
  readonly name: string;
  readonly currency: 'EUR';
}

/** Lecture des membres et du foyer ; l'implémentation interroge la base à chaque appel. */
export interface MemberDirectory {
  /** `undefined` pour un membre révoqué, inconnu ou dont l'identifiant n'est pas un UUID. */
  findActiveMember(memberId: string): Promise<MemberRecord | undefined>;
  /** Membres actifs autres que `memberId`. */
  listOtherActiveMembers(memberId: string): Promise<readonly OtherMemberRecord[]>;
  /** `undefined` tant que le foyer n'est pas amorcé. */
  getHousehold(): Promise<HouseholdRecord | undefined>;
}
