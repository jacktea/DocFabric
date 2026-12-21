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
# target carries no console assets and its stage chain never reaches the
# console build: only the server target compiles with the embedded admin-web.
#
# Compile stages run on the build host ($BUILDPLATFORM) and cross-compile,
# because CGO is disabled. BuildKit then builds each of them once per target
# platform natively instead of running one of them under QEMU emulation, and
# the arch-independent console build exactly once for all target platforms.

# ---------------------------------------------------------------- console
# Node stays in the build stage only; the runtime layers below contain nothing
# but the two static Go binaries.
# --platform=$BUILDPLATFORM: the admin-web build is pure JavaScript, so one
# build on the build host serves every target platform.
FROM --platform=$BUILDPLATFORM node@sha256:7326fb2dbdce998edd72140946851be64ef4a643e8715e138ca467e8e9d92c99 AS console

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

WORKDIR /src
# Dependency installation is its own layer: only the manifests, the lockfile and
# the vendored tarball it pins are copied first. Copying full sources here would
# invalidate the layer on every code edit and make each rebuild re-fetch the
# dependency graph even though the lockfile never changed.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
# --parents keeps apps/<name>/package.json and packages/<name>/package.json at
# their workspace paths, which is what pnpm's workspace resolver needs.
COPY --parents apps/*/package.json packages/*/package.json ./
COPY vendor ./vendor
RUN --mount=type=cache,id=docfabric-pnpm-store,target=/root/.local/share/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
# backend/ is deliberately not copied here: nothing in the admin-web build
# reads it (console-embed.mjs only writes backend/internal/console/dist), so a
# backend-only change must not invalidate the expensive frontend layers below.
# Workspace imports resolve to built JS/declarations (gitignored dist/), so the
# admin-web dependency graph must be compiled before its own build. This is the
# same prerequisite filter the root `pnpm lint`/`test` use.
RUN pnpm -r --filter "{./apps/admin-web}^..." run build
# --skip-go: the Go build runs in the next stage with the pinned toolchain.
RUN pnpm console:embed --skip-go

# -------------------------------------------------------------------- go build
# Worker binary. Runs on the build host and cross-compiles with the automatic
# TARGETOS/TARGETARCH arguments; the ARG line is placed after the shared steps
# on purpose, so `go mod download` and the source copy are built once for all
# target platforms and only the compile step runs per platform.
FROM --platform=$BUILDPLATFORM golang@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS build

# The repository pins Go 1.27.5 and disables toolchain switching (README).
ENV GOTOOLCHAIN=local \
    CGO_ENABLED=0

WORKDIR /src
COPY go.work ./
COPY pkg/go.mod pkg/go.su[m] ./pkg/
COPY backend/go.mod backend/go.sum ./backend/
RUN --mount=type=cache,id=docfabric-go-mod,target=/go/pkg/mod \
    cd /src/pkg && go mod download && cd /src/backend && go mod download
COPY pkg/ ./pkg/
COPY backend/ ./backend/
WORKDIR /src/backend
ARG TARGETOS TARGETARCH
# ${VAR:?} fails the build instead of silently falling back to the build host's
# architecture if an automatic platform argument were ever empty.
RUN --mount=type=cache,id=docfabric-go-build,target=/root/.cache/go-build,sharing=locked \
    GOOS="${TARGETOS:?}" GOARCH="${TARGETARCH:?}" \
    go build -trimpath -ldflags="-s -w" -o /out/docfabric-worker ./cmd/worker

# Server binary: the same toolchain plus the embedded admin console. It sits on
# top of `build` so the shared build cache makes it an incremental compile; the
# worker target does not depend on this stage.
FROM --platform=$BUILDPLATFORM build AS build-server

ARG TARGETOS TARGETARCH
# Replace the tracked placeholder marker with the real admin-web build.
COPY --from=console /src/backend/internal/console/dist ./internal/console/dist
RUN --mount=type=cache,id=docfabric-go-build,target=/root/.cache/go-build,sharing=locked \
    GOOS="${TARGETOS:?}" GOARCH="${TARGETARCH:?}" \
    go build -trimpath -ldflags="-s -w" -o /out/docfabric-server ./cmd/server

# docfabric CLI for every supported platform (P3-T076 / ADR-076). The server
# image ships this directory so the deployment itself can offer the downloads:
# the repository is private, so the GitHub Release assets are not reachable
# from a customer network or an intranet. The Release workflow passes the tag
# as CLI_VERSION; any other build reports "dev". One script defines the
# platform matrix for the workflows and this image.
#
# The stage runs on the build platform on purpose: building under TARGETPLATFORM
# would compile the CLI under QEMU for the arm64 image variant, producing bytes
# that differ from the (natively built) GitHub Release assets. The CLI is data
# copied into both variants, so one native build serves both.
FROM --platform=$BUILDPLATFORM golang@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS cli-dist

ENV GOTOOLCHAIN=local \
    CGO_ENABLED=0

WORKDIR /src
COPY go.work ./
COPY pkg/go.mod pkg/go.su[m] ./pkg/
COPY backend/go.mod backend/go.sum ./backend/
RUN --mount=type=cache,id=docfabric-go-mod,target=/go/pkg/mod \
    cd /src/pkg && go mod download && cd /src/backend && go mod download
COPY pkg/ ./pkg/
COPY backend/ ./backend/
ARG CLI_VERSION=dev
COPY scripts/cli-dist.sh /src/scripts/cli-dist.sh
RUN --mount=type=cache,id=docfabric-go-build,target=/root/.cache/go-build,sharing=locked \
    DOCFABRIC_BACKEND_DIR=/src/backend bash /src/scripts/cli-dist.sh /out/cli "${CLI_VERSION}"

# ------------------------------------------------------------------- server
# Digest of the `:nonroot` variant: uid 65532, no shell.
FROM gcr.io/distroless/static-debian12@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab AS server

COPY --from=build-server /out/docfabric-server /usr/local/bin/docfabric-server
# Served by the server at GET /api/v1/cli/downloads/{fileName}; the directory
# is read at request time, so mounting a different one over it works too.
COPY --from=cli-dist /out/cli /opt/docfabric/cli
EXPOSE 8080
# The compose healthcheck execs `docfabric-server healthcheck <url>` because a
# distroless image has no shell, curl or wget.
ENTRYPOINT ["/usr/local/bin/docfabric-server"]

# ------------------------------------------------------------- worker assets
# Download and SHA-256 verify the static Typst binary and offline mitex
# package in a separate stage so curl/xz stay out of the final worker image.
FROM debian@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS worker-assets

ARG TARGETARCH
ARG TYPST_VERSION=v0.15.1
ARG TYPST_SHA256_AMD64=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c
ARG TYPST_SHA256_ARM64=5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee
ARG MITEX_VERSION=0.2.7
ARG MITEX_SHA256=0159e214845e49cbdc332d9d572da112dae5ad248072e0a7680d38c8307c2e15

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      xz-utils \
    && rm -rf /var/lib/apt/lists/* \
    && case "${TARGETARCH}" in \
         amd64) TYPST_TARGET="x86_64-unknown-linux-musl"; TYPST_SHA256="${TYPST_SHA256_AMD64}" ;; \
         arm64) TYPST_TARGET="aarch64-unknown-linux-musl"; TYPST_SHA256="${TYPST_SHA256_ARM64}" ;; \
         *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
       esac \
    && mkdir -p /tmp/typst /out/packages/preview/mitex/${MITEX_VERSION} \
    && curl -fsSL "https://github.com/typst/typst/releases/download/${TYPST_VERSION}/typst-${TYPST_TARGET}.tar.xz" -o /tmp/typst.tar.xz \
    && echo "${TYPST_SHA256}  /tmp/typst.tar.xz" | sha256sum -c - \
    && tar -xJf /tmp/typst.tar.xz -C /tmp/typst --strip-components=1 \
    && install -m 0755 /tmp/typst/typst /out/typst \
    && curl -fsSL "https://packages.typst.org/preview/mitex-${MITEX_VERSION}.tar.gz" -o /tmp/mitex.tar.gz \
    && echo "${MITEX_SHA256}  /tmp/mitex.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/mitex.tar.gz -C /out/packages/preview/mitex/${MITEX_VERSION} \
    && rm -rf /tmp/typst /tmp/typst.tar.xz /tmp/mitex.tar.gz

# ------------------------------------------------------------------- worker
# Pinned debian:bookworm-slim digest, non-root uid 65532, offline Typst, Noto
# CJK + monospace fonts, and pre-cached mitex package (P2-T105 / ADR-061 D1).
FROM debian@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS worker

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      fonts-noto-cjk \
      fonts-jetbrains-mono \
      fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 65532 -r nonroot \
    && useradd -u 65532 -g 65532 -r -d /tmp -s /usr/sbin/nologin nonroot

COPY --from=build /out/docfabric-worker /usr/local/bin/docfabric-worker
COPY --from=worker-assets /out/typst /usr/local/bin/typst
COPY --from=worker-assets /out/packages /usr/local/share/typst/packages

ENV DOCFABRIC_TYPST_BIN=/usr/local/bin/typst \
    DOCFABRIC_TYPST_FONT_DIR=/usr/share/fonts \
    DOCFABRIC_TYPST_PACKAGE_CACHE=/usr/local/share/typst/packages \
    TYPST_PACKAGE_CACHE_PATH=/usr/local/share/typst/packages \
    HOME=/tmp

USER 65532:65532

# The worker has no HTTP port by design; the compose healthcheck runs
# `docfabric-worker healthcheck`, which validates the database dependency.
ENTRYPOINT ["/usr/local/bin/docfabric-worker"]
