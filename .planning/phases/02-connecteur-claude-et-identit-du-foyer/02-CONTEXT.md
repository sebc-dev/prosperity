# Phase 2: Connecteur Claude et identité du foyer - Context

**Gathered:** 2026-11-25
**Status:** Ready for planning

<domain>
## Phase Boundary

Une instance Prosperity conteneurisée sur le homelab (`kfzserver`), exposée en HTTPS public, que chaque membre ajoute comme connecteur personnalisé dans **son propre** compte claude.ai et sur laquelle il s'authentifie par passkey via un serveur d'autorisation OAuth embarqué. `get_household_context` renvoie à chacun sa propre identité. La phase couvre aussi le bootstrap du premier admin, les invitations, la révocation et la promotion (FOY-01 à FOY-04), la conformité claude.ai prouvée par un diagnostic lancé depuis Internet, la sonde externe (OPS-03), le déploiement (OPS-01), le snapshot versionné de `tools/list` (UI-09) et le spike MCP Apps (critère 5). Exigences : CONN-01 à CONN-08, FOY-01 à FOY-04, OPS-01, OPS-03, UI-09.

**Aucune donnée financière** : pas de comptes, de catégories ni de transactions (phase 3 et suivantes). Aucune politique d'écriture appliquée (phase 5).

Sont **déjà fixés** et ne se rediscutent pas : le stack et ses versions (`.claude/CLAUDE.md` § 2, § 3.2, § 3.3, § 3.7), à savoir `oidc-provider` embarqué, DCR désactivé, CIMD restreint aux hôtes claude.ai/claude.com plus un client statique public en filet, PKCE S256, RFC 8707, JWT d'accès de 10 à 15 min avec `aud` = URL MCP canonique, refresh rotatif, scopes minimaux, `sub` = UUID de membre, foyer, rôle et droits relus en base à chaque appel, `@simplewebauthn/server`, Streamable HTTP sans état (`legacy: 'stateless'`), gate HTTP `401` avant le SDK, issuer sans chemin, bootstrap par secret à usage unique passé en variable d'environnement, invitation par jeton haché valable 7 jours avec rôle `member` ; ainsi que toute la quality gate de la phase 1 (`01-CONTEXT.md`, D-01 à D-16).

</domain>

<decisions>
## Implementation Decisions

### Exposition publique et déploiement
- **D-01:** Tunnel **Cloudflare Tunnel** (`cloudflared`), sur un domaine que `sebc-dev` gère déjà chez Cloudflare. URL du connecteur : `https://prosperity.<domaine>/mcp` (nom exact fourni à l'exécution). Ce choix **remplace la recommandation Tailscale Funnel** de `.claude/CLAUDE.md` § 3.7 et `.planning/research/SUMMARY.md`. **Risque accepté** par `sebc-dev`, à documenter : Cloudflare termine le TLS et voit le trafic en clair (jetons, et plus tard données financières). — **Reversibility:** one-way — l'URL est saisie par chaque membre dans claude.ai, figée dans `resource`/`aud` et dans le hash `_meta.ui.domain` ; la changer oblige chaque membre à supprimer puis réajouter le connecteur et casse les UI MCP Apps.
- **D-02:** Sur Cloudflare : **ni Cloudflare Access ni challenge bot** sur les routes publiques, et une exception WAF/bot management pour la plage d'egress Anthropic `160.79.104.0/21` sur `/mcp`, `/authorize`, `/token`, les pages de login et `/.well-known/*`. Aucune redirection 3xx vers un autre hôte. Le hostname doit résoudre en A record IPv4 public, ce que le diagnostic vérifie.
  - **Amendement 2026-11-25 (recherche, à confirmer par `sebc-dev`) :** l'intention de D-02 est inchangée (laisser passer l'egress d'Anthropic sur les routes publiques, sans Access ni challenge) ; seule la liste des plages est complétée d'après la page officielle des adresses IP d'Anthropic lue par la recherche (`02-RESEARCH.md`, Summary) : l'exception porte sur `160.79.104.0/21` **et** `153.61.208.0/20`. Les plans 02-24 (runbook) et 02-25 (réglages Cloudflare, Bot Fight Mode) appliquent cette liste complétée.
- **D-03:** Routes publiques filtrées en **deux couches** : (1) des règles d'ingress de `cloudflared` par chemin (versionnées sous `deploy/`, chemin protégé), qui ne routent que `/mcp`, les routes OAuth et de login, et `/.well-known/*`, le reste en 404 ; (2) une allowlist de routes dans l'app. Un test vérifie que les deux listes sont identiques.
- **D-04:** Hôte : **`kfzserver`**. `cloudflared` tourne en conteneur à côté de l'app et de Postgres 18 (Podman rootless et Quadlet, images épinglées par digest). L'app reste liée à `127.0.0.1` ou au réseau interne du pod ; seul `cloudflared` la publie.
- **D-05:** Sonde externe (OPS-03) : un **service SaaS gratuit** (UptimeRobot, Better Stack ou équivalent, choix laissé au plan) interroge toutes les 5 min une route publique au comportement stable (par exemple la PRM, qui doit répondre 200) et alerte `sebc-dev` par email ou push. Le **diagnostic de conformité complet** (401 avec `resource_metadata`, PRM et AS, A record IPv4, absence de 3xx inter-hôtes, latence des endpoints d'auth sous 10 s, DCR refusé, client hors claude.ai/claude.com refusé, routes non publiques en 404) est un **script versionné**, lancé depuis l'extérieur à la fin de la phase et à la demande. Pas de workflow GitHub Actions planifié vers l'instance (D-13 et D-16 de la phase 1).

### Invitations, passkeys et consentement
- **D-06:** L'invitation est un **lien ou code à usage unique généré pour l'admin**, que l'admin transmet lui-même (messagerie, de vive voix). **Pas de SMTP, pas d'email envoyé par le serveur.** L'email est une étiquette pré-attribuée (FOY-02), **non vérifiée**. Le critère 1 de la roadmap (« invite un second membre par email ») se lit « invitation pré-attribuée à un email ».
- **D-07:** L'invitation se consomme **dans le flux OAuth** (FOY-03 à la lettre). L'écran de login propose « Se connecter avec une passkey » ou « J'ai une invitation ». Dans le second cas : saisie du code, création de la passkey, consommation atomique de l'invitation (refusée si expirée, révoquée ou déjà consommée), consentement, retour vers claude.ai.
- **D-08:** Nouvel appareil non synchronisé ou passkey perdue : **lien de rattachement à usage unique émis par l'admin** pour un membre existant. Il suit les règles d'une invitation (haché, durée limitée, révocable, audité) et **ajoute une passkey au même membre**, sans changer son identité. Aucun ajout libre de passkey par un membre connecté. Les passkeys synchronisées (iCloud, Google) couvrent le cas multi-appareils courant.
- **D-09:** Écran de consentement **affiché une fois par autorisation nouvelle**, puis mémorisé (grant). Il montre le **hostname** du `client_id` (jamais `client_name`) et les scopes demandés. WebAuthn avec `userVerification: "required"` (PIN ou biométrie) à chaque cérémonie.

### Administration du foyer
- **D-10:** Les actes d'admin (inviter, révoquer une invitation, émettre un lien de rattachement, révoquer ou réactiver un membre, promouvoir un admin) passent par des **pages web d'admin** servies par l'app, choix de `sebc-dev` contre la recommandation d'une commande serveur. Ce choix **élargit la contrainte** « pas d'UI web propre au backend hors écrans d'auth » de PROJECT.md et `.claude/CLAUDE.md` : l'admin du foyer y entre explicitement. Pages HTML serveur minimales, sans SPA, avec CSP stricte (`helmet`) et protection CSRF. **Aucun outil MCP d'admin en phase 2** : les codes d'invitation et de rattachement ne transitent jamais par le modèle.
- **D-11:** Pages d'admin joignables **depuis le tailnet seulement** : un listener distinct lié à l'interface Tailscale de `kfzserver`, **jamais routé par `cloudflared`** et absent de l'allowlist publique de D-03. Chaque acte exige une vérification d'utilisateur passkey fraîche. **Contrainte WebAuthn qui en découle :** le RP ID des passkeys est fixé par le domaine public. Les pages d'admin doivent donc être servies sous un sous-domaine de ce domaine (par exemple `admin.prosperity.<domaine>`, résolu uniquement sur le tailnet, avec un certificat valide), et jamais sur un nom `.kfz.lan` ou `.ts.net`, où les passkeys créées pendant l'OAuth ne fonctionneraient pas. Le choix du RP ID (`prosperity.<domaine>` ou `<domaine>`) et du certificat est à trancher à la recherche. — **Reversibility:** one-way — changer de RP ID invalide toutes les passkeys enrôlées ; chaque membre doit refaire un rattachement.
- **D-12:** **Révocation = suspension réversible.** Le membre passe en `revoked` : jetons d'accès refusés dès l'appel suivant (statut relu en base, CONN-07), refresh tokens et grants supprimés, passkeys désactivées. Son identité et son historique sont conservés. Il peut être réactivé par l'admin avec un nouveau lien de rattachement. Règle de garde : on ne peut ni révoquer ni rétrograder le **dernier admin**. Promotion (FOY-04) et révocation sont des actes séparés, chacun audité (qui, quoi, quand).
- **D-13:** **Commande de secours sur le serveur**, exécutée dans le conteneur, dont la seule fonction est d'émettre un lien de rattachement pour un membre, par exemple l'unique admin qui a perdu sa passkey. Elle est auditée. La racine de confiance est l'accès shell à `kfzserver`. Elle ne fait rien d'autre : tous les autres actes passent par les pages d'admin.

### Sessions et `get_household_context`
- **D-14:** Refresh token : **30 jours d'inactivité, plafond absolu de 90 jours**, avec rotation à chaque usage (déjà fixée). La révocation reste immédiate quelle que soit la durée, par D-12.
- **D-15:** **Aucun cookie de session persistant** sur l'écran de login OAuth : passkey demandée à chaque autorisation. Seul l'état d'interaction propre à `oidc-provider`, de courte durée, est conservé pendant le flux.
- **D-16:** `get_household_context` renvoie l'identité du membre appelant (id, nom affiché, email, rôle), la devise `EUR`, ses préférences, la liste des **autres membres réduite à leur nom affiché** (ni email ni rôle) et ses comptes accessibles, soit `[]` jusqu'à la phase 3. La **politique d'écriture est présente avec un état explicite « non configurée »**, dans une forme prévue pour s'étendre de façon **additive** en phase 5 (UI-09) : aucune valeur par défaut fictive. Tout est filtré par le principal du jeton, jamais par un argument (CONN-04). — **Reversibility:** costly — le contrat est figé par le snapshot de `tools/list` (UI-09), qui ne peut évoluer que de façon additive : une forme mal choisie pour la politique contraint la phase 5.

### Claude's Discretion
- Contenu de la MCP App minimale du spike (critère 5) et de l'outil `visibility: ["app"]` de test, à condition de prouver les deux points du critère pour les deux membres et de consigner le repli (page d'approbation hors bande) comme décision si l'essai échoue.
- Préférences par défaut d'un membre (proposé : `fr-FR`, fuseau `Europe/Paris`) et façon dont le nom du foyer et le nom affiché du premier admin sont saisis au bootstrap.
- Durée de validité du lien de rattachement (au plus 7 jours, comme une invitation ; plus courte si la recherche le justifie).
- Choix du SaaS de sonde et du canal d'alerte.
- Découpage en plans. Le diagnostic externe, le second compte claude.ai réel et le spike MCP Apps sont des vérifications humaines de fin de phase.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Périmètre et exigences
- `.planning/ROADMAP.md` § « Phase 2: Connecteur Claude et identité du foyer » : objectif et 5 critères de succès (critère 1 à lire selon D-06)
- `.planning/ROADMAP.md` § « Spikes et recherche de phase » (Phase 2) : AS embarqué, CIMD, `resource` et RFC 9207, spike MCP Apps (ticket ext-apps #671, `_meta.ui.visibility`)
- `.planning/REQUIREMENTS.md` : CONN-01 à CONN-08, FOY-01 à FOY-04, OPS-01, OPS-03, UI-09
- `.planning/STATE.md` § Blockers/Concerns (Phase 2) : URL CIMD de claude.ai non documentée, fiabilité des MCP Apps sur connecteur custom, `_meta.ui.domain` dérivé de l'URL
- `.planning/PROJECT.md` : contraintes (interface, connecteur distant, sécurité), amendées par D-10

### Stack et exigences claude.ai (verrouillées)
- `.claude/CLAUDE.md` § 2 (contraintes claude.ai et leurs conséquences de conception), § 3.2 (MCP), § 3.3 (autorisation OAuth embarquée), § 3.7 (infrastructure ; la recommandation Funnel est remplacée par D-01), § 3.8 (bibliothèques de support), § 10 (quality gate : contrat MCP, flux OAuth e2e, règles Semgrep « handler sans `Principal` »)
- `.planning/research/SUMMARY.md` : ordre de construction (étape 1 identité, OAuth, transport, `whoami`), pièges C1 à C5, C18 à C20, M2, M3, M8
- `.planning/research/STACK.md` : détail des versions
- `.planning/research/ARCHITECTURE.md` : arborescence `src/` et graphe de dépendances (les outils MCP passent par `application`, jamais par `adapters/db`)
- `.planning/research/PITFALLS.md` : connecteur injoignable, refresh tokens, bootstrap, plans claude.ai des membres
- Docs officielles citées par `.claude/CLAUDE.md` § 12 : `claude.com/docs/connectors/building/*` (authentification, dépannage, tests, MCP Apps), `ts.sdk.modelcontextprotocol.io/v2/`, `oidc-provider` `docs/README.md` (features `clientIdMetadataDocument`, `registration`, `resourceIndicators`)

### Phase 1 (gate et socle à respecter)
- `.planning/phases/01-socle-et-quality-gate/01-CONTEXT.md` : D-01 à D-16, notamment D-13 (pas de runner auto-hébergé ni de job vers le homelab) et D-15 (approbation par label pour les chemins protégés, dont `deploy/**`)
- `quality/protected-paths.json` : chemins protégés (`deploy/**`, configuration de la gate) ; toute config de `cloudflared` ou Quadlet sous `deploy/` exige `gate-change-approved`
- `.dependency-cruiser.cjs` : règle `mcp-tools-no-db` et frontières de couches

### Référence métier historique (ancien `main`, commit `0aca4dd`)
- `git show 0aca4dd:docs/adr/0010-household-singleton-and-invitation-flow.md` : foyer singleton et flux d'invitation
- `git show 0aca4dd:docs/adr/0004-mcp-as-module.md` : PendingActions, audit immuable, rate limiting par jeton
- `git show 0aca4dd:docs/adr/0016-jwt-aud-iss-claims.md` : claims `aud`/`iss`
- `git show 0aca4dd:runbooks/initial_admin_via_env.md` : bootstrap du premier admin par variable d'environnement
- `git show 0aca4dd:CONTEXT.md` : vocabulaire du domaine (Foyer, membre, rôles)

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/shared/money/` : `Money` (bigint de centimes, EUR seul), répartition au plus grand reste, formatage serveur. Utile pour la devise de `get_household_context`.
- `src/db/migrate.ts`, `src/db/provision.ts`, `src/db/sql-migration-provider.ts` et `db/migrations/0001_foundation.sql` : migrations Kysely en SQL brut forward-only, rôles séparés migrations / app (app sans DDL). Les tables d'identité (foyer, membres, passkeys, invitations, liens de rattachement, audit) et l'adapter Postgres d'`oidc-provider` arrivent par de nouvelles migrations.
- Méta-test « toute table à `owner_member_id` a RLS actif » (phase 1) : il s'appliquera à toute nouvelle table qui porte cette colonne.
- `deploy/sonar/` : exemple d'unités systemd versionnées sous `deploy/`, à suivre pour les unités Quadlet de l'app, de Postgres et de `cloudflared`.

### Established Patterns
- Quality gate verrouillée : `pnpm quality` est le seul juge. Les chemins protégés (`deploy/**`, `quality/**`, `.github/**`) ne s'éditent pas par l'agent et passent par patch, application humaine et label `gate-change-approved` (voir la mémoire du verrou). Une nouvelle dépendance (`oidc-provider`, `@simplewebauthn/server`, SDK MCP, `express`, `helmet`…) exige `deps-approved`, un âge de publication minimal et une existence vérifiée sur npm.
- Règles de domaine en lint : pas de `Date`/`Date.now` hors `Clock`, pas de `process.env` hors `config/`, pas de `console.*`, pas d'assertion `as`. L'horloge injectable et la config validée (`@t3-oss/env-core`) sont à poser dans cette phase.
- Le handler d'outil reçoit un `Principal` typé (règle Semgrep du projet) et passe par la couche `application` (règle `mcp-tools-no-db`).

### Integration Points
- Dépôt public `sebc-dev/prosperity` : aucun secret (secret de bootstrap, clés de signature JWKS, jeton du tunnel Cloudflare, URL réelle si `sebc-dev` le souhaite) dans le dépôt ; ils vivent dans l'environnement de `kfzserver`.
- Le snapshot de `tools/list` (UI-09) devient un fichier suivi, relu par un humain à chaque diff. À décider au plan : le classer ou non en chemin protégé.

</code_context>

<specifics>
## Specific Ideas

- L'admin est aussi le développeur (`sebc-dev`), déjà sur le tailnet et en accès shell à `kfzserver`. D-11 et D-13 s'appuient sur ce fait.
- La vérification de fin de phase se fait avec **deux comptes claude.ai réels distincts** (sortie obligatoire de la phase selon la roadmap). Le second membre suit le parcours d'invitation de D-07 de bout en bout.

</specifics>

<deferred>
## Deferred Ideas

- **Outils MCP d'administration** (inviter, révoquer, promouvoir depuis Claude), sous forme de `propose_*` confirmés hors modèle : phase 5 ou ultérieure, une fois le canal de confirmation en place.
- **Email envoyé par le serveur** pour les invitations (SMTP) : écarté en v1 (D-06), à reconsidérer si le foyer s'agrandit.

### Reviewed Todos (not folded)
- `2026-11-21-approbation-labels-d15.md` : concerne la phase 1, déjà livrée (D-15). Todo à clore.
- `2026-11-21-sonarqube-community-homelab.md` : concerne la phase 1, déjà livrée (D-16, plan 01-15). Todo à clore.

</deferred>

---

*Phase: 02-connecteur-claude-et-identit-du-foyer*
*Context gathered: 2026-11-25*
