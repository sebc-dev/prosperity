/** Inactivité au-delà de laquelle une session d'admin n'est plus valide (D-11). */
export const ADMIN_SESSION_IDLE: Temporal.DurationLike = { minutes: 10 };

/** Âge absolu au-delà duquel une session d'admin n'est plus valide, même si elle reste active. */
export const ADMIN_SESSION_ABSOLUTE: Temporal.DurationLike = { minutes: 30 };

/** Cycle de vie d'une session d'admin tel que relu en base. */
export interface AdminSessionLifecycle {
  readonly createdAt: Temporal.Instant;
  readonly lastSeenAt: Temporal.Instant;
  readonly revokedAt: Temporal.Instant | undefined;
}

/**
 * Une session est valide tant qu'elle n'est pas révoquée, que sa dernière activité remonte à moins de
 * 10 minutes **et** que son ouverture remonte à moins de 30 minutes : à la borne exacte, elle est
 * déjà expirée.
 */
export function isAdminSessionValid(
  session: AdminSessionLifecycle,
  now: Temporal.Instant,
): boolean {
  if (session.revokedAt !== undefined) {
    return false;
  }
  const idleUntil = session.lastSeenAt.add(ADMIN_SESSION_IDLE);
  const absoluteUntil = session.createdAt.add(ADMIN_SESSION_ABSOLUTE);
  return (
    Temporal.Instant.compare(now, idleUntil) < 0 && Temporal.Instant.compare(now, absoluteUntil) < 0
  );
}
