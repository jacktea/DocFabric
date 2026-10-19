#!/bin/sh
# DocFabric local development initialization (P0-T018).
#
# Runs exactly once, on the first start of an EMPTY PostgreSQL data volume,
# as the postgres image's docker-entrypoint-initdb.d convention. Later starts
# with an existing volume skip it; the created role persists in the volume.
# Recreate it only by the explicitly destructive `docker compose down -v`
# (never run by scripts; see deploy/README.md).
#
# The script creates a least-privilege application role: login + DML on the
# public schema. Schema objects are created by the versioned migration runner
# (`pnpm db:migrate`) as the `postgres` superuser; the ALTER DEFAULT
# PRIVILEGES statements below let the application read/write those future
# tables and sequences without owning them.
set -eu

: "${POSTGRES_USER:?POSTGRES_USER must be set by the postgres image}"
: "${POSTGRES_DB:?POSTGRES_DB must be set by the postgres image}"
: "${POSTGRES_APP_USER:?POSTGRES_APP_USER is required (see deploy/.env.example)}"
: "${POSTGRES_APP_PASSWORD:?POSTGRES_APP_PASSWORD is required (see deploy/.env.example)}"

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<EOSQL
CREATE ROLE "$POSTGRES_APP_USER" LOGIN PASSWORD '$POSTGRES_APP_PASSWORD';
GRANT CONNECT ON DATABASE "$POSTGRES_DB" TO "$POSTGRES_APP_USER";
\connect "$POSTGRES_DB"
GRANT USAGE ON SCHEMA public TO "$POSTGRES_APP_USER";
ALTER DEFAULT PRIVILEGES FOR ROLE "$POSTGRES_USER" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "$POSTGRES_APP_USER";
ALTER DEFAULT PRIVILEGES FOR ROLE "$POSTGRES_USER" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO "$POSTGRES_APP_USER";
EOSQL

echo "docfabric init: application role '$POSTGRES_APP_USER' created in database '$POSTGRES_DB'"
