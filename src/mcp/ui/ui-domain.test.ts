import { describe, expect, it } from 'vitest';
import { claudeUiDomain } from './ui-domain.ts';

describe('claudeUiDomain', () => {
  it('[ui-domain:doc] reproduit l exemple de la documentation Claude', () => {
    expect(claudeUiDomain('https://example.com/mcp')).toBe(
      'c3d80a4ed901ee05b21755a88273b4a4.claudemcpcontent.com',
    );
  });

  it('[ui-domain:exact] un slash final change le domaine : la valeur dépend de l URL exacte', () => {
    expect(claudeUiDomain('https://example.com/mcp/')).not.toBe(
      claudeUiDomain('https://example.com/mcp'),
    );
  });
});
