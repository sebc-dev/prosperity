---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 26
subsystem: infra
tags: [verification-humaine, diagnostic, uptimerobot, claude-ai, oauth, cimd, passkey, uat]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: "02-25 instance en ligne, diagnostic réel, sonde UptimeRobot ; 02-18 invitations par code ; 02-15 diagnostic de conformité"
provides:
  - "Preuve de l'alerte réelle de la sonde (coupure du tunnel puis rétablissement) : OPS-03"
  - "Diagnostic de conformité depuis le réseau public (C01 à C11 pass) et contrôle depuis le réseau mobile"
  - "Connexion réelle d'un premier compte claude.ai (admin amorcé) : ajout par URL, passkey, consentement, get_household_context"
  - "Identifiant de client réellement utilisé par claude.ai observé : URL CIMD publiée par Anthropic"
affects: [02-27, verification-fin-de-phase]

actuals:
  tokens: 4000
  tasks: 1.5
  commits: 1

tech-stack:
  added: []
  patterns: []

key-files:
  created:
    - .planning/phases/02-connecteur-claude-et-identit-du-foyer/02-26-SUMMARY.md
  modified: []

key-decisions:
  - "Les vérifications du second membre (étapes 2 à 7 de la tâche 2) sont reportées à l'UAT de fin de phase (`/gsd-verify-work 2`), faute de second compte claude.ai disponible ; décision humaine du 2026-12-25, cohérente avec `workflow.human_verify_mode: end-of-phase`"
  - "Le diagnostic externe est accepté depuis le poste de développement (au domicile) plus un contrôle depuis le réseau mobile, au lieu d'une machine hors du LAN : tout le trafic passe par le DNS public, l'edge Cloudflare puis le tunnel, sans redirection de port"
  - "La réactivation d'un membre révoqué (étape 7, facultative) attend le correctif de la décision B sur l'écart de révocation (voir STATE.md)"

requirements-completed: [CONN-01, CONN-02, CONN-06, OPS-03]

duration: n/a (vérifications humaines réparties sur plusieurs jours)
completed: 2026-12-25
status: partial
plan_head_before: 9cb213bdf61df7adbdb4c48dd73bb010345627a9
plan_head_after: "commit de ce SUMMARY (documentation seule, aucun changement de code)"
---

# Phase 2 Plan 26 : Vérifications humaines de fin de phase — Summary

**Tâche 1 approuvée (diagnostic public C01 à C11 `pass`, alerte réelle de la sonde prouvée), tâche 2 vérifiée pour le seul compte A (CIMD de claude.ai observé comme `client_id`) ; les étapes du second membre sont reportées à l'UAT de fin de phase et ne sont PAS validées.**

## Statut honnête du plan

| Élément | Statut |
|---|---|
| Tâche 1 : diagnostic externe, alerte de la sonde, événements de sécurité Cloudflare | Approuvée |
| Tâche 2, étape 1 (compte A) | Vérifiée |
| Tâche 2, étapes 2 à 6 (membre B, séparation des identités, code réutilisé, `client_id` de B) | **Reportées à l'UAT, non vérifiées** |
| Tâche 2, étape 7 (révocation et réactivation, facultative) | **Reportée à l'UAT, non jouée** |

Décision humaine du 2026-12-25 : avancer sans le compte du second membre. La configuration du projet porte `workflow.human_verify_mode: end-of-phase`, donc les contrôles humains restants vont à l'UAT de la phase. Le critère 2 de la roadmap (deux membres réels sous leur propre identité) n'est donc **pas** encore prouvé.

## Accomplissements

### Tâche 1 : diagnostic depuis Internet et alerte réelle (approuvée)

**Diagnostic de conformité.** `pnpm diagnose` contre l'URL publique réelle (exécution du plan 02-25, depuis le poste de développement) : C01 à C11 `pass`, C12 `skip` (aucun jeton). Le détail des douze verdicts figure dans `02-25-SUMMARY.md`.

**Écart justifié à « machine hors du LAN ».** Le poste de développement est au domicile ; l'humain travaille à distance. Choix retenu par l'humain (« A + B ») :

- A. Aucune redirection de port n'existe : tout le trafic suit DNS public, edge Cloudflare, puis tunnel. L'exécution depuis le LAN emprunte donc le même chemin public qu'une machine extérieure.
- B. Contrôle léger depuis le réseau mobile (partage de connexion du téléphone, Tailscale déconnecté) : PRM `200`, `POST /mcp` sans jeton `401`, port d'administration `:8443` injoignable (`curl` code `000`).

**Alerte réelle de la sonde (OPS-03), test du 2026-11-29.**

| Événement | Heure (CET) |
|---|---|
| Arrêt du tunnel `prosperity-cloudflared` | 19:22:40 |
| Email UptimeRobot « Down » reçu | 19:28 |
| Redémarrage du tunnel | 19:30:13 |
| Email UptimeRobot « Up » reçu | 19:31 |

Le moniteur a été vérifié par capture d'écran : type mot-clé, mot-clé `authorization_servers`, « démarrer un incident quand le mot-clé n'existe pas », intervalle 5 minutes, alerte par email. Le délai de détection observé (environ 5 minutes, un cycle de sonde) est meilleur que la tolérance de 10 minutes du plan.

**Événements de sécurité Cloudflare (24 h).** Deux blocages seulement, par la règle « Wordpress - Broken Access Control, File Inclusion » du jeu gratuit géré, depuis une seule IP de scanner (Pays-Bas, ASN TECHOFF), sur un AUTRE hôte de la zone (un sous-domaine résiduel attrapé par le générique proxifié) pour `/wp-config.php~` et `/wp-config.php.bak`. Rien n'a visé la sonde ni les routes du connecteur. Browser Integrity Check est actif et n'a rien bloqué jusqu'ici (point de surveillance ouvert au plan 02-25 : traité, aucun `403`).

### Tâche 2, étape 1 : compte A (admin amorcé), vérifiée

- Connecteur ajouté dans claude.ai par l'URL, avec l'enregistrement proposé par défaut ; connexion par passkey ; consentement.
- Question « Qui suis-je dans Prosperity ? » : identité de A, rôle `admin`, devise `EUR`, préférences `fr-FR` / `Europe/Paris`, aucun compte, politique d'écriture `not_configured`, seul membre actif.
- Journal serveur `oauth.authorization` : `clientId` = `https://claude.ai/oauth/mcp-oauth-client-metadata` (CIMD), `redirectHost` = `claude.ai`.

**Constat sur le `client_id`.** L'URL CIMD de claude.ai, signalée comme non documentée dans la recherche (confiance LOW), est désormais observée. Le client statique de repli n'a pas été nécessaire. Cette URL est une adresse publique d'Anthropic, pas une valeur privée : elle peut être consignée. L'`allowClient` restreint par hôte du plan 02-11 a donc fonctionné sur le cas réel.

## Vérifications reportées à l'UAT de fin de phase

À reprendre par `/gsd-verify-work 2`. Aucune de ces étapes n'a été jouée.

**Pourquoi reportées :** aucun second compte claude.ai n'est disponible pour l'instant (la personne concernée est en vacances, sans accès à son ordinateur) ; décision humaine du 2026-12-25 de ne pas bloquer la phase.

**Préparation.** Le second membre peut enrôler une passkey avec n'importe quel smartphone récent (iCloud Keychain, Google Password Manager) ou par le parcours inter-appareils en QR code du navigateur. Un code d'invitation expire au bout de 7 jours : le créer juste avant le test.

| # | Étape | Résultat attendu | Lien |
|---|---|---|---|
| 2 | Sur la page d'administration (tailnet), inviter B (étiquette email, nom affiché), avec la vérification de passkey (step-up) ; transmettre le code à B hors bande | Invitation créée, code `INV-` affiché une fois | FOY-03 |
| 3 | Compte B (autre compte claude.ai, autre appareil ou profil) : ajouter le connecteur, « J'ai une invitation », saisir le code, créer sa passkey, consentir ; demander « Qui suis-je dans Prosperity ? » | Identité de B, rôle `member`, devise `EUR`, préférences, `accounts: []`, `write_policy.status: not_configured` ; la liste des autres membres ne montre que le nom affiché de A, sans email ni rôle | FOY-03, CONN-06, CONN-08 |
| 4 | Compte A, nouvelle conversation, même question | Toujours l'identité de A, jamais celle de B (séparation dans les deux sens) | CONN-08 |
| 5 | Réessayer le code de B dans un troisième navigateur | Refus générique, sans indication sur la cause (usage unique, T-02-58) | FOY-03 |
| 6 | Relever dans `journalctl --user -u prosperity-app` le `client_id` des autorisations de B | URL CIMD de claude.ai (comme A) ou client statique `claude-web` | CONN-01 |
| 7 (facultative) | Révoquer B sur la page d'administration, constater que sa question suivante échoue et que claude.ai redemande la connexion, puis réactiver B par un lien de rattachement | Accès coupé à la révocation, retrouvé à la réactivation | critère 4 |

**Réserve sur l'étape 7.** La réactivation doit attendre le correctif de la décision B sur l'écart de révocation (un jeton émis avant la révocation redevient valide après réactivation ; voir STATE.md). Jouer la réactivation avant ce correctif reproduirait l'écart connu.

Toute fuite d'identité entre A et B, ou un échec de connexion de B, bloque la sortie de la phase et ouvre un correctif (critère d'acceptation du plan).

## Suivi daté : refresh `invalid_grant`

Suivi ouvert le 2026-12-25 : **surveiller les `invalid_grant` des refresh pendant la première semaine d'usage réel** (question ouverte 5 de la recherche, concurrence de refresh M2 ; comportement déjà fixé et testé au plan 02-11).

- Commande à relire sur l'hôte : `journalctl --user -u prosperity-app` (filtrer sur `invalid_grant`).
- Échéance de relecture : première semaine d'usage réel, à compter du 2026-12-25, donc jusqu'au 2027-01-01.
- Seuil d'alerte : toute rafale d'`invalid_grant` pour un même client signale une concurrence de refresh non couverte ; ouvrir alors un correctif.

## Santé de l'instance au 2026-12-25

PRM `200` ; pod, app, `cloudflared` et PostgreSQL actifs ; timer de renouvellement du certificat d'administration actif (renouvellement nocturne).

## Deviations from Plan

### Écarts assumés

**1. [Écart de procédure] Diagnostic externe depuis le LAN plus contrôle mobile**
- **Prévu :** exécuter `pnpm diagnose` depuis une machine hors du LAN du foyer.
- **Fait :** exécution depuis le poste de développement (au domicile), complétée par un contrôle `curl` depuis le réseau mobile (PRM 200, `POST /mcp` 401, `:8443` injoignable).
- **Raison :** pas de redirection de port ; tout le trafic transite par le DNS public, l'edge Cloudflare et le tunnel, donc le chemin est identique. Accepté par l'humain.

**2. [Report] Étapes 2 à 7 de la tâche 2 reportées à l'UAT**
- **Raison :** second compte claude.ai indisponible. Décision humaine du 2026-12-25.
- **Conséquence :** le plan est clos en statut `partial` ; les critères de la roadmap qui dépendent du second membre restent à prouver à l'UAT.

Aucune correction de code : plan de documentation et de vérification humaine uniquement.

## Authentication Gates

Aucune côté agent. Les vérifications ont été jouées par l'humain contre claude.ai, Cloudflare et UptimeRobot ; l'agent n'a pas contacté ces services.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau point de surface. T-02-57 : ce SUMMARY ne contient ni email, ni identifiant de compte, ni code d'invitation, ni hostname non autorisé (l'URL CIMD d'Anthropic est publique). T-02-58 : l'usage unique du code reste à constater à l'étape 5 de l'UAT.

## Self-Check: PARTIEL (échec assumé sur les éléments reportés)

- Tâche 1 : consignée, verdicts et horodatages présents. OK.
- Tâche 2, étape 1 : consignée avec le `client_id` observé. OK.
- Tâche 2, étapes 2 à 7 : **NON vérifiées**, reportées à l'UAT de fin de phase (voir la section dédiée). Ce plan n'établit pas la séparation des identités entre deux membres, ni FOY-03, ni la preuve du critère 2 de la roadmap.
- Exigences marquées complètes : CONN-01, CONN-02, CONN-06, OPS-03. CONN-08 (identité de A prouvée, isolation entre membres non prouvée) et FOY-03 restent ouvertes jusqu'à l'UAT.
- Données privées : contrôle `git diff --cached` sur les motifs interdits requis avant le commit (résultat attendu : 0).
