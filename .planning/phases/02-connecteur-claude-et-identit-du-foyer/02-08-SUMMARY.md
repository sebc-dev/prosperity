---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 08
subsystem: mcp
tags: [mcp-apps, ext-apps, spike, ui-domain, vite, singlefile, define-tool]
requires:
  - phase: 02-04
    provides: defineTool, serveur MCP sans état, gate HTTP, Principal relu en base, supports de test HTTP
provides:
  - "claudeUiDomain(mcpUrl) : ui.domain Claude (32 hex du SHA-256 de l'URL MCP + .claudemcpcontent.com)"
  - "defineAppTool et registerAppResources : seules portes d'enregistrement d'un outil d'app et d'une ressource ui://"
  - "Outils spike_show_app (model+app) et spike_app_ping (app) et ressource ui://prosperity/spike.html, derrière PROSPERITY_MCP_APPS_SPIKE (off par défaut, computed, absent)"
  - "UI du spike : HTML unique autonome (ui/dist/spike/index.html) construit par pnpm build:ui"
  - "ToolServices étendu avec clock ; buildMcpServer/createMcpRequestHandler acceptent un spike optionnel"
affects: [02-07, 02-27, phase 5 (canal de confirmation), tout futur outil d'app]
tech-stack:
  added: []
  patterns:
    - "Un outil d'app passe par la même enveloppe que defineTool (callbackOf) : l'appel initié par l'UI porte l'identité du jeton"
    - "Fonctionnalité de spike derrière un drapeau, absente de tools/list par défaut, snapshot séparé du contrat additif"
    - "Fichier HTML lu au démarrage ; absence = refus de démarrer (pas de repli silencieux)"
key-files:
  created:
    - src/mcp/ui/ui-domain.ts
    - src/mcp/ui/ui-domain.test.ts
    - src/mcp/ui/spike-resource.ts
    - src/mcp/tools/spike-tools.ts
    - ui/spike/index.html
    - ui/spike/main.js
    - vite.config.mjs
    - test/spike/mcp-apps-spike.int.test.ts
    - test/spike/tools-list.spike.snapshot.json
  modified:
    - src/mcp/define-tool.ts
    - src/mcp/define-tool.test.ts
    - src/mcp/server.ts
    - src/composition/public.ts
    - test/support/app.ts
key-decisions:
  - "ToolServices porte maintenant `clock` (requis par `at` de spike_app_ping) ; les services d'identité fournissent id et nom du membre (getHouseholdContext), jamais un argument"
  - "composePublicApp accepte `spikeHtml` (injection en test) ; sinon lit config.mcpAppsSpikeHtml au démarrage et lève une erreur explicite s'il manque"
  - "L'extension io.modelcontextprotocol/ui est déclarée à la construction du McpServer (capabilities.extensions) : le type l'accepte, pas besoin de registerCapabilities (hypothèse A7 de la recherche confirmée)"
patterns-established:
  - "defineAppTool(name, { ...config, ui: { resourceUri, visibility } }, handler) pour tout outil rattaché à une MCP App"
requirements-completed: [CONN-04, UI-09]
duration: 20min
completed: 2026-11-26
status: complete
commits: 2
plan_head_before: 3a887b4fd6595f31247fd11ad6b1a61d151c35e3
plan_head_after: 84e7b0cf9f9729effdde3201bce9ebbd2a20ff12
actuals:
  tokens: 16500
  tasks: 2
  commits: 2
---

# Phase 2 Plan 08 : Spike MCP Apps côté serveur Summary

**Le connecteur sert une MCP App minimale et un outil réservé à l'app, derrière un drapeau à trois valeurs (`off` par défaut, `computed`, `absent`) ; l'appel initié par l'UI porte l'identité du jeton, `ui.domain` est calculé ou absent (jamais approché), et le SDK ext-apps est embarqué dans un HTML unique sans aucun script externe.**

## Performance

- **Durée :** environ 20 minutes
- **Tâches :** 2 sur 2 (la tâche 1 est un traceur)
- **Fichiers :** 9 créés, 5 modifiés

## Réalisations

- `claudeUiDomain` : reproduit l'exemple de la documentation (`https://example.com/mcp` donne `c3d80a4ed901ee05b21755a88273b4a4.claudemcpcontent.com`) ; un slash final change la valeur (testé). Vit sous `src/mcp/ui/` car `node:crypto` est interdit dans `src/shared/**`.
- `defineAppTool` et `registerAppResources` (`src/mcp/define-tool.ts`) : seules portes vers `registerAppTool`/`registerAppResource`. Le callback est factorisé (`callbackOf`) et partagé avec `defineTool` : Principal résolu depuis le jeton et re-validé par zod, entrée re-parsée, `content` et `structuredContent`. `defineTool` garde sa signature et son comportement.
- `spike_show_app` (`visibility: ['model', 'app']`) et `spike_app_ping` (`visibility: ['app']`) : lecture seule, quatre annotations, identité (id, nom affiché) relue en base par `identity.getHouseholdContext(principal)`, `at` = instant du `Clock`. `tools/list` porte `_meta.ui` et la clé plate `ui/resourceUri`.
- Ressource `ui://prosperity/spike.html` : MIME `text/html;profile=mcp-app`, `_meta.ui = { csp: {}, prefersBorder: true }` plus `domain` dans le bras `computed` seulement.
- `server.ts` : sans spike (défaut), serveur identique à avant (ni outil, ni ressource, ni capacité `extensions`) : `tools/list` par défaut est inchangé. Avec spike, l'extension `io.modelcontextprotocol/ui` est déclarée à la construction.
- UI : `vite.config.mjs` (`root: ui/spike`, sortie `ui/dist/spike`, `viteSingleFile()`), `ui/spike/index.html`, `ui/spike/main.js` (JavaScript pur).

## Commits des tâches

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (traceur) | b3f1988 | feat : MCP App du spike servie et appelée sous l'identité du jeton, deux bras |
| 2 | 84e7b0c | feat : UI du spike bundlée en un seul fichier, sans CDN |

## Preuves

- Test d'intégration (8 cas) sur le vrai serveur HTTP et PostgreSQL : pour les bras `computed` et `absent` et deux membres amorcés, `tools/list` expose les deux outils avec leurs `_meta.ui` ; `resources/read` rend le MIME attendu, `csp: {}` et `domain` exact (`computed`) ou clé absente (`absent`) ; `spike_app_ping` et `spike_show_app` rendent l'id et le nom du membre du jeton ; le mode `off` n'expose qu'`get_household_context` et `resources/read` répond « Method not found » ; `tools/list` du mode `computed` égale `test/spike/tools-list.spike.snapshot.json`.
- Le tracer a été revérifié de bout en bout avant l'expansion : cas d'intégration de transport et de gate des plans 02-02 et 02-04 inchangés et verts.
- `test/contract/tools-list.snapshot.json` n'existe pas encore dans ce worktree (plan 02-07 en parallèle) : le critère d'acceptation correspondant n'a pu être rejoué ; le mode par défaut est prouvé inchangé par le cas `[spike:off]` et par `define-tool.test.ts` (liste `['get_household_context']`).

## Ordre `ontoolresult` / `connect`

`ui/spike/main.js` enregistre `app.ontoolresult` (ligne 17) **avant** `await app.connect()` (dernier bloc du fichier), ordre vérifiable à la lecture.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Bloquant] `ToolServices` sans horloge**
- **Found during :** tâche 1
- **Issue :** `spike_app_ping` doit rendre l'instant du `Clock`, or les handlers ne reçoivent que `{ identity }`.
- **Fix :** `clock: Clock` ajouté à `ToolServices` ; `composePublicApp` le fournit, `define-tool.test.ts` l'injecte (`systemClock`).
- **Fichiers :** `src/mcp/define-tool.ts`, `src/composition/public.ts`, `src/mcp/define-tool.test.ts`
- **Commit :** b3f1988

**2. [Rule 3 - Bloquant] Injection du HTML dans les tests**
- **Issue :** le plan veut que les tests injectent une chaîne HTML ; `startPublicApp` n'avait aucun moyen de la passer.
- **Fix :** `spikeHtml?` optionnel sur `composePublicApp` et sur `startPublicApp` (`test/support/app.ts`, hors liste de fichiers du plan).
- **Commit :** b3f1988

### Écart au critère de taille (à arbitrer par l'humain)

**3. Bundle de 235 386 caractères au lieu de moins de 150 000**
- **Issue :** le critère de la tâche 2 (`s.length < 150000`) n'est pas tenable avec le `App` d'ext-apps : `app.js` importe `Protocol` de `@modelcontextprotocol/client`, `@modelcontextprotocol/core` et le zod complet. Mesures : 235,4 kB par défaut, 228,6 kB avec `target: esnext` et `moduleSideEffects: false` (essai jetable, abandonné). Le SDK est bien intégré, aucun script externe.
- **Décision :** la vérification a été jouée avec les autres contrôles (fichier unique, aucun `<script src="http…">`, contient `spike_app_ping`) ; la borne de taille n'a pas été respectée. Les 150 000 caractères de la documentation Claude visent le **résultat d'un outil**, pas `resources/read`, mais ce point n'est pas vérifié côté claude.ai : à observer au spike (plan 02-27). Si claude.ai refuse une ressource de cette taille, il faudra écrire le client JSON-RPC `postMessage` à la main (sans `App`) pour tenir en quelques kilo-octets.
- **Les URL `http(s)://` présentes dans le bundle** sont des identifiants de schémas JSON (`json-schema.org`, `github.com/cfworker`), jamais chargées.

### Autres écarts

**4. [Adaptation] `@modelcontextprotocol/core`** : knip ne le signale plus comme inutilisé après cette tâche (consommé via `ext-apps`/`client`) ; rien à consigner pour le plan 02-24 pour ce paquet. `ext-apps` et `vite-plugin-singlefile` sont maintenant consommés.

**Total des déviations :** 3 (2 bloquantes, 1 écart de critère assumé).

## Gate (filtrée du plan 02-02)

`pnpm quality` : tous les checks passent sauf :

- `deadcode` (bloquant) : 5 constats attendus, dont l'entrée spurieuse `owners : @sebc-dev` (patch humain sur `quality/**`) et 4 dépendances encore non importées (`@simplewebauthn/browser`, `express-rate-limit`, `oidc-provider`, `@types/oidc-provider`). `@modelcontextprotocol/core`, `ext-apps` et `vite-plugin-singlefile` ont quitté la liste. Aucun constat de ce plan.
- `lint-security` (advisory) : 206 constats, soit 205 préexistants plus 1 de ce plan : `security/detect-non-literal-fs-filename` sur `readFileSync(config.mcpAppsSpikeHtml)` dans `src/composition/public.ts` (chemin fourni par la configuration de l'opérateur, pas par un client ; non bloquant).

## Known Stubs

Aucun. Les outils et l'UI du spike sont volontairement minimaux et gardés par le drapeau `off`.

## Threat Flags

Aucune surface nouvelle hors du `<threat_model>` : T-02-11 (outils en lecture seule, `visibility` non traitée comme frontière, drapeau `off` par défaut), T-02-12 (SDK embarqué, aucun script externe, `csp: {}`), T-02-13 (`domain` calculé depuis `config.mcpUrl` ou absent), T-02-SC (aucune installation).

## Notes pour l'orchestrateur et les plans suivants

- **Réconciliation du snapshot UI-09 (plan 02-07) :** le plan 02-08 n'ajoute AUCUN outil à `tools/list` par défaut (drapeau `off`). `TOOLS` dans `src/mcp/server.ts` reste `[getHouseholdContext]` ; les outils `spike_*` n'apparaissent que dans `SPIKE_TOOLS`, donc le snapshot du plan 02-07 reste valable après fusion. Les deux outils du spike ont leur propre snapshot, `test/spike/tools-list.spike.snapshot.json` (hors `test/contract/**`, non soumis à la règle additive).
- **Conflit de fusion possible :** `src/mcp/define-tool.ts` (signature de `ToolServices`, désormais `{ identity, clock }`) et `src/mcp/server.ts` ; un plan parallèle qui ajoute un service à `ToolServices` ou un outil à `TOOLS` touchera les mêmes lignes.
- **Construire l'UI avant le spike :** `pnpm build:ui` produit `ui/dist/spike/index.html` (ignoré par git) ; avec `PROSPERITY_MCP_APPS_SPIKE=computed|absent`, l'application refuse de démarrer si ce fichier manque (message : lancer `pnpm build:ui`). Le déploiement (conteneur) devra donc inclure `ui/dist/spike/` quand le spike est activé : à traiter au plan de déploiement/vérification humaine (02-27).
- Le rendu réel dans claude.ai (deux comptes, deux bras, taille du bundle) reste une vérification humaine de fin de phase.

## Self-Check: PASSED

- Fichiers : les 9 créés et 5 modifiés existent ; `git status` propre hors SUMMARY avant ce commit ; `ui/dist/` ignoré par git.
- Commits : b3f1988 et 84e7b0c présents dans l'historique de la branche.
