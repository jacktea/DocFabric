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

func TestSitesIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable PostgreSQL and HTTP")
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
	exec(`INSERT INTO organizations(id,name) VALUES('sto','Sites'),('stx','Foreign');
 INSERT INTO users(id,display_name) VALUES('stad','Admin'),('stowner','Owner'),('stviewer','Viewer'),('steditor','Editor'),('stforeign','Foreign');
 INSERT INTO organization_memberships VALUES('sto','stad','administrator'),('sto','stowner','viewer'),('sto','stviewer','viewer'),('sto','steditor','editor'),('stx','stforeign','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('stp','sto','Sites','en','st0'),('stp2','sto','Other','en','st0'),('stfx','stx','Foreign','en','st0');
 INSERT INTO project_memberships VALUES('stp','stad','administrator'),('stp','stowner','viewer'),('stp','stviewer','viewer'),('stp','steditor','editor'),('stp2','stad','administrator'),('stfx','stforeign','administrator');`)
	tokens := map[string]string{}
	for i, user := range []string{"stad", "stowner", "stviewer", "steditor", "stforeign"} {
		token := strings.Repeat(fmt.Sprint(i+1), 43)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer func() { server.Close() }()
	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var encoded []byte
		if body != nil {
			encoded, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(encoded))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			r.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		operation := "getSite"
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/site-pins"):
			operation = "getSitePins"
			if method == "PUT" {
				operation = "replaceSitePins"
			}
		case strings.HasSuffix(route, "/sites"):
			operation = "listSites"
			if method == "POST" {
				operation = "createSite"
			}
		case strings.HasSuffix(route, "/draft"):
			operation = "saveSiteDraft"
		case strings.HasPrefix(route, "/sites/") && method == "PATCH":
			operation = "updateSite"
		}
		if response.StatusCode < 500 {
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
		return liveProjectResult{status: response.StatusCode, body: decoded, raw: raw, etag: response.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d %s got %d %s", status, code, r.status, r.raw)
		}
	}
	create := func(project, key, name, user, template, owner string) liveProjectResult {
		return request("POST", "/projects/"+project+"/sites", user, map[string]any{"name": name, "template": template, "ownerUserId": owner}, map[string]string{"Idempotency-Key": key})
	}
	cloneDraft := func(r liveProjectResult) map[string]any {
		b, _ := json.Marshal(r.body["draft"])
		var d map[string]any
		_ = json.Unmarshal(b, &d)
		return d
	}
	tag := func(r liveProjectResult) map[string]string { return map[string]string{"If-Match": r.etag} }
	first := create("stp", "site-intent-00001", "Help", "stad", "help-center", "stowner")
	want(first, 201, "")
	id := first.body["siteId"].(string)
	path := "/sites/" + id
	t.Run("creation_defaults_replay_and_template_are_not_types", func(t *testing.T) {
		draft := cloneDraft(first)
		if _, hasPV := draft["productVersionId"]; hasPV || draft["defaultLocale"] != "en" || first.body["currentPublicationId"] != nil {
			t.Fatal(first.body)
		}
		replay := create("stp", "site-intent-00001", "Help", "stad", "help-center", "stowner")
		want(replay, 201, "")
		if string(first.raw) != string(replay.raw) || first.etag != replay.etag {
			t.Fatal("replay changed")
		}
		want(create("stp", "site-intent-00001", "Different", "stad", "help-center", "stowner"), 409, "IDEMPOTENCY_KEY_REUSED")
		want(create("stp", "site-intent-00002", "Invalid owner", "stad", "help-center", "stforeign"), 422, "VALIDATION_FAILED")
		want(create("stp", "site-intent-00003", "Denied", "steditor", "help-center", "steditor"), 403, "FORBIDDEN")
		for i, template := range []string{"developer-portal", "internal-knowledge", "partner-portal", "blank"} {
			r := create("stp", fmt.Sprintf("site-template-%04d", i), template, "stad", template, "stad")
			want(r, 201, "")
			if _, ok := r.body["type"]; ok {
				t.Fatal("permanent type")
			}
		}
		exec("UPDATE projects SET default_locale='zh-CN' WHERE id='stp'")
		current := request("GET", path, "stad", nil, nil)
		if _, hasPV := cloneDraft(current)["productVersionId"]; hasPV || cloneDraft(current)["defaultLocale"] != "en" {
			t.Fatal("existing draft changed")
		}
		later := create("stp", "site-intent-00004", "Later", "stad", "blank", "stad")
		want(later, 201, "")
		if _, hasPV := cloneDraft(later)["productVersionId"]; hasPV || cloneDraft(later)["defaultLocale"] != "zh-CN" {
			t.Fatal("new defaults not copied")
		}
		server.Close()
		server = httptest.NewServer(NewRouter(pool, core.New(pool)))
		want(request("GET", path, "stad", nil, nil), 200, "")
	})
	t.Run("read_visibility_owner_and_conditional_draft_isolation", func(t *testing.T) {
		want(request("GET", path, "", nil, nil), 401, "UNAUTHENTICATED")
		for _, p := range []string{path, "/sites/missing"} {
			r := request("GET", p, "stforeign", nil, nil)
			want(r, 404, "NOT_FOUND")
			delete(r.body, "traceId")
			expected := request("GET", "/sites/missing", "stforeign", nil, nil)
			delete(expected.body, "traceId")
			a, _ := json.Marshal(r.body)
			b, _ := json.Marshal(expected.body)
			if string(a) != string(b) {
				t.Fatal("404 leaked identity")
			}
		}
		r := request("GET", path, "stowner", nil, nil)
		d := cloneDraft(r)
		d["name"] = "Owner saved"
		d["themePreset"] = "developer-portal"
		d["accessMode"] = "restricted"
		want(request("PUT", path+"/draft", "stowner", d, nil), 428, "PRECONDITION_REQUIRED")
		want(request("PUT", path+"/draft", "stowner", d, map[string]string{"If-Match": "*"}), 400, "MALFORMED_REQUEST")
		saved := request("PUT", path+"/draft", "stowner", d, tag(r))
		want(saved, 200, "")
		if saved.body["currentPublicationId"] != nil {
			t.Fatal("draft published")
		}
		want(request("PUT", path+"/draft", "stowner", d, tag(r)), 412, "RESOURCE_CONFLICT")
		viewer := request("GET", path, "stviewer", nil, nil)
		want(request("PUT", path+"/draft", "stviewer", cloneDraft(viewer), tag(viewer)), 403, "FORBIDDEN")
		want(request("PATCH", path, "stowner", map[string]string{"ownerUserId": "stad"}, tag(saved)), 403, "FORBIDDEN")
		before := count("SELECT count(*) FROM core_change_audit WHERE project_id='stp'")
		for _, change := range []map[string]any{{"currentPublicationId": "pub-illegal"}, {"type": "fixed"}, {"defaultLocale": "fr"}, {"productVersionId": "stfv"}, {"productVersionId": nil}, {"fallbackLocale": "en"}, {"enabledLocales": []string{"en", "EN"}}, {"description": nil}, {"canonicalUrl": "javascript:alert(1)"}} {
			bad := cloneDraft(saved)
			for k, v := range change {
				bad[k] = v
			}
			want(request("PUT", path+"/draft", "stowner", bad, tag(saved)), 422, "VALIDATION_FAILED")
		}
		if count("SELECT count(*) FROM core_change_audit WHERE project_id='stp'") != before {
			t.Fatal("rejected draft emitted audit")
		}
		// A trusted future Publication pointer remains fixed across subsequent saves.
		exec("UPDATE sites SET current_publication_id='publication-existing' WHERE id=$1", id)
		r = request("GET", path, "stad", nil, nil)
		d = cloneDraft(r)
		d["description"] = "Draft text only"
		d["missingLocalePolicy"] = "fallback"
		d["fallbackLocale"] = "en"
		saved = request("PUT", path+"/draft", "stad", d, tag(r))
		want(saved, 200, "")
		if saved.body["currentPublicationId"] != "publication-existing" {
			t.Fatal("changed active publication")
		}
		r = request("PATCH", path, "stad", map[string]string{"ownerUserId": "stforeign"}, tag(saved))
		want(r, 422, "VALIDATION_FAILED")
		r = request("PATCH", path, "stad", map[string]string{"ownerUserId": "steditor"}, tag(saved))
		want(r, 200, "")
		want(request("PUT", path+"/draft", "stowner", cloneDraft(r), tag(r)), 403, "FORBIDDEN")
		// A historical owner identity cannot bypass current Project admission.
		exec("DELETE FROM project_memberships WHERE project_id='stp' AND user_id='steditor'")
		want(request("GET", path, "steditor", nil, nil), 404, "NOT_FOUND")
		want(request("PUT", path+"/draft", "steditor", cloneDraft(r), tag(r)), 404, "NOT_FOUND")
		exec("INSERT INTO project_memberships VALUES('stp','steditor','editor')")
	})
	t.Run("concurrent_saves_pins_and_atomic_rollback", func(t *testing.T) {
		current := request("GET", path, "stad", nil, nil)
		d := cloneDraft(current)
		d["description"] = "concurrent"
		var wg sync.WaitGroup
		results := make(chan liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func() { defer wg.Done(); results <- request("PUT", path+"/draft", "stad", d, tag(current)) }()
		}
		wg.Wait()
		close(results)
		statuses := map[int]int{}
		for r := range results {
			statuses[r.status]++
		}
		if statuses[200] != 1 || statuses[412] != 1 {
			t.Fatal(statuses)
		}
		ids := []string{id}
		for i := 0; i < 3; i++ {
			r := create("stp", fmt.Sprintf("site-pins-%06d", i), fmt.Sprint("Pin ", i), "stad", "blank", "stad")
			want(r, 201, "")
			ids = append(ids, r.body["siteId"].(string))
		}
		pins := request("GET", "/projects/stp/site-pins", "stad", nil, nil)
		want(pins, 200, "")
		before := count("SELECT count(*) FROM core_change_audit WHERE project_id='stp'")
		for _, bad := range [][]string{ids, {id, id}, {"missing"}} {
			want(request("PUT", "/projects/stp/site-pins", "stad", map[string]any{"siteIds": bad}, tag(pins)), 422, "VALIDATION_FAILED")
		}
		if count("SELECT count(*) FROM core_change_audit WHERE project_id='stp'") != before {
			t.Fatal("invalid pins emitted audit")
		}
		other := create("stp2", "site-other-00001", "Other", "stad", "blank", "stad")
		want(other, 201, "")
		want(request("PUT", "/projects/stp/site-pins", "stad", map[string]any{"siteIds": []string{other.body["siteId"].(string)}}, tag(pins)), 422, "VALIDATION_FAILED")
		viewer := request("GET", "/projects/stp/site-pins", "stviewer", nil, nil)
		want(request("PUT", "/projects/stp/site-pins", "stviewer", map[string]any{"siteIds": []string{id}}, tag(viewer)), 403, "FORBIDDEN")
		pins = request("PUT", "/projects/stp/site-pins", "stad", map[string]any{"siteIds": ids[:3]}, tag(pins))
		want(pins, 200, "")
		stale := pins
		results = make(chan liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results <- request("PUT", "/projects/stp/site-pins", "stad", map[string]any{"siteIds": ids[i : i+3]}, tag(stale))
			}(i)
		}
		wg.Wait()
		close(results)
		statuses = map[int]int{}
		for r := range results {
			statuses[r.status]++
		}
		if statuses[200] != 1 || statuses[412] != 1 {
			t.Fatal(statuses)
		}
		// Force the audit INSERT to fail, proving rollback of the preceding draft,
		// event and strong version. Infrastructure failures are deliberately 500.
		exec(`CREATE FUNCTION site_test_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.project_id='stp' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER site_test_audit_fail BEFORE INSERT ON core_change_audit FOR EACH ROW EXECUTE FUNCTION site_test_audit_fail()`)
		current = request("GET", path, "stad", nil, nil)
		d = cloneDraft(current)
		d["name"] = "must rollback"
		before = count("SELECT count(*) FROM outbox_events WHERE project_id='stp'")
		want(request("PUT", path+"/draft", "stad", d, tag(current)), 500, "")
		after := request("GET", path, "stad", nil, nil)
		if current.etag != after.etag || count("SELECT count(*) FROM outbox_events WHERE project_id='stp'") != before {
			t.Fatal("failed audit did not rollback")
		}
		exec("DROP TRIGGER site_test_audit_fail ON core_change_audit; DROP FUNCTION site_test_audit_fail()")
		if count("SELECT count(*) FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id WHERE e.project_id='stp' AND e.payload->'target'->>'kind' IN ('site','site_pins')") == 0 {
			t.Fatal("missing atomic site events")
		}
		if count("SELECT count(*) FROM outbox_events WHERE project_id='stp' AND (payload::text LIKE '%Draft text only%' OR payload::text LIKE '%Help%')") != 0 {
			t.Fatal("draft content leaked into events")
		}
	})
	t.Run("snapshot_ascii_scope_expiry_and_archived_freeze", func(t *testing.T) {
		for _, id := range []string{"st_Z", "st_a"} {
			exec("INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version) SELECT $1,'stp','stad',draft,'sort0' FROM sites LIMIT 1", id)
		}
		var cursor string
		seen := []string{}
		for {
			p := "/projects/stp/sites?limit=1"
			if cursor != "" {
				p += "&cursor=" + cursor
			}
			r := request("GET", p, "stad", nil, nil)
			want(r, 200, "")
			seen = append(seen, r.body["items"].([]any)[0].(map[string]any)["siteId"].(string))
			if r.body["nextCursor"] == nil {
				break
			}
			cursor = r.body["nextCursor"].(string)
		}
		zi, ai := -1, -1
		for i, id := range seen {
			if id == "st_Z" {
				zi = i
			}
			if id == "st_a" {
				ai = i
			}
		}
		if zi < 0 || ai < 0 || zi >= ai {
			t.Fatal("not ASCII ordered", seen)
		}
		firstPage := request("GET", "/projects/stp/sites?limit=1", "stad", nil, nil)
		cursor = firstPage.body["nextCursor"].(string)
		exec("INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version) SELECT 'st_snapshot_new','stp','stad',draft,'snapshot0' FROM sites LIMIT 1")
		exec(`UPDATE sites SET draft=jsonb_set(draft,'{name}','"Changed after snapshot"') WHERE id='st_a'`)
		continuation := cursor
		foundUpdated := false
		seenSites := map[string]bool{firstPage.body["items"].([]any)[0].(map[string]any)["siteId"].(string): true}
		for continuation != "" {
			page := request("GET", "/projects/stp/sites?limit=1&cursor="+continuation, "stad", nil, nil)
			want(page, 200, "")
			item := page.body["items"].([]any)[0].(map[string]any)
			sid := item["siteId"].(string)
			if seenSites[sid] {
				t.Fatalf("duplicate site in keyset traversal: %s", sid)
			}
			seenSites[sid] = true
			if sid == "st_a" {
				foundUpdated = true
				if item["draft"].(map[string]any)["name"] != "Changed after snapshot" {
					t.Fatal("keyset did not reflect live updated draft")
				}
			}
			continuation = ""
			if next := page.body["nextCursor"]; next != nil {
				continuation = next.(string)
			}
		}
		if !foundUpdated {
			t.Fatal("keyset lost its existing Site")
		}
		var siteSnapExists bool
		if e := pool.QueryRow(context.Background(), "SELECT to_regclass('public.site_list_snapshots') IS NOT NULL").Scan(&siteSnapExists); e != nil || siteSnapExists {
			t.Fatalf("expected site_list_snapshots to be dropped by migration 0017, exists=%v (%v)", siteSnapExists, e)
		}
		want(request("GET", "/projects/stp/sites?limit=2&cursor="+cursor, "stad", nil, nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/stp2/sites?limit=1&cursor="+cursor, "stad", nil, nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/stp/sites?limit=1&cursor="+cursor, "stviewer", nil, nil), 400, "INVALID_CURSOR")
		shortSrv := httptest.NewServer(NewRouter(pool, core.New(pool).SetCursorTTL(10*time.Millisecond)))
		defer shortSrv.Close()
		shortReq, _ := http.NewRequest("GET", shortSrv.URL+"/api/v1/projects/stp/sites?limit=1", nil)
		shortReq.Header.Set("Authorization", "Bearer "+tokens["stad"])
		shortResp, e := http.DefaultClient.Do(shortReq)
		if e != nil {
			t.Fatal(e)
		}
		var shortBody map[string]any
		_ = json.NewDecoder(shortResp.Body).Decode(&shortBody)
		_ = shortResp.Body.Close()
		expiredCursor := shortBody["nextCursor"].(string)
		time.Sleep(25 * time.Millisecond)
		want(request("GET", "/projects/stp/sites?limit=1&cursor="+expiredCursor, "stad", nil, nil), 400, "INVALID_CURSOR")
		firstPage = request("GET", "/projects/stp/sites?limit=1", "stad", nil, nil)
		cursor = firstPage.body["nextCursor"].(string)
		exec("UPDATE project_memberships SET role='reviewer' WHERE project_id='stp' AND user_id='stviewer'")
		want(request("GET", "/projects/stp/sites?limit=1&cursor="+cursor, "stad", nil, nil), 400, "INVALID_CURSOR")
		r := request("GET", path, "stad", nil, nil)
		pins := request("GET", "/projects/stp/site-pins", "stad", nil, nil)
		exec("UPDATE projects SET lifecycle='archived' WHERE id='stp'")
		want(create("stp", "site-after-archive", "Archived", "stad", "blank", "stad"), 409, "ARCHIVED")
		want(request("PUT", path+"/draft", "stad", cloneDraft(r), tag(r)), 409, "ARCHIVED")
		want(request("PATCH", path, "stad", map[string]string{"ownerUserId": "stad"}, tag(r)), 409, "ARCHIVED")
		want(request("PUT", "/projects/stp/site-pins", "stad", map[string]any{"siteIds": []string{}}, tag(pins)), 409, "ARCHIVED")
		want(request("GET", path, "stad", nil, nil), 200, "")
	})
}
