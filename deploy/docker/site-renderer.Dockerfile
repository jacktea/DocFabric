# syntax=docker/dockerfile:1
#
# site-renderer image (P3-T029 / ADR-054).
#
# Build context: repository root, because the renderer consumes the
# @docfabric/kdoc-renderer workspace package:
#
#   docker build -f deploy/docker/site-renderer.Dockerfile -t docfabric-renderer .
#
# The image keeps the ADR-053 process shape: `node dist/server/entry.mjs`, one
# stateless multi-site runtime. Node exists only inside this image, so a
# deployment host does not need a Node installation.

# --------------------------------------------------------------------- build
FROM node@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS build

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

# Keep the source path identical to the runtime path: the Astro standalone
# entry bakes `dist/client/` as an absolute file URL at build time, so the
# runtime layer below must expose the same /app/apps/site-renderer tree.
WORKDIR /app
# Dependency installation is its own layer: only the manifests, the lockfile and
# the vendored tarball it pins are copied first, so a renderer source edit never
# re-fetches the dependency graph.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY --parents apps/*/package.json packages/*/package.json ./
# P2-T126: the lockfile pins the private @drawing-board/designer to the vendored
# tarball (a workspaces-wide `file:` link, ADR-064 D3), so the tarball must be
# present even though this image never ships or imports the package. Copying it
# keeps `pnpm install --frozen-lockfile` deterministic while the renderer stays
# free of any @drawing-board/designer code.
COPY vendor ./vendor
RUN --mount=type=cache,id=docfabric-pnpm-store,target=/root/.local/share/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
# kdoc-renderer compiles against @docfabric/kdoc-markdown's dist/ exports
# (P8-T024 shared KDoc→Markdown pipeline), so the dependency package must be
# built first; a fresh image has no prebuilt workspace dist.
RUN pnpm --filter @docfabric/kdoc-markdown build
RUN pnpm --filter @docfabric/kdoc-renderer build
# multi-site is forced explicitly: without a Core URL at build time the
# renderer would fall back to the static fixture output.
RUN DOCFABRIC_RENDERER_MODE=multi-site pnpm --dir apps/site-renderer build
# A production-only, self-contained node_modules (workspace dependencies are
# copied in; no pnpm store or monorepo symlinks leak into the runtime layer).
RUN pnpm --filter @docfabric/site-renderer deploy --prod /deploy

# ------------------------------------------------------------------- runtime
FROM node@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4321 \
    # Rebuildable on-demand publication cache (never a source of truth).
    DOCFABRIC_RENDERER_CACHE_DIR=/tmp/docfabric-publications

WORKDIR /app/apps/site-renderer
COPY --from=build --chown=node:node /deploy/node_modules ./node_modules
COPY --from=build --chown=node:node /deploy/package.json ./package.json
COPY --from=build --chown=node:node /app/apps/site-renderer/dist ./dist

# Non-root by default (ADR-054 §4.4). DOCFABRIC_CORE_URL and
# DOCFABRIC_RENDERER_SECRET are supplied by the deployment environment only.
USER node
EXPOSE 4321
CMD ["node", "dist/server/entry.mjs"]
