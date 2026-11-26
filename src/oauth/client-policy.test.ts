import { describe, expect, it } from 'vitest';
import {
  CIMD_HOSTS,
  HOSTED_CALLBACKS,
  hasOnlyHostedRedirects,
  isAllowedCimdClientId,
} from './client-policy.ts';

// Schémas refusés, composés ici pour ne pas écrire d'URL en clair dans le code.
const INSECURE = 'http';
const OTHER_SCHEME = 'ftp';

describe('isAllowedCimdClientId : seul un document hébergé par claude.ai ou claude.com est récupéré', () => {
  it.each([
    'https://claude.ai/oauth/document',
    'https://claude.com/oauth/document',
    'https://CLAUDE.AI/oauth/document',
    'https://claude.ai/a/b?c=d',
  ])('accepte %s', (clientId) => {
    expect(isAllowedCimdClientId(clientId, CIMD_HOSTS)).toBe(true);
  });

  it.each([
    ['http au lieu de https', `${INSECURE}://claude.ai/oauth/document`],
    ['port explicite', 'https://claude.ai:8443/oauth/document'],
    ['sous-domaine', 'https://sub.claude.ai/oauth/document'],
    ['hôte en préfixe d un hôte étranger', 'https://claude.ai.evil.example/oauth/document'],
    ['hôte en suffixe d un hôte étranger', 'https://evilclaude.ai/oauth/document'],
    ['identifiant', 'https://user@claude.ai/oauth/document'],
    ['identifiant et mot de passe', 'https://user:secret@claude.ai/oauth/document'],
    ['hôte réel derrière un identifiant', 'https://claude.ai@evil.example/oauth/document'],
    ['fragment', 'https://claude.ai/oauth/document#frag'],
    ['point final', 'https://claude.ai./oauth/document'],
    ['autre schéma', `${OTHER_SCHEME}://claude.ai/oauth/document`],
    ['identifiant statique', 'claude-web'],
    ['chaîne vide', ''],
    ['loopback', 'https://127.0.0.1/oauth/document'],
  ])('refuse %s', (_label, clientId) => {
    expect(isAllowedCimdClientId(clientId, CIMD_HOSTS)).toBe(false);
  });

  it('ne connaît que les hôtes fournis, sans liste implicite', () => {
    expect(isAllowedCimdClientId('https://claude.ai/doc', [])).toBe(false);
    expect(isAllowedCimdClientId('https://autre.test/doc', ['autre.test'])).toBe(true);
    expect(isAllowedCimdClientId('https://claude.ai/doc', ['autre.test'])).toBe(false);
  });
});

describe('hasOnlyHostedRedirects : redirect URIs exactement égales aux callbacks hébergés', () => {
  const [claudeAi = '', claudeCom = ''] = HOSTED_CALLBACKS;

  it('expose exactement les deux callbacks hébergés', () => {
    expect(HOSTED_CALLBACKS).toEqual([
      'https://claude.ai/api/mcp/auth_callback',
      'https://claude.com/api/mcp/auth_callback',
    ]);
    expect(CIMD_HOSTS).toEqual(['claude.ai', 'claude.com']);
  });

  it('accepte un callback ou les deux', () => {
    expect(hasOnlyHostedRedirects([claudeAi], HOSTED_CALLBACKS)).toBe(true);
    expect(hasOnlyHostedRedirects([claudeAi, claudeCom], HOSTED_CALLBACKS)).toBe(true);
  });

  it.each([
    ['slash final', [`${claudeAi}/`]],
    ['query en plus', [`${claudeAi}?x=1`]],
    ['fragment en plus', [`${claudeAi}#x`]],
    ['casse différente', ['https://claude.ai/api/mcp/Auth_Callback']],
    ['hôte étranger', ['https://evil.example/api/mcp/auth_callback']],
    ['loopback de Claude Code', ['http://localhost:54321/callback']],
    ['une URI valide et une étrangère', [claudeAi, 'https://evil.example/cb']],
    ['liste vide', []],
  ])('refuse %s', (_label, uris) => {
    expect(hasOnlyHostedRedirects(uris, HOSTED_CALLBACKS)).toBe(false);
  });

  it('refuse un client sans redirect URI déclarée', () => {
    expect(hasOnlyHostedRedirects(undefined, HOSTED_CALLBACKS)).toBe(false);
  });
});
