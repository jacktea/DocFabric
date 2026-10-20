package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// TestVersionsIntegration exercises the P1-T009 product version registry, the
// one-way status matrix and the default initial value rule against real
// PostgreSQL over real HTTP.
func TestVersionsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	count := func(sql string) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	exec(`INSERT INTO organizations(id,name) VALUES('vo','Version Org'),('vx','Foreign Org');
 INSERT INTO users(id,display_name) VALUES('vad','Version Admin'),('vv','Viewer'),('ve','Editor'),('vorg','Org Only'),('vfx','Foreign'),('vd','Second Admin');
 INSERT INTO organization_memberships VALUES('vo','vad','administrator'),('vo','vv','viewer'),('vo','ve','editor'),('vo','vorg','administrator'),('vo','vd','administrator'),('vx','vfx','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version,default_product_version_id) VALUES
  ('vpj','vo','Version Project','en','vm0',NULL),
  ('vpj2','vo','Second','en','vm0',NULL),
  ('varch','vo','To Archive','en','vm0',NULL),
  ('vfxj','vx','Foreign','en','vm0',NULL);
 INSERT INTO project_memberships VALUES('vpj','vad','administrator'),('vpj','vv','viewer'),('vpj','ve','editor'),('vpj2','vad','administrator'),('varch','vad','administrator'),('vfxj','vfx','administrator');
 INSERT INTO project_versions(id,project_id,key,name,status,metadata_version) VALUES
  ('v_1','vpj','v3.0','AirPLM 3.0','active','vt1'),
  ('v_2','vpj','v2.1','AirPLM 2.1 LTS','maintenance','vt2'),
  ('v_3','vpj','v1.0','AirPLM 1.0','active','vt3'),
  ('v_fx','vfxj','v3.0','Foreign 3.0','active','vt4');
 UPDATE projects SET default_product_version_id='v_1' WHERE id='vpj';
 INSERT INTO spaces(id,project_id,name) VALUES('vsp','vpj','Docs');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('vdoc','vpj','vsp','dv1');
 INSERT INTO document_variants VALUES('vdoc','en','draft',NULL,NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
  ('vdoc','en','dw1','Fixed guide','Public','["v_1","v_3"]'::jsonb,'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"fixed"}]}]}'::jsonb);`)
	tokens := map[string]string{}
	for i, user := range []string{"vad", "vv", "ve", "vorg", "vfx", "vd"} {
		token := strings.Repeat(string(rune('a'+i+20)), 43)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}
	newHTTP := func() *httptest.Server {
		s := httptest.NewServer(NewRouter(pool, core.New(pool)))
		t.Cleanup(s.Close)
		return s
	}
	active := newHTTP()
	client := &http.Client{Timeout: 10 * time.Second}
	request := func(method, path, user, body string, headers map[string]string) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest(method, active.URL+"/api/v1"+path, bytes.NewBufferString(body))
		if e != nil {
			t.Fatal(e)
		}
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		response, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		data, e := io.ReadAll(response.Body)
		if e != nil {
			t.Fatal(e)
		}
		var decoded map[string]any
		if response.StatusCode != 501 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("response %d: %s", response.StatusCode, data)
			}
			if response.Header.Get("Cache-Control") != "no-store" {
				t.Fatal("missing no-store")
			}
		}
		operation := "getProjectVersion"
		route := path
		if i := strings.IndexByte(path, '?'); i >= 0 {
			route = path[:i]
		}
		switch {
		case strings.HasSuffix(route, "/versions"):
			if method == "GET" {
				operation = "listProjectVersions"
			} else {
				operation = "createProjectVersion"
			}
		case strings.HasPrefix(route, "/versions/"):
			if method == "GET" {
				operation = "getProjectVersion"
			} else {
				operation = "updateProjectVersion"
			}
		case strings.HasSuffix(route, "/archive") && strings.HasPrefix(route, "/projects/"):
			operation = "archiveProject"
		case strings.HasSuffix(route, "/permissions"):
			if method == "PUT" {
				operation = "updatePermissions"
			} else {
				operation = "getPermissions"
			}
		case strings.HasPrefix(route, "/projects/") && method == "PATCH":
			operation = "updateProject"
		case strings.HasPrefix(route, "/projects/"):
			operation = "getProject"
		}
		if response.StatusCode < 500 {
			// The Node runner validates EVERY captured live response against
			// formal OpenAPI, including closed errors and protocol headers.
			h := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			if v := response.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: response.StatusCode, body: decoded, raw: data, etag: response.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status {
			t.Fatalf("status %d want %d: %s", r.status, status, r.raw)
		}
		if code != "" && r.body["code"] != code {
			t.Fatalf("code %v want %s: %s", r.body["code"], code, r.raw)
		}
	}
	createVersion := func(key, project, body, user string) liveProjectResult {
		return request("POST", "/projects/"+project+"/versions", user, body, map[string]string{"Idempotency-Key": key})
	}

	t.Run("visibility_and_registry_read", func(t *testing.T) {
		want(request("GET", "/versions/v_1", "", "", nil), 401, "UNAUTHENTICATED")
		// Absent, foreign-Project and invisible targets share one masked 404.
		for _, target := range []string{"/versions/v_fx", "/versions/absent"} {
			invisible := request("GET", target, "vad", "", nil)
			absent := request("GET", "/versions/absent", "vad", "", nil)
			want(invisible, 404, "NOT_FOUND")
			delete(invisible.body, "traceId")
			delete(absent.body, "traceId")
			a, _ := json.Marshal(invisible.body)
			b, _ := json.Marshal(absent.body)
			if !bytes.Equal(a, b) {
				t.Fatal("absent/invisible differ")
			}
		}
		// Organization role alone never admits.
		want(request("GET", "/versions/v_1", "vorg", "", nil), 404, "NOT_FOUND")
		// Every Project member reads the whole registry, labeled by Project role.
		r := request("GET", "/versions/v_1", "vv", "", nil)
		want(r, 200, "")
		if r.body["key"] != "v3.0" || r.body["status"] != "active" || r.body["projectId"] != "vpj" {
			t.Fatalf("representation wrong: %s", r.raw)
		}
		if r.body["authorization"].(map[string]any)["role"] != "viewer" {
			t.Fatal("viewer role not represented")
		}
		if r.etag == "" {
			t.Fatal("missing ETag")
		}
		list := request("GET", "/projects/vpj/versions", "ve", "", nil)
		want(list, 200, "")
		if len(list.body["items"].([]any)) != 3 {
			t.Fatalf("registry size wrong: %s", list.raw)
		}
		want(request("GET", "/projects/vpj/versions?extra=1", "ve", "", nil), 400, "MALFORMED_REQUEST")
		want(request("GET", "/versions/bad id", "vad", "", nil), 422, "VALIDATION_FAILED")
	})

	t.Run("listing_cursor_pagination", func(t *testing.T) {
		first := request("GET", "/projects/vpj/versions?limit=2", "vv", "", nil)
		want(first, 200, "")
		items := first.body["items"].([]any)
		if len(items) != 2 || items[0].(map[string]any)["versionId"] != "v_1" || items[1].(map[string]any)["versionId"] != "v_2" {
			t.Fatalf("order/scope wrong: %s", first.raw)
		}
		cursor := first.body["nextCursor"].(string)
		if cursor == "" {
			t.Fatal("missing continuation")
		}
		second := request("GET", "/projects/vpj/versions?limit=2&cursor="+cursor, "vv", "", nil)
		want(second, 200, "")
		if second.body["nextCursor"] != nil {
			t.Fatal("unexpected continuation")
		}
		if len(second.body["items"].([]any)) != 1 || second.body["items"].([]any)[0].(map[string]any)["versionId"] != "v_3" {
			t.Fatalf("final page wrong: %s", second.raw)
		}
		// A cursor is bound to principal, scope, limit and permission generation.
		want(request("GET", "/projects/vpj/versions?limit=1&cursor="+cursor, "vv", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/vpj/versions?limit=2&cursor="+cursor, "ve", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/vpj2/versions?limit=2&cursor="+cursor, "vad", "", nil), 400, "INVALID_CURSOR")
		// A permission mutation advances the generation and invalidates the cursor.
		perm := request("GET", "/projects/vpj/permissions", "vad", "", nil)
		want(perm, 200, "")
		granted := request("PUT", "/projects/vpj/permissions", "vad", `{"userId":"vv","role":"viewer"}`, map[string]string{"If-Match": perm.etag})
		want(granted, 200, "")
		want(request("GET", "/projects/vpj/versions?limit=2&cursor="+cursor, "vv", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/vpj/versions?limit=0", "vv", "", nil), 422, "VALIDATION_FAILED")
	})

	t.Run("create_governance_duplicate_keys_and_replay", func(t *testing.T) {
		want(request("POST", "/projects/vpj/versions", "vv", `{"key":"v3.1","name":"Next"}`, map[string]string{"Idempotency-Key": "vkey-000000000001"}), 403, "FORBIDDEN")
		want(request("POST", "/projects/vpj/versions", "ve", `{"key":"v3.1","name":"Next"}`, map[string]string{"Idempotency-Key": "vkey-000000000001"}), 403, "FORBIDDEN")
		want(request("POST", "/projects/vpj/versions", "vad", `{"key":"v3.1","name":"Next"}`, nil), 400, "MALFORMED_REQUEST")
		// Non-admin cannot even probe the archive state: the same 403 applies.
		want(createVersion("vkey-000000000003", "varch", `{"key":"v9.9","name":"Nope"}`, "vad"), 201, "")
		exec("UPDATE projects SET lifecycle='archived' WHERE id='varch'")
		want(createVersion("vkey-000000000004", "varch", `{"key":"v9.8","name":"Nope"}`, "vad"), 409, "ARCHIVED")
		created := createVersion("vkey-000000000005", "vpj", `{"key":"v3.1","name":"Winter Release"}`, "vad")
		want(created, 201, "")
		if created.body["status"] != "active" || created.body["key"] != "v3.1" {
			t.Fatalf("created representation wrong: %s", created.raw)
		}
		// Same Project duplicate key; the same key in another Project is fine.
		want(createVersion("vkey-000000000006", "vpj", `{"key":"v3.1","name":"Duplicate"}`, "vad"), 409, "VERSION_KEY_EXISTS")
		foreignSameKey := createVersion("vkey-000000000007", "vpj2", `{"key":"v3.1","name":"Other Project"}`, "vad")
		want(foreignSameKey, 201, "")
		// Exact replay of the original success with the same key and body.
		replay := createVersion("vkey-000000000005", "vpj", `{"key":"v3.1","name":"Winter Release"}`, "vad")
		want(replay, 201, "")
		if replay.body["versionId"] != created.body["versionId"] || replay.etag != created.etag {
			t.Fatalf("replay differs: %s vs %s", replay.raw, created.raw)
		}
		want(createVersion("vkey-000000000005", "vpj", `{"key":"v3.2","name":"Different"}`, "vad"), 409, "IDEMPOTENCY_KEY_REUSED")
		want(createVersion("vkey-000000000008", "vpj", `{"key":".hidden","name":"Bad Key"}`, "vad"), 422, "VALIDATION_FAILED")
		want(createVersion("vkey-000000000009", "vpj", `{"key":"v3.3"}`, "vad"), 422, "VALIDATION_FAILED")
		want(createVersion("vkey-000000000010", "vpj", `{"key":"v3.3","name":"X","status":"archived"}`, "vad"), 422, "VALIDATION_FAILED")
		// Failed creations are atomic: no orphan version rows and exactly one
		// durable success record despite the duplicate-key rejection path.
		if count("SELECT count(*) FROM project_versions WHERE project_id='vpj' AND key='v3.1'") != 1 {
			t.Fatal("duplicate key produced an extra row")
		}
		if count("SELECT count(*) FROM project_versions WHERE project_id='vpj' AND key IN ('.hidden','v3.3')") != 0 {
			t.Fatal("rejected creation leaked a row")
		}
		if count("SELECT count(*) FROM project_version_create_requests WHERE project_id='vpj'") != 1 {
			t.Fatal("unexpected durable creation records")
		}
	})

	t.Run("rename_status_matrix_and_conditionals", func(t *testing.T) {
		v2 := request("GET", "/versions/v_2", "vad", "", nil)
		want(v2, 200, "")
		etagV2 := v2.etag
		want(request("PATCH", "/versions/v_2", "vv", `{"name":"Nope"}`, map[string]string{"If-Match": etagV2}), 403, "FORBIDDEN")
		// Reverse transition is invalid input, not a permission state.
		want(request("PATCH", "/versions/v_2", "vad", `{"status":"active"}`, map[string]string{"If-Match": etagV2}), 422, "VALIDATION_FAILED")
		// Missing/malformed/false conditions.
		want(request("PATCH", "/versions/v_2", "vad", `{"name":"AirPLM 2.1"}`, nil), 428, "PRECONDITION_REQUIRED")
		want(request("PATCH", "/versions/v_2", "vad", `{"name":"AirPLM 2.1"}`, map[string]string{"If-Match": `W/"vt2"`}), 400, "MALFORMED_REQUEST")
		want(request("PATCH", "/versions/v_2", "vad", `{"name":"AirPLM 2.1"}`, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
		want(request("PATCH", "/versions/v_2", "vad", `{}`, map[string]string{"If-Match": etagV2}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/versions/v_2", "vad", `{"name":"AirPLM 2.1","key":"v9.9"}`, map[string]string{"If-Match": etagV2}), 422, "VALIDATION_FAILED")
		renamed := request("PATCH", "/versions/v_2", "vad", `{"name":"AirPLM 2.1 Legacy"}`, map[string]string{"If-Match": etagV2})
		want(renamed, 200, "")
		if renamed.body["name"] != "AirPLM 2.1 Legacy" || renamed.body["status"] != "maintenance" || renamed.etag == etagV2 {
			t.Fatalf("rename wrong: %s", renamed.raw)
		}
		// maintenance → archived; the terminal then freezes every write.
		archived := request("PATCH", "/versions/v_2", "vad", `{"status":"archived"}`, map[string]string{"If-Match": renamed.etag})
		want(archived, 200, "")
		if archived.body["status"] != "archived" {
			t.Fatalf("status advance wrong: %s", archived.raw)
		}
		want(request("PATCH", "/versions/v_2", "vad", `{"status":"active"}`, map[string]string{"If-Match": archived.etag}), 409, "ARCHIVED")
		want(request("PATCH", "/versions/v_2", "vad", `{"name":"Nope"}`, map[string]string{"If-Match": archived.etag}), 409, "ARCHIVED")
		// Reads stay available on the archived version.
		want(request("GET", "/versions/v_2", "vv", "", nil), 200, "")
		// Direct active → archived transition works when it is not the default.
		v3 := request("GET", "/versions/v_3", "vad", "", nil)
		want(v3, 200, "")
		direct := request("PATCH", "/versions/v_3", "vad", `{"status":"archived"}`, map[string]string{"If-Match": v3.etag})
		want(direct, 200, "")
		if direct.body["status"] != "archived" {
			t.Fatalf("direct archive wrong: %s", direct.raw)
		}
		// Same-status write is a value-preserving no-op under a fresh tag.
		same := request("PATCH", "/versions/v_1", "vad", `{"status":"active"}`, map[string]string{"If-Match": request("GET", "/versions/v_1", "vad", "", nil).etag})
		want(same, 200, "")
		if same.body["status"] != "active" {
			t.Fatalf("same-status wrong: %s", same.raw)
		}
	})

	t.Run("archived_project_freezes_writes_reads_stay", func(t *testing.T) {
		list := request("GET", "/projects/varch/versions", "vad", "", nil)
		want(list, 200, "")
		target := list.body["items"].([]any)[0].(map[string]any)["versionId"].(string)
		detail := request("GET", "/versions/"+target, "vad", "", nil)
		want(detail, 200, "")
		want(request("PATCH", "/versions/"+target, "vad", `{"name":"Nope"}`, map[string]string{"If-Match": detail.etag}), 409, "ARCHIVED")
	})

	t.Run("default_rule_and_existing_rows_unchanged", func(t *testing.T) {
		project := request("GET", "/projects/vpj", "vad", "", nil)
		want(project, 200, "")
		if project.body["defaultProductVersionId"] != "v_1" {
			t.Fatalf("seed default wrong: %s", project.raw)
		}
		etagV1 := request("GET", "/versions/v_1", "vad", "", nil).etag
		// v_2 is now archived: an archived version can never become the default.
		want(request("PATCH", "/projects/vpj", "vad", `{"defaultProductVersionId":"v_2"}`, map[string]string{"If-Match": project.etag}), 422, "VALIDATION_FAILED")
		// Archiving the current default is rejected; clearing the default first unblocks it.
		want(request("PATCH", "/versions/v_1", "vad", `{"status":"archived"}`, map[string]string{"If-Match": etagV1}), 422, "VALIDATION_FAILED")
		cleared := request("PATCH", "/projects/vpj", "vad", `{"defaultProductVersionId":null}`, map[string]string{"If-Match": project.etag})
		want(cleared, 200, "")
		if cleared.body["defaultProductVersionId"] != nil {
			t.Fatalf("default not cleared: %s", cleared.raw)
		}
		nowArchived := request("PATCH", "/versions/v_1", "vad", `{"status":"archived"}`, map[string]string{"If-Match": etagV1})
		want(nowArchived, 200, "")
		// The stored default stays a plain pointer: switching it changes no
		// existing applicability and rotates no version representation.
		created := createVersion("vkey-000000000011", "vpj", `{"key":"v4.0","name":"AirPLM 4.0"}`, "vad")
		want(created, 201, "")
		switched := request("PATCH", "/projects/vpj", "vad", fmt.Sprintf(`{"defaultProductVersionId":%q}`, created.body["versionId"].(string)), map[string]string{"If-Match": cleared.etag})
		want(switched, 200, "")
		if switched.body["defaultProductVersionId"] != created.body["versionId"] {
			t.Fatalf("default not switched: %s", switched.raw)
		}
		var applicable string
		if err := pool.QueryRow(ctx, "SELECT applicable_product_version_ids::text FROM document_working_copies WHERE document_id='vdoc' AND locale='en'").Scan(&applicable); err != nil {
			t.Fatal(err)
		}
		if applicable != `["v_1", "v_3"]` {
			t.Fatalf("existing applicability rewritten: %s", applicable)
		}
		if count("SELECT count(*) FROM document_revisions WHERE document_id='vdoc'") != 0 {
			t.Fatal("unexpected revision side effect")
		}
		// A default switch never rotates version concurrency bases.
		after := request("GET", "/versions/"+created.body["versionId"].(string), "vad", "", nil)
		want(after, 200, "")
		if after.etag != created.etag {
			t.Fatal("default switch rotated the version ETag")
		}
		// An absent default is uniform invalid input, not a different error.
		want(request("PATCH", "/projects/vpj", "vad", `{"defaultProductVersionId":"absent"}`, map[string]string{"If-Match": switched.etag}), 422, "VALIDATION_FAILED")
		// Restore a clean default for later groups.
		final := request("PATCH", "/projects/vpj", "vad", `{"defaultProductVersionId":null}`, map[string]string{"If-Match": request("GET", "/projects/vpj", "vad", "", nil).etag})
		want(final, 200, "")
	})

	t.Run("concurrent_writes_settle_exactly_once", func(t *testing.T) {
		seeded := createVersion("vkey-000000000012", "vpj", `{"key":"v4.1","name":"Racer"}`, "vad")
		want(seeded, 201, "")
		base := request("GET", "/versions/"+seeded.body["versionId"].(string), "vad", "", nil)
		want(base, 200, "")
		var wg sync.WaitGroup
		results := make([]liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = request("PATCH", "/versions/"+seeded.body["versionId"].(string), "vad", `{"status":"maintenance"}`, map[string]string{"If-Match": base.etag})
			}(i)
		}
		wg.Wait()
		codes := []int{results[0].status, results[1].status}
		if codes[0]+codes[1] != 200+412 {
			t.Fatalf("concurrent rename did not settle exactly once: %v", codes)
		}
		// Two distinct idempotency keys racing the same new key: one creation wins.
		racers := make([]liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				racers[i] = createVersion(fmt.Sprintf("vkey-00000000001%d", 3+i), "vpj", `{"key":"v4.2","name":"Racer Key"}`, "vad")
			}(i)
		}
		wg.Wait()
		statuses := []int{racers[0].status, racers[1].status}
		if statuses[0]+statuses[1] != 201+409 {
			t.Fatalf("duplicate key race did not settle once: %v", statuses)
		}
	})
}
