package server

// P4-T008: first-document closed loop and search joint acceptance (ADR-030,
// ADR-031, ADR-016/021/022/023/028). Real PostgreSQL, HTTP, RustFS, the real
// Worker build handler and the two real search consumers, plus a real
// Meilisearch started by scripts/core-integration.mjs. One narrative:
//
// create -> WorkingCopy save -> freeze exact Revision -> submit -> approve ->
// Site/sources -> immutable snapshot + authenticated preview -> Worker build ->
// explicit activation -> admin search (WorkingCopy and all editorial states)
// and anonymous reader search (only the active Publication) -> a later approval
// and second activation -> artifact rollback -> query-time permission trimming
// -> project/site rebuild -> explicit deactivation.
//
// The search engine is the production client, not a stub: hits come from the
// two physically isolated indexes written by worker.RouteCoreChange. The suite
// additionally asserts the denial family (401, masked 404, untouched 404,
// five-field problem bodies), that a WorkingCopy needle is never visible to
// readers, and that permission changes need no reindex.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestSearchJointIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS, Worker and Meilisearch")
	}
	endpoint := os.Getenv("DOCFABRIC_MEILISEARCH_URL")
	apiKey := os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY")
	if endpoint == "" || apiKey == "" {
		t.Fatal("P4-T008 joint acceptance requires the pinned Meilisearch from pnpm core:integration")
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
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: endpoint, APIKey: apiKey})
	if err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureAdminIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureReaderIndex(ctx); err != nil {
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
	exec(`INSERT INTO organizations(id,name) VALUES('sjorg','SearchJoint'),('sjother','Other');
 INSERT INTO users(id,display_name) VALUES('sjadmin','Admin'),('sjowner','Owner'),('sjviewer','Viewer'),('sjalien','Alien');
 INSERT INTO organization_memberships VALUES('sjorg','sjadmin','administrator'),('sjorg','sjowner','viewer'),('sjorg','sjviewer','viewer'),('sjother','sjalien','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('sjproj','sjorg','SearchJoint','en','sj0');
 INSERT INTO project_memberships VALUES('sjproj','sjadmin','administrator'),('sjproj','sjowner','viewer'),('sjproj','sjviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('sjspace','sjproj','Guides')`)
	tokens := map[string]string{}
	for _, user := range []string{"sjadmin", "sjowner", "sjviewer", "sjalien"} {
		token := "joint-search-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	buildHandler := worker.PublicationBuildHandler(pool, store)
	adminConsumer := worker.AdminSearchProjectionHandler(pool, engine, logger)
	readerConsumer := worker.ReaderSearchProjectionHandler(pool, engine, logger)
	route := worker.RouteCoreChange(buildHandler, adminConsumer, readerConsumer)
	// The real outbox consumer composition: the build handler plus the two
	// physically isolated search consumers. Direct dispatch replaces only the
	// claim loop's scheduling, never its semantics; processed_at is committed
	// after each handler succeeds, exactly like the Worker's claim transaction.
	processEvents := func() {
		t.Helper()
		for round := 0; round < 100; round++ {
			rows, e := pool.Query(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts
  FROM outbox_events WHERE project_id='sjproj' AND processed_at IS NULL ORDER BY id`)
			if e != nil {
				t.Fatal(e)
			}
			var events []worker.Event
			for rows.Next() {
				var event worker.Event
				if e = rows.Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); e != nil {
					rows.Close()
					t.Fatal(e)
				}
				events = append(events, event)
			}
			if e = rows.Err(); e != nil {
				rows.Close()
				t.Fatal(e)
			}
			rows.Close()
			if len(events) == 0 {
				return
			}
			for _, event := range events {
				if e = route(ctx, event); e != nil {
					t.Fatalf("worker consumer failed on %s/%s: %v", event.Type, event.AggregateID, e)
				}
				exec(`UPDATE outbox_events SET processed_at=clock_timestamp() WHERE id=$1`, event.ID)
			}
		}
		t.Fatal("outbox did not drain")
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorageAndSearch(pool, store, engine)))
	defer server.Close()
	keyCounter := 0
	request := func(user, method, path string, body any, headers map[string]string) (int, string, map[string]any) {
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
		if method == "POST" || method == "PUT" || method == "PATCH" {
			keyCounter++
			r.Header.Set("Idempotency-Key", fmt.Sprintf("search-joint-%04d-%s", keyCounter, strings.Repeat("k", keyCounter%8)))
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ = io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		route := strings.Split(path, "?")[0]
		operation := ""
		switch {
		case strings.Contains(route, "/search"):
			operation = "searchProject"
			if strings.Contains(route, "/public/sites/") {
				operation = "searchSite"
			}
		case strings.HasSuffix(route, "/publication/resources"):
			operation = "getPublicSitePublicationResource"
		case strings.HasSuffix(route, "/publication"):
			operation = "getPublicSitePublication"
		case strings.HasSuffix(route, "/deactivate"):
			operation = "deactivateSite"
		case strings.HasSuffix(route, "/sources/resolution"):
			operation = "resolveSiteSources"
		case strings.HasSuffix(route, "/sources"):
			operation = "getSiteSources"
			if method == "PUT" {
				operation = "replaceSiteSources"
			}
		case strings.HasSuffix(route, "/editorial"):
			operation = "getEditorial"
			if method == "POST" {
				operation = "applyEditorialAction"
			}
		case strings.HasSuffix(route, "/draft") && strings.Contains(route, "/documents/"):
			operation = "getWorkingCopy"
			if method == "PUT" {
				operation = "saveWorkingCopy"
			}
		case strings.HasSuffix(route, "/revisions"):
			operation = "createRevision"
		case strings.HasSuffix(route, "/documents"):
			operation = "createDocument"
		case strings.HasSuffix(route, "/activation"):
			operation = "getSiteActivationComparison"
			if method == "POST" {
				operation = "activateSitePublication"
			}
		case strings.HasSuffix(route, "/rollback"):
			operation = "getSiteRollbackComparison"
			if method == "POST" {
				operation = "rollbackSitePublication"
			}
		case strings.HasSuffix(route, "/previews"):
			operation = "createSitePreview"
			if method == "GET" {
				operation = "getSitePreviews"
			}
		case strings.Contains(route, "/previews/"):
			operation = "getSitePreview"
		case strings.HasSuffix(route, "/builds"):
			operation = "createPublicationBuild"
		case strings.Contains(route, "/builds/"):
			operation = "getPublicationBuild"
		case strings.HasSuffix(route, "/publications"):
			operation = "createSitePublication"
			if method == "GET" {
				operation = "listSitePublications"
			}
		case strings.Contains(route, "/publications/"):
			operation = "getSitePublication"
		case strings.HasSuffix(route, "/sites"):
			operation = "createSite"
		case strings.HasSuffix(route, "/draft") && strings.Contains(route, "/sites/"):
			operation = "saveSiteDraft"
		case strings.Contains(route, "/sites/"):
			operation = "getSite"
		case strings.Contains(route, "/spaces/"):
			operation = "getSpace"
		case strings.Contains(route, "/projects/"):
			operation = "getProject"
		}
		if operation != "" && response.StatusCode != 500 {
			captureHeaders := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				captureHeaders["etag"] = v
			}
			if v := response.Header.Get("WWW-Authenticate"); v != "" {
				captureHeaders["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{"suite": "search-joint", "operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": captureHeaders, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, response.Header.Get("ETag"), decoded
	}
	want := func(status int, body map[string]any, wantStatus int, code string) {
		t.Helper()
		if status != wantStatus || (code != "" && body["code"] != code) {
			t.Fatalf("want %d %s got %d %v", wantStatus, code, status, body)
		}
	}
	publicRequest := func(path string) (int, map[string]any) {
		t.Helper()
		response, e := http.Get(server.URL + "/api/v1" + path)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, e := io.ReadAll(response.Body)
		if e != nil {
			t.Fatal(e)
		}
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		routePath := strings.Split(path, "?")[0]
		operation := "getPublicSitePublication"
		if strings.HasSuffix(routePath, "/resources") {
			operation = "getPublicSitePublicationResource"
		}
		if strings.HasSuffix(routePath, "/search") {
			operation = "searchSite"
		}
		if response.StatusCode != 500 {
			capture, _ := json.Marshal(map[string]any{"suite": "search-joint", "operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, decoded
	}
	// The five-field problem shape is the only denial surface: no title,
	// snippet, highlight, facets or count may accompany a refusal. The five
	// keys are the frozen problem envelope (traceId included, detail absent).
	denialShape := func(body map[string]any) {
		t.Helper()
		keys := make([]string, 0, len(body))
		for key := range body {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if strings.Join(keys, ",") != "code,status,title,traceId,type" {
			t.Fatalf("denial body must be the five-field problem envelope, got %v", body)
		}
		for _, key := range []string{"items", "total", "facets", "highlights", "detail"} {
			if _, ok := body[key]; ok {
				t.Fatalf("denial body leaked %s: %v", key, body)
			}
		}
	}
	kdoc := func(text string) map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []map[string]any{
				{"type": "heading", "id": "sj-h1", "attrs": map[string]any{"level": 2}, "content": []map[string]any{{"type": "text", "text": "Closed Loop"}}},
				{"type": "paragraph", "id": "sj-p1", "content": []map[string]any{{"type": "text", "text": text}}},
			},
		}
	}
	const (
		// Distinct two-token queries: the engine's "last" matching strategy
		// treats the final token as optional, so a query sharing its prefix with
		// another revision could match the wrong family (observed in the first
		// real run). These queries never overlap token-wise.
		needleV1    = "quartz lantern"
		needleV2    = "saffron beacon"
		draftNeedle = "ember drift"
	)
	adminSearch := func(q string) map[string]any {
		t.Helper()
		status, _, body := request("sjadmin", "GET", "/projects/sjproj/search?q="+url.QueryEscape(q), nil, nil)
		want(status, body, 200, "")
		return body
	}
	assertTotal := func(body map[string]any, expected float64, label string) {
		t.Helper()
		if body["total"] != expected {
			t.Fatalf("%s: want total %v got %v (%v)", label, expected, body["total"], body)
		}
	}

	// ---- Create + WorkingCopy edit: the management surface sees the draft ---
	status, _, created := request("sjadmin", "POST", "/spaces/sjspace/documents", map[string]any{
		"locale": "en", "title": "Closed Loop Guide", "audience": "Public", "body": kdoc("closed-loop-needle-v1 quartz lantern marks the first revision"),
		"membership": map[string]any{"collectionIds": []string{}, "primaryCollectionId": nil},
	}, nil)
	want(status, created, 201, "")
	document := created["documentId"].(string)
	processEvents()
	draftBody := adminSearch(needleV1)
	assertTotal(draftBody, 1, "draft creation")
	draftProjection := draftBody["items"].([]any)[0].(map[string]any)
	if draftProjection["documentId"] != document || draftProjection["editorialState"] != "draft" {
		t.Fatalf("admin draft projection wrong: %v", draftProjection)
	}
	_, draftTag, draft := request("sjadmin", "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
	editedText := "closed-loop-needle-v1 quartz lantern marks the first revision edited by the author before review"
	status, _, saved := request("sjadmin", "PUT", "/documents/"+document+"/draft?locale=en", map[string]any{
		"expectedApprovedRevision":    draft["approvedRevision"],
		"title":                       "Closed Loop Guide",
		"audience":                    "Public",
		"applicableProductVersionIds": draft["applicableProductVersionIds"],
		"body":                        kdoc(editedText),
	}, map[string]string{"If-Match": draftTag})
	want(status, saved, 200, "")
	processEvents()
	editHit := adminSearch(needleV1)["items"].([]any)[0].(map[string]any)
	if !strings.Contains(editHit["bodySnippet"].(string), "edited by the author") {
		t.Fatalf("admin index did not follow the WorkingCopy edit: %v", editHit)
	}
	// The reader index must not exist for this site yet (no publication).
	if scalar(`SELECT count(*) FROM publications WHERE site_id='sjsite'`) != "0" {
		t.Fatal("no site should exist yet")
	}

	// ---- Freeze the exact revision, submit and approve ----------------------
	status, _, frozen := request("sjadmin", "POST", "/documents/"+document+"/revisions?locale=en", map[string]any{
		"expectedWorkingCopyVersion": saved["workingCopyVersion"],
		"expectedApprovedRevision":   saved["approvedRevision"],
	}, nil)
	want(status, frozen, 201, "")
	revision := frozen["revision"]
	_, editorialTag, state := request("sjadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
	status, _, submitted := request("sjadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
		"action": "submit", "revision": revision, "expectedApprovedRevision": state["approvedRevision"],
	}, map[string]string{"If-Match": editorialTag})
	want(status, submitted, 200, "")
	_, editorialTag2, state2 := request("sjadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
	status, _, approved := request("sjadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
		"action": "approve", "revision": revision, "expectedApprovedRevision": state2["approvedRevision"], "reason": "search joint acceptance",
	}, map[string]string{"If-Match": editorialTag2})
	want(status, approved, 200, "")
	processEvents()
	approvedHit := adminSearch(needleV1)["items"].([]any)[0].(map[string]any)
	if approvedHit["editorialState"] != "approved" || approvedHit["approvedRevision"] != float64(1) {
		t.Fatalf("admin approval projection wrong: %v", approvedHit)
	}
	if approvedHit["title"] != "Closed Loop Guide" {
		t.Fatalf("admin title drifted: %v", approvedHit["title"])
	}

	// ---- A later WorkingCopy edit stays management-only --------------------
	_, draftTag2, draft2 := request("sjadmin", "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
	status, _, savedDraft := request("sjadmin", "PUT", "/documents/"+document+"/draft?locale=en", map[string]any{
		"expectedApprovedRevision":    draft2["approvedRevision"],
		"title":                       "Closed Loop Guide",
		"audience":                    "Public",
		"applicableProductVersionIds": draft2["applicableProductVersionIds"],
		"body":                        kdoc("unpublished-draft-needle ember drift stays in the editing room"),
	}, map[string]string{"If-Match": draftTag2})
	want(status, savedDraft, 200, "")
	processEvents()
	draftHit := adminSearch(draftNeedle)
	assertTotal(draftHit, 1, "admin draft needle")
	hit := draftHit["items"].([]any)[0].(map[string]any)
	if hit["editorialState"] != "approved" || hit["approvedRevision"] != float64(1) {
		t.Fatalf("unpublished draft changed the approval pointer: %v", hit)
	}
	// The frozen snapshot below must not contain the unpublished draft text.

	// ---- Site, sources, snapshot and authenticated preview -----------------
	status, _, createdSite := request("sjadmin", "POST", "/projects/sjproj/sites", map[string]any{
		"name": "Search Joint Center", "template": "help-center", "ownerUserId": "sjowner",
	}, nil)
	want(status, createdSite, 201, "")
	site := createdSite["siteId"].(string)
	base := "/sites/" + site
	_, siteTag, siteRead := request("sjadmin", "GET", base, nil, nil)
	siteDraft := siteRead["draft"].(map[string]any)
	siteDraft["enabledLocales"] = []string{"en"}
	siteDraft["missingLocalePolicy"] = "hide"
	siteDraft["fallbackLocale"] = nil
	status, _, savedSite := request("sjadmin", "PUT", base+"/draft", siteDraft, map[string]string{"If-Match": siteTag})
	want(status, savedSite, 200, "")
	_, sourcesTag, _ := request("sjadmin", "GET", base+"/sources", nil, nil)
	status, _, sources := request("sjadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "Guides", "spaceId": "sjspace", "collectionId": nil},
	}}, map[string]string{"If-Match": sourcesTag})
	want(status, sources, 200, "")
	status, _, snapshot := request("sjadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot, 201, "")
	publication1 := snapshot["publicationId"].(string)
	manifest1 := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication1)
	if !strings.Contains(manifest1, needleV1) || strings.Contains(manifest1, draftNeedle) {
		t.Fatal("snapshot did not pin the exact approved revision")
	}
	status, _, preview := request("sjowner", "POST", base+"/previews", map[string]any{}, nil)
	want(status, preview, 201, "")
	previewDocuments := preview["snapshot"].(map[string]any)["manifest"].(map[string]any)["documents"].([]any)
	sawRevision := false
	for _, item := range previewDocuments {
		entry := item.(map[string]any)
		if entry["documentId"] != document {
			continue
		}
		sawRevision = true
		if entry["revision"] != float64(1) || entry["title"] != "Closed Loop Guide" {
			t.Fatalf("preview pin wrong: %v", entry)
		}
	}
	if !sawRevision {
		t.Fatal("preview lost the first document")
	}
	processEvents()
	// The candidate snapshot/preview events are classified candidates: no
	// reader document may exist before an explicit activation.
	if keys, e := engine.ListReaderSiteKeys(ctx, site); e != nil {
		t.Fatal(e)
	} else if len(keys) != 0 {
		t.Fatalf("unactivated candidate produced reader documents: %v", keys)
	}

	// ---- Build, then refuse readers until the explicit activation ----------
	status, _, queued := request("sjowner", "POST", base+"/publications/"+publication1+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued, 201, "")
	build1 := queued["buildId"].(string)
	processEvents()
	status, _, built := request("sjadmin", "GET", base+"/builds/"+build1, nil, nil)
	want(status, built, 200, "")
	if built["state"] != "succeeded" {
		t.Fatalf("build one not succeeded: %v", built)
	}
	if status, body := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV1)); status != 404 {
		t.Fatalf("unactivated reader search admitted: %d %v", status, body)
	} else {
		denialShape(body)
	}
	if status, body := publicRequest("/public/sites/" + site + "/publication"); status != 404 {
		t.Fatalf("unactivated public read admitted: %d %v", status, body)
	}

	// ---- Explicit activation switches both surfaces atomically -------------
	status, _, comparison := request("sjadmin", "GET", base+"/builds/"+build1+"/activation", nil, nil)
	want(status, comparison, 200, "")
	status, _, viewerActivate := request("sjviewer", "POST", base+"/builds/"+build1+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, viewerActivate, 403, "FORBIDDEN")
	status, _, activated := request("sjadmin", "POST", base+"/builds/"+build1+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, activated, 201, "")
	processEvents()
	status, publicHead := publicRequest("/public/sites/" + site + "/publication")
	want(status, publicHead, 200, "")
	if publicHead["publicationId"] != publication1 || publicHead["buildId"] != build1 {
		t.Fatalf("public head not activated exactly: %v", publicHead)
	}
	status, readerBody := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV1))
	want(status, readerBody, 200, "")
	assertTotal(readerBody, 1, "reader first revision")
	readerHit := readerBody["items"].([]any)[0].(map[string]any)
	if readerHit["documentId"] != document || readerHit["revision"] != float64(1) || readerHit["title"] != "Closed Loop Guide" {
		t.Fatalf("reader hit drifted off the snapshot: %v", readerHit)
	}
	if !strings.Contains(readerHit["bodySnippet"].(string), "edited by the author") {
		t.Fatalf("reader body did not come from the frozen revision: %v", readerHit)
	}
	for _, inner := range []string{"siteId", "publicationId", "documentKey", "indexId", "editorialState"} {
		if _, ok := readerHit[inner]; ok {
			t.Fatalf("reader hit leaked internal identity %s: %v", inner, readerHit)
		}
	}
	// Cross-face isolation: the same unpublished draft needle is visible to
	// management and invisible to readers.
	assertTotal(adminSearch(draftNeedle), 1, "admin draft needle after activation")
	status, readerDraft := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(draftNeedle))
	want(status, readerDraft, 200, "")
	assertTotal(readerDraft, 0, "reader draft needle")

	// ---- Second approval + second activation: no mixed revisions -----------
	_, draftTag3, draft3 := request("sjadmin", "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
	status, _, saved2 := request("sjadmin", "PUT", "/documents/"+document+"/draft?locale=en", map[string]any{
		"expectedApprovedRevision":    draft3["approvedRevision"],
		"title":                       "Closed Loop Guide v2",
		"audience":                    "Public",
		"applicableProductVersionIds": draft3["applicableProductVersionIds"],
		"body":                        kdoc("closed-loop-needle-v2 saffron beacon marks the second revision"),
	}, map[string]string{"If-Match": draftTag3})
	want(status, saved2, 200, "")
	status, _, frozen2 := request("sjadmin", "POST", "/documents/"+document+"/revisions?locale=en", map[string]any{
		"expectedWorkingCopyVersion": saved2["workingCopyVersion"],
		"expectedApprovedRevision":   saved2["approvedRevision"],
	}, nil)
	want(status, frozen2, 201, "")
	revision2 := frozen2["revision"]
	_, reviewTag, reviewState := request("sjadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
	status, _, submitted2 := request("sjadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
		"action": "submit", "revision": revision2, "expectedApprovedRevision": reviewState["approvedRevision"],
	}, map[string]string{"If-Match": reviewTag})
	want(status, submitted2, 200, "")
	_, reviewTag2, reviewState2 := request("sjadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
	status, _, approved2 := request("sjadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
		"action": "approve", "revision": revision2, "expectedApprovedRevision": reviewState2["approvedRevision"], "reason": "search joint acceptance cycle two",
	}, map[string]string{"If-Match": reviewTag2})
	want(status, approved2, 200, "")
	processEvents()
	assertTotal(adminSearch(needleV2), 1, "admin second revision")
	status, _, snapshot2 := request("sjadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot2, 201, "")
	publication2 := snapshot2["publicationId"].(string)
	if manifest := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication2); !strings.Contains(manifest, needleV2) {
		t.Fatal("second snapshot lost the new revision")
	}
	status, _, queued2 := request("sjowner", "POST", base+"/publications/"+publication2+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued2, 201, "")
	build2 := queued2["buildId"].(string)
	processEvents()
	// Head still points at cycle one: readers must not see the unactivated
	// second candidate even though the approval already exists.
	if status, body := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV2)); status != 200 {
		t.Fatalf("reader search failed before cycle two activation: %d %v", status, body)
	} else {
		assertTotal(body, 0, "reader second revision before activation")
	}
	status, readerOld := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV1))
	want(status, readerOld, 200, "")
	assertTotal(readerOld, 1, "reader first revision before activation")
	status, _, comparison2 := request("sjadmin", "GET", base+"/builds/"+build2+"/activation", nil, nil)
	want(status, comparison2, 200, "")
	status, _, activated2 := request("sjadmin", "POST", base+"/builds/"+build2+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison2["comparisonToken"],
	}, nil)
	want(status, activated2, 201, "")
	processEvents()
	status, readerNew := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV2))
	want(status, readerNew, 200, "")
	assertTotal(readerNew, 1, "reader second revision")
	readerNewHit := readerNew["items"].([]any)[0].(map[string]any)
	if readerNewHit["revision"] != float64(2) || readerNewHit["title"] != "Closed Loop Guide v2" {
		t.Fatalf("reader cycle two hit wrong: %v", readerNewHit)
	}
	status, readerGone := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV1))
	want(status, readerGone, 200, "")
	assertTotal(readerGone, 0, "reader first revision after switch")

	// ---- Rollback reuses the historical artifact and rebinds queries --------
	status, _, rollbackCompare := request("sjadmin", "GET", base+"/builds/"+build1+"/rollback", nil, nil)
	want(status, rollbackCompare, 200, "")
	status, _, rolled := request("sjadmin", "POST", base+"/builds/"+build1+"/rollback", map[string]any{
		"comparisonToken": rollbackCompare["comparisonToken"], "confirmed": true,
		"policyConfirmed": true, "reason": "search joint acceptance rollback",
	}, nil)
	want(status, rolled, 201, "")
	processEvents()
	if pub, build := scalar(`SELECT coalesce(current_publication_id::text,'') FROM sites WHERE id=$1`, site),
		scalar(`SELECT coalesce(build_id::text,'') FROM site_activation_heads WHERE site_id=$1`, site); pub != publication1 || build != build1 {
		t.Fatalf("rollback did not restore the exact head: %s %s", pub, build)
	}
	status, readerRolled := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV1))
	want(status, readerRolled, 200, "")
	assertTotal(readerRolled, 1, "reader rolled back revision")
	status, readerRolledNew := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV2))
	want(status, readerRolledNew, 200, "")
	assertTotal(readerRolledNew, 0, "reader second revision after rollback")
	// Management indexes the current editorial truth, not the serving head.
	assertTotal(adminSearch(needleV2), 1, "admin second revision after rollback")

	// ---- Permissions resolve at query time, with no reindex ----------------
	if status, _, body := request("", "GET", "/projects/sjproj/search?q="+url.QueryEscape(needleV2), nil, nil); status != 401 {
		t.Fatalf("unauthenticated search admitted: %d %v", status, body)
	} else {
		denialShape(body)
	}
	if status, _, body := request("sjalien", "GET", "/projects/sjproj/search?q="+url.QueryEscape(needleV2), nil, nil); status != 404 {
		t.Fatalf("cross-organization search not masked: %d %v", status, body)
	} else {
		denialShape(body)
	}
	viewerBody := func() map[string]any {
		t.Helper()
		status, _, body := request("sjviewer", "GET", "/projects/sjproj/search?q="+url.QueryEscape(needleV2), nil, nil)
		want(status, body, 200, "")
		return body
	}
	adminKey := func() string {
		t.Helper()
		body := adminSearch(needleV2)
		if body["total"] != float64(1) {
			t.Fatalf("admin search lost the document: %v", body)
		}
		return body["items"].([]any)[0].(map[string]any)["documentKey"].(string)
	}
	identity := adminKey()
	assertTotal(viewerBody(), 1, "viewer with inherited Space access")
	// Restricting the Space without a grant is a query-time decision: the
	// index is untouched and the same index answers with an empty, zeroed
	// scope. This mode change emits no Core event (0006 listens to grants).
	exec(`UPDATE spaces SET permission_mode='restricted' WHERE id='sjspace'`)
	emptyViewer := viewerBody()
	assertTotal(emptyViewer, 0, "viewer after restriction")
	if len(emptyViewer["items"].([]any)) != 0 {
		t.Fatalf("restricted viewer received items: %v", emptyViewer)
	}
	for _, name := range []string{"kinds", "editorialStates", "locales", "spaces"} {
		facets := emptyViewer["facets"].(map[string]any)[name].(map[string]any)
		for key, value := range facets {
			if value != float64(0) {
				t.Fatalf("restricted viewer facet %s/%s leaked %v", name, key, value)
			}
		}
	}
	if adminKey() != identity {
		t.Fatal("restriction changed the administrator's indexed identity")
	}
	exec(`INSERT INTO space_role_grants(space_id,user_id,role) VALUES('sjspace','sjviewer','editor')`)
	assertTotal(viewerBody(), 1, "viewer after explicit grant")
	restored := adminKey()
	if restored != identity {
		t.Fatal("grant changed the indexed document identity")
	}

	// ---- Rebuild: idempotent convergence, stale keys removed ---------------
	// A stale reader-family document (the rolled-back Publication) must be
	// deleted by the site rebuild; the admin index must not be touched.
	if e := engine.AddReaderDocuments(ctx, []search.ReaderDocument{{
		Schema: "search-projection", Version: 1, Projection: "reader",
		DocumentKey: search.ReaderDocumentKeyFormat(site, publication2, document, "en"),
		IndexID:     search.ReaderIndexKeyFormat(site, publication2, document, "en"),
		Kind:        "document", SiteID: site, PublicationID: publication2,
		DocumentID: document, Revision: 2, Locale: "en", ActualLocale: "en",
		Title: "stale second revision", BodyText: needleV2, Route: "/stale", Audience: "Public",
	}}); e != nil {
		t.Fatal(e)
	}
	servedPublication, written, deleted, e := search.ReconcileSite(ctx, pool, engine, site)
	if e != nil {
		t.Fatal(e)
	}
	if servedPublication != publication1 {
		t.Fatalf("site rebuild bound the wrong head: %s", servedPublication)
	}
	if len(written) == 0 || len(deleted) != 1 {
		t.Fatalf("site rebuild did not remove exactly the stale family: written=%v deleted=%v", written, deleted)
	}
	if _, written2, deleted2, e := search.ReconcileSite(ctx, pool, engine, site); e != nil {
		t.Fatal(e)
	} else if len(deleted2) != 0 || len(written2) != len(written) {
		t.Fatalf("site rebuild not idempotent: written=%v deleted=%v", written2, deleted2)
	}
	// A stale admin key (a locale the truth no longer serves) is deleted; the
	// second run converges with zero deletions.
	if e := engine.AddAdminDocuments(ctx, []search.AdminDocument{{
		Schema: "search-projection", Version: 1, Projection: "admin",
		DocumentKey: search.DocumentKeyFormat("sjproj", document, "zz"),
		IndexID:     search.IndexKeyFormat("sjproj", document, "zz"),
		Kind:        "document", ProjectID: "sjproj", SpaceID: "sjspace", DocumentID: document,
		Locale: "zz", EditorialState: "draft", WorkingCopyVersion: "stale", Title: "stale",
		BodyText: "stale", Audience: "Public", ApplicableProductVersion: []string{}, UpdatedAt: "2026-11-07T00:00:00.000000Z",
	}}); e != nil {
		t.Fatal(e)
	}
	adminWritten, adminDeleted, e := search.ReconcileProject(ctx, pool, engine, "sjproj")
	if e != nil {
		t.Fatal(e)
	}
	if len(adminWritten) == 0 || len(adminDeleted) != 1 {
		t.Fatalf("project rebuild did not remove exactly the stale key: written=%v deleted=%v", adminWritten, adminDeleted)
	}
	if adminWritten2, adminDeleted2, e := search.ReconcileProject(ctx, pool, engine, "sjproj"); e != nil {
		t.Fatal(e)
	} else if len(adminDeleted2) != 0 || len(adminWritten2) != len(adminWritten) {
		t.Fatalf("project rebuild not idempotent: written=%v deleted=%v", adminWritten2, adminDeleted2)
	}
	// The closed-loop content survived both rebuilds.
	assertTotal(adminSearch(needleV2), 1, "admin after rebuild")
	status, readerAfterRebuild := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV1))
	want(status, readerAfterRebuild, 200, "")
	assertTotal(readerAfterRebuild, 1, "reader after rebuild")

	// ---- Explicit deactivation pauses readers ahead of the index -----------
	status, _, deactivated := request("sjadmin", "POST", base+"/deactivate", map[string]any{
		"confirmed": true, "reason": "search joint acceptance shutdown",
	}, nil)
	want(status, deactivated, 201, "")
	if status, body := publicRequest("/public/sites/" + site + "/search?q=" + url.QueryEscape(needleV1)); status != 404 {
		t.Fatalf("deactivated site search admitted: %d %v", status, body)
	} else {
		denialShape(body)
	}
	processEvents()
	if keys, e := engine.ListReaderSiteKeys(ctx, site); e != nil {
		t.Fatal(e)
	} else if len(keys) != 0 {
		t.Fatalf("deactivation left the reader family behind: %v", keys)
	}
	assertTotal(adminSearch(needleV2), 1, "admin after deactivation")
}
