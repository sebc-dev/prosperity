const SECONDS_PER_DAY = 86_400;

/** Fenêtre glissante d'un refresh token : 30 jours à compter de chaque émission (D-14). */
export const REFRESH_IDLE_SECONDS = 30 * SECONDS_PER_DAY;
/** Plafond absolu depuis la toute première émission de la session : 90 jours (D-14). */
export const REFRESH_ABSOLUTE_SECONDS = 90 * SECONDS_PER_DAY;

/** Squelette de la phase rouge : la formule n'est pas encore écrite. */
export function refreshTokenTtl(totalLifetimeSeconds: number): number {
  return totalLifetimeSeconds * 0;
}
