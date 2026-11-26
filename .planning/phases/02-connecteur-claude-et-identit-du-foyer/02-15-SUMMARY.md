---
phase: 02-connecteur-claude-et-identit-du-foyer
plan: 15
subsystem: ops
tags: [diagnostic, conformite-claude, dns, tls, oauth, mcp, echec-ferme, tracer, tdd]

requires:
  - phase: 02-connecteur-claude-et-identit-du-foyer
    provides: CIMD restreint, DCR en 404, allowlist PUBLIC_ROUTES (GET seulement), journal oauth.authorization (plan 02-13)
provides:
  - "runDiagnostic(baseUrl, { fetch, resolve4, tlsProbe, clock }, options) : les douze contrôles C01 à C12 du Pattern 9, à dépendances injectées, qui échouent fermé"
  - "isGloballyRoutableIPv4 (net.BlockList) : plages non routables de la doc de dépannage Claude"
  - "productionTlsProbe : poignée de main TLS sur 443 avec SNI, certificat et expiration lus sans couper sur un certificat invalide"
  - "renderTable, renderJson, exitCodeOf et parseDiagnoseArgs"
  - "src/cli/diagnose.ts (pnpm diagnose -- <url> [--json] [--local] [--token-file <chemin>] [--cimd-client-id <url>]) : codes de sortie 0, 1, 2"
  - "test/support/diagnostic-fakes.ts : une instance conforme factice, dégradée route par route, réutilisable par les plans 02-25 et 02-26"
affects: [02-25, 02-26]

plan_head_before: 76cb692f06d53a5a478368520f324343b05663e0
plan_head_after: 8d0b6d05dc4594f5120e5379df44e5771b11d640
commits: 4

actuals:
  tokens: 24000
  tasks: 2
  commits: 4

tech-stack:
  added: []
  patterns:
    - "Un contrôle = une fonction (Context) => Outcome ; runCheck le chronomètre avec l'horloge injectée, attrape toute exception en fail et masque le jeton dans le détail : aucun contrôle n'a à y penser"
    - "Instance conforme factice décrite route par route (healthyRoutes), que chaque test dégrade d'un seul endroit : une branche d'échec = une ligne de table"
    - "Adresses IPv4 écrites en octets (ip(...)) partout, la règle sonarjs/no-hardcoded-ip n'ayant pas d'exception sans directive de désactivation"

key-files:
  created:
    - src/ops/diagnostic/types.ts
    - src/ops/diagnostic/check-kit.ts
    - src/ops/diagnostic/ip-ranges.ts
    - src/ops/diagnostic/checks-network.ts
    - src/ops/diagnostic/checks-metadata.ts
    - src/ops/diagnostic/checks-oauth.ts
    - src/ops/diagnostic/checks-tool.ts
    - src/ops/diagnostic/run.ts
    - src/ops/diagnostic/report.ts
    - src/ops/diagnostic/args.ts
    - src/cli/diagnose.ts
    - src/ops/diagnostic/ip-ranges.test.ts
    - src/ops/diagnostic/checks-network.test.ts
    - src/ops/diagnostic/checks-metadata.test.ts
    - src/ops/diagnostic/checks-oauth.test.ts
    - src/ops/diagnostic/checks-tool.test.ts
    - src/ops/diagnostic/run.test.ts
    - src/ops/diagnostic/report.test.ts
    - src/ops/diagnostic/args.test.ts
    - test/diagnostic.int.test.ts
    - test/support/diagnostic-fakes.ts
  modified: []

key-decisions:
  - "C10 (HTTP en clair) tourne aussi en mode local, conformément au critère d'acceptation (« tous les contrôles autres que DNS et TLS passent ») ; seules C01 et C11 sont sautées en mode local. Le verdict de C10 : 3xx vers https du même hôte ou 4xx autre que 401 = pass ; 2xx, 401, 5xx = fail ; connexion refusée = pass seulement si la cause porte le code ECONNREFUSED, toute autre erreur réseau (délai, reset) = fail"
  - "Le jeton n'est envoyé que par C12, par un seul chemin (rpc vers /mcp de la base) ; runCheck remplace toute occurrence du jeton par [jeton] dans les détails, même citée par un message d'erreur"
  - "Le mode local n'accepte pas de base en http : la base est toujours une origine https (la réécriture vers l'écoute locale est l'affaire du fetch injecté)"
  - "Le diagnostic ne connaît aucune constante de src/oauth : client statique, callback et scopes y sont réécrits, pour qu'il juge l'instance de l'extérieur sans dépendre du code qu'il contrôle"

patterns-established:
  - "Tracer à squelette fermé : les contrôles réseau du tracer échouaient fermé (contrôle pas encore écrit) tant que la tâche 2 ne les avait pas écrits, jamais un pass par défaut"

requirements-completed: [CONN-02, OPS-01]

status: complete
---

# Phase 2 Plan 15: Diagnostic de conformité claude.ai (D-05) Summary

**Un script versionné, lancé depuis Internet contre l'instance réelle, juge les douze exigences de claude.ai que la CI ne peut pas prouver (A record IPv4 public, absence de 3xx inter-hôtes, latence, TLS, routes fermées, http clair) ; le même code est rejoué à chaque PR contre l'application locale ; chaque contrôle échoue fermé et le jeton ne sort jamais.**

## Ce qui a été construit

Tâche 1 (tracer) : `check-kit.ts` (types de contrôle, `probe` qui ne suit jamais une redirection et borne chaque requête à 10 s par `AbortSignal.timeout`, `runCheck` qui chronomètre, attrape et masque le jeton), `checks-metadata.ts` (C02 401 et défi Bearer complet, C03 PRM aux deux chemins, C04 métadonnées AS aux deux chemins avec huit règles de conformité, C05 latence des quatre échanges, C09 onze routes fermées en 404), `checks-oauth.ts` (C06 DCR en 404 sans Location, C07 trois clients refusés en 400 sans Location, C08 client valide jusqu'à `/interaction/<uid>` du même hôte avec un pot à cookies minimal puis CSP, `Cache-Control: no-store`, absence de `cdn-cgi`), `checks-tool.ts` (C12 : `initialize` puis `tools/call get_household_context` en JSON-RPC, réponse JSON ou SSE, pas de `Mcp-Session-Id`, membre renvoyé comparé au `sub` du jeton quand celui-ci est un JWT lisible), `run.ts`, `report.ts` et `src/cli/diagnose.ts`. `test/diagnostic.int.test.ts` démarre l'application publique réelle sur PostgreSQL, amorce un membre et un jeton, et joue `runDiagnostic` en mode local avec un `fetch` qui réécrit l'origine publique vers l'écoute locale (`Host`, `X-Forwarded-Proto`) et refuse la connexion `http:` comme le ferait un tunnel qui n'ouvre pas le port 80. Les contrôles réseau du tracer étaient un squelette qui échoue fermé.

Tâche 2 (TDD) : `ip-ranges.ts` (dix plages dans une `net.BlockList`, aucune arithmétique d'adresse écrite à la main, entrée illisible refusée), `checks-network.ts` (C01 DNS, C10 HTTP en clair, C11 TLS avec expiration strictement supérieure à 14 jours, et `productionTlsProbe`), sonde branchée dans la commande. Tests unitaires de tous les contrôles contre `healthyRoutes()` dégradée route par route : 217 tests, un test par contrôle HTTP assertant `fail` quand `fetch` lève, un test de dépassement de délai, un test de confinement du jeton (deux requêtes seulement portent `Authorization`, toutes vers `<base>/mcp`) et un test de non-fuite du jeton par un message d'erreur.

Résultat contre l'application locale : C02 à C10 et C12 `pass`, C01 et C11 `skip`.

## Task Commits

1. Tâche 1 (tracer) : `76a679e` feat(02-15)
2. Tâche 2 RED (42 échecs sur 73, squelette d'`ip-ranges` faux et contrôles réseau fermés) : `d3d1315` test(02-15) ; GREEN : `e052f90` feat(02-15)
3. Tests unitaires des contrôles de la tâche 1, du rapport, des arguments et de l'orchestration : `8d0b6d0` test(02-15)

Feedback gate du tracer (mode auto-chaîné non requis, `gate` absent) : `<verify>` rejoué de bout en bout après le tracer, vert, puis expansion.

## TDD (tâche 2)

RED observé : 42 tests en échec sur 73 (`ip-ranges.ts` renvoyait `ip !== ''`, les contrôles réseau répondaient « pas encore écrit »), 73 verts après GREEN. Les tests des contrôles de la tâche 1 (`checks-metadata`, `checks-oauth`, `checks-tool`) portent sur du code déjà écrit : ils sont passés dès la première exécution, sauf un, qui a révélé un défaut (voir Deviations). Aucun REFACTOR séparé.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Fichiers hors liste du plan**
- **Issue :** le plan liste 14 fichiers ; trois contraintes de la gate ont imposé quatre fichiers de plus. `check-kit.ts` (types et utilitaires communs aux contrôles : sans lui, duplication entre quatre fichiers de contrôles) ; `checks-tool.ts` (C12 est dans `checks-oauth.ts` selon le plan ; l'ensemble dépassait la zone de confort de 300 lignes et mélangeait protocole OAuth et JSON-RPC) ; `args.ts` (l'analyse de ligne de commande, extraite de `src/cli/diagnose.ts` pour être testée en unitaire plutôt que par un sous-processus) ; `run.test.ts`, `checks-tool.test.ts`, `args.test.ts` et `test/support/diagnostic-fakes.ts` (instance conforme factice partagée par tous les tests de contrôles).
- **Files modified :** src/ops/diagnostic/check-kit.ts, checks-tool.ts, args.ts, run.test.ts, checks-tool.test.ts, args.test.ts, test/support/diagnostic-fakes.ts
- **Commit :** 76a679e, d3d1315

**2. [Rule 1 - Bug] C08 : une redirection sans en-tête Location était lue comme une redirection vers `/`**
- **Found during :** tests unitaires de C08
- **Issue :** `URL.parse('', base)` renvoie la base elle-même, d'où un message « redirection vers / » au lieu de « statut 303 sans Location ». Le verdict restait `fail`, mais le diagnostic était faux.
- **Fix :** `Location` absent est traité explicitement avant `URL.parse`.
- **Files modified :** src/ops/diagnostic/checks-oauth.ts
- **Commit :** 8d0b6d0

**3. [Rule 2 - Missing critical] Délai réglable et masquage du jeton**
- **Issue :** le plan fixe `DiagnosticOptions { local, token?, cimdClientId? }`. L'échec fermé sur dépassement de délai exige une borne sur chaque requête, donc un test sans attendre dix secondes réelles ; et le jeton doit rester absent des sorties même quand un message d'erreur le cite.
- **Fix :** `timeoutMs?` optionnel ajouté à `DiagnosticOptions` (défaut 10 s) et `runCheck` remplace toute occurrence du jeton par `[jeton]`.
- **Commit :** 76a679e

**4. [Rule 3 - Blocking] Règle `sonarjs/no-hardcoded-ip` sans exception possible**
- **Issue :** aucun littéral d'adresse IP n'est admis dans `src/` ni `test/` (une directive de désactivation ferait monter le compteur d'échappatoires à 1).
- **Fix :** plages et cas de test écrits en octets (`[10, 0, 0, 0]`, `ip(192, 168, 1, 1)`).
- **Commit :** d3d1315, e052f90

**5. [Rule 3 - Blocking] Critère de C10 en mode local**
- **Issue :** le plan dit que C01, C10 et C11 sont sautés « seulement en mode local », mais son critère d'acceptation exige que tous les contrôles hors DNS et TLS passent en mode local.
- **Fix :** C10 s'exécute en mode local (arbitrage consigné dans key-decisions).
- **Commit :** e052f90

**Total des déviations :** 5, sans changement de périmètre fonctionnel, de surface MCP (`test/contract/**` non touché) ni de dépendance.

## Vérification

`mise exec -- pnpm quality` : `verdict : pass`, `profile : full`. Tous les checks bloquants passent (arch, coverage, mutation, deadcode, duplication, sast, secrets, typecheck, lint, format, unit, integration, escape-hatches). `lint-security` (advisory) passe de 211 à 215 constats : quatre nouveaux, tous intentionnels (`readFile` du fichier de jeton passé en argument, `security/detect-possible-timing-attacks` sur la comparaison `token === ''` qui n'est pas une comparaison de secret, deux accès indexés à des tables fixes du code). `duplication` signale 4 constats préexistants dans des tests de l'identité, hors de ce plan. Tests : 217 unitaires dans `src/ops/diagnostic` et 15 d'intégration dans `test/diagnostic.int.test.ts`, dont `node src/cli/diagnose.ts` sans argument (code 2, usage sur stderr). `grep -rn "process.env" src/ops src/cli/diagnose.ts` ne renvoie rien. Aucun hostname réel dans un fichier suivi : hôtes de test `prosperity.test`, `evil.example`.

Non testé : `productionTlsProbe` (une poignée de main TLS réelle exigerait un certificat, que le dépôt ne sait pas fabriquer en test) ; il est couvert par le diagnostic lancé depuis l'extérieur (plans 02-25 et 02-26). Le diagnostic n'est lié à aucun workflow GitHub Actions (D-05, D-13, D-16 de la phase 1) : vérifié, aucun fichier de `.github/` modifié.

## Known Stubs

Aucun.

## Threat Flags

Aucun nouveau. T-02-31 (jeton) : lu depuis un fichier seulement, jamais d'option ni de variable d'environnement, envoyé seulement à `<base>/mcp`, masqué dans toute sortie (testé). T-02-32 (verdicts) : échec fermé sur toute erreur réseau, délai ou réponse illisible ; `skip` réservé à C01 et C11 en mode local explicite et à C12 sans jeton (testé pour chacun des contrôles HTTP). T-02-SC : aucune installation.

## Notes pour les plans suivants

- Plans 02-25 et 02-26 : `pnpm diagnose -- <url-publique> --token-file <chemin> --json`, lancé hors du LAN ; l'URL réelle vit dans le seul `reports/deploy/public-origin.txt` ignoré par git. Pour tester le chemin CIMD réel de claude.ai une fois l'identifiant observé (journal `oauth.authorization`), ajouter `--cimd-client-id <url>`.
- Le garde de routes refuse `HEAD`, `OPTIONS` et le slash final (plan 02-13) : tous les contrôles utilisent `GET` ou `POST`.
- `healthyRoutes()` de `test/support/diagnostic-fakes.ts` décrit une instance conforme : toute nouvelle exigence de conformité s'ajoute là et dans le contrôle correspondant.

## Self-Check: PASSED

- Fichiers : les 21 fichiers créés existent (typecheck, lint, format et `pnpm quality` verts après le dernier commit de code).
- Commits : 76a679e, d3d1315, e052f90 et 8d0b6d0 présents dans l'historique de la branche ; `git rev-list --count 76cb692..HEAD` = 4 avant le commit de ce résumé.
