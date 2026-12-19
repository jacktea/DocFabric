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
	body := `{"schema":"kdoc","version":1,"type":"document","content":[]}`
	exec(`INSERT INTO organizations(id,name) VALUES('nvo','Navigation');
 INSERT INTO users(id,display_name) VALUES('nvad','Admin'),('nvown','Owner'),('nvviewer','Viewer'),('nveditor','Editor');
 INSERT INTO organization_memberships VALUES('nvo','nvad','administrator'),('nvo','nvown','viewer'),('nvo','nvviewer','viewer'),('nvo','nveditor','editor');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('nvp','nvo','Navigation','en','nv0'),('nvp2','nvo','Other','en','nv0');
 INSERT INTO project_memberships VALUES('nvp','nvad','administrator'),('nvp','nvown','viewer'),('nvp','nvviewer','viewer'),('nvp','nveditor','editor'),('nvp2','nvad','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('nvsp1','nvp','One'),('nvsp2','nvp','Two'),('nvsp3','nvp','Three'),('nvx','nvp2','Foreign');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
   ('nd1','nvp','nvsp1','m1'),('nd2','nvp','nvsp1','m2'),('nd3','nvp','nvsp1','m3'),('nd4','nvp','nvsp1','m4'),
   ('nd5','nvp','nvsp1','m5'),('nd6','nvp','nvsp1','m6'),('nd7','nvp','nvsp1','m7'),('nd8','nvp','nvsp3','m8'),
   ('nd9','nvp2','nvx','m9');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,document_id,metadata_version) VALUES
   ('nvcA','nvsp1','folder',NULL,1,'A','a',NULL,'nvnA'),
   ('nvcB','nvsp1','folder',NULL,2,'B','b',NULL,'nvnB'),
   ('nvcC','nvsp2','folder',NULL,1,'C','c',NULL,'nvnC'),
   ('nvcC_sub','nvsp2','folder','nvcC',1,'C Sub','c-sub',NULL,'nvnCs'),
   ('nvcD','nvsp3','folder',NULL,1,'D','d',NULL,'nvnD'),
   ('nvcE','nvsp2','folder',NULL,2,'E','e',NULL,'nvnE'),
   ('nd1','nvsp1','document','nvcA',1,NULL,NULL,'nd1','nvd1'),
   ('nd7','nvsp1','document','nvcA',2,NULL,NULL,'nd7','nvd7'),
   ('nd3','nvsp1','document','nvcB',1,NULL,NULL,'nd3','nvd3'),
   ('nd5','nvsp1','document','nvcB',2,NULL,NULL,'nd5','nvd5'),
   ('nd2','nvsp1','document',NULL,3,NULL,NULL,'nd2','nvd2'),
   ('nd4','nvsp1','document',NULL,4,NULL,NULL,'nd4','nvd4'),
   ('nd6','nvsp1','document',NULL,5,NULL,NULL,'nd6','nvd6'),
   ('nd8','nvsp3','document',NULL,1,NULL,NULL,'nd8','nvd8'),
   ('nd9','nvx','document',NULL,1,NULL,NULL,'nd9','nvd9');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES
   ('nd1','en','draft',NULL),('nd2','en','draft',NULL),('nd2','zh-CN','draft',NULL),
   ('nd3','en','draft',NULL),('nd3','zh-CN','draft',NULL),('nd4','zh-CN','draft',NULL),
   ('nd5','en','draft',NULL),('nd5','zh-CN','draft',NULL),('nd6','en','draft',NULL),
   ('nd7','en','draft',NULL),('nd8','en','draft',NULL),('nd9','en','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
   ('nd1','en','wc1','Guide','Public','` + body + `'),('nd2','en','wc2','Draft','Public','` + body + `');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
   ('nd1','en',1,'wc1','Guide','Public','` + body + `'),
   ('nd3','en',1,'w3','Other version','Public','` + body + `'),
   ('nd3','zh-CN',1,'w3z','其他版本','Public','` + body + `'),
   ('nd4','zh-CN',1,'w4','指南','Public','` + body + `'),
   ('nd5','en',1,'w5','Old','Public','` + body + `'),
   ('nd5','zh-CN',1,'w5z','旧内容','Public','` + body + `'),
   ('nd6','en',1,'w6','Six','Public','` + body + `'),
   ('nd8','en',1,'w8','Archived space','Public','` + body + `');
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
	// The runtime node cap is configurable since the navigation limits batch;
	// pin it to 200 here so the 201-node capacity rejection case below keeps
	// exercising the 422 admission path against the smaller knob.
	server := httptest.NewServer(NewRouter(pool, core.New(pool).WithTransfer(core.TransferConfig{SiteNavigationMaxNodes: 200})))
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
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &decoded); e != nil {
				t.Fatal(e, string(raw))
			}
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
		case strings.HasSuffix(route, "/sources"):
			operation = "getSiteSources"
			if method == "PUT" {
				operation = "replaceSiteSources"
			}
		case strings.HasSuffix(route, "/sites") && method == "POST":
			operation = "createSite"
		case strings.HasSuffix(route, "/draft") && method == "PUT":
			operation = "saveSiteDraft"
		case strings.HasSuffix(route, "/tree") && method == "GET":
			operation = "getSpaceTree"
		case strings.Contains(route, "/nodes/") && method == "DELETE":
			operation = "deleteSpaceFolder"
		}
		if operation != "" && response.StatusCode < 500 {
			h := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if response.StatusCode == 204 {
				h = map[string]string{"cache-control": response.Header.Get("Cache-Control")}
			}
			if v := response.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			if v := response.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			var bodyVal any = decoded
			if response.StatusCode == 204 {
				bodyVal = nil
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": h, "body": bodyVal}})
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
			"children": children, "documentId": nil, "spaceId": nil, "rootNodeId": nil}
	}
	page := func(nodeId, label, route, document string) map[string]any {
		return map[string]any{"kind": "page", "nodeId": nodeId, "label": label, "route": route,
			"children": nil, "documentId": document, "spaceId": nil, "rootNodeId": nil}
	}
	nestedPage := func(nodeId, label, route, document string, children ...map[string]any) map[string]any {
		return map[string]any{"kind": "page", "nodeId": nodeId, "label": label, "route": route,
			"children": children, "documentId": document, "spaceId": nil, "rootNodeId": nil}
	}
	subtreeNode := func(nodeId, label, route, sp, root string) map[string]any {
		return map[string]any{"kind": "subtree", "nodeId": nodeId, "label": label, "route": route,
			"children": nil, "documentId": nil, "spaceId": sp, "rootNodeId": root}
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
	saved := request("PUT", path+"/draft", "nvad", draft, tag(created))
	want(saved, 200, "")
	// Sources: the palette covers nvcA (via nvsp1) and nvcC (plus its child nvcC_sub),
	// so nvcB (no, wait: nvsp1 is whole space, so nvcB is in nvsp1! Keep nvcE outside).
	currentSources := request("GET", path+"/sources", "nvown", nil, nil)
	want(currentSources, 200, "")
	sources := request("PUT", path+"/sources", "nvown", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "All", "spaceId": "nvsp1", "rootNodeId": nil},
		{"kind": "subtree", "label": "Selected", "spaceId": "nvsp2", "rootNodeId": "nvcC"},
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
				subtreeNode("c1", "集合", "/docs/col", "nvsp1", "nvcA"),
			),
			subtreeNode("c2", "外部", "/col-c", "nvsp1", "nvcB"),
			page("p3", "六", "/six", "nd6"),
		), tag(empty))
		want(replaced, 200, "")
		if len(replaced.body["nodes"].([]any)) != 3 || replaced.body["projectId"] != "nvp" {
			t.Fatal(replaced.body)
		}
		want(request("PUT", path+"/navigation", "nvown", nav(group("g1", "Docs", "/docs")), tag(empty)), 412, "RESOURCE_CONFLICT")
		bad := map[string]string{
			"duplicate-route":      `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/same","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null},{"kind":"page","nodeId":"b","label":"B","route":"/same","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null}]}`,
			"duplicate-node-id":    `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/one","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null},{"kind":"page","nodeId":"a","label":"B","route":"/two","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null}]}`,
			"home-route":           `{"nodes":[{"kind":"page","nodeId":"a","label":"Home","route":"/","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null}]}`,
			"bad-route-shape":      `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"docs","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null}]}`,
			"foreign-document":     `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/x","children":null,"documentId":"nd9","spaceId":null,"rootNodeId":null}]}`,
			"missing-document":     `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/x","children":null,"documentId":"nope","spaceId":null,"rootNodeId":null}]}`,
			"foreign-subtree":      `{"nodes":[{"kind":"subtree","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":"nvsp1","rootNodeId":"nvcC"}]}`,
			"cross-space-subtree":  `{"nodes":[{"kind":"subtree","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":"nvsp2","rootNodeId":"nvcA"}]}`,
			"missing-subtree":      `{"nodes":[{"kind":"subtree","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":"nvsp1","rootNodeId":"nope"}]}`,
			"legacy-collection-id": `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/x","children":null,"documentId":"nd4","spaceId":null,"collectionId":null}]}`,
			"group-with-document":  `{"nodes":[{"kind":"group","nodeId":"a","label":"A","route":"/x","children":[],"documentId":"nd4","spaceId":null,"rootNodeId":null}]}`,
			"page-child-foreign":   `{"nodes":[{"kind":"page","nodeId":"a","label":"A","route":"/x","children":[{"kind":"page","nodeId":"b","label":"B","route":"/x/b","children":null,"documentId":"nd9","spaceId":null,"rootNodeId":null}],"documentId":"nd4","spaceId":null,"rootNodeId":null}]}`,
			"unknown-kind":         `{"nodes":[{"kind":"folder","nodeId":"a","label":"A","route":"/x","children":null,"documentId":null,"spaceId":null,"rootNodeId":null}]}`,
			"too-deep":             `{"nodes":[{"kind":"group","nodeId":"a","label":"A","route":"/1","children":[{"kind":"group","nodeId":"b","label":"B","route":"/1/2","children":[{"kind":"group","nodeId":"c","label":"C","route":"/1/2/3","children":[{"kind":"group","nodeId":"d","label":"D","route":"/1/2/3/4","children":[{"kind":"page","nodeId":"e","label":"E","route":"/1/2/3/4/5","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}],"documentId":null,"spaceId":null,"rootNodeId":null}]}`,
		}
		entries := make([]string, 0, 201)
		entries = append(entries, fmt.Sprintf(`{"kind":"page","nodeId":"cap0","label":"C","route":"/cap0","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null}`))
		for i := 1; i < 201; i++ {
			entries = append(entries, fmt.Sprintf(`{"kind":"page","nodeId":"cap%d","label":"C","route":"/cap%d","children":null,"documentId":"nd4","spaceId":null,"rootNodeId":null}`, i, i))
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
		// P3-T043 regression: a manual leaf at the maximum depth carrying an
		// explicit empty children array must pass the same bound the SQL
		// trigger enforces (the walk used to fail through its empty
		// depth+1 recursion).
		deep4 := request("PUT", path+"/navigation", "nvown", nav(
			group("g4", "文档", "/docs4",
				nestedPage("p4", "指南", "/docs4/guide", "nd4",
					nestedPage("p5", "子指南", "/docs4/sub", "nd2",
						page("p6", "孙页", "/docs4/leaf", "nd6"))),
			),
		), tag(replaced))
		want(deep4, 200, "")
		if count("SELECT count(*) FROM core_change_audit WHERE project_id='nvp'") != before+2 {
			t.Fatal("the depth-4 replacement must be accepted and audited")
		}
		// Restore the replaced tree so the downstream resolution subtests
		// observe the same navigation as before this regression case.
		restore := request("PUT", path+"/navigation", "nvown", nav(
			group("g1", "文档", "/docs",
				nestedPage("p1", "指南", "/docs/guide", "nd4",
					page("p2", "草稿", "/docs/draft", "nd2")),
				subtreeNode("c1", "集合", "/docs/col", "nvsp1", "nvcA"),
			),
			subtreeNode("c2", "外部", "/col-c", "nvsp1", "nvcB"),
			page("p3", "六", "/six", "nd6"),
		), tag(deep4))
		want(restore, 200, "")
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
		if _, hasPV := r.body["productVersionId"]; hasPV {
			t.Fatal("unexpected productVersionId on navigation resolution", r.body)
		}
		c2 := nodes["c2"]
		if c2 == nil || c2["generatedCount"] != float64(2) || c2["publishableCount"] != float64(1) {
			t.Fatal("publishable/archived children", c2)
		}
		reasons := map[string]any{}
		publishable := map[string]any{}
		for _, raw := range c2["children"].([]any) {
			k := raw.(map[string]any)
			reasons[k["documentId"].(string)] = k["unusableReason"]
			publishable[k["documentId"].(string)] = k["publishable"]
		}
		if publishable["nd3"] != true || reasons["nd3"] != nil || reasons["nd5"] != "archived_variant" {
			t.Fatal("unusable reasons", publishable, reasons)
		}
		if len(r.body["lostSources"].([]any)) != 0 || len(r.body["conflicts"].([]any)) != 0 {
			t.Fatal("clean tree must report neither", r.body["lostSources"], r.body["conflicts"])
		}
		palette := map[string]map[string]any{}
		for _, raw := range r.body["available"].([]any) {
			e := raw.(map[string]any)
			palette[fmt.Sprint(e["spaceId"], "/", e["rootNodeId"])] = e
		}
		if e := palette["nvsp1/<nil>"]; e == nil || len(e["documents"].([]any)) != 7 {
			t.Fatal("space palette", e)
		}
		// The explicit path keeps priority when a historical alias collides.
		current := request("GET", path+"/navigation", "nvown", nil, nil)
		want(current, 200, "")
		clash := request("PUT", path+"/navigation", "nvown", nav(
			group("g1", "文档", "/docs",
				subtreeNode("c1", "集合", "/docs/col", "nvsp1", "nvcA"),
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
			subtreeNode("cSub", "子目录", "/sub-c", "nvsp2", "nvcC_sub"),
			subtreeNode("cE", "未覆盖", "/e", "nvsp2", "nvcE"),
			subtreeNode("cD", "归档空间", "/d", "nvsp3", "nvcD"),
			subtreeNode("cX", "缺失子树", "/x", "nvsp2", "nvcC"),
		), tag(current))
		want(replaced, 200, "")
		r := request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		states := map[string]map[string]any{}
		for _, raw := range r.body["nodes"].([]any) {
			n := raw.(map[string]any)
			states[n["nodeId"].(string)] = n
		}
		if n := states["cSub"]; n == nil || n["state"] != "ok" {
			t.Fatal("descendant of subtree source must be covered", n)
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
		exec("DELETE FROM space_nodes WHERE id IN ('nvcC_sub','nvcC')")
		r = request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(r, 200, "")
		states = map[string]map[string]any{}
		for _, raw := range r.body["nodes"].([]any) {
			n := raw.(map[string]any)
			states[n["nodeId"].(string)] = n
		}
		if n := states["cX"]; n == nil || n["state"] != "missing_node" {
			t.Fatal("vanished space node", n)
		}
		// Convert-to-manual is a plain replacement: the reference becomes a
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

	t.Run("subtree_hierarchy_empty_pruning_depth_cap_and_folder_delete_in_use", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name) VALUES('nvsub','nvp','Tree');
 INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES
   ('nvd_1','nvp','nvsub','first','m1'),('nvd_2','nvp','nvsub','second','m2'),
   ('nvd_3','nvp','nvsub','third','m3'),('nvd_4','nvp','nvsub','fourth','m4'),
   ('nvd_5','nvp','nvsub','fifth','m5');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,document_id,metadata_version) VALUES
   ('nvf_root','nvsub','folder',NULL,1,'Tree Root','tree-root',NULL,'nvm0'),
   ('nvf_ref_empty','nvsub','folder',NULL,2,'Nested Ref Empty','nested-ref-empty',NULL,'nvm1'),
   ('nvf_empty','nvsub','folder','nvf_root',1,'Empty Sub','empty-sub',NULL,'nvm2'),
   ('nvf_sec','nvsub','folder','nvf_root',2,'Section','sec',NULL,'nvm3'),
   ('nvd_1','nvsub','document','nvf_sec',1,NULL,NULL,'nvd_1','nvd1'),
   ('nvd_2','nvsub','document','nvd_1',1,NULL,NULL,'nvd_2','nvd2'),
   ('nvd_3','nvsub','document','nvd_2',1,NULL,NULL,'nvd_3','nvd3'),
   ('nvd_4','nvsub','document','nvd_3',1,NULL,NULL,'nvd_4','nvd4'),
   ('nvd_5','nvsub','document','nvd_4',1,NULL,NULL,'nvd_5','nvd5');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES
   ('nvd_1','en','draft',NULL),('nvd_2','en','draft',NULL),('nvd_3','en','draft',NULL),
   ('nvd_4','en','draft',NULL),('nvd_5','en','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
   ('nvd_1','en','nwc1','First','Public','` + body + `'),
   ('nvd_2','en','nwc2','Second','Public','` + body + `'),
   ('nvd_3','en','nwc3','Third','Public','` + body + `'),
   ('nvd_4','en','nwc4','Fourth','Public','` + body + `'),
   ('nvd_5','en','nwc5','Fifth','Public','` + body + `');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
   ('nvd_1','en',1,'nw1','First','Public','` + body + `'),
   ('nvd_2','en',1,'nw2','Second','Public','` + body + `'),
   ('nvd_3','en',1,'nw3','Third','Public','` + body + `'),
   ('nvd_4','en',1,'nw4','Fourth','Public','` + body + `'),
   ('nvd_5','en',1,'nw5','Fifth','Public','` + body + `');
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('nvd_1','nvd_2','nvd_3','nvd_4','nvd_5');`)
		curSrc := request("GET", path+"/sources", "nvown", nil, nil)
		want(curSrc, 200, "")
		updSrc := request("PUT", path+"/sources", "nvown", map[string]any{"sources": []map[string]any{
			{"kind": "space", "label": "All", "spaceId": "nvsp1", "rootNodeId": nil},
			{"kind": "space", "label": "Tree", "spaceId": "nvsub", "rootNodeId": nil},
		}}, tag(curSrc))
		want(updSrc, 200, "")
		curNav := request("GET", path+"/navigation", "nvown", nil, nil)
		want(curNav, 200, "")
		updNav := request("PUT", path+"/navigation", "nvown", nav(
			subtreeNode("sub_tree", "Tree", "/tree", "nvsub", "nvf_root"),
			group("wrap_g", "Wrap", "/wrap",
				nestedPage("wrap_p", "Wrap Page", "/wrap/p", "nvd_1",
					subtreeNode("sub_nested_empty", "Ref Empty", "/wrap/empty", "nvsub", "nvf_ref_empty"),
				),
			),
		), tag(curNav))
		want(updNav, 200, "")
		res := request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(res, 200, "")
		if len(res.body["conflicts"].([]any)) != 0 || len(res.body["lostSources"].([]any)) != 0 {
			t.Fatalf("expected clean subtree resolution, got conflicts=%v lost=%v", res.body["conflicts"], res.body["lostSources"])
		}
		var maxDepth int
		var walkDepth func(list []any, d int)
		walkDepth = func(list []any, d int) {
			for _, raw := range list {
				if d > maxDepth {
					maxDepth = d
				}
				m := raw.(map[string]any)
				if kids, ok := m["children"].([]any); ok {
					walkDepth(kids, d+1)
				}
			}
		}
		walkDepth(res.body["nodes"].([]any), 1)
		if maxDepth > 4 {
			t.Fatalf("resolved preview depth %d exceeds 4: %s", maxDepth, res.raw)
		}
		topSub := res.body["nodes"].([]any)[0].(map[string]any)
		if topSub["generatedCount"] != float64(5) || topSub["publishableCount"] != float64(5) {
			t.Fatalf("unexpected topSub counts: %v", topSub)
		}
		subKids := topSub["children"].([]any)
		// Empty folder nvf_empty is pruned; only Section (nvf_sec) remains.
		if len(subKids) != 1 || subKids[0].(map[string]any)["kind"] != "group" || subKids[0].(map[string]any)["label"] != "Section" {
			t.Fatalf("expected empty folder pruned and Section group generated, got %v", subKids)
		}
		secKids := subKids[0].(map[string]any)["children"].([]any)
		if len(secKids) != 1 || secKids[0].(map[string]any)["documentId"] != "nvd_1" || secKids[0].(map[string]any)["route"] != "/tree/first" {
			t.Fatalf("expected nvd_1 with readable slug under Section, got %v", secKids)
		}
		flatAt4 := secKids[0].(map[string]any)["children"].([]any)
		if len(flatAt4) != 4 {
			t.Fatalf("expected nvd_2..nvd_5 flattened at depth 4, got %v", flatAt4)
		}

		// Nested site_navigation subtree reference blocks empty folder deletion with 409 NODE_IN_USE.
		tree := request("GET", "/spaces/nvsub/tree", "nvad", nil, nil)
		want(tree, 200, "")
		var emptyETag string
		for _, rawNode := range tree.body["nodes"].([]any) {
			n := rawNode.(map[string]any)
			if n["nodeId"] == "nvf_ref_empty" {
				emptyETag = n["etag"].(string)
			}
		}
		if emptyETag == "" {
			t.Fatal("missing nvf_ref_empty etag")
		}
		want(request("DELETE", "/spaces/nvsub/nodes/nvf_ref_empty", "nvad", nil, map[string]string{"If-Match": emptyETag}), 409, "NODE_IN_USE")
		// Remove reference from navigation, then delete returns 204.
		clearedNav := request("PUT", path+"/navigation", "nvown", nav(subtreeNode("sub_tree", "Tree", "/tree", "nvsub", "nvf_root")), tag(updNav))
		want(clearedNav, 200, "")
		want(request("DELETE", "/spaces/nvsub/nodes/nvf_ref_empty", "nvad", nil, map[string]string{"If-Match": emptyETag}), 204, "")
	})

	t.Run("subtree_folder_localized_labels_in_preview", func(t *testing.T) {
		tree := request("GET", "/spaces/nvsub/tree", "nvad", nil, nil)
		want(tree, 200, "")
		var secETag string
		for _, rawNode := range tree.body["nodes"].([]any) {
			n := rawNode.(map[string]any)
			if n["nodeId"] == "nvf_sec" {
				secETag = n["etag"].(string)
			}
		}
		if secETag == "" {
			t.Fatal("missing nvf_sec etag")
		}
		updFolder := request("PATCH", "/spaces/nvsub/nodes/nvf_sec", "nvad", map[string]any{
			"labels": map[string]any{"zh-CN": "核心章节"},
		}, map[string]string{"If-Match": secETag})
		want(updFolder, 200, "")

		// Verify preview carries localized labels on generated folder group.
		res := request("GET", path+"/navigation/resolution", "nvown", nil, nil)
		want(res, 200, "")
		topSub := res.body["nodes"].([]any)[0].(map[string]any)
		secGroup := topSub["children"].([]any)[0].(map[string]any)
		secLabels, _ := secGroup["labels"].(map[string]any)
		if secGroup["label"] != "Section" || secLabels == nil || secLabels["zh-CN"] != "核心章节" {
			t.Fatalf("expected generated Section group with zh-CN label 核心章节, got %+v", secGroup)
		}
	})

	t.Run("navigation_is_draft_only_and_survives_project_archive_reads", func(t *testing.T) {
		current := request("GET", path+"/navigation", "nvown", nil, nil)
		want(current, 200, "")
		beforeDocs := count("SELECT count(*) FROM documents WHERE project_id='nvp'")
		beforeNodes := count("SELECT count(*) FROM space_nodes")
		beforeVariants := count("SELECT count(*) FROM document_variants WHERE document_id='nd1'")
		exec("UPDATE sites SET current_publication_id='publication-fixed' WHERE id=$1", id)
		r := request("PUT", path+"/navigation", "nvown", nav(group("g1", "文档", "/docs", page("p1", "指南", "/docs/guide", "nd4"))), tag(current))
		want(r, 200, "")
		site := request("GET", path, "nvown", nil, nil)
		if site.body["currentPublicationId"] != "publication-fixed" {
			t.Fatal("navigation replacement changed the current Publication")
		}
		if count("SELECT count(*) FROM documents WHERE project_id='nvp'") != beforeDocs ||
			count("SELECT count(*) FROM space_nodes") != beforeNodes ||
			count("SELECT count(*) FROM document_variants WHERE document_id='nd1'") != beforeVariants {
			t.Fatal("navigation replacement mutated Space structure or content")
		}
		exec("UPDATE projects SET lifecycle='archived' WHERE id='nvp'")
		want(request("PUT", path+"/navigation", "nvown", nav(), tag(r)), 409, "ARCHIVED")
		want(request("GET", path+"/navigation", "nvown", nil, nil), 200, "")
		want(request("GET", path+"/navigation/resolution", "nvown", nil, nil), 200, "")
	})
}
