---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 07
subsystem: testing
tags: [mcp, contract-test, snapshot, protected-paths, ui-09, conn-04]

requires:
  - phase: 02-04
    provides: "app publique de test, jeton d'accès de test, outil get_household_context"
provides:
  - "Snapshot canonique de tools/list (drapeau du spike désactivé), comparé octet pour octet"
  - "Classement additif / cassant d'un changement de contrat (contractChanges)"
  - "Garde-fous d'identité (CONN-04), d'annotations et de sortie validée par l'outputSchema annoncé"
  - "test/contract/** protégé (protected-paths, CODEOWNERS, deny Edit)"
affects: [02-08, phase-05]

tech-stack:
  added: []
  patterns:
    - "Snapshot lu depuis un fichier committé, jamais toMatchSnapshot : pas de régénération par -u"
    - "Écart de contrat : sortie réelle écrite dans reports/contract/tools-list.actual.json puis échec avec le classement des changements"

key-files:
  created:
    - test/contract/canonical-json.ts
    - test/contract/contract-diff.ts
    - test/contract/contract-guards.ts
    - test/contract/contract-diff.int.test.ts
    - test/contract/contract-guards.int.test.ts
    - test/contract/tools-list.int.test.ts
    - test/contract/tools-list.snapshot.json
    - .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-07-protect-contract.patch
  modified:
    - quality/protected-paths.json
    - .github/CODEOWNERS
    - .claude/settings.json

key-decisions:
  - "test/contract/** est classé chemin protégé, mais seulement après le premier snapshot, pour que l'agent ait pu écrire le test"
  - "Aucun toMatchSnapshot / toMatchFileSnapshot : le snapshot ne se met à jour que par une édition humaine"

patterns-established:
  - "Contrat MCP additif seulement : tout changement cassant est signalé par contractChanges et exige une relecture humaine du snapshot"

requirements-completed: [UI-09, CONN-04]

duration: n/a (checkpoint humain inclus)
completed: 2026-11-27
status: complete
commits: 3
plan_head_before: 3a887b4fd6595f31247fd11ad6b1a61d151c35e3
plan_head_after: 238027ca39e8af920dbacddf002d08a9e6fa3221
actuals:
  tasks: 2
  commits: 3
---

# Phase 2 Plan 07: Contrat MCP figé et protégé Summary

**Snapshot canonique de `tools/list` comparé octet pour octet, garde-fous d'identité/annotations/sortie, puis `test/contract/**` placé sous protection par un commit humain.**

## Accomplissements

- Le contrat de la phase (un seul outil, `get_household_context`) est figé dans `test/contract/tools-list.snapshot.json`, JSON canonique (clés triées récursivement, outils triés par nom, deux espaces, saut de ligne final).
- `tools-list.int.test.ts` échoue au moindre octet d'écart, écrit la sortie réelle dans `reports/contract/tools-list.actual.json` et liste les changements cassants via `contractChanges` (outil retiré, propriété de sortie retirée, entrée requise ajoutée, type changé, valeur d'énumération retirée).
- Sondes UI-09 : liste vide, outil sans `outputSchema`, noms dupliqués ou ne différant que par la casse, ordre déterministe.
- CONN-04 : parcours récursif de chaque `inputSchema` qui refuse `member|user|owner|principal|household` (avec ou sans `_id`/`Id`, insensible à la casse).
- Chaque outil porte les quatre annotations booléennes ; le `structuredContent` de chaque outil de lecture est validé par l'`outputSchema` annoncé.
- `test/contract/**` est désormais un chemin protégé (`quality/protected-paths.json`, ligne `@sebc-dev` dans CODEOWNERS, règle deny `Edit(/test/contract/**)`).

## Commits

| Tâche | Commit | Auteur | Contenu |
|-------|--------|--------|---------|
| 1 (tracer) | `7817cdb` | sebc-dev | Snapshot, helpers, tests, garde-fous |
| 2 (préparation) | `3b12110` | sebc-dev | Patch `patches/02-07-protect-contract.patch` |
| 2 (human-action) | `238027c` | humain (sebc-dev) | `quality/protected-paths.json`, `.github/CODEOWNERS`, `.claude/settings.json` |

Le patch (SHA-256 `9eaaa181d9941235e2f3e22b7438c0262c0ec4850479ac5dcaec9933026d9656`) a été vérifié par l'orchestrateur avant application, puis appliqué et committé par l'humain. Le commit `238027c` touchant `quality/protected-paths.json` est bien un commit humain.

## Relecture humaine (Tâche 2)

Verdict : snapshot relu par l'humain, aucune modification demandée.

## Vérifications post-checkpoint

- Motif `test/contract/**` présent dans les trois fichiers protégés (greps de la vérification du plan : OK).
- `vitest run --project unit quality/lock.test.ts quality/protected-paths.test.ts` : 2 fichiers, 31 tests verts.
- `vitest run --project integration test/contract` : 3 fichiers, 29 tests verts, sur HEAD `238027c`.
- Fait rapporté par l'orchestrateur : après le merge des vagues 4 à 12 (02-06 a modifié le contrat D-16, 02-08 a ajouté des outils du spike derrière un drapeau, les plans suivants n'ont ajouté aucun outil), `vitest run --project integration test/contract` est resté vert (29 tests ; 37 avec `test/spike`) : le snapshot reste valide sur le HEAD courant.
- `grep -rn "toMatchSnapshot\|toMatchFileSnapshot" test/contract` : aucun résultat (contrôlé lors de la Tâche 1) ; le snapshot ne contient aucun outil `spike_`.
- Critère de la Tâche 1 (modifier localement la description de `get_household_context` fait échouer le test et produit `reports/contract/tools-list.actual.json`) : constaté par le premier agent, modification annulée.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Helpers découpés en `contract-guards.ts`, `contract-diff.int.test.ts` et `contract-guards.int.test.ts`**
- **Found during:** Tâche 1
- **Issue :** regrouper garde-fous et cas de test dans `tools-list.int.test.ts` dépassait les limites de taille ESLint de la gate (`max-lines`, `max-lines-per-function`).
- **Fix :** garde-fous extraits dans `contract-guards.ts` ; cas de `contractChanges` dans `contract-diff.int.test.ts` et cas des garde-fous dans `contract-guards.int.test.ts` (suffixe `.int` pour être ramassés par le projet `integration`).
- **Files modified :** `test/contract/contract-guards.ts`, `test/contract/contract-diff.int.test.ts`, `test/contract/contract-guards.int.test.ts`
- **Commit :** `7817cdb`

**2. [Rule 1 - Bug] `canonicalJson` imite la mise en page de Biome**
- **Found during:** Tâche 1
- **Issue :** le formateur Biome (bloquant en CI) reformate le JSON du snapshot ; une sérialisation à deux espaces pure aurait divergé du fichier committé après formatage.
- **Fix :** `canonicalJson` reproduit la mise en page de Biome (par exemple les tableaux courts sur une ligne), pour que le fichier committé soit à la fois canonique et stable sous le formateur.
- **Files modified :** `test/contract/canonical-json.ts`
- **Commit :** `7817cdb`

**3. [Rule 2 - Missing critical] `structuredContent` validé par `z.fromJSONSchema` de l'`outputSchema` annoncé**
- **Found during:** Tâche 1
- **Issue :** le plan prévoyait la validation par « le schéma zod de l'outil » ; valider contre le schéma réellement annoncé dans `tools/list` prouve ce que voit le client, pas seulement la définition interne.
- **Fix :** validation via `z.fromJSONSchema` appliqué à l'`outputSchema` annoncé.
- **Files modified :** `test/contract/contract-guards.ts`, `test/contract/tools-list.int.test.ts`
- **Commit :** `7817cdb`

Hors ces trois points, le plan est exécuté tel qu'écrit.

## Points à garder en tête (phase 5)

Le zod en mode sortie émet `additionalProperties: false` à chaque niveau de l'`outputSchema` annoncé, alors que le contrat D-16 est additif (ajout de propriétés optionnelles autorisé). Un client qui valide strictement la sortie contre l'`outputSchema` d'une version plus ancienne rejetterait une propriété ajoutée. À traiter en phase 5 quand le contrat s'étoffera ; sans effet aujourd'hui.

## Auth gates

Aucune. Le checkpoint `human-action` de la Tâche 2 (commit de fichiers protégés) est le flux normal du verrou de la phase 1, pas une authentification.

## Known Stubs

Aucun.

## Threat Flags

Aucune nouvelle surface : tests et fichiers de configuration de protection uniquement. Menaces T-02-09 (altération du snapshot) et T-02-10 (argument d'identité) mitigées comme prévu ; T-02-SC sans objet (aucune installation).

## Self-Check: PASSED

- Fichiers : `test/contract/{canonical-json.ts, contract-diff.ts, contract-guards.ts, contract-diff.int.test.ts, contract-guards.int.test.ts, tools-list.int.test.ts, tools-list.snapshot.json}` et le patch : présents.
- Commits `7817cdb`, `3b12110`, `238027c` : ancêtres de HEAD.
- Aucune édition de `quality/**`, STATE.md ou ROADMAP.md par cet agent.
