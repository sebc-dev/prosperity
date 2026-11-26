import type { Result } from '../../../shared/result.ts';
import type { MemberStatus, Role } from './member.ts';

/** Membre tel que relu en base, verrouillé, au moment d'un acte de gouvernance. */
export interface GovernedMember {
  readonly id: string;
  readonly role: Role;
  readonly status: MemberStatus;
}

export type RevocationError = 'not-admin' | 'target-not-found' | 'already-revoked' | 'last-admin';

export type PromotionError = 'not-admin' | 'target-not-found' | 'target-revoked' | 'already-admin';

/** Seul un admin actif peut gouverner : un acteur révoqué ou inconnu n'a aucun pouvoir. */
function isActiveAdmin(actor: GovernedMember | undefined): boolean {
  return actor?.role === 'admin' && actor.status === 'active';
}

/**
 * Décide si `actor` peut révoquer `target` (D-12). `activeAdminIds` liste tous les admins actifs du
 * foyer. Refus, dans cet ordre : acteur qui n'est pas un admin actif, cible absente, cible déjà
 * révoquée, puis révocation du **dernier** admin actif (y compris par lui-même) : le foyer ne reste
 * jamais sans admin.
 */
export function decideRevocation(input: {
  readonly actor: GovernedMember | undefined;
  readonly target: GovernedMember | undefined;
  readonly activeAdminIds: readonly string[];
}): Result<'revoke', RevocationError> {
  const { actor, target, activeAdminIds } = input;
  if (!isActiveAdmin(actor)) {
    return { ok: false, error: 'not-admin' };
  }
  if (target === undefined) {
    return { ok: false, error: 'target-not-found' };
  }
  if (target.status === 'revoked') {
    return { ok: false, error: 'already-revoked' };
  }
  const otherAdmins = activeAdminIds.filter((id) => id !== target.id);
  if (target.role === 'admin' && otherAdmins.length === 0) {
    return { ok: false, error: 'last-admin' };
  }
  return { ok: true, value: 'revoke' };
}

/**
 * Décide si `actor` peut promouvoir `target` admin. Refus, dans cet ordre : acteur qui n'est pas un
 * admin actif, cible absente, cible révoquée (la réactivation passe d'abord), cible déjà admin.
 */
export function decidePromotion(input: {
  readonly actor: GovernedMember | undefined;
  readonly target: GovernedMember | undefined;
}): Result<'promote', PromotionError> {
  const { actor, target } = input;
  if (!isActiveAdmin(actor)) {
    return { ok: false, error: 'not-admin' };
  }
  if (target === undefined) {
    return { ok: false, error: 'target-not-found' };
  }
  if (target.status === 'revoked') {
    return { ok: false, error: 'target-revoked' };
  }
  if (target.role === 'admin') {
    return { ok: false, error: 'already-admin' };
  }
  return { ok: true, value: 'promote' };
}
