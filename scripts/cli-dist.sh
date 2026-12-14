#!/usr/bin/env bash
# Builds the docfabric CLI for every supported platform into one directory.
#
#   scripts/cli-dist.sh <output-dir> [version]
#
# Output: docfabric-<os>-<arch>[.exe] per target, plus SHA256SUMS and VERSION.
#
# This is the only place the platform matrix is defined. It is shared by the
# GitHub workflows (CLI CI artifact and the Release job that attaches the
# binaries to the GitHub Release), the Gitea CLI CI template and
# deploy/docker/backend.Dockerfile (which bundles the same directory into the
# docfabric-server image so a deployment can serve the downloads itself).
#
# The backend Go module is located from the working directory: the repository
# root (backend/go.mod) or the module itself (go.mod, as in the Docker build
# stage). Override with DOCFABRIC_BACKEND_DIR.
set -euo pipefail

usage() {
  echo "usage: scripts/cli-dist.sh <output-dir> [version]" >&2
  exit 2
}

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  usage
fi

out="$1"
version="${2:-}"
if [ -z "$version" ]; then
  version="$(git describe --tags --always --dirty 2>/dev/null || echo dev)"
fi

backend_dir="${DOCFABRIC_BACKEND_DIR:-}"
if [ -z "$backend_dir" ]; then
  if [ -f "$(pwd)/backend/go.mod" ]; then
    backend_dir="$(pwd)/backend"
  elif [ -f "$(pwd)/go.mod" ]; then
    backend_dir="$(pwd)"
  else
    echo "error: cannot locate the backend Go module; run from the repository root or set DOCFABRIC_BACKEND_DIR" >&2
    exit 2
  fi
fi

targets=(
  "linux/amd64"
  "linux/arm64"
  "darwin/amd64"
  "darwin/arm64"
  "windows/amd64"
  "windows/arm64"
)

names=()
for target in "${targets[@]}"; do
  os="${target%/*}"
  arch="${target#*/}"
  name="docfabric-${os}-${arch}"
  if [ "$os" = "windows" ]; then
    name="${name}.exe"
  fi
  names+=("$name")
done

checksum() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    # macOS ships shasum instead of GNU coreutils; same "hash  name" output.
    shasum -a 256 "$1"
  fi
}

mkdir -p "$out"
out="$(cd "$out" && pwd)"

# Replace only the files this script owns; anything else in the directory is
# left untouched.
for name in "${names[@]}" SHA256SUMS VERSION; do
  rm -f "${out}/${name}"
done
: > "${out}/SHA256SUMS"

index=0
for target in "${targets[@]}"; do
  os="${target%/*}"
  arch="${target#*/}"
  name="${names[$index]}"
  index=$((index + 1))
  echo "building ${name} (${version})"
  (
    cd "$backend_dir"
    # -buildvcs=false: the GitHub checkout carries .git while the Docker build
    # context does not. Without it the same source, tag and flags produce
    # different bytes (one build embeds vcs.revision, the other cannot), so the
    # in-app SHA-256 would never match the Release SHA256SUMS.
    CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -buildvcs=false \
      -ldflags "-s -w -X main.version=${version}" -o "${out}/${name}" ./cmd/docfabric
  )
  (cd "$out" && checksum "$name" >> SHA256SUMS)
done
printf '%s\n' "$version" > "${out}/VERSION"

echo "built ${#targets[@]} targets into ${out}"
