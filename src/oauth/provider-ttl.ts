const SECONDS_PER_DAY = 86_400;
/** Un refresh token expire toujours dans le futur : jamais 0 ni négatif (le provider le rejetterait). */
const MINIMUM_TTL_SECONDS = 1;

/** Fenêtre glissante d'un refresh token : 30 jours à compter de chaque émission (D-14). */
export const REFRESH_IDLE_SECONDS = 30 * SECONDS_PER_DAY;
/** Plafond absolu depuis la toute première émission de la session : 90 jours (D-14). */
export const REFRESH_ABSOLUTE_SECONDS = 90 * SECONDS_PER_DAY;

/**
 * Durée de vie du refresh token à émettre. `totalLifetimeSeconds` est l'âge de la session depuis la
 * première émission (`token.totalLifetime()` du provider, conservé d'une rotation à l'autre) :
 * chaque rotation relance 30 jours, sans jamais dépasser 90 jours en tout (T-02-15).
 */
export function refreshTokenTtl(totalLifetimeSeconds: number): number {
  const remainingBeforeCeiling = REFRESH_ABSOLUTE_SECONDS - totalLifetimeSeconds;
  return Math.max(MINIMUM_TTL_SECONDS, Math.min(REFRESH_IDLE_SECONDS, remainingBeforeCeiling));
}
