# Runbook : mise en ligne de Prosperity sur `kfzserver`

Procédure du plan 02-25 (OPS-01, OPS-03), écrite au plan 02-24. Elle décrit chaque geste humain, dans
l'ordre. Tout se fait dans **ton** terminal et **tes** consoles : l'agent n'a aucun accès à `kfzserver`,
à Cloudflare ni à UptimeRobot.

Décisions de référence : D-01 (tunnel Cloudflare, TLS terminé chez Cloudflare, risque accepté dans
l'[ADR 0001](../adr/0001-tunnel-cloudflare-tls-termine-chez-cloudflare.md)), D-02 amendé (réglages
Cloudflare), D-03 (deux couches de filtrage des routes publiques), D-04 (Podman rootless, Quadlet,
images épinglées par digest), D-05 (sonde externe), D-11 (administration sur le tailnet seulement),
D-13 (commande de secours).

## 0. Conventions

| Notation | Sens |
|---|---|
| `<hôte public>` | Hôte du connecteur, `prosperity.<domaine>`, tranché au plan 02-02 (tâche 1). Seule valeur autorisée pour le CNAME. |
| `<hôte d'admin>` | `admin.<hôte public>` : sous-domaine du RP ID, résolu vers l'IP tailnet. |
| `<IP tailnet>` | Adresse de `tailscale0` sur `kfzserver` (`tailscale ip -4`). |
| `<UUID>` | Identifiant du tunnel, rendu par `cloudflared tunnel create`. |

**Aucune de ces valeurs n'entre dans un fichier suivi par git** : ni hostname réel, ni IP tailnet, ni
identifiant du tunnel, ni secret. L'origine publique réelle ne vit que dans `reports/deploy/public-origin.txt`
(ignoré par git) et dans les fichiers d'environnement de `kfzserver` (0600). Dans ce runbook, l'exemple
est `prosperity.example`.

Règle `kfzserver` : l'utilisateur d'exploitation n'entre **jamais** dans le groupe `docker`. Tout passe
par Podman rootless sous cet utilisateur.

Exécution à distance (écart constaté à la mise en ligne du plan 02-25) : ne pas envoyer un script par
`ssh <hôte> 'bash -s' < script`. `podman healthcheck run`, `podman exec` et `podman run` lisent l'entrée
standard et **tronquent le script** en cours de route. Copier le script sur l'hôte puis l'exécuter depuis
un fichier, et ajouter `</dev/null` à chaque commande Podman qui n'a pas besoin d'entrée.

`reports/deploy/public-origin.txt` (étape 14) est ignoré par git : il peut manquer dans un arbre de travail
neuf (par exemple l'arbre d'un agent supprimé depuis). Le recréer avec l'origine tranchée au plan 02-02,
sans slash final, sans en choisir une autre ; ne jamais le committer.

Unités versionnées sous `deploy/` (plan 02-24) :

| Fichier | Rôle |
|---|---|
| `deploy/quadlet/prosperity.network`, `prosperity-pgdata.volume` | réseau et volume dédiés |
| `deploy/quadlet/prosperity-postgres.container` | PostgreSQL 18.7, hors pod, sans `PublishPort` |
| `deploy/quadlet/prosperity-migrate.container` | migration one-shot, rôle `prosperity_migrator` |
| `deploy/quadlet/prosperity.pod` | pod `prosperity` (app + `cloudflared`, même `127.0.0.1`) |
| `deploy/quadlet/prosperity-app.container` | l'app, lecture seule, sans capacité |
| `deploy/quadlet/prosperity-cloudflared.container` | le tunnel |
| `deploy/quadlet/prosperity-admin-cert.container`, `deploy/systemd/prosperity-admin-cert.timer` | certificat d'admin par `lego` (DNS-01), renouvelé chaque jour |
| `deploy/cloudflared/config.yml` | ingress généré depuis `PUBLIC_ROUTES` (jamais édité à la main) |

## 1. Audit de `kfzserver`

Constat à consigner dans le SUMMARY du plan 02-25 (version de Podman, écarts et replis).

1. `podman --version` : **5.0 ou plus**. Quadlet existe depuis 4.4, mais les unités `.pod` et leurs
   extensions n'arrivent qu'en 5.0 ; la pile vise 6.2. En dessous : arrêter et décider (montée de
   version de Podman) avant d'aller plus loin. (Le texte du plan 02-25 dit encore « ≥ 4.4 » : c'est la
   présente valeur, 5.0, qui fait foi. Constaté en ligne : Podman 5.7.0, paquet d'Ubuntu 26.04, avec les
   paquets `passt` et `uidmap`.)
2. `podman info --format '{{.Host.Security.Rootless}}'` doit rendre `true`. `podman info | grep -i -E 'pasta|netavark'`
   : `netavark` est requis pour le réseau nommé du projet.
3. `loginctl enable-linger "$USER"` puis `loginctl show-user "$USER" -p Linger` : `Linger=yes`. Sans cela, rien ne
   redémarre au boot.
4. `/usr/libexec/podman/quadlet -dryrun -user` (ou `/usr/lib/systemd/system-generators/podman-system-generator
   --user --dryrun`) existe : le générateur Quadlet est installé.
5. `tailscale ip -4` : noter `<IP tailnet>` (reste dans ta tête et sur l'hôte, jamais dans le dépôt).
6. Résolution DNS : un nom public qui résout vers la plage CGNAT du tailnet peut être filtré par certains routeurs
   (protection « DNS rebinding »). Test après l'étape 3 : `dig +short <hôte d'admin>` depuis un appareil du
   foyer. Repli : split-DNS Tailscale vers un résolveur local (à consigner).
7. Sauvegardes : `pg_dump` quotidien vers un dépôt chiffré hors site (restic ou borg) est à prévoir hors
   de cette phase ; ne jamais copier le volume PostgreSQL à chaud.

Dossiers de travail à créer une fois :

```sh
mkdir -p ~/.config/containers/systemd ~/.config/systemd/user \
         ~/.config/prosperity/cloudflared ~/.local/share/prosperity/lego/certificates
chmod 700 ~/.config/prosperity
```

## 2. Cloudflare : tunnel, DNS public et réglages

Sur `kfzserver` (le binaire `cloudflared` du poste ou le conteneur épinglé, au choix) :

1. `cloudflared tunnel login` (navigateur, zone du domaine). Avec le conteneur épinglé, en rootless :

   ```sh
   mkdir -p ~/.cloudflared
   podman run --rm --userns keep-id:uid=65532,gid=65532 \
     -v ~/.cloudflared:/home/nonroot/.cloudflared:Z \
     docker.io/cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6 \
     tunnel login </dev/null
   ```

   Le lien d'autorisation **expire au bout d'environ 8 minutes** (message « Failed to fetch resource »,
   `cert.pem` jamais écrit) : l'ouvrir aussitôt, quitte à relancer la commande. Repli : télécharger
   `cert.pem` depuis le tableau de bord Cloudflare et le copier dans `~/.cloudflared/cert.pem` (0600).
2. `cloudflared tunnel create prosperity` : note `<UUID>` et le fichier `~/.cloudflared/<UUID>.json`
   (les credentials ; **secret**).
3. `cloudflared tunnel route dns prosperity <hôte public>` : crée le CNAME **proxifié** vers
   `<UUID>.cfargotunnel.com`. Le nom doit être **exactement** celui tranché au plan 02-02 : l'URL du
   connecteur (`https://<hôte public>/mcp`) est figée dans `resource`, dans `aud` des jetons et dans le
   hash `ui.domain`.

   Zone portant déjà un CNAME générique proxifié `*.<domaine>` : le CNAME explicite créé ici passe devant
   lui, mais **un nom mal saisi retombe en silence sur le générique** (aucune erreur, mauvaise destination).
   Après chaque création d'enregistrement, contrôler la résolution avec un résolveur public (par exemple
   `curl -s -H 'accept: application/dns-json' 'https://cloudflare-dns.com/dns-query?name=<nom>&type=A'`)
   et comparer au résultat attendu : A IPv4 publics Cloudflare pour l'hôte public, IP tailnet pour l'hôte
   d'admin.

Réglages à faire dans le tableau de bord Cloudflare (non versionnables) :

- **Aucun Cloudflare Access** sur l'hôte, **aucune règle de redirection** (Claude perd l'en-tête
  `Authorization` sur une redirection vers un autre hôte).
- L'enregistrement `<hôte public>` donne des A IPv4 publics (proxy actif).
- **Plages d'egress d'Anthropic à laisser passer (D-02 amendé le 2026-11-25) : `160.79.104.0/21` et
  `153.61.208.0/20`.** Source : page officielle des adresses IP d'Anthropic ; la page d'authentification de
  Claude n'en cite encore qu'une, l'autre est à garder. À relire si le connecteur casse sans signal
  applicatif.
- **Bot Fight Mode** (plan gratuit) **ne peut pas être contourné par une règle WAF** (« You cannot bypass
  or skip Bot Fight Mode using WAF custom rules »). Deux options, à trancher au plan 02-25 (tâche 1) :
  - (a) **désactiver Bot Fight Mode sur la zone** : simple, aucun entretien ; recommandé si la zone
    n'héberge pas d'autre site exposé ;
  - (b) le garder et créer **24 IP Access Rules « Allow »** en `/24` (seules les longueurs `/16` et `/24`
    existent pour l'IPv4) : 8 règles pour le `/21` (`160.79.104.0/21`) et 16 pour le `/20`
    (`153.61.208.0/20`). Une règle Allow contourne aussi le WAF managé et la limitation de débit. Une
    nouvelle plage d'egress casse le connecteur sans signal applicatif.
- Pour l'hôte `<hôte public>`, couper **Rocket Loader**, **Email Obfuscation** et **Auto Minify** (ils
  réécrivent le HTML et cassent la CSP à nonce des pages de connexion). Vérifier aussi le **Browser
  Integrity Check**. Constaté en ligne : Auto Minify n'existe plus dans le tableau de bord (rien à
  couper) ; Rocket Loader coupé ; Email Obfuscation coupé ; Browser Integrity Check laissé **actif**, à
  surveiller dans **Sécurité > Événements** pendant les premières connexions réelles de claude.ai : si des
  `403` apparaissent sur `/mcp`, `/token` ou `/.well-known/*`, le couper pour l'hôte.
- **Toujours utiliser HTTPS** (SSL/TLS > Certificats Edge) doit être **activé** pour la zone. Sans lui,
  `http://<hôte public>/…` n'est pas redirigé par Cloudflare et atteint l'app, et le contrôle 10 du
  diagnostic échoue. Avec lui, la requête en clair reçoit un `301` vers `https://` du **même** hôte
  (aucun 3xx inter-hôtes, l'en-tête `Authorization` n'est pas en jeu avant l'authentification).
- Politiques des robots IA de la zone : autoriser Claude (sinon le robot d'Anthropic peut être bloqué en
  dehors de Bot Fight Mode).
- Après chaque changement : consulter **Sécurité > Événements** de Cloudflare pour voir ce qui est
  bloqué ou challengé (403 ou 429 sur `/mcp`, `/token`, `/.well-known/*` = flux cassé). Le diagnostic
  externe ne prouve pas l'exception Anthropic ; seule la connexion réelle de deux comptes claude.ai et ces
  événements le prouvent.

## 3. DNS d'administration et jeton de renouvellement

1. Créer l'enregistrement **A non proxifié** `<hôte d'admin>` (`admin.<hôte public>`) vers `<IP tailnet>`.
   Une IP tailnet dans le DNS public n'est pas routable : l'information est sans portée. Cet hôte ne passe
   **jamais** par le tunnel (D-11). Le nom est bien `admin.<hôte public>` (par exemple
   `admin.prosperity.<domaine>`), **pas** `admin.<domaine>` : le RP ID WebAuthn est l'hôte public et l'hôte
   d'admin doit en être un sous-domaine. Une zone à CNAME générique proxifié masque l'erreur (voir étape 2) :
   vérifier par DoH que le nom résout vers l'IP tailnet.
2. Créer un jeton d'API Cloudflare **limité à la zone** avec `Zone : Zone : Read` et `Zone : DNS : Edit`
   (renouvellement du certificat par DNS-01). Il devient le secret `prosperity-cloudflare-dns-token`.

## 4. Secrets Podman et fichiers d'environnement

Aucune valeur secrète ne passe par un fichier suivi ni par l'historique du shell (utiliser
`read -rs` puis `printf %s "$VAR" | podman secret create … -`).

Secrets Podman (valeurs hors dépôt) :

| Nom | Contenu | Utilisé par |
|---|---|---|
| `prosperity-pg-superuser` | mot de passe du superutilisateur `postgres` | postgres |
| `prosperity-migrator-database-url` | `postgres://prosperity_migrator:<mdp>@prosperity-postgres:5432/prosperity` | migrate |
| `prosperity-database-url` | `postgres://prosperity_app:<mdp>@prosperity-postgres:5432/prosperity` | app |
| `prosperity-signing-jwks` | JWKS privée ES256 (JSON : `{"keys":[{…}]}`) | app |
| `prosperity-cookie-keys` | clés de cookies, séparées par des virgules, 32 caractères au moins chacune | app |
| `prosperity-tunnel-credentials` | contenu de `~/.cloudflared/<UUID>.json` | cloudflared |
| `prosperity-cloudflare-dns-token` | jeton DNS Cloudflare de l'étape 3 | lego |
| `prosperity-bootstrap-secret` | secret à usage unique du premier admin, 32 caractères au moins (étape 10) | app (extension) |

Mots de passe de rôles : `openssl rand -hex 24` (alphabet sûr dans une URL). Clés de cookies :
`openssl rand -hex 32`. JWKS : générer une paire EC P-256 (`node -e` avec `crypto.generateKeyPairSync('ec',
{namedCurve:'P-256'})` puis export `jwk`) ; ne garder que le JSON final dans le secret.

Fichiers d'environnement (0600, `chmod 600`) :

- `~/.config/prosperity/env` : deux lignes, `PROSPERITY_PUBLIC_ORIGIN=https://<hôte public>` et
  `PROSPERITY_ADMIN_ORIGIN=https://<hôte d'admin>:8443`. Le RP ID WebAuthn est l'hôte de l'origine publique (option `public-host`) : pas de variable à ajouter.
  L'écoute publique garde son défaut `127.0.0.1:3000` : dans le pod, `cloudflared` la joint par la boucle
  locale partagée, rien n'est publié (il n'y a donc **pas** besoin de `PROSPERITY_PUBLIC_LISTEN=0.0.0.0:3000`,
  qui ne servirait qu'avec un `PublishPort`).
- `~/.config/prosperity/tunnel.env` : `PROSPERITY_TUNNEL_ID=<UUID>`.
- `~/.config/prosperity/lego.env` : quatre lignes, `LEGO_DOMAINS=<hôte d'admin>`, `LEGO_EMAIL=<email ACME>`,
  `LEGO_ACCEPT_TOS=true` et `LEGO_DNS_RESOLVERS=1.1.1.1:53,1.0.0.1:53`. Cette dernière est nécessaire :
  la vérification de propagation DNS-01 faite par défaut à travers le résolveur du conteneur rootless
  (`pasta`, 169.254.1.1, qui relaie vers le résolveur de l'hôte ou du LAN) a rendu `NXDOMAIN` pour le
  défi fraîchement créé et fait échouer l'émission.

Configuration du tunnel (publique, sans hostname) : copier le fichier généré du dépôt.

```sh
install -m 0644 deploy/cloudflared/config.yml ~/.config/prosperity/cloudflared/config.yml
chmod 0755 ~/.config/prosperity/cloudflared
```

`cloudflared` tourne sous l'uid 65532 de son image : le dossier `~/.config/prosperity/cloudflared` doit
rester **traversable** (0755) ; `config.yml` est public (sans hostname ni identifiant). Les fichiers
secrets restent en 0600 (`env`, `tunnel.env`, `lego.env`). Si le tunnel ne démarre pas pour une raison de
droits, vérifier d'abord ce dossier.

## 5. Image de l'app

Depuis une copie propre du dépôt sur `kfzserver` (ou transférée), sur le commit à déployer :

```sh
SHA=$(git rev-parse --short HEAD)
podman build -f Containerfile -t localhost/prosperity:$SHA -t localhost/prosperity:current .
```

`:current` est ce que lisent les unités ; `:$SHA` permet le retour arrière (étape 15).

## 6. Installation des unités

```sh
cp deploy/quadlet/* ~/.config/containers/systemd/
install -m 0644 deploy/systemd/prosperity-admin-cert.timer ~/.config/systemd/user/
```

Extension de publication de l'administration : **fichier propre à l'hôte, hors dépôt** (IP tailnet).

```sh
mkdir -p ~/.config/containers/systemd/prosperity.pod.d
cat > ~/.config/containers/systemd/prosperity.pod.d/publish.conf <<'EOF'
[Pod]
PublishPort=<IP tailnet>:8443:8443

[Service]
ExecStartPre=/bin/sh -c 'until ip -4 addr show tailscale0 | grep -q inet; do sleep 2; done'
TimeoutStartSec=300
EOF
chmod 600 ~/.config/containers/systemd/prosperity.pod.d/publish.conf
```

Contrôle sans rien démarrer : `/usr/libexec/podman/quadlet -dryrun -user` (ou le chemin du générateur de
l'audit) ne doit signaler aucune erreur, et la sortie du pod doit contenir `--publish <IP tailnet>:8443:8443`. Puis :

```sh
systemctl --user daemon-reload
```

## 7. Certificat initial de l'hôte d'administration

```sh
systemctl --user start prosperity-admin-cert.service
journalctl --user -u prosperity-admin-cert.service -n 50 --no-pager
ls -l ~/.local/share/prosperity/lego/certificates/
```

Attendu : `admin.crt` et `admin.key` (la clé en 0600). Les noms viennent de `LEGO_CERT_NAME=admin` avec
`lego` v5 ; **confirmé en ligne avec `lego` v5.6.0** (l'hypothèse « à constater » est levée) ; **s'ils diffèrent, corriger le dossier monté et les deux variables
`PROSPERITY_ADMIN_TLS_*_FILE` dans `deploy/quadlet/prosperity-app.container`** (un nouveau patch humain,
`deploy/**` est protégé) avant de continuer. Le service envoie ensuite `SIGHUP` à l'app : « échec ignoré » est
normal tant que l'app ne tourne pas.

Activer le renouvellement quotidien (30 jours avant l'échéance) :

```sh
systemctl --user enable --now prosperity-admin-cert.timer
systemctl --user list-timers prosperity-admin-cert.timer
```

## 8. PostgreSQL, rôles, migration

Démarrer la base (le service n'est « actif » qu'une fois la base prête) :

```sh
printf %s "$PG_SUPERUSER_PASSWORD" | podman secret create prosperity-pg-superuser -
systemctl --user start prosperity-postgres.service
podman healthcheck run prosperity-postgres && echo prête
podman port prosperity-postgres   # aucune ligne attendue : PostgreSQL n'est publié nulle part
```

Provisionner le rôle de migration (hors migration). Les mots de passe sont lus au clavier et passent par
l'entrée standard de `psql`, jamais en argument (alphabet hexadécimal : aucun caractère à échapper) :

```sh
read -rs MIG_PW
podman exec -i prosperity-postgres psql -v ON_ERROR_STOP=1 -U postgres <<SQL
CREATE ROLE prosperity_migrator LOGIN NOSUPERUSER NOINHERIT NOCREATEDB CREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD '$MIG_PW';
CREATE DATABASE prosperity OWNER prosperity_migrator;
SQL
```

Créer les secrets des deux URL (avec les mots de passe générés), puis migrer :

```sh
printf %s "postgres://prosperity_migrator:$MIG_PW@prosperity-postgres:5432/prosperity" \
  | podman secret create prosperity-migrator-database-url -
systemctl --user start prosperity-migrate.service
journalctl --user -u prosperity-migrate.service -n 20 --no-pager   # 0001_foundation … 0007_reattachment
```

La migration 0001 crée le rôle `prosperity_app` **sans** `LOGIN` : le poser après la première migration.

```sh
read -rs APP_PW
podman exec -i prosperity-postgres psql -v ON_ERROR_STOP=1 -U postgres <<SQL
ALTER ROLE prosperity_app LOGIN PASSWORD '$APP_PW';
SQL
printf %s "postgres://prosperity_app:$APP_PW@prosperity-postgres:5432/prosperity" \
  | podman secret create prosperity-database-url -
unset MIG_PW APP_PW
```

La connexion reste sur le réseau privé `prosperity`, sans TLS PostgreSQL : le trafic ne sort ni du pod ni
du réseau nommé.

## 9. Démarrage et contrôles

Créer les secrets restants (`prosperity-signing-jwks`, `prosperity-cookie-keys`,
`prosperity-tunnel-credentials`, `prosperity-cloudflare-dns-token`, voir étape 4), puis le secret de
bootstrap et son extension (étape 10), puis :

```sh
systemctl --user start prosperity-app.service prosperity-cloudflared.service
systemctl --user status prosperity-pod.service prosperity-app.service prosperity-cloudflared.service
podman healthcheck run prosperity-app && echo sain
podman exec prosperity-app node -e "fetch('http://127.0.0.1:3001/healthz').then((r)=>console.log(r.status))"   # 200
podman ps --format '{{.Names}} {{.Ports}}'   # seul le pod publie <IP tailnet>:8443
```

Pour (re)démarrer app et tunnel, toujours nommer **les deux** services : `systemctl --user restart
prosperity-app.service` seul a arrêté le pod et échoué avec « A dependency job … failed », sans relancer le
tunnel. Si cela arrive, `systemctl --user start prosperity-app.service prosperity-cloudflared.service` (ou
un redémarrage de l'unité du pod) remet tout en route. La même précaution vaut pour les `restart` des
étapes 10, 11 et 15.

**Écart connu : `HealthCmd` sous Podman et Quadlet 5.7.** La commande de santé de
`deploy/quadlet/prosperity-app.container` (forme `node -e "…"`) est transcrite par le générateur en
`--health-cmd` **sans le guillemet fermant** : le conteneur échoue avec `/bin/sh: Unterminated quoted
string`, passe `unhealthy`, et `HealthOnFailure=kill` tuerait l'app en boucle. Contournement posé sur
`kfzserver` (extension hors dépôt, forme tableau JSON sans shell, gabarit de chaîne à la place des
guillemets) :

```sh
mkdir -p ~/.config/containers/systemd/prosperity-app.container.d
cat > ~/.config/containers/systemd/prosperity-app.container.d/health.conf <<'EOF'
[Container]
HealthCmd=["node","-e","fetch(`http://127.0.0.1:3001/healthz`).then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
EOF
systemctl --user daemon-reload
systemctl --user start prosperity-app.service prosperity-cloudflared.service
podman healthcheck run prosperity-app </dev/null && echo sain
```

Le correctif durable est un patch humain de `deploy/quadlet/prosperity-app.container` (plan 02-25,
`patches/02-25-healthcmd.patch`) ; une fois appliqué, l'image rebâtie et les unités recopiées, supprimer
`health.conf`.

`/healthz` est interne (`127.0.0.1:3001`, jamais publié ni routé) : la sonde passe par `HealthCmd` ou
`podman exec`. Contrôle de l'ingress dans l'image épinglée du tunnel :

```sh
podman run --rm -v ~/.config/prosperity/cloudflared/config.yml:/etc/cloudflared/config.yml:ro \
  docker.io/cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6 \
  tunnel --config /etc/cloudflared/config.yml ingress validate
```

Redémarrage automatique : les unités générées par Quadlet ne s'`enable` pas (elles sont produites à chaque
`daemon-reload`) ; leur section `[Install]` (`WantedBy=default.target`) suffit, avec `enable-linger`. Le vérifier
par un redémarrage de la machine : base, app et tunnel doivent remonter seuls.

## 10. Bootstrap du premier admin

Le bootstrap n'existe que sur l'écoute d'administration (jamais publique) et tant qu'aucun foyer n'existe.

1. Créer le secret et l'extension (hors dépôt) **avant** de démarrer l'app :

```sh
openssl rand -hex 24 | tr -d '\n' | podman secret create prosperity-bootstrap-secret -
mkdir -p ~/.config/containers/systemd/prosperity-app.container.d
cat > ~/.config/containers/systemd/prosperity-app.container.d/bootstrap.conf <<'EOF'
[Container]
Secret=prosperity-bootstrap-secret,type=env,target=PROSPERITY_BOOTSTRAP_SECRET
EOF
systemctl --user daemon-reload && systemctl --user restart prosperity-app.service
```

   Pour relire le secret et le saisir dans le formulaire : `podman secret inspect --showsecret
   prosperity-bootstrap-secret --format '{{.SecretData}}'`.
2. Depuis un appareil **du tailnet** : `https://<hôte d'admin>:8443/bootstrap`. Saisir le secret, le nom du
   foyer, le nom affiché et l'email-étiquette ; enrôler la passkey **sur l'origine d'administration**. Noter le
   gestionnaire de passkeys utilisé.
3. Se connecter ensuite aux pages d'administration avec la passkey.

## 11. Retrait du secret de bootstrap

```sh
rm ~/.config/containers/systemd/prosperity-app.container.d/bootstrap.conf
rmdir ~/.config/containers/systemd/prosperity-app.container.d
podman secret rm prosperity-bootstrap-secret
systemctl --user daemon-reload && systemctl --user restart prosperity-app.service
```

L'extension est supprimée **avec** le secret : une unité qui référencerait un secret retiré ne démarrerait
plus. Vérifier que `/bootstrap` répond maintenant `404` sur l'écoute d'administration.

## 12. Injoignabilité de l'administration

- Depuis le LAN (hors tailnet) et depuis Internet : `https://<hôte d'admin>:8443/` doit être injoignable.
- `ss -ltn` sur `kfzserver` : le port 8443 n'est lié qu'à `<IP tailnet>`.
- Le diagnostic (étape 14) vérifie aussi, par l'URL publique, que les routes d'administration, de
  bootstrap et de santé répondent 404.

## 13. Sonde externe (UptimeRobot, OPS-03, D-05)

Moniteur de type **mot-clé**, intervalle de 5 minutes, alerte par email ou push :

- URL : `https://<hôte public>/.well-known/oauth-protected-resource/mcp`
- Méthode **GET** : l'allowlist refuse `HEAD`, `OPTIONS` et le slash final (un moniteur « HTTP » qui
  passe en `HEAD` recevrait un 404 ; la requête du mot-clé est un `GET`).
- Attendu : `200` avec le mot-clé `authorization_servers`.
- Limite connue : la PRM ne prouve pas la santé de PostgreSQL ; elle est couverte par le `HealthCmd` de
  l'app (`HealthOnFailure=kill`, redémarrage par systemd).
- Le premier jour, vérifier dans les événements de sécurité Cloudflare que la sonde n'est ni challengée ni
  bloquée (Bot Fight Mode). Repli : Better Stack (gratuit) ou une IP Access Rule pour la sonde.
- Relire à l'inscription les conditions du plan gratuit (usage personnel).

## 14. Diagnostic externe

Depuis le poste de développement, hors de `kfzserver` :

```sh
mise exec -- pnpm diagnose -- "$(cat reports/deploy/public-origin.txt)" --json >| reports/deploy/diagnostic.json
```

Avec un jeton (contrôle 12, appel d'outil) : ajouter `--token-file <fichier>`. Les contrôles 1 à 11 doivent
être `pass` (un `warn` de latence est consigné), le 12 est `skip` sans jeton. En cas d'échec : événements
de sécurité Cloudflare, journaux de l'app (`journalctl --user -u prosperity-app -n 200`).

Commande de secours (D-13), quand l'unique admin perd sa passkey : lien de rattachement valable 1 h, affiché une
fois, audité.

```sh
podman exec prosperity-app node src/cli/issue-reattachment-link.ts --member <email>
```

## 15. Mise à jour et retour arrière

Mise à jour (nouveau commit, nouvelle image) :

```sh
SHA=$(git rev-parse --short HEAD)
podman build -f Containerfile -t localhost/prosperity:$SHA -t localhost/prosperity:current .
systemctl --user restart prosperity-migrate.service   # migre, puis redémarre l'app et le tunnel
```

Retour arrière : `podman tag localhost/prosperity:<ancien SHA> localhost/prosperity:current` puis
`systemctl --user restart prosperity-app.service`. Les migrations sont **avant-seulement** : un retour
arrière du code ne défait pas le schéma ; restaurer la base depuis une sauvegarde (`pg_dump`) si une
migration doit être annulée.

Mise à jour d'une image tierce (PostgreSQL, `cloudflared`, `lego`) : relire le digest du tag, le remplacer dans
l'unité de `deploy/quadlet/` (pull request dédiée, patch protégé), recopier, `daemon-reload`, redémarrer.

Changement du fichier d'ingress : il se régénère depuis `PUBLIC_ROUTES`, jamais à la main (commande en tête de
`src/web/cloudflared-config.test.ts`) ; recopier ensuite `deploy/cloudflared/config.yml` vers
`~/.config/prosperity/cloudflared/config.yml` et `systemctl --user restart prosperity-cloudflared.service`.

## 16. Points de vigilance connus

- **Digest de PostgreSQL.** L'unité épingle `postgres:18.7-trixie@sha256:64c8b0d3…9328` (lu le 2026-11-27).
  `test/global-setup.ts` (protégé) épingle encore `sha256:eb63372c…` pour les tests d'intégration, et la
  recherche avait lu `sha256:c6993038…` : le tag a été reconstruit deux fois. Tous sont des PostgreSQL 18.7
  valides ; aligner le test par une pull request de mise à jour dédiée.
- **Sondes.** Toute sonde de disponibilité doit utiliser `GET` (jamais `HEAD` ni `OPTIONS`) sur un chemin
  exact, sans slash final.
- **Version du connecteur.** Changer l'URL publique oblige chaque membre à supprimer puis réajouter le
  connecteur et casse les UI MCP Apps (D-01, sens unique).
- **Publication de l'administration (`A5`).** `PublishPort=<IP tailnet>:8443:8443` sur le pod, en rootless, est
  une hypothèse à constater à l'étape 9 (`podman ps`, `ss -ltn`) ; en cas d'échec, consigner l'écart et son repli.
- **`cloudflared` dans un pod `keep-id`.** Les secrets et la configuration lui sont donnés pour l'uid 65532 de
  son image ; si le tunnel ne démarre pas pour une raison de droits, lire `journalctl --user -u
  prosperity-cloudflared` et consigner l'écart.
- **Noms de fichiers de `lego` v5** : voir l'étape 7.
