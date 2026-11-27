# 0001. Tunnel Cloudflare : le TLS est terminé chez Cloudflare

Statut : accepté (décision D-01 de la phase 2, risque accepté par `sebc-dev`)

## Contexte

Un connecteur personnalisé de claude.ai exige une URL HTTPS publique et stable, dont le hostname résout
vers des adresses IPv4 globalement routables, sans redirection vers un autre hôte (l'en-tête
`Authorization` serait perdu). Prosperity est auto-hébergé sur `kfzserver`, un homelab sans IP publique
exposée : il faut un tunnel sortant.

La recherche initiale (`.claude/CLAUDE.md` § 3.7) recommandait **Tailscale Funnel**, dont le TLS est
terminé sur le nœud : le relais de Tailscale ne peut pas déchiffrer le trafic. `sebc-dev` gère déjà un
domaine chez Cloudflare et a choisi, en phase 2, d'utiliser **Cloudflare Tunnel** à la place.

## Décision

Le connecteur est publié par **Cloudflare Tunnel** (`cloudflared`, en conteneur dans le pod
`prosperity` de Podman rootless, à côté de l'app), sur le domaine de `sebc-dev` :
`https://prosperity.<domaine>/mcp`. Cette décision remplace la recommandation Tailscale Funnel.

- Le CNAME public est proxifié par Cloudflare et pointe vers le tunnel ; aucun Cloudflare Access, aucun
  challenge bot, aucune redirection ; une exception pour les plages d'egress d'Anthropic
  (`160.79.104.0/21` et `153.61.208.0/20`, D-02 amendé) et la désactivation de Bot Fight Mode ou ses
  contournements par IP Access Rules (runbook `docs/runbooks/deploiement.md`).
- Les routes publiques sont filtrées en deux couches (D-03) : les règles d'ingress de `cloudflared`
  (`deploy/cloudflared/config.yml`, générées depuis l'allowlist de l'app et comparées à elle par un test) et
  l'allowlist applicative (`PUBLIC_ROUTES`). Le reste, dont l'administration, le bootstrap et `/healthz`,
  n'est pas joignable par le tunnel (règle finale `http_status:404`).
- Les pages d'administration restent sur le tailnet (D-11) : écoute distincte, hôte `admin.<hôte public>`
  résolu vers l'IP tailnet par un enregistrement DNS non proxifié, jamais routée par `cloudflared`.

Sens unique : l'URL est saisie par chaque membre dans claude.ai et figée dans `resource`, dans `aud` des
jetons et dans le hash `_meta.ui.domain`. La changer oblige chaque membre à supprimer puis réajouter le
connecteur et casse les interfaces MCP Apps.

## Conséquences

- **Cloudflare termine le TLS et voit le trafic en clair** : jetons d'accès, jetons de rafraîchissement,
  codes d'autorisation, et plus tard les données financières du foyer qui transitent par `/mcp`. C'est le
  **risque accepté** par `sebc-dev`. Il est borné en phase 2 par des jetons d'accès courts (15 minutes), des
  rafraîchissements rotatifs et l'absence de toute donnée financière en phase 2. Il devra être réévalué
  avant d'y faire passer des transactions réelles.
- Dépendance à un tiers : une panne ou un changement de politique de Cloudflare (WAF, Bot Fight Mode)
  coupe le connecteur sans signal applicatif ; d'où la sonde externe (D-05) et les consignes du runbook.
- Le dépôt reste public et neutre : ni hostname, ni identifiant de tunnel, ni credentials ; l'ingress est
  écrit sans clé `hostname` et le test d'égalité interdit d'en ajouter.
- Le domaine propre, le WAF et la protection contre le déni de service viennent sans composant
  supplémentaire sur `kfzserver`.

## Alternatives écartées

- **Tailscale Funnel** (recommandation initiale de `.claude/CLAUDE.md` § 3.7) : TLS terminé sur le nœud,
  donc meilleur pour la confidentialité ; écarté au profit de Cloudflare Tunnel, parce que `sebc-dev` gère
  déjà un domaine chez Cloudflare. Limites relevées par la recherche : service en bêta, ports 443, 8443 et
  10000 seulement, bande passante non configurable, pas de domaine personnalisé (le nom serait un
  `*.ts.net`), pas de WAF. À reprendre si Cloudflare s'avérait instable ou si le risque accepté ne l'était plus.
- **Exposition directe de l'hôte** : exclue par D-04, l'app reste liée à la boucle locale du pod et seul
  `cloudflared` la publie.
