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

// TestCollectionsIntegration exercises the P1-T003 Collection structure
// operations and Document membership replacement against real PostgreSQL over
// real HTTP. Documents are SQL-seeded identities: P1-T004 owns their HTTP
// creation, so this test never claims document lifecycle completion.
func TestCollectionsIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('co','Collection Org'),('cx','Foreign Org');
 INSERT INTO users(id,display_name) VALUES('caw','Collection Admin'),('cv','Viewer'),('ce','Editor'),('corg','Org Only'),('cfx','Foreign'),('cg','Grantee'),('cdoc','Doc Grant');
 INSERT INTO organization_memberships VALUES('co','caw','administrator'),('co','cv','viewer'),('co','ce','editor'),('co','corg','administrator'),('co','cg','viewer'),('co','cdoc','viewer'),('cx','cfx','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('cpj','co','Main','en','cm1'),('cpj2','co','Second','en','cm2'),('cpa','co','To Archive','en','cm3'),('cpfx','cx','Foreign','en','cm4');
 INSERT INTO project_memberships VALUES('cpj','caw','administrator'),('cpj','cv','viewer'),('cpj','ce','editor'),('cpj','cg','viewer'),('cpj','cdoc','viewer'),('cpj2','caw','administrator'),('cpa','caw','administrator'),('cpfx','cfx','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('csa','cpj','Guides'),('csb','cpj','Internal Only'),('csd','cpj','Frozen Later'),('csc','cpj2','Other Project'),('csp','cpa','Project Archive Target'),('csf','cpfx','Foreign Space');
 UPDATE spaces SET permission_mode='restricted' WHERE id='csb';
 INSERT INTO space_role_grants VALUES('csb','cg','editor');
 INSERT INTO collections(id,space_id,parent_id,name,position,metadata_version) VALUES
  ('k1','csa',NULL,'Getting Started',1,'kv1'),
  ('k2','csa',NULL,'Reference',2,'kv2'),
  ('k1a','csa','k1','Install',1,'kv3'),
  ('k1b','csa','k1','Upgrade',2,'kv4'),
  ('kb1','csb',NULL,'Internal Root',1,'kv5'),
  ('kdcol','csd',NULL,'Frozen Root',1,'kv6'),
  ('kp1','csp',NULL,'Project Frozen',1,'kv7'),
  ('kf1','csf',NULL,'Foreign Root',1,'kv8');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
  ('kd1','cpj','csa','dv1'),('kd2','cpj','csb','dv2'),('kd3','cpj','csd','dv3'),('kd4','cpj','csa','dv4'),('kd5','cpfx','csf','dv5');
 UPDATE documents SET permission_mode='custom' WHERE id='kd4';
 INSERT INTO document_role_grants VALUES('kd4','cdoc','editor');
 INSERT INTO document_variants VALUES('kd1','en','draft',NULL,NULL),('kd2','en','draft',NULL,NULL),('kd3','en','draft',NULL,NULL),('kd4','en','draft',NULL,NULL),('kd5','en','draft',NULL,NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
  ('kd1','en','w1','Installation Guide','Public','[]'::jsonb,'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"install"}]}]}'::jsonb),
  ('kd2','en','w2','Internal Note','Internal','[]'::jsonb,'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"note"}]}]}'::jsonb),
  ('kd3','en','w3','Frozen Guide','Public','[]'::jsonb,'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"frozen"}]}]}'::jsonb),
  ('kd4','en','w4','Restricted Guide','Public','[]'::jsonb,'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"custom"}]}]}'::jsonb),
  ('kd5','en','w5','Foreign Guide','Public','[]'::jsonb,'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"foreign"}]}]}'::jsonb);
 INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES
  ('csa','k1','kd1',true),('csa','k1a','kd1',false);`)
	tokens := map[string]string{}
	for i, user := range []string{"caw", "cv", "ce", "corg", "cfx", "cg", "cdoc"} {
		token := strings.Repeat(string(rune('a'+i+13)), 43)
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
		operation := "getCollection"
		route := path
		if i := strings.IndexByte(path, '?'); i >= 0 {
			route = path[:i]
		}
		switch {
		case strings.HasSuffix(route, "/collections"):
			if method == "GET" {
				operation = "listCollections"
			} else {
				operation = "createCollection"
			}
		case strings.HasPrefix(route, "/collections/"):
			if method == "GET" {
				operation = "getCollection"
			} else {
				operation = "updateCollection"
			}
		case strings.HasPrefix(route, "/documents/") && len(strings.Split(strings.Trim(route, "/"), "/")) == 2:
			if method == "GET" {
				operation = "getDocument"
			} else {
				operation = "updateDocument"
			}
		case strings.HasSuffix(route, "/archive") && strings.HasPrefix(route, "/projects/"):
			operation = "archiveProject"
		case strings.HasSuffix(route, "/archive"):
			operation = "archiveSpace"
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
	membershipBody := func(ids string, primary string) string {
		return fmt.Sprintf(`{"collectionIds":[%s],"primaryCollectionId":%s}`, ids, primary)
	}

	t.Run("slug_concurrency_and_edit", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name) VALUES('cslug-first','cpj','Slug Collection'),('cslug-second','cpj','Other Slug Collection');`)
		const createPath = "/spaces/cslug-first/collections"
		const name = `{"name":"Reference Manuals"}`
		results := make([]liveProjectResult, 2)
		var pending sync.WaitGroup
		for i := range results {
			pending.Go(func() {
				results[i] = request("POST", createPath, "caw", name, map[string]string{"Idempotency-Key": fmt.Sprintf("collection-slug-create-%d", i)})
			})
		}
		pending.Wait()
		for _, result := range results {
			want(result, 201, "")
		}
		slugs := map[any]bool{results[0].body["slug"]: true, results[1].body["slug"]: true}
		if !slugs["reference-manuals"] || !slugs["reference-manuals-2"] {
			t.Fatal(slugs)
		}
		first := results[0]
		path := "/collections/" + first.body["collectionId"].(string)
		update := `{"slug":"reference-index"}`
		want(request("PATCH", path, "ce", update, map[string]string{"If-Match": first.etag}), 403, "FORBIDDEN")
		duplicate := `{"slug":"` + results[1].body["slug"].(string) + `"}`
		busy := request("PATCH", path, "caw", duplicate, map[string]string{"If-Match": first.etag})
		want(busy, 422, "VALIDATION_FAILED")
		if !bytes.Contains(busy.raw, []byte("slug_taken")) {
			t.Fatal(busy.body)
		}
		changed := request("PATCH", path, "caw", update, map[string]string{"If-Match": first.etag})
		want(changed, 200, "")
		if changed.etag == first.etag || changed.body["slug"] != "reference-index" || changed.body["position"] != first.body["position"] {
			t.Fatal(changed.body)
		}
		want(request("PATCH", path, "caw", update, map[string]string{"If-Match": first.etag}), 412, "RESOURCE_CONFLICT")
		replay := request("POST", createPath, "caw", name, map[string]string{"Idempotency-Key": "collection-slug-create-0"})
		want(replay, 201, "")
		if !bytes.Equal(first.raw, replay.raw) || first.etag != replay.etag {
			t.Fatal("collection creation replay changed", replay.body)
		}
		other := request("POST", "/spaces/cslug-second/collections", "caw", name, map[string]string{"Idempotency-Key": "collection-slug-second-space"})
		want(other, 201, "")
		if other.body["slug"] != "reference-manuals" {
			t.Fatal(other.body)
		}
	})

	t.Run("visibility_masking_and_role_labels", func(t *testing.T) {
		want(request("GET", "/collections/k1", "", "", nil), 401, "UNAUTHENTICATED")
		for _, target := range []string{"/collections/kf1", "/collections/absent"} {
			want(request("GET", target, "caw", "", nil), 404, "NOT_FOUND")
		}
		invisible := request("GET", "/collections/kf1", "caw", "", nil)
		absent := request("GET", "/collections/absent", "caw", "", nil)
		delete(invisible.body, "traceId")
		delete(absent.body, "traceId")
		a, _ := json.Marshal(invisible.body)
		b, _ := json.Marshal(absent.body)
		if !bytes.Equal(a, b) {
			t.Fatal("absent/invisible differ")
		}
		// Organization role alone never admits; Project membership is required.
		want(request("GET", "/collections/k1", "corg", "", nil), 404, "NOT_FOUND")
		// Restricted Space: hidden from ordinary members, visible via grant.
		want(request("GET", "/collections/kb1", "ce", "", nil), 404, "NOT_FOUND")
		r := request("GET", "/collections/kb1", "cg", "", nil)
		want(r, 200, "")
		if r.body["authorization"].(map[string]any)["role"] != "editor" {
			t.Fatal("space grant role not represented")
		}
		r = request("GET", "/collections/k1", "cv", "", nil)
		want(r, 200, "")
		if r.body["authorization"].(map[string]any)["role"] != "viewer" || r.body["parentId"] != nil || r.body["position"].(float64) != 1 {
			t.Fatal("inherited role or root position wrong")
		}
		child := request("GET", "/collections/k1a", "cv", "", nil)
		want(child, 200, "")
		if child.body["parentId"] != "k1" || child.body["position"].(float64) != 1 {
			t.Fatal("child parent/position wrong")
		}
		want(request("GET", "/collections/bad id", "cv", "", nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/collections/k1?extra=1", "cv", "", nil), 400, "MALFORMED_REQUEST")
	})

	t.Run("listing_pagination_and_snapshots", func(t *testing.T) {
		first := request("GET", "/spaces/csa/collections?limit=2", "cv", "", nil)
		want(first, 200, "")
		ids := []string{}
		for _, item := range first.body["items"].([]any) {
			ids = append(ids, item.(map[string]any)["collectionId"].(string))
		}
		if len(ids) != 2 || ids[0] != "k1" || ids[1] != "k1a" {
			t.Fatalf("first page wrong: %v", ids)
		}
		cursor := first.body["nextCursor"].(string)
		second := request("GET", "/spaces/csa/collections?limit=2&cursor="+cursor, "cv", "", nil)
		want(second, 200, "")
		ids = ids[:0]
		for _, item := range second.body["items"].([]any) {
			ids = append(ids, item.(map[string]any)["collectionId"].(string))
		}
		if len(ids) != 2 || ids[0] != "k1b" || ids[1] != "k2" || second.body["nextCursor"] != nil {
			t.Fatalf("second page wrong: %v", ids)
		}
		// Snapshot stays fixed when a new Collection appears mid-traversal.
		exec("INSERT INTO collections(id,space_id,name,position,metadata_version) VALUES('knew','csa','Later',3,'kv9')")
		frozen := request("GET", "/spaces/csa/collections?limit=2&cursor="+cursor, "cv", "", nil)
		want(frozen, 200, "")
		if len(frozen.body["items"].([]any)) != 2 || frozen.body["items"].([]any)[1].(map[string]any)["collectionId"] != "k2" {
			t.Fatal("snapshot moved")
		}
		want(request("GET", "/spaces/csa/collections?limit=1&cursor="+cursor, "cv", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/spaces/csa/collections?limit=2&cursor="+cursor, "ce", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/spaces/csb/collections?limit=2&cursor="+cursor, "cg", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/spaces/csa/collections?limit=2&cursor=tampered", "cv", "", nil), 400, "INVALID_CURSOR")
		exec("UPDATE collection_list_snapshots SET expires_at=clock_timestamp()-interval '1 second' WHERE handle=$1", cursor)
		want(request("GET", "/spaces/csa/collections?limit=2&cursor="+cursor, "cv", "", nil), 400, "INVALID_CURSOR")
		// Permission mutations invalidate the generation binding.
		page := request("GET", "/spaces/csa/collections?limit=1", "caw", "", nil)
		handle := page.body["nextCursor"].(string)
		exec("UPDATE space_role_grants SET role='viewer' WHERE space_id='csb' AND user_id='cg'")
		want(request("GET", "/spaces/csa/collections?limit=1&cursor="+handle, "caw", "", nil), 400, "INVALID_CURSOR")
		exec("UPDATE space_role_grants SET role='editor' WHERE space_id='csb' AND user_id='cg'")
		// Restricted Space invisible to an ordinary member: masked 404, no titles.
		masked := request("GET", "/spaces/csb/collections", "ce", "", nil)
		want(masked, 404, "NOT_FOUND")
		if bytes.Contains(masked.raw, []byte("Internal")) {
			t.Fatal("restricted collection title leaked")
		}
		want(request("GET", "/spaces/csb/collections", "cg", "", nil), 200, "")
		want(request("GET", "/spaces/absent/collections", "caw", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/spaces/csa/collections?limit=0", "cv", "", nil), 422, "VALIDATION_FAILED")
		exec("DELETE FROM collections WHERE id='knew'")
	})

	t.Run("create_collection_governance_and_replay", func(t *testing.T) {
		created := request("POST", "/spaces/csa/collections", "caw", `{"name":"Troubleshooting"}`, map[string]string{"Idempotency-Key": "collection-intent-0001"})
		want(created, 201, "")
		if created.etag == "" || created.body["position"].(float64) != 3 || created.body["parentId"] != nil {
			t.Fatalf("root creation wrong: %s", created.raw)
		}
		rootID := created.body["collectionId"].(string)
		child := request("POST", "/spaces/csa/collections", "caw", fmt.Sprintf(`{"name":"Advanced","parentId":"%s"}`, rootID), map[string]string{"Idempotency-Key": "collection-intent-0002"})
		want(child, 201, "")
		if child.body["parentId"] != rootID || child.body["position"].(float64) != 1 {
			t.Fatalf("child creation wrong: %s", child.raw)
		}
		childID := child.body["collectionId"].(string)
		// Exact replay of the same intent within 24 hours.
		replay := request("POST", "/spaces/csa/collections", "caw", fmt.Sprintf(`{"name":"Advanced","parentId":"%s"}`, rootID), map[string]string{"Idempotency-Key": "collection-intent-0002"})
		want(replay, 201, "")
		if replay.etag != child.etag || replay.body["collectionId"] != childID {
			t.Fatal("replay differs from original success")
		}
		// Different intent under the same key is rejected without mutation.
		want(request("POST", "/spaces/csa/collections", "caw", `{"name":"Other"}`, map[string]string{"Idempotency-Key": "collection-intent-0002"}), 409, "IDEMPOTENCY_KEY_REUSED")
		// Input validation: absent, foreign and cross-Space parents are uniform 422.
		want(request("POST", "/spaces/csa/collections", "caw", `{"name":"Bad","parentId":"absent"}`, map[string]string{"Idempotency-Key": "collection-intent-0003"}), 422, "VALIDATION_FAILED")
		want(request("POST", "/spaces/csa/collections", "caw", `{"name":"Bad","parentId":"kf1"}`, map[string]string{"Idempotency-Key": "collection-intent-0004"}), 422, "VALIDATION_FAILED")
		want(request("POST", "/spaces/csa/collections", "caw", `{"name":"Bad","parentId":"kb1"}`, map[string]string{"Idempotency-Key": "collection-intent-0005"}), 422, "VALIDATION_FAILED")
		want(request("POST", "/spaces/csa/collections", "caw", `{"parentId":null}`, map[string]string{"Idempotency-Key": "collection-intent-0006"}), 422, "VALIDATION_FAILED")
		want(request("POST", "/spaces/csa/collections", "caw", `{"name":"X","audience":"Public"}`, map[string]string{"Idempotency-Key": "collection-intent-0007"}), 422, "VALIDATION_FAILED")
		want(request("POST", "/spaces/csa/collections", "caw", `{"name":"X"}`, nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/spaces/csa/collections", "caw", `{"name":"X"}`, map[string]string{"Idempotency-Key": "short"}), 400, "MALFORMED_REQUEST")
		// Governance: Project administrators only; Space grants never confer it.
		want(request("POST", "/spaces/csa/collections", "cv", `{"name":"No"}`, map[string]string{"Idempotency-Key": "collection-intent-0008"}), 403, "FORBIDDEN")
		want(request("POST", "/spaces/csb/collections", "cg", `{"name":"No"}`, map[string]string{"Idempotency-Key": "collection-intent-0009"}), 403, "FORBIDDEN")
		want(request("POST", "/spaces/csa/collections", "corg", `{"name":"No"}`, map[string]string{"Idempotency-Key": "collection-intent-0010"}), 404, "NOT_FOUND")
		want(request("POST", "/spaces/csf/collections", "caw", `{"name":"No"}`, map[string]string{"Idempotency-Key": "collection-intent-0011"}), 404, "NOT_FOUND")
		// Replay re-authorizes: a demoted creator no longer replays the success.
		// A second eligible administrator keeps the guard satisfied meanwhile.
		exec("INSERT INTO project_memberships VALUES('cpj','cdoc','administrator') ON CONFLICT (project_id,user_id) DO UPDATE SET role='administrator'")
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id='cpj' AND user_id='caw'")
		want(request("POST", "/spaces/csa/collections", "caw", fmt.Sprintf(`{"name":"Advanced","parentId":"%s"}`, rootID), map[string]string{"Idempotency-Key": "collection-intent-0002"}), 403, "FORBIDDEN")
		exec("UPDATE project_memberships SET role='administrator' WHERE project_id='cpj' AND user_id='caw'")
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id='cpj' AND user_id='cdoc'")
		if count("SELECT count(*) FROM collections WHERE space_id='csa'") != 6 {
			t.Fatal("failed creations mutated the structure")
		}
		// Create inside the later-frozen Space before archiving it.
		want(request("POST", "/spaces/csd/collections", "caw", `{"name":"Before Freeze"}`, map[string]string{"Idempotency-Key": "collection-intent-0012"}), 201, "")
	})

	t.Run("update_collection_rename_move_sort", func(t *testing.T) {
		k1 := request("GET", "/collections/k1", "caw", "", nil)
		want(k1, 200, "")
		renamed := request("PATCH", "/collections/k1", "caw", `{"name":"Getting Started v2"}`, map[string]string{"If-Match": k1.etag})
		want(renamed, 200, "")
		if renamed.body["name"] != "Getting Started v2" || renamed.etag == k1.etag {
			t.Fatalf("rename wrong: %s", renamed.raw)
		}
		want(request("PATCH", "/collections/k1", "caw", `{"name":"X"}`, map[string]string{"If-Match": k1.etag}), 412, "RESOURCE_CONFLICT")
		want(request("PATCH", "/collections/k1", "caw", `{"name":"X"}`, nil), 428, "PRECONDITION_REQUIRED")
		want(request("PATCH", "/collections/k1", "caw", `{"name":"X"}`, map[string]string{"If-Match": "W/\"m\""}), 400, "MALFORMED_REQUEST")
		want(request("PATCH", "/collections/k1", "caw", `{}`, map[string]string{"If-Match": renamed.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/collections/k1", "caw", `{"name":""}`, map[string]string{"If-Match": renamed.etag}), 422, "VALIDATION_FAILED")
		// Rename must not move siblings or rotate their representations.
		k1a := request("GET", "/collections/k1a", "caw", "", nil)
		if k1a.body["position"].(float64) != 1 || k1a.body["parentId"] != "k1" {
			t.Fatal("rename disturbed the child")
		}
		// Move k2 under k1: appends after k1a and k1b.
		k2 := request("GET", "/collections/k2", "caw", "", nil)
		moved := request("PATCH", "/collections/k2", "caw", `{"parentId":"k1"}`, map[string]string{"If-Match": k2.etag})
		want(moved, 200, "")
		if moved.body["parentId"] != "k1" || moved.body["position"].(float64) != 3 {
			t.Fatalf("move wrong: %s", moved.raw)
		}
		// Sort: move k1b to root slot 1. Old and new sibling groups renumber
		// densely; every represented position change rotates that ETag.
		k1b := request("GET", "/collections/k1b", "caw", "", nil)
		k1Before := request("GET", "/collections/k1", "caw", "", nil)
		sorted := request("PATCH", "/collections/k1b", "caw", `{"parentId":null,"position":1}`, map[string]string{"If-Match": k1b.etag})
		want(sorted, 200, "")
		if sorted.body["parentId"] != nil || sorted.body["position"].(float64) != 1 {
			t.Fatalf("sort wrong: %s", sorted.raw)
		}
		k1After := request("GET", "/collections/k1", "caw", "", nil)
		if k1After.body["position"].(float64) != 2 || k1After.etag == k1Before.etag {
			t.Fatal("shifted sibling did not renumber with rotated ETag")
		}
		if got := count("SELECT count(*) FROM collections WHERE space_id='csa' AND parent_id='k1' AND position IN (1,2)"); got != 2 {
			t.Fatalf("dense renumber wrong: %d", got)
		}
		// Boundary and cycle rejections are uniform 422 input errors.
		current := request("GET", "/collections/k1b", "caw", "", nil)
		want(request("PATCH", "/collections/k1b", "caw", `{"position":9}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/collections/k1b", "caw", `{"position":0}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/collections/k1b", "caw", `{"parentId":"k1b"}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/collections/k1", "caw", `{"parentId":"k2"}`, map[string]string{"If-Match": k1After.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/collections/k1b", "caw", `{"parentId":"kf1"}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/collections/k1b", "caw", `{"parentId":"absent"}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/collections/k1b", "cv", `{"name":"No"}`, map[string]string{"If-Match": current.etag}), 403, "FORBIDDEN")
		want(request("PATCH", "/collections/kf1", "caw", `{"name":"No"}`, map[string]string{"If-Match": current.etag}), 404, "NOT_FOUND")
	})

	t.Run("archive_freezes_structure_and_membership", func(t *testing.T) {
		want(request("POST", "/spaces/csd/archive", "caw", "", map[string]string{"Idempotency-Key": "archive-csd-0001"}), 200, "")
		kdcol := request("GET", "/collections/kdcol", "caw", "", nil)
		want(kdcol, 200, "")
		want(request("PATCH", "/collections/kdcol", "caw", `{"name":"No"}`, map[string]string{"If-Match": kdcol.etag}), 409, "ARCHIVED")
		want(request("POST", "/spaces/csd/collections", "caw", `{"name":"No"}`, map[string]string{"Idempotency-Key": "collection-intent-0020"}), 409, "ARCHIVED")
		// The pre-freeze creation cannot replay into the frozen scope.
		want(request("POST", "/spaces/csd/collections", "caw", `{"name":"Before Freeze"}`, map[string]string{"Idempotency-Key": "collection-intent-0012"}), 409, "ARCHIVED")
		want(request("GET", "/spaces/csd/collections", "caw", "", nil), 200, "")
		d3 := request("GET", "/documents/kd3", "caw", "", nil)
		want(request("PATCH", "/documents/kd3", "caw", membershipBody("", "null"), map[string]string{"If-Match": d3.etag}), 409, "ARCHIVED")
		// Project archive freezes the whole subtree; reads stay available.
		want(request("POST", "/projects/cpa/archive", "caw", "", map[string]string{"Idempotency-Key": "archive-cpa-0001"}), 200, "")
		kp1 := request("GET", "/collections/kp1", "caw", "", nil)
		want(kp1, 200, "")
		want(request("PATCH", "/collections/kp1", "caw", `{"name":"No"}`, map[string]string{"If-Match": kp1.etag}), 409, "ARCHIVED")
		want(request("POST", "/spaces/csp/collections", "caw", `{"name":"No"}`, map[string]string{"Idempotency-Key": "collection-intent-0021"}), 409, "ARCHIVED")
	})

	t.Run("document_read_visibility_and_representation", func(t *testing.T) {
		want(request("GET", "/documents/kd1", "", "", nil), 401, "UNAUTHENTICATED")
		r := request("GET", "/documents/kd1", "cv", "", nil)
		want(r, 200, "")
		if r.etag == "" {
			t.Fatal("document ETag missing")
		}
		membership := r.body["membership"].(map[string]any)
		if membership["primaryCollectionId"] != "k1" || fmt.Sprint(membership["collectionIds"]) != "[k1 k1a]" {
			t.Fatalf("initial membership wrong: %s", r.raw)
		}
		variants := r.body["variants"].([]any)
		if len(variants) != 1 || variants[0].(map[string]any)["title"] != "Installation Guide" || variants[0].(map[string]any)["editorialState"] != "draft" || variants[0].(map[string]any)["locale"] != "en" {
			t.Fatalf("variant summary wrong: %s", r.raw)
		}
		if r.body["authorization"].(map[string]any)["role"] != "viewer" || r.body["spaceId"] != "csa" || r.body["projectId"] != "cpj" {
			t.Fatal("document context wrong")
		}
		foreign := request("GET", "/documents/kd5", "caw", "", nil)
		absent := request("GET", "/documents/absent", "caw", "", nil)
		want(foreign, 404, "NOT_FOUND")
		want(absent, 404, "NOT_FOUND")
		delete(foreign.body, "traceId")
		delete(absent.body, "traceId")
		a, _ := json.Marshal(foreign.body)
		b, _ := json.Marshal(absent.body)
		if !bytes.Equal(a, b) {
			t.Fatal("absent/invisible document differ")
		}
		// Custom Document: only Document grants (and Project administrators) see it.
		want(request("GET", "/documents/kd4", "ce", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/documents/kd4", "cdoc", "", nil), 200, "")
		want(request("GET", "/documents/kd4", "caw", "", nil), 200, "")
		// Restricted Space: Space grant supplements inheritance.
		want(request("GET", "/documents/kd2", "ce", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/documents/kd2", "cg", "", nil), 200, "")
		want(request("GET", "/documents/bad id", "caw", "", nil), 422, "VALIDATION_FAILED")
	})

	t.Run("membership_replacement_semantics", func(t *testing.T) {
		d1 := request("GET", "/documents/kd1", "ce", "", nil)
		want(d1, 200, "")
		updated := request("PATCH", "/documents/kd1", "ce", membershipBody(`"k1","k2"`, `"k2"`), map[string]string{"If-Match": d1.etag})
		want(updated, 200, "")
		if fmt.Sprint(updated.body["membership"].(map[string]any)["collectionIds"]) != "[k1 k2]" ||
			updated.body["membership"].(map[string]any)["primaryCollectionId"] != "k2" || updated.etag == d1.etag {
			t.Fatalf("membership replacement wrong: %s", updated.raw)
		}
		if count("SELECT count(*) FROM collection_documents WHERE document_id='kd1'") != 2 ||
			count("SELECT count(*) FROM collection_documents WHERE document_id='kd1' AND collection_id='k2' AND is_primary") != 1 {
			t.Fatal("membership rows wrong")
		}
		// Removing every membership keeps the Document identity and variants.
		current := request("GET", "/documents/kd1", "ce", "", nil)
		cleared := request("PATCH", "/documents/kd1", "ce", membershipBody("", "null"), map[string]string{"If-Match": current.etag})
		want(cleared, 200, "")
		if count("SELECT count(*) FROM collection_documents WHERE document_id='kd1'") != 0 {
			t.Fatal("membership not cleared")
		}
		if count("SELECT count(*) FROM documents WHERE id='kd1'") != 1 || count("SELECT count(*) FROM document_variants WHERE document_id='kd1'") != 1 {
			t.Fatal("membership removal deleted document data")
		}
		after := request("GET", "/documents/kd1", "ce", "", nil)
		want(after, 200, "")
		if len(after.body["variants"].([]any)) != 1 || after.body["membership"].(map[string]any)["primaryCollectionId"] != nil {
			t.Fatal("identity view damaged after removal")
		}
		// Primary switch within one atomic replacement.
		current = request("GET", "/documents/kd1", "ce", "", nil)
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"k1","k1a"`, `"k1a"`), map[string]string{"If-Match": current.etag}), 200, "")
		if count("SELECT count(*) FROM collection_documents WHERE document_id='kd1' AND is_primary") != 1 ||
			count("SELECT count(*) FROM collection_documents WHERE document_id='kd1' AND collection_id='k1a' AND is_primary") != 1 {
			t.Fatal("primary switch wrong")
		}
		// Semantic rejections: unknown field, missing member, duplicates,
		// primary outside the set, absent/foreign/cross-Space collections.
		current = request("GET", "/documents/kd1", "ce", "", nil)
		want(request("PATCH", "/documents/kd1", "ce", `{"collectionIds":["k1"]}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/documents/kd1", "ce", `{"primaryCollectionId":null}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/documents/kd1", "ce", `{"collectionIds":["k1"],"primaryCollectionId":"k1","audience":"Public"}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"k1","k1"`, `"k1"`), map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"absent"`, "null"), map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"kf1"`, "null"), map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"kb1"`, "null"), map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"k1"`, `"k2"`), map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		// Conditional concurrency and action boundary.
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"k1"`, `"k1"`), nil), 428, "PRECONDITION_REQUIRED")
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"k1"`, `"k1"`), map[string]string{"If-Match": d1.etag}), 412, "RESOURCE_CONFLICT")
		want(request("PATCH", "/documents/kd1", "ce", membershipBody(`"k1"`, `"k1"`), map[string]string{"If-Match": "weak"}), 400, "MALFORMED_REQUEST")
		want(request("PATCH", "/documents/kd1", "cv", membershipBody(`"k1"`, `"k1"`), map[string]string{"If-Match": current.etag}), 403, "FORBIDDEN")
		// Restricted Space editor grant carries the edit action.
		d2 := request("GET", "/documents/kd2", "cg", "", nil)
		want(request("PATCH", "/documents/kd2", "cg", membershipBody(`"kb1"`, `"kb1"`), map[string]string{"If-Match": d2.etag}), 200, "")
		// Custom Document: the Document grant allows its editor; ordinary
		// members are masked before any action decision.
		d4 := request("GET", "/documents/kd4", "cdoc", "", nil)
		want(request("PATCH", "/documents/kd4", "cdoc", membershipBody("", "null"), map[string]string{"If-Match": d4.etag}), 200, "")
	})

	t.Run("membership_concurrent_replacement_exactly_once", func(t *testing.T) {
		current := request("GET", "/documents/kd1", "ce", "", nil)
		results := make(chan liveProjectResult, 2)
		var start sync.WaitGroup
		start.Add(1)
		for range 2 {
			go func() {
				start.Wait()
				results <- request("PATCH", "/documents/kd1", "ce", membershipBody(`"k2"`, `"k2"`), map[string]string{"If-Match": current.etag})
			}()
		}
		start.Done()
		first, second := <-results, <-results
		statuses := []int{first.status, second.status}
		if statuses[0] != 200 && statuses[1] != 200 {
			t.Fatalf("no success: %v %v", first.status, second.status)
		}
		if statuses[0] == 200 && statuses[1] == 200 {
			t.Fatalf("both writes accepted: %v", statuses)
		}
		if count("SELECT count(*) FROM collection_documents WHERE document_id='kd1'") != 1 {
			t.Fatal("concurrent replacement not exactly once")
		}
	})
}
