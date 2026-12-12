package server

// P5-T004: FAQ publication joint journey (ADR-034). Real PostgreSQL, HTTP,
// S3-compatible storage and the real Worker build handler consume exact
// approved FAQ revisions through an independent faq_category Site source:
// draft resolution -> Audience risk confirmation (FAQ identity) -> immutable
// snapshot with fixed FAQ payload resources -> Worker artifact -> explicit
// activation -> anonymous manifest/payload reads -> later FAQ approval never
// rewrites the old Publication or artifact -> second publication -> rollback
// to the first artifact -> archived category exclusion -> explicit
// deactivation. FAQ identity/category/editorial rows are seeded as real Core
// rows; subsequent editorial changes go through the real FAQ API.
import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestFaqPublicationIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS and Worker")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	// P5-T005: the same real Meilisearch client serves the HTTP query handlers
	// and the projection consumers; core:integration always starts it.
	if os.Getenv("DOCFABRIC_MEILISEARCH_URL") == "" {
		t.Fatal("DOCFABRIC_MEILISEARCH_URL is required for the FAQ search acceptance")
	}
	meili, err := search.NewMeili(search.MeiliConfig{
		Endpoint: os.Getenv("DOCFABRIC_MEILISEARCH_URL"),
		APIKey:   os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY"),
		Timeout:  10 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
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
		if _, e := pool.Exec(ctx, sql, append([]any{pgx.QueryExecModeSimpleProtocol}, args...)...); e != nil {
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
	jsonText := func(v any) string {
		b, _ := json.Marshal(v)
		return string(b)
	}
	exec(`INSERT INTO organizations(id,name) VALUES('fporg','FAQ Publish'),('fpo2','FAQ Other');
 INSERT INTO users(id,display_name) VALUES('fpadmin','Admin'),('fpeditor','Editor'),('fpviewer','Viewer');
 INSERT INTO organization_memberships VALUES('fporg','fpadmin','administrator'),('fporg','fpeditor','editor'),('fporg','fpviewer','viewer'),('fpo2','fpadmin','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('fpproj','fporg','FAQ Site','en','fp0'),('fppro2','fpo2','Other','en','fp02');
 INSERT INTO project_memberships VALUES('fpproj','fpadmin','administrator'),('fpproj','fpeditor','editor'),('fpproj','fpviewer','viewer'),('fppro2','fpadmin','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('fpspace','fpproj','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('fpdoc','fpproj','fpspace','fp1');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES('fpdoc','en','draft',NULL);
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('fpdoc','en',1,'wcv1','Related guide','Customer',$1);
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='fpdoc' AND locale='en';
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('fpfaq_a','fpproj','fm1'),('fpfaq_b','fpproj','fm1'),('fpfaq_c','fpproj','fm1'),('fpfaq_d','fpproj','fm1');
 INSERT INTO faq_variants(faq_id,locale,editorial_state,approved_revision) VALUES
 ('fpfaq_a','en','draft',NULL),('fpfaq_b','en','draft',NULL),('fpfaq_c','en','draft',NULL),('fpfaq_d','en','draft',NULL);
 INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES
 ('fpfaq_a','en','fwc1','How do I start?','Public',$2),
 ('fpfaq_b','en','fwc1','What is included?','Customer',$3),
 ('fpfaq_c','en','fwc1','Draft question','Public',$3),
 ('fpfaq_d','en','fwc1','Where are the guides?','Public',$3);
 INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer) VALUES
 ('fpfaq_a','en',1,'fwc1','How do I start?','Public',$2),
 ('fpfaq_b','en',1,'fwc1','What is included?','Customer',$3),
 ('fpfaq_d','en',1,'fwc1','Where are the guides?','Public',$3);
 UPDATE faq_variants SET editorial_state='approved',approved_revision=1 WHERE faq_id IN ('fpfaq_a','fpfaq_b','fpfaq_d') AND locale='en';
 INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version) VALUES
 ('fpcat1','fpproj','Getting started',0,'active','fc0'),
 ('fpcat2','fpproj','Guides',1,'active','fc0'),
 ('fpcatx','fppro2','Other project',0,'active','fx0');
 INSERT INTO spaces(id,project_id,name) VALUES('fpotherspace','fppro2','Other');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('fpotherdoc','fppro2','fpotherspace','fp-other-1');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES('fpotherdoc','en','draft',NULL);
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES('fpotherdoc','en','fp-other-wc','Other project needle','Public',$4);
 INSERT INTO faq_category_assignments(faq_id,category_id) VALUES
 ('fpfaq_a','fpcat1'),('fpfaq_b','fpcat1'),('fpfaq_c','fpcat1'),('fpfaq_d','fpcat1'),('fpfaq_d','fpcat2')`, jsonText(docBody()), jsonText(faqOneBody()), jsonText(faqPlainBody()), jsonText(faqPlainBodyText("other project needle")))
	exec(`INSERT INTO users(id,display_name) VALUES('fpoutsider','Outsider');
 INSERT INTO organization_memberships VALUES('fporg','fpoutsider','viewer');`)
	tokens := map[string]string{}
	for _, user := range []string{"fpadmin", "fpeditor", "fpviewer", "fpoutsider"} {
		token := "faq-publish-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorageAndSearch(pool, store, meili)))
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
			r.Header.Set("Idempotency-Key", fmt.Sprintf("faq-publication-%04d-%s", keyCounter, strings.Repeat("k", keyCounter%8)))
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
		case strings.HasSuffix(route, "/publication/resources"):
			operation = "getPublicSitePublicationResource"
		case strings.HasSuffix(route, "/publication"):
			operation = "getPublicSitePublication"
		case strings.HasSuffix(route, "/deactivate"):
			operation = "deactivateSite"
		case strings.HasPrefix(route, "/spaces/"):
			operation = "getSpace"
			if method == "PATCH" {
				operation = "updateSpace"
			}
		case strings.HasSuffix(route, "/audience-risk"):
			operation = "getSiteAudienceRisk"
			if method == "POST" {
				operation = "confirmSiteAudienceRisk"
			}
		case strings.HasSuffix(route, "/navigation/resolution"):
			operation = "resolveSiteNavigation"
		case strings.HasSuffix(route, "/sources/resolution"):
			operation = "resolveSiteSources"
		case strings.HasSuffix(route, "/sources"):
			operation = "getSiteSources"
			if method == "PUT" {
				operation = "replaceSiteSources"
			}
		case strings.HasSuffix(route, "/draft") && strings.Contains(route, "/faqs/"):
			operation = "getFaqWorkingCopy"
			if method == "PUT" {
				operation = "saveFaqWorkingCopy"
			}
		case strings.HasSuffix(route, "/revisions") && strings.Contains(route, "/faqs/"):
			operation = "createFaqRevision"
		case strings.HasSuffix(route, "/editorial") && strings.Contains(route, "/faqs/"):
			operation = "getFaqEditorial"
			if method == "POST" {
				operation = "applyFaqEditorialAction"
			}
		case strings.HasSuffix(route, "/archive") && strings.Contains(route, "/faq-categories/"):
			operation = "archiveFaqCategory"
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
		case strings.HasSuffix(route, "/builds"):
			operation = "createPublicationBuild"
		case strings.HasSuffix(route, "/content") && strings.Contains(route, "/builds/"):
			operation = "getPublicationBuildContent"
		case strings.Contains(route, "/builds/"):
			operation = "getPublicationBuild"
		case strings.HasSuffix(route, "/publications"):
			operation = "createSitePublication"
		case strings.Contains(route, "/publications/"):
			operation = "getSitePublication"
		case strings.HasSuffix(route, "/sites"):
			operation = "createSite"
		case strings.HasSuffix(route, "/draft") && strings.Contains(route, "/sites/"):
			operation = "saveSiteDraft"
		case strings.Contains(route, "/sites/"):
			operation = "getSite"
		}
		if operation != "" && response.StatusCode != 500 {
			captureHeaders := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				captureHeaders["etag"] = v
			}
			capture, _ := json.Marshal(map[string]any{"suite": "faq-publication", "operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": captureHeaders, "body": decoded}})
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
		if strings.HasSuffix(strings.Split(path, "?")[0], "/search") {
			operation = "searchSite"
		}
		if response.StatusCode != 500 {
			captureHeaders := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if etag := response.Header.Get("ETag"); etag != "" {
				captureHeaders["etag"] = etag
			}
			capture, _ := json.Marshal(map[string]any{"suite": "faq-publication", "operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": captureHeaders, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, decoded
	}
	// ---- P5-T005: the real isolated search projections --------------------
	adminProjection := worker.AdminSearchProjectionHandler(pool, meili, worker.NewLogger("error"))
	readerProjection := worker.ReaderSearchProjectionHandler(pool, meili, worker.NewLogger("error"))
	runNewestEvent := func(handler worker.Handler, kind string) {
		t.Helper()
		var e worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts
 FROM outbox_events WHERE payload->'target'->>'kind'=$1 ORDER BY occurred_at DESC,id DESC LIMIT 1`, kind).
			Scan(&e.ID, &e.ProjectID, &e.Type, &e.AggregateID, &e.Payload, &e.OccurredAt, &e.AvailableAt, &e.Attempts); err != nil {
			t.Fatal(err)
		}
		if err := handler(ctx, e); err != nil {
			t.Fatalf("search projection handler for %s failed: %v", kind, err)
		}
	}
	adminRebuild := func() {
		t.Helper()
		if _, _, err := search.ReconcileProject(ctx, pool, meili, "fpproj"); err != nil {
			t.Fatalf("admin search rebuild failed: %v", err)
		}
	}
	adminRebuild()
	if _, _, err := search.ReconcileProject(ctx, pool, meili, "fppro2"); err != nil {
		t.Fatalf("second project admin rebuild failed: %v", err)
	}
	t.Logf("P5-T005 admin search index rebuilt from the real Project truth")

	handler := worker.PublicationBuildHandler(pool, store)
	runBuild := func(id string) error {
		t.Helper()
		var e worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).Scan(&e.ID, &e.ProjectID, &e.Type, &e.AggregateID, &e.Payload, &e.OccurredAt, &e.AvailableAt, &e.Attempts); err != nil {
			t.Fatal(err)
		}
		return handler(ctx, e)
	}
	// ---- Site, independent FAQ sources and the draft funnel ----------------
	status, _, created := request("fpadmin", "POST", "/projects/fpproj/sites", map[string]any{
		"name": "FAQ Help Center", "template": "help-center", "ownerUserId": "fpadmin",
	}, nil)
	want(status, created, 201, "")
	site := created["siteId"].(string)
	base := "/sites/" + site
	_, siteTag, siteRead := request("fpadmin", "GET", base, nil, nil)
	draft := siteRead["draft"].(map[string]any)
	draft["enabledLocales"] = []string{"en"}
	draft["missingLocalePolicy"] = "hide"
	status, _, saved := request("fpadmin", "PUT", base+"/draft", draft, map[string]string{"If-Match": siteTag})
	want(status, saved, 200, "")
	_, sourcesTag, _ := request("fpadmin", "GET", base+"/sources", nil, nil)
	status, _, replaced := request("fpadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "Guides", "spaceId": "fpspace", "rootNodeId": nil},
		{"kind": "faq_category", "label": "Getting started", "spaceId": nil, "rootNodeId": nil, "categoryId": "fpcat1"},
		{"kind": "faq_category", "label": "Guides FAQ", "spaceId": nil, "rootNodeId": nil, "categoryId": "fpcat2"},
	}}, map[string]string{"If-Match": sourcesTag})
	want(status, replaced, 200, "")
	// A foreign-Project category is the same uniform 422 as an unknown scope.
	_, currentTag, _ := request("fpadmin", "GET", base+"/sources", nil, nil)
	status, _, crossProject := request("fpadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "faq_category", "label": "Foreign", "spaceId": nil, "rootNodeId": nil, "categoryId": "fpcatx"},
	}}, map[string]string{"If-Match": currentTag})
	want(status, crossProject, 422, "VALIDATION_FAILED")
	if scalar(`SELECT sources::text FROM site_sources WHERE site_id=$1`, site) == "" {
		t.Fatal("rejected source replacement erased the stored draft")
	}
	status, _, resolution := request("fpadmin", "GET", base+"/sources/resolution", nil, nil)
	want(status, resolution, 200, "")
	faqResolution := resolution["faq"].(map[string]any)
	if faqResolution["rawReferences"] != float64(5) || faqResolution["dedupedCandidates"] != float64(4) ||
		faqResolution["visible"] != float64(3) || faqResolution["hidden"] != float64(1) ||
		faqResolution["hiddenNoApprovedRevision"] != float64(1) {
		t.Fatalf("FAQ draft funnel wrong: %v", faqResolution)
	}
	if resolution["dedupedCandidates"] != float64(1) {
		t.Fatalf("FAQ candidates leaked into the Document pool: %v", resolution["dedupedCandidates"])
	}
	// ---- P5-T005 admin FAQ search: all states + WorkingCopy + category -----
	status, _, adminSearch := request("fpviewer", "GET", "/projects/fpproj/search?q=Draft%20question&kind=faq", nil, nil)
	want(status, adminSearch, 200, "")
	if adminSearch["total"] != float64(1) {
		t.Fatalf("admin FAQ search total wrong: %v", adminSearch["total"])
	}
	adminItems := adminSearch["items"].([]any)
	if len(adminItems) != 1 {
		t.Fatalf("admin FAQ search items wrong: %v", adminItems)
	}
	adminHit := adminItems[0].(map[string]any)
	if adminHit["faqId"] != "fpfaq_c" || adminHit["editorialState"] != "draft" || adminHit["documentId"] != nil || adminHit["spaceId"] != nil {
		t.Fatalf("admin FAQ hit identity/state wrong: %v", adminHit)
	}
	if adminHit["kind"] != "faq" || adminHit["projectId"] != "fpproj" {
		t.Fatalf("admin FAQ hit kind wrong: %v", adminHit)
	}
	status, _, adminCategory := request("fpviewer", "GET", "/projects/fpproj/search?q=question&kind=faq&categoryId=fpcat1", nil, nil)
	want(status, adminCategory, 200, "")
	if adminCategory["total"] != float64(1) {
		t.Fatalf("admin FAQ category filter wrong: %v", adminCategory)
	}
	// A FAQ is Project content: a Project viewer reads it, a non-member gets
	// the same masked 404 as any other Project resource.
	// The project scope must never leak into the FAQ branch: an all-types
	// search in fpproj may not answer with the indexed fppro2 document, even
	// for an administrator of both Projects. The second Project's own search
	// proves the same token is really indexed.
	status, _, otherProject := request("fpadmin", "GET", "/projects/fpproj/search?q=other%20project%20needle", nil, nil)
	want(status, otherProject, 200, "")
	if otherProject["total"] != float64(0) {
		t.Fatalf("admin search leaked another Project: %v", otherProject)
	}
	status, _, ownProject := request("fpadmin", "GET", "/projects/fppro2/search?q=other%20project%20needle", nil, nil)
	want(status, ownProject, 200, "")
	if ownProject["total"] != float64(1) {
		t.Fatalf("second project document was not indexed: %v", ownProject)
	}
	status, _, outsider := request("fpoutsider", "GET", "/projects/fpproj/search?q=Draft%20question&kind=faq", nil, nil)
	want(status, outsider, 404, "NOT_FOUND")

	// FAQ categories never become a navigation palette entry.
	status, _, navResolved := request("fpadmin", "GET", base+"/navigation/resolution", nil, nil)
	want(status, navResolved, 200, "")
	if available, ok := navResolved["available"].([]any); ok && len(available) != 1 {
		t.Fatalf("FAQ source joined the Document palette: %v", available)
	}

	// ---- Audience gate: non-Public FAQ is an anonymous exposure ------------
	status, _, gate := request("fpadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, gate, 422, "VALIDATION_FAILED")
	issues, _ := gate["errors"].([]any)
	found := false
	for _, item := range issues {
		if entry := item.(map[string]any); entry["pointer"] == "/faqs/fpfaq_b/audience" {
			found = true
		}
	}
	if !found {
		t.Fatalf("FAQ audience gate pointer missing: %v", gate)
	}
	docFlagged := false
	for _, item := range issues {
		if entry := item.(map[string]any); entry["pointer"] == "/documents/fpdoc/audience" {
			docFlagged = true
		}
	}
	if !docFlagged {
		t.Fatalf("document audience gate pointer missing in the mixed set: %v", gate)
	}
	status, _, risk := request("fpadmin", "GET", base+"/audience-risk", nil, nil)
	want(status, risk, 200, "")
	flagged := risk["flagged"].([]any)
	if len(flagged) != 2 {
		t.Fatalf("mixed exposure report wrong: %v", risk)
	}
	sawFAQ, sawDocument := false, false
	for _, item := range flagged {
		exposure := item.(map[string]any)
		if exposure["faqId"] == "fpfaq_b" && exposure["audience"] == "Customer" && exposure["documentId"] == nil {
			sawFAQ = true
		}
		if exposure["documentId"] == "fpdoc" && exposure["audience"] == "Customer" && exposure["faqId"] == nil {
			sawDocument = true
		}
	}
	if !sawFAQ || !sawDocument {
		t.Fatalf("mixed exposure identities wrong: %v", flagged)
	}
	status, _, confirmed := request("fpadmin", "POST", base+"/audience-risk", map[string]any{
		"covered": []map[string]any{
			{"faqId": "fpfaq_b", "audience": "Customer"},
			{"documentId": "fpdoc", "audience": "Customer"},
		},
	}, nil)
	want(status, confirmed, 201, "")

	// ---- Immutable snapshot with fixed FAQ payload resources ---------------
	status, _, snapshot := request("fpadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot, 201, "")
	publication := snapshot["publicationId"].(string)
	manifestText := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication)
	var manifest map[string]any
	if err := json.Unmarshal([]byte(manifestText), &manifest); err != nil {
		t.Fatal(err)
	}
	faqs := manifest["faqs"].([]any)
	if len(faqs) != 3 {
		t.Fatalf("manifest FAQs wrong: %d", len(faqs))
	}
	hidden := manifest["resolution"].(map[string]any)["hidden"].([]any)
	if len(hidden) != 1 || hidden[0].(map[string]any)["faqId"] != "fpfaq_c" || hidden[0].(map[string]any)["kind"] != "faq" {
		t.Fatalf("FAQ hidden record wrong: %v", hidden)
	}
	// The draft question and WorkingCopy-only text never entered the snapshot.
	if strings.Contains(manifestText, "Draft question") || strings.Contains(manifestText, "draft needle") {
		t.Fatal("draft FAQ leaked into the snapshot")
	}
	payloadRows := scalar(`SELECT count(*)::text FROM publication_faq_payloads WHERE publication_id=$1`, publication)
	if payloadRows != "3" {
		t.Fatalf("payload rows wrong: %s", payloadRows)
	}
	payloadText := func(faq string) string {
		var content []byte
		if err := pool.QueryRow(ctx, `SELECT content FROM publication_faq_payloads WHERE publication_id=$1 AND faq_id=$2 AND locale='en'`, publication, faq).Scan(&content); err != nil {
			t.Fatal(err)
		}
		return string(content)
	}
	if !strings.Contains(payloadText("fpfaq_a"), "start here") {
		t.Fatal("FAQ payload lost the approved answer")
	}
	var firstPayload map[string]any
	if err := json.Unmarshal([]byte(payloadText("fpfaq_a")), &firstPayload); err != nil {
		t.Fatal(err)
	}
	if firstPayload["schema"] != "faq-payload" || firstPayload["version"] != float64(3) || firstPayload["faqId"] != "fpfaq_a" || firstPayload["revision"] != float64(1) {
		t.Fatalf("FAQ payload identity wrong: %v", firstPayload)
	}
	if _, hasPV := firstPayload["applicableProductVersionIds"]; hasPV {
		t.Fatalf("FAQ Payload V3 must not contain applicableProductVersionIds: %v", firstPayload["applicableProductVersionIds"])
	}
	categories := firstPayload["categories"].([]any)
	if len(categories) != 1 || categories[0].(map[string]any)["categoryId"] != "fpcat1" {
		t.Fatalf("FAQ payload categories wrong: %v", categories)
	}
	if bindings := firstPayload["bindings"].(map[string]any); len(bindings["documents"].([]any)) != 1 {
		t.Fatalf("FAQ documentRef binding missing: %v", bindings)
	}
	var summary map[string]any
	if err := json.Unmarshal([]byte(scalar(`SELECT summary::text FROM publications WHERE id=$1`, publication)), &summary); err != nil {
		t.Fatal(err)
	}
	faqSummary := summary["faqs"].(map[string]any)
	if faqSummary["visible"] != float64(3) || faqSummary["hidden"] != float64(1) ||
		faqSummary["rawReferences"] != float64(5) || faqSummary["dedupedCandidates"] != float64(4) {
		t.Fatalf("FAQ summary wrong: %v", faqSummary)
	}

	// ---- Worker packages exactly the frozen payload bytes ------------------
	status, _, queued := request("fpadmin", "POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued, 201, "")
	build1 := queued["buildId"].(string)
	if e := runBuild(build1); e != nil {
		t.Fatalf("worker build failed: %v", e)
	}
	status, _, built := request("fpadmin", "GET", base+"/builds/"+build1, nil, nil)
	want(status, built, 200, "")
	if built["state"] != "succeeded" {
		t.Fatalf("FAQ build not succeeded: %v", built)
	}
	warnings, _ := built["warnings"].([]any)
	if len(warnings) != 1 || warnings[0] != "hidden_content" {
		t.Fatalf("FAQ build warnings wrong: %v", warnings)
	}
	artifact1 := scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1)
	status, _, content := request("fpadmin", "GET", base+"/builds/"+build1+"/content", nil, nil)
	want(status, content, 200, "")
	archiveBytes, e := base64.StdEncoding.DecodeString(content["contentBase64"].(string))
	if e != nil {
		t.Fatal(e)
	}
	zr, e := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
	if e != nil {
		t.Fatal(e)
	}
	payloadFiles := 0
	for _, file := range zr.File {
		if strings.HasPrefix(file.Name, "faqs/") {
			payloadFiles++
		}
	}
	if len(zr.File) != 5 || payloadFiles != 3 {
		t.Fatalf("artifact file set wrong: %d total / %d FAQ payloads", len(zr.File), payloadFiles)
	}

	// ---- Explicit activation and anonymous FAQ reads -----------------------
	status, _, comparison := request("fpadmin", "GET", base+"/builds/"+build1+"/activation", nil, nil)
	want(status, comparison, 200, "")
	status, _, activated := request("fpadmin", "POST", base+"/builds/"+build1+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, activated, 201, "")
	status, publicHead := publicRequest("/public/sites/" + site + "/publication")
	want(status, publicHead, 200, "")
	if publicHead["publicationId"] != publication || publicHead["buildId"] != build1 {
		t.Fatal("public head mismatch")
	}
	publicFaqs := publicHead["manifest"].(map[string]any)["faqs"].([]any)
	if len(publicFaqs) != 3 {
		t.Fatal("public manifest lost FAQ entries")
	}
	var payloadPath string
	for _, item := range publicFaqs {
		entry := item.(map[string]any)
		locale := entry["locale"].(map[string]any)["target"].(string)
		digest := sha256.Sum256([]byte(entry["faqId"].(string) + "@" + locale))
		wantSegment := "/faq-" + hex.EncodeToString(digest[:5])
		if !strings.HasSuffix(entry["route"].(string), wantSegment) {
			t.Fatalf("FAQ route = %v, want suffix %s", entry["route"], wantSegment)
		}
		if entry["faqId"] == "fpfaq_a" {
			payloadPath = entry["payload"].(map[string]any)["path"].(string)
		}
	}
	if payloadPath == "" {
		t.Fatal("FAQ payload path missing")
	}
	status, resource := publicRequest("/public/sites/" + site + "/publication/resources?path=" + payloadPath)
	want(status, resource, 200, "")
	resourceBytes, e := base64.StdEncoding.DecodeString(resource["content"].(string))
	if e != nil || !strings.Contains(string(resourceBytes), "start here") {
		t.Fatal("public FAQ payload lost the answer")
	}

	// ---- P5-T005 reader FAQ search: exact head, payload, facets ------------
	runNewestEvent(readerProjection, "publication_activation")
	status, readerSearch := publicRequest("/public/sites/" + site + "/search?q=here&kind=faq")
	want(status, readerSearch, 200, "")
	if readerSearch["total"] != float64(1) {
		t.Fatalf("reader FAQ search total wrong: %v", readerSearch["total"])
	}
	readerItems := readerSearch["items"].([]any)
	readerHit := readerItems[0].(map[string]any)
	if readerHit["faqId"] != "fpfaq_a" || readerHit["kind"] != "faq" || readerHit["revision"] != float64(1) || readerHit["documentId"] != nil {
		t.Fatalf("reader FAQ hit identity wrong: %v", readerHit)
	}
	if route, _ := readerHit["route"].(string); !strings.Contains(route, "/faq/") {
		t.Fatalf("reader FAQ route did not come from the manifest: %v", readerHit["route"])
	}
	readerFacets := readerSearch["facets"].(map[string]any)
	readerKinds := readerFacets["kinds"].(map[string]any)
	if readerKinds["faq"] != float64(1) {
		t.Fatalf("reader FAQ kind facet wrong: %v", readerFacets)
	}
	readerCategories := readerFacets["faqCategories"].(map[string]any)
	if len(readerCategories) != 1 {
		t.Fatalf("reader FAQ category facets wrong: %v", readerCategories)
	}
	for key, count := range readerCategories {
		if !strings.HasPrefix(key, "cat-") || count != float64(1) {
			t.Fatalf("reader FAQ category facet leaks or miscounts: %s=%v", key, count)
		}
	}
	// The document family is still present in the same exact Publication.
	status, readerDocs := publicRequest("/public/sites/" + site + "/search?q=related&kind=document")
	want(status, readerDocs, 200, "")
	if readerDocs["total"] != float64(1) {
		t.Fatalf("reader document search regressed: %v", readerDocs["total"])
	}

	// ---- Later FAQ approval never rewrites the old Publication/artifact ----
	faqDraft := func(faq string) liveProjectResult {
		t.Helper()
		status, tag, body := request("fpeditor", "GET", "/faqs/"+faq+"/draft?locale=en", nil, nil)
		return liveProjectResult{status: status, body: body, etag: tag}
	}
	editorialState := func(user, faq string) liveProjectResult {
		t.Helper()
		status, tag, body := request(user, "GET", "/faqs/"+faq+"/editorial?locale=en", nil, nil)
		return liveProjectResult{status: status, body: body, etag: tag}
	}
	saveFaq := func(faq, text string, draft liveProjectResult) liveProjectResult {
		t.Helper()
		status, tag, body := request("fpeditor", "PUT", "/faqs/"+faq+"/draft?locale=en", map[string]any{
			"question": "How do I start?", "answer": faqPlainBodyText(text), "audience": "Public",
			"expectedApprovedRevision": draft.body["approvedRevision"],
		}, map[string]string{"If-Match": draft.etag})
		return liveProjectResult{status: status, body: body, etag: tag}
	}
	freezeFaq := func(faq string, draft liveProjectResult) liveProjectResult {
		t.Helper()
		status, tag, body := request("fpeditor", "POST", "/faqs/"+faq+"/revisions?locale=en", map[string]any{
			"expectedWorkingCopyVersion": draft.body["workingCopyVersion"],
			"expectedApprovedRevision":   draft.body["approvedRevision"],
		}, nil)
		return liveProjectResult{status: status, body: body, etag: tag}
	}
	faqAction := func(user, faq, action string, target any, state liveProjectResult) liveProjectResult {
		t.Helper()
		status, tag, body := request(user, "POST", "/faqs/"+faq+"/editorial?locale=en", map[string]any{
			"action": action, "revision": target, "expectedApprovedRevision": state.body["approvedRevision"],
		}, map[string]string{"If-Match": state.etag})
		return liveProjectResult{status: status, body: body, etag: tag}
	}
	draftA := faqDraft("fpfaq_a")
	if draftA.status != 200 {
		t.Fatalf("draft read failed: %d %v", draftA.status, draftA.body)
	}
	updated := saveFaq("fpfaq_a", "revision two needle", draftA)
	if updated.status != 200 {
		t.Fatalf("FAQ save failed: %d %v", updated.status, updated.body)
	}
	frozen := freezeFaq("fpfaq_a", updated)
	if frozen.status != 201 {
		t.Fatalf("FAQ freeze failed: %d %v", frozen.status, frozen.body)
	}
	state := editorialState("fpeditor", "fpfaq_a")
	submitted := faqAction("fpeditor", "fpfaq_a", "submit", 2, state)
	if submitted.status != 200 {
		t.Fatalf("FAQ submit failed: %d %v", submitted.status, submitted.body)
	}
	state = editorialState("fpeditor", "fpfaq_a")
	if state.body["editorialState"] != "in_review" || state.body["reviewRevision"] != float64(2) {
		t.Fatalf("FAQ revision not in review: %v", state.body)
	}
	approved := faqAction("fpadmin", "fpfaq_a", "approve", 2, editorialState("fpadmin", "fpfaq_a"))
	if approved.status != 200 {
		t.Fatalf("FAQ approve failed: %d %v", approved.status, approved.body)
	}
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifestText {
		t.Fatal("later FAQ approval rewrote the frozen snapshot")
	}
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != artifact1 {
		t.Fatal("later FAQ approval rewrote the artifact")
	}
	// P5-T005: the admin projection follows the WorkingCopy immediately, so
	// an editor can find the unapproved text; the reader stays pinned to the
	// active publication and can never see it.
	runNewestEvent(adminProjection, "faq_working_copy")
	status, _, adminDraftSearch := request("fpeditor", "GET", "/projects/fpproj/search?q=revision%20two%20needle&kind=faq", nil, nil)
	want(status, adminDraftSearch, 200, "")
	if adminDraftSearch["total"] != float64(1) {
		t.Fatalf("admin search lost the unapproved WorkingCopy text: %v", adminDraftSearch["total"])
	}
	draftItems := adminDraftSearch["items"].([]any)
	draftHit := draftItems[0].(map[string]any)
	if draftHit["faqId"] != "fpfaq_a" || draftHit["kind"] != "faq" {
		t.Fatalf("admin FAQ WorkingCopy hit wrong: %v", draftHit)
	}
	if snippet, _ := draftHit["bodySnippet"].(string); !strings.Contains(snippet, "needle") {
		t.Fatalf("admin FAQ hit did not carry the WorkingCopy text: %v", draftHit)
	}
	status, readerNeedle := publicRequest("/public/sites/" + site + "/search?q=revision%20two%20needle")
	want(status, readerNeedle, 200, "")
	if readerNeedle["total"] != float64(0) {
		t.Fatalf("unapproved FAQ WorkingCopy leaked into the reader index: %v", readerNeedle["total"])
	}
	if !strings.Contains(payloadText("fpfaq_a"), "start here") {
		t.Fatal("later FAQ approval rewrote the payload")
	}
	status, served := publicRequest("/public/sites/" + site + "/publication")
	want(status, served, 200, "")
	for _, item := range served["manifest"].(map[string]any)["faqs"].([]any) {
		if entry := item.(map[string]any); entry["faqId"] == "fpfaq_a" && entry["revision"] != float64(1) {
			t.Fatalf("reader drifted off the pinned FAQ revision: %v", entry["revision"])
		}
	}

	// ---- Second snapshot, build and rollback reuse the first artifact ------
	status, _, snapshot2 := request("fpadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot2, 201, "")
	publication2 := snapshot2["publicationId"].(string)
	var manifest2 map[string]any
	if err := json.Unmarshal([]byte(scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication2)), &manifest2); err != nil {
		t.Fatal(err)
	}
	pinnedTwo := false
	for _, item := range manifest2["faqs"].([]any) {
		if entry := item.(map[string]any); entry["faqId"] == "fpfaq_a" && entry["revision"] == float64(2) {
			pinnedTwo = true
		}
	}
	if !pinnedTwo {
		t.Fatal("second snapshot did not pin the new FAQ revision")
	}
	status, _, queued2 := request("fpadmin", "POST", base+"/publications/"+publication2+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued2, 201, "")
	build2 := queued2["buildId"].(string)
	if e := runBuild(build2); e != nil {
		t.Fatalf("second build failed: %v", e)
	}
	status, _, built2 := request("fpadmin", "GET", base+"/builds/"+build2, nil, nil)
	want(status, built2, 200, "")
	if built2["state"] != "succeeded" {
		t.Fatalf("second build not succeeded: %v", built2)
	}
	status, _, comparison2 := request("fpadmin", "GET", base+"/builds/"+build2+"/activation", nil, nil)
	want(status, comparison2, 200, "")
	status, _, activated2 := request("fpadmin", "POST", base+"/builds/"+build2+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison2["comparisonToken"],
	}, nil)
	want(status, activated2, 201, "")
	status, served2 := publicRequest("/public/sites/" + site + "/publication")
	want(status, served2, 200, "")
	if !strings.Contains(served2["manifest"].(map[string]any)["faqs"].([]any)[0].(map[string]any)["route"].(string), "/faq/") {
		t.Fatal("FAQ route missing")
	}
	var revisionTwo string
	for _, item := range served2["manifest"].(map[string]any)["faqs"].([]any) {
		if entry := item.(map[string]any); entry["faqId"] == "fpfaq_a" {
			revisionTwo = entry["payload"].(map[string]any)["path"].(string)
		}
	}
	status, resource2 := publicRequest("/public/sites/" + site + "/publication/resources?path=" + revisionTwo)
	want(status, resource2, 200, "")
	resource2Bytes, e := base64.StdEncoding.DecodeString(resource2["content"].(string))
	if e != nil || !strings.Contains(string(resource2Bytes), "revision two needle") {
		t.Fatal("second payload did not use the new exact revision")
	}
	// P5-T005: the second activation switches the whole family; the exact
	// revision-2 answer becomes searchable and the revision-1 text does not.
	runNewestEvent(readerProjection, "publication_activation")
	status, readerRevisionTwo := publicRequest("/public/sites/" + site + "/search?q=revision%20two%20needle&kind=faq")
	want(status, readerRevisionTwo, 200, "")
	if readerRevisionTwo["total"] != float64(1) {
		t.Fatalf("second activation did not become searchable: %v", readerRevisionTwo["total"])
	}
	revTwoItems := readerRevisionTwo["items"].([]any)
	if revTwoItems[0].(map[string]any)["revision"] != float64(2) {
		t.Fatalf("reader search did not follow the new exact revision: %v", revTwoItems[0])
	}
	status, readerOldText := publicRequest("/public/sites/" + site + "/search?q=here&kind=faq")
	want(status, readerOldText, 200, "")
	if readerOldText["total"] != float64(0) {
		t.Fatalf("old revision text survived the activation switch: %v", readerOldText["total"])
	}

	status, _, rollbackCompare := request("fpadmin", "GET", base+"/builds/"+build1+"/rollback", nil, nil)
	want(status, rollbackCompare, 200, "")
	status, _, rolled := request("fpadmin", "POST", base+"/builds/"+build1+"/rollback", map[string]any{
		"comparisonToken": rollbackCompare["comparisonToken"], "confirmed": true,
		"policyConfirmed": true, "reason": "FAQ publication rollback",
	}, nil)
	want(status, rolled, 201, "")
	status, servedBack := publicRequest("/public/sites/" + site + "/publication")
	want(status, servedBack, 200, "")
	if servedBack["publicationId"] != publication || servedBack["buildId"] != build1 {
		t.Fatal("FAQ rollback did not restore the exact first head")
	}
	if !strings.Contains(payloadText("fpfaq_a"), "start here") || strings.Contains(payloadText("fpfaq_a"), "revision two needle") {
		t.Fatal("rollback did not reuse the first fixed payload")
	}
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != artifact1 {
		t.Fatal("rollback rewrote the first artifact")
	}
	// P5-T005: rollback binds the reader query to the restored exact head.
	runNewestEvent(readerProjection, "publication_rollback")
	status, readerRolled := publicRequest("/public/sites/" + site + "/search?q=here&kind=faq")
	want(status, readerRolled, 200, "")
	if readerRolled["total"] != float64(1) || readerRolled["items"].([]any)[0].(map[string]any)["revision"] != float64(1) {
		t.Fatalf("rollback did not restore the exact searchable revision: %v", readerRolled)
	}

	// P2-T050 S05: compare canonical content rows and the real, activated
	// Publication before and after adjusting the Space's creation defaults.
	contentState := func() string {
		return scalar(`SELECT jsonb_build_object(
 'document',(SELECT to_jsonb(d) FROM documents d WHERE id='fpdoc'),
 'documentVariants',(SELECT jsonb_agg(v ORDER BY locale) FROM document_variants v WHERE document_id='fpdoc'),
 'documentRevisions',(SELECT jsonb_agg(r ORDER BY locale,revision_no) FROM document_revisions r WHERE document_id='fpdoc'),
 'faq',(SELECT to_jsonb(f) FROM faqs f WHERE id='fpfaq_a'),
 'faqVariants',(SELECT jsonb_agg(v ORDER BY locale) FROM faq_variants v WHERE faq_id='fpfaq_a'),
 'faqDrafts',(SELECT jsonb_agg(w ORDER BY locale) FROM faq_working_copies w WHERE faq_id='fpfaq_a'),
 'faqRevisions',(SELECT jsonb_agg(r ORDER BY locale,revision_no) FROM faq_revisions r WHERE faq_id='fpfaq_a'),
 'head',(SELECT to_jsonb(h) FROM site_activation_heads h WHERE site_id=$1),
 'active',(SELECT to_jsonb(p) FROM publications p WHERE id=$2),
 'artifact',(SELECT to_jsonb(a) FROM publication_build_artifacts a WHERE build_id=$3)
 )::text`, site, publication, build1)
	}
	beforeSpaceDefaults := contentState()
	resourceURL := "/public/sites/" + site + "/publication/resources?path=" + payloadPath
	status, resourceBefore := publicRequest(resourceURL)
	want(status, resourceBefore, 200, "")
	status, spaceTag, space := request("fpadmin", "GET", "/spaces/fpspace", nil, nil)
	want(status, space, 200, "")
	status, _, newDefaults := request("fpadmin", "PATCH", "/spaces/fpspace", map[string]any{
		"defaultLocale": "fr-FR", "defaultAudience": "Private",
	}, map[string]string{"If-Match": spaceTag})
	want(status, newDefaults, 200, "")
	if newDefaults["defaultLocale"] != "fr-FR" || newDefaults["defaultAudience"] != "Private" {
		t.Fatalf("Space settings were not persisted: %v", newDefaults)
	}
	status, manifestAfter := publicRequest("/public/sites/" + site + "/publication")
	want(status, manifestAfter, 200, "")
	status, resourceAfter := publicRequest(resourceURL)
	want(status, resourceAfter, 200, "")
	if contentState() != beforeSpaceDefaults || !reflect.DeepEqual(servedBack, manifestAfter) ||
		!reflect.DeepEqual(resourceBefore, resourceAfter) {
		t.Fatal("Space defaults rewrote a Document, FAQ, Revision or Active Publication")
	}
	t.Log("P2-T050 S05: Active Publication manifest, FAQ resource and artifact receipt are identical after Space default changes")

	// ---- Archived category excludes future candidates, old bytes stay ------
	status, _, archivedCategory := request("fpeditor", "POST", "/faq-categories/fpcat1/archive", nil, nil)
	if status != 200 {
		t.Fatalf("category archive failed: %d %v", status, archivedCategory)
	}
	status, _, resolution3 := request("fpadmin", "GET", base+"/sources/resolution", nil, nil)
	want(status, resolution3, 200, "")
	faqResolution3 := resolution3["faq"].(map[string]any)
	if faqResolution3["visible"] != float64(1) || faqResolution3["rawReferences"] != float64(1) {
		t.Fatalf("archived category still contributed: %v", faqResolution3)
	}
	if archived := faqResolution3["archivedCategories"].([]any); len(archived) != 1 || archived[0] != "fpcat1" {
		t.Fatalf("archived category not observed: %v", archived)
	}
	// P5-T005: category archive detaches every membership; a rebuilt admin
	// projection no longer counts or returns the archived category.
	adminRebuild()
	status, _, archivedCategorySearch := request("fpviewer", "GET", "/projects/fpproj/search?q=question&kind=faq&categoryId=fpcat1", nil, nil)
	want(status, archivedCategorySearch, 200, "")
	if archivedCategorySearch["total"] != float64(0) {
		t.Fatalf("archived FAQ category still filters results: %v", archivedCategorySearch["total"])
	}
	status, _, snapshot3 := request("fpadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot3, 201, "")
	publication3 := snapshot3["publicationId"].(string)
	faqs3 := scalar(`SELECT manifest->'faqs' FROM publications WHERE id=$1`, publication3)
	if faqs3 == "[]" || strings.Contains(faqs3, "fpfaq_a") {
		t.Fatalf("archived category FAQ leaked into the new snapshot: %s", faqs3)
	}
	status, _, queued3 := request("fpadmin", "POST", base+"/publications/"+publication3+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued3, 201, "")
	build3 := queued3["buildId"].(string)
	if e := runBuild(build3); e != nil {
		t.Fatalf("third build failed: %v", e)
	}
	status, _, built3 := request("fpadmin", "GET", base+"/builds/"+build3, nil, nil)
	want(status, built3, 200, "")
	warnings3, _ := built3["warnings"].([]any)
	sawArchived := false
	for _, warning := range warnings3 {
		if warning == "archived_sources" {
			sawArchived = true
		}
	}
	if !sawArchived {
		t.Fatalf("archived FAQ category warning missing: %v", warnings3)
	}
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifestText {
		t.Fatal("category archive rewrote the first snapshot")
	}

	// ---- Explicit deactivation pauses FAQ reads ahead of storage ----------
	status, _, deactivated := request("fpadmin", "POST", base+"/deactivate", map[string]any{
		"confirmed": true, "reason": "FAQ publication acceptance deactivation",
	}, nil)
	want(status, deactivated, 201, "")
	status, down := publicRequest("/public/sites/" + site + "/publication")
	want(status, down, 404, "NOT_FOUND")
	status, downResource := publicRequest("/public/sites/" + site + "/publication/resources?path=" + payloadPath)
	want(status, downResource, 404, "NOT_FOUND")
	// P5-T005: deactivation removes the reader family; query keeps the shared 404.
	runNewestEvent(readerProjection, "site_deactivation")
	status, downSearch := publicRequest("/public/sites/" + site + "/search?q=here")
	want(status, downSearch, 404, "NOT_FOUND")

	// FAQ sources never create a Document copy or a second FAQ identity.
	if scalar(`SELECT count(*)::text FROM documents WHERE project_id='fpproj'`) != "1" {
		t.Fatal("FAQ publication created a Document copy")
	}
	if scalar(`SELECT count(*)::text FROM faqs WHERE project_id='fpproj'`) != "4" {
		t.Fatal("FAQ publication created a second FAQ identity")
	}
	if scalar(`SELECT count(*)::text FROM site_sources WHERE site_id=$1`, site) != "1" {
		t.Fatal("FAQ source did not stay in the Site draft row")
	}
}

func faqPlainBodyText(text string) map[string]any {
	return map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{"type": "paragraph", "id": "fp-p1", "content": []any{map[string]any{"type": "text", "text": text}}}},
	}
}

func faqPlainBody() map[string]any { return faqPlainBodyText("approved FAQ answer") }

func faqOneBody() map[string]any {
	return map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "fp-p1", "content": []any{map[string]any{"type": "text", "text": "start here"}}},
			map[string]any{"type": "documentRef", "id": "fp-ref", "attrs": map[string]any{"documentId": "fpdoc"}},
		},
	}
}

func docBody() map[string]any { return faqPlainBodyText("related document body") }
