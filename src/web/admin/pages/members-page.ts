import type { RosterEntry } from '../../../modules/identity/public.ts';
import { html } from '../../html.ts';
import type { SafeHtml } from '../../html.ts';
import { adminShell } from './admin-layout.ts';

const ROLE_LABELS = { admin: 'administrateur', member: 'membre' } as const;
const STATUS_LABELS = { active: 'actif', revoked: 'révoqué' } as const;

/** Une ligne du tableau : toute valeur est interpolée par `html`, donc échappée. */
function row(entry: RosterEntry): SafeHtml {
  const active = entry.status === 'active';
  const promote =
    active && entry.role === 'member'
      ? html`<button type="button" data-action="promote-member" data-id="${entry.id}">Promouvoir admin</button>`
      : html``;
  const revoke = active
    ? html`<button type="button" data-action="revoke-member" data-id="${entry.id}">Révoquer</button>`
    : html``;
  return html`<tr><td>${entry.displayName}</td><td>${entry.email}</td><td>${ROLE_LABELS[entry.role]}</td><td>${STATUS_LABELS[entry.status]}</td><td>${promote}${revoke}</td></tr>
`;
}

/** Page d'accueil de l'admin : les membres du foyer (nom, email-étiquette, rôle, statut). */
export function renderMembersPage(nonce: string, members: readonly RosterEntry[]): SafeHtml {
  return adminShell(
    { nonce, scripts: ['webauthn-browser.js', 'admin.js'] },
    'Membres du foyer',
    html`<h1>Membres du foyer</h1>
<table>
<thead><tr><th>Nom</th><th>Email (étiquette)</th><th>Rôle</th><th>Statut</th><th></th></tr></thead>
<tbody>
${members.map(row)}</tbody>
</table>
<p><a href="/invitations">Invitations</a></p>
<button type="button" data-action="logout">Se déconnecter</button>
<p id="error" role="alert"></p>`,
  );
}
