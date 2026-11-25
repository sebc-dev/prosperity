# Phase 2: Connecteur Claude et identité du foyer - Research

**Researched:** 2026-11-25
**Domain:** serveur d'autorisation OAuth embarqué (`oidc-provider`) + serveur MCP distant (SDK v2) + passkeys WebAuthn + déploiement Podman/Quadlet derrière Cloudflare Tunnel + spike MCP Apps
**Confidence:** MEDIUM-HIGH (API des bibliothèques lue dans les sources publiées : HIGH ; comportement réel de claude.ai, MCP Apps et rootless Podman sur `kfzserver` : MEDIUM, à prouver par les vérifications humaines de fin de phase)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

- **D-01:** Tunnel **Cloudflare Tunnel** (`cloudflared`), sur un domaine que `sebc-dev` gère déjà chez Cloudflare. URL du connecteur : `https://prosperity.<domaine>/mcp` (nom exact fourni à l'exécution). Ce choix **remplace la recommandation Tailscale Funnel** de `.claude/CLAUDE.md` § 3.7 et `.planning/research/SUMMARY.md`. **Risque accepté** par `sebc-dev`, à documenter : Cloudflare termine le TLS et voit le trafic en clair (jetons, et plus tard données financières). — **Reversibility:** one-way — l'URL est saisie par chaque membre dans claude.ai, figée dans `resource`/`aud` et dans le hash `_meta.ui.domain` ; la changer oblige chaque membre à supprimer puis réajouter le connecteur et casse les UI MCP Apps.
- **D-02:** Sur Cloudflare : **ni Cloudflare Access ni challenge bot** sur les routes publiques, et une exception WAF/bot management pour la plage d'egress Anthropic `160.79.104.0/21` sur `/mcp`, `/authorize`, `/token`, les pages de login et `/.well-known/*`. Aucune redirection 3xx vers un autre hôte. Le hostname doit résoudre en A record IPv4 public, ce que le diagnostic vérifie.
- **D-03:** Routes publiques filtrées en **deux couches** : (1) des règles d'ingress de `cloudflared` par chemin (versionnées sous `deploy/`, chemin protégé), qui ne routent que `/mcp`, les routes OAuth et de login, et `/.well-known/*`, le reste en 404 ; (2) une allowlist de routes dans l'app. Un test vérifie que les deux listes sont identiques.
- **D-04:** Hôte : **`kfzserver`**. `cloudflared` tourne en conteneur à côté de l'app et de Postgres 18 (Podman rootless et Quadlet, images épinglées par digest). L'app reste liée à `127.0.0.1` ou au réseau interne du pod ; seul `cloudflared` la publie.
- **D-05:** Sonde externe (OPS-03) : un **service SaaS gratuit** (UptimeRobot, Better Stack ou équivalent, choix laissé au plan) interroge toutes les 5 min une route publique au comportement stable (par exemple la PRM, qui doit répondre 200) et alerte `sebc-dev` par email ou push. Le **diagnostic de conformité complet** (401 avec `resource_metadata`, PRM et AS, A record IPv4, absence de 3xx inter-hôtes, latence des endpoints d'auth sous 10 s, DCR refusé, client hors claude.ai/claude.com refusé, routes non publiques en 404) est un **script versionné**, lancé depuis l'extérieur à la fin de la phase et à la demande. Pas de workflow GitHub Actions planifié vers l'instance (D-13 et D-16 de la phase 1).
- **D-06:** L'invitation est un **lien ou code à usage unique généré pour l'admin**, que l'admin transmet lui-même (messagerie, de vive voix). **Pas de SMTP, pas d'email envoyé par le serveur.** L'email est une étiquette pré-attribuée (FOY-02), **non vérifiée**. Le critère 1 de la roadmap (« invite un second membre par email ») se lit « invitation pré-attribuée à un email ».
- **D-07:** L'invitation se consomme **dans le flux OAuth** (FOY-03 à la lettre). L'écran de login propose « Se connecter avec une passkey » ou « J'ai une invitation ». Dans le second cas : saisie du code, création de la passkey, consommation atomique de l'invitation (refusée si expirée, révoquée ou déjà consommée), consentement, retour vers claude.ai.
- **D-08:** Nouvel appareil non synchronisé ou passkey perdue : **lien de rattachement à usage unique émis par l'admin** pour un membre existant. Il suit les règles d'une invitation (haché, durée limitée, révocable, audité) et **ajoute une passkey au même membre**, sans changer son identité. Aucun ajout libre de passkey par un membre connecté. Les passkeys synchronisées (iCloud, Google) couvrent le cas multi-appareils courant.
- **D-09:** Écran de consentement **affiché une fois par autorisation nouvelle**, puis mémorisé (grant). Il montre le **hostname** du `client_id` (jamais `client_name`) et les scopes demandés. WebAuthn avec `userVerification: "required"` (PIN ou biométrie) à chaque cérémonie.
- **D-10:** Les actes d'admin (inviter, révoquer une invitation, émettre un lien de rattachement, révoquer ou réactiver un membre, promouvoir un admin) passent par des **pages web d'admin** servies par l'app, choix de `sebc-dev` contre la recommandation d'une commande serveur. Ce choix **élargit la contrainte** « pas d'UI web propre au backend hors écrans d'auth » de PROJECT.md et `.claude/CLAUDE.md` : l'admin du foyer y entre explicitement. Pages HTML serveur minimales, sans SPA, avec CSP stricte (`helmet`) et protection CSRF. **Aucun outil MCP d'admin en phase 2** : les codes d'invitation et de rattachement ne transitent jamais par le modèle.
- **D-11:** Pages d'admin joignables **depuis le tailnet seulement** : un listener distinct lié à l'interface Tailscale de `kfzserver`, **jamais routé par `cloudflared`** et absent de l'allowlist publique de D-03. Chaque acte exige une vérification d'utilisateur passkey fraîche. **Contrainte WebAuthn qui en découle :** le RP ID des passkeys est fixé par le domaine public. Les pages d'admin doivent donc être servies sous un sous-domaine de ce domaine (par exemple `admin.prosperity.<domaine>`, résolu uniquement sur le tailnet, avec un certificat valide), et jamais sur un nom `.kfz.lan` ou `.ts.net`, où les passkeys créées pendant l'OAuth ne fonctionneraient pas. Le choix du RP ID (`prosperity.<domaine>` ou `<domaine>`) et du certificat est à trancher à la recherche. — **Reversibility:** one-way — changer de RP ID invalide toutes les passkeys enrôlées ; chaque membre doit refaire un rattachement.
- **D-12:** **Révocation = suspension réversible.** Le membre passe en `revoked` : jetons d'accès refusés dès l'appel suivant (statut relu en base, CONN-07), refresh tokens et grants supprimés, passkeys désactivées. Son identité et son historique sont conservés. Il peut être réactivé par l'admin avec un nouveau lien de rattachement. Règle de garde : on ne peut ni révoquer ni rétrograder le **dernier admin**. Promotion (FOY-04) et révocation sont des actes séparés, chacun audité (qui, quoi, quand).
- **D-13:** **Commande de secours sur le serveur**, exécutée dans le conteneur, dont la seule fonction est d'émettre un lien de rattachement pour un membre, par exemple l'unique admin qui a perdu sa passkey. Elle est auditée. La racine de confiance est l'accès shell à `kfzserver`. Elle ne fait rien d'autre : tous les autres actes passent par les pages d'admin.
- **D-14:** Refresh token : **30 jours d'inactivité, plafond absolu de 90 jours**, avec rotation à chaque usage (déjà fixée). La révocation reste immédiate quelle que soit la durée, par D-12.
- **D-15:** **Aucun cookie de session persistant** sur l'écran de login OAuth : passkey demandée à chaque autorisation. Seul l'état d'interaction propre à `oidc-provider`, de courte durée, est conservé pendant le flux.
- **D-16:** `get_household_context` renvoie l'identité du membre appelant (id, nom affiché, email, rôle), la devise `EUR`, ses préférences, la liste des **autres membres réduite à leur nom affiché** (ni email ni rôle) et ses comptes accessibles, soit `[]` jusqu'à la phase 3. La **politique d'écriture est présente avec un état explicite « non configurée »**, dans une forme prévue pour s'étendre de façon **additive** en phase 5 (UI-09) : aucune valeur par défaut fictive. Tout est filtré par le principal du jeton, jamais par un argument (CONN-04). — **Reversibility:** costly — le contrat est figé par le snapshot de `tools/list` (UI-09), qui ne peut évoluer que de façon additive : une forme mal choisie pour la politique contraint la phase 5.

Déjà fixés (« Phase Boundary » de CONTEXT.md) : stack et versions de `.claude/CLAUDE.md` § 2, § 3.2, § 3.3, § 3.7 (`oidc-provider` embarqué, DCR désactivé, CIMD restreint aux hôtes claude.ai/claude.com plus un client statique public en filet, PKCE S256, RFC 8707, JWT d'accès de 10 à 15 min avec `aud` = URL MCP canonique, refresh rotatif, scopes minimaux, `sub` = UUID de membre, foyer/rôle/droits relus en base à chaque appel, `@simplewebauthn/server`, Streamable HTTP sans état `legacy: 'stateless'`, gate HTTP `401` avant le SDK, issuer sans chemin, bootstrap par secret à usage unique en variable d'environnement, invitation par jeton haché valable 7 jours avec rôle `member`) et toute la quality gate de la phase 1 (D-01 à D-16 de `01-CONTEXT.md`). Aucune donnée financière, aucune politique d'écriture appliquée (phase 5).

### Claude's Discretion

- Contenu de la MCP App minimale du spike (critère 5) et de l'outil `visibility: ["app"]` de test, à condition de prouver les deux points du critère pour les deux membres et de consigner le repli (page d'approbation hors bande) comme décision si l'essai échoue.
- Préférences par défaut d'un membre (proposé : `fr-FR`, fuseau `Europe/Paris`) et façon dont le nom du foyer et le nom affiché du premier admin sont saisis au bootstrap.
- Durée de validité du lien de rattachement (au plus 7 jours, comme une invitation ; plus courte si la recherche le justifie).
- Choix du SaaS de sonde et du canal d'alerte.
- Découpage en plans. Le diagnostic externe, le second compte claude.ai réel et le spike MCP Apps sont des vérifications humaines de fin de phase.

### Deferred Ideas (OUT OF SCOPE)

- **Outils MCP d'administration** (inviter, révoquer, promouvoir depuis Claude), sous forme de `propose_*` confirmés hors modèle : phase 5 ou ultérieure, une fois le canal de confirmation en place.
- **Email envoyé par le serveur** pour les invitations (SMTP) : écarté en v1 (D-06), à reconsidérer si le foyer s'agrandit.
- (Todos relus, non repris : `2026-11-21-approbation-labels-d15.md` et `2026-11-21-sonarqube-community-homelab.md` concernent la phase 1, déjà livrée.)
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| CONN-01 | Ajout du connecteur par URL HTTPS publique stable + OAuth (PKCE S256, RFC 8707, rotation des refresh) | § Pattern 1 (config `oidc-provider`), § Pattern 6 (déploiement), vérifs humaines fin de phase |
| CONN-02 | Exigences claude.ai : 401 + `resource_metadata`, PRM/AS conformes, IPv4 public, pas de 3xx inter-hôtes, endpoints < 10 s | § Pattern 3 (gate + PRM), § Pattern 9 (diagnostic), § Pitfalls 1, 4, 5 |
| CONN-03 | Enregistrement restreint (CIMD claude.ai/claude.com, redirect URI exactes, DCR off, client statique) | § Pattern 1 (`allowFetch`/`allowClient`, `clients`), § Pitfall 6 |
| CONN-04 | Chaque appel d'outil rattaché au membre du jeton ; aucun argument d'identité | § Pattern 3 (`Principal`), § Pattern 5 (`defineTool`, test sur `inputSchema`) |
| CONN-05 | Streamable HTTP sans état de session | § Pattern 3 (`createMcpHandler`, `responseMode: 'json'`) |
| CONN-06 | Connexion par passkey sur l'écran d'autorisation | § Pattern 2 (interactions), `@simplewebauthn/server` 14.1.0 |
| CONN-07 | Révocation : jetons rejetés dès l'appel suivant | § Pattern 3 (vérifieur relit la base), § Pattern 8 (transaction de révocation) |
| CONN-08 | `get_household_context` | § Pattern 5 (contrat D-16) |
| FOY-01 | Bootstrap à secret à usage unique, verrouillé | § Pattern 7 (bootstrap sur l'écoute admin), § Pattern 8 (singleton + verrou) |
| FOY-02 | Invitation (haché, 7 j, pré-attribuée, révocable, rôle `member`) | § Pattern 8 (schéma), § Pattern 2 (consommation atomique) |
| FOY-03 | Invité devient membre à la première autorisation OAuth | § Pattern 2 (flux « J'ai une invitation ») |
| FOY-04 | Promotion admin, acte séparé et audité | § Pattern 7 (pages admin), § Pattern 8 (audit, garde dernier admin) |
| OPS-01 | Déploiement conteneur + tunnel, seules les routes MCP/OAuth/`.well-known` publiques | § Pattern 6 (Quadlet, cloudflared, allowlist double couche) |
| OPS-03 | Sonde externe | § Réponses aux questions ouvertes (Q3), § Pattern 9 |
| UI-09 | Contrats d'outils versionnés, snapshot de `tools/list` relu par un humain | § Pattern 5, § Validation Architecture |

La phase n'a pas d'exigence propre sur le spike MCP Apps (critère 5) : couvert par § Pattern 10.
</phase_requirements>

## Summary

La phase se construit sur trois briques déjà choisies : `oidc-provider` 9.15.x (AS embarqué), SDK MCP v2 (`@modelcontextprotocol/server` 2.4.0, `express` 2.0.2, `node` 2.1.2) et `@simplewebauthn/server` 14.1.0. J'ai lu le code publié de `oidc-provider` 9.15.1 et du SDK : tout ce que CONTEXT.md exige est faisable sans fork. Quatre points demandent une attention particulière et ont des réponses concrètes ci-dessous : (1) **CIMD** : `client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`, `code_challenge_methods_supported: ["S256"]` sortent directement de la découverte du provider, et le document d'identité de claude.ai existe réellement (`https://claude.ai/oauth/mcp-oauth-client-metadata`, lu cette session) ; (2) **refresh tokens** : avec la config par défaut Claude n'obtiendrait **aucun refresh token** (`offline_access` est retiré sauf `prompt=consent`), il faut surcharger `issueRefreshToken`, la TTL du refresh (30 j glissants, 90 j absolus via `totalLifetime()`) et la TTL de Grant ; (3) **RP ID** : `prosperity.<domaine>` couvre à la fois l'origine publique et `admin.prosperity.<domaine>` ; le certificat de l'hôte tailnet vient d'une validation DNS-01 Cloudflare ; (4) **gate de la phase 1** : `package.json`, lockfile, `tsconfig`, `layout.json`, `.dependency-cruiser.cjs`, `knip`, `vitest.config`, Semgrep, `Containerfile` et `deploy/**` sont des chemins protégés, donc **un plan 0 « patch de gate appliqué par l'humain » est un prérequis de tout le reste**.

Trois écarts par rapport aux documents amont, à acter : la plage d'egress Anthropic actuelle est `160.79.104.0/21` **et** `153.61.208.0/20` (page officielle lue cette session) ; Cloudflare **Bot Fight Mode (plan gratuit) ne se contourne pas par une règle WAF** (seulement par désactivation de la zone ou par des IP Access Rules limitées à /16 et /24) ; et le type-stripping de Node 26 (`node src/main.ts`, déjà utilisé par `"quality": "node quality/run.ts"`) rend inutiles `tsdown`/`tsx` : l'image exécute directement le TypeScript.

Le spike MCP Apps reste un vrai inconnu : le ticket ext-apps #671 est toujours ouvert (dernier commentaire 2026-11-23) avec des rapports contradictoires sur connecteurs distants OAuth. Les causes serveur documentées par la communauté (`ui.domain` faux = 0/8 rendu, absent = 10/10 rendu, SDK non bundlé, `ping`, `ui/notifications/initialized`) sont intégrées au protocole de spike ci-dessous.

**Primary recommendation:** Plan 0 = patch de gate unique (dépendances, layout, knip, semgrep, tsconfig, `test/contract/**` protégé) appliqué par l'humain ; puis identité (SQL + domaine pur) → AS (`oidc-provider` + interactions passkey) en parallèle du RS (gate `requireBearerAuth`, `defineTool`, `get_household_context`) → déploiement/diagnostic → vérifications humaines (deux comptes claude.ai réels, diagnostic externe, spike MCP Apps).

## Réponses aux questions laissées à la recherche (CONTEXT.md)

| # | Question | Recommandation | Confiance |
|---|----------|----------------|-----------|
| Q1a | RP ID | **`prosperity.<domaine>`** (pas `<domaine>`). Règle WebAuthn : le RP ID doit être égal à, ou un suffixe de domaine de, l'hôte de l'origine ; `https://prosperity.<domaine>` et `https://admin.prosperity.<domaine>` l'acceptent tous deux. Choisir le parent `<domaine>` élargirait inutilement le périmètre à tous les sous-domaines du domaine. | HIGH (règle WebAuthn) / [ASSUMED] sur le comportement des gestionnaires de passkeys, à valider au premier enrôlement |
| Q1b | Origines acceptées | **Une origine attendue par contexte, jamais l'union** : flux public = `https://prosperity.<domaine>` ; pages d'admin = `https://admin.prosperity.<domaine>[:8443]` (le port fait partie de l'origine WebAuthn, pas du RP ID). `expectedOrigin` accepte une chaîne ou un tableau (lu dans `verifyRegistrationResponse.d.ts`). | HIGH |
| Q1c | Certificat de l'hôte tailnet | Enregistrement DNS Cloudflare **non proxié** `admin.prosperity.<domaine>` A → IP tailnet de `kfzserver` (100.x) + certificat Let's Encrypt par **DNS-01 Cloudflare** (jeton API limité à la zone, `Zone:DNS:Edit`), renouvelé par un timer (`lego renew`, quotidien). L'écoute admin sert HTTPS directement (`https.createServer`, rechargement du contexte TLS au renouvellement). Repli : split-DNS Tailscale vers un résolveur local si le routeur filtre les noms publics résolvant en 100.64/10 (« DNS rebinding protection »). Let's Encrypt émet encore du 90 j et passera à 45 j d'ici février 2028 : renouveler au 2/3 de la vie. | MEDIUM (DNS-01 + LE : CITED ; filtrage CGNAT par les résolveurs locaux : [ASSUMED]) |
| Q2 | Durée du lien de rattachement | **24 h** par défaut sur la page admin (réglable jusqu'à 7 j), **1 h** pour la commande de secours D-13 (l'admin est au clavier). Réactivation d'un membre révoqué : 24 h. | Recommandation (pas de source externe) |
| Q3 | Sonde SaaS | **UptimeRobot (gratuit)** : 50 moniteurs, intervalle 5 min, HTTP/mot-clé, alerte email + Pushover/Pushbullet (page tarifs officielle lue via recherche). Moniteur 1 : `GET /.well-known/oauth-protected-resource/mcp` attendu 200 + mot-clé `authorization_servers`. Repli : Better Stack gratuit (10 moniteurs, intervalle 3 min, alertes Slack/email, usage personnel). Limite à documenter : la PRM ne prouve pas la santé de Postgres (couverte par le `HealthCmd` Quadlet + redémarrage). Vérifier le premier jour que Cloudflare ne challenge pas la sonde (Bot Fight Mode). | MEDIUM (conditions du plan gratuit : une source tierce affirme « usage personnel » depuis déc. 2024, la page officielle dit « any use » : à relire à l'inscription) |
| Q4 | Spike MCP Apps | Voir § Pattern 10 : deux outils `spike_*` derrière `MCP_APPS_SPIKE=true`, UI en JavaScript pur bundlée par Vite + `vite-plugin-singlefile`, deux bras `ui.domain` (calculé / absent), protocole de vérification à deux comptes et décision consignée. | MEDIUM |

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Autorisation OAuth (authorize/token/jwks/découverte) | API / Backend (`src/oauth`, `oidc-provider`) | Database (payloads) | Le provider est un middleware Koa monté dans l'app Express ; l'état vit dans Postgres. |
| Pages de login/consentement/invitation (publiques) | Frontend Server (SSR HTML) | Browser (WebAuthn via `@simplewebauthn/browser`) | Seul le navigateur peut exécuter la cérémonie WebAuthn ; le serveur génère/vérifie les challenges. |
| Pages d'admin (tailnet) | Frontend Server (2e écoute) | Browser (WebAuthn, step-up) | Écoute distincte, jamais exposée par le tunnel (D-11). |
| Vérification du jeton + `Principal` | API / Backend (`requireBearerAuth` + vérifieur `jose`) | Database (statut du membre relu) | Le gate HTTP précède le SDK ; l'identité vient du jeton, droits et statut de la base à chaque requête. |
| Outils MCP (`get_household_context`) | API / Backend (`src/mcp/tools` → `application`) | Database via `application` seulement | `mcp-tools-no-db` interdit tout accès direct aux adaptateurs. |
| Invariants d'identité (singleton, dernier admin, audit append-only) | Database / Storage (CHECK, triggers) | Application (messages d'erreur clairs) | « Les invariants vivent en SQL ». |
| Filtrage des routes publiques | CDN / Static (règles d'ingress `cloudflared`) | API / Backend (allowlist applicative) | Deux couches identiques prouvées par un test (D-03). |
| Terminaison TLS publique | CDN (Cloudflare) | — | Risque accepté D-01. |
| TLS de l'hôte d'admin | API / Backend (Node `https`) | Hôte (timer de renouvellement ACME) | Certificat Let's Encrypt DNS-01 pour un nom résolu uniquement sur le tailnet. |
| Rendu MCP App | Browser / Client (iframe claude.ai) | API / Backend (ressource `ui://`) | Le serveur ne fait que servir le HTML et les outils `visibility`. |
| Sonde de joignabilité | Service externe (SaaS) | — | Pas de workflow vers le homelab (D-13/D-16 phase 1). |

## Standard Stack

### Core

Versions lues sur le registre npm cette session (`npm view … time`). Politique du dépôt : `pnpm-workspace.yaml` impose `minimumReleaseAge: 10080` (7 j, strict) ; `quality/thresholds.json` impose `"supplyChain": { "minimumReleaseAgeMinutes": 10080, "packageMinAgeDays": 30 }` (le garde de dépendances mesure l'âge de **création du paquet**, pas de la version).

| Library | Version cible | Publiée | Éligible au 2026-11-25 ? | Purpose |
|---------|--------------|---------|--------------------------|---------|
| `oidc-provider` | **9.15.1** (si installation ≥ 2026-11-27) sinon **9.15.0** (2026-11-13) | 2026-11-20 / 2026-11-13 | 9.15.1 : **non** avant 2026-11-27T11:55Z ; 9.15.0 : oui | AS OAuth 2.1 embarqué. 9.15.0 corrige « default refresh token policies », 9.15.1 « validate refresh token resources before rotation » (CHANGELOG lu) : préférer 9.15.1. Épingler **exactement** (CIMD expérimental : `ack: 'draft-03'`, le constructeur lève une erreur si le brouillon change). |
| `@simplewebauthn/server` | 14.1.0 | 2026-11-06 | oui | Cérémonies WebAuthn serveur. `requireUserVerification` vaut `true` par défaut. |
| `@simplewebauthn/browser` | 14.0.0 | 2026-09-02 | oui | Bundle UMD `dist/bundle/index.umd.min.js` servi comme ressource statique. |
| `@modelcontextprotocol/server` | 2.4.0 | 2026-10-23 | oui | `McpServer`, `createMcpHandler`, `registerTool`. |
| `@modelcontextprotocol/express` | 2.0.2 | 2026-10-02 | oui | `requireBearerAuth` (propage `expectedResource` dès 2.0.2), `hostHeaderValidation`. |
| `@modelcontextprotocol/node` | 2.1.2 | 2026-10-23 | oui | `toNodeHandler`. Dépend de `hono` + `@hono/node-server` (transitifs). |
| `@modelcontextprotocol/core` | 2.4.0 | 2026-10-23 | oui | Pair non optionnel de `ext-apps` ; à déclarer explicitement. |
| `express` | 5.3.0 | 2026-10-09 | oui | HTTP (chemin documenté par le SDK). |
| `jose` | 6.2.17 (6.2.18 éligible dès 2026-11-25T21:41Z) | 2026-11-09 / 11-18 | 6.2.17 oui | Vérification JWT côté RS (`jwtVerify`, `createLocalJWKSet`) ; `oidc-provider` exige `^6.2.17`. |
| `zod` | 4.6.7 | 2026-10-12 | oui | Schémas I/O (peer SDK `^4.2.0`). |
| `helmet` | 8.3.0 | 2026-07-12 | oui | En-têtes + CSP à nonce. |
| `express-rate-limit` | 8.7.4 (8.7.5 éligible dès 2026-11-25T23:02Z) | 2026-11-09 / 11-18 | 8.7.4 oui | Limites sur `/token`, interaction, login admin. |
| `@t3-oss/env-core` | 0.13.11 | 2026-03-22 | oui | Config validée (seul lecteur de `process.env`, dans `src/config/**`). |
| `pino` | 10.4.0 | 2026-10-02 | oui | Logs JSON avec `redact`. |

### Supporting (dev, tests, spike)

| Library | Version | Publiée | Purpose |
|---------|---------|---------|---------|
| `@types/oidc-provider` | **9.13.1** (2026-10-29) ; 9.15.0 est du 2026-11-25 donc éligible seulement le 2026-12-02 | | Types (le paquet `oidc-provider` n'embarque aucun `.d.ts`, vérifié) ; 9.13.1 contient déjà `clientIdMetadataDocument` et `totalLifetime()`. |
| `@types/express` | 5.0.6 | 2025-12-01 | Types Express 5. |
| `@modelcontextprotocol/client` | 2.4.0 | 2026-10-23 | Tests de contrat in-process (`handler.fetch` comme `fetch` du transport) et snapshot `tools/list`. |
| `@modelcontextprotocol/ext-apps` | 2.0.4 | 2026-10-27 | `registerAppTool`, `registerAppResource`, `App` (côté UI). `react`/`react-dom`/`server` y sont des pairs **optionnels**. |
| `vite` + `vite-plugin-singlefile` | 8.3.8 (2026-11-11) + 2.3.4 (2026-10-17) | | Bundle HTML unique du spike. |
| `kysely-codegen` | 0.20.0 | 2026-02-16 | Types générés depuis le schéma réel (recommandé, voir Pattern 8). |

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `tsdown` + `tsx` (CLAUDE.md § 3.1) | **Type-stripping natif de Node 26** : `node src/main.ts` | Retenu : `package.json` utilise déjà `"quality": "node quality/run.ts"` et `tsconfig` pose `"erasableSyntaxOnly": true` ; supprime deux dépendances et une étape de build. |
| `@modelcontextprotocol/inspector` en e2e | Client scripté Vitest (`fetch` + authentificateur virtuel Node) | Inspector est lourd ; le script rejoue le même flux et reste dans la gate. Inspector reste un outil manuel (`npx`, hors dépôt). |
| `csrf-csrf` | Challenge WebAuthn lié à l'acte (step-up) + `Origin`/`Sec-Fetch-Site` + cookie `SameSite=Strict` | Le challenge à usage unique lié à l'action joue le rôle du jeton CSRF ; évite une dépendance (`csrf-csrf` est en outre signalé SUS par le seam). |
| Playwright (authentificateur virtuel CDP) | Authentificateur logiciel ES256 + attestation `none` dans `test/support/` | Environ 100 lignes en test seulement ; pas de navigateur dans la CI. Playwright reste un repli. |
| `@simplewebauthn/browser` | API native `PublicKeyCredential.parseCreationOptionsFromJSON` | Évite une dépendance mais exige Chrome 129 / Safari 18.4 / Firefox 119 ([ASSUMED]) ; garder la bibliothèque. |

**Installation (patch de gate, appliqué par l'humain — `package.json` et `pnpm-lock.yaml` sont protégés) :**
```bash
pnpm add --save-exact oidc-provider@9.15.0 @simplewebauthn/server@14.1.0 @simplewebauthn/browser@14.0.0 \
  @modelcontextprotocol/server@2.4.0 @modelcontextprotocol/express@2.0.2 @modelcontextprotocol/node@2.1.2 \
  @modelcontextprotocol/core@2.4.0 @modelcontextprotocol/ext-apps@2.0.4 \
  express@5.3.0 jose@6.2.17 zod@4.6.7 helmet@8.3.0 express-rate-limit@8.7.4 @t3-oss/env-core@0.13.11 pino@10.4.0
pnpm add --save-exact --save-dev @types/oidc-provider@9.13.1 @types/express@5.0.6 \
  @modelcontextprotocol/client@2.4.0 vite@8.3.8 vite-plugin-singlefile@2.3.4 kysely-codegen@0.20.0
# Repli si une version cible n'a pas 7 jours : laisser pnpm résoudre la plus récente éligible (minimumReleaseAgeStrict: true).
```

**Version verification :** `npm view <pkg> time --json` exécuté pour chaque paquet cette session (dates ci-dessus). Les versions de CLAUDE.md § 3 sont toutes confirmées existantes ; seuls `oidc-provider` 9.15.1, `jose` 6.2.18, `express-rate-limit` 8.7.5 et `@types/oidc-provider` 9.15.0 ne passent pas encore le délai de 7 jours.

## Package Legitimacy Audit

Seam `gsd-tools query package-legitimacy check --ecosystem npm …` exécuté cette session. Aucun `SLOP`. Les `SUS` ci-dessous sont tous « too-new » (version publiée il y a moins de 30 j ou « downloads inconnus »), pas des paquets suspects : ce sont des paquets de 5 à 15 ans ou des paquets officiels `@modelcontextprotocol/*` (créés 2025-12 à 2026-06). Aucun `postinstall` (`npm view … scripts.postinstall` vide pour `oidc-provider`, `@simplewebauthn/server`, `ext-apps`, `jose`, `express-rate-limit`, `vite`). Comme tout ajout de dépendance passe déjà par le label humain `deps-approved` (garde de dépendances), le `checkpoint:human-verify` exigé pour un `SUS` est **structurellement présent** : le plan 0 doit le rendre explicite.

| Package | Registry | Âge du paquet | Downloads/sem. | Source | Verdict | Disposition |
|---------|----------|---------------|----------------|--------|---------|-------------|
| oidc-provider | npm | 10 ans | 1,67 M | github.com/panva/node-oidc-provider | SUS (too-new, version 5 j) | Approuvé après `deps-approved` ; installer 9.15.0 avant le 2026-11-27 |
| @simplewebauthn/server | npm | 6 ans | 12,5 M | github.com/MasterKale/SimpleWebAuthn | SUS (too-new, 19 j) | Approuvé après `deps-approved` |
| @simplewebauthn/browser | npm | 6 ans | 11,9 M | idem | OK | Approuvé |
| @modelcontextprotocol/server, express, node, client, core | npm | 5–8 mois | 2,7–44 M | github.com/modelcontextprotocol/typescript-sdk | OK | Approuvé |
| @modelcontextprotocol/ext-apps | npm | 11 mois | 11,5 M | github.com/modelcontextprotocol/ext-apps | SUS (too-new, 29 j) | Approuvé après `deps-approved` |
| express, helmet, zod, pino, @t3-oss/env-core | npm | 3–16 ans | 6–470 M | dépôts publics | OK | Approuvé |
| jose | npm | 12 ans | 242 M | github.com/panva/jose | SUS (6.2.18 trop récente) | Épingler 6.2.17 |
| express-rate-limit | npm | 12 ans | 101 M | dépôt public | SUS (8.7.5 trop récente) | Épingler 8.7.4 |
| vite, vite-plugin-singlefile | npm | 4–6 ans | 4–285 M | dépôts publics | SUS (vite 8.3.8 : 14 j) / OK | Dev seulement |
| kysely-codegen | npm | — | 2,9 M | dépôt public | OK | Dev seulement |
| hono, @hono/node-server, koa, cors, @peculiar/*, reflect-metadata | npm (transitifs) | 4–16 ans | > 100 M | dépôts publics | SUS (too-new) pour hono/koa | Transitifs : pnpm choisit une version éligible ; `strictDepBuilds` bloque tout script de build |

**Packages removed due to [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** oidc-provider, @simplewebauthn/server, @modelcontextprotocol/ext-apps, jose, express-rate-limit, vite (+ transitifs hono, koa) — raison unique « version récente » ; le plan 0 contient le `checkpoint:human-verify` (revue du diff de lockfile + label `deps-approved`).

*Aucun paquet de cette liste n'est découvert par recherche web seule : les noms viennent de `.claude/CLAUDE.md` (stack verrouillée) et de leurs pages officielles.* Le seul nom ajouté par cette recherche est `@types/oidc-provider` (référencé par la documentation de `oidc-provider`, 5 ans, 1,09 M/sem., `SUS` too-new pour la 9.15.0, d'où 9.13.1).

## Architecture Patterns

### System Architecture Diagram

```
 claude.ai (Anthropic egress 160.79.104.0/21, 153.61.208.0/20)         Navigateur du membre (passkey)
        │ HTTPS                                                              │ HTTPS
        ▼                                                                    ▼
 ┌───────────────── Cloudflare (DNS proxié prosperity.<domaine>, TLS terminé) ─────────────────┐
 │  WAF/Bot : exception Anthropic ; pas d'Access ; pas de 3xx                                   │
 └──────────────────────────────────────┬──────────────────────────────────────────────────────┘
                                        │ tunnel sortant (cloudflared)
 kfzserver ── Podman rootless / Quadlet ┼───────────────────────────────────────────────────────
   ┌─ pod "prosperity" ─────────────────▼───────────────┐      ┌─ postgres:18.7 (digest) ─┐
   │ cloudflared : ingress par chemin (regex ancrés)    │      │ volume /var/lib/postgresql│
   │   ^/mcp$ │ OAuth │ interaction │ .well-known │ 404 │      │ réseau interne           │
   │              │ http://127.0.0.1:3000               │      └────────────▲─────────────┘
   │  ┌───────────▼───────────── app (node src/main.ts) ──────────────────┐ │ pg (rôle prosperity_app)
   │  │ Écoute PUBLIQUE 127.0.0.1:3000                                    │ │
   │  │  allowlist de routes (miroir de l'ingress, testée)                │ │
   │  │  1. /mcp : requireBearerAuth → verifier(jose+DB) → createMcpHandler│─┘
   │  │            → defineTool(principal) → application → DB             │
   │  │  2. /.well-known/oauth-protected-resource[/mcp] (PRM)             │
   │  │  3. provider.callback() : /authorize /token /jwks /.well-known/*  │
   │  │  4. /interaction/:uid… (login passkey, invitation, consentement)  │
   │  │ Écoute ADMIN 0.0.0.0:8443 dans le pod, publiée sur l'IP tailnet   │
   │  │  https admin.prosperity.<domaine>:8443 (cert DNS-01), step-up WebAuthn│
   │  └────────────────────────────────────────────────────────────────────┘
   └──────────────────────────────────────────────────────────────────────┘
 Shell de kfzserver : `podman exec` → src/cli/issue-reattachment-link.ts (D-13, audité)
 Hors machine : UptimeRobot → GET PRM / 5 min ; script de diagnostic lancé depuis l'extérieur (D-05)
```

Flux principal : `POST /mcp` sans jeton → 401 + `WWW-Authenticate: Bearer … resource_metadata="…", scope="…"` → Claude lit la PRM → lit les métadonnées AS → ouvre `/authorize` avec son CIMD → login passkey (ou invitation) → consentement → code → `/token` (JWT d'accès, refresh rotatif) → `POST /mcp` avec le jeton → le vérifieur contrôle signature/aud/iss puis relit le membre en base → `Principal` → outil.

### Recommended Project Structure

La disposition respecte `quality/layout.json` (lu verbatim) : `"mcp": "^src/mcp/"`, `"dto": ["src/mcp/contracts/**"]`, `"clock": ["src/shared/clock.ts"]`, `"config": ["src/config/**"]` et `"dbAllowedFrom": "^src/(modules/[^/]+/adapters/db|composition|worker)/"` — **`src/db` n'est importable que depuis `modules/*/adapters/db`, `composition` et `worker`** : l'adaptateur Postgres d'`oidc-provider` vit donc dans `src/modules/identity/adapters/db/`, pas dans `src/oauth/`.

```
src/
├── main.ts                         # node src/main.ts : charge la config, compose, démarre les 2 écoutes
├── config/index.ts                 # @t3-oss/env-core ; URL canoniques dérivées (seul lecteur de process.env)
├── shared/clock.ts                 # Clock { now(): Temporal.Instant ; toDate(): Date } — seul fichier autorisé à parler à Date
├── composition/                    # câblage (importe tout, importé par personne)
├── modules/identity/
│   ├── domain/                     # PUR : règles d'invitation/rattachement, rôles, dernier admin, format des codes
│   ├── application/                # services + ports (MemberRepo, InvitationRepo…), resolveActivePrincipal, getHouseholdContext
│   ├── adapters/db/                # Kysely : dépôts, OidcPayloadStore (adapter oidc-provider), WebauthnChallengeStore
│   └── public.ts                   # seule surface importable par oauth/web/mcp
├── oauth/                          # createProvider(), politique d'interaction, token-verifier.ts (jose)
├── web/                            # public-routes.ts (SOURCE de l'allowlist), public-app.ts, admin-app.ts, html.ts, pages/, assets
├── mcp/
│   ├── define-tool.ts              # seul appelant autorisé de server.registerTool (règle Semgrep)
│   ├── server.ts                   # factory McpServer par requête ; auth-gate.ts ; prm.ts
│   ├── tools/get-household-context.ts
│   ├── contracts/household-context.ts   # schémas zod = source des outputSchema
│   └── ui/spike.ts                 # ressource ui:// + outils spike_* (derrière MCP_APPS_SPIKE)
├── cli/                            # issue-reattachment-link.ts · migrate.ts · diagnose.ts
└── ops/diagnostic/                 # contrôles purs injectables (fetch, resolve4) : testables sans réseau
db/migrations/0002_identity.sql  0003_oidc_payloads.sql
deploy/                             # Quadlet, cloudflared/config.yml, timer de certificat (chemin PROTÉGÉ)
test/contract/tools-list.snapshot.json   # à ajouter aux chemins protégés
test/support/virtual-authenticator.ts    # authentificateur WebAuthn logiciel pour l'e2e
ui/spike/index.html + main.js            # UI du spike (JS pur, hors tsc/eslint TS)
```

### Pattern 0: Plan 0 — patch de gate appliqué par l'humain (prérequis)

**What :** `quality/protected-paths.json` contient, vérifiés verbatim : `"package.json"`, `"pnpm-workspace.yaml"`, `"pnpm-lock.yaml"`, `"**/tsconfig*.json"`, `"**/vitest.config.*"`, `"knip.*"`, `".dependency-cruiser*"`, `"semgrep/**"`, `"Containerfile"`, `"deploy/**"`, `"quality/**"`, `".github/**"`, `"**/CODEOWNERS"`. L'agent prépare les patchs ; l'humain les applique (`PROSPERITY_HUMAN_GATE_EDIT`), pose `deps-approved` et `gate-change-approved`. À regrouper **en une seule PR de gate** avant le code :
1. Dépendances de § Standard Stack (+ scripts `start`, `build:ui`, `codegen`). `strictDepBuilds: true` : si pnpm signale un script de build non approuvé, l'humain ajoute `allowBuilds: <paquet>: false`.
2. `knip.json` : entrées `src/main.ts`, `src/cli/*.ts`, `test/support/*.ts` (sinon « fichier inutilisé »).
3. `quality/protected-paths.json` : ajouter `test/contract/**` (UI-09 : un agent ne doit pas pouvoir régénérer le snapshot ; relecture humaine) et l'entrée `.github/CODEOWNERS` correspondante.
4. `semgrep/prosperity.yml` : rien d'obligatoire ; la règle `prosperity.tool-handler-without-principal` impose le patron `defineTool(NAME, CFG, async (principal: Principal, …) => …)` (cité en Pattern 5). Optionnel : règle interdisant `memberId|member_id|userId` dans un `inputSchema`.
5. `tsconfig.json`, `vitest.config.ts`, `.dependency-cruiser.cjs`, `eslint.config.mjs` : **pas de changement nécessaire** si l'UI du spike reste en JavaScript pur hors `src/` et si les nouveaux dossiers sont `src/oauth`, `src/web`, `src/cli`, `src/ops` (`db-access-restricted` les empêche déjà d'importer `src/db`).
6. `Containerfile`, `deploy/**` : patch produit plus tard (Wave déploiement), même procédure.

**Why :** sans ce plan 0, chaque plan suivant échoue à la gate (`dependency-added` sans label, fichiers inutilisés par knip).

### Pattern 1: Configuration d'`oidc-provider` (Koa) montée dans Express 5

**What :** un seul `Provider` ; **issuer = `https://prosperity.<domaine>` sans chemin** (comparaison d'`issuer` stricte par Claude) ; monté **en dernier** (`app.use(provider.callback())`) après les routes Express, **sans analyseur de corps en amont** : le provider lit lui-même le corps (limite 56 Kio) et n'accepte `req.body` que de mauvaise grâce (`selective_body.js`, avertissement « already parsed request body »). `express.json()` ne s'applique qu'à `/mcp` ; `express.urlencoded()` seulement aux routes d'interaction qui en ont besoin.

**Faits vérifiés dans le code publié 9.15.1 (`lib/`) :**
- La découverte émet `authorization_response_iss_parameter_supported: true`, `code_challenge_methods_supported: ['S256']`, `client_id_metadata_document_supported: true` (si CIMD actif), `token_endpoint_auth_methods_supported: [...configuration.clientAuthMethods]` ; `registration_endpoint` seulement si `features.registration.enabled` (défaut `false`). Les deux chemins `/.well-known/oauth-authorization-server` et `/.well-known/openid-configuration` sont servis par le provider (`initialize_app.js`).
- `urlFor()` construit les URL à partir de l'`issuer` configuré (pas du `Host`) ; `provider.proxy = true` reste nécessaire pour que Koa pose des cookies `Secure` derrière `cloudflared` (HTTP vers l'origine).
- Activés **par défaut** et à désactiver : `devInteractions`, `userinfo`, `rpInitiatedLogout`, `dPoP`, `pushedAuthorizationRequests` (liste lue dans `defaults.js`). `clientAuthMethods` par défaut inclut les secrets : restreindre à `['none']`.
- PKCE : `pkceRequired` vaut `true` pour tout client `none`.
- Un client CIMD voit ses `grant_types`/`response_types` **filtrés** (pas invalidés) sur les valeurs supportées : le grant `urn:ietf:params:oauth:grant-type:jwt-bearer` du document de claude.ai est écarté sans erreur (`client_schema.js`, branche `#cimd`).
- Le fetch CIMD refuse les redirections (`redirect: 'manual'`), exige un statut 200, un `client_id` identique à l'URL, une URL `https` sans fragment ni identifiants ; `allowFetch` n'est appelé qu'en cas d'absence du cache (LRU 100 entrées, 30 s à 24 h), `allowClient` à **chaque** usage.
- JWT d'accès : en-tête `typ: 'at+jwt'`, claims `jti, sub (= accountId), iat, exp, scope, client_id, iss, aud` (`formats/jwt.js`) ; `aud` = indicateur de ressource par défaut.
- Réutilisation d'un refresh token déjà consommé : le jeton est détruit **et le grant entier révoqué**, erreur `invalid_grant` ; pas de période de grâce (`grants/refresh_token.js`). `findAccount` est rappelé au refresh : retourner `undefined` pour un membre `revoked` ajoute une couche à CONN-07.
- `issueRefreshToken` par défaut exige `offline_access`, or `checkScope` **retire `offline_access` sauf `prompt=consent`** : **sans surcharge, Claude n'obtient jamais de refresh token** (piège n° 2).

**Configuration prescrite (squelette ; clés vérifiées dans README/`defaults.js`, valeurs de TTL = recommandations) :**
```ts
import Provider, { errors, interactionPolicy } from 'oidc-provider';
import type { Configuration } from 'oidc-provider';

const IDLE = 30 * 24 * 3600;           // D-14 : 30 jours d'inactivité
const ABSOLUTE = 90 * 24 * 3600;       // D-14 : plafond absolu

const configuration: Configuration = {
  adapter: PostgresOidcAdapter,                          // Pattern 8
  clients: [{                                             // client statique « filet »
    client_id: 'claude-web', token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'],
  }],
  clientAuthMethods: ['none'],
  scopes: ['openid'],                                     // [ASSUMED] : pas d'offline_access annoncé
  routes: { authorization: '/authorize' },
  jwks: { keys: [signingPrivateJwk] },                    // ES256, secret Podman
  cookies: { keys: cookieKeys, long: { httpOnly: true, sameSite: 'lax', secure: true },
             short: { httpOnly: true, sameSite: 'lax', secure: true } },
  clientDefaults: { id_token_signed_response_alg: 'ES256' },   // [ASSUMED] clé ES256 seule
  features: {
    devInteractions: { enabled: false }, userinfo: { enabled: false },
    rpInitiatedLogout: { enabled: false }, dPoP: { enabled: false },
    pushedAuthorizationRequests: { enabled: false },
    registration: { enabled: false },                      // DCR refusé (CONN-03)
    revocation: { enabled: true },
    clientIdMetadataDocument: { enabled: true, ack: 'draft-03', allowFetch, allowClient, cacheDuration: { min: 60, max: 3600 } },
    resourceIndicators: { enabled: true, defaultResource: async () => MCP_URL, useGrantedResource: async () => true,
      getResourceServerInfo: async (_ctx, indicator) => {
        if (indicator !== MCP_URL) throw new errors.InvalidTarget();
        return { scope: 'household:read household:write', audience: MCP_URL, accessTokenFormat: 'jwt',
                 accessTokenTTL: 900, jwt: { sign: { alg: 'ES256' } } };
      } },
  },
  ttl: {
    AccessToken: 900,                                      // 15 min
    Grant: ABSOLUTE,                                       // sinon le grant (14 j par défaut) tue le refresh
    Session: 15 * 60, Interaction: 10 * 60,
    RefreshToken: (_ctx, token) => Math.max(1, Math.min(IDLE, ABSOLUTE - token.totalLifetime())),
  },
  issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed('refresh_token'),
  rotateRefreshToken: true,
  expiresWithSession: async () => false,                   // jetons indépendants de la session (D-15)
  findAccount: async (_ctx, id) => principals.findActive(id),   // undefined si révoqué
  loadExistingGrant: async (ctx) => findMemorizedGrant(ctx),     // D-09 : consentement mémorisé (compte, client)
  interactions: { url: async (_ctx, i) => `/interaction/${i.uid}`, policy },
};
const provider = new Provider(ISSUER, configuration);
provider.proxy = true;
```
`allowFetch(ctx, clientId)` : `URL.parse(clientId)` → autoriser seulement `protocol === 'https:'`, `port === ''`, `hostname` ∈ {`claude.ai`, `claude.com`}. `allowClient(ctx, client)` : défense en profondeur, `client.redirectUris` ⊆ {les deux callbacks hébergés} (loopback Claude Code hors périmètre, voir Pitfall 6). Ne **pas** coder l'URL complète du document : le document existe bien (`https://claude.ai/oauth/mcp-oauth-client-metadata`, `curl` cette session : `redirect_uris: ["https://claude.ai/api/mcp/auth_callback"]`, `token_endpoint_auth_method: "none"`) mais Anthropic ne la documente pas comme identifiant du client hébergé ; le spike observe l'identifiant réel dans les journaux d'`/authorize`.

**TTL de refresh (D-14) :** `token.totalLifetime()` vaut `epochTime() - iiat` (lu dans `refresh_token.js`) et `iiat` est recopié à la rotation : la formule ci-dessus donne 30 j glissants plafonnés à 90 j depuis la toute première émission.

### Pattern 2: Flux d'interaction (passkey, invitation, consentement)

**Politique** (`interactionPolicy.base()` ; API `get/remove/add` et `checks.add` lue dans le README) : ajouter au prompt `login` une `Check` `passkey_each_authorization` qui retourne `Check.REQUEST_PROMPT` sauf si `ctx.oidc.result?.login` est présent (même motif que le check `max_age` du provider). Avec `login: { accountId, remember: false }` le cookie de session est transitoire (`transient: !remember` dans `resume.js`) : D-15 satisfait.

**Routes (toutes sous `/interaction/:uid…` : le cookie `_interaction` est limité à ce chemin) :**

| Route | Rôle |
|-------|------|
| `GET /interaction/:uid` | `provider.interactionDetails(req, res)` ; `prompt.name` = `login` → écran à deux choix (« Se connecter avec une passkey », « J'ai une invitation ») ; `consent` → écran de consentement |
| `POST …/passkey/options` | `generateAuthenticationOptions({ rpID, userVerification: 'required' })` sans `allowCredentials` (identifiants découvrables) ; challenge stocké (table, TTL 5 min, usage unique) |
| `POST …/passkey/verify` | retrouve la passkey par `response.id`, refuse membre `revoked`/passkey désactivée, `verifyAuthenticationResponse` (`requireUserVerification` vaut `true`), met à jour le compteur, puis `provider.interactionResult(req, res, { login: { accountId, remember: false } })` → JSON `{ redirectTo }` |
| `POST …/code/check` | un champ unique accepte invitation **ou** lien de rattachement (préfixe de type) ; contrôle non consommant ; renvoie les options d'enrôlement (`userID` = UUID du membre, `authenticatorSelection: { residentKey: 'required', userVerification: 'required' }`, `excludeCredentials` = passkeys existantes) |
| `POST …/code/register` | `verifyRegistrationResponse`, puis **une transaction** : consommation atomique du code, création du membre (invitation) ou ajout de passkey (rattachement), audit ; puis `interactionResult({ login … })` |
| `POST …/consent` | crée/complète le `Grant` comme dans l'exemple officiel (`addResourceScope(indicator, scopes)` pour chaque `missingResourceScopes`), puis `interactionResult({ consent: { grantId } }, { mergeWithLastSubmission: true })` |

**Pourquoi `interactionResult` + JSON plutôt que `interactionFinished` :** `interactionResult` (vérifié, `provider.js`) renvoie `returnTo` (`/authorize/:uid`, même origine) sans écrire la réponse ; la page navigue avec `location.assign`. Une soumission `<form>` classique ferait suivre au navigateur une redirection vers `claude.ai` : la directive CSP `form-action 'self'` la bloquerait (Chrome applique `form-action` aux redirections).

**Consentement mémorisé (D-09) :** `loadExistingGrant` cherche en base un `Grant` non expiré `(account_id, client_id)` dont les scopes couvrent la demande (colonnes `account_id`/`client_id` extraites du payload par l'adaptateur) ; sinon l'écran s'affiche. Il montre `new URL(client.clientId).hostname` pour un client CIMD, le hostname des `redirectUris` pour le client statique, **jamais `client_name`**, et les scopes demandés.

**Invitation atomique :**
```sql
UPDATE prosperity.invitations
   SET consumed_at = $now, consumed_by = $member_id
 WHERE code_hash = $hash AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > $now
RETURNING id;   -- 0 ligne ⇒ refus (expirée, révoquée ou déjà consommée)
```
`$now` vient du `Clock` (jamais `now()` SQL), pour des tests déterministes. Code : 16 caractères Crockford base32 (80 bits) tirés de `crypto.randomBytes`, préfixe de type (`INV-` / `ATT-`), stocké en SHA-256 (entropie suffisante : pas d'Argon2 sur ce chemin) ; limiteur de débit sur `/code/check`.

### Pattern 3: Serveur de ressources MCP (gate, PRM, `Principal`)

**Gate (`@modelcontextprotocol/express`, doc lue) :**
```ts
const auth = requireBearerAuth({
  verifier,                                           // Pattern 3 ci-dessous
  requiredScopes: ['household:read', 'household:write'],
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(MCP_URL_OBJECT),
  expectedResource: MCP_URL_OBJECT,                   // exige @modelcontextprotocol/express ≥ 2.0.2
});
app.all('/mcp', hostHeaderValidation([publicHostname]), express.json({ limit: '256kb' }), auth,
        (req, res) => void node(req, res, req.body));
```
Code source lu (`bearerAuth`) : le défi est `Bearer error="invalid_token", error_description="…", scope="<requiredScopes>", resource_metadata="<url>"` (donc `scope` présent dans le 401 : Claude ne demande que ces scopes) ; un jeton sans `exp` est refusé ; `expectedResource` compare en ignorant un `/` final et le fragment. Mettre `requiredScopes` des deux scopes force le `scope=` du 401 à les lister (Claude ne demande alors pas « tous les `scopes_supported` »).

**Ne pas utiliser `createMcpExpressApp`** pour toute l'app (il installe `express.json()` partout et ne valide que des hôtes locaux par défaut) : utiliser `express()` + `hostHeaderValidation([hôte public])` (exporté par le paquet) ; `host: '0.0.0.0'` n'est pas nécessaire puisqu'on n'appelle pas la fabrique.

**PRM :** ne pas monter `mcpAuthMetadataRouter` (il sert en plus un miroir de `/.well-known/oauth-authorization-server` qui masquerait celui du provider). Appeler `buildOAuthProtectedResourceMetadata({ oauthMetadata: { issuer, … }, resourceServerUrl: MCP_URL_OBJECT, scopesSupported, resourceName })` (fonction pure, source lue : `resource = resourceServerUrl.href`, `authorization_servers = [oauthMetadata.issuer]`) et la servir en `GET` sur `/.well-known/oauth-protected-resource/mcp` **et** `/.well-known/oauth-protected-resource`. `MCP_URL` sans slash final : `new URL('https://h/mcp').href` ne rajoute rien.

**Vérifieur (jose) + statut relu en base (CONN-07) :**
```ts
const keys = createLocalJWKSet(publicJwks);   // mêmes clés que le provider ; kid = empreinte RFC 7638 (calculateKid du provider)
const verifier: OAuthTokenVerifier = {
  async verifyAccessToken(token) {
    const { payload } = await jwtVerify(token, keys, { issuer: ISSUER, audience: MCP_URL, algorithms: ['ES256'],
      typ: 'at+jwt', currentDate: clock.toDate() }).catch(() => { throw new OAuthError(OAuthErrorCode.InvalidToken, 'jeton invalide'); });
    const claims = AccessClaims.parse(payload);                    // zod : sub uuid, scope, exp, client_id
    const principal = await principals.findActive(claims.sub);     // relu en base À CHAQUE requête
    if (principal === undefined) throw new OAuthError(OAuthErrorCode.InvalidToken, 'membre inactif');
    return { token, clientId: claims.client_id, scopes: claims.scope.split(' '), expiresAt: claims.exp,
             resource: new URL(MCP_URL), extra: { principal } };
  },
};
```
Le refus d'un membre révoqué est donc un **401** (Claude relance l'autorisation, qui échoue au login) et non une erreur d'outil. `AuthInfo.extra` est un `Record<string, unknown>` : `defineTool` re-valide `extra['principal']` avec un schéma zod (pas d'assertion `as`, interdite par la gate).

**Transport sans état :** `createMcpHandler(({ authInfo }) => buildServer(deps, authInfo), { responseMode: 'json' })` ; `legacy: 'stateless'` est le défaut (doc lue) ; un `GET`/`DELETE` legacy reçoit `405`, ce qui est conforme. `responseMode: 'json'` évite tout SSE à travers le tunnel (aucune notification n'est émise).

### Pattern 4: Deux applications Express, allowlist unique

- **App publique** (`127.0.0.1:3000` dans le pod) : `trust proxy` = 1 (cloudflared est le seul pair), `helmet` avec CSP à nonce, `Cache-Control: no-store, no-transform` sur les pages HTML (évite que Cloudflare réécrive le HTML : [ASSUMED], vérifié par le diagnostic), puis `publicRouteGuard` (404 hors allowlist) **avant** toute route et avant le provider.
- **App d'admin** (autre `express()`, autre écouteur HTTPS) : `hostHeaderValidation(['admin.prosperity.<domaine>'])`, n'enregistre **aucune** route MCP ni OAuth. Un test vérifie que chaque application renvoie 404 sur les routes de l'autre.
- **Source unique de l'allowlist** : `src/web/public-routes.ts` liste `{ methods, expressPattern, cloudflaredPath }`. Un générateur produit `deploy/cloudflared/config.yml`; **le test D-03** compare la sortie du générateur au fichier committé (chaîne identique, sans parseur YAML) **et** évalue chaque regex `path` générée (syntaxe RE2 seulement : ancres, classes, alternances) contre un corpus de chemins sondes en exigeant le même verdict que le garde applicatif. Toute nouvelle route publique modifie `deploy/**` donc exige `gate-change-approved` : c'est voulu.

### Pattern 5: `defineTool`, contrat `get_household_context`, snapshot UI-09

**Règles de la gate à respecter (lues verbatim dans `semgrep/prosperity.yml`)** : `prosperity.tool-handler-without-principal` (chemins `**/mcp/tools/**`) rejette tout `defineTool($NAME, $CFG, async (…) => …)` dont le premier paramètre n'est pas annoté `Principal` (`pattern-not: "defineTool($NAME, $CFG, async ($P: Principal, ...) => { ... })"`) ; `prosperity.raw-registertool` interdit `$S.registerTool(...)` hors `**/mcp/define-tool.ts`. L'enveloppe `defineTool` n'existe pas encore : **la créer dans cette phase**, `registerAppTool` (ext-apps) passant par une variante `defineAppTool` du même fichier.

**Enveloppe :** `defineTool(name, { title, description, inputSchema, outputSchema, annotations }, handler)` ; annotations obligatoires (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) ; l'enveloppe lit `ctx.http?.authInfo?.extra['principal']`, le parse (zod), appelle `handler(principal, input)`, renvoie `content` (texte JSON) **et** `structuredContent` validé par `outputSchema`.

**Contrat D-16 (forme additive) :**
```ts
export const HouseholdContext = z.object({
  member: z.object({ id: z.uuid(), display_name: z.string(), email: z.string(), role: z.enum(['admin', 'member']) }),
  household: z.object({ name: z.string(), currency: z.literal('EUR') }),
  other_members: z.array(z.object({ display_name: z.string() })),     // ni email ni rôle
  preferences: z.object({ locale: z.string(), timezone: z.string() }), // défauts proposés : fr-FR, Europe/Paris
  accounts: z.array(z.object({ id: z.uuid(), name: z.string() })),     // [] jusqu'à la phase 3
  write_policy: z.object({ status: z.literal('not_configured') }),     // phase 5 : champs optionnels ajoutés
});
```
Évolution additive prévue : phase 3 ajoute des champs **optionnels** à `accounts[]` ; phase 5 élargit l'énumération de `status` et ajoute des champs optionnels (`mode`, `rules`). Ne jamais utiliser `null`/booléen pour « non configurée », ne jamais retirer/renommer un champ, ne pas utiliser `.strict()` sur les sorties. Annotations : `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`. Un seul outil (`get_household_context`) : ne pas dupliquer `whoami`.

**Tests UI-09 (Vitest + `@modelcontextprotocol/client`, motif lu dans la doc de test) :** client **en ère legacy (défaut)**, car claude.ai parle 2025 ; `new StreamableHTTPClientTransport(url, { fetch: (u, init) => handler.fetch(new Request(u, init), { authInfo }) })` ; (1) snapshot trié de `tools/list` (noms, descriptions, schémas, annotations, `_meta`) dans `test/contract/tools-list.snapshot.json` ; (2) parcours récursif de chaque `inputSchema` : échec si une propriété se nomme `member`, `user`, `owner`, `principal`, `household` (avec ou sans `_id`/`Id`) ; (3) chaque outil porte ses quatre annotations ; (4) la sortie valide `outputSchema` ; (5) `POST /mcp` sans jeton = HTTP 401 (test HTTP réel, pas in-process). Le fichier de snapshot est un chemin protégé : seul l'humain le met à jour.

### Pattern 6: Déploiement (OPS-01) — Podman rootless + Quadlet + cloudflared

**Unités Quadlet** (options vérifiées dans `podman-systemd.unit(5)` : `Image=` accepte un digest, `Secret=`, `PublishPort=ip:hostPort:containerPort`, `Pod=<name>.pod`, `HealthCmd=`, `ReadOnly=`, `NoNewPrivileges=`, `DropCapability=`, `Network=<x>.network` ; recherche rootless dans `~/.config/containers/systemd/`) :
- `prosperity.network`, `prosperity-pgdata.volume`, `prosperity.pod` (contient `app` et `cloudflared` : ils partagent `127.0.0.1`, donc `service: http://127.0.0.1:3000` et l'app n'écoute que sur loopback pour le public).
- `prosperity-postgres.container` hors du pod (cycle de vie indépendant), **sans aucun `PublishPort`**, `Image=postgres:18.7-trixie@sha256:…`. **Piège PG 18 :** monter le volume sur **`/var/lib/postgresql`** (et non `/var/lib/postgresql/data`) : le `PGDATA` de l'image 18 est `/var/lib/postgresql/18/docker` (docs docker-library, recherche).
- `prosperity-app.container` : `Pod=prosperity.pod`, `ReadOnly=true`, `NoNewPrivileges=true`, `DropCapability=all`, `User` non-root de l'image (`node`), `Secret=…,type=env,target=…`, `HealthCmd=` sur un **troisième écouteur minimal `127.0.0.1:3001` réservé à `/healthz`** (jamais routé par `cloudflared`, absent de l'allowlist D-03 : la santé n'est pas publique ; l'écoute admin en HTTPS avec un certificat au nom d'hôte se prête mal à une sonde interne).
- `prosperity-cloudflared.container` : `Image=docker.io/cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8…` (index multi-arch lu sur Docker Hub le 2026-11-23), `Exec=tunnel --no-autoupdate --config /etc/cloudflared/config.yml run`, secret de credentials monté en fichier.
- **Écoute admin :** `PublishPort=<IP-tailnet>:8443:8443` **sur le `.pod`**, avec `[Service] ExecStartPre=` qui attend l'interface `tailscale0` (une unité utilisateur ne peut pas dépendre de `tailscaled`, unité système). [ASSUMED] : la publication rootless sur une IP précise fonctionne avec `pasta` ; à vérifier sur `kfzserver` (joignable depuis le tailnet, **injoignable depuis le LAN et Internet**). `loginctl enable-linger` pour démarrer au boot.
- Digests : cloudflared `2026.11.2` = `sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6` ; `postgres:18.7-trixie` = `sha256:c699303802144847d238196173655dbbecf7a96aeca1565f2b02eb671a1f0b6b` (tag **reconstruit le 2026-11-24** : `test/global-setup.ts` épingle encore `sha256:eb63372c…`, deux digests valides coexistent) ; `node:26.13.1-trixie` = `sha256:f8e5d4bb28fa55c74f1345166a082a10b7c68f22304350c1ce0d18358ae94996` (mise épingle `node = "26.13.0"` : prendre le tag 26.13.0 et résoudre son digest à l'exécution). Tous lus sur l'API Docker Hub cette session.

**Image (Containerfile, chemin protégé, hadolint bloquant) :** deux étapes ; étape 1 installe pnpm (`npm install -g pnpm@12.18.0`, version de `package.json` : `"packageManager": "pnpm@12.18.0"`) et exécute `pnpm install --frozen-lockfile --prod` ; étape 2 copie `node_modules`, `src/`, `db/migrations/`, `ui` construite ; `USER node` ; `ENTRYPOINT ["node", "src/main.ts"]` — **pas de bundler** : Node 26 retire les types à l'exécution (vérifié : `node t.ts` exécuté ici sans avertissement ; `"erasableSyntaxOnly": true` dans `tsconfig.json`). Un seul `ENTRYPOINT`, la commande de secours D-13 est `podman exec prosperity-app node src/cli/issue-reattachment-link.ts --member <email>`.

**Migrations :** unité one-shot `prosperity-migrate` (`ExecStartPre` de l'app) qui lance `node src/cli/migrate.ts` avec le **rôle de migration** (`migrateToLatest` de `src/db/migrate.ts`, existant) ; le rôle est créé une fois par l'opérateur via `provisionMigrator` (`src/db/provision.ts`, existant) ; mots de passe `prosperity_migrator`/`prosperity_app` en secrets Podman.

**Secrets (aucun dans le dépôt public) :** `BOOTSTRAP_SECRET`, JWKS de signature ES256 (JSON privé), clés de cookies (`cookies.keys`), mots de passe de rôles PG, credentials du tunnel (`<UUID>.json`), jeton DNS Cloudflare du renouvellement ACME. Créés par `podman secret create`.

**`cloudflared` (`deploy/cloudflared/config.yml`, généré depuis l'allowlist) :** la doc officielle lue précise que `path` est une **expression régulière Go (RE2)**, que les règles s'évaluent de haut en bas (première correspondance), que le chemin complet est transmis tel quel et que la dernière règle doit être `service: http_status:404`. **Ancrer toutes les regex** (`^…$`) : `path: /mcp` non ancré correspondrait aussi à `/x/mcp/y`. Sans clé `hostname`, les règles valent pour tout hôte routé vers ce tunnel (un seul : `prosperity.<domaine>` via le CNAME DNS) : **le domaine réel n'apparaît pas dans le dépôt public**.
```yaml
# illustratif — généré par src/web/public-routes.ts ; valider avec `cloudflared tunnel ingress validate`
credentials-file: /etc/cloudflared/credentials.json
ingress:
  - path: ^/mcp$
    service: http://127.0.0.1:3000
  - path: ^/\.well-known/(oauth-protected-resource(/mcp)?|oauth-authorization-server|openid-configuration)$
    service: http://127.0.0.1:3000
  - path: ^/(authorize|token|token/revocation|jwks)$
    service: http://127.0.0.1:3000
  - path: ^/authorize/[A-Za-z0-9_-]+$
    service: http://127.0.0.1:3000
  - path: ^/interaction/[A-Za-z0-9_-]+(/[a-z/_-]+)?$
    service: http://127.0.0.1:3000
  - path: ^/assets/webauthn-browser\.js$
    service: http://127.0.0.1:3000
  - service: http_status:404
```
L'ID du tunnel passe par `run <ID>` (variable d'un `EnvironmentFile` hors dépôt). Création faite une fois par l'humain : `cloudflared tunnel login` → `tunnel create prosperity` → `tunnel route dns prosperity prosperity.<domaine>`. [ASSUMED] : la syntaxe exacte `tunnel:`/`run <ID>` se valide avec `cloudflared tunnel ingress validate` et `cloudflared tunnel ingress rule https://…` sur `kfzserver`.

**Cloudflare (réglages manuels, non versionnables ; à consigner dans un runbook) :**
- Enregistrement `prosperity.<domaine>` : CNAME proxié vers `<ID>.cfargotunnel.com` (donne bien des A IPv4 publics). Aucun Cloudflare Access, aucune règle de redirection.
- **Plage d'egress à autoriser : `160.79.104.0/21` ET `153.61.208.0/20`** (page officielle `platform.claude.com/docs/en/api/ip-addresses` lue cette session ; la page d'authentification de Claude n'en cite encore qu'une). D-02 ne nomme que la première : à corriger.
- **Bot Fight Mode (plan gratuit) ne peut pas être contourné par une règle WAF** (doc Cloudflare : « You cannot bypass or skip Bot Fight Mode using WAF custom rules »). Options : (a) le désactiver sur la zone ; (b) créer des **IP Access Rules « Allow »** : seules les longueurs /16 et /24 existent pour l'IPv4 (doc API Cloudflare), donc 8 règles /24 pour le /21 et 16 règles /24 pour le /20 ; une règle Allow contourne aussi WAF managé et limitation de débit. Recommandation : (b) si la zone héberge d'autres sites, sinon (a).
- Désactiver pour l'hôte : Rocket Loader, Email Obfuscation, Auto Minify (réécrivent le HTML et cassent une CSP à nonce) ; Browser Integrity Check à vérifier. Le diagnostic ne peut pas prouver l'exception Anthropic depuis l'extérieur : seule la connexion réelle de deux comptes claude.ai + les événements de sécurité Cloudflare le prouvent.

**Certificat de l'hôte d'admin :** voir Q1c ; l'IP tailnet publiée dans le DNS public est une information sans portée (non routable). Écoute `https.createServer({ key, cert })` ; rechargement par `server.setSecureContext` à l'événement de renouvellement (ou redémarrage de l'unité par une unité `.path`).

### Pattern 7: Pages d'admin (D-10, D-11, D-13) et bootstrap (FOY-01)

- **Bootstrap sur l'écoute admin uniquement** (donc jamais exposé au public : exigence FOY-01) : `GET/POST /bootstrap` actives seulement si `household` n'existe pas **et** `BOOTSTRAP_SECRET` est défini ; formulaire (secret, nom du foyer, nom affiché, email-étiquette) puis enrôlement de la passkey sur l'origine d'admin ; une transaction insère le foyer (clé primaire fixe : une seconde tentative viole la contrainte), le premier admin, la passkey et l'audit. Comparaison du secret par `timingSafeEqual` sur des condensats SHA-256 (règle Semgrep `non-constant-time-secret-compare`). Après succès le secret est inerte ; retirer le secret Podman.
- **Session d'admin :** connexion par passkey (identifiant découvrable) sur l'origine d'admin ; cookie `__Host-prosperity_admin` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`), ligne serveur hachée, 10 min d'inactivité / 30 min absolues.
- **Step-up par acte (D-11) :** le formulaire d'acte demande des options (`POST /admin/stepup/options` avec `{ action, paramètres }`) ; le serveur stocke `{ nonce, member_id, action, hash(paramètres), expires_at (2 min) }`, génère `generateAuthenticationOptions({ challenge: nonce, allowCredentials: passkeys de l'admin, userVerification: 'required' })` ; le `POST` d'acte joint l'assertion ; le serveur vérifie (origine d'admin, UV) puis consomme le nonce atomiquement et compare le hash des paramètres. Ce défi unique lié à l'action **tient lieu de jeton CSRF** ; ajouter le contrôle `Origin`/`Sec-Fetch-Site: same-origin` et `SameSite=Strict`. Pas de `csrf-csrf`.
- **Actes :** inviter (email-étiquette, durée 7 j), révoquer une invitation, émettre un lien de rattachement (24 h), révoquer/réactiver un membre, promouvoir un admin. Chaque acte écrit une ligne d'audit dans la **même transaction** que son effet.
- **Rendu :** gabarits HTML sans SPA ; un helper `html` en littéral étiqueté qui **échappe toute interpolation** (cinq caractères) est suffisant et testable par propriétés (fast-check : aucune sortie ne contient `<` issu de la donnée). Le paquet `escape-html` est l'alternative équivalente.
- **CSP (helmet) :** `default-src 'none'; script-src 'self' 'nonce-…'; style-src 'self' 'nonce-…'; connect-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`. Le bundle UMD de `@simplewebauthn/browser` est servi par **une** route fixe `/assets/webauthn-browser.js` (résolue via `createRequire(…).resolve('@simplewebauthn/browser')` puis `../../dist/bundle/index.umd.min.js`, car `exports` ne publie pas le sous-chemin) ; un test vérifie que le fichier existe.
- **Commande de secours D-13 :** `src/cli/issue-reattachment-link.ts` — mêmes services `application` que la page admin, acteur d'audit `cli` (`actor_kind = 'cli'`), durée 1 h, affiche le code une fois sur stdout ; aucune autre fonction.

### Pattern 8: Schéma d'identité, invariants SQL et adaptateur `oidc-provider`

Contrainte héritée (lue dans `db/migrations/0001_foundation.sql`) : `ALTER DEFAULT PRIVILEGES IN SCHEMA prosperity GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO prosperity_app;` → le rôle applicatif reçoit UPDATE/DELETE sur toute nouvelle table : **les révoquer explicitement sur `audit_log`**. Les tables d'identité **ne portent pas** de colonne `owner_member_id` (le méta-test RLS ne s'y appliquerait pas ; ne pas en introduire).

Tables (migrations SQL brutes, avant-seulement) :
- `household` : `id uuid PRIMARY KEY DEFAULT '00000000-0000-0000-0000-000000000001' CHECK (id = '00000000-0000-0000-0000-000000000001')`, `name`, `currency char(3) CHECK (currency = 'EUR')`, `initialized_at timestamptz NOT NULL` (singleton hérité de l'ADR 0010 de l'ancien dépôt, lu).
- `members` : `id uuid DEFAULT uuidv7()`, `display_name`, `email` (index unique sur `lower(email)`, **étiquette non vérifiée**), `role CHECK (role IN ('admin','member'))`, `status CHECK (status IN ('active','revoked'))`, `locale`, `timezone`, `created_at`, `revoked_at`.
- `passkeys` : `credential_id text UNIQUE`, `member_id`, `public_key bytea`, `counter integer`, `transports text[]`, `backed_up`, `device_type`, `created_at`, `last_used_at`, `disabled_at`.
- `invitations` : `code_hash bytea UNIQUE`, `email_label`, `created_by`, `expires_at`, `revoked_at`, `consumed_at`, `consumed_by`, `role CHECK (role = 'member')`.
- `reattachment_links` : `code_hash`, `member_id`, `issued_by` (nullable, `issued_via` ∈ {`admin_page`, `cli`}), `expires_at`, `revoked_at`, `consumed_at`.
- `audit_log` : `id uuidv7`, `occurred_at`, `actor_member_id`, `actor_kind`, `action`, `target_member_id`, `details jsonb` ; `REVOKE UPDATE, DELETE … FROM prosperity_app` **et** déclencheur `BEFORE UPDATE OR DELETE` qui lève une exception (immutabilité, testée).
- `webauthn_challenges` (usage unique, TTL 5 min), `admin_sessions`.
- `oidc_payloads` : PK `(model, id)`, `payload jsonb`, `grant_id`, `uid`, `user_code`, `account_id uuid NULL`, `client_id`, `expires_at`, `consumed_at` ; index sur `grant_id`, `uid`, `account_id`.

**Invariants en SQL (backstop du service applicatif) :** déclencheur de contrainte différé `AFTER UPDATE OR DELETE ON members` qui échoue s'il ne reste aucun `role='admin' AND status='active'` (**dernier admin**, D-12) ; le service vérifie aussi dans la transaction (`SELECT … FOR UPDATE`) pour renvoyer une erreur lisible. Propriété fast-check : aucune séquence de promotions/révocations ne laisse zéro admin actif.

**Adaptateur `oidc-provider` (`modules/identity/adapters/db/`) :** classe `(name)` avec `upsert(id, payload, expiresIn)` (extrait `grantId`, `uid`, `userCode`, `accountId`, `clientId` du payload ; `expires_at = $now + expiresIn`), `find(id)` (renvoie le payload **avec `consumed` en secondes epoch** si consommé, `undefined` si expiré), `findByUid`, `findByUserCode`, `destroy`, `revokeByGrantId` (`DELETE … WHERE grant_id`), `consume(id)`. **`consume` doit être atomique et lever si déjà consommé** : `UPDATE … SET consumed_at = $now WHERE model = $1 AND id = $2 AND consumed_at IS NULL RETURNING id` puis exception si 0 ligne — la doc du provider précise que « returning `false` is not sufficient because the provider awaits the operation but ignores its return value ». Purge des lignes expirées au démarrage puis toutes les heures (pas de `pg-boss` en phase 2 : aucun autre job).

**Révocation (D-12), une transaction :** `members.status = 'revoked'` + `passkeys.disabled_at` + `DELETE FROM oidc_payloads WHERE account_id = $m` (grants, refresh tokens, sessions) + audit. Les JWT d'accès déjà émis restent cryptographiquement valides jusqu'à 15 min mais le vérifieur les rejette par le statut relu (CONN-07). Réactivation : `status = 'active'` + lien de rattachement (D-12) ; les passkeys restent désactivées jusqu'à la consommation du lien (qui en ajoute une et peut réactiver les anciennes selon la règle choisie au plan).

**Types :** recommandé `kysely-codegen` 0.20.0 (stack verrouillée) avec un test d'intégration `test/db-types.int.test.ts` qui régénère vers un fichier temporaire sur la base de test et compare au fichier committé ; à défaut, interface `Database` écrite à la main + test de dérive sur `information_schema`. Décision au plan (mineure).

### Pattern 9: Script de diagnostic externe (D-05, critère 3)

`src/ops/diagnostic/` expose des contrôles **purs** `(deps: { fetch, resolve4, tlsProbe, clock }) => Verdict[]` (testables sans réseau) ; `src/cli/diagnose.ts <URL-base>` les lance (Node ≥ 26, sans `dig` : absent de la machine de développement, `dns.promises.resolve4`). Sorties : tableau lisible + JSON. À lancer depuis une machine **hors du LAN** (téléphone en partage, VPS) ; le même code tourne en CI contre l'app locale (`--resolve` désactivé) dans un test d'intégration.

| # | Contrôle | Attendu |
|---|----------|---------|
| 1 | `resolve4(host)` | ≥ 1 A ; **toutes** les adresses globalement routables (pas 10/8, 172.16/12, 192.168/16, 100.64/10, loopback, link-local, ni mélange : règles de la doc de dépannage Claude, lues) — modéliser avec `net.BlockList`, ne pas écrire d'arithmétique d'IP |
| 2 | `POST /mcp` sans jeton (`redirect: 'manual'`, `Accept: application/json, text/event-stream`) | 401 ; `WWW-Authenticate` commence par `Bearer`, contient `resource_metadata="<PRM>"` et `scope=` ; **pas d'en-tête `Mcp-Session-Id`** ; aucune 3xx |
| 3 | `GET` PRM `/.well-known/oauth-protected-resource/mcp` et variante racine | 200 JSON ; `resource` = URL canonique exacte ; `authorization_servers[0]` = issuer |
| 4 | AS `/.well-known/oauth-authorization-server` et `/openid-configuration` | `issuer` exact ; `code_challenge_methods_supported` = `["S256"]` ; `token_endpoint_auth_methods_supported` contient `none` et aucun secret ; `client_id_metadata_document_supported` et `authorization_response_iss_parameter_supported` vrais ; **pas** de `registration_endpoint` ; endpoints sur le même hôte https |
| 5 | Latence de 2, 3, 4 et d'un `POST /token` invalide | < 10 s (alerte > 3 s) |
| 6 | DCR : `POST /reg`, `POST /register` | 404, jamais 3xx |
| 7 | Client hors liste : `GET /authorize?client_id=https://evil.example/cimd…` ; `client_id` inconnu ; client valide + `redirect_uri` étrangère | erreur HTTP 400 (page), **jamais** une redirection vers le `redirect_uri` fourni |
| 8 | Client valide : `client_id=<CIMD observé de claude.ai>` + `redirect_uri=https://claude.ai/api/mcp/auth_callback` + `resource` + PKCE S256 | 303 vers `/interaction/<uid>` ; suit la redirection avec un pot à cookies : la page ne contient ni `cdn-cgi` ni script injecté ; CSP et `Cache-Control` présents (prouve aussi que l'app joint claude.ai depuis le homelab) |
| 9 | Routes fermées : `/`, `/admin`, `/bootstrap`, `/setup`, `/metrics`, `/healthz`, `/docs`, `/openapi.json`, `/me`, `/session/end`, `/token/introspection` | 404 |
| 10 | `http://hôte/mcp` | refus ou 3xx **même hôte** en https seulement |
| 11 | TLS (`tls.connect` avec SNI) | chaîne valide, expiration > 14 j |
| 12 | Optionnel `--token` : `initialize` puis `tools/call get_household_context` | pas de `Mcp-Session-Id` ; contenu = membre du jeton |

### Pattern 10: Spike MCP Apps (critère 5)

**Faits vérifiés :**
- `_meta.ui.visibility` est une clause de la spec (`specification/2026-01-26/apps.mdx` lue) : « Host MUST NOT include tools in the agent's tool list when their visibility does not include "model" » et rejette les appels d'app vers un outil sans `"app"`. C'est le **client** qui filtre : `tools/list` côté serveur contient bien l'outil `["app"]` → **le snapshot UI-09 l'inclut**. Ce n'est **pas** une frontière de sécurité serveur (le porteur du jeton peut l'appeler) : la politique d'écriture reste côté serveur (décision d'architecture n° 6).
- `registerAppTool(server, name, config, cb)` recopie `_meta.ui.resourceUri` vers la clé plate `ui/resourceUri` (code lu) et délègue à `server.registerTool` ; `registerAppResource(server, name, uri, config, readCb)` impose le MIME `text/html;profile=mcp-app`. `ui.domain` se place sur **l'élément de contenu retourné par `resources/read`** (doc Claude lue), pas sur l'outil.
- `ui.domain` Claude = 32 premiers hex du SHA-256 de l'**URL exacte du connecteur** (schéma, chemin, slash final compris) + `.claudemcpcontent.com` ; calcul : `createHash('sha256').update(MCP_URL).digest('hex').slice(0, 32)`.
- Ticket ext-apps **#671 : OUVERT**, dernier commentaire 2026-11-23. Mesure d'un contributeur (36 rendus claude.ai web) : `domain` calculé = 10/10 rendus, **absent = 10/10 rendus** (origine différente à chaque conversation), **faux = 0/8** (iframe jamais créée). Causes serveur rapportées par d'autres : SDK importé depuis un CDN (plante avant le handshake), `ui/notifications/initialized` jamais envoyé, `ping` en `-32601`, `serverInfo.websiteUrl` (une occurrence), extension `io.modelcontextprotocol/ui` non déclarée dans `capabilities` (conseil d'un contributeur : la déclarer à la construction sur un serveur sans état).

**Conception :**
- Outils enregistrés seulement si `MCP_APPS_SPIKE=true` (le snapshot UI-09 couvre la configuration par défaut ; un second fichier `test/contract/tools-list.spike.snapshot.json` couvre le mode spike et n'est pas soumis à la règle additive). `spike_show_app` (`visibility: ['model','app']`, `_meta.ui.resourceUri: 'ui://prosperity/spike.html'`) renvoie texte + `structuredContent` (nom du membre issu du `Principal`) ; `spike_app_ping` (`visibility: ['app']`) renvoie `{ member, at }` pour prouver que l'appel initié par l'UI porte **la même identité**.
- Ressource `ui://prosperity/spike.html` : HTML unique (Vite 8.3.8 + `vite-plugin-singlefile` 2.3.4 ; entrée `ui/spike/main.js` en JavaScript pur important `App` de `@modelcontextprotocol/ext-apps` ; **SDK bundlé, aucun import CDN**) ; `app.ontoolresult` enregistré avant `await app.connect()` ; bouton qui appelle `app.callServerTool({ name: 'spike_app_ping', arguments: {} })`. `resources/read` renvoie `_meta.ui: { csp: {}, prefersBorder: true, domain }`.
- Déclarer l'extension dans `new McpServer(info, { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } })` : [ASSUMED] que le type `ServerCapabilities` accepte `extensions` (non vérifié) ; sinon `server.server.registerCapabilities(…)` avant `connect`.
- **Protocole humain (fin de phase, deux comptes) :** bras A `domain` calculé, bras B `domain` absent ; pour chaque membre : (1) demander à Claude d'afficher l'app → l'iframe apparaît ; (2) cliquer le bouton → `spike_app_ping` répond avec le **nom du bon membre** ; (3) demander à Claude « liste tes outils Prosperity » → `spike_app_ping` absent de sa liste ; (4) capture d'écran + horodatage + identifiant `ofid_` en cas d'échec. Les MCP Apps exigent un plan claude.ai éligible (STATE.md : plan payant) : le vérifier avant.
- **Décision à consigner** (fichier `02-SPIKE-MCP-APPS.md`) : « canal de confirmation = MCP App » **ou** « repli = page d'approbation hors bande (POL-04) », avec les preuves. Un échec constaté est un résultat valide du critère 5.

### Anti-Patterns to Avoid

- **`createMcpExpressApp` pour toute l'app** : `express.json()` global (le provider préfère lire le flux brut) et validation d'hôte locale par défaut.
- **`mcpAuthMetadataRouter`** : il publie un miroir de `/.well-known/oauth-authorization-server` qui masque celui d'`oidc-provider` (issuer/endpoints divergents possibles).
- **Lire le membre ou son rôle dans le JWT** : seuls `sub`, `aud`, `iss`, `scope`, `exp` comptent ; statut et rôle sont relus en base.
- **Une écoute unique pour public + admin** : l'exposition par tunnel et le filtrage par allowlist ne protègent plus l'admin si une route y est mal classée.
- **`now()` SQL / `new Date()` / `Date.now()`** dans le code applicatif : lint interdit hors `Clock` ; passer `$now` en paramètre.
- **`vi.mock(`** (compteur d'échappatoires à 0 dans `quality/baseline.json`) : utiliser des faux (dépôts en mémoire) pour `domain`/`application`, PG réel pour les adaptateurs.
- **Un lien d'invitation (URL)** : l'invitation se consomme au cours d'une autorisation que seul claude.ai peut initier ; l'admin transmet donc un **code** à saisir sur l'écran de login, pas une URL.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Serveur d'autorisation (authorize/token/refresh/PKCE/RFC 8707/RFC 9207) | Flux OAuth maison | `oidc-provider` | Certifié ; rotation + détection de réutilisation ; CIMD ; tous les cas limites de `resource`/scopes |
| Cérémonies WebAuthn (attestation, COSE, compteur, UV) | Parsing CBOR/COSE | `@simplewebauthn/server` | Vérification d'attestation, `rpIdHash`, drapeaux UP/UV, algorithmes |
| Vérification de JWT | `crypto.verify` + découpage | `jose` (`jwtVerify`, `createLocalJWKSet`) | `typ`, `aud`, `iss`, `exp`, algorithme épinglé |
| Gate Bearer + défi `WWW-Authenticate` + PRM | En-têtes écrits à la main | `requireBearerAuth` + `buildOAuthProtectedResourceMetadata` | Format RFC 6750/9728 ; `expectedResource` |
| Transport Streamable HTTP sans état | Session MCP maison | `createMcpHandler` (`legacy: 'stateless'`) | Ères 2025/2026, `ping`, erreurs normalisées |
| Plages IP « globalement routables » | Calcul de masques | `net.BlockList` (Node) | Règles exactes de la doc Claude (10/8, 172.16/12, 192.168/16, 100.64/10, loopback, link-local) |
| Comparaison de secrets | `===` | `crypto.timingSafeEqual` sur condensats | Règle Semgrep `non-constant-time-secret-compare` |
| Génération de codes/jetons | `Math.random` | `crypto.randomBytes` | Règle Semgrep `insecure-random-token` |
| Validation de config | lecture directe de `process.env` | `@t3-oss/env-core` dans `src/config/` | Règle de lint `process.env` |
| En-têtes de sécurité/CSP | `res.setHeader` épars | `helmet` | CSP à nonce, valeurs par défaut sûres |
| Limitation de débit | compteur en mémoire | `express-rate-limit` | `/token`, `/interaction/*/code/*`, login admin |
| Schémas des outils et sorties | JSON Schema écrit à la main | `zod` (source de `inputSchema`/`outputSchema`) | Standard Schema, peer du SDK |
| Échappement HTML | concaténation de chaînes | helper `html` à échappement systématique (testé par propriétés) | Seule exception tolérée : primitive de 10 lignes, testable exhaustivement |

**Key insight :** tout ce qui touche à l'identité est un domaine à cas limites (replay, comparaison de temps constant, audience, réutilisation de refresh). Le code maison de cette phase se limite à du collage : politique d'interaction, adaptateur SQL, règles de domaine pures (invitations, dernier admin) et pages HTML.

## Common Pitfalls

### Pitfall 1: « Couldn't reach the MCP server » alors que tout tourne
**What goes wrong :** claude.ai échoue sans trace applicative.
**Why :** le hostname doit résoudre en A **IPv4 publics, tous** globalement routables ; un 3xx vers un autre hôte fait perdre `Authorization` ; WAF/bot-management (403/429 sur les plages Anthropic) ; Bot Fight Mode non contournable par WAF au plan gratuit ; plages d'egress **deux** (`160.79.104.0/21`, `153.61.208.0/20`) ; Rocket Loader/Email Obfuscation réécrivent le HTML du login.
**How to avoid :** réglages Cloudflare du Pattern 6 ; diagnostic (contrôles 1, 2, 8, 10) ; **valider chaque changement d'infrastructure par un vrai ajout de connecteur** (pas d'environnement de test chez Anthropic).
**Warning signs :** 403/429 non émis par l'app dans les événements de sécurité Cloudflare ; aucune requête `.well-known` au moment du Connect.

### Pitfall 2: Aucun refresh token émis, ou refresh qui meurt à 14 jours
**What goes wrong :** Claude se reconnecte à chaque expiration d'accès, ou perd la session au bout de 14 jours.
**Why :** `issueRefreshToken` par défaut exige `offline_access`, que `checkScope` retire sauf `prompt=consent` ; `ttl.Grant` vaut 14 jours et le grant borne le refresh (`validateGrant`) ; `expiresWithSession` par défaut lie les jetons à la session (transitoire, D-15).
**How to avoid :** surcharger `issueRefreshToken`, `ttl.Grant = 90 j`, `ttl.RefreshToken` (30 j glissants / 90 j absolus), `expiresWithSession: async () => false` ; test d'intégration : code → token → refresh → refresh (rotation) → rejeu de l'ancien = `invalid_grant` **et** grant révoqué.
**Warning signs :** réponse `/token` sans `refresh_token` ; `invalid_grant` à J+14.

### Pitfall 3: Audience et URL canonique
**What goes wrong :** « Authorization with the MCP server failed ».
**Why :** `resource` de la PRM, `aud` des JWT, `expectedResource` et `_meta.ui.domain` doivent venir **de la même chaîne** `https://<hôte>/mcp` (sans slash final, hôte en minuscules) ; l'issuer `https://<hôte>` doit être identique mot pour mot dans la PRM (`authorization_servers[0]`), les métadonnées AS et le claim `iss`.
**How to avoid :** une seule valeur dans `src/config` (validation : `new URL(u).origin === u`) ; tests : jeton d'`aud` différent = 401 ; `aud` avec/sans slash final accepté par le SDK mais **exact** côté `jose`.

### Pitfall 4: Corps de requête, proxy et cookies
**What goes wrong :** `/token` répond 415/400, ou les cookies d'interaction ne sont pas posés.
**Why :** un `express.json()`/`urlencoded()` global consomme le flux avant le provider ; sans `provider.proxy = true` et `X-Forwarded-Proto: https`, Koa croit la connexion non sécurisée (cookies `Secure` refusés) ; `trust proxy` mal réglé fausse l'IP des limiteurs.
**How to avoid :** provider monté en dernier sans parseur amont ; `trust proxy = 1` ; **test e2e à travers le vrai tunnel** (le test in-process doit envoyer `x-forwarded-proto: https`). [ASSUMED] que Cloudflare transmet `X-Forwarded-Proto`/`X-Forwarded-For` jusqu'à l'origine : à journaliser pendant le spike.

### Pitfall 5: Latence des endpoints d'auth
**What goes wrong :** échecs intermittents (10 s pour discovery/token, 30 s pour refresh).
**How to avoid :** aucun calcul lourd sur `/token` (pas d'Argon2 : les codes sont de haute entropie, SHA-256) ; JWKS local ; `cacheDuration` CIMD ; pool PG dimensionné ; contrôle 5 du diagnostic.

### Pitfall 6: CIMD — SSRF, brouillon expérimental, Claude Code
**What goes wrong :** (a) récupération d'un document sur un hôte arbitraire ; (b) une mise à jour mineure d'`oidc-provider` change le brouillon CIMD et le constructeur lève `An unacknowledged version of an experimental feature…` (`ack: 'draft-03'` ne correspond plus) ; (c) Claude Code (loopback à port éphémère, document sans `application_type`) échoue.
**How to avoid :** `allowFetch` strict (`https`, hôte exact `claude.ai`/`claude.com`, pas de port) **et** `allowClient` (redirect URI ⊆ callbacks hébergés) ; épingler `oidc-provider` exactement et tester la montée ; client statique `claude-web` en filet (saisi via « Use your own OAuth client ») ; **Claude Code hors périmètre de la phase 2** (pistes : `clientDefaults: { application_type: 'native' }` fait accepter le loopback sans port d'après `#redirectAllowed`, [ASSUMED] non testé).

### Pitfall 7: Révocation et refresh (M2)
**What goes wrong :** un membre révoqué garde l'accès 15 min, ou une course de refresh déconnecte tout le monde.
**Why :** les JWT sont sans état ; le provider **n'a pas de période de grâce** : un refresh token déjà consommé détruit le grant.
**How to avoid :** vérifieur qui relit le statut (401 immédiat) + `findAccount` + suppression des `oidc_payloads` du membre ; accepter le risque de course (un re-login par passkey) [ASSUMED : Claude sérialise ses refresh] ; consigner la décision.

### Pitfall 8: D-15 (pas de session) et D-09 (consentement mémorisé) en tension
**What goes wrong :** soit consentement redemandé à chaque connexion, soit boucle de login infinie.
**How to avoid :** `Check` `passkey_each_authorization` basée sur `ctx.oidc.result?.login` (pas sur la session) ; `loadExistingGrant` en base ; consentement soumis avec `mergeWithLastSubmission: true` (sinon le résultat `login` est perdu) ; test d'intégration du parcours complet deux fois de suite (2e fois sans écran de consentement, avec passkey).

### Pitfall 9: WebAuthn
**What goes wrong :** passkeys inutilisables après un changement de domaine ; refus de passkeys synchronisées ; rejeu.
**How to avoid :** RP ID `prosperity.<domaine>` **figé avant le premier enrôlement** (D-11, un seul sens) ; **ne pas rejeter un compteur à 0** (les passkeys synchronisées n'incrémentent pas) ; `userVerification: 'required'` aux deux cérémonies ; `userID` = octets stables du UUID du membre ; challenge à usage unique consommé atomiquement, TTL 5 min ; `excludeCredentials` à l'enrôlement ; une origine attendue par contexte (Q1b).

### Pitfall 10: Friction avec la quality gate de la phase 1
**What goes wrong :** PR rouges, ou agent bloqué sur des chemins protégés.
**How to avoid :** plan 0 (Pattern 0) ; `console.*`/`process.env`/`Date`/`as` interdits dans `src/` ; `consistent-type-assertions: never` → valider avec zod/gardes de type ; couverture `domain/**` à 100 % lignes+branches et Stryker ≥ 80 sur `src/modules/*/domain` et `application` (l'exécuteur Stryker pose `GATE_INTEGRATION=off` : **ces couches ne doivent pas dépendre de PG**) ; `test/db.ts`, `test/global-setup.ts`, `test/meta.int.test.ts` sont protégés (réutiliser `createTestDatabase`, ne pas les modifier) ; `src/db` importable seulement depuis les adaptateurs/composition.

### Pitfall 11: Temps et bibliothèques
**What goes wrong :** tests d'expiration impossibles ou flaky.
**Why :** `oidc-provider` lit `Date.now()` en interne (`epoch_time`) : un faux `Clock` ne pilote pas ses TTL.
**How to avoid :** tester les expirations **de nos règles** (invitations, challenges, sessions d'admin) avec le `Clock` injecté ; tester celles du provider en forçant `expires_at`/`exp` dans l'adaptateur ; exposer `clock.toDate()` (dans le fichier exempté `src/shared/clock.ts`) pour `jose`.

### Pitfall 12: Image, Node et PG 18
**What goes wrong :** `podman run` échoue à monter le volume PG ; Node refuse un fichier.
**How to avoid :** volume sur `/var/lib/postgresql` ; type-stripping : pas d'`enum`, pas de `namespace` (couvert par `erasableSyntaxOnly`), imports avec extension `.ts` (`allowImportingTsExtensions`), Node ne retire pas les types sous `node_modules` ; digests des images relus à l'exécution (tags mobiles).

### Pitfall 13: MCP Apps
**What goes wrong :** « widget rendu » dans le texte mais aucune iframe ; ou iframe absente seulement chez un membre.
**How to avoid :** `ui.domain` **exact** ou **absent** (jamais approximatif : 0/8 rendus) ; SDK bundlé ; `await app.connect()` avec handlers enregistrés avant ; résultat d'outil < 150 000 caractères ; ne pas ajouter `serverInfo.websiteUrl` ; vérifier les plans des deux comptes. **Les outils `spike_*` ne doivent pas entrer dans le contrat additif** : gardés derrière un drapeau et un snapshot séparé.

## Code Examples

### Hash `ui.domain` (config unique, jamais en dur ailleurs)
```ts
// Source: claude.com/docs/connectors/building/mcp-apps/getting-started (« Set ui.domain for Claude »)
import { createHash } from 'node:crypto';
export function claudeUiDomain(mcpUrl: string): string {
  return `${createHash('sha256').update(mcpUrl).digest('hex').slice(0, 32)}.claudemcpcontent.com`;
}
// https://example.com/mcp  →  c3d80a4ed901ee05b21755a88273b4a4.claudemcpcontent.com (exemple de la doc ; test unitaire à reprendre)
```

### Enregistrement d'un outil d'app et de sa ressource
```ts
// Source: @modelcontextprotocol/ext-apps 2.0.4 (dist/src/server/index.d.ts lu)
registerAppResource(server, 'prosperity-spike', 'ui://prosperity/spike.html', { mimeType: RESOURCE_MIME_TYPE },
  async (uri) => ({ contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: spikeHtml,
    _meta: { ui: { csp: {}, prefersBorder: true, domain: claudeUiDomain(MCP_URL) } } }] }));
registerAppTool(server, 'spike_app_ping',
  { description: 'Ping depuis l’UI', _meta: { ui: { visibility: ['app'] } }, annotations: READ_ONLY },
  async (ctx) => ({ content: [{ type: 'text', text: '…' }] }));
```

### Authentificateur WebAuthn logiciel pour l'e2e (`test/support/virtual-authenticator.ts`, ~100 lignes)
Génère une paire ES256 (`crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })`). **Enrôlement :** `clientDataJSON = { type: 'webauthn.create', challenge, origin }` ; `authData = SHA256(rpId) ‖ 0x45 (UP|UV|AT) ‖ signCount(4) ‖ aaguid(16 zéros) ‖ len(credId)(2) ‖ credId ‖ COSE_Key{1:2, 3:-7, -1:1, -2:x, -3:y}` ; `attestationObject = CBOR{ fmt:'none', attStmt:{}, authData }`. **Assertion :** `authData = SHA256(rpId) ‖ 0x05 (UP|UV) ‖ signCount` ; `signature = sign('sha256', authData ‖ SHA256(clientDataJSON), { key, dsaEncoding: 'der' })`. Les réponses sont au format JSON de `@simplewebauthn` (`id`, `rawId`, `response.{clientDataJSON, attestationObject | authenticatorData, signature, userHandle}`, en base64url). Ce format est standard (W3C WebAuthn) mais [ASSUMED] ici : le valider par un aller-retour contre `verifyRegistrationResponse`/`verifyAuthenticationResponse` dès le premier test. Un encodeur CBOR minimal (cartes, entiers, octets, textes) suffit, **en test seulement**.

### Test e2e du flux OAuth (gate § 10 « Flux OAuth e2e », sans Inspector)
Serveur réel sur port éphémère (Testcontainers PG de la phase 1) puis, en `fetch` : `POST /mcp` → 401 → PRM → métadonnées AS → `GET /authorize` (client CIMD simulé : `allowFetch`/hôte à injecter vers un serveur local de test) → `/interaction/:uid` → `code/check` + `code/register` (authentificateur logiciel) → consentement → `/token` (PKCE S256 calculé par le test) → `POST /mcp` `get_household_context` → refresh rotatif → rejeu de l'ancien refresh (échec + grant révoqué) → révocation du membre → 401.

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| Tailscale Funnel (CLAUDE.md § 3.7) | Cloudflare Tunnel (D-01) | décision 2026-11-25 | TLS terminé chez Cloudflare ; WAF/bots à régler ; hôte d'admin séparé sur le tailnet |
| DCR ouvert | CIMD restreint + client statique | claude.ai propose CIMD par défaut | pas de table de clients qui grossit |
| Plage Anthropic `160.79.104.0/21` seule | `/21` + `153.61.208.0/20` (egress) | page IP Anthropic lue 2026-11-25 | corriger D-02 et le diagnostic |
| `tsdown` + `tsx` | type-stripping natif Node 26 | Node 26 LTS | image sans étape de build TypeScript |
| SDK MCP v1 (`mcpAuthRouter`, `StreamableHTTPServerTransport`) | SDK v2 (`createMcpHandler`, `requireBearerAuth`) ; helpers AS gelés dans `server-legacy` | v2 stable 2026-07-27 | seule la moitié « serveur de ressources » est fournie ; l'AS est `oidc-provider` |
| Spec MCP 2026-07-28 (sans `initialize`) | claude.ai parle encore 2025-03-26/06-18/11-25 | — | `legacy: 'stateless'` par défaut ; tester le client en ère legacy |
| PG ≤ 17 : volume `/var/lib/postgresql/data` | PG 18 : volume `/var/lib/postgresql` | PG 18 | unité Postgres Quadlet |

**Deprecated/outdated :** `@modelcontextprotocol/inspector` comme gate (remplacé par un client scripté) ; `mcpAuthMetadataRouter` pour ce montage ; flat `_meta["ui/resourceUri"]` (déprécié par la spec Apps, recopié par `registerAppTool` pour compatibilité).

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `scopes: ['openid']` (sans `offline_access`) suffit côté AS et Claude demande les scopes du `WWW-Authenticate`/PRM | Pattern 1 | Claude ne reçoit pas les scopes attendus → ajuster `scopes` |
| A2 | JWKS ES256 seul + `clientDefaults.id_token_signed_response_alg: 'ES256'` : le provider démarre et émet les JWT | Pattern 1 | Constructeur en erreur → ajouter une clé RS256 |
| A3 | `trust proxy = 1` donne l'IP réelle et Cloudflare transmet `X-Forwarded-Proto`/`-For` à l'origine | Pitfall 4 | Cookies non `Secure`, limiteurs sur l'IP du tunnel |
| A4 | `Cache-Control: no-transform` empêche la réécriture HTML par Cloudflare | Pattern 4 | CSP cassée → désactiver Rocket Loader etc. par règle de configuration |
| A5 | `PublishPort=<IP tailnet>:8443:8443` rootless (pasta) fonctionne et reste privé | Pattern 6 | Pas d'accès admin ou exposition LAN → autre liaison |
| A6 | Un enregistrement DNS public vers 100.x n'est pas filtré par les résolveurs du foyer | Q1c | Admin injoignable → split-DNS Tailscale |
| A7 | `McpServer` accepte `capabilities.extensions['io.modelcontextprotocol/ui']` à la construction | Pattern 10 | Utiliser `registerCapabilities` |
| A8 | Le client hébergé de claude.ai s'identifie bien par `https://claude.ai/oauth/mcp-oauth-client-metadata` | Pattern 1 | `allowFetch` par hôte reste valable ; seule la doc du spike change |
| A9 | Claude sérialise ses refresh (pas de course sur le même refresh token) | Pitfall 7 | Re-login passkey occasionnel |
| A10 | UptimeRobot gratuit autorise l'usage foyer et n'est pas challengé par Bot Fight Mode | Q3 | Basculer sur Better Stack ou une IP Access Rule |
| A11 | Syntaxe `cloudflared` (`credentials-file`, `run <ID>`, règles sans `hostname`) | Pattern 6 | Ajuster après `ingress validate` |
| A12 | L'authentificateur logiciel de test passe `@simplewebauthn/server` du premier coup | Code Examples | Repli Playwright (CDP virtual authenticator) |
| A13 | `clientDefaults.application_type: 'native'` ferait accepter le loopback de Claude Code | Pitfall 6 | Claude Code reste inutilisable (hors périmètre) |
| A14 | Les gestionnaires de passkeys acceptent un RP ID parent pour deux origines sœurs | Q1a | Refaire l'enrôlement (D-11 irréversible) : tester avant tout enrôlement réel |
| A15 | `jose.jwtVerify` accepte `currentDate` et `typ` comme décrit | Pattern 3 | Ajuster les options |
| A16 | `@t3-oss/env-core` : `createEnv({ server, runtimeEnv, emptyStringAsUndefined })` | Pattern 0 | Adapter l'appel |
| A17 | Quadlet : `Secret=<nom>,type=env,target=<VAR>` et type `mount` existent | Pattern 6 | Variantes d'options |
| A18 | `MCP_APPS_SPIKE` + second snapshot suffit à ne pas figer les outils `spike_*` | Pattern 10 | Retirer les outils du code avant la phase 3 |

## Open Questions (RESOLVED)

Chaque question porte sa résolution ou son renvoi explicite au plan et à la tâche qui la tranchent à l'exécution (révision des plans du 2026-11-25).

1. **Nom de domaine réel et état de la zone Cloudflare**
   - Connu : le domaine est géré par `sebc-dev` ; hôtes `prosperity.<domaine>` (public) et `admin.prosperity.<domaine>` (tailnet).
   - Flou : Bot Fight Mode est-il actif ? Plan gratuit ? Autres sites sur la zone ?
   - Recommandation : trancher (a) désactiver BFM ou (b) 24 IP Access Rules /24 au premier plan de déploiement.
   - **RESOLVED (renvoi à l'exécution)** : le hostname public, l'hôte d'admin qui en découle, le RP ID et l'autorisation de publication sont tranchés ensemble par l'humain au plan 02-02, tâche 1 (`checkpoint:decision`), avant toute tâche qui fige `resource`, `aud` ou `ui.domain` ; le hostname vit hors dépôt (`reports/deploy/public-origin.txt`, environnement de `kfzserver`). Le traitement de Bot Fight Mode (options `bfm-off` / `ip-allow-rules`) est tranché au plan 02-25, tâche 1, avant toute mise en ligne ; les deux options et les deux plages d'egress de D-02 amendé sont décrites dans le runbook du plan 02-24, tâche 1.
2. **`kfzserver` : Podman, lingering, version de `cloudflared`, résolveur local**
   - Connu : la machine de développement (`kfzcore`) n'a ni Podman ni `cloudflared`.
   - Flou : version de Podman sur `kfzserver` (Quadlet exige ≥ 4.4 ; la stack vise 6.2.0), `loginctl enable-linger`, filtrage DNS des noms vers 100.64/10.
   - Recommandation : une tâche humaine « audit de `kfzserver` » avant le plan de déploiement.
   - **RESOLVED (renvoi à l'exécution)** : audit humain à l'étape 1 du plan 02-25, tâche 2, selon la procédure du runbook écrite au plan 02-24, tâche 1 ; tout écart (Podman < 4.4, extensions Quadlet absentes, filtrage DNS vers 100.64/10) est consigné au SUMMARY du plan 02-25 avec son repli (split-DNS Tailscale) et reporté dans le runbook.
3. **Le spike MCP Apps réussira-t-il sur un connecteur OAuth personnalisé ?**
   - Connu : #671 ouvert, rapports mixtes (rendu aléatoire selon les jours pour un même serveur).
   - Recommandation : prévoir deux essais espacés dans le temps ; consigner les deux.
   - **RESOLVED (renvoi à l'exécution)** : partie serveur livrée au plan 02-08 (deux bras `computed`/`absent`) ; observation humaine en deux essais espacés et décision consignée (MCP App ou page d'approbation hors bande) au plan 02-27 (critère 5 de la roadmap).
4. **Identifiant de client réellement utilisé par claude.ai** (CIMD hébergé vs client statique) : à lire dans les journaux du premier `/authorize` réel.
   - **RESOLVED (renvoi à l'exécution)** : les deux voies sont acceptées par construction (CIMD restreint à `claude.ai`/`claude.com` et client statique `claude-web`, plans 02-10 et 02-13) ; le `client_id` de chaque autorisation est journalisé (plan 02-13, tâche 1) et relevé pour les deux comptes au plan 02-26, tâche 2, étape 6.
5. **Concurrence de refresh** (M2) : surveiller les `invalid_grant` pendant la première semaine d'usage.
   - **RESOLVED** : le comportement est fixé et testé au plan 02-11 (rotation à chaque usage, rejeu = grant révoqué, `invalid_grant` au tour suivant ; course refresh/révocation acceptée, A9, plan 02-19). La surveillance en usage réel est un suivi post-phase ouvert par le SUMMARY du plan 02-26 (tâche 2, critère d'acceptation dédié).
6. **Types `@types/oidc-provider` 9.15.0** éligibles seulement le 2026-12-02 : un plan qui démarre avant utilise 9.13.1 (suffisant, vérifié).
   - **RESOLVED** : `@types/oidc-provider@9.13.1` est installé au plan 02-01 (tâche 3) ; aucun plan de la phase ne dépend de 9.15.0.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | exécution + tests | ✓ (kfzcore) | 26.13.0 (`mise.toml`) | — |
| pnpm | installation | ✓ | 12.18.0 (`package.json`) | — |
| Docker | Testcontainers (PG 18) | ✓ (kfzcore) | présent (`/usr/bin/docker`) | — |
| curl, openssl | vérifications manuelles | ✓ | — | — |
| Tailscale | accès tailnet (admin) | ✓ (kfzcore) | présent ; `kfzserver` non listé dans les 5 premières lignes de `tailscale status` | vérifier |
| Podman + Quadlet | OPS-01 | ✗ sur kfzcore ; **inconnu sur kfzserver** | — | audit humain (Open Question 2) |
| `cloudflared` | OPS-01 | ✗ (image Docker Hub `2026.11.2`) | — | conteneur épinglé |
| `dig`/`nslookup` | diagnostic manuel | ✗ | — | `dns.promises.resolve4` (script) |
| Compte Cloudflare + zone | OPS-01 | humain | — | — |
| Deux comptes claude.ai (plan éligible MCP Apps) | critères 2 et 5 | humain | — | — |
| Machine hors LAN | diagnostic, sonde | humain | — | téléphone en partage de connexion |

**Missing dependencies with no fallback :** Podman/Quadlet sur `kfzserver` si absent (bloque OPS-01).
**Missing dependencies with fallback :** `dig` (script Node).

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | Vitest 5.1.0 (+ fast-check 4.10.2, Stryker 10.1.1) — versions lues dans `package.json` |
| Config file | `vitest.config.ts` (projets `unit` : `src/**/*.test.ts`, `quality/**/*.test.ts` ; `integration` : `test/**/*.int.test.ts` avec `test/global-setup.ts`) — chemins protégés |
| Quick run command | `mise exec -- pnpm exec vitest run --project unit <chemin>` |
| Full suite command | `mise exec -- pnpm install --frozen-lockfile && mise exec -- pnpm quality` (valeur de `workflow.test_command`) |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| FOY-01 | 2e bootstrap refusé ; secret comparé en temps constant | int | `vitest run --project integration test/identity-bootstrap.int.test.ts` | ❌ Wave 0 |
| FOY-02 | invitation expirée/révoquée/consommée refusée ; rôle toujours `member` ; code haché | unit (domain) + int (SQL atomique) | `vitest run --project unit src/modules/identity/domain` ; `--project integration test/identity-invitations.int.test.ts` | ❌ Wave 0 |
| FOY-03 | consommation à la première autorisation ; transaction annulée si la passkey échoue | int e2e | `vitest run --project integration test/oauth-e2e.int.test.ts` | ❌ Wave 0 |
| FOY-04 | promotion = acte séparé audité ; dernier admin non rétrogradable/révocable (propriété fast-check) | unit + int | idem + `src/modules/identity/domain/*.properties.test.ts` | ❌ Wave 0 |
| CONN-01/02 | PRM + AS conformes, 401 + `resource_metadata`, pas de `Mcp-Session-Id` | int (HTTP réel) + diagnostic | `vitest run --project integration test/connector-compliance.int.test.ts` ; `node src/cli/diagnose.ts` | ❌ Wave 0 |
| CONN-03 | DCR 404 ; `allowFetch` refuse un hôte hors liste (sans requête sortante) ; redirect URI étrangère refusée | int | `… test/oauth-clients.int.test.ts` | ❌ Wave 0 |
| CONN-04 | aucune propriété d'identité dans `inputSchema` ; principal issu du jeton | contract | `… test/contract/tools-list.int.test.ts` | ❌ Wave 0 |
| CONN-05 | stateless : deux requêtes sans état ; GET/DELETE = 405 | int | `… test/mcp-transport.int.test.ts` | ❌ Wave 0 |
| CONN-06 | login passkey (authentificateur logiciel), UV requis, compteur 0 accepté | int | `… test/passkey.int.test.ts` | ❌ Wave 0 |
| CONN-07 | jeton d'un membre révoqué = 401 à l'appel suivant ; refresh = `invalid_grant` ; `aud` erroné = 401 | int | `… test/revocation.int.test.ts` | ❌ Wave 0 |
| CONN-08 | `get_household_context` : forme D-16, filtrage par principal (≥ 3 membres), `write_policy: { status: 'not_configured' }` | contract + int | `… test/household-context.int.test.ts` | ❌ Wave 0 |
| OPS-01 | allowlist app = ingress cloudflared ; routes d'admin absentes de l'app publique et inversement | unit | `vitest run --project unit src/web/public-routes.test.ts` | ❌ Wave 0 |
| OPS-03 | sonde configurée et alerte reçue | manuel (justifié : service externe) | checklist humaine | n/a |
| UI-09 | snapshot `tools/list` stable et relu ; annotations présentes | contract | `… test/contract/tools-list.int.test.ts` | ❌ Wave 0 |
| Critère 2, 3, 5 | deux comptes réels ; diagnostic externe ; MCP App | manuel (justifié : claude.ai réel) | protocoles Pattern 9 et 10 | n/a |

### Sampling Rate
- **Per task commit :** `vitest run --project unit <fichiers touchés>` (< 30 s).
- **Per wave merge :** `vitest run --project integration` puis `pnpm quality`.
- **Phase gate :** `pnpm quality` vert + e2e OAuth (obligatoire sur PR touchant auth/déploiement, § 10) avant `/gsd-verify-work`.

### Wave 0 Gaps
- [ ] Patch de gate (Pattern 0) : dépendances, `knip`, chemin protégé `test/contract/**`.
- [ ] `src/shared/clock.ts`, `src/config/index.ts` (+ tests) — prérequis de tout le reste.
- [ ] `test/support/virtual-authenticator.ts` et faux en mémoire des ports d'identité.
- [ ] `src/mcp/define-tool.ts` (absent : la règle Semgrep le suppose).
- [ ] Migrations `0002_identity.sql`, `0003_oidc_payloads.sql`.

## Security Domain

Configuration : `security_enforcement` activé, `security_asvs_level: 1`, `security_block_on: high`.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes | passkeys `@simplewebauthn/server` (UV requis), secret de bootstrap à usage unique, limiteurs de débit |
| V3 Session Management | yes | cookie admin `__Host-…` (`Secure`, `HttpOnly`, `SameSite=Strict`), sessions OAuth transitoires (D-15), jetons d'accès courts + refresh rotatif |
| V4 Access Control | yes | `Principal` re-résolu à chaque requête ; rôle/statut relus en base ; aucun argument d'identité ; dernier admin protégé |
| V5 Input Validation | yes | zod sur toutes les entrées ; échappement HTML systématique ; `redirect_uri` exacts ; `allowFetch` par hôte |
| V6 Cryptography | yes | ES256 via `oidc-provider`/`jose`, `randomBytes`, SHA-256 des codes, `timingSafeEqual` — jamais de crypto maison |
| V7 Error Handling & Logging | yes | `pino` + `redact` (Authorization, codes, jetons, IBAN futurs), pas de `console` |
| V8 Data Protection | yes | e-mails = étiquettes non vérifiées ; audit sans données superflues ; secrets hors dépôt (gitleaks) |
| V9 Communications | yes | TLS Cloudflare (risque accepté D-01) ; certificat Let's Encrypt pour l'hôte d'admin ; HSTS via helmet |
| V13 API | yes | outils annotés ; contrat figé ; 401 avant le SDK |
| V14 Configuration | yes | allowlist de routes à deux couches ; image non-root, rootfs en lecture seule ; images épinglées par digest ; dépendances sous `minimumReleaseAge` |

### Known Threat Patterns for ce stack

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Client OAuth ouvert / redirect URI libres (C1) | Spoofing | DCR désactivé, CIMD par hôte, `allowClient` sur les redirect URI, client statique à URI exactes |
| SSRF via `client_id` CIMD | Tampering | `allowFetch` (hôtes `claude.ai`/`claude.com`), pas de redirections (comportement du provider), taille bornée |
| Jeton accepté pour une autre ressource (C2) | Elevation | `aud` exact, `expectedResource`, `iss`, `typ: at+jwt`, algorithme épinglé |
| Interception de code d'autorisation | Info disclosure | PKCE S256 obligatoire, `iss` dans la réponse (RFC 9207), codes de 60 s |
| Vol/rejeu de refresh token | Spoofing | rotation, détection de réutilisation (grant révoqué), plafond 90 j, révocation par membre |
| Force brute du code d'invitation | Spoofing | 80 bits d'entropie, SHA-256, limiteur de débit, durée 7 j, usage unique atomique |
| Course au bootstrap (M3) | Elevation | bootstrap uniquement sur l'écoute tailnet + secret d'environnement + singleton SQL |
| Exposition de l'admin par le tunnel (C18) | Elevation | écoute séparée, allowlist à deux couches, test d'énumération des routes |
| CSRF sur les actes d'admin | Tampering | step-up WebAuthn lié à l'action + `Origin`/`Sec-Fetch-Site` + `SameSite=Strict` |
| XSS sur login/consentement/admin | Tampering | échappement systématique + CSP à nonce + `frame-ancestors 'none'` |
| DNS rebinding | Spoofing | `hostHeaderValidation` par écoute |
| Rejeu d'assertion WebAuthn | Repudiation | challenge à usage unique, TTL 5 min, origine et RP ID vérifiés |
| Confused deputy (C5) | Elevation | `Principal` issu du jeton uniquement ; test sur `inputSchema` ; Semgrep « handler sans Principal » |
| Fuite de secrets (jeton tunnel, JWKS, secret de bootstrap) | Info disclosure | secrets Podman, gitleaks, rien dans le dépôt public |
| Chaîne d'approvisionnement | Tampering | `minimumReleaseAge`, `deps-approved`, `strictDepBuilds`, images par digest, `osv-scanner` |
| TLS terminé chez Cloudflare | Info disclosure | **risque accepté (D-01)**, à consigner dans un document de décision |

## Sources

### Primary (HIGH confidence)
- Registre npm (`npm view … time`, `npm pack`) : versions et dates de publication de tous les paquets ci-dessus ; sources `oidc-provider` 9.15.1 (`lib/**`, README `docs/README.md`, CHANGELOG), `@modelcontextprotocol/{server,express,node,ext-apps,client}` (`dist/**`), `@simplewebauthn/server` 14.1.0 (`esm/**`), `@types/oidc-provider` 9.13.1 — lus localement cette session.
- `ts.sdk.modelcontextprotocol.io/v2/serving/{authorization,express,http,legacy-clients}.md`, `/v2/protocol-versions.md`, `/v2/testing.md` — gate Bearer, `expectedResource`, PRM, transport sans état, tests in-process.
- `claude.com/docs/connectors/building/{authentication,lazy-authentication,troubleshooting,testing}.md`, `…/mcp-apps/{getting-started,troubleshooting}.md` — CIMD/DCR, callbacks, latences, résolution IP, `ui.domain`.
- `platform.claude.com/docs/en/api/ip-addresses` — egress `160.79.104.0/21` et `153.61.208.0/20`.
- `specification/2026-01-26/apps.mdx` (dépôt ext-apps) — sémantique de `visibility`.
- Cloudflare : `developers.cloudflare.com/bots/get-started/bot-fight-mode/`, `…/waf/tools/ip-access-rules/`, page de configuration locale de tunnel (règles d'ingress, regex RE2, catch-all 404).
- Podman : `docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html`.
- Docker Hub API : digests de `cloudflare/cloudflared`, `library/postgres`, `library/node`.
- `https://claude.ai/oauth/mcp-oauth-client-metadata` et `…/claude-code-client-metadata` récupérés par `curl` (contenu cité en Pattern 1).
- Dépôt : `quality/layout.json`, `quality/protected-paths.json`, `quality/thresholds.json`, `semgrep/prosperity.yml`, `eslint.config.mjs`, `vitest.config.ts`, `knip.json`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.json`, `.dependency-cruiser.cjs`, `db/migrations/0001_foundation.sql`, `src/db/*`, `test/*` — lus en entier ; `git show 0aca4dd:docs/adr/0010-…` et `runbooks/initial_admin_via_env.md`.

### Secondary (MEDIUM confidence)
- GitHub `modelcontextprotocol/ext-apps` issue #671 et ses commentaires (`gh issue view`) — preuves communautaires, non officielles.
- UptimeRobot (page tarifs) et Better Stack (tarifs) via recherche web ; Let's Encrypt « from 90 to 45 » ; docs docker-library sur PG 18 (`/var/lib/postgresql`).

### Tertiary (LOW confidence)
- Comportement de passkeys entre origines sœurs, rootless `PublishPort` sur IP tailnet, filtrage DNS des noms vers CGNAT : [ASSUMED], à valider sur le matériel réel.

## Project Constraints (from CLAUDE.md)

Directives actionnables extraites de `.claude/CLAUDE.md` (même autorité que les décisions verrouillées) :
- **Interface unique = Claude** : toute fonctionnalité passe par des outils MCP ; pas d'UI web propre hors écrans d'auth/OAuth (**amendé par D-10** pour l'admin du foyer).
- Connecteur : URL HTTPS publique, flux OAuth conforme ; **identité par membre de bout en bout** ; les outils filtrent selon l'utilisateur authentifié, jamais selon l'argument.
- `Principal` typé à chaque fonction applicative ; aucun handler n'accède directement à la base ; outils MCP jamais via `adapters/db`.
- Annotations d'outil sur **chaque** outil, vérifiées par un test ; `content` + `structuredContent` validé par `outputSchema` ; montants `amount_minor` + `display` (non concerné ici).
- Pas d'élicitation : confirmations d'écriture par `propose_*`/`confirm_*` (phase 5).
- Jetons : JWT d'accès 10-15 min, `aud` = URL MCP canonique, `sub` = UUID, foyer/rôle/droits relus en base ; refresh rotatif ; scopes minimaux ; DCR désactivé ; PKCE S256 ; `authorization_response_iss_parameter_supported: true`.
- Premier admin : jeton d'amorçage à usage unique par variable d'environnement ; pages login/consentement en HTML serveur minimal ; consentement affiche le **hostname** du `client_id`.
- Interdits de lint : `Date`/`Date.now` hors `Clock`, `process.env` hors `config/`, `console.*`, `parseFloat`, `Number(` hors DTO, `Math.round` dans `domain/**`, `sql.raw`, assertions `as`, `any`, `!.`, directives de désactivation sans description ; complexité cognitive ≤ 10, fonctions ≤ 60 lignes, ≤ 4 paramètres, fichiers ≤ 300 lignes.
- Tests : PG 18 réel (pas de mock de base), pas de `vi.mock(`, propriétés fast-check sur le domaine, mutation ≥ 80 sur `domain`/`application`, couverture `domain/**` 100 %.
- Chemins protégés non éditables par l'agent (patch → humain → `gate-change-approved`) ; nouvelle dépendance → `deps-approved`, âge de paquet ≥ 30 j, version ≥ 7 j.
- Ne jamais utiliser : DCR ouvert, spec MCP 2026-07-28 seule, jetons passthrough, `Number` pour l'argent, TypeScript 7.x, PGlite, Redis/Caddy/Keycloak, Trivy non épinglé.
- Workflow : toute modification de fichier passe par une commande GSD (`/gsd-execute-phase` pour le travail planifié).

## Metadata

**Confidence breakdown:**
- Standard stack : HIGH — versions et dépendances lues sur le registre et dans les tarballs ; contraintes d'âge confrontées aux dates.
- Architecture (AS + RS) : HIGH — comportements lus dans le code de `oidc-provider` et du SDK ; assemblage non exécuté (installation refusée par le hook de dépendances), donc à confirmer par les tests d'intégration du premier plan.
- Déploiement Cloudflare/Podman : MEDIUM — docs officielles lues, matériel `kfzserver` non inspecté.
- MCP Apps : MEDIUM-LOW — ticket #671 ouvert, preuves communautaires contradictoires.
- Pitfalls : HIGH pour ceux issus du code et des docs Claude ; MEDIUM pour les comportements réseau supposés.

**Research date:** 2026-11-25
**Valid until:** 2026-12-09 (14 jours : SDK MCP, `oidc-provider` et règles de la gate évoluent vite ; `oidc-provider` 9.15.1 devient installable le 2026-11-27)

