---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 25
subsystem: infra
tags: [deploiement, podman, quadlet, cloudflare-tunnel, uptimerobot, diagnostic, runbook]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: "02-15 diagnostic de conformité ; 02-23 image ; 02-24 unités Quadlet, ingress et runbook"
provides:
  - "Instance Prosperity en ligne sur kfzserver (Podman 5.7.0 rootless, Quadlet, PostgreSQL 18.7, app, cloudflared), premier admin créé par passkey, secret de bootstrap retiré"
  - "Diagnostic de conformité contre l'URL publique réelle : C01 à C11 pass, C12 skip"
  - "Sonde UptimeRobot (mot-clé sur la PRM, 5 min, alerte email)"
  - "Runbook docs/runbooks/deploiement.md corrigé des 10 écarts constatés"
  - "Patch humain patches/02-25-healthcmd.patch (correctif durable du HealthCmd), prouvé en copie jetable"
affects: [02-26, 02-27]

actuals:
  tokens: 30000
  tasks: 3
  commits: 2

tech-stack:
  added: []
  patterns:
    - "Contournement d'un défaut de générateur Quadlet par extension d'unité hors dépôt (health.conf), correctif durable porté par un patch humain sur deploy/**"

key-files:
  created:
    - .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-25-healthcmd.patch
  modified:
    - docs/runbooks/deploiement.md

key-decisions:
  - "Bot Fight Mode désactivé sur la zone (bfm-off), plages d'egress 160.79.104.0/21 et 153.61.208.0/20 confirmées ; le seul autre site public de la zone est en nuage gris, donc non concerné"
  - "Stockage : stockage rootless de l'utilisateur de service sur le SSD système (pas /mnt/data)"
  - "HealthCmd : forme tableau JSON sans shell, contournement hors dépôt sur l'hôte, patch durable à appliquer par l'humain"

requirements-completed: [OPS-01, OPS-03, CONN-01, CONN-02]

duration: n/a (plan en trois temps avec points de contrôle humains)
completed: 2026-11-28
status: complete
plan_head_before: f97bef6016ea1d2759e554acb212f2da74ccf642
plan_head_after: 8061cb8ed7323c0f588b707ce7b8fc04797d0ab2
---

# Phase 2 Plan 25 : Mise en ligne sur kfzserver et diagnostic réel — Summary

**Instance en ligne derrière Cloudflare Tunnel sur l'hôte public (publish=no : aucun hostname, domaine, IP ni identifiant de tunnel dans le dépôt), premier admin créé par passkey sur le tailnet, et diagnostic de conformité contre l'URL publique réelle : C01 à C11 `pass`, C12 `skip`.**

## Performance

- **Tâches :** 3 (tâche 1 décision humaine, tâche 2 déploiement humain avec l'orchestrateur par SSH, tâche 3 diagnostic par l'agent)
- **Commits de cette reprise :** `8061cb8` (runbook et patch) puis le commit de ce SUMMARY. `commits: 2` est mesuré depuis `plan_head_before` (HEAD au démarrage de la reprise, qui contient déjà le commit de pause `f97bef6`) en incluant le SUMMARY ; le déploiement lui-même n'a produit aucun commit (état serveur).

## Accomplissements

### Tâche 1 : Bot Fight Mode (décision)

Réponse humaine : `bfm-off ranges=ok`. Bot Fight Mode est désactivé sur la zone ; les plages d'egress d'Anthropic `160.79.104.0/21` et `153.61.208.0/20` de D-02 amendé sont confirmées. Le seul autre site public de la zone (Seafile) est en nuage gris (DNS seul) : aucun effet.

### Tâche 2 : déploiement, bootstrap, sonde (faits constatés le 2026-11-28)

- **Audit :** Podman 5.7.0 (paquet Ubuntu 26.04), rootless, `netavark`, `Linger=yes`, générateur Quadlet présent ; règle `ufw` autorisant 8443/tcp seulement sur `tailscale0`. Stockage rootless de l'utilisateur de service sur le SSD système (option 1 de l'humain).
- **Image :** `localhost/prosperity:<sha>` et `:current` construites sur l'hôte depuis le commit `be710c9` (297 Mo). Unités et timer installés ; extension `prosperity.pod.d/publish.conf` publiant 8443 sur l'IP tailnet seule.
- **Secrets :** pg-superuser, cookie-keys, signing-jwks (EC P-256 générée avec le `node` de l'image), migrator-database-url, database-url, cloudflare-dns-token (posé par l'humain), tunnel-credentials ; valeurs jamais affichées. PostgreSQL 18.7 sain, aucun port publié, migration 0001 à 0007 réussie.
- **Certificat d'admin :** émis par `lego` v5.6.0 (`certificates/admin.crt` et `admin.key`, 0600) : l'hypothèse `[ASSUMED]` sur les noms de fichiers est levée. Timer quotidien activé.
- **Tunnel :** `cloudflared tunnel login` (conteneur rootless, keep-id 65532) : deux liens ont expiré avant autorisation, le troisième a abouti. `tunnel create prosperity`, `tunnel route dns` : CNAME explicite qui passe devant le CNAME générique proxifié de la zone. 8 connexions de tunnel enregistrées.
- **Démarrage :** app et `cloudflared` démarrés ; `/healthz` interne 200. Depuis le poste de développement : PRM 200 ; `POST /mcp` sans jeton 401 avec `WWW-Authenticate: Bearer … scope="household:read household:write", resource_metadata=…` ; `/healthz` public 404 ; `http://…/mcp` redirigé en 301 vers `https` du même hôte.
- **Bootstrap (humain, depuis un appareil du tailnet) :** la base compte 1 foyer, 1 admin actif, 1 passkey, 1 session d'admin : la connexion d'admin par passkey fonctionne sur l'origine d'administration (le RP ID parent est donc accepté, A14 levée côté enrôlement). Gestionnaire de passkeys : non précisé. Secret de bootstrap et extension supprimés ensuite ; `/bootstrap` répond 404 ; la racine de l'admin répond 303.
- **Admin injoignable hors tailnet :** le port 8443 n'est lié qu'à l'IP tailnet ; depuis le LAN, `https://<IP LAN>:8443/` expire ; l'enregistrement A d'admin vise une IP tailnet non routable depuis Internet (T-02-54).
- **Sonde :** moniteur UptimeRobot de type mot-clé sur la PRM publique, mot-clé `authorization_servers`, 5 min, alerte email : créé, `Up` (humain). L'alerte réelle est prouvée au plan 02-26.
- **Réglages Cloudflare (humain) :** Bot Fight Mode off, Rocket Loader off (Auto Minify n'existe plus), « Toujours utiliser HTTPS » on, Claude autorisé dans les politiques des robots IA, enregistrement d'admin en DNS seul. Confirmé ensuite par l'humain : Email Address Obfuscation **Off** ; Browser Integrity Check **On**, laissé tel quel.

### Tâche 3 : diagnostic de conformité contre l'instance réelle

`mise exec -- pnpm diagnose -- <origine> --json` lancé depuis le poste de développement, origine lue dans `reports/deploy/public-origin.txt` (git-ignoré, recopié depuis l'arbre principal), sans jeton. Sortie dans `reports/deploy/diagnostic.json` (git-ignoré). Code de sortie 0.

| Id | Contrôle | Statut | Durée |
|---|---|---|---|
| C01 | DNS : A record IPv4 globalement routable | pass | 11 ms |
| C02 | POST /mcp sans jeton : 401 et défi Bearer | pass | 156 ms |
| C03 | PRM : ressource et serveur d'autorisation | pass | 89 ms |
| C04 | Métadonnées du serveur d'autorisation | pass | 94 ms |
| C05 | Latence des endpoints (< 10 s) | pass | 183 ms |
| C06 | DCR fermé : /reg et /register en 404 | pass | 44 ms |
| C07 | Clients étrangers refusés en 400 | pass | 135 ms |
| C08 | Client valide : page d'interaction du même hôte | pass | 92 ms |
| C09 | Routes fermées : 404 | pass | 206 ms |
| C10 | HTTP en clair refusé ou redirigé vers https | pass | 56 ms |
| C11 | TLS : chaîne valide, expiration > 14 jours | pass | 26 ms |
| C12 | Appel d'outil authentifié (optionnel) | skip | 0 ms |

Douze verdicts, aucun `fail`, aucun `warn`. Les contrôles 9 (routes fermées) et 10 (`http://`) sont `pass` par l'URL publique. Contrôle de fuite : le hostname et le domaine lus dans l'origine donnent 0 fichier sur `git grep -lF` (tout le dépôt, `publish=no`).

## Écarts au runbook (reportés dans `docs/runbooks/deploiement.md`, commit `8061cb8`)

1. `reports/deploy/public-origin.txt` (git-ignoré) peut manquer dans un arbre neuf : le recréer avec l'origine tranchée au plan 02-02 (§ 0).
2. Ne pas envoyer un script par `ssh <hôte> 'bash -s' < script` : `podman healthcheck run` et `podman exec` consomment l'entrée standard et tronquent le script ; exécuter un fichier et ajouter `</dev/null` (§ 0).
3. `lego` DNS-01 : la vérification de propagation via le résolveur du conteneur rootless (`pasta`) rend NXDOMAIN ; ajouter `LEGO_DNS_RESOLVERS=1.1.1.1:53,1.0.0.1:53` à `lego.env` (§ 4).
4. `~/.config/prosperity/cloudflared` doit rester traversable (0755) pour l'uid 65532 ; `config.yml` est public (§ 4).
5. Zone à CNAME générique proxifié : un nom mal saisi retombe en silence sur le générique ; vérifier par DoH ; l'enregistrement d'admin est `admin.<hôte public>`, pas `admin.<domaine>` (§ 2 et § 3).
6. « Toujours utiliser HTTPS » doit être activé, sinon C10 échoue (§ 2).
7. Podman ≥ 5.0 (le texte du plan 02-25 dit encore 4.4 ; le runbook disait déjà 5.0, constaté 5.7.0) (§ 1).
8. Le lien de `cloudflared tunnel login` expire au bout d'environ 8 min ; repli : `cert.pem` téléchargé depuis le tableau de bord, copié en `~/.cloudflared/cert.pem` (0600) (§ 2).
9. Défaut `HealthCmd` de Podman et Quadlet 5.7 (voir ci-dessous) : contournement documenté (§ 9).
10. `systemctl --user restart prosperity-app.service` seul a arrêté le pod (« A dependency job … failed ») : nommer app et tunnel au `start` (§ 9).

Noms de fichiers de `lego` v5 (`admin.crt`, `admin.key`) confirmés (§ 7).

### Défaut HealthCmd et patch à appliquer (suivi, non bloquant)

Le générateur Quadlet de Podman 5.7 transcrit `HealthCmd=node -e "…"` en `--health-cmd` sans le guillemet fermant (`/bin/sh: Unterminated quoted string`) : le conteneur passe `unhealthy` et `HealthOnFailure=kill` tuerait l'app. Contournement posé sur l'hôte par l'extension hors dépôt `prosperity-app.container.d/health.conf` (tableau JSON sans shell, gabarit de chaîne), vérifié sain.

Correctif durable : `patches/02-25-healthcmd.patch` (SHA-256 `3b0f93651f6d48cad31fb4d0c3c396080ab37524fd507c1b4dbe568ca0a7b4f1`), qui remplace la ligne `HealthCmd=` de `deploy/quadlet/prosperity-app.container` par la forme tableau JSON (avec un commentaire d'explication). `deploy/**` est protégé : l'humain l'applique (commandes dans le rapport de l'orchestrateur). Preuves en copie jetable hors du dépôt, sur la base du HEAD de cette reprise :

1. `git apply --check` sur l'arbre : OK.
2. Générateur Quadlet de Podman 6.2.0 (image épinglée `e0da0a3a…`) en `-dryrun` sur les huit unités : aucune erreur ; `--health-cmd` généré porte le tableau JSON complet entre guillemets échappés, sans guillemet orphelin.
3. `src/web/cloudflared-config.test.ts` : 9 tests passent (le test n'assertait pas sur la ligne `HealthCmd`, rien d'autre à ajuster).
4. Gate complète `pnpm quality` (avec une référence `origin/main` locale dans la copie pour `jscpd` et Stryker) : verdict `pass` ; seul `lint-security` échoue (219, `advisory`, préexistant) ; `approvals`, `deps`, `integrity` en `skipped (ci-only)`.

La copie jetable et `TMPDIR` de la gate ont été supprimés. Le fichier d'ingress, lui, n'est pas concerné. Après application : rebâtir l'image n'est pas nécessaire (le `HealthCmd` vit dans l'unité) ; recopier l'unité, supprimer `health.conf`, `daemon-reload`, démarrer app et tunnel.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Dépendances absentes de l'arbre de la reprise**
- `node_modules` manquait ; `pnpm install --frozen-lockfile` (lockfile inchangé, aucune dépendance ajoutée).

**2. [Rule 1 - Bug] Défaut du générateur Quadlet sur `HealthCmd`**
- Voir ci-dessus : contournement hors dépôt sur l'hôte (par l'humain et l'orchestrateur) et patch protégé préparé ; ce n'est pas appliqué par l'agent (`deploy/**` protégé).

Tous les écarts de procédure du runbook sont listés plus haut. Le plan a été exécuté comme écrit pour le reste.

## Authentication Gates

Aucune porte d'authentification côté agent. Côté humain : `cloudflared tunnel login` (liens expirés deux fois), jeton API DNS, passkey du bootstrap.

## Hypothèses signalées par le plan

- **A5 (publication d'admin en rootless sur l'IP tailnet) :** confirmée (port lié à l'IP tailnet seule, injoignable depuis le LAN).
- **A6 (DNS public vers 100.x non filtré par les résolveurs du foyer) :** confirmée pour l'appareil tailnet qui a fait le bootstrap ; pas de repli split-DNS nécessaire à ce jour.
- **A10 (UptimeRobot non challengé) :** moniteur `Up` ; relecture des événements de sécurité Cloudflare à faire au plan 02-26.
- **A14 (RP ID parent accepté par le gestionnaire de passkeys) :** confirmée par l'enrôlement et la connexion réels ; gestionnaire non précisé.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau point de surface. T-02-53 (Bot Fight Mode off, plages confirmées, sonde), T-02-54 (admin lié à l'IP tailnet, injoignable hors tailnet, C09 pass), T-02-55 (secret retiré, `/bootstrap` 404), T-02-56 (aucun hostname, domaine, IP ni identifiant de tunnel dans le dépôt) : mitigations constatées.

## Points ouverts

- Point de surveillance (plan 02-26) : Browser Integrity Check est actif ; pendant les connexions réelles de claude.ai, lire Sécurité > Événements ; en cas de `403` sur `/mcp`, `/token` ou `/.well-known/*`, le couper pour l'hôte (consigné au runbook, § 2).
- Patch `02-25-healthcmd.patch` à appliquer, puis `health.conf` à retirer de l'hôte.
- Preuve réelle de l'alerte UptimeRobot et connexion réelle de claude.ai : plans 02-26 et 02-27 ; le diagnostic externe ne prouve pas l'exception Anthropic.

## Self-Check: PASSED

- `docs/runbooks/deploiement.md` et `patches/02-25-healthcmd.patch` présents ; commit `8061cb8` ancêtre de HEAD ; 0 occurrence du hostname et du domaine dans les fichiers suivis.
