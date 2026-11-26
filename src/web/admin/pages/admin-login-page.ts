import { html } from '../../html.ts';
import type { SafeHtml } from '../../html.ts';
import { adminShell } from './admin-layout.ts';

/**
 * Page de connexion de l'admin : un seul bouton. `/assets/admin.js` joue la cérémonie d'assertion
 * (passkey, vérification d'utilisateur exigée par le serveur) puis mène à la page des membres.
 */
export function renderAdminLoginPage(nonce: string): SafeHtml {
  return adminShell(
    { nonce, scripts: ['webauthn-browser.js', 'admin.js'] },
    'Connexion de l’administrateur',
    html`<h1>Connexion de l’administrateur</h1>
<p>Connectez-vous avec la passkey de votre compte administrateur.</p>
<button type="button" data-action="login">Se connecter avec une passkey</button>
<p id="error" role="alert"></p>`,
  );
}
