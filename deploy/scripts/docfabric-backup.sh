#!/usr/bin/env bash
set -euo pipefail

# DocFabric consistent backup, verification, and disaster-recovery orchestration
# for PostgreSQL + RustFS/S3 + Meilisearch (P8-T039 / ADR-080).
#
# Pure Bash + standard POSIX utilities only (zero Node/Go/awscli on host).
# Supports:
#   - compose mode: orchestrates against deploy/compose.prod.yaml containers
#   - direct  mode: orchestrates against external managed PG/S3/Meili via env

SCRIPT_NAME="$(basename "${BASH_SOURCE[0]}")"
MODE="${DOCFABRIC_BACKUP_MODE:-compose}"
COMPOSE_FILE="${DOCFABRIC_COMPOSE_FILE:-}"
PROJECT_DIR="${DOCFABRIC_PROJECT_DIR:-}"
ENV_FILE="${DOCFABRIC_ENV_FILE:-}"
COMPOSE_PROJECT="${DOCFABRIC_COMPOSE_PROJECT:-}"
WORKER_BIN="${DOCFABRIC_WORKER_BIN:-docfabric-worker}"

POSTGRES_SERVICE="${DOCFABRIC_POSTGRES_SERVICE:-postgres}"
MIGRATE_SERVICE="${DOCFABRIC_MIGRATE_SERVICE:-migrate}"
WORKER_SERVICE="${DOCFABRIC_WORKER_SERVICE:-worker}"
SERVER_SERVICE="${DOCFABRIC_SERVER_SERVICE:-server}"
RENDERER_SERVICE="${DOCFABRIC_RENDERER_SERVICE:-renderer}"
MEILI_SERVICE="${DOCFABRIC_MEILISEARCH_SERVICE:-meilisearch}"

TARGET_DIR=""
ONLINE_DB="false"
CONFIRM_DESTRUCTIVE="false"
REBUILD_CHUNKS="false"
CONCURRENCY="4"

usage() {
  cat <<'EOF'
DocFabric Consistent Backup, Verify & Restore Orchestrator

Usage:
  docfabric-backup.sh backup  --out <dir> [options]
  docfabric-backup.sh verify  --dir <dir> [--online-db] [options]
  docfabric-backup.sh restore --dir <dir> --confirm-destructive [options]

Commands:
  backup    Dump PostgreSQL (-Fc), stream-backup RustFS/S3 objects via
            docfabric-worker object-backup, record Meilisearch metadata (never
            used as truth), and write zero-secret backup-manifest.json.
  verify    Verify backup-manifest.json overallChecksum, file SHA-256s, and
            objects-manifest.json integrity; with --online-db also verify
            schema_migrations and 100% coverage of all 5 PG object tables.
  restore   Destructively restore objects first (ADR-074), pg_restore PG,
            verify references via backup-verify, and rebuild Meilisearch dual
            indexes via rebuild-search --all. Requires --confirm-destructive
            (exits 2 if omitted).

Common Options:
  --mode <compose|direct>    Execution mode (default: compose)
  --compose-file <path>      Compose file path (compose mode)
  --project-dir <path>       Compose project directory (compose mode)
  --env-file <path>          Optional .env file path
  --compose-project <name>   Optional compose project name (-p)
  --worker-bin <path>        docfabric-worker binary path (direct mode)
  --concurrency <N>          Object backup/restore concurrency 1..32 (default: 4)
  --online-db                With verify: also verify against live PostgreSQL
  --chunks                   With restore: also rebuild AI chunk indexes
  --confirm-destructive      Required acknowledgement for restore (else exit 2)
  -h, --help                 Show this help
EOF
}

log() {
  printf '[docfabric-backup] %s\n' "$*"
}

warn() {
  printf '[docfabric-backup] WARN: %s\n' "$*" >&2
}

fail() {
  printf '[docfabric-backup] ERROR: %s\n' "$*" >&2
  exit 1
}

fail_usage() {
  printf '[docfabric-backup] ERROR: %s\n' "$*" >&2
  exit 2
}

if [[ $# -eq 0 ]]; then
  usage
  exit 2
fi

COMMAND="$1"
shift

case "$COMMAND" in
  -h|--help|help)
    usage
    exit 0
    ;;
  backup|verify|restore)
    ;;
  *)
    fail_usage "unknown command '$COMMAND' (expected backup, verify, restore)"
    ;;
esac

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out|--dir)
      [[ $# -ge 2 ]] || fail_usage "missing value for $1"
      TARGET_DIR="$2"
      shift 2
      ;;
    --mode)
      [[ $# -ge 2 ]] || fail_usage "missing value for --mode"
      MODE="$2"
      shift 2
      ;;
    --compose-file)
      [[ $# -ge 2 ]] || fail_usage "missing value for --compose-file"
      COMPOSE_FILE="$2"
      shift 2
      ;;
    --project-dir)
      [[ $# -ge 2 ]] || fail_usage "missing value for --project-dir"
      PROJECT_DIR="$2"
      shift 2
      ;;
    --env-file)
      [[ $# -ge 2 ]] || fail_usage "missing value for --env-file"
      ENV_FILE="$2"
      shift 2
      ;;
    --compose-project)
      [[ $# -ge 2 ]] || fail_usage "missing value for --compose-project"
      COMPOSE_PROJECT="$2"
      shift 2
      ;;
    --worker-bin)
      [[ $# -ge 2 ]] || fail_usage "missing value for --worker-bin"
      WORKER_BIN="$2"
      shift 2
      ;;
    --concurrency)
      [[ $# -ge 2 ]] || fail_usage "missing value for --concurrency"
      CONCURRENCY="$2"
      shift 2
      ;;
    --online-db)
      ONLINE_DB="true"
      shift
      ;;
    --chunks)
      REBUILD_CHUNKS="true"
      shift
      ;;
    --confirm-destructive)
      CONFIRM_DESTRUCTIVE="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail_usage "unknown option: $1"
      ;;
  esac
done

if [[ "$COMMAND" == "restore" && "$CONFIRM_DESTRUCTIVE" != "true" ]]; then
  fail_usage "restore is destructive and requires --confirm-destructive (refusing with exit code 2)"
fi

case "$MODE" in
  compose|direct) ;;
  *) fail_usage "invalid --mode '$MODE' (expected compose or direct)" ;;
esac

if [[ -z "$TARGET_DIR" ]]; then
  if [[ "$COMMAND" == "backup" ]]; then
    fail_usage "backup requires --out <dir>"
  else
    fail_usage "$COMMAND requires --dir <dir>"
  fi
fi

if ! [[ "$CONCURRENCY" =~ ^[0-9]+$ ]] || [[ "$CONCURRENCY" -lt 1 || "$CONCURRENCY" -gt 32 ]]; then
  fail_usage "--concurrency '$CONCURRENCY' must be an integer in 1..32"
fi

sha256_file() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file" | awk '{print $NF}'
  else
    fail "missing sha256sum, shasum, or openssl for SHA-256 verification"
  fi
}

sha256_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 | awk '{print $NF}'
  else
    fail "missing sha256sum, shasum, or openssl for SHA-256 verification"
  fi
}

file_size_bytes() {
  wc -c < "$1" | tr -d '[:space:]'
}

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\t'/\\t}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\n'/\\n}"
  printf '%s' "$s"
}

abs_path() {
  local p="$1"
  if [[ -d "$p" ]]; then
    (cd "$p" && pwd -P)
    return 0
  fi
  local dir base
  dir="$(dirname "$p")"
  base="$(basename "$p")"
  mkdir -p "$dir"
  printf '%s/%s\n' "$(cd "$dir" && pwd -P)" "$base"
}

read_env_file_value() {
  local key="$1"
  if [[ -z "$ENV_FILE" || ! -f "$ENV_FILE" ]]; then
    return 1
  fi
  local line val
  line="$(awk -v k="$key" '
    /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
    {
      sub(/^[[:space:]]*export[[:space:]]+/, "", $0)
      idx = index($0, "=")
      if (idx > 0) {
        lhs = substr($0, 1, idx - 1)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", lhs)
        if (lhs == k) {
          val = substr($0, idx + 1)
        }
      }
    }
    END { if (val != "") print val }
  ' "$ENV_FILE")"
  if [[ -z "$line" ]]; then
    return 1
  fi
  # Strip matching single/double outer quotes if present.
  if [[ "${line:0:1}" == '"' && "${line: -1}" == '"' && ${#line} -ge 2 ]]; then
    line="${line:1:${#line}-2}"
  elif [[ "${line:0:1}" == "'" && "${line: -1}" == "'" && ${#line} -ge 2 ]]; then
    line="${line:1:${#line}-2}"
  fi
  printf '%s' "$line"
}

resolve_setting() {
  local key="$1"
  local fallback="${2:-}"
  local current="${!key:-}"
  if [[ -n "$current" ]]; then
    printf '%s' "$current"
    return 0
  fi
  local from_file=""
  if from_file="$(read_env_file_value "$key" 2>/dev/null)"; then
    printf '%s' "$from_file"
    return 0
  fi
  printf '%s' "$fallback"
}

init_compose_context() {
  command -v docker >/dev/null 2>&1 || fail "docker is required in compose mode"
  docker compose version >/dev/null 2>&1 || fail "docker compose v2 is required in compose mode"

  if [[ -z "$COMPOSE_FILE" ]]; then
    if [[ -n "$PROJECT_DIR" && -f "$PROJECT_DIR/compose.yaml" ]]; then
      COMPOSE_FILE="$PROJECT_DIR/compose.yaml"
    elif [[ -n "$PROJECT_DIR" && -f "$PROJECT_DIR/compose.prod.yaml" ]]; then
      COMPOSE_FILE="$PROJECT_DIR/compose.prod.yaml"
    elif [[ -f "./compose.yaml" ]]; then
      COMPOSE_FILE="./compose.yaml"
    elif [[ -f "./compose.prod.yaml" ]]; then
      COMPOSE_FILE="./compose.prod.yaml"
    elif [[ -f "./deploy/compose.prod.yaml" ]]; then
      COMPOSE_FILE="./deploy/compose.prod.yaml"
    else
      fail "could not locate compose file; pass --compose-file <path>"
    fi
  fi
  [[ -f "$COMPOSE_FILE" ]] || fail "compose file not found: $COMPOSE_FILE"

  if [[ -z "$PROJECT_DIR" ]]; then
    PROJECT_DIR="$(cd "$(dirname "$COMPOSE_FILE")" && pwd -P)"
  else
    PROJECT_DIR="$(cd "$PROJECT_DIR" && pwd -P)"
  fi

  if [[ -z "$ENV_FILE" && -f "$PROJECT_DIR/.env" ]]; then
    ENV_FILE="$PROJECT_DIR/.env"
  fi
}

dc() {
  local args=(--project-directory "$PROJECT_DIR" -f "$COMPOSE_FILE")
  if [[ -n "$COMPOSE_PROJECT" ]]; then
    args+=(-p "$COMPOSE_PROJECT")
  fi
  if [[ -n "$ENV_FILE" && -f "$ENV_FILE" ]]; then
    args+=(--env-file "$ENV_FILE")
  fi
  docker compose "${args[@]}" "$@"
}

init_direct_context() {
  if [[ -n "$ENV_FILE" ]]; then
    [[ -f "$ENV_FILE" ]] || fail "env file not found: $ENV_FILE"
    set -a
    # shellcheck disable=SC1090
    source "$ENV_FILE"
    set +a
  fi
}

require_direct_worker() {
  command -v "$WORKER_BIN" >/dev/null 2>&1 || fail "worker binary '$WORKER_BIN' not found in PATH (pass --worker-bin)"
}

require_direct_pg_tools() {
  command -v pg_dump >/dev/null 2>&1 || fail "pg_dump not found in PATH"
  command -v pg_restore >/dev/null 2>&1 || fail "pg_restore not found in PATH"
  command -v psql >/dev/null 2>&1 || fail "psql not found in PATH"
}

compute_overall_checksum() {
  local dump_size="$1"
  local dump_sha="$2"
  local obj_size="$3"
  local obj_sha="$4"
  {
    printf 'objects-manifest.json:%s:%s\n' "$obj_size" "$obj_sha"
    printf 'postgres.dump:%s:%s\n' "$dump_size" "$dump_sha"
  } | LC_ALL=C sort | sha256_stdin
}

query_pg_scalar() {
  local sql="$1"
  if [[ "$MODE" == "compose" ]]; then
    local pg_pass pg_db
    pg_pass="$(resolve_setting POSTGRES_SUPERUSER_PASSWORD)"
    pg_db="$(resolve_setting POSTGRES_DB docfabric)"
    dc exec -T -e PGPASSWORD="$pg_pass" "$POSTGRES_SERVICE" \
      psql -U postgres -d "$pg_db" -At -v ON_ERROR_STOP=1 -c "$sql"
  else
    psql -At -v ON_ERROR_STOP=1 -c "$sql"
  fi
}

extract_meili_version() {
  local raw=""
  if [[ "$MODE" == "compose" ]]; then
    local meili_key
    meili_key="$(resolve_setting MEILISEARCH_MASTER_KEY)"
    if [[ -n "$meili_key" ]]; then
      raw="$(printf 'header = "Authorization: Bearer %s"\n' "$meili_key" | dc exec -T "$MEILI_SERVICE" curl -fsS -K - http://127.0.0.1:7700/version 2>/dev/null || true)"
    else
      raw="$(dc exec -T "$MEILI_SERVICE" curl -fsS http://127.0.0.1:7700/version 2>/dev/null || true)"
    fi
  else
    local meili_url meili_key
    meili_url="$(resolve_setting DOCFABRIC_MEILISEARCH_URL)"
    meili_key="$(resolve_setting DOCFABRIC_MEILISEARCH_API_KEY)"
    if [[ -n "$meili_url" ]] && command -v curl >/dev/null 2>&1; then
      if [[ -n "$meili_key" ]]; then
        raw="$(printf 'header = "Authorization: Bearer %s"\n' "$meili_key" | curl -fsS -K - "${meili_url%/}/version" 2>/dev/null || true)"
      else
        raw="$(curl -fsS "${meili_url%/}/version" 2>/dev/null || true)"
      fi
    fi
  fi
  if [[ -z "$raw" ]]; then
    printf 'unknown'
    return 0
  fi
  local ver
  ver="$(printf '%s' "$raw" | sed -n 's/.*"pkgVersion"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [[ -z "$ver" ]]; then
    printf 'unknown'
  else
    printf '%s' "$ver"
  fi
}

check_meili_health() {
  if [[ "$MODE" == "compose" ]]; then
    dc exec -T "$MEILI_SERVICE" curl -fsS http://127.0.0.1:7700/health >/dev/null || fail "Meilisearch /health check failed in compose service '$MEILI_SERVICE'"
  else
    local meili_url
    meili_url="$(resolve_setting DOCFABRIC_MEILISEARCH_URL)"
    [[ -n "$meili_url" ]] || fail "DOCFABRIC_MEILISEARCH_URL is required in direct mode"
    command -v curl >/dev/null 2>&1 || fail "curl is required in direct mode"
    curl -fsS "${meili_url%/}/health" >/dev/null || fail "Meilisearch /health check failed at $meili_url"
  fi
}

run_worker_in_mode() {
  local backup_dir="$1"
  shift
  if [[ "$MODE" == "compose" ]]; then
    local uid gid
    uid="$(id -u)"
    gid="$(id -g)"
    dc run --rm -T --no-deps --user "${uid}:${gid}" -v "${backup_dir}:/backup" "$WORKER_SERVICE" "$@"
  else
    "$WORKER_BIN" "$@"
  fi
}

check_dir_writable_and_space() {
  local dir="$1"
  mkdir -p "$dir"
  [[ -d "$dir" && -w "$dir" ]] || fail "target directory '$dir' is not writable"
  local probe="$dir/.write-probe.$$"
  : > "$probe" || fail "cannot write into target directory '$dir'"
  rm -f "$probe"

  local avail_kb
  avail_kb="$(df -Pk "$dir" | awk 'NR==2 {print $4}')"
  if [[ -n "$avail_kb" && "$avail_kb" =~ ^[0-9]+$ ]]; then
    local min_kb="${DOCFABRIC_BACKUP_MIN_FREE_KB:-65536}"
    if [[ "$avail_kb" -lt "$min_kb" ]]; then
      fail "insufficient free disk space in '$dir': ${avail_kb} KiB available, require >= ${min_kb} KiB"
    fi
  fi
}

extract_json_string_field() {
  local file="$1"
  local key="$2"
  sed -n "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$file" | head -n 1
}

extract_json_file_entry() {
  local file="$1"
  local target_path="$2"
  awk -v target="$target_path" '
    /"path"[[:space:]]*:/ {
      match($0, /"path"[[:space:]]*:[[:space:]]*"[^"]*"/)
      p = substr($0, RSTART, RLENGTH)
      sub(/.*"path"[[:space:]]*:[[:space:]]*"/, "", p)
      sub(/"$/, "", p)
      in_entry = (p == target)
      next
    }
    in_entry && /"sizeBytes"[[:space:]]*:/ {
      sz = $0
      sub(/.*"sizeBytes"[[:space:]]*:[[:space:]]*/, "", sz)
      sub(/[^0-9].*$/, "", sz)
    }
    in_entry && /"sha256"[[:space:]]*:/ {
      sh = $0
      sub(/.*"sha256"[[:space:]]*:[[:space:]]*"/, "", sh)
      sub(/".*$/, "", sh)
      print sz " " sh
      exit
    }
  ' "$file"
}

bash_verify_backup_manifest() {
  local dir="$1"
  local bm="$dir/backup-manifest.json"
  [[ -f "$bm" ]] || fail "missing backup-manifest.json in '$dir'"
  [[ -f "$dir/postgres.dump" ]] || fail "missing postgres.dump in '$dir'"
  [[ -f "$dir/objects-manifest.json" ]] || fail "missing objects-manifest.json in '$dir'"

  local want_overall
  want_overall="$(extract_json_string_field "$bm" "overallChecksum")"
  [[ -n "$want_overall" ]] || fail "backup-manifest.json missing overallChecksum"

  local pg_entry obj_entry
  pg_entry="$(extract_json_file_entry "$bm" "postgres.dump")"
  obj_entry="$(extract_json_file_entry "$bm" "objects-manifest.json")"
  [[ -n "$pg_entry" ]] || fail "backup-manifest.json missing postgres.dump entry"
  [[ -n "$obj_entry" ]] || fail "backup-manifest.json missing objects-manifest.json entry"

  local want_pg_size want_pg_sha want_obj_size want_obj_sha
  want_pg_size="${pg_entry%% *}"
  want_pg_sha="${pg_entry##* }"
  want_obj_size="${obj_entry%% *}"
  want_obj_sha="${obj_entry##* }"

  local got_pg_size got_pg_sha got_obj_size got_obj_sha got_overall
  got_pg_size="$(file_size_bytes "$dir/postgres.dump")"
  got_pg_sha="$(sha256_file "$dir/postgres.dump")"
  got_obj_size="$(file_size_bytes "$dir/objects-manifest.json")"
  got_obj_sha="$(sha256_file "$dir/objects-manifest.json")"

  [[ "$got_pg_size" == "$want_pg_size" ]] || fail "postgres.dump size mismatch: got $got_pg_size, want $want_pg_size"
  [[ "$got_pg_sha" == "$want_pg_sha" ]] || fail "postgres.dump sha256 mismatch: got $got_pg_sha, want $want_pg_sha"
  [[ "$got_obj_size" == "$want_obj_size" ]] || fail "objects-manifest.json size mismatch: got $got_obj_size, want $want_obj_size"
  [[ "$got_obj_sha" == "$want_obj_sha" ]] || fail "objects-manifest.json sha256 mismatch: got $got_obj_sha, want $want_obj_sha"

  got_overall="$(compute_overall_checksum "$want_pg_size" "$want_pg_sha" "$want_obj_size" "$want_obj_sha")"
  [[ "$got_overall" == "$want_overall" ]] || fail "backup-manifest.json overallChecksum mismatch: got $got_overall, want $want_overall"
}

cmd_backup() {
  local abs_dir
  check_dir_writable_and_space "$TARGET_DIR"
  abs_dir="$(abs_path "$TARGET_DIR")"

  if [[ "$MODE" == "compose" ]]; then
    init_compose_context
  else
    init_direct_context
    require_direct_pg_tools
    require_direct_worker
  fi

  local dump_tmp="$abs_dir/.postgres.dump.tmp.$$"
  local dump_file="$abs_dir/postgres.dump"
  rm -f "$dump_tmp"

  log "Step 1/4: Dumping PostgreSQL database (-Fc --no-owner --no-acl)..."
  local pg_db pg_version latest_ver latest_name mig_count
  if [[ "$MODE" == "compose" ]]; then
    local pg_pass
    pg_pass="$(resolve_setting POSTGRES_SUPERUSER_PASSWORD)"
    [[ -n "$pg_pass" ]] || fail "POSTGRES_SUPERUSER_PASSWORD is not set"
    pg_db="$(resolve_setting POSTGRES_DB docfabric)"
    dc exec -T -e PGPASSWORD="$pg_pass" "$POSTGRES_SERVICE" \
      pg_dump -U postgres -d "$pg_db" -Fc --no-owner --no-acl > "$dump_tmp"
  else
    pg_db="${PGDATABASE:-}"
    [[ -n "$pg_db" ]] || fail "PGDATABASE must be set in direct mode"
    pg_dump -Fc --no-owner --no-acl > "$dump_tmp"
  fi
  [[ -s "$dump_tmp" ]] || fail "pg_dump produced empty file"
  mv "$dump_tmp" "$dump_file"

  pg_version="$(query_pg_scalar "SELECT current_setting('server_version')")"
  latest_ver="$(query_pg_scalar "SELECT COALESCE(MAX(version), 0) FROM public.schema_migrations")"
  mig_count="$(query_pg_scalar "SELECT COUNT(*) FROM public.schema_migrations")"
  latest_name="$(query_pg_scalar "SELECT COALESCE((SELECT name FROM public.schema_migrations ORDER BY version DESC LIMIT 1), '')")"

  local row_counts_json=""
  local tbl cnt
  for tbl in organizations projects spaces documents document_variants assets asset_versions drawings drawing_revisions sites publications publication_builds publication_build_artifacts mermaid_render_cache document_transfer_jobs; do
    cnt="$(query_pg_scalar "SELECT COUNT(*) FROM public.${tbl}")"
    if [[ -n "$row_counts_json" ]]; then
      row_counts_json="${row_counts_json},"
    fi
    row_counts_json="${row_counts_json}"$'\n'"      \"${tbl}\": ${cnt:-0}"
  done

  log "Step 2/4: Backing up RustFS/S3 objects via docfabric-worker object-backup..."
  if [[ "$MODE" == "compose" ]]; then
    run_worker_in_mode "$abs_dir" object-backup --out /backup --concurrency "$CONCURRENCY"
  else
    run_worker_in_mode "$abs_dir" object-backup --out "$abs_dir" --concurrency "$CONCURRENCY"
  fi
  [[ -f "$abs_dir/objects-manifest.json" ]] || fail "object-backup did not produce objects-manifest.json"

  log "Step 3/4: Recording Meilisearch rebuild metadata (non-authoritative)..."
  check_meili_health
  local meili_ver
  meili_ver="$(extract_meili_version)"

  log "Step 4/4: Writing zero-secret backup-manifest.json..."
  local pg_size pg_sha obj_size obj_sha overall created_at
  pg_size="$(file_size_bytes "$dump_file")"
  pg_sha="$(sha256_file "$dump_file")"
  obj_size="$(file_size_bytes "$abs_dir/objects-manifest.json")"
  obj_sha="$(sha256_file "$abs_dir/objects-manifest.json")"
  overall="$(compute_overall_checksum "$pg_size" "$pg_sha" "$obj_size" "$obj_sha")"
  created_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  local manifest_tmp="$abs_dir/.backup-manifest.json.tmp.$$"
  cat > "$manifest_tmp" <<EOF
{
  "formatVersion": 1,
  "createdAt": "$(json_escape "$created_at")",
  "mode": "$(json_escape "$MODE")",
  "postgres": {
    "version": "$(json_escape "$pg_version")",
    "database": "$(json_escape "$pg_db")",
    "latestMigrationVersion": ${latest_ver:-0},
    "latestMigrationName": "$(json_escape "$latest_name")",
    "migrationCount": ${mig_count:-0},
    "tableRowCounts": {${row_counts_json}
    }
  },
  "meilisearch": {
    "version": "$(json_escape "$meili_ver")",
    "rebuildRequired": true,
    "indexes": [
      "docfabric_admin_v1",
      "docfabric_reader_v1",
      "docfabric_admin_chunks_v1",
      "docfabric_reader_chunks_v1"
    ]
  },
  "files": [
    {
      "path": "objects-manifest.json",
      "sizeBytes": ${obj_size},
      "sha256": "${obj_sha}"
    },
    {
      "path": "postgres.dump",
      "sizeBytes": ${pg_size},
      "sha256": "${pg_sha}"
    }
  ],
  "overallChecksum": "${overall}"
}
EOF
  chmod 644 "$manifest_tmp"
  mv "$manifest_tmp" "$abs_dir/backup-manifest.json"
  log "Backup completed cleanly at $abs_dir (overallChecksum=$overall)"
}

cmd_verify() {
  [[ -d "$TARGET_DIR" ]] || fail "backup directory not found: $TARGET_DIR"
  local abs_dir
  abs_dir="$(abs_path "$TARGET_DIR")"

  bash_verify_backup_manifest "$abs_dir"

  if [[ "$MODE" == "compose" ]]; then
    init_compose_context
    if [[ "$ONLINE_DB" == "true" ]]; then
      run_worker_in_mode "$abs_dir" backup-verify --dir /backup --online-db
    else
      run_worker_in_mode "$abs_dir" backup-verify --dir /backup --offline
    fi
  else
    init_direct_context
    if command -v "$WORKER_BIN" >/dev/null 2>&1; then
      if [[ "$ONLINE_DB" == "true" ]]; then
        "$WORKER_BIN" backup-verify --dir "$abs_dir" --online-db
      else
        "$WORKER_BIN" backup-verify --dir "$abs_dir" --offline
      fi
    elif [[ "$ONLINE_DB" == "true" ]]; then
      fail "worker binary '$WORKER_BIN' is required for --online-db verification"
    else
      warn "worker binary '$WORKER_BIN' not in PATH; verified backup-manifest.json and top-level file checksums only"
    fi
  fi
  log "Verification passed for $abs_dir (online_db=$ONLINE_DB)"
}

cmd_restore() {
  [[ -d "$TARGET_DIR" ]] || fail "backup directory not found: $TARGET_DIR"
  local abs_dir
  abs_dir="$(abs_path "$TARGET_DIR")"

  if [[ "$MODE" == "compose" ]]; then
    init_compose_context
  else
    init_direct_context
    require_direct_pg_tools
    require_direct_worker
  fi

  log "Pre-flight: Verifying backup archive integrity before any destructive action..."
  bash_verify_backup_manifest "$abs_dir"
  if [[ "$MODE" == "compose" ]]; then
    run_worker_in_mode "$abs_dir" backup-verify --dir /backup --offline
  else
    "$WORKER_BIN" backup-verify --dir "$abs_dir" --offline
  fi

  log "Checking application write-quiesce window..."
  if [[ "$MODE" == "compose" ]]; then
    local running
    running="$(dc ps --status running --services 2>/dev/null || true)"
    if printf '%s\n' "$running" | grep -Eq "^(${SERVER_SERVICE}|${WORKER_SERVICE}|${RENDERER_SERVICE})$"; then
      log "Stopping application services ($SERVER_SERVICE, $WORKER_SERVICE, $RENDERER_SERVICE) to enforce write-quiesce window..."
      dc stop "$SERVER_SERVICE" "$WORKER_SERVICE" "$RENDERER_SERVICE" || true
    fi
  else
    local pg_db active_conns
    pg_db="${PGDATABASE:-}"
    [[ -n "$pg_db" ]] || fail "PGDATABASE must be set in direct mode"
    active_conns="$(query_pg_scalar "SELECT COUNT(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND application_name LIKE 'docfabric-%'" 2>/dev/null || printf '0')"
    if [[ "${active_conns:-0}" -gt 0 ]]; then
      warn "detected $active_conns active DocFabric session(s) on '$pg_db'; stop server/worker before restore for clean write quiesce"
    fi
  fi

  log "Step 1/4: Restoring RustFS/S3 objects first (ADR-074)..."
  if [[ "$MODE" == "compose" ]]; then
    run_worker_in_mode "$abs_dir" object-restore --in /backup --concurrency "$CONCURRENCY"
  else
    run_worker_in_mode "$abs_dir" object-restore --in "$abs_dir" --concurrency "$CONCURRENCY"
  fi

  log "Step 2/4: Restoring PostgreSQL via pg_restore --clean --if-exists --no-owner --no-acl..."
  if [[ "$MODE" == "compose" ]]; then
    local pg_pass pg_db
    pg_pass="$(resolve_setting POSTGRES_SUPERUSER_PASSWORD)"
    [[ -n "$pg_pass" ]] || fail "POSTGRES_SUPERUSER_PASSWORD is not set"
    pg_db="$(resolve_setting POSTGRES_DB docfabric)"
    dc exec -T -e PGPASSWORD="$pg_pass" "$POSTGRES_SERVICE" \
      pg_restore --clean --if-exists --no-owner --no-acl -U postgres -d "$pg_db" < "$abs_dir/postgres.dump"
    log "Ensuring least-privilege app role grants after restore..."
    dc run --rm -T --no-deps "$MIGRATE_SERVICE" migrate --ensure-app-role >/dev/null
  else
    pg_restore --clean --if-exists --no-owner --no-acl -d "${PGDATABASE}" < "$abs_dir/postgres.dump"
  fi

  log "Step 3/4: Verifying schema_migrations and 100% coverage of 5 PG object tables..."
  if [[ "$MODE" == "compose" ]]; then
    run_worker_in_mode "$abs_dir" backup-verify --dir /backup --online-db
  else
    "$WORKER_BIN" backup-verify --dir "$abs_dir" --online-db
  fi

  log "Step 4/4: Rebuilding Meilisearch dual indexes from authoritative truth..."
  check_meili_health
  local rebuild_args=(rebuild-search --all)
  if [[ "$REBUILD_CHUNKS" == "true" ]]; then
    rebuild_args+=(--chunks)
  fi
  if [[ "$MODE" == "compose" ]]; then
    run_worker_in_mode "$abs_dir" "${rebuild_args[@]}"
  else
    "$WORKER_BIN" "${rebuild_args[@]}"
  fi
  check_meili_health

  log "Restore complete. Post-restore verification checklist:"
  if [[ "$MODE" == "compose" ]]; then
    log "  1. Start application units: docker compose --project-directory $PROJECT_DIR -f $COMPOSE_FILE up -d --wait"
    log "  2. Verify Core readiness:   docker compose --project-directory $PROJECT_DIR -f $COMPOSE_FILE exec -T $SERVER_SERVICE /usr/local/bin/docfabric-server healthcheck http://127.0.0.1:8080/readyz"
    log "  3. Verify Renderer health:  docker compose --project-directory $PROJECT_DIR -f $COMPOSE_FILE exec -T $RENDERER_SERVICE node -e \"fetch('http://127.0.0.1:4321/_healthz').then(r=>process.exit(r.ok?0:1))\""
  else
    log "  1. Start docfabric-server, docfabric-worker, and site-renderer."
    log "  2. Verify Core /readyz and Site Renderer /_healthz return HTTP 200."
  fi
  log "  4. Spot-check admin search, active site reader search, and asset/drawing rendering."
}

case "$COMMAND" in
  backup)  cmd_backup ;;
  verify)  cmd_verify ;;
  restore) cmd_restore ;;
esac
