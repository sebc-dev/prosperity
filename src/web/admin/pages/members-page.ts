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
  const link = active
    ? html`<button type="button" data-action="issue-link" data-id="${entry.id}">Lien de rattachement</button>`
    : html`<button type="button" data-action="reactivate-member" data-id="${entry.id}">Réactiver</button>`;
  return html`<tr><td>${entry.displayName}</td><td>${entry.email}</td><td>${ROLE_LABELS[entry.role]}</td><td>${STATUS_LABELS[entry.status]}</td><td>${promote}${revoke}${link}</td></tr>
`;
}

/** Lien de rattachement qui vient d'être émis : son code n'existe que dans cette réponse. */
export interface CreatedLink {
  readonly code: string;
  readonly expiresAt: Temporal.Instant;
  readonly purpose: 'new_device' | 'reactivation';
}

const PURPOSE_TEXT = {
  new_device:
    'Lien de rattachement créé. Transmettez ce code au membre : saisi dans « J’ai une invitation » depuis son nouvel appareil, il ajoute une passkey à son compte.',
  reactivation:
    'Lien de réactivation créé. Transmettez ce code au membre : saisi dans « J’ai une invitation », il réactive son compte et lui fait créer une nouvelle passkey.',
} as const;

/** Page qui rend le code créé, une seule fois : jamais mise en cache, jamais dans la liste des membres. */
export function renderCreatedLinkPage(nonce: string, link: CreatedLink): SafeHtml {
  return adminShell(
    { nonce, scripts: ['webauthn-browser.js', 'admin.js'] },
    'Lien créé',
    html`<h1>Lien créé</h1>
<section id="created-link">
<p>${PURPOSE_TEXT[link.purpose]} Il ne sera plus affiché.</p>
<p><code id="link-code">${link.code}</code></p>
<p>Valable jusqu’au ${link.expiresAt.toString()} ; à usage unique.</p>
</section>
<p><a href="/">Membres du foyer</a></p>
<p id="error" role="alert"></p>`,
  );
}

/** Page d'accueil de l'admin : les membres du foyer (nom, email-étiquette, rôle, statut). */
export function renderMembersPage(nonce: string, members: readonly RosterEntry[]): SafeHtml {
  return adminShell(
    { nonce, scripts: ['webauthn-browser.js', 'admin.js'] },
    'Membres du foyer',
    html`<h1>Membres du foyer</h1>
<label for="link-hours">Durée d’un lien de rattachement (heures, de 1 à 168)</label>
<input id="link-hours" value="24" inputmode="numeric" autocomplete="off">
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
