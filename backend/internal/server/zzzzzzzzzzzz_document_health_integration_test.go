package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

// TestDocumentHealthIntegration is the P8-T002 real-stack proof. It seeds
// identity/content fixtures directly, creates one Publication through the
// official snapshot/build/activation path, and then proves that current
// reference drift changes only the current-context report: the frozen
// Publication manifest, activation head and anonymous reader bytes stay
// unchanged.
func TestDocumentHealthIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS and Worker")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	cfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(cfg)
	if err = store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	kdoc := func(id, text string) map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{
				"type": "paragraph", "id": id,
				"content": []any{map[string]any{"type": "text", "text": text}},
			}},
		}
	}
	link := func(href string) map[string]any {
		return map[string]any{"type": "text", "text": href, "marks": []any{
			map[string]any{"type": "link", "attrs": map[string]any{"href": href}},
		}}
	}
	blockRef := func(kind, id string, attrs map[string]any) map[string]any {
		return map[string]any{"type": kind, "id": id, "attrs": attrs}
	}
	brokenBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "hv-local", "content": []any{
				link("https://example.com/docs"), link("mailto:docs@example.com"),
				link("#hv-local"), link("#hv-missing"),
			}},
			blockRef("image", "hv-image", map[string]any{"assetId": "hvasset", "altText": "diagram"}),
			blockRef("attachment", "hv-attachment", map[string]any{"assetId": "hvmissingasset"}),
			blockRef("snippetRef", "hv-snip-ok", map[string]any{"snippetId": "hvsnip", "revision": 1}),
			blockRef("snippetRef", "hv-snip-unapproved", map[string]any{"snippetId": "hvsnip", "revision": 2}),
			blockRef("snippetRef", "hv-snip-missing", map[string]any{"snippetId": "hvsnip", "revision": 9}),
			blockRef("documentRef", "hv-doc-ok", map[string]any{"documentId": "hvtarget", "blockId": "hv-anchor"}),
			blockRef("documentRef", "hv-doc-anchor", map[string]any{"documentId": "hvtarget", "blockId": "hv-nope"}),
			blockRef("documentRef", "hv-doc-unapproved", map[string]any{"documentId": "hvunapproved"}),
			blockRef("documentRef", "hv-doc-archived", map[string]any{"documentId": "hvarchdoc"}),
			blockRef("documentRef", "hv-doc-missing", map[string]any{"documentId": "hvfake"}),
			blockRef("documentRef", "hv-doc-foreign", map[string]any{"documentId": "hvforeign"}),
			blockRef("apiRef", "hv-api-ok", map[string]any{"apiDefinitionId": "hvapi", "operationId": "getThing"}),
			blockRef("apiRef", "hv-api-op", map[string]any{"apiDefinitionId": "hvapi", "operationId": "missingOp"}),
			blockRef("apiRef", "hv-api-archived", map[string]any{"apiDefinitionId": "hvarchapi"}),
			blockRef("apiRef", "hv-api-missing", map[string]any{"apiDefinitionId": "hvmissingapi"}),
			blockRef("apiRef", "hv-api-invalid", map[string]any{"apiDefinitionId": "hvinvalidapi"}),
			blockRef("apiRef", "hv-api-foreign", map[string]any{"apiDefinitionId": "hvforeignapi"}),
		},
	}
	publishBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "hv-pub-local", "content": []any{
				link("#hv-pub-local"), link("https://example.com/guide"),
			}},
			blockRef("documentRef", "hv-pub-doc", map[string]any{"documentId": "hvtarget", "blockId": "hv-anchor"}),
			blockRef("snippetRef", "hv-pub-snippet", map[string]any{"snippetId": "hvsnip", "revision": 1}),
			blockRef("apiRef", "hv-pub-api", map[string]any{"apiDefinitionId": "hvapi", "operationId": "getThing"}),
		},
	}
	anchorBody := kdoc("hv-anchor", "anchor target")
	simple := kdoc("hv-simple", "simple body")
	reviewBody := kdoc("hv-review", "review body")
	brokenJSON, _ := json.Marshal(brokenBody)
	publishJSON, _ := json.Marshal(publishBody)
	anchorJSON, _ := json.Marshal(anchorBody)
	simpleJSON, _ := json.Marshal(simple)
	reviewJSON, _ := json.Marshal(reviewBody)
	apiDocument := "openapi: 3.0.3\ninfo:\n  title: Health API\n  version: 1.0.0\npaths:\n  /things:\n    get:\n      operationId: getThing\n      responses:\n        '200':\n          description: ok\n"
	apiSHA := sha256.Sum256([]byte(apiDocument))
	exec(`INSERT INTO organizations(id,name) VALUES('hvo','Health'),('hvfo','Health Foreign');
 INSERT INTO users(id,display_name) VALUES('hvadmin','Admin'),('hveditor','Editor'),('hvviewer','Viewer'),('hvoutsider','Outsider'),('hvforeign','Foreign');
 INSERT INTO organization_memberships VALUES('hvo','hvadmin','administrator'),('hvo','hveditor','editor'),('hvo','hvviewer','viewer'),('hvo','hvoutsider','viewer'),('hvfo','hvforeign','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('hvp','hvo','Health','en','hm0'),('hvfp','hvfo','Foreign','en','hm0');
 INSERT INTO project_memberships VALUES('hvp','hvadmin','administrator'),('hvp','hveditor','editor'),('hvp','hvviewer','viewer'),('hvfp','hvforeign','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('hvspace','hvp','Guides'),('hvpublishspace','hvp','Publish'),('hvforeignspace','hvfp','Foreign');
 INSERT INTO documents(id,project_id,space_id,metadata_version,permission_mode) VALUES
  ('hvdoc','hvp','hvspace','hm1','inherit'),('hvdoc2','hvp','hvspace','hm1','inherit'),
  ('hvtarget','hvp','hvpublishspace','hm1','custom'),('hvunapproved','hvp','hvspace','hm1','inherit'),
  ('hvarchdoc','hvp','hvspace','hm1','inherit'),('hvpublishdoc','hvp','hvpublishspace','hm1','inherit'),
  ('hvforeign','hvfp','hvforeignspace','hm1','inherit');
 INSERT INTO document_role_grants(document_id,user_id,role) VALUES('hvtarget','hvviewer','viewer');
 INSERT INTO document_variants(document_id,locale) VALUES
  ('hvdoc','en'),('hvdoc2','en'),('hvtarget','en'),
  ('hvunapproved','en'),('hvarchdoc','en'),
  ('hvpublishdoc','en'),('hvforeign','en');`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
  ('hvdoc','en','hw1','Broken','Public','[]',$1),
  ('hvdoc2','en','hw2','Deduped','Public','[]',$2),
  ('hvtarget','en','hw3','Target','Public','[]',$3),
  ('hvunapproved','en','hw4','Unapproved','Public','[]',$4),
  ('hvarchdoc','en','hw5','Archived','Internal','[]',$4),
  ('hvpublishdoc','en','hw6','Publish','Public','[]',$5),
  ('hvforeign','en','hw7','Foreign','Public','[]',$4)`,
		string(brokenJSON), string(simpleJSON), string(anchorJSON), string(simpleJSON), string(publishJSON))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
  ('hvdoc','en',1,'hw1','Broken','Public','[]',$1),('hvdoc','en',2,'hw1','Review','Public','[]',$6),
  ('hvdoc2','en',1,'hw2','Deduped','Public','[]',$2),('hvtarget','en',1,'hw3','Target','Public','[]',$3),
  ('hvarchdoc','en',1,'hw5','Archived','Internal','[]',$4),
  ('hvpublishdoc','en',1,'hw6','Publish','Public','[]',$5),('hvforeign','en',1,'hw7','Foreign','Public','[]',$4)`,
		string(brokenJSON), string(simpleJSON), string(anchorJSON), string(simpleJSON), string(publishJSON), string(reviewJSON))
	exec(`UPDATE document_variants v SET editorial_state=u.state::core_editorial_state,approved_revision=u.approved,review_revision=u.review
 FROM (VALUES ('hvdoc','in_review',1,2),('hvdoc2','approved',1,1),('hvtarget','approved',1,NULL::integer),
              ('hvarchdoc','archived',1,NULL::integer),('hvpublishdoc','approved',1,NULL::integer),
              ('hvforeign','approved',1,NULL::integer)) AS u(document_id,state,approved,review)
 WHERE v.document_id=u.document_id AND v.locale='en';`)
	exec(`INSERT INTO snippets(id,project_id,name) VALUES('hvsnip','hvp','Disclaimer');
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('hvasset','hvp','Diagram','Diagram');
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
  ('hvasset',1,'hv/asset/v1','image/png',0,repeat('0',64));
 INSERT INTO api_definitions(id,project_id,slug,name,description,applicable_product_version_ids,lifecycle,metadata_version) VALUES
  ('hvapi','hvp','health-api','Health API','Healthy.','[]','active','ha1'),
  ('hvarchapi','hvp','archived-api','Archived API','Archived.','[]','active','ha2'),
  ('hvmissingapi','hvp','missing-api','Missing API','No revision.','[]','active','ha3'),
  ('hvinvalidapi','hvp','invalid-api','Invalid API','Invalid.','[]','active','ha4'),
  ('hvforeignapi','hvfp','foreign-api','Foreign API','Foreign.','[]','active','ha5');`)
	exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
  ('hvsnip',1,'en',$1,clock_timestamp(),'hvadmin'),('hvsnip',2,'en',$1,NULL,NULL)`, string(simpleJSON))
	exec(`INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256) VALUES
  ('hvapi',1,'1.0.0','3.0.3','yaml',$1,'{}','{"state":"valid"}','hvadmin',octet_length($1),$2),
  ('hvarchapi',1,'1.0.0','3.0.3','yaml',$1,'{}','{"state":"valid"}','hvadmin',octet_length($1),$2),
  ('hvinvalidapi',1,'1.0.0','3.0.3','yaml',$1,'{}','{"state":"invalid"}','hvadmin',octet_length($1),$2)`,
		apiDocument, hex.EncodeToString(apiSHA[:]))
	exec(`UPDATE api_definitions SET lifecycle='archived' WHERE id='hvarchapi';`)
	tokens := map[string]string{}
	for _, user := range []string{"hvadmin", "hveditor", "hvviewer", "hvoutsider", "hvforeign"} {
		token := "health-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(hash[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer server.Close()
	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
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
		data, _ := io.ReadAll(response.Body)
		decoded := map[string]any{}
		if response.StatusCode != 501 && response.StatusCode != 204 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("%d: %s", response.StatusCode, data)
			}
		}
		operation := ""
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/health") && strings.HasPrefix(route, "/documents/"):
			operation = "getDocumentHealth"
		case strings.HasSuffix(route, "/health") && strings.Contains(route, "/publications/"):
			operation = "getPublicationHealth"
		case strings.HasSuffix(route, "/publications") && method == "POST":
			operation = "createSitePublication"
		case strings.HasSuffix(route, "/builds") && method == "POST":
			operation = "createPublicationBuild"
		case strings.HasSuffix(route, "/activation"):
			operation = "getSiteActivationComparison"
			if method == "POST" {
				operation = "activateSitePublication"
			}
		case strings.HasSuffix(route, "/sources"):
			operation = "getSiteSources"
			if method == "PUT" {
				operation = "replaceSiteSources"
			}
		case strings.HasSuffix(route, "/sites") && method == "POST":
			operation = "createSite"
		case strings.HasPrefix(route, "/public/sites/"):
			operation = "getPublicSitePublication"
		case strings.Contains(route, "/builds/"):
			operation = "getPublicationBuild"
		case strings.HasSuffix(route, "/editorial"):
			operation = "getEditorial"
			if method == "POST" {
				operation = "applyEditorialAction"
			}
		case strings.HasSuffix(route, "/archive"):
			operation = "archiveApiDefinition"
		case strings.Contains(route, "/permissions"):
			operation = "getPermissions"
			if method == "PUT" {
				operation = "updatePermissions"
			}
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
		return liveProjectResult{status: response.StatusCode, body: decoded, raw: data, etag: response.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d %s got %d %s", status, code, r.status, r.raw)
		}
	}
	issuesAt := func(r liveProjectResult, kind string, revision any, pointer string) (map[string]any, bool) {
		contexts, _ := r.body["contexts"].([]any)
		for _, rawContext := range contexts {
			context, _ := rawContext.(map[string]any)
			if context["kind"] != kind || context["revision"] != revision {
				continue
			}
			issues, _ := context["issues"].([]any)
			for _, rawIssue := range issues {
				issue, _ := rawIssue.(map[string]any)
				if issue["pointer"] == pointer {
					return issue, true
				}
			}
		}
		return nil, false
	}
	summaryAt := func(r liveProjectResult, kind string, revision any) map[string]any {
		contexts, _ := r.body["contexts"].([]any)
		for _, rawContext := range contexts {
			context, _ := rawContext.(map[string]any)
			if context["kind"] == kind && context["revision"] == revision {
				summary, _ := context["summary"].(map[string]any)
				return summary
			}
		}
		return nil
	}

	var publication, build, site string
	t.Run("current_contexts_reasons_and_idempotency", func(t *testing.T) {
		beforeEvents := count(`SELECT count(*) FROM outbox_events`)
		got := request("GET", "/documents/hvdoc/health", "hvadmin", nil, nil)
		want(got, 200, "")
		contexts, _ := got.body["contexts"].([]any)
		if len(contexts) != 3 {
			t.Fatalf("contexts %s", got.raw)
		}
		if contexts[0].(map[string]any)["kind"] != "working_copy" ||
			contexts[1].(map[string]any)["revision"] != float64(1) ||
			contexts[2].(map[string]any)["revision"] != float64(2) {
			t.Fatalf("context order %s", got.raw)
		}
		summary := summaryAt(got, "working_copy", nil)
		if summary["references"] != float64(21) || summary["broken"] != float64(14) || summary["unverified"] != float64(2) {
			t.Fatalf("working copy summary %v %s", summary, got.raw)
		}
		overall := got.body["summary"].(map[string]any)
		if overall["references"] != float64(42) || overall["broken"] != float64(28) || overall["unverified"] != float64(4) {
			t.Fatalf("overall summary %v", overall)
		}
		expected := map[string]string{
			"/content/0/content/0/marks/0": "external_not_checked",
			"/content/0/content/1/marks/0": "external_not_checked",
			"/content/0/content/3/marks/0": "anchor_missing",
			"/content/2":                   "asset_missing",
			"/content/4":                   "revision_unapproved",
			"/content/5":                   "revision_missing",
			"/content/7":                   "anchor_missing",
			"/content/8":                   "target_unapproved",
			"/content/9":                   "target_archived",
			"/content/10":                  "target_unavailable",
			"/content/11":                  "target_unavailable",
			"/content/13":                  "operation_missing",
			"/content/14":                  "target_archived",
			"/content/15":                  "revision_missing",
			"/content/16":                  "revision_invalid",
			"/content/17":                  "target_unavailable",
		}
		for pointer, reason := range expected {
			issue, ok := issuesAt(got, "working_copy", nil, pointer)
			if !ok {
				t.Fatalf("missing issue at %s: %s", pointer, got.raw)
			}
			if issue["reason"] != reason {
				t.Fatalf("%s reason %v", pointer, issue["reason"])
			}
		}
		if _, ok := issuesAt(got, "working_copy", nil, "/content/1"); ok {
			t.Fatal("healthy asset was reported")
		}
		if _, ok := issuesAt(got, "working_copy", nil, "/content/3"); ok {
			t.Fatal("approved snippet revision was reported")
		}
		if _, ok := issuesAt(got, "working_copy", nil, "/content/6"); ok {
			t.Fatal("healthy document reference was reported")
		}
		if _, ok := issuesAt(got, "working_copy", nil, "/content/12"); ok {
			t.Fatal("healthy api reference was reported")
		}
		external, ok := issuesAt(got, "working_copy", nil, "/content/0/content/0/marks/0")
		if !ok || external["status"] != "unverified" {
			t.Fatalf("external status %v", external)
		}
		reviewSummary := summaryAt(got, "revision", float64(2))
		if reviewSummary["references"] != float64(0) || reviewSummary["broken"] != float64(0) {
			t.Fatalf("review summary %v", reviewSummary)
		}
		again := request("GET", "/documents/hvdoc/health", "hvadmin", nil, nil)
		want(again, 200, "")
		if !bytes.Equal(got.raw, again.raw) {
			t.Fatal("same-day health reports differ")
		}
		twice := request("GET", "/documents/hvdoc2/health", "hvadmin", nil, nil)
		want(twice, 200, "")
		if dedupContexts := twice.body["contexts"].([]any); len(dedupContexts) != 2 {
			t.Fatalf("review/approved Revision was not deduplicated %s", twice.raw)
		}
		if count(`SELECT count(*) FROM outbox_events`) != beforeEvents {
			t.Fatal("health evaluation wrote a Core event")
		}
	})

	t.Run("permissions_mask_targets_and_recompute", func(t *testing.T) {
		want(request("GET", "/documents/hvdoc/health", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", "/documents/hvdoc/health", "hvoutsider", nil, nil), 404, "NOT_FOUND")
		want(request("GET", "/documents/hvforeign/health", "hvadmin", nil, nil), 404, "NOT_FOUND")
		want(request("GET", "/documents/bad%20id/health", "hvadmin", nil, nil), 422, "VALIDATION_FAILED")
		archived := request("GET", "/documents/hvarchdoc/health", "hvviewer", nil, nil)
		want(archived, 200, "")
		viewer := request("GET", "/documents/hvdoc/health", "hvviewer", nil, nil)
		want(viewer, 200, "")
		if issue, ok := issuesAt(viewer, "working_copy", nil, "/content/6"); ok {
			t.Fatalf("granted target was reported %v", issue)
		}
		// Revoke only the direct Document grant; the Project viewer role still
		// reads the source but not the custom target Document.
		permission := request("GET", "/projects/hvp/permissions?documentId=hvtarget", "hvadmin", nil, nil)
		want(permission, 200, "")
		revoked := request("PUT", "/projects/hvp/permissions?documentId=hvtarget", "hvadmin", map[string]any{"userId": "hvviewer", "role": nil}, map[string]string{"If-Match": permission.etag})
		want(revoked, 200, "")
		viewer = request("GET", "/documents/hvdoc/health", "hvviewer", nil, nil)
		want(viewer, 200, "")
		if issue, ok := issuesAt(viewer, "working_copy", nil, "/content/6"); !ok || issue["reason"] != "target_unavailable" {
			t.Fatalf("revoked target %v %s", issue, viewer.raw)
		}
		if strings.Contains(string(viewer.raw), "Target") {
			t.Fatalf("health leaked a hidden target title %s", viewer.raw)
		}
		admin := request("GET", "/documents/hvdoc/health", "hvadmin", nil, nil)
		want(admin, 200, "")
		if _, ok := issuesAt(admin, "working_copy", nil, "/content/6"); ok {
			t.Fatal("permission revocation changed the administrator report")
		}
		restored := request("PUT", "/projects/hvp/permissions?documentId=hvtarget", "hvadmin", map[string]any{"userId": "hvviewer", "role": "viewer"}, map[string]string{"If-Match": revoked.etag})
		want(restored, 200, "")
		viewer = request("GET", "/documents/hvdoc/health", "hvviewer", nil, nil)
		want(viewer, 200, "")
		if _, ok := issuesAt(viewer, "working_copy", nil, "/content/6"); ok {
			t.Fatal("restored grant did not recompute the target")
		}
	})

	t.Run("snapshot_health_is_isolated_from_current_drift", func(t *testing.T) {
		created := request("POST", "/projects/hvp/sites", "hvadmin", map[string]any{"name": "Health Center", "template": "help-center", "ownerUserId": "hvadmin"}, map[string]string{"Idempotency-Key": "hv-site-create-0001"})
		want(created, 201, "")
		site = created.body["siteId"].(string)
		source := request("GET", "/sites/"+site+"/sources", "hvadmin", nil, nil)
		want(source, 200, "")
		sources := map[string]any{"sources": []any{
			map[string]any{"kind": "space", "label": "Publish", "spaceId": "hvpublishspace", "collectionId": nil, "categoryId": nil, "apiDefinitionId": nil},
			map[string]any{"kind": "api_definition", "label": "Health API", "spaceId": nil, "collectionId": nil, "categoryId": nil, "apiDefinitionId": "hvapi"},
		}}
		want(request("PUT", "/sites/"+site+"/sources", "hvadmin", sources, map[string]string{"If-Match": source.etag}), 200, "")
		snapshot := request("POST", "/sites/"+site+"/publications", "hvadmin", map[string]any{}, map[string]string{"Idempotency-Key": "hv-snapshot-0001"})
		want(snapshot, 201, "")
		publication = snapshot.body["publicationId"].(string)
		manifestBefore := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication)
		queued := request("POST", "/sites/"+site+"/publications/"+publication+"/builds", "hvadmin", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": "hv-build-create-0001"})
		want(queued, 201, "")
		build = queued.body["buildId"].(string)
		var event worker.Event
		if err = pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, build).Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); err != nil {
			t.Fatal(err)
		}
		if err = worker.PublicationBuildHandler(pool, store)(ctx, event); err != nil {
			t.Fatal(err)
		}
		built := request("GET", "/sites/"+site+"/builds/"+build, "hvadmin", nil, nil)
		want(built, 200, "")
		if built.body["state"] != "succeeded" {
			t.Fatalf("build %s", built.raw)
		}
		comparison := request("GET", "/sites/"+site+"/builds/"+build+"/activation", "hvadmin", nil, nil)
		want(comparison, 200, "")
		activated := request("POST", "/sites/"+site+"/builds/"+build+"/activation", "hvadmin", map[string]any{"confirmed": true, "comparisonToken": comparison.body["comparisonToken"]}, map[string]string{"Idempotency-Key": "hv-activate-0001"})
		want(activated, 201, "")
		headBefore := scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site)
		readerBefore := request("GET", "/public/sites/"+site+"/publication", "", nil, nil)
		want(readerBefore, 200, "")
		publicationBefore := request("GET", "/sites/"+site+"/publications/"+publication+"/health", "hvadmin", nil, nil)
		want(publicationBefore, 200, "")
		if publicationBefore.body["status"] != "healthy" {
			t.Fatalf("initial snapshot health %s", publicationBefore.raw)
		}
		if summary := publicationBefore.body["summary"].(map[string]any); summary["references"] != float64(3) || summary["broken"] != float64(0) {
			t.Fatalf("snapshot summary %v", summary)
		}
		currentBefore := request("GET", "/documents/hvpublishdoc/health", "hvadmin", nil, nil)
		want(currentBefore, 200, "")
		if currentBefore.body["summary"].(map[string]any)["broken"] != float64(0) {
			t.Fatalf("current publication document was already broken %s", currentBefore.raw)
		}
		publishedCounts := map[string]int{
			"publications": count(`SELECT count(*) FROM publications WHERE site_id=$1`, site),
			"builds":       count(`SELECT count(*) FROM publication_builds WHERE site_id=$1`, site),
			"intents":      count(`SELECT count(*) FROM publication_build_intents WHERE site_id=$1`, site),
			"activation":   count(`SELECT count(*) FROM site_activation_heads WHERE site_id=$1`, site),
			"faqPayloads":  count(`SELECT count(*) FROM publication_faq_payloads WHERE publication_id=$1`, publication),
			"apiPayloads":  count(`SELECT count(*) FROM publication_api_payloads WHERE publication_id=$1`, publication),
		}
		// Product-path drift: archive the pinned document variant and the pinned
		// API definition, then re-read current and snapshot health.
		targetEditorial := request("GET", "/documents/hvtarget/editorial?locale=en", "hvadmin", nil, nil)
		want(targetEditorial, 200, "")
		want(request("POST", "/documents/hvtarget/editorial?locale=en", "hvadmin", map[string]any{"action": "archive", "revision": nil, "expectedApprovedRevision": 1}, map[string]string{"If-Match": targetEditorial.etag, "Idempotency-Key": "hv-doc-archive-0001"}), 200, "")
		apiBefore := request("GET", "/api-definitions/hvapi", "hvadmin", nil, nil)
		want(apiBefore, 200, "")
		want(request("POST", "/api-definitions/hvapi/archive", "hvadmin", nil, map[string]string{"If-Match": apiBefore.etag, "Idempotency-Key": "hv-api-archive-0001"}), 200, "")
		eventCount := count(`SELECT count(*) FROM outbox_events`)

		currentAfter := request("GET", "/documents/hvpublishdoc/health", "hvadmin", nil, nil)
		want(currentAfter, 200, "")
		summary := currentAfter.body["summary"].(map[string]any)
		if summary["broken"] != float64(4) {
			t.Fatalf("current drift not reported %s", currentAfter.raw)
		}
		if issue, ok := issuesAt(currentAfter, "working_copy", nil, "/content/1"); !ok || issue["reason"] != "target_archived" {
			t.Fatalf("archived document target %v %s", issue, currentAfter.raw)
		}
		if issue, ok := issuesAt(currentAfter, "working_copy", nil, "/content/3"); !ok || issue["reason"] != "target_archived" {
			t.Fatalf("archived api target %v %s", issue, currentAfter.raw)
		}
		publicationAfter := request("GET", "/sites/"+site+"/publications/"+publication+"/health", "hvadmin", nil, nil)
		want(publicationAfter, 200, "")
		if publicationAfter.body["status"] != "healthy" || !bytes.Equal(publicationBefore.raw, publicationAfter.raw) {
			t.Fatalf("snapshot health changed after current drift %s", publicationAfter.raw)
		}
		readerAfter := request("GET", "/public/sites/"+site+"/publication", "", nil, nil)
		want(readerAfter, 200, "")
		if !bytes.Equal(readerBefore.raw, readerAfter.raw) {
			t.Fatal("anonymous reader bytes changed")
		}
		if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifestBefore {
			t.Fatal("publication manifest was rewritten")
		}
		if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != headBefore {
			t.Fatal("activation head moved")
		}
		for name, before := range publishedCounts {
			var after int
			switch name {
			case "publications":
				after = count(`SELECT count(*) FROM publications WHERE site_id=$1`, site)
			case "builds":
				after = count(`SELECT count(*) FROM publication_builds WHERE site_id=$1`, site)
			case "intents":
				after = count(`SELECT count(*) FROM publication_build_intents WHERE site_id=$1`, site)
			case "activation":
				after = count(`SELECT count(*) FROM site_activation_heads WHERE site_id=$1`, site)
			case "faqPayloads":
				after = count(`SELECT count(*) FROM publication_faq_payloads WHERE publication_id=$1`, publication)
			case "apiPayloads":
				after = count(`SELECT count(*) FROM publication_api_payloads WHERE publication_id=$1`, publication)
			}
			if after != before {
				t.Fatalf("%s changed: %d -> %d", name, before, after)
			}
		}
		if count(`SELECT count(*) FROM outbox_events`) != eventCount {
			t.Fatal("health reads wrote Core events")
		}
	})

	t.Run("publication_health_authorization_and_errors", func(t *testing.T) {
		want(request("GET", "/sites/"+site+"/publications/"+publication+"/health", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", "/sites/"+site+"/publications/"+publication+"/health", "hveditor", nil, nil), 403, "FORBIDDEN")
		want(request("GET", "/sites/"+site+"/publications/missing/health", "hvadmin", nil, nil), 404, "NOT_FOUND")
		want(request("GET", "/sites/missing/publications/"+publication+"/health", "hvadmin", nil, nil), 404, "NOT_FOUND")
	})
}
