import { describe, expect, it } from 'vitest';
import { constantTimeEqual } from './secrets.ts';

describe('constantTimeEqual', () => {
  it('est vrai pour deux secrets identiques', () => {
    expect(constantTimeEqual('a', 'a')).toBe(true);
    expect(constantTimeEqual('s3cret-'.repeat(6), 's3cret-'.repeat(6))).toBe(true);
  });

  it('est faux pour deux secrets différents de même longueur', () => {
    expect(constantTimeEqual('a', 'b')).toBe(false);
    expect(constantTimeEqual('abcdef', 'abcdeg')).toBe(false);
  });

  it('est faux, sans lever, pour des longueurs différentes', () => {
    expect(constantTimeEqual('a', 'ab')).toBe(false);
    expect(constantTimeEqual('', 'a')).toBe(false);
    expect(constantTimeEqual('a'.repeat(100), 'a')).toBe(false);
  });

  it('distingue la casse et les caractères non ASCII', () => {
    expect(constantTimeEqual('Secret', 'secret')).toBe(false);
    expect(constantTimeEqual('é', 'é')).toBe(true);
    expect(constantTimeEqual('é', 'e')).toBe(false);
  });

  it('est vrai pour deux chaînes vides', () => {
    expect(constantTimeEqual('', '')).toBe(true);
  });
});
