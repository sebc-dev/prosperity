# Reprise du plan 02-25 (mise en ligne sur kfzserver) — pause du 2026-11-28

Exécution de la phase 2 : 24/27 plans faits (02-01 à 02-24 fusionnés, gate `pnpm quality` verte).
Restent 02-25 (en cours), 02-26, 02-27. Reprendre par `/gsd-execute-phase 2` : l'orchestrateur
retrouve 02-25 comme seul plan prêt ; lire ce fichier d'abord.

## Décisions prises pendant 02-25

- Tâche 1 (Bot Fight Mode) : **`bfm-off ranges=ok`** (plages d'egress Anthropic `160.79.104.0/21`,
  `153.61.208.0/20` confirmées). Seafile est en nuage gris, donc non concerné.
- Stockage : **option 1**, tout sur le SSD dans le stockage rootless de `negus` (pas `/mnt/data`).
- Email ACME de `lego` : celui de Caddy (`/opt/edge/.env`), recopié par l'humain sans transiter par l'agent.

## Fait sur kfzserver (accès SSH donné par l'humain)

- Audit : Podman 5.7.0 installé par l'humain (`podman passt uidmap`), rootless `true`, netavark,
  `Linger=yes`, générateur Quadlet présent ; règle `ufw` 8443 sur `tailscale0` posée par l'humain.
- Code du commit `be710c9` dans `~/prosperity-src/be710c9` ; image `localhost/prosperity:be710c9` et
  `:current` construites (297 Mo).
- `~/.config/prosperity/env` (origines publique et admin), `cloudflared/config.yml`, unités Quadlet et
  timer installés, extension `prosperity.pod.d/publish.conf` (IP tailnet), `daemon-reload`, dry-run propre.
- Secrets Podman créés (valeurs jamais affichées) : `prosperity-pg-superuser`, `prosperity-cookie-keys`,
  `prosperity-signing-jwks`, `prosperity-migrator-database-url`, `prosperity-database-url`,
  `prosperity-cloudflare-dns-token` (posé par l'humain).
- PostgreSQL 18.7 démarré (aucun port publié), rôles créés, migration 0001→0007 réussie.
- Certificat d'admin obtenu par `lego` (`admin.crt`, `admin.key`, 0600) ; timer quotidien activé.
- Script rejouable : `~/.local/share/prosperity/ops/provision-db.sh`.

## Fait chez Cloudflare (humain)

Bot Fight Mode off, Rocket Loader off, « Toujours utiliser HTTPS » on, Claude autorisé dans les
politiques des robots IA, A non proxifié `admin.prosperity` → IP tailnet (corrigé depuis
`admin.<domaine>`), jeton API limité à la zone.
**À confirmer** : Email Address Obfuscation passé sur Off ; état du Browser Integrity Check.

## Reste à faire (dans l'ordre)

1. `cloudflared tunnel login` : deux tentatives ont expiré (« Failed to fetch resource ») sans
   autorisation reçue. Relancer un lien et l'ouvrir aussitôt, ou plan B : télécharger `cert.pem`
   depuis le tableau de bord et le copier dans `kfzserver:~/.cloudflared/cert.pem` (0600).
   Commande de login (rootless) :
   `podman run --rm --userns keep-id:uid=65532,gid=65532 -v ~/.cloudflared:/home/nonroot/.cloudflared:Z docker.io/cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6 tunnel login </dev/null`
2. `tunnel create prosperity`, `tunnel route dns prosperity <hôte public>` (CNAME explicite, passe
   devant le générique `*.<domaine>`), `tunnel.env` (`PROSPERITY_TUNNEL_ID`), secret
   `prosperity-tunnel-credentials`.
3. Secret de bootstrap + extension `bootstrap.conf` (runbook § 10), démarrage app + cloudflared,
   `/healthz` interne 200, ingress validate.
4. Bootstrap du premier admin depuis le tailnet (passkey), puis retrait du secret (§ 11), `/bootstrap` 404.
5. Injoignabilité de l'admin hors tailnet (§ 12) ; UptimeRobot (§ 13).
6. Agent de continuation 02-25 : tâche 3 (diagnostic contre l'URL publique, contrôles 1–11 `pass`),
   report des écarts au runbook, SUMMARY.

## Écarts au runbook constatés (à reporter dans `docs/runbooks/deploiement.md` par l'agent)

- `reports/deploy/public-origin.txt` n'existait pas dans ce worktree (écrit dans le worktree de
  l'agent 02-02, supprimé ; fichier ignoré par git, donc jamais fusionné). Recréé le 2026-11-28.
- `ssh kfzserver 'bash -s' < script` : `podman healthcheck run` consomme l'entrée standard et
  tronque le script. Exécuter depuis un fichier, avec `</dev/null`.
- `lego` : la vérification de propagation via le résolveur `pasta` (169.254.1.1 → Livebox) rend
  NXDOMAIN ; ajouter `LEGO_DNS_RESOLVERS=1.1.1.1:53,1.0.0.1:53` à `lego.env`.
- Noms `admin.crt` / `admin.key` de `lego` v5 confirmés (hypothèse `[ASSUMED]` levée).
- Le dossier `~/.config/prosperity/cloudflared` doit rester traversable (0755) pour `cloudflared`
  (uid 65532) ; `config.yml` est public.
- Zone : un CNAME générique proxifié `*.<domaine>` existe ; un nom mal saisi y retombe en silence.
- « Toujours utiliser HTTPS » doit être activé (sinon le contrôle C10 échoue : `http://` arrive
  jusqu'à l'app). Le runbook ne le mentionne pas.
- Podman requis ≥ 5.0 (le plan 02-25 dit encore 4.4).

## Points ouverts hors 02-25

- Écart de révocation (jeton d'avant révocation valable après réactivation) : décision B, plan de
  rattrapage après la vérification de phase (voir STATE.md).
- Digest PostgreSQL de `test/global-setup.ts` à aligner (PR dédiée).
- `/tmp` (tmpfs) à inodes limités : lancer les gates avec `TMPDIR` dans `~/.cache`.
