import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';

/** Éléments communs aux pages d'autorisation : le nonce CSP et l'identifiant de l'interaction. */
export interface PageContext {
  readonly nonce: string;
  readonly uid: string;
}

/**
 * Squelette d'une page : scripts depuis l'origine seulement (`/assets/…`, servis au plan 02-11),
 * style et scripts liés au nonce de la réponse ; l'identifiant d'interaction passe par `data-*`.
 */
export function pageShell(context: PageContext, title: string, body: SafeHtml): SafeHtml {
  return html`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style nonce="${context.nonce}">
  body { font-family: system-ui, sans-serif; max-width: 28rem; margin: 3rem auto; padding: 0 1rem; color: #1b1b1f; }
  button { font: inherit; padding: 0.6rem 1.2rem; margin: 0.25rem 0.5rem 0.25rem 0; cursor: pointer; }
  .secondary { background: none; border: 1px solid #888; }
  #error { color: #a40000; min-height: 1.5rem; }
  code { background: #eee; padding: 0 0.25rem; }
</style>
</head>
<body data-interaction="/interaction/${context.uid}">
${body}
<script nonce="${context.nonce}" src="/assets/webauthn-browser.js"></script>
<script nonce="${context.nonce}" src="/assets/interaction.js"></script>
</body>
</html>
`;
}
