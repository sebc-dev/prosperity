import { html } from '../html.ts';
import type { SafeHtml } from '../html.ts';
import { pageShell } from './layout.ts';
import type { PageContext } from './layout.ts';

/**
 * Écran de connexion : un seul choix, « Se connecter avec une passkey ». Le bouton est piloté par
 * `/assets/interaction.js` (plan 02-11) qui joue la cérémonie contre les routes JSON de l'interaction.
 */
export function renderLoginPage(context: PageContext): SafeHtml {
  return pageShell(
    context,
    'Connexion à Prosperity',
    html`<h1>Connexion à Prosperity</h1>
<p>Connectez-vous avec votre passkey pour autoriser Claude à accéder à votre foyer.</p>
<button type="button" data-action="passkey-login">Se connecter avec une passkey</button>
<p id="error" role="alert"></p>`,
  );
}
