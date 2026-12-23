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
#
# The stages split the same way as backend.Dockerfile: the compile stage runs
# on the build host ($BUILDPLATFORM) and emits architecture-independent
# JavaScript, so a multi-platform build runs it once natively instead of once
# per target platform under QEMU emulation. The runtime dependency stage is
# deliberately NOT pinned: pnpm resolves optional platform packages from the
# platform it runs on and the pruning smoke step executes the deployed tree,
# so both must run on the target platform. After pruning (P3-T082) the deployed
# node_modules holds only the store packages the dist/server import graph can
# reach; today that set is empty and the directory carries just the generated
# report file.

# --------------------------------------------------------------------- build
FROM --platform=$BUILDPLATFORM node@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS build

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
# P2-T177: workspace package builds (build-kdoc-styles.mjs) and site-renderer
# (sync-pdfjs-runtime-assets.mjs) invoke scripts/ during the build stage
# (.dockerignore excludes host apps/site-renderer/public).
COPY scripts ./scripts
# Build workspace package dependencies (including @docfabric/kdoc-markdown,
# @docfabric/kdoc-renderer, and @docfabric/api-contract-model) before bundling.
RUN pnpm -r --filter "{./apps/site-renderer}^..." run build
# multi-site is forced explicitly: without a Core URL at build time the
# renderer would fall back to the static fixture output.
RUN DOCFABRIC_RENDERER_MODE=multi-site pnpm --dir apps/site-renderer build

# --------------------------------------------------------------- runtime deps
# Runs once per target platform on purpose (no $BUILDPLATFORM pin): the deploy
# resolves the locked graph — including any optional package that ships one
# binary per platform — for the platform it runs on, and the prune smoke step
# starts the deployed tree on that platform. Installing on the build host would
# copy the build host's binaries into every target image if the import graph
# ever retains a platform-specific package.
FROM node@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS runtime-deps

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

WORKDIR /app
# The same manifests, lockfile and vendored tarball as the build stage, so
# `pnpm deploy` resolves the identical locked graph.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY --parents apps/*/package.json packages/*/package.json ./
COPY vendor ./vendor
# `pnpm deploy` copies a workspace dependency in as it stands on disk, and the
# renderer imports those packages from their built dist/ exports at runtime:
# sources come from the context, and dist/ is what the build stage compiled,
# so nothing is recompiled per platform. --parents keeps
# /app/packages/<name>/dist, hence the root destination.
COPY packages ./packages
COPY --parents --from=build /app/packages/*/dist /
# A production-only, self-contained node_modules (workspace dependencies are
# copied in; no pnpm store or monorepo symlinks leak into the runtime layer).
RUN --mount=type=cache,id=docfabric-pnpm-store,target=/root/.local/share/pnpm/store,sharing=locked \
    pnpm --filter @docfabric/site-renderer deploy --prod /deploy
# Prune the deployed node_modules to the store packages the server bundle can
# reach statically, then prove the pruned tree still starts. Astro 7 bundles
# the server runtime into dist/server; the only external references left in
# the bundle are Node builtins and the optional `sharp` image service, which
# is not used by reader pages (P3-T082). `--external sharp` lets the graph
# walker ignore that dynamic import; `--keep <package>` is the escape hatch if
# a future runtime needs a package the static graph cannot see.
COPY --from=build /app/apps/site-renderer/dist/server /deploy/dist/server
COPY scripts/renderer-runtime-deps.mjs /usr/local/lib/docfabric/renderer-runtime-deps.mjs
RUN node /usr/local/lib/docfabric/renderer-runtime-deps.mjs prune \
      --app /deploy --external sharp \
 && node /usr/local/lib/docfabric/renderer-runtime-deps.mjs smoke \
      --app /deploy --timeout-ms 60000

# ------------------------------------------------------------------- runtime
FROM node@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4321 \
    # Rebuildable on-demand publication cache (never a source of truth).
    DOCFABRIC_RENDERER_CACHE_DIR=/tmp/docfabric-publications

WORKDIR /app/apps/site-renderer
COPY --from=runtime-deps --chown=node:node /deploy/node_modules ./node_modules
COPY --from=runtime-deps --chown=node:node /deploy/package.json ./package.json
COPY --from=build --chown=node:node /app/apps/site-renderer/dist ./dist

# Non-root by default (ADR-054 §4.4). DOCFABRIC_CORE_URL and
# DOCFABRIC_RENDERER_SECRET are supplied by the deployment environment only.
USER node
EXPOSE 4321
CMD ["node", "dist/server/entry.mjs"]
