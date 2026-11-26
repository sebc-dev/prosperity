import { parseArgs } from 'node:util';
import { parseBaseUrl } from './check-kit.ts';

/** Ce que la ligne de commande demande : lancer le diagnostic, ou un usage invalide avec la raison. */
export type DiagnoseCommand =
  | {
      readonly kind: 'run';
      readonly baseUrl: string;
      readonly json: boolean;
      readonly local: boolean;
      readonly tokenFile?: string;
      readonly cimdClientId?: string;
    }
  | { readonly kind: 'usage'; readonly message: string };

export const USAGE =
  'usage : diagnose <url-de-base> [--json] [--local] [--token-file <chemin>] [--cimd-client-id <url>]';

const OPTIONS = {
  json: { type: 'boolean' },
  local: { type: 'boolean' },
  'token-file': { type: 'string' },
  'cimd-client-id': { type: 'string' },
} as const;

const usage = (message: string): DiagnoseCommand => ({ kind: 'usage', message });

function read(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true });
}

function interpret({ values, positionals }: ReturnType<typeof read>): DiagnoseCommand {
  const [baseUrl, ...extra] = positionals;
  if (baseUrl === undefined || extra.length > 0) {
    return usage('une seule URL de base est attendue');
  }
  if (parseBaseUrl(baseUrl) === undefined) {
    return usage('l URL de base doit être une origine https sans identifiants');
  }
  const cimd = values['cimd-client-id'];
  if (cimd !== undefined && URL.parse(cimd)?.protocol !== 'https:') {
    return usage('--cimd-client-id doit être une URL https');
  }
  const tokenFile = values['token-file'];
  return {
    kind: 'run',
    baseUrl,
    json: values.json === true,
    local: values.local === true,
    ...(tokenFile === undefined ? {} : { tokenFile }),
    ...(cimd === undefined ? {} : { cimdClientId: cimd }),
  };
}

/** Analyse la ligne de commande ; toute entrée invalide devient un `usage` (code de sortie 2), jamais une exception. */
export function parseDiagnoseArgs(argv: readonly string[]): DiagnoseCommand {
  try {
    return interpret(read(argv));
  } catch (error) {
    return usage(error instanceof Error ? error.message : 'arguments illisibles');
  }
}
