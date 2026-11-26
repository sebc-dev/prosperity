import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { pageShell } from './layout.ts';
import type { PageContext } from './layout.ts';

/** Ce que l'écran peut afficher du client : son hostname de redirection, jamais `client_name` (D-09). */
export interface ConsentView {
  /** Hostname de l'URI de redirection de la demande en cours (`claude.ai`). */
  readonly clientHostname: string;
  readonly scopes: readonly string[];
}

const SCOPE_LABELS: ReadonlyMap<string, string> = new Map([
  ['household:read', 'lire les informations du foyer'],
  ['household:write', 'enregistrer des données pour le foyer'],
]);

function scopeItem(scope: string): SafeHtml {
  return html`<li><code>${scope}</code> : ${SCOPE_LABELS.get(scope) ?? 'accès demandé'}</li>`;
}

/**
 * Écran de consentement. Le client n'est identifié que par un fait vérifiable (l'hôte de sa
 * redirection) ; son nom auto-déclaré n'est jamais lu ici (T-02-19).
 */
export function renderConsentPage(context: PageContext, view: ConsentView): SafeHtml {
  return pageShell(
    context,
    'Autoriser Claude',
    html`<h1>Autoriser l'accès</h1>
<p>L'application connectée à <strong>${view.clientHostname}</strong> demande à agir en votre nom sur Prosperity :</p>
<ul>${view.scopes.map(scopeItem)}</ul>
<button type="button" data-action="consent-accept">Accepter</button>
<button type="button" class="secondary" data-action="consent-abort">Refuser</button>
<p id="error" role="alert"></p>`,
  );
}
