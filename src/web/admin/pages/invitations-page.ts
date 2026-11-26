import type { InvitationSummary } from '../../../modules/identity/public.ts';
import { html } from '../../html.ts';
import type { SafeHtml } from '../../html.ts';
import { adminShell } from './admin-layout.ts';

const STATE_LABELS = {
  usable: 'utilisable',
  expired: 'expirée',
  revoked: 'révoquée',
  consumed: 'utilisée',
} as const;

/** Invitation qui vient d'être créée : son code n'existe que dans cette réponse. */
export interface CreatedInvitation {
  readonly code: string;
  readonly expiresAt: Temporal.Instant;
}

/** Une ligne du tableau ; le bouton de révocation n'existe que pour une invitation utilisable. */
function row(invitation: InvitationSummary): SafeHtml {
  const action =
    invitation.state === 'usable'
      ? html`<button type="button" data-action="revoke-invitation" data-id="${invitation.id}">Révoquer</button>`
      : html``;
  return html`<tr><td>${invitation.displayName}</td><td>${invitation.emailLabel}</td><td>${STATE_LABELS[invitation.state]}</td><td>${invitation.expiresAt.toString()}</td><td>${action}</td></tr>
`;
}

/** Bandeau du code : une seule fois, à la création (la page de liste ne le connaît plus). */
function created(invitation: CreatedInvitation): SafeHtml {
  return html`<section id="created-invitation">
<p>Invitation créée. Transmettez ce code à la personne invitée : il ne sera plus affiché.</p>
<p><code id="invitation-code">${invitation.code}</code></p>
<p>Valable jusqu’au ${invitation.expiresAt.toString()}.</p>
</section>
`;
}

/**
 * Page des invitations : formulaire de création, liste (jamais un code) et, juste après une création,
 * le code rendu une seule fois. Toute valeur est interpolée par `html`, donc échappée.
 */
export function renderInvitationsPage(
  nonce: string,
  invitations: readonly InvitationSummary[],
  justCreated?: CreatedInvitation,
): SafeHtml {
  return adminShell(
    { nonce, scripts: ['webauthn-browser.js', 'admin.js'] },
    'Invitations',
    html`<h1>Invitations</h1>
<p><a href="/">Membres du foyer</a></p>
${justCreated === undefined ? html`` : created(justCreated)}<h2>Inviter un membre</h2>
<label for="invite-name">Nom affiché</label>
<input id="invite-name" autocomplete="off">
<label for="invite-email">Email (étiquette)</label>
<input id="invite-email" autocomplete="off">
<button type="button" data-action="create-invitation">Créer l’invitation</button>
<h2>Invitations</h2>
<table>
<thead><tr><th>Nom</th><th>Email (étiquette)</th><th>État</th><th>Échéance</th><th></th></tr></thead>
<tbody>
${invitations.map(row)}</tbody>
</table>
<p id="error" role="alert"></p>`,
  );
}
