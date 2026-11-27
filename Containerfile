# Image unique de l'app Prosperity (OPS-01, D-04) : Node 26 exécute le TypeScript tel quel (type
# stripping), sans bundler. Une seule image sert l'app (`src/main.ts`) et ses commandes
# (`src/cli/migrate.ts`, `src/cli/diagnose.ts`, `src/cli/issue-reattachment-link.ts`).
#
# Les images de base sont épinglées par digest (T-02-48) : tags mobiles, digests relus à chaque mise à
# jour de l'image (pull request dédiée). pnpm est celui de `packageManager` (package.json).

# Étape 1 : installation du lockfile, UI du spike, dépendances de production seules.
FROM node:26.13.0-trixie@sha256:438603bbb5cda404b9416f0b5c8026f61501ab911760d861ec28c36b5d675725 AS build
RUN npm install --global pnpm@12.18.0
WORKDIR /build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY vite.config.mjs ./
COPY ui ./ui
RUN pnpm build:ui

# Dépendances de production dans un dossier séparé : l'image finale n'embarque aucune devDependency.
WORKDIR /prod
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# Étape 2 : image finale, sans pnpm ni outils de build, utilisateur `node` (uid 1000, numérique : DL3066).
FROM node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /prod/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node db/migrations ./db/migrations
COPY --from=build --chown=node:node /build/ui/dist ./ui/dist
USER 1000:1000
ENTRYPOINT ["node", "src/main.ts"]
