import { describe, expect, it } from 'vitest';
import { fixedClock, systemClock } from './clock.ts';

describe('systemClock', () => {
  it('rend un instant compris entre deux lectures de Temporal.Now', () => {
    const before = Temporal.Now.instant();
    const read = systemClock.now();
    const after = Temporal.Now.instant();
    expect(Temporal.Instant.compare(before, read)).toBeLessThanOrEqual(0);
    expect(Temporal.Instant.compare(read, after)).toBeLessThanOrEqual(0);
  });

  it('toDate rend un Date compris entre deux lectures, à la milliseconde', () => {
    const before = Temporal.Now.instant().epochMilliseconds;
    const read = systemClock.toDate().getTime();
    const after = Temporal.Now.instant().epochMilliseconds;
    expect(read).toBeGreaterThanOrEqual(before);
    expect(read).toBeLessThanOrEqual(after);
  });
});

describe('fixedClock', () => {
  const start = Temporal.Instant.from('2026-11-26T10:00:00Z');

  it('rend toujours l instant donné tant qu on ne l avance pas', () => {
    const clock = fixedClock(start);
    expect(clock.now().toString()).toBe('2026-11-26T10:00:00Z');
    expect(clock.now().toString()).toBe('2026-11-26T10:00:00Z');
  });

  it('toDate rend le même instant, en millisecondes depuis l époque', () => {
    expect(fixedClock(start).toDate().getTime()).toBe(start.epochMilliseconds);
  });

  it('advance déplace now et toDate de la durée donnée, cumulativement', () => {
    const clock = fixedClock(start);
    clock.advance({ minutes: 15 });
    clock.advance({ seconds: 30 });
    expect(clock.now().toString()).toBe('2026-11-26T10:15:30Z');
    expect(clock.toDate().getTime()).toBe(start.epochMilliseconds + 15 * 60_000 + 30_000);
  });

  it('deux horloges figées sont indépendantes', () => {
    const first = fixedClock(start);
    const second = fixedClock(start);
    first.advance({ hours: 1 });
    expect(second.now().toString()).toBe('2026-11-26T10:00:00Z');
  });
});
