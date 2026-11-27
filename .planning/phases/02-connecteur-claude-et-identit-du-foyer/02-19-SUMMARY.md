---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 19
subsystem: identity
tags: [admin, revocation, governance, step-up, oauth, passkey, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: confirmStepUp, verifyStepUp, helper adminStepUp (plan 02-17)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: requireAdminSession, adminOf, sessions d'admin, page des membres (plan 02-16)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: statut du membre relu à chaque appel /mcp (plan 02-04), oidc_payloads et refresh rotatif (plans 02-10 et 02-11), audit en ajout seul (plan 02-09)
provides:
  - "Domaine : decideRevocation et decidePromotion (garde du dernier admin, auto-révocation comprise)"
  - "Application : revokeMember et promoteMember, une transaction chacune, auditées (member.revoke, member.promote)"
  - "Ports MemberGovernanceStore, GovernanceTransaction, GovernanceUnitOfWork ; adaptateurs createMemberGovernanceStore et createGovernanceUnitOfWork"
  - "Web : POST /members/:id/revoke (step-up member.revoke lié à { memberId }), bouton Révoquer sur la page des membres"
  - "Tests : test/revocation.int.test.ts (traceur + refus), tests unitaires du domaine et de l'application"
affects: [02-20, 02-21, 02-22]

plan_head_before: 0785bdaa3b75d015291be5691f0c050276aa8f36
plan_head_after: ad776ec6085bd0237250fb641bbbc5f8570a5afa
commits: 3

actuals:
  tokens: 13000
  tasks: 2
  commits: 3

tech-stack:
  added: []
  patterns:
    - "Gouvernance en une transaction : un seul SELECT … FOR UPDATE trié par identifiant (acteur, cible et tous les admins actifs) puis décision du domaine sur ce que le verrou a relu ; un refus rendu sans lever n'a rien écrit, pas même l'audit"
    - "Révocation = suspension : status revoked, passkeys disabled_at, DELETE oidc_payloads (account_id du membre et tout ce qui porte le grant_id de ses grants), sessions d'admin revoked_at, audit ; la ligne du membre et son historique restent"
    - "Refus de gouvernance rendus en JSON {error} (403, 404, 409) ; admin.js les affiche par textContent, jamais en HTML"

key-files:
  created:
    - src/modules/identity/domain/governance.ts
    - src/modules/identity/domain/governance.test.ts
    - src/modules/identity/application/governance.ts
    - src/modules/identity/application/governance.test.ts
    - src/modules/identity/adapters/db/member-governance-store.ts
    - src/web/admin/member-routes.ts
    - test/revocation.int.test.ts
  modified:
    - src/modules/identity/application/ports.ts
    - src/modules/identity/adapters/db/unit-of-work.ts
    - src/modules/identity/public.ts
    - src/web/admin/admin-app.ts
    - src/web/admin/pages/members-page.ts
    - src/web/assets/admin.js
    - src/composition/admin.ts

key-decisions:
  - "Port de gouvernance séparé (GovernanceUnitOfWork) plutôt qu'un champ de plus sur IdentityTransaction : les deux harnais de test qui implémentent IdentityTransaction n'ont pas à changer, et chaque acte de gouvernance n'ouvre que ce dont il a besoin (store et audit)"
  - "L'acteur est relu et verrouillé en base dans la transaction : le rôle du Principal de la session n'est jamais cru (un admin rétrogradé entre-temps est refusé)"
  - "Une cible dont l'identifiant n'est pas un UUID est traitée comme absente (404 après step-up), jamais une erreur SQL 500"

requirements-completed: [CONN-07, FOY-04]

duration: 75min
completed: 2026-11-27
status: complete
---

# Phase 2 Plan 19 : Révocation d'un membre par l'admin Summary

**Un admin révoque un membre depuis la page des membres (step-up `member.revoke` lié à l'identifiant cible) : le jeton d'accès encore valide de ce membre reçoit 401 dès l'appel suivant, son refresh token renvoie `invalid_grant`, sa passkey ne se connecte plus, ses payloads OAuth et ses sessions d'admin disparaissent, et `member.revoke` est audité dans la même transaction, sans jamais supprimer le membre.**

## Ce qui a été construit

Tâche 1 (tracer). Domaine pur `governance.ts` : `decideRevocation` refuse, dans l'ordre, l'acteur qui n'est pas un admin actif, la cible absente, la cible déjà révoquée, puis la révocation du dernier admin actif (auto-révocation comprise) ; `decidePromotion` refuse l'acteur non admin, la cible absente, révoquée ou déjà admin. Application : `revokeMember` ouvre une transaction du port `GovernanceUnitOfWork`, verrouille acteur, cible et admins actifs (`SELECT … FOR UPDATE` trié), laisse le domaine décider, puis écrit dans cet ordre statut `revoked` (avec `revoked_at` de l'horloge), passkeys désactivées, suppression de `oidc_payloads`, sessions d'admin révoquées et audit `member.revoke`. `promoteMember` passe le rôle à `admin` et audite `member.promote` ; sa route est le plan 02-20. L'adaptateur `member-governance-store.ts` est lié à la transaction Kysely (`unit-of-work.ts` expose `createGovernanceUnitOfWork`). Côté web, `member-routes.ts` monte `POST /members/:id/revoke` derrière `requireAdminSession` et `confirmStepUp` (action `member.revoke`, paramètres `{ memberId }` pris dans l'URL) ; refus en JSON (403 non admin, 404 inconnu, 409 déjà révoqué ou dernier admin). La page des membres affiche un bouton « Révoquer » pour chaque membre actif ; `admin.js` joue options puis assertion puis l'acte et recharge la page. `composition/admin.ts` câble le tout (`governanceDeps`).

Traceur contre PostgreSQL réel (`test/revocation.int.test.ts`) : Carole (admin, connectée par passkey) et Bruno (membre, flux OAuth complet jusqu'au jeton d'accès et au refresh token). Avant : `POST /mcp` avec le jeton de Bruno répond 200. Carole révoque Bruno par la page avec son step-up. Après : le même jeton répond 401 ; le refresh répond `invalid_grant` ; la passkey de Bruno échoue au login de l'interaction OAuth (réponse non 200, aucune redirection vers le client) ; `oidc_payloads` ne contient plus aucune ligne d'`account_id` de Bruno ; sa ligne `members` existe avec `status = 'revoked'` et `revoked_at` renseigné ; ses passkeys sont toutes désactivées ; une seule ligne d'audit `member.revoke` (acteur Carole, cible Bruno).

Tâche 2 (TDD). `governance.test.ts` du domaine : chaque branche et chaque borne (la liste des admins actifs avec et sans la cible, auto-révocation avec un ou deux admins, acteur révoqué, ordre des refus) avec `toEqual` exact sur le `Result`. `governance.test.ts` de l'application sur faux en mémoire (jamais `vi.mock(`, jamais PostgreSQL, `fixedClock`) : ordre exact des cinq écritures et de l'audit, verrou sur `[acteur, cible]`, une transaction, refus sans aucune écriture ni audit, acteur du jeton rétrogradé en base refusé, promotion. Intégration ajoutée : sans assertion, nonce d'un autre acte ou d'une autre cible = 403 ; seul admin qui se révoque = 409 `last_admin` ; double révocation = 409 sans second audit ; cible inconnue ou non UUID = 404 ; un admin révoqué (Dora) perd sa session d'admin (303 vers `/login`, plus aucune session ouverte en base).

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | e4400e0 | feat : règles de gouvernance, transactions de révocation et de promotion, route et bouton, traceur d'intégration |
| 2 | ea6188a | test : règles et transactions sans base, refus de la révocation par la page |
| 2 (suite) | ad776ec | refactor : refus communs de la révocation et de la promotion factorisés (clone détecté par la gate) |

## TDD (tâche 2)

Plan `type: execute`, tâche 2 `tdd="true"`. Comme aux plans 02-05, 02-09, 02-12, 02-16 et 02-17, le traceur contient par construction la logique que la tâche 2 éprouve : les tests de la tâche 2 étaient verts dès leur première exécution, sans phase RED observable ni commit RED séparé. Compensation par la mesure : la gate `mutation` (Stryker sur domaine et application) passe, les deux décisions sont testées branche par branche avec des valeurs aux bornes de la garde du dernier admin, et chaque refus est comparé à la raison exacte.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] Port de gouvernance séparé de `IdentityTransaction`**
- **Problème :** le plan range le store dans la transaction d'identité (`unit-of-work.ts`). Ajouter un champ obligatoire à `IdentityTransaction` casse les deux harnais de test qui l'implémentent (`test/support/bootstrap-harness.ts`, `invitation-harness.ts`).
- **Correction :** `GovernanceUnitOfWork` et `GovernanceTransaction` (store + audit) dans `ports.ts`, `createGovernanceUnitOfWork` dans `unit-of-work.ts`, comme le plan l'indique pour le fichier. Aucun harnais modifié.
- **Commit :** e4400e0

**2. [Règle 3 - Bloquant] Knip : exports inutilisés**
- `public.ts` n'exporte que `revokeMember`, `GovernanceDeps` et `createGovernanceUnitOfWork` (utilisés par la route et la composition) ; `decideRevocation`, `decidePromotion` et `promoteMember` n'y sont pas réexportés, faute de consommateur avant le plan 02-20 (le plan 02-20 ajoutera `promoteMember` à `public.ts` en câblant sa route). `promoteMember` reste exporté de `application/governance.ts`, utilisé par ses tests.
- **Commit :** e4400e0

**3. [Règle 3 - Bloquant] Seuils de lint et clone détecté par la gate**
- `composeAdminApp` dépassait 60 lignes : `governanceDeps` extrait ; `createMemberGovernanceStore` dépassait 60 lignes : `lockMembers` extrait. `decideRevocation` et `decidePromotion` répétaient trois refus (clone `new-clone`) : `findActiveTarget` les porte. Aucun seuil touché.
- **Commit :** e4400e0, ad776ec

### Choix

**4. [Choix] Refus rendus en JSON et non en « page d'erreur échappée »**
- Le plan parle d'une page d'erreur ; la route est appelée par `fetch` depuis `admin.js` comme celles des invitations. Les refus sont des codes JSON (`last_admin`, `already_revoked`, `not_found`, `forbidden`) que le script affiche par `textContent` : aucune valeur du serveur ne passe jamais en HTML.

**5. [Choix] Fichier `member-routes.ts` (singulier)**
- Suit le plan et les plans 02-20 et 02-22, qui l'étendent. Il coexiste avec `members-routes.ts` (pluriel, `GET /` de la page des membres) créé au plan 02-16.

**Total des déviations :** 5 (3 automatiques, 2 choix). Aucun changement de périmètre.

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full` (reports/gate.json) ; `integration`, `mutation`, `coverage`, `duplication`, `deadcode`, `arch`, `lint`, `typecheck` passent. `lint-security` reste advisory : 217 constats (aucun nouveau par ce plan). `duplication` : cinq `clone-in-tests` advisory (dont un dans `governance.test.ts`, appels répétés de la décision) ; aucun `new-clone`. `test/contract/**` et le snapshot `tools-list` non touchés (aucun outil MCP ajouté) ; aucune route sur l'application publique (tout vit dans `createAdminApp`) ; aucune dépendance ajoutée ; aucun fichier de `quality/**` touché.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-39 mitigé : statut relu à chaque requête (401 prouvé de bout en bout), payloads OAuth supprimés, passkeys désactivées, sessions d'admin révoquées. T-02-41 mitigé : audit `member.revoke` dans la transaction de l'effet, table en ajout seul (un refus n'écrit rien). T-02-42 mitigé : step-up lié à l'action `member.revoke` et à l'identifiant cible (nonce d'un autre acte ou d'une autre cible = 403 testé), `Origin` et `Sec-Fetch-Site` exigés par `sameOriginWrites`, `SameSite=Strict`. T-02-SC : aucune installation.

## Notes pour les plans suivants

- 02-20 : ajouter `promoteMember` (et son type `GovernanceDeps` déjà exporté) à `public.ts` en montant `POST /members/:id/promote` dans `member-routes.ts` (même `confirmStepUp`, action `member.promote`, `{ memberId }`) ; les tests d'un plan antérieur qui rétrogradent ou révoquent le seul admin devront amorcer un second admin avant d'ajouter la contrainte SQL du dernier admin. Le traceur de ce plan amorce Carole avant de rétrograder le membre du fixture OAuth, donc il reste compatible avec un déclencheur différé « au moins un admin actif ».
- 02-22 : la réactivation part d'un membre `revoked` ; ses passkeys restent `disabled_at` (le plan l'exige), ses grants et refresh tokens sont déjà supprimés.
- La cérémonie en navigateur réel (clic sur « Révoquer », `startAuthentication`, rechargement) n'est pas exécutée par les tests : le pilote joue les mêmes routes JSON. Une vérification manuelle avec une vraie passkey reste à faire.
- La course entre un refresh en vol et la révocation est acceptée (A9) : le refresh échoue au tour suivant, et un jeton d'accès déjà émis est refusé par le statut relu.

## Self-Check: PASSED

- Fichiers : les 7 fichiers créés et 7 modifiés existent ; `git status` propre avant ce résumé.
- Commits : e4400e0, ea6188a et ad776ec présents dans l'historique de la branche ; `git rev-list --count 0785bda..HEAD` = 3 avant le commit du résumé.
