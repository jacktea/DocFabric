set -euo pipefail
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
IMAGE=$(python3 -c "import json;print(json.load(open('$REPO/backend/migrations/manifest.json'))['image'])")
NAME=p3t032-migration-drill-$$
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=drill "$IMAGE" >/dev/null
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
for i in $(seq 1 90); do
  if docker exec "$NAME" psql -U postgres -d drill -c 'SELECT 1' >/dev/null 2>&1; then break; fi
  sleep 1
done
psql() { docker exec -i "$NAME" psql -v ON_ERROR_STOP=1 -U postgres -d drill "$@"; }
psql -q -c "CREATE TABLE schema_migrations (version bigint PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())"
for f in $(ls "$REPO"/backend/migrations/*.sql | sort); do
  v=$(basename "$f")
  case "$v" in 0056*) continue;; esac
  echo "APPLY $v"
  psql -q < "$f"
done
psql -q <<'SQL'
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO publication_cross_site_candidates(publication_id,site_id,project_id,reader_sha256,candidate,reader,text_only_count,handles)
VALUES ('pub_drill','site_drill','project_drill',repeat('a',64),'{}'::jsonb,decode('00','hex'),0,'[]'::jsonb);
INSERT INTO cross_site_handoffs(ticket_digest,project_id,source_site_id,source_publication_id,source_mode,source_handle,target_site_id,target_entrypoint_id,target_document_id,target_request_locale,expires_at)
VALUES (repeat('b',64),'project_drill','site_drill','pub_drill','public',repeat('c',64),'site_drill','ept_drill','doc_drill','en',clock_timestamp()+interval '1 minute');
INSERT INTO cross_site_target_snapshots(handle,principal_id,project_id,scope,page_limit,permission_generation,items,page_offset,expires_at)
VALUES ('snap_drill','user_drill','project_drill','scope',10,0,'[]'::jsonb,0,clock_timestamp()+interval '10 minutes');
COMMIT;
SQL
psql -q -At -c "SELECT 'pre_candidates='||count(*) FROM publication_cross_site_candidates"
psql -q -At -c "SELECT 'pre_handoffs='||count(*) FROM cross_site_handoffs"
psql -q -At -c "SELECT 'pre_snapshots='||count(*) FROM cross_site_target_snapshots"
psql -q < "$REPO/backend/migrations/0056_retire_cross_site.sql"
psql -q -c "INSERT INTO schema_migrations(version,name,checksum) VALUES (56,'0056_retire_cross_site.sql',repeat('0',64))"
psql -q -At <<'SQL'
SELECT 'tables_left='||count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('publication_cross_site_candidates','cross_site_handoffs','cross_site_target_snapshots');
SELECT 'site_entrypoints_present='||count(*) FROM pg_tables WHERE schemaname='public' AND tablename='site_entrypoints';
SELECT 'migration_56='||count(*) FROM schema_migrations WHERE version=56;
SELECT 'total_tables='||count(*) FROM pg_tables WHERE schemaname='public';
SQL
