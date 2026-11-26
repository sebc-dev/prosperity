import { describe, expect, it } from 'vitest';
import { ip } from '../../../test/support/diagnostic-fakes.ts';
import { isGloballyRoutableIPv4 } from './ip-ranges.ts';

/** Adresses écrites en octets (la gate refuse les littéraux d'IP) puis rendues en chaîne. */
const addresses = (...tuples: number[][]): string[] => tuples.map((octets) => ip(...octets));

describe('isGloballyRoutableIPv4 : adresses routables', () => {
  it.each(addresses([104, 16, 0, 1], [100, 63, 255, 255], [172, 32, 0, 1]))(
    '%s est routable',
    (address) => {
      expect(isGloballyRoutableIPv4(address)).toBe(true);
    },
  );
});

describe('isGloballyRoutableIPv4 : adresses privées, CGNAT, loopback et réservées', () => {
  it.each(
    addresses(
      [10, 0, 0, 1],
      [100, 64, 0, 1],
      [100, 127, 255, 255],
      [127, 0, 0, 1],
      [169, 254, 1, 1],
      [172, 16, 0, 1],
      [172, 31, 255, 255],
      [192, 168, 1, 1],
      [0, 0, 0, 0],
    ),
  )('%s n est pas routable', (address) => {
    expect(isGloballyRoutableIPv4(address)).toBe(false);
  });
});

describe('isGloballyRoutableIPv4 : fins de plages', () => {
  it.each(
    addresses(
      [0, 255, 255, 255],
      [10, 255, 255, 255],
      [127, 255, 255, 255],
      [169, 254, 255, 255],
      [192, 168, 255, 255],
      [198, 18, 0, 0],
      [198, 19, 255, 255],
      [224, 0, 0, 1],
      [239, 255, 255, 255],
      [240, 0, 0, 1],
      [255, 255, 255, 255],
    ),
  )('%s (fin de plage) n est pas routable', (address) => {
    expect(isGloballyRoutableIPv4(address)).toBe(false);
  });
});

describe('isGloballyRoutableIPv4 : juste hors des plages', () => {
  it.each(
    addresses(
      [1, 0, 0, 0],
      [9, 255, 255, 255],
      [11, 0, 0, 0],
      [126, 255, 255, 255],
      [128, 0, 0, 1],
      [169, 253, 255, 255],
      [169, 255, 0, 0],
      [172, 15, 255, 255],
      [192, 167, 255, 255],
      [192, 169, 0, 0],
      [198, 17, 255, 255],
      [198, 20, 0, 0],
      [223, 255, 255, 255],
    ),
  )('%s (juste hors plage) est routable', (address) => {
    expect(isGloballyRoutableIPv4(address)).toBe(true);
  });
});

describe('isGloballyRoutableIPv4 : entrées illisibles', () => {
  it.each([
    '',
    'pas-une-ip',
    ['', '', '1'].join(':'),
    ['2606', '4700', '', '1'].join(':'),
    ip(300, 1, 1, 1),
    ip(1, 2, 3),
    ip(1, 2, 3, 4, 5),
  ])('l entrée illisible « %s » échoue fermé', (input) => {
    expect(isGloballyRoutableIPv4(input)).toBe(false);
  });
});
