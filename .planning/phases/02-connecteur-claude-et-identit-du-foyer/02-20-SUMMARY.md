---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 20
subsystem: identity
tags: [admin, promotion, governance, step-up, last-admin, sql-guard, fast-check, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: decidePromotion, promoteMember, GovernanceUnitOfWork, member-routes.ts, page des membres (plan 02-19)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: confirmStepUp, helper adminStepUp (plan 02-17)
provides:
  - "Web : POST /members/:id/promote (step-up member.promote lié à { memberId }), bouton « Promouvoir admin », promotion jouée par admin.js"
  - "Public : promoteMember exporté par modules/identity/public.ts"
  - "SQL : prosperity.ensure_active_admin() et CONSTRAINT TRIGGER members_keep_one_admin (migration 0006_last_admin), jugé au COMMIT"
  - "Tests : test/governance.int.test.ts (traceur et garde SQL), governance.properties.test.ts (fast-check), helper seedStandingAdmin"
affects: [02-21, 02-22]

plan_head_before: fa4e308197a16a3a4194e663802fba60b2ded0d2
plan_head_after: e3b20d47b7e00c06d4ab4338f8d9d6adb24cc6d5
commits: 3

actuals:
  tokens: 12000
  tasks: 2
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Un seul traitement d'acte de gouvernance (perform) paramétré par GovernanceAct : action de step-up, transaction, table des refus ; révocation et promotion ne diffèrent que par ces trois valeurs"
    - "Garde d'invariant en SQL par contrainte différée : jugée au COMMIT sur l'état final, donc une même transaction peut révoquer un admin et en promouvoir un autre"

key-files:
  created:
    - db/migrations/0006_last_admin.sql
    - src/modules/identity/domain/governance.properties.test.ts
    - test/governance.int.test.ts
  modified:
    - src/web/admin/member-routes.ts
    - src/web/admin/pages/members-page.ts
    - src/web/assets/admin.js
    - src/modules/identity/public.ts
    - test/support/members.ts
    - test/passkey.int.test.ts
    - test/oauth-refresh.int.test.ts
    - test/admin-session.int.test.ts

key-decisions:
  - "Refus de la promotion rendus en JSON (403 forbidden, 404 not_found, 409 already_admin / target_revoked), comme ceux de la révocation du plan 02-19 : admin.js les affiche par textContent"
  - "La garde SQL ne s'applique que si le foyer existe (ligne household présente) ; elle est portée par un déclencheur AFTER UPDATE OR DELETE, pas sur INSERT : l'amorçage du premier admin n'est pas gêné"

requirements-completed: [FOY-04]

duration: 45min
completed: 2026-11-27
status: complete
---

# Phase 2 Plan 20 : Promotion d'un admin et garde du dernier admin Summary

**L'admin promeut un membre actif depuis la page des membres par un acte séparé (step-up `member.promote` lié à l'identifiant cible, audit `member.promote`), Claude voit `role: 'admin'` dès l'appel suivant, et le foyer ne peut plus rester sans admin actif ni par le domaine, ni par le service, ni par SQL (contrainte différée jugée au COMMIT).**

## Ce qui a été construit

Tâche 1 (tracer). `member-routes.ts` traite révocation et promotion avec un seul `perform` paramétré par un `GovernanceAct` (action de step-up, transaction, table de refus), ce qui évite un clone entre les deux routes. `POST /members/:id/promote` exige un step-up d'action `member.promote` et de paramètres `{ memberId }`, puis appelle `promoteMember` ; refus : 403 acteur non admin, 404 cible inconnue ou non UUID, 409 cible déjà admin ou révoquée. `promoteMember` est ajouté à `public.ts` (consommé par la route, donc sans export mort pour knip). La page des membres affiche « Promouvoir admin » pour chaque membre actif non admin ; `admin.js` joue le step-up puis l'acte et recharge la page.

Traceur contre PostgreSQL réel (`test/governance.int.test.ts`) : Alice (admin, passkey logicielle) et Bruno (membre). Alice promeut Bruno par la page ; le `get_household_context` de Bruno (jeton frais, vrai client MCP) rend `member.role === 'admin'` après avoir rendu `member`. Une seule ligne d'audit `member.promote` (acteur Alice, cible Bruno), aucune `member.revoke`. Alice, seule admin, tente de se révoquer par la page : 409 `last_admin`, `status = 'active'` en base, aucun audit. Un nonce `member.promote` présenté à `/members/:id/revoke` est refusé (403), la promotion sans assertion aussi ; promouvoir un admin (409), un révoqué (409), un inconnu ou un non UUID (404) ne change rien.

Tâche 2 (TDD). Propriété fast-check (`governance.properties.test.ts`) : pour des foyers de 1 à 5 membres (au moins un admin actif au départ) et des suites de 0 à 30 actes (promotions et révocations, acteur et cible quelconques, auto-révocation comprise) appliqués seulement quand `decidePromotion` / `decideRevocation` les acceptent, `activeAdmins >= 1` après chaque acte ; seconde propriété : un acte refusé ne change rien, un acte accepté change exactement la cible. SQL : `0006_last_admin.sql` pose `prosperity.ensure_active_admin()` (`SET search_path = pg_catalog`, SQLSTATE `P0001`) et `members_keep_one_admin` (`CONSTRAINT TRIGGER … AFTER UPDATE OR DELETE … DEFERRABLE INITIALLY DEFERRED FOR EACH ROW`). Cas SQL sous le rôle applicatif : révoquer ou rétrograder le seul admin échoue au COMMIT (`P0001`) et ne change rien ; avec un second admin la révocation réussit ; révoquer l'admin puis en promouvoir un autre dans la même transaction réussit (jugé au COMMIT) ; sans ligne `household`, la garde ne s'applique pas.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | a6cf04e | feat : route et bouton de promotion, acte de gouvernance factorisé, traceur d'intégration |
| 2 (RED) | 7822d10 | test : propriété du dernier admin et cinq cas SQL ; deux échouent faute de déclencheur (observé : `expected undefined to be 'P0001'`) |
| 2 (GREEN) | e3b20d4 | feat : migration 0006, amorçage des trois tests qui révoquaient le seul admin |

## TDD (tâche 2)

RED observé et commité séparément : les cas « révocation du seul admin » et « rétrogradation du seul admin » échouaient sans le déclencheur, les trois autres cas SQL et la propriété (qui éprouve le domaine du plan 02-19) passaient déjà, comme attendu. GREEN : la migration seule les fait passer. Aucun REFACTOR séparé.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] Trois tests antérieurs révoquaient le seul admin du foyer**
- **Trouvé pendant :** tâche 2, suite d'intégration complète
- **Problème :** la contrainte refuse toute modification de `members` quand le foyer n'a plus d'admin actif ; `test/passkey.int.test.ts` (`[passkey:revoked]`, foyer sans admin), `test/oauth-refresh.int.test.ts` (membre du fixture, seul admin) et `test/admin-session.int.test.ts` (`[admin-session:revoked-after-login]`, `WHERE role = 'admin'`) échouaient.
- **Correction :** amorçage d'un second admin avant la révocation (helper `seedStandingAdmin` dans `test/support/members.ts` pour passkey ; admin Dora inline pour les deux autres, supprimée en `finally` dans oauth-refresh ; le test admin-session ne révoque plus qu'Alice). Aucune assertion modifiée.
- **Commit :** e3b20d4

**2. [Règle 3 - Bloquant] Seuils de lint et de types**
- Le `describe` du traceur dépassait 60 lignes (scindé en deux), `JSON.parse` renvoyait `any` dans un `map` (validé par zod), `let state` typé `readonly GovernedMember[]` (TS4104), assertion `toHaveLength` demandée par sonarjs. Aucun seuil touché.

### Choix

**3. [Choix] Refus de la promotion en JSON et non en page d'erreur échappée**
- Même décision que le plan 02-19 : la route est appelée par `fetch` depuis `admin.js`, qui affiche le code par `textContent`.

**Total des déviations :** 3 (2 automatiques, 1 choix). Aucun changement de périmètre.

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full` (reports/gate.json) ; `integration` (258 tests), `unit`, `mutation`, `coverage`, `deadcode`, `arch`, `lint`, `typecheck`, `format` passent. `lint-security` reste advisory : 218 constats (217 avant ; le nouveau est dans `governance.properties.test.ts`, accès indexé du tableau de membres par un indice généré). `duplication` : cinq `clone-in-tests` advisory, aucun `new-clone`. `test/contract/**` et le snapshot `tools-list` non touchés ; aucun outil MCP ajouté ; aucune dépendance ajoutée ; aucun fichier de `quality/**` ni chemin protégé touché.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-40 mitigé aux trois niveaux : domaine (`decideRevocation`, plan 02-19), service (verrou `FOR UPDATE` des admins actifs, plan 02-19) et déclencheur différé `members_keep_one_admin`, plus propriété fast-check. T-02-SC : aucune installation.

## Notes pour les plans suivants

- Toute modification de `members` (UPDATE ou DELETE) dans une base dont le foyer existe exige désormais qu'un admin actif existe au COMMIT : un test qui amorce un foyer sans admin puis met à jour un membre doit amorcer un admin d'abord (`seedStandingAdmin`). L'INSERT n'est pas gardé.
- 02-21 : si la page des membres ou `admin.js` sont touchés aussi, les ajouts du plan 02-20 sont additifs (`promote-member` dans `actions`, deux messages `already_admin` / `target_revoked`, bouton dans `row`).
- 02-22 : la réactivation d'un membre révoqué n'est pas gênée par la garde (elle ajoute un admin actif, jamais ne l'enlève).
- La cérémonie en navigateur réel (clic sur « Promouvoir admin », `startAuthentication`, rechargement) n'est pas exécutée par les tests : le pilote joue les mêmes routes JSON. Vérification manuelle avec une vraie passkey à faire.

## Self-Check: PASSED

- Fichiers : `db/migrations/0006_last_admin.sql`, `test/governance.int.test.ts` et `src/modules/identity/domain/governance.properties.test.ts` existent ; les neuf fichiers modifiés sont commités.
- Commits : a6cf04e, 7822d10 et e3b20d4 présents ; `git rev-list --count fa4e308..HEAD` = 3 avant le commit du résumé.
