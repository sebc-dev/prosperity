/** Résultat d'une opération qui peut échouer pour une raison métier nommée, sans exception. */
export type Result<T, E extends string> = { ok: true; value: T } | { ok: false; error: E };
