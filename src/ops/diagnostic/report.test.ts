import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { exitCodeOf, renderJson, renderTable } from './report.ts';
import type { Verdict, VerdictStatus } from './types.ts';

const Report = z.object({ verdicts: z.array(z.record(z.string(), z.unknown())) });

const verdict = (id: string, status: VerdictStatus, detail = ''): Verdict => ({
  id,
  title: `Titre ${id}`,
  status,
  detail,
  durationMs: 12,
});

describe('exitCodeOf', () => {
  it('rend 0 sans verdict', () => {
    expect(exitCodeOf([])).toBe(0);
  });

  it('rend 0 quand tout passe, avertit ou est sauté', () => {
    expect(
      exitCodeOf([verdict('C01', 'pass'), verdict('C05', 'warn'), verdict('C12', 'skip')]),
    ).toBe(0);
  });

  it('rend 1 dès qu un contrôle échoue', () => {
    expect(
      exitCodeOf([verdict('C01', 'pass'), verdict('C02', 'fail'), verdict('C03', 'pass')]),
    ).toBe(1);
  });
});

describe('renderTable', () => {
  it('rend une ligne par contrôle avec identifiant, issue, titre, durée et détail', () => {
    const text = renderTable([
      verdict('C01', 'pass', 'ok'),
      verdict('C02', 'fail', 'statut 200'),
      verdict('C03', 'warn'),
      verdict('C04', 'skip'),
    ]);
    expect(text.split('\n').slice(0, 4)).toEqual([
      'C01  PASS  Titre C01  (12 ms)  ok',
      'C02  FAIL  Titre C02  (12 ms)  statut 200',
      'C03  WARN  Titre C03  (12 ms)',
      'C04  SKIP  Titre C04  (12 ms)',
    ]);
  });

  it('conclut par la conformité quand rien n échoue', () => {
    expect(renderTable([verdict('C01', 'pass')])).toBe(
      'C01  PASS  Titre C01  (12 ms)\n\nConforme : aucun contrôle en échec.\n',
    );
  });

  it('compte les contrôles en échec dans le résumé', () => {
    const text = renderTable([
      verdict('C01', 'fail'),
      verdict('C02', 'fail'),
      verdict('C03', 'pass'),
    ]);
    expect(text.endsWith('\n\n2 contrôle(s) en échec.\n')).toBe(true);
  });
});

describe('renderJson', () => {
  it('rend { verdicts } avec tous les champs', () => {
    const verdicts = [verdict('C01', 'pass', 'ok')];
    expect(JSON.parse(renderJson(verdicts))).toEqual({ verdicts });
  });

  it('ne contient que les champs d un verdict : aucun jeton ne peut s y glisser', () => {
    const report = Report.parse(JSON.parse(renderJson([verdict('C12', 'pass')])));
    expect(Object.keys(report.verdicts[0] ?? {})).toEqual([
      'id',
      'title',
      'status',
      'detail',
      'durationMs',
    ]);
  });
});
