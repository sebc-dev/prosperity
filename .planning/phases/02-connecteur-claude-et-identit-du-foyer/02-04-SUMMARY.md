---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 04
subsystem: mcp
tags: [mcp, resource-server, principal, define-tool, stateless, jose, zod]
requires:
  - phase: 02-02
    provides: gate HTTP /mcp, vérifieur de jetons ES256, PRM, composition, supports de test HTTP
  - phase: 02-03
    provides: module identity (resolveActivePrincipal, getHouseholdContext, createMemberDirectory), seedMember
provides:
  - "defineTool (seule porte d'enregistrement d'un outil MCP), registerTools, ToolServices, ToolDefinition"
  - "Outil get_household_context et contrat D-16 (HouseholdContextSchema)"
  - "Serveur MCP sans état (buildMcpServer, createMcpRequestHandler) monté derrière le gate"
  - "Vérifieur qui relit le membre en base à chaque requête (extra.principal)"
  - "createDatabase, composePublicApp({ config, db, clock, logger })"
  - "Supports de test : openAppDatabase, startPublicApp({ config, db }), mintAccessToken, createTestFetch"
affects: [02-05, 02-07, 02-08, 02-10, 02-11, phases suivantes (tout outil MCP)]
tech-stack:
  added: []
  patterns:
    - "Identité par construction : Principal posé par le gate (authInfo.extra.principal), re-validé par zod dans defineTool, jamais d'argument d'identité"
    - "Refus d'authentification uniquement par le gate HTTP (401), jamais isError en 200"
    - "Un serveur McpServer frais par requête (transport sans état)"
    - "Sortie d'outil validée par le contrat zod (parse) avant de partir en structuredContent"
key-files:
  created:
    - src/mcp/define-tool.ts
    - src/mcp/define-tool.test.ts
    - src/mcp/server.ts
    - src/mcp/contracts/household-context.ts
    - src/mcp/tools/get-household-context.ts
    - src/composition/database.ts
    - test/support/access-token.ts
    - test/token-verification.int.test.ts
    - test/mcp-transport.int.test.ts
  modified:
    - src/mcp/auth.ts
    - src/web/public-app.ts
    - src/composition/public.ts
    - src/main.ts
    - test/support/app.ts
    - test/support/http.ts
    - test/mcp-gate.int.test.ts
key-decisions:
  - "defineTool est générique sur des schémas zod ; l'entrée est re-parsée par config.inputSchema.parse (le SDK l'a déjà validée) pour typer le handler sans assertion de type"
  - "Un échec métier de handler est un Result rendu en isError ; l'absence de principal (outil monté hors du gate) lève une exception (échec fermé)"
  - "Le tool get_household_context valide la vue du service par HouseholdContextSchema.parse : le contrat D-16 est appliqué à l'exécution et copie les tableaux readonly"
  - "createDatabase(url, logger) : écouteur d'erreur du pool (sans lui, pg relance une erreur de connexion inactive en exception non gérée)"
requirements-completed: [CONN-04, CONN-05, CONN-07, CONN-08]
duration: 25min
completed: 2026-11-26
status: complete
commits: 3
plan_head_before: e7a0ca43b797a5f9e087e84ab26efc30bf538d49
plan_head_after: 7cdd1f6b22dc09a604cc5c0d13714abc3c5a504b
actuals:
  tokens: 10500
  tasks: 2
  commits: 3
---

# Phase 2 Plan 04 : Serveur de ressources MCP et `get_household_context` Summary

**Un jeton ES256 signé par la JWKS de configuration suffit pour obtenir, à travers le vrai serveur HTTP et PostgreSQL 18, `get_household_context` sous l'identité du membre du jeton, relue en base à chaque requête ; onze refus de jetons en 401 et un transport sans état sont prouvés par des tests d'intégration.**

## Performance

- **Durée :** environ 25 minutes
- **Tâches :** 2 sur 2 (la tâche 1 est un traceur)
- **Fichiers :** 9 créés, 7 modifiés

## Réalisations

- `defineTool` : seul appelant de `server.registerTool` (aucune occurrence ailleurs dans `src/`, règle Semgrep `raw-registertool` tenue). Les quatre annotations sont obligatoires par le type ; le handler reçoit un `Principal` re-validé par zod depuis `authInfo.extra`, renvoie `content` (texte JSON) et `structuredContent`.
- `get_household_context` : `inputSchema` objet vide, annotations `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`, contrat D-16 additif (aucun `.strict()`). Un appel sans `arguments` (cas probable de Claude pour un outil sans paramètre) rend la même sortie qu'avec `arguments: {}`.
- Vérifieur : après les contrôles jose du plan 02-02, appelle `identity.resolveActivePrincipal(sub)` à chaque requête et pose `extra: { principal }` ; membre révoqué ou inconnu : `invalid_token`, donc 401 du gate. Rôle et statut ne sont jamais lus dans le jeton.
- Transport : `createMcpHandler(..., { responseMode: 'json' })` via `toNodeHandler`, monté derrière `hostHeaderValidation` et le gate. Ère 2025 sans état : aucun `Mcp-Session-Id`, `GET` et `DELETE` répondent 405.
- Composition : `createDatabase` (Kysely + Pool `pg`), `composePublicApp({ config, db, clock, logger })` branche les services d'identité sur `createMemberDirectory(db)` ; `main.ts` ouvre la base et la ferme à `SIGTERM`.

## Commits des tâches

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (traceur) | 461d6dc | feat : defineTool, contrat D-16, serveur MCP, principal relu en base, composition, cas (d) |
| 2 | bc7098d | test : matrice de refus des jetons et transport sans état |
| 2 (suite) | 7cdd1f6 | test : defineTool (annotations, entrée sans identité, sortie sans principal) |

## Matrice de refus (tâche 2)

Neuf jetons forgés, chacun refusé en **401** avec `WWW-Authenticate: Bearer … error="invalid_token"` : audience d'une autre ressource, audience avec slash final, issuer différent, `alg: HS256`, `typ: JWT`, sans `exp`, `sub` non UUID, `sub` inconnu en base, signature d'une autre clé ES256 sous le même `kid`. S'y ajoutent le jeton expiré (200 puis 401 après avancement de l'horloge injectée de 5 minutes) et le membre révoqué entre deux appels du même jeton (200 puis 401) : onze cas de refus distincts. Un témoin (jeton conforme) rend 200.

**Scope insuffisant (relevé demandé par le plan) :** un jeton portant seulement `household:read` reçoit **403** avec `WWW-Authenticate` contenant `error="insufficient_scope"` (refus du SDK dans `requireBearerAuth`, `requiredScopes` des deux scopes).

Sanity de la matrice : retirer `typ: 'at+jwt'` du vérifieur fait échouer le cas `typ JWT` (le test discrimine bien), puis le fichier a été restauré. Le cas HS256 resterait refusé sans l'option `algorithms` (jose refuse seul une clé symétrique face à un JWKS) : la double protection est voulue.

## TDD

Non applicable : plan de type `execute`, tâche 1 `tracer`, tâche 2 `auto` sans `tdd="true"`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Bloquant] Typage générique de `registerTool`**
- **Issue :** avec des schémas génériques, le callback n'était pas assignable au type conditionnel `ToolCallback<InputArgs>` du SDK (et l'assertion de type est interdite par la gate).
- **Fix :** `defineTool` est générique sur `z.ZodType` ; les schémas sont élargis en `StandardSchemaWithJSON` pour l'enregistrement, le callback reçoit `unknown` et l'entrée est re-typée par `config.inputSchema.parse(...)`. `Out` est borné à `z.ZodType<Record<string, unknown>>` (exigence de `structuredContent`).
- **Fichiers :** `src/mcp/define-tool.ts` (commit 461d6dc)

**2. [Rule 1 - Bug] Vue du service en lecture seule non assignable à la sortie zod**
- **Issue :** `HouseholdContextView` porte des tableaux `readonly`, la sortie zod des tableaux mutables.
- **Fix :** l'outil passe la vue par `HouseholdContextSchema.parse` (copie, et contrat D-16 appliqué à l'exécution).
- **Commit :** 461d6dc

**3. [Rule 2 - Critique] Erreurs du pool `pg`**
- **Issue :** sans écouteur `error`, une erreur sur une connexion inactive arrête le processus.
- **Fix :** `createDatabase(url, logger)` (signature étendue par rapport au plan, qui indiquait `createDatabase(url)`) journalise l'erreur.
- **Commit :** 461d6dc

**4. [Rule 3 - Bloquant] `buildMcpServer` exporté sans consommateur (knip)**
- **Issue :** le plan le liste comme contrat, mais `deadcode` (bloquant) signale tout export inutilisé.
- **Fix :** `src/mcp/define-tool.test.ts` (hors liste de fichiers du plan) l'importe avec un transport en mémoire : il couvre aussi l'échec fermé sans principal et la présence des quatre annotations.
- **Commit :** 7cdd1f6

**5. [Hors plan] Types non exportés**
- `ToolAnnotationsRequired`, `ToolConfig`, `ToolHandler`, `TokenClaims`, `TokenOptions` ne sont pas exportés (knip). `PrincipalSchema` reste interne à `define-tool.ts` (aucun autre fichier ne l'importe).

**6. [Adaptation] Cas (d) et cas existants de `test/mcp-gate.int.test.ts`**
- Le cas `[gate:valid]` (404 en attendant le handler MCP) est supprimé : le cas (d) le remplace. Les autres cas (a) à (c) sont inchangés ; le fichier crée maintenant une base de test (`openAppDatabase`) puisque le vérifieur interroge la base.
- `createTestFetch` (adaptateur `fetch` du client MCP, reporté par le plan 02-02) est ajouté à `test/support/http.ts` avec son premier usage.

**Total des déviations :** 6 (1 bug, 1 critique, 2 bloquantes, 2 adaptations). Aucun changement de périmètre.

## Gate (filtrée du plan 02-02)

`pnpm quality` : tous les checks passent (arch, container, coverage, cve, duplication, escape-hatches, format, integration, lint, mutation, sast, secrets, selftest, typecheck, unit, workflows) sauf :

- `deadcode` (bloquant) : 9 constats attendus, 8 dépendances pas encore importées de la liste du plan 02-02 (`@modelcontextprotocol/core`, `ext-apps`, `@simplewebauthn/browser`, `@simplewebauthn/server`, `express-rate-limit`, `oidc-provider`, `@types/oidc-provider`, `vite-plugin-singlefile`) **et le faux constat `owners : @sebc-dev`** (voir SUMMARY 02-02, patch humain sur `quality/**`). Le constat `public.ts` du plan 02-03 et les dépendances `@modelcontextprotocol/node`, `client` et `server` sont désormais consommés. Aucun constat de ce plan.
- `lint-security` (advisory) : 205 constats préexistants dans `quality/**` et fichiers hors de ce plan.

## Known Stubs

Aucun. `accounts: []` et `write_policy: { status: 'not_configured' }` sont les valeurs du contrat D-16 (phases 3 et 5). Le 404 JSON que le plan 02-02 renvoyait pour une requête authentifiée est remplacé par le vrai handler MCP.

## Threat Flags

Aucune surface nouvelle hors du `<threat_model>` : T-02-04 (Principal du jeton re-validé par zod, `inputSchema` vide testé, règle Semgrep du handler tenue), T-02-05 (statut relu à chaque requête, révoqué : 200 puis 401, matrice de onze refus), T-02-SC (aucune installation).

## Notes pour les plans suivants

- Un outil s'ajoute en créant `src/mcp/tools/<nom>.ts` (`defineTool('nom', cfg, async (principal: Principal, input, services) => { … })`, corps en bloc, premier paramètre annoté `Principal` pour Semgrep) et en l'ajoutant à `TOOLS` dans `src/mcp/server.ts` ; `ToolServices` grandira avec les modules (aujourd'hui `{ identity }`).
- Le format du corps de réponse du transport en `responseMode: 'json'` n'a pas été observé octet par octet (le client officiel le lit correctement) ; le snapshot UI-09 (plan 02-07) pourra figer `tools/list`.
- La clé d'essai de `testConfig` est unique par processus de test : un jeton forgé par `mintAccessToken` avec `signWith: 'other'` utilise une seconde clé aléatoire sous le même `kid`.
- Le test du jeton expiré avance l'horloge de l'application partagée de 5 minutes ; les autres jetons ont 10 minutes de vie, l'ordre aléatoire des tests reste donc sans effet, mais un futur test qui avancerait davantage devrait démarrer sa propre application.

## Self-Check: PASSED

- Fichiers : les 9 créés et 7 modifiés existent (git status propre après commits) ; `grep "registerTool(" src` hors `define-tool.ts` : aucun résultat.
- Commits : 461d6dc, bc7098d, 7cdd1f6 présents dans l'historique de la branche.
