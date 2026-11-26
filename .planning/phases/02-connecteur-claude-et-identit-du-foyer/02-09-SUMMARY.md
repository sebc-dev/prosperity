---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 09
subsystem: identity
tags: [bootstrap, audit, postgres, webauthn, kysely, tracer, tdd]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: ports WebAuthnCeremonies, ChallengeStore, authentificateur logiciel, connexion par passkey (plan 02-05)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: configuration validée (`adminOrigin`, `bootstrapSecret`, `rpId`) et `Clock` (plan 02-02)
provides:
  - "Tables prosperity.audit_log (ajout seul) et prosperity.admin_sessions (migration 0004_admin) ; usage de défi `bootstrap`"
  - "Domaine validateBootstrapInput ; application constantTimeEqual, startBootstrap, finishBootstrap, consumeAnnouncedChallenge"
  - "Ports UnitOfWork (reserveMemberId, transact), IdentityTransaction et AuditStore ; adaptateurs createIdentityUnitOfWork et createAuditStore"
  - "Action d'audit `household.bootstrap` d'acteur `bootstrap`"
affects: [02-14, 02-16, 02-18, 02-21]

plan_head_before: 3a887b4fd6595f31247fd11ad6b1a61d151c35e3
plan_head_after: 7fcaf40fe89c06a1759c5066a431f9fc63ea46b4

actuals:
  tokens: 20000
  tasks: 2
  commits: 2

tech-stack:
  added: []
  patterns:
    - "Unité de travail `transact(work)` : `work` reçoit des dépôts liés à une transaction Kysely ; toute exception annule"
    - "Singleton protégé par `INSERT … ON CONFLICT DO NOTHING RETURNING` : la finalisation concurrente attend, puis constate `false`"
    - "Défi désigné par `clientDataJSON` et consommé avant toute autre vérification (helper partagé `consumeAnnouncedChallenge`)"

key-files:
  created:
    - db/migrations/0004_admin.sql
    - src/modules/identity/domain/bootstrap.ts
    - src/modules/identity/domain/bootstrap.test.ts
    - src/modules/identity/application/secrets.ts
    - src/modules/identity/application/secrets.test.ts
    - src/modules/identity/application/challenge.ts
    - src/modules/identity/application/bootstrap.ts
    - src/modules/identity/application/bootstrap.test.ts
    - src/modules/identity/adapters/db/unit-of-work.ts
    - src/modules/identity/adapters/db/audit-store.ts
    - test/identity-bootstrap.int.test.ts
    - test/support/bootstrap-harness.ts
  modified:
    - src/modules/identity/application/ports.ts
    - src/modules/identity/application/passkey-login.ts
    - src/modules/identity/adapters/db/tables.ts
    - src/modules/identity/public.ts

key-decisions:
  - "Singleton du foyer par `ON CONFLICT DO NOTHING` plutôt que par capture d'une violation de clé : une violation 23505 avorterait la transaction ; ici la seconde finalisation attend la première, ne reçoit aucune ligne et rend `already-initialized` sans exception"
  - "Le défi de bootstrap a son propre usage `bootstrap` : la contrainte CHECK de 0003 est remplacée par une version élargie dans 0004 (forward-only), et le défi ne peut servir ni à une connexion ni à un enrôlement ordinaire"
  - "Ordre des refus de startBootstrap : foyer existant, secret absent, secret faux, saisie invalide. La saisie n'est validée qu'après le secret ; aucun refus n'écrit de défi ni ne réserve d'identifiant"
  - "L'audit a des clés étrangères vers `members` et une contrainte `(actor_kind = 'member') = (actor_member_id IS NOT NULL)` ; le déclencheur couvre aussi TRUNCATE, dont le droit est retiré au rôle applicatif"
  - "Seul le secret vit dans l'environnement ; nom du foyer, nom affiché et email-étiquette sont des entrées du bootstrap, contexte du défi (jsonb), relu et contrôlé par un garde de type à la finalisation"

requirements-completed: [FOY-01]

duration: 40min
completed: 2026-11-26
status: complete
---

# Phase 2 Plan 09 : Bootstrap du premier admin et audit en ajout seul Summary

**Avec le secret d'environnement, `startBootstrap` puis `finishBootstrap` créent en une transaction le foyer, le premier admin, sa passkey et la ligne d'audit `household.bootstrap` (acteur `bootstrap`) ; toute nouvelle tentative est refusée, y compris sous concurrence, et l'audit est en ajout seul par REVOKE et déclencheur.**

## Accomplissements

- Migration `0004_admin.sql` : `audit_log` (actions tracées dans la transaction de leur effet, acteur `member | cli | bootstrap`), `REVOKE UPDATE, DELETE, TRUNCATE` au rôle `prosperity_app` et déclencheurs `BEFORE UPDATE OR DELETE` / `BEFORE TRUNCATE` qui lèvent `audit_log est en ajout seul` ; `admin_sessions` (condensat de jeton unique, lue au plan 02-16) ; usage de défi `bootstrap`.
- Domaine pur `validateBootstrapInput` : espaces rognés, nom du foyer 1-100, nom affiché 1-80, email-étiquette 3-254 contenant un `@`, longueurs en points de code comme `char_length`.
- `constantTimeEqual` : `timingSafeEqual` sur condensats SHA-256 (32 octets toujours, jamais de levée, longueur du secret non divulguée).
- `startBootstrap(deps, { secret, input })` et `finishBootstrap(deps, response)` : l'enrôlement est vérifié contre `config.adminOrigin` seule, puis une transaction `transact` écrit foyer, membre `admin`, passkey et audit. Le secret n'apparaît ni dans un message, ni dans une valeur rendue, ni dans l'audit.
- `createIdentityUnitOfWork(db)` et `createAuditStore(db)` ; `IDENTITY_COLUMNS` et `IdentityTables` couvrent `audit_log` et `admin_sessions` (le test de dérive du plan 02-03 passe sans modification).
- Traceur d'intégration : base sans foyer, authentificateur logiciel sur l'origine d'admin, un foyer, un admin actif, une passkey, une ligne d'audit, puis `finishPasskeyLogin` avec la même passkey rend l'id de l'admin.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | af5389b | feat : migration 0004, domaine, secrets, service, ports, unité de travail, audit, test traceur |
| 2 | 7fcaf40 | test : domaine, secrets, service (faux en mémoire), réutilisation, course, secret faux ou absent, audit en ajout seul |

## TDD (tâche 2)

Comme au plan 02-05, le traceur de la tâche 1 contient par construction toute la logique que la tâche 2 éprouve : les tests de la tâche 2 étaient verts dès leur première exécution, sans phase RED observable ni commit RED séparé. Compensation par la mesure : la gate `mutation` (Stryker, domaine et application) passe, et les tests posent des valeurs aux bornes exactes (100/101, 80/81, 254/255, `a@` / `a@b`, 100 émojis) ainsi qu'un test par champ du contexte de défi.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] Usage de défi `bootstrap` impossible avec la contrainte de 0003**
- **Trouvé pendant :** tâche 1
- **Problème :** le plan demande un défi `purpose: 'bootstrap'`, mais `webauthn_challenges.purpose` n'acceptait que `authentication | registration` (migration 0003, déjà appliquée, forward-only).
- **Correction :** 0004 remplace `webauthn_challenges_purpose_check` par une version élargie ; `ChallengePurpose` et `tables.ts` suivent.
- **Commit :** af5389b

**2. [Règle 3 - Bloquant] `max-lines-per-function` et `max-lines` sur les tests**
- **Trouvé pendant :** tâches 1 et 2 (ESLint bloquant)
- **Correction :** fixture et helpers hors des `describe` ; faux en mémoire du bootstrap déplacés dans `test/support/bootstrap-harness.ts` (fichier non prévu au plan, dans la lignée de `test/support/identity-fakes.ts`) ; `describe` découpés. Aucun seuil touché.
- **Commit :** af5389b, 7fcaf40

**3. [Règle 3 - Bloquant] Clone détecté par `duplication` entre `finishBootstrap` et `finishPasskeyLogin`**
- **Trouvé pendant :** tâche 2 (gate)
- **Correction :** `consumeAnnouncedChallenge` (`application/challenge.ts`) rassemble l'extraction du défi dans `clientDataJSON` et sa consommation ; `passkey-login.ts` l'utilise aussi (refactor sans changement de comportement, ses tests passent inchangés).
- **Commit :** 7fcaf40

**4. [Règle 3 - Bloquant] Knip : exports inutilisés**
- **Trouvé pendant :** tâche 2 (gate `deadcode`)
- **Problème :** `public.ts` devait exporter `validateBootstrapInput` et `constantTimeEqual`, que personne n'importe encore hors du module ; knip interdit les exports inutilisés.
- **Correction :** `public.ts` n'exporte que ce qui est consommé (`startBootstrap`, `finishBootstrap`, `BootstrapDeps`, `createIdentityUnitOfWork`, `createAuditStore`, ce dernier par le test d'intégration). Le plan 02-14 réexportera `validateBootstrapInput` s'il l'appelle depuis l'écoute d'admin.
- **Commit :** 7fcaf40

**5. [Règle 3 - Bloquant] gitleaks sur un secret de test à forte entropie**
- **Correction :** `WRONG_SECRET = 'wrong-secret-'.repeat(3)`, sans toucher à la configuration de gitleaks (chemin protégé).

### Choix

**6. [Choix] Signatures `startBootstrap(deps, { secret, input })` et `finishBootstrap(deps, response)`**
- Dépendances en premier paramètre, comme `startPasskeyLogin(deps)` (plan 02-05).

**7. [Choix] `PasskeyStore` inchangé, écriture de passkey dans `IdentityTransaction.addPasskey`**
- 02-05 annonçait un `PasskeyStore.add` : ajouter la méthode aurait cassé les faux de `passkey-login.test.ts` et la passkey doit de toute façon être écrite dans la transaction du bootstrap. Les plans d'enrôlement ultérieurs (02-12, 02-21) définiront leur propre écriture, éventuellement en réutilisant l'insertion de `unit-of-work.ts`.

**Total des déviations :** 7 (5 bloquantes, 2 choix). Impact : aucun changement de périmètre.

## Vérification (gate filtrée du plan 02-02)

`pnpm quality` : tous les checks passent (typecheck, lint, arch, format, unit, integration, coverage, mutation, sast, secrets, duplication, escape-hatches, selftest, cve, container, workflows) sauf :
- `deadcode` : 8 constats, tous de la famille attendue : 7 dépendances en attente d'un plan suivant (`@modelcontextprotocol/core`, `ext-apps`, `@simplewebauthn/browser`, `express-rate-limit`, `oidc-provider`, `@types/oidc-provider`, `vite-plugin-singlefile`) et le constat connu `owners : @sebc-dev` (correctif humain dans `quality/**`).
- `lint-security` : advisory, constats préexistants dans `quality/**` ; le seul constat nouveau (`bootstrap.test.ts`, objet indexé par une variable) a été supprimé avant le commit de la tâche 2.

La passe de gate complète précède le dernier ajustement des tests (`WRONG_SECRET`, clé calculée du contexte) ; après celui-ci, `tsc`, ESLint, Biome et les tests unitaires du module ont été rejoués verts.

## Known Stubs

Aucun. `admin_sessions` est créée sans code appelant : c'est le contrat du plan 02-16, pas un stub.

## Threat Flags

Aucun. T-02-25 est mitigé : secret comparé en temps constant, clé primaire singleton, refus après succès, test de concurrence (`[bootstrap:race]`) ; la limitation de débit et l'écoute d'admin séparée relèvent du plan 02-14. T-02-28 : `REVOKE` au rôle applicatif et déclencheur pour tous, refus prouvés ici sous le rôle applicatif et sous le rôle d'administration de la base de test ; la preuve sous les deux rôles de production reste au plan 02-14. T-02-30 : le secret n'est jamais rendu ni inclus dans une erreur (tests unitaire et d'intégration). T-02-SC : aucune installation.

## Notes pour les plans suivants

- Le bootstrap vérifie l'origine d'admin ; `userHandle` de l'assertion n'est toujours pas rapproché du membre de la passkey (suivi du plan 02-05). `registrationOptions` utilise les 16 octets de l'UUID réservé du membre comme `userID`, ce qui rend ce rapprochement possible.
- `finishBootstrap` ne revérifie pas le secret : le défi (émis seulement après un secret valide, 5 minutes, usage unique) en tient lieu. Le plan 02-14 doit limiter le débit de `startBootstrap` (essais de secret).
- Un secret d'environnement doit être retiré après le bootstrap (runbook du plan 02-24) ; le foyer créé verrouille de toute façon le service.

## Self-Check: PASSED

- Fichiers : les 12 fichiers créés et 4 modifiés existent (commits af5389b et 7fcaf40, `git status` propre avant ce résumé).
- Commits : af5389b et 7fcaf40 présents dans l'historique de la branche ; `commits: 2` mesuré depuis `plan_head_before`.
