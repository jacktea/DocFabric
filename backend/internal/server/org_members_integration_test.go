package server

import (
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

func TestOrganizationMembersIntegration(t *testing.T) {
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
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	exec(`INSERT INTO organizations(id,name) VALUES('mo','Member Org'),('mx','Foreign Org');
INSERT INTO users(id,display_name) VALUES('ma','Member Admin'),('me','Member Editor'),('mr','Member Reviewer'),('mxadmin','Foreign Admin'),('late','Late Member'),('nobody','No Org');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES('mo','ma','administrator'),('mo','me','editor'),('mo','mr','viewer'),('mx','mxadmin','administrator');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('mp','mo','Member Project','en','m1'),('mpx','mx','Foreign Project','en','m2');
INSERT INTO project_memberships(project_id,user_id,role) VALUES('mp','ma','administrator'),('mp','me','editor'),('mp','mr','reviewer'),('mpx','mxadmin','administrator');
INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('ms','mp','Inherited Space','inherit'),('mrs','mp','Restricted Space','restricted');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('md','mp','ms','md1'),('mcd','mp','ms','md2'),('mcd2','mp','ms','md3');
UPDATE documents SET permission_mode='custom' WHERE id IN ('mcd','mcd2');
INSERT INTO teams(id,organization_id,name,metadata_version) VALUES('mt','mo','Member Team','t1');
INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES('mt','mo','me');
INSERT INTO project_team_role_grants(project_id,organization_id,team_id,role) VALUES('mp','mo','mt','viewer');
INSERT INTO space_team_role_grants(space_id,organization_id,project_id,team_id,role) VALUES('ms','mo','mp','mt','reviewer');
INSERT INTO space_role_grants(space_id,user_id,role) VALUES('ms','me','viewer');
INSERT INTO document_role_grants(document_id,user_id,role) VALUES('mcd','me','viewer');`)
	tokens := map[string]string{}
	for _, u := range []string{"ma", "me", "mr", "mxadmin", "late", "nobody"} {
		token := strings.Repeat(u, 24)
		tokens[u] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), u)
	}
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	client := &http.Client{Timeout: 10 * time.Second}
	call := func(operation, method, path, user, body, ifMatch string) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if method == "POST" {
			sum := sha256.Sum256([]byte(method + path + body + user))
			req.Header.Set("Idempotency-Key", "p7t002-"+hex.EncodeToString(sum[:8]))
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if ifMatch != "" {
			req.Header.Set("If-Match", ifMatch)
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
		if len(raw) > 0 {
			if e := json.Unmarshal(raw, &b); e != nil {
				t.Fatalf("%d %s", r.StatusCode, raw)
			}
		}
		h := map[string]string{"cache-control": r.Header.Get("Cache-Control")}
		if r.Header.Get("Content-Type") != "" {
			h["content-type"] = r.Header.Get("Content-Type")
		}
		if r.Header.Get("ETag") != "" {
			h["etag"] = r.Header.Get("ETag")
		}
		if r.Header.Get("WWW-Authenticate") != "" {
			h["www-authenticate"] = r.Header.Get("WWW-Authenticate")
		}
		var capturedBody any
		if len(raw) > 0 {
			capturedBody = b
		}
		capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": r.StatusCode, "input": map[string]any{"headers": h, "body": capturedBody}})
		t.Logf("LIVE_CONTRACT %s", capture)
		return liveProjectResult{status: r.StatusCode, body: b, raw: raw, etag: r.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || code != "" && r.body["code"] != code {
			t.Fatalf("want %d %s, got %d %s", status, code, r.status, r.raw)
		}
	}
	list := func(user, query string) liveProjectResult {
		return call("listOrganizationMembers", "GET", "/organizations/mo/members"+query, user, "", "")
	}
	boolField := func(r liveProjectResult, key string) bool {
		v, _ := r.body[key].(bool)
		return v
	}
	stringsIn := func(r liveProjectResult, key string) []string {
		var out []string
		for _, v := range r.body[key].([]any) {
			out = append(out, v.(string))
		}
		return out
	}
	has := func(list []string, value string) bool {
		for _, v := range list {
			if v == value {
				return true
			}
		}
		return false
	}
	explain := func(user, query string) liveProjectResult {
		return call("explainEffectivePermissions", "GET", "/projects/mp/permissions/explain"+query, user, "", "")
	}

	var maETag, lateETag string

	t.Run("roster_is_organization_scoped_and_server_validated", func(t *testing.T) {
		want(list("", ""), 401, "UNAUTHENTICATED")
		want(list("mxadmin", ""), 404, "NOT_FOUND")
		want(list("ma", "?limit=500"), 422, "VALIDATION_FAILED")
		r := list("mr", "?limit=50")
		want(r, 200, "")
		items := r.body["items"].([]any)
		if len(items) != 3 {
			t.Fatalf("roster %s", r.raw)
		}
		first := items[0].(map[string]any)
		if first["userId"] != "ma" || first["role"] != "administrator" || !first["lastAdministrator"].(bool) {
			t.Fatalf("last Organization administrator not marked: %s", r.raw)
		}
		maETag, _ = first["etag"].(string)
		if maETag == "" {
			t.Fatalf("roster ETag missing: %s", r.raw)
		}
		next := list("mr", "?limit=2")
		want(next, 200, "")
		if len(next.body["items"].([]any)) != 2 || next.body["nextCursor"] == nil {
			t.Fatalf("cursor page %s", next.raw)
		}
	})

	t.Run("create_requires_organization_administrator", func(t *testing.T) {
		want(call("createOrganizationMember", "POST", "/organizations/mo/members", "mr", `{"userId":"late","role":"viewer"}`, ""), 403, "FORBIDDEN")
		created := call("createOrganizationMember", "POST", "/organizations/mo/members", "ma", `{"userId":"late","role":"editor"}`, "")
		want(created, 201, "")
		if created.body["userId"] != "late" || created.body["role"] != "editor" || created.etag == "" {
			t.Fatalf("create %s", created.raw)
		}
		lateETag = created.etag
		want(call("createOrganizationMember", "POST", "/organizations/mo/members", "ma", `{"userId":"late","role":"viewer"}`, ""), 409, "MEMBERSHIP_EXISTS")
		want(call("createOrganizationMember", "POST", "/organizations/mo/members", "ma", `{"userId":"ghost","role":"viewer"}`, ""), 422, "VALIDATION_FAILED")
		want(call("createOrganizationMember", "POST", "/organizations/mo/members", "ma", `{"userId":"late","role":"owner"}`, ""), 422, "VALIDATION_FAILED")
	})

	t.Run("update_is_conditional_and_protects_last_organization_administrator", func(t *testing.T) {
		lateTag := lateETag
		want(call("updateOrganizationMember", "PUT", "/organizations/mo/members/late", "mr", `{"role":"viewer"}`, lateTag), 403, "FORBIDDEN")
		updated := call("updateOrganizationMember", "PUT", "/organizations/mo/members/late", "ma", `{"role":"reviewer"}`, lateTag)
		want(updated, 200, "")
		if updated.body["role"] != "reviewer" {
			t.Fatalf("update %s", updated.raw)
		}
		want(call("updateOrganizationMember", "PUT", "/organizations/mo/members/late", "ma", `{"role":"viewer"}`, lateTag), 412, "RESOURCE_CONFLICT")
		want(call("updateOrganizationMember", "PUT", "/organizations/mo/members/late", "ma", `{"role":"viewer"}`, ""), 428, "PRECONDITION_REQUIRED")
		want(call("updateOrganizationMember", "PUT", "/organizations/mo/members/ma", "ma", `{"role":"viewer"}`, maETag), 409, "LAST_ADMINISTRATOR")
		want(call("updateOrganizationMember", "PUT", "/organizations/mo/members/late", "ma", `{"role":"owner"}`, updated.etag), 422, "VALIDATION_FAILED")
	})

	t.Run("explanation_distinguishes_organization_direct_and_team_sources", func(t *testing.T) {
		want(call("explainEffectivePermissions", "GET", "/projects/mp/permissions/explain?userId=me", "mr", "", ""), 403, "FORBIDDEN")
		want(call("explainEffectivePermissions", "GET", "/projects/mp/permissions/explain?userId=nobody", "ma", "", ""), 404, "NOT_FOUND")
		want(call("explainEffectivePermissions", "GET", "/projects/mpx/permissions/explain?userId=mxadmin", "ma", "", ""), 404, "NOT_FOUND")

		project := explain("ma", "?userId=me")
		want(project, 200, "")
		if project.body["organizationRole"] != "editor" || project.body["effectiveProjectRole"] != "editor" || project.body["directRole"] != "editor" || project.body["lastAdministrator"].(bool) {
			t.Fatalf("project explanation %s", project.raw)
		}
		sources := project.body["sources"].([]any)
		if len(sources) != 2 {
			t.Fatalf("organization + direct expected, got %s", project.raw)
		}
		orgSource := sources[0].(map[string]any)
		if orgSource["kind"] != "organization" || orgSource["scope"] != "organization" || orgSource["role"] != "editor" {
			t.Fatalf("organization admission source %s", project.raw)
		}
		if sources[1].(map[string]any)["kind"] != "direct" || sources[1].(map[string]any)["inherited"] != false {
			t.Fatalf("direct source %s", project.raw)
		}

		space := explain("ma", "?userId=me&spaceId=ms")
		want(space, 200, "")
		if space.body["mode"] != "inherit" || space.body["directRole"] != "viewer" {
			t.Fatalf("space explanation %s", space.raw)
		}
		kinds := map[string]bool{}
		for _, raw := range space.body["sources"].([]any) {
			source := raw.(map[string]any)
			kinds[source["kind"].(string)] = true
		}
		if !kinds["organization"] || !kinds["direct"] || !kinds["team"] {
			t.Fatalf("organization/direct/team not distinguished: %s", space.raw)
		}
		if !has(stringsIn(space, "effectiveActions"), "approve") {
			t.Fatalf("team reviewer did not supplement the direct role: %s", space.raw)
		}
		var teamSource map[string]any
		for _, raw := range space.body["sources"].([]any) {
			source := raw.(map[string]any)
			if source["kind"] == "team" {
				teamSource = source
			}
		}
		if teamSource == nil || teamSource["scope"] != "space" || teamSource["teamId"] != "mt" || teamSource["teamName"] != "Member Team" {
			t.Fatalf("team source details %s", space.raw)
		}

		lastAdmin := explain("ma", "?userId=ma")
		want(lastAdmin, 200, "")
		if !boolField(lastAdmin, "lastAdministrator") {
			t.Fatalf("last administrator not explained: %s", lastAdmin.raw)
		}
	})

	t.Run("restricted_and_custom_scopes_explain_the_block_reason", func(t *testing.T) {
		restricted := explain("ma", "?userId=me&spaceId=mrs")
		want(restricted, 200, "")
		if restricted.body["mode"] != "restricted" || len(restricted.body["effectiveActions"].([]any)) != 0 || restricted.body["blockedReason"] != "SPACE_RESTRICTED" {
			t.Fatalf("restricted explanation %s", restricted.raw)
		}
		custom := explain("ma", "?userId=me&documentId=mcd2")
		want(custom, 200, "")
		if custom.body["mode"] != "custom" || len(custom.body["effectiveActions"].([]any)) != 0 || custom.body["blockedReason"] != "DOCUMENT_CUSTOM" {
			t.Fatalf("custom explanation %s", custom.raw)
		}
		granted := explain("ma", "?userId=me&documentId=mcd")
		want(granted, 200, "")
		if granted.body["directRole"] != "viewer" || granted.body["blockedReason"] != nil || !has(stringsIn(granted, "effectiveActions"), "read") {
			t.Fatalf("document grant explanation %s", granted.raw)
		}
	})

	t.Run("direct_removal_keeps_team_inheritance", func(t *testing.T) {
		view := call("getPermissions", "GET", "/projects/mp/permissions?spaceId=ms", "ma", "", "")
		want(view, 200, "")
		removed := call("updatePermissions", "PUT", "/projects/mp/permissions?spaceId=ms", "ma", `{"userId":"me","role":null}`, view.etag)
		want(removed, 200, "")
		after := explain("ma", "?userId=me&spaceId=ms")
		want(after, 200, "")
		if after.body["directRole"] != nil {
			t.Fatalf("direct role still present: %s", after.raw)
		}
		var team bool
		for _, raw := range after.body["sources"].([]any) {
			source := raw.(map[string]any)
			if source["kind"] == "team" && source["scope"] == "space" {
				team = true
			}
		}
		if !team || !has(stringsIn(after, "effectiveActions"), "approve") {
			t.Fatalf("Team inheritance was removed with the direct grant: %s", after.raw)
		}
	})

	t.Run("remove_revokes_in_organization_authorization", func(t *testing.T) {
		want(call("removeOrganizationMember", "DELETE", "/organizations/mo/members/late", "mr", "", ""), 403, "FORBIDDEN")
		want(call("removeOrganizationMember", "DELETE", "/organizations/mo/members/ghost", "ma", "", ""), 404, "NOT_FOUND")
		want(call("removeOrganizationMember", "DELETE", "/organizations/mo/members/ma", "ma", "", ""), 409, "LAST_ADMINISTRATOR")
		// me has a direct Project role, a direct Space role, a direct Document
		// role and a Team membership; removing admission removes all of them.
		if n := count("SELECT count(*) FROM project_memberships WHERE project_id='mp' AND user_id='me'"); n != 1 {
			t.Fatalf("seed is wrong: %d", n)
		}
		want(call("removeOrganizationMember", "DELETE", "/organizations/mo/members/me", "ma", "", ""), 204, "")
		for _, q := range []struct {
			query string
			args  []any
		}{
			{"SELECT count(*) FROM project_memberships WHERE project_id='mp' AND user_id=$1", []any{"me"}},
			{"SELECT count(*) FROM space_role_grants WHERE space_id='ms' AND user_id=$1", []any{"me"}},
			{"SELECT count(*) FROM document_role_grants WHERE document_id='mcd' AND user_id=$1", []any{"me"}},
			{"SELECT count(*) FROM team_memberships WHERE team_id='mt' AND user_id=$1", []any{"me"}},
			{"SELECT count(*) FROM organization_memberships WHERE organization_id='mo' AND user_id=$1", []any{"me"}},
		} {
			if n := count(q.query, q.args...); n != 0 {
				t.Fatalf("leftover authorization row: %s=%d", q.query, n)
			}
		}
		want(call("explainEffectivePermissions", "GET", "/projects/mp/permissions/explain?userId=me", "ma", "", ""), 404, "NOT_FOUND")
	})
}

// P8-T026: Organization membership writes fire a trigger that UPDATEs
// organizations.permission_generation. Two concurrent creates that each hold
// only FOR SHARE on that row deadlock (40P01) while both wait for the trigger's
// exclusive lock. The mutation path must serialize on the Organization row and
// answer 201 for every caller.
func TestConcurrentOrganizationMemberCreateDoesNotDeadlock(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('mco','Member Concurrency Org');
INSERT INTO users(id,display_name) VALUES('mca','Member Concurrency Admin');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES('mco','mca','administrator');`)
	adminToken := strings.Repeat("mca", 24)
	sum := sha256.Sum256([]byte(adminToken))
	exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), "mca")
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()

	const workers = 8
	var wg sync.WaitGroup
	statuses := make([]int, workers)
	bodies := make([]string, workers)
	for index := 0; index < workers; index += 1 {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			body := fmt.Sprintf(`{"email":"mco-member-%02d@example.com","displayName":"MCO Member %02d","initialPassword":"P8T026-Concurrent-Pass!","role":"viewer"}`, index, index)
			req, e := http.NewRequest("POST", server.URL+"/api/v1/organizations/mco/members", strings.NewReader(body))
			if e != nil {
				statuses[index] = -1
				bodies[index] = e.Error()
				return
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+adminToken)
			req.Header.Set("Idempotency-Key", fmt.Sprintf("p8t026-member-concurrent-%02d", index))
			client := &http.Client{Timeout: 30 * time.Second}
			res, e := client.Do(req)
			if e != nil {
				statuses[index] = -1
				bodies[index] = e.Error()
				return
			}
			defer res.Body.Close()
			raw, _ := io.ReadAll(res.Body)
			statuses[index] = res.StatusCode
			bodies[index] = string(raw)
		}(index)
	}
	wg.Wait()
	for index, status := range statuses {
		if status != 201 {
			t.Fatalf("concurrent create %d -> %d: %s", index, status, bodies[index])
		}
	}
	var members int
	if e := pool.QueryRow(ctx, "SELECT count(*) FROM organization_memberships WHERE organization_id='mco'").Scan(&members); e != nil {
		t.Fatal(e)
	}
	if members != workers+1 {
		t.Fatalf("members = %d, want %d", members, workers+1)
	}
}
