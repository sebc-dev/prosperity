import { describe, expect, it } from 'vitest';
import { USAGE, parseDiagnoseArgs } from './args.ts';

const BASE = 'https://prosperity.test';
const CLEAR = 'http';

describe('parseDiagnoseArgs : lancement', () => {
  it('lit la seule URL de base, sans option', () => {
    expect(parseDiagnoseArgs([BASE])).toEqual({
      kind: 'run',
      baseUrl: BASE,
      json: false,
      local: false,
    });
  });

  it('lit toutes les options', () => {
    expect(
      parseDiagnoseArgs([
        BASE,
        '--json',
        '--local',
        '--token-file',
        'jeton.txt',
        '--cimd-client-id',
        'https://claude.ai/cimd-de-test',
      ]),
    ).toEqual({
      kind: 'run',
      baseUrl: BASE,
      json: true,
      local: true,
      tokenFile: 'jeton.txt',
      cimdClientId: 'https://claude.ai/cimd-de-test',
    });
  });

  it('accepte les options avant l URL', () => {
    expect(parseDiagnoseArgs(['--json', BASE])).toEqual({
      kind: 'run',
      baseUrl: BASE,
      json: true,
      local: false,
    });
  });
});

describe('parseDiagnoseArgs : usage invalide', () => {
  it.each([
    ['aucun argument', []],
    ['deux URL', [BASE, 'https://autre.example']],
    ['une URL en clair', [`${CLEAR}://prosperity.test`]],
    ['un texte qui n est pas une URL', ['pas-une-url']],
    ['des identifiants dans l URL', ['https://membre:secret@prosperity.test']],
    ['une option inconnue', [BASE, '--verbose']],
    ['--token-file sans valeur', [BASE, '--token-file']],
    ['un --cimd-client-id en clair', [BASE, '--cimd-client-id', `${CLEAR}://claude.ai/cimd`]],
    ['un --cimd-client-id illisible', [BASE, '--cimd-client-id', 'nimporte quoi']],
    [
      '--token en ligne de commande (le jeton ne passe que par un fichier)',
      [BASE, '--token', 'abc'],
    ],
  ])('refuse %s', (_name, argv) => {
    const command = parseDiagnoseArgs(argv);
    expect(command.kind).toBe('usage');
    expect(command.kind === 'usage' ? command.message : '').toMatch(/\S/);
  });

  it('décrit l usage attendu', () => {
    expect(USAGE).toContain('--token-file');
    expect(USAGE).toContain('--json');
  });
});
