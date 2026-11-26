import type { PublicRoute } from './public-routes.ts';

const DEFAULT_CREDENTIALS_FILE = '/etc/cloudflared/credentials.json';

/** Motif RE2 ancré, sans lookaround ni référence arrière, et sûr comme scalaire YAML en bloc. */
function assertIngressPattern(pattern: string): void {
  const problems = [
    !pattern.startsWith('^') && 'sans ancre de début',
    !pattern.endsWith('$') && 'sans ancre de fin',
    /\(\?[=!<]/.test(pattern) && 'lookaround (absent de RE2)',
    /\\[1-9]/.test(pattern) && 'référence arrière (absente de RE2)',
    /[\n\r]|: | #/.test(pattern) && 'caractères ambigus en YAML',
  ].filter((problem): problem is string => problem !== false);
  if (problems.length > 0) {
    throw new Error(`motif d ingress refusé (${problems.join(', ')}) : ${JSON.stringify(pattern)}`);
  }
}

/**
 * Configuration d'ingress `cloudflared` (D-03, couche 1) rendue depuis l'allowlist applicative : une
 * règle `path` par motif distinct, dans l'ordre des routes, puis la règle finale `http_status:404`.
 * Sans clé `hostname` : le domaine réel n'apparaît jamais dans le dépôt. Texte YAML produit sans
 * bibliothèque (les motifs sont validés comme scalaires sûrs). `cloudflared` ne filtre pas par
 * méthode : le garde applicatif garde ce rôle.
 */
export function renderCloudflaredIngress(
  routes: readonly PublicRoute[],
  options: { readonly service: string; readonly credentialsFile?: string },
): string {
  const patterns = [...new Set(routes.map((route) => route.pattern))];
  for (const pattern of patterns) {
    assertIngressPattern(pattern);
  }
  const lines = [
    '# généré par src/web/cloudflared-ingress.ts, ne pas éditer',
    `credentials-file: ${options.credentialsFile ?? DEFAULT_CREDENTIALS_FILE}`,
    'ingress:',
    ...patterns.flatMap((pattern) => [`  - path: ${pattern}`, `    service: ${options.service}`]),
    '  - service: http_status:404',
  ];
  return `${lines.join('\n')}\n`;
}
