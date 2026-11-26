# Plan 02-01 : mode d'emploi du patch de gate et de l'installation des dépendances

Document destiné à l'humain. L'agent n'exécute aucun geste de ce document : `package.json`,
`pnpm-lock.yaml`, `pnpm-workspace.yaml`, `knip.json` et `.gitignore` sont des chemins protégés, et
le garde Bash refuse `pnpm add`. L'agent a seulement préparé le patch et l'a rejoué dans une copie
jetable (hors du dépôt).

Branche de travail : `sebc-dev/jiaolong`. Toutes les commandes se lancent à la racine du dépôt, dans
**ton** terminal.

## 1. Empreinte du patch (T-02-02)

Fichier : `.planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-01-gate.patch`

SHA-256 :

```
ff88d774630b9af9258d4754da5ea2dddf6ddec54ffffc0e16f8a75ba37ec955
```

Contrôle avant d'appliquer (la valeur affichée doit être identique à celle ci-dessus, sinon
s'arrêter) :

```sh
sha256sum .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-01-gate.patch
```

Le patch ne touche que trois fichiers : `.gitignore` (ajout de `ui/dist/`), `knip.json` (entrées
`src/main.ts` et `src/cli/*.ts`) et le bloc `scripts` de `package.json` (`start`, `migrate`,
`diagnose`, `build:ui`). Vérification : `grep -E '(\+\+\+) b/' <patch>` ne liste que ces trois chemins.

Application :

```sh
git apply --check .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-01-gate.patch
git apply .planning/phases/02-connecteur-claude-et-identit-du-foyer/patches/02-01-gate.patch
```

## 2. Règle de choix des versions selon la date

`pnpm-workspace.yaml` impose `minimumReleaseAge: 10080` (7 jours) avec `minimumReleaseAgeStrict: true` :
une version publiée il y a moins de 7 jours est refusée à l'installation. Trois paquets ont une
version cible trop récente à la rédaction du plan (dates d'éligibilité relevées dans
`02-RESEARCH.md` § Standard Stack) :

| Paquet | Version cible | Éligible à partir de (UTC) | Version de repli si refusée |
|--------|---------------|----------------------------|-----------------------------|
| `oidc-provider` | 9.15.1 | 2026-11-27T12:00Z | 9.15.0 |
| `jose` | 6.2.18 | 2026-11-25T22:00Z | 6.2.17 |
| `express-rate-limit` | 8.7.5 | 2026-11-25T23:30Z | 8.7.4 |

Règle : installer la version cible si la date d'installation est postérieure à sa date
d'éligibilité, sinon la version de repli. Si pnpm refuse malgré tout une version (l'horloge du
registre tranche), prendre la version de repli. Toujours épingler exactement (`--save-exact`),
jamais de plage.

Les commandes ci-dessous sont écrites pour une installation faite le 2026-11-26 avant 12:00 UTC :
`oidc-provider` en 9.15.0 (repli), `jose` en 6.2.18 et `express-rate-limit` en 8.7.5 (cibles déjà
éligibles). Après le 2026-11-27T12:00Z, remplacer `oidc-provider@9.15.0` par `oidc-provider@9.15.1`.

`@types/oidc-provider` reste en 9.13.1 : la 9.15.0 est trop récente (éligible seulement le 2026-12-02).

## 3. Commandes d'installation (deux commandes, versions exactes)

Dépendances de production :

```sh
mise exec -- pnpm add --save-exact \
  oidc-provider@9.15.0 \
  @simplewebauthn/server@14.1.0 \
  @simplewebauthn/browser@14.0.0 \
  @modelcontextprotocol/server@2.4.0 \
  @modelcontextprotocol/express@2.0.2 \
  @modelcontextprotocol/node@2.1.2 \
  @modelcontextprotocol/core@2.4.0 \
  @modelcontextprotocol/ext-apps@2.0.4 \
  express@5.3.0 \
  jose@6.2.18 \
  zod@4.6.7 \
  helmet@8.3.0 \
  express-rate-limit@8.7.5 \
  @t3-oss/env-core@0.13.11 \
  pino@10.4.0
```

Dépendances de développement :

```sh
mise exec -- pnpm add --save-exact --save-dev \
  @types/oidc-provider@9.13.1 \
  @types/express@5.0.6 \
  @modelcontextprotocol/client@2.4.0 \
  vite@8.3.8 \
  vite-plugin-singlefile@2.3.4
```

Ne pas installer `kysely-codegen`, `csrf-csrf` ni `msw` : ils sont hors périmètre de cette phase
(les interfaces de tables s'écrivent à la main, un test de dérive les compare à `information_schema`).

Vingt paquets au total : quinze en production, cinq en développement.

### Scripts de build non approuvés

Si pnpm signale un script de build non approuvé (`strictDepBuilds`), ajouter `<paquet>: false` sous
`allowBuilds` de `pnpm-workspace.yaml`, relancer l'installation et le signaler dans la réponse de
reprise. Ne jamais mettre `true` sans relire le paquet.

### Version de pnpm

La version de pnpm reste celle de `packageManager` (`pnpm@12.18.0`). L'écart avec le 12.21.0 de
`.claude/CLAUDE.md` § 3.1 et § 10 est connu et consigné (décision humaine du plan 01-14) ; le
relèvement est un suivi daté de la phase 1, après le 2026-12-10, hors périmètre de la phase 2.

## 4. Commit humain

Commande de commit humain décrite par `docs/quality-gate.md` § 4.1 (recopiée, non reformulée) :

```sh
PROSPERITY_HUMAN_GATE_EDIT=1 git commit …
```

Fichiers à indexer : `package.json`, `pnpm-lock.yaml`, `knip.json`, `.gitignore` (et
`pnpm-workspace.yaml` s'il a changé). Message du commit :

```
chore(02-01): dépendances et patch de gate de la phase 2
```

## 5. Labels sur la PR de phase

Ne pas pousser maintenant. Les labels `deps-approved` et `gate-change-approved` se posent sur la PR de
phase, **après son dernier push** (`docs/quality-gate.md` § 4.1) : un push suivant invalide
l'approbation et impose de relire puis reposer le label.

## 6. Contrôle de l'agent après ton signal `done`

L'agent lance `mise exec -- pnpm install --frozen-lockfile` (aucun paquet ajouté ni changé), puis
vérifie en lecture que les vingt paquets sont présents en versions exactes, que `kysely-codegen`,
`csrf-csrf` et `msw` sont absents, que le script `start` vaut `node src/main.ts` et que l'auteur du
dernier commit de `pnpm-lock.yaml` est toi.
