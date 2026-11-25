# Phase 2: Connecteur Claude et identité du foyer - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-11-25
**Phase:** 02-connecteur-claude-et-identit-du-foyer
**Areas discussed:** URL publique et tunnel, Invitation et passkeys, Où l'admin agit, Sessions et whoami

---

## URL publique et tunnel

| Option | Description | Selected |
|--------|-------------|----------|
| Tailscale Funnel (Recommended) | `*.ts.net`, TLS terminé chez toi, pas de domaine ; bêta, pas de domaine custom | |
| Cloudflare Tunnel + domaine | URL à toi, DDoS ; Cloudflare voit le trafic en clair, exception WAF pour Anthropic | ✓ |

| Option (hostname Funnel) | Description | Selected |
|--------|-------------|----------|
| Nœud dédié prosperity (Recommended) | Conteneur Tailscale à côté de l'app | ✓ (sans objet : Cloudflare retenu) |
| Nom de la machine hôte | URL liée à la machine | |

| Option (hôte) | Description | Selected |
|--------|-------------|----------|
| kfzserver | Machine qui fait déjà tourner SonarQube | ✓ |
| Je décide à la planification | Hôte paramétrable | |

| Option (sonde) | Description | Selected |
|--------|-------------|----------|
| SaaS gratuit + script diag (Recommended) | UptimeRobot/Better Stack toutes les 5 min ; diagnostic complet en script versionné | ✓ |
| GitHub Actions planifié | Crons retardés/sautés, frôle D-13 | |
| Uptime Kuma hors homelab | Machine extérieure à maintenir | |

| Option (domaine) | Description | Selected |
|--------|-------------|----------|
| J'ai déjà un domaine sur Cloudflare | Nom exact fourni à l'exécution | ✓ |
| J'en achète un | Prérequis humain | |

| Option (filtrage des routes) | Description | Selected |
|--------|-------------|----------|
| Ingress cloudflared + app (Recommended) | Défense en profondeur, test d'alignement | ✓ |
| App seule | Une seule liste | |

**User's choice:** Cloudflare Tunnel sur un domaine existant, instance sur kfzserver, sonde SaaS et script de diagnostic, filtrage à deux couches.
**Notes:** choix de Cloudflare contre la recommandation Funnel ; risque « Cloudflare voit le trafic en clair » accepté.

---

## Invitation et passkeys

| Option | Description | Selected |
|--------|-------------|----------|
| Lien/code transmis par l'admin (Recommended) | Pas de SMTP ; email = étiquette non vérifiée | ✓ |
| Email envoyé par le serveur | SMTP, délivrabilité, phishing | |

| Option (parcours) | Description | Selected |
|--------|-------------|----------|
| Dans le flux OAuth (Recommended) | « J'ai une invitation » → code → passkey → retour Claude | ✓ |
| Lien ouvert avant | Deux étapes, écart à FOY-03 | |

| Option (récupération) | Description | Selected |
|--------|-------------|----------|
| Lien de rattachement admin (Recommended) | Ajoute une passkey au même membre | ✓ |
| Ajout libre une fois connecté | Page de gestion, risque de session volée | |

| Option (consentement) | Description | Selected |
|--------|-------------|----------|
| Une fois par autorisation (Recommended) | Hostname + scopes, mémorisé | ✓ |
| Jamais | Plus fluide, opaque | |

**User's choice:** toutes les recommandations.

---

## Où l'admin agit

| Option | Description | Selected |
|--------|-------------|----------|
| Commande sur le serveur (Recommended) | Hors modèle par construction, secours intégré | |
| Outils MCP admin dans Claude | Écriture sur les droits sans confirmation hors modèle | |
| Pages web d'admin | UI graphique ; routes, CSRF, UI propre au backend | ✓ |

| Option (révocation) | Description | Selected |
|--------|-------------|----------|
| Suspension réversible (Recommended) | Identité et historique gardés, réactivation | ✓ |
| Révocation définitive | Retour = nouveau membre | |

| Option (exposition des pages d'admin) | Description | Selected |
|--------|-------------|----------|
| Tailnet seulement (Recommended) | Listener distinct, jamais routé par cloudflared | ✓ |
| Publiques via Cloudflare | Surface publique sur les actes sensibles | |

| Option (secours admin) | Description | Selected |
|--------|-------------|----------|
| Commande de secours serveur (Recommended) | Émet seulement un lien de rattachement, auditée | ✓ |
| Seconde passkey / second admin | Admin seul bloqué s'il perd tout | |

**User's choice:** pages web d'admin (contre la recommandation), sur le tailnet seulement, suspension réversible, commande de secours.
**Notes:** Claude a signalé la contrainte de RP ID WebAuthn (pages d'admin sous un sous-domaine du domaine public).

---

## Sessions et whoami

| Option (refresh) | Description | Selected |
|--------|-------------|----------|
| 30 j inactivité / 90 j max (Recommended) | Reconnexion une fois par trimestre | ✓ |
| Glissant sans plafond | Jeton volé actif vit indéfiniment | |
| 7 jours | Reconnexion après une semaine sans usage | |

| Option (session login) | Description | Selected |
|--------|-------------|----------|
| Passkey à chaque fois (Recommended) | Pas de cookie persistant | ✓ |
| Cookie d'un jour | Cookie à protéger | |

| Option (politique avant phase 5) | Description | Selected |
|--------|-------------|----------|
| « Non configurée » explicite (Recommended) | Forme additive ; comptes = [] | ✓ |
| Défauts provisoires | Politique affichée mais non appliquée | |

| Option (autres membres) | Description | Selected |
|--------|-------------|----------|
| Oui, nom affiché seul (Recommended) | Utile dès la phase 4 | ✓ |
| Non, seulement soi | Ajout additif plus tard | |

**User's choice:** toutes les recommandations.

---

## Claude's Discretion

- Contenu de la MCP App minimale du spike et de l'outil `visibility: ["app"]` de test.
- Préférences par défaut (fr-FR, Europe/Paris), saisie du nom du foyer et du premier admin au bootstrap.
- Durée du lien de rattachement (≤ 7 jours).
- Choix du SaaS de sonde et du canal d'alerte.

## Deferred Ideas

- Outils MCP d'administration (`propose_*` confirmés hors modèle) : phase 5 ou ultérieure.
- Email d'invitation envoyé par le serveur : à reconsidérer si le foyer s'agrandit.
