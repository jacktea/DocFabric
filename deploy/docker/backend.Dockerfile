# syntax=docker/dockerfile:1
#
# docfabric-server / docfabric-worker images (P3-T029 / ADR-054).
#
# Build context: repository root. The admin console is built inside the image
# with the same script developers run locally (`pnpm console:embed`), so the
# image never depends on gitignored host artifacts:
#
#   docker build -f deploy/docker/backend.Dockerfile --target server -t docfabric-server .
#   docker build -f deploy/docker/backend.Dockerfile --target worker -t docfabric-worker .
#
# The server target embeds apps/admin-web at /admin/ (P3-T028). The worker
# target shares the Go build stage and carries no console assets.

# ---------------------------------------------------------------- console
# Node stays in the build stage only; the runtime layers below contain nothing
# but the two static Go binaries.
FROM node@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS console

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

WORKDIR /src
# Layer the workspace sources before the scripts/backend copy so an edit to a
# deployment script does not invalidate the dependency installation.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps ./apps
COPY packages ./packages
RUN pnpm install --frozen-lockfile
COPY scripts ./scripts
COPY backend ./backend
# Workspace imports resolve to built JS/declarations (gitignored dist/), so the
# admin-web dependency graph must be compiled before its own build. This is the
# same prerequisite filter the root `pnpm lint`/`test` use.
RUN pnpm -r --filter "{./apps/admin-web}^..." run build
# --skip-go: the Go build runs in the next stage with the pinned toolchain.
RUN pnpm console:embed --skip-go

# -------------------------------------------------------------------- go build
FROM golang@sha256:d9132cce84391efab786495288756d60e1da215b1f94e87860aeefc3d4c45b6d AS build

# The repository pins Go 1.25.5 and disables toolchain switching (README).
ENV GOTOOLCHAIN=local \
    CGO_ENABLED=0

WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
# Replace the tracked placeholder marker with the real admin-web build.
COPY --from=console /src/backend/internal/console/dist ./internal/console/dist
RUN go build -trimpath -ldflags="-s -w" -o /out/docfabric-server ./cmd/server \
 && go build -trimpath -ldflags="-s -w" -o /out/docfabric-worker ./cmd/worker

# ------------------------------------------------------------------- server
# Digest of the `:nonroot` variant: uid 65532, no shell.
FROM gcr.io/distroless/static-debian12@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab AS server

COPY --from=build /out/docfabric-server /usr/local/bin/docfabric-server
EXPOSE 8080
# The compose healthcheck execs `docfabric-server healthcheck <url>` because a
# distroless image has no shell, curl or wget.
ENTRYPOINT ["/usr/local/bin/docfabric-server"]

# ------------------------------------------------------------------- worker
FROM gcr.io/distroless/static-debian12@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab AS worker

COPY --from=build /out/docfabric-worker /usr/local/bin/docfabric-worker
# The worker has no HTTP port by design; the compose healthcheck runs
# `docfabric-worker healthcheck`, which validates the database dependency.
ENTRYPOINT ["/usr/local/bin/docfabric-worker"]
