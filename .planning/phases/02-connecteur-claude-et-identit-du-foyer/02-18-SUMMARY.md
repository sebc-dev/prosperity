---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 18
subsystem: identity
tags: [oauth, invitation, webauthn, rate-limit, interaction, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: checkCode, redeemInvitation, erreur invitation-unusable (plan 02-12)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: createInteractionRoutes, interactionResult login, écran de login (plan 02-10) ; interaction.js (plan 02-11)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: PUBLIC_ROUTES, isPublicRoute, ingress cloudflared dérivé (plan 02-13)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: invitation créée par la page d'admin avec step-up, adminStepUp (plan 02-17)
provides:
  - "Web : POST /interaction/:uid/code/check et /code/register (invitation -> login du nouveau membre)"
  - "Écran de login : « J'ai une invitation » (code, puis passkey) à côté de « Se connecter avec une passkey »"
  - "Limiteur express-rate-limit dédié à code/check (10 par minute et par IP)"
  - "Allowlist publique et ingress cloudflared : code/check et code/register"
  - "Tests : test/invitations.int.test.ts (traceur), test/invitation-refusals.int.test.ts ; support invitation-journey, redeemWithInvitation, captureLogs"
affects: [02-19, 02-20, 02-22, 02-26]

plan_head_before: 0785bdaa3b75d015291be5691f0c050276aa8f36
plan_head_after: faa266f233566b567ccc93918d8ee688e9c8cba2
commits: 4

actuals:
  tokens: 48000
  tasks: 2
  commits: 4

tech-stack:
  added: []
  patterns:
    - "Refus unique d'un code : tout échec de code/check, et tout échec de code/register sauf l'enrôlement refusé, rend 400 {error:'invitation_unusable'} ; seule une passkey refusée par la vérification rend 400 {error:'registration_failed'} (l'appelant détient déjà un défi valide, rien n'est révélé de l'état du code)"
    - "Le code ne vit que dans le corps de code/check : il n'est ni journalisé ni stocké (seul son condensat entre dans le défi), les lignes pino sont de plus rédigées sur *.code"
    - "Une invitation qui expire pendant l'enrôlement est testée en ramenant son échéance à une seconde : l'horloge ne peut pas avancer de 7 jours sans expirer d'abord l'interaction (1 h) et le défi (5 min)"

key-files:
  created:
    - test/invitations.int.test.ts
    - test/invitation-refusals.int.test.ts
    - test/support/invitation-journey.ts
  modified:
    - src/web/interactions.ts
    - src/web/pages/login-page.ts
    - src/web/assets/interaction.js
    - src/web/public-app.ts
    - src/web/public-routes.ts
    - src/web/public-routes.test.ts
    - src/web/cloudflared-ingress.test.ts
    - src/composition/public.ts
    - test/support/app.ts
    - test/support/oauth-flow.ts

key-decisions:
  - "Un code mal formé rend le même refus 400 invitation_unusable qu'un code inconnu, expiré, révoqué ou consommé : aucune cause ne sort de code/check"
  - "Les trois issues de redeemInvitation (défi invalide, défi périmé, invitation devenue inutilisable) se rendent par le même refus ; l'enrôlement refusé par la vérification WebAuthn rend registration_failed, distinct, et laisse l'invitation intacte (le défi, lui, est consommé : le navigateur refait un code/check)"
  - "Limiteur à 10 essais par minute et par IP sur code/check seul (code/register exige un défi émis par code/check, donc déjà borné par lui) ; un code fait 80 bits"
  - "Les routes publiques sont ajoutées à PUBLIC_ROUTES par le même motif d'alternance (code/check|code/register) : l'ingress cloudflared dérivé suit sans autre changement"
  - "Le champ du code est masqué par l'attribut hidden, basculé par le script : aucun style en ligne ni gestionnaire en ligne, la CSP à nonce est inchangée"

patterns-established:
  - "invitation-journey : foyer d'Alice (admin connectée), application d'admin et application publique sur une même base et une même horloge ; un foyer neuf par test (l'ordre des tests est aléatoire)"

requirements-completed: [FOY-02, FOY-03]

duration: 40min
completed: 2026-11-26
status: complete
---

# Phase 2 Plan 18 : Entrée du foyer par invitation dans le flux OAuth Summary

**Un invité tape le code reçu de l'admin sur l'écran de login OAuth de claude.ai, crée sa passkey, consent, et Claude agit sous sa nouvelle identité de `member` ; toute invitation inutilisable reçoit le même 400 `invitation_unusable`, `code/check` est limité en débit et aucun outil MCP ne touche un code.**

## Ce qui a été construit

- **Routes publiques** (`src/web/interactions.ts`) : `POST /interaction/:uid/code/check` (`checkCode`, rend les options d'enrôlement sans consommer) et `POST /interaction/:uid/code/register` (`redeemInvitation(…, publicOrigin)` puis `interactionResult` avec `{ login: { accountId: <nouveau membre>, remember: false } }`, fusionné avec la dernière soumission). Mêmes gardes que les routes de passkey : `Origin` égal à l'origine publique et `Sec-Fetch-Site: same-origin`, interaction liée au cookie, prompt `login` exigé, corps borné à 16 ko, code borné à 64 caractères.
- **Écran de login** : bouton « J'ai une invitation » qui révèle le champ du code et « Créer ma passkey et continuer » ; `interaction.js` enchaîne `code/check`, `startRegistration`, `code/register`, puis suit `redirectTo` (le consentement et le retour vers claude.ai sont ceux du flux existant, y compris le consentement mémorisé de D-09, inchangé).
- **Public** : limiteur `express-rate-limit` (10 par minute et par IP) sur `/interaction/:uid/code/check` ; `PUBLIC_ROUTES` complété (`code/check|code/register`) avec ses tests (publics, mauvaise méthode, corpus refusé) et le corpus de l'ingress cloudflared ; `composePublicApp` câble `ceremonies`, `challenges` (partagés avec le login par passkey), l'annuaire, `createInvitationStore` et `createIdentityUnitOfWork`.
- **Tests** : traceur `test/invitations.int.test.ts` (admin amorcé, step-up, invitation par la page, flux OAuth public, enrôlement par l'authentificateur logiciel, consentement, jeton, `get_household_context` rend `role: 'member'`, l'email-étiquette et le nom de l'invitation, deux lignes d'audit `invitation.create` par l'admin et `invitation.consume` par le nouveau membre) ; `test/invitation-refusals.int.test.ts` (8 cas, voir ci-dessous).

## Preuves (tâche 2)

- Expiré, révoqué, consommé, inconnu, mal formé : même statut et même texte de corps, par `code/check` et, pour les trois causes réelles, par `code/register` (le code a été contrôlé, puis l'invitation devient inutilisable avant l'enrôlement).
- Deux `code/register` concurrents (`Promise.all`) : un 200 et un 400 `invitation_unusable`, un seul membre porte l'email de l'invitation, deux passkeys en tout (celle d'Alice et celle de l'invité), une seule ligne `invitation.consume`.
- Passkey forgée (mauvaise origine) : 400 `registration_failed`, corps illisible : 400 `invalid_request` ; `consumed_at IS NULL`, aucun membre ni passkey créés ; un nouvel essai valide réussit ensuite.
- `code/check` répond 429 au-delà du seuil (index entre 1 et 20 dans le test, les réponses précédentes étant toutes 400) ; `code/register` n'est pas limité.
- Aucune ligne pino (niveau `trace`, capturée par `captureLogs`) ne contient un code, ni sa forme sans tirets, ni `INV-`.
- La surface `tools/list` d'un jeton d'admin ne contient ni `invit` ni paramètre `code` ; le snapshot de contrat n'est pas modifié.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Invitation « expirée » pendant l'enrôlement impossible par l'horloge seule**
- **Found during:** Tâche 2
- **Issue:** avancer l'horloge de 7 jours entre `code/check` et `code/register` expire aussi l'interaction oidc-provider (1 h, relue avec la même horloge par l'adapter) et le défi (5 min) : la réponse est alors `invalid_request` (interaction introuvable), non `invitation_unusable`.
- **Fix:** pour le cas `register`, l'échéance de l'invitation est ramenée à une seconde en base puis l'horloge avance de 2 secondes ; le cas `check` garde l'avance de 7 jours demandée par le plan. Une interaction expirée reste un refus `invalid_request`, qui ne dépend pas de l'état du code.
- **Files modified:** test/invitation-refusals.int.test.ts
- **Commit:** 455eb0d

**2. [Rule 2 - Missing critical functionality] Capture des journaux de l'application publique**
- **Found during:** Tâche 2 (critère « aucun code dans une ligne de journal »)
- **Issue:** `startPublicApp` ne pouvait pas capturer ses lignes pino, contrairement à `startAdminApp`.
- **Fix:** option `captureLogs` et `logLines` sur `RunningPublicApp` (support de test, sans effet par défaut).
- **Files modified:** test/support/app.ts
- **Commit:** 39bea2f

**3. [Rule 1 - Bug] Nouveau clone relevé par la gate de duplication**
- **Found during:** vérification finale (`pnpm quality`)
- **Issue:** la clôture du login (`interactionResult` avec `remember: false` puis `{ redirectTo }`) était écrite deux fois dans `interactions.ts` (passkey et invitation) : `duplication` en échec (`new-clone`).
- **Fix:** helper `completeLogin` partagé par les deux routes.
- **Files modified:** src/web/interactions.ts
- **Commit:** faa266f

### Choix d'interprétation

- Le plan dit « même corps » pour expiré/révoqué/consommé ; il est étendu au code mal formé, à l'interaction inconnue mise à part. Les échecs d'enrôlement WebAuthn restent distincts (`registration_failed`) pour que l'invité sache qu'il doit recommencer sa création de passkey, sans que cela renseigne sur le code.

## Limites connues

- Le journal de l'application publique ne journalise aujourd'hui aucune requête d'interaction : l'assertion « aucun code dans le journal » est donc surtout une garde contre une régression (un futur `logger.info({ body })`), adossée à la rédaction pino `*.code` du plan 02-02. Elle ne prouve pas qu'un code serait rédigé sous un autre nom de champ.
- Le limiteur est en mémoire locale (une instance) et indexé par IP derrière `trust proxy 1` ; derrière le tunnel il voit l'IP cliente transmise par `X-Forwarded-For`.
- Appariement `userHandle` / membre à la connexion par passkey : toujours ouvert (plan 02-10), non traité ici.

## Known Stubs

None.

## Threat Flags

None : les deux routes sont celles du modèle de menaces (T-02-37, T-02-38) ; aucune surface nouvelle hors de l'allowlist.

## Vérification

- `mise exec -- pnpm exec vitest run --project integration test/invitations.int.test.ts test/oauth-e2e.int.test.ts` : passe (la tâche 1 relance aussi `interaction-assets`, `invitation-refusals`).
- `pnpm exec vitest run src/web` : 173 tests passent (public-routes et ingress inclus).
- `tsc --noEmit`, ESLint `--max-warnings 0` et Biome sur les fichiers touchés : propres.
- `mise exec -- pnpm quality` : verdict `pass` (profil full) ; `lint-security` reste advisory (217, inchangé) ; `duplication` passe (4 clones de tests antérieurs, advisory) ; le snapshot `tools/list` est inchangé.

## Self-Check: PASSED

Fichiers créés présents (`test/invitations.int.test.ts`, `test/invitation-refusals.int.test.ts`, `test/support/invitation-journey.ts`) ; commits 39bea2f, 455eb0d, faa266f présents dans l'historique.
