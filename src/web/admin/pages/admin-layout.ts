import { html } from '../../html.ts';
import type { SafeHtml } from '../../html.ts';

/** Éléments communs aux pages d'admin : le nonce CSP de la réponse et les scripts de l'origine. */
export interface AdminPageContext {
  readonly nonce: string;
  /** Noms publiés par `/assets/` (table fixe de l'application d'admin), chargés dans cet ordre. */
  readonly scripts: readonly string[];
}

function scriptTag(context: AdminPageContext, name: string): SafeHtml {
  return html`<script nonce="${context.nonce}" src="/assets/${name}"></script>
`;
}

/**
 * Squelette d'une page d'admin : style et scripts liés au nonce de la réponse, scripts depuis
 * l'origine seulement (aucun CDN), aucun texte n'est interpolé hors du littéral étiqueté `html`.
 */
export function adminShell(context: AdminPageContext, title: string, body: SafeHtml): SafeHtml {
  return html`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style nonce="${context.nonce}">
  body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; color: #1b1b1f; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  input { font: inherit; width: 100%; box-sizing: border-box; padding: 0.5rem; margin-top: 0.25rem; }
  button { font: inherit; padding: 0.6rem 1.2rem; margin-top: 1.5rem; cursor: pointer; }
  #error { color: #a40000; min-height: 1.5rem; }
</style>
</head>
<body>
${body}
${context.scripts.map((name) => scriptTag(context, name))}</body>
</html>
`;
}
