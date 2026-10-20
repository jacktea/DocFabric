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

func TestPermissionsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL and HTTP")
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
	exec(`INSERT INTO organizations(id,name) VALUES('po','Permission Org'),('px','Foreign Org');
INSERT INTO users(id,display_name) VALUES('pa','Admin'),('pe','Editor'),('pr','Reviewer'),('pv','Viewer'),('pg','Org Admin'),('pf','Foreign'),('pn','No Org');
INSERT INTO organization_memberships VALUES('po','pa','viewer'),('po','pe','viewer'),('po','pr','viewer'),('po','pv','viewer'),('po','pg','administrator'),('px','pf','administrator');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('pp','po','Secret Project','en','pp1'),('pp2','po','Second Project','en','pp2'),('pp3','po','Third Project','en','pp3'),('pfp','px','Foreign Secret','en','pfp1');
INSERT INTO project_memberships VALUES('pp','pa','administrator'),('pp','pe','editor'),('pp','pr','reviewer'),('pp','pv','viewer'),('pp','pn','administrator'),('pp2','pa','administrator'),('pp3','pa','administrator'),('pfp','pf','administrator');
INSERT INTO spaces(id,project_id,name) VALUES('ps','pp','Secret Space'),('ps2','pp2','Other Secret'),('pfs','pfp','Foreign Space');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('pd','pp','ps','d1'),('pd2','pp2','ps2','d2'),('pfd','pfp','pfs','d3');`)
	tokens := map[string]string{}
	for _, u := range []string{"pa", "pe", "pr", "pv", "pg", "pf", "pn"} {
		token := strings.Repeat(u, 24)
		tokens[u] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), u)
	}
	servers := []*httptest.Server{httptest.NewServer(NewRouter(pool, core.New(pool))), httptest.NewServer(NewRouter(pool, core.New(pool)))}
	defer servers[0].Close()
	defer servers[1].Close()
	client := &http.Client{Timeout: 10 * time.Second}
	request := func(method, path, user, body, tag string, instance int) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest(method, servers[instance].URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if method == "POST" {
			req.Header.Set("Idempotency-Key", "permission-guard-0001")
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if tag != "" {
			req.Header.Set("If-Match", tag)
		}
		r, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer r.Body.Close()
		raw, e := io.ReadAll(r.Body)
		if e != nil {
			t.Fatal(e)
		}
		var b map[string]any
		if r.StatusCode != 501 {
			if e = json.Unmarshal(raw, &b); e != nil {
				t.Fatalf("%d %s", r.StatusCode, raw)
			}
			if r.Header.Get("Cache-Control") != "no-store" {
				t.Fatal("missing no-store")
			}
		}
		operation := "getPermissions"
		if method == "PUT" {
			operation = "updatePermissions"
		}
		if strings.Contains(path, "/permissions") && r.StatusCode < 500 {
			h := map[string]string{"content-type": r.Header.Get("Content-Type"), "cache-control": r.Header.Get("Cache-Control")}
			if r.Header.Get("ETag") != "" {
				h["etag"] = r.Header.Get("ETag")
			}
			if r.Header.Get("WWW-Authenticate") != "" {
				h["www-authenticate"] = r.Header.Get("WWW-Authenticate")
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": r.StatusCode, "input": map[string]any{"headers": h, "body": b}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: r.StatusCode, body: b, raw: raw, etag: r.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || code != "" && r.body["code"] != code {
			t.Fatalf("want %d %s, got %d %s", status, code, r.status, r.raw)
		}
	}
	base := "/projects/pp/permissions"
	get := func(q, u string) liveProjectResult { return request("GET", base+q, u, "", "", 0) }
	put := func(q, user, body string) liveProjectResult {
		tag := get(q, user)
		want(tag, 200, "")
		return request("PUT", base+q, user, body, tag.etag, 0)
	}
	has := func(r liveProjectResult, a string) bool {
		for _, v := range r.body["actions"].([]any) {
			if v == a {
				return true
			}
		}
		return false
	}
	t.Run("four_roles_and_real_route_denials", func(t *testing.T) {
		for _, u := range []string{"pa", "pe", "pr", "pv"} {
			r := get("?documentId=pd", u)
			want(r, 200, "")
			if !has(r, "read") || has(r, "edit") != (u != "pv") || has(r, "approve") != (u == "pa" || u == "pr") || has(r, "manage_permissions") != (u == "pa") {
				t.Fatalf("wrong actions for %s: %s", u, r.raw)
			}
			for _, a := range []string{"edit", "approve", "manage_permissions", "build"} {
				r = get("?documentId=pd&action="+a, u)
				status := 403
				if u == "pa" || a == "edit" && u != "pv" || a == "approve" && u == "pr" {
					status = 200
				}
				want(r, status, "")
			}
		}
		want(get("", ""), 401, "UNAUTHENTICATED")
		want(get("", "pg"), 404, "NOT_FOUND")
		want(get("", "pn"), 404, "NOT_FOUND")
		want(request("PUT", "/documents/pd/draft?locale=en", "pv", `{}`, `"old"`, 0), 403, "FORBIDDEN")
		// T005 owns draft now; this permission-only identity has no Locale seed.
		want(request("PUT", "/documents/pd/draft?locale=en", "pe", `{}`, `"old"`, 0), 404, "NOT_FOUND")
		// Revision implementation now resolves the exact Locale: this seed has none.
		want(request("POST", "/documents/pd/revisions?locale=en", "pr", `{}`, `"old"`, 0), 404, "NOT_FOUND")
		want(request("GET", "/documents/pfd", "pe", "", "", 0), 404, "NOT_FOUND")
	})
	t.Run("restricted_space_supplement_and_custom_document", func(t *testing.T) {
		want(put("?spaceId=ps", "pa", `{"userId":"pv","role":"reviewer"}`), 200, "")
		r := get("?spaceId=ps", "pv")
		want(r, 200, "")
		if !has(r, "approve") || len(r.body["sources"].([]any)) != 2 {
			t.Fatal("supplement lost")
		}
		want(put("?spaceId=ps", "pa", `{"userId":"pv","role":null}`), 200, "")
		r = get("?spaceId=ps", "pv")
		want(r, 200, "")
		if has(r, "edit") || len(r.body["sources"].([]any)) != 1 {
			t.Fatal("removal erased inheritance or retained direct role")
		}
		want(put("?spaceId=ps", "pa", `{"userId":"pe","role":"editor","mode":"restricted"}`), 200, "")
		want(get("?spaceId=ps", "pv"), 404, "NOT_FOUND")
		want(get("?spaceId=ps", "pe"), 200, "")
		want(get("?documentId=pd", "pa"), 200, "")
		want(put("?documentId=pd", "pa", `{"userId":"pv","role":"reviewer","mode":"custom"}`), 200, "")
		want(get("?documentId=pd", "pe"), 404, "NOT_FOUND")
		want(get("?documentId=pd&action=approve", "pv"), 200, "")
		want(request("GET", "/documents/pd", "pe", "", "", 0), 404, "NOT_FOUND")
		want(get("?documentId=pd&action=manage_permissions", "pa"), 200, "")
		want(put("?documentId=pd", "pa", `{"userId":"pv","role":null}`), 200, "")
		want(get("?documentId=pd", "pv"), 404, "NOT_FOUND")
		want(put("?documentId=pd", "pa", `{"userId":"pe","role":"administrator"}`), 200, "")
		want(get("?documentId=pd&action=manage_permissions", "pe"), 200, "")
		want(get("?documentId=pd&action=build", "pe"), 403, "FORBIDDEN")
		want(put("?documentId=pd", "pe", `{"userId":"pe","role":null}`), 200, "")
		want(get("?documentId=pd", "pe"), 404, "NOT_FOUND")
		want(put("?documentId=pd", "pa", `{"userId":"pa","role":null,"mode":"inherit"}`), 200, "")
		want(put("?spaceId=ps", "pa", `{"userId":"pe","role":null,"mode":"inherit"}`), 200, "")
	})
	t.Run("masking_input_archive_and_conditional_write", func(t *testing.T) {
		var masked []byte
		for _, q := range []string{"?spaceId=ps2", "?documentId=pd2", "?documentId=pfd", "?documentId=missing", "?spaceId=ps2&documentId=pd"} {
			r := get(q, "pe")
			want(r, 404, "NOT_FOUND")
			delete(r.body, "traceId")
			b, _ := json.Marshal(r.body)
			if masked != nil && !bytes.Equal(masked, b) {
				t.Fatal("mask differs")
			}
			masked = b
		}
		want(put("?spaceId=ps", "pa", `{"userId":"pf","role":"viewer"}`), 422, "VALIDATION_FAILED")
		want(put("?spaceId=ps", "pa", `{"userId":"pv","role":"publisher"}`), 422, "VALIDATION_FAILED")
		want(put("?spaceId=ps", "pa", `{"userId":"pv","role":"viewer","mode":"custom"}`), 422, "VALIDATION_FAILED")
		want(put("", "pa", `{"userId":"pv","role":"viewer","audience":"Public"}`), 422, "VALIDATION_FAILED")
		want(get("?spaceId=ps&spaceId=ps2", "pa"), 400, "MALFORMED_REQUEST")
		want(get("?action=unknown", "pa"), 422, "VALIDATION_FAILED")
		want(request("PUT", base, "pv", `{"userId":"pv","role":"administrator"}`, "", 0), 403, "FORBIDDEN")
		want(request("PUT", base, "pa", `{"userId":"pv","role":"viewer"}`, "", 0), 428, "PRECONDITION_REQUIRED")
		want(request("PUT", base, "pa", `{"userId":"pv","role":"viewer"}`, `"stale"`, 0), 412, "RESOURCE_CONFLICT")
		exec("UPDATE spaces SET lifecycle='archived' WHERE id='ps'")
		want(put("?spaceId=ps", "pa", `{"userId":"pv","role":"viewer"}`), 409, "ARCHIVED")
		want(request("PUT", "/documents/pd/draft?locale=en", "pe", `{}`, "", 0), 409, "ARCHIVED")
		exec("UPDATE spaces SET lifecycle='active' WHERE id='ps'")
	})
	t.Run("last_administrator_and_concurrent_mutations", func(t *testing.T) {
		want(put("", "pa", `{"userId":"pa","role":null}`), 409, "LAST_ADMINISTRATOR")
		want(put("", "pa", `{"userId":"pa","role":"viewer"}`), 409, "LAST_ADMINISTRATOR")
		if _, e := pool.Exec(ctx, "DELETE FROM organization_memberships WHERE organization_id='po' AND user_id='pa'"); e == nil {
			t.Fatal("last eligible administrator org removal accepted")
		}
		want(put("", "pa", `{"userId":"pr","role":"administrator"}`), 200, "")
		before := get("", "pa")
		var results [2]liveProjectResult
		var wg sync.WaitGroup
		for i, u := range []string{"pa", "pr"} {
			wg.Add(1)
			go func(i int, u string) {
				defer wg.Done()
				results[i] = request("PUT", base, "pa", fmt.Sprintf(`{"userId":%q,"role":"viewer"}`, u), before.etag, i)
			}(i, u)
		}
		wg.Wait()
		success, conflicts := 0, 0
		for _, r := range results {
			if r.status == 200 {
				success++
			} else if r.status == 412 || r.status == 403 {
				conflicts++
			} else {
				t.Fatalf("unexpected concurrent outcome: %d %s", r.status, r.raw)
			}
		}
		if success != 1 || conflicts != 1 {
			t.Fatal("concurrent writes were not serialized")
		}
		var n int
		if e := pool.QueryRow(ctx, "SELECT count(*) FROM project_memberships m JOIN organization_memberships o ON o.user_id=m.user_id WHERE m.project_id='pp' AND m.role='administrator' AND o.organization_id='po'").Scan(&n); e != nil || n < 1 {
			t.Fatal("lost administrators", e)
		}
		// Trusted operator restores the fixture; does not bypass the guard.
		exec("UPDATE project_memberships SET role='administrator' WHERE project_id='pp' AND user_id='pa'")
		exec("UPDATE project_memberships SET role='reviewer' WHERE project_id='pp' AND user_id='pr'")
	})
	t.Run("database_guard_serializes_two_admin_demotions", func(t *testing.T) {
		exec("INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('pguard','po','Guard','en','g1'); INSERT INTO project_memberships VALUES('pguard','pa','administrator'),('pguard','pr','administrator')")
		var outcomes [2]error
		var wg sync.WaitGroup
		start := make(chan struct{})
		for i, u := range []string{"pa", "pr"} {
			wg.Add(1)
			go func(i int, u string) {
				defer wg.Done()
				<-start
				_, outcomes[i] = pool.Exec(ctx, "UPDATE project_memberships SET role='viewer' WHERE project_id='pguard' AND user_id=$1", u)
			}(i, u)
		}
		close(start)
		wg.Wait()
		if (outcomes[0] == nil) == (outcomes[1] == nil) {
			t.Fatalf("expected exactly one committed demotion: %v", outcomes)
		}
		var n int
		if e := pool.QueryRow(ctx, "SELECT count(*) FROM project_memberships WHERE project_id='pguard' AND role='administrator'").Scan(&n); e != nil || n != 1 {
			t.Fatal("last administrator lost", n, e)
		}
	})
	t.Run("generation_and_non_acl_labels", func(t *testing.T) {
		first := request("GET", "/projects?organizationId=po&limit=1", "pa", "", "", 0)
		want(first, 200, "")
		cursor := first.body["nextCursor"].(string)
		before := get("?spaceId=ps", "pe")
		want(put("?spaceId=ps", "pa", `{"userId":"pe","role":"reviewer"}`), 200, "")
		after := get("?spaceId=ps", "pe")
		if before.etag == after.etag {
			t.Fatal("grant did not change tag")
		}
		want(put("?spaceId=ps", "pa", `{"userId":"pe","role":null}`), 200, "")
		again := get("?spaceId=ps", "pe")
		if again.etag == before.etag {
			t.Fatal("revoke/regrant generation reused")
		}
		want(request("GET", "/projects?organizationId=po&limit=1&cursor="+cursor, "pa", "", "", 0), 400, "INVALID_CURSOR")
		exec("INSERT INTO collections(id,space_id,name) VALUES('pc','ps','Secret Collection'); INSERT INTO collection_documents(space_id,collection_id,document_id) VALUES('ps','pc','pd'); UPDATE documents SET owner_user_id='pv' WHERE id='pd'")
		want(put("?documentId=pd", "pa", `{"userId":"pv","role":null,"mode":"custom"}`), 200, "")
		want(get("?documentId=pd", "pv"), 404, "NOT_FOUND")
		want(put("?documentId=pd", "pa", `{"userId":"pa","role":null,"mode":"inherit"}`), 200, "")
		for _, q := range []string{"?spaceId=ps", "?documentId=pd"} {
			page := request("GET", "/projects?organizationId=po&limit=1", "pa", "", "", 0)
			want(page, 200, "")
			mode := "restricted"
			if strings.Contains(q, "documentId") {
				mode = "custom"
			}
			want(put(q, "pa", fmt.Sprintf(`{"userId":"pa","role":null,"mode":%q}`, mode)), 200, "")
			want(request("GET", "/projects?organizationId=po&limit=1&cursor="+page.body["nextCursor"].(string), "pa", "", "", 0), 400, "INVALID_CURSOR")
			want(put(q, "pa", `{"userId":"pa","role":null,"mode":"inherit"}`), 200, "")
		}
		exec("UPDATE identity_credentials SET revoked_at=clock_timestamp() WHERE user_id='pe'")
		want(get("?documentId=pd", "pe"), 401, "UNAUTHENTICATED")
	})
}
