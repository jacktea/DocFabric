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
	"reflect"
	"regexp"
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
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES('spd1','en',1,'dw1','Approved guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"fixed"}]}]}'::jsonb);
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='spd1';`)
	tokens := map[string]string{"historical": "legacy-space-upgrade-" + strings.Repeat("h", 30)}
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
		if response.StatusCode != 501 && response.StatusCode != 204 {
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
		case method == "DELETE" && strings.HasPrefix(route, "/organizations/"):
			operation = "removeOrganizationMember"
		case strings.HasSuffix(route, "/space-owner-candidates"):
			operation = "listSpaceOwnerCandidates"
		case strings.HasPrefix(route, "/spaces/") && strings.HasSuffix(route, "/documents"):
			operation = "createDocument"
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
			input := map[string]any{"headers": h, "body": decoded}
			if response.StatusCode == 204 {
				delete(h, "content-type")
				input["body"] = nil
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": input})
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
		// Keyset continuation reflects live spaces added after the cursor without duplicating prior pages or touching snapshots.
		exec("INSERT INTO spaces(id,project_id,name) VALUES('spnew','spj','Later')")
		liveNext := request("GET", "/projects/spj/spaces?limit=2&cursor="+cursor, "sv", "", nil)
		want(liveNext, 200, "")
		if len(liveNext.body["items"].([]any)) != 2 || liveNext.body["items"].([]any)[0].(map[string]any)["spaceId"] != "spd" || liveNext.body["items"].([]any)[1].(map[string]any)["spaceId"] != "spnew" {
			t.Fatal("keyset continuation did not reflect live order", liveNext.body)
		}
		var spaceSnapExists bool
		if e := pool.QueryRow(context.Background(), "SELECT to_regclass('public.space_list_snapshots') IS NOT NULL").Scan(&spaceSnapExists); e != nil || spaceSnapExists {
			t.Fatalf("expected space_list_snapshots to be dropped by migration 0017, exists=%v (%v)", spaceSnapExists, e)
		}
		want(request("GET", "/projects/spj/spaces?limit=1&cursor="+cursor, "sv", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/spj/spaces?limit=2&cursor="+cursor, "se", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/spj2/spaces?limit=2&cursor="+cursor, "saw", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/spj/spaces?limit=2&cursor=tampered", "sv", "", nil), 400, "INVALID_CURSOR")
		shortSrv := httptest.NewServer(NewRouter(pool, core.New(pool).SetCursorTTL(10*time.Millisecond)))
		defer shortSrv.Close()
		shortReq, _ := http.NewRequest("GET", shortSrv.URL+"/api/v1/projects/spj/spaces?limit=2", nil)
		shortReq.Header.Set("Authorization", "Bearer "+tokens["sv"])
		shortResp, e := client.Do(shortReq)
		if e != nil {
			t.Fatal(e)
		}
		var shortBody map[string]any
		_ = json.NewDecoder(shortResp.Body).Decode(&shortBody)
		_ = shortResp.Body.Close()
		expiredCursor := shortBody["nextCursor"].(string)
		time.Sleep(25 * time.Millisecond)
		want(request("GET", "/projects/spj/spaces?limit=2&cursor="+expiredCursor, "sv", "", nil), 400, "INVALID_CURSOR")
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
	t.Run("P2-T050_S01_S02_metadata_persistence_replay_and_updates", func(t *testing.T) {
		exec(`INSERT INTO users(id,display_name) VALUES('smreview','Reviewer'),('smteam','Inherited Maintainer'),('smdisabled','Disabled Maintainer');
 INSERT INTO organization_memberships VALUES('so','smreview','viewer'),('so','smteam','viewer'),('so','smdisabled','viewer');
 INSERT INTO project_memberships VALUES('spj','smreview','reviewer'),('spj','smdisabled','viewer');
 INSERT INTO teams(id,organization_id,name,metadata_version) VALUES
 ('sm-maintenance','so','Maintenance','tm1'),('sm-access','so','Access','tm2'),('sm-access-extra','so','Extra access','tm3'),('sm-foreign','sx','Foreign','tm4');
 INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES ('sm-access','so','smteam'),('sm-access-extra','so','smteam');
 INSERT INTO project_team_role_grants(project_id,organization_id,team_id,role) VALUES ('spj','so','sm-access','viewer');`)
		for user, character := range map[string]string{"smteam": "z", "smreview": "y"} {
			tokens[user] = "space-metadata-" + strings.Repeat(character, 43)
			hash := sha256.Sum256([]byte(tokens[user]))
			exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
		}

		body := `{"name":"  中文知识空间　","slug":"maintenance-guide","description":"运行说明 < 2","defaultAudience":"Internal","defaultLocale":"zh-cn","ownerUserId":"smteam","ownerTeamId":"sm-maintenance"}`
		created := create("metadata-create-full-01", "spj", body, "saw")
		want(created, 201, "")
		id := created.body["spaceId"].(string)
		path := "/spaces/" + id
		for key, expected := range map[string]any{
			"name": "中文知识空间", "slug": "maintenance-guide", "description": "运行说明 < 2", "defaultAudience": "Internal",
			"defaultLocale": "zh-CN", "ownerUserId": "smteam", "ownerTeamId": "sm-maintenance",
		} {
			if created.body[key] != expected {
				t.Fatalf("%s = %v, want %v", key, created.body[key], expected)
			}
		}
		reordered := `{"ownerTeamId":"sm-maintenance","ownerUserId":"smteam","defaultLocale":"zh-cn","defaultAudience":"Internal","description":"运行说明 < 2","slug":"maintenance-guide","name":"  中文知识空间　"}`
		replay := create("metadata-create-full-01", "spj", reordered, "saw")
		want(replay, 201, "")
		if !bytes.Equal(replay.raw, created.raw) || replay.etag != created.etag {
			t.Fatal("metadata replay changed")
		}
		for _, change := range []struct{ from, to string }{
			{"maintenance-guide", "other-guide"}, {"运行说明", "其他说明"}, {"Internal", "Public"},
			{"zh-cn", "fr"}, {"smteam", "sfx"}, {"sm-maintenance", "sm-foreign"},
		} {
			want(create("metadata-create-full-01", "spj", strings.Replace(body, change.from, change.to, 1), "saw"), 409, "IDEMPOTENCY_KEY_REUSED")
		}
		list := request("GET", "/projects/spj/spaces?limit=100", "saw", "", nil)
		want(list, 200, "")
		found := false
		for _, item := range list.body["items"].([]any) {
			found = found || reflect.DeepEqual(item, created.body)
		}
		if !found {
			t.Fatal("list omitted persisted metadata")
		}
		get := request("GET", path, "saw", "", nil)
		want(get, 200, "")
		if !bytes.Equal(get.raw, created.raw) || get.etag != created.etag {
			t.Fatal("detail differs from persisted response")
		}
		document := request("POST", path+"/documents", "saw",
			`{"locale":"en","title":"Explicit selection","audience":"Public","body":{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Explicit"}]}]}}`, map[string]string{"Idempotency-Key": "metadata-explicit-document"})
		want(document, 201, "")
		documentID := document.body["documentId"].(string)
		if count("SELECT count(*) FROM document_working_copies WHERE document_id='"+documentID+"' AND locale='en' AND audience='Public'") != 1 {
			t.Fatal("Space defaults overwrote explicit document input")
		}

		automatic := create("metadata-empty-slug-01", "spj", `{"name":"自动标识","slug":"","description":"　"}`, "saw")
		want(automatic, 201, "")
		if !regexp.MustCompile(`^space-[0-9a-f]{12,58}$`).MatchString(automatic.body["slug"].(string)) ||
			automatic.body["description"] != "" || automatic.body["defaultAudience"] != "Customer" ||
			automatic.body["defaultLocale"] != nil || automatic.body["ownerTeamId"] != nil || automatic.body["ownerUserId"] != nil {
			t.Fatalf("unexpected automatic defaults: %s", automatic.raw)
		}
		want(create("metadata-occupied-slug-01", "spj2", `{"name":"Other Project","slug":"maintenance-guide"}`, "saw"), 201, "")
		for _, invalid := range []string{
			`{"name":"　"}`, `{"name":"Null","slug":null}`, `{"name":"Bad","slug":"a--b"}`, `{"name":"Short","slug":"ab"}`,
			`{"name":"Locale","defaultLocale":"en_US"}`, `{"name":"Audience","defaultAudience":null}`,
			`{"name":"Description","description":null}`, `{"name":"NUL","description":"\u0000"}`,
			`{"name":"Long","description":"` + strings.Repeat("界", 2001) + `"}`,
		} {
			want(create("metadata-invalid-body-01", "spj", invalid, "saw"), 422, "VALIDATION_FAILED")
		}
		want(create("metadata-invalid-body-01", "spj", `{"name":"Boundary","description":"`+strings.Repeat("界", 2000)+`","slug":"`+strings.Repeat("a", 64)+`"}`, "saw"), 201, "")

		var results [2]liveProjectResult
		var wg sync.WaitGroup
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = create(fmt.Sprintf("metadata-slug-race-%d", i), "spj", `{"name":"Slug race","slug":"concurrent-key"}`, "saw")
			}(i)
		}
		wg.Wait()
		if results[0].status == 422 {
			results[0], results[1] = results[1], results[0]
		}
		want(results[0], 201, "")
		want(results[1], 422, "VALIDATION_FAILED")
		slugIssue := results[1].body["errors"].([]any)[0].(map[string]any)
		if slugIssue["pointer"] != "/slug" || slugIssue["code"] != "slug_taken" {
			t.Fatalf("slug conflict not identified: %s", results[1].raw)
		}
		if count("SELECT count(*) FROM spaces WHERE project_id='spj' AND slug='concurrent-key'") != 1 {
			t.Fatal("concurrent slug registered multiple Spaces")
		}
		match := map[string]string{"If-Match": get.etag}
		want(request("PATCH", path, "saw", `{"description":"next"}`, nil), 428, "PRECONDITION_REQUIRED")
		want(request("PATCH", path, "saw", `{"slug":"different"}`, match), 422, "VALIDATION_FAILED")
		eventCount := func() int {
			return count("SELECT count(*) FROM core_change_audit WHERE project_id='spj' AND operation='space-update'")
		}
		before := eventCount()
		noOp := request("PATCH", path, "saw", `{"defaultLocale":"zh-cn","name":" 中文知识空间 "}`, match)
		want(noOp, 200, "")
		if noOp.etag != get.etag || eventCount() != before {
			t.Fatal("no-op created a change")
		}
		exec(`CREATE FUNCTION reject_space_metadata_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
   IF NEW.operation='space-update' THEN RAISE EXCEPTION 'forced audit failure'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER test_space_metadata_audit BEFORE INSERT ON core_change_audit FOR EACH ROW EXECUTE FUNCTION reject_space_metadata_audit();`)
		failed := request("PATCH", path, "saw", `{"description":"Must rollback"}`, match)
		exec("DROP TRIGGER test_space_metadata_audit ON core_change_audit; DROP FUNCTION reject_space_metadata_audit()")
		want(failed, 500, "INTERNAL_ERROR")
		rolledBack := request("GET", path, "saw", "", nil)
		if !bytes.Equal(rolledBack.raw, get.raw) || rolledBack.etag != get.etag || eventCount() != before {
			t.Fatal("audit failure did not roll back settings")
		}
		if count("SELECT count(*) FROM outbox_events WHERE project_id='spj' AND payload->>'operation'='space-update'") != before {
			t.Fatal("audit failure left an unpaired outbox event")
		}
		changed := request("PATCH", path, "saw", `{"ownerUserId":null,"ownerTeamId":null,"defaultLocale":null,"defaultAudience":"Partner"}`, match)
		want(changed, 200, "")
		if changed.etag == get.etag || changed.body["slug"] != get.body["slug"] || changed.body["description"] != get.body["description"] ||
			changed.body["ownerUserId"] != nil || changed.body["ownerTeamId"] != nil || changed.body["defaultLocale"] != nil || eventCount() != before+1 {
			t.Fatalf("PATCH did not preserve omission and clear nulls: %s", changed.raw)
		}
		want(request("PATCH", path, "saw", `{"name":"Stale"}`, match), 412, "RESOURCE_CONFLICT")
		replay = create("metadata-create-full-01", "spj", body, "saw")
		want(replay, 201, "")
		if !bytes.Equal(replay.raw, created.raw) || replay.etag != created.etag {
			t.Fatal("edited Space changed historical creation response")
		}
		archived := archive("spaces", id, "metadata-archive-space", "saw")
		want(archived, 200, "")
		want(request("PATCH", path, "saw", `{"defaultLocale":"en"}`, map[string]string{"If-Match": archived.etag}), 409, "ARCHIVED")
		want(create("metadata-archive-reserve", "spj", `{"name":"Reuse","slug":"maintenance-guide"}`, "saw"), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/spja1", "saw", `{"defaultAudience":"Partner"}`, map[string]string{"If-Match": changed.etag}), 409, "ARCHIVED")
	})

	t.Run("P2-T050_S03_candidate_permissions_and_revocations", func(t *testing.T) {
		exec(`INSERT INTO space_team_role_grants(space_id,organization_id,project_id,team_id,role) VALUES
 ('spb','so','spj','sm-access','viewer'),('spb','so','spj','sm-access-extra','reviewer');`)
		path := "/projects/spj/space-owner-candidates"
		lookup := func(query, user string) liveProjectResult { return request("GET", path+query, user, "", nil) }
		exact := func(kind, id string) liveProjectResult {
			return lookup("?spaceId=spb&kind="+kind+"&candidateId="+id, "saw")
		}
		has := func(result liveProjectResult, id string) bool {
			t.Helper()
			want(result, 200, "")
			for _, item := range result.body["items"].([]any) {
				if item.(map[string]any)["id"] == id {
					return true
				}
			}
			return false
		}
		if !has(exact("user", "smteam"), "smteam") || !has(exact("team", "sm-maintenance"), "sm-maintenance") ||
			has(exact("user", "smreview"), "smreview") || has(exact("team", "sm-foreign"), "sm-foreign") {
			t.Fatal("wrong restricted Space candidate set")
		}
		if !has(lookup("?kind=user&candidateId=smreview", "saw"), "smreview") || has(lookup("?kind=user", "saw"), "sorg") {
			t.Fatal("new Space candidate set does not follow Project admission")
		}
		teamView := request("GET", "/spaces/spb", "smteam", "", nil)
		want(teamView, 200, "")
		if teamView.body["authorization"].(map[string]any)["role"] != "reviewer" {
			t.Fatalf("multiple team grants resolved incorrectly: %s", teamView.raw)
		}
		want(lookup("?kind=user", ""), 401, "UNAUTHENTICATED")
		for _, user := range []string{"sv", "se", "smreview", "smteam"} {
			want(lookup("?kind=user", user), 403, "FORBIDDEN")
		}
		want(lookup("?kind=user", "sorg"), 404, "NOT_FOUND")
		want(lookup("?kind=user&spaceId=spc", "saw"), 404, "NOT_FOUND")
		want(lookup("?kind=user&spaceId=spf", "saw"), 404, "NOT_FOUND")
		want(lookup("?kind=unknown", "saw"), 422, "VALIDATION_FAILED")
		page := lookup("?kind=user&spaceId=spb&limit=1", "saw")
		want(page, 200, "")
		cursor := page.body["nextCursor"].(string)
		want(lookup("?kind=user&spaceId=spb&limit=1&cursor="+cursor, "saw"), 200, "")
		want(lookup("?kind=team&spaceId=spb&limit=1&cursor="+cursor, "saw"), 400, "INVALID_CURSOR")
		want(lookup("?kind=user&limit=1&cursor="+cursor, "saw"), 400, "INVALID_CURSOR")
		want(lookup("?kind=user&spaceId=spb&limit=2&cursor="+cursor, "saw"), 400, "INVALID_CURSOR")
		want(lookup("?kind=user&spaceId=spb&limit=1&candidateId=saw&cursor="+cursor, "saw"), 400, "INVALID_CURSOR")
		want(lookup("?kind=user&spaceId=spb&limit=1&cursor=unknown", "saw"), 400, "INVALID_CURSOR")
		teamPage := lookup("?kind=team&limit=1", "saw")
		want(teamPage, 200, "")
		want(lookup("?kind=team&limit=1&cursor="+teamPage.body["nextCursor"].(string), "saw"), 200, "")

		current := request("GET", "/spaces/spb", "saw", "", nil)
		match := map[string]string{"If-Match": current.etag}
		want(request("PATCH", "/spaces/spb", "saw", `{"ownerUserId":"smreview"}`, match), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/spb", "saw", `{"ownerUserId":"sfx"}`, match), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/spb", "saw", `{"ownerTeamId":"sm-foreign"}`, match), 422, "VALIDATION_FAILED")
		beforeDisable := lookup("?kind=user&limit=3", "saw")
		want(beforeDisable, 200, "")
		disableCursor := beforeDisable.body["nextCursor"].(string)
		exec("UPDATE users SET status='disabled' WHERE id='smdisabled'")
		want(lookup("?kind=user&limit=3&cursor="+disableCursor, "saw"), 400, "INVALID_CURSOR")
		if has(lookup("?kind=user&candidateId=smdisabled", "saw"), "smdisabled") {
			t.Fatal("disabled user leaked")
		}
		want(create("metadata-owner-disabled", "spj", `{"name":"Disallowed","ownerUserId":"smdisabled"}`, "saw"), 422, "VALIDATION_FAILED")
		assigned := request("PATCH", "/spaces/spb", "saw", `{"ownerUserId":"smteam","ownerTeamId":"sm-maintenance"}`, match)
		want(assigned, 200, "")
		want(request("PATCH", "/spaces/spb", "smteam", `{"description":"No"}`, map[string]string{"If-Match": teamView.etag}), 403, "FORBIDDEN")
		want(lookup("?spaceId=spb&kind=user", "smteam"), 403, "FORBIDDEN")

		// Hold a concurrent grant revocation at the organization lock. The
		// write must wait, then validate against the committed permission set.
		inherit := request("GET", "/spaces/spa", "saw", "", nil)
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, "DELETE FROM project_team_role_grants WHERE project_id='spj' AND team_id='sm-access'"); err != nil {
			t.Fatal(err)
		}
		result := make(chan liveProjectResult, 1)
		go func() {
			result <- request("PATCH", "/spaces/spa", "saw", `{"ownerUserId":"smteam"}`, map[string]string{"If-Match": inherit.etag})
		}()
		for deadline := time.Now().Add(3 * time.Second); ; {
			if count(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT permission_generation FROM organizations WHERE id=$1 FOR SHARE%'`) > 0 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("candidate write did not wait on organization lock")
			}
			time.Sleep(10 * time.Millisecond)
		}
		if err = tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want(<-result, 422, "VALIDATION_FAILED")
		want(lookup("?kind=user&spaceId=spb&limit=1&cursor="+cursor, "saw"), 400, "INVALID_CURSOR")
		empty := exact("user", "smteam")
		want(empty, 200, "")
		if len(empty.body["items"].([]any)) != 0 || bytes.Contains(empty.raw, []byte("Inherited Maintainer")) {
			t.Fatalf("revoked candidate leaked: %s", empty.raw)
		}
		want(request("GET", "/spaces/spb", "smteam", "", nil), 404, "NOT_FOUND")
		want(request("DELETE", "/organizations/so/members/smteam", "saw", "", nil), 204, "")
		exec("DELETE FROM teams WHERE id='sm-maintenance'")
		if has(exact("team", "sm-maintenance"), "sm-maintenance") {
			t.Fatal("deleted team leaked")
		}
		kept := request("PATCH", "/spaces/spb", "saw", `{"description":"Keep historical maintenance associations"}`, map[string]string{"If-Match": assigned.etag})
		want(kept, 200, "")
		if kept.body["ownerUserId"] != "smteam" || kept.body["ownerTeamId"] != "sm-maintenance" {
			t.Fatal("revocation or deletion silently rewrote historical maintenance IDs")
		}
		want(request("PATCH", "/spaces/spb", "saw", `{"ownerUserId":"sv"}`, map[string]string{"If-Match": kept.etag}), 200, "")
	})

	t.Run("P2-T050_S04_name_only_upgrade", func(t *testing.T) {
		legacy := request("GET", "/spaces/legacy-permission-space", "historical", "", nil)
		want(legacy, 200, "")
		if legacy.body["name"] != "Legacy" || legacy.body["defaultAudience"] != "Customer" || legacy.body["description"] != "" ||
			legacy.body["defaultLocale"] != nil || legacy.body["ownerTeamId"] != nil || legacy.body["ownerUserId"] != nil {
			t.Fatalf("unexpected migrated defaults %s", legacy.raw)
		}
		migratedReplay := create("legacy-space-replay-key", "legacy-permission-project", `{"name":"Legacy before rename"}`, "historical")
		want(migratedReplay, 201, "")
		if migratedReplay.body["name"] != "Legacy before rename" || migratedReplay.body["slug"] != legacy.body["slug"] ||
			migratedReplay.etag == legacy.etag || migratedReplay.etag == `"legacy-space-etag"` {
			t.Fatalf("migration changed replay intent or failed to rotate representation %s", migratedReplay.raw)
		}
		want(request("GET", "/projects/legacy-permission-project/spaces?limit=1&cursor=legacy-space-cursor", "historical", "", nil), 400, "INVALID_CURSOR")
		archived := request("GET", "/spaces/legacy-settings-space", "historical", "", nil)
		want(archived, 200, "")
		if archived.body["lifecycle"] != "archived" || archived.body["slug"] == "" {
			t.Fatal("migration changed lifecycle or identity")
		}
		want(request("PATCH", "/spaces/legacy-permission-space", "historical", `{"name":"Legacy name-only update"}`, map[string]string{"If-Match": migratedReplay.etag}), 412, "RESOURCE_CONFLICT")
		rename := request("PATCH", "/spaces/legacy-permission-space", "historical", `{"name":"Legacy name-only update"}`, map[string]string{"If-Match": legacy.etag})
		want(rename, 200, "")
		if rename.body["slug"] != legacy.body["slug"] || rename.body["defaultAudience"] != "Customer" {
			t.Fatal("name-only update changed metadata")
		}

		// P8-T010: FOR SHARE permits concurrent Space reads without lock timeouts.
		var wg sync.WaitGroup
		errs := make(chan string, 10)
		for range 10 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				res := request("GET", "/spaces/legacy-permission-space", "historical", "", nil)
				if res.status != 200 {
					errs <- fmt.Sprintf("status=%d body=%s", res.status, res.raw)
				}
			}()
		}
		wg.Wait()
		close(errs)
		for errMsg := range errs {
			t.Fatalf("concurrent space read failed: %s", errMsg)
		}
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
