import type { Verdict, VerdictStatus } from './types.ts';

const LABELS: Record<VerdictStatus, string> = {
  pass: 'PASS',
  warn: 'WARN',
  fail: 'FAIL',
  skip: 'SKIP',
};

/** Tableau lisible : une ligne par contrôle, puis un résumé. Aucun jeton n'y figure (les verdicts n'en portent pas). */
export function renderTable(verdicts: readonly Verdict[]): string {
  const lines = verdicts.map(({ id, status, title, durationMs, detail }) => {
    const line = `${id}  ${LABELS[status]}  ${title}  (${String(durationMs)} ms)`;
    return detail === '' ? line : `${line}  ${detail}`;
  });
  const failed = verdicts.filter(({ status }) => status === 'fail').length;
  const summary =
    failed === 0
      ? 'Conforme : aucun contrôle en échec.'
      : `${String(failed)} contrôle(s) en échec.`;
  return `${[...lines, '', summary].join('\n')}\n`;
}

/** Rapport JSON : `{ verdicts }`. */
export function renderJson(verdicts: readonly Verdict[]): string {
  return `${JSON.stringify({ verdicts }, null, 2)}\n`;
}

/** 0 si aucun contrôle n'a échoué (un avertissement ou un saut ne comptent pas), 1 sinon. */
export function exitCodeOf(verdicts: readonly Verdict[]): 0 | 1 {
  return verdicts.some(({ status }) => status === 'fail') ? 1 : 0;
}
