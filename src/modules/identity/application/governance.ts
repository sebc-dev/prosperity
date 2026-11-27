import type { Clock } from '../../../shared/clock.ts';
import type { Result } from '../../../shared/result.ts';
import { decidePromotion, decideRevocation } from '../domain/governance.ts';
import type { PromotionError, RevocationError } from '../domain/governance.ts';
import type { Principal } from '../domain/member.ts';
import type { GovernanceTransaction, GovernanceUnitOfWork } from './ports.ts';

/** Dépendances des actes de gouvernance : une seule transaction porte l'effet et son audit. */
export interface GovernanceDeps {
  readonly unitOfWork: GovernanceUnitOfWork;
  readonly clock: Clock;
}

/** Acteur et cible relus et verrouillés, avec les admins actifs : ce que les décisions jugent. */
async function lock(tx: GovernanceTransaction, actor: Principal, targetId: string) {
  const { requested, activeAdminIds } = await tx.members.lockMembers([actor.memberId, targetId]);
  return {
    actor: requested.find((member) => member.id === actor.memberId),
    target: requested.find((member) => member.id === targetId),
    activeAdminIds,
  };
}

/**
 * Révoque un membre (CONN-07, D-12), en **une** transaction : verrou du dernier admin et décision du
 * domaine d'abord (un refus n'écrit rien, pas même l'audit), puis, dans cet ordre, statut `revoked`,
 * passkeys désactivées, payloads OAuth supprimés (grants, refresh tokens, sessions : plus aucun
 * retour possible), sessions d'admin révoquées, audit `member.revoke`. Le membre n'est jamais
 * supprimé. Son jeton d'accès encore valide est refusé par le statut relu à chaque appel `/mcp`.
 */
export async function revokeMember(
  deps: GovernanceDeps,
  actor: Principal,
  targetId: string,
): Promise<Result<{ readonly memberId: string }, RevocationError>> {
  const now = deps.clock.now();
  return deps.unitOfWork.transact(async (tx) => {
    const decision = decideRevocation(await lock(tx, actor, targetId));
    if (!decision.ok) {
      return decision;
    }
    await tx.members.markRevoked(targetId, now);
    await tx.members.disablePasskeys(targetId, now);
    await tx.members.deleteOAuthPayloads(targetId);
    await tx.members.revokeAdminSessions(targetId, now);
    await tx.audit.append({
      occurredAt: now,
      actor: { kind: 'member', memberId: actor.memberId },
      action: 'member.revoke',
      targetMemberId: targetId,
      details: {},
    });
    return { ok: true, value: { memberId: targetId } };
  });
}

/**
 * Promeut un membre actif en `admin` (FOY-04), en une transaction : décision du domaine, rôle
 * `admin`, audit `member.promote`. Un refus n'écrit rien. Un acte distinct de la révocation.
 */
export async function promoteMember(
  deps: GovernanceDeps,
  actor: Principal,
  targetId: string,
): Promise<Result<{ readonly memberId: string }, PromotionError>> {
  const now = deps.clock.now();
  return deps.unitOfWork.transact(async (tx) => {
    const { actor: lockedActor, target } = await lock(tx, actor, targetId);
    const decision = decidePromotion({ actor: lockedActor, target });
    if (!decision.ok) {
      return decision;
    }
    await tx.members.setRole(targetId, 'admin');
    await tx.audit.append({
      occurredAt: now,
      actor: { kind: 'member', memberId: actor.memberId },
      action: 'member.promote',
      targetMemberId: targetId,
      details: {},
    });
    return { ok: true, value: { memberId: targetId } };
  });
}
