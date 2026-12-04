#!/usr/bin/env bash
set -euo pipefail

# DocFabric sourceless one-click installer & upgrader.
#
# Requires only Docker + Compose v2 on the target host (no Git checkout, Go,
# Node.js, or pnpm needed). Generates cryptographically random secrets into
# .env on first install, runs embedded database migrations via the one-shot
# `migrate` service before starting `server` and `worker`, and optionally
# bootstraps the initial Organization administrator.

DEFAULT_REGISTRY="ghcr.io/jacktea"
DEFAULT_VERSION="latest"
DEFAULT_REF="main"
DEFAULT_DIR="./docfabric"

COMMAND="install"
if [[ $# -gt 0 && "${1:-}" != -* ]]; then
  COMMAND="$1"
  shift
fi

INSTALL_DIR="${DOCFABRIC_INSTALL_DIR:-}"
IMAGE_REGISTRY="${DOCFABRIC_IMAGE_REGISTRY:-$DEFAULT_REGISTRY}"
VERSION="${DOCFABRIC_VERSION:-$DEFAULT_VERSION}"
RAW_REF="${DOCFABRIC_REF:-$DEFAULT_REF}"
PUBLIC_URL="${DOCFABRIC_RENDERER_PUBLIC_URL:-http://localhost:4321}"
SERVER_PORT="${DOCFABRIC_SERVER_HOST_PORT:-8080}"
RENDERER_PORT="${DOCFABRIC_RENDERER_HOST_PORT:-4321}"
APPS_BIND="${DOCFABRIC_APPS_BIND:-127.0.0.1}"
NO_PULL="false"
NON_INTERACTIVE="false"
SKIP_ADMIN="false"
ADMIN_EMAIL="${DOCFABRIC_ADMIN_EMAIL:-}"
ADMIN_PASSWORD="${DOCFABRIC_ADMIN_PASSWORD:-}"
ADMIN_ORG_ID="${DOCFABRIC_ADMIN_ORG_ID:-acme}"
ADMIN_ORG_NAME="${DOCFABRIC_ADMIN_ORG_NAME:-Acme}"
ADMIN_USER_ID="${DOCFABRIC_ADMIN_USER_ID:-admin}"
ADMIN_DISPLAY_NAME="${DOCFABRIC_ADMIN_DISPLAY_NAME:-Admin}"

usage() {
  cat <<'EOF'
DocFabric Sourceless Installer & Upgrader

Usage:
  install.sh [install|upgrade|bootstrap-admin|status] [options]

Commands:
  install           Initialize compose.yaml & .env (if missing), pull images,
                    run DB migrations, start stack, and optionally create admin.
  upgrade           Pull target images, run forward DB migrations, and restart
                    services with zero source code required.
  bootstrap-admin   Create or repair the initial Organization administrator.
  status            Show compose service status.

Options:
  --dir <path>            Target deployment directory (default: ./docfabric, or . if compose.yaml exists)
  --version <tag>         Container image tag (default: latest)
  --registry <url>        Container registry prefix (default: ghcr.io/jacktea)
  --public-url <url>      Browser-visible renderer origin (default: http://localhost:4321)
  --server-port <port>    Host port for docfabric-server (default: 8080)
  --renderer-port <port>  Host port for site-renderer (default: 4321)
  --bind <ip>             Host bind address (default: 127.0.0.1)
  --admin-email <email>   Initial admin login email (triggers non-interactive bootstrap)
  --admin-password <pw>   Initial admin password (>=8 chars; generated if omitted)
  --admin-org-id <id>     Initial organization ID (default: acme)
  --admin-org-name <name> Initial organization display name (default: Acme)
  --skip-admin            Skip initial admin bootstrap prompt during install
  --no-pull               Skip `docker compose pull` (use locally available images)
  --yes, --non-interactive  Do not prompt for interactive input
  -h, --help              Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) INSTALL_DIR="${2:?missing --dir value}"; shift 2 ;;
    --version) VERSION="${2:?missing --version value}"; shift 2 ;;
    --registry) IMAGE_REGISTRY="${2:?missing --registry value}"; shift 2 ;;
    --public-url) PUBLIC_URL="${2:?missing --public-url value}"; shift 2 ;;
    --server-port) SERVER_PORT="${2:?missing --server-port value}"; shift 2 ;;
    --renderer-port) RENDERER_PORT="${2:?missing --renderer-port value}"; shift 2 ;;
    --bind) APPS_BIND="${2:?missing --bind value}"; shift 2 ;;
    --admin-email) ADMIN_EMAIL="${2:?missing --admin-email value}"; shift 2 ;;
    --admin-password) ADMIN_PASSWORD="${2:?missing --admin-password value}"; shift 2 ;;
    --admin-org-id) ADMIN_ORG_ID="${2:?missing --admin-org-id value}"; shift 2 ;;
    --admin-org-name) ADMIN_ORG_NAME="${2:?missing --admin-org-name value}"; shift 2 ;;
    --skip-admin) SKIP_ADMIN="true"; shift ;;
    --no-pull) NO_PULL="true"; shift ;;
    --yes|--non-interactive) NON_INTERACTIVE="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [[ -z "$INSTALL_DIR" ]]; then
  if [[ -f "./compose.yaml" && -f "./.env" ]]; then
    INSTALL_DIR="."
  else
    INSTALL_DIR="$DEFAULT_DIR"
  fi
fi

log() {
  printf '[docfabric] %s\n' "$*"
}

fail() {
  printf '[docfabric] ERROR: %s\n' "$*" >&2
  exit 1
}

require_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker is required. Install Docker first."
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 (`docker compose`) is required."
}

random_hex() {
  local bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
    return
  fi
  od -An -tx1 -N "$bytes" /dev/urandom | tr -d ' \n'
  printf '\n'
}

resolve_local_compose_template() {
  local script_dir=""
  if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [[ -f "$script_dir/compose.prod.yaml" ]]; then
      printf '%s\n' "$script_dir/compose.prod.yaml"
      return 0
    fi
  fi
  if [[ -f "./deploy/compose.prod.yaml" ]]; then
    printf '%s\n' "./deploy/compose.prod.yaml"
    return 0
  fi
  return 1
}

ensure_compose_file() {
  local target="$INSTALL_DIR/compose.yaml"
  local local_src=""
  if local_src="$(resolve_local_compose_template)"; then
    if [[ ! -f "$target" || "$COMMAND" == "upgrade" ]]; then
      cp "$local_src" "$target"
      log "Wrote $target from local template"
    fi
    return 0
  fi

  if [[ -f "$target" && "$COMMAND" != "upgrade" ]]; then
    return 0
  fi

  local url="${DOCFABRIC_COMPOSE_URL:-https://raw.githubusercontent.com/jacktea/DocFabric/${RAW_REF}/deploy/compose.prod.yaml}"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$target" || fail "Failed to download $url"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$target" "$url" || fail "Failed to download $url"
  else
    fail "Neither local compose.prod.yaml nor curl/wget was found to fetch $url"
  fi
  log "Downloaded $target"
}

ensure_env_file() {
  local env_file="$INSTALL_DIR/.env"
  if [[ -f "$env_file" ]]; then
    log "Keeping existing $env_file"
    return 0
  fi

  local pg_super_pw pg_app_pw rustfs_secret meili_key oidc_key renderer_secret cookie_secure
  pg_super_pw="$(random_hex 24)"
  pg_app_pw="$(random_hex 24)"
  rustfs_secret="$(random_hex 24)"
  meili_key="$(random_hex 32)"
  oidc_key="$(random_hex 32)"
  renderer_secret="$(random_hex 32)"

  cookie_secure="true"
  if [[ "$PUBLIC_URL" == http://* && "$PUBLIC_URL" != http://localhost* && "$PUBLIC_URL" != http://127.0.0.1* ]]; then
    cookie_secure="false"
  fi

  umask 077
  cat >"$env_file" <<EOF
# Generated by DocFabric install.sh (keep secret; do not commit)
COMPOSE_PROJECT_NAME=docfabric
DOCFABRIC_IMAGE_REGISTRY=${IMAGE_REGISTRY}
DOCFABRIC_VERSION=${VERSION}

DOCFABRIC_APPS_BIND=${APPS_BIND}
DOCFABRIC_SERVER_HOST_PORT=${SERVER_PORT}
DOCFABRIC_RENDERER_HOST_PORT=${RENDERER_PORT}

DOCFABRIC_RENDERER_PUBLIC_URL=${PUBLIC_URL}
DOCFABRIC_RENDERER_ROUTING_MODE=path
DOCFABRIC_RENDERER_ALLOW_LOOPBACK=false
DOCFABRIC_SESSION_COOKIE_SECURE=${cookie_secure}

POSTGRES_DB=docfabric
POSTGRES_APP_USER=docfabric_app
POSTGRES_SUPERUSER_PASSWORD=${pg_super_pw}
POSTGRES_APP_PASSWORD=${pg_app_pw}

RUSTFS_ACCESS_KEY=docfabric
RUSTFS_SECRET_KEY=${rustfs_secret}
DOCFABRIC_S3_BUCKET=docfabric

MEILISEARCH_MASTER_KEY=${meili_key}
DOCFABRIC_OIDC_SECRET_KEY=${oidc_key}
DOCFABRIC_RENDERER_SECRET=${renderer_secret}
EOF
  chmod 600 "$env_file"
  log "Generated secrets and configuration in $env_file (mode 600)"
}

update_env_version() {
  local env_file="$INSTALL_DIR/.env"
  [[ -f "$env_file" ]] || fail "$env_file not found; run install first"
  if [[ "$VERSION" != "$DEFAULT_VERSION" ]] || [[ -n "${DOCFABRIC_VERSION:-}" ]]; then
    if grep -q '^DOCFABRIC_VERSION=' "$env_file"; then
      local tmp="${env_file}.tmp"
      awk -v ver="$VERSION" 'BEGIN{OFS="="} /^DOCFABRIC_VERSION=/{print "DOCFABRIC_VERSION", ver; next} {print}' "$env_file" >"$tmp"
      mv "$tmp" "$env_file"
      chmod 600 "$env_file"
    else
      printf '\nDOCFABRIC_VERSION=%s\n' "$VERSION" >>"$env_file"
    fi
    log "Pinned DOCFABRIC_VERSION=$VERSION in $env_file"
  fi
}

dc() {
  docker compose --project-directory "$INSTALL_DIR" -f "$INSTALL_DIR/compose.yaml" "$@"
}

run_bootstrap_admin() {
  local email="$ADMIN_EMAIL"
  local pass="$ADMIN_PASSWORD"

  if [[ -z "$email" && "$NON_INTERACTIVE" != "true" && -t 0 ]]; then
    printf '\n'
    read -r -p "[docfabric] Initial admin email (leave blank to skip): " email || true
  fi
  if [[ -z "$email" ]]; then
    log "Skipped admin bootstrap. Run later with:"
    log "  docker compose --project-directory $INSTALL_DIR -f $INSTALL_DIR/compose.yaml exec server /usr/local/bin/docfabric-server bootstrap-admin --user-id $ADMIN_USER_ID --organization-id $ADMIN_ORG_ID --display-name \"$ADMIN_DISPLAY_NAME\" --organization-name \"$ADMIN_ORG_NAME\" --email admin@example.com"
    return 0
  fi

  local args=(
    exec -T server /usr/local/bin/docfabric-server bootstrap-admin
    --user-id "$ADMIN_USER_ID"
    --organization-id "$ADMIN_ORG_ID"
    --display-name "$ADMIN_DISPLAY_NAME"
    --organization-name "$ADMIN_ORG_NAME"
    --email "$email"
  )
  if [[ -n "$pass" ]]; then
    args+=(--password "$pass")
  fi
  log "Bootstrapping initial administrator ($email)..."
  dc "${args[@]}"
}

require_docker

case "$COMMAND" in
  install)
    mkdir -p "$INSTALL_DIR"
    ensure_compose_file
    ensure_env_file
    if [[ "$NO_PULL" != "true" ]]; then
      log "Pulling DocFabric images..."
      dc pull
    fi
    log "Starting infrastructure, running schema migrations, and starting services..."
    dc up -d --wait
    if [[ "$SKIP_ADMIN" != "true" ]]; then
      run_bootstrap_admin
    fi
    log "DocFabric is ready!"
    log "  Admin Console: http://localhost:${SERVER_PORT}/admin/"
    log "  Site Renderer: ${PUBLIC_URL}"
    ;;
  upgrade)
    [[ -d "$INSTALL_DIR" ]] || fail "Install directory $INSTALL_DIR does not exist"
    ensure_compose_file
    update_env_version
    if [[ "$NO_PULL" != "true" ]]; then
      log "Pulling updated images..."
      dc pull
    fi
    log "Applying forward migrations (if any) and restarting services..."
    dc up -d --wait
    log "Upgrade complete."
    dc ps
    ;;
  bootstrap-admin)
    [[ -f "$INSTALL_DIR/compose.yaml" ]] || fail "$INSTALL_DIR/compose.yaml not found"
    run_bootstrap_admin
    ;;
  status)
    dc ps
    ;;
  *)
    fail "Unknown command: $COMMAND (expected install, upgrade, bootstrap-admin, status)"
    ;;
esac
