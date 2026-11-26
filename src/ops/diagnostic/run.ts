import { parseBaseUrl, runCheck } from './check-kit.ts';
import type { CheckSpec, Context } from './check-kit.ts';
import { METADATA_CHECKS } from './checks-metadata.ts';
import { NETWORK_CHECKS } from './checks-network.ts';
import { OAUTH_CHECKS } from './checks-oauth.ts';
import { TOOL_CHECK } from './checks-tool.ts';
import type { DiagnosticDeps, DiagnosticOptions, Verdict } from './types.ts';

/** Les douze contrôles, dans l'ordre du tableau de la recherche (C01 à C12). */
const CHECKS: readonly CheckSpec[] = [
  NETWORK_CHECKS.C01,
  METADATA_CHECKS.C02,
  METADATA_CHECKS.C03,
  METADATA_CHECKS.C04,
  METADATA_CHECKS.C05,
  OAUTH_CHECKS.C06,
  OAUTH_CHECKS.C07,
  OAUTH_CHECKS.C08,
  METADATA_CHECKS.C09,
  NETWORK_CHECKS.C10,
  NETWORK_CHECKS.C11,
  TOOL_CHECK,
];

/**
 * Juge l'instance joignable à `baseUrl` (origine https) : exécute les douze contrôles l'un après
 * l'autre, chacun chronométré par l'horloge injectée. Aucune exception ne s'échappe d'un contrôle.
 */
export async function runDiagnostic(
  baseUrl: string,
  deps: DiagnosticDeps,
  options: DiagnosticOptions,
): Promise<Verdict[]> {
  const base = parseBaseUrl(baseUrl);
  if (base === undefined) {
    throw new TypeError('URL de base invalide : une origine https sans identifiants est attendue');
  }
  const ctx: Context = { base, deps, options };
  const verdicts: Verdict[] = [];
  for (const spec of CHECKS) {
    verdicts.push(await runCheck(spec, ctx));
  }
  return verdicts;
}
