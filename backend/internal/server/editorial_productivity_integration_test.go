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
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestEditorialProductivityIntegration(t *testing.T) {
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
			t.Fatalf("%s: %v", sql, e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var v string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&v); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return v
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return n
	}
	kdoc := `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"body"}]}]}`
	exec(`INSERT INTO organizations(id,name) VALUES('e34o','Editorial Org'),('e34fo','Foreign Org');
 INSERT INTO users(id,display_name,username) VALUES
  ('e34admin','Admin','e34admin'),('e34editor','Editor','e34editor'),('e34reviewer','Reviewer One','e34reviewer'),
  ('e34reviewer2','Reviewer Two','e34reviewer2'),('e34viewer','Viewer','e34viewer'),('e34teamrev','Team Reviewer','e34teamrev'),
  ('e34spacerev','Space Reviewer','e34spacerev'),('e34docrev','Document Reviewer','e34docrev'),('e34foreign','Foreign','e34foreign');
 INSERT INTO organization_memberships VALUES
  ('e34o','e34admin','administrator'),('e34o','e34editor','editor'),('e34o','e34reviewer','reviewer'),
  ('e34o','e34reviewer2','reviewer'),('e34o','e34viewer','viewer'),('e34o','e34teamrev','viewer'),
  ('e34o','e34spacerev','viewer'),('e34o','e34docrev','editor'),('e34fo','e34foreign','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('e34p','e34o','Editorial Project','en','e34m1'),('e34fp','e34fo','Foreign Project','en','e34m1');
 INSERT INTO project_memberships VALUES
  ('e34p','e34admin','administrator'),('e34p','e34editor','editor'),('e34p','e34reviewer','reviewer'),
  ('e34p','e34reviewer2','reviewer'),('e34p','e34viewer','viewer'),('e34p','e34spacerev','viewer'),('e34p','e34docrev','editor'),
  ('e34fp','e34foreign','administrator');
 INSERT INTO teams(id,organization_id,name,metadata_version) VALUES('e34team','e34o','Editorial Team','tm1');
 INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES('e34team','e34o','e34teamrev');
 INSERT INTO project_team_role_grants(project_id,organization_id,team_id,role) VALUES('e34p','e34o','e34team','reviewer');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('e34s','e34p','Main','inherit'),('e34sr','e34p','Restricted','restricted'),('e34fs','e34fp','Foreign','inherit');
 INSERT INTO space_role_grants(space_id,user_id,role) VALUES('e34sr','e34spacerev','reviewer');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
  ('e34folder','e34s','folder',NULL,1,'Folder','folder','n1');
 INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug) VALUES
  ('e34doc_a','e34p','e34s',NULL,'d1','doc-a'),
  ('e34doc_filter','e34p','e34s',NULL,'d1','doc-filter'),
  ('e34doc_unassigned','e34p','e34s',NULL,'d1','doc-unassigned'),
  ('e34doc_b','e34p','e34s',NULL,'d1','doc-b'),
  ('e34doc_bs','e34p','e34s',NULL,'d1','doc-bs'),
  ('e34doc_c','e34p','e34s','e34editor','d1','doc-c'),
  ('e34doc_d','e34p','e34s',NULL,'d1','doc-d'),
  ('e34doc_soft','e34p','e34s',NULL,'d1','doc-soft'),
  ('e34doc_archvar','e34p','e34s',NULL,'d1','doc-archvar'),
  ('e34doc_restricted','e34p','e34sr',NULL,'d1','doc-restricted'),
  ('e34doc_custom','e34p','e34s',NULL,'d1','doc-custom'),
  ('e34doc_foreign','e34fp','e34fs',NULL,'d1','doc-foreign');
 UPDATE documents SET permission_mode='custom' WHERE id='e34doc_custom';
 INSERT INTO document_role_grants(document_id,user_id,role) VALUES('e34doc_custom','e34docrev','reviewer');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
  ('e34doc_a','e34s','document',NULL,2,'e34doc_a','n1'),
  ('e34doc_filter','e34s','document',NULL,3,'e34doc_filter','n1'),
  ('e34doc_unassigned','e34s','document',NULL,4,'e34doc_unassigned','n1'),
  ('e34doc_b','e34s','document',NULL,5,'e34doc_b','n1'),
  ('e34doc_bs','e34s','document',NULL,6,'e34doc_bs','n1'),
  ('e34doc_c','e34s','document',NULL,7,'e34doc_c','n1'),
  ('e34doc_d','e34s','document',NULL,8,'e34doc_d','n1'),
  ('e34doc_soft','e34s','document',NULL,9,'e34doc_soft','n1'),
  ('e34doc_archvar','e34s','document',NULL,10,'e34doc_archvar','n1'),
  ('e34doc_restricted','e34sr','document',NULL,1,'e34doc_restricted','n1'),
  ('e34doc_custom','e34s','document',NULL,11,'e34doc_custom','n1'),
  ('e34doc_foreign','e34fs','document',NULL,1,'e34doc_foreign','n1');`)
	exec(`INSERT INTO document_variants(document_id,locale) VALUES
  ('e34doc_a','en'),('e34doc_a','zh-CN'),
  ('e34doc_filter','en'),('e34doc_filter','zh-CN'),
  ('e34doc_unassigned','en'),
  ('e34doc_b','en'),('e34doc_bs','en'),('e34doc_c','en'),('e34doc_d','en'),('e34doc_soft','en'),
  ('e34doc_archvar','en'),('e34doc_archvar','zh-CN'),
  ('e34doc_restricted','en'),('e34doc_custom','en'),('e34doc_foreign','en');`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('e34doc_a','en','wca1','Doc A EN','Public',$1::jsonb),('e34doc_a','zh-CN','wca2','Doc A ZH','Internal',$1::jsonb),
  ('e34doc_filter','en','wcf1','Filter EN','Internal',$1::jsonb),('e34doc_filter','zh-CN','wcf2','Filter ZH','Internal',$1::jsonb),
  ('e34doc_unassigned','en','wcu1','Unassigned','Internal',$1::jsonb),
  ('e34doc_b','en','wcb1','Doc B','Internal',$1::jsonb),('e34doc_bs','en','wcbs1','Bulk Submit','Internal',$1::jsonb),
  ('e34doc_c','en','wcc1','Doc C','Internal',$1::jsonb),('e34doc_d','en','wcd1','Doc D','Internal',$1::jsonb),
  ('e34doc_soft','en','wcs1','Doc Soft','Internal',$1::jsonb),
  ('e34doc_archvar','en','wcav1','Archived Variant','Public',$1::jsonb),('e34doc_archvar','zh-CN','wcav2','Archived Variant ZH','Internal',$1::jsonb),
  ('e34doc_restricted','en','wcr1','Restricted','Internal',$1::jsonb),
  ('e34doc_custom','en','wccu1','Custom','Internal',$1::jsonb),
  ('e34doc_foreign','en','wcfo1','Foreign','Internal',$1::jsonb)`, kdoc)
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
  ('e34doc_a','en',1,'wca1','Doc A EN','Public',$1::jsonb),
  ('e34doc_filter','en',1,'wcf1','Filter EN','Internal',$1::jsonb),
  ('e34doc_filter','zh-CN',1,'wcf2','Filter ZH','Internal',$1::jsonb),
  ('e34doc_unassigned','en',1,'wcu1','Unassigned','Internal',$1::jsonb),
  ('e34doc_b','en',1,'wcb1','Doc B','Internal',$1::jsonb),
  ('e34doc_soft','en',1,'wcs1','Doc Soft','Internal',$1::jsonb),
  ('e34doc_foreign','en',1,'wcfo1','Foreign','Internal',$1::jsonb)`, kdoc)
	exec(`UPDATE document_variants SET editorial_state='in_review',review_revision=1,assigned_reviewer_user_id='e34reviewer',assigned_at=clock_timestamp()
 WHERE (document_id='e34doc_a' AND locale='en') OR (document_id='e34doc_filter' AND locale='en') OR document_id IN ('e34doc_soft');
 UPDATE document_variants SET editorial_state='in_review',review_revision=1 WHERE document_id='e34doc_unassigned' AND locale='en';
 UPDATE document_variants SET editorial_state='in_review',review_revision=1,assigned_reviewer_user_id='e34reviewer2',assigned_at=clock_timestamp()
 WHERE document_id='e34doc_filter' AND locale='zh-CN';
 UPDATE document_variants SET editorial_state='archived' WHERE document_id='e34doc_archvar' AND locale='en';`)
	exec(`INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reviewer_user_id,reason) VALUES
  ('e34ed_a1','e34doc_a','en',1,'submit',1,'e34editor','e34reviewer',NULL),
  ('e34ed_f1','e34doc_filter','en',1,'submit',1,'e34editor','e34reviewer',NULL),
  ('e34ed_f2','e34doc_filter','zh-CN',1,'submit',1,'e34editor','e34reviewer2',NULL),
  ('e34ed_s1','e34doc_soft','en',1,'submit',1,'e34editor','e34reviewer',NULL);`)
	exec(`INSERT INTO document_annotation_threads
 (id,organization_id,project_id,document_id,locale,status,created_by_user_id,anchor_kind,anchor_payload,anchor_context,comment_count,metadata_version)
 VALUES('e34thread_f1','e34o','e34p','e34doc_filter','en','open','e34editor','block',
  '{"kind":"block","blockId":"p1","blockType":"paragraph","excerpt":"body"}'::jsonb,'{}'::jsonb,1,'tv1');`)
	exec(`INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,lifecycle,draft,metadata_version)
 VALUES('e34site','e34p','e34o','e34admin','e34-site','active','{"name":"Editorial Site"}'::jsonb,'sm1');
 INSERT INTO site_sources(site_id,sources,metadata_version) VALUES('e34site','[{"kind":"subtree","label":"Docs","spaceId":"e34s","rootNodeId":"e34doc_d"}]'::jsonb,'ss1');
 INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,snapshot_no,metadata_version)
 VALUES('e34pub','e34site','e34p','{"schema":"publication","version":1}'::jsonb,'{}'::jsonb,'{}'::jsonb,'e34admin',1,'pm1');
 UPDATE sites SET current_publication_id='e34pub' WHERE id='e34site';
 INSERT INTO document_variants(document_id,locale) VALUES('e34doc_d','zh-CN');`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES('e34doc_d','zh-CN','wcd2','Doc D ZH','Internal',$1::jsonb)`, kdoc)
	tokens := map[string]string{}
	for _, u := range []string{"e34admin", "e34editor", "e34reviewer", "e34reviewer2", "e34viewer", "e34teamrev", "e34spacerev", "e34docrev", "e34foreign"} {
		token := "editorial-" + u + strings.Repeat("x", 32)
		tokens[u] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), u)
	}
	defer func() {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, "SELECT set_config('docfabric.publication_delete_confirmed','true',true)"); err != nil {
			return
		}
		if _, err = tx.Exec(ctx, "UPDATE sites SET current_publication_id=NULL WHERE id='e34site'"); err != nil {
			return
		}
		if _, err = tx.Exec(ctx, "DELETE FROM publications WHERE id='e34pub'"); err != nil {
			return
		}
		if _, err = tx.Exec(ctx, "DELETE FROM site_sources WHERE site_id='e34site'"); err != nil {
			return
		}
		if _, err = tx.Exec(ctx, "DELETE FROM sites WHERE id='e34site'"); err != nil {
			return
		}
		_ = tx.Commit(ctx)
	}()

	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	client := &http.Client{Timeout: 20 * time.Second}
	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		data, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		decoded := map[string]any{}
		if len(data) > 0 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("%d: %s", res.StatusCode, data)
			}
		}
		if res.Header.Get("Cache-Control") != "no-store" && res.StatusCode != 304 {
			t.Fatalf("%s %s missing no-store: %s", method, path, res.Header.Get("Cache-Control"))
		}
		route := strings.Split(path, "?")[0]
		operation := ""
		switch {
		case method == "POST" && strings.HasSuffix(route, "/documents/bulk"):
			operation = "bulkOperateDocuments"
		case strings.HasSuffix(route, "/editorial-settings"):
			operation = "getProjectEditorialSettings"
			if method == "PUT" {
				operation = "updateProjectEditorialSettings"
			}
		case strings.HasSuffix(route, "/editorial/reviewer-candidates"):
			operation = "listEditorialReviewerCandidates"
		case strings.HasSuffix(route, "/editorial/reviewer"):
			operation = "assignEditorialReviewer"
		case strings.HasSuffix(route, "/editorial"):
			operation = "getEditorial"
			if method == "POST" {
				operation = "applyEditorialAction"
			}
		case method == "GET" && strings.HasPrefix(route, "/projects/") && strings.HasSuffix(route, "/documents"):
			operation = "listProjectDocuments"
		case strings.HasSuffix(route, "/counts"):
			operation = "getProjectCounts"
		case strings.HasSuffix(route, "/governance"):
			operation = "getDocumentGovernance"
			if method == "PUT" {
				operation = "updateDocumentGovernance"
			}
		case method == "DELETE" && strings.Contains(route, "/organizations/") && strings.Contains(route, "/members/"):
			operation = "removeOrganizationMember"
		}
		if operation != "" && res.StatusCode < 500 {
			h := map[string]string{"cache-control": res.Header.Get("Cache-Control")}
			if res.StatusCode != 204 {
				h["content-type"] = res.Header.Get("Content-Type")
			}
			for _, k := range []string{"ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			var outBody any
			if res.StatusCode != 204 && strings.Contains(res.Header.Get("Content-Type"), "json") {
				outBody = decoded
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": operation, "status": res.StatusCode,
				"input": map[string]any{"headers": h, "body": outBody},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: data, etag: res.Header.Get("ETag"), headers: res.Header}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d/%s got %d: %s", status, code, r.status, r.raw)
		}
	}
	encode := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	edPath := func(id string) string { return "/documents/" + id + "/editorial?locale=en" }
	editorialDecisionCount := func(docID, locale string) int {
		return count(`SELECT count(*) FROM document_editorial_decisions WHERE document_id=$1 AND locale=$2`, docID, locale)
	}

	t.Run("reviewer_candidates_precision_and_pagination", func(t *testing.T) {
		candidates := func(docID, user, query string) liveProjectResult {
			return request("GET", "/documents/"+docID+"/editorial/reviewer-candidates"+query, user, nil, nil)
		}
		first := candidates("e34doc_a", "e34editor", "?limit=2")
		want(first, 200, "")
		items := first.body["items"].([]any)
		if len(items) != 2 {
			t.Fatalf("expected first page 2, got %s", first.raw)
		}
		seen := map[string]bool{}
		cursor := ""
		page := first
		for {
			for _, raw := range page.body["items"].([]any) {
				item := raw.(map[string]any)
				seen[item["userId"].(string)] = true
			}
			next, _ := page.body["nextCursor"].(string)
			if next == "" {
				break
			}
			cursor = next
			page = candidates("e34doc_a", "e34editor", "?limit=2&cursor="+cursor)
			want(page, 200, "")
		}
		if !seen["e34admin"] || !seen["e34reviewer"] || !seen["e34reviewer2"] || !seen["e34teamrev"] {
			t.Fatalf("candidates missing eligible approvers: %v", seen)
		}
		for _, excluded := range []string{"e34editor", "e34viewer", "e34spacerev", "e34docrev"} {
			if seen[excluded] {
				t.Fatalf("non-approver %s exposed in candidates: %v", excluded, seen)
			}
		}
		filtered := candidates("e34doc_a", "e34editor", "?q=Team")
		want(filtered, 200, "")
		fitems := filtered.body["items"].([]any)
		if len(fitems) != 1 || fitems[0].(map[string]any)["userId"] != "e34teamrev" {
			t.Fatalf("q filter mismatch: %s", filtered.raw)
		}
		want(candidates("e34doc_a", "e34editor", "?limit=0"), 400, "MALFORMED_REQUEST")
		if cursor != "" {
			want(candidates("e34doc_a", "e34editor", "?limit=2&cursor="+cursor+"x"), 400, "INVALID_CURSOR")
			want(candidates("e34doc_a", "e34editor", "?limit=2&q=Team&cursor="+cursor), 400, "INVALID_CURSOR")
		}
		restricted := candidates("e34doc_restricted", "e34admin", "")
		want(restricted, 200, "")
		restrictedIDs := map[string]bool{}
		for _, raw := range restricted.body["items"].([]any) {
			restrictedIDs[raw.(map[string]any)["userId"].(string)] = true
		}
		if !restrictedIDs["e34admin"] || !restrictedIDs["e34spacerev"] || restrictedIDs["e34reviewer"] || restrictedIDs["e34teamrev"] {
			t.Fatalf("restricted candidates wrong: %v", restrictedIDs)
		}
		custom := candidates("e34doc_custom", "e34admin", "")
		want(custom, 200, "")
		customIDs := map[string]bool{}
		for _, raw := range custom.body["items"].([]any) {
			customIDs[raw.(map[string]any)["userId"].(string)] = true
		}
		if !customIDs["e34admin"] || !customIDs["e34docrev"] || customIDs["e34reviewer"] || customIDs["e34teamrev"] {
			t.Fatalf("custom candidates wrong: %v", customIDs)
		}
		want(candidates("e34doc_a", "e34viewer", ""), 403, "FORBIDDEN")
		want(candidates("e34doc_a", "e34foreign", ""), 404, "NOT_FOUND")
	})

	t.Run("editorial_settings_defaults_validation_and_etag", func(t *testing.T) {
		initial := request("GET", "/projects/e34p/editorial-settings", "e34viewer", nil, nil)
		want(initial, 200, "")
		if initial.body["unresolvedAnnotationPolicy"] != "warn" || initial.body["updatedAt"] != nil || len(initial.body["rejectionTemplates"].([]any)) != 0 {
			t.Fatalf("unexpected defaults: %s", initial.raw)
		}
		repeat := request("GET", "/projects/e34p/editorial-settings", "e34viewer", nil, nil)
		want(repeat, 200, "")
		if repeat.etag != initial.etag || initial.etag == "" {
			t.Fatalf("default ETag not deterministic: %q %q", initial.etag, repeat.etag)
		}
		valid := map[string]any{
			"unresolvedAnnotationPolicy": "warn",
			"rejectionTemplates": []any{
				map[string]any{"id": "rej_1", "title": " Needs revision ", "body": " Please clarify. "},
			},
		}
		want(request("PUT", "/projects/e34p/editorial-settings", "e34editor", valid, map[string]string{"If-Match": initial.etag}), 403, "FORBIDDEN")
		want(request("PUT", "/projects/e34p/editorial-settings", "e34admin", valid, nil), 428, "PRECONDITION_REQUIRED")
		want(request("PUT", "/projects/e34p/editorial-settings", "e34admin", valid, map[string]string{"If-Match": "bad"}), 400, "MALFORMED_REQUEST")
		want(request("PUT", "/projects/e34p/editorial-settings", "e34admin", valid, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
		for _, bad := range []map[string]any{
			{"unresolvedAnnotationPolicy": "invalid", "rejectionTemplates": []any{}},
			{"unresolvedAnnotationPolicy": "warn", "rejectionTemplates": []any{map[string]any{"id": "a", "title": " ", "body": "x"}}},
			{"unresolvedAnnotationPolicy": "warn", "rejectionTemplates": []any{map[string]any{"id": "bad id", "title": "x", "body": "y"}}},
			{"unresolvedAnnotationPolicy": "warn", "rejectionTemplates": []any{
				map[string]any{"id": "dup", "title": "a", "body": "b"},
				map[string]any{"id": "dup", "title": "c", "body": "d"},
			}},
		} {
			want(request("PUT", "/projects/e34p/editorial-settings", "e34admin", bad, map[string]string{"If-Match": initial.etag}), 422, "VALIDATION_FAILED")
		}
		updated := request("PUT", "/projects/e34p/editorial-settings", "e34admin", valid, map[string]string{"If-Match": initial.etag})
		want(updated, 200, "")
		if updated.etag == initial.etag || updated.body["rejectionTemplates"].([]any)[0].(map[string]any)["title"] != "Needs revision" {
			t.Fatalf("settings update did not normalize/rotate: %s", updated.raw)
		}
		same := request("PUT", "/projects/e34p/editorial-settings", "e34admin", valid, map[string]string{"If-Match": updated.etag})
		want(same, 200, "")
		if same.etag != updated.etag {
			t.Fatalf("identical settings replacement rotated ETag: %q vs %q", same.etag, updated.etag)
		}
		blocked := request("PUT", "/projects/e34p/editorial-settings", "e34admin", map[string]any{
			"unresolvedAnnotationPolicy": "block", "rejectionTemplates": valid["rejectionTemplates"],
		}, map[string]string{"If-Match": updated.etag})
		want(blocked, 200, "")
		if blocked.etag == updated.etag || blocked.body["unresolvedAnnotationPolicy"] != "block" {
			t.Fatalf("settings policy change wrong: %s", blocked.raw)
		}
	})

	t.Run("list_filters_counts_and_cursor_binding", func(t *testing.T) {
		list := request("GET", "/projects/e34p/documents?limit=1", "e34admin", nil, nil)
		want(list, 200, "")
		cursor, _ := list.body["nextCursor"].(string)
		if cursor == "" {
			t.Fatal("expected continuation cursor")
		}
		want(request("GET", "/projects/e34p/documents?limit=1&cursor="+cursor+"x", "e34admin", nil, nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/e34p/documents?limit=1&hasOpenAnnotations=true&cursor="+cursor, "e34admin", nil, nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/e34p/documents?limit=1&assignedReviewerUserId=e34reviewer&cursor="+cursor, "e34admin", nil, nil), 400, "INVALID_CURSOR")

		jointHits := func(query, user string) map[string]bool {
			r := request("GET", "/projects/e34p/documents"+query, user, nil, nil)
			want(r, 200, "")
			ids := map[string]bool{}
			for _, raw := range r.body["items"].([]any) {
				ids[raw.(map[string]any)["documentId"].(string)] = true
			}
			return ids
		}
		zhNoOpen := jointHits("?locale=zh-CN&assignedReviewerUserId=e34reviewer2&hasOpenAnnotations=false", "e34admin")
		if !zhNoOpen["e34doc_filter"] {
			t.Fatalf("joint zh-CN/reviewer2/no-open did not match filter doc: %v", zhNoOpen)
		}
		for _, query := range []string{
			"?locale=zh-CN&assignedReviewerUserId=e34reviewer2&hasOpenAnnotations=true",
			"?locale=en&assignedReviewerUserId=e34reviewer2&hasOpenAnnotations=false",
			"?locale=zh-CN&assignedReviewerUserId=e34reviewer&hasOpenAnnotations=false",
		} {
			hits := jointHits(query, "e34admin")
			if hits["e34doc_filter"] {
				t.Fatalf("joint filter %s wrongly matched e34doc_filter: %v", query, hits)
			}
		}
		openHits := jointHits("?hasOpenAnnotations=true&locale=en", "e34admin")
		if !openHits["e34doc_filter"] {
			t.Fatalf("open annotation filter missed doc: %v", openHits)
		}
		unassigned := jointHits("?assignedReviewerUserId=unassigned", "e34admin")
		if !unassigned["e34doc_unassigned"] || unassigned["e34doc_b"] || unassigned["e34doc_filter"] {
			t.Fatalf("unassigned filter must be strict in_review live pointer null: %v", unassigned)
		}
		meHits := jointHits("?assignedReviewerUserId=me", "e34reviewer2")
		if !meHits["e34doc_filter"] || meHits["e34doc_a"] {
			t.Fatalf("me filter wrong: %v", meHits)
		}
		filteredDoc := request("GET", "/projects/e34p/documents?limit=100", "e34admin", nil, nil)
		want(filteredDoc, 200, "")
		for _, raw := range filteredDoc.body["items"].([]any) {
			doc := raw.(map[string]any)
			if doc["documentId"] != "e34doc_filter" {
				continue
			}
			if doc["totalUnresolvedAnnotationCount"].(float64) != 1 {
				t.Fatalf("document total unresolved wrong: %v", doc["totalUnresolvedAnnotationCount"])
			}
			for _, vraw := range doc["variants"].([]any) {
				v := vraw.(map[string]any)
				if v["locale"] == "en" {
					if v["assignedReviewerUserId"] != "e34reviewer" || v["assignedReviewerDisplayName"] != "Reviewer One" || v["unresolvedAnnotationCount"].(float64) != 1 {
						t.Fatalf("en variant summary wrong: %v", v)
					}
				}
				if v["locale"] == "zh-CN" {
					if v["assignedReviewerUserId"] != "e34reviewer2" || v["assignedReviewerDisplayName"] != "Reviewer Two" || v["unresolvedAnnotationCount"].(float64) != 0 {
						t.Fatalf("zh variant summary wrong: %v", v)
					}
				}
			}
		}
		countsReviewer := request("GET", "/projects/e34p/counts", "e34reviewer", nil, nil)
		want(countsReviewer, 200, "")
		if countsReviewer.body["assignedToMeDocuments"].(float64) != 3 || countsReviewer.body["ownedByMeDocuments"].(float64) != 0 {
			t.Fatalf("e34reviewer counts wrong: %s", countsReviewer.raw)
		}
		countsReviewer2 := request("GET", "/projects/e34p/counts", "e34reviewer2", nil, nil)
		want(countsReviewer2, 200, "")
		if countsReviewer2.body["assignedToMeDocuments"].(float64) != 1 {
			t.Fatalf("e34reviewer2 counts wrong: %s", countsReviewer2.raw)
		}
		countsEditor := request("GET", "/projects/e34p/counts", "e34editor", nil, nil)
		want(countsEditor, 200, "")
		if countsEditor.body["ownedByMeDocuments"].(float64) != 1 {
			t.Fatalf("e34editor owned count wrong: %s", countsEditor.raw)
		}
	})

	t.Run("editorial_etag_isolation_and_block_policy", func(t *testing.T) {
		initial := request("GET", edPath("e34doc_a"), "e34reviewer", nil, nil)
		want(initial, 200, "")
		if initial.body["unresolvedAnnotationCount"].(float64) != 0 || initial.body["unresolvedAnnotationPolicy"] != "block" {
			t.Fatalf("unexpected editorial context: %s", initial.raw)
		}
		tag0 := initial.etag
		exec(`INSERT INTO document_annotation_threads
 (id,organization_id,project_id,document_id,locale,status,created_by_user_id,anchor_kind,anchor_payload,anchor_context,comment_count,metadata_version)
 VALUES('e34thread_a1','e34o','e34p','e34doc_a','en','open','e34editor','block',
  '{"kind":"block","blockId":"p1","blockType":"paragraph","excerpt":"body"}'::jsonb,'{}'::jsonb,1,'tv1');`)
		withAnnotation := request("GET", edPath("e34doc_a"), "e34reviewer", nil, nil)
		want(withAnnotation, 200, "")
		if withAnnotation.etag != tag0 || withAnnotation.body["unresolvedAnnotationCount"].(float64) != 1 {
			t.Fatalf("annotation changed Editorial write ETag or count: %q vs %q %s", withAnnotation.etag, tag0, withAnnotation.raw)
		}
		settings := request("GET", "/projects/e34p/editorial-settings", "e34admin", nil, nil)
		want(settings, 200, "")
		policyChange := request("PUT", "/projects/e34p/editorial-settings", "e34admin", map[string]any{
			"unresolvedAnnotationPolicy": "block", "rejectionTemplates": []any{},
		}, map[string]string{"If-Match": settings.etag})
		want(policyChange, 200, "")
		afterPolicy := request("GET", edPath("e34doc_a"), "e34reviewer", nil, nil)
		want(afterPolicy, 200, "")
		if afterPolicy.etag != tag0 || afterPolicy.body["unresolvedAnnotationPolicy"] != "block" {
			t.Fatalf("policy change altered Editorial write ETag: %q vs %q", afterPolicy.etag, tag0)
		}
		approveBody := map[string]any{
			"action": "approve", "revision": 1, "expectedApprovedRevision": nil,
		}
		blocked := request("POST", edPath("e34doc_a"), "e34reviewer", approveBody,
			map[string]string{"If-Match": tag0, "Idempotency-Key": "e34-approve-blocked-001"})
		want(blocked, 409, "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL")
		if blocked.body["unresolvedCount"].(float64) != 1 {
			t.Fatalf("block problem missing unresolvedCount: %s", blocked.raw)
		}
		exec(`UPDATE document_annotation_threads SET status='resolved',resolved_by_user_id='e34reviewer',resolved_at=clock_timestamp() WHERE id='e34thread_a1'`)
		afterResolve := request("GET", edPath("e34doc_a"), "e34reviewer", nil, nil)
		want(afterResolve, 200, "")
		if afterResolve.etag != tag0 || afterResolve.body["unresolvedAnnotationCount"].(float64) != 0 {
			t.Fatalf("resolution altered Editorial write ETag: %q vs %q", afterResolve.etag, tag0)
		}
		approved := request("POST", edPath("e34doc_a"), "e34reviewer", approveBody,
			map[string]string{"If-Match": tag0, "Idempotency-Key": "e34-approve-allowed-001"})
		want(approved, 200, "")
		if approved.body["editorialState"] != "approved" || approved.body["assignedReviewerUserId"] != nil || approved.body["assignedAt"] != nil {
			t.Fatalf("approve did not clear active reviewer pointer: %s", approved.raw)
		}
		if count(`SELECT count(*) FROM document_editorial_decisions WHERE document_id='e34doc_a' AND locale='en' AND action='approve'`) != 1 {
			t.Fatal("approve decision missing")
		}
	})

	t.Run("assign_reviewer_idempotency_and_validation", func(t *testing.T) {
		current := request("GET", edPath("e34doc_soft"), "e34editor", nil, nil)
		want(current, 200, "")
		tag := current.etag
		if current.body["assignedReviewerUserId"] != "e34reviewer" || current.body["assignedReviewerDisplayName"] != "Reviewer One" {
			t.Fatalf("unexpected initial assignment: %s", current.raw)
		}
		put := func(body any, key, ifMatch string) liveProjectResult {
			headers := map[string]string{}
			if key != "" {
				headers["Idempotency-Key"] = key
			}
			if ifMatch != "" {
				headers["If-Match"] = ifMatch
			}
			return request("PUT", edPath("e34doc_soft")[:len(edPath("e34doc_soft"))-len("/editorial?locale=en")]+"/editorial/reviewer?locale=en", "e34editor", body, headers)
		}
		want(put(map[string]any{"reviewerUserId": "e34viewer"}, "e34-assign-bad-0001", tag), 422, "VALIDATION_FAILED")
		want(put(map[string]any{"reviewerUserId": "e34reviewer2"}, "e34-assign-nomatch-01", ""), 428, "PRECONDITION_REQUIRED")
		want(put(map[string]any{"reviewerUserId": "e34reviewer2"}, "", tag), 400, "MALFORMED_REQUEST")
		want(put(map[string]any{"reviewerUserId": "e34reviewer2"}, "e34-assign-stale-0001", `"stale"`), 412, "RESOURCE_CONFLICT")
		beforeCount := editorialDecisionCount("e34doc_soft", "en")
		assigned := put(map[string]any{"reviewerUserId": "e34reviewer2"}, "e34-assign-key-0000001", tag)
		want(assigned, 200, "")
		if assigned.etag == tag || assigned.body["assignedReviewerUserId"] != "e34reviewer2" || assigned.body["assignedReviewerDisplayName"] != "Reviewer Two" {
			t.Fatalf("assignment response wrong: %s", assigned.raw)
		}
		decisions := assigned.body["decisions"].([]any)
		last := decisions[len(decisions)-1].(map[string]any)
		if last["action"] != "assign_reviewer" || last["reviewerUserId"] != "e34reviewer2" || len(decisions) != beforeCount+1 {
			t.Fatalf("assignment decision wrong: %v", decisions)
		}
		noop := put(map[string]any{"reviewerUserId": "e34reviewer2"}, "e34-assign-key-0000002", assigned.etag)
		want(noop, 200, "")
		if noop.etag != assigned.etag || editorialDecisionCount("e34doc_soft", "en") != beforeCount+1 {
			t.Fatalf("same reviewer must be no-op: %s count=%d", noop.raw, editorialDecisionCount("e34doc_soft", "en"))
		}
		replay := put(map[string]any{"reviewerUserId": "e34reviewer2"}, "e34-assign-key-0000001", tag)
		want(replay, 200, "")
		if replay.etag != assigned.etag || editorialDecisionCount("e34doc_soft", "en") != beforeCount+1 {
			t.Fatalf("idempotency replay wrong: %s", replay.raw)
		}
		reused := put(map[string]any{"reviewerUserId": nil}, "e34-assign-key-0000001", tag)
		want(reused, 409, "IDEMPOTENCY_KEY_REUSED")
		cleared := put(map[string]any{"reviewerUserId": nil}, "e34-assign-key-0000003", assigned.etag)
		want(cleared, 200, "")
		if cleared.body["assignedReviewerUserId"] != nil || cleared.body["assignedAt"] != nil || cleared.etag == assigned.etag {
			t.Fatalf("clear assignment wrong: %s", cleared.raw)
		}
		if editorialDecisionCount("e34doc_soft", "en") != beforeCount+2 {
			t.Fatal("clear assignment did not record a decision")
		}
		reassigned := put(map[string]any{"reviewerUserId": "e34reviewer"}, "e34-assign-key-0000004", cleared.etag)
		want(reassigned, 200, "")
		// Draft Locale is not in_review: conflict.
		draftTag := request("GET", edPath("e34doc_b"), "e34editor", nil, nil)
		want(draftTag, 200, "")
		want(request("PUT", "/documents/e34doc_b/editorial/reviewer?locale=en", "e34editor",
			map[string]any{"reviewerUserId": "e34reviewer2"},
			map[string]string{"If-Match": draftTag.etag, "Idempotency-Key": "e34-assign-draft-0001"}), 409, "EDITORIAL_CONFLICT")
	})

	t.Run("submit_review_reviewer_validation", func(t *testing.T) {
		current := request("GET", edPath("e34doc_b"), "e34editor", nil, nil)
		want(current, 200, "")
		submitBody := func(reviewer any) map[string]any {
			return map[string]any{"action": "submit", "revision": 1, "expectedApprovedRevision": nil, "reviewerUserId": reviewer}
		}
		want(request("POST", edPath("e34doc_b"), "e34editor", submitBody("e34viewer"),
			map[string]string{"If-Match": current.etag, "Idempotency-Key": "e34-submit-bad-00001"}), 422, "VALIDATION_FAILED")
		if scalar(`SELECT editorial_state::text FROM document_variants WHERE document_id='e34doc_b' AND locale='en'`) != "draft" {
			t.Fatal("failed reviewer validation did not roll back submit")
		}
		submitted := request("POST", edPath("e34doc_b"), "e34editor", submitBody("e34teamrev"),
			map[string]string{"If-Match": current.etag, "Idempotency-Key": "e34-submit-ok-000001"})
		want(submitted, 200, "")
		if submitted.body["editorialState"] != "in_review" || submitted.body["assignedReviewerUserId"] != "e34teamrev" || submitted.body["assignedReviewerDisplayName"] != "Team Reviewer" {
			t.Fatalf("submit reviewer assignment wrong: %s", submitted.raw)
		}
		decisions := submitted.body["decisions"].([]any)
		last := decisions[len(decisions)-1].(map[string]any)
		if last["action"] != "submit" || last["reviewerUserId"] != "e34teamrev" {
			t.Fatalf("submit decision reviewer missing: %v", last)
		}
	})

	t.Run("bulk_submit_review_idempotency_and_limits", func(t *testing.T) {
		bulk := func(body any, key string) liveProjectResult {
			headers := map[string]string{}
			if key != "" {
				headers["Idempotency-Key"] = key
			}
			return request("POST", "/projects/e34p/documents/bulk", "e34editor", body, headers)
		}
		body := map[string]any{
			"action": "submit_review", "documentIds": []any{"e34doc_bs", "e34doc_missing"}, "locale": "en", "reviewerUserId": "e34reviewer",
		}
		first := bulk(body, "e34-bulk-submit-key-1")
		want(first, 200, "")
		if first.body["succeeded"].(float64) != 1 || first.body["failed"].(float64) != 1 {
			t.Fatalf("partial bulk result wrong: %s", first.raw)
		}
		items := first.body["items"].([]any)
		if items[0].(map[string]any)["documentId"] != "e34doc_bs" || items[0].(map[string]any)["ok"] != true ||
			items[1].(map[string]any)["ok"] != false || items[1].(map[string]any)["code"] != "NOT_FOUND" {
			t.Fatalf("bulk item details wrong: %s", first.raw)
		}
		if count(`SELECT count(*) FROM document_revisions WHERE document_id='e34doc_bs' AND locale='en'`) != 1 ||
			scalar(`SELECT editorial_state::text FROM document_variants WHERE document_id='e34doc_bs' AND locale='en'`) != "in_review" ||
			count(`SELECT count(*) FROM revision_action_requests WHERE document_id='e34doc_bs' AND operation='bulk-submit-review'`) != 1 {
			t.Fatal("bulk submit did not create exact revision/request")
		}
		replay := bulk(body, "e34-bulk-submit-key-1")
		want(replay, 200, "")
		if replay.body["succeeded"].(float64) != 1 || count(`SELECT count(*) FROM document_revisions WHERE document_id='e34doc_bs' AND locale='en'`) != 1 {
			t.Fatalf("bulk replay duplicated revision or misreported: %s", replay.raw)
		}
		reuseBody := map[string]any{
			"action": "submit_review", "documentIds": []any{"e34doc_bs", "e34doc_missing"}, "locale": "en", "reviewerUserId": "e34reviewer2",
		}
		reused := bulk(reuseBody, "e34-bulk-submit-key-1")
		want(reused, 200, "")
		reuseItems := reused.body["items"].([]any)
		if reuseItems[0].(map[string]any)["ok"] != false || reuseItems[0].(map[string]any)["code"] != "IDEMPOTENCY_KEY_REUSED" ||
			count(`SELECT count(*) FROM document_revisions WHERE document_id='e34doc_bs' AND locale='en'`) != 1 {
			t.Fatalf("bulk key reuse wrong: %s", reused.raw)
		}
		want(bulk(body, ""), 400, "MALFORMED_REQUEST")
		want(bulk(map[string]any{"action": "approve", "documentIds": []any{"e34doc_c"}}, "e34-bulk-approve-001"), 422, "VALIDATION_FAILED")
		want(bulk(map[string]any{"action": "publish", "documentIds": []any{"e34doc_c"}}, "e34-bulk-publish-001"), 422, "VALIDATION_FAILED")
		many := make([]string, 51)
		for i := range many {
			many[i] = fmt.Sprintf("e34doc_%02d", i)
		}
		want(bulk(map[string]any{"action": "assign_owner", "documentIds": many, "ownerUserId": "e34admin"}, "e34-bulk-many-00001"), 422, "VALIDATION_FAILED")
	})

	t.Run("bulk_actions_partial_success_and_invariants", func(t *testing.T) {
		publicationBefore := scalar(`SELECT metadata_version||'|'||manifest::text FROM publications WHERE id='e34pub'`)
		sourcesBefore := scalar(`SELECT sources::text FROM site_sources WHERE site_id='e34site'`)
		bulk := func(body any, key string) liveProjectResult {
			headers := map[string]string{}
			if key != "" {
				headers["Idempotency-Key"] = key
			}
			return request("POST", "/projects/e34p/documents/bulk", "e34editor", body, headers)
		}
		// assign_owner with team-derived member and one masked missing document.
		ownerResult := bulk(map[string]any{
			"action": "assign_owner", "documentIds": []any{"e34doc_c", "e34doc_missing"}, "ownerUserId": "e34teamrev",
		}, "e34-bulk-owner-00001")
		want(ownerResult, 200, "")
		if ownerResult.body["succeeded"].(float64) != 1 || ownerResult.body["failed"].(float64) != 1 ||
			scalar(`SELECT owner_user_id FROM documents WHERE id='e34doc_c'`) != "e34teamrev" {
			t.Fatalf("bulk assign_owner wrong: %s", ownerResult.raw)
		}
		// Single governance write also accepts a team-derived member now.
		gov := request("GET", "/documents/e34doc_b/governance", "e34editor", nil, nil)
		want(gov, 200, "")
		govUpdated := request("PUT", "/documents/e34doc_b/governance", "e34editor",
			map[string]any{"ownerUserId": "e34teamrev", "reviewDate": nil, "expirationDate": nil},
			map[string]string{"If-Match": gov.etag})
		want(govUpdated, 200, "")
		if govUpdated.body["ownerUserId"] != "e34teamrev" {
			t.Fatalf("single governance team member owner failed: %s", govUpdated.raw)
		}
		// set_governance_dates with explicit date and clearFields.
		dates := bulk(map[string]any{
			"action": "set_governance_dates", "documentIds": []any{"e34doc_c"},
			"reviewDate": "2027-01-01", "clearFields": []any{"expiration_date"},
		}, "e34-bulk-dates-00001")
		want(dates, 200, "")
		if scalar(`SELECT review_date::text||'|'||coalesce(expiration_date::text,'')||'|'||coalesce(owner_user_id,'') FROM documents WHERE id='e34doc_c'`) != "2027-01-01||e34teamrev" {
			t.Fatal("bulk governance dates wrong")
		}
		// set_audience changes only the WorkingCopy audience.
		audience := bulk(map[string]any{
			"action": "set_audience", "documentIds": []any{"e34doc_c"}, "locale": "en", "audience": "Private",
		}, "e34-bulk-audience-01")
		want(audience, 200, "")
		if scalar(`SELECT audience::text FROM document_working_copies WHERE document_id='e34doc_c' AND locale='en'`) != "Private" {
			t.Fatal("bulk set_audience did not update working copy")
		}
		if scalar(`SELECT metadata_version||'|'||manifest::text FROM publications WHERE id='e34pub'`) != publicationBefore ||
			scalar(`SELECT sources::text FROM site_sources WHERE site_id='e34site'`) != sourcesBefore {
			t.Fatal("set_audience touched active publication or site sources")
		}
		archAudience := bulk(map[string]any{
			"action": "set_audience", "documentIds": []any{"e34doc_archvar"}, "audience": "Private", "applyAllVariants": true,
		}, "e34-bulk-arch-00001")
		want(archAudience, 200, "")
		if archAudience.body["items"].([]any)[0].(map[string]any)["code"] != "ARCHIVED" {
			t.Fatalf("all-variant audience must fail on archived variant: %s", archAudience.raw)
		}
		if scalar(`SELECT audience::text FROM document_working_copies WHERE document_id='e34doc_archvar' AND locale='zh-CN'`) != "Internal" {
			t.Fatal("all-variant audience partially mutated archived-variant document")
		}
		// move_to_node same Space, self-cycle and cross-Space validation.
		moved := bulk(map[string]any{
			"action": "move_to_node", "documentIds": []any{"e34doc_c"}, "targetParentNodeId": "e34folder",
		}, "e34-bulk-move-00001")
		want(moved, 200, "")
		if scalar(`SELECT coalesce(parent_node_id,'') FROM space_nodes WHERE space_id='e34s' AND document_id='e34doc_c'`) != "e34folder" {
			t.Fatal("bulk move_to_node did not reparent")
		}
		cycle := bulk(map[string]any{
			"action": "move_to_node", "documentIds": []any{"e34doc_c"}, "targetParentNodeId": "e34doc_c",
		}, "e34-bulk-cycle-0001")
		want(cycle, 200, "")
		if cycle.body["items"].([]any)[0].(map[string]any)["ok"] != false || cycle.body["items"].([]any)[0].(map[string]any)["status"].(float64) != 422 {
			t.Fatalf("self-move must be item 422: %s", cycle.raw)
		}
		cross := bulk(map[string]any{
			"action": "move_to_node", "documentIds": []any{"e34doc_c"}, "targetParentNodeId": "e34doc_restricted",
		}, "e34-bulk-cross-0001")
		want(cross, 200, "")
		if cross.body["items"].([]any)[0].(map[string]any)["status"].(float64) != 422 {
			t.Fatalf("cross-space move must be item 422: %s", cross.raw)
		}
		// move_to_trash never force-unbinds an active Site; promotes otherwise.
		softAssigned := scalar(`SELECT coalesce(assigned_reviewer_user_id,'') FROM document_variants WHERE document_id='e34doc_soft' AND locale='en'`)
		if softAssigned != "e34reviewer" {
			t.Fatalf("expected e34doc_soft assigned before trash, got %q", softAssigned)
		}
		trash := bulk(map[string]any{
			"action": "move_to_trash", "documentIds": []any{"e34doc_d", "e34doc_soft", "e34doc_c"},
		}, "e34-bulk-trash-00001")
		want(trash, 200, "")
		if trash.body["succeeded"].(float64) != 2 || trash.body["failed"].(float64) != 1 {
			t.Fatalf("bulk move_to_trash partial result wrong: %s", trash.raw)
		}
		trashItems := trash.body["items"].([]any)
		byID := map[string]map[string]any{}
		for _, raw := range trashItems {
			item := raw.(map[string]any)
			byID[item["documentId"].(string)] = item
		}
		if byID["e34doc_d"]["ok"] != false || byID["e34doc_d"]["code"] != "NODE_IN_USE" {
			t.Fatalf("site-bound document must fail NODE_IN_USE: %s", trash.raw)
		}
		if scalar(`SELECT coalesce(deleted_at::text,'') FROM documents WHERE id='e34doc_d'`) != "" {
			t.Fatal("site-bound document was trashed")
		}
		if scalar(`SELECT sources::text FROM site_sources WHERE site_id='e34site'`) != sourcesBefore {
			t.Fatal("move_to_trash silently unbound active site")
		}
		if scalar(`SELECT coalesce(deleted_at::text,'') FROM documents WHERE id='e34doc_c'`) == "" ||
			scalar(`SELECT coalesce(assigned_reviewer_user_id,'')||'|'||coalesce(assigned_at::text,'') FROM document_variants WHERE document_id='e34doc_soft' AND locale='en'`) != "|" {
			t.Fatal("move_to_trash did not trash or clear reviewer pointer")
		}
		if count(`SELECT count(*) FROM document_editorial_decisions WHERE document_id='e34doc_soft' AND locale='en' AND reviewer_user_id='e34reviewer'`) == 0 {
			t.Fatal("soft delete lost historical reviewer_user_id decision")
		}
		if scalar(`SELECT metadata_version||'|'||manifest::text FROM publications WHERE id='e34pub'`) != publicationBefore {
			t.Fatal("bulk operations touched active publication")
		}
		// Soft-deleted archived variant must not block set_audience(applyAllVariants=true).
		exec(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES('e34doc_softarch','e34p','e34s','d1','doc-softarch');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES('e34doc_softarch','e34s','document',NULL,12,'e34doc_softarch','n1');
 INSERT INTO document_variants(document_id,locale,editorial_state) VALUES('e34doc_softarch','en','draft'),('e34doc_softarch','zh-CN','archived');`)
		exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('e34doc_softarch','en','wcsa1','Soft Arch EN','Internal',$1::jsonb),
  ('e34doc_softarch','zh-CN','wcsa2','Soft Arch ZH','Internal',$1::jsonb)`, kdoc)
		exec(`UPDATE document_variants SET deleted_at=clock_timestamp(), deleted_by='e34editor' WHERE document_id='e34doc_softarch' AND locale='zh-CN'`)
		softArchAud := bulk(map[string]any{
			"action": "set_audience", "documentIds": []any{"e34doc_softarch"}, "audience": "Private", "applyAllVariants": true,
		}, "e34-bulk-softarch-01")
		want(softArchAud, 200, "")
		if softArchAud.body["succeeded"].(float64) != 1 ||
			scalar(`SELECT audience::text FROM document_working_copies WHERE document_id='e34doc_softarch' AND locale='en'`) != "Private" {
			t.Fatalf("soft-deleted archived variant blocked applyAllVariants: %s", softArchAud.raw)
		}
		// Project Viewer with Space Reviewer override succeeds on Space doc and fails 403 on other doc.
		spaceOverrideBulk := request("POST", "/projects/e34p/documents/bulk", "e34spacerev", map[string]any{
			"action": "set_governance_dates", "documentIds": []any{"e34doc_restricted", "e34doc_a"}, "reviewDate": "2027-06-01",
		}, map[string]string{"Idempotency-Key": "e34-bulk-spaceovr-01"})
		want(spaceOverrideBulk, 200, "")
		if spaceOverrideBulk.body["succeeded"].(float64) != 1 || spaceOverrideBulk.body["failed"].(float64) != 1 {
			t.Fatalf("space override bulk result wrong: %s", spaceOverrideBulk.raw)
		}
		overrideByID := map[string]map[string]any{}
		for _, raw := range spaceOverrideBulk.body["items"].([]any) {
			item := raw.(map[string]any)
			overrideByID[item["documentId"].(string)] = item
		}
		if overrideByID["e34doc_restricted"]["ok"] != true || overrideByID["e34doc_a"]["code"] != "FORBIDDEN" ||
			overrideByID["e34doc_a"]["status"].(float64) != 403 {
			t.Fatalf("space override bulk item statuses wrong: %s", spaceOverrideBulk.raw)
		}
	})

	t.Run("member_removal_clears_active_pointer", func(t *testing.T) {
		if scalar(`SELECT coalesce(assigned_reviewer_user_id,'') FROM document_variants WHERE document_id='e34doc_filter' AND locale='zh-CN'`) != "e34reviewer2" {
			t.Fatal("precondition: active reviewer pointer missing")
		}
		removed := request("DELETE", "/organizations/e34o/members/e34reviewer2", "e34admin", nil, nil)
		want(removed, 204, "")
		if scalar(`SELECT coalesce(assigned_reviewer_user_id,'')||'|'||coalesce(assigned_at::text,'') FROM document_variants WHERE document_id='e34doc_filter' AND locale='zh-CN'`) != "|" {
			t.Fatal("organization member removal did not clear active reviewer pointer")
		}
		if count(`SELECT count(*) FROM document_editorial_decisions WHERE document_id='e34doc_filter' AND locale='zh-CN' AND reviewer_user_id='e34reviewer2'`) != 1 {
			t.Fatal("organization member removal did not retain historical reviewer_user_id")
		}
	})
	_ = encode
	_ = time.Now
}
