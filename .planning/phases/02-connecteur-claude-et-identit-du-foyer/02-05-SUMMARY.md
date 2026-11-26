---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 05
subsystem: identity
tags: [webauthn, passkey, simplewebauthn, postgres, kysely, tracer, tdd]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: configuration validée dont `Config.rpId` et `Clock` (plan 02-02)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: module identity, `MemberDirectory`, `IdentityTables`, `seedMember` (plan 02-03)
provides:
  - "Tables prosperity.passkeys, prosperity.webauthn_challenges, prosperity.oidc_payloads (migration 0003_oauth)"
  - "Domaine passkey : acceptsSignCounter, passkeyState, challengeExpiry, challengeFromClientData"
  - "Ports WebAuthnCeremonies, PasskeyStore, ChallengeStore ; startPasskeyLogin et finishPasskeyLogin"
  - "Adaptateurs createPasskeyStore, createChallengeStore, createSimpleWebAuthnCeremonies (authentification et enrôlement)"
  - "Authentificateur logiciel ES256 (createVirtualAuthenticator) et seedPasskey pour les tests de toute la phase"
affects: [02-09, 02-10, 02-12, 02-21, 02-25]

plan_head_before: e7a0ca43b797a5f9e087e84ab26efc30bf538d49
plan_head_after: 648507a7c301d440106a1e10af521bea9db27284

actuals:
  tokens: 15500
  tasks: 2
  commits: 2

tech-stack:
  added: []
  patterns:
    - "Défi WebAuthn lu dans clientDataJSON (flux à identifiants découvrables) puis consommé par un UPDATE conditionnel avant toute autre vérification"
    - "Fonctions applicatives à dépendances explicites (`startPasskeyLogin(deps)`, `finishPasskeyLogin(deps, response, expectedOrigin)`) : une seule origine attendue par appel"
    - "Faux en mémoire des ports dans le fichier de test (jamais vi.mock, jamais PostgreSQL : Stryker pose GATE_INTEGRATION=off)"

key-files:
  created:
    - db/migrations/0003_oauth.sql
    - src/modules/identity/domain/passkey.ts
    - src/modules/identity/domain/passkey.test.ts
    - src/modules/identity/application/passkey-login.ts
    - src/modules/identity/application/passkey-login.test.ts
    - src/modules/identity/adapters/db/passkey-store.ts
    - src/modules/identity/adapters/db/challenge-store.ts
    - src/modules/identity/adapters/webauthn/simplewebauthn.ts
    - test/support/virtual-authenticator.ts
    - test/passkey.int.test.ts
  modified:
    - src/modules/identity/application/ports.ts
    - src/modules/identity/adapters/db/tables.ts
    - src/modules/identity/public.ts
    - test/support/members.ts

key-decisions:
  - "Le défi est désigné par `clientDataJSON` (décodé dans le domaine) puis consommé avant la recherche de la passkey : une assertion refusée brûle son défi, quel que soit le motif"
  - "Raisons de refus : challenge-invalid (inconnu, rejoué, expiré ou d'un autre usage, volontairement indistincts), unknown-passkey, passkey-disabled, member-inactive, verification-failed, counter-regression"
  - "`acceptsSignCounter` s'applique en plus du contrôle de la bibliothèque (défense en profondeur) ; 0 -> 0 est accepté (passkeys synchronisées)"
  - "UV exigée dans l'adaptateur aux quatre appels, non configurable (D-09) ; origine attendue passée par l'appelant, jamais l'union des origines"
  - "Ports typés avec les types JSON W3C de @simplewebauthn/server (import de types seulement) plutôt qu'un doublon de types"
  - "oidc_payloads sans clé étrangère sur account_id : le serveur d'autorisation possède ses payloads et la révocation les supprime par account_id"
  - "Compteur lu en chaîne (bigint) puis Number.parseInt : `Number(` est interdit dans src hors DTO"

requirements-completed: [CONN-06]

coverage:
  - id: P1
    description: "Une passkey enregistrée prouve, contre PostgreSQL 18, l'identité de son membre ; compteur et last_used_at écrits"
    requirement: CONN-06
    verification:
      - kind: integration
        ref: "test/passkey.int.test.ts#[passkey:tracer]"
        status: pass
    human_judgment: false
  - id: P2
    description: "Rejeu, défi expiré, défi inconnu, absence d'UV ou de UP, passkey désactivée ou inconnue, membre révoqué, compteur qui recule, origine étrangère : refus"
    requirement: CONN-06
    verification:
      - kind: integration
        ref: "test/passkey.int.test.ts#[passkey:replay]"
        status: pass
      - kind: integration
        ref: "test/passkey.int.test.ts#[passkey:no-uv]"
        status: pass
      - kind: integration
        ref: "test/passkey.int.test.ts#[passkey:evil-origin]"
        status: pass
      - kind: unit
        ref: "src/modules/identity/application/passkey-login.test.ts#finishPasskeyLogin"
        status: pass
    human_judgment: false
  - id: P3
    description: "Un compteur de signature à 0 est accepté (passkeys synchronisées)"
    verification:
      - kind: integration
        ref: "test/passkey.int.test.ts#[passkey:sync-counter]"
        status: pass
      - kind: unit
        ref: "src/modules/identity/domain/passkey.test.ts#acceptsSignCounter"
        status: pass
    human_judgment: false
  - id: P4
    description: "Défi à usage unique, consommation atomique sous concurrence, TTL 5 minutes"
    verification:
      - kind: integration
        ref: "test/passkey.int.test.ts#[passkey:atomic-consume]"
        status: pass
      - kind: integration
        ref: "test/passkey.int.test.ts#[passkey:expiry-boundary]"
        status: pass
    human_judgment: false
  - id: P5
    description: "Les colonnes des trois nouvelles tables suivent le schéma réel"
    verification:
      - kind: integration
        ref: "test/identity-tables.int.test.ts#[identity:tables-drift]"
        status: pass
    human_judgment: false

duration: 25min
completed: 2026-11-26
status: complete
---

# Phase 2 Plan 05 : Connexion par passkey contre PostgreSQL, authentificateur logiciel Summary

**Cérémonie passkey complète au niveau application : défi stocké 5 min et consommé atomiquement, assertion d'un authentificateur logiciel ES256 vérifiée par `@simplewebauthn/server` (UV exigée, une origine par contexte), compteur et dernier usage écrits, refus de tous les cas limites connus ; la migration 0003 pose aussi la table de l'adaptateur `oidc-provider`.**

## Accomplissements

- Migration `0003_oauth.sql` : `passkeys` (identifiant WebAuthn unique, clé COSE, compteur `bigint`, `disabled_at`), `webauthn_challenges` (usage visé, contexte JSON, expiration) et `oidc_payloads` (clé `(model, id)`, index `grant_id`, `uid`, `account_id`). Les trois tables entrent dans `IdentityTables` et `IDENTITY_COLUMNS` : le test de dérive du plan 02-03 les couvre sans modification.
- Domaine pur `passkey.ts` : `acceptsSignCounter` (0 vers 0 accepté), `passkeyState`, `challengeExpiry` (+5 min), `challengeFromClientData` (décode `clientDataJSON` sans dépendance).
- Application : `startPasskeyLogin(deps)` et `finishPasskeyLogin(deps, response, expectedOrigin)`, ports `WebAuthnCeremonies` (authentification et enrôlement, posé pour 02-09, 02-12 et 02-21), `PasskeyStore`, `ChallengeStore`.
- Adaptateurs : stores Kysely paramétrés (consommation `UPDATE … WHERE consumed_at IS NULL AND expires_at > $now RETURNING`), `createSimpleWebAuthnCeremonies({ rpId, rpName })` avec `requireUserVerification: true` et `userVerification: 'required'`.
- Test : `createVirtualAuthenticator` (ES256, attestation `none`, encodeur CBOR interne au fichier, options `counterMode`, `userVerified`, `userPresent`, `origin`) et `seedPasskey`. A12 se confirme : l'authentificateur logiciel passe `verifyRegistrationResponse` et `verifyAuthenticationResponse` du premier coup.

## Commits

| Tâche | Commit | Description |
|-------|--------|-------------|
| 1 (tracer) | c18d32a | feat : migration 0003, domaine, ports, application, stores, adaptateur WebAuthn, authentificateur logiciel, test traceur |
| 2 | 648507a | test : domaine, application (faux en mémoire), 11 refus et compteur 0 en intégration, atomicité sous concurrence |

## TDD (tâche 2)

Le tracer de la tâche 1 contient, par construction du plan, toute la logique que la tâche 2 éprouve (refus de passkey désactivée, de membre inactif, compteur, défi). Les tests de la tâche 2 étaient donc verts dès leur première exécution : pas de phase RED observable, pas de commit RED séparé. Compensation par la mesure : Stryker sur `domain/passkey.ts` et `application/passkey-login.ts` donne 100 % sur l'application (9/9 mutants tués) et 88,9 % puis davantage sur le domaine ; les survivants restants sont les deux blocs `catch {}` (le `return undefined` explicite et l'absence de retour sont équivalents). Deux survivants réels (`fatal: true` du décodeur UTF-8, remplacement de `_`) ont été tués par des tests ajoutés, de même que `(stored === 0 && true)`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Comparaison `expires_at` refusée par le typage Kysely**
- **Found during:** tâche 1 (`tsc`)
- **Issue:** la colonne `Instant` est lue en `Date` ; comparer à l'instant ISO en chaîne ne type pas, et `new Date` est interdit dans `src/` hors `Clock`.
- **Fix:** `where(sql<boolean>\`expires_at > ${instant}::timestamptz\`)`, paramétré (aucun `sql.raw`).
- **Files modified:** `src/modules/identity/adapters/db/challenge-store.ts`
- **Commit:** c18d32a

**2. [Rule 3 - Blocking] `max-lines-per-function` 60 et `max-lines` 300**
- **Found during:** tâches 1 et 2 (ESLint bloquant)
- **Issue:** `createSimpleWebAuthnCeremonies` (73 lignes), `createVirtualAuthenticator` (92 lignes) et `test/passkey.int.test.ts` (301 lignes) dépassaient les seuils.
- **Fix:** fonctions de module `verifyAuthentication`/`verifyRegistration`, `generateCredential`/`registrationResponse`/`assertionResponse` ; tests d'origine fusionnés avec ceux de passkey et helper `issue` pour les défis. Aucun seuil touché.
- **Commit:** c18d32a, 648507a

**3. [Rule 3 - Blocking] Knip : types exportés non importés**
- **Found during:** tâche 1
- **Issue:** `public.ts` réexportait des types de ports que personne n'importe encore.
- **Fix:** `public.ts` n'exporte que `PasskeyLoginDeps` en plus des fonctions et fabriques du plan ; seuls les types de ports importés par les tests (`PasskeyRecord`, `ChallengePurpose`, `VerifiedAuthentication`) restent exportés de `ports.ts`. Les plans 02-09, 02-10 et 02-12 réexporteront les types dont ils ont besoin.
- **Commit:** c18d32a, 648507a

**4. [Choix] Signatures `startPasskeyLogin(deps)` et `finishPasskeyLogin(deps, response, expectedOrigin)`**
- Le plan écrit `finishPasskeyLogin(response, expectedOrigin)` et exporte des fonctions ; les dépendances (ports, `Clock`) sont donc le premier paramètre, comme `getHouseholdContext` reçoit son `Principal`. `PasskeyLoginDeps` est exporté pour la composition du plan 02-10.

**5. [Choix] Défi lu dans `clientDataJSON` par le domaine**
- Le flux sans `allowCredentials` ne permet pas de savoir quel défi attendre : `challengeFromClientData` extrait le défi annoncé par le navigateur, qui est ensuite consommé atomiquement (usage visé `authentication`), puis passé en `expectedChallenge` à la bibliothèque. Le plan 02-10 peut lier le défi à l'interaction via le champ `context` du défi si nécessaire.

**Total des déviations :** 5 (3 bloquantes, 2 choix). Impact : aucun changement de périmètre.

## Vérification (gate filtrée du plan 02-02)

`pnpm quality` : tous les checks passent (typecheck, lint, arch, format, unit, integration, coverage, mutation, sast, secrets, duplication, escape-hatches, selftest, cve, container, workflows) sauf :
- `deadcode` : 10 constats, tous de la famille attendue : 9 dépendances en attente d'un plan suivant (`@modelcontextprotocol/core`, `ext-apps`, `node`, `@simplewebauthn/browser`, `express-rate-limit`, `oidc-provider`, `@modelcontextprotocol/client`, `@types/oidc-provider`, `vite-plugin-singlefile`) et le constat connu `owners : @sebc-dev` (copie de CODEOWNERS, correctif humain dans `quality/**`). `@simplewebauthn/server` n'y figure plus : il est importé.
- `lint-security` : advisory, 205 constats préexistants dans `quality/**`.

## Known Stubs

Aucun. `oidc_payloads` est créée sans code appelant : c'est le contrat du plan 02-10 (adaptateur), pas un stub.

## Threat Flags

Aucun. T-02-16 est mitigé : défi à usage unique consommé par un `UPDATE` conditionnel (testé sous 8 appels concurrents), TTL 5 min (testé à 1 s avant et à l'instant exact), origine et RP ID vérifiés, UV exigée (assertion sans UV refusée), un cas de refus par raison. T-02-SC : aucune installation.

## Notes pour les plans suivants

- Le RP ID vient de `config.rpId` : `createSimpleWebAuthnCeremonies({ rpId: config.rpId, rpName })` à la composition (02-10).
- `userHandle` de l'assertion n'est pas encore rapproché du membre de la passkey : à décider avec l'encodage de `userID` choisi à l'enrôlement (`registrationOptions` utilise les 16 octets de l'UUID du membre).
- `registrationOptions`/`verifyRegistration` sont prouvés par l'aller-retour avec l'authentificateur logiciel mais n'ont pas encore d'appelant applicatif (02-09, 02-12, 02-21). Il manque un `PasskeyStore.add` que le premier de ces plans ajoutera avec sa propre transaction.

## Self-Check: PASSED

- Fichiers : les 10 fichiers créés et 4 modifiés existent (commits c18d32a et 648507a, `git status` propre avant ce résumé).
- Commits : c18d32a et 648507a présents dans l'historique de la branche.
