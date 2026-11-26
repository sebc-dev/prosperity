import { html } from '../../html.ts';
import type { SafeHtml } from '../../html.ts';
import { adminShell } from './admin-layout.ts';

/**
 * Page du premier acte du foyer : nom du foyer, nom affiché et email-étiquette du premier admin, et
 * le secret d'amorçage. `/assets/admin.js` joue la cérémonie de création de la passkey ; aucun
 * `<form>` n'est soumis par le navigateur (le secret ne transite que par un POST JSON).
 */
export function renderBootstrapPage(nonce: string): SafeHtml {
  return adminShell(
    { nonce, scripts: ['webauthn-browser.js', 'admin.js'] },
    'Créer le foyer',
    html`<h1>Créer le foyer</h1>
<p>Premier acte de Prosperity : créer le foyer, son premier administrateur et sa passkey.</p>
<label for="household-name">Nom du foyer</label>
<input id="household-name" type="text" maxlength="100" autocomplete="off">
<label for="display-name">Votre nom affiché</label>
<input id="display-name" type="text" maxlength="80" autocomplete="off">
<label for="email">Votre email (simple étiquette, non vérifiée)</label>
<input id="email" type="text" maxlength="254" autocomplete="off">
<label for="secret">Secret d'amorçage</label>
<input id="secret" type="password" maxlength="256" autocomplete="off">
<button type="button" data-action="bootstrap">Créer le foyer avec une passkey</button>
<p id="error" role="alert"></p>`,
  );
}
