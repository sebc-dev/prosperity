---
phase: "2"
slug: "connecteur-claude-et-identit-du-foyer"
# status lifecycle: draft (seeded by plan-phase) → validated (set by validate-phase §6)
# audit-milestone §5.5 distinguishes NOT-VALIDATED (draft) from PARTIAL (validated + nyquist_compliant: false) (#2117)
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-11-25"
---

# Phase 2 — Validation Strategy

> Contrat de validation de la phase, pour l'échantillonnage pendant l'exécution. Source : `02-RESEARCH.md` § Validation Architecture.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | Vitest 5.1.0 (+ fast-check 4.10.2, Stryker 10.1.1) |
| **Config file** | `vitest.config.ts` (projets `unit` : `src/**/*.test.ts`, `quality/**/*.test.ts` ; `integration` : `test/**/*.int.test.ts` avec `test/global-setup.ts`) — chemin protégé |
| **Quick run command** | `mise exec -- pnpm exec vitest run --project unit <chemin>` |
| **Full suite command** | `mise exec -- pnpm install --frozen-lockfile && mise exec -- pnpm quality` |
| **Estimated runtime** | ~30 s (unit) ; suite complète de l'ordre de quelques minutes (PG réel via Testcontainers) |

---

## Sampling Rate

- **After every task commit:** `mise exec -- pnpm exec vitest run --project unit <fichiers touchés>`
- **After every plan wave:** `mise exec -- pnpm exec vitest run --project integration` puis `mise exec -- pnpm quality`
- **Before `/gsd-verify-work`:** `pnpm quality` vert + e2e OAuth (obligatoire sur toute PR touchant auth ou déploiement, CLAUDE.md § 10)
- **Max feedback latency:** 30 s (unit)

---

## Per-Task Verification Map

Rempli par le planificateur et l'exécution. Correspondance exigence → test issue de la recherche :

| Requirement | Plan / tâche | Behavior | Test Type | Automated Command | File Exists | Status |
|-------------|--------------|----------|-----------|-------------------|-------------|--------|
| FOY-01 | 02-09 T1-T2, 02-14 T1-T2, 02-16 T1 | 2e bootstrap refusé, course au bootstrap, secret en temps constant ; bootstrap par la page d'admin seulement ; admin connecté ensuite | int | `vitest run --project integration test/identity-bootstrap.int.test.ts test/admin-bootstrap.int.test.ts test/admin-separation.int.test.ts test/admin-session.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-02 | 02-12 T1-T2, 02-17 T1-T2, 02-18 T2 | invitation expirée/révoquée/consommée refusée sans oracle ; rôle `member` ; code haché ; concurrence ; step-up par acte | unit + int | `vitest run --project unit src/modules/identity` ; `vitest run --project integration test/invitation-redeem.int.test.ts test/admin-invitations.int.test.ts test/invitation-refusals.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-03 | 02-12 T1, 02-18 T1 | consommation à la première autorisation OAuth ; rien consommé si la passkey échoue | int e2e | `vitest run --project integration test/invitations.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-04 | 02-19 T2, 02-20 T1-T2 | promotion acte séparé audité ; dernier admin protégé (fast-check + déclencheur SQL) | unit + int | `vitest run --project integration test/governance.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-01 | 02-10 T1, 02-11 T1-T2 | flux OAuth complet PKCE S256 + `resource` + refresh rotatif | int e2e | `vitest run --project integration test/oauth-e2e.int.test.ts test/oauth-refresh.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-02 | 02-02 T2, 02-13 T2, 02-15 | 401 + `resource_metadata`, PRM/AS conformes, pas de `Mcp-Session-Id`, diagnostic | int + diagnostic | `vitest run --project integration test/mcp-gate.int.test.ts test/connector-compliance.int.test.ts test/diagnostic.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-03 | 02-10 T1, 02-13 T1-T2 | DCR 404 ; hôte CIMD hors liste refusé sans requête sortante ; redirect URI étrangère refusée | unit + int | `vitest run --project integration test/oauth-clients.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-04 | 02-04 T1, 02-06 T1, 02-07 T1 | aucune propriété d'identité dans `inputSchema` ; filtrage par le principal du jeton | contract + int | `vitest run --project integration test/contract/tools-list.int.test.ts test/household-context.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-05 | 02-04 T2 | sans état ; GET/DELETE = 405 | int | `vitest run --project integration test/mcp-transport.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-06 | 02-05 T1-T2, 02-10 T1, 02-11 T3, 02-21 T1, 02-22 T1 | login passkey (authentificateur logiciel), UV requis, compteur 0, scripts navigateur, rattachement | int | `vitest run --project integration test/passkey.int.test.ts test/interaction-assets.int.test.ts test/reattachment-redeem.int.test.ts test/reattachment.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-07 | 02-03 T1, 02-04 T2, 02-19 T1 | membre révoqué = 401 à l'appel suivant ; refresh `invalid_grant` ; `aud` erroné = 401 | int | `vitest run --project integration test/identity-directory.int.test.ts test/token-verification.int.test.ts test/revocation.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-08 | 02-03 T1, 02-04 T1, 02-06 T1-T2 | `get_household_context` forme D-16, filtrage par principal sur ≥ 3 membres | unit + int | `vitest run --project unit src/modules/identity` ; `vitest run --project integration test/household-context.int.test.ts` | ❌ W0 | ⬜ pending |
| OPS-01 | 02-13 T3, 02-23 T1, 02-24 T1 | allowlist app = ingress cloudflared ; image + `/healthz` ; migrations | unit + int | `vitest run --project unit src/web/public-routes.test.ts src/web/cloudflared-config.test.ts` ; `vitest run --project integration test/health.int.test.ts test/migrate-cli.int.test.ts` | ❌ W0 | ⬜ pending |
| UI-09 | 02-07 T1 | snapshot `tools/list` stable, trié, annotations présentes | contract | `vitest run --project integration test/contract/tools-list.int.test.ts` | ❌ W0 | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] Patch de gate appliqué par l'humain : dépendances, `knip` (plan 02-01) ; chemin protégé `test/contract/**` (plan 02-07)
- [ ] `src/shared/clock.ts`, `src/config/index.ts` (+ tests) (plan 02-02)
- [ ] `test/support/identity-fakes.ts` (plan 02-03), `test/support/virtual-authenticator.ts` (plan 02-05) ; les faux des autres ports vivent dans leur fichier de test
- [ ] `src/mcp/define-tool.ts` (plan 02-04)
- [ ] Migrations `0002_identity.sql` (plan 02-03), `0003_oauth.sql` (passkeys, défis, payloads OAuth ; plan 02-05)

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Sonde externe configurée et alerte reçue | OPS-03 | service SaaS externe | plans 02-25 (création) et 02-26 T1 (alerte réelle) |
| Deux comptes claude.ai réels ajoutent le connecteur et se connectent par passkey | CONN-06, CONN-08, FOY-03 | claude.ai réel | protocole à deux comptes de `02-RESEARCH.md` (plan 02-26) |
| Diagnostic de conformité lancé depuis Internet | CONN-01..03, OPS-01 | réseau externe réel | lancer le script de diagnostic hors du homelab (plans 02-25 T3 et 02-26) |
| Spike MCP Apps (rendu + outil `visibility: ["app"]`) | critère 5 | rendu claude.ai réel | protocole à deux bras de `02-RESEARCH.md` (plan 02-27) ; décision consignée en cas d'échec |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 30s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
