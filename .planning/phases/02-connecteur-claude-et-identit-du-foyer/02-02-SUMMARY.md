---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 02
subsystem: auth
tags: [mcp, oauth, prm, jose, express, config, clock]
requires:
  - phase: 02-01
    provides: dépendances de la phase 2 installées, patch de gate
provides:
  - Config complète de la phase (une seule porte d'entrée pour l'environnement), RP ID dérivé
  - Clock injectable (systemClock, fixedClock)
  - Gate HTTP /mcp (401 conforme) et vérifieur de jetons ES256
  - PRM aux deux chemins, application publique, composition, main
  - Supports de test HTTP et test d'intégration du premier contact
affects: [02-03, 02-04, 02-05, 02-08, 02-09, 02-10, 02-11, 02-12, 02-13, 02-22, 02-23, 02-24, 02-25]
tech-stack:
  added: []
  patterns:
    - "Config async (loadConfig) : le kid des JWK est l'empreinte RFC 7638, calculée par jose (asynchrone)"
    - "Erreurs de configuration : ConfigError, message qui nomme la variable, jamais la valeur"
    - "Gate HTTP avant le SDK : requireBearerAuth, jamais de refus d'authentification dans un handler d'outil"
key-files:
  created:
    - src/config/index.ts
    - src/config/index.test.ts
    - src/shared/clock.ts
    - src/shared/clock.test.ts
    - src/mcp/auth.ts
    - src/mcp/prm.ts
    - src/web/public-app.ts
    - src/composition/logger.ts
    - src/composition/logger.test.ts
    - src/composition/public.ts
    - src/main.ts
    - test/support/config.ts
    - test/support/http.ts
    - test/support/app.ts
    - test/mcp-gate.int.test.ts
  modified: []
key-decisions:
  - "Décision humaine de la tâche 1 : option RP ID `public-host`, hostname public retenu consigné dans reports/deploy/public-origin.txt (hors dépôt), publish=no"
  - "rpId = hôte de PROSPERITY_PUBLIC_ORIGIN, sans variable PROSPERITY_RP_ID (option registrable-domain non retenue)"
  - "loadConfig est asynchrone (calcul du kid par jose) ; loadConfigFromProcess l'est aussi"
  - "Une requête authentifiée sur /mcp reçoit 404 JSON jusqu'au plan 02-04 (handler MCP non monté)"
requirements-completed: []
duration: 55min
completed: 2026-11-26
status: complete
commits: 3
plan_head_before: 5e5e884014b9186256ae3a840d3f9f6aacbf5172
plan_head_after: 276719cc48088974ca807228e487abd9ea57c58e
actuals:
  tokens: 21000
  tasks: 3
  commits: 3
---

# Phase 2 Plan 02 : Premier contact de Claude et configuration de la phase

**Gate HTTP `/mcp` (401 conforme), PRM, vérifieur jose ES256 (aud/iss/typ/exp), configuration complète dérivée d'une seule origine publique et horloge injectable, prouvés par le vrai serveur HTTP.**

## Performance

- **Durée :** environ 55 minutes (continuation après la décision humaine de la tâche 1)
- **Tâches :** 3 sur 3
- **Fichiers créés :** 15

## Réalisations

- `POST /mcp` sans jeton renvoie 401 avec `WWW-Authenticate: Bearer … resource_metadata="<origine>/.well-known/oauth-protected-resource/mcp" … scope="household:read household:write"` ; jamais un 200 avec `isError`.
- La PRM est servie aux deux chemins (`/.well-known/oauth-protected-resource/mcp` et racine) avec `resource` = URL MCP canonique exacte et `authorization_servers[0]` = issuer sans chemin.
- Un `Host` étranger est refusé sur `/mcp` : **statut relevé : 403** (`hostHeaderValidation`), y compris sans jeton.
- Le vérifieur refuse (401) un jeton d'audience différente, expiré selon l'horloge injectée, ou non JWT ; un jeton valide franchit le gate (404 en attendant le handler MCP).
- `src/config/index.ts` est le seul lecteur de l'environnement et porte tout le schéma de la phase ; `src/shared/clock.ts` est le seul fichier qui touche à `Date`.

## Décision de la tâche 1 (D-01, D-11, sens unique)

- Option retenue : **`public-host`** (RP ID = hôte public, dérivé de `PROSPERITY_PUBLIC_ORIGIN`, aucune variable supplémentaire). Docstring de `Config.rpId` dans `src/config/index.ts`.
- **`publish=no`** : le hostname public retenu est consigné uniquement dans `reports/deploy/public-origin.txt` (ignoré par git) ; il n'apparaît dans aucun fichier suivi, ni dans ce SUMMARY, ni dans un message de commit. URL du connecteur, hôte d'admin (`admin.<hôte>`, port 8443) et origine d'admin s'en déduisent ; ils sont appliqués au déploiement par le plan 02-25 sans être rouverts.
- Contrôle : aucune occurrence du hostname dans `src/`, `test/`, `ui/`, `deploy/` (balayage de tous les fichiers, suivis ou non) ; le fichier est bien ignoré par git ; l'origine y est canonique, `https:`, d'hôte `prosperity.…`.

## Commits des tâches

1. **Tâche 1 (décision)** : aucun commit (sortie non versionnée : `reports/deploy/public-origin.txt`).
2. **Tâche 2 (traceur)** : `de58d1d` feat(02-02) : premier contact de Claude, 401 conforme puis PRM.
3. **Tâche 3 RED** : `c8ebf85` test(02-02) : bornes de la configuration.
4. **Tâche 3 GREEN** : `276719c` feat(02-02) : configuration validée aux bornes.

## TDD (tâche 3)

- **RED :** 6 tests échouent sur l'assertion prévue (la promesse de `testConfig` est résolue au lieu d'être rejetée) : clé de cookie de 31 caractères (×2), hôte d'admin hors RP ID (×2), secret de bootstrap de 31 caractères, message d'erreur contenant la valeur refusée. Évaluation sémantique : la cible a bien été exécutée et a échoué sur l'assertion du comportement prévu, pas sur une erreur d'import ou de syntaxe. Les 26 autres tests (origine publique, défauts, énumération du spike, etc.) passaient déjà car la tâche 2 posait la forme du schéma ; seules les bornes ajoutées par la tâche 3 étaient absentes. Le classifieur `gsd_run check tdd-red-evidence` n'a pas été rejoué (le plan est de type `execute`, pas `tdd`).
- **GREEN :** 32 tests de `src/config` verts.
- Pas de REFACTOR.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Bloquant] `node_modules` absent du worktree**
- **Issue :** le worktree isolé n'avait pas de dépendances installées.
- **Fix :** `pnpm install --frozen-lockfile` (aucun paquet ajouté, lockfile inchangé).

**2. [Rule 3 - Bloquant] Adaptateur `fetch` de `test/support/http.ts` non créé**
- **Issue :** le plan demande « plus un adaptateur `fetch` pour le transport du client MCP », mais un export sans consommateur fait échouer knip (`deadcode`, bloquant) et le client MCP n'est utilisé qu'à partir du plan 02-04.
- **Fix :** seul `send` est exporté ; le plan 02-04 ajoutera l'adaptateur avec son premier usage.

**2b. [Rule 2 - Manquant] Test de masquage du journal**
- **Issue :** le masquage pino (`req.headers.authorization`, `*.token`, `*.code`, `*.secret`) est une exigence de sécurité sans test ; `src/composition/logger.ts` aurait été non couvert.
- **Fix :** `src/composition/logger.test.ts` (hors liste de fichiers du plan).

**3. [Rule 1 - Adaptation] Option `public-host` : `PROSPERITY_RP_ID` n'existe pas**
- La ligne du comportement « Option `registrable-domain` seulement : `PROSPERITY_RP_ID` absente ou non suffixe refusée » ne s'applique pas ; la variable n'est pas déclarée. Le contrôle correspondant (origine d'admin sous le RP ID) est testé.

**4. [Hors plan] Types exportés non utilisés**
- `Listen`, `PublicJwk`, `PrivateJwk` ne sont pas exportés (knip signale tout export inutilisé) ; `Config` les référence, ce que TypeScript autorise.

## Gate (filtrée)

`pnpm quality` : tous les checks passent (unit, coverage, mutation, integration, lint, typecheck, arch, duplication, sast, secrets, cve, format, escape-hatches, selftest) **sauf** :

- `deadcode` (bloquant) : 10 dépendances pas encore importées de la liste du plan (`@modelcontextprotocol/core`, `ext-apps`, `node`, `@simplewebauthn/browser`, `@simplewebauthn/server`, `express-rate-limit`, `oidc-provider`, `@modelcontextprotocol/client`, `@types/oidc-provider`, `vite-plugin-singlefile`), attendues jusqu'au plan 02-11 ; **plus un finding `owners : @sebc-dev` sur `package.json`, non admis par le filtre**.
- `lint-security` (advisory) : 205 findings préexistants, tous dans `quality/**`, `src/db/sql-migration-provider.ts`, `src/shared/money/*` ; aucun dans les fichiers de ce plan.

### Origine du finding `owners` (signalé à l'orchestrateur, filtre non élargi)

`knip --reporter json` ajoute à chaque entrée de fichier un tableau `owners` (propriétaires CODEOWNERS du fichier, ici `@sebc-dev` pour `package.json`, ligne 55 de `.github/CODEOWNERS` posée par le plan 02-01). `quality/checks/deadcode.ts` (`entryIssues`) convertit tout tableau de l'entrée, hors `file`, en issue : `owners` devient donc un faux finding de règle `owners`. Il n'apparaît que lorsque `package.json` porte déjà un vrai finding (les dépendances en attente) et disparaîtra avec elles au plan 02-11. Le filtre du plan (`^(dependencies|devDependencies)$`) ne l'admet pas, donc la commande de vérification globale du plan sort en non-zéro tant que ces dépendances sont en attente. Correctif possible (patch humain, `quality/**` protégé) : ignorer la clé `owners` dans `entryIssues`, ou étendre le filtre à `rule === 'owners'`. Rien n'a été modifié ici.

## Known Stubs

- `src/mcp/prm.ts` : `authorization_endpoint` et `token_endpoint` sont des valeurs de remplissage (`<issuer>/auth`, `<issuer>/token`) exigées par le type du SDK mais jamais publiées (seul `issuer` est lu par `buildOAuthProtectedResourceMetadata`) ; les métadonnées réelles de l'AS viennent du plan 02-10.
- `src/web/public-app.ts` : une requête authentifiée sur `/mcp` reçoit 404 JSON (handler MCP au plan 02-04), conforme au plan.

## Threat Flags

Aucune surface nouvelle hors du `<threat_model>` du plan (T-02-03, T-02-06, T-02-08, T-02-64 couverts : aud/iss/alg/typ/exp, Host, limite de corps 256 ko testée, hostname hors dépôt).

## Problèmes rencontrés

Aucun bloquant.

## Self-Check: PASSED

- Fichiers créés présents (15) ; commits `de58d1d`, `c8ebf85`, `276719c` ancêtres de HEAD ; `reports/deploy/public-origin.txt` présent et ignoré par git.
