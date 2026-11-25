# Phase 2 : Connecteur Claude et identité du foyer - Pattern Map

**Mapped:** 2026-11-25
**Files analyzed:** 38 (nouveaux ; aucun fichier existant modifié hors patch de gate)
**Analogs found:** 17 / 38 (le reste : code applicatif sans précédent, la phase 1 ne contient que le socle ; voir « No Analog Found »)

Tous les analogs ci-dessous sont suivis par git (vérifiés via `git ls-files`). Légende « Protégé » : le chemin correspond à `quality/protected-paths.json`, donc patch humain + labels `gate-change-approved` / `deps-approved` (jamais d'édition par l'agent).

## File Classification

| Fichier nouveau/modifié | Rôle | Data flow | Analog le plus proche | Qualité | Protégé |
|---|---|---|---|---|---|
| `package.json`, `pnpm-lock.yaml`, `knip.json`, `quality/protected-paths.json`, `.github/CODEOWNERS` (plan 0) | config | n/a | patchs de gate phase 1 (`quality/layout.json`, `knip.json`) | role-match | OUI |
| `db/migrations/0002_identity.sql` | migration | CRUD | `db/migrations/0001_foundation.sql` | exact | non |
| `db/migrations/0003_oidc_payloads.sql` | migration | CRUD | `db/migrations/0001_foundation.sql` | exact | non |
| `src/shared/clock.ts` | utilitaire | transform | `src/shared/money/money.ts` (style pur) | partiel | non (exempté lint `Date`, `quality/layout.json` `clock`) |
| `src/config/index.ts` | config | request-response | aucun (voir plus bas) | aucun | non (exempté `process.env`) |
| `src/modules/identity/domain/*.ts` (+ `*.test.ts`, `*.properties.test.ts`) | domaine pur | transform | `src/shared/money/allocate.ts`, `money.ts` + `*.properties.test.ts` | exact | non |
| `src/modules/identity/application/*.ts` | service | CRUD | `src/shared/money/money.ts` (Result) ; ports : aucun | partiel | non |
| `src/modules/identity/adapters/db/*.ts` (dépôts, `OidcPayloadStore`, `WebauthnChallengeStore`) | adaptateur DB | CRUD | `src/db/migrate.ts`, `src/db/provision.ts` (Kysely) | role-match | non |
| `src/modules/identity/public.ts` | barrel | n/a | aucun | aucun | non |
| `src/composition/*.ts`, `src/main.ts` | composition | event-driven | aucun | aucun | non (knip : entrées à patcher) |
| `src/oauth/*.ts` (`createProvider`, `token-verifier.ts`) | service | request-response | aucun | aucun | non |
| `src/web/public-routes.ts`, `public-app.ts`, `admin-app.ts`, `html.ts`, `pages/*` | route/vue | request-response | aucun | aucun | non |
| `src/mcp/define-tool.ts`, `server.ts`, `auth-gate.ts`, `prm.ts` | middleware/outil | request-response | règles `semgrep/prosperity.yml` (contraintes) | partiel | non |
| `src/mcp/tools/get-household-context.ts` | outil | request-response | aucun (contraintes Semgrep) | partiel | non |
| `src/mcp/contracts/household-context.ts` | DTO zod | transform | aucun | aucun | non (`dto` de layout) |
| `src/mcp/ui/spike.ts`, `ui/spike/*` | outil/UI | request-response | aucun | aucun | non |
| `src/cli/migrate.ts` | CLI | batch | `src/db/migrate.ts` | exact | non |
| `src/cli/issue-reattachment-link.ts`, `src/cli/diagnose.ts` | CLI | batch | `src/db/migrate.ts` (appelé par CLI) | partiel | non |
| `src/ops/diagnostic/*.ts` | utilitaire | request-response | `src/shared/money/*` (fonctions pures injectables) | partiel | non |
| `test/*.int.test.ts` (identity-*, oauth-*, passkey, revocation, household-context, mcp-transport, connector-compliance) | test d'intégration | CRUD | `test/foundation.int.test.ts`, `test/meta.int.test.ts` | exact | non (mais ne pas modifier `test/db.ts`, `test/global-setup.ts`, `test/meta.int.test.ts` : protégés) |
| `test/contract/tools-list.int.test.ts` | test contrat | request-response | `test/foundation.int.test.ts` | role-match | non |
| `test/contract/tools-list.snapshot.json` (+ `.spike.`) | snapshot | n/a | n/a | n/a | OUI une fois `test/contract/**` ajouté en plan 0 |
| `test/support/virtual-authenticator.ts` | test util | n/a | aucun | aucun | non (knip entrée) |
| `src/web/public-routes.test.ts` (D-03) | test unitaire | transform | `src/shared/money/money.test.ts` | role-match | non |
| `deploy/**` (Quadlet app/postgres/cloudflared, `cloudflared/config.yml`, timer certificat) | config | n/a | `deploy/sonar/prosperity-sonar.service` / `.timer` | role-match | OUI |
| `Containerfile` | config | n/a | aucun | aucun | OUI |

## Pattern Assignments

### `db/migrations/0002_identity.sql`, `0003_oidc_payloads.sql` (migration, CRUD)

**Analog :** `db/migrations/0001_foundation.sql`

Conventions à copier (lignes 1-27) : en-tête en commentaire français, forward-only sans `down`, exécutée sous `prosperity_migrator`, `uuidv7()` natif sans extension, tables dans le schéma `prosperity`, pas de DDL pour `prosperity_app`.

```sql
CREATE SCHEMA IF NOT EXISTS prosperity;
GRANT USAGE ON SCHEMA prosperity TO prosperity_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA prosperity
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO prosperity_app;
```

Conséquences : le rôle app reçoit déjà DML par défaut sur toute table créée ; ne pas rejouer les GRANT. Toute table portant `owner_member_id` doit faire `ENABLE ROW LEVEL SECURITY` (+ policies), sinon le méta-test `[meta:rls-owner-member-id]` (`test/meta.int.test.ts` l. 20-37) échoue. Les tables d'identité sont probablement sans `owner_member_id`, mais l'audit et les passkeys doivent être étudiés. Les nommer `0002_...` : `SqlFileMigrationProvider` trie par ordre lexical (clé = nom sans `.sql`). Invariants (dernier admin, rôle `member` à l'invitation, consommation atomique) en `CHECK`/triggers, comme l'esprit de la phase 1.

### `src/cli/migrate.ts` (CLI, batch)

**Analog :** `src/db/migrate.ts` (à appeler, pas à copier)

```ts
import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { SqlFileMigrationProvider } from './sql-migration-provider.ts';

export async function migrateToLatest(db: Kysely<unknown>, migrationsDir: string): Promise<string[]> {
```
Le CLI crée un Kysely/`pg` Pool avec le rôle de migration (secret Podman) et appelle `migrateToLatest(db, 'db/migrations')`. Imports en `.ts` explicites (Node type-stripping, `erasableSyntaxOnly`), `import type` (verbatimModuleSyntax), erreurs avec `cause`. Pas de `console.*` ni `process.env` hors `src/config/` : lire la config validée et écrire via un logger `pino`.

### `src/modules/identity/domain/*` (domaine pur, transform)

**Analog :** `src/shared/money/money.ts`, `allocate.ts`, avec leurs tests `money.test.ts`, `money.properties.test.ts`

Pattern `Result` à réutiliser pour toutes les règles (invitation expirée/révoquée/consommée, dernier admin) au lieu d'exceptions :

```ts
export type Result<T, E extends string> = { ok: true; value: T } | { ok: false; error: E };
export function money(amountMinor: bigint, currency: string): Result<Money, 'unsupported-currency'> {
  if (currency !== 'EUR') { return { ok: false, error: 'unsupported-currency' }; }
  return { ok: true, value: { amountMinor, currency } };
}
```
Règles : domaine importe seulement `domain`/`shared` (`pure` de `layout.json`) ; pas de `Date` (utiliser `Clock`), regex nommées en constantes en tête de fichier, `readonly` sur les interfaces. Couverture 100 % lignes+branches et Stryker >= 80 : prévoir pour chaque fichier un `*.test.ts` (exemples) et un `*.properties.test.ts` fast-check (propriété FOY-04 « dernier admin non rétrogradable »). Lire `src/shared/money/money.properties.test.ts` comme modèle de property test (setup `test/setup/fast-check.ts`).

### `src/modules/identity/adapters/db/*.ts` (adaptateur, CRUD)

**Analog :** `src/db/provision.ts` + `src/db/migrate.ts` (usage Kysely, `sql` tagged template)

```ts
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
await sql`DO $$ BEGIN ... END $$`.execute(admin);
```
Utiliser des templates `sql` paramétrés ou le query builder ; jamais `sql.raw` avec interpolation (règle Semgrep `prosperity.sql-concatenation`). Seuls ces dossiers (avec `composition`, `worker`) peuvent importer `src/db` (`dbAllowedFrom`). Consommation atomique d'invitation : `UPDATE ... WHERE consumed_at IS NULL AND expires_at > $now RETURNING` dans une transaction. Comparaison de secrets/hash : `timingSafeEqual` (règle Semgrep `non-constant-time-secret-compare`).

### `src/mcp/define-tool.ts`, `src/mcp/tools/get-household-context.ts` (outil, request-response)

**Analog :** contraintes dans `semgrep/prosperity.yml` (protégé, ne pas modifier sauf patch humain)

Règles à satisfaire par construction (l. 1-20) :
```yaml
- id: prosperity.tool-handler-without-principal   # defineTool($NAME,$CFG, async ($P: Principal, ...) => {...}) obligatoire
- id: prosperity.raw-registertool                 # $S.registerTool(...) interdit sauf dans **/mcp/define-tool.ts
```
`define-tool.ts` est le seul appelant de `server.registerTool`. Le handler reçoit le `Principal` en premier paramètre typé, passe par `application` (règle dep-cruiser `mcp-tools-no-db`) ; `src/mcp/**` n'importe pas `adapters/db`. Schémas dans `src/mcp/contracts/` (déclaré `dto` dans `layout.json`, donc autorisé à utiliser `Number()`/zod). Montant/devise : réutiliser `formatMoney` / `Money` de `src/shared/money/money.ts` (devise `EUR`). Détails d'implémentation `defineTool`, PRM, gate : voir RESEARCH Pattern 3 et 5 (pas d'analog en code).

### `test/*.int.test.ts` (tests d'intégration PG réel)

**Analog :** `test/foundation.int.test.ts` et `test/meta.int.test.ts`

```ts
import { createTestDatabase } from './db.ts';
describe('...', () => {
  let db: Kysely<unknown>; let drop: () => Promise<void>;
  beforeAll(async () => { ({ db, drop } = await createTestDatabase()); });
  afterAll(async () => { await drop(); });
  it('[foundation:uuidv7] ...', async () => {
    const result = await sql<{ id: string }>`SELECT uuidv7()::text AS id`.execute(db);
    expect(result.rows[0]?.id).toMatch(UUID_V7);
  });
```
Conventions : une base par fichier via `createTestDatabase()` (copie du template migré par `test/global-setup.ts`, qui applique automatiquement les nouvelles migrations) ; titres préfixés `[domaine:cas]` ; `MIGRATIONS_DIR = resolve(import.meta.dirname, '..', 'db', 'migrations')` ; helper `sqlStateOf` pour assertions de SQLSTATE (copier le motif, voir `foundation.int.test.ts` l. 16-25). Nommer `*.int.test.ts` pour le projet Vitest `integration`. Les tests de domaine/application ne doivent pas dépendre de PG (Stryker pose `GATE_INTEGRATION=off`).

### `deploy/**` (Quadlet, cloudflared, timers) — Protégé

**Analog :** `deploy/sonar/prosperity-sonar.service` et `.timer`

Style à suivre : en-tête de commentaires français expliquant les choix et l'emplacement des secrets hors dépôt, `EnvironmentFile=%h/.config/<service>/env` (0600), `[Unit]`/`[Service]` explicites, `Description=` avec référence de décision (D-xx), aucun secret versionné. Pour Quadlet (`.container`, `.network`, `.volume`) : images épinglées par digest (RESEARCH Pattern 6), `PublishPort=127.0.0.1:...`, secrets Podman pour mots de passe. `cloudflared/config.yml` est généré par `src/web/public-routes.ts` et comparé en test (D-03). Tout patch passe par le flux humain (`gate-change-approved`).

## Shared Patterns

### Conventions TypeScript du dépôt
**Source :** `src/db/*.ts`, `src/shared/money/money.ts`
- Imports relatifs avec extension `.ts` ; `import type` pour les types ; `#private` pour les champs de classe (`SqlFileMigrationProvider`).
- Docstrings `/** ... */` en français sur chaque export public ; `Result<T, E>` plutôt qu'exceptions pour erreurs métier ; exceptions avec `{ cause }` aux frontières.
- Interdits en lint : `as`, `any`, `!`, `console.*`, `process.env` hors `src/config/`, `Date` hors `src/shared/clock.ts`, `parseFloat`, `Math.round` dans le domaine. Valider les entrées avec zod / gardes de type.
- Montants `bigint` de centimes ; formatage via `formatMoney`.

### Garde-fous Semgrep du projet
**Source :** `semgrep/prosperity.yml` : handler d'outil avec `Principal`, `registerTool` direct interdit, pas de concaténation SQL, pas de `Math.random` pour jeton, comparaison de secrets constante (`timingSafeEqual`).

### Frontières de couches
**Source :** `quality/layout.json` (`pure`, `mcp`, `moduleAdapters`, `dbAllowedFrom`) et `.dependency-cruiser.cjs`. Respecter l'arborescence de RESEARCH § « Recommended Project Structure » ; `src/db` importable seulement depuis `modules/*/adapters/db`, `composition`, `worker`.

### Chemins protégés à router vers le patch humain (plan 0 et vagues suivantes)
`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `knip.json`, `.dependency-cruiser.cjs`, `semgrep/**`, `quality/**`, `.github/**` et `CODEOWNERS`, `tsconfig*.json`, `vitest.config.ts`, `Containerfile`, `deploy/**`, `test/db.ts`, `test/global-setup.ts`, `test/meta.int.test.ts`, `test/setup/**`, et (après ajout) `test/contract/**`. Nouvelles dépendances : `deps-approved`. Tout autre fichier de la liste ci-dessus est librement éditable par l'agent.

## No Analog Found

Le code applicatif HTTP/OAuth/MCP n'a aucun précédent en phase 1 ; le planificateur utilisera les Patterns 1-10 de `02-RESEARCH.md`.

| Fichier | Rôle | Data flow | Raison |
|---|---|---|---|
| `src/config/index.ts` | config | request-response | Aucune lecture d'env validée n'existe (`@t3-oss/env-core` à introduire) ; RESEARCH Pitfall 3 |
| `src/shared/clock.ts` | utilitaire | transform | Seul fichier exempté de la règle `Date` ; interface `Clock { now(); toDate() }` (RESEARCH) |
| `src/oauth/*`, `src/web/*` | service/route | request-response | Pas d'Express/Koa dans le dépôt ; RESEARCH Patterns 1-4 |
| `src/mcp/server.ts`, `auth-gate.ts`, `prm.ts` | middleware | request-response | Idem ; RESEARCH Pattern 3 |
| `src/modules/identity/public.ts`, `composition/*`, `main.ts` | barrel/composition | event-driven | Aucun module existant hors `shared` et `db` |
| `src/mcp/ui/spike.ts`, `ui/spike/*` | outil/UI | request-response | Spike, RESEARCH Pattern 10 |
| `test/support/virtual-authenticator.ts` | test util | n/a | RESEARCH § Code Examples |
| `Containerfile` | config | n/a | Aucun conteneur applicatif ; hadolint bloquant, RESEARCH Pattern 6 |

## Metadata

**Périmètre de recherche :** tout `git ls-files` hors `.claude/` et `.planning/` : `src/`, `test/`, `db/`, `deploy/`, `semgrep/`, `quality/layout.json`, `quality/protected-paths.json`.
**Fichiers lus :** 12
**Date d'extraction :** 2026-11-25
