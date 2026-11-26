---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 11
subsystem: oauth
tags: [oidc-provider, oauth, refresh-token, rotation, consentement, webauthn-browser, csp, tracer, tdd]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: serveur d'autorisation embarqué, adapter des payloads, routes d'interaction, pages login/consentement, pilote OAuth de test (plan 02-10)
provides:
  - "refreshTokenTtl, REFRESH_IDLE_SECONDS, REFRESH_ABSOLUTE_SECONDS : refresh 30 jours glissants, 90 jours au plus"
  - "Provider : rotateRefreshToken, ttl.Grant 90 j, ttl.RefreshToken, loadExistingGrant (consentement mémorisé D-09)"
  - "createGrantIndex : grants vivants d'un membre pour un client, lus dans oidc_payloads"
  - "createAssetRoutes : routes de scripts navigateur à table fixe ; /assets/webauthn-browser.js et /assets/interaction.js servis par l'app"
  - "src/web/assets/interaction.js : cérémonie passkey, consentement et refus côté navigateur"
affects: [02-13, 02-14, 02-18]

plan_head_before: 79c11b0831954518dd1554408bad2d8874b684a7
plan_head_after: 3f29d8e587922f7537f1bd9259c1a1a7bd1cf421
commits: 6

actuals:
  tokens: 26000
  tasks: 3
  commits: 6

tech-stack:
  added: []
  patterns:
    - "Table fixe nom -> fichier résolue au démarrage pour les scripts navigateur (aucun chemin issu de la requête, pas d'express.static)"
    - "Le bundle UMD de @simplewebauthn/browser est dérivé de import.meta.resolve du paquet (qui n'exporte que son point d'entrée ESM)"
    - "Le provider ne parle pas à la base : la composition lui injecte un index de grants (grantIds), le jugement de couverture reste dans provider.ts"

key-files:
  created:
    - src/oauth/provider-ttl.ts
    - src/oauth/provider-ttl.test.ts
    - src/web/assets.ts
    - src/web/assets/interaction.js
    - test/oauth-refresh.int.test.ts
    - test/interaction-assets.int.test.ts
  modified:
    - src/oauth/provider.ts
    - src/modules/identity/adapters/db/oidc-payload-store.ts
    - src/modules/identity/public.ts
    - src/composition/public.ts
    - src/web/public-app.ts
    - test/support/oauth-fixture.ts
    - test/oauth-e2e.int.test.ts

key-decisions:
  - "L'index des grants vit dans l'adapter db de l'identité (createGrantIndex) et la composition l'injecte au provider (grantIds), plutôt qu'une requête écrite dans la composition : src/composition n'écrit pas de SQL, et le provider reste sans accès à la base"
  - "Le consentement mémorisé est jugé par couverture : un grant vivant du même membre et du même client dont les scopes de ressource couvrent la demande ; sinon un nouveau grant est créé et le consentement redemandé"
  - "Les tests qui exercent l'écran de consentement partent d'un consentement oublié (forgetConsents) : la mémorisation D-09 ne doit pas fuir entre tests d'une même base"

patterns-established:
  - "Tout test OAuth qui veut l'écran de consentement appelle fixture.forgetConsents() avant ; fixture.authorize() sait traverser un consentement déjà accordé"

requirements-completed: [CONN-01, CONN-06]

status: complete
---

# Phase 2 Plan 11: Refresh rotatif, consentement mémorisé et scripts navigateur Summary

**Claude garde sa session par un refresh rotatif (30 jours glissants, 90 jours au plus, rejeu = grant révoqué), le consentement accordé n'est plus redemandé mais la passkey l'est à chaque autorisation, et un vrai navigateur peut mener la cérémonie grâce aux scripts servis par l'application.**

## Ce qui a été construit

Tâche 1 (tracer) : `rotateRefreshToken: true` et `ttl.Grant` posés explicitement dans `createProvider`. `test/oauth-refresh.int.test.ts` mène le flux complet jusqu'au premier couple de jetons, rafraîchit (nouveau jeton d'accès accepté par `POST /mcp` avec le bon membre, refresh token différent, `POST /token` sous 2 s), rejoue l'ancien refresh (`invalid_grant`) puis constate que le refresh issu de la rotation échoue aussi (grant révoqué). Un test de sensibilité (rotation coupée) fait échouer les deux cas.

Tâche 2 (TDD) : `refreshTokenTtl(âge)` = `min(30 j, 90 j - âge)` borné à 1 s, branché sur `ttl.RefreshToken` via `token.totalLifetime()` (l'âge `iiat` survit aux rotations) ; `ttl.Grant` = `REFRESH_ABSOLUTE_SECONDS`. `loadExistingGrant` relit d'abord le grant du consentement en cours (`result.consent.grantId`, sinon le provider reboucle) puis un grant vivant du même membre et du même client dont les scopes de ressource couvrent la demande ; la passkey reste exigée à chaque autorisation par la politique d'interaction. Les tests d'intégration couvrent : seconde autorisation sans écran de consentement mais avec passkey, autre client ou grant expiré non réutilisés, `expires_at` stocké = instant d'écriture + durée en secondes entières, refresh expiré refusé, rotation tardive rognée par le plafond (15 j à 75 j), membre `revoked` refusé en `invalid_grant`.

Tâche 3 : `createAssetRoutes(scripts)` (table fixe, fichiers lus au démarrage, démarrage refusé si un fichier manque, `text/javascript; charset=utf-8`, `no-store`, `nosniff`) monté sur `/assets` avant le provider ; le bundle UMD de `@simplewebauthn/browser` et `src/web/assets/interaction.js` y sont publiés. Le script lit l'`uid` de la page, joue `passkey/options` -> `startAuthentication` -> `passkey/verify`, le consentement et le refus, suit `redirectTo` (https seulement) et affiche toute erreur dans la page. Tests : 200 et type correct, 404 pour traversée (`/assets/../package.json`, `%2e%2e`) et nom inconnu, la page de login référence exactement les deux scripts en chemin racine (même origine), aucun `src="http…"` dans `src/web/pages`.

## Task Commits

1. Tâche 1 (tracer) : `15082bf` feat(02-11)
2. Tâche 2 RED (unitaire) : `16a2ef5` ; GREEN : `948e061`
3. Tâche 2 RED (intégration) : `18ce181` ; GREEN : `92a9be2`
4. Tâche 3 : `3f29d8e` feat(02-11)

## TDD (tâche 2)

RED observé deux fois : squelette `refreshTokenTtl` faux (8 échecs sur 9), puis trois échecs d'intégration avant le branchement du provider (`expires_at` à 14 jours au lieu de 30, plafond ignoré, consentement réaffiché à la seconde autorisation). Le plan a été exécuté tel quel sur ce point.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `loadExistingGrant` n'est pas écrit dans la composition**
- **Issue :** le plan demande la requête SQL dans la composition ; `src/composition` n'écrit pas de SQL (les accès `src/db` passent par les adapters db) et `provider.ts` ne doit pas toucher la base.
- **Fix :** requête `createGrantIndex` dans `oidc-payload-store.ts` (exportée par `identity/public.ts`), injectée par la composition via `ProviderDeps.grantIds` ; le jugement de couverture des scopes est dans `provider.ts` (`grantLoader`).
- **Files modified :** src/modules/identity/adapters/db/oidc-payload-store.ts, src/modules/identity/public.ts, src/composition/public.ts, src/oauth/provider.ts
- **Commit :** 18ce181, 92a9be2

**2. [Rule 1 - Bug] Les tests existants supposaient un consentement toujours redemandé**
- **Found during :** tâche 2
- **Issue :** la fixture OAuth partage un membre et une base entre tests ; dès que le consentement est mémorisé, `fixture.authorize` postait un consentement sur la page de callback (`redirectTo` absent) et les tests d'écran de consentement ne voyaient plus l'écran.
- **Fix :** `authorize` rend directement les paramètres du callback quand la passkey suffit ; `forgetConsents()` supprime les grants ; `beforeEach` dans `oauth-e2e` et `oauth-refresh` pour partir d'un consentement non accordé. Aucune assertion existante affaiblie.
- **Files modified :** test/support/oauth-fixture.ts, test/oauth-e2e.int.test.ts, test/oauth-refresh.int.test.ts
- **Commit :** 92a9be2

**3. [Rule 3 - Blocking] Résolution du bundle UMD**
- **Issue :** le paquet `@simplewebauthn/browser` n'exporte que `.` (ESM/CJS), donc `dist/bundle/...` n'est pas résoluble par sous-chemin.
- **Fix :** `import.meta.resolve('@simplewebauthn/browser')` puis `../dist/bundle/index.umd.min.js` relatif au point d'entrée ; knip compte cette résolution comme un usage (voir Vérification).
- **Files modified :** src/web/public-app.ts
- **Commit :** 3f29d8e

**4. [Rule 3 - Blocking] Fichier non listé au plan**
- `src/modules/identity/public.ts` (export de `createGrantIndex`) et `test/support/oauth-fixture.ts` / `test/oauth-e2e.int.test.ts` (déviations 1 et 2). `test/contract/**` non touché.

**Total des déviations :** 4, sans changement de périmètre ni de surface MCP.

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full` (reports/gate.json). `deadcode` passe à 0 constat : `@simplewebauthn/browser` est reconnu comme utilisé par `import.meta.resolve`, et le constat parasite `owners : @sebc-dev` n'est pas apparu dans cette exécution (la gate est entièrement verte ; aucun patch `quality/**` n'a été nécessaire ni tenté). `lint-security` reste advisory (207 constats, 206 avant ce plan : le nouveau est `readFileSync` d'un chemin non littéral dans `src/web/assets.ts`, intentionnel : table fixe de chemins fixés dans le code, jamais issus d'une requête). Les checks `approvals`, `deps` et `integrity` sont ci-only. `test/contract/tools-list.snapshot.json` inchangé (aucun outil ni schéma modifié).

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-15 (rotation + rejeu = grant révoqué + plafond 90 j + `findAccount` relit le statut : testés), T-02-18 (cookie de session transitoire inchangé, passkey à chaque autorisation même avec consentement mémorisé : testé), T-02-62 (table fixe, `nosniff`, CSP `script-src 'self'`, aucun CDN : testé par traversée, nom inconnu et grep des pages) sont mitigés. T-02-SC : aucune installation.

## Notes pour les plans suivants

- Le plan 02-14 (app d'admin) réutilise `createAssetRoutes` avec sa propre table.
- Le rapprochement `userHandle` de l'assertion et membre de la passkey (ouvert depuis 02-05) reste à décider.
- Les lignes expirées de `oidc_payloads` ne sont toujours pas purgées (ignorées à la lecture) : à prévoir avec les jobs. Les grants accumulent une ligne par autorisation sans consentement réutilisable (un seul client aujourd'hui, donc peu).
- La cérémonie en navigateur réel (`startAuthentication`) n'est pas exécutée par les tests (pas de navigateur) : le pilote de test joue les mêmes routes JSON ; une vérification manuelle avec une vraie passkey reste à faire lors du spike de connexion à claude.ai.

## Self-Check: PASSED

- Fichiers : les 6 fichiers créés et les 7 modifiés existent (typecheck, lint, format et `pnpm quality` verts après le dernier commit).
- Commits : 15082bf, 16a2ef5, 948e061, 18ce181, 92a9be2, 3f29d8e présents dans l'historique de la branche ; `git rev-list --count 79c11b0..HEAD` = 6.
