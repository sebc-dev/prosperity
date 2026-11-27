/** `timestamptz` lu en `Date` par `pg` → instant sans fuseau. */
export function instantOf(value: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(value.getTime());
}

/** Comme `instantOf`, `undefined` pour une colonne nulle. */
export function optionalInstantOf(value: Date | null): Temporal.Instant | undefined {
  return value === null ? undefined : instantOf(value);
}
