---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 03
subsystem: identity
tags: [postgres, kysely, identity, principal, household-context, tdd]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: dépendances et patch de gate (plan 02-01)
provides:
  - "Tables prosperity.household (singleton EUR) et prosperity.members (migration 0002_identity)"
  - "Module identity : Role, MemberStatus, Principal, port MemberDirectory, createIdentityServices, createMemberDirectory, IdentityTables, IDENTITY_COLUMNS"
  - "resolveActivePrincipal et getHouseholdContext (forme D-16)"
  - "Result partagé (src/shared/result.ts)"
  - "Supports de test seedHousehold, seedMember, createFakeMemberDirectory"
affects: [02-04, 02-05, 02-06, 02-07, phases suivantes (toute table d'identité)]

plan_head_before: 5e5e884014b9186256ae3a840d3f9f6aacbf5172
plan_head_after: 5a8bfea150e035216301937f890b7306e604a08c

actuals:
  tokens: 70000
  tasks: 2
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Types de tables Kysely écrits à la main + test de dérive contre information_schema (IDENTITY_COLUMNS)"
    - "Port MemberDirectory injecté, faux en mémoire pour les tests d'application (jamais vi.mock)"
    - "Identité relue en base à chaque appel, jamais lue dans un jeton"

key-files:
  created:
    - src/shared/result.ts
    - db/migrations/0002_identity.sql
    - src/modules/identity/domain/member.ts
    - src/modules/identity/application/ports.ts
    - src/modules/identity/application/identity-services.ts
    - src/modules/identity/application/identity-services.test.ts
    - src/modules/identity/adapters/db/tables.ts
    - src/modules/identity/adapters/db/member-directory.ts
    - src/modules/identity/public.ts
    - test/support/members.ts
    - test/support/identity-fakes.ts
    - test/identity-directory.int.test.ts
    - test/identity-tables.int.test.ts
  modified:
    - src/shared/money/money.ts
    - test/foundation.int.test.ts

key-decisions:
  - "other_members = membres actifs seulement (un membre révoqué est suspendu), réduits à { display_name }, triés par nom (collation fr) puis id"
  - "Tri porté par le service (orderOtherMembers exporté), pas par SQL : l'ordre des homonymes est invisible dans la vue D-16 et doit être assertable"
  - "Le service retire l'appelant de other_members même si l'annuaire le renvoie (défense en profondeur)"
  - "Identifiant non UUID : l'adaptateur rend « inconnu » au lieu de laisser PostgreSQL lever 22P02"
  - "created_at et initialized_at sans défaut SQL : les instants viennent du Clock, fournis en ISO"
  - "Types de tables écrits à la main (pas de kysely-codegen), couverts par test de dérive"

requirements-completed: [CONN-07, CONN-08]

coverage:
  - id: D1
    description: "resolveActivePrincipal rend { memberId, role } relus en base pour un membre actif, rien pour un révoqué ou inconnu"
    requirement: CONN-07
    verification:
      - kind: integration
        ref: "test/identity-directory.int.test.ts#[identity:principal-from-db]"
        status: pass
      - kind: integration
        ref: "test/identity-directory.int.test.ts#[identity:revocation-immediate]"
        status: pass
    human_judgment: false
  - id: D2
    description: "getHouseholdContext rend la forme D-16 sans email ni rôle des autres membres"
    requirement: CONN-08
    verification:
      - kind: integration
        ref: "test/identity-directory.int.test.ts#[identity:household-context]"
        status: pass
      - kind: unit
        ref: "src/modules/identity/application/identity-services.test.ts#other_members"
        status: pass
    human_judgment: false
  - id: D3
    description: "Foyer singleton EUR et cohérence statut/revoked_at imposés en SQL"
    verification:
      - kind: integration
        ref: "test/identity-directory.int.test.ts#[identity:household-singleton-eur]"
        status: pass
      - kind: integration
        ref: "test/identity-directory.int.test.ts#[identity:member-invariants]"
        status: pass
    human_judgment: false
  - id: D4
    description: "Les types de tables écrits à la main suivent le schéma réel"
    verification:
      - kind: integration
        ref: "test/identity-tables.int.test.ts#[identity:tables-drift]"
        status: pass
    human_judgment: false

duration: 25min
completed: 2026-11-26
status: complete
---

# Phase 2 Plan 03 : Identité du foyer en base, principal et contexte D-16 Summary

**Foyer singleton EUR et membres dans PostgreSQL 18 (migration 0002), module `identity` qui relit le principal et assemble le contexte du foyer D-16 à chaque appel, prouvé sur base réelle sous `prosperity_app` et sans base par un faux en mémoire.**

## Accomplissements

- Migration `0002_identity.sql` : `household` (clé primaire fixe, `CHECK (currency = 'EUR')`) et `members` (rôle, statut, `CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))`, index unique sur `lower(email)`).
- Module `identity` : domaine (`Role`, `MemberStatus`, `Principal`), port `MemberDirectory`, `createIdentityServices`, adaptateur Kysely paramétré, surface `public.ts`.
- `Result` déplacé dans `src/shared/result.ts` (ré-exporté par `money.ts`, comportement inchangé).
- Tracer (tâche 1) : 4 membres amorcés (admin, deux membres, un révoqué) résolus puis contextualisés sous le rôle `prosperity_app` ; la révocation prend effet dès l'appel suivant.
- Tâche 2 : tests d'application sans base (mutation Stryker 100 % sur `identity-services.ts`) et test de dérive `IDENTITY_COLUMNS` contre `information_schema.columns`, qui itère sur la constante.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | c5a8500 | feat : migration, module identity, test d'intégration traceur |
| 2 | ff168dd | test : services sans base, faux, test de dérive, `orderOtherMembers` |
| 2 (suite) | 5a8bfea | test : tests via `public.ts`, aucun export mort pour knip |

## TDD (tâche 2)

Le tracer de la tâche 1 avait déjà posé `identity-services.ts` : les tests de la tâche 2 étaient donc verts dès leur première exécution (pas de phase RED observable ; investigué, la fonctionnalité existait par construction du plan). Pour compenser, la solidité des tests a été mesurée par mutation : 76 % au premier passage (comparateur d'identifiants, mutants d'égalité non observables), puis 100 % après remplacement du comparateur manuel par `localeCompare`. Un seul commit regroupe tests et refactor de tri (pas de commit RED séparé).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `withTables` déprécié**
- **Found during:** tâche 1 (ESLint `no-deprecated`)
- **Issue:** le plan cite `db.withTables<IdentityTables>()` ; Kysely 0.29 le déprécie au profit de `$extendTables`, et la gate lint est bloquante.
- **Fix:** `$extendTables<IdentityTables>()` ; `IdentityTables` est un alias mappé (la contrainte `Record<string, Record<string, any>>` refuse une interface, et ESLint refuse un alias littéral).
- **Files modified:** `adapters/db/member-directory.ts`, `adapters/db/tables.ts`, `test/support/members.ts`
- **Commit:** c5a8500

**2. [Rule 1 - Bug] Test de migrations figé sur 0001**
- **Found during:** tâche 1
- **Issue:** `test/foundation.int.test.ts` attendait exactement `['0001_foundation']` ; la migration 0002 le casse (et chaque migration suivante).
- **Fix:** comparaison à la liste des migrations du dépôt (`SqlFileMigrationProvider`) et vérification que la première reste `0001_foundation`. Fichier non protégé.
- **Files modified:** `test/foundation.int.test.ts`
- **Commit:** c5a8500

**3. [Rule 2 - Critique] Identifiant non UUID**
- **Issue:** `findActiveMember('pas-un-uuid')` aurait levé une erreur PostgreSQL 22P02 (500) au lieu de rendre « inconnu ».
- **Fix:** garde de format UUID dans l'adaptateur, testée.
- **Commit:** c5a8500

**4. [Rule 3 - Blocking] Découpage des tests d'intégration**
- **Issue:** la gate impose `max-lines-per-function` 60 ; un seul `describe` dépassait.
- **Fix:** fixtures `openEmpty`/`openSeeded` et quatre `describe` courts (la base « sans foyer » est séparée, l'ordre des tests étant mélangé).
- **Commit:** c5a8500

**5. [Rule 3 - Blocking] Knip : exports et fichier morts**
- **Issue:** `public.ts` et ses types non importés avant le plan 02-04 faisaient échouer `deadcode` avec des constats hors dépendances.
- **Fix:** les tests importent via `public.ts` et typent leurs helpers avec les types publics ; `SEED_INSTANT` et `FakeMember` non exportés.
- **Commit:** 5a8bfea

**6. [Choix] Tri hors SQL, `orderOtherMembers` exporté**
- L'ordre de deux homonymes n'apparaît pas dans la vue D-16 (seul `display_name` y figure) : pour satisfaire le critère « ordre exact de deux homonymes », le tri est une fonction exportée testée directement ; l'`ORDER BY` de l'adaptateur a été retiré pour garder une seule règle de tri.
- **Commit:** ff168dd

**Total des déviations :** 6 (1 bug, 1 critique, 3 bloquantes, 1 choix). Impact : aucun changement de périmètre.

## Vérification (gate filtrée du plan 02-02)

`pnpm quality` : tous les checks passent (typecheck, lint, arch, format, unit, integration, coverage, mutation, sast, secrets, duplication, escape-hatches, selftest, cve, container, workflows) sauf :
- `deadcode` : 20 constats, dont 19 sur des dépendances en attente (famille attendue) et **un constat `owners : @sebc-dev` sur `package.json`**, de règle `owners`, qui n'est pas admis par le filtre du plan 02-02 (`^(dependencies|devDependencies)$`) et qui ne vient pas de ce plan (aucun fichier touché de ce plan n'y figure). À arbitrer par le plan 02-02 / l'orchestrateur.
- `lint-security` : advisory, 205 constats préexistants dans `quality/**`.

## Known Stubs

Aucun. `accounts: []` et `write_policy: { status: 'not_configured' }` sont les valeurs de contrat D-16 (phases 3 et 5), pas des stubs.

## Threat Flags

Aucun. T-02-61 est mitigé : requêtes Kysely paramétrées seulement, aucun `sql.raw`, `findActiveMember` filtre `status = 'active'` (testé avec le membre révoqué et la révocation à chaud) ; l'email et le rôle des autres membres ne sortent jamais (testé).

## Notes pour les plans suivants

- Toute nouvelle table d'identité s'ajoute à `IdentityTables` et `IDENTITY_COLUMNS` : le test de dérive la couvre sans retouche.
- Limite connue : le test de dérive compare la constante au schéma, pas l'interface `IdentityTables` à la constante (seul `satisfies` garantit que la constante ne cite que des colonnes de l'interface).
- Le plan 02-04 retire le constat knip sur `public.ts` en l'important réellement ; les tests l'importent déjà.

## Self-Check: PASSED

- Fichiers : les 13 fichiers créés et 2 modifiés existent (vérifiés par `git status` propre et commits).
- Commits : c5a8500, ff168dd, 5a8bfea présents dans l'historique de la branche.
