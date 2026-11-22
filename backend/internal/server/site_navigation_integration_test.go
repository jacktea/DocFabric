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

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P3-T003: draft navigation with manual group/page nodes and dynamic
// Collection references. Generated children are read-only, route conflicts
// block at write time and warn for generated overlaps, lost sources stay
// observable and nothing here mutates Spaces, Collections or Documents.
func TestSiteNavigationIntegration(t *testing.T) {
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
	body := `{"schema":"kdoc","version":1,"content":[]}`
	exec(`INSERT INTO organizations(id,name) VALUES('nvo','Navigation');
 INSERT INTO users(id,display_name) VALUES('nvad','Admin'),('nvown','Owner'),('nvviewer','Viewer'),('nveditor','Editor');
 INSERT INTO organization_memberships VALUES('nvo','nvad','administrator'),('nvo','nvown','viewer'),('nvo','nvviewer','viewer'),('nvo','nveditor','editor');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('nvp','nvo','Navigation','en','nv0'),('nvp2','nvo','Other','en','nv0');
 INSERT INTO project_memberships VALUES('nvp','nvad','administrator'),('nvp','nvown','viewer'),('nvp','nvviewer','viewer'),('nvp','nveditor','editor'),('nvp2','nvad','administrator');
 INSERT INTO project_versions(id,project_id,key,name,status,metadata_version) VALUES('nvv','nvp','v1','One','active','nv1'),('nvv2','nvp','v2','Two','active','nv2');
 UPDATE projects SET default_product_version_id='nvv' WHERE id='nvp';
 INSERT INTO spaces(id,project_id,name) VALUES('nvsp1','nvp','One'),('nvsp2','nvp','Two'),('nvsp3','nvp','Three'),('nvx','nvp2','Foreign');
 INSERT INTO collections(id,space_id,name) VALUES('nvcA','nvsp1','A'),('nvcB','nvsp1','B'),('nvcC','nvsp2','C'),('nvcD','nvsp3','D'),('nvcE','nvsp2','E');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
   ('nd1','nvp','nvsp1','m1'),('nd2','nvp','nvsp1','m2'),('nd3','nvp','nvsp1','m3'),('nd4','nvp','nvsp1','m4'),
   ('nd5','nvp','nvsp1','m5'),('nd6','nvp','nvsp1','m6'),('nd7','nvp','nvsp1','m7'),('nd8','nvp','nvsp3','m8'),
   ('nd9','nvp2','nvx','m9');
 INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES
   ('nvsp1','nvcA','nd1',true),('nvsp1','nvcA','nd7',false),
   ('nvsp1','nvcB','nd3',true),('nvsp1','nvcB','nd5',false);
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES
   ('nd1','en','draft',NULL),('nd2','en','draft',NULL),('nd2','zh-CN','draft',NULL),
   ('nd3','en','draft',NULL),('nd3','zh-CN','draft',NULL),('nd4','zh-CN','draft',NULL),
   ('nd5','en','draft',NULL),('nd5','zh-CN','draft',NULL),('nd6','en','draft',NULL),
   ('nd7','en','draft',NULL),('nd8','en','draft',NULL),('nd9','en','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
   ('nd1','en','wc1','Guide','Public','["nvv"]','` + body + `'),('nd2','en','wc2','Draft','Public','["nvv"]','` + body + `');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
   ('nd1','en',1,'wc1','Guide','Public','["nvv"]','` + body + `'),
   ('nd3','en',1,'w3','Other version','Public','["nvv2"]','` + body + `'),
   ('nd3','zh-CN',1,'w3z','其他版本','Public','["nvv2"]','` + body + `'),
   ('nd4','zh-CN',1,'w4','指南','Public','["nvv"]','` + body + `'),
   ('nd5','en',1,'w5','Old','Public','["nvv"]','` + body + `'),
   ('nd5','zh-CN',1,'w5z','旧内容','Public','["nvv"]','` + body + `'),
   ('nd6','en',1,'w6','Six','Public','["nvv"]','` + body + `'),
   ('nd8','en',1,'w8','Archived space','Public','["nvv"]','` + body + `');
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('nd1','nd3','nd4','nd6','nd8')
   OR (document_id='nd5' AND locale IN ('en','zh-CN'));`)
	exec("UPDATE document_variants SET editorial_state='archived' WHERE document_id='nd5'")
	tokens := map[string]string{}
	for _, user := range []string{"nvad", "nvown", "nvviewer", "nveditor"} {
		token := "nav-" + user + strings.Repeat("x", 40)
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
		operation := ""
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/navigation/resolution"):
			operation = "resolveSiteNavigation"
		case strings.HasSuffix(route, "/navigation"):
			operation = "getSiteNavigation"
			if method == "PUT" {
				operation = "replaceSiteNavigation"
			}
		case strings.HasSuffix(route, "/sites") && method == "POST":
			operation = "createSite"
		case strings.HasSuffix(route, "/draft") && method == "PUT":
			operation = "saveSiteDraft"
		}
		if operation != "" && response.StatusCode < 500 {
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
	tag := func(r liveProjectResult) map[string]string { return map[string]string{"If-Match": r.etag} }
	group := func(nodeId, label, route string, children ...map[string]any) map[string]any {
		return map[string]any{"kind": "group", "nodeId": nodeId, "label": label, "route": route,
			"children": children, "documentId": nil, "spaceId": nil, "collectionId": nil}
	}
	page := func(nodeId, label, route, document string) map[string]any {
		return map[string]any{"kind": "page", "nodeId": nodeId, "label": label, "route": route,
			"children": nil, "documentId": document, "spaceId": nil, "collectionId": nil}
	}
	nestedPage := func(nodeId, label, route, document string, children ...map[string]any) map[string]any {
		return map[string]any{"kind": "page", "nodeId": nodeId, "label": label, "route": route,
			"children": children, "documentId": document, "spaceId": nil, "collectionId": nil}
	}
	collectionNode := func(nodeId, label, route, sp, col string) map[string]any {
		return map[string]any{"kind": "collection", "nodeId": nodeId, "label": label, "route": route,
			"children": nil, "documentId": nil, "spaceId": sp, "collectionId": col}
	}
	nav := func(nodes ...map[string]any) map[string]any { return map[string]any{"nodes": nodes} }
	created := request("POST", "/projects/nvp/sites", "nvad", map[string]any{"name": "NavCenter", "template": "help-center", "ownerUserId": "nvown"}, map[string]string{"Idempotency-Key": "nav-site-create-001"})
	want(created, 201, "")
	id := created.body["siteId"].(string)
	path := "/sites/" + id
	draft := created.body["draft"].(map[string]any)
	draft["enabledLocales"] = []string{"en", "zh-CN"}
	draft["missingLocalePolicy"] = "fallback"
	draft["fallbackLocale"] = "zh-CN"
	draft["productVersionId"] = "nvv"
	saved := request("PUT", path+"/draft", "nvad", draft, tag(created))
	want(saved, 200, "")
	// Sources: the palette covers nvcA only, so an nvcB reference is outside.
	currentSources := request("GET", path+"/sources", "nvown", nil, nil)
	want(currentSources, 200, "")
	sources := request("PUT", path+"/sources", "nvown", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "All", "spaceId": "nvsp1", "collectionId": nil},
		{"kind": "collection", "label": "Selected", "spaceId": "nvsp2", "collectionId": "nvcC"},
	}}, tag(currentSources))
	want(sources, 200, "")

	t.Run("admission_and_conditional_replacement", func(t *testing.T) {
		want(request("GET", path+"/navigation", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", path+"/navigation", "nvviewer", nil, nil), 403, "FORBIDDEN")
		want(request("GET", path+"/navigation", "nveditor", nil, nil), 403, "FORBIDDEN")
		empty := request("GET", path+"/navigation", "nvown", nil, nil)
		want(empty, 200, "")
		if len(empty.body["nodes"].([]any)) != 0 {
			t.Fatal("new Site must start with an empty navigation")
		}
		want(request("PUT", path+"/navigation", "nvviewer", nav(group("g1", "Docs", "/docs")), tag(empty)), 403, "FORBIDDEN")
		want(request("PUT", path+"/navigation", "nvown", nav(group("g1", "Docs", "/docs")), nil), 428, "PRECONDITION_REQUIRED")
		want(request("PUT", path+"/navigation", "nvown", nav(group("g1", "Docs", "/docs")), map[string]string{"If-Match": "*"}), 400, "MALFORMED_REQUEST")
		want(request("GET", "/sites/missing/navigation", "nvad", nil, nil), 404, "NOT_FOUND")
		before := count("SELECT count(*) FROM core_change_audit WHERE project_id='nvp'")
		replaced := request("PUT", path+"/navigation", "nvown", nav(
			group("g1", "文档", "/docs",
				nestedPage("p1", "指南", "/docs/guide", "nd4",
					page("p2", "草稿", "/docs/draft", "nd2")),
				collectionNode("c1", "集合", "/docs/col", "nvsp1", "nvcA"),
			),
			collectionNode("c2", "外部", "/col-c", "nvsp1", "nvcB"),
			page("p3", "六", "/six", "nd6"),
		), tag(empty))
		want(replaced, 200, "")
		if len(replaced.body["nodes"].([]any)) != 3 || replaced.body["projectId"] != "nvp" {
			t.Fatal(replaced.body)
		}
		want(request("PUT", path+"/navigation", "nvown", nav(group("g1", "Docs", "/docs")), tag(empty)), 412, "RESOURCE_CONFLICT")
		bad := map[string]string{
			"duplicate-route":        `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/same","children":null,"documentId":"nd4","spaceId":null,"collectionId":null},{"kind":"page","nodeId":"b","label":"B","route":"/same","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}]}`,
			"duplicate-node-id":      `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/one","children":null,"documentId":"nd4","spaceId":null,"collectionId":null},{"kind":"page","nodeId":"a","label":"B","route":"/two","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}]}`,
			"home-route":             `{"nodes":[{"kind":"page","nodeId":"a","label":"Home","route":"/","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}]}`,
			"bad-route-shape":        `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"docs","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}]}`,
			"foreign-document":       `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/x","children":null,"documentId":"nd9","spaceId":null,"collectionId":null}]}`,
			"missing-document":       `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/x","children":null,"documentId":"nope","spaceId":null,"collectionId":null}]}`,
			"foreign-collection":     `{"nodes":[{"kind":"collection","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":"nvsp1","collectionId":"nvcC"}]}`,
			"cross-space-collection": `{"nodes":[{"kind":"collection","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":"nvsp2","collectionId":"nvcA"}]}`,
			"missing-collection":     `{"nodes":[{"kind":"collection","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":"nvsp1","collectionId":"nope"}]}`,
			"group-with-document":    `{"nodes":[{"kind":"group","nodeId":"a","label":"A","route":"/x","children":[],"documentId":"nd4","spaceId":null,"collectionId":null}]}`,
			"page-child-foreign-doc": `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/x","children":[{"kind":"page","nodeId":"b","label":"B","route":"/x/b","children":null,"documentId":"nd9","spaceId":null,"collectionId":null}],"documentId":"nd4","spaceId":null,"collectionId":null}]}`,
			"unknown-kind":           `{"nodes":[{"kind":"folder","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":null,"collectionId":null}]}`,
			"too-deep":               `{"nodes":[{"kind":"group","nodeId":"a","label":"A","route":"/1","children":[{"kind":"group","nodeId":"b","label":"B","route":"/1/2","children":[{"kind":"group","nodeId":"c","label":"C","route":"/1/2/3","children":[{"kind":"group","nodeId":"d","label":"D","route":"/1/2/3/4","children":[{"kind":"page","nodeId":"e","label":"E","route":"/1/2/3/4/5","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}],"documentId":null,"spaceId":null,"collectionId":null}],"documentId":null,"spaceId":null,"collectionId":null}],"documentId":null,"spaceId":null,"collectionId":null}],"documentId":null,"spaceId":null,"collectionId":null}]}`,
		}
		entries := make([]string, 0, 201)
		entries = append(entries, fmt.Sprintf(`{"kind":"page","nodeId":"cap0","label":"C","route":"/cap0","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}`))
		for i := 1; i < 201; i++ {
			entries = append(entries, fmt.Sprintf(`{"kind":"page","nodeId":"cap%d","label":"C","route":"/cap%d","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}`, i, i))
		}
		bad["capacity"] = `{"nodes":[` + strings.Join(entries, ",") + `]}`
		for name, payload := range bad {
			if r := request("PUT", path+"/navigation", "nvown", json.RawMessage(payload), tag(replaced)); r.status != 422 || r.body["code"] != "VALIDATION_FAILED" {
				t.Fatalf("%s: want 422 got %d %s", name, r.status, r.raw)
			}
		}
		if count("SELECT count(*) FROM core_change_audit WHERE project_id='nvp'") != before+1 {
			t.Fatal("rejected navigation replacements emitted audit rows")
		}
		if count("SELECT count(*) FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id WHERE e.project_id='nvp' AND e.payload->>'operation'='site-navigation-replace' AND e.payload->'target'->>'kind'='site_navigation'") != 1 {
			t.Fatal("navigation replacement event not paired")
		}
		if count("SELECT count(*) FROM outbox_events WHERE project_id='nvp' AND payload::text LIKE '%NavCenter%'") != 0 {
			t.Fatal("event leaked site or navigation text")
		}
	})

	t.Run("resolution_generated_children_funnel_and_conflicts", func(t *testing.T) {
		want(request("GET", path+"/navigation/resolution", "nvviewer", nil, nil), 403, "FORBIDDEN")
		r := request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		nodes := map[string]map[string]any{}
		var walk func(list []any)
		walk = func(list []any) {
			for _, raw := range list {
				n := raw.(map[string]any)
				nodes[n["nodeId"].(string)] = n
				if children, ok := n["children"].([]any); ok {
					walk(children)
				}
			}
		}
		walk(r.body["nodes"].([]any))
		if p := nodes["p1"]; p == nil || p["publishable"] != true || p["fallback"] != true || p["unusableReason"] != nil {
			t.Fatal("zh page under en default must be an explicit fallback", nodes["p1"])
		}
		if p := nodes["p3"]; p == nil || p["publishable"] != true || p["fallback"] != false || p["unusableReason"] != nil {
			t.Fatal("native en page must publish without fallback", nodes["p3"])
		}
		if p := nodes["p2"]; p == nil || p["publishable"] != false || p["unusableReason"] != "no_approved_revision" {
			t.Fatal("draft page must be unusable", nodes["p2"])
		}
		if kids, ok := nodes["p1"]["children"].([]any); !ok || len(kids) != 1 ||
			kids[0].(map[string]any)["nodeId"] != "p2" {
			t.Fatal("a page keeps its manually nested child page", nodes["p1"]["children"])
		}
		c1 := nodes["c1"]
		if c1 == nil || c1["state"] != "ok" || c1["generatedCount"] != float64(2) || c1["publishableCount"] != float64(1) {
			t.Fatal("collection generation counts", c1)
		}
		kids := map[string]map[string]any{}
		for _, raw := range c1["children"].([]any) {
			k := raw.(map[string]any)
			document := k["documentId"].(string)
			childDigest := sha256.Sum256([]byte("c1/" + document))
			wantID := "gen_" + hex.EncodeToString(childDigest[:6])
			if k["nodeId"] != wantID {
				t.Fatalf("resolved navigation ID = %v, want %s", k["nodeId"], wantID)
			}
			kids[document] = k
		}
		if k := kids["nd1"]; k == nil || k["publishable"] != true || k["fallback"] != false || k["unusableReason"] != nil {
			t.Fatal("native child must not claim fallback", kids["nd1"])
		}
		if k := kids["nd7"]; k == nil || k["publishable"] != false || k["unusableReason"] != "no_approved_revision" {
			t.Fatal("draft child", kids["nd7"])
		}
		if kids["nd1"]["route"] != "/docs/col/page-42c6813b3a" {
			t.Fatal("generated route derives from the collection route", kids["nd1"])
		}
		c2 := nodes["c2"]
		if c2 == nil || c2["generatedCount"] != float64(2) || c2["publishableCount"] != float64(0) {
			t.Fatal("version/archived children", c2)
		}
		reasons := map[string]any{}
		for _, raw := range c2["children"].([]any) {
			k := raw.(map[string]any)
			reasons[k["documentId"].(string)] = k["unusableReason"]
		}
		if reasons["nd3"] != "version_mismatch" || reasons["nd5"] != "archived_variant" {
			t.Fatal("unusable reasons", reasons)
		}
		if len(r.body["lostSources"].([]any)) != 0 || len(r.body["conflicts"].([]any)) != 0 {
			t.Fatal("clean tree must report neither", r.body["lostSources"], r.body["conflicts"])
		}
		palette := map[string]map[string]any{}
		for _, raw := range r.body["available"].([]any) {
			e := raw.(map[string]any)
			palette[fmt.Sprint(e["spaceId"], "/", e["collectionId"])] = e
		}
		if e := palette["nvsp1/<nil>"]; e == nil || len(e["documents"].([]any)) != 7 {
			t.Fatal("space palette", e)
		}
		// The explicit path keeps priority when a historical alias collides.
		current := request("GET", path+"/navigation", "nvown", nil, nil)
		want(current, 200, "")
		clash := request("PUT", path+"/navigation", "nvown", nav(
			group("g1", "文档", "/docs",
				collectionNode("c1", "集合", "/docs/col", "nvsp1", "nvcA"),
				page("px", "碰撞", "/docs/col/page-42c6813b3a", "nd4"),
			),
		), tag(current))
		want(clash, 200, "")
		r = request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		conflicts := r.body["conflicts"].([]any)
		if len(conflicts) != 0 {
			t.Fatal("generated route conflict should be resolved", conflicts)
		}
		root := r.body["nodes"].([]any)[0].(map[string]any)
		children := root["children"].([]any)[0].(map[string]any)["children"].([]any)
		if children[0].(map[string]any)["route"] != "/docs/col/page-42c6813b3a-42c6813b" {
			t.Fatal("generated route should have a deterministic suffix", children)
		}
	})

	t.Run("lost_sources_and_convert_to_manual", func(t *testing.T) {
		current := request("GET", path+"/navigation", "nvown", nil, nil)
		want(current, 200, "")
		replaced := request("PUT", path+"/navigation", "nvown", nav(
			collectionNode("cE", "未覆盖", "/e", "nvsp2", "nvcE"),
			collectionNode("cD", "归档空间", "/d", "nvsp3", "nvcD"),
			collectionNode("cX", "缺失集合", "/x", "nvsp2", "nvcC"),
		), tag(current))
		want(replaced, 200, "")
		r := request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		states := map[string]map[string]any{}
		for _, raw := range r.body["nodes"].([]any) {
			n := raw.(map[string]any)
			states[n["nodeId"].(string)] = n
		}
		if n := states["cE"]; n == nil || n["state"] != "outside_sources" || n["children"] != nil {
			t.Fatal("uncovered reference must be outside sources", n)
		}
		lost := map[string]any{}
		for _, raw := range r.body["lostSources"].([]any) {
			e := raw.(map[string]any)
			lost[e["nodeId"].(string)] = e["reason"]
		}
		if lost["cE"] != "outside_sources" {
			t.Fatal("lostSources", lost)
		}
		archived := request("POST", "/spaces/nvsp3/archive", "nvad", nil, map[string]string{"Idempotency-Key": "nav-archive-space-1"})
		want(archived, 200, "")
		r = request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		states = map[string]map[string]any{}
		for _, raw := range r.body["nodes"].([]any) {
			n := raw.(map[string]any)
			states[n["nodeId"].(string)] = n
		}
		if n := states["cD"]; n == nil || n["state"] != "archived_space" {
			t.Fatal("archived Space reference", n)
		}
		if len(r.body["archivedSpaces"].([]any)) != 1 || r.body["archivedSpaces"].([]any)[0] != "nvsp3" {
			t.Fatal("archivedSpaces", r.body["archivedSpaces"])
		}
		exec("DELETE FROM collections WHERE id='nvcC'")
		r = request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		states = map[string]map[string]any{}
		for _, raw := range r.body["nodes"].([]any) {
			n := raw.(map[string]any)
			states[n["nodeId"].(string)] = n
		}
		if n := states["cX"]; n == nil || n["state"] != "missing_collection" {
			t.Fatal("vanished collection", n)
		}
		// Convert-to-manual is a plain replacement: the reference cB becomes a
		// manual subtree pinning the same documents; dynamic editing never
		// happens in place.
		current = request("GET", path+"/navigation", "nvown", nil, nil)
		want(current, 200, "")
		manual := request("PUT", path+"/navigation", "nvown", nav(
			group("gB", "手动", "/b", page("mB1", "指南", "/b/guide", "nd1")),
		), tag(current))
		want(manual, 200, "")
		r = request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		if len(r.body["lostSources"].([]any)) != 0 {
			t.Fatal("manual subtree has no source state", r.body["lostSources"])
		}
	})

	t.Run("navigation_is_draft_only_and_survives_project_archive_reads", func(t *testing.T) {
		current := request("GET", path+"/navigation", "nvown", nil, nil)
		want(current, 200, "")
		beforeDocs := count("SELECT count(*) FROM documents WHERE project_id='nvp'")
		beforeMembership := count("SELECT count(*) FROM collection_documents")
		beforeVariants := count("SELECT count(*) FROM document_variants WHERE document_id='nd1'")
		exec("UPDATE sites SET current_publication_id='publication-fixed' WHERE id=$1", id)
		r := request("PUT", path+"/navigation", "nvown", nav(group("g1", "文档", "/docs", page("p1", "指南", "/docs/guide", "nd4"))), tag(current))
		want(r, 200, "")
		site := request("GET", path, "nvown", nil, nil)
		if site.body["currentPublicationId"] != "publication-fixed" {
			t.Fatal("navigation replacement changed the current Publication")
		}
		if count("SELECT count(*) FROM documents WHERE project_id='nvp'") != beforeDocs ||
			count("SELECT count(*) FROM collection_documents") != beforeMembership ||
			count("SELECT count(*) FROM document_variants WHERE document_id='nd1'") != beforeVariants {
			t.Fatal("navigation replacement mutated Space structure or content")
		}
		exec("UPDATE projects SET lifecycle='archived' WHERE id='nvp'")
		want(request("PUT", path+"/navigation", "nvown", nav(), tag(r)), 409, "ARCHIVED")
		want(request("GET", path+"/navigation", "nvown", nil, nil), 200, "")
		want(request("GET", path+"/navigation/resolution", "nvown", nil, nil), 200, "")
	})
}
