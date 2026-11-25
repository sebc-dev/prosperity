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
| FOY-01 | 02-07 T1 | 2e bootstrap refusé, course au bootstrap, secret en temps constant | int | `vitest run --project integration test/admin-bootstrap.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-02 | 02-09 T1-T2 | invitation expirée/révoquée/consommée refusée sans oracle ; rôle `member` ; code haché ; concurrence | unit + int | `vitest run --project unit src/modules/identity` ; `vitest run --project integration test/invitation-refusals.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-03 | 02-09 T1 | consommation à la première autorisation OAuth ; rien consommé si la passkey échoue | int e2e | `vitest run --project integration test/invitations.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-04 | 02-10 T2 | promotion acte séparé audité ; dernier admin protégé (fast-check + déclencheur SQL) | unit + int | `vitest run --project integration test/governance.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-01 | 02-05 T2-T3 | flux OAuth complet PKCE S256 + `resource` + refresh rotatif | int e2e | `vitest run --project integration test/oauth-e2e.int.test.ts test/oauth-refresh.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-02 | 02-02 T1, 02-06 T2, 02-08 | 401 + `resource_metadata`, PRM/AS conformes, pas de `Mcp-Session-Id`, diagnostic | int + diagnostic | `vitest run --project integration test/connector-compliance.int.test.ts test/diagnostic.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-03 | 02-06 T1-T2 | DCR 404 ; hôte CIMD hors liste refusé sans requête sortante ; redirect URI étrangère refusée | unit + int | `vitest run --project integration test/oauth-clients.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-04 | 02-03 T1 | aucune propriété d'identité dans `inputSchema` | contract | `vitest run --project integration test/contract/tools-list.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-05 | 02-02 T3 | sans état ; GET/DELETE = 405 | int | `vitest run --project integration test/mcp-transport.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-06 | 02-05 T2, 02-11 | login passkey (authentificateur logiciel), UV requis, compteur 0, rattachement | int | `vitest run --project integration test/passkey.int.test.ts test/reattachment.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-07 | 02-02 T3, 02-10 T1 | membre révoqué = 401 à l'appel suivant ; refresh `invalid_grant` ; `aud` erroné = 401 | int | `vitest run --project integration test/revocation.int.test.ts test/token-verification.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-08 | 02-02 T2 | `get_household_context` forme D-16, filtrage par principal sur ≥ 3 membres | int | `vitest run --project integration test/household-context.int.test.ts` | ❌ W0 | ⬜ pending |
| OPS-01 | 02-06 T3, 02-12 | allowlist app = ingress cloudflared ; image + `/healthz` | unit + int | `vitest run --project unit src/web/public-routes.test.ts src/web/cloudflared-config.test.ts` | ❌ W0 | ⬜ pending |
| UI-09 | 02-03 T1 | snapshot `tools/list` stable, trié, annotations présentes | contract | `vitest run --project integration test/contract/tools-list.int.test.ts` | ❌ W0 | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] Patch de gate appliqué par l'humain : dépendances, `knip`, chemin protégé `test/contract/**`
- [ ] `src/shared/clock.ts`, `src/config/index.ts` (+ tests)
- [ ] `test/support/virtual-authenticator.ts` et faux en mémoire des ports d'identité
- [ ] `src/mcp/define-tool.ts`
- [ ] Migrations `0002_identity.sql`, `0003_oidc_payloads.sql`

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Sonde externe configurée et alerte reçue | OPS-03 | service SaaS externe | plans 02-13 (création) et 02-14 T1 (alerte réelle) |
| Deux comptes claude.ai réels ajoutent le connecteur et se connectent par passkey | CONN-06, CONN-08, FOY-03 | claude.ai réel | protocole à deux comptes de `02-RESEARCH.md` |
| Diagnostic de conformité lancé depuis Internet | CONN-01..03, OPS-01 | réseau externe réel | lancer le script de diagnostic hors du homelab |
| Spike MCP Apps (rendu + outil `visibility: ["app"]`) | critère 5 | rendu claude.ai réel | protocole à deux bras de `02-RESEARCH.md` ; décision consignée en cas d'échec |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 30s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
