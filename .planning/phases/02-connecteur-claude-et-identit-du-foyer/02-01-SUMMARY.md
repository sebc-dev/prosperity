---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 01
subsystem: infra
tags: [pnpm, supply-chain, knip, oidc-provider, mcp-sdk, protected-paths]

requires:
  - phase: 01-verrou-de-qualite
    provides: gate protégée (chemins protégés, garde Bash, minimumReleaseAge), commande de commit humain
provides:
  - "Patch de gate 02-01-gate.patch (entrées knip, scripts start/migrate/diagnose/build:ui, ui/dist/ ignoré), appliqué par l'humain"
  - "Vingt dépendances de la phase 2 installées en versions exactes par un commit humain (4fbd186)"
  - "Mode d'emploi d'installation 02-01-install.md avec empreinte SHA-256 du patch"
affects: [02-02, 02-03, 02-04, 02-08, 02-11, 02-23, 02-24]

actuals:
  tokens: 35000
  tasks: 3
  commits: 3

tech-stack:
  added:
    - oidc-provider 9.15.0
    - jose 6.2.18
    - "@simplewebauthn/server 14.1.0"
    - "@simplewebauthn/browser 14.0.0"
    - "@modelcontextprotocol/server 2.4.0"
    - "@modelcontextprotocol/express 2.0.2"
    - "@modelcontextprotocol/node 2.1.2"
    - "@modelcontextprotocol/core 2.4.0"
    - "@modelcontextprotocol/ext-apps 2.0.4"
    - express 5.3.0
    - zod 4.6.7
    - helmet 8.3.0
    - express-rate-limit 8.7.5
    - "@t3-oss/env-core 0.13.11"
    - pino 10.4.0
    - "@types/oidc-provider 9.13.1"
    - "@types/express 5.0.6"
    - "@modelcontextprotocol/client 2.4.0"
    - vite 8.3.8
    - vite-plugin-singlefile 2.3.4
  patterns:
    - "L'agent prépare un patch + un mode d'emploi, l'humain applique et committe sur les chemins protégés ; l'agent ne fait ensuite que pnpm install --frozen-lockfile et des contrôles en lecture"

key-files:
  created:
    - .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-01-gate.patch
    - .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-01-install.md
  modified:
    - package.json
    - pnpm-lock.yaml
    - knip.json
    - .gitignore

key-decisions:
  - "oidc-provider épinglé en 9.15.0 (repli) : la 9.15.1 n'est éligible qu'à partir du 2026-11-27T12:00Z (minimumReleaseAge strict)"
  - "jose 6.2.18 et express-rate-limit 8.7.5 acceptés sans repli (déjà éligibles à la date d'installation)"
  - "kysely-codegen, csrf-csrf et msw non installés (hors périmètre de la phase)"
  - "pnpm reste en 12.18.0 (packageManager) : écart consigné avec le 12.21.0 de .claude/CLAUDE.md § 3.1 et § 10 ; relèvement = suivi daté de la phase 1, après le 2026-12-10"

patterns-established:
  - "Patch de gate : diff unifié prouvé applicable dans un clone jetable, empreinte SHA-256 consignée dans le mode d'emploi avant application humaine"

requirements-completed: [CONN-01, CONN-06]

duration: 1 session en deux temps (tâche 1 le 2026-11-26 matin, reprise après deux checkpoints humains)
completed: 2026-11-26
status: complete
plan_head_before: b144accb2b18b69d57bcddbca1de743f1efe4db8
plan_head_after: 4fbd1865273d3dd5d11479ab39f2963feecd12e6
---

# Phase 2 Plan 01 : Patch de gate et dépendances de la phase Summary

**Vingt dépendances de la phase 2 (oidc-provider 9.15.0, jose 6.2.18, SDK MCP 2.x, express 5.3.0, vite 8.3.8, etc.) installées en versions exactes par un commit humain après relecture de légitimité, avec entrées knip, scripts `start/migrate/diagnose/build:ui` et `ui/dist/` ignoré.**

## Performance

- **Tâche 1 (tracer)** : patch rejoué dans une copie jetable, commit `72d0176`.
- **Tâche 2 (checkpoint:human-verify, blocking-human)** : réponse humaine reçue.
- **Tâche 3 (checkpoint:human-action)** : commit humain `4fbd186`, vérifications de l'agent après reprise.
- **Commits mesurés** : `git rev-list --count b144acc..HEAD` = 3 (`72d0176`, fusion orchestrateur `9af8ea3`, `4fbd186`), mesuré avant le commit du présent SUMMARY (non inclus, il ne peut pas se référencer lui-même) ; 2 hors fusions.

## Accomplishments

- Patch de gate (`02-01-gate.patch`) limité à `knip.json`, au bloc `scripts` de `package.json` et à `.gitignore`, prouvé applicable sur un clone propre ; empreinte SHA-256 `ff88d774630b9af9258d4754da5ea2dddf6ddec54ffffc0e16f8a75ba37ec955` consignée dans `02-01-install.md` et recontrôlée par l'humain avant `git apply` (T-02-02).
- Les six paquets signalés SUS ont été relus par l'humain avant installation (T-02-SC), aucun SLOP.
- Dépendances installées en versions exactes par l'humain ; `pnpm install --frozen-lockfile` réussit sur l'arbre committé.

## Réponses humaines aux checkpoints

**Tâche 2 (légitimité des paquets SUS)** : `approved, 9.15.0`. L'humain a relu les six paquets SUS : `npm view` n'a montré aucun script `preinstall`/`install`/`postinstall` pour aucun d'eux ; éditeurs et dépôts conformes — `oidc-provider@9.15.0` et `jose@6.2.18` (panva, github.com/panva/*), `@simplewebauthn/server@14.1.0` (iamkale, MasterKale/SimpleWebAuthn), `@modelcontextprotocol/ext-apps@2.0.4` (mainteneurs modelcontextprotocol.io / anthropic.com, modelcontextprotocol/ext-apps), `express-rate-limit@8.7.5` (nfriedly + gamemaker1, organisation express-rate-limit), `vite@8.3.8` (yyx990803 + vitebot, vitejs/vite). L'humain a retenu `oidc-provider` 9.15.0 (repli ; la 9.15.1 n'est pas éligible avant le 2026-11-27T12:00Z).

**Tâche 3 (application du patch et installation)** : `done`. L'humain a vérifié l'empreinte du patch, exécuté `git apply --check` puis `git apply` (OK), lancé exactement les deux commandes `pnpm add --save-exact` de `02-01-install.md` (aucun repli nécessaire pour `jose` 6.2.18 ni `express-rate-limit` 8.7.5 ; contrôle de la politique supply-chain passé ; un seul avertissement, transitif déprécié `glob@10.5.0` ; aucun script de build non approuvé signalé, `pnpm-workspace.yaml` inchangé), puis committé avec `PROSPERITY_HUMAN_GATE_EDIT=1` : `4fbd186` « chore(02-01): dépendances et patch de gate de la phase 2 » (4 fichiers ; hooks protected-paths, gitleaks, format et escape-hatches verts).

## Versions retenues

| Paquet | Version | Note |
|--------|---------|------|
| `oidc-provider` | 9.15.0 | repli ; cible 9.15.1 éligible dès le 2026-11-27T12:00Z |
| `jose` | 6.2.18 | cible acceptée |
| `express-rate-limit` | 8.7.5 | cible acceptée |
| `@types/oidc-provider` | 9.13.1 | 9.15.0 trop récente |

## Contrôles de l'agent après reprise (lecture seule)

- `mise exec -- pnpm install --frozen-lockfile` : réussi (« Done in 241ms using pnpm v12.18.0 »), aucun paquet ajouté ni changé.
- Les vingt paquets de la liste présents dans `package.json` en versions exactes (aucun `^` ni `~`) ; la commande `node -e` de la tâche 3 sort 0.
- `kysely-codegen`, `csrf-csrf`, `msw` absents de `package.json`.
- Scripts : `start` = `node src/main.ts`, `migrate` = `node src/cli/migrate.ts`, `diagnose` = `node src/cli/diagnose.ts`, `build:ui` = `vite build --config vite.config.mjs`.
- `knip.json` → `entry` contient `src/main.ts` et `src/cli/*.ts`, sans `ignore` ni `ignoreDependencies` ; `.gitignore` contient `ui/dist/`.
- `git log -1 --format=%an -- pnpm-lock.yaml` : `sebc-dev` (l'humain), commit `4fbd186`.
- Empreinte du patch recalculée : `ff88d774…ec955`, identique à `02-01-install.md`.
- `pnpm-workspace.yaml` inchangé depuis `fa41456` (aucun `allowBuilds` ajouté).
- Arbre de travail propre avant ce SUMMARY ; aucun chemin protégé, `STATE.md` ni `ROADMAP.md` modifié par l'agent.

## Écart pnpm 12.18.0 / 12.21.0

La version de pnpm reste celle de `packageManager` (`pnpm@12.18.0`, confirmée à l'exécution). `.claude/CLAUDE.md` § 3.1 et § 10 fixent 12.21.0 ; l'écart est connu et assumé depuis le plan 01-14 (commit `467a4a1`, décision humaine : `@pnpm/exe.netbsd-x64`, livré avec pnpm ≥ 12.19, échoue à la règle d'âge de 30 jours). Le relèvement à ≥ 12.21 est un suivi daté de la phase 1, après le 2026-12-10, hors périmètre de la phase 2 ; le `Containerfile` (plan 02-23) garde 12.18.0.

## Deviations from Plan

None - plan executed as written. Écart de versions (oidc-provider 9.15.0) prévu par la règle de date du plan, pas une déviation.

## Issues Encountered

- Avertissement pnpm sur le transitif déprécié `glob@10.5.0` : hors périmètre (dépendance transitive, aucune action).
- La vérification du plan `pnpm quality --only typecheck,format,arch` n'a pas été rejouée dans cette reprise : la consigne de reprise limitait les gestes de l'agent à `pnpm install --frozen-lockfile` et aux contrôles en lecture ; le commit humain a passé les hooks (format, gitleaks, escape-hatches).

## Known Stubs

None.

## Threat Flags

None. Les menaces T-02-01, T-02-02 et T-02-SC sont couvertes : versions exactes et `minimumReleaseAge` strict, empreinte du patch recontrôlée par l'humain, relecture humaine des six paquets SUS avant installation. Les labels `deps-approved` et `gate-change-approved` restent à poser sur la PR de phase après son dernier push (`docs/quality-gate.md` § 4.1).

## Prochaine étape

Plans suivants de la phase 2 : le check `deadcode` (knip) signale les dépendances pas encore importées, attendu jusqu'au plan 02-11 (import de `@simplewebauthn/browser`).

## Self-Check: PASSED

- `patches/02-01-gate.patch` et `patches/02-01-install.md` présents.
- Commits `72d0176` et `4fbd186` ancêtres de HEAD.
