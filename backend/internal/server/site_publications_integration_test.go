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

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P3-T005: immutable Publication snapshot generation. The funnel materializes
// exact approved revisions, hides what cannot publish, lowers navigation and
// theme into the Manifest V1 vocabulary and stores the result write-once;
// later approvals, asset replacements or draft edits never rewrite history,
// and the Site's current Publication pointer stays untouched.
func TestSitePublicationsIntegration(t *testing.T) {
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
	execFail := func(sql string, want string) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql); e == nil || !strings.Contains(e.Error(), want) {
			t.Fatalf("expected %q failure, got %v", want, e)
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
	paragraph := func(id, text string) string {
		return `{"type":"paragraph","id":"` + id + `","content":[{"type":"text","text":"` + text + `"}]}`
	}
	pd1Body := `{"schema":"kdoc","version":1,"type":"document","content":[` + paragraph("pbdoc1-intro", "Read the guide") + `,
     {"type":"image","id":"pbdoc1-image","attrs":{"assetId":"pbasset","altText":"override text"}},
     {"type":"snippetRef","id":"pbdoc1-snippet","attrs":{"snippetId":"pbsnip","revision":1}},
     {"type":"documentRef","id":"pbdoc1-link","attrs":{"documentId":"pbdoc2"}}]}`
	pd2EnBody := `{"schema":"kdoc","version":1,"type":"document","content":[` + paragraph("pbdoc2-intro", "Basics") + `]}`
	pd2ZhBody := `{"schema":"kdoc","version":1,"type":"document","content":[` + paragraph("pbdoc2-intro", "基础内容") + `]}`
	pd3ZhBody := `{"schema":"kdoc","version":1,"type":"document","content":[` + paragraph("pbdoc3-intro", "其他") + `]}`
	exec(`INSERT INTO organizations(id,name) VALUES('pbo','Publications');
 INSERT INTO users(id,display_name) VALUES('pbad','Admin'),('pbown','Owner'),('pbviewer','Viewer'),('pbeditor','Editor');
 INSERT INTO organization_memberships VALUES('pbo','pbad','administrator'),('pbo','pbown','viewer'),('pbo','pbviewer','viewer'),('pbo','pbeditor','editor');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('pbp','pbo','Publish','en','pb0'),('pbp2','pbo','Other','en','pb0');
 INSERT INTO project_memberships VALUES('pbp','pbad','administrator'),('pbp','pbown','viewer'),('pbp','pbviewer','viewer'),('pbp','pbeditor','editor'),('pbp2','pbad','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('pbsp','pbp','Main'),('pbarch','pbp','Archive');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
   ('pbdoc1','pbp','pbsp','m1'),('pbdoc2','pbp','pbsp','m2'),('pbdoc3','pbp','pbsp','m3'),('pbdoc4','pbp','pbsp','m4'),
   ('pbdoc5','pbp','pbarch','m5'),('pbdoc6','pbp','pbsp','m6');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,document_id,metadata_version) VALUES
   ('pbc','pbsp','folder',NULL,1,'Guides','guides',NULL,'pbnc'),
   ('pbdoc1','pbsp','document','pbc',1,NULL,NULL,'pbdoc1','pbn1'),
   ('pbdoc3','pbsp','document','pbc',2,NULL,NULL,'pbdoc3','pbn3'),
   ('pbdoc2','pbsp','document',NULL,2,NULL,NULL,'pbdoc2','pbn2'),
   ('pbdoc4','pbsp','document',NULL,3,NULL,NULL,'pbdoc4','pbn4'),
   ('pbdoc6','pbsp','document',NULL,4,NULL,NULL,'pbdoc6','pbn6'),
   ('pbdoc5','pbarch','document',NULL,1,NULL,NULL,'pbdoc5','pbn5');
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('pbasset','pbp','Logo','default alt');
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('pbasset',1,'pb-key-1','image/png',1,repeat('a',64));
 INSERT INTO snippets(id,project_id,name) VALUES('pbsnip','pbp','Note');
 INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
   ('pbsnip',1,'en','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb,clock_timestamp(),'pbad');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES
   ('pbdoc1','en','draft',NULL),('pbdoc2','en','draft',NULL),('pbdoc2','zh-CN','draft',NULL),('pbdoc3','zh-CN','draft',NULL),
   ('pbdoc4','en','draft',NULL),('pbdoc5','en','draft',NULL),('pbdoc6','en','draft',NULL);
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
   ('pbdoc4','en',1,'w4','Draft only','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb),
   ('pbdoc5','en',1,'w5','Archived space doc','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb),
   ('pbdoc6','en',1,'w6','Other version','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb);
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('pbdoc5','pbdoc6');
 UPDATE spaces SET lifecycle='archived' WHERE id='pbarch';`)
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
   ('pbdoc1','en',1,'w1','Guide','Public',$1::jsonb),
   ('pbdoc2','en',1,'w2','Basics','Public',$2::jsonb),
   ('pbdoc2','zh-CN',1,'w2z','基础','Public',$3::jsonb),
   ('pbdoc3','zh-CN',1,'w3z','其他指南','Public',$4::jsonb)`, pd1Body, pd2EnBody, pd2ZhBody, pd3ZhBody)
	exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('pbdoc1','pbdoc2','pbdoc3')`)
	tokens := map[string]string{}
	for _, user := range []string{"pbad", "pbown", "pbviewer", "pbeditor"} {
		token := "pubs-" + user + strings.Repeat("x", 40)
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
		segments := strings.Split(strings.Split(path, "?")[0], "/")
		operation := ""
		switch {
		case len(segments) == 4 && segments[3] == "publications" && method == "POST":
			operation = "createSitePublication"
		case len(segments) == 5 && segments[3] == "publications" && method == "GET":
			operation = "getSitePublication"
		case len(segments) == 4 && segments[3] == "publications" && method == "GET":
			operation = "listSitePublications"
		case strings.HasSuffix(path, "/sites") && method == "POST":
			operation = "createSite"
		case strings.HasSuffix(path, "/draft") && method == "PUT":
			operation = "saveSiteDraft"
		case strings.HasSuffix(path, "/sources") && method == "PUT":
			operation = "replaceSiteSources"
		case strings.HasSuffix(path, "/navigation") && method == "PUT":
			operation = "replaceSiteNavigation"
		case strings.HasSuffix(path, "/theme") && method == "PUT":
			operation = "replaceSiteTheme"
		case strings.HasSuffix(path, "/archive") && method == "POST":
			operation = "archiveProject"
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
	created := request("POST", "/projects/pbp/sites", "pbad", map[string]any{"name": "Help", "template": "help-center", "ownerUserId": "pbown"}, map[string]string{"Idempotency-Key": "pb-site-create-0001"})
	want(created, 201, "")
	site := created.body["siteId"].(string)
	base := "/sites/" + site
	draft := func(policy, fallback string, access string) map[string]any {
		body := map[string]any{"name": "Help", "description": "", "basePath": "/", "canonicalUrl": "", "defaultLocale": "en", "enabledLocales": []string{"en", "zh-CN"}, "missingLocalePolicy": policy, "accessMode": access, "themePreset": "help-center"}
		if fallback == "" {
			body["fallbackLocale"] = nil
		} else {
			body["fallbackLocale"] = fallback
		}
		return body
	}
	saved := request("PUT", base+"/draft", "pbad", draft("hide", "", "public"), map[string]string{"If-Match": created.etag})
	want(saved, 200, "")
	siteSources := []map[string]any{
		{"kind": "space", "label": "Main", "spaceId": "pbsp", "rootNodeId": nil},
		{"kind": "subtree", "label": "Guides", "spaceId": "pbsp", "rootNodeId": "pbc"},
		{"kind": "space", "label": "Archive", "spaceId": "pbarch", "rootNodeId": nil},
	}
	sources := request("PUT", base+"/sources", "pbad", map[string]any{"sources": siteSources}, map[string]string{"If-Match": firstETag(t, request("GET", base+"/sources", "pbad", nil, nil))})
	want(sources, 200, "")
	navGroup := func(nodeId, label, route string, children ...map[string]any) map[string]any {
		if children == nil {
			children = []map[string]any{}
		}
		return map[string]any{"kind": "group", "nodeId": nodeId, "label": label, "route": route,
			"children": children, "documentId": nil, "spaceId": nil, "rootNodeId": nil}
	}
	navPage := func(nodeId, label, route, document string) map[string]any {
		return map[string]any{"kind": "page", "nodeId": nodeId, "label": label, "route": route,
			"children": nil, "documentId": document, "spaceId": nil, "rootNodeId": nil}
	}
	navSubtree := func(nodeId, label, route, sp, root string) map[string]any {
		return map[string]any{"kind": "subtree", "nodeId": nodeId, "label": label, "route": route,
			"children": nil, "documentId": nil, "spaceId": sp, "rootNodeId": root}
	}
	navigation := request("PUT", base+"/navigation", "pbad", map[string]any{"nodes": []map[string]any{
		navGroup("start", "Start", "/start",
			navPage("page-guide", "Guide", "/guide", "pbdoc1"),
			navPage("page-archived", "Archived", "/archived", "pbdoc5"),
		),
		navSubtree("col-guides", "All guides", "/products", "pbsp", "pbc"),
	}}, map[string]string{"If-Match": firstETag(t, request("GET", base+"/navigation", "pbad", nil, nil))})
	want(navigation, 200, "")
	theme := request("PUT", base+"/theme", "pbad", map[string]any{"overrides": map[string]any{
		"brandPrimary": "#0EA5E9", "pageBackground": nil, "bodyText": nil, "bodyLink": nil,
		"sidebarBackground": nil, "mutedText": nil, "borderDivider": nil, "containerBackground": nil,
	}}, map[string]string{"If-Match": firstETag(t, request("GET", base+"/theme", "pbad", nil, nil))})
	want(theme, 200, "")

	t.Run("admission_and_gates", func(t *testing.T) {
		want(request("GET", base+"/publications", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", base+"/publications", "pbviewer", nil, nil), 403, "FORBIDDEN")
		want(request("GET", base+"/publications", "pbeditor", nil, nil), 403, "FORBIDDEN")
		want(request("POST", base+"/publications", "pbad", map[string]any{}, nil), 400, "MALFORMED_REQUEST")
		// P7-T007: a restricted draft is an official publication, not a 422
		// scope rejection. A temporary Internal source proves the restricted
		// path needs no public-site Audience risk confirmation, then leaves the
		// source pool so later public counts stay predecessor-exact.
		exec(`INSERT INTO spaces(id,project_id,name) VALUES('pbpriv','pbp','Private');
			 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('pbdoc12','pbp','pbpriv','m12');
			 INSERT INTO document_variants(document_id,locale,editorial_state) VALUES('pbdoc12','en','draft');
			 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
			   ('pbdoc12','en',1,'w12','Internal handbook','Internal','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"pbdoc12-intro","content":[{"type":"text","text":"Internal only"}]}]}'::jsonb);
			 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='pbdoc12';`)
		withPrivate := append(append([]map[string]any{}, siteSources...), map[string]any{"kind": "space", "label": "Private", "spaceId": "pbpriv", "rootNodeId": nil})
		privateSources := request("PUT", base+"/sources", "pbad", map[string]any{"sources": withPrivate}, map[string]string{"If-Match": sources.etag})
		want(privateSources, 200, "")
		restricted := request("PUT", base+"/draft", "pbad", draft("hide", "", "restricted"), map[string]string{"If-Match": saved.etag})
		want(restricted, 200, "")
		createdRestricted := request("POST", base+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-restricted-0001"})
		want(createdRestricted, 201, "")
		restrictedPublication, _ := createdRestricted.body["publicationId"].(string)
		if restrictedPublication == "" {
			t.Fatalf("restricted generation must return a publicationId %s", createdRestricted.raw)
		}
		restrictedDetail := request("GET", base+"/publications/"+restrictedPublication, "pbad", nil, nil)
		want(restrictedDetail, 200, "")
		restrictedManifest, _ := restrictedDetail.body["manifest"].(map[string]any)
		restrictedSite, _ := restrictedManifest["site"].(map[string]any)
		restrictedAccess, _ := restrictedSite["access"].(map[string]any)
		if restrictedAccess["mode"] != "restricted" {
			t.Fatalf("restricted manifest must record the draft access mode %v", restrictedAccess)
		}
		if _, exists := restrictedAccess["policy"]; exists {
			t.Fatalf("the official path must not invent a policy identity %v", restrictedAccess)
		}
		sawInternal := false
		for _, item := range restrictedManifest["documents"].([]any) {
			entry, _ := item.(map[string]any)
			if entry["documentId"] == "pbdoc12" && entry["audience"] == "Internal" {
				sawInternal = true
			}
		}
		if !sawInternal {
			t.Fatalf("restricted snapshot must include the Internal revision without risk confirmation %s", restrictedDetail.raw)
		}
		restrictedRisk := request("GET", base+"/audience-risk", "pbad", nil, nil)
		want(restrictedRisk, 200, "")
		if flagged, _ := restrictedRisk.body["flagged"].([]any); len(flagged) != 0 {
			t.Fatalf("restricted Sites expose no anonymous risk pairs %v", restrictedRisk.raw)
		}
		// Restore the original source set and public draft so the following
		// public gates and predecessor counts are unaffected; the accepted
		// restricted snapshot keeps its frozen Internal document.
		restoredSources := request("PUT", base+"/sources", "pbad", map[string]any{"sources": siteSources}, map[string]string{"If-Match": privateSources.etag})
		want(restoredSources, 200, "")
		restored := request("PUT", base+"/draft", "pbad", draft("hide", "", "public"), map[string]string{"If-Match": restricted.etag})
		want(restored, 200, "")
		crossLocale := request("PUT", base+"/draft", "pbad", draft("fallback", "zh-CN", "public"), map[string]string{"If-Match": restored.etag})
		want(crossLocale, 200, "")
		rejected := request("POST", base+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-fallback-0001"})
		want(rejected, 422, "VALIDATION_FAILED")
		if issue := firstIssue(rejected); issue["pointer"] != "/fallbackLocale" {
			t.Fatalf("expected /fallbackLocale gate, got %v", rejected.raw)
		}
		saved = request("PUT", base+"/draft", "pbad", draft("hide", "", "public"), map[string]string{"If-Match": crossLocale.etag})
		want(saved, 200, "")
		// Rejected gates add no rows or events; only the accepted restricted
		// snapshot above is stored.
		if n := count("SELECT count(*) FROM publications"); n != 1 {
			t.Fatalf("only the accepted restricted snapshot may exist, got %d", n)
		}
		if n := count("SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='publication_snapshot'"); n != 1 {
			t.Fatalf("only the accepted restricted snapshot may emit an event, got %d", n)
		}
	})

	t.Run("generation_materializes_funnel", func(t *testing.T) {
		first := request("POST", base+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-main-0001"})
		want(first, 201, "")
		publication := first.body["publicationId"].(string)
		summary, ok := first.body["summary"].(map[string]any)
		if !ok {
			t.Fatalf("missing summary %s", first.raw)
		}
		for field, expected := range map[string]float64{
			"rawReferences": 7, "dedupedCandidates": 5, "visible": 5, "fallback": 0,
			"hidden": 5, "hiddenMissingLocale": 4, "hiddenNoApprovedRevision": 1,
			"excludedArchivedVariant": 0, "archivedSpaces": 1,
			"navDroppedPages": 3, "navigationTrees": 2, "snippets": 1, "assets": 1,
		} {
			if summary[field] != expected {
				t.Fatalf("summary %s: want %v got %v (%s)", field, expected, summary[field], first.raw)
			}
		}
		if _, hasMismatch := summary["excludedVersionMismatch"]; hasMismatch {
			t.Fatalf("unexpected excludedVersionMismatch on summary: %v", summary)
		}
		detail := request("GET", base+"/publications/"+publication, "pbown", nil, nil)
		want(detail, 200, "")
		manifest, _ := detail.body["manifest"].(map[string]any)
		if manifest == nil || manifest["schema"] != "publication" || manifest["version"] != float64(3) {
			t.Fatalf("manifest envelope wrong %s", detail.raw)
		}
		// pd1 carries the legacy whole-document documentRef (no blockId); the
		// V2 closure still freezes exactly one target-less excerpt for it.
		excerpts, _ := manifest["excerpts"].([]any)
		if len(excerpts) != 1 {
			t.Fatalf("want exactly one frozen excerpt got %v (%s)", excerpts, detail.raw)
		}
		if entry := excerpts[0].(map[string]any); entry["sourceBlockId"] != "pbdoc1-link" || entry["available"] != false {
			t.Fatalf("legacy documentRef excerpt wrong %v", entry)
		}
		excerptSummary, _ := summary["excerpts"].(map[string]any)
		if excerptSummary["total"] != float64(1) || excerptSummary["unavailable"] != float64(1) {
			t.Fatalf("excerpt summary wrong %v", excerptSummary)
		}
		siteValue, _ := manifest["site"].(map[string]any)
		access, _ := siteValue["access"].(map[string]any)
		if siteValue["name"] != "Help" || access["mode"] != "public" {
			t.Fatalf("site lowering wrong %v", siteValue)
		}
		themeValue, _ := manifest["theme"].(map[string]any)
		tokens, _ := themeValue["tokens"].(map[string]any)
		if themeValue["name"] != "help-center" || tokens["primaryColor"] != "#0EA5E9" || tokens["fontFamily"] != "system-sans" {
			t.Fatalf("theme lowering wrong %v", themeValue)
		}
		locales, _ := manifest["locales"].(map[string]any)
		if locales["default"] != "en" || locales["missingTranslation"] != "hide" {
			t.Fatalf("locales lowering wrong %v", locales)
		}
		if _, hasPV := manifest["productVersion"]; hasPV {
			t.Fatalf("V3 manifest must not contain productVersion: %v", manifest["productVersion"])
		}
		documents, _ := manifest["documents"].([]any)
		if len(documents) != 5 {
			t.Fatalf("want 5 pinned documents got %d (%s)", len(documents), detail.raw)
		}
		routes := map[string]string{}
		for _, item := range documents {
			entry, _ := item.(map[string]any)
			routes[fmt.Sprintf("%s@%s", entry["documentId"], entry["locale"].(map[string]any)["target"])] = entry["route"].(string)
		}
		for key, expected := range map[string]string{
			"pbdoc1@en": "/en/guide", "pbdoc2@en": "/en/page-566d948570", "pbdoc2@zh-CN": "/zh-CN/page-566d948570", "pbdoc3@zh-CN": "/zh-CN/products/page-5c54496602",
		} {
			if routes[key] != expected {
				t.Fatalf("route %s: want %s got %s", key, expected, routes[key])
			}
		}
		if routes["pbdoc6@en"] == "" {
			t.Fatalf("expected pbdoc6@en route in V3 manifest: %v", routes)
		}
		hidden, _ := manifest["resolution"].(map[string]any)["hidden"].([]any)
		if len(hidden) != 5 {
			t.Fatalf("want 5 hidden records got %d", len(hidden))
		}
		archived, _ := manifest["resolution"].(map[string]any)["archivedSpaces"].([]any)
		if len(archived) != 1 || archived[0] != "pbarch" {
			t.Fatalf("archived spaces wrong %v", archived)
		}
		navigationTrees, _ := manifest["navigation"].([]any)
		if len(navigationTrees) != 2 {
			t.Fatalf("want one tree per target got %d", len(navigationTrees))
		}
		var zhTree map[string]any
		for _, item := range navigationTrees {
			tree, _ := item.(map[string]any)
			if tree["targetLocale"] == "zh-CN" {
				zhTree = tree
			}
		}
		zhItems, _ := zhTree["items"].([]any)
		if len(zhItems) != 2 {
			t.Fatalf("zh tree keeps group + derived collection, got %v", zhTree)
		}
		children := zhItems[1].(map[string]any)["children"].([]any)
		if len(children) != 1 {
			t.Fatalf("expected one generated zh child: %v", children)
		}
		childDigest := sha256.Sum256([]byte("col-guides/pbdoc3"))
		wantID := "gen_" + hex.EncodeToString(childDigest[:6])
		if got := children[0].(map[string]any)["id"]; got != wantID {
			t.Fatalf("manifest navigation ID = %v, want %s", got, wantID)
		}
		effective, _ := detail.body["effectiveTheme"].(map[string]any)
		if effective["brandPrimary"] != "#0EA5E9" || effective["sidebarBackground"] != "#F8FAFC" {
			t.Fatalf("effective theme must freeze the full set %v", effective)
		}
		// The stored manifest survives later approvals, asset replacements,
		// theme edits and trusted direct SQL untouched.
		before := manifestBytes(t, pool, publication)
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
		 VALUES('pbdoc2','en',2,'w2b','Basics v2','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb);
		 UPDATE document_variants SET editorial_state='approved',approved_revision=2 WHERE document_id='pbdoc2' AND locale='en';
		 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('pbasset',2,'pb-key-2','image/png',1,repeat('b',64));`)
		if after := manifestBytes(t, pool, publication); string(after) != string(before) {
			t.Fatal("later approvals/replacements must not rewrite the snapshot")
		}
		changed := request("PUT", base+"/theme", "pbad", map[string]any{"overrides": map[string]any{
			"brandPrimary": "#111111", "pageBackground": nil, "bodyText": nil, "bodyLink": nil,
			"sidebarBackground": nil, "mutedText": nil, "borderDivider": nil, "containerBackground": nil,
		}}, map[string]string{"If-Match": firstETag(t, request("GET", base+"/theme", "pbad", nil, nil))})
		want(changed, 200, "")
		if after := manifestBytes(t, pool, publication); string(after) != string(before) {
			t.Fatal("draft theme edits must not rewrite the snapshot")
		}
		execFail("UPDATE publications SET summary='{\"visible\":99}'::jsonb WHERE id='"+publication+"'", "Publication snapshots are immutable")
		execFail("DELETE FROM publications WHERE id='"+publication+"'", "Publication snapshots are immutable")
		if n := count("SELECT count(*) FROM sites WHERE id=$1 AND current_publication_id IS NULL AND draft->>'name'='Help'", site); n != 1 {
			t.Fatal("generation must not touch the Site draft or pointer")
		}
		// Durable replay returns the same snapshot; a fresh key freezes again.
		replay := request("POST", base+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-main-0001"})
		want(replay, 201, "")
		if replay.body["publicationId"] != publication {
			t.Fatalf("replay must return the original snapshot %s", replay.raw)
		}
		second := request("POST", base+"/publications", "pbown", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-main-0002"})
		want(second, 201, "")
		secondID, _ := second.body["publicationId"].(string)
		if secondID == publication {
			t.Fatal("a new key must generate a new snapshot")
		}
		// pd2 now pins revision 2 and the image pins asset version 2.
		fresh := request("GET", base+"/publications/"+secondID, "pbad", nil, nil)
		want(fresh, 200, "")
		sawRevision2, sawAsset2 := false, false
		for _, item := range fresh.body["manifest"].(map[string]any)["documents"].([]any) {
			entry, _ := item.(map[string]any)
			if entry["documentId"] == "pbdoc2" && entry["locale"].(map[string]any)["target"] == "en" && entry["revision"] == float64(2) {
				sawRevision2 = true
			}
		}
		for _, item := range fresh.body["manifest"].(map[string]any)["assets"].([]any) {
			entry, _ := item.(map[string]any)
			if entry["assetId"] == "pbasset" && entry["version"] == float64(2) {
				sawAsset2 = true
			}
		}
		if !sawRevision2 || !sawAsset2 {
			t.Fatalf("fresh snapshot must pin the new approval and asset version %s", fresh.raw)
		}
		listed := request("GET", base+"/publications?limit=1", "pbad", nil, nil)
		want(listed, 200, "")
		if items := listed.body["items"].([]any); len(items) != 1 {
			t.Fatalf("limit must page %s", listed.raw)
		}
		cursor, _ := listed.body["nextCursor"].(string)
		if cursor == "" {
			t.Fatal("second page cursor expected")
		}
		page2 := request("GET", base+"/publications?limit=1&cursor="+cursor, "pbad", nil, nil)
		want(page2, 200, "")
		if items := page2.body["items"].([]any); len(items) != 1 {
			t.Fatalf("cursor page expected %s", page2.raw)
		}
		missing := request("GET", base+"/publications/pub_does_not_exist", "pbad", nil, nil)
		want(missing, 404, "NOT_FOUND")
		events := count("SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='publication_snapshot'")
		if events != 3 {
			t.Fatalf("want exactly three snapshot events (restricted + two public) got %d", events)
		}
		audits := count("SELECT count(*) FROM core_change_audit a JOIN outbox_events e ON e.id=a.event_id WHERE e.payload->'target'->>'kind'='publication_snapshot'")
		if audits != events {
			t.Fatalf("audit pairing broken %d/%d", audits, events)
		}
		if n := count(`SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='publication_snapshot' AND (payload->>'operation'<>'publication-snapshot-create' OR payload ? 'manifest' OR payload->'versions'->>'metadataVersion' IS NULL)`); n != 0 {
			t.Fatal("snapshot events must stay metadata-only")
		}
	})

	t.Run("reference_and_audience_rejections", func(t *testing.T) {
		// Each poison document is seeded, rejected and terminally archived so
		// the next case sees a pool without it.
		poison := func(id, body string, audience string) {
			exec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,'pbp','pbsp','m')`, id)
			exec(`INSERT INTO document_variants(document_id,locale,editorial_state) VALUES($1,'en','draft')`, id)
			exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES($1,'en',1,'w','Poison',$2,$3::jsonb)`, id, audience, body)
			exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id=$1 AND locale='en'`, id)
		}
		reject := func(key, pointer string) {
			rejected := request("POST", base+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": key})
			want(rejected, 422, "VALIDATION_FAILED")
			if issue := firstIssue(rejected); issue["pointer"] != pointer {
				t.Fatalf("key %s: want %s got %v", key, pointer, rejected.raw)
			}
		}
		exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES('pbsnip',2,'zh-CN','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb);`)
		poison("pbdoc7", `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"apiRef","id":"pbdoc7-api","attrs":{"apiDefinitionId":"api-1","operationId":"getPet"}}]}`, "Public")
		reject("pb-create-api-0001", "/documents/pbdoc7/blocks/pbdoc7-api")
		exec(`UPDATE document_variants SET editorial_state='archived' WHERE document_id='pbdoc7'`)
		poison("pbdoc8", `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"snippetRef","id":"pbdoc8-snippet","attrs":{"snippetId":"pbsnip","revision":2}}]}`, "Public")
		reject("pb-create-locale-0001", "/documents/pbdoc8/blocks/pbdoc8-snippet")
		exec(`UPDATE document_variants SET editorial_state='archived' WHERE document_id='pbdoc8'`)
		poison("pbdoc9", `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"documentRef","id":"pbdoc9-link","attrs":{"documentId":"pbdoc4"}}]}`, "Public")
		// P3-T033: a dangling documentRef no longer blocks the snapshot. The
		// target has no approved revision, so the excerpt is target-less and
		// the publisher reads a masked diagnostic with the exact location.
		dangling := request("POST", base+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-dangling-001"})
		want(dangling, 201, "")
		danglingID := dangling.body["publicationId"].(string)
		danglingSummary := dangling.body["summary"].(map[string]any)
		if ex, _ := danglingSummary["excerpts"].(map[string]any); ex["unavailable"] != float64(2) {
			t.Fatalf("want two unavailable excerpts (pd1 legacy + pd9 dangling): %v", danglingSummary)
		}
		diagnostic := request("GET", base+"/publications/"+danglingID, "pbad", nil, nil)
		want(diagnostic, 200, "")
		diagnostics, _ := diagnostic.body["referenceDiagnostics"].([]any)
		found := false
		for _, raw := range diagnostics {
			item, _ := raw.(map[string]any)
			if item["blockId"] != "pbdoc9-link" || item["pointer"] != "/content/0" {
				continue
			}
			found = true
			if item["reason"] != "target_unapproved" || item["referenceKind"] != "excerpt" {
				t.Fatalf("unexpected diagnostic: %v", item)
			}
			if item["targetDocumentId"] != "pbdoc4" {
				t.Fatalf("readable target identity must stay visible to the publisher: %v", item)
			}
		}
		if !found {
			t.Fatalf("dangling diagnostic missing: %s", diagnostic.raw)
		}
		exec(`UPDATE document_variants SET editorial_state='archived' WHERE document_id='pbdoc9'`)
		poison("pbdoc10", `{"schema":"kdoc","version":1,"type":"document","content":[]}`, "Internal")
		reject("pb-create-audience-001", "/documents/pbdoc10/audience")
		exec(`UPDATE document_variants SET editorial_state='archived' WHERE document_id='pbdoc10'`)
		// Two mutually-referencing snippet revisions form a cycle that the
		// frozen manifest forbids; generation refuses it (the queue alone
		// misses it once one side finishes, the graph check catches it).
		exec(`INSERT INTO snippets(id,project_id,name) VALUES('pbsnipA','pbp','A'),('pbsnipB','pbp','B');
		 INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
		   ('pbsnipA',1,'en','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"snippetRef","id":"a1","attrs":{"snippetId":"pbsnipB","revision":1}}]}'::jsonb,clock_timestamp(),'pbad'),
		   ('pbsnipB',1,'en','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"snippetRef","id":"b1","attrs":{"snippetId":"pbsnipA","revision":1}}]}'::jsonb,clock_timestamp(),'pbad');`)
		poison("pbdoc11", `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"snippetRef","id":"pbdoc11-snippet","attrs":{"snippetId":"pbsnipA","revision":1}}]}`, "Public")
		reject("pb-create-cycle-0001", "/snippets")
		exec(`UPDATE document_variants SET editorial_state='archived' WHERE document_id='pbdoc11'`)
		if n := count("SELECT count(*) FROM publications"); n != 4 {
			t.Fatalf("rejections must not add snapshots, got %d", n)
		}
	})

	t.Run("fallback_site_materializes_default_locale", func(t *testing.T) {
		second := request("POST", "/projects/pbp/sites", "pbad", map[string]any{"name": "Fallback", "template": "blank", "ownerUserId": "pbown"}, map[string]string{"Idempotency-Key": "pb-site-create-0002"})
		want(second, 201, "")
		other := second.body["siteId"].(string)
		otherDraft := map[string]any{"name": "Fallback", "description": "", "basePath": "/", "canonicalUrl": "", "defaultLocale": "en", "enabledLocales": []string{"en", "zh-CN"}, "missingLocalePolicy": "fallback", "fallbackLocale": "en", "accessMode": "public", "themePreset": "blank"}
		savedOther := request("PUT", "/sites/"+other+"/draft", "pbad", otherDraft, map[string]string{"If-Match": second.etag})
		want(savedOther, 200, "")
		sourced := request("PUT", "/sites/"+other+"/sources", "pbad", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Main", "spaceId": "pbsp", "rootNodeId": nil}}}, map[string]string{"If-Match": firstETag(t, request("GET", "/sites/"+other+"/sources", "pbad", nil, nil))})
		want(sourced, 200, "")
		created := request("POST", "/sites/"+other+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-fb-0001"})
		want(created, 201, "")
		summary, _ := created.body["summary"].(map[string]any)
		if summary["fallback"].(float64) < 1 {
			t.Fatalf("fallback snapshot must count explicit fallback uses %s", created.raw)
		}
		detail := request("GET", "/sites/"+other+"/publications/"+created.body["publicationId"].(string), "pbad", nil, nil)
		want(detail, 200, "")
		sawFallback := false
		for _, item := range detail.body["manifest"].(map[string]any)["documents"].([]any) {
			entry, _ := item.(map[string]any)
			locale, _ := entry["locale"].(map[string]any)
			if entry["documentId"] == "pbdoc1" && locale["target"] == "zh-CN" {
				if locale["actual"] != "en" || locale["fallback"] != true {
					t.Fatalf("pd1 zh must fall back to en explicitly %v", locale)
				}
				sawFallback = true
			}
		}
		if !sawFallback {
			t.Fatalf("pd1 zh fallback entry missing %s", detail.raw)
		}
		policy, _ := detail.body["manifest"].(map[string]any)["locales"].(map[string]any)["missingTranslation"]
		if policy != "fallback-to-default" {
			t.Fatalf("fallback policy must lower to fallback-to-default, got %v", policy)
		}
	})

	t.Run("archived_freezes_new_snapshots_only", func(t *testing.T) {
		if n := count("SELECT count(*) FROM publications"); n != 5 {
			t.Fatalf("five snapshots expected before archive, got %d", n)
		}
		archived := request("POST", "/projects/pbp/archive", "pbad", nil, map[string]string{"Idempotency-Key": "pb-archive-project-0001"})
		want(archived, 200, "")
		want(request("POST", base+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-create-archived-001"}), 409, "ARCHIVED")
		listed := request("GET", base+"/publications", "pbad", nil, nil)
		want(listed, 200, "")
		if items := listed.body["items"].([]any); len(items) != 4 {
			t.Fatalf("reads stay available after archive, got %d", len(items))
		}
	})

	t.Run("concurrent_snapshot_sequence_numbers_and_replay", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name) VALUES('pbsp2','pbp2','Main 2'),('pbsp2_pub','pbp2','Public 2');
		 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('pbdoc2_1','pbp2','pbsp2','m2_1'),('pbdoc2_2','pbp2','pbsp2_pub','m2_2');
		 INSERT INTO document_variants(document_id,locale,editorial_state) VALUES('pbdoc2_1','en','draft'),('pbdoc2_2','en','draft');
		 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
		   ('pbdoc2_1','en',1,'w2_1','Seq customer doc','Customer','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"pbdoc2-p1","content":[{"type":"text","text":"Seq"}]}]}'::jsonb),
		   ('pbdoc2_2','en',1,'w2_2','Seq public doc','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"pbdoc2-p2","content":[{"type":"text","text":"Seq pub"}]}]}'::jsonb);
		 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('pbdoc2_1','pbdoc2_2');`)
		seqSite := request("POST", "/projects/pbp2/sites", "pbad", map[string]any{"name": "SeqSite", "template": "blank", "ownerUserId": "pbad"}, map[string]string{"Idempotency-Key": "pb-seq-site-0001"})
		want(seqSite, 201, "")
		if seqSite.body["currentSnapshotNo"] != nil {
			t.Fatalf("new site must have null currentSnapshotNo, got %v", seqSite.body["currentSnapshotNo"])
		}
		seqSiteID := seqSite.body["siteId"].(string)
		seqBase := "/sites/" + seqSiteID
		seqSrc := request("PUT", seqBase+"/sources", "pbad", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Main 2", "spaceId": "pbsp2", "rootNodeId": nil}}}, map[string]string{"If-Match": firstETag(t, request("GET", seqBase+"/sources", "pbad", nil, nil))})
		want(seqSrc, 200, "")
		// Rejected unconfirmed Customer audience snapshot must not consume snapshotNo 1.
		want(request("POST", seqBase+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-seq-reject-0001"}), 422, "VALIDATION_FAILED")
		want(request("PUT", seqBase+"/sources", "pbad", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Public 2", "spaceId": "pbsp2_pub", "rootNodeId": nil}}}, map[string]string{"If-Match": firstETag(t, request("GET", seqBase+"/sources", "pbad", nil, nil))}), 200, "")
		first := request("POST", seqBase+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-seq-snap-0001"})
		want(first, 201, "")
		if first.body["snapshotNo"] != float64(1) {
			t.Fatalf("expected snapshotNo=1 after prior 422 rejection, got %v", first.body["snapshotNo"])
		}
		replay := request("POST", seqBase+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-seq-snap-0001"})
		want(replay, 201, "")
		if replay.body["publicationId"] != first.body["publicationId"] || replay.body["snapshotNo"] != float64(1) {
			t.Fatalf("idempotent replay changed snapshot or snapshotNo: %v", replay.body)
		}
		// 4 concurrent snapshot creations serialize under the Site row lock and get 2..5.
		var wg sync.WaitGroup
		results := make(chan liveProjectResult, 4)
		for i := range 4 {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				results <- request("POST", seqBase+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": fmt.Sprintf("pb-seq-conc-000%d", idx)})
			}(i)
		}
		wg.Wait()
		close(results)
		seen := map[int]bool{}
		for res := range results {
			want(res, 201, "")
			no := int(res.body["snapshotNo"].(float64))
			if seen[no] {
				t.Fatalf("duplicate snapshotNo %d", no)
			}
			seen[no] = true
		}
		for n := 2; n <= 5; n++ {
			if !seen[n] {
				t.Fatalf("missing snapshotNo %d in concurrent batch: %v", n, seen)
			}
		}
		listedSeq := request("GET", seqBase+"/publications", "pbad", nil, nil)
		want(listedSeq, 200, "")
		if len(listedSeq.body["items"].([]any)) != 5 {
			t.Fatalf("expected 5 snapshots, got %d", len(listedSeq.body["items"].([]any)))
		}
		for _, item := range listedSeq.body["items"].([]any) {
			m := item.(map[string]any)
			if m["snapshotNo"] == nil || m["snapshotNo"].(float64) < 1 {
				t.Fatalf("list item missing snapshotNo: %v", m)
			}
		}
		detailSeq := request("GET", seqBase+"/publications/"+first.body["publicationId"].(string), "pbad", nil, nil)
		want(detailSeq, 200, "")
		if detailSeq.body["snapshotNo"] != float64(1) {
			t.Fatalf("detail expected snapshotNo=1, got %v", detailSeq.body["snapshotNo"])
		}
	})

	t.Run("subtree_tree_expansion_pruning_promotion_and_depth_cap", func(t *testing.T) {
		kdocEmpty := `{"schema":"kdoc","version":1,"type":"document","content":[]}`
		exec(`INSERT INTO spaces(id,project_id,name) VALUES('pbsub','pbp2','SubtreeTree');
 INSERT INTO documents(id,project_id,space_id,slug,metadata_version) VALUES
   ('psd_draft_in_folder','pbp2','pbsub','draft-only-doc','sm1'),
   ('psd_unapproved_parent','pbp2','pbsub','hidden-parent','sm2'),
   ('psd_promoted','pbp2','pbsub','promoted-guide','sm3'),
   ('psd_visible_parent','pbp2','pbsub','overview','sm4'),
   ('psd_visible_child','pbp2','pbsub','setup','sm5'),
   ('psd_d1','pbp2','pbsub','d1','sm6'),
   ('psd_d2','pbp2','pbsub','d2','sm7'),
   ('psd_d3','pbp2','pbsub','d3','sm8'),
   ('psd_d4','pbp2','pbsub','d4','sm9'),
   ('psd_doc_root','pbp2','pbsub','doc-root','sm10'),
   ('psd_doc_root_child','pbp2','pbsub','doc-root-child','sm11');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,document_id,metadata_version) VALUES
   ('psf_root','pbsub','folder',NULL,1,'Docs Root','docs-root',NULL,'sfn1'),
   ('psf_empty','pbsub','folder','psf_root',1,'Empty Folder','empty-folder',NULL,'sfn2'),
   ('psf_drafts','pbsub','folder','psf_root',2,'Drafts Only','drafts-only',NULL,'sfn3'),
   ('psd_draft_in_folder','pbsub','document','psf_drafts',1,NULL,NULL,'psd_draft_in_folder','sdn1'),
   ('psf_guides','pbsub','folder','psf_root',3,'Guides','guides',NULL,'sfn4'),
   ('psd_unapproved_parent','pbsub','document','psf_guides',1,NULL,NULL,'psd_unapproved_parent','sdn2'),
   ('psd_promoted','pbsub','document','psd_unapproved_parent',1,NULL,NULL,'psd_promoted','sdn3'),
   ('psd_visible_parent','pbsub','document','psf_guides',2,NULL,NULL,'psd_visible_parent','sdn4'),
   ('psd_visible_child','pbsub','document','psd_visible_parent',1,NULL,NULL,'psd_visible_child','sdn5'),
   ('psf_deep_1','pbsub','folder','psf_root',4,'Deep1','deep1',NULL,'sfn5'),
   ('psf_deep_2','pbsub','folder','psf_deep_1',1,'Deep2','deep2',NULL,'sfn6'),
   ('psd_d1','pbsub','document','psf_deep_2',1,NULL,NULL,'psd_d1','sdn6'),
   ('psd_d2','pbsub','document','psd_d1',1,NULL,NULL,'psd_d2','sdn7'),
   ('psd_d3','pbsub','document','psd_d2',1,NULL,NULL,'psd_d3','sdn8'),
   ('psd_d4','pbsub','document','psd_d3',1,NULL,NULL,'psd_d4','sdn9'),
   ('psd_doc_root','pbsub','document',NULL,2,NULL,NULL,'psd_doc_root','sdn10'),
   ('psd_doc_root_child','pbsub','document','psd_doc_root',1,NULL,NULL,'psd_doc_root_child','sdn11');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES
   ('psd_draft_in_folder','en','draft',NULL),
   ('psd_unapproved_parent','en','draft',NULL),
   ('psd_promoted','en','draft',NULL),('psd_promoted','zh-CN','draft',NULL),
   ('psd_visible_parent','en','draft',NULL),
   ('psd_visible_child','en','draft',NULL),
   ('psd_d1','en','draft',NULL),('psd_d2','en','draft',NULL),('psd_d3','en','draft',NULL),('psd_d4','en','draft',NULL),
   ('psd_doc_root','en','draft',NULL),
   ('psd_doc_root_child','en','draft',NULL),('psd_doc_root_child','zh-CN','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
   ('psd_draft_in_folder','en','wc1','Draft Only','Public','` + kdocEmpty + `'),
   ('psd_unapproved_parent','en','wc2','Hidden Parent','Public','` + kdocEmpty + `'),
   ('psd_promoted','en','wc3e','Promoted Guide','Public','` + kdocEmpty + `'),
   ('psd_promoted','zh-CN','wc3z','上浮指南','Public','` + kdocEmpty + `'),
   ('psd_visible_parent','en','wc4e','Overview','Public','` + kdocEmpty + `'),
   ('psd_visible_child','en','wc5e','Setup','Public','` + kdocEmpty + `'),
   ('psd_d1','en','wc6e','D1','Public','` + kdocEmpty + `'),
   ('psd_d2','en','wc7e','D2','Public','` + kdocEmpty + `'),
   ('psd_d3','en','wc8e','D3','Public','` + kdocEmpty + `'),
   ('psd_d4','en','wc9e','D4','Public','` + kdocEmpty + `'),
   ('psd_doc_root','en','wc10e','Doc Root','Public','` + kdocEmpty + `'),
   ('psd_doc_root_child','en','wc11e','Doc Root Child','Public','` + kdocEmpty + `'),
   ('psd_doc_root_child','zh-CN','wc11z','根文档子页','Public','` + kdocEmpty + `');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
   ('psd_promoted','en',1,'sw3e','Promoted Guide','Public','` + kdocEmpty + `'),
   ('psd_promoted','zh-CN',1,'sw3z','上浮指南','Public','` + kdocEmpty + `'),
   ('psd_visible_parent','en',1,'sw4e','Overview','Public','` + kdocEmpty + `'),
   ('psd_visible_child','en',1,'sw5e','Setup','Public','` + kdocEmpty + `'),
   ('psd_d1','en',1,'sw6e','D1','Public','` + kdocEmpty + `'),
   ('psd_d2','en',1,'sw7e','D2','Public','` + kdocEmpty + `'),
   ('psd_d3','en',1,'sw8e','D3','Public','` + kdocEmpty + `'),
   ('psd_d4','en',1,'sw9e','D4','Public','` + kdocEmpty + `'),
   ('psd_doc_root','en',1,'sw10e','Doc Root','Public','` + kdocEmpty + `'),
   ('psd_doc_root_child','en',1,'sw11e','Doc Root Child','Public','` + kdocEmpty + `'),
   ('psd_doc_root_child','zh-CN',1,'sw11z','根文档子页','Public','` + kdocEmpty + `');
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('psd_promoted','psd_visible_parent','psd_visible_child','psd_d1','psd_d2','psd_d3','psd_d4','psd_doc_root','psd_doc_root_child');`)
		subSite := request("POST", "/projects/pbp2/sites", "pbad", map[string]any{"name": "SubtreeSite", "template": "help-center", "ownerUserId": "pbad"}, map[string]string{"Idempotency-Key": "pb-subtree-site-0001"})
		want(subSite, 201, "")
		subSiteID := subSite.body["siteId"].(string)
		subBase := "/sites/" + subSiteID
		subDraft := subSite.body["draft"].(map[string]any)
		subDraft["enabledLocales"] = []string{"en", "zh-CN"}
		subDraft["missingLocalePolicy"] = "hide"
		subDraft["fallbackLocale"] = nil
		want(request("PUT", subBase+"/draft", "pbad", subDraft, map[string]string{"If-Match": subSite.etag}), 200, "")
		want(request("PUT", subBase+"/sources", "pbad", map[string]any{"sources": []map[string]any{
			{"kind": "space", "label": "SubtreeTree", "spaceId": "pbsub", "rootNodeId": nil},
		}}, map[string]string{"If-Match": firstETag(t, request("GET", subBase+"/sources", "pbad", nil, nil))}), 200, "")
		want(request("PUT", subBase+"/navigation", "pbad", map[string]any{"nodes": []map[string]any{
			navSubtree("sub-folder", "All Docs", "/library", "pbsub", "psf_root"),
			navSubtree("sub-doc", "Standalone Guide", "/standalone", "pbsub", "psd_doc_root"),
		}}, map[string]string{"If-Match": firstETag(t, request("GET", subBase+"/navigation", "pbad", nil, nil))}), 200, "")
		snap := request("POST", subBase+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-subtree-snap-0001"})
		want(snap, 201, "")
		detail := request("GET", subBase+"/publications/"+snap.body["publicationId"].(string), "pbad", nil, nil)
		want(detail, 200, "")
		manifest := detail.body["manifest"].(map[string]any)
		navTrees := map[string][]any{}
		for _, rawTree := range manifest["navigation"].([]any) {
			tree := rawTree.(map[string]any)
			items, _ := tree["items"].([]any)
			navTrees[tree["targetLocale"].(string)] = items
		}
		// Validate global depth <= 4, total <= 200, unique ids, and no empty groups.
		for locale, items := range navTrees {
			seenIDs := map[string]bool{}
			total := 0
			maxDepth := 0
			var check func(list []any, d int)
			check = func(list []any, d int) {
				for _, raw := range list {
					if d > maxDepth {
						maxDepth = d
					}
					total++
					m := raw.(map[string]any)
					id := m["id"].(string)
					if seenIDs[id] {
						t.Fatalf("locale %s duplicate nav id %s", locale, id)
					}
					seenIDs[id] = true
					children, _ := m["children"].([]any)
					if m["kind"] == "group" && len(children) == 0 {
						t.Fatalf("locale %s emitted empty group %v", locale, m)
					}
					check(children, d+1)
				}
			}
			check(items, 1)
			if maxDepth > 4 || total > 200 {
				t.Fatalf("locale %s exceeded bounds: maxDepth=%d total=%d", locale, maxDepth, total)
			}
		}
		enItems := navTrees["en"]
		if len(enItems) != 2 {
			t.Fatalf("en expected 2 root subtree groups, got %v", enItems)
		}
		subFolderKids := enItems[0].(map[string]any)["children"].([]any)
		// Empty folder & drafts-only folder pruned -> only Guides & Deep1 remain.
		if len(subFolderKids) != 2 || subFolderKids[0].(map[string]any)["label"] != "Guides" || subFolderKids[1].(map[string]any)["label"] != "Deep1" {
			t.Fatalf("en pruning/ordering wrong: %v", subFolderKids)
		}
		guidesKids := subFolderKids[0].(map[string]any)["children"].([]any)
		if len(guidesKids) != 2 ||
			guidesKids[0].(map[string]any)["target"].(map[string]any)["documentId"] != "psd_promoted" ||
			guidesKids[1].(map[string]any)["target"].(map[string]any)["documentId"] != "psd_visible_parent" {
			t.Fatalf("en promotion/order under Guides wrong: %v", guidesKids)
		}
		visParentKids := guidesKids[1].(map[string]any)["children"].([]any)
		if len(visParentKids) != 1 || visParentKids[0].(map[string]any)["target"].(map[string]any)["documentId"] != "psd_visible_child" {
			t.Fatalf("en nested child under visible parent wrong: %v", visParentKids)
		}
		deep2Kids := subFolderKids[1].(map[string]any)["children"].([]any)[0].(map[string]any)["children"].([]any)
		if len(deep2Kids) != 4 {
			t.Fatalf("expected 4 flattened deep docs at depth 4, got %v", deep2Kids)
		}
		subDocKids := enItems[1].(map[string]any)["children"].([]any)
		if len(subDocKids) != 1 || subDocKids[0].(map[string]any)["target"].(map[string]any)["documentId"] != "psd_doc_root" {
			t.Fatalf("en doc-rooted subtree wrong: %v", subDocKids)
		}
		if len(subDocKids[0].(map[string]any)["children"].([]any)) != 1 {
			t.Fatalf("en doc-root child missing: %v", subDocKids[0])
		}

		// zh-CN: Deep1 and psd_visible_parent have no zh-CN approval -> Deep1 pruned;
		// psd_doc_root has no zh-CN approval -> psd_doc_root_child promoted under sub-doc.
		zhItems := navTrees["zh-CN"]
		if len(zhItems) != 2 {
			t.Fatalf("zh-CN expected 2 groups, got %v", zhItems)
		}
		zhFolderKids := zhItems[0].(map[string]any)["children"].([]any)
		if len(zhFolderKids) != 1 || zhFolderKids[0].(map[string]any)["label"] != "Guides" {
			t.Fatalf("zh-CN expected only Guides after pruning Deep1: %v", zhFolderKids)
		}
		zhDocKids := zhItems[1].(map[string]any)["children"].([]any)
		if len(zhDocKids) != 1 || zhDocKids[0].(map[string]any)["target"].(map[string]any)["documentId"] != "psd_doc_root_child" {
			t.Fatalf("zh-CN expected psd_doc_root_child promoted under sub-doc: %v", zhDocKids)
		}

		docRoutes := map[string]string{}
		for _, rawDoc := range manifest["documents"].([]any) {
			d := rawDoc.(map[string]any)
			docRoutes[d["documentId"].(string)+"@"+d["locale"].(map[string]any)["target"].(string)] = d["route"].(string)
		}
		if docRoutes["psd_promoted@en"] != "/en/library/promoted-guide" ||
			docRoutes["psd_visible_parent@en"] != "/en/library/overview" ||
			docRoutes["psd_visible_child@en"] != "/en/library/setup" ||
			docRoutes["psd_doc_root@en"] != "/en/standalone/doc-root" ||
			docRoutes["psd_doc_root_child@zh-CN"] != "/zh-CN/standalone/doc-root-child" {
			t.Fatalf("unexpected readable subtree routes: %v", docRoutes)
		}

		// Localize psf_guides for zh-CN via Space tree PATCH, then rebuild and verify
		// each targetLocale in manifest.navigation uses its localized folder label.
		pbsubTree := request("GET", "/spaces/pbsub/tree", "pbad", nil, nil)
		want(pbsubTree, 200, "")
		var guidesETag string
		for _, rawNode := range pbsubTree.body["nodes"].([]any) {
			n := rawNode.(map[string]any)
			if n["nodeId"] == "psf_guides" {
				guidesETag = n["etag"].(string)
			}
		}
		if guidesETag == "" {
			t.Fatal("missing psf_guides etag")
		}
		want(request("PATCH", "/spaces/pbsub/nodes/psf_guides", "pbad", map[string]any{
			"labels": map[string]any{"zh-CN": "指南目录"},
		}, map[string]string{"If-Match": guidesETag}), 200, "")

		locSnap := request("POST", subBase+"/publications", "pbad", map[string]any{}, map[string]string{"Idempotency-Key": "pb-subtree-snap-i18n-1"})
		want(locSnap, 201, "")
		locDetail := request("GET", subBase+"/publications/"+locSnap.body["publicationId"].(string), "pbad", nil, nil)
		want(locDetail, 200, "")
		locManifest := locDetail.body["manifest"].(map[string]any)
		locNav := map[string]string{}
		for _, rawTree := range locManifest["navigation"].([]any) {
			tree := rawTree.(map[string]any)
			items, _ := tree["items"].([]any)
			folderKids := items[0].(map[string]any)["children"].([]any)
			locNav[tree["targetLocale"].(string)] = folderKids[0].(map[string]any)["label"].(string)
		}
		if locNav["en"] != "Guides" || locNav["zh-CN"] != "指南目录" {
			t.Fatalf("expected localized folder group labels (en=Guides, zh-CN=指南目录), got %+v", locNav)
		}
	})

	t.Run("historical_long_id_manifest_read", func(t *testing.T) {
		// Seed a historical snapshot with the former entity and generated
		// navigation ID formats alongside the new snapshots on the same site.
		legacyID := "pub_Legacy-_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345678"
		childDigest := sha256.Sum256([]byte("col-guides/pbdoc3"))
		legacyChild := "gen_" + hex.EncodeToString(childDigest[:24])
		const childPath = "{navigation,1,items,1,children,0,id}"
		if _, err := pool.Exec(ctx, `INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
			SELECT $1::text::core_id, site_id, project_id,
			       jsonb_set(jsonb_set(manifest,'{publicationId}',to_jsonb($1::text)), $3::text[], to_jsonb($4::text), false),
			       effective_theme, summary, created_by, 'legacy-snapshot'
			FROM publications WHERE site_id=$2 AND snapshot_no=2`, legacyID, site, childPath, legacyChild); err != nil {
			t.Fatal(err)
		}
		before := manifestBytes(t, pool, legacyID)
		historical := request("GET", base+"/publications/"+legacyID, "pbad", nil, nil)
		want(historical, 200, "")
		if historical.body["publicationId"] != legacyID || !strings.Contains(string(historical.raw), legacyChild) {
			t.Fatalf("historical publication or derived ID changed on read: %s", historical.raw)
		}
		listed := request("GET", base+"/publications", "pbad", nil, nil)
		want(listed, 200, "")
		if len(listed.body["items"].([]any)) != 5 || !strings.Contains(string(listed.raw), legacyID) {
			t.Fatalf("publication history must list historical and new IDs together: %s", listed.raw)
		}
		if !bytes.Equal(before, manifestBytes(t, pool, legacyID)) {
			t.Fatal("reading historical publication rewrote its manifest")
		}
	})
}

func firstETag(t *testing.T, r liveProjectResult) string {
	t.Helper()
	if r.etag == "" {
		t.Fatalf("etag expected %s", r.raw)
	}
	return r.etag
}

func firstIssue(r liveProjectResult) map[string]any {
	issues, _ := r.body["errors"].([]any)
	if len(issues) == 0 {
		return nil
	}
	issue, _ := issues[0].(map[string]any)
	return issue
}

func manifestBytes(t *testing.T, pool *pgxpool.Pool, publication string) []byte {
	t.Helper()
	var raw []byte
	if e := pool.QueryRow(context.Background(), "SELECT manifest FROM publications WHERE id=$1", publication).Scan(&raw); e != nil {
		t.Fatal(e)
	}
	return raw
}
