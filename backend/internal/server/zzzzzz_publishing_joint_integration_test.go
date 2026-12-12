package server

// P3-T014: one connected publishing joint-acceptance journey (ADR-003/007/016/
// 021/022/023/024/025/026/027/028/029). Real PostgreSQL, HTTP, RustFS and the
// real Worker build handler walk editorially approved documents into a public
// site: source resolution -> audience-risk gate -> immutable snapshot ->
// authenticated preview -> Worker build (one injected failure never touches the
// live head; explicit retry succeeds) -> explicit activation -> anonymous
// reader -> exact-revision freeze under a later approval and a default-version
// switch -> escalation re-confirmation -> second activation -> artifact
// rollback -> Space-archive exclusion -> Project archive keeps serving ->
// explicit deactivation pausing readers ahead of any storage access.
// Permissions (viewer 403, non-admin owner admission versus admin-only risk
// confirmation, outsider masking, anonymous handling) are runtime assertions.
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
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestPublishingJointIntegration(t *testing.T) {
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
	// Identities: a Project administrator, a non-admin Site owner (Project
	// viewer), a plain Project viewer and an administrator of a different
	// Organization whose reads must stay masked.
	exec(`INSERT INTO organizations(id,name) VALUES('pjorg','Joint'),('pjother','Other');
 INSERT INTO users(id,display_name) VALUES('pjadmin','Admin'),('pjowner','Owner'),('pjviewer','Viewer'),('pjalien','Alien');
 INSERT INTO organization_memberships VALUES('pjorg','pjadmin','administrator'),('pjorg','pjowner','viewer'),('pjorg','pjviewer','viewer'),('pjother','pjalien','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('pjproj','pjorg','Joint','en','pj0');
 INSERT INTO project_memberships VALUES('pjproj','pjadmin','administrator'),('pjproj','pjowner','viewer'),('pjproj','pjviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('pjspace','pjproj','Guides'),('pjarch','pjproj','Boundary');
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('pjasset','pjproj','Diagram','joint alt')`)
	png := []byte("joint acceptance pinned resource v1")
	pngHash := sha256.Sum256(png)
	pngKey := store.Key("publishing-joint/source-v1")
	if err = store.Put(ctx, pngKey, png, "image/png"); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('pjasset',1,$1,'image/png',$2,$3)`,
		pngKey, len(png), hex.EncodeToString(pngHash[:]))
	tokens := map[string]string{}
	for _, user := range []string{"pjadmin", "pjowner", "pjviewer", "pjalien"} {
		token := "joint-pub-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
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
			r.Header.Set("Idempotency-Key", fmt.Sprintf("publishing-joint-%04d-%s", keyCounter, strings.Repeat("k", keyCounter%8)))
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
		case strings.HasPrefix(route, "/organizations/"):
			operation = "getOrganizationProfile"
			if method == "PATCH" {
				operation = "updateOrganizationProfile"
			}
		case strings.HasSuffix(route, "/publication/resources"):
			operation = "getPublicSitePublicationResource"
		case strings.HasSuffix(route, "/publication"):
			operation = "getPublicSitePublication"
		case strings.HasSuffix(route, "/deactivate"):
			operation = "deactivateSite"
		case strings.HasSuffix(route, "/audience-risk"):
			operation = "getSiteAudienceRisk"
			if method == "POST" {
				operation = "confirmSiteAudienceRisk"
			}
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
		case strings.HasSuffix(route, "/revisions") && strings.Contains(route, "/documents/"):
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
		case strings.HasSuffix(route, "/history"):
			operation = "listSitePublicationHistory"
		case strings.HasSuffix(route, "/previews") && strings.Contains(route, "/sites/"):
			operation = "getSitePreviews"
			if method == "POST" {
				operation = "createSitePreview"
			}
		case strings.Contains(route, "/previews/"):
			operation = "getSitePreview"
		case strings.HasSuffix(route, "/content"):
			operation = "getPublicationBuildContent"
		case strings.HasSuffix(route, "/builds"):
			operation = "listPublicationBuilds"
			if method == "POST" {
				operation = "createPublicationBuild"
			}
		case strings.Contains(route, "/builds/"):
			operation = "getPublicationBuild"
		case strings.HasSuffix(route, "/publications"):
			operation = "listSitePublications"
			if method == "POST" {
				operation = "createSitePublication"
			}
		case strings.Contains(route, "/publications/"):
			operation = "getSitePublication"
		case strings.HasSuffix(route, "/archive") && strings.Contains(route, "/spaces/"):
			operation = "archiveSpace"
		case strings.HasSuffix(route, "/archive"):
			operation = "archiveProject"
		case strings.HasSuffix(route, "/sites"):
			operation = "createSite"
		case strings.HasSuffix(route, "/draft") && strings.Contains(route, "/sites/"):
			operation = "saveSiteDraft"
		case strings.Contains(route, "/sites/"):
			operation = "getSite"
		case strings.HasSuffix(route, "/projects") || strings.Contains(route, "/projects/"):
			operation = "getProject"
			if method == "PATCH" {
				operation = "updateProject"
			}
		}
		if operation != "" && response.StatusCode != 500 {
			captureHeaders := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				captureHeaders["etag"] = v
			}
			capture, _ := json.Marshal(map[string]any{"suite": "publishing-joint", "operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": captureHeaders, "body": decoded}})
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
		operation := "getPublicSitePublication"
		if strings.HasSuffix(strings.Split(path, "?")[0], "/resources") {
			operation = "getPublicSitePublicationResource"
		}
		if response.StatusCode != 500 {
			captureHeaders := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if etag := response.Header.Get("ETag"); etag != "" {
				captureHeaders["etag"] = etag
			}
			capture, _ := json.Marshal(map[string]any{"suite": "publishing-joint", "operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": captureHeaders, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, decoded
	}
	handler := worker.PublicationBuildHandler(pool, store)
	runBuild := func(id string) error {
		t.Helper()
		var e worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).Scan(&e.ID, &e.ProjectID, &e.Type, &e.AggregateID, &e.Payload, &e.OccurredAt, &e.AvailableAt, &e.Attempts); err != nil {
			t.Fatal(err)
		}
		return handler(ctx, e)
	}
	kdoc := func(text string) map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []map[string]any{
				{"type": "paragraph", "id": "b-f7a763ed-8017-46cf-a6e6-e5598cf3f2aa", "content": []map[string]any{{"type": "text", "text": text}}},
				{"type": "image", "id": "b_01234567abcd", "attrs": map[string]any{"assetId": "pjasset", "altText": "joint override"}},
			},
		}
	}
	// The real editorial loop: create -> save -> freeze the exact revision ->
	// submit -> approve. Approval grants publishing eligibility, never release.
	// approveRevision saves the given text as the next draft, freezes it and
	// walks submit + approve over the real editorial API.
	approveRevision := func(document, text string) string {
		t.Helper()
		_, draftTag, draft := request("pjadmin", "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
		saved, _, savedBody := request("pjadmin", "PUT", "/documents/"+document+"/draft?locale=en", map[string]any{
			"expectedApprovedRevision": draft["approvedRevision"],
			"title":                    draft["title"],
			"audience":                 draft["audience"],
			"body":                     kdoc(text),
		}, map[string]string{"If-Match": draftTag})
		want(saved, savedBody, 200, "")
		status, _, frozen := request("pjadmin", "POST", "/documents/"+document+"/revisions?locale=en", map[string]any{
			"expectedWorkingCopyVersion": savedBody["workingCopyVersion"],
			"expectedApprovedRevision":   savedBody["approvedRevision"],
		}, nil)
		want(status, frozen, 201, "")
		revision := frozen["revision"]
		_, editorialTag, state := request("pjadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
		if state["editorialState"] != "draft" && state["editorialState"] != "approved" {
			t.Fatalf("freeze changed editorial state: %v", state)
		}
		status, _, submitted := request("pjadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
			"action": "submit", "revision": revision, "expectedApprovedRevision": state["approvedRevision"],
		}, map[string]string{"If-Match": editorialTag})
		want(status, submitted, 200, "")
		_, editorialTag2, state2 := request("pjadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
		if state2["editorialState"] != "in_review" {
			t.Fatalf("submit did not open review: %v", state2)
		}
		status, _, approved := request("pjadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
			"action": "approve", "revision": revision, "expectedApprovedRevision": state2["approvedRevision"], "reason": "joint acceptance",
		}, map[string]string{"If-Match": editorialTag2})
		want(status, approved, 200, "")
		return document
	}
	publishDoc := func(space, title, audience, text string) string {
		t.Helper()
		status, _, created := request("pjadmin", "POST", "/spaces/"+space+"/documents", map[string]any{
			"locale": "en", "title": title, "audience": audience, "body": kdoc(text),
		}, nil)
		want(status, created, 201, "")
		document := created["documentId"].(string)
		return approveRevision(document, text)
	}
	// P2-T072: retain an old Base64url document identity (including mixed case
	// and separators) and edit it through the same API as newly created IDs.
	const docCustomer = "d_Legacy-_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345678"
	customerText := "classified content for confirmed audiences"
	customerBody, err := json.Marshal(kdoc(customerText))
	if err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES($1,'pjproj','pjspace','legacy-meta')`, docCustomer)
	exec(`INSERT INTO document_variants(document_id,locale,editorial_state) VALUES($1,'en','draft')`, docCustomer)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
		VALUES($1,'en','legacy-draft','Customer guide','Customer',$2::jsonb)`, docCustomer, customerBody)
	docPublic := publishDoc("pjspace", "Public guide", "Public", "joint acceptance revision one text")
	approveRevision(docCustomer, customerText)
	docBoundary := publishDoc("pjarch", "Boundary guide", "Public", "content in the later-archived Space")
	shortDocumentID := regexp.MustCompile(`^d_[0-9a-hjkmnp-tv-z]{16}$`)
	if !shortDocumentID.MatchString(docPublic) || !shortDocumentID.MatchString(docBoundary) {
		t.Fatalf("new document IDs do not match the short format: %q, %q", docPublic, docBoundary)
	}
	if got := scalar(`SELECT string_agg(id, ',' ORDER BY id COLLATE "C") FROM documents WHERE id IN ($1,$2)`, docPublic, docBoundary); got != docPublic+","+docBoundary {
		t.Fatalf("short IDs sorted in creation order expected, got %q", got)
	}

	// ---- Site, sources, resolution and the frozen admission matrix ---------
	status, _, created := request("pjadmin", "POST", "/projects/pjproj/sites", map[string]any{
		"name": "Joint Help Center", "template": "help-center", "ownerUserId": "pjowner",
	}, nil)
	want(status, created, 201, "")
	site := created["siteId"].(string)
	base := "/sites/" + site
	_, siteTag, siteRead := request("pjadmin", "GET", base, nil, nil)
	draft := siteRead["draft"].(map[string]any)
	draft["enabledLocales"] = []string{"en"}
	draft["missingLocalePolicy"] = "hide"
	status, _, saved := request("pjadmin", "PUT", base+"/draft", draft, map[string]string{"If-Match": siteTag})
	want(status, saved, 200, "")
	_, sourcesTag, _ := request("pjadmin", "GET", base+"/sources", nil, nil)
	status, _, replaced := request("pjadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "Guides", "spaceId": "pjspace", "rootNodeId": nil},
		{"kind": "space", "label": "Boundary", "spaceId": "pjarch", "rootNodeId": nil},
	}}, map[string]string{"If-Match": sourcesTag})
	want(status, replaced, 200, "")
	// Sources reads admit the current owner; a plain viewer is refused and an
	// administrator of another Organization sees only a masked 404.
	status, _, resolution := request("pjowner", "GET", base+"/sources/resolution", nil, nil)
	want(status, resolution, 200, "")
	status, _, _ = request("pjviewer", "GET", base+"/sources/resolution", nil, nil)
	if status != 403 {
		t.Fatalf("viewer resolution admitted: %d", status)
	}
	status, _, _ = request("pjalien", "GET", base+"/sources", nil, nil)
	if status != 404 {
		t.Fatalf("alien read not masked: %d", status)
	}
	if resolution["dedupedCandidates"] != float64(3) || resolution["rawReferences"] != float64(3) {
		t.Fatalf("dedup wrong: %v", resolution)
	}
	locale := resolution["locales"].([]any)[0].(map[string]any)
	if locale["target"] != "en" || locale["usable"] != float64(3) {
		t.Fatalf("funnel counts wrong: %v", locale)
	}
	resolutionSnapshot := resolution

	// ---- Audience gate: unconfirmed risk never publishes -------------------
	status, _, gate := request("pjadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, gate, 422, "VALIDATION_FAILED")
	if scalar(`SELECT count(*) FROM publications WHERE site_id=$1`, site) != "0" {
		t.Fatal("rejected generation left rows")
	}
	status, _, risk := request("pjowner", "GET", base+"/audience-risk", nil, nil)
	want(status, risk, 200, "")
	flagged := risk["flagged"].([]any)
	if len(flagged) != 1 {
		t.Fatalf("exposure report wrong: %v", risk)
	}
	if exposure := flagged[0].(map[string]any); exposure["documentId"] != docCustomer || exposure["audience"] != "Customer" {
		t.Fatalf("exposure pair wrong: %v", exposure)
	}
	status, _, _ = request("pjviewer", "GET", base+"/audience-risk", nil, nil)
	if status != 403 {
		t.Fatalf("viewer risk read admitted: %d", status)
	}
	status, _, ownerConfirm := request("pjowner", "POST", base+"/audience-risk", map[string]any{
		"covered": []map[string]any{{"documentId": docCustomer, "audience": "Customer"}},
	}, nil)
	want(status, ownerConfirm, 403, "FORBIDDEN")
	status, _, wrongSet := request("pjadmin", "POST", base+"/audience-risk", map[string]any{
		"covered": []map[string]any{{"documentId": docPublic, "audience": "Public"}},
	}, nil)
	want(status, wrongSet, 422, "VALIDATION_FAILED")
	status, _, confirmed := request("pjadmin", "POST", base+"/audience-risk", map[string]any{
		"covered": []map[string]any{{"documentId": docCustomer, "audience": "Customer"}},
	}, nil)
	want(status, confirmed, 201, "")

	// ---- Immutable snapshot + authenticated preview of the same funnel ------
	status, _, snapshot := request("pjadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot, 201, "")
	publication := snapshot["publicationId"].(string)
	manifest1 := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication)
	if !strings.Contains(manifest1, docCustomer) || !strings.Contains(manifest1, docBoundary) || !strings.Contains(manifest1, docPublic) {
		t.Fatal("manifest must pin old and new document IDs together")
	}
	status, _, deniedSnapshot := request("pjviewer", "POST", base+"/publications", map[string]any{}, nil)
	want(status, deniedSnapshot, 403, "FORBIDDEN")
	status, _, detail := request("pjowner", "GET", base+"/publications/"+publication, nil, nil)
	want(status, detail, 200, "")
	status, _, preview := request("pjowner", "POST", base+"/previews", map[string]any{}, nil)
	want(status, preview, 201, "")
	if preview["stale"] != false {
		t.Fatalf("fresh preview reported stale: %v", preview)
	}
	previewSnapshot := preview["snapshot"].(map[string]any)
	previewDocuments := previewSnapshot["manifest"].(map[string]any)["documents"].([]any)
	sawCustomer := false
	for _, item := range previewDocuments {
		if item.(map[string]any)["documentId"] == docCustomer {
			sawCustomer = true
		}
	}
	if !sawCustomer {
		t.Fatal("preview manifest lost the confirmed document")
	}
	status, _, previews := request("pjadmin", "GET", base+"/previews", nil, nil)
	want(status, previews, 200, "")
	status, _, _ = request("pjviewer", "GET", base+"/previews", nil, nil)
	if status != 403 {
		t.Fatalf("viewer preview list admitted: %d", status)
	}

	// ---- Build cycle one: real Worker packaging the frozen snapshot --------
	head := func() (string, string) {
		t.Helper()
		return scalar(`SELECT coalesce(current_publication_id::text,'') FROM sites WHERE id=$1`, site),
			scalar(`SELECT coalesce(build_id::text,'') FROM site_activation_heads WHERE site_id=$1`, site)
	}
	status, _, _ = request("pjviewer", "POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	if status != 403 {
		t.Fatalf("viewer build admitted: %d", status)
	}
	status, _, queued := request("pjowner", "POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued, 201, "")
	build1 := queued["buildId"].(string)
	if e := runBuild(build1); e != nil {
		t.Fatalf("worker build failed: %v", e)
	}
	status, _, built := request("pjadmin", "GET", base+"/builds/"+build1, nil, nil)
	want(status, built, 200, "")
	if built["state"] != "succeeded" {
		t.Fatalf("build one not succeeded: %v", built)
	}
	artifact1 := scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1)

	// Explicit activation compares the exact candidate and switches atomically.
	status, _, _ = request("pjviewer", "GET", base+"/builds/"+build1+"/activation", nil, nil)
	if status != 403 {
		t.Fatalf("viewer comparison admitted: %d", status)
	}
	// The comparison token binds the principal: it is fetched and consumed by
	// the same administrator.
	status, _, comparison := request("pjadmin", "GET", base+"/builds/"+build1+"/activation", nil, nil)
	want(status, comparison, 200, "")
	if comparison["current"] != nil {
		t.Fatal("fabricated current head")
	}
	status, _, deniedActivate := request("pjviewer", "POST", base+"/builds/"+build1+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, deniedActivate, 403, "FORBIDDEN")
	status, _, activated := request("pjadmin", "POST", base+"/builds/"+build1+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, activated, 201, "")
	if pub, build := head(); pub != publication || build != build1 {
		t.Fatalf("head not switched exactly: %s %s", pub, build)
	}

	// ---- Anonymous reader serves the exact activation head -----------------
	status, publicHead := publicRequest("/public/sites/" + site + "/publication")
	want(status, publicHead, 200, "")
	if publicHead["publicationId"] != publication || publicHead["buildId"] != build1 {
		t.Fatal("public head mismatch")
	}
	resourcePath := scalar(`SELECT manifest->'assets'->0->'resource'->>'path' FROM publications WHERE id=$1`, publication)
	status, resource := publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
	want(status, resource, 200, "")
	status, unknownSite := publicRequest("/public/sites/pjunknown/publication")
	want(status, unknownSite, 404, "NOT_FOUND")

	t.Run("P7-T010_O03_organization_rename_preserves_active_publication", func(t *testing.T) {
		frozenState := func() string {
			return scalar(`SELECT jsonb_build_object(
 'document',(SELECT to_jsonb(d) FROM documents d WHERE id=$1),
 'variants',(SELECT jsonb_agg(to_jsonb(v) ORDER BY v.locale) FROM document_variants v WHERE document_id=$1),
 'workingCopies',(SELECT jsonb_agg(to_jsonb(w) ORDER BY w.locale) FROM document_working_copies w WHERE document_id=$1),
 'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.locale,r.revision_no) FROM document_revisions r WHERE document_id=$1),
 'site',(SELECT to_jsonb(s) FROM sites s WHERE id=$2),
 'head',(SELECT to_jsonb(h) FROM site_activation_heads h WHERE site_id=$2),
 'publication',(SELECT to_jsonb(p) FROM publications p WHERE id=$3),
 'artifact',(SELECT to_jsonb(a) FROM publication_build_artifacts a WHERE build_id=$4),
 'projectEvents',(SELECT count(*) FROM outbox_events WHERE project_id='pjproj'),
 'projectAudits',(SELECT count(*) FROM core_change_audit WHERE project_id='pjproj')
 )::text`, docPublic, site, publication, build1)
		}
		before := frozenState()
		status, tag, profile := request("pjadmin", "GET", "/organizations/pjorg", nil, nil)
		want(status, profile, 200, "")
		status, _, renamed := request("pjadmin", "PATCH", "/organizations/pjorg",
			map[string]any{"name": "Joint renamed", "description": "Organization basic profile only"},
			map[string]string{"If-Match": tag})
		want(status, renamed, 200, "")
		if renamed["name"] != "Joint renamed" || frozenState() != before {
			t.Fatal("Organization rename was lost or touched existing content, activation or project events")
		}
		status, afterHead := publicRequest("/public/sites/" + site + "/publication")
		want(status, afterHead, 200, "")
		status, afterResource := publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
		want(status, afterResource, 200, "")
		if !reflect.DeepEqual(publicHead, afterHead) || !reflect.DeepEqual(resource, afterResource) {
			t.Fatal("Organization rename changed the live manifest or pinned resource")
		}
	})

	// ---- Exact revision freeze: a later approval changes nothing live -------
	approveRevision(docPublic, "joint acceptance revision two text")
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifest1 {
		t.Fatal("later approval rewrote the frozen snapshot")
	}
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != artifact1 {
		t.Fatal("later approval rewrote the built artifact")
	}
	pinnedRevision := func(head map[string]any, document string) any {
		t.Helper()
		for _, item := range head["manifest"].(map[string]any)["documents"].([]any) {
			if entry := item.(map[string]any); entry["documentId"] == document {
				return entry["revision"]
			}
		}
		return nil
	}
	status, served := publicRequest("/public/sites/" + site + "/publication")
	want(status, served, 200, "")
	if pinnedRevision(served, docPublic) != float64(1) {
		t.Fatalf("reader drifted off the pinned revision: %v", pinnedRevision(served, docPublic))
	}

	// ---- Retired product-version endpoints stay 404/422 without touching live snapshots ----
	versionReq, err := http.NewRequest("POST", server.URL+"/api/v1/projects/pjproj/versions", bytes.NewReader([]byte(`{"key":"pj-v2","name":"Joint V2"}`)))
	if err != nil {
		t.Fatal(err)
	}
	versionReq.Header.Set("Authorization", "Bearer "+tokens["pjadmin"])
	versionReq.Header.Set("Content-Type", "application/json")
	versionResp, err := http.DefaultClient.Do(versionReq)
	if err != nil {
		t.Fatal(err)
	}
	versionResp.Body.Close()
	if versionResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected retired /versions route to return 404, got %d", versionResp.StatusCode)
	}
	_, projectTag, _ := request("pjadmin", "GET", "/projects/pjproj", nil, nil)
	status, _, rejectedUpdate := request("pjadmin", "PATCH", "/projects/pjproj", map[string]any{
		"defaultProductVersionId": "v1",
	}, map[string]string{"If-Match": projectTag})
	want(status, rejectedUpdate, 422, "VALIDATION_FAILED")
	// Existing resolution, snapshot bytes and the artifact stay untouched.
	status, _, resolutionAfter := request("pjowner", "GET", base+"/sources/resolution", nil, nil)
	want(status, resolutionAfter, 200, "")
	if fmt.Sprint(resolutionAfter["dedupedCandidates"]) != fmt.Sprint(resolutionSnapshot["dedupedCandidates"]) ||
		fmt.Sprint(resolutionAfter["rawReferences"]) != fmt.Sprint(resolutionSnapshot["rawReferences"]) {
		t.Fatal("default switch changed existing resolution")
	}
	afterLocale := resolutionAfter["locales"].([]any)[0].(map[string]any)
	if fmt.Sprint(afterLocale["usable"]) != fmt.Sprint(locale["usable"]) {
		t.Fatal("default switch changed funnel counts")
	}
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifest1 {
		t.Fatal("default switch rewrote the snapshot")
	}
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != artifact1 {
		t.Fatal("default switch rewrote the artifact")
	}
	// Newly created documents contain no retired applicableProductVersionIds field.
	status, _, futureDoc := request("pjadmin", "POST", "/spaces/pjspace/documents", map[string]any{
		"locale": "en", "title": "Future guide", "audience": "Internal", "body": kdoc("future default inheritance"),
	}, nil)
	want(status, futureDoc, 201, "")
	future := futureDoc["documentId"].(string)
	_, _, futureDraft := request("pjadmin", "GET", "/documents/"+future+"/draft?locale=en", nil, nil)
	if _, hasPV := futureDraft["applicableProductVersionIds"]; hasPV {
		t.Fatalf("new document draft unexpectedly carries applicableProductVersionIds: %v", futureDraft)
	}

	// ---- Escalation: new non-Public content invalidates the confirmation ---
	// The Internal classification only reaches the funnel once approved; the
	// earlier approval of docPublic (Public) must never have mattered.
	approveRevision(future, "future default inheritance")
	status, _, escalated := request("pjadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, escalated, 422, "VALIDATION_FAILED")
	status, _, risk2 := request("pjadmin", "GET", base+"/audience-risk", nil, nil)
	want(status, risk2, 200, "")
	if risk2["stale"] != true || len(risk2["flagged"].([]any)) != 2 {
		t.Fatalf("escalation not derived: %v", risk2)
	}
	status, _, reconfirmed := request("pjadmin", "POST", base+"/audience-risk", map[string]any{
		"covered": []map[string]any{
			{"documentId": docCustomer, "audience": "Customer"},
			{"documentId": future, "audience": "Internal"},
		},
	}, nil)
	want(status, reconfirmed, 201, "")

	// ---- Cycle two: injected build failure, retry, activation, rollback ----
	status, _, snapshot2 := request("pjadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot2, 201, "")
	publication2 := snapshot2["publicationId"].(string)
	manifest2 := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication2)
	status, _, queued2 := request("pjowner", "POST", base+"/publications/"+publication2+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued2, 201, "")
	build2 := queued2["buildId"].(string)
	// Storage fault: the pinned asset object disappears for this run only, so
	// the real Worker records a terminal business failure with zero artifacts.
	missingObject := scalar(`SELECT object_key FROM asset_versions WHERE asset_id='pjasset' AND version=1`)
	originalBytes, e := store.Get(ctx, missingObject)
	if e != nil {
		t.Fatal(e)
	}
	if e = store.Delete(ctx, missingObject); e != nil {
		t.Fatal(e)
	}
	if e = runBuild(build2); e != nil {
		t.Fatalf("worker failure run errored: %v", e)
	}
	if e = store.Put(ctx, missingObject, originalBytes, "image/png"); e != nil {
		t.Fatal(e)
	}
	status, _, failedBuild := request("pjadmin", "GET", base+"/builds/"+build2, nil, nil)
	want(status, failedBuild, 200, "")
	if failedBuild["state"] != "failed" {
		t.Fatalf("injected fault not terminal failed: %v", failedBuild)
	}
	if scalar(`SELECT count(*) FROM publication_build_artifacts WHERE build_id=$1`, build2) != "0" {
		t.Fatal("failed build exposed an artifact")
	}
	if pub, build := head(); pub != publication || build != build1 {
		t.Fatal("failed build moved the head")
	}
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != artifact1 {
		t.Fatal("failed build mutated the live artifact")
	}
	status, servedStill := publicRequest("/public/sites/" + site + "/publication")
	want(status, servedStill, 200, "")
	if servedStill["publicationId"] != publication {
		t.Fatal("failed build changed the public head")
	}
	// Explicit retry creates a new linked candidate; the old failure evidence
	// stays immutable.
	status, _, retried := request("pjowner", "POST", base+"/publications/"+publication2+"/builds", map[string]any{"retryOf": build2}, nil)
	want(status, retried, 201, "")
	build3 := retried["buildId"].(string)
	if e = runBuild(build3); e != nil {
		t.Fatalf("retry build failed: %v", e)
	}
	status, _, retriedDetail := request("pjadmin", "GET", base+"/builds/"+build3, nil, nil)
	want(status, retriedDetail, 200, "")
	if retriedDetail["state"] != "succeeded" {
		t.Fatalf("retry not succeeded: %v", retriedDetail)
	}
	artifact3 := scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build3)
	status, _, comparison2 := request("pjadmin", "GET", base+"/builds/"+build3+"/activation", nil, nil)
	want(status, comparison2, 200, "")
	if comparison2["current"] == nil {
		t.Fatal("current head vanished")
	}
	// The stale first comparison token cannot authorize the second switch.
	status, _, staleActivate := request("pjadmin", "POST", base+"/builds/"+build3+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, staleActivate, 409, "ACTIVATION_CONFLICT")
	status, _, activated2 := request("pjadmin", "POST", base+"/builds/"+build3+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison2["comparisonToken"],
	}, nil)
	want(status, activated2, 201, "")
	if pub, build := head(); pub != publication2 || build != build3 {
		t.Fatalf("head not switched to cycle two: %s %s", pub, build)
	}
	status, served2 := publicRequest("/public/sites/" + site + "/publication")
	want(status, served2, 200, "")
	if served2["publicationId"] != publication2 {
		t.Fatal("public head did not follow activation")
	}
	if pinnedRevision(served2, docPublic) != float64(2) {
		t.Fatalf("cycle two did not publish revision two: %v", pinnedRevision(served2, docPublic))
	}
	// Rollback reuses the retained artifact; tokens stay operation-scoped.
	status, _, rollbackCompare := request("pjadmin", "GET", base+"/builds/"+build1+"/rollback", nil, nil)
	want(status, rollbackCompare, 200, "")
	status, _, wrongToken := request("pjadmin", "POST", base+"/builds/"+build1+"/rollback", map[string]any{
		"comparisonToken": comparison2["comparisonToken"], "confirmed": true,
		"policyConfirmed": true, "reason": "activation token must not roll back",
	}, nil)
	want(status, wrongToken, 409, "ACTIVATION_CONFLICT")
	status, _, rollbackDenied := request("pjviewer", "POST", base+"/builds/"+build1+"/rollback", map[string]any{
		"comparisonToken": rollbackCompare["comparisonToken"], "confirmed": true,
		"policyConfirmed": true, "reason": "viewer must not roll back",
	}, nil)
	want(status, rollbackDenied, 403, "FORBIDDEN")
	status, _, rolled := request("pjadmin", "POST", base+"/builds/"+build1+"/rollback", map[string]any{
		"comparisonToken": rollbackCompare["comparisonToken"], "confirmed": true,
		"policyConfirmed": true, "reason": "joint acceptance rollback",
	}, nil)
	want(status, rolled, 201, "")
	if pub, build := head(); pub != publication || build != build1 {
		t.Fatal("rollback did not restore the exact first head")
	}
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != artifact1 ||
		scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build3) != artifact3 {
		t.Fatal("rollback rewrote artifacts")
	}
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifest1 ||
		scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication2) != manifest2 {
		t.Fatal("rollback rewrote snapshots")
	}
	status, servedBack := publicRequest("/public/sites/" + site + "/publication")
	want(status, servedBack, 200, "")
	if servedBack["publicationId"] != publication || servedBack["buildId"] != build1 {
		t.Fatal("reader did not follow the rollback head")
	}
	// History keeps every build and the appended switch records.
	status, _, history := request("pjowner", "GET", base+"/history", nil, nil)
	want(status, history, 200, "")
	items := history["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("history lost builds: %d", len(items))
	}
	historyBuilds := map[string]map[string]any{}
	for _, item := range items {
		entry := item.(map[string]any)
		build := entry["build"].(map[string]any)
		historyBuilds[build["buildId"].(string)] = build
		if build["buildId"] == build2 && build["state"] != "failed" {
			t.Fatalf("history hides the failed build: %v", build)
		}
	}
	if historyBuilds[build1] == nil || historyBuilds[build2] == nil || historyBuilds[build3] == nil {
		t.Fatal("history is missing a cycle build")
	}

	// ---- Space archive: exclude from new snapshots, keep the live head -----
	status, _, archivedSpace := request("pjadmin", "POST", "/spaces/pjarch/archive", nil, nil)
	if status != 200 {
		t.Fatalf("space archive failed: %d %v", status, archivedSpace)
	}
	status, servedArchive := publicRequest("/public/sites/" + site + "/publication")
	want(status, servedArchive, 200, "")
	if servedArchive["publicationId"] != publication {
		t.Fatal("space archive changed the live head")
	}
	status, _, snapshot3 := request("pjadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot3, 201, "")
	publication3 := snapshot3["publicationId"].(string)
	if scalar(`SELECT summary->>'archivedSpaces' FROM publications WHERE id=$1`, publication3) != "1" {
		t.Fatal("archived Space not excluded from the new snapshot")
	}
	if strings.Contains(scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication3), docBoundary) {
		t.Fatal("archived-Space document leaked into a new snapshot")
	}
	status, _, queued4 := request("pjowner", "POST", base+"/publications/"+publication3+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued4, 201, "")
	build4 := queued4["buildId"].(string)
	if e = runBuild(build4); e != nil {
		t.Fatalf("post-archive build failed: %v", e)
	}
	status, _, warned := request("pjadmin", "GET", base+"/builds/"+build4, nil, nil)
	want(status, warned, 200, "")
	foundWarning := false
	for _, w := range warned["warnings"].([]any) {
		if w == "archived_sources" {
			foundWarning = true
		}
	}
	if !foundWarning {
		t.Fatalf("post-archive build must warn archived_sources: %v", warned["warnings"])
	}
	// A build pinned to the pre-archive snapshot is refused outright.
	status, _, refused := request("pjowner", "POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, refused, 409, "ARCHIVED")
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != artifact1 {
		t.Fatal("refused build mutated the historical artifact")
	}

	// ---- Project archive: keep serving, freeze switches, allow take-down --
	status, _, archivedProject := request("pjadmin", "POST", "/projects/pjproj/archive", nil, nil)
	if status != 200 {
		t.Fatalf("project archive failed: %d %v", status, archivedProject)
	}
	status, servedProjectArchive := publicRequest("/public/sites/" + site + "/publication")
	want(status, servedProjectArchive, 200, "")
	if servedProjectArchive["publicationId"] != publication {
		t.Fatal("project archive changed the live head")
	}
	status, _, frozenBuild := request("pjowner", "POST", base+"/publications/"+publication3+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, frozenBuild, 409, "ARCHIVED")
	status, _, rollbackCompare2 := request("pjadmin", "GET", base+"/builds/"+build3+"/rollback", nil, nil)
	if status != 200 {
		t.Fatalf("history read after archive failed: %d %v", status, rollbackCompare2)
	}
	status, _, frozenRollback := request("pjadmin", "POST", base+"/builds/"+build3+"/rollback", map[string]any{
		"comparisonToken": rollbackCompare2["comparisonToken"], "confirmed": true,
		"policyConfirmed": true, "reason": "must be refused",
	}, nil)
	want(status, frozenRollback, 409, "ARCHIVED")
	// Deactivation stays the explicit take-down on an archived Project.
	status, _, deniedDeactivate := request("pjviewer", "POST", base+"/deactivate", map[string]any{
		"confirmed": true, "reason": "viewer must not deactivate",
	}, nil)
	want(status, deniedDeactivate, 403, "FORBIDDEN")
	status, _, deactivated := request("pjadmin", "POST", base+"/deactivate", map[string]any{
		"confirmed": true, "reason": "joint acceptance shutdown",
	}, nil)
	want(status, deactivated, 201, "")
	status, paused := publicRequest("/public/sites/" + site + "/publication")
	want(status, paused, 404, "NOT_FOUND")
	if paused["type"] != unknownSite["type"] || paused["code"] != unknownSite["code"] || paused["title"] != unknownSite["title"] {
		t.Fatal("deactivated site discloses existence")
	}
	status, pausedResource := publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
	want(status, pausedResource, 404, "NOT_FOUND")
	// The deactivation gate runs ahead of storage access: a missing artifact
	// must not surface as 503 once the site is deactivated.
	artifactKey := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, build1)
	liveArtifact, e := store.Get(ctx, artifactKey)
	if e != nil {
		t.Fatal(e)
	}
	if e = store.Delete(ctx, artifactKey); e != nil {
		t.Fatal(e)
	}
	status, stillPaused := publicRequest("/public/sites/" + site + "/publication")
	want(status, stillPaused, 404, "NOT_FOUND")
	if e = store.Put(ctx, artifactKey, liveArtifact, "application/zip"); e != nil {
		t.Fatal(e)
	}
}
