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

// P3-T002: draft content sources, identity dedup, archived-Space exclusion
// and the hide/fallback Locale funnel against real PostgreSQL and HTTP.
func TestSiteSourcesIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('sro','Sources');
 INSERT INTO users(id,display_name) VALUES('srad','Admin'),('srown','Owner'),('srviewer','Viewer'),('sreditor','Editor');
 INSERT INTO organization_memberships VALUES('sro','srad','administrator'),('sro','srown','viewer'),('sro','srviewer','viewer'),('sro','sreditor','editor');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('srp','sro','Sources','en','sr0'),('srp2','sro','Other','en','sr0');
 INSERT INTO project_memberships VALUES('srp','srad','administrator'),('srp','srown','viewer'),('srp','srviewer','viewer'),('srp','sreditor','editor'),('srp2','srad','administrator');
 INSERT INTO project_versions(id,project_id,key,name,status,metadata_version) VALUES('srv','srp','v1','One','active','sr1'),('srv2','srp','v2','Two','active','sr2');
 UPDATE projects SET default_product_version_id='srv' WHERE id='srp';
 INSERT INTO spaces(id,project_id,name) VALUES('srsp1','srp','One'),('srsp2','srp','Two'),('srsp3','srp','Three'),('srx','srp2','Foreign');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
   ('d1','srp','srsp1','m1'),('d2','srp','srsp1','m2'),('d3','srp','srsp1','m3'),('d4','srp','srsp1','m4'),
   ('d5','srp','srsp1','m5'),('d6','srp','srsp1','m6'),('d7','srp','srsp1','m7'),('d8','srp','srsp3','m8');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,document_id,metadata_version) VALUES
   ('srcA','srsp1','folder',NULL,1,'A','a',NULL,'sna'),
   ('srcB','srsp1','folder',NULL,2,'B','b',NULL,'snb'),
   ('srcC','srsp2','folder',NULL,1,'C','c',NULL,'snc'),
   ('srcA_sub','srsp1','folder','srcA',1,'A Sub','a-sub',NULL,'snas'),
   ('srcEmpty','srsp1','folder',NULL,3,'Empty','empty',NULL,'sne'),
   ('d1','srsp1','document','srcA',2,NULL,NULL,'d1','snd1'),
   ('d7','srsp1','document','srcA_sub',1,NULL,NULL,'d7','snd7'),
   ('d2','srsp1','document',NULL,4,NULL,NULL,'d2','snd2'),
   ('d3','srsp1','document',NULL,5,NULL,NULL,'d3','snd3'),
   ('d4','srsp1','document',NULL,6,NULL,NULL,'d4','snd4'),
   ('d5','srsp1','document',NULL,7,NULL,NULL,'d5','snd5'),
   ('d6','srsp1','document',NULL,8,NULL,NULL,'d6','snd6'),
   ('d8','srsp3','document',NULL,1,NULL,NULL,'d8','snd8');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES
   ('d1','en','draft',NULL),('d2','en','draft',NULL),('d3','en','draft',NULL),('d4','zh-CN','draft',NULL),
   ('d5','en','draft',NULL),('d6','en','draft',NULL),('d7','en','draft',NULL),('d8','en','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
   ('d1','en','wc1','Guide','Public','["srv"]','` + body + `'),('d2','en','wc2','Draft','Public','["srv"]','` + body + `');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
   ('d1','en',1,'wc1','Guide','Public','["srv"]','` + body + `'),
   ('d3','en',1,'w3','Other version','Public','["srv2"]','` + body + `'),
   ('d4','zh-CN',1,'w4','指南','Public','["srv"]','` + body + `'),
   ('d5','en',1,'w5','Old','Public','["srv"]','` + body + `'),
   ('d6','en',1,'w6','Six','Public','["srv"]','` + body + `'),
   ('d8','en',1,'w8','Archived space','Public','["srv"]','` + body + `');
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('d1','d3','d4','d6','d8');
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='d5';
 UPDATE document_variants SET editorial_state='archived' WHERE document_id='d5';`)
	tokens := map[string]string{}
	for _, user := range []string{"srad", "srown", "srviewer", "sreditor"} {
		token := "sources-" + user + strings.Repeat("x", 40)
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
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &decoded); e != nil {
				t.Fatal(e, string(raw))
			}
		}
		operation := ""
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/sources/resolution"):
			operation = "resolveSiteSources"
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
	created := request("POST", "/projects/srp/sites", "srad", map[string]any{"name": "Guide", "template": "help-center", "ownerUserId": "srown"}, map[string]string{"Idempotency-Key": "sources-site-0001"})
	want(created, 201, "")
	id := created.body["siteId"].(string)
	path := "/sites/" + id
	draft := created.body["draft"].(map[string]any)
	draft["enabledLocales"] = []string{"en", "zh-CN"}
	draft["missingLocalePolicy"] = "fallback"
	draft["fallbackLocale"] = "en"
	draft["productVersionId"] = "srv"
	saved := request("PUT", path+"/draft", "srad", draft, tag(created))
	want(saved, 200, "")
	sourceList := func(entries ...map[string]any) map[string]any {
		return map[string]any{"sources": entries}
	}
	space := func(label, space string) map[string]any {
		return map[string]any{"kind": "space", "label": label, "spaceId": space, "rootNodeId": nil}
	}
	subtree := func(label, sp, root string) map[string]any {
		return map[string]any{"kind": "subtree", "label": label, "spaceId": sp, "rootNodeId": root}
	}
	t.Run("admission_and_conditional_replacement", func(t *testing.T) {
		want(request("GET", path+"/sources", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", path+"/sources", "srviewer", nil, nil), 403, "FORBIDDEN")
		want(request("GET", path+"/sources", "sreditor", nil, nil), 403, "FORBIDDEN")
		empty := request("GET", path+"/sources", "srown", nil, nil)
		want(empty, 200, "")
		if len(empty.body["sources"].([]any)) != 0 {
			t.Fatal("new Site must start with no sources")
		}
		want(request("PUT", path+"/sources", "srviewer", sourceList(), tag(empty)), 403, "FORBIDDEN")
		want(request("PUT", path+"/sources", "srown", sourceList(space("All", "srsp1")), nil), 428, "PRECONDITION_REQUIRED")
		want(request("PUT", path+"/sources", "srown", sourceList(space("All", "srsp1")), map[string]string{"If-Match": "*"}), 400, "MALFORMED_REQUEST")
		want(request("GET", "/sites/missing/sources", "srad", nil, nil), 404, "NOT_FOUND")
		before := count("SELECT count(*) FROM core_change_audit WHERE project_id='srp'")
		replaced := request("PUT", path+"/sources", "srown", sourceList(space("All", "srsp1"), subtree("Selected", "srsp1", "srcA")), tag(empty))
		want(replaced, 200, "")
		if len(replaced.body["sources"].([]any)) != 2 || replaced.body["projectId"] != "srp" {
			t.Fatal(replaced.body)
		}
		want(request("PUT", path+"/sources", "srown", sourceList(), tag(empty)), 412, "RESOURCE_CONFLICT")
		for name, bad := range map[string]map[string]any{
			"duplicate-scope":      sourceList(space("A", "srsp1"), space("B", "srsp1")),
			"foreign-space":        sourceList(space("Other", "srx")),
			"missing-space":        sourceList(space("Ghost", "nope")),
			"foreign-node":         sourceList(subtree("Wrong", "srsp1", "srcC")),
			"space-with-root-node": sourceList(map[string]any{"kind": "space", "label": "Bad", "spaceId": "srsp1", "rootNodeId": "srcA"}),
			"subtree-null-root":    sourceList(map[string]any{"kind": "subtree", "label": "Bad", "spaceId": "srsp1", "rootNodeId": nil}),
			"legacy-collection-id": sourceList(map[string]any{"kind": "space", "label": "Legacy", "spaceId": "srsp1", "collectionId": nil}),
			"capacity":             sourceList(many(21)...),
			"wrong-key":            map[string]any{"other": []any{}},
		} {
			if r := request("PUT", path+"/sources", "srown", bad, tag(replaced)); r.status != 422 || r.body["code"] != "VALIDATION_FAILED" {
				t.Fatalf("%s: want 422 got %d %s", name, r.status, r.raw)
			}
		}
		if count("SELECT count(*) FROM core_change_audit WHERE project_id='srp'") != before+1 {
			t.Fatal("rejected source replacements emitted audit rows")
		}
		if count("SELECT count(*) FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id WHERE e.project_id='srp' AND e.payload->>'operation'='site-sources-replace' AND e.payload->'target'->>'kind'='site_sources'") != 1 {
			t.Fatal("source replacement event not paired")
		}
		if count("SELECT count(*) FROM outbox_events WHERE project_id='srp' AND payload::text LIKE '%Guide%'") != 0 {
			t.Fatal("event leaked site or source text")
		}
	})
	t.Run("resolution_dedup_archived_space_and_locale_funnel", func(t *testing.T) {
		want(request("GET", path+"/sources/resolution", "srviewer", nil, nil), 403, "FORBIDDEN")
		r := request("GET", path+"/sources/resolution", "srown", nil, nil)
		want(r, 200, "")
		if r.body["rawReferences"] != float64(9) || r.body["dedupedCandidates"] != float64(7) {
			t.Fatal("identity dedup failed", r.body["rawReferences"], r.body["dedupedCandidates"])
		}
		locales := map[string]map[string]any{}
		for _, entry := range r.body["locales"].([]any) {
			l := entry.(map[string]any)
			locales[l["target"].(string)] = l
		}
		en := locales["en"]
		if en["usable"] != float64(2) || en["fallback"] != float64(0) ||
			en["hiddenMissingLocale"] != float64(1) || en["hiddenNoApprovedRevision"] != float64(2) ||
			en["excludedVersionMismatch"] != float64(1) || en["excludedArchivedVariant"] != float64(1) {
			t.Fatal("en funnel", en)
		}
		zh := locales["zh-CN"]
		if zh["usable"] != float64(3) || zh["fallback"] != float64(2) || zh["hiddenMissingLocale"] != float64(4) {
			t.Fatal("zh funnel must warn and count explicit fallbacks", zh)
		}
		current := request("GET", path+"/sources", "srown", nil, nil)
		archivedIncluded := request("PUT", path+"/sources", "srown", sourceList(space("All", "srsp1"), subtree("Selected", "srsp1", "srcA"), space("Extra", "srsp3")), tag(current))
		want(archivedIncluded, 200, "")
		r = request("GET", path+"/sources/resolution", "srown", nil, nil)
		want(r, 200, "")
		if r.body["rawReferences"] != float64(10) || r.body["dedupedCandidates"] != float64(8) {
			t.Fatal("pre-archive counts", r.body["rawReferences"], r.body["dedupedCandidates"])
		}
		archived := request("POST", "/spaces/srsp3/archive", "srad", nil, map[string]string{"Idempotency-Key": "sources-archive-1"})
		want(archived, 200, "")
		r = request("GET", path+"/sources/resolution", "srown", nil, nil)
		want(r, 200, "")
		sources := map[string]map[string]any{}
		for _, entry := range r.body["sources"].([]any) {
			e := entry.(map[string]any)
			sources[e["spaceId"].(string)+"/"+fmt.Sprint(e["rootNodeId"])] = e
		}
		if extra := sources["srsp3/<nil>"]; extra == nil || extra["candidates"] != float64(0) || extra["archivedSpace"] != true {
			t.Fatal("archived Space must resolve to zero", r.body["sources"])
		}
		if r.body["rawReferences"] != float64(9) || r.body["dedupedCandidates"] != float64(7) {
			t.Fatal("archived Space must leave the resolution union", r.body["rawReferences"], r.body["dedupedCandidates"])
		}
		if len(r.body["archivedSpaces"].([]any)) != 1 || r.body["archivedSpaces"].([]any)[0] != "srsp3" {
			t.Fatal("archivedSpaces", r.body["archivedSpaces"])
		}
	})
	t.Run("subtree_folder_and_doc_roots_plus_folder_delete_protection", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name) VALUES('srsub','srp','SubtreeSpace');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
   ('sd_parent','srp','srsub','sm1'),('sd_child','srp','srsub','sm2'),('sd_grand','srp','srsub','sm3');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,document_id,metadata_version) VALUES
   ('sf_root','srsub','folder',NULL,1,'SubRoot','subroot',NULL,'sfn1'),
   ('sf_empty','srsub','folder',NULL,2,'RefEmpty','ref-empty',NULL,'sfn2'),
   ('sd_parent','srsub','document','sf_root',1,NULL,NULL,'sd_parent','sdn1'),
   ('sd_child','srsub','document','sd_parent',1,NULL,NULL,'sd_child','sdn2'),
   ('sd_grand','srsub','document','sd_child',1,NULL,NULL,'sd_grand','sdn3');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES
   ('sd_parent','en','draft',NULL),('sd_child','en','draft',NULL),('sd_grand','en','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
   ('sd_parent','en','swc1','Parent','Public','["srv"]','` + body + `'),
   ('sd_child','en','swc2','Child','Public','["srv"]','` + body + `'),
   ('sd_grand','en','swc3','Grand','Public','["srv"]','` + body + `');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
   ('sd_parent','en',1,'sw1','Parent','Public','["srv"]','` + body + `'),
   ('sd_child','en',1,'sw2','Child','Public','["srv"]','` + body + `'),
   ('sd_grand','en',1,'sw3','Grand','Public','["srv"]','` + body + `');
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('sd_parent','sd_child','sd_grand');`)
		current := request("GET", path+"/sources", "srown", nil, nil)
		want(current, 200, "")
		// Include empty folder, folder subtree, document-rooted subtree, and whole space to verify recursion & deduplication.
		updated := request("PUT", path+"/sources", "srown", sourceList(
			subtree("EmptyRef", "srsub", "sf_empty"),
			subtree("FolderSub", "srsub", "sf_root"),
			subtree("DocSub", "srsub", "sd_parent"),
			space("WholeSub", "srsub"),
		), tag(current))
		want(updated, 200, "")
		res := request("GET", path+"/sources/resolution", "srown", nil, nil)
		want(res, 200, "")
		if res.body["rawReferences"] != float64(9) || res.body["dedupedCandidates"] != float64(3) {
			t.Fatalf("subtree recursion/dedup mismatch: raw=%v dedup=%v (%s)", res.body["rawReferences"], res.body["dedupedCandidates"], res.raw)
		}
		perEntry := map[string]float64{}
		for _, item := range res.body["sources"].([]any) {
			m := item.(map[string]any)
			perEntry[m["label"].(string)] = m["candidates"].(float64)
		}
		if perEntry["EmptyRef"] != 0 || perEntry["FolderSub"] != 3 || perEntry["DocSub"] != 3 || perEntry["WholeSub"] != 3 {
			t.Fatalf("per-entry candidate counts wrong: %v", perEntry)
		}
		tree := request("GET", "/spaces/srsub/tree", "srad", nil, nil)
		want(tree, 200, "")
		var emptyETag string
		for _, rawNode := range tree.body["nodes"].([]any) {
			n := rawNode.(map[string]any)
			if n["nodeId"] == "sf_empty" {
				emptyETag = n["etag"].(string)
			}
		}
		if emptyETag == "" {
			t.Fatal("missing sf_empty etag in space tree")
		}
		// Deleting folder referenced by site_sources returns 409 NODE_IN_USE.
		want(request("DELETE", "/spaces/srsub/nodes/sf_empty", "srad", nil, map[string]string{"If-Match": emptyETag}), 409, "NODE_IN_USE")
		// Remove reference, then deletion succeeds with 204.
		cleared := request("PUT", path+"/sources", "srown", sourceList(space("All", "srsp1")), tag(updated))
		want(cleared, 200, "")
		want(request("DELETE", "/spaces/srsub/nodes/sf_empty", "srad", nil, map[string]string{"If-Match": emptyETag}), 204, "")
	})
	t.Run("sources_are_draft_only_and_survive_project_archive_reads", func(t *testing.T) {
		current := request("GET", path+"/sources", "srown", nil, nil)
		want(current, 200, "")
		before := count("SELECT count(*) FROM document_working_copies WHERE document_id='d1'")
		exec("UPDATE sites SET current_publication_id='publication-fixed' WHERE id=$1", id)
		r := request("PUT", path+"/sources", "srown", sourceList(space("All", "srsp1")), tag(current))
		want(r, 200, "")
		site := request("GET", path, "srown", nil, nil)
		if site.body["currentPublicationId"] != "publication-fixed" {
			t.Fatal("source replacement changed the current Publication")
		}
		if count("SELECT count(*) FROM document_working_copies WHERE document_id='d1'") != before ||
			count("SELECT count(*) FROM document_variants WHERE document_id='d1' AND editorial_state='approved'") != 1 {
			t.Fatal("source replacement mutated source content")
		}
		exec("UPDATE projects SET lifecycle='archived' WHERE id='srp'")
		want(request("PUT", path+"/sources", "srown", sourceList(), tag(r)), 409, "ARCHIVED")
		want(request("GET", path+"/sources", "srown", nil, nil), 200, "")
		want(request("GET", path+"/sources/resolution", "srown", nil, nil), 200, "")
	})
}

func many(n int) []map[string]any {
	entries := make([]map[string]any, 0, n)
	for i := 0; i < n; i++ {
		entries = append(entries, map[string]any{"kind": "space", "label": fmt.Sprint("S", i), "spaceId": fmt.Sprint("srsp1"), "rootNodeId": nil})
	}
	return entries
}
