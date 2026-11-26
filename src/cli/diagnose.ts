import { promises as dns } from 'node:dns';
import { readFile } from 'node:fs/promises';
import { USAGE, parseDiagnoseArgs } from '../ops/diagnostic/args.ts';
import { exitCodeOf, renderJson, renderTable } from '../ops/diagnostic/report.ts';
import { runDiagnostic } from '../ops/diagnostic/run.ts';
import type { DiagnosticDeps } from '../ops/diagnostic/types.ts';
import { productionTlsProbe } from '../ops/diagnostic/checks-network.ts';
import { systemClock } from '../shared/clock.ts';

// Diagnostic de conformité claude.ai (D-05), lancé À LA MAIN depuis une machine hors du LAN :
//   pnpm diagnose -- <url-de-base> [--json] [--local] [--token-file <chemin>] [--cimd-client-id <url>]
// L'URL réelle de l'instance est un argument : elle ne vit dans aucun fichier suivi. Le jeton éventuel
// ne se lit que dans un fichier et n'est jamais affiché. Codes de sortie : 0 conforme, 1 échec, 2 usage.

const USAGE_EXIT = 2;

const deps: DiagnosticDeps = {
  fetch: (url, init) => fetch(url, init),
  resolve4: (host) => dns.resolve4(host),
  tlsProbe: productionTlsProbe,
  clock: systemClock,
};

/** Contenu du fichier de jeton, sans espaces de bord ; `undefined` si le fichier est illisible ou vide. */
async function readToken(path: string): Promise<string | undefined> {
  const content = await readFile(path, 'utf8').catch(() => '');
  return content.trim() === '' ? undefined : content.trim();
}

function refuse(message: string): void {
  process.stderr.write(`${message}\n${USAGE}\n`);
  process.exitCode = USAGE_EXIT;
}

const command = parseDiagnoseArgs(process.argv.slice(2));
if (command.kind === 'usage') {
  refuse(command.message);
} else {
  const token = command.tokenFile === undefined ? undefined : await readToken(command.tokenFile);
  if (command.tokenFile !== undefined && token === undefined) {
    refuse('--token-file : fichier illisible ou vide');
  } else {
    const verdicts = await runDiagnostic(command.baseUrl, deps, {
      local: command.local,
      ...(token === undefined ? {} : { token }),
      ...(command.cimdClientId === undefined ? {} : { cimdClientId: command.cimdClientId }),
    });
    process.stdout.write(command.json ? renderJson(verdicts) : renderTable(verdicts));
    process.exitCode = exitCodeOf(verdicts);
  }
}
