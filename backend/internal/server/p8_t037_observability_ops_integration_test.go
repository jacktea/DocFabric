package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
)

var p8t037DBSeq atomic.Uint64

type p8t037Harness struct {
	t     *testing.T
	pool  *pgxpool.Pool
	srv   *httptest.Server
	token map[string]string
}

type p8t037Reply struct {
	status  int
	raw     []byte
	body    map[string]any
	headers http.Header
}

func openP8T037IsolatedDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	template := strings.TrimSpace(os.Getenv("DOCFABRIC_PG_TEMPLATE_DB"))
	if template == "" {
		t.Skip("DOCFABRIC_PG_TEMPLATE_DB is required for the isolated P8-T037 DB")
	}
	ctx := context.Background()
	cfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	adminCfg := cfg.ConnConfig.Copy()
	adminCfg.Database = "postgres"
	admin, err := pgx.ConnectConfig(ctx, adminCfg)
	if err != nil {
		t.Fatal(err)
	}
	dbName := fmt.Sprintf("docfabric_p8t037_%d_%d", os.Getpid(), p8t037DBSeq.Add(1))
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{dbName}.Sanitize()+
		" TEMPLATE "+pgx.Identifier{template}.Sanitize()); err != nil {
		_ = admin.Close(ctx)
		t.Fatalf("clone template db %s: %v", template, err)
	}
	_ = admin.Close(ctx)
	poolCfg := cfg.Copy()
	poolCfg.ConnConfig.Database = dbName
	poolCfg.MaxConns = 8
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("open isolated pool: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		dropCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		dropAdmin, err := pgx.ConnectConfig(dropCtx, adminCfg)
		if err == nil {
			_, _ = dropAdmin.Exec(dropCtx, "DROP DATABASE IF EXISTS "+pgx.Identifier{dbName}.Sanitize()+" WITH (FORCE)")
			_ = dropAdmin.Close(dropCtx)
		}
	})
	return pool
}

func newP8T037Harness(t *testing.T) *p8t037Harness {
	t.Helper()
	pool := openP8T037IsolatedDB(t)
	h := &p8t037Harness{t: t, pool: pool, token: map[string]string{}}
	userNames := map[string]string{
		"p8admin": "Org Admin", "p8admin2": "Second Org Admin", "p8projadmin": "Project Admin",
		"p8editor": "Editor", "p8viewer": "Viewer", "p8member": "Member",
		"p8foreign": "Foreign Admin", "p8csv": "=SUM(1,2)", "p8limituser": "Limit Admin",
	}
	for user, name := range userNames {
		token := fmt.Sprintf("p8t037-token-%s-%s", user, strings.Repeat("x", 36))
		h.token[user] = token
		sum := sha256.Sum256([]byte(token))
		h.exec(`INSERT INTO users(id,display_name) VALUES($1,$2)`, user, name)
		h.exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at)
VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(sum[:]), user)
	}
	h.exec(`INSERT INTO organizations(id,name,metadata_version) VALUES
  ('p8org','P8 Org','p8o1'),('p8other','Other Org','p8o2'),('p8limit','Limit Org','p8o3')`)
	h.exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ('p8org','p8admin','administrator'),('p8org','p8admin2','administrator'),('p8org','p8projadmin','viewer'),
  ('p8org','p8editor','editor'),('p8org','p8viewer','viewer'),('p8org','p8member','viewer'),
  ('p8other','p8foreign','administrator'),('p8limit','p8limituser','administrator')`)
	h.exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('p8proj','p8org','P8 Project','en','pm1'),
  ('p8arch','p8org','P8 Archived','en','arch1'),
  ('p8otherproj','p8other','Other Project','en','om1')`)
	h.exec(`UPDATE projects SET lifecycle='archived' WHERE id='p8arch'`)
	h.exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES
  ('p8proj','p8admin','administrator'),('p8proj','p8projadmin','administrator'),
  ('p8proj','p8editor','editor'),('p8proj','p8viewer','viewer'),
  ('p8arch','p8projadmin','administrator'),('p8arch','p8admin','administrator'),
  ('p8otherproj','p8foreign','administrator')`)

	// Project audit ledger rows (processed_at set so the webhook fan-out trigger
	// treats them as audit-only; payload carries sentinels that must never leak).
	h.exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at) VALUES
 ('p8ev_p1','p8proj','core.change.v1','p8doc1',
  jsonb_build_object('id','p8ev_p1','eventType','core.change.v1','schemaVersion',1,'projectId','p8proj',
   'actorId','p8editor','mutationId','p8mut1','operation','draft-save','occurredAt','2026-12-20T11:00:00.000000Z',
   'change','updated','target',jsonb_build_object('kind','document','id','p8doc1'),
   'versions',jsonb_build_object('metadataVersion','d1'),
   'body','TOPSECRETBODY','url','https://hooks.example.test/leak','email','secret@example.test','secret','LEAKME'),
  clock_timestamp()-interval '1 hour', clock_timestamp()-interval '59 minutes'),
 ('p8ev_p2','p8proj','core.change.v1','p8rev1',
  jsonb_build_object('id','p8ev_p2','eventType','core.change.v1','schemaVersion',1,'projectId','p8proj',
   'actorId','p8csv','mutationId','p8mut2','operation','revision-create','occurredAt','2026-12-20T10:00:00.000000Z',
   'change','created','target',jsonb_build_object('kind','document_revision','id','p8rev1'),
   'versions',jsonb_build_object('revision',1,'metadataVersion','d2')),
  clock_timestamp()-interval '2 hours', clock_timestamp()-interval '119 minutes'),
 ('p8ev_p3','p8proj','core.change.v1','p8doc2',
  jsonb_build_object('id','p8ev_p3','eventType','core.change.v1','schemaVersion',1,'projectId','p8proj',
   'actorId','p8admin','mutationId','p8mut3','operation','draft-save','occurredAt','2026-12-20T09:00:00.000000Z',
   'change','updated','target',jsonb_build_object('kind','document','id','p8doc2'),
   'versions',jsonb_build_object('metadataVersion','d3')),
  clock_timestamp()-interval '3 hours', clock_timestamp()-interval '179 minutes'),
 ('p8ev_arch','p8arch','core.change.v1','p8doc_arch',
  jsonb_build_object('id','p8ev_arch','eventType','core.change.v1','schemaVersion',1,'projectId','p8arch',
   'actorId','p8projadmin','mutationId','p8mut4','operation','draft-save','occurredAt','2026-12-20T08:00:00.000000Z',
   'change','updated','target',jsonb_build_object('kind','document','id','p8doc_arch'),
   'versions',jsonb_build_object('metadataVersion','d4')),
  clock_timestamp()-interval '4 hours', clock_timestamp()-interval '239 minutes'),
 ('p8ev_other','p8otherproj','core.change.v1','p8doc_other',
  jsonb_build_object('id','p8ev_other','eventType','core.change.v1','schemaVersion',1,'projectId','p8otherproj',
   'actorId','p8foreign','mutationId','p8mut5','operation','draft-save','occurredAt','2026-12-20T07:00:00.000000Z',
   'change','updated','target',jsonb_build_object('kind','document','id','p8doc_other'),
   'versions',jsonb_build_object('metadataVersion','d5')),
  clock_timestamp()-interval '5 hours', clock_timestamp()-interval '299 minutes')`)
	h.exec(`INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
SELECT id, project_id, payload->>'actorId', payload->>'operation', payload->>'mutationId', occurred_at
FROM outbox_events WHERE id IN ('p8ev_p1','p8ev_p2','p8ev_p3','p8ev_arch','p8ev_other')`)

	// Organization audit ledger rows, including the formula injection actor.
	h.exec(`DO $$
DECLARE eid uuid; ts timestamptz;
BEGIN
  eid := gen_random_uuid(); ts := clock_timestamp()-interval '30 minutes';
  INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
  VALUES(eid,'p8org',jsonb_build_object('id',eid,'eventType','core.organization-profile.change.v1','schemaVersion',1,
    'organizationId','p8org','actorId','p8admin','mutationId','p8orgm1','operation','organization-profile-update',
    'occurredAt',to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'change','updated','metadataVersion','orgv1',
    'body','ORGTOPSECRET','url','https://hooks.example.test/orgleak','email','orgsecret@example.test','secret','ORGLEAK'),ts);
  INSERT INTO organization_change_audit VALUES(eid,'p8org','p8admin','organization-profile-update','p8orgm1',ts);
  eid := gen_random_uuid(); ts := clock_timestamp()-interval '210 minutes';
  INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
  VALUES(eid,'p8org',jsonb_build_object('id',eid,'eventType','core.site-runtime.change.v1','schemaVersion',1,
    'organizationId','p8org','runtimeId','srt_1','actorId','p8csv','mutationId','p8orgm2','operation','site-runtime-create',
    'occurredAt',to_char(ts AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'change','created','metadataVersion','orgv2'),ts);
  INSERT INTO organization_change_audit VALUES(eid,'p8org','p8csv','site-runtime-create','p8orgm2',ts);
END $$;`)

	// Outbox DLQ fixtures across replayability classes.
	h.exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,last_error) VALUES
 ('p8dlq_replay1','p8proj','core.change.v1','p8doc1',
  jsonb_build_object('id','p8dlq_replay1','eventType','core.change.v1','schemaVersion',1,'projectId','p8proj',
   'actorId','p8editor','mutationId','p8dlqm1','operation','draft-save','occurredAt','2026-12-20T06:00:00.000000Z',
   'change','updated','target',jsonb_build_object('kind','document','id','p8doc1'),
   'versions',jsonb_build_object('metadataVersion','d1'),'body','DLQSECRET'),
  clock_timestamp()-interval '100 minutes',5,'upstream at https://hooks.example.test/dlq failed for ops@example.test'),
 ('p8dlq_bulk1','p8proj','core.change.v1','p8doc2',
  jsonb_build_object('id','p8dlq_bulk1','eventType','core.change.v1','schemaVersion',1,'projectId','p8proj',
   'actorId','p8editor','mutationId','p8dlqm2','operation','draft-save','occurredAt','2026-12-20T05:30:00.000000Z',
   'change','updated','target',jsonb_build_object('kind','document','id','p8doc2'),
   'versions',jsonb_build_object('metadataVersion','d2')),
  clock_timestamp()-interval '95 minutes',5,'handler failed'),
 ('p8dlq_bulk2','p8proj','core.change.v1','p8doc2',
  jsonb_build_object('id','p8dlq_bulk2','eventType','core.change.v1','schemaVersion',1,'projectId','p8proj',
   'actorId','p8editor','mutationId','p8dlqm2b','operation','draft-save','occurredAt','2026-12-20T05:20:00.000000Z',
   'change','updated','target',jsonb_build_object('kind','document','id','p8doc2'),
   'versions',jsonb_build_object('metadataVersion','d2')),
  clock_timestamp()-interval '90 minutes',5,'handler failed'),
 ('p8dlq_build','p8proj','core.change.v1','p8pb1',
  jsonb_build_object('id','p8dlq_build','eventType','core.change.v1','schemaVersion',1,'projectId','p8proj',
   'actorId','p8admin','mutationId','p8dlqm3','operation','publication-build-create','occurredAt','2026-12-20T05:00:00.000000Z',
   'change','created','target',jsonb_build_object('kind','publication_build','id','p8pb1'),
   'versions',jsonb_build_object('metadataVersion','b1')),
  clock_timestamp()-interval '85 minutes',5,'build failed'),
 ('p8dlq_ai','p8proj','ai.job.v1','p8ai1',
  jsonb_build_object('jobId','p8ai1'),clock_timestamp()-interval '80 minutes',5,'ai job failed'),
 ('p8dlq_transfer','p8proj','transfer.job.v1','p8tr1',
  jsonb_build_object('jobId','p8tr1'),clock_timestamp()-interval '75 minutes',5,'transfer job failed'),
 ('p8dlq_unknown','p8proj','custom.unknown.v1','p8u1',
  '{}'::jsonb,clock_timestamp()-interval '70 minutes',5,'unknown event'),
 ('p8dlq_non_dead','p8proj','outbox.probe','p8nd1',
  '{}'::jsonb,clock_timestamp()-interval '65 minutes',2,'still retrying'),
 ('p8dlq_arch','p8arch','outbox.probe','p8arch1',
  '{}'::jsonb,clock_timestamp()-interval '60 minutes',5,'archived project dead letter')`)
	h.exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at,attempts)
VALUES('p8dlq_processed','p8proj','outbox.probe','p8pr1','{}'::jsonb,clock_timestamp()-interval '50 minutes',clock_timestamp()-interval '49 minutes',5)`)
	h.exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,discarded_at,discarded_by_user_id,discard_reason)
VALUES('p8dlq_discarded','p8proj','outbox.probe','p8disc1','{}'::jsonb,clock_timestamp()-interval '45 minutes',5,
 clock_timestamp()-interval '40 minutes','p8admin','already discarded')`)

	// Webhook subscriptions and deliveries.
	h.exec(`INSERT INTO webhook_subscriptions
(id,organization_id,project_id,name,channel,target_url,event_filters,enabled,metadata_version,created_by_user_id)
VALUES
 ('p8whs_org','p8org',NULL,'Org hook','webhook','https://hooks.example.test/org','{"business":[],"raw":false}'::jsonb,true,'wsorg1','p8admin'),
 ('p8whs_proj','p8org','p8proj','Project hook','webhook','https://hooks.example.test/proj','{"business":[],"raw":false}'::jsonb,true,'wsproj1','p8admin'),
 ('p8whs_off','p8org','p8proj','Disabled hook','webhook','https://hooks.example.test/off','{"business":[],"raw":false}'::jsonb,false,'wsoff1','p8admin'),
 ('p8whs_arch','p8org','p8arch','Archived hook','webhook','https://hooks.example.test/arch','{"business":[],"raw":false}'::jsonb,true,'wsarch1','p8admin')`)
	h.exec(`INSERT INTO webhook_deliveries
(id,subscription_id,organization_id,project_id,event_type,event_kind,payload,state,attempts,max_attempts,
 available_at,last_attempt_at,completed_at,response_status,error_code,error_message,duration_ms,is_test,created_at)
VALUES
 ('p8whd_org_dead','p8whs_org','p8org',NULL,'core.change.v1',NULL,'{}'::jsonb,'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '30 minutes'),
 ('p8whd_org_dead2','p8whs_org','p8org',NULL,'core.change.v1',NULL,'{}'::jsonb,'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '29 minutes'),
 ('p8whd_org_test','p8whs_org','p8org',NULL,'core.change.v1',NULL,'{}'::jsonb,'dead',1,1,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','test failure',100,true,clock_timestamp()-interval '28 minutes'),
 ('p8whd_org_pending','p8whs_org','p8org',NULL,'core.change.v1',NULL,'{}'::jsonb,'pending',0,8,clock_timestamp(),NULL,NULL,NULL,NULL,NULL,NULL,false,clock_timestamp()-interval '27 minutes'),
 ('p8whd_off_dead','p8whs_off','p8org','p8proj','core.change.v1',NULL,'{}'::jsonb,'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '26 minutes'),
 ('p8whd_proj_dead','p8whs_proj','p8org','p8proj','core.change.v1',NULL,'{}'::jsonb,'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '25 minutes'),
 ('p8whd_proj_test','p8whs_proj','p8org','p8proj','core.change.v1',NULL,'{}'::jsonb,'dead',1,1,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','test failure',100,true,clock_timestamp()-interval '24 minutes'),
 ('p8whd_proj_bulk1','p8whs_proj','p8org','p8proj','core.change.v1',NULL,'{}'::jsonb,'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '23 minutes'),
 ('p8whd_arch_dead','p8whs_arch','p8org','p8arch','core.change.v1',NULL,'{}'::jsonb,'dead',8,8,clock_timestamp(),clock_timestamp(),clock_timestamp(),500,'CHANNEL_UNAVAILABLE','prior failure',100,false,clock_timestamp()-interval '22 minutes')`)

	h.srv = httptest.NewServer(NewRouter(pool, core.New(pool).WithWebhook(core.WebhookConfig{AllowLoopback: true})))
	t.Cleanup(h.srv.Close)
	return h
}

func (h *p8t037Harness) exec(sql string, args ...any) {
	h.t.Helper()
	if _, err := h.pool.Exec(context.Background(), sql, args...); err != nil {
		h.t.Fatalf("exec %s: %v", sql, err)
	}
}

func (h *p8t037Harness) scalar(sql string, args ...any) string {
	h.t.Helper()
	var value string
	if err := h.pool.QueryRow(context.Background(), sql, args...).Scan(&value); err != nil {
		h.t.Fatalf("scalar %s: %v", sql, err)
	}
	return value
}

func (h *p8t037Harness) request(operation, method, path, user string, body any, headers map[string]string) p8t037Reply {
	h.t.Helper()
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	req, err := http.NewRequest(method, h.srv.URL+"/api/v1"+path, bytes.NewReader(raw))
	if err != nil {
		h.t.Fatal(err)
	}
	if h.token[user] != "" {
		req.Header.Set("Authorization", "Bearer "+h.token[user])
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		h.t.Fatal(err)
	}
	reply := p8t037Reply{status: res.StatusCode, raw: data, headers: res.Header}
	ct := res.Header.Get("Content-Type")
	if strings.Contains(ct, "json") && len(data) > 0 {
		if err := json.Unmarshal(data, &reply.body); err != nil {
			h.t.Fatalf("decode %s %s (%d): %v: %s", method, path, res.StatusCode, err, data)
		}
	}
	if operation != "" && res.StatusCode < 500 {
		captured := map[string]string{"cache-control": res.Header.Get("Cache-Control")}
		for _, key := range []string{"Content-Type", "X-Content-Type-Options", "Content-Disposition", "WWW-Authenticate"} {
			value := res.Header.Get(key)
			if value == "" {
				continue
			}
			captured[strings.ToLower(key)] = value
		}
		capture, _ := json.Marshal(map[string]any{
			"operationId": operation, "status": res.StatusCode,
			"input": map[string]any{"headers": captured, "body": reply.body},
		})
		h.t.Logf("LIVE_CONTRACT %s", capture)
	}
	return reply
}

func (h *p8t037Harness) want(reply p8t037Reply, status int, code string) {
	h.t.Helper()
	if reply.status != status || (code != "" && reply.body["code"] != code) {
		h.t.Fatalf("want %d/%s, got %d: %s", status, code, reply.status, reply.raw)
	}
	if reply.status >= 400 && reply.headers.Get("X-Content-Type-Options") != "nosniff" {
		h.t.Fatalf("problem response missing nosniff: %s", reply.raw)
	}
}

func TestP8T037ObservabilityOpsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	h := newP8T037Harness(t)
	admin, projAdmin, editor, viewer, member, foreign := "p8admin", "p8projadmin", "p8editor", "p8viewer", "p8member", "p8foreign"
	adminKey := "p8t037-idem-org-replay-001"
	orgBase := "/organizations/p8org"
	projectBase := "/projects/p8proj"

	t.Run("audit_permissions_and_archived_read_only", func(t *testing.T) {
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs", "", nil, nil), 401, "UNAUTHENTICATED")
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq", "", nil, nil), 401, "UNAUTHENTICATED")
		h.want(h.request("", http.MethodGet, projectBase+"/audit-logs", "", nil, nil), 401, "UNAUTHENTICATED")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs", viewer, nil, nil), 403, "FORBIDDEN")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs/export?format=json", editor, nil, nil), 403, "FORBIDDEN")
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq", projAdmin, nil, nil), 403, "FORBIDDEN")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs", foreign, nil, nil), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq", foreign, nil, nil), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodGet, projectBase+"/audit-logs", editor, nil, nil), 403, "FORBIDDEN")
		h.want(h.request("", http.MethodGet, projectBase+"/audit-logs", member, nil, nil), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodGet, projectBase+"/audit-logs", foreign, nil, nil), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_replay1/replay", viewer, nil,
			map[string]string{"Idempotency-Key": adminKey}), 403, "FORBIDDEN")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_replay1/replay", foreign, nil,
			map[string]string{"Idempotency-Key": adminKey}), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodPost, projectBase+"/webhook-deliveries/p8whd_proj_dead/replay", editor, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-proj-editor-01"}), 403, "FORBIDDEN")
		// Archived Project audit stays readable and exportable.
		h.want(h.request("", http.MethodGet, "/projects/p8arch/audit-logs", projAdmin, nil, nil), 200, "")
		h.want(h.request("", http.MethodGet, "/projects/p8arch/audit-logs/export?format=json", projAdmin, nil, nil), 200, "")
		h.want(h.request("", http.MethodGet, "/projects/p8arch/audit-logs?unexpected=1", admin, nil, nil), 400, "MALFORMED_REQUEST")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs?unexpected=1", admin, nil, nil), 400, "MALFORMED_REQUEST")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs?limit=0", admin, nil, nil), 400, "MALFORMED_REQUEST")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs?actorId=", admin, nil, nil), 400, "MALFORMED_REQUEST")
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq?state=unknown", admin, nil, nil), 400, "MALFORMED_REQUEST")
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq?projectId=", admin, nil, nil), 400, "MALFORMED_REQUEST")
	})

	t.Run("audit_list_filters_cursor_and_exports", func(t *testing.T) {
		all := h.request("listOrganizationAuditLogs", http.MethodGet, orgBase+"/audit-logs?limit=2", admin, nil, nil)
		h.want(all, 200, "")
		items := all.body["items"].([]any)
		if len(items) != 2 || all.body["nextCursor"] == nil || all.body["total"].(float64) != 7 {
			t.Fatalf("merged audit first page: %s", all.raw)
		}
		firstItem := items[0].(map[string]any)
		if firstItem["scope"] != "project" || firstItem["operation"] != "audit-log-export" ||
			firstItem["projectId"] != "p8arch" || firstItem["targetKind"] != "project" || firstItem["targetId"] != "p8arch" {
			t.Fatalf("newest project ops audit entry wrong: %v", firstItem)
		}
		for _, sentinel := range []string{"TOPSECRETBODY", "DLQSECRET", "hooks.example.test", "secret@example.test", "LEAKME", "ORGLEAK"} {
			if strings.Contains(string(all.raw), sentinel) {
				t.Fatalf("audit list leaked %q: %s", sentinel, all.raw)
			}
		}
		cursor := all.body["nextCursor"].(string)
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs?limit=1&cursor="+cursor, admin, nil, nil), 400, "INVALID_CURSOR")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs?limit=2&cursor="+cursor, "p8admin2", nil, nil), 400, "INVALID_CURSOR")
		second := h.request("", http.MethodGet, orgBase+"/audit-logs?limit=2&cursor="+cursor, admin, nil, nil)
		h.want(second, 200, "")
		secondItems := second.body["items"].([]any)
		if len(secondItems) != 2 || secondItems[0].(map[string]any)["id"] == firstItem["id"] {
			t.Fatalf("second page did not advance: %s", second.raw)
		}
		orgOnly := h.request("", http.MethodGet, orgBase+"/audit-logs?scope=organization", admin, nil, nil)
		h.want(orgOnly, 200, "")
		if len(orgOnly.body["items"].([]any)) != 2 {
			t.Fatalf("scope=organization returned project rows: %s", orgOnly.raw)
		}
		projectOnly := h.request("", http.MethodGet, orgBase+"/audit-logs?scope=project&projectId=p8proj", admin, nil, nil)
		h.want(projectOnly, 200, "")
		if len(projectOnly.body["items"].([]any)) != 3 {
			t.Fatalf("scope=project projectId filter: %s", projectOnly.raw)
		}
		filtered := h.request("", http.MethodGet,
			orgBase+"/audit-logs?actorId=p8csv&operation=revision-create&targetKind=document_revision&targetId=p8rev1&mutationId=p8mut2", admin, nil, nil)
		h.want(filtered, 200, "")
		if len(filtered.body["items"].([]any)) != 1 {
			t.Fatalf("combined audit filters: %s", filtered.raw)
		}
		fromTo := h.request("", http.MethodGet,
			orgBase+"/audit-logs?from=2026-12-20T00:00:00Z&to=2026-12-21T00:00:00Z", admin, nil, nil)
		h.want(fromTo, 200, "")
		h.want(h.request("", http.MethodGet, orgBase+"/audit-logs?from=not-a-date", admin, nil, nil), 400, "MALFORMED_REQUEST")

		projectList := h.request("listProjectAuditLogs", http.MethodGet, projectBase+"/audit-logs", projAdmin, nil, nil)
		h.want(projectList, 200, "")
		projectItems := projectList.body["items"].([]any)
		if len(projectItems) != 3 {
			t.Fatalf("project audit rows: %s", projectList.raw)
		}
		for _, raw := range projectItems {
			item := raw.(map[string]any)
			if item["scope"] != "project" || item["projectId"] != "p8proj" || item["organizationId"] != "p8org" {
				t.Fatalf("project audit scope wrong: %v", item)
			}
		}
		csvReply := h.request("", http.MethodGet,
			orgBase+"/audit-logs/export?format=csv&scope=project&projectId=p8proj", admin, nil, nil)
		h.want(csvReply, 200, "")
		if !strings.HasPrefix(csvReply.headers.Get("Content-Type"), "text/csv") ||
			!strings.HasPrefix(csvReply.headers.Get("Content-Disposition"), `attachment; filename="docfabric-audit-organization-`) ||
			!strings.HasSuffix(csvReply.headers.Get("Content-Disposition"), `.csv"`) ||
			csvReply.headers.Get("Cache-Control") != "no-store" ||
			csvReply.headers.Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("CSV export headers wrong: %v", csvReply.headers)
		}
		parsedCSV, err := csv.NewReader(bytes.NewReader(csvReply.raw)).ReadAll()
		if err != nil || len(parsedCSV) != 4 {
			t.Fatalf("CSV export rows: %v %s", err, csvReply.raw)
		}
		foundEscaped := false
		for _, row := range parsedCSV[1:] {
			if row[5] == "'=SUM(1,2)" {
				foundEscaped = true
			}
		}
		if !foundEscaped {
			t.Fatalf("CSV export did not formula-escape actor display name: %s", csvReply.raw)
		}
		for _, sentinel := range []string{"TOPSECRETBODY", "hooks.example.test", "secret@example.test", "LEAKME"} {
			if strings.Contains(string(csvReply.raw), sentinel) {
				t.Fatalf("CSV export leaked %q: %s", sentinel, csvReply.raw)
			}
		}

		orgJSON := h.request("exportOrganizationAuditLogs", http.MethodGet,
			orgBase+"/audit-logs/export?format=json&scope=all", admin, nil, nil)
		h.want(orgJSON, 200, "")
		if !strings.HasPrefix(orgJSON.headers.Get("Content-Disposition"), `attachment; filename="docfabric-audit-organization-`) ||
			!strings.HasSuffix(orgJSON.headers.Get("Content-Disposition"), `.json"`) ||
			orgJSON.headers.Get("Content-Type") != "application/json; charset=utf-8" {
			t.Fatalf("organization JSON export headers: %v", orgJSON.headers)
		}
		orgExportAudits := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='audit-log-export'`)
		if orgExportAudits != "2" {
			t.Fatalf("organization export audit rows = %s, want 2 (CSV + JSON)", orgExportAudits)
		}
		projectJSON := h.request("exportProjectAuditLogs", http.MethodGet,
			projectBase+"/audit-logs/export?format=json", projAdmin, nil, nil)
		h.want(projectJSON, 200, "")
		if !strings.HasPrefix(projectJSON.headers.Get("Content-Disposition"), `attachment; filename="docfabric-audit-project-`) ||
			len(projectJSON.body["items"].([]any)) != 3 {
			t.Fatalf("project JSON export: %s", projectJSON.raw)
		}
		projectAuditExport := h.scalar(`SELECT count(*)::text FROM core_change_audit
WHERE project_id='p8proj' AND operation='audit-log-export'`)
		if projectAuditExport != "1" {
			t.Fatalf("project export audit rows = %s, want 1", projectAuditExport)
		}
		if got := h.scalar(`SELECT (e.processed_at IS NOT NULL)::text FROM outbox_events e
JOIN core_change_audit a ON a.event_id=e.id WHERE a.project_id='p8proj' AND a.operation='audit-log-export'`); got != "true" {
			t.Fatalf("project export audit envelope is not pre-processed: %s", got)
		}
		projectCSV := h.request("", http.MethodGet, projectBase+"/audit-logs/export?format=csv", projAdmin, nil, nil)
		h.want(projectCSV, 200, "")
		h.want(h.request("", http.MethodGet, projectBase+"/audit-logs/export", projAdmin, nil, nil), 400, "MALFORMED_REQUEST")

		// Hard 10,000 row ceiling: an organization ledger of 10,001 rows must
		// fail with 422 AUDIT_EXPORT_LIMIT_EXCEEDED and never truncate.
		h.exec(`INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
SELECT gen_random_uuid(), 'p8limit', jsonb_build_object('metadataVersion','lv1'), clock_timestamp() - (g || ' seconds')::interval
FROM generate_series(1,10001) g`)
		h.exec(`INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
SELECT id,'p8limit','p8limituser','organization-profile-update','lm',occurred_at
FROM organization_change_outbox WHERE organization_id='p8limit'`)
		over := h.request("", http.MethodGet, "/organizations/p8limit/audit-logs/export?format=json", "p8limituser", nil, nil)
		h.want(over, 422, "AUDIT_EXPORT_LIMIT_EXCEEDED")
		if over.body["title"] != "Audit export limit exceeded" || over.body["type"] != "urn:docfabric:problem:audit-export-limit-exceeded" {
			t.Fatalf("limit problem shape: %s", over.raw)
		}
		if got := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8limit' AND operation='audit-log-export'`); got != "0" {
			t.Fatalf("rejected export wrote an audit row: %s", got)
		}
	})

	t.Run("outbox_dlq_list_replay_bulk_discard", func(t *testing.T) {
		list := h.request("listOrganizationOutboxDlq", http.MethodGet, orgBase+"/outbox-dlq", admin, nil, nil)
		h.want(list, 200, "")
		rawItems := list.body["items"].([]any)
		if len(rawItems) < 8 {
			t.Fatalf("expected dead letters, got %s", list.raw)
		}
		seen := map[string]map[string]any{}
		for _, raw := range rawItems {
			item := raw.(map[string]any)
			seen[item["eventId"].(string)] = item
			if item["state"] != "dead" {
				t.Fatalf("default state=dead returned %v", item)
			}
		}
		if seen["p8dlq_replay1"]["replayable"] != true || seen["p8dlq_replay1"]["lastError"] == nil ||
			strings.Contains(seen["p8dlq_replay1"]["lastError"].(string), "hooks.example.test") ||
			strings.Contains(seen["p8dlq_replay1"]["lastError"].(string), "ops@example.test") {
			t.Fatalf("replayable DLQ row or redaction wrong: %v", seen["p8dlq_replay1"])
		}
		if _, leaked := seen["p8dlq_replay1"]["payload"]; leaked {
			t.Fatal("DLQ list exposed raw payload")
		}
		if strings.Contains(string(list.raw), "DLQSECRET") {
			t.Fatalf("DLQ list leaked payload body: %s", list.raw)
		}
		for id, reason := range map[string]string{
			"p8dlq_build": "PUBLICATION_BUILD_TERMINAL", "p8dlq_ai": "AI_JOB_TERMINAL",
			"p8dlq_transfer": "TRANSFER_JOB_TERMINAL", "p8dlq_unknown": "UNKNOWN_EVENT_TYPE",
		} {
			item := seen[id]
			if item == nil || item["replayable"] != false || item["nonReplayableReason"] != reason {
				t.Fatalf("classification for %s wrong: %v", id, item)
			}
		}
		for _, id := range []string{"p8dlq_non_dead", "p8dlq_processed", "p8dlq_discarded"} {
			if _, ok := seen[id]; ok {
				t.Fatalf("default dead listing included %s", id)
			}
		}
		discarded := h.request("", http.MethodGet, orgBase+"/outbox-dlq?state=discarded", admin, nil, nil)
		h.want(discarded, 200, "")
		if len(discarded.body["items"].([]any)) != 1 || discarded.body["items"].([]any)[0].(map[string]any)["eventId"] != "p8dlq_discarded" {
			t.Fatalf("discarded state filter: %s", discarded.raw)
		}
		replayableFalse := h.request("", http.MethodGet, orgBase+"/outbox-dlq?replayable=false", admin, nil, nil)
		h.want(replayableFalse, 200, "")
		for _, raw := range replayableFalse.body["items"].([]any) {
			if raw.(map[string]any)["replayable"] != false {
				t.Fatalf("replayable=false filter leaked a replayable event: %s", replayableFalse.raw)
			}
		}
		targetFiltered := h.request("", http.MethodGet, orgBase+"/outbox-dlq?eventType=ai.job.v1&targetKind=none", admin, nil, nil)
		h.want(targetFiltered, 200, "")
		page := h.request("", http.MethodGet, orgBase+"/outbox-dlq?limit=2", admin, nil, nil)
		h.want(page, 200, "")
		if len(page.body["items"].([]any)) != 2 || page.body["nextCursor"] == nil {
			t.Fatalf("DLQ first page: %s", page.raw)
		}
		cursor := page.body["nextCursor"].(string)
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq?limit=1&cursor="+cursor, admin, nil, nil), 400, "INVALID_CURSOR")
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq?state=all&limit=2&cursor="+cursor, admin, nil, nil), 400, "INVALID_CURSOR")
		h.want(h.request("", http.MethodGet, orgBase+"/outbox-dlq?limit=2&cursor="+cursor+"x", admin, nil, nil), 400, "INVALID_CURSOR")
		second := h.request("", http.MethodGet, orgBase+"/outbox-dlq?limit=2&cursor="+cursor, admin, nil, nil)
		h.want(second, 200, "")
		if len(second.body["items"].([]any)) != 2 {
			t.Fatalf("DLQ second page: %s", second.raw)
		}

		// Single replay: key required, classification fail-closed, archived and
		// non-dead rejection, then success and idempotent replay.
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_replay1/replay", admin, nil, nil), 400, "MALFORMED_REQUEST")
		for _, tc := range []struct{ id, reason string }{
			{"p8dlq_build", "PUBLICATION_BUILD_TERMINAL"}, {"p8dlq_ai", "AI_JOB_TERMINAL"},
			{"p8dlq_transfer", "TRANSFER_JOB_TERMINAL"}, {"p8dlq_unknown", "UNKNOWN_EVENT_TYPE"},
		} {
			rejected := h.request("", http.MethodPost, orgBase+"/outbox-dlq/"+tc.id+"/replay", admin, nil,
				map[string]string{"Idempotency-Key": "p8t037-idem-unsupported-" + tc.id})
			h.want(rejected, 409, "OUTBOX_REPLAY_UNSUPPORTED_EVENT")
			if rejected.body["nonReplayableReason"] != tc.reason {
				t.Fatalf("%s nonReplayableReason = %v, want %s", tc.id, rejected.body["nonReplayableReason"], tc.reason)
			}
		}
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_arch/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-arch-replay-01"}), 409, "ARCHIVED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_non_dead/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-notdead-0001"}), 409, "OUTBOX_EVENT_NOT_DEAD")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_discarded/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-discarded-01"}), 409, "OUTBOX_EVENT_NOT_DEAD")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_processed/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-processed-01"}), 409, "OUTBOX_EVENT_NOT_DEAD")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_missing/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-missing-001"}), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodPost, "/organizations/p8other/outbox-dlq/p8dlq_replay1/replay", foreign, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-crossorg-01"}), 404, "NOT_FOUND")

		beforeAudit := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-replay'`)
		replayed := h.request("replayOrganizationOutboxDlqEvent", http.MethodPost,
			orgBase+"/outbox-dlq/p8dlq_replay1/replay", admin, nil, map[string]string{"Idempotency-Key": adminKey})
		h.want(replayed, 200, "")
		if replayed.body["action"] != "replay" || replayed.body["attempts"].(float64) != 0 ||
			replayed.body["replayCount"].(float64) != 1 || replayed.body["lastReplayedAt"] == nil {
			t.Fatalf("single DLQ replay result: %s", replayed.raw)
		}
		if got := h.scalar(`SELECT attempts||'|'||replay_count||'|'||(available_at<=clock_timestamp())::text||'|'||COALESCE(last_replayed_by_user_id,'')
FROM outbox_events WHERE id='p8dlq_replay1'`); got != "0|1|true|"+admin {
			t.Fatalf("replayed outbox row state = %s", got)
		}
		if got := h.scalar(`SELECT (payload->>'body') FROM outbox_events WHERE id='p8dlq_replay1'`); got != "DLQSECRET" {
			t.Fatalf("replay mutated immutable payload: %s", got)
		}
		if got := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-replay'`); got != "1" {
			t.Fatalf("single replay audit rows = %s (before %s)", got, beforeAudit)
		}
		if got := h.scalar(`SELECT operation||'|'||response_status||'|'||(response_body->>'action')
FROM ops_replay_requests WHERE principal_id=$1 AND scope_key='organization:p8org' AND request_key=$2`, admin, adminKey); got != "outbox-dlq-replay|200|replay" {
			t.Fatalf("ops_replay_requests single row = %s", got)
		}
		idem := h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_replay1/replay", admin, nil,
			map[string]string{"Idempotency-Key": adminKey})
		h.want(idem, 200, "")
		if idem.body["replayCount"].(float64) != 1 || h.scalar(`SELECT replay_count::text FROM outbox_events WHERE id='p8dlq_replay1'`) != "1" ||
			h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-replay'`) != "1" {
			t.Fatalf("idempotent replay mutated state or audit: %s", idem.raw)
		}
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_bulk1/replay", admin, nil,
			map[string]string{"Idempotency-Key": adminKey}), 409, "IDEMPOTENCY_KEY_REUSED")

		// Bulk replay: validation, partial success with per-item codes, audit and
		// idempotent replay.
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin, map[string]any{"eventIds": []string{}},
			map[string]string{"Idempotency-Key": "p8t037-idem-bulk-invalid"}), 422, "VALIDATION_FAILED")
		many := make([]string, 51)
		for i := range many {
			many[i] = fmt.Sprintf("p8dlq_ev%03d", i)
		}
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin, map[string]any{"eventIds": many},
			map[string]string{"Idempotency-Key": "p8t037-idem-bulk-many-01"}), 422, "VALIDATION_FAILED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin,
			map[string]any{"eventIds": []string{"p8dlq_bulk1", "p8dlq_bulk1"}},
			map[string]string{"Idempotency-Key": "p8t037-idem-bulk-dup-001"}), 422, "VALIDATION_FAILED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin,
			map[string]any{"eventIds": []string{"p8dlq_bulk1"}}, nil), 400, "MALFORMED_REQUEST")
		bulkKey := "p8t037-idem-bulk-valid-01"
		bulk := h.request("bulkReplayOrganizationOutboxDlq", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin,
			map[string]any{"eventIds": []string{"p8dlq_bulk1", "p8dlq_ai", "p8dlq_arch", "p8dlq_non_dead", "p8dlq_missing"}},
			map[string]string{"Idempotency-Key": bulkKey})
		h.want(bulk, 200, "")
		if bulk.body["action"] != "replay" || bulk.body["total"].(float64) != 5 || bulk.body["succeeded"].(float64) != 1 || bulk.body["failed"].(float64) != 4 {
			t.Fatalf("bulk DLQ result: %s", bulk.raw)
		}
		bulkItems := bulk.body["items"].([]any)
		wantItem := func(index int, id string, ok bool, status int, code any) {
			t.Helper()
			item := bulkItems[index].(map[string]any)
			if item["id"] != id || item["ok"] != ok || item["status"].(float64) != float64(status) || item["code"] != code {
				t.Fatalf("bulk item %d = %v, want id=%s ok=%v status=%d code=%v", index, item, id, ok, status, code)
			}
		}
		wantItem(0, "p8dlq_bulk1", true, 200, nil)
		wantItem(1, "p8dlq_ai", false, 409, "OUTBOX_REPLAY_UNSUPPORTED_EVENT")
		wantItem(2, "p8dlq_arch", false, 409, "ARCHIVED")
		wantItem(3, "p8dlq_non_dead", false, 409, "OUTBOX_EVENT_NOT_DEAD")
		wantItem(4, "p8dlq_missing", false, 404, "NOT_FOUND")
		if got := h.scalar(`SELECT attempts||'|'||replay_count FROM outbox_events WHERE id='p8dlq_bulk1'`); got != "0|1" {
			t.Fatalf("bulk replayed row state = %s", got)
		}
		if got := h.scalar(`SELECT attempts::text FROM outbox_events WHERE id='p8dlq_non_dead'`); got != "2" {
			t.Fatalf("bulk failure mutated non-dead row: %s", got)
		}
		if got := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-replay'`); got != "2" {
			t.Fatalf("bulk replay audit count = %s, want 2", got)
		}
		bulkIdem := h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin,
			map[string]any{"eventIds": []string{"p8dlq_bulk1", "p8dlq_ai", "p8dlq_arch", "p8dlq_non_dead", "p8dlq_missing"}},
			map[string]string{"Idempotency-Key": bulkKey})
		h.want(bulkIdem, 200, "")
		if bulkIdem.body["succeeded"].(float64) != 1 ||
			h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-replay'`) != "2" {
			t.Fatalf("bulk idempotent replay changed state or audit: %s", bulkIdem.raw)
		}
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin,
			map[string]any{"eventIds": []string{"p8dlq_bulk2"}},
			map[string]string{"Idempotency-Key": bulkKey}), 409, "IDEMPOTENCY_KEY_REUSED")

		// Discard: closed reason validation, archived/non-dead conflicts, success
		// on a non-replayable dead event without deleting the immutable row.
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_build/discard", admin,
			map[string]any{"reason": "   "}, map[string]string{"Idempotency-Key": "p8t037-idem-discard-blank"}), 422, "VALIDATION_FAILED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_build/discard", admin,
			map[string]any{"reason": strings.Repeat("x", 501)}, map[string]string{"Idempotency-Key": "p8t037-idem-discard-long01"}), 422, "VALIDATION_FAILED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_build/discard", admin,
			map[string]any{"reason": "ok", "extra": true}, map[string]string{"Idempotency-Key": "p8t037-idem-discard-extra"}), 422, "VALIDATION_FAILED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_arch/discard", admin,
			map[string]any{"reason": "archived"}, map[string]string{"Idempotency-Key": "p8t037-idem-discard-arch1"}), 409, "ARCHIVED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_replay1/discard", admin,
			map[string]any{"reason": "already replayed"}, map[string]string{"Idempotency-Key": "p8t037-idem-discard-live1"}), 409, "OUTBOX_EVENT_NOT_DEAD")
		discardKey := "p8t037-idem-discard-valid1"
		discardedReply := h.request("discardOrganizationOutboxDlqEvent", http.MethodPost,
			orgBase+"/outbox-dlq/p8dlq_build/discard", admin, map[string]any{"reason": "  duplicate delivery after repair  "},
			map[string]string{"Idempotency-Key": discardKey})
		h.want(discardedReply, 200, "")
		if discardedReply.body["action"] != "discard" || discardedReply.body["discardedAt"] == nil ||
			discardedReply.body["discardReason"] != "duplicate delivery after repair" || discardedReply.body["attempts"].(float64) != 5 {
			t.Fatalf("discard result: %s", discardedReply.raw)
		}
		if got := h.scalar(`SELECT (processed_at IS NULL)::text||'|'||(discarded_at IS NOT NULL)::text||'|'||discarded_by_user_id||'|'||discard_reason||'|'||attempts
FROM outbox_events WHERE id='p8dlq_build'`); got != "true|true|"+admin+"|duplicate delivery after repair|5" {
			t.Fatalf("discarded row state = %s", got)
		}
		discardedIdem := h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_build/discard", admin,
			map[string]any{"reason": "  duplicate delivery after repair  "}, map[string]string{"Idempotency-Key": discardKey})
		h.want(discardedIdem, 200, "")
		if h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-discard'`) != "1" {
			t.Fatal("discard audit was duplicated on idempotent replay")
		}
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_build/discard", admin,
			map[string]any{"reason": "different reason"}, map[string]string{"Idempotency-Key": discardKey}), 409, "IDEMPOTENCY_KEY_REUSED")
		h.want(h.request("", http.MethodPost, orgBase+"/outbox-dlq/p8dlq_bulk2/discard", admin,
			map[string]any{"reason": "discard replayable too"}, map[string]string{"Idempotency-Key": "p8t037-idem-discard-bulk2"}), 200, "")
	})

	t.Run("webhook_delivery_replay_single_and_bulk", func(t *testing.T) {
		orgDeliveryBase := orgBase + "/webhook-deliveries"
		projectDeliveryBase := projectBase + "/webhook-deliveries"
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_org_dead/replay", admin, nil, nil), 400, "MALFORMED_REQUEST")
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_off_dead/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-off-0001"}), 409, "SUBSCRIPTION_DISABLED")
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_org_test/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-test-001"}), 409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE")
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_org_pending/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-pending"}), 409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE")
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_arch_dead/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-arch-01"}), 409, "ARCHIVED")
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_missing/replay", admin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-missing"}), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_org_dead/replay", viewer, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-viewer-1"}), 403, "FORBIDDEN")

		orgKey := "p8t037-idem-wh-org-00001"
		replayed := h.request("replayOrganizationWebhookDelivery", http.MethodPost,
			orgDeliveryBase+"/p8whd_org_dead/replay", admin, nil, map[string]string{"Idempotency-Key": orgKey})
		h.want(replayed, 200, "")
		if replayed.body["deliveryId"] != "p8whd_org_dead" || replayed.body["state"] != "pending" ||
			replayed.body["replayCount"].(float64) != 1 || replayed.body["lastReplayedAt"] == nil {
			t.Fatalf("organization webhook replay result: %s", replayed.raw)
		}
		if got := h.scalar(`SELECT state||'|'||attempts||'|'||(available_at<=clock_timestamp())::text||'|'||
 (completed_at IS NULL)::text||'|'||(error_code IS NULL)::text||'|'||(error_message IS NULL)::text||'|'||
 (response_status IS NULL)::text||'|'||(duration_ms IS NULL)::text||'|'||replay_count||'|'||
 (last_replayed_at IS NOT NULL)::text||'|'||last_replayed_by_user_id
FROM webhook_deliveries WHERE id='p8whd_org_dead'`); got != "pending|0|true|true|true|true|true|true|1|true|"+admin {
			t.Fatalf("replayed delivery state = %s", got)
		}
		if got := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='webhook-delivery-replay'`); got != "1" {
			t.Fatalf("organization webhook replay audit = %s", got)
		}
		if got := h.scalar(`SELECT operation||'|'||response_status FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key='organization:p8org' AND request_key=$2`, admin, orgKey); got != "webhook-delivery-replay|200" {
			t.Fatalf("webhook replay idempotency row = %s", got)
		}
		idem := h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_org_dead/replay", admin, nil,
			map[string]string{"Idempotency-Key": orgKey})
		h.want(idem, 200, "")
		if h.scalar(`SELECT replay_count::text FROM webhook_deliveries WHERE id='p8whd_org_dead'`) != "1" ||
			h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='webhook-delivery-replay'`) != "1" {
			t.Fatal("idempotent webhook replay mutated state or audit")
		}
		h.want(h.request("", http.MethodPost, orgDeliveryBase+"/p8whd_org_dead2/replay", admin, nil,
			map[string]string{"Idempotency-Key": orgKey}), 409, "IDEMPOTENCY_KEY_REUSED")

		// Organization bulk replay with partial per-item outcomes.
		orgBulkKey := "p8t037-idem-wh-org-bulk1"
		orgBulk := h.request("bulkReplayOrganizationWebhookDeliveries", http.MethodPost,
			orgDeliveryBase+"/bulk-replay", admin,
			map[string]any{"deliveryIds": []string{"p8whd_org_dead2", "p8whd_off_dead", "p8whd_org_test", "p8whd_arch_dead", "p8whd_missing"}},
			map[string]string{"Idempotency-Key": orgBulkKey})
		h.want(orgBulk, 200, "")
		if orgBulk.body["total"].(float64) != 5 || orgBulk.body["succeeded"].(float64) != 1 || orgBulk.body["failed"].(float64) != 4 {
			t.Fatalf("organization bulk webhook result: %s", orgBulk.raw)
		}
		orgBulkItems := orgBulk.body["items"].([]any)
		checkBulkItem := func(items []any, index int, id string, ok bool, status int, code any) {
			t.Helper()
			item := items[index].(map[string]any)
			if item["id"] != id || item["ok"] != ok || item["status"].(float64) != float64(status) || item["code"] != code {
				t.Fatalf("bulk item %d = %v, want id=%s ok=%v status=%d code=%v", index, item, id, ok, status, code)
			}
		}
		checkBulkItem(orgBulkItems, 0, "p8whd_org_dead2", true, 200, nil)
		checkBulkItem(orgBulkItems, 1, "p8whd_off_dead", false, 409, "SUBSCRIPTION_DISABLED")
		checkBulkItem(orgBulkItems, 2, "p8whd_org_test", false, 409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE")
		checkBulkItem(orgBulkItems, 3, "p8whd_arch_dead", false, 409, "ARCHIVED")
		checkBulkItem(orgBulkItems, 4, "p8whd_missing", false, 404, "NOT_FOUND")
		if got := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='webhook-delivery-bulk-replay'`); got != "1" {
			t.Fatalf("organization bulk webhook audit = %s", got)
		}
		orgBulkIdem := h.request("", http.MethodPost, orgDeliveryBase+"/bulk-replay", admin,
			map[string]any{"deliveryIds": []string{"p8whd_org_dead2", "p8whd_off_dead", "p8whd_org_test", "p8whd_arch_dead", "p8whd_missing"}},
			map[string]string{"Idempotency-Key": orgBulkKey})
		h.want(orgBulkIdem, 200, "")
		if orgBulkIdem.body["succeeded"].(float64) != 1 ||
			h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='webhook-delivery-bulk-replay'`) != "1" {
			t.Fatal("organization bulk webhook idempotent replay changed state or audit")
		}

		// Project-scoped replay masks Organization-scoped subscriptions as 404.
		h.want(h.request("", http.MethodPost, projectDeliveryBase+"/p8whd_org_dead2/replay", projAdmin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-mask-0001"}), 404, "NOT_FOUND")
		h.want(h.request("", http.MethodPost, projectDeliveryBase+"/p8whd_off_dead/replay", projAdmin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-p-off-001"}), 409, "SUBSCRIPTION_DISABLED")
		h.want(h.request("", http.MethodPost, projectDeliveryBase+"/p8whd_proj_test/replay", projAdmin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-p-test-01"}), 409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE")
		h.want(h.request("", http.MethodPost, projectDeliveryBase+"/p8whd_proj_dead/replay", editor, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-p-edit-01"}), 403, "FORBIDDEN")
		h.want(h.request("", http.MethodPost, "/projects/p8arch/webhook-deliveries/p8whd_arch_dead/replay", projAdmin, nil,
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-p-arch-01"}), 409, "ARCHIVED")
		projectKey := "p8t037-idem-wh-proj-0001"
		projectReplay := h.request("replayProjectWebhookDelivery", http.MethodPost,
			projectDeliveryBase+"/p8whd_proj_dead/replay", projAdmin, nil, map[string]string{"Idempotency-Key": projectKey})
		h.want(projectReplay, 200, "")
		if projectReplay.body["state"] != "pending" || projectReplay.body["replayCount"].(float64) != 1 {
			t.Fatalf("project webhook replay result: %s", projectReplay.raw)
		}
		if got := h.scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='p8proj' AND operation='webhook-delivery-replay'`); got != "1" {
			t.Fatalf("project webhook replay audit = %s", got)
		}
		if got := h.scalar(`SELECT operation||'|'||response_status FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key='project:p8proj' AND request_key=$2`, projAdmin, projectKey); got != "webhook-delivery-replay|200" {
			t.Fatalf("project webhook replay idempotency row = %s", got)
		}
		projectReplayIdem := h.request("", http.MethodPost, projectDeliveryBase+"/p8whd_proj_dead/replay", projAdmin, nil,
			map[string]string{"Idempotency-Key": projectKey})
		h.want(projectReplayIdem, 200, "")
		if h.scalar(`SELECT replay_count::text FROM webhook_deliveries WHERE id='p8whd_proj_dead'`) != "1" ||
			h.scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='p8proj' AND operation='webhook-delivery-replay'`) != "1" {
			t.Fatal("project webhook idempotent replay mutated state or audit")
		}

		// Project bulk replay partial success and cross-scope masking.
		projBulkKey := "p8t037-idem-wh-proj-bulk"
		projBulk := h.request("bulkReplayProjectWebhookDeliveries", http.MethodPost,
			projectDeliveryBase+"/bulk-replay", projAdmin,
			map[string]any{"deliveryIds": []string{"p8whd_proj_bulk1", "p8whd_proj_test", "p8whd_org_dead2", "p8whd_missing"}},
			map[string]string{"Idempotency-Key": projBulkKey})
		h.want(projBulk, 200, "")
		if projBulk.body["total"].(float64) != 4 || projBulk.body["succeeded"].(float64) != 1 || projBulk.body["failed"].(float64) != 3 {
			t.Fatalf("project bulk webhook result: %s", projBulk.raw)
		}
		projBulkItems := projBulk.body["items"].([]any)
		checkBulkItem(projBulkItems, 0, "p8whd_proj_bulk1", true, 200, nil)
		checkBulkItem(projBulkItems, 1, "p8whd_proj_test", false, 409, "WEBHOOK_DELIVERY_NOT_REPLAYABLE")
		checkBulkItem(projBulkItems, 2, "p8whd_org_dead2", false, 404, "NOT_FOUND")
		checkBulkItem(projBulkItems, 3, "p8whd_missing", false, 404, "NOT_FOUND")
		if got := h.scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='p8proj' AND operation='webhook-delivery-bulk-replay'`); got != "1" {
			t.Fatalf("project bulk webhook audit = %s", got)
		}
		if got := h.scalar(`SELECT (e.processed_at IS NOT NULL)::text FROM outbox_events e
JOIN core_change_audit a ON a.event_id=e.id WHERE a.project_id='p8proj' AND a.operation='webhook-delivery-bulk-replay'`); got != "true" {
			t.Fatalf("project bulk replay audit envelope not pre-processed: %s", got)
		}
		h.want(h.request("", http.MethodPost, "/projects/p8arch/webhook-deliveries/bulk-replay", projAdmin,
			map[string]any{"deliveryIds": []string{"p8whd_arch_dead"}},
			map[string]string{"Idempotency-Key": "p8t037-idem-wh-arch-bulk1"}), 409, "ARCHIVED")

		// WebhookDelivery list backfills replayCount and lastReplayedAt.
		orgList := h.request("", http.MethodGet, orgBase+"/webhook-deliveries", admin, nil, nil)
		h.want(orgList, 200, "")
		byID := map[string]map[string]any{}
		for _, raw := range orgList.body["items"].([]any) {
			item := raw.(map[string]any)
			byID[item["deliveryId"].(string)] = item
		}
		if byID["p8whd_org_dead"]["replayCount"].(float64) != 1 || byID["p8whd_org_dead"]["lastReplayedAt"] == nil {
			t.Fatalf("org delivery list replay backfill: %v", byID["p8whd_org_dead"])
		}
		projList := h.request("", http.MethodGet, projectBase+"/webhook-deliveries", projAdmin, nil, nil)
		h.want(projList, 200, "")
		projByID := map[string]map[string]any{}
		for _, raw := range projList.body["items"].([]any) {
			item := raw.(map[string]any)
			projByID[item["deliveryId"].(string)] = item
		}
		if projByID["p8whd_proj_dead"]["replayCount"].(float64) != 1 || projByID["p8whd_proj_dead"]["lastReplayedAt"] == nil ||
			projByID["p8whd_proj_bulk1"]["replayCount"].(float64) != 1 {
			t.Fatalf("project delivery list replay backfill: %v", projByID)
		}
	})

	t.Run("concurrent_overlapping_bulk_replay_and_custom_max_attempts", func(t *testing.T) {
		h.exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,last_error) VALUES
 ('p8conc_a','p8proj','outbox.probe','p8ca','{}'::jsonb,clock_timestamp()-interval '10 minutes',5,'err a'),
 ('p8conc_b','p8proj','outbox.probe','p8cb','{}'::jsonb,clock_timestamp()-interval '10 minutes',5,'err b'),
 ('p8custom_3','p8proj','outbox.probe','p8c3','{}'::jsonb,clock_timestamp()-interval '10 minutes',3,'err 3')`)

		// Run overlapping batches in opposite orders concurrently; deterministic
		// ID sorting + independent short transactions must avoid 40P01 deadlocks.
		type outcome struct {
			reply p8t037Reply
		}
		ch := make(chan outcome, 2)
		go func() {
			ch <- outcome{h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", admin,
				map[string]any{"eventIds": []string{"p8conc_a", "p8conc_b"}},
				map[string]string{"Idempotency-Key": "p8t037-idem-conc-ab-0001"})}
		}()
		go func() {
			ch <- outcome{h.request("", http.MethodPost, orgBase+"/outbox-dlq/bulk-replay", "p8admin2",
				map[string]any{"eventIds": []string{"p8conc_b", "p8conc_a"}},
				map[string]string{"Idempotency-Key": "p8t037-idem-conc-ba-0001"})}
		}()
		first, second := <-ch, <-ch
		h.want(first.reply, 200, "")
		h.want(second.reply, 200, "")
		totalSucceeded := int(first.reply.body["succeeded"].(float64) + second.reply.body["succeeded"].(float64))
		if totalSucceeded != 2 {
			t.Fatalf("concurrent overlapping replay succeeded=%d, want 2 (%s | %s)", totalSucceeded, first.reply.raw, second.reply.raw)
		}

		// Custom DOCFABRIC_WORKER_MAX_ATTEMPTS=3 exposes attempt-3 rows as dead.
		customSrv := httptest.NewServer(NewRouter(h.pool, core.New(h.pool).WithWebhook(core.WebhookConfig{AllowLoopback: true}).WithOutboxMaxAttempts(3)))
		defer customSrv.Close()
		req, err := http.NewRequest(http.MethodGet, customSrv.URL+"/api/v1"+orgBase+"/outbox-dlq?eventType=outbox.probe", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+h.token[admin])
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		if res.StatusCode != 200 || !strings.Contains(string(raw), `"p8custom_3"`) {
			t.Fatalf("custom maxAttempts=3 DLQ list status=%d body=%s", res.StatusCode, raw)
		}
	})

	t.Run("cross_instance_bulk_replay_lease_idempotency", func(t *testing.T) {
		h.exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts,last_error) VALUES
 ('p8lease_a','p8proj','outbox.probe','p8la','{}'::jsonb,clock_timestamp()-interval '10 minutes',5,'err lease a'),
 ('p8lease_b','p8proj','outbox.probe','p8lb','{}'::jsonb,clock_timestamp()-interval '10 minutes',5,'err lease b'),
 ('p8lease_c','p8proj','outbox.probe','p8lc','{}'::jsonb,clock_timestamp()-interval '10 minutes',5,'err lease c'),
 ('p8lease_d','p8proj','outbox.probe','p8ld','{}'::jsonb,clock_timestamp()-interval '10 minutes',5,'err lease d')`)

		// Two independent Router+Core instances sharing only PostgreSQL simulate
		// compose.scale.yaml server replicas.
		srv1 := httptest.NewServer(NewRouter(h.pool, core.New(h.pool).WithWebhook(core.WebhookConfig{AllowLoopback: true})))
		defer srv1.Close()
		srv2 := httptest.NewServer(NewRouter(h.pool, core.New(h.pool).WithWebhook(core.WebhookConfig{AllowLoopback: true})))
		defer srv2.Close()

		postBulk := func(baseURL, principal, key string, ids []string) p8t037Reply {
			t.Helper()
			encoded, err := json.Marshal(map[string]any{"eventIds": ids})
			if err != nil {
				t.Fatal(err)
			}
			req, err := http.NewRequest(http.MethodPost, baseURL+"/api/v1"+orgBase+"/outbox-dlq/bulk-replay", bytes.NewReader(encoded))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "Bearer "+h.token[principal])
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", key)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			raw, _ := io.ReadAll(res.Body)
			body := map[string]any{}
			if len(raw) > 0 {
				if err := json.Unmarshal(raw, &body); err != nil {
					t.Fatalf("decode %d %s: %v", res.StatusCode, raw, err)
				}
			}
			return p8t037Reply{status: res.StatusCode, body: body, raw: raw, headers: res.Header.Clone()}
		}

		// 1) Active 202 lease blocks another instance with 409 IDEMPOTENCY_IN_PROGRESS
		// without mutating outbox_events or overwriting the claim row.
		leaseKey := "p8t037-idem-lease-00001"
		h.exec(`INSERT INTO ops_replay_requests
(principal_id, scope_key, operation, request_key, fingerprint, response_status, response_body, completed_at)
VALUES ($1, 'organization:p8org', 'outbox-dlq-bulk-replay', $2, 'active-fp', 202, '{"_inProgress":true,"leaseId":"active-lease"}'::jsonb, clock_timestamp())`,
			admin, leaseKey)
		blocked := postBulk(srv2.URL, admin, leaseKey, []string{"p8lease_a"})
		h.want(blocked, 409, "IDEMPOTENCY_IN_PROGRESS")
		if got := h.scalar(`SELECT attempts||'|'||replay_count FROM outbox_events WHERE id='p8lease_a'`); got != "5|0" {
			t.Fatalf("active lease should not mutate event, got %s", got)
		}
		if got := h.scalar(`SELECT response_status||'|'||(response_body->>'leaseId') FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key='organization:p8org' AND operation='outbox-dlq-bulk-replay' AND request_key=$2`, admin, leaseKey); got != "202|active-lease" {
			t.Fatalf("active lease row overwritten: %s", got)
		}

		// 2) Expired 202 lease (>2m old) is safely taken over by srv2 and promoted to 200.
		h.exec(`UPDATE ops_replay_requests SET completed_at = clock_timestamp() - interval '3 minutes'
WHERE principal_id=$1 AND scope_key='organization:p8org' AND operation='outbox-dlq-bulk-replay' AND request_key=$2`, admin, leaseKey)
		taken := postBulk(srv2.URL, admin, leaseKey, []string{"p8lease_a"})
		h.want(taken, 200, "")
		if taken.body["succeeded"].(float64) != 1 {
			t.Fatalf("expired lease takeover failed: %s", taken.raw)
		}
		if got := h.scalar(`SELECT response_status::text FROM ops_replay_requests
WHERE principal_id=$1 AND scope_key='organization:p8org' AND operation='outbox-dlq-bulk-replay' AND request_key=$2`, admin, leaseKey); got != "200" {
			t.Fatalf("expected promoted status 200, got %s", got)
		}

		// 3) Completed 200 row rejects a different payload with 409 IDEMPOTENCY_KEY_REUSED
		// without overwriting the cached response.
		reused := postBulk(srv1.URL, admin, leaseKey, []string{"p8lease_b"})
		h.want(reused, 409, "IDEMPOTENCY_KEY_REUSED")
		if got := h.scalar(`SELECT attempts||'|'||replay_count FROM outbox_events WHERE id='p8lease_b'`); got != "5|0" {
			t.Fatalf("reused key should not mutate p8lease_b, got %s", got)
		}

		// 4) True cross-instance concurrent race with the same Idempotency-Key.
		raceKey := "p8t037-idem-race-000001"
		beforeAudits := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-replay'`)
		ch := make(chan p8t037Reply, 2)
		go func() {
			ch <- postBulk(srv1.URL, admin, raceKey, []string{"p8lease_c", "p8lease_d"})
		}()
		go func() {
			ch <- postBulk(srv2.URL, admin, raceKey, []string{"p8lease_c", "p8lease_d"})
		}()
		r1, r2 := <-ch, <-ch
		okCount := 0
		for _, r := range []p8t037Reply{r1, r2} {
			if r.status == 200 {
				okCount++
				if r.body["succeeded"].(float64) != 2 {
					t.Fatalf("race 200 reply expected succeeded=2, got %s", r.raw)
				}
			} else if r.status == 409 && r.body["code"] == "IDEMPOTENCY_IN_PROGRESS" {
				// Expected loser response while the peer holds the lease.
			} else {
				t.Fatalf("unexpected cross-instance race status=%d body=%s", r.status, r.raw)
			}
		}
		if okCount < 1 {
			t.Fatalf("expected at least one 200 in cross-instance race: %s | %s", r1.raw, r2.raw)
		}
		if got := h.scalar(`SELECT replay_count::text FROM outbox_events WHERE id='p8lease_c'`); got != "1" {
			t.Fatalf("p8lease_c replay_count=%s, want 1", got)
		}
		if got := h.scalar(`SELECT replay_count::text FROM outbox_events WHERE id='p8lease_d'`); got != "1" {
			t.Fatalf("p8lease_d replay_count=%s, want 1", got)
		}
		afterAudits := h.scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='p8org' AND operation='outbox-dlq-replay'`)
		if beforeAudits == afterAudits {
			t.Fatalf("expected exactly one new audit row, before=%s after=%s", beforeAudits, afterAudits)
		}
		// Compare exact +1 delta via PostgreSQL to avoid extra atoi import.
		if got := h.scalar(`SELECT (($1::int) - ($2::int))::text`, afterAudits, beforeAudits); got != "1" {
			t.Fatalf("expected audit delta 1, got %s (before=%s after=%s)", got, beforeAudits, afterAudits)
		}
	})
}
