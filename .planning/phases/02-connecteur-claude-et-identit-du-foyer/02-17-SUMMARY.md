---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 17
subsystem: identity
tags: [admin, step-up, webauthn, invitation, csrf, express, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: createInvitation, listInvitations, revokeInvitation, table admin_stepups (plan 02-12)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: requireAdminSession, adminOf, session d'admin par passkey (plan 02-16)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: constantTimeEqual, createIdentityUnitOfWork, authentificateur logiciel (plans 02-05 et 02-09)
provides:
  - "Application : startStepUp, verifyStepUp (nonce lié à l'acte et au condensat de ses paramètres, 2 min, usage unique)"
  - "Ports StepUpStore et MemberPasskeys ; adaptateurs createStepUpStore et createMemberPasskeys"
  - "Application : checkAssertion partagé par la connexion et le step-up"
  - "Web : POST /stepup/options, GET /invitations, POST /invitations, POST /invitations/:id/revoke, confirmStepUp"
  - "Actions de step-up invitation.create et invitation.revoke"
  - "Tests : helpers adminLogin et adminStepUp (test/support/admin.ts), harness step-up, test/admin-invitations.int.test.ts"
affects: [02-18, 02-19, 02-20, 02-22]

plan_head_before: 3082ef7057e07417884e34fe8ff44a03d158dcd3
plan_head_after: 79dcd0683beb4ef43943c1a7935203680e01f3a5
commits: 3

actuals:
  tokens: 52000
  tasks: 2
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Step-up par acte : le défi de l'assertion est le nonce ; il est consommé par un seul UPDATE conditionnel (consumed_at IS NULL AND expires_at > $now RETURNING) AVANT toute autre vérification, donc une assertion refusée brûle son nonce"
    - "Condensat des paramètres = SHA-256 du JSON canonique (clés triées) comparé par constantTimeEqual ; le nonce tient lieu de jeton CSRF en plus de Origin/Sec-Fetch-Site et SameSite=Strict"
    - "confirmStepUp(deps, res, act, assertionBrute) : point unique des routes d'acte, 403 `step_up_required` sans écriture, rend l'admin qui agit"

key-files:
  created:
    - src/modules/identity/application/step-up.ts
    - src/modules/identity/application/step-up.test.ts
    - src/modules/identity/application/assertion.ts
    - src/modules/identity/adapters/db/stepup-store.ts
    - src/web/admin/stepup-routes.ts
    - src/web/admin/invitation-routes.ts
    - src/web/admin/pages/invitations-page.ts
    - test/admin-invitations.int.test.ts
    - test/support/step-up-harness.ts
  modified:
    - src/modules/identity/application/ports.ts
    - src/modules/identity/application/passkey-login.ts
    - src/modules/identity/adapters/db/passkey-store.ts
    - src/modules/identity/adapters/webauthn/simplewebauthn.ts
    - src/modules/identity/public.ts
    - src/web/admin/admin-app.ts
    - src/web/admin/pages/members-page.ts
    - src/web/assets/admin.js
    - src/composition/admin.ts
    - test/support/admin.ts

key-decisions:
  - "Le nonce est le défi renvoyé par `authenticationOptions` (32 octets aléatoires de la bibliothèque), pas un défi fourni par nous : la valeur lue dans `clientDataJSON` est ainsi, sans ambiguïté d'encodage, celle qui est stockée"
  - "`authenticationOptions(allowCredentialIds?)` : la demande de step-up est limitée aux passkeys actives de l'admin (port `MemberPasskeys`), mais la garantie réelle reste la vérification : passkey du même membre que la session, non désactivée"
  - "Une assertion absente ou illisible dans le corps d'un acte rend 403 (pas 400) : sans step-up valable, l'acte est refusé et n'écrit rien ; seul un corps mal formé hors assertion rend 400"
  - "La création répond par la page HTML qui porte le code (`Cache-Control: no-store`) ; le script d'admin la substitue au corps de la page sans exécuter de script, la liste (GET) ne le connaît jamais"
  - "`listInvitations` ne vérifie pas le rôle : la garde `requireAdminSession` relit le rôle admin et le statut en base à chaque requête avant d'y arriver"

requirements-completed: [FOY-02]

duration: 70min
completed: 2026-11-26
status: complete
---

# Phase 2 Plan 17 : Invitations depuis la page d'admin, protégées par step-up Summary

**Un admin connecté invite un membre depuis sa page : chaque acte (création, révocation) exige une assertion passkey fraîche liée à l'action et au condensat de ses paramètres (nonce à usage unique, 2 minutes, consommé atomiquement), le code `INV-…` n'apparaît qu'une fois dans la réponse de création, et rien ne passe par le modèle.**

## Ce qui a été construit

Tâche 1 (tracer). `startStepUp` relit le rôle de l'acteur en base, limite la demande aux passkeys actives de l'admin (UV exigée), stocke le défi comme nonce avec membre, action, condensat des paramètres et échéance à 2 minutes. `verifyStepUp` relit le rôle, consomme le nonce annoncé par `clientDataJSON` avant tout, puis vérifie dans l'ordre membre, action, condensat (temps constant), passkey connue, active et du même membre, assertion contre l'origine d'admin, compteur. Côté web : `POST /stepup/options` (session exigée, 30 appels par minute et par IP), `GET /invitations` (liste sans code), `POST /invitations` (step-up `invitation.create` sur `{ emailLabel, displayName }` puis `createInvitation`, page avec le code et `no-store`), `POST /invitations/:id/revoke` (step-up `invitation.revoke` sur `{ invitationId }` pris dans l'URL). Page serveur `invitations-page.ts` (tout échappé par `html`), lien depuis la page des membres, `admin.js` joue options, assertion puis envoi de l'acte ; `composition/admin.ts` câble le tout. Traceur contre PostgreSQL réel : admin connecté, step-up, création, code au format `INV-XXXX-XXXX-XXXX-XXXX` dans la réponse (`Cache-Control: no-store`), absent de `GET /invitations`, une ligne d'invitation, audit `invitation.create` ; sans assertion ou avec un défi jamais émis, 403 et aucune ligne.

Tâche 2 (TDD). `step-up.test.ts` (faux en mémoire, jamais `vi.mock(`, jamais PostgreSQL, `fixedClock`) : état stocké exact (condensat du JSON canonique, échéance +2 min), liste des passkeys passée aux cérémonies, refus par `toBe`/`toEqual` exacts pour nonce rejoué, action différente, paramètres modifiés, 2 min 01 s et 2 min pile (1 min 59 s accepté), nonce inconnu ou `clientDataJSON` sans défi, nonce émis à un autre membre, passkey d'un autre membre, session non admin (nonce non consommé), passkey inconnue ou désactivée, assertion non vérifiée (nonce brûlé), compteur qui ne progresse pas. Intégration : révocation par la page (audit `invitation.revoke`, `checkCode` rend `invitation-unusable`, liste « révoquée » sans bouton), nonce de `invitation.create` présenté à la révocation = 403 (invitation intacte), nonce émis pour une autre cible = 403, invitation inconnue = 404 après step-up valable, rejeu = 403 (une seule invitation), paramètres modifiés = 403, nonce de 2 min 01 s = 403, sans session = 303 vers `/login` pour les trois routes (aucun nonce écrit), hors origine d'admin = 403.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | ae7aba8 | feat : step-up par acte, routes et page des invitations, script d'admin, helper `adminStepUp`, traceur d'intégration |
| 2 | df71e50 | test : refus du step-up aux bornes (unitaires) et révocation, rejeu, échéance, origine (intégration) |
| 2 (suite) | 79dcd06 | refactor : `checkAssertion` et `confirmStepUp` partagés (clones détectés par la gate) |

## TDD (tâche 2)

Plan `type: execute`, tâche 2 `tdd="true"`. Comme aux plans 02-05, 02-09, 02-12 et 02-16, le traceur contient par construction la logique que la tâche 2 éprouve : les tests de la tâche 2 étaient verts dès leur première exécution, sans phase RED observable ni commit RED séparé (les seuls échecs rencontrés étaient des erreurs de typage ou de seuils de lint dans les tests, corrigés dans le test et jamais dans le code). Compensation par la mesure : la gate `mutation` (Stryker sur domaine et application) passe, valeurs aux bornes exactes des deux côtés de l'échéance, raisons de refus comparées une à une.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] Fichiers non listés au plan**
- `src/modules/identity/application/ports.ts` : `authenticationOptions(allowCredentialIds?)`, ports `MemberPasskeys` et `StepUpStore`.
- `src/modules/identity/adapters/webauthn/simplewebauthn.ts` : passe `allowCredentials` à la bibliothèque (le plan exige « options limitées aux passkeys de l'admin » mais aucun port ne les listait).
- `src/modules/identity/adapters/db/passkey-store.ts` : `createMemberPasskeys` (passkeys actives d'un membre).
- `src/web/admin/pages/members-page.ts` : lien vers `/invitations` (sinon la page n'est atteignable que par URL).
- `src/modules/identity/application/assertion.ts` et `passkey-login.ts` : voir 2.
- `test/support/step-up-harness.ts` : faux en mémoire des ports (dépasserait `max-lines` dans le fichier de test), précédent des plans 02-09, 02-12, 02-16 ; `assertionFor` est réutilisé de `admin-session-harness.ts`.
- **Commit :** ae7aba8, df71e50

**2. [Règle 3 - Bloquant] Clones détectés par la gate `duplication`**
- **Problème :** la queue de vérification d'une assertion (vérification, compteur, usage) existait déjà dans `finishPasskeyLogin`, et les routes de création et de révocation répétaient la séquence assertion, step-up, refus.
- **Correction :** `checkAssertion` (`application/assertion.ts`) partagé par la connexion et le step-up (les tests de `passkey-login` passent inchangés) ; `confirmStepUp` (`stepup-routes.ts`) partagé par les routes d'acte, réutilisable par les plans 02-19, 02-20 et 02-22.
- **Commit :** 79dcd06

**3. [Règle 3 - Bloquant] Seuils de lint**
- `verifyStepUp` découpée (`max-params` 4, complexité cognitive 10) : l'acte est passé en un objet `{ action, params }` (`StepUpAct`) ; `redeemNonce` et `verifyAssertion` en fonctions séparées ; blocs `describe` des tests scindés (`max-lines-per-function`). Aucun seuil touché.
- **Commit :** ae7aba8, df71e50

**4. [Règle 3 - Bloquant] Knip : exports inutilisés**
- `StepUpGrant`, `StepUpParams`, `StartStepUpError`, `VerifyStepUpError` ne sont pas exportés ; `public.ts` n'exporte que `createStepUpStore`, `createMemberPasskeys`, `startStepUp`, `verifyStepUp`, `StepUpAct`, `StepUpDeps` et `InvitationSummary`. `CreateInvitationError` et `RevokeInvitationError` ne sont pas réexportés : les routes comparent les chaînes d'erreur sans nommer les types.
- **Commit :** ae7aba8, 79dcd06

### Choix

**5. [Choix] Signature `startStepUp(deps, actor, act)` / `verifyStepUp(deps, actor, act, assertion)`**
- Dépendances en premier paramètre (convention du module) et acte en objet ; le plan écrivait `verifyStepUp(session, action, params, assertion)`.

**6. [Choix] Nonce = défi des options de la bibliothèque**
- Le plan écrit `generateAuthenticationOptions({ challenge: nonce })` : une chaîne passée ainsi est encodée en UTF-8 puis base64url par la bibliothèque, donc différente de ce que `clientDataJSON` annonce. Stocker `options.challenge` évite toute divergence d'encodage ; le défi reste aléatoire (32 octets) et à usage unique.

**7. [Choix] Absence d'assertion = 403**
- Le critère d'acceptation veut un 403 « sans assertion de step-up » ; un champ `assertion` manquant ou illisible est donc traité comme un step-up manquant (403), un corps mal formé hors assertion reste 400.

**Total des déviations :** 7 (4 automatiques, 3 choix). Aucun changement de périmètre.

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full` (reports/gate.json). `lint-security` reste advisory : 217 constats (216 avant ce plan, un nouveau constat de ce plan). `duplication` : passe, 4 constats `clone-in-tests` préexistants (advisory), aucun `new-clone` (deux clones signalés à la première passe, résolus par le refactor 79dcd06). `test/contract/**` et le snapshot `tools-list` non touchés (aucun outil MCP ajouté) ; `PUBLIC_ROUTES` non touché (aucune route sur l'application publique : tout vit dans `createAdminApp`) ; aucune dépendance ajoutée.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-35 mitigé : nonce lié à l'action et au condensat des paramètres, 2 minutes, usage unique (consommation atomique, rejeu et échéance testés), `Origin` et `Sec-Fetch-Site` exigés par `sameOriginWrites` (test hors origine), cookie `SameSite=Strict` (plan 02-16). T-02-SC : aucune installation.

## Notes pour les plans suivants

- 02-19, 02-20 et 02-22 : monter les routes d'acte derrière `requireAdminSession` et appeler `confirmStepUp(deps, res, { action, params }, req.body.assertion)` ; il rend l'admin qui agit ou a déjà répondu 403. Côté page, `admin.js` expose `stepUp(action, params)` (options puis assertion).
- `/stepup/options` accepte toute action de la forme `objet.verbe` : le nonce n'autorise que l'acte pour lequel il a été émis, à vérifier par `verifyStepUp` avec la même action côté serveur.
- La cérémonie en navigateur réel (`startAuthentication`) et le remplacement du corps par la réponse de création ne sont pas exécutés par les tests (le pilote joue les mêmes routes JSON) : une vérification manuelle avec une vraie passkey reste à faire.
- Le rapprochement `userHandle` de l'assertion / membre de la passkey reste ouvert depuis 02-05 : le step-up s'appuie sur le propriétaire de la passkey en base.
- Les lignes `admin_stepups` consommées ou expirées ne sont pas purgées ici (pas de nettoyage planifié encore).

## Self-Check: PASSED

- Fichiers : les 9 fichiers créés et 10 modifiés existent ; `git status` propre avant ce résumé.
- Commits : ae7aba8, df71e50 et 79dcd06 présents dans l'historique de la branche ; `git rev-list --count 3082ef7..HEAD` = 3 avant le commit du résumé.
