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

/**
 * Premiers refus communs aux deux actes, dans cet ordre : seul un admin actif peut gouverner (un
 * acteur révoqué ou inconnu n'a aucun pouvoir), la cible doit exister, puis ne pas être révoquée
 * (`whenRevoked`, propre à chaque acte). Rend la cible quand elle peut être jugée.
 */
function findActiveTarget<Refusal extends string>(
  actor: GovernedMember | undefined,
  target: GovernedMember | undefined,
  whenRevoked: Refusal,
): Result<GovernedMember, 'not-admin' | 'target-not-found' | Refusal> {
  if (actor?.role !== 'admin' || actor.status !== 'active') {
    return { ok: false, error: 'not-admin' };
  }
  if (target === undefined) {
    return { ok: false, error: 'target-not-found' };
  }
  return target.status === 'revoked'
    ? { ok: false, error: whenRevoked }
    : { ok: true, value: target };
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
  const found = findActiveTarget(input.actor, input.target, 'already-revoked');
  if (!found.ok) {
    return found;
  }
  const { id, role } = found.value;
  const otherAdmins = input.activeAdminIds.filter((adminId) => adminId !== id);
  return role === 'admin' && otherAdmins.length === 0
    ? { ok: false, error: 'last-admin' }
    : { ok: true, value: 'revoke' };
}

/**
 * Décide si `actor` peut promouvoir `target` admin. Refus, dans cet ordre : acteur qui n'est pas un
 * admin actif, cible absente, cible révoquée (la réactivation passe d'abord), cible déjà admin.
 */
export function decidePromotion(input: {
  readonly actor: GovernedMember | undefined;
  readonly target: GovernedMember | undefined;
}): Result<'promote', PromotionError> {
  const found = findActiveTarget(input.actor, input.target, 'target-revoked');
  if (!found.ok) {
    return found;
  }
  return found.value.role === 'admin'
    ? { ok: false, error: 'already-admin' }
    : { ok: true, value: 'promote' };
}
