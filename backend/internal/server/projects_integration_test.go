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

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

type liveProjectResult struct {
	status  int
	body    map[string]any
	raw     []byte
	etag    string
	headers http.Header
}

func TestProjectsIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES ('oa','A'),('ob','B'),('empty','Empty');
 INSERT INTO users(id,display_name) VALUES ('alice','Alice'),('bob','Bob'),('orgadmin','Org Admin'),('editor','Editor'),('reviewer','Reviewer'),('viewer','Viewer'),('noorg','No Org'),('safety','Safety');
 INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ('oa','safety','viewer'),('oa','alice','administrator'),('oa','orgadmin','administrator'),('ob','bob','administrator'),('empty','alice','viewer'),('oa','editor','editor'),('oa','reviewer','reviewer'),('oa','viewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('a1','oa','Authorized One','en-US','m1'),('a2','oa','Authorized Two','en-US','m2'),('a3','oa','Hidden Same Org','en-US','m3'),('b1','ob','Hidden Other Org','en-US','m4');
 INSERT INTO project_memberships(project_id,user_id,role) VALUES ('a1','safety','administrator'),('a1','alice','administrator'),('a2','alice','viewer'),('b1','bob','administrator'),('a1','editor','editor'),('a1','reviewer','reviewer'),('a1','viewer','viewer'),('a1','noorg','administrator');`)
	tokens := map[string]string{}
	for i, user := range []string{"alice", "bob", "orgadmin", "editor", "reviewer", "viewer", "noorg"} {
		token := strings.Repeat(string(rune('a'+i)), 43)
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
		if e = json.Unmarshal(data, &decoded); e != nil {
			t.Fatalf("response %d: %s", response.StatusCode, data)
		}
		if response.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("missing no-store")
		}
		operation := "getProject"
		if strings.HasPrefix(path, "/projects?") {
			operation = "listProjects"
		} else if strings.Contains(path, "/search") {
			operation = "searchProject"
		} else if path == "/projects" && method == "POST" {
			operation = "createProject"
		} else if method == "PATCH" {
			operation = "updateProject"
		}
		if response.StatusCode < 500 || (operation == "searchProject" && response.StatusCode == 503) {
			// The Node runner validates EVERY captured live response against formal
			// OpenAPI, including closed errors and protocol headers. No bearer is logged.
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
			t.Fatalf("code %v want %s", r.body["code"], code)
		}
	}
	create := func(key, body, user string) liveProjectResult {
		return request("POST", "/projects", user, body, map[string]string{"Idempotency-Key": key})
	}
	t.Run("identity_scope_and_masking", func(t *testing.T) {
		want(request("GET", "/projects?organizationId=oa", "", "", nil), 401, "UNAUTHENTICATED")
		want(request("GET", "/projects?organizationId=oa", "alice", "", map[string]string{"Authorization": "Bearer bad"}), 401, "UNAUTHENTICATED")
		want(request("GET", "/projects?organizationId=oa", "alice", "", map[string]string{"X-User-Id": "bob", "X-Organization-Id": "ob"}), 200, "")
		for _, p := range []string{"/projects/b1", "/projects/a3", "/projects/absent"} {
			want(request("GET", p, "alice", "", nil), 404, "NOT_FOUND")
		}
		invisible := request("GET", "/projects/b1", "alice", "", nil)
		absent := request("GET", "/projects/absent", "alice", "", nil)
		delete(invisible.body, "traceId")
		delete(absent.body, "traceId")
		a, _ := json.Marshal(invisible.body)
		b, _ := json.Marshal(absent.body)
		if !bytes.Equal(a, b) {
			t.Fatal("absent/invisible differ")
		}
		for _, org := range []string{"ob", "absent"} {
			want(request("GET", "/projects?organizationId="+org, "alice", "", nil), 404, "NOT_FOUND")
		}
		want(request("GET", "/projects/a1", "bob", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/a1", "noorg", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/a1", "orgadmin", "", nil), 404, "NOT_FOUND")
		for _, u := range []string{"editor", "reviewer", "viewer"} {
			r := request("GET", "/projects/a1", u, "", nil)
			want(r, 200, "")
			if r.body["authorization"].(map[string]any)["role"] != u {
				t.Fatal("incorrect server role")
			}
			want(request("PATCH", "/projects/a1", u, `{"name":"Denied"}`, map[string]string{"If-Match": r.etag}), 403, "FORBIDDEN")
			want(create("deny-create-key-"+u, `{"organizationId":"oa","name":"Denied","defaultLocale":"en-US"}`, u), 403, "FORBIDDEN")
		}
		r := request("GET", "/projects?organizationId=oa", "alice", "", nil)
		want(r, 200, "")
		if len(r.body["items"].([]any)) != 2 || bytes.Contains(r.raw, []byte("Hidden")) || r.body["nextCursor"] != nil {
			t.Fatal("list leaks or duplicates")
		}
		for _, org := range []string{"empty"} {
			r = request("GET", "/projects?organizationId="+org, "alice", "", nil)
			want(r, 200, "")
			if len(r.body["items"].([]any)) != 0 {
				t.Fatal("empty org not empty")
			}
		}
		r = request("GET", "/projects?organizationId=oa", "orgadmin", "", nil)
		want(r, 200, "")
		if len(r.body["items"].([]any)) != 0 {
			t.Fatal("org role granted project access")
		}
		want(request("GET", "/projects/a1?organizationId=ob", "alice", "", nil), 400, "MALFORMED_REQUEST")
		want(request("GET", "/projects?organizationId=oa&organizationId=ob", "alice", "", nil), 400, "MALFORMED_REQUEST")
	})
	t.Run("create_blank_template_and_durable_idempotency", func(t *testing.T) {
		body := `{"organizationId":"oa","name":"Created","defaultLocale":"EN-us","template":"blank"}`
		r := create("create-project-key-0001", body, "alice")
		want(r, 201, "")
		id := r.body["projectId"].(string)
		if _, has := r.body["defaultProductVersionId"]; has || r.body["defaultLocale"] != "en-US" {
			t.Fatal("template defaults")
		}
		for _, k := range []string{"type", "projectType", "template"} {
			if _, exists := r.body[k]; exists {
				t.Fatal("permanent template type")
			}
		}
		if count("SELECT count(*) FROM spaces WHERE project_id='"+id+"'") != 0 {
			t.Fatal("blank fabricated content")
		}
		replay := create("create-project-key-0001", `{ "template":"blank", "defaultLocale":"EN-us", "name":"Created", "organizationId":"oa" }`, "alice")
		want(replay, 201, "")
		if !bytes.Equal(r.raw, replay.raw) || r.etag != replay.etag {
			t.Fatal("replay changed response")
		}
		want(create("create-project-key-0001", `{"organizationId":"oa","name":"Different","defaultLocale":"en-US","template":"blank"}`, "alice"), 409, "IDEMPOTENCY_KEY_REUSED")
		// Independent service instance reads durable success, with no process-local state.
		active = newHTTP()
		replay = create("create-project-key-0001", body, "alice")
		want(replay, 201, "")
		if !bytes.Equal(r.raw, replay.raw) {
			t.Fatal("instance replay differs")
		}
		got := request("GET", "/projects/"+id, "alice", "", nil)
		want(got, 200, "")
		want(request("PATCH", "/projects/"+id, "alice", `{"name":"Renamed"}`, map[string]string{"If-Match": got.etag}), 200, "")
		replay = create("create-project-key-0001", body, "alice")
		want(replay, 201, "")
		if !bytes.Equal(r.raw, replay.raw) {
			t.Fatal("replay not exact historical result")
		}
		// Template cannot be changed later; it never restricts normal settings updates.
		want(request("PATCH", "/projects/"+id, "alice", `{"template":"blank"}`, map[string]string{"If-Match": r.etag}), 422, "VALIDATION_FAILED")
		want(create("missing-org-key-0001", `{"organizationId":"ob","name":"Hidden","defaultLocale":"en-US"}`, "alice"), 404, "NOT_FOUND")
		// Same key is scoped to principal, not a global namespace.
		want(create("create-project-key-0001", `{"organizationId":"ob","name":"Bob","defaultLocale":"en-US"}`, "bob"), 201, "")
		exec("UPDATE projects SET lifecycle='archived' WHERE id=$1", id)
		want(create("create-project-key-0001", body, "alice"), 409, "ARCHIVED")
		exec("UPDATE projects SET lifecycle='active' WHERE id=$1", id)
		exec("INSERT INTO project_memberships VALUES($1,'safety','administrator')", id)
		exec("DELETE FROM project_memberships WHERE project_id=$1 AND user_id='alice'", id)
		want(create("create-project-key-0001", body, "alice"), 404, "NOT_FOUND")
		exec("INSERT INTO project_memberships VALUES($1,'alice','administrator')", id)
	})
	t.Run("conditional_updates_and_failure_atomicity", func(t *testing.T) {
		original := request("GET", "/projects/a1", "alice", "", nil)
		want(original, 200, "")
		want(request("PATCH", "/projects/a1", "alice", `{"name":"X"}`, nil), 428, "PRECONDITION_REQUIRED")
		for _, tag := range []string{"*", `W/"m"`, `"a","b"`} {
			want(request("PATCH", "/projects/a1", "alice", `{"name":"X"}`, map[string]string{"If-Match": tag}), 400, "MALFORMED_REQUEST")
		}
		other := request("GET", "/projects/a2", "alice", "", nil)
		want(request("PATCH", "/projects/a1", "alice", `{"name":"X"}`, map[string]string{"If-Match": other.etag}), 412, "RESOURCE_CONFLICT")
		viewer := request("GET", "/projects/a1", "viewer", "", nil)
		want(request("PATCH", "/projects/a1", "alice", `{"name":"X"}`, map[string]string{"If-Match": viewer.etag}), 412, "RESOURCE_CONFLICT")
		changed := request("PATCH", "/projects/a1", "alice", `{"name":"New name","defaultLocale":"zh-cn"}`, map[string]string{"If-Match": original.etag})
		want(changed, 200, "")
		if _, has := changed.body["defaultProductVersionId"]; has || changed.etag == original.etag || changed.body["defaultLocale"] != "zh-CN" {
			t.Fatal("update not reflected")
		}
		want(request("PATCH", "/projects/a1", "alice", `{"name":"Stale"}`, map[string]string{"If-Match": original.etag}), 412, "RESOURCE_CONFLICT")
		current := request("GET", "/projects/a1", "alice", "", nil)
		if _, has := current.body["defaultProductVersionId"]; has || current.etag != changed.etag {
			t.Fatal("unstable ETag or unexpected defaultProductVersionId")
		}
		exec("UPDATE projects SET lifecycle='archived' WHERE id='a1'")
		want(request("PATCH", "/projects/a1", "alice", `{"name":"No"}`, nil), 409, "ARCHIVED")
		want(request("PATCH", "/projects/a1", "viewer", `{"name":"No"}`, nil), 403, "FORBIDDEN")
		want(request("GET", "/projects/a1", "alice", "", nil), 200, "")
		exec("UPDATE projects SET lifecycle='active' WHERE id='a1'")
		before := count("SELECT count(*) FROM projects")
		exec(`CREATE FUNCTION reject_project_success() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test rollback'; END $$;
   CREATE TRIGGER test_failure BEFORE INSERT ON project_create_requests FOR EACH ROW EXECUTE FUNCTION reject_project_success();`)
		want(create("rollback-project-key-0001", `{"organizationId":"oa","name":"Rollback","defaultLocale":"en-US"}`, "alice"), 500, "INTERNAL_ERROR")
		exec("DROP TRIGGER test_failure ON project_create_requests; DROP FUNCTION reject_project_success()")
		if count("SELECT count(*) FROM projects") != before {
			t.Fatal("failed create left a project")
		}
		want(create("rollback-project-key-0001", `{"organizationId":"oa","name":"Rollback","defaultLocale":"en-US"}`, "alice"), 201, "")
	})
	t.Run("invalid_inputs_and_no_key_consumption", func(t *testing.T) {
		for _, body := range []string{`{}`, `{"organizationId":"oa","name":null,"defaultLocale":"en-US"}`, `{"organizationId":"oa","name":"","defaultLocale":"en-US"}`, `{"organizationId":"oa","name":"X","defaultLocale":"bad_locale"}`, `{"organizationId":"oa","name":"X","defaultLocale":"en-US","authorization":{"role":"administrator"}}`, `{"organizationId":"oa","name":"X","defaultLocale":"en-US","template":"invented"}`, `{"organizationId":"oa","name":"X","defaultLocale":"en-US","defaultProductVersionId":"v1"}`, `{"organizationId":"oa","name":"X","defaultLocale":"en-US","defaultProductVersionId":null}`} {
			want(create("validation-key-0001", body, "alice"), 422, "VALIDATION_FAILED")
		}
		want(create("validation-key-0001", `{"organizationId":"oa","name":"Valid","defaultLocale":"en-US"}`, "alice"), 201, "")
		for _, body := range []string{`{"name":null}`, `{}`, `{"organizationId":"ob"}`, `{"defaultProductVersionId":"v1"}`, `{"defaultProductVersionId":null}`} {
			current := request("GET", "/projects/a1", "alice", "", nil)
			want(request("PATCH", "/projects/a1", "alice", body, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		}
		want(create("", `{"organizationId":"oa","name":"X","defaultLocale":"en-US"}`, "alice"), 400, "MALFORMED_REQUEST")
		want(request("POST", "/projects", "alice", `{"organizationId":"oa"} trailing`, map[string]string{"Idempotency-Key": "malformed-key-001"}), 400, "MALFORMED_REQUEST")
		want(create("duplicate-json-key-001", `{"organizationId":"oa","organizationId":"ob","name":"X","defaultLocale":"en-US"}`, "alice"), 400, "MALFORMED_REQUEST")
		want(request("GET", "/projects?organizationId=oa&limit=0", "alice", "", nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/projects?organizationId=oa&cursor=tampered", "alice", "", nil), 400, "INVALID_CURSOR")
	})
	t.Run("retired_version_routes_unavailable", func(t *testing.T) {
		for _, tc := range []struct {
			method, path, body string
		}{
			{"GET", "/projects/a1/versions", ""},
			{"POST", "/projects/a1/versions", `{"key":"v1","name":"V1"}`},
			{"GET", "/versions/v1", ""},
			{"PATCH", "/versions/v1", `{"name":"Renamed"}`},
		} {
			req, e := http.NewRequest(tc.method, active.URL+"/api/v1"+tc.path, bytes.NewBufferString(tc.body))
			if e != nil {
				t.Fatal(e)
			}
			req.Header.Set("Authorization", "Bearer "+tokens["alice"])
			if tc.body != "" {
				req.Header.Set("Content-Type", "application/json")
			}
			resp, e := client.Do(req)
			if e != nil {
				t.Fatal(e)
			}
			_ = resp.Body.Close()
			if resp.StatusCode != http.StatusNotFound {
				t.Fatalf("%s %s returned %d, want 404", tc.method, tc.path, resp.StatusCode)
			}
		}
	})
	t.Run("snapshot_order_stability_binding_expiry_and_revocation", func(t *testing.T) {
		first := request("GET", "/projects?organizationId=oa&limit=1", "alice", "", nil)
		want(first, 200, "")
		cursor := first.body["nextCursor"].(string)
		// Keyset continuation stays ordered by ID without snapshot rows and reflects live DB mutations.
		exec("UPDATE projects SET name='Changed after snapshot',metadata_version='newer' WHERE id='a2'")
		second := request("GET", "/projects?organizationId=oa&limit=1&cursor="+cursor, "alice", "", nil)
		want(second, 200, "")
		if second.body["items"].([]any)[0].(map[string]any)["name"] != "Changed after snapshot" {
			t.Fatal("keyset continuation did not reflect live row state")
		}
		seen := map[string]bool{}
		page := first
		for {
			for _, item := range page.body["items"].([]any) {
				id := item.(map[string]any)["projectId"].(string)
				if seen[id] {
					t.Fatal("duplicate row")
				}
				seen[id] = true
			}
			next := page.body["nextCursor"]
			if next == nil {
				break
			}
			page = request("GET", "/projects?organizationId=oa&limit=1&cursor="+next.(string), "alice", "", nil)
			want(page, 200, "")
		}
		if !seen["a1"] || !seen["a2"] || seen["a3"] || seen["b1"] {
			t.Fatal("wrong keyset scope")
		}
		var snapExists bool
		if e := pool.QueryRow(context.Background(), "SELECT to_regclass('public.project_list_snapshots') IS NOT NULL").Scan(&snapExists); e != nil || snapExists {
			t.Fatalf("expected project_list_snapshots to be dropped by migration 0017, exists=%v (%v)", snapExists, e)
		}
		want(request("GET", "/projects?organizationId=oa&limit=2&cursor="+cursor, "alice", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects?organizationId=oa&limit=1&cursor="+cursor, "viewer", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects?organizationId=empty&limit=1&cursor="+cursor, "alice", "", nil), 400, "INVALID_CURSOR")
		shortSrv := httptest.NewServer(NewRouter(pool, core.New(pool).SetCursorTTL(10*time.Millisecond)))
		defer shortSrv.Close()
		shortReq, _ := http.NewRequest("GET", shortSrv.URL+"/api/v1/projects?organizationId=oa&limit=1", nil)
		shortReq.Header.Set("Authorization", "Bearer "+tokens["alice"])
		shortResp, e := client.Do(shortReq)
		if e != nil {
			t.Fatal(e)
		}
		var shortBody map[string]any
		_ = json.NewDecoder(shortResp.Body).Decode(&shortBody)
		_ = shortResp.Body.Close()
		expiredCursor := shortBody["nextCursor"].(string)
		time.Sleep(25 * time.Millisecond)
		want(request("GET", "/projects?organizationId=oa&limit=1&cursor="+expiredCursor, "alice", "", nil), 400, "INVALID_CURSOR")
		first = request("GET", "/projects?organizationId=oa&limit=1", "alice", "", nil)
		cursor = first.body["nextCursor"].(string)
		exec("DELETE FROM project_memberships WHERE project_id='a2' AND user_id='alice'")
		want(request("GET", "/projects?organizationId=oa&limit=1&cursor="+cursor, "alice", "", nil), 400, "INVALID_CURSOR")
		exec("INSERT INTO project_memberships VALUES('a2','alice','viewer')")
		want(request("GET", "/projects?organizationId=oa&limit=1&cursor="+cursor, "alice", "", nil), 400, "INVALID_CURSOR")
		exec("INSERT INTO project_memberships(project_id,user_id,role) SELECT id,'safety','administrator' FROM projects WHERE organization_id='oa' ON CONFLICT (project_id,user_id) DO NOTHING")
		exec("DELETE FROM organization_memberships WHERE organization_id='oa' AND user_id='alice'")
		want(request("GET", "/projects?organizationId=oa&limit=1&cursor="+cursor, "alice", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/a1", "alice", "", nil), 404, "NOT_FOUND")
		exec("INSERT INTO organization_memberships VALUES('oa','alice','administrator')")
	})
	t.Run("concurrent_writes_pending_and_create_deduplication", func(t *testing.T) {
		current := request("GET", "/projects/a1", "alice", "", nil)
		var results [2]liveProjectResult
		var wg sync.WaitGroup
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = request("PATCH", "/projects/a1", "alice", fmt.Sprintf(`{"name":"Concurrent %d"}`, i), map[string]string{"If-Match": current.etag})
			}(i)
		}
		wg.Wait()
		if !((results[0].status == 200 && results[1].status == 412) || (results[0].status == 412 && results[1].status == 200)) {
			t.Fatalf("concurrent updates: %+v", results)
		}
		tx, e := pool.Begin(ctx)
		if e != nil {
			t.Fatal(e)
		}
		var locked bool
		if e = tx.QueryRow(ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", "alice:pending-key-000001").Scan(&locked); e != nil || !locked {
			t.Fatal(e)
		}
		want(create("pending-key-000001", `{"organizationId":"oa","name":"Pending","defaultLocale":"en-US"}`, "alice"), 409, "IDEMPOTENCY_IN_PROGRESS")
		_ = tx.Rollback(ctx)
		before := count("SELECT count(*) FROM projects")
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = create("concurrent-create-key-001", `{"organizationId":"oa","name":"Concurrent Create","defaultLocale":"en-US"}`, "alice")
			}(i)
		}
		wg.Wait()
		if count("SELECT count(*) FROM projects") != before+1 {
			t.Fatal("duplicate create")
		}
		success := 0
		for _, r := range results {
			if r.status == 201 {
				success++
			} else {
				want(r, 409, "IDEMPOTENCY_IN_PROGRESS")
			}
		}
		if success == 0 {
			t.Fatal("no committed create")
		}
		want(create("concurrent-create-key-001", `{"organizationId":"oa","name":"Concurrent Create","defaultLocale":"en-US"}`, "alice"), 201, "")
		// Canonical JSON considers escaped and unescaped strings the same intent.
		want(create("escaped-json-key-001", `{"organizationId":"oa","name":"Plain","defaultLocale":"en-US"}`, "alice"), 201, "")
		want(create("escaped-json-key-001", `{"organizationId":"oa","name":"\u0050lain","defaultLocale":"en-US"}`, "alice"), 201, "")
	})
	t.Run("replay_refreshes_downgraded_authorization", func(t *testing.T) {
		body := `{"organizationId":"oa","name":"Replay Role","defaultLocale":"en-US"}`
		original := create("role-replay-key-00001", body, "alice")
		want(original, 201, "")
		id := original.body["projectId"].(string)
		exec("INSERT INTO project_memberships VALUES($1,'safety','administrator')", id)
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id=$1 AND user_id='alice'", id)
		replayed := create("role-replay-key-00001", body, "alice")
		want(replayed, 201, "")
		if replayed.body["authorization"].(map[string]any)["role"] != "viewer" || replayed.etag == original.etag {
			t.Fatal("replay exposed old administrator representation")
		}
		exec("UPDATE project_memberships SET role='administrator' WHERE project_id=$1 AND user_id='alice'", id)
	})
	t.Run("credential_revocation_expiry_and_generation_etag", func(t *testing.T) {
		before := request("GET", "/projects/a1", "alice", "", nil)
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id='a1' AND user_id='alice'")
		after := request("GET", "/projects/a1", "alice", "", nil)
		want(after, 200, "")
		if before.etag == after.etag {
			t.Fatal("represented authorization did not change ETag")
		}
		want(request("PATCH", "/projects/a1", "alice", `{"name":"Denied"}`, map[string]string{"If-Match": before.etag}), 403, "FORBIDDEN")
		exec("UPDATE project_memberships SET role='administrator' WHERE project_id='a1' AND user_id='alice'")
		exec("UPDATE identity_credentials SET revoked_at=clock_timestamp() WHERE user_id='alice'")
		want(request("GET", "/projects/a1", "alice", "", nil), 401, "UNAUTHENTICATED")
		exec("UPDATE identity_credentials SET revoked_at=NULL,expires_at=clock_timestamp()-interval '1 second' WHERE user_id='alice'")
		want(request("GET", "/projects/a1", "alice", "", nil), 401, "UNAUTHENTICATED")
		exec("UPDATE identity_credentials SET expires_at=clock_timestamp()+interval '1 day' WHERE user_id='alice'")
		// Administrative DB attempts to reparent a project are also rejected.
		if _, e := pool.Exec(ctx, "UPDATE projects SET organization_id='ob' WHERE id='a1'"); e == nil {
			t.Fatal("reparenting accepted")
		}
		var zero int
		if e := pool.QueryRow(ctx, "SELECT count(*) FROM projects WHERE id='a1' AND organization_id='oa'").Scan(&zero); e != nil || zero != 1 {
			t.Fatal("scope changed")
		}
		var noRows string
		if e := pool.QueryRow(ctx, "SELECT token_hash FROM identity_credentials WHERE token_hash=$1", tokens["alice"]).Scan(&noRows); e != pgx.ErrNoRows {
			t.Fatal("raw credential stored")
		}
	})
	t.Run("search_project_contract_and_boundary", func(t *testing.T) {
		want(request("GET", "/projects/non-existent-proj/search?q=test", "alice", "", nil), 404, "NOT_FOUND")
		resp := request("GET", "/projects/a1/search?q=test", "alice", "", nil)
		if resp.status != 503 && resp.status != 200 {
			t.Fatalf("unexpected search status %d: %s", resp.status, resp.raw)
		}
	})
}
