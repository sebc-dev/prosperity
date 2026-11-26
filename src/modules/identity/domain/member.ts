/** Rôle d'un membre dans le foyer. */
export type Role = 'admin' | 'member';

/** Un membre `revoked` est suspendu : il n'est plus résolu en `Principal`. */
export type MemberStatus = 'active' | 'revoked';

/**
 * Identité authentifiée d'un appel, relue en base à chaque requête (jamais lue dans le jeton).
 * Toute fonction applicative la reçoit en premier paramètre.
 */
export interface Principal {
  readonly memberId: string;
  readonly role: Role;
}
