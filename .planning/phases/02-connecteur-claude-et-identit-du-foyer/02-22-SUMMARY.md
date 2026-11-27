---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 22
subsystem: identity
tags: [reattachment, reactivation, new-device, passkey, admin-page, step-up, rescue-cli, oauth-interaction, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: liens de rattachement, checkReattachmentCode, redeemReattachmentLink, RESCUE_LINK_HOURS, validateLinkDuration (plan 02-21)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: entrée par code dans le flux OAuth (code/check, code/register) et son limiteur (plan 02-18)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: révocation et promotion par la page des membres, step-up, garde du dernier admin (plans 02-19, 02-20)
provides:
  - "Routes d'admin POST /members/:id/reattachment-link (step-up reattachment.issue, durée de 1 à 168 h liée au step-up) et POST /members/:id/reactivate (step-up member.reactivate), code affiché une fois en no-store"
  - "redeemCodeEnrolment : un seul point d'achèvement de l'enrôlement par code, aiguillé par le flux que porte le défi (invitation ou rattachement)"
  - "code/check aiguillé par le préfixe analysé (ATT : rattachement, sinon invitation), refus unique inchangé"
  - "Page des membres : durée du lien, boutons « Lien de rattachement » et « Réactiver », page du code créé"
  - "loadRescueConfig, loadRescueConfigFromProcess ; issueRescueLink ; node src/cli/issue-reattachment-link.ts --member <email>"
affects: [02-23, 02-26]

plan_head_before: 8954c88aaa1aa425f6b7ba28a5ef9257b3509c77
plan_head_after: f40aee94d55a6740ab411b9c082750cdccadb5bb
commits: 4

actuals:
  tokens: 70000
  tasks: 3
  commits: 4

tech-stack:
  added: []
  patterns:
    - "Un défi d'enrôlement porte son flux (context.flow) : le navigateur n'annonce rien, le serveur consomme le défi une fois puis le rend au service du flux par un magasin de relecture"
    - "Prélude commun des actes d'admin sur un membre (authorised) : corps validé, cible de l'URL, step-up lié à l'action et à ses paramètres ; la durée du lien fait partie des paramètres signés"
    - "Commande de secours : configuration minimale (deux variables), composition dédiée sans HTTP ni WebAuthn, exit codes 0/1/2, sortie standard réservée au code"

key-files:
  created:
    - src/modules/identity/application/code-redeem.ts
    - src/modules/identity/application/code-redeem.test.ts
    - src/composition/rescue.ts
    - src/cli/issue-reattachment-link.ts
    - test/reattachment.int.test.ts
    - test/rescue-cli.int.test.ts
    - test/support/reattachment-journey.ts
  modified:
    - src/web/interactions.ts
    - src/web/admin/member-routes.ts
    - src/web/admin/pages/members-page.ts
    - src/web/assets/admin.js
    - src/web/assets/interaction.js
    - src/composition/admin.ts
    - src/composition/public.ts
    - src/config/index.ts
    - src/config/index.test.ts
    - src/modules/identity/application/reattachment.ts
    - src/modules/identity/public.ts

key-decisions:
  - "L'aiguillage du `code/register` se fait par le défi, pas par le navigateur : un enrôlement n'envoie pas le code, seulement la réponse WebAuthn ; `redeemCodeEnrolment` consomme le défi une fois, lit `context.flow` et rend le défi au service du flux. Aucune route publique ajoutée, `PUBLIC_ROUTES` inchangée, limiteur de `code/check` conservé"
  - "Le rattachement n'ajoute aucune route publique ni aucun script d'aiguillage côté page : la même saisie « J'ai une invitation » sert aux deux codes, même refus unique `invitation_unusable`"
  - "La durée du lien est un paramètre du step-up (`{ memberId, hours }`) : une assertion émise pour 1 h ne débloque pas 168 h ; le corps n'accepte que 1 à 3 chiffres"
  - "La commande de secours retrouve le membre par `lower(email)` dans la liste des membres (foyer de quelques personnes, email unique en base) et n'exige que l'annuaire, la transaction et l'horloge : `issueReattachmentLink` voit son type de dépendances restreint (aucun changement de comportement)"
  - "La commande écrit le code sur la sortie standard, jamais dans un journal ; les erreurs de configuration et de base (nom de variable, jamais la valeur) vont sur la sortie d'erreur avec le code 1"

requirements-completed: [CONN-06, CONN-07]

duration: 35min
completed: 2026-11-27
status: complete
---

# Phase 2 Plan 22 : Rattachement et réactivation par la page, commande de secours Summary

**L'admin émet depuis la page des membres un lien `ATT-…` (step-up lié au membre et à la durée) ou un lien de réactivation ; saisi dans « J'ai une invitation » du flux OAuth, il ajoute une passkey au même membre (même `member.id` dans `get_household_context`) ou remet un membre révoqué en activité, avec le même refus unique qu'une invitation ; la commande `node src/cli/issue-reattachment-link.ts --member <email>` n'émet qu'un lien de 1 h pour un membre actif, audité `cli`.**

## Ce qui a été construit

Tâche 1 (tracer). `code/check` aiguille par le préfixe analysé (`parseCode`, réexporté par `public.ts`) : `ATT` vers `checkReattachmentCode`, le reste vers `checkCode` (qui refuse un code mal formé). `code/register` ne reçoit pas le code, seulement la réponse WebAuthn : le nouveau service `redeemCodeEnrolment` consomme le défi une seule fois, lit son `context.flow` (écrit au contrôle du code) et délègue à `redeemReattachmentLink` ou à `redeemInvitation` en leur remettant le défi par un magasin de relecture (aucun second accès à la base, atomicité inchangée). Côté admin, `member-routes.ts` ajoute `POST /members/:id/reattachment-link` (step-up `reattachment.issue` lié à `{ memberId, hours }`) et `POST /members/:id/reactivate` (step-up `member.reactivate`) ; la réponse est une page qui affiche le code une fois, `Cache-Control: no-store`. La page des membres porte le champ de durée (24 h par défaut), « Lien de rattachement » pour les actifs et « Réactiver » pour les révoqués ; `admin.js` joue le step-up. Traceur contre PostgreSQL réel : Bob entre avec sa passkey (jeton, `member.id` = Bob), l'admin émet un lien par la page, Bob le saisit avec un second authentificateur logiciel, `get_household_context` rend le même `member.id`, Bob a deux passkeys actives, audits `reattachment.issue` puis `reattachment.consume`, la nouvelle passkey ouvre ensuite l'accès seule.

Tâche 2. Intégration : réactivation de bout en bout (révoqué par la page, jeton d'accès refusé, réactivé par la page, nouvel authentificateur, même `member.id`, statut `active`, `revoked_at` nul, ancienne passkey `disabled_at` non nul et refusée au login, refresh token d'avant la révocation `invalid_grant`, audits `member.revoke`, `member.reactivate`, `reattachment.issue`, `reattachment.consume`) ; lien consommé, expiré (horloge avancée de 25 h), révoqué, inconnu, mal formé ou devenu sans objet : même statut et même corps (`toEqual`) que le refus d'une invitation consommée ; refus à l'émission d'un `new_device` pour un révoqué (409 `member_revoked`) et d'une réactivation pour un actif (409 `member_active`), sans audit ; durée refusée hors de 1 à 168 h, lien de 1 h effectivement de 1 h en base ; step-up absent : 403 sans écriture ; contenu de la page des membres.

Tâche 3 (TDD). `loadRescueConfig` n'exige que `PROSPERITY_DATABASE_URL` et `PROSPERITY_PUBLIC_ORIGIN` (mêmes validateurs que la config complète, aucune valeur dans les messages). `issueRescueLink({ db, clock, email })` retrouve le membre par `lower(email)`, émet un lien `new_device` de `RESCUE_LINK_HOURS` pour l'acteur `{ kind: 'cli' }` ; inconnu : `unknown-member`, révoqué : `member-revoked`, sans lien ni audit. La commande `src/cli/issue-reattachment-link.ts` n'accepte que `--member <email>` (`parseArgs` strict), écrit le code et l'échéance une fois sur la sortie standard, sort 0, refuse avec 1 (membre inconnu ou révoqué, configuration ou base inutilisables) et 2 (tout autre argument, option manquante ou sans valeur). Elle n'importe aucun service de gouvernance ni d'invitation (`grep` vide). Tests : lancement réel par `execFile` sous le rôle applicatif, préfixe `ATT-` sur la sortie, code de sortie, ligne d'audit `actor_kind = 'cli'`, `issued_via = 'cli'`, `expires_at - created_at = 1 hour`, aucune écriture sur les sorties 1 et 2.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | 7688a15 | feat : aiguillage par le défi, routes d'admin de rattachement et de réactivation, page des membres, traceur d'intégration, `redeemCodeEnrolment` et ses tests unitaires |
| 2 | f1f7383 | test : réactivation par la page, refus indistinguables des invitations, objet et durée du lien, step-up, page |
| 3 | 5a5a8d2 | feat : config de secours, `issueRescueLink`, CLI, tests (RED+GREEN, voir plus bas) |
| 3 (refactor) | f40aee9 | refactor : prélude `authorised` des actes sur les membres (clones de la gate) |

## TDD (tâche 3)

Tâche 3 `tdd="true"`. Les tests ont été écrits en premier et vus échouer (RED mesuré : 6 tests de `src/config` en échec sur l'export manquant, suite d'intégration de la commande en échec sur l'import manquant), mais le commit RED seul a été refusé par le pré-commit (ESLint typé : imports de symboles inexistants, 31 erreurs `no-unsafe-*`). Les hooks ne se contournent pas : RED et GREEN sont dans le même commit (5a5a8d2). Le plan lui-même est `type: execute` et la tâche 1 est un traceur, sans obligation de gate TDD de plan.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 1 - Bug de conception du plan] Aiguillage de `code/register` par le préfixe impossible**
- **Trouvé pendant :** tâche 1.
- **Problème :** le plan dit « code/check et code/register aiguillés par le préfixe du code », mais `code/register` ne reçoit pas le code (seulement la réponse WebAuthn). Un aiguillage annoncé par la page aurait cassé les clients qui n'envoient pas ce signal (helper `redeemWithInvitation` du dépôt) ; consommer le défi par le mauvais service le brûle sans effet.
- **Correction :** `redeemCodeEnrolment` (application) : défi consommé une seule fois, flux lu dans `context.flow`, défi rendu au service du flux par un magasin de relecture. Aucune route ni script d'aiguillage ajouté.
- **Fichiers :** `src/modules/identity/application/code-redeem.ts` (+ test), `src/web/interactions.ts`, `src/modules/identity/public.ts`.
- **Commit :** 7688a15.

**2. [Règle 3 - Bloquant] Clones détectés par la gate `duplication`**
- Prélude des trois actes de `member-routes.ts` factorisé dans `authorised()`.
- **Commit :** f40aee9.

**3. [Règle 3 - Bloquant] Lint et knip**
- `composePublicApp` dépassait 60 lignes : `reattachmentDeps` extrait dans `composition/public.ts`. Une expression `[0-9]` remplacée par `\d`, un gabarit imbriqué et une assertion de type de test remplacés. Types `AdminLinkResponse`, `CodeRedeemDeps` non exportés (knip). Aucun seuil touché.

### Choix

**4. [Choix] Fichiers hors liste du plan**
- `src/modules/identity/application/code-redeem.ts` et son test, `test/support/reattachment-journey.ts`, `src/web/assets/interaction.js` (texte du refus : « demandez un nouveau code » au lieu de « une nouvelle invitation », valable pour les deux codes), `src/modules/identity/application/reattachment.ts` (type de dépendances d'émission restreint, aucun comportement changé), `src/modules/identity/public.ts`.

**5. [Choix] Page du code créé**
- Le code s'affiche sur une page dédiée (`renderCreatedLinkPage` dans `members-page.ts`) plutôt que sur la page des membres, dont les dépendances ne portent pas la liste des membres ; `admin.js` la substitue au corps comme pour les invitations. La liste des membres ne montre jamais de code.

**Total des déviations :** 5 (3 automatiques, 2 choix). Aucun changement de périmètre.

## Écart ouvert (non traité, à décider)

**Jeton d'accès émis avant la révocation redevenu valable après la réactivation.** Le plan demande « un jeton émis avant la révocation toujours refusé ». Constat mesuré : pendant la révocation il est refusé (401, statut relu en base), mais après la réactivation un JWT d'accès d'avant la révocation est de nouveau accepté jusqu'à son expiration naturelle (10 à 15 minutes), parce que le vérifieur (`src/mcp/auth.ts`) ne relit que le statut du membre et que `revoked_at` est effacé à la réactivation. Les refresh tokens et les grants d'avant la révocation restent morts (testé : `invalid_grant`). Le correctif demande une vraie conception (colonne ou claim de génération de jetons portée par oidc-provider, migration 0008, vérifieur), non réalisable par une comparaison d'`iat` : oidc-provider date les jetons à la seconde réelle, la gate de test fige l'horloge applicative. Non traité ici (Règle 4 : décision d'architecture) ; l'assertion correspondante n'est donc pas dans `test/reattachment.int.test.ts` (elle y est pour la période de révocation et pour les refresh tokens). Consigné dans le rapport de l'exécuteur ; le registre `.planning/WINDOWS.md` n'a pas été commité (fichier partagé entre exécuteurs parallèles).

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full` (reports/gate.json, commit f40aee9). `integration`, `mutation`, `coverage`, `duplication`, `deadcode`, `arch`, `lint`, `typecheck`, `sast` passent. `lint-security` reste advisory (212 constats, 218 avant le refactor de `member-routes.ts`). Aucun fichier de `quality/**` touché, aucune dépendance ajoutée, `test/contract/**` et la surface `tools/list` non touchés. Aucune migration (0008 non utilisée). Aucune route publique ajoutée : `PUBLIC_ROUTES` couvre déjà `code/check` et `code/register`, dont le limiteur de 10 par minute et par IP sur `code/check` est conservé.

## Known Stubs

Aucun.

## Threat Flags

| Flag | File | Description |
|------|------|-------------|
| threat_flag: stale-access-token | src/mcp/auth.ts | Un jeton d'accès d'avant la révocation redevient valable après la réactivation, jusqu'à son expiration (voir « Écart ouvert ») |

T-02-44 (acceptée) : la commande de secours n'a qu'une fonction (aucun import de gouvernance ni d'invitation, testé par `execFile` avec toute autre option refusée en code 2), membre actif seulement, audit `cli`, lien de 1 h, code jamais journalisé. T-02-SC : aucune installation.

## Notes pour les plans suivants

- Les actes d'admin sur un membre passent par `authorised()` dans `member-routes.ts` : ajouter un acte = un `MemberAct` (schéma, action de step-up, paramètres liés).
- `revokeReattachmentLink` (plan 02-21) n'a toujours pas de route d'admin (le plan 02-22 ne l'exigeait pas) ; si elle est ajoutée, réutiliser `authorised()`.
- Les tests d'un parcours de membre dans le flux OAuth s'appuient sur `test/support/reattachment-journey.ts` (`tokensVia`, `enterWithCode`, `enterWithPasskey`) : un consentement déjà accordé mène directement au callback, le helper gère les deux cas.
- La commande de secours exige `PROSPERITY_PUBLIC_ORIGIN` pour l'affichage de l'instruction de saisie ; elle ne lit ni les clés de signature ni les secrets d'admin.

## Self-Check: PASSED

- Fichiers : les 7 fichiers créés et les 11 modifiés existent ; `git status` propre avant ce résumé.
- Commits : 7688a15, f1f7383, 5a5a8d2, f40aee9 présents dans l'historique ; `git rev-list --count 8954c88..HEAD` = 4 avant le commit du résumé.
