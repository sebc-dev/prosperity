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

| Requirement | Behavior | Test Type | Automated Command | File Exists | Status |
|-------------|----------|-----------|-------------------|-------------|--------|
| FOY-01 | 2e bootstrap refusé ; secret comparé en temps constant | int | `vitest run --project integration test/identity-bootstrap.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-02 | invitation expirée/révoquée/consommée refusée ; rôle `member` ; code haché | unit + int | `vitest run --project unit src/modules/identity/domain` ; `vitest run --project integration test/identity-invitations.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-03 | consommation à la première autorisation ; annulée si la passkey échoue | int e2e | `vitest run --project integration test/oauth-e2e.int.test.ts` | ❌ W0 | ⬜ pending |
| FOY-04 | promotion acte séparé audité ; dernier admin protégé (fast-check) | unit + int | `vitest run --project unit src/modules/identity/domain` | ❌ W0 | ⬜ pending |
| CONN-01/02 | PRM + AS conformes, 401 + `resource_metadata`, pas de `Mcp-Session-Id` | int + diagnostic | `vitest run --project integration test/connector-compliance.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-03 | DCR 404 ; hôte CIMD hors liste refusé ; redirect URI étrangère refusée | int | `vitest run --project integration test/oauth-clients.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-04 | aucune propriété d'identité dans `inputSchema` | contract | `vitest run --project integration test/contract/tools-list.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-05 | stateless ; GET/DELETE = 405 | int | `vitest run --project integration test/mcp-transport.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-06 | login passkey (authentificateur logiciel), UV requis | int | `vitest run --project integration test/passkey.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-07 | membre révoqué = 401 à l'appel suivant ; refresh `invalid_grant` ; `aud` erroné = 401 | int | `vitest run --project integration test/revocation.int.test.ts` | ❌ W0 | ⬜ pending |
| CONN-08 | `get_household_context` forme D-16, filtrage par principal | contract + int | `vitest run --project integration test/household-context.int.test.ts` | ❌ W0 | ⬜ pending |
| OPS-01 | allowlist app = ingress cloudflared | unit | `vitest run --project unit src/web/public-routes.test.ts` | ❌ W0 | ⬜ pending |
| UI-09 | snapshot `tools/list` stable, annotations présentes | contract | `vitest run --project integration test/contract/tools-list.int.test.ts` | ❌ W0 | ⬜ pending |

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
| Sonde externe configurée et alerte reçue | OPS-03 | service SaaS externe | configurer la sonde sur la PRM, couper le tunnel, constater l'alerte |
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
