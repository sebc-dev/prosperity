---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 24
subsystem: infra
tags: [quadlet, podman, cloudflared, lego, systemd, runbook, adr]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: "02-13 allowlist publique et renderCloudflaredIngress ; 02-23 rechargement du certificat d'admin par SIGHUP"
provides:
  - "Ingress cloudflared généré depuis l'allowlist publique, égal au rendu de renderCloudflaredIngress (test d'égalité)"
  - "Unités Quadlet : réseau, volume, pod app + cloudflared, Postgres 18 hors pod, migration, renouvellement lego"
  - "Timer systemd quotidien pour le certificat d'admin (DNS-01 Cloudflare, SIGHUP à l'app)"
  - "Runbook de mise en ligne docs/runbooks/deploiement.md et ADR 0001 (TLS terminé chez Cloudflare)"
affects: [02-25, 02-26, 02-27]

actuals:
  tokens: 85000
  tasks: 2
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Unités Quadlet versionnées, images distantes épinglées par digest, secrets par Secret= (Podman secrets), aucun hostname réel dans le dépôt"
    - "Ingress cloudflared généré, jamais écrit à la main : un test compare le fichier à la sortie du générateur"

key-files:
  created:
    - deploy/cloudflared/config.yml
    - deploy/quadlet/prosperity.network
    - deploy/quadlet/prosperity-pgdata.volume
    - deploy/quadlet/prosperity.pod
    - deploy/quadlet/prosperity-postgres.container
    - deploy/quadlet/prosperity-migrate.container
    - deploy/quadlet/prosperity-app.container
    - deploy/quadlet/prosperity-cloudflared.container
    - deploy/quadlet/prosperity-admin-cert.container
    - deploy/systemd/prosperity-admin-cert.timer
    - src/web/cloudflared-config.test.ts
    - docs/runbooks/deploiement.md
    - docs/adr/0001-tunnel-cloudflare-tls-termine-chez-cloudflare.md
    - .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-24-deploy.patch
  modified: []

key-decisions:
  - "Entrypoint=node + Exec=src/cli/migrate.ts pour l'unité de migration"
  - "Secret d'amorçage fourni par un drop-in hors dépôt prosperity-app.container.d/bootstrap.conf, supprimé avec le secret"
  - "Pas de copie du certificat : les certificats lego sont montés en lecture seule (UserNS keep-id) et ExecStartPost envoie SIGHUP"
  - "Podman >= 5.0 requis ; PROSPERITY_PUBLIC_LISTEN inutile dans la conception en pod ; port d'admin 8443 publié sur l'IP tailnet via prosperity.pod.d/publish.conf hors dépôt"

requirements-completed: [OPS-01, OPS-03]

duration: n/a (reprise après point de contrôle humain)
completed: 2026-11-27
status: complete
plan_head_before: 3415ea20c00a5692c40811fa04a17eb2f1edadec
plan_head_after: 87a26a66e923ebb509b9b42b051ed095f6a21acc
---

# Phase 2 Plan 24 : Unités de déploiement, ingress et runbook — Summary

**Ingress cloudflared généré depuis l'allowlist publique et vérifié par test d'égalité, huit unités Quadlet et un timer lego validés en copie jetable, runbook de mise en ligne et ADR 0001 (TLS terminé chez Cloudflare), le tout sous la gate complète au vert.**

## Performance

- **Tâches :** 2 (Tâche 1 tracer automatisée ; Tâche 2 human-action, application du patch `deploy/**` par l'humain car le chemin est protégé par le verrou de la phase 1)
- **Fichiers créés :** 11 sous `deploy/**` et `src/web/` (commit humain) + runbook, ADR et patch (commit agent)

## Accomplissements

- `deploy/cloudflared/config.yml` est exactement la sortie de `renderCloudflaredIngress(PUBLIC_ROUTES, …)` ; sans hostname réel ni identifiant de tunnel.
- Unités Quadlet : réseau et volume dédiés, Postgres hors pod sans `PublishPort`, pod `app` + `cloudflared` partageant `127.0.0.1`, app en lecture seule avec `NoNewPrivileges` et `DropCapability=all`, secrets par `Secret=`.
- Certificat d'admin renouvelé par `lego` (DNS-01 Cloudflare) sous timer quotidien, avec `SIGHUP` à l'app (rechargement du plan 02-23).
- Runbook couvrant chaque geste humain du plan 02-25 ; ADR 0001 consignant le risque accepté de D-01.

## Preuves (premier agent, copie jetable)

1. Générateur Quadlet de Podman 6.2.0 (image à digest `e0da0a3a…`) en `-dryrun` : 8 services générés sans erreur.
2. `systemd-analyze verify` sur les unités générées et le timer : propre.
3. `cloudflared` 2026.11.2 `tunnel ingress validate` : OK, avec mapping des routes publiques vers les chemins attendus.
4. `gitleaks` : propre ; aucune IP tailnet versionnée.
5. Test d'égalité `src/web/cloudflared-config.test.ts` : 9 tests.
6. Gate complète : pass.
7. Exécution fonctionnelle locale de la pile.
8. Digests relus le 2026-11-27 : postgres `64c8b0d3…9328`, cloudflared `55c7e3e8…3af6`, lego v5.6.0 `6f1583fc…350c`.

## Vérification post-point de contrôle (cette reprise)

Base vérifiée : HEAD = `87a26a6`, contient `41ce7c9` et le commit humain `87a26a6`, arbre propre.

- `pnpm install --frozen-lockfile` : à jour.
- `vitest run --project unit src/web/cloudflared-config.test.ts` : 9/9 passent.
- `pnpm quality` : verdict `pass`, profil `full` dans `reports/gate.json`, avec `deploy/**` suivi. Seul `lint-security` échoue (219 problèmes), mais il est de sévérité `advisory` ; `approvals`, `deps` et `integrity` sont `skipped (ci-only)`. `duplication` signale 10 clones sans bloquer. Aucun fichier non suivi laissé.

## Commits

1. **Tâche 1 : ingress, unités validées en copie jetable, runbook et ADR** — `41ce7c9` (feat), patch `patches/02-24-deploy.patch` (SHA-256 `330b793c…5b37`)
2. **Tâche 2 : application humaine du patch** — `87a26a6` (chore, auteur humain sebc-dev, 11 nouveaux fichiers, sans hostname réel, sans `PublishPort` versionné, sans valeur secrète, images distantes épinglées par digest)

`commits: 3` est mesuré (`git rev-list --count 3415ea2..HEAD`) : il inclut le commit de fusion de l'orchestrateur `6d37528` entre les deux commits propres au plan.

## Deviations from Plan

### Auto-fixed / adaptations

**1. [Rule 3 - Blocking] Migration : Entrypoint=node + Exec=src/cli/migrate.ts**
- L'unité de migration surcharge l'entrypoint de l'image pour lancer le script de migration TypeScript sous `node`.

**2. [Rule 2 - Sécurité] Secret d'amorçage hors dépôt**
- Fourni par drop-in `prosperity-app.container.d/bootstrap.conf` (hors dépôt), supprimé en même temps que le secret après le bootstrap.

**3. [Rule 1 - Conception] Pas de copie de certificat**
- Les certificats lego sont montés en lecture seule avec `UserNS=keep-id`, et `ExecStartPost` envoie `SIGHUP` à l'app ; pas de duplication de matériel de clé.

**4. [Rule 3 - Blocking] Podman >= 5.0 requis**
- Condition ajoutée au runbook (fonctionnalités Quadlet utilisées).

**5. [Rule 1 - Conception] `PROSPERITY_PUBLIC_LISTEN` inutile**
- Dans la conception en pod, l'app écoute sur `127.0.0.1` partagé avec cloudflared. Le port d'admin 8443 est publié sur l'IP tailnet par `prosperity.pod.d/publish.conf`, hors dépôt (aucune IP versionnée).

**6. Dérive de digest Postgres (suivi, non corrigé ici)**
- Digest relu le 2026-11-27 : `64c8b0d3…9328`. Diffère de `test/global-setup.ts` (`eb63372c…`) et de la recherche (`c6993038…`). À aligner dans une PR dédiée (hors périmètre, chemin de test protégé).

**7. Étape de retrait de `@modelcontextprotocol/core` non nécessaire**
- `knip` ne la signale plus.

**Impact :** aucune extension de périmètre ; aucune dépendance ajoutée ; aucun chemin protégé édité par l'agent (le patch `deploy/**` a été appliqué par l'humain).

## Points `[ASSUMED]` laissés pour 02-25

- Noms de fichiers de certificats de lego v5 avec `LEGO_CERT_NAME=admin`.
- Publication rootless du port 8443 sur l'IP tailnet.
- Drop-ins `*.pod.d/` pris en charge par le Podman de `kfzserver`.
- uid 65532 de cloudflared dans un pod en `keep-id`.

## Noms de secrets Podman et fichiers d'environnement hors dépôt

Secrets Podman (créés par l'humain en 02-25) : `prosperity-pg-superuser`, `prosperity-database-url`, `prosperity-migrator-database-url`, `prosperity-signing-jwks`, `prosperity-cookie-keys`, `prosperity-bootstrap-secret` (éphémère), `prosperity-cloudflare-dns-token`, `prosperity-tunnel-credentials` (monté en fichier, uid/gid 65532, mode 0400).

Fichiers d'environnement hors dépôt : `%h/.config/prosperity/env`, `%h/.config/prosperity/lego.env`, `%h/.config/prosperity/tunnel.env` (l'unité `prosperity-sonar` voisine utilise `%h/.config/prosperity-sonar/env`, hors périmètre).

## Known Stubs

None.

## Threat Flags

None. Nouvelle surface de déploiement (ingress cloudflared, publication 8443, DNS-01) déjà couverte par le modèle de menaces du plan et l'ADR 0001.

## User Setup Required

Gestes humains décrits dans `docs/runbooks/deploiement.md`, exécutés au plan 02-25 (audit de `kfzserver`, tunnel, DNS, réglages Cloudflare, secrets, unités, migrations, bootstrap, retrait du secret, sonde).

## Self-Check: PASSED

- Fichiers présents : `deploy/**` (11), `docs/runbooks/deploiement.md`, `docs/adr/0001-tunnel-cloudflare-tls-termine-chez-cloudflare.md`, `patches/02-24-deploy.patch`.
- Commits `41ce7c9` et `87a26a6` ancêtres de HEAD.
- Gate `pass` / `full`.
