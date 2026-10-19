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

// TestSpacesIntegration exercises the P1-T002 Space lifecycle and the
// Project/Space archive write freeze against real PostgreSQL over real HTTP.
func TestSpacesIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('so','Space Org'),('sx','Foreign Org');
 INSERT INTO users(id,display_name) VALUES('saw','Space Admin'),('sv','Viewer'),('se','Editor'),('sorg','Org Only'),('sfx','Foreign'),('sg','Grantee');
 INSERT INTO organization_memberships VALUES('so','saw','administrator'),('so','sv','viewer'),('so','se','editor'),('so','sorg','administrator'),('so','sg','viewer'),('sx','sfx','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('spj','so','Space Project','en','sm1'),('spj2','so','Second','en','sm2'),('spja','so','To Archive','en','sm3'),('spfx','sx','Foreign','en','sm4');
 INSERT INTO project_memberships VALUES('spj','saw','administrator'),('spj','sv','viewer'),('spj','se','editor'),('spj','sg','viewer'),('spj2','saw','administrator'),('spja','saw','administrator'),('spfx','sfx','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('spa','spj','Guides'),('spb','spj','Internal Only'),('spc','spj2','Other Project'),('spf','spfx','Foreign Space'),('spd','spj','Data Holder');
 UPDATE spaces SET permission_mode='restricted' WHERE id='spb';
 INSERT INTO space_role_grants VALUES('spb','sv','viewer'),('spb','sg','editor');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('spd1','spj','spd','d1');
 INSERT INTO document_variants VALUES('spd1','en','draft',NULL,NULL);
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES('spd1','en',1,'dw1','Approved guide','Public','[]'::jsonb,'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"fixed"}]}]}'::jsonb);
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='spd1';`)
	tokens := map[string]string{}
	for i, user := range []string{"saw", "sv", "se", "sorg", "sfx", "sg"} {
		token := strings.Repeat(string(rune('a'+i+7)), 43)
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
		operation := "getSpace"
		route := path
		if i := strings.IndexByte(path, '?'); i >= 0 {
			route = path[:i]
		}
		switch {
		case strings.HasSuffix(route, "/archive") && strings.HasPrefix(route, "/projects/"):
			operation = "archiveProject"
		case strings.HasSuffix(route, "/archive"):
			operation = "archiveSpace"
		case strings.HasSuffix(route, "/spaces"):
			if method == "GET" {
				operation = "listSpaces"
			} else {
				operation = "createSpace"
			}
		case strings.HasPrefix(route, "/spaces/") && method == "PATCH":
			operation = "updateSpace"
		case strings.HasPrefix(route, "/documents/") && strings.Contains(route, "/draft"):
			operation = "saveWorkingCopy"
		case strings.HasSuffix(route, "/permissions"):
			if method == "PUT" {
				operation = "updatePermissions"
			} else {
				operation = "getPermissions"
			}
		case strings.HasPrefix(route, "/projects/") && method == "PATCH":
			operation = "updateProject"
		case strings.HasPrefix(route, "/projects"):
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
	create := func(key, project, body, user string) liveProjectResult {
		return request("POST", "/projects/"+project+"/spaces", user, body, map[string]string{"Idempotency-Key": key})
	}
	archive := func(kind, id, key, user string) liveProjectResult {
		return request("POST", "/"+kind+"/"+id+"/archive", user, "", map[string]string{"Idempotency-Key": key})
	}

	t.Run("visibility_masking_and_role_labels", func(t *testing.T) {
		want(request("GET", "/spaces/spa", "", "", nil), 401, "UNAUTHENTICATED")
		for _, target := range []string{"/spaces/spf", "/spaces/absent"} {
			want(request("GET", target, "saw", "", nil), 404, "NOT_FOUND")
		}
		invisible := request("GET", "/spaces/spf", "saw", "", nil)
		absent := request("GET", "/spaces/absent", "saw", "", nil)
		delete(invisible.body, "traceId")
		delete(absent.body, "traceId")
		a, _ := json.Marshal(invisible.body)
		b, _ := json.Marshal(absent.body)
		if !bytes.Equal(a, b) {
			t.Fatal("absent/invisible differ")
		}
		// Organization role alone never admits; grant without Project membership neither.
		want(request("GET", "/spaces/spa", "sorg", "", nil), 404, "NOT_FOUND")
		exec("INSERT INTO space_role_grants VALUES('spa','sorg','administrator')")
		want(request("GET", "/spaces/spa", "sorg", "", nil), 404, "NOT_FOUND")
		exec("DELETE FROM space_role_grants WHERE space_id='spa' AND user_id='sorg'")
		// Restricted Space: hidden from ordinary members, visible via direct grant.
		want(request("GET", "/spaces/spb", "se", "", nil), 404, "NOT_FOUND")
		r := request("GET", "/spaces/spb", "sv", "", nil)
		want(r, 200, "")
		if r.body["authorization"].(map[string]any)["role"] != "viewer" {
			t.Fatal("grant role not represented")
		}
		// Viewer member + editor grant: the chain maximum labels the union.
		r = request("GET", "/spaces/spb", "sg", "", nil)
		want(r, 200, "")
		if r.body["authorization"].(map[string]any)["role"] != "editor" {
			t.Fatal("supplemented role not the highest applicable source")
		}
		r = request("GET", "/spaces/spa", "sv", "", nil)
		want(r, 200, "")
		if r.body["authorization"].(map[string]any)["role"] != "viewer" || r.body["authorization"].(map[string]any)["projectId"] != "spj" {
			t.Fatal("inherited role or owner Project wrong")
		}
		want(request("GET", "/spaces/spa?extra=1", "sv", "", nil), 400, "MALFORMED_REQUEST")
		want(request("GET", "/spaces/bad id", "sv", "", nil), 422, "VALIDATION_FAILED")
	})

	t.Run("permission_filtered_listing_and_cursors", func(t *testing.T) {
		first := request("GET", "/projects/spj/spaces?limit=2", "sv", "", nil)
		want(first, 200, "")
		items := first.body["items"].([]any)
		if len(items) != 2 {
			t.Fatalf("unexpected page size: %s", first.raw)
		}
		ids := []string{items[0].(map[string]any)["spaceId"].(string), items[1].(map[string]any)["spaceId"].(string)}
		// spb (restricted, sv has a grant) and spa sort before spd; se must not
		// see restricted spb at all.
		if ids[0] != "spa" || ids[1] != "spb" {
			t.Fatalf("order/scope wrong: %v", ids)
		}
		editorList := request("GET", "/projects/spj/spaces", "se", "", nil)
		want(editorList, 200, "")
		for _, item := range editorList.body["items"].([]any) {
			if item.(map[string]any)["spaceId"] == "spb" {
				t.Fatal("restricted Space leaked to ordinary member")
			}
		}
		if bytes.Contains(editorList.raw, []byte("Internal Only")) {
			t.Fatal("restricted title leaked")
		}
		cursor := first.body["nextCursor"].(string)
		second := request("GET", "/projects/spj/spaces?limit=2&cursor="+cursor, "sv", "", nil)
		want(second, 200, "")
		if second.body["items"].([]any)[0].(map[string]any)["spaceId"] != "spd" || second.body["nextCursor"] != nil {
			t.Fatal("continuation wrong")
		}
		// Snapshot stays fixed when a new Space appears mid-traversal.
		exec("INSERT INTO spaces(id,project_id,name) VALUES('spnew','spj','Later')")
		frozen := request("GET", "/projects/spj/spaces?limit=2&cursor="+cursor, "sv", "", nil)
		want(frozen, 200, "")
		if len(frozen.body["items"].([]any)) != 1 || frozen.body["items"].([]any)[0].(map[string]any)["spaceId"] != "spd" {
			t.Fatal("snapshot moved")
		}
		want(request("GET", "/projects/spj/spaces?limit=1&cursor="+cursor, "sv", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/spj/spaces?limit=2&cursor="+cursor, "se", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/spj2/spaces?limit=2&cursor="+cursor, "saw", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/spj/spaces?limit=2&cursor=tampered", "sv", "", nil), 400, "INVALID_CURSOR")
		exec("UPDATE space_list_snapshots SET expires_at=clock_timestamp()-interval '1 second' WHERE handle=$1", cursor)
		want(request("GET", "/projects/spj/spaces?limit=2&cursor="+cursor, "sv", "", nil), 400, "INVALID_CURSOR")
		// Permission mutations invalidate the generation binding, including revoke/regrant.
		page := request("GET", "/projects/spj/spaces?limit=1", "saw", "", nil)
		want(page, 200, "")
		handle := page.body["nextCursor"].(string)
		exec("UPDATE space_role_grants SET role='viewer' WHERE space_id='spb' AND user_id='sg'")
		want(request("GET", "/projects/spj/spaces?limit=1&cursor="+handle, "saw", "", nil), 400, "INVALID_CURSOR")
		exec("UPDATE space_role_grants SET role='editor' WHERE space_id='spb' AND user_id='sg'")
		want(request("GET", "/projects/spj/spaces?limit=1&cursor="+handle, "saw", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/spj/spaces", "sorg", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/absent/spaces", "saw", "", nil), 404, "NOT_FOUND")
		empty := request("GET", "/projects/spj2/spaces", "saw", "", nil)
		want(empty, 200, "")
		if len(empty.body["items"].([]any)) != 1 || empty.body["items"].([]any)[0].(map[string]any)["spaceId"] != "spc" {
			t.Fatal("other project listing wrong")
		}
		exec("DELETE FROM spaces WHERE id='spnew'")
	})

	t.Run("create_deduplication_and_atomicity", func(t *testing.T) {
		body := `{"name":"Created Space"}`
		r := create("space-create-key-001", "spj", body, "saw")
		want(r, 201, "")
		if r.body["projectId"] != "spj" || r.etag == "" || !strings.HasPrefix(r.body["spaceId"].(string), "s_") {
			t.Fatal("owner or ETag missing")
		}
		replay := create("space-create-key-001", "spj", `{ "name" : "Created Space" }`, "saw")
		want(replay, 201, "")
		if !bytes.Equal(r.raw, replay.raw) || r.etag != replay.etag {
			t.Fatal("replay changed response")
		}
		want(create("space-create-key-001", "spj", `{"name":"Different"}`, "saw"), 409, "IDEMPOTENCY_KEY_REUSED")
		// Same key on a different target path is a different intent slot.
		want(create("space-create-key-001", "spj2", body, "saw"), 201, "")
		active = newHTTP()
		replay = create("space-create-key-001", "spj", body, "saw")
		want(replay, 201, "")
		if !bytes.Equal(r.raw, replay.raw) {
			t.Fatal("instance replay differs")
		}
		for _, user := range []string{"sv", "se", "sorg"} {
			want(create("deny-space-key-"+user, "spj", body, user), userRoleStatus(user), userDenyCode(user))
		}
		for _, invalid := range []string{`{}`, `{"name":""}`, `{"name":null}`, `{"name":"X","audience":"Public"}`, `{"name":"X","lifecycle":"archived"}`} {
			want(create("space-invalid-key-001", "spj", invalid, "saw"), 422, "VALIDATION_FAILED")
		}
		want(create("space-invalid-key-001", "spj", body, "saw"), 201, "")
		want(create("", "spj", body, "saw"), 400, "MALFORMED_REQUEST")
		want(create("space-invalid-key-002", "spj", body, "saw"), 201, "")
		exec("UPDATE projects SET lifecycle='archived' WHERE id='spj2'")
		want(create("space-archived-key-001", "spj2", body, "saw"), 409, "ARCHIVED")
		exec("UPDATE projects SET lifecycle='active' WHERE id='spj2'")
		// Replay rechecks authorization: a demoted creator loses the right to
		// see the recorded success again.
		want(create("space-role-key-001", "spj", body, "saw"), 201, "")
		exec("UPDATE project_memberships SET role='administrator' WHERE project_id='spj' AND user_id='se'")
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id='spj' AND user_id='saw'")
		want(create("space-role-key-001", "spj", body, "saw"), 403, "FORBIDDEN")
		exec("UPDATE project_memberships SET role='administrator' WHERE project_id='spj' AND user_id='saw'")
		exec("UPDATE project_memberships SET role='editor' WHERE project_id='spj' AND user_id='se'")
		before := count("SELECT count(*) FROM spaces WHERE project_id='spj'")
		exec(`CREATE FUNCTION reject_space_success() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test rollback'; END $$;
   CREATE TRIGGER test_space_failure BEFORE INSERT ON space_create_requests FOR EACH ROW EXECUTE FUNCTION reject_space_success();`)
		want(create("space-rollback-key-001", "spj", body, "saw"), 500, "INTERNAL_ERROR")
		exec("DROP TRIGGER test_space_failure ON space_create_requests; DROP FUNCTION reject_space_success()")
		if count("SELECT count(*) FROM spaces WHERE project_id='spj'") != before {
			t.Fatal("failed create left a space")
		}
		want(create("space-rollback-key-001", "spj", body, "saw"), 201, "")
		// Concurrent same-intent creates leave exactly one durable space; each
		// response is either the recorded success or the pending rejection.
		spacesBefore := count("SELECT count(*) FROM spaces WHERE project_id='spj'")
		var results [2]liveProjectResult
		var wg sync.WaitGroup
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = create("space-concurrent-key-01", "spj", body, "saw")
			}(i)
		}
		wg.Wait()
		if count("SELECT count(*) FROM spaces WHERE project_id='spj'") != spacesBefore+1 {
			t.Fatal("duplicate space create")
		}
		var first []byte
		for _, res := range results {
			if res.status == 201 {
				if first == nil {
					first = res.raw
				} else if !bytes.Equal(first, res.raw) {
					t.Fatal("committed create responses differ")
				}
			} else {
				want(res, 409, "IDEMPOTENCY_IN_PROGRESS")
			}
		}
		if first == nil {
			t.Fatal("no committed create")
		}
	})

	t.Run("conditional_rename_and_concurrency", func(t *testing.T) {
		current := request("GET", "/spaces/spa", "saw", "", nil)
		want(current, 200, "")
		want(request("PATCH", "/spaces/spa", "saw", `{"name":"X"}`, nil), 428, "PRECONDITION_REQUIRED")
		for _, tag := range []string{"*", `W/"m"`, `"a","b"`} {
			want(request("PATCH", "/spaces/spa", "saw", `{"name":"X"}`, map[string]string{"If-Match": tag}), 400, "MALFORMED_REQUEST")
		}
		other := request("GET", "/spaces/spd", "saw", "", nil)
		want(request("PATCH", "/spaces/spa", "saw", `{"name":"X"}`, map[string]string{"If-Match": other.etag}), 412, "RESOURCE_CONFLICT")
		viewerTag := request("GET", "/spaces/spa", "sv", "", nil)
		want(request("PATCH", "/spaces/spa", "saw", `{"name":"X"}`, map[string]string{"If-Match": viewerTag.etag}), 412, "RESOURCE_CONFLICT")
		want(request("PATCH", "/spaces/spa", "sv", `{"name":"X"}`, map[string]string{"If-Match": viewerTag.etag}), 403, "FORBIDDEN")
		// Space direct administrators never gain settings governance.
		exec("INSERT INTO space_role_grants VALUES('spa','se','administrator')")
		want(request("PATCH", "/spaces/spa", "se", `{"name":"X"}`, map[string]string{"If-Match": current.etag}), 403, "FORBIDDEN")
		exec("DELETE FROM space_role_grants WHERE space_id='spa' AND user_id='se'")
		changed := request("PATCH", "/spaces/spa", "saw", `{"name":"Renamed Guides"}`, map[string]string{"If-Match": current.etag})
		want(changed, 200, "")
		if changed.etag == current.etag || changed.body["name"] != "Renamed Guides" {
			t.Fatal("rename not reflected")
		}
		want(request("PATCH", "/spaces/spa", "saw", `{"name":"Stale"}`, map[string]string{"If-Match": current.etag}), 412, "RESOURCE_CONFLICT")
		var results [2]liveProjectResult
		var wg sync.WaitGroup
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = request("PATCH", "/spaces/spa", "saw", fmt.Sprintf(`{"name":"Concurrent %d"}`, i), map[string]string{"If-Match": changed.etag})
			}(i)
		}
		wg.Wait()
		if !((results[0].status == 200 && results[1].status == 412) || (results[0].status == 412 && results[1].status == 200)) {
			t.Fatalf("concurrent renames: %+v", results)
		}
		var project string
		if err := pool.QueryRow(ctx, "SELECT project_id FROM spaces WHERE id='spa'").Scan(&project); err != nil || project != "spj" {
			t.Fatal("space reparented", err)
		}
	})

	t.Run("space_archive_freeze_and_preservation", func(t *testing.T) {
		revisions := count("SELECT count(*) FROM document_revisions")
		approved := count("SELECT count(*) FROM document_variants WHERE approved_revision=1")
		tag := request("GET", "/spaces/spd", "saw", "", nil)
		want(tag, 200, "")
		want(request("POST", "/spaces/spd/archive", "sv", "", map[string]string{"Idempotency-Key": "space-archive-key-01"}), 403, "FORBIDDEN")
		want(request("POST", "/spaces/spd/archive", "saw", "", nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/spaces/spd/archive", "saw", `{}`, map[string]string{"Idempotency-Key": "space-archive-key-01"}), 400, "MALFORMED_REQUEST")
		archived := archive("spaces", "spd", "space-archive-key-01", "saw")
		want(archived, 200, "")
		if archived.body["lifecycle"] != "archived" || archived.etag == tag.etag {
			t.Fatal("archive not reflected")
		}
		// Repeating the command is an authorized no-op with a stable representation.
		repeat := archive("spaces", "spd", "space-archive-key-02", "saw")
		want(repeat, 200, "")
		if !bytes.Equal(archived.raw, repeat.raw) || archived.etag != repeat.etag {
			t.Fatal("no-op archive was not stable")
		}
		replay := archive("spaces", "spd", "space-archive-key-01", "saw")
		want(replay, 200, "")
		if !bytes.Equal(archived.raw, replay.raw) {
			t.Fatal("archive replay changed response")
		}
		// Archived Space: readable, frozen for writes, including still-501 business routes.
		want(request("GET", "/spaces/spd", "saw", "", nil), 200, "")
		current := request("GET", "/spaces/spd", "saw", "", nil)
		want(request("PATCH", "/spaces/spd", "saw", `{"name":"No"}`, map[string]string{"If-Match": current.etag}), 409, "ARCHIVED")
		want(request("PUT", "/documents/spd1/draft?locale=en", "saw", `{}`, nil), 409, "ARCHIVED")
		want(archive("spaces", "spd", "space-archive-key-03", "saw"), 200, "")
		if count("SELECT count(*) FROM document_revisions") != revisions || count("SELECT count(*) FROM document_variants WHERE approved_revision=1") != approved {
			t.Fatal("archived state rewrote approved history")
		}
		var title string
		if err := pool.QueryRow(ctx, "SELECT title FROM document_revisions WHERE document_id='spd1' AND locale='en' AND revision_no=1").Scan(&title); err != nil || title != "Approved guide" {
			t.Fatal("approved revision mutated", err)
		}
	})

	t.Run("project_archive_freeze_and_boundary", func(t *testing.T) {
		archived := archive("projects", "spja", "project-archive-key-1", "saw")
		want(archived, 200, "")
		if archived.body["lifecycle"] != "archived" {
			t.Fatal("project archive not reflected")
		}
		repeat := archive("projects", "spja", "project-archive-key-2", "saw")
		want(repeat, 200, "")
		if !bytes.Equal(archived.raw, repeat.raw) {
			t.Fatal("project archive no-op unstable")
		}
		want(request("GET", "/projects/spja", "saw", "", nil), 200, "")
		projectTag := request("GET", "/projects/spja", "saw", "", nil)
		want(request("PATCH", "/projects/spja", "saw", `{"name":"No"}`, map[string]string{"If-Match": projectTag.etag}), 409, "ARCHIVED")
		want(create("frozen-project-key-001", "spja", `{"name":"Frozen"}`, "saw"), 409, "ARCHIVED")
		exec("INSERT INTO spaces(id,project_id,name) VALUES('spja1','spja','Inside Archived')")
		want(archive("spaces", "spja1", "frozen-space-key-02", "saw"), 409, "ARCHIVED")
		inside := request("GET", "/spaces/spja1", "saw", "", nil)
		want(inside, 200, "")
		want(request("PATCH", "/spaces/spja1", "saw", `{"name":"No"}`, map[string]string{"If-Match": inside.etag}), 409, "ARCHIVED")
		want(request("GET", "/projects/spja/spaces", "saw", "", nil), 200, "")
		want(request("GET", "/projects/spja/permissions", "saw", "", nil), 200, "")
		want(request("PUT", "/projects/spja/permissions?spaceId=spja1", "saw", `{"userId":"saw","role":"viewer"}`, nil), 409, "ARCHIVED")
	})

	t.Run("cross_project_and_revocation", func(t *testing.T) {
		// A Project administrator governs only that Project's Spaces.
		want(request("GET", "/spaces/spc", "saw", "", nil), 200, "")
		tag := request("GET", "/spaces/spc", "saw", "", nil)
		exec("INSERT INTO project_memberships VALUES('spj2','se','editor')")
		want(request("PATCH", "/spaces/spc", "se", `{"name":"Hijack"}`, map[string]string{"If-Match": tag.etag}), 403, "FORBIDDEN")
		want(archive("spaces", "spc", "cross-project-key-01", "se"), 403, "FORBIDDEN")
		want(request("GET", "/spaces/spf", "sfx", "", nil), 200, "")
		foreignTag := request("GET", "/spaces/spf", "sfx", "", nil)
		want(request("PATCH", "/spaces/spf", "saw", `{"name":"Hijack"}`, map[string]string{"If-Match": foreignTag.etag}), 404, "NOT_FOUND")
		// Credential revocation applies to the new routes unchanged.
		exec("UPDATE identity_credentials SET revoked_at=clock_timestamp() WHERE user_id='sg'")
		want(request("GET", "/spaces/spb", "sg", "", nil), 401, "UNAUTHENTICATED")
	})
}

func userRoleStatus(user string) int {
	if user == "sorg" {
		return 404
	}
	return 403
}

func userDenyCode(user string) string {
	if user == "sorg" {
		return "NOT_FOUND"
	}
	return "FORBIDDEN"
}
