---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 06
subsystem: identity
tags: [mcp, identity, d-16, fast-check, privacy, domain]
requires:
  - phase: 02-03
    provides: createIdentityServices, getHouseholdContext, faux MemberDirectory, seedHousehold, seedMember
  - phase: 02-04
    provides: HouseholdContextSchema, startPublicApp, mintAccessToken, client MCP de test
provides:
  - "buildContextView (src/modules/identity/domain/context-view.ts) : assemblage pur de la vue D-16"
  - "orderOtherMembers dans le domaine (nom en collation française, puis id)"
  - "test/household-context.int.test.ts : foyer à quatre membres dont un révoqué, un jeton par membre, par HTTP"
affects: [02-07, 02-08, 02-09, 02-10, phases suivantes (tout outil lisant le foyer)]
tech-stack:
  added: []
  patterns:
    - "Projection de vie privée dans le domaine pur, testée par propriété (aucune clé email/role/id sur les autres membres)"
key-files:
  created:
    - src/modules/identity/domain/context-view.ts
    - src/modules/identity/domain/context-view.test.ts
    - src/modules/identity/domain/context-view.properties.test.ts
    - test/household-context.int.test.ts
  modified:
    - src/modules/identity/application/identity-services.ts
    - src/modules/identity/application/identity-services.test.ts
    - src/modules/identity/public.ts
key-decisions:
  - "Le type HouseholdContextView et orderOtherMembers vivent dans le domaine (la couche domaine ne peut importer ni application ni adapters) ; public.ts réexporte le type depuis le domaine"
  - "orderOtherMembers reste exporté du domaine : la sortie de buildContextView ne contient que des noms, le départage par id n'y est pas observable, il se prouve donc sur la fonction d'ordre"
requirements-completed: [CONN-04, CONN-08]
duration: 15min
completed: 2026-11-26
status: complete
commits: 2
plan_head_before: 3a887b4fd6595f31247fd11ad6b1a61d151c35e3
plan_head_after: fb664adc14cf81c651db946f2fd7ffbb508f8a09
actuals:
  tokens: 9000
  tasks: 2
  commits: 2
---

# Phase 2 Plan 06 : Contrat D-16 complet et filtrage par principal Summary

**`buildContextView` assemble la vue D-16 en fonction pure du domaine (100 % lignes et branches), et un foyer de quatre membres dont un révoqué prouve par le vrai serveur HTTP que chaque jeton ne donne que sa propre identité et le seul nom affiché des autres.**

## Performance

- **Durée :** environ 15 minutes
- **Tâches :** 2 sur 2 (la tâche 1 est un traceur)
- **Fichiers :** 4 créés, 3 modifiés

## Réalisations

- `buildContextView(household, self, others)` : devise `EUR` littérale, `accounts: []`, `write_policy: { status: 'not_configured' }`, préférences de l'appelant, `other_members` réduits à `{ display_name }`, appelant exclu même si l'annuaire le renvoie, tri par nom (collation `fr`) puis id. `getHouseholdContext` lui délègue sans changer son type de retour.
- Traceur `test/household-context.int.test.ts` : Alice (admin), Béa, Carl, Denis (révoqué) ; un jeton par `mintAccessToken` pour les trois actifs ; chaque `structuredContent` passe `HouseholdContextSchema.parse`, `member.id` égale le `sub`, `other_members` égale exactement les deux autres noms avec `Object.keys` égal à `['display_name']` ; la réponse brute ne contient ni email, ni id, ni nom du membre révoqué ; le jeton de Denis reçoit 401.
- Tests unitaires par exemples et quatre propriétés fast-check (1 à 8 membres, appelant quelconque) : aucune entrée sans la seule clé `display_name`, absence de `email`/`role`/`id`, longueur et contenu, appelant jamais présent, sortie sans email ni id des autres, constantes `write_policy`/`accounts`/devise. Test de délégation du service contre `buildContextView`.
- Couverture de `src/modules/identity/domain/**` : 100 % lignes, branches, fonctions, instructions ; `mutation` et `coverage` de la gate passent.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Tests `orderOtherMembers` retirés d'`identity-services.test.ts` dans le commit du traceur**
- **Found during:** Tâche 1
- **Issue :** l'extraction déplaçait `orderOtherMembers` dans le domaine ; ses trois tests importaient l'ancien export de l'application et cassaient la suite unitaire entre les deux commits.
- **Fix :** bloc retiré de l'application au commit 1, recréé dans `context-view.test.ts` au commit 2 (contre la fonction du domaine).
- **Files modified :** `src/modules/identity/application/identity-services.test.ts`
- **Commit :** c6e4668

**2. [Rule 1 - Bug] Le départage par identifiant n'était pas observable via `buildContextView`**
- **Found during:** Tâche 2
- **Issue :** `other_members` ne contient que des noms ; deux homonymes sont indiscernables en sortie, un mutant sur le tiebreaker aurait survécu.
- **Fix :** `orderOtherMembers` conservé exporté depuis le domaine et testé directement (homonymes, collation, non-mutation de l'entrée).
- **Commit :** fb664ad

### Note TDD

Tâche 2 (`tdd="true"`) : l'implémentation existait déjà (extraite au traceur, tâche 1, comportement inchangé). Il n'y a donc pas de commit RED isolé : les tests de la tâche 2 passent dès leur écriture et sont de caractérisation de l'extraction. Leur force est jugée par la mutation (Stryker, gate) et la couverture 100 %.

## Issues Encountered

- `pnpm quality` : `deadcode` en échec uniquement sur les 7 dépendances non encore importées et l'entrée parasite `owners` (attendu jusqu'au plan 02-11) ; `lint-security` advisory sur les constats préexistants. Un constat `detect-object-injection` introduit puis corrigé (`.at()` à la place d'un indexage). Tous les autres checks passent.

## Known Stubs

Aucun. `accounts: []` et `write_policy: { status: 'not_configured' }` sont le contrat D-16 voulu (comptes en phase 3, politique d'écriture en phase 5), pas un stub.

## Threat Flags

Aucun nouveau périmètre. T-02-07 (divulgation par `get_household_context`) mitigée : projection `display_name` seulement, propriétés fast-check et intégration à quatre membres.

## Self-Check: PASSED

- Fichiers créés présents : `context-view.ts`, `context-view.test.ts`, `context-view.properties.test.ts`, `test/household-context.int.test.ts`.
- Commits c6e4668 et fb664ad présents dans l'historique de la branche.
