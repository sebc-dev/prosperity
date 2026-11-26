---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 10
subsystem: oauth
tags: [oidc-provider, oauth, passkey, webauthn, express, csp, tracer, tdd]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: configuration validée (signingJwks, cookieKeys, issuer, mcpUrl, publicOrigin, rpId) et Clock (plan 02-02)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: application publique, vérifieur de jetons et gate /mcp, outil get_household_context (plan 02-04)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: cérémonie de connexion par passkey, authentificateur logiciel, table oidc_payloads (plans 02-05, migration 0003)
provides:
  - "createProvider : serveur d'autorisation oidc-provider embarqué (DCR off, client statique claude-web, RFC 8707, jetons JWT ES256, PKCE S256, refresh token émis)"
  - "createInteractionPolicy : passkey à chaque autorisation (check passkey_each_authorization)"
  - "createOidcAdapterFactory : adapter Postgres des payloads (consume atomique, revokeByGrantId, find avec consumed en secondes)"
  - "Routes /interaction/:uid (login passkey, options/verify, consentement, refus), pages login et consentement, helper html/SafeHtml"
  - "Pilote OAuth de test (navigateur à cookies, PKCE) et fixture OAuth ; test e2e du flux complet"
affects: [02-11, 02-13, 02-14, 02-18]

plan_head_before: dc15763b13028c8522ceca21bbca0418b3adf127
plan_head_after: fcc9f0ccc3bb4e3e09fdd6caeb5a61759b5899d6
commits: 3

actuals:
  tokens: 21000
  tasks: 2
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Provider monté par liste fermée de chemins (app.all), pas en dernier : le 404 JSON de l'application est conservé"
    - "Interactions en JSON { redirectTo } via interactionResult (jamais interactionFinished) : la page navigue, aucun <form> ne suit de redirection vers claude.ai"
    - "Nonce CSP par réponse posé par un middleware sur /interaction, lu par les routes via res.locals"
    - "Adapter oidc-provider en classe à champs privés (une méthode par opération, bornée par max-lines-per-function)"

key-files:
  created:
    - src/oauth/provider.ts
    - src/oauth/interaction-policy.ts
    - src/modules/identity/adapters/db/oidc-payload-store.ts
    - src/web/html.ts
    - src/web/html.test.ts
    - src/web/html.properties.test.ts
    - src/web/assertion-body.ts
    - src/web/interactions.ts
    - src/web/pages/layout.ts
    - src/web/pages/login-page.ts
    - src/web/pages/consent-page.ts
    - test/support/oauth-flow.ts
    - test/support/oauth-fixture.ts
    - test/oauth-e2e.int.test.ts
  modified:
    - src/modules/identity/public.ts
    - src/web/public-app.ts
    - src/composition/public.ts
    - test/support/app.ts

key-decisions:
  - "A1 et A2 confirmées : scopes ['openid'] suffisent et une JWKS ES256 seule (avec clientDefaults.id_token_signed_response_alg ES256) démarre le provider et émet les JWT"
  - "loadExistingGrant relit uniquement le grant que l'interaction de consentement vient de créer (result.consent.grantId) ; sans cela le provider reboucle sur l'écran. La mémorisation D-09 reste au plan 02-11"
  - "Le provider n'est pas monté en dernier mais sur une liste fermée de chemins, pour que toute autre route garde le 404 JSON verrouillé par test/mcp-gate.int.test.ts"
  - "Un POST d'interaction exige à la fois Origin = origine publique et Sec-Fetch-Site: same-origin (un client sans Sec-Fetch-Site est refusé)"

patterns-established:
  - "Tout texte HTML passe par le littéral étiqueté html ; les tables de correspondance sont des Map (pas de clé de prototype)"
  - "Les écrans n'affichent que des faits vérifiables : hostname de la redirect URI et scopes, jamais client_name"

requirements-completed: [CONN-01, CONN-03, CONN-06]

status: complete
---

# Phase 2 Plan 10: Serveur d'autorisation embarqué et flux OAuth par passkey Summary

**Flux OAuth complet de /authorize à get_household_context : oidc-provider embarqué (client statique claude-web, PKCE S256, RFC 8707, JWT ES256 à audience MCP, refresh token), login par passkey (UV exigée), consentement honnête, aucune session de navigateur persistante.**

## Ce qui a été construit

Tâche 1 (tracer) : `createProvider` configure oidc-provider (DCR, `devInteractions`, `userinfo`, `rpInitiatedLogout`, DPoP et PAR désactivés ; `clientAuthMethods: ['none']` ; ressource unique = URL MCP, JWT `typ: at+jwt`, ES256, 900 s ; `issueRefreshToken` surchargé ; `expiresWithSession` faux). L'adapter Postgres écrit les colonnes extraites du payload, `expires_at = now + expiresIn` du `Clock`, et `consume` est un `UPDATE … WHERE consumed_at IS NULL` qui lève sinon. Les routes `/interaction/:uid` servent la page de login ou de consentement selon le prompt, les options et la vérification de la passkey (`finishPasskeyLogin` puis `interactionResult({ login: { accountId, remember: false } })`), le consentement (grant complété par `addResourceScope`) et le refus. `public-app.ts` pose la CSP à nonce, `no-store`, `Referrer-Policy: no-referrer` et deux limiteurs de débit (`/token` 60/min, passkey 30/min). Le test e2e pilote le vrai serveur : `/authorize`, login passkey, consentement, redirection `claude.ai` avec `code`, `state`, `iss`, `/token`, puis `get_household_context` avec le jeton émis (`structuredContent.member.id` égal au membre amorcé).

Tâche 2 : tests de `html` (exemples et quatre propriétés fast-check, dont la réversibilité de l'échappement et la structure d'une liste de fragments) et cas d'intégration : CSP et en-têtes de la page de login, consentement sans `client_name` piège, absence d'`Expires`/`Max-Age` sur le cookie `_session`, contrôle d'origine, assertion sans UV refusée, PKCE obligatoire, ressource étrangère (`invalid_target`), redirection non déclarée, découverte sans `registration_endpoint`, `userinfo`, fin de session, PAR ni DPoP, rejeu du code (`invalid_grant`).

## Task Commits

1. Tâche 1 (tracer) : `d1ab3e5` feat(02-10)
2. Tâche 2 (tests et durcissement) : `8a75357` test(02-10)
3. Correctif d'échappement : `fcc9f0c` fix(02-10) (Map à la place de Record)

## TDD (tâche 2)

Le tracer contient par construction le `html`, les pages et la configuration que la tâche 2 éprouve : les tests étaient verts dès leur première exécution, sans phase RED observable ni commit RED séparé (même situation qu'au plan 02-05). Compensation : mutation manuelle de `html.ts` (retrait de l'échappement de `'`) : 2 tests échouent (exemple et propriété), puis restauration. La seule vraie erreur rencontrée était dans mon propre test (voir Deviations) ; un défaut de production a été corrigé après la gate (tables de correspondance en `Map`).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] loadExistingGrant « undefined » provoquerait une boucle de consentement**
- **Found during:** tâche 1 (lecture de `actions/authorization/resume.js` et `session.js`)
- **Issue:** le plan demande `loadExistingGrant` rendant `undefined` ; après l'interaction de consentement le provider rappelle `loadExistingGrant`, ne retrouve pas le grant créé et redemande le consentement indéfiniment.
- **Fix:** `loadConsentedGrant` relit `ctx.oidc.result?.consent?.grantId` seulement (aucune mémorisation entre autorisations : le consentement reste demandé à chaque fois, D-09 au plan 02-11).
- **Files modified:** src/oauth/provider.ts
- **Commit:** d1ab3e5

**2. [Rule 1 - Bug] `app.use(provider.callback())` en dernier casserait le 404 JSON**
- **Found during:** tâche 1 (`test/mcp-gate.int.test.ts` exige `{ error: 'not_found' }` sans `x-powered-by`)
- **Issue:** un provider monté en dernier répond à toutes les routes inconnues.
- **Fix:** `app.all(PROVIDER_PATHS, provider.callback())` avec la liste fermée des routes du provider (`/authorize`, `/authorize/:uid`, `/token`, `/token/revocation`, `/jwks`, les deux `.well-known`) ; le 404 JSON reste en fin de chaîne. `app.all` plutôt que `app.use(path, …)` pour que le chemin ne soit pas amputé avant Koa.
- **Files modified:** src/web/public-app.ts
- **Commit:** d1ab3e5

**3. [Rule 3 - Blocking] Signature de createProvider**
- **Issue:** le plan cite `{ config, adapterFactory, findAccount, loadExistingGrant, clock }`. `clock` est inutile (le provider lit `Date.now()`) et `loadExistingGrant` est interne (Deviation 1).
- **Fix:** `createProvider({ config, adapterFactory, findAccount, logger, clientName? })` ; le logger relaie l'événement `server_error`. `clientName` est la couture de test du `client_name` piège (relayée par `composePublicApp({ …, oauthClientName? })` et `startPublicApp`), jamais définie en production.
- **Files modified:** src/oauth/provider.ts, src/composition/public.ts, test/support/app.ts

**4. [Rule 3 - Blocking] Fichiers non listés au plan**
- `src/web/pages/layout.ts` (squelette partagé des deux pages, évite un clone), `src/web/assertion-body.ts` (validation zod de l'assertion, construite champ par champ sans transtypage) et `test/support/oauth-fixture.ts` (fixture partagée, garde `oauth-e2e.int.test.ts` sous `max-lines-per-function`). `test/support/app.ts` reçoit l'option `oauthClientName`.

**5. [Rule 2 - Missing critical] Réglages complémentaires du provider**
- `expiresWithSession: false` et `ttl.AccessToken: 900` posés dès ce plan (jetons indépendants de la session transitoire, et notice de TTL par défaut supprimée). Les durées du refresh token (notice `ttl.RefreshToken` encore émise) restent au plan 02-11.

**6. [Rule 1 - Bug, test] Rejeu du code d'autorisation**
- **Found during:** tâche 2
- **Issue:** mon test envoyait d'abord un vérificateur PKCE faux puis le bon en le croyant « rejeu » ; oidc-provider ne consomme le code qu'après la vérification PKCE, donc le second appel est le premier succès légitime.
- **Fix:** le test enchaîne mauvais vérificateur (`invalid_grant`), échange réussi (200), puis rejeu (`invalid_grant`).

**7. [Rule 1 - Bug] Clés de prototype dans les tables de correspondance**
- `ESCAPES` et `SCOPE_LABELS` étaient des `Record` indexés par des données (signalé par `lint-security`, advisory) : remplacés par des `Map`. Commit fcc9f0c.

**Total des déviations :** 7. Impact : aucun changement de périmètre ; les écarts 1 et 2 corrigent des attentes du plan qui auraient cassé le flux ou un test existant.

## Vérification (gate filtrée du plan 02-02)

`pnpm quality` : tous les checks passent (typecheck, lint, arch, format, unit, integration, coverage, mutation, sast, secrets, duplication, escape-hatches, selftest, cve, container, workflows) sauf :
- `deadcode` : 2 constats, tous de la famille attendue : `@simplewebauthn/browser` (importé par les scripts du plan 02-11) et le constat connu `owners : @sebc-dev` (correctif humain dans `quality/**`, non touché).
- `lint-security` : advisory (les deux nouveaux constats de ce plan ont été corrigés ensuite).
Suite complète Vitest : 60 fichiers, 1097 tests verts. Snapshot `test/contract/tools-list.snapshot.json` inchangé (aucun outil, schéma ni annotation modifié).

## Known Stubs

Les pages de login et de consentement référencent `/assets/webauthn-browser.js` et `/assets/interaction.js`, qui n'existent pas encore : stub intentionnel, livré par le plan 02-11 (le test pilote les routes JSON comme le fera ce script). Le consentement est redemandé à chaque autorisation tant que le plan 02-11 n'a pas ajouté la mémorisation (D-09).

## Threat Flags

Aucun nouveau. T-02-14 (PKCE S256 obligatoire, `iss` RFC 9207, redirect URIs exactes : testés), T-02-17 (échappement systématique par propriété fast-check, CSP à nonce, `frame-ancestors 'none'`, `form-action 'self'`), T-02-19 (hostname seul, test avec `client_name` piège), T-02-20 (Origin et Sec-Fetch-Site, cookie d'interaction `SameSite=Lax` limité à son chemin par le provider, limiteurs) sont mitigés. T-02-SC : aucune installation.

## Notes pour les plans suivants

- Le rapprochement `userHandle` de l'assertion et membre de la passkey, ouvert depuis le plan 02-05, reste à décider : le login lit le membre via l'identifiant de passkey.
- Le plan 02-11 modifie `src/oauth/provider.ts` : remplacer `loadConsentedGrant` par la mémorisation D-09 (en conservant la relecture de `result.consent.grantId`), ajouter `ttl.RefreshToken`/`ttl.Grant`, et monter `/assets/*` avant `app.all(PROVIDER_PATHS, …)`.
- Le plan 02-13 (CIMD) ajoute `features.clientIdMetadataDocument` ; la liste `PROVIDER_PATHS` n'a pas de route CIMD à ajouter.
- L'adapter ne purge pas les lignes expirées de `oidc_payloads` (elles sont simplement ignorées à la lecture) : une purge périodique est à prévoir avec les jobs.

## Self-Check: PASSED

- Fichiers : les 14 fichiers créés et 4 modifiés existent (typecheck, lint, arch et suite Vitest verts après le dernier commit).
- Commits : d1ab3e5, 8a75357 et fcc9f0c présents dans l'historique de la branche.
