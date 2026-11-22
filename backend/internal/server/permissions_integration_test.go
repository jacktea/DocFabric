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
			sum := sha256.Sum256([]byte(method + path + body))
			req.Header.Set("Idempotency-Key", "permission-guard-"+hex.EncodeToString(sum[:8]))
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
		operation := ""
		switch {
		case strings.Contains(path, "/permissions"):
			operation = "getPermissions"
			if method == "PUT" {
				operation = "updatePermissions"
			}
		case strings.HasPrefix(path, "/organizations/") && strings.HasSuffix(path, "/teams"):
			operation = "listTeams"
			if method == "POST" {
				operation = "createTeam"
			}
		case strings.HasPrefix(path, "/teams/") && strings.HasSuffix(path, "/members"):
			operation = "replaceTeamMembers"
		case strings.HasPrefix(path, "/teams/"):
			operation = "getTeam"
			if method == "PUT" {
				operation = "updateTeam"
			}
		case strings.HasPrefix(path, "/projects/") && strings.HasSuffix(path, "/members"):
			operation = "listProjectMembers"
		}
		if operation != "" && r.StatusCode < 500 {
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
	t.Run("teams_contract_and_member_roster", func(t *testing.T) {
		exec(`INSERT INTO teams(id,organization_id,name,description,metadata_version) VALUES('pt','po','Platform','','pt1'),('pft','px','Foreign Team','','pft1');
INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES('pt','po','pg'),('pt','po','pe'),('pft','px','pf')`)
		want(request("GET", "/organizations/po/teams", "pa", "", "", 0), 200, "")
		// Organization membership is masked as the same 404 for a foreign org.
		want(request("GET", "/organizations/px/teams", "pa", "", "", 0), 404, "NOT_FOUND")
		want(request("POST", "/organizations/po/teams", "pa", `{"name":"Denied"}`, "", 0), 403, "FORBIDDEN")
		created := request("POST", "/organizations/po/teams", "pg", `{"name":"Docs Team","description":"docs","memberIds":["pe"]}`, "", 0)
		want(created, 201, "")
		teamID, _ := created.body["teamId"].(string)
		if teamID == "" {
			t.Fatal("missing teamId", created.raw)
		}
		// A different body still exercises Organization-unique naming.
		want(request("POST", "/organizations/po/teams", "pg", `{"name":"Docs Team","description":"duplicate"}`, "", 0), 422, "VALIDATION_FAILED")
		got := request("GET", "/teams/"+teamID, "pe", "", "", 0)
		want(got, 200, "")
		want(request("PUT", "/teams/"+teamID, "pe", `{"name":"Escalate"}`, got.etag, 0), 403, "FORBIDDEN")
		want(request("PUT", "/teams/"+teamID, "pg", `{"name":"Renamed"}`, `"stale"`, 0), 412, "RESOURCE_CONFLICT")
		updated := request("PUT", "/teams/"+teamID, "pg", `{"name":"Renamed"}`, got.etag, 0)
		want(updated, 200, "")
		want(request("PUT", "/teams/"+teamID+"/members", "pg", `{"userIds":["pn"]}`, updated.etag, 0), 422, "VALIDATION_FAILED")
		replaced := request("PUT", "/teams/"+teamID+"/members", "pg", `{"userIds":["pe"]}`, updated.etag, 0)
		want(replaced, 200, "")
		want(request("GET", "/projects/pp/members", "pa", "", "", 0), 200, "")
		want(request("GET", "/projects/pp/members", "pg", "", "", 0), 404, "NOT_FOUND")
	})
	t.Run("team_inheritance_and_source_removal", func(t *testing.T) {
		exec(`INSERT INTO teams(id,organization_id,name,description,metadata_version) VALUES('ptm','po','Team Mix','','ptm1');
INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES('ptm','po','pg'),('ptm','po','pe')`)
		// Team grant is an independent source: pg (no direct Project membership)
		// gains read; pe keeps the higher direct editor role.
		want(put("", "pa", `{"teamId":"ptm","role":"viewer"}`), 200, "")
		page := get("", "pg")
		want(page, 200, "")
		if !has(page, "read") {
			t.Fatal("team viewer did not grant read", page.raw)
		}
		sources := page.body["sources"].([]any)
		if len(sources) != 1 || sources[0].(map[string]any)["teamId"] != "ptm" {
			t.Fatal("team source not reported", page.raw)
		}
		direct := get("", "pe")
		want(direct, 200, "")
		if direct.body["sources"].([]any)[0].(map[string]any)["teamId"] != nil {
			t.Fatal("lower team grant replaced higher direct role", direct.raw)
		}
		// Team reviewer outranks the direct editor role and becomes the reported
		// source without deleting the direct row.
		want(put("", "pa", `{"teamId":"ptm","role":"reviewer"}`), 200, "")
		inherited := get("", "pe")
		want(inherited, 200, "")
		if !has(inherited, "approve") || inherited.body["sources"].([]any)[0].(map[string]any)["teamId"] != "ptm" {
			t.Fatal("team reviewer source missing", inherited.raw)
		}
		// Removing the direct grant must not delete the inherited team role.
		want(put("", "pa", `{"userId":"pe","role":null}`), 200, "")
		afterRemoval := get("", "pe")
		want(afterRemoval, 200, "")
		if !has(afterRemoval, "approve") || afterRemoval.body["sources"].([]any)[0].(map[string]any)["teamId"] != "ptm" {
			t.Fatal("direct removal erased team inheritance", afterRemoval.raw)
		}
		// Document scope never accepts a Team target (no per-document ACL).
		want(put("?documentId=pd", "pa", `{"teamId":"ptm","role":"viewer"}`), 422, "VALIDATION_FAILED")
		// Team must belong to the Project Organization.
		want(put("", "pa", `{"teamId":"pft","role":"viewer"}`), 422, "VALIDATION_FAILED")
		// Restore the direct editor role before revoking the team grant.
		want(put("", "pa", `{"userId":"pe","role":"editor"}`), 200, "")
		want(put("", "pa", `{"teamId":"ptm","role":null}`), 200, "")
		want(get("", "pg"), 404, "NOT_FOUND")
		want(get("", "pe"), 200, "")
	})
	t.Run("team_last_administrator_protection", func(t *testing.T) {
		exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('ptp','po','Team Admin','en','ptp1');
INSERT INTO project_memberships VALUES('ptp','pa','administrator');
INSERT INTO teams(id,organization_id,name,description,metadata_version) VALUES('ptadm','po','Project Admins','','ptadm1');
INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES('ptadm','po','pa'),('ptadm','po','pg')`)
		ptpGet := func(user string) liveProjectResult {
			return request("GET", "/projects/ptp/permissions", user, "", "", 0)
		}
		ptpPut := func(user, body string) liveProjectResult {
			tag := ptpGet(user)
			want(tag, 200, "")
			return request("PUT", "/projects/ptp/permissions", user, body, tag.etag, 0)
		}
		want(ptpPut("pa", `{"teamId":"ptadm","role":"administrator"}`), 200, "")
		// The team keeps two eligible administrators, so the direct row may go.
		want(ptpPut("pa", `{"userId":"pa","role":null}`), 200, "")
		team := request("GET", "/teams/ptadm", "pa", "", "", 0)
		want(team, 200, "")
		// Emptying the only administrator-bearing team would leave none.
		want(request("PUT", "/teams/ptadm/members", "pg", `{"userIds":[]}`, team.etag, 0), 409, "LAST_ADMINISTRATOR")
		// Org membership removal cascades team membership; the guard rejects it.
		if _, e := pool.Exec(ctx, "DELETE FROM organization_memberships WHERE organization_id='po' AND user_id='pa'"); e == nil {
			t.Fatal("last team-derived administrator org removal accepted")
		}
		exec("UPDATE project_memberships SET role='administrator' WHERE project_id='ptp' AND user_id='pa'")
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
		exec("INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES('pc','ps','folder',NULL,1,'Secret Folder','m1'); INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES('pd','ps','document','pc',1,'pd','m2'); UPDATE documents SET owner_user_id='pv' WHERE id='pd'")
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
	t.Run("mode_only_scope_updates", func(t *testing.T) {
		beforeSpace := get("?spaceId=ps", "pa")
		want(beforeSpace, 200, "")
		restrictedSpace := put("?spaceId=ps", "pa", `{"mode":"restricted"}`)
		want(restrictedSpace, 200, "")
		if restrictedSpace.body["mode"] != "restricted" || restrictedSpace.etag == beforeSpace.etag {
			t.Fatalf("expected restricted space mode and rotated etag, got %s", restrictedSpace.raw)
		}
		want(get("?spaceId=ps", "pv"), 404, "NOT_FOUND")
		inheritSpace := put("?spaceId=ps", "pa", `{"mode":"inherit"}`)
		want(inheritSpace, 200, "")
		if inheritSpace.body["mode"] != "inherit" {
			t.Fatalf("expected inherit space mode, got %s", inheritSpace.raw)
		}
		want(get("?spaceId=ps", "pv"), 200, "")

		customDoc := put("?documentId=pd", "pa", `{"mode":"custom"}`)
		want(customDoc, 200, "")
		if customDoc.body["mode"] != "custom" {
			t.Fatalf("expected custom document mode, got %s", customDoc.raw)
		}
		want(get("?documentId=pd", "pv"), 404, "NOT_FOUND")
		inheritDoc := put("?documentId=pd", "pa", `{"mode":"inherit"}`)
		want(inheritDoc, 200, "")
		if inheritDoc.body["mode"] != "inherit" {
			t.Fatalf("expected inherit document mode, got %s", inheritDoc.raw)
		}

		want(put("", "pa", `{"mode":"inherit"}`), 422, "VALIDATION_FAILED")
		want(put("?spaceId=ps", "pa", `{}`), 422, "VALIDATION_FAILED")
		want(put("?spaceId=ps", "pa", `{"role":"editor","mode":"restricted"}`), 422, "VALIDATION_FAILED")
	})
}
