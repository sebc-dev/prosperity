---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 12
subsystem: identity
tags: [invitation, passkey, crockford, sha-256, postgres, tracer, atomic-consume]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: unité de travail `transact`, audit en ajout seul, `consumeAnnouncedChallenge` (plan 02-09)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: WebAuthnCeremonies, ChallengeStore, authentificateur logiciel (plan 02-05)
provides:
  - "Tables prosperity.invitations et prosperity.admin_stepups (migration 0005_invitations)"
  - "Domaine : CODE_BYTES, formatCode, parseCode, INVITATION_TTL_DAYS, invitationExpiry, invitationState, validateMemberLabels"
  - "Application : createInvitation, listInvitations, revokeInvitation, checkCode, redeemInvitation, newPasskey"
  - "Ports InvitationStore (et `IdentityTransaction.invitations`), adaptateur createInvitationStore"
  - "Actions d'audit invitation.create, invitation.consume, invitation.revoke"
affects: [02-17, 02-18, 02-21, 02-26]

plan_head_before: 79c11b0831954518dd1554408bad2d8874b684a7
plan_head_after: eefb5fa96eb62748373643a10294519ae2697f06

actuals:
  tokens: 105000
  tasks: 2
  commits: 2

tech-stack:
  added: []
  patterns:
    - "Consommation par un seul UPDATE conditionnel (consumed_at IS NULL AND revoked_at IS NULL AND expires_at > $now RETURNING) dans la transaction qui crée le membre"
    - "Clé étrangère consumed_by DEFERRABLE INITIALLY DEFERRED : l'invitation est verrouillée et consommée avant que le membre existe, la contrainte est vérifiée au COMMIT"
    - "Défi d'enrôlement d'invitation = purpose `registration`, contexte { flow: 'invitation', memberId, codeHash } : jamais le code en clair"

key-files:
  created:
    - db/migrations/0005_invitations.sql
    - src/modules/identity/domain/codes.ts
    - src/modules/identity/domain/invitation.ts
    - src/modules/identity/application/invitations.ts
    - src/modules/identity/application/enrolment.ts
    - src/modules/identity/adapters/db/invitation-store.ts
    - test/invitation-redeem.int.test.ts
    - test/support/invitation-fixture.ts
    - test/support/invitation-harness.ts
    - src/modules/identity/domain/codes.test.ts
    - src/modules/identity/domain/codes.properties.test.ts
    - src/modules/identity/domain/invitation.test.ts
    - src/modules/identity/application/invitations.test.ts
    - src/modules/identity/application/invitations-check.test.ts
    - src/modules/identity/application/invitations-redeem.test.ts
  modified:
    - src/modules/identity/application/ports.ts
    - src/modules/identity/application/bootstrap.ts
    - src/modules/identity/domain/bootstrap.ts
    - src/modules/identity/adapters/db/tables.ts
    - src/modules/identity/adapters/db/unit-of-work.ts
    - src/modules/identity/public.ts
    - test/support/bootstrap-harness.ts

key-decisions:
  - "Les trois causes de refus (expirée, révoquée, consommée) et l'inconnu rendent la même erreur `invitation-unusable` ; seul un code mal formé (syntaxe pure, aucune information sur la base) rend `invalid-code`"
  - "Le rôle d'invitation n'existe ni en paramètre ni en colonne modifiable : CHECK (role = 'member') en SQL, aucun champ de rôle dans l'API, `createMember` reçoit le littéral 'member'"
  - "L'acteur d'une création ou révocation est relu en base (`findActiveMember`, rôle admin) : le rôle du `Principal` n'est jamais cru"
  - "Une étiquette d'email déjà portée par un membre est refusée à la création (`email-taken`) plutôt qu'à la consommation, où la violation de l'index unique aurait annulé la transaction"
  - "`listInvitations(deps)` ne prend pas d'acteur (signature du plan) : l'appelant (plan 02-17) doit avoir vérifié le rôle admin avant de l'appeler"

requirements-completed: [FOY-02, FOY-03]

duration: 75min
completed: 2026-11-26
status: complete
---

# Phase 2 Plan 12 : Invitations à usage unique et création du membre par passkey Summary

**Un admin crée une invitation pré-attribuée (code `INV-…` de 80 bits rendu une seule fois, seul son SHA-256 stocké, 7 jours) ; la consommation atomique par UPDATE conditionnel crée en une transaction le membre `member`, sa passkey et l'audit, et tout code expiré, révoqué, consommé ou inconnu est refusé par la même erreur.**

## Accomplissements

- Migration `0005_invitations.sql` : `invitations` (condensat unique de 32 octets, `CHECK (role = 'member')`, échéance postérieure à la création, révoquée et consommée exclusives, paires `*_at`/`*_by` cohérentes) et `admin_stepups` (nonce unique, condensat de paramètres, lue au plan 02-17) ; `IDENTITY_COLUMNS` et `IdentityTables` complétés (le test de dérive du plan 02-03 passe).
- Domaine pur : `formatCode`/`parseCode` (Crockford, 10 octets, `INV-XXXX-XXXX-XXXX-XXXX`, normalisation de casse, espaces, tirets et alias `O/I/L` du corps, vecteurs vérifiés par un encodeur base32 indépendant) ; `invitationState` (`usable` à 6 j 23 h 59 min, `expired` à 7 j pile, `consumed` et `revoked` prioritaires).
- Application : `createInvitation` (admin actif relu en base, audit `invitation.create` dans la transaction), `listInvitations` (sans code ni condensat), `revokeInvitation` (audit `invitation.revoke`), `checkCode` (non consommant, identifiant de membre réservé, défi de 5 minutes portant le condensat), `redeemInvitation` (défi consommé d'abord, enrôlement vérifié contre l'origine publique, puis une transaction : consommation atomique, membre, passkey, audit `invitation.consume`).
- Traceur contre PostgreSQL réel : invitation créée, code, enrôlement par authentificateur logiciel, membre `member` avec l'email-étiquette et le nom de l'invitation, une passkey, deux lignes d'audit aux bons acteurs, `code_hash` égal au SHA-256 du code canonique sans code en clair dans la ligne ni dans l'audit.
- Bornes et concurrence : refus identiques pour expirée, révoquée, consommée et inconnue ; échéance à la milliseconde ; deux `redeemInvitation` simultanés sur le même code = un seul membre ; passkey refusée (mauvaise origine) : `consumed_at IS NULL`, aucun membre, le code reste utilisable ; `CHECK` de rôle rejette `admin`.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | 8297837 | feat : migration 0005, domaine des codes et des invitations, services, adaptateur, ports, traceur d'intégration |
| 2 | eefb5fa | test : codes (vecteurs, propriétés), états, services avec faux en mémoire, refus sans oracle, course, passkey refusée |

## TDD (tâche 2)

Comme aux plans 02-05 et 02-09, le traceur de la tâche 1 contient par construction toute la logique que la tâche 2 éprouve : les tests de la tâche 2 étaient verts dès leur première exécution, sans phase RED observable ni commit RED séparé (les seuls échecs rencontrés étaient des erreurs de test : durée Temporal de signes mêlés, défi de 5 minutes expiré par une avance d'horloge de 7 jours, compteur de transactions non remis à zéro, corrigés dans le test et jamais dans le code). Compensation par la mesure : la gate `mutation` (Stryker sur le domaine et l'application) passe, avec valeurs aux bornes exactes, `toEqual` sur les erreurs et sur chaque écriture de la transaction, contextes de défi forgés champ par champ.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] `unit-of-work.ts` et `IdentityTransaction` à étendre**
- **Trouvé pendant :** tâche 1
- **Problème :** le plan n'inscrit pas `unit-of-work.ts` dans ses fichiers, mais la consommation doit se faire dans la même transaction que `createMember`, `addPasskey` et l'audit ; l'unique source de la transaction est `bindTransaction` de ce fichier.
- **Correction :** `IdentityTransaction` gagne `invitations: InvitationStore` ; `bindTransaction` y câble `createInvitationStore(trx)`. Le faux du bootstrap (`test/support/bootstrap-harness.ts`) reçoit un `invitations` qui rejette (le bootstrap n'invite personne).
- **Commit :** 8297837

**2. [Règle 3 - Bloquant] Clone détecté entre `finishBootstrap` et `redeemInvitation`**
- **Problème :** le bloc `addPasskey` (huit champs) aurait été dupliqué ; la gate `duplication` bloque les nouveaux clones de `src/`.
- **Correction :** `application/enrolment.ts` (`newPasskey`) partagé par les deux ; `ports.ts` exporte `NewPasskey` et `VerifiedRegistration`. Refactor de `bootstrap.ts` sans changement de comportement (ses tests passent inchangés).
- **Commit :** 8297837

**3. [Règle 3 - Bloquant] Validation du nom affiché et de l'email dupliquée**
- **Correction :** `validateMemberLabels` extraite de `validateBootstrapInput` (`domain/bootstrap.ts`), même ordre de refus (foyer, nom, email) ; `createInvitation` l'utilise.
- **Commit :** 8297837

**4. [Règle 3 - Bloquant] Seuils de lint (`max-lines-per-function`, `max-lines`)**
- **Correction :** `createInvitationStore` découpé en trois fonctions ; tests d'application répartis en trois fichiers (`invitations.test.ts`, `invitations-check.test.ts`, `invitations-redeem.test.ts`) ; fixture et faux en mémoire dans `test/support/invitation-fixture.ts` et `test/support/invitation-harness.ts` (non prévus au plan, dans la lignée de `bootstrap-harness.ts`). Aucun seuil touché.
- **Commit :** 8297837, eefb5fa

**5. [Règle 3 - Bloquant] Knip : exports inutilisés**
- **Correction :** `public.ts` n'exporte que ce que les tests ou le code consomment (`CheckCodeError`, `InvitationDeps`, `RedeemInvitationError`, cinq services, `createInvitationStore`) ; les types d'erreur de création, de révocation et `InvitationSummary` seront réexportés par le plan 02-17 qui les appelle.
- **Commit :** eefb5fa

### Choix

**6. [Choix] Faux en mémoire dans `test/support/` plutôt que « dans le fichier de test »**
- Le faux complet (store, unité de travail, cérémonies) dépasse `max-lines` ; précédent du plan 02-09.

**7. [Choix] Défi d'invitation : usage `registration` et contexte discriminé**
- Évite de toucher une troisième fois la contrainte CHECK de 0003/0004 ; `redeemInvitation` n'accepte que `flow: 'invitation'` avec un identifiant et un condensat hexadécimal minuscule de 64 caractères (contextes forgés testés).

**8. [Choix] `consumed_by` en clé étrangère différée**
- La consommation (UPDATE verrouillant) précède la création du membre dans la transaction, comme le plan l'ordonne ; la contrainte est vérifiée au COMMIT.

**Total des déviations :** 8 (5 bloquantes, 3 choix). Impact : aucun changement de périmètre.

## Vérification (gate filtrée du plan 02-02)

`pnpm quality` : tous les checks passent (typecheck, lint, arch, format, unit, integration, coverage, mutation, sast, secrets, duplication, escape-hatches, selftest, cve, container, workflows) sauf :
- `deadcode` : 2 constats, tous deux attendus : `@simplewebauthn/browser` (importée par le plan 02-11 en parallèle) et `owners : @sebc-dev` (correctif humain dans `quality/**`).
- `lint-security` : advisory, 209 constats dont 206 préexistants ; les trois constats de mes tests (regex imbriquée, indexation d'objet) ont été supprimés par un correctif ultérieur, la gate complète n'a pas été rejouée ensuite (typecheck, ESLint, unit rejoués verts).
- `duplication` : passe ; 4 clones advisory dans les tests (`bootstrap.test.ts` ≈ `invitations-check.test.ts`, etc.).

## Known Stubs

Aucun. `admin_stepups` est créée sans code appelant : c'est le contrat du plan 02-17, pas un stub.

## Threat Flags

Aucun. T-02-33 : 80 bits de `randomBytes`, SHA-256, 7 jours, usage unique (la limitation de débit de la route publique reste au plan 02-18). T-02-34 : UPDATE atomique conditionnel dans la transaction du membre, test de concurrence `[invitation:race]`. T-02-36 : `CHECK (role = 'member')` prouvé (`[invitation:role-fixed]`), aucun paramètre de rôle exposé. T-02-SC : aucune installation.

## Notes pour les plans suivants

- Plan 02-17 : appeler `listInvitations`, `createInvitation`, `revokeInvitation` après step-up ; réexporter les types d'erreur depuis `public.ts` ; `listInvitations` ne vérifie pas le rôle de l'appelant.
- Plan 02-18 : `checkCode` rend `invalid-code` (syntaxe) ou `invitation-unusable` ; afficher le même message pour toutes les causes de refus ; limiter le débit de la route de saisie.
- `userHandle` de l'assertion n'est toujours pas rapproché du membre de la passkey (suivi du plan 02-05) ; `registrationOptions` reçoit l'identifiant réservé du membre, ce qui le rend possible.
- Un email-étiquette déjà pris par un membre (révoqué compris) est refusé à la création ; deux invitations en attente pour la même étiquette sont possibles, la seconde consommation échouerait sur l'index unique (transaction annulée, invitation intacte).

## Self-Check: PASSED

- Fichiers : les 15 fichiers créés et 7 modifiés existent ; `git status` propre avant ce résumé.
- Commits : 8297837 et eefb5fa présents dans l'historique de la branche ; `commits: 2` mesuré depuis `plan_head_before`.
