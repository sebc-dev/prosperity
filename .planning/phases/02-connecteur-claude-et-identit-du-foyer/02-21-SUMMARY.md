---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 21
subsystem: identity
tags: [reattachment, passkey, new-device, reactivation, one-time-code, sha-256, postgres, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: codes ATT/INV, invitationState, checkCode/redeemInvitation, consommation atomique (plan 02-12)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: revokeMember, passkeys désactivées, payloads OAuth supprimés (plan 02-19)
provides:
  - "Migration 0007 : prosperity.reattachment_links (haché, usage unique, origine admin_page ou cli, objet new_device ou reactivation)"
  - "Domaine : oneTimeCodeState (partagé avec les invitations), REATTACHMENT_DEFAULT/MIN/MAX_HOURS, RESCUE_LINK_HOURS, validateLinkDuration, decideLinkPurpose, linkExpiry"
  - "Application : issueReattachmentLink, revokeReattachmentLink, checkReattachmentCode, redeemReattachmentLink"
  - "Ports ReattachmentStore, ReattachmentTransaction, ReattachmentUnitOfWork ; adaptateurs createReattachmentStore, createReattachmentUnitOfWork"
  - "Actions d'audit reattachment.issue, reattachment.consume, reattachment.revoke, member.reactivate"
affects: [02-22, 02-26]

plan_head_before: fa4e308197a16a3a4194e663802fba60b2ded0d2
plan_head_after: 439351aa93a3783c500c0fd98d9679814989917b
commits: 5

actuals:
  tokens: 90000
  tasks: 2
  commits: 5

tech-stack:
  added: []
  patterns:
    - "Un lien de rattachement se consomme comme une invitation : défi d'enrôlement (purpose registration, contexte { flow: 'reattachment', memberId, codeHash, purpose }), puis une transaction : verrou du membre, objet du lien confronté à l'état actuel du membre, UPDATE conditionnel atomique, réactivation éventuelle, passkey, audits"
    - "Unité de travail dédiée (ReattachmentUnitOfWork : store + addPasskey + audit), comme GovernanceUnitOfWork : IdentityTransaction et ses deux harnais de test ne changent pas"
    - "Début commun des consommations de code (défi consommé, contexte lu, enrôlement vérifié) dans verifyEnrolment, partagé avec redeemInvitation"

key-files:
  created:
    - db/migrations/0007_reattachment.sql
    - src/modules/identity/domain/one-time-code.ts
    - src/modules/identity/domain/reattachment.ts
    - src/modules/identity/application/reattachment.ts
    - src/modules/identity/application/code-hash.ts
    - src/modules/identity/adapters/db/reattachment-store.ts
    - src/modules/identity/adapters/db/instants.ts
    - test/reattachment-redeem.int.test.ts
    - test/support/reattachment-fixture.ts
    - test/support/reattachment-harness.ts
  modified:
    - src/modules/identity/domain/invitation.ts
    - src/modules/identity/application/invitations.ts
    - src/modules/identity/application/enrolment.ts
    - src/modules/identity/application/ports.ts
    - src/modules/identity/adapters/db/tables.ts
    - src/modules/identity/adapters/db/unit-of-work.ts
    - src/modules/identity/adapters/db/invitation-store.ts
    - src/modules/identity/public.ts

key-decisions:
  - "Les liens de rattachement rendent la même erreur `invitation-unusable` que les invitations pour leurs trois causes de refus (expiré, révoqué, consommé), l'inconnu et un lien devenu sans objet (membre révoqué depuis l'émission pour new_device, réactivé par ailleurs pour reactivation) ; `invalid-code` seulement pour une syntaxe fausse ou un code `INV`"
  - "L'objet du lien est confronté à l'état du membre à l'émission, au contrôle **et** à la consommation (membre verrouillé FOR UPDATE avant l'UPDATE du lien) : un membre révoqué après l'émission ne reçoit pas de passkey, le lien reste intact"
  - "Les anciennes passkeys d'un membre réactivé restent désactivées ; `excludeCredentials` ne liste que les passkeys actives, pour que la réactivation reste possible sur le même appareil (nouvelle passkey, nouvel identifiant)"
  - "`hours` est facultatif à l'émission (24 h par défaut) ; la commande de secours du plan 02-22 passera `RESCUE_LINK_HOURS`"

requirements-completed: [CONN-06, CONN-07]

duration: 95min
completed: 2026-11-27
status: complete
---

# Phase 2 Plan 21 : Rattachement d'une passkey et réactivation Summary

**Un admin (ou la commande de secours) émet un lien `ATT-…` de 80 bits, haché et à usage unique, valable 24 h par défaut (1 h à 7 j) : sa consommation ajoute une passkey au même membre sans changer son identité ni son rôle, et un lien de réactivation remet un membre révoqué `active` en laissant ses anciennes passkeys désactivées.**

## Ce qui a été construit

Tâche 1 (tracer). Migration `0007_reattachment.sql` : `reattachment_links` (condensat de 32 octets unique, `issued_by` nul si et seulement si `issued_via = 'cli'`, échéance postérieure à la création, révoqué et consommé exclusifs). Domaine pur : l'état commun `oneTimeCodeState` est extrait de `invitation.ts` (`invitationState` le réutilise sans changer de comportement) ; `reattachment.ts` porte les durées, `validateLinkDuration`, `decideLinkPurpose` (refuse `new_device` pour un révoqué, `reactivation` pour un actif) et `linkExpiry`. Application : `issueReattachmentLink` (émetteur admin actif relu en base ou `{ kind: 'cli' }`, code tiré de `randomBytes`, condensat, audit `reattachment.issue` dans la transaction, code rendu une fois), `revokeReattachmentLink`, `checkReattachmentCode` (options d'enrôlement du membre existant : `userID` = son UUID, `excludeCredentials` = ses passkeys actives, défi de 5 minutes portant condensat et objet) et `redeemReattachmentLink`. Adaptateur `reattachment-store.ts` et `createReattachmentUnitOfWork`. Traceur contre PostgreSQL réel : un admin émet un lien `new_device` pour Bob, un second authentificateur logiciel s'enrôle, Bob a deux passkeys actives, même identifiant et même rôle, audits `reattachment.issue` puis `reattachment.consume`.

Tâche 2 (TDD). Domaine : bornes de `oneTimeCodeState` (échéance pile, priorités), de `validateLinkDuration` (0 h et 169 h refusées, 1 h et 168 h acceptées), table complète de `decideLinkPurpose`. Application sur faux en mémoire (`test/support/reattachment-harness.ts`, jamais `vi.mock(`) : ordre exact des écritures de la transaction (verrou, consommation, réactivation, passkey, audits), contextes de défi forgés, passkey refusée sans effet, lien consommé, échu ou membre changé entre le contrôle et la consommation. Intégration : réactivation (membre `active`, `revoked_at` nul, ancienne passkey `disabled_at` non nul, nouvelle active, audits `member.revoke`, `reattachment.issue`, `reattachment.consume`, `member.reactivate`) ; refus identiques par `toEqual` strict pour un lien consommé, expiré (horloge avancée de 25 h), révoqué et inconnu ; course de deux consommations (une seule passkey ajoutée) ; stockage haché seulement ; secours `cli` (`issued_by` nul, 1 h, acteur d'audit `cli`) et CHECK de la base ; voie unique d'ajout.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | 7ab201b | feat : migration 0007, état commun des codes, domaine et services du rattachement, adaptateur, traceur d'intégration |
| 2 (refactor) | 23d5af1 | refactor : `verifyEnrolment` et `instantOf` factorisés (clones de la gate) |
| 2 | 0a966d5 | test : domaine, application sur faux, intégration (réactivation, refus, course, secours, voie unique) |
| 2 (refactor) | 9294e60 | refactor : écritures du rattachement distinctes des invitations (clones de la gate) |
| 2 (suite) | 439351a | test : format du code sans expression régulière imbriquée (constat sécurité advisory) |

## TDD (tâche 2)

Plan `type: execute`, tâche 2 `tdd="true"`. Comme aux plans 02-05, 02-09, 02-12, 02-16, 02-17 et 02-19, le traceur contient par construction la logique que la tâche 2 éprouve : les tests étaient verts dès leur première exécution, sans phase RED observable ni commit RED séparé. Compensation par la mesure : la gate `mutation` (Stryker sur le domaine et l'application) passe, avec valeurs aux bornes exactes, `toEqual` sur chaque erreur et sur chaque écriture de la transaction.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] Unité de travail dédiée plutôt que champ de `IdentityTransaction`**
- **Problème :** ajouter `reattachments` à `IdentityTransaction` casse les harnais de test du bootstrap et des invitations (même constat qu'au plan 02-19).
- **Correction :** `ReattachmentTransaction` / `ReattachmentUnitOfWork` dans `ports.ts`, `createReattachmentUnitOfWork` dans `unit-of-work.ts` ; l'insertion de passkey y est factorisée en `insertPasskey` (comportement inchangé de `bindTransaction`).
- **Commit :** 7ab201b

**2. [Règle 3 - Bloquant] Clones détectés par la gate `duplication`**
- **Problème :** deux nouveaux clones `src/` (début de `redeemInvitation` ≈ `redeemReattachmentLink` ; conversions d'instants des deux stores).
- **Correction :** `verifyEnrolment` dans `enrolment.ts` (partagé, `redeemInvitation` en dépend désormais), `adapters/db/instants.ts`, `code-hash.ts` (`hashCode`, `hashFromHex`, partagés avec `invitations.ts`). Comportement des invitations inchangé (leurs tests passent sans modification).
- **Commits :** 23d5af1, 9294e60

**3. [Règle 3 - Bloquant] Knip et seuils de lint**
- `public.ts` n'exporte pas `IssueLinkError`, `LinkIssuer`, `RevokeLinkError` (aucun consommateur avant le plan 02-22, qui les réexportera). Fichiers de test découpés (`reattachment-check.test.ts`, `reattachment-redeem.test.ts`) pour `max-lines` et `max-lines-per-function`. Aucun seuil touché.

### Choix

**4. [Choix] Action d'audit supplémentaire `reattachment.revoke`**
- Le plan ne liste que `reattachment.issue`, `reattachment.consume` et `member.reactivate` ; la révocation d'un lien est un acte d'admin, tracé comme `invitation.revoke` (acteur `member` ou `cli`).

**5. [Choix] Fichiers hors liste du plan**
- `code-hash.ts` (+ test), `instants.ts`, `reattachment-fixture.ts`, `reattachment-harness.ts`, `reattachment-check.test.ts`, `reattachment-redeem.test.ts`, et `enrolment.ts` / `invitation-store.ts` / `invitations.ts` modifiés : conséquences des clones et des seuils ci-dessus.

**Total des déviations :** 5 (3 automatiques, 2 choix). Aucun changement de périmètre.

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full` (reports/gate.json) ; `integration`, `mutation`, `coverage`, `duplication`, `deadcode`, `arch`, `lint`, `typecheck` passent. `lint-security` reste advisory (218 constats au dernier passage, dont un provenant d'une expression régulière de ce plan, corrigé ensuite dans 439351a). Aucun fichier de `quality/**` touché, aucune dépendance ajoutée, `test/contract/**` et la surface `tools/list` non touchés, aucune route ajoutée.

Fichiers partagés avec le plan 02-20 : seul `src/modules/identity/public.ts` est modifié, par ajout d'exports en fin de fichier (`createReattachmentStore`, `createReattachmentUnitOfWork`, types de dépendances et d'erreurs, quatre services). Ni `member-routes.ts`, ni `members-page.ts`, ni `admin.js` ne sont touchés. Le déclencheur `members_keep_one_admin` (migration 0006 du plan 02-20) ne gêne pas les tests : l'admin du fixture reste actif pendant les révocations et réactivations de Bob (membre simple). La migration porte bien le numéro 0007.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-43 mitigé : émission réservée à un admin actif relu en base ou à la commande de secours (le step-up reste au plan 02-22), 80 bits de `randomBytes`, condensat seul stocké (testé : ni le code ni un fragment dans la ligne ou l'audit), 24 h par défaut et 1 h pour le secours, consommation par UPDATE atomique (course testée), révocable, audité. T-02-45 mitigé : anciennes passkeys laissées désactivées (testé), `reactivation` refusé pour un membre actif à l'émission, au contrôle et à la consommation, jetons antérieurs supprimés à la révocation (plan 02-19). T-02-SC : aucune installation.

## Notes pour les plans suivants

- 02-22 : câbler la page d'admin (step-up sur l'émission et la révocation, lien rendu une fois) et la commande de secours (`{ kind: 'cli' }`, `hours: RESCUE_LINK_HOURS`). Ajouter une route publique pour `checkReattachmentCode` / `redeemReattachmentLink` dans `PUBLIC_ROUTES` (et dans le flux OAuth : `ReattachmentDeps` se construit comme `InvitationDeps`, avec `createMemberPasskeys` et `createReattachmentStore`) ; réexporter `IssueLinkError`, `LinkIssuer` et `RevokeLinkError` depuis `public.ts` en les consommant. Afficher le même message pour toutes les causes de refus et limiter le débit de la route de saisie.
- Réactivation : après consommation du lien, le membre est `active` sans grant ni refresh token (supprimés par 02-19) ; il rejoue le flux OAuth avec sa nouvelle passkey. Aucune session d'admin n'est rouverte.
- Suivi `userHandle` de l'assertion (ouvert depuis 02-05) : ce plan n'aggrave rien. Le `userID` de chaque nouvelle passkey est l'UUID du membre existant (donc cohérent avec `userHandle`), et la connexion retrouve le membre par l'identifiant de la passkey, pas par `userHandle`. Le rapprochement `userHandle` ↔ membre reste à faire, non traité ici.
- Plusieurs liens en attente pour le même membre sont possibles ; chacun est indépendant (aucune révocation automatique des précédents).

## Self-Check: PASSED

- Fichiers : les 10 fichiers créés (hors tests de domaine et d'application) et les modifiés existent ; `git status` propre avant ce résumé.
- Commits : 7ab201b, 23d5af1, 0a966d5, 9294e60, 439351a présents dans l'historique ; `git rev-list --count fa4e308..HEAD` = 5 avant le commit du résumé.
