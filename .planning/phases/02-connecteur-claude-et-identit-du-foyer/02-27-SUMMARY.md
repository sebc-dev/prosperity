---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 27
subsystem: connecteur-mcp-apps
tags: [mcp-apps, spike, claude-ai, uat, differe]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: "02-08 : partie serveur du spike MCP Apps (drapeau, outils, ressource ui://) ; 02-25 : mise en ligne ; 02-26 : connexion de bout en bout du compte A"
provides:
  - "Aucun livrable d'observation : le plan est clos comme DIFFERE, le spike n'a pas ete joue"
  - "Procedure de reprise du spike consignee dans ce SUMMARY (section Ce qui reste a jouer (UAT))"
affects: [phase-05-confirmation, uat-phase-02, POL-04]

actuals:
  tokens: 1300
  tasks: 0
  commits: 0
plan_head_before: 9cb213bdf61df7adbdb4c48dd73bb010345627a9
plan_head_after: 9cb213bdf61df7adbdb4c48dd73bb010345627a9

tech-stack:
  added: []
  patterns: []

key-files:
  created: [".planning/phases/02-connecteur-claude-et-identit-du-foyer/02-27-SUMMARY.md"]
  modified: []

key-decisions:
  - "Plan 02-27 differe en bloc a l'UAT de fin de phase (decision humaine du 2026-12-25) : le spike exige deux membres, le second compte claude.ai n'est pas disponible maintenant, et human_verify_mode vaut end-of-phase"
  - "La tache 2 (decision du canal de confirmation de la phase 5) depend du resultat du spike et est donc differee avec lui ; aucune decision n'est prise ni presumee"
  - "Repli de la phase 5 si les MCP Apps echouent : page d'approbation hors bande (POL-04), deja consigne dans les decisions de STATE.md ; ce n'est pas une conclusion du spike"

requirements-completed: []

coverage:
  - id: D1
    description: "Spike MCP Apps joue avec deux membres reels, deux bras (ui.domain calcule / absent)"
    requirement: CONN-04
    verification: []
    human_judgment: true
    rationale: "Observation humaine dans claude.ai avec deux comptes membres : non realisee, differee a l'UAT de fin de phase"
  - id: D2
    description: "Decision du canal de confirmation de la phase 5 consignee dans 02-SPIKE-MCP-APPS.md et PROJECT.md"
    requirement: CONN-04
    verification: []
    human_judgment: true
    rationale: "Depend du resultat du spike (D1) : non realisee, differee"

duration: 5min
completed: 2026-12-25
status: halted
deferred_to: "UAT de fin de phase (/gsd-verify-work 2)"
---

# Phase 02 Plan 27 : Spike MCP Apps avec deux comptes reels (DIFFERE) Summary

**Plan clos comme differe par decision humaine : le spike MCP Apps (deux membres, deux bras) et la decision du canal de confirmation de la phase 5 n'ont PAS ete joues et sont reportes a l'UAT de fin de phase ; rien n'a ete execute sur le serveur.**

## Performance

- **Duration:** 5 min (redaction du SUMMARY seulement)
- **Completed:** 2026-12-25
- **Tasks:** 0/2 executees (Tache 1 et Tache 2 differees)
- **Files modified:** 0 (hors ce SUMMARY)

## Etat : DIFFERE, rien n'est valide

- **Tache 1 (checkpoint:human-verify, essai MCP Apps, 2 membres x 2 bras) : NON JOUEE.** Aucune observation de rendu, aucun appel de `spike_app_ping`, aucune capture.
- **Tache 2 (decision du canal de confirmation, `02-SPIKE-MCP-APPS.md` + ligne Key Decisions de `.planning/PROJECT.md`) : NON FAITE.** Elle depend du resultat de la tache 1. Le fichier `02-SPIKE-MCP-APPS.md` n'existe pas et `.planning/PROJECT.md` n'a pas ete modifie.
- Critere 5 de la roadmap (spike MCP Apps) : **non verifie**. Le plan ne marque aucune exigence comme accomplie (`requirements-completed: []`, CONN-04 reste ouverte pour ce plan).

## Raison du report (decision humaine du 2026-12-25)

- Le spike a besoin de deux membres (plan : « deux bras, deux membres »). Le second membre du foyer est absent et n'a pas acces a ses appareils pour l'instant : le second compte claude.ai n'est pas disponible.
- La configuration du projet porte `workflow.human_verify_mode: end-of-phase` : les verifications humaines vont a l'UAT de phase (`/gsd-verify-work 2`).
- Une variante a un seul compte (affichage seulement, sans preuve d'identite par membre) reste possible plus tard mais n'est **pas** faite maintenant et ne remplacerait pas le critere a deux membres.

## Ce qui est pret pour le spike

Issu des SUMMARY 02-08 et 02-25 :

- Spike cote serveur derriere le drapeau `PROSPERITY_MCP_APPS_SPIKE`, **desactive par defaut** (modes `computed` / `absent`).
- Outils `spike_show_app` (`visibility: ['model', 'app']`) et `spike_app_ping` (`visibility: ['app']`), ressource `ui://prosperity/spike.html`.
- `ui.domain` calcule depuis l'URL MCP canonique.
- Drapeau actif : l'application refuse de demarrer si `ui/dist/spike/index.html` est absent ; l'image deployee le contient.
- Risque connu a observer : le HTML du spike empaquete pese environ 235 000 caracteres, au-dessus de la limite de 150 000 caracteres des resultats d'outil de la doc Claude (qui peut s'appliquer ou non a `resources/read`). Repli si claude.ai le refuse : client `postMessage` ecrit a la main, sans la classe `App` d'ext-apps.

Faits utiles issus de 02-26 : claude.ai s'enregistre par CIMD avec le `client_id` `https://claude.ai/oauth/mcp-oauth-client-metadata` ; la connexion du compte A fonctionne de bout en bout.

## Ce qui reste a jouer (UAT)

1. Sur l'hote, activer le drapeau par un drop-in d'environnement (`PROSPERITY_MCP_APPS_SPIKE=computed`), puis redemarrer l'application et `cloudflared` avec `systemctl --user start ...` (unites Quadlet). Dans claude.ai, deconnecter puis reconnecter le connecteur pour rafraichir la liste d'outils.
2. Jouer **les deux bras** (`computed`, puis `absent` pour `ui.domain`) avec **les deux membres**, chacun dans une nouvelle conversation :
   - (a) « Affiche l'app d'essai Prosperity » : l'iframe s'affiche-t-elle ?
   - (b) bouton « Verifier mon identite » : `callServerTool` renvoie-t-il le nom du **bon** membre (identite propre a chaque membre) ?
   - (c) `spike_app_ping` est-il absent de la liste d'outils vue par le modele ?
   - (d) capture, horodatage, identifiant `ofid_...` en cas d'echec ; surveiller aussi le comportement face au HTML d'environ 235 000 caracteres.
3. Rejouer au moins un bras un autre jour (rendu signale comme variable selon les jours).
4. **Tache 2** : ecrire `02-SPIKE-MCP-APPS.md` (protocole, tableau des resultats, section `## Decision`) et ajouter la ligne datee a la table Key Decisions de `.planning/PROJECT.md`. Retenir « canal de confirmation = MCP App » seulement si (a), (b), (c) sont vrais pour les deux membres et au moins un bras stable sur deux jours ; sinon « repli = page d'approbation hors bande (POL-04) ». Sans hostname ni identifiant de compte dans le compte rendu (T-02-60).
5. **Remettre `PROSPERITY_MCP_APPS_SPIKE=off`**, redemarrer, reconnecter : verifier que les outils `spike_*` ont disparu (T-02-59 ; ils ne doivent pas entrer dans le contrat additif).

## Task Commits

Aucun commit de tache (aucune tache executee). Seul le commit de metadonnees contenant ce SUMMARY est produit.

## Deviations from Plan

Le plan est differe dans son ensemble par decision humaine (non une deviation automatique). Aucun changement de code, aucune action sur le serveur.

## Issues Encountered

Aucun ; le blocage (second compte indisponible) est exogene et connu.

## Known Stubs

Aucun stub introduit (aucun code touche).

## Threat Flags

Aucune nouvelle surface. T-02-59 (outils `spike_*` laisses actifs) reste a mitiger au moment du spike : le drapeau est `off` par defaut et n'a pas ete modifie.

## Next Phase Readiness

- La phase 5 ne sait pas encore quel canal de confirmation construire : la decision reste a prendre apres le spike. Repli documente : page d'approbation hors bande (POL-04).
- Ce plan est `halted` : les plans qui en dependent sont signales comme bloques jusqu'a la reprise et au re-SUMMARY en `complete`.

## Self-Check: PASSED (sur le contenu du SUMMARY seulement)

- Le spike n'a PAS ete execute : aucune observation, aucun resultat, aucune decision n'est affirme.
- `02-SPIKE-MCP-APPS.md` : absent, comme attendu pour un plan differe.
- `.planning/PROJECT.md` : inchange.
- `commits: 0` mesure au moment de l'ecriture (docs seulement, aucun commit de tache).

---
*Phase: 02-connecteur-claude-et-identit-du-foyer*
*Completed (clos comme differe): 2026-12-25*
