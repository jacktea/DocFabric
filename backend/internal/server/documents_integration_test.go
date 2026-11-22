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

func TestDocumentsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration")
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
	exec(`INSERT INTO organizations(id,name) VALUES('do','Docs'),('dfo','Foreign');
 INSERT INTO users(id,display_name) VALUES('da','Admin'),('de','Editor'),('dr','Reviewer'),('dv','Viewer'),('dg','Org only'),('df','Foreign');
 INSERT INTO organization_memberships VALUES('do','da','administrator'),('do','de','editor'),('do','dr','reviewer'),('do','dv','viewer'),('do','dg','administrator'),('dfo','df','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('dp','do','Docs','en','m1'),('dp2','do','Other','en','m1'),('dfp','dfo','Foreign','en','m1');
 INSERT INTO project_memberships VALUES('dp','da','administrator'),('dp','de','editor'),('dp','dr','reviewer'),('dp','dv','viewer'),('dp2','da','administrator'),('dfp','df','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('ds','dp','Docs','inherit'),('ds2','dp','Second','inherit'),('dsr','dp','Restricted','restricted'),('dsf','dfp','Foreign','inherit');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
  ('dc1','ds','folder',NULL,1,'One','one','m1'),
  ('dc2','ds','folder',NULL,2,'Two','two','m2'),
  ('dcx','ds2','folder',NULL,1,'Other','other','m3'),
  ('dcf','dsf','folder',NULL,1,'Foreign','foreign','m4');
 INSERT INTO project_versions(id,project_id,key,name,status,metadata_version) VALUES('dv1','dp','v1','One','active','m1'),('dv2','dp','v2','Two','maintenance','m1'),('dv3','dp','v3','Archived','archived','m1'),('dvf','dfp','v1','Foreign','active','m1');
 UPDATE projects SET default_product_version_id='dv1' WHERE id='dp';`)
	tokens := map[string]string{}
	for _, u := range []string{"da", "de", "dr", "dv", "dg", "df"} {
		token := "document-token-" + u + strings.Repeat("x", 40)
		tokens[u] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), u)
	}
	active := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer func() { active.Close() }()
	client := &http.Client{Timeout: 15 * time.Second}
	request := func(method, path, user, body string, headers map[string]string) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest(method, active.URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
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
		if res.StatusCode != 501 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("%d: %s", res.StatusCode, data)
			}
			if res.Header.Get("Cache-Control") != "no-store" {
				t.Fatal("missing no-store")
			}
		}
		route := strings.Split(path, "?")[0]
		operation := "getDocument"
		switch {
		case strings.HasSuffix(route, "/governance"):
			operation = "getDocumentGovernance"
			if method == "PUT" {
				operation = "updateDocumentGovernance"
			}
		case strings.HasSuffix(route, "/draft"):
			operation = "getWorkingCopy"
			if method == "PUT" {
				operation = "saveWorkingCopy"
			}
		case strings.HasSuffix(route, "/documents") && strings.HasPrefix(route, "/projects/"):
			operation = "listProjectDocuments"
		case strings.HasSuffix(route, "/documents") && method == "GET":
			operation = "listSpaceDocuments"
		case strings.HasSuffix(route, "/documents"):
			operation = "createDocument"
		case strings.HasSuffix(route, "/permissions"):
			operation = "getPermissions"
			if method == "PUT" {
				operation = "updatePermissions"
			}
		case strings.HasPrefix(route, "/projects/"):
			operation = "getProject"
			if method == "PATCH" {
				operation = "updateProject"
			}
		case strings.Contains(route, "/nodes/"):
			operation = "updateSpaceNode"
		}
		if res.StatusCode < 500 {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": res.Header.Get("Cache-Control")}
			for _, k := range []string{"ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: data, etag: res.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || code != "" && r.body["code"] != code {
			t.Fatalf("want %d/%s, got %d: %s", status, code, r.status, r.raw)
		}
	}
	base := map[string]any{"locale": "en", "title": "Guide", "audience": "Public", "parentNodeId": "dc1", "body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "hello"}}}}}}
	encode := func(body map[string]any) string { b, _ := json.Marshal(body); return string(b) }
	clone := func() map[string]any { var b map[string]any; _ = json.Unmarshal([]byte(encode(base)), &b); return b }
	create := func(space, key, user string, body map[string]any) liveProjectResult {
		return request("POST", "/spaces/"+space+"/documents", user, encode(body), map[string]string{"Idempotency-Key": key})
	}
	versions := func(id string) string {
		var v string
		if e := pool.QueryRow(ctx, "SELECT applicable_product_version_ids::text FROM document_working_copies WHERE document_id=$1 AND locale='en'", id).Scan(&v); e != nil {
			t.Fatal(e)
		}
		return v
	}
	t.Run("slug_allocation_edit_replay_and_permissions", func(t *testing.T) {
		exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('dslugp','do','Slug scope','en','m1');
 INSERT INTO project_memberships VALUES('dslugp','da','administrator'),('dslugp','dv','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('dslug-one','dslugp','One'),('dslug-two','dslugp','Two');`)
		doc := clone()
		doc["title"] = "如何创建过程"
		delete(doc, "parentNodeId")
		r := create("dslug-one", "document-slug-test-01", "da", doc)
		want(r, 201, "")
		if r.body["slug"] != "ru-he-chuang-jian-guo-cheng" {
			t.Fatal(r.body)
		}
		// Distinct idempotency keys race on the same title. A matching key
		// must replay the original representation and not allocate again.
		const concurrent = 8
		var group sync.WaitGroup
		results := make([]liveProjectResult, concurrent)
		for i := range results {
			group.Go(func() {
				results[i] = create("dslug-one", fmt.Sprintf("document-slug-concurrent-%d", i), "da", doc)
			})
		}
		group.Wait()
		seen := map[any]bool{r.body["slug"]: true}
		for _, response := range results {
			want(response, 201, "")
			seen[response.body["slug"]] = true
		}
		for n := 2; n <= concurrent+1; n++ {
			if !seen[fmt.Sprintf("ru-he-chuang-jian-guo-cheng-%d", n)] {
				t.Fatal("missing collision suffix", seen)
			}
		}
		doc["slug"] = "ru-he-chuang-jian-guo-cheng"
		duplicate := create("dslug-one", "document-slug-test-02", "da", doc)
		want(duplicate, 422, "VALIDATION_FAILED")
		if !bytes.Contains(duplicate.raw, []byte("slug_taken")) {
			t.Fatal(duplicate.body)
		}
		other := create("dslug-two", "document-slug-test-other", "da", doc)
		want(other, 201, "")
		if other.body["slug"] != r.body["slug"] {
			t.Fatal(other.body)
		}
		docID := r.body["documentId"].(string)
		path := "/documents/" + docID + "/governance"
		before := request("GET", path, "da", "", nil)
		want(before, 200, "")
		update := map[string]any{"ownerUserId": nil, "reviewDate": nil, "expirationDate": nil, "slug": "getting-started"}
		viewer := request("GET", path, "dv", "", nil)
		want(viewer, 200, "")
		want(request("GET", path, "df", "", nil), 404, "NOT_FOUND")
		want(request("PUT", path, "dv", encode(update), map[string]string{"If-Match": viewer.etag}), 403, "FORBIDDEN")
		want(request("PUT", path, "da", encode(update), nil), 428, "PRECONDITION_REQUIRED")
		for _, bad := range []any{"../p", "/absolute", "a%2Fb", "ABC", "a--b", strings.Repeat("a", 65), nil} {
			update["slug"] = bad
			want(request("PUT", path, "da", encode(update), map[string]string{"If-Match": before.etag}), 422, "VALIDATION_FAILED")
		}
		update["slug"] = "getting-started"
		changed := request("PUT", path, "da", encode(update), map[string]string{"If-Match": before.etag})
		want(changed, 200, "")
		if changed.body["slug"] != "getting-started" || changed.etag == before.etag {
			t.Fatal(changed.body)
		}
		want(request("PUT", path, "da", encode(update), map[string]string{"If-Match": before.etag}), 412, "RESOURCE_CONFLICT")
		delete(update, "slug")
		unchanged := request("PUT", path, "da", encode(update), map[string]string{"If-Match": changed.etag})
		want(unchanged, 200, "")
		if unchanged.etag != changed.etag || unchanged.body["slug"] != changed.body["slug"] {
			t.Fatal(unchanged.body)
		}
		delete(doc, "slug")
		replay := create("dslug-one", "document-slug-test-01", "da", doc)
		want(replay, 201, "")
		if !bytes.Equal(r.raw, replay.raw) || r.etag != replay.etag {
			t.Fatal("creation replay changed after slug edit", replay.body)
		}
	})

	firstID := ""

	t.Run("creation_metadata_defaults_and_durable_replay", func(t *testing.T) {
		b := clone()
		b["ownerUserId"] = "dv"
		b["title"] = "Owner assigned guide"
		r := create("ds", "document-create-key-01", "de", b)
		want(r, 201, "")
		firstID = r.body["documentId"].(string)
		if r.body["spaceId"] != "ds" || r.body["projectId"] != "dp" || r.body["ownerUserId"] != "dv" || versions(firstID) != `["dv1"]` {
			t.Fatal("creation metadata", r.body)
		}
		variants := r.body["variants"].([]any)
		v := variants[0].(map[string]any)
		if len(variants) != 1 || v["locale"] != "en" || v["editorialState"] != "draft" || v["approvedRevision"] != nil || v["reviewRevision"] != nil || v["audience"] != "Public" {
			t.Fatal(v)
		}
		got := request("GET", "/documents/"+firstID, "de", "", nil)
		want(got, 200, "")
		if !bytes.Equal(r.raw, got.raw) || r.etag != got.etag {
			t.Fatal("creation/get disagree")
		}
		exec("UPDATE projects SET default_product_version_id='dv2' WHERE id='dp'")
		// A fresh router/pool-facing API instance proves durable rather than process-local replay.
		active.Close()
		active = httptest.NewServer(NewRouter(pool, core.New(pool)))
		replay := create("ds", "document-create-key-01", "de", b)
		want(replay, 201, "")
		if !bytes.Equal(r.raw, replay.raw) || r.etag != replay.etag || versions(firstID) != `["dv1"]` {
			t.Fatal("replay recomputed initial defaults")
		}
		changed := clone()
		changed["title"] = "Changed"
		want(create("ds", "document-create-key-01", "de", changed), 409, "IDEMPOTENCY_KEY_REUSED")
		for i, selection := range []any{nil, []string{}, []string{"dv1", "dv2", "dv3"}} {
			input := clone()
			input["audience"] = []string{"Customer", "Partner", "Internal"}[i]
			if selection != nil {
				input["applicableProductVersionIds"] = selection
			}
			created := create("ds", fmt.Sprintf("document-default-%02d", i), "dr", input)
			want(created, 201, "")
			id := created.body["documentId"].(string)
			expected := []string{`["dv2"]`, `[]`, `["dv1", "dv2", "dv3"]`}[i]
			if versions(id) != expected {
				t.Fatalf("default/empty/explicit mismatch %s", versions(id))
			}
		}
		exec("UPDATE projects SET default_product_version_id=NULL WHERE id='dp'")
		input := clone()
		input["audience"] = "Private"
		input["locale"] = "zh-CN"
		delete(input, "parentNodeId")
		r = create("ds", "document-null-default", "de", input)
		want(r, 201, "")
		if r.body["ownerUserId"] != nil || r.body["parentNodeId"] != nil {
			t.Fatal("owner or root parent default", r.body)
		}
		var selection string
		if e := pool.QueryRow(ctx, "SELECT applicable_product_version_ids::text FROM document_working_copies WHERE document_id=$1", r.body["documentId"]).Scan(&selection); e != nil || selection != "[]" {
			t.Fatal(selection, e)
		}
		if count("SELECT count(*) FROM document_revisions r JOIN documents d ON d.id=r.document_id WHERE d.project_id='dp'") != 0 {
			t.Fatal("created Revision")
		}
		// Same identity may have multiple unique Locales; the DB rejects duplicate locale.
		exec("INSERT INTO document_variants(document_id,locale) VALUES($1,'fr')", firstID)
		exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) SELECT document_id,'fr','fr1','Guide FR',audience,applicable_product_version_ids,body FROM document_working_copies WHERE document_id=$1 AND locale='en'`, firstID)
		if _, e := pool.Exec(ctx, "INSERT INTO document_variants(document_id,locale) VALUES($1,'fr')", firstID); e == nil {
			t.Fatal("duplicate Locale accepted")
		}
	})

	t.Run("validation_atomicity_and_masking", func(t *testing.T) {
		before := count("SELECT count(*) FROM documents WHERE project_id='dp'")
		bad := []map[string]any{}
		for _, pair := range []struct {
			k string
			v any
		}{{"locale", "bad_locale"}, {"locale", nil}, {"title", nil}, {"audience", "Developer"}, {"audience", nil}, {"ownerUserId", "df"}, {"ownerUserId", "dg"}, {"applicableProductVersionIds", []string{"dvf"}}, {"applicableProductVersionIds", []string{"missing"}}, {"applicableProductVersionIds", []string{"dv1", "dv1"}}, {"applicableProductVersionIds", nil}, {"spaceId", "ds2"}, {"parentNodeId", "bad id"}, {"parentNodeId", "absent"}, {"parentNodeId", "dcx"}, {"parentNodeId", "dcf"}, {"position", nil}, {"position", 0}, {"position", 999}, {"body", map[string]any{"type": "doc", "content": []any{}}}, {"body", map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "paragraph", "id": "same", "content": []any{}}, map[string]any{"type": "paragraph", "id": "same", "content": []any{}}}}}} {
			b := clone()
			b[pair.k] = pair.v
			bad = append(bad, b)
		}
		for i, b := range bad {
			want(create("ds", fmt.Sprintf("document-invalid-%03d", i), "de", b), 422, "VALIDATION_FAILED")
		}
		if count("SELECT count(*) FROM documents WHERE project_id='dp'") != before || count("SELECT count(*) FROM document_create_requests WHERE request_key LIKE 'document-invalid-%'") != 0 {
			t.Fatal("failed creation persisted state")
		}
		// Failed key remains usable; no consumed key or partial rows.
		want(create("ds", "document-invalid-000", "de", clone()), 201, "")
		want(request("POST", "/spaces/ds/documents", "de", encode(base), nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/spaces/ds/documents", "de", encode(base), map[string]string{"Idempotency-Key": "short"}), 400, "MALFORMED_REQUEST")
		want(create("ds", "document-auth-key-01", "", clone()), 401, "UNAUTHENTICATED")
		want(create("ds", "document-auth-key-01", "dv", clone()), 403, "FORBIDDEN")
		for _, path := range []string{"/spaces/dsf/documents", "/spaces/missing/documents", "/spaces/dsr/documents"} {
			want(request("GET", path, "de", "", nil), 404, "NOT_FOUND")
			want(request("POST", path, "de", encode(base), map[string]string{"Idempotency-Key": "document-auth-key-01"}), 404, "NOT_FOUND")
		}
		want(request("GET", "/projects/dfp/documents", "de", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/dp/documents", "dg", "", nil), 404, "NOT_FOUND")
		// Same-Space and single-tree-node constraints persist outside HTTP too.
		if _, e := pool.Exec(ctx, "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES('d_dup_node','ds','document',NULL,99,$1,'m1')", firstID); e == nil {
			t.Fatal("duplicate document node accepted")
		}
		if _, e := pool.Exec(ctx, "INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES('d_cross_space','ds2','document','dc1',1,$1,'m1')", firstID); e == nil {
			t.Fatal("cross-Space parent accepted")
		}
		if _, e := pool.Exec(ctx, "INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('d_bad_owner','dp2','ds','m1')"); e == nil {
			t.Fatal("cross-Project owner accepted")
		}
		// Force a failure after all domain inserts, at durable replay recording.
		// The HTTP transaction must roll back identity, variant, draft and tree node.
		exec(`CREATE FUNCTION fail_document_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_key='document-late-failure' THEN RAISE EXCEPTION 'injected late persistence failure'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER fail_document_test BEFORE INSERT ON document_create_requests FOR EACH ROW EXECUTE FUNCTION fail_document_test();`)
		before = count("SELECT count(*) FROM documents WHERE project_id='dp'")
		want(create("ds", "document-late-failure", "de", clone()), 500, "INTERNAL_ERROR")
		if count("SELECT count(*) FROM documents WHERE project_id='dp'") != before ||
			count("SELECT count(*) FROM document_variants v LEFT JOIN documents d ON d.id=v.document_id WHERE d.id IS NULL") != 0 ||
			count("SELECT count(*) FROM space_nodes n WHERE n.kind='document' AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=n.document_id)") != 0 {
			t.Fatal("late failure left partial rows")
		}
		exec("DROP TRIGGER fail_document_test ON document_create_requests; DROP FUNCTION fail_document_test()")
		want(create("ds", "document-late-failure", "de", clone()), 201, "")
		// Optional position insertion places at slot 1 and shifts existing siblings under dc1.
		headDoc := clone()
		headDoc["title"] = "Inserted at slot 1"
		headDoc["position"] = 1
		headCreated := create("ds", "document-slot-one-key", "de", headDoc)
		want(headCreated, 201, "")
		if headCreated.body["parentNodeId"] != "dc1" || headCreated.body["position"] != float64(1) {
			t.Fatalf("unexpected head position: %s", headCreated.raw)
		}
		afterHead := request("GET", "/documents/"+firstID, "de", "", nil)
		want(afterHead, 200, "")
		if afterHead.body["position"] != float64(2) {
			t.Fatalf("expected firstID shifted to position 2, got %v", afterHead.body["position"])
		}
	})

	t.Run("aggregation_filtering_permission_chain_and_cursors", func(t *testing.T) {
		b := clone()
		delete(b, "parentNodeId")
		b["title"] = "Restricted secret"
		secret := create("dsr", "document-secret-key", "da", b)
		want(secret, 201, "")
		secretID := secret.body["documentId"].(string)
		// Child document under a custom parent inside ds (for masked ancestorPath & subtreeRootNodeId checks)
		parentHidden := clone()
		parentHidden["title"] = "Hidden Ancestor Doc"
		parentCreated := create("ds", "document-parent-hidden", "da", parentHidden)
		want(parentCreated, 201, "")
		parentHiddenID := parentCreated.body["documentId"].(string)
		childVisible := clone()
		childVisible["title"] = "Visible Child Under Hidden"
		childVisible["parentNodeId"] = parentHiddenID
		childCreated := create("ds", "document-child-under-hidden", "da", childVisible)
		want(childCreated, 201, "")
		childVisibleID := childCreated.body["documentId"].(string)
		exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", parentHiddenID)
		// Cannot create a document under an unreadable custom document (masked as 422)
		badParent := clone()
		badParent["parentNodeId"] = parentHiddenID
		want(create("ds", "document-bad-hidden-parent", "de", badParent), 422, "VALIDATION_FAILED")
		// Reading childVisible as viewer masks parentHiddenID out of parentNodeId & ancestorPath
		childAsViewer := request("GET", "/documents/"+childVisibleID, "dv", "", nil)
		want(childAsViewer, 200, "")
		if childAsViewer.body["parentNodeId"] != "dc1" || bytes.Contains(childAsViewer.raw, []byte(parentHiddenID)) || bytes.Contains(childAsViewer.raw, []byte("Hidden Ancestor Doc")) {
			t.Fatalf("leaked hidden parent in Document representation: %s", childAsViewer.raw)
		}
		// Unreadable document as subtreeRootNodeId must return 422 (zero existence leak)
		want(request("GET", "/spaces/ds/documents?subtreeRootNodeId="+parentHiddenID, "dv", "", nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/spaces/ds/documents?subtreeRootNodeId="+parentHiddenID, "da", "", nil), 200, "")
		exec("UPDATE documents SET permission_mode='inherit' WHERE id=$1", parentHiddenID)
		hidden := request("GET", "/documents/"+secretID+"?projectId=dp", "dv", "", nil)
		want(hidden, 404, "NOT_FOUND")
		missing := request("GET", "/documents/missing?projectId=dp", "dv", "", nil)
		crossProject := request("GET", "/documents/"+secretID+"?projectId=dp2", "da", "", nil)
		want(missing, 404, "NOT_FOUND")
		want(crossProject, 404, "NOT_FOUND")
		if hidden.body["code"] != missing.body["code"] || hidden.body["code"] != crossProject.body["code"] ||
			bytes.Contains(hidden.raw, []byte("Restricted secret")) || bytes.Contains(crossProject.raw, []byte("Restricted secret")) {
			t.Fatal("scope or title disclosure")
		}
		for _, keyword := range []string{"Restricted+SECRET", "%25"} {
			empty := request("GET", "/projects/dp/documents?q="+keyword, "dv", "", nil)
			want(empty, 200, "")
			if len(empty.body["items"].([]any)) != 0 || empty.body["nextCursor"] != nil || empty.body["total"] != nil {
				t.Fatal("hidden rows, count or wildcard match", empty.body)
			}
		}
		want(request("GET", "/projects/dp/documents?q="+strings.Repeat("a", 161), "dv", "", nil), 422, "VALIDATION_FAILED")
		b["title"] = "Visible other"
		other := create("ds2", "document-other-key", "da", b)
		want(other, 201, "")
		exec("INSERT INTO space_role_grants VALUES('dsr','dv','editor')")
		want(create("dsr", "document-scoped-editor", "dv", b), 201, "")
		exec("DELETE FROM space_role_grants WHERE space_id='dsr' AND user_id='dv'")
		// One custom Document in a visible Space becomes invisible to ordinary members.
		exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", firstID)
		all := request("GET", "/projects/dp/documents", "dv", "", nil)
		want(all, 200, "")
		ids := map[string]bool{}
		for _, raw := range all.body["items"].([]any) {
			d := raw.(map[string]any)
			id := d["documentId"].(string)
			if ids[id] || id == firstID || id == secretID {
				t.Fatal("leaked/duplicate identity")
			}
			ids[id] = true
		}
		if bytes.Contains(all.raw, []byte(firstID)) || bytes.Contains(all.raw, []byte(secretID)) || bytes.Contains(all.raw, []byte("Restricted secret")) || bytes.Contains(all.raw, []byte("Owner assigned guide")) || all.body["total"] != nil {
			t.Fatal("hidden title/count leak")
		}
		exec("INSERT INTO document_role_grants VALUES($1,'dv','editor')", firstID)
		exec("INSERT INTO document_role_grants VALUES($1,'dv','viewer')", secretID)
		all = request("GET", "/projects/dp/documents", "dv", "", nil)
		want(all, 200, "")
		found := 0
		for _, raw := range all.body["items"].([]any) {
			d := raw.(map[string]any)
			if d["documentId"] == firstID {
				found++
				if len(d["variants"].([]any)) != 2 {
					t.Fatal("Locale aggregation")
				}
			}
			if d["documentId"] == secretID {
				found++
			}
		}
		if found != 2 {
			t.Fatal("Document exception lost")
		}
		direct := request("GET", "/documents/"+secretID+"?projectId=dp", "dv", "", nil)
		want(direct, 200, "")
		if direct.body["spaceLifecycle"] != "active" {
			t.Fatal("parent lifecycle missing from authorized Document", direct.body)
		}
		keyword := request("GET", "/projects/dp/documents?q=+gUiDe+fR+", "dv", "", nil)
		want(keyword, 200, "")
		matches := keyword.body["items"].([]any)
		if len(matches) != 1 || matches[0].(map[string]any)["documentId"] != firstID {
			t.Fatal("case-insensitive Locale title match", keyword.body)
		}
		keywordPage := request("GET", "/projects/dp/documents?q=guide&limit=1", "dv", "", nil)
		want(keywordPage, 200, "")
		keywordCursor := keywordPage.body["nextCursor"].(string)
		want(request("GET", "/projects/dp/documents?q=guide&limit=1&cursor="+keywordCursor, "dv", "", nil), 200, "")
		want(request("GET", "/projects/dp/documents?q=other&limit=1&cursor="+keywordCursor, "dv", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/spaces/dsr/documents", "dv", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/dp/documents?spaceId=dsr", "dv", "", nil), 404, "NOT_FOUND")
		for _, path := range []string{"/projects/dp/documents?subtreeRootNodeId=dc1", "/projects/dp/documents?spaceId=ds&subtreeRootNodeId=dcx", "/spaces/ds/documents?subtreeRootNodeId=dcf", "/spaces/ds/documents?subtreeRootNodeId=absent", "/spaces/ds/documents?limit=0"} {
			want(request("GET", path, "da", "", nil), 422, "VALIDATION_FAILED")
		}
		want(request("GET", "/projects/dp/documents?spaceId=dsf", "da", "", nil), 404, "NOT_FOUND")
		filtered := request("GET", "/projects/dp/documents?spaceId=ds&subtreeRootNodeId=dc1", "da", "", nil)
		want(filtered, 200, "")
		for _, raw := range filtered.body["items"].([]any) {
			d := raw.(map[string]any)
			if d["spaceId"] != "ds" {
				t.Fatal("wrong Space")
			}
			anc := d["ancestorPath"].([]any)
			if len(anc) == 0 || anc[0].(map[string]any)["nodeId"] != "dc1" {
				t.Fatal("subtree ancestor lost", d)
			}
		}
		want(request("GET", "/projects/dp2/documents", "da", "", nil), 200, "")
		for _, path := range []string{"/spaces/ds/documents?limit=1&limit=2", "/spaces/ds/documents?spaceId=ds", "/projects/dp/documents?unknown=x"} {
			want(request("GET", path, "da", "", nil), 400, "MALFORMED_REQUEST")
		}
		page := request("GET", "/spaces/ds/documents?limit=1", "da", "", nil)
		want(page, 200, "")
		cursor := page.body["nextCursor"].(string)
		nextPath := "/spaces/ds/documents?limit=1&cursor=" + cursor
		for _, path := range []string{nextPath + "altered", "/spaces/ds/documents?limit=2&cursor=" + cursor, "/spaces/ds2/documents?limit=1&cursor=" + cursor, "/projects/dp/documents?spaceId=ds&limit=1&cursor=" + cursor, "/spaces/ds/documents?subtreeRootNodeId=dc1&limit=1&cursor=" + cursor, "/spaces/ds/documents?subtreeRootNodeId=absent&limit=1&cursor=" + cursor} {
			want(request("GET", path, "da", "", nil), 400, "INVALID_CURSOR")
		}
		want(request("GET", nextPath, "dr", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", nextPath+"&subtreeRootNodeId=", "da", "", nil), 400, "INVALID_CURSOR")
		// Insert and title mutation do not change an existing traversal's rows/content.
		expected := request("GET", "/spaces/ds/documents", "da", "", nil).body["items"].([]any)
		want(create("ds", "document-after-snapshot", "de", clone()), 201, "")
		exec("UPDATE document_working_copies SET title='Changed after snapshot' WHERE document_id=$1", expected[1].(map[string]any)["documentId"])
		got := append([]any{}, page.body["items"].([]any)...)
		for next := cursor; next != ""; {
			r := request("GET", "/spaces/ds/documents?limit=1&cursor="+next, "da", "", nil)
			want(r, 200, "")
			got = append(got, r.body["items"].([]any)...)
			next = ""
			if r.body["nextCursor"] != nil {
				next = r.body["nextCursor"].(string)
			}
		}
		ga, _ := json.Marshal(got)
		ex, _ := json.Marshal(expected)
		if !bytes.Equal(ga, ex) {
			t.Fatal("snapshot changed")
		}
		exec("UPDATE document_list_snapshots SET expires_at=clock_timestamp()-interval '1 second' WHERE handle=$1", cursor)
		want(request("GET", nextPath, "da", "", nil), 400, "INVALID_CURSOR")
		page = request("GET", "/spaces/ds/documents?limit=1", "dv", "", nil)
		want(page, 200, "")
		cursor = page.body["nextCursor"].(string)
		exec("DELETE FROM document_role_grants WHERE document_id=$1 AND user_id='dv'", firstID)
		want(request("GET", "/projects/dp/documents?q=guide&limit=1&cursor="+keywordCursor, "dv", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/documents/"+firstID+"?projectId=dp", "dv", "", nil), 404, "NOT_FOUND")
		exec("INSERT INTO document_role_grants VALUES($1,'dv','editor')", firstID)
		want(request("GET", "/spaces/ds/documents?limit=1&cursor="+cursor, "dv", "", nil), 400, "INVALID_CURSOR")
		exec("UPDATE spaces SET permission_mode='restricted' WHERE id='ds'")
		want(request("GET", "/spaces/ds/documents?limit=1&cursor="+cursor, "dv", "", nil), 404, "NOT_FOUND")
		exec("UPDATE spaces SET permission_mode='inherit' WHERE id='ds'")
		exec("UPDATE documents SET permission_mode='inherit' WHERE id=$1", firstID)
	})

	t.Run("concurrent_exactly_once_replay_expiry_and_archive", func(t *testing.T) {
		before := count("SELECT count(*) FROM documents WHERE project_id='dp'")
		var wg sync.WaitGroup
		results := make(chan liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func() { defer wg.Done(); results <- create("ds", "document-concurrent-key", "de", clone()) }()
		}
		wg.Wait()
		close(results)
		var previous liveProjectResult
		for r := range results {
			want(r, 201, "")
			if previous.raw != nil && (!bytes.Equal(previous.raw, r.raw) || previous.etag != r.etag) {
				t.Fatal("concurrent replay differs")
			}
			previous = r
		}
		if count("SELECT count(*) FROM documents WHERE project_id='dp'") != before+1 {
			t.Fatal("concurrent duplicate")
		}
		// Expired key starts a fresh intent; retained old Document remains.
		exec("UPDATE document_create_requests SET completed_at=clock_timestamp()-interval '25 hours' WHERE request_key='document-concurrent-key'")
		fresh := create("ds", "document-concurrent-key", "de", clone())
		want(fresh, 201, "")
		if fresh.body["documentId"] == previous.body["documentId"] {
			t.Fatal("expired key replayed")
		}
		// Replays check current permissions, including identity custom mode.
		exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", fresh.body["documentId"])
		want(create("ds", "document-concurrent-key", "de", clone()), 404, "NOT_FOUND")
		exec("UPDATE documents SET permission_mode='inherit' WHERE id=$1", fresh.body["documentId"])
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id='dp' AND user_id='de'")
		want(create("ds", "document-concurrent-key", "de", clone()), 403, "FORBIDDEN")
		exec("UPDATE project_memberships SET role='editor' WHERE project_id='dp' AND user_id='de'")
		exec("UPDATE spaces SET lifecycle='archived' WHERE id='ds'")
		want(create("ds", "document-concurrent-key", "de", clone()), 409, "ARCHIVED")
		want(create("ds", "document-archive-new", "de", clone()), 409, "ARCHIVED")
		want(request("GET", "/spaces/ds/documents", "de", "", nil), 200, "")
		exec("UPDATE projects SET lifecycle='archived' WHERE id='dp'")
		want(create("ds2", "document-archive-project", "da", clone()), 409, "ARCHIVED")
		want(request("GET", "/projects/dp/documents", "de", "", nil), 200, "")
		want(request("PUT", "/documents/"+firstID+"/draft?locale=en", "de", `{}`, nil), 409, "ARCHIVED")
	})
}
