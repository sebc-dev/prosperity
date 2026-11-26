---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 16
subsystem: web
tags: [admin, session, passkey, cookie, webauthn, express, tracer]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: startPasskeyLogin, finishPasskeyLogin, authentificateur logiciel (plan 02-05)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: table admin_sessions (migration 0004, plan 02-09)
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: createAdminApp, adminShell, pageHeaders, sameOriginWrites, fin de bootstrap vers `/` (plan 02-14)
provides:
  - "Domaine : isAdminSessionValid, ADMIN_SESSION_IDLE (10 min), ADMIN_SESSION_ABSOLUTE (30 min)"
  - "Application : startAdminLogin, finishAdminLogin, openAdminSession, resolveAdminSession, endAdminSession, listMembersForAdmin"
  - "Ports AdminSessionStore et MemberRoster ; adaptateurs createAdminSessionStore et createMemberRoster"
  - "Web : routes /login, /login/options, /login/verify, /logout, requireAdminSession, adminOf, page des membres sur GET /"
  - "Cookie __Host-prosperity_admin (Secure, HttpOnly, SameSite=Strict, Path=/, sans Domain), condensat SHA-256 seul en base"
affects: [02-17, 02-18, 02-19, 02-20, 02-22]

plan_head_before: 76cb692f06d53a5a478368520f324343b05663e0
plan_head_after: 368cf1da8989cc8432f658f1fcdf8d680748ebd9
commits: 2

actuals:
  tokens: 31000
  tasks: 2
  commits: 2

tech-stack:
  added: []
  patterns:
    - "Session d'admin = jeton de 32 octets en base64url rendu une fois, condensat SHA-256 de la chaîne du cookie stocké ; résolution relit le rôle et le statut du membre en base à chaque requête"
    - "Garde `requireAdminSession` : redirection 303 vers `/login` (chemin relatif, même origine) ; l'admin résolu est posé dans `res.locals` et relu par `adminOf` (validé par zod, jamais transtypé)"
    - "Cookie lu à la main (`__Host-prosperity_admin=` + 43 caractères base64url) : aucune dépendance de parseur de cookies"

key-files:
  created:
    - src/modules/identity/domain/admin-session.ts
    - src/modules/identity/domain/admin-session.test.ts
    - src/modules/identity/application/admin-sessions.ts
    - src/modules/identity/application/admin-sessions.test.ts
    - src/modules/identity/adapters/db/admin-session-store.ts
    - src/web/admin/session-routes.ts
    - src/web/admin/members-routes.ts
    - src/web/admin/pages/admin-login-page.ts
    - src/web/admin/pages/members-page.ts
    - test/admin-session.int.test.ts
    - test/support/admin-session-harness.ts
  modified:
    - src/modules/identity/application/ports.ts
    - src/modules/identity/adapters/db/member-directory.ts
    - src/modules/identity/public.ts
    - src/web/admin/admin-app.ts
    - src/web/assets/admin.js
    - src/composition/admin.ts
    - test/support/admin.ts

key-decisions:
  - "Un `member` qui réussit la cérémonie reçoit 403 `not_admin` sans cookie ni ligne de session ; tout autre refus de connexion (défi, passkey, membre ou admin révoqué, vérification, origine) rend 401 `login_failed`, sans distinguer la cause"
  - "La session est résolue contre la base à chaque requête : validité temporelle puis rôle `admin` et statut actif relus ; un admin révoqué ou rétrogradé après sa connexion perd sa session sans qu'elle soit effacée"
  - "Le cookie est un cookie de session navigateur (pas de `Max-Age`) : les bornes de 10 et 30 minutes sont portées côté serveur seulement, ce qui évite d'exporter les constantes de durée vers la couche web"
  - "`/login/options` et `/login/verify` partagent une limite de 30 requêtes par minute et par IP (elles écrivent un défi ou brûlent une assertion)"

patterns-established:
  - "Faux en mémoire des sessions, du roster, des défis et des cérémonies dans `test/support/admin-session-harness.ts`, réutilisable par les plans d'admin suivants"
  - "`adminClient.get/post(path, { cookie })` pour rejouer une session d'admin dans les tests d'intégration"

requirements-completed: [FOY-01]

duration: 50min
completed: 2026-11-26
status: complete
---

# Phase 2 Plan 16 : Connexion d'admin par passkey et liste des membres Summary

**Seul un admin actif ouvre une session par passkey sur l'origine d'admin (UV exigée) : cookie `__Host-prosperity_admin` durci, condensat SHA-256 seul en base, 10 min d'inactivité ou 30 min absolues, et `GET /` liste tous les membres du foyer, révoqués compris.**

## Ce qui a été construit

Tâche 1 (tracer) : le domaine `admin-session.ts` fixe les bornes (inactivité 10 min, âge 30 min, bornes exclusives, révocation prioritaire). `finishAdminLogin` réutilise `finishPasskeyLogin` avec l'origine d'admin comme seule origine attendue, relit le membre en base, refuse tout rôle autre que `admin` (`not-admin`) puis `openAdminSession` tire 32 octets de `randomBytes`, rend le jeton une fois et n'écrit que son SHA-256. `resolveAdminSession` vérifie la validité, relit le rôle et le statut, puis met à jour `last_seen_at`. `listMembersForAdmin` relit aussi l'acteur : le rôle du `Principal` n'est jamais cru. Le port `MemberRoster` (tous les membres, tri nom puis id) est distinct de `MemberDirectory`, qui reste inchangé, comme son faux. Côté web : `session-routes.ts` (page, options, vérification, déconnexion, garde `requireAdminSession`), `members-routes.ts` (`GET /`), deux pages serveur (tout est échappé par `html`), et `admin.js` gagne les actions `login` et `logout` (même `postJson`, mêmes messages). `composition/admin.ts` câble les stores et partage cérémonies, défis et annuaire avec le bootstrap.

Traceur d'intégration contre PostgreSQL réel : passkey d'admin amorcée, `/login/options`, assertion, `/login/verify`, cookie avec les attributs exacts, `GET /` listant Alice, Bruno et Chloé (révoquée) dans l'ordre, `token_hash` égal au SHA-256 du jeton du cookie et jeton absent de la ligne entière ; puis le parcours complet du plan 02-14 (bootstrap par les routes, `GET /` sans cookie redirige vers `/login`, connexion avec la passkey créée, page des membres).

Tâche 2 : bornes exactes du domaine (9 min 59 s / 10 min, 29 min 59 s / 30 min, révocation), services avec faux en mémoire (refus `not-admin` et `member-inactive`, aucune session créée, jeton distinct à chaque connexion, session active qui expire à 30 min d'âge, session d'un membre rétrogradé, révocation d'une seule session, liste refusée sans lire le roster) et intégration (403 sans `Set-Cookie`, admin révoqué, assertion de l'origine publique refusée, déconnexion, expiration à 10 min, admin révoqué après connexion, cookie absent, mal formé ou inconnu).

## Task Commits

1. Tâche 1 (tracer) : `46c362d` feat(02-16)
2. Tâche 2 : `368cf1d` test(02-16)

## TDD

Plan `type: execute`, tâche 2 `tdd="true"`. Comme aux plans 02-05, 02-09, 02-12 et 02-14, le traceur contient par construction la logique que la tâche 2 éprouve : les tests de la tâche 2 étaient verts dès leur première exécution, sans phase RED observable ni commit RED séparé. Compensation par la mesure : la gate `mutation` (Stryker sur domaine et application) passe, les bornes sont asserties par valeurs exactes de part et d'autre, et la couverture de `domain/admin-session.ts` est à 100 %.

## Écarts par rapport au plan

### Corrections automatiques

**1. [Règle 3 - Bloquant] Fichiers non listés au plan**
- `src/web/admin/members-routes.ts` : le plan place `GET /` dans `admin-app.ts` ou `session-routes.ts` ; une route dédiée garde `session-routes.ts` centré sur la session et `admin-app.ts` à de simples montages.
- `test/support/admin.ts` : `AdminRequestOverrides` gagne `cookie` pour rejouer une session.
- `test/support/admin-session-harness.ts` : faux en mémoire des ports (dépasserait `max-lines` dans le fichier de test), précédent des plans 02-09 et 02-12.
- `src/web/assets/admin.js` : lu par le plan, modifié ici (actions `login` et `logout`) ; le message « Création annulée » devient « Opération annulée » car il sert maintenant aux deux cérémonies.

**2. [Règle 2 - Fonction critique] Limitation de débit des routes de connexion**
- `/login/options` et `/login/verify` (non authentifiées, elles écrivent un défi ou consomment une assertion) sont limitées à 30 par minute et par IP, comme le bootstrap l'est pour les essais de secret. Non listée au plan ni à la menace T-02-27, ajoutée par prudence.

**3. [Règle 3 - Bloquant] Knip : exports inutilisés**
- `AdminLoginError` et `AdminSessionRecord` ne sont plus exportés (le type reste utilisé dans les signatures) ; `StoredSession` du faux n'est pas exporté. `public.ts` n'exporte que ce que le web consomme (`openAdminSession`, les constantes et `isAdminSessionValid` ne sont consommés que par les tests et leur propre module).

### Choix

**4. [Choix] Signature `finishAdminLogin(deps, response)`**
- Toutes les fonctions applicatives du module reçoivent leurs dépendances en premier paramètre ; le plan écrivait `finishAdminLogin(response)`.

**5. [Choix] Pas d'audit des connexions d'admin**
- Le plan n'en demande pas et `AuditStore` n'est accessible que par l'unité de travail ; les actes d'admin audités viennent avec les plans 02-17 et suivants.

**Total des déviations :** 5 (3 automatiques, 2 choix). Aucun changement de périmètre.

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full` (reports/gate.json). `lint-security` reste advisory : 212 constats (211 avant ce plan) ; le nouveau est `security/detect-possible-timing-attacks` sur la comparaison de la raison de refus `finished.error === 'not-admin'` (une chaîne d'erreur publique, pas un secret : faux positif). `duplication` : 4 constats `clone-in-tests` préexistants (advisory), aucun `new-clone`. `test/contract/**` et le snapshot `tools-list` non touchés ; `PUBLIC_ROUTES` non touché (aucune route sur l'application publique) ; aucune dépendance ajoutée.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-27 mitigé : cookie `__Host-` `Secure` `HttpOnly` `SameSite=Strict` (attributs asserties), jeton de 32 octets, condensat seul en base (assertion sur `token_hash` et sur la ligne entière), 10 min / 30 min (bornes testées), admin actif seulement relu en base (403 pour un `member`, perte de session pour un admin révoqué). T-02-SC : aucune installation.

## Notes pour les plans suivants

- 02-17 et suivants : monter les routes d'acte derrière `requireAdminSession(deps.sessions)` et lire l'admin par `adminOf(res)` (`src/web/admin/session-routes.ts`) ; le step-up lié à l'acte reste à faire (une session seule ne suffit pas pour un acte d'admin).
- `listInvitations(deps)` (plan 02-12) ne vérifie pas le rôle : l'appelant passe par la garde de session.
- Le rapprochement `userHandle` de l'assertion / membre de la passkey reste ouvert depuis 02-05 : `finishAdminLogin` s'appuie sur le propriétaire de la passkey en base, pas sur `userHandle`.
- La cérémonie en navigateur réel (`startAuthentication`) n'est pas exécutée par les tests : le pilote joue les mêmes routes JSON ; une vérification manuelle avec une vraie passkey reste à faire.
- Le cookie ne porte pas de `Max-Age` : la session d'un navigateur fermé n'est plus présentée, mais reste valable côté serveur jusqu'à ses bornes ; la déconnexion explicite la révoque.

## Self-Check: PASSED

- Fichiers : les 11 fichiers créés et 7 modifiés existent (gate pleine verte après le dernier commit).
- Commits : 46c362d et 368cf1d présents dans l'historique ; `git rev-list --count 76cb692..HEAD` = 2.
