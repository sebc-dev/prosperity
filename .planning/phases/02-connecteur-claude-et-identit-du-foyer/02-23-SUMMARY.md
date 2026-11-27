---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 23
subsystem: ops
tags: [image, containerfile, migration, healthcheck, tls-reload, sighup, hadolint, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: Config.healthListen, Config.adminTlsCertFile, Config.adminTlsKeyFile (plan 02-02)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: second écouteur HTTPS d'admin dans src/main.ts (plan 02-14)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: migrations 0001 à 0007, migrateToLatest, provisionMigrator (plans 02-03 à 02-22)
provides:
  - "node src/cli/migrate.ts : applique db/migrations sous le rôle prosperity_migrator, liste les migrations appliquées sur la sortie standard, exit 0/1"
  - "createHealthApp : GET /healthz sur un troisième écouteur 127.0.0.1:3001 (200 ou 503), tout le reste 404, absent de PUBLIC_ROUTES"
  - "reloadTlsOnSignal(server, files, signal, logger) : certificat et clé d'admin relus sur SIGHUP, erreur journalisée sans arrêt, retourne un disposer"
  - "Containerfile : image unique à deux étapes, bases épinglées par digest, utilisateur 1000:1000, ENTRYPOINT node src/main.ts"
  - ".dockerignore (dont **/*.test.ts) ; loadMigrateConfig / loadMigrateConfigFromProcess"
affects: [02-24, 02-25]

requirements: [OPS-01]
requirements-completed: [OPS-01]

plan_head_before: 7194ab8a7c8005cfbf50bbf3eaa1df909c7b6a44
plan_head_after: 238027ca39e8af920dbacddf002d08a9e6fa3221
commits: 3

actuals:
  tokens: 7400
  tasks: 2
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Un chemin protégé (Containerfile) s'écrit et se prouve dans une copie jetable, puis voyage en patch daté d'une empreinte SHA-256 relue par l'orchestrateur avant l'application humaine"
    - "Écouteur de santé dédié, lié à 127.0.0.1, hors de la table des routes publiques : la sonde passe par HealthCmd ou exec, jamais par le tunnel"
    - "Commande CLI : composition dédiée dans src/composition (la couche cli n'importe pas src/db), configuration minimale, exit codes 0/1"

key-files:
  created:
    - src/cli/migrate.ts
    - src/composition/migration.ts
    - src/web/health-app.ts
    - src/web/admin/tls.ts
    - .dockerignore
    - test/health.int.test.ts
    - test/migrate-cli.int.test.ts
    - test/admin-tls.int.test.ts
    - .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-23-image.patch
    - Containerfile
  modified:
    - src/config/index.ts
    - src/config/index.test.ts
    - src/main.ts

key-decisions:
  - "Le Containerfile n'est jamais écrit dans l'arbre de travail par l'agent : prouvé dans une copie jetable, livré en patch (SHA-256 dd5d8b954de6536b631c87d81a44a23b3c8970708f753df645fe63d0f446598d), appliqué et committé par l'humain (9d19b04)"
  - "La commande de migration passe par src/composition/migration.ts : la règle dependency-cruiser db-access-restricted interdit src/cli vers src/db"
  - "Santé sur un troisième écouteur interne (127.0.0.1:3001) plutôt qu'une route de l'écoute publique : jamais routée par cloudflared"
  - "pnpm de l'image = 12.18.0 (packageManager), écart avec le 12.21.0 de CLAUDE.md consigné au plan 02-01 et non modifié ici"

duration: 2 sessions d'exécuteur et 1 geste humain
completed: 2026-11-27
status: complete
---

# Phase 2 Plan 23 : Image de l'app, commande de migration, santé interne et rechargement du TLS d'admin Summary

**L'app se construit en une image à deux étapes (Node 26 sans bundler, utilisateur 1000:1000, aucune devDependency), se migre seule par `node src/cli/migrate.ts` sous le rôle de migration, répond sur `/healthz` par un écouteur interne `127.0.0.1:3001` (503 base arrêtée) et recharge le certificat d'admin sur `SIGHUP` ; le `Containerfile` a été appliqué par l'humain (9d19b04) et la gate complète passe avec lui.**

## Ce qui a été construit

Tâche 1 (tracer). `loadMigrateConfig` n'exige que `PROSPERITY_MIGRATOR_DATABASE_URL`. `src/cli/migrate.ts` ouvre Kysely sur le rôle de migration (vérifié par `current_user`), applique `db/migrations` (résolu par `import.meta.dirname`, indépendant du répertoire courant), écrit les noms des migrations appliquées sur la sortie standard et sort en 0 ou 1. `createHealthApp({ db })` ne sert que `GET /healthz` (`SELECT 1` : 200 `{ status: 'ok' }`, échec : 503) ; `src/main.ts` ouvre trois écouteurs (public HTTP, admin HTTPS rechargeable, santé sur `healthListen`) et s'arrête proprement sur `SIGTERM`. `reloadTlsOnSignal` relit certificat et clé sur `SIGHUP` par `setSecureContext` ; une erreur de lecture est journalisée sans arrêter le serveur. Tests d'intégration : `test/health.int.test.ts` (200 puis 503 pool fermé, 404 hors `/healthz`), `test/migrate-cli.int.test.ts` (lancement réel par `execFile` sur une base vide provisionnée : liste 0001 à 0007 au premier lancement, vide au second), `test/admin-tls.int.test.ts` (deux certificats `openssl` auto-signés, empreinte servie changée après rechargement).

Preuves de la tâche 1, relevées par le premier exécuteur dans une copie jetable du dépôt :
- `docker build` réussi, deux étapes ; utilisateur uid 1000 ; aucune devDependency dans l'image finale ; `ui/dist/spike/index.html` présent.
- `node src/cli/migrate.ts` dans l'image contre `postgres:18.7-trixie` : liste 0001 à 0007, puis liste vide au second lancement.
- L'app démarre avec ses trois écouteurs ; `/healthz` interne répond 200 sur `127.0.0.1:3001`, 404 sur l'écoute publique, 503 base arrêtée ; `SIGHUP` journalise le rechargement ; `SIGTERM` sort en code 0.
- hadolint : un seul constat, DL3066 (`USER node` non numérique), corrigé par `USER 1000:1000`, puis aucun constat. Le patch ne touche que `Containerfile` (`grep '^+++ b/'`).
- Empreinte du patch : `dd5d8b954de6536b631c87d81a44a23b3c8970708f753df645fe63d0f446598d` (relue à l'identique à la reprise).

Digests retenus, lus le 2026-11-27 :
- `node:26.13.0-trixie` = `sha256:438603bb…5725`
- `node:26.13.0-trixie-slim` = `sha256:5adad64f…8072`
- `postgres:18.7-trixie` = `sha256:64c8b0d3…9328`, différent à la fois du digest de la recherche (`c69930…`) et de celui que `test/global-setup.ts` épingle encore (`eb633…`) : le tag a bougé deux fois. À traiter au plan 02-24 (voir plus bas).

Tâche 2 (human-action). L'orchestrateur a relu le patch et son empreinte ; l'humain l'a appliqué et committé sous `9d19b04` « chore(02-23): image de l'app » (auteur `sebc-dev`, +33 lignes `Containerfile`). Aucun changement demandé.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | fed1936 | feat : commande de migration, santé interne, rechargement du TLS d'admin, `.dockerignore`, tests d'intégration |
| 1 (suite) | 993c65b | chore : patch du `Containerfile` prouvé en copie jetable, `**/*.test.ts` ajouté au `.dockerignore` |
| 2 (humain) | 9d19b04 | chore : image de l'app (`Containerfile`), commit humain |

Mesure : `git rev-list --count 7194ab8..HEAD` rend 5 dans ce worktree, car l'historique contient en plus le commit de fusion `ba4458b` et `238027c` (plan 02-07, parallèle) ; les commits propres à ce plan sont les trois ci-dessus.

## Vérification

`mise exec -- pnpm quality` sur la base `238027c` (qui contient fed1936, 993c65b et 9d19b04) : `verdict : pass`, `profile : full` (`reports/gate.json`). Le check `container` (hadolint, 2.15.1, bloquant) passe en jugeant le vrai `Containerfile` suivi ; `unit`, `integration`, `mutation`, `coverage`, `duplication`, `deadcode`, `arch`, `lint`, `typecheck`, `sast`, `cve`, `secrets`, `selftest` passent ; `approvals`, `deps`, `integrity` sont `ci-only`. `lint-security` reste advisory (218 constats, aucun nouveau seuil). Aucun fichier de `quality/**` touché, aucune dépendance ajoutée, `test/contract/**` non touché.

Incident d'environnement (sans lien avec le code) : deux premières exécutions ont échoué (`unit`, `duplication`) en `ENOSPC` parce que `/tmp` (tmpfs) avait épuisé ses inodes (1 048 162 sur 1 048 576, résidus `eval-*` et `node-compile-cache` étrangers au plan). La gate a été relancée avec `TMPDIR` sur le disque principal ; aucun fichier de `/tmp` n'a été supprimé. À purger côté poste avant la prochaine gate.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] `src/composition/migration.ts` ajouté**
- **Trouvé pendant :** tâche 1.
- **Problème :** la règle dependency-cruiser `db-access-restricted` interdit à `src/cli` d'importer `src/db`, donc `src/cli/migrate.ts` ne pouvait pas appeler `migrateToLatest` ni ouvrir Kysely.
- **Correction :** composition dédiée dans `src/composition/migration.ts` (comme la commande de secours du plan 02-22) ; le CLI n'importe que cette composition.
- **Commit :** fed1936.

### Choix

**2. [Choix] Signature de `reloadTlsOnSignal`** : `(server, files, signal, logger)` et retourne un disposer qui retire l'écouteur de signal (nécessaire aux tests et à l'arrêt propre), au lieu de `(server, files, signal)` du plan.

**3. [Choix] Répertoire des migrations** : `import.meta.dirname` plutôt qu'un chemin relatif au répertoire courant, pour que la commande marche quel que soit `WORKDIR`.

**4. [Choix] `.dockerignore` renforcé** : `**/*.test.ts` ajouté (993c65b) pour que les tests ne partent pas dans le contexte de build ; `src/composition/migration.ts` et `src/main.ts` sont hors liste du plan.

**Total des déviations :** 4 (1 automatique, 3 choix). Aucun changement de périmètre ; le plan avait signalé le dépassement de taille (`scope_sanity`).

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau flag : `/healthz` n'est lié qu'à `127.0.0.1`, hors `PUBLIC_ROUTES` et hors de l'ingress `cloudflared` (T-02-48 : bases épinglées par digest, utilisateur non-root numérique).

## Notes pour le plan 02-24

- Le conteneur doit recevoir `PROSPERITY_PUBLIC_LISTEN=0.0.0.0:3000` pour que `PublishPort=127.0.0.1:3000:3000` joigne l'écoute publique (le défaut `127.0.0.1` n'est pas joignable depuis l'hôte).
- La santé reste interne (`127.0.0.1:3001`, non publié) : la sonde passe par `HealthCmd` ou `podman exec` (`node -e "fetch('http://127.0.0.1:3001/healthz')…"`), pas par un `PublishPort`.
- Migration : `node src/cli/migrate.ts` avec `PROSPERITY_MIGRATOR_DATABASE_URL`, sous le rôle `prosperity_migrator`, qui doit avoir `LOGIN` et un mot de passe posé hors git (le mot de passe et le `LOGIN` ne sont pas dans les migrations).
- Le certificat et la clé d'admin sont lus depuis des fichiers (`adminTlsCertFile`, `adminTlsKeyFile`) et rechargés sur `SIGHUP` : le renouvellement ACME doit envoyer `SIGHUP` au processus (`systemctl --user kill -s HUP` ou `podman kill --signal HUP`).
- Digests : `postgres:18.7-trixie` vaut `sha256:64c8b0d3…9328` le 2026-11-27, ni celui de la recherche ni celui de `test/global-setup.ts` ; à épingler dans l'unité Quadlet et à aligner (ou justifier) dans `test/global-setup.ts` par une pull request de mise à jour dédiée.
- Commandes disponibles dans la même image : `node src/main.ts` (entrypoint), `node src/cli/migrate.ts`, `node src/cli/diagnose.ts`, `node src/cli/issue-reattachment-link.ts --member <email>`.

## Self-Check: PASSED

- Fichiers : `Containerfile`, `.dockerignore`, `src/cli/migrate.ts`, `src/composition/migration.ts`, `src/web/health-app.ts`, `src/web/admin/tls.ts`, les trois tests d'intégration et le patch existent ; `git status` propre avant ce résumé ; `patches/02-23-image.patch` a l'empreinte annoncée.
- Commits : fed1936, 993c65b et 9d19b04 sont des ancêtres de HEAD.
- Gate : `verdict pass`, `profile full`, check `container` passé sur le `Containerfile` suivi.
