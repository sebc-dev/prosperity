import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { pageShell } from './layout.ts';
import type { PageContext } from './layout.ts';

/**
 * Écran de connexion : « Se connecter avec une passkey » pour un membre, « J'ai une invitation » pour
 * un invité (saisie du code reçu de l'admin, puis création de sa passkey). Les boutons sont pilotés
 * par `/assets/interaction.js` qui joue les cérémonies contre les routes JSON de l'interaction ; le
 * champ du code reste masqué (attribut `hidden`, sans style en ligne) tant que l'invité ne l'a pas demandé.
 */
export function renderLoginPage(context: PageContext): SafeHtml {
  return pageShell(
    context,
    'Connexion à Prosperity',
    html`<h1>Connexion à Prosperity</h1>
<p>Connectez-vous avec votre passkey pour autoriser Claude à accéder à votre foyer.</p>
<button type="button" data-action="passkey-login">Se connecter avec une passkey</button>
<button type="button" class="secondary" data-action="invitation-show">J'ai une invitation</button>
<div id="invitation" hidden>
<p>Saisissez le code reçu de l'administrateur de votre foyer, puis créez votre passkey.</p>
<label for="invitation-code">Code d'invitation</label>
<input id="invitation-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="64" placeholder="INV-XXXX-XXXX-XXXX-XXXX">
<button type="button" data-action="invitation-redeem">Créer ma passkey et continuer</button>
</div>
<p id="error" role="alert"></p>`,
  );
}
