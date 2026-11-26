/**
 * Horloge applicative. Seul fichier de `src/` autorisé à parler à `Date` (`quality/layout.json`,
 * clé `clock`) : tout instant vient d'un `Clock` injecté, ce qui rend les expirations testables.
 */
export interface Clock {
  /** Instant courant, sans fuseau. */
  now(): Temporal.Instant;
  /** Le même instant en `Date`, pour les bibliothèques qui n'acceptent que `Date` (jose). */
  toDate(): Date;
}

/** Horloge de production, adossée à `Temporal.Now`. */
export const systemClock: Clock = {
  now: () => Temporal.Now.instant(),
  toDate: () => new Date(Temporal.Now.instant().epochMilliseconds),
};

/** Horloge figée qu'un test avance à la main. */
export interface FixedClock extends Clock {
  /** Avance l'horloge de la durée donnée (unités de temps, pas de jours calendaires). */
  advance(duration: Temporal.DurationLike): void;
}

/** Horloge figée à `at` ; `advance` la déplace sans jamais lire l'heure réelle. */
export function fixedClock(at: Temporal.Instant): FixedClock {
  let current = at;
  return {
    now: () => current,
    toDate: () => new Date(current.epochMilliseconds),
    advance(duration) {
      current = current.add(duration);
    },
  };
}
