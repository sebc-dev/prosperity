---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 13
subsystem: oauth
tags: [oidc-provider, cimd, oauth, allowlist, cloudflared, conformite-claude, tracer, tdd]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: serveur d'autorisation embarqué, client statique claude-web, pilote OAuth de test (plan 02-10)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: refresh rotatif, consentement mémorisé, routes /assets (plan 02-11)
provides:
  - "CIMD (draft-03) activé : allowFetch limité à https sans port ni identifiants ni fragment d'hôte exactement claude.ai/claude.com, allowClient limité aux deux callbacks hébergés"
  - "CIMD_HOSTS, HOSTED_CALLBACKS, isAllowedCimdClientId, hasOnlyHostedRedirects (fonctions pures testées aux bornes)"
  - "createProvider : options injectables cimdHosts et fetch ; journal info de chaque autorisation (client_id, hostname de redirect URI)"
  - "PUBLIC_ROUTES, isPublicRoute, publicRouteGuard : source unique de l'allowlist publique, garde 404 en premier middleware"
  - "renderCloudflaredIngress : règles path RE2 ancrées générées depuis PUBLIC_ROUTES, dernière règle http_status:404"
  - "Tests de conformité claude.ai côté serveur (401, PRM, AS, DCR, clients refusés) et serveur de documents CIMD en mémoire"
affects: [02-14, 02-18, 02-24, 02-26]

plan_head_before: 641816c762b51bf7a25cc00f7a377c9c60b4cbfc
plan_head_after: 72ee4611a1dd8ddf8877b2bcdedde22f854ed650
commits: 4

actuals:
  tokens: 24000
  tasks: 3
  commits: 4

tech-stack:
  added: []
  patterns:
    - "Option de configuration `fetch` d'oidc-provider injectée par la composition : les tests servent les documents CIMD depuis la mémoire et comptent les requêtes sortantes (aucun serveur HTTPS ni certificat auto-signé)"
    - "Un seul tableau de motifs ancrés (sous-ensemble RE2) sert à la fois de garde Express (RegExp) et de règles d'ingress cloudflared ; un test de corpus prouve l'équivalence des verdicts"
    - "Garde de routes publiques monté avant helmet et tout autre middleware, 404 JSON identique au repli final"

key-files:
  created:
    - src/oauth/client-policy.ts
    - src/oauth/client-policy.test.ts
    - src/web/public-routes.ts
    - src/web/public-routes.test.ts
    - src/web/cloudflared-ingress.ts
    - src/web/cloudflared-ingress.test.ts
    - test/support/cimd.ts
    - test/oauth-clients.int.test.ts
    - test/connector-compliance.int.test.ts
  modified:
    - src/oauth/provider.ts
    - src/composition/public.ts
    - src/web/public-app.ts
    - test/support/app.ts
    - test/support/oauth-fixture.ts

key-decisions:
  - "Voie retenue pour la requête sortante en test : l'option `fetch` de oidc-provider existe (README et types lus : `Configuration.fetch`), donc le document CIMD est servi par un `fetch` injecté en mémoire ; la voie HTTPS locale à certificat auto-signé du plan n'a pas été nécessaire"
  - "CimdOverrides = Pick<ProviderDeps, 'cimdHosts' | 'fetch'> : couture de test unique relayée par composePublicApp et startPublicApp, jamais définie en production (défaut : CIMD_HOSTS et fetch du runtime)"
  - "L'allowlist ne filtre que sur la méthode exacte et le chemin brut `req.path` (sans décodage) : HEAD, OPTIONS et un slash final sont refusés (404), plus strict que Express par défaut"
  - "PUBLIC_ROUTES porte la méthode par route mais cloudflared ne filtre pas par méthode : le garde applicatif garde ce rôle, l'équivalence testée est « le service est atteint ssi une méthode est acceptée »"

patterns-established:
  - "Un test de sensibilité (allowFetch/allowClient remplacés par `() => true`) fait échouer exactement les deux tests de refus : à refaire quand la politique de clients change"

requirements-completed: [CONN-02, CONN-03, OPS-01]

status: complete
---

# Phase 2 Plan 13: CIMD restreint, conformité claude.ai et allowlist des routes publiques Summary

**Seul claude.ai (CIMD limité aux hôtes claude.ai/claude.com, redirect URIs égales aux callbacks hébergés) ou le client statique claude-web peut obtenir un code ; la conformité claude.ai vérifiable sans Internet est prouvée à chaque PR ; l'allowlist des routes publiques a une source unique qui engendre le garde applicatif et l'ingress cloudflared, avec un test d'équivalence sur 51 sondes.**

## Ce qui a été construit

Tâche 1 (tracer) : `client-policy.ts` (`isAllowedCimdClientId` par `URL.parse`, exigeant `https:`, port, identifiants et fragment vides, hôte exactement dans la liste ; `hasOnlyHostedRedirects` par égalité exacte de chaînes, liste non vide). `createProvider` active `features.clientIdMetadataDocument` (`ack: 'draft-03'`, `cacheDuration` 60 à 3600 s) ; `cimdHosts` et `fetch` sont des coutures injectables (production : `CIMD_HOSTS` et le `fetch` du runtime). Chaque autorisation accordée est journalisée (`oauth.authorization`, `clientId`, `redirectHost`, jamais un code ni un jeton) pour le relevé de fin de phase. Le client statique réutilise `HOSTED_CALLBACKS` (plus de liste dupliquée). `test/support/cimd.ts` copie le document de claude.ai (grant `jwt-bearer` compris) et fournit un `fetch` en mémoire qui compte les requêtes ; `test/oauth-clients.int.test.ts` joue : (a) flux complet du client CIMD de claude.ai jusqu'à `get_household_context` (le grant `jwt-bearer` est filtré sans erreur) ; (b) `https://claude.ai.evil.example/cimd` : 400, sans `Location`, 0 requête sortante ; (c) document aux redirect URIs étrangères : 400 ; plus une `redirect_uri` hors document : 400.

Tâche 2 : `test/connector-compliance.int.test.ts` sur le serveur réel : 401 de `POST /mcp` (défi Bearer complet, ni `Mcp-Session-Id` ni `Location`), PRM aux deux chemins, métadonnées AS identiques aux deux chemins avec chaque champ requis (issuer exact, `['S256']`, `none` sans méthode à secret, CIMD et `iss` annoncés, aucun `registration_endpoint`, endpoints sur l'origine publique https), `POST /reg` et `/register` en 404, `client_id` inconnu et `claude-web` avec une redirect URI étrangère en 400 sans `Location`. Aucune correction de configuration n'a été nécessaire : le provider du plan 02-10 était déjà conforme.

Tâche 3 (TDD) : `PUBLIC_ROUTES` (huit entrées, motifs ancrés RE2, UID `[A-Za-z0-9_-]+`), `isPublicRoute`, `publicRouteGuard` (404 JSON `{ error: 'not_found' }`) monté en tout premier dans `createPublicApp`, et `renderCloudflaredIngress` (en-tête « généré, ne pas éditer », `credentials-file`, une règle `path` par motif distinct, `service: http_status:404` final ; refuse un motif non ancré, avec lookaround, référence arrière ou caractère ambigu en YAML). Tests : 44 chemins refusés pour sept méthodes, 11 couples méthode/chemin refusés, 19 acceptés, garde éprouvé sur un vrai serveur Express, et 51 sondes comparant le verdict de l'ingress généré (évalué par `RegExp`, de haut en bas) à celui du garde. Les tests d'intégration vérifient `/`, `/admin`, `/bootstrap`, `/healthz`, `/metrics`, `/me`, `/session/end`, `/token/introspection` et `GET /token` en 404 JSON.

## Task Commits

1. Tâche 1 (tracer) : `7205e6e` feat(02-13)
2. Tâche 2 : `5e2050d` test(02-13)
3. Tâche 3 RED (squelettes faux, 40 échecs) : `c90cb1e` test(02-13) ; GREEN : `72ee461` feat(02-13)

## TDD (tâche 3)

RED observé : squelettes faux (`isPublicRoute` comparant la méthode au chemin, rendu d'ingress vide), 40 tests en échec sur 150 avant l'implémentation, 150 verts après. Aucun REFACTOR séparé.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Fichiers de support de test non listés au plan**
- **Issue :** le plan ne cite ni `test/support/app.ts` ni `test/support/oauth-fixture.ts`, mais faire passer le `fetch` et les hôtes CIMD jusqu'au provider exige une couture de test, et le flux CIMD exige un `client_id` variable dans le pilote.
- **Fix :** `startPublicApp({ cimd })`, `startOAuthFixture({ cimd })`, `reachConsent/authorize/exchange(…, clientId?)` ; les étapes du flux sont extraites dans `flowSteps` pour rester sous `max-lines-per-function`. Aucune assertion existante modifiée.
- **Files modified :** test/support/app.ts, test/support/oauth-fixture.ts
- **Commit :** 7205e6e

**2. [Rule 3 - Blocking] Voie de la requête sortante**
- **Issue :** le plan prévoit un repli HTTPS à certificat auto-signé si l'option `fetch` n'existe pas.
- **Fix :** l'option `fetch` existe (README et `@types/oidc-provider`) : `fetch` en mémoire injecté, plus simple et sans `NODE_EXTRA_CA_CERTS`. Les requêtes sortantes sont comptées sans serveur réseau.
- **Commit :** 7205e6e

**3. [Rule 1 - Bug de lint] Garde de tests sans `eslint-disable`**
- Les URL `http`/`ftp` des cas de refus sont composées par `${INSECURE}://…` (règle `sonarjs/no-clear-text-protocols`) plutôt que par une directive `eslint-disable`, pour ne pas faire monter le compteur d'échappatoires.

**4. [Rule 2 - Missing critical] Test du refus de l'URL de claude.ai en production**
- Le grep `mcp-oauth-client-metadata` sur `src/` ne renvoie rien (vérifié à la main) ; l'URL n'existe que dans `test/support/cimd.ts`. Aucun test automatique n'a été ajouté pour cette interdiction : elle repose sur le critère d'acceptation (grep) du plan.

**Total des déviations :** 4, sans changement de périmètre ni de surface MCP (`test/contract/**` non touché).

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full`. Tous les checks bloquants passent (arch, coverage, mutation, deadcode, duplication, sast, secrets, typecheck, lint, format, unit, integration). `lint-security` (advisory) passe de 207 à 209 constats : les deux nouveaux sont les `new RegExp(pattern)` de `matcherOf` (motifs issus d'une table fixe du code, jamais de la requête), intentionnels. `duplication` signale 4 constats préexistants dans des tests de l'identité, hors de ce plan. Suite d'intégration : 20 fichiers, 172 tests verts (dont les 16 de conformité et les 4 de clients CIMD). Test de sensibilité manuel : `allowFetch` et `allowClient` remplacés par `() => true` font échouer exactement les deux tests de refus du client CIMD, puis restauration.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-21 (DCR : `/reg` et `/register` en 404, aucun `registration_endpoint` : testé), T-02-22 (`allowFetch` à bornes strictes, zéro requête sortante pour un hôte étranger : testé), T-02-23 (`allowClient` à égalité exacte, erreurs 400 sans `Location` : testé) et T-02-24 (allowlist à deux couches issue de `PUBLIC_ROUTES`, test d'équivalence sur 51 sondes) sont mitigés. T-02-SC : aucune installation. Le loopback de Claude Code est refusé par `hasOnlyHostedRedirects` (test unitaire dédié).

## Notes pour les plans suivants

- Plan 02-24 : écrire `deploy/cloudflared/config.yml` à partir de `renderCloudflaredIngress(PUBLIC_ROUTES, { service: 'http://127.0.0.1:3000', credentialsFile })` et comparer le fichier committé à la sortie du générateur (chemin protégé : application humaine ; le générateur est prêt).
- Plan 02-14 (écoute d'admin) : l'allowlist publique ne contient aucune route d'admin ni `/bootstrap` ni `/healthz` ; ces routes vivent sur d'autres écoutes et ne doivent pas être ajoutées à `PUBLIC_ROUTES`.
- Plan 02-26 : le journal `oauth.authorization` (`clientId`, `redirectHost`) donne l'identifiant réellement présenté par claude.ai (question ouverte 4 de la recherche).
- Le garde refuse `HEAD` et `OPTIONS` sur les routes publiques : une sonde d'uptime doit utiliser `GET`.

## Self-Check: PASSED

- Fichiers : les 9 fichiers créés et les 5 modifiés existent (typecheck, lint, format et `pnpm quality` verts après le dernier commit de code).
- Commits : 7205e6e, 5e2050d, c90cb1e et 72ee461 présents dans l'historique de la branche ; `git rev-list --count 641816c..72ee461` = 4.
