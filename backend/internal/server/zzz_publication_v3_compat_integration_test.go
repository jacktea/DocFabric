package server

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
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

// P2-T082: Publication V3 production, FAQ Payload V3 emission, historical
// V1/V2 read/health-audit compatibility, and atomic rollback reusing stored
// historical artifacts without rewriting immutable manifests/payloads.
func TestPublicationHistoryV3CompatIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + RustFS + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	storeCfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatalf("object storage environment: %v", err)
	}
	store := storage.New(storeCfg)
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatalf("object storage bucket: %v", err)
	}

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var out string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&out); e != nil {
			t.Fatal(e)
		}
		return out
	}
	bytesScalar := func(sql string, args ...any) []byte {
		t.Helper()
		var out []byte
		if e := pool.QueryRow(ctx, sql, args...).Scan(&out); e != nil {
			t.Fatal(e)
		}
		return out
	}
	jsonText := func(v any) string {
		raw, e := json.Marshal(v)
		if e != nil {
			t.Fatal(e)
		}
		return string(raw)
	}
	shaHex := func(data []byte) string {
		sum := sha256.Sum256(data)
		return hex.EncodeToString(sum[:])
	}
	zipArtifact := func(files map[string][]byte) []byte {
		t.Helper()
		var buf bytes.Buffer
		zw := zip.NewWriter(&buf)
		for name, content := range files {
			w, e := zw.Create(name)
			if e != nil {
				t.Fatal(e)
			}
			if _, e := w.Write(content); e != nil {
				t.Fatal(e)
			}
		}
		if e := zw.Close(); e != nil {
			t.Fatal(e)
		}
		return buf.Bytes()
	}

	docBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{
				"type": "paragraph", "id": "v3c-p1",
				"content": []any{map[string]any{"type": "text", "text": "Compat guide body."}},
			},
		},
	}
	faqAnswer := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{
				"type": "paragraph", "id": "v3c-fp1",
				"content": []any{map[string]any{"type": "text", "text": "V3 FAQ answer text."}},
			},
		},
	}
	apiSpec := "openapi: 3.0.3\ninfo:\n  title: Compat API\n  version: 1.0.0\npaths: {}\n"
	apiSHA := shaHex([]byte(apiSpec))

	exec(`INSERT INTO organizations(id,name) VALUES('v3corg','V3 Compat Org');
 INSERT INTO users(id,display_name) VALUES('v3cadmin','V3 Admin'),('v3coutsider','V3 Outsider');
 INSERT INTO organization_memberships VALUES('v3corg','v3cadmin','administrator'),('v3corg','v3coutsider','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('v3cproj','v3corg','V3 Compat','en','vc0');
 INSERT INTO project_memberships VALUES('v3cproj','v3cadmin','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('v3cspace','v3cproj','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('v3cdoc','v3cproj','v3cspace','vcd1');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES('v3cdoc','en','draft',NULL);
 INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version)
 VALUES('v3ccat','v3cproj','Compat FAQ',0,'active','vcfc0');
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('v3cfaq','v3cproj','vcfaq0');
 INSERT INTO faq_variants(faq_id,locale,editorial_state,approved_revision) VALUES('v3cfaq','en','draft',NULL);
 INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,metadata_version)
 VALUES('v3capi','v3cproj','compat-api','Compat API','Compat OpenAPI.','active','vcad1');`)
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('v3cdoc','en',1,'vcw1','Compat Guide','Public',$1::jsonb)`, jsonText(docBody))
	exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='v3cdoc' AND locale='en'`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES('v3cdoc','en','vcw1','Compat Guide','Public',$1::jsonb)`, jsonText(docBody))
	exec(`INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
 VALUES('v3cfaq','en',1,'vcfw1','How does V3 work?','Public',$1::jsonb)`, jsonText(faqAnswer))
	exec(`UPDATE faq_variants SET editorial_state='approved',approved_revision=1 WHERE faq_id='v3cfaq' AND locale='en'`)
	exec(`INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 VALUES('v3cfaq','en','vcfw1','How does V3 work?','Public',$1::jsonb)`, jsonText(faqAnswer))
	exec(`INSERT INTO faq_category_assignments(faq_id,category_id) VALUES('v3cfaq','v3ccat')`)
	exec(`INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at)
 VALUES('v3capi',1,'1.0.0','3.0.3','yaml',$1,'{}','{"state":"valid"}','v3cadmin',$2,$3,clock_timestamp())`,
		apiSpec, len(apiSpec), apiSHA)

	tokens := map[string]string{}
	for _, user := range []string{"v3cadmin", "v3coutsider"} {
		token := "v3-compat-" + user + strings.Repeat("x", 40)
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
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if (method == "POST" || method == "PUT" || method == "PATCH") && !strings.HasPrefix(path, "/public/") {
			keyCounter++
			req.Header.Set("Idempotency-Key", fmt.Sprintf("v3-compat-idempotency-%04d", keyCounter))
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		respBytes, _ := io.ReadAll(resp.Body)
		if resp.StatusCode == http.StatusNoContent {
			return resp.StatusCode, resp.Header.Get("ETag"), nil
		}
		var decoded map[string]any
		if e = json.Unmarshal(respBytes, &decoded); e != nil {
			t.Fatalf("decode %s %s (%d): %v %s", method, path, resp.StatusCode, e, string(respBytes))
		}
		return resp.StatusCode, resp.Header.Get("ETag"), decoded
	}
	want := func(status int, body map[string]any, expected int, code string) {
		t.Helper()
		if status != expected {
			t.Fatalf("expected HTTP %d, got %d (%v)", expected, status, body)
		}
		if code != "" && body["code"] != code {
			t.Fatalf("expected error code %s, got %v", code, body)
		}
	}

	buildHandler := worker.PublicationBuildHandler(pool, store)
	runBuild := func(buildID string) error {
		var event worker.Event
		if e := pool.QueryRow(ctx, `SELECT id, project_id, event_type, aggregate_id, payload, occurred_at, available_at, attempts
			FROM outbox_events WHERE event_type=$1 AND aggregate_id=$2 ORDER BY occurred_at DESC, id DESC LIMIT 1`,
			worker.CoreChangeEventType, buildID).
			Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); e != nil {
			return e
		}
		return buildHandler(ctx, event)
	}

	// 1. Create Site and configure document, FAQ category, and API sources.
	status, _, createdSite := request("v3cadmin", "POST", "/projects/v3cproj/sites", map[string]any{
		"name": "V3 Compat Site", "template": "help-center", "ownerUserId": "v3cadmin",
	}, nil)
	want(status, createdSite, 201, "")
	siteID := createdSite["siteId"].(string)
	base := "/sites/" + siteID

	_, srcTag, _ := request("v3cadmin", "GET", base+"/sources", nil, nil)
	status, _, updatedSources := request("v3cadmin", "PUT", base+"/sources", map[string]any{
		"sources": []map[string]any{
			{"kind": "space", "label": "Guides", "spaceId": "v3cspace", "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": nil},
			{"kind": "faq_category", "label": "Compat FAQ", "spaceId": nil, "rootNodeId": nil, "categoryId": "v3ccat", "apiDefinitionId": nil},
			{"kind": "api_definition", "label": "Compat API", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "v3capi"},
		},
	}, map[string]string{"If-Match": srcTag})
	want(status, updatedSources, 200, "")

	status, _, themeRes := request("v3cadmin", "GET", base+"/theme/resolution-v2", nil, nil)
	want(status, themeRes, 200, "")
	effectiveTokens := themeRes["effectiveTokens"].(map[string]any)
	effectiveThemeJSON, _ := json.Marshal(effectiveTokens)

	// 2. Seed historical Publication V1 and V2 (plus historical faq-payload v1) in chronological order.
	faqV1Path := "faqs/v3cfaq/r1-en.json"
	faqV1Obj := map[string]any{
		"schema":                      "faq-payload",
		"version":                     1,
		"projectId":                   "v3cproj",
		"faqId":                       "v3cfaq",
		"revision":                    1,
		"locale":                      map[string]any{"target": "en", "actual": "en", "fallback": false},
		"question":                    "How does V3 work?",
		"audience":                    "Public",
		"applicableProductVersionIds": []string{"legacy-v1"},
		"answer":                      faqAnswer,
		"bindings":                    map[string]any{"assets": []any{}, "snippets": []any{}, "documents": []any{}, "apis": []any{}},
		"categories": []any{
			map[string]any{"categoryId": "v3ccat", "name": "Compat FAQ", "sortOrder": 0},
		},
	}
	faqV1Bytes, _ := json.Marshal(faqV1Obj)
	faqV1SHA := shaHex(faqV1Bytes)

	histSummaryJSON := jsonText(map[string]any{
		"rawReferences":            1,
		"dedupedCandidates":        1,
		"visible":                  1,
		"fallback":                 0,
		"hidden":                   0,
		"hiddenMissingLocale":      0,
		"hiddenNoApprovedRevision": 0,
		"excludedArchivedVariant":  0,
		"archivedSpaces":           0,
		"navDroppedPages":          0,
		"navigationTrees":          1,
		"snippets":                 0,
		"assets":                   0,
		"faqs": map[string]any{
			"rawReferences":            1,
			"dedupedCandidates":        1,
			"visible":                  1,
			"fallback":                 0,
			"hidden":                   0,
			"hiddenMissingLocale":      0,
			"hiddenNoApprovedRevision": 0,
			"excludedArchivedVariant":  0,
			"archivedCategories":       []string{},
		},
	})

	seedHistorical := func(pubID, buildID string, version int, manifestObj map[string]any) {
		t.Helper()
		manifestBytes, e := json.Marshal(manifestObj)
		if e != nil {
			t.Fatal(e)
		}
		if version == 2 {
			if e := publicationcontract.ValidateV2(manifestBytes, map[string][]byte{faqV1Path: faqV1Bytes}); e != nil {
				t.Fatalf("historical V2 fixture failed ValidateV2: %v", e)
			}
		}
		zipBytes := zipArtifact(map[string][]byte{
			"manifest.json":        manifestBytes,
			"effective-theme.json": effectiveThemeJSON,
			faqV1Path:              faqV1Bytes,
		})
		zipSHA := shaHex(zipBytes)
		objKey := store.Key("publications/" + buildID + ".zip")
		if e := store.Put(ctx, objKey, zipBytes, "application/zip"); e != nil {
			t.Fatal(e)
		}
		exec(`INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
			VALUES($1,$2,'v3cproj',$3::jsonb,$4::jsonb,$5::jsonb,'v3cadmin',$6)`,
			pubID, siteID, string(manifestBytes), string(effectiveThemeJSON), histSummaryJSON, pubID+"-mv")
		exec(`INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
			VALUES($1,'v3cfaq','en',$2,$3,'application/json',$4,$5)`,
			pubID, faqV1Path, faqV1SHA, len(faqV1Bytes), faqV1Bytes)
		exec(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history,warnings)
			VALUES($1,$2,$3,'v3cproj','v3cadmin',$4,'queued','[]','[]')`,
			buildID, pubID, siteID, buildID+"-mv")
		exec(`UPDATE publication_builds SET state='resolving' WHERE id=$1`, buildID)
		exec(`UPDATE publication_builds SET state='validating' WHERE id=$1`, buildID)
		exec(`UPDATE publication_builds SET state='building' WHERE id=$1`, buildID)
		exec(`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
			VALUES($1,$2,$3,$4,'application/zip')`,
			buildID, objKey, zipSHA, len(zipBytes))
		exec(`UPDATE publication_builds SET state='succeeded' WHERE id=$1`, buildID)
	}

	histNav := []any{
		map[string]any{
			"targetLocale": "en",
			"items": []any{
				map[string]any{
					"kind":  "page",
					"id":    "v3c-nav-1",
					"label": "Compat Guide",
					"target": map[string]any{
						"kind":       "document",
						"documentId": "v3cdoc",
					},
				},
			},
		},
	}
	histFaqEntry := map[string]any{
		"scope":     "project",
		"projectId": "v3cproj",
		"faqId":     "v3cfaq",
		"revision":  1,
		"locale":    map[string]any{"target": "en", "actual": "en", "fallback": false},
		"audience":  "Public",
		"title":     "How does V3 work?",
		"route":     "/en/faq/v3cfaq",
		"payload": map[string]any{
			"path":      faqV1Path,
			"sha256":    faqV1SHA,
			"mediaType": "application/json",
		},
	}

	v1PubID, v1BuildID := "v3c_pub_v1", "v3c_bld_v1"
	v1Manifest := map[string]any{
		"schema":         "publication",
		"version":        1,
		"publicationId":  v1PubID,
		"site":           map[string]any{"siteId": siteID, "projectId": "v3cproj", "name": "V3 Compat Site", "access": map[string]any{"mode": "public"}},
		"theme":          map[string]any{"name": "Default", "tokens": effectiveTokens},
		"locales":        map[string]any{"default": "en", "targets": []string{"en"}, "missingTranslation": "hide"},
		"productVersion": map[string]any{"productVersionId": "legacy-v1", "label": "Legacy 1.0"},
		"navigation":     histNav,
		"documents": []any{
			map[string]any{
				"documentId": "v3cdoc",
				"spaceId":    "v3cspace",
				"revision":   1,
				"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience":   "Public",
				"title":      "Compat Guide V1",
				"route":      "/en/v3cdoc",
				"body":       docBody,
				"bindings":   map[string]any{"assets": []any{}, "snippets": []any{}, "documents": []any{}, "apis": []any{}},
			},
		},
		"snippets":   []any{},
		"faqs":       []any{histFaqEntry},
		"apis":       []any{},
		"assets":     []any{},
		"resolution": map[string]any{"hidden": []any{}, "archivedSpaces": []any{}},
	}
	seedHistorical(v1PubID, v1BuildID, 1, v1Manifest)

	v2PubID, v2BuildID := "v3c_pub_v2", "v3c_bld_v2"
	v2Manifest := map[string]any{
		"schema":         "publication",
		"version":        2,
		"publicationId":  v2PubID,
		"site":           map[string]any{"siteId": siteID, "projectId": "v3cproj", "name": "V3 Compat Site", "access": map[string]any{"mode": "public"}},
		"theme":          map[string]any{"name": "Default", "tokens": effectiveTokens},
		"locales":        map[string]any{"default": "en", "targets": []string{"en"}, "missingTranslation": "hide"},
		"productVersion": nil,
		"navigation":     histNav,
		"documents": []any{
			map[string]any{
				"documentId": "v3cdoc",
				"spaceId":    "v3cspace",
				"revision":   1,
				"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience":   "Public",
				"title":      "Compat Guide V2",
				"route":      "/en/v3cdoc",
				"body":       docBody,
				"bindings":   map[string]any{"assets": []any{}, "snippets": []any{}, "documents": []any{}, "apis": []any{}},
				"excerptIds": []any{},
			},
		},
		"snippets":   []any{},
		"faqs":       []any{histFaqEntry},
		"apis":       []any{},
		"assets":     []any{},
		"resolution": map[string]any{"hidden": []any{}, "archivedSpaces": []any{}},
		"excerpts":   []any{},
	}
	seedHistorical(v2PubID, v2BuildID, 2, v2Manifest)

	// 3. Generate, Worker-build, and activate Publication V3 (snapshot_no = 3).
	status, _, v3Snap := request("v3cadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, v3Snap, 201, "")
	v3PubID := v3Snap["publicationId"].(string)
	if v3Snap["snapshotNo"] != float64(3) {
		t.Fatalf("expected snapshotNo=3 after V1/V2 history, got %v", v3Snap["snapshotNo"])
	}

	status, _, queuedV3 := request("v3cadmin", "POST", base+"/publications/"+v3PubID+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queuedV3, 201, "")
	v3BuildID := queuedV3["buildId"].(string)
	if e := runBuild(v3BuildID); e != nil {
		t.Fatalf("V3 worker build failed: %v", e)
	}
	status, _, builtV3 := request("v3cadmin", "GET", base+"/builds/"+v3BuildID, nil, nil)
	want(status, builtV3, 200, "")
	if builtV3["state"] != "succeeded" {
		t.Fatalf("expected V3 build succeeded, got %v", builtV3)
	}

	status, _, cmpV3 := request("v3cadmin", "GET", base+"/builds/"+v3BuildID+"/activation", nil, nil)
	want(status, cmpV3, 200, "")
	status, _, actV3 := request("v3cadmin", "POST", base+"/builds/"+v3BuildID+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": cmpV3["comparisonToken"],
	}, nil)
	want(status, actV3, 201, "")

	// Verify V3 detail, FAQ Payload V3 bytes, Public Reader, and Analytics compat.
	status, _, v3Detail := request("v3cadmin", "GET", base+"/publications/"+v3PubID, nil, nil)
	want(status, v3Detail, 200, "")
	v3Manifest := v3Detail["manifest"].(map[string]any)
	if v3Manifest["schema"] != "publication" || v3Manifest["version"] != float64(3) {
		t.Fatalf("V3 manifest schema/version wrong: %v", v3Manifest)
	}
	if _, hasPV := v3Manifest["productVersion"]; hasPV {
		t.Fatalf("V3 manifest must not contain productVersion: %v", v3Manifest["productVersion"])
	}
	v3Faqs := v3Manifest["faqs"].([]any)
	if len(v3Faqs) != 1 {
		t.Fatalf("expected 1 V3 FAQ entry, got %d", len(v3Faqs))
	}
	v3FaqPayloadPath := v3Faqs[0].(map[string]any)["payload"].(map[string]any)["path"].(string)
	v3FaqPayloadRaw := bytesScalar(`SELECT content FROM publication_faq_payloads WHERE publication_id=$1 AND path=$2`, v3PubID, v3FaqPayloadPath)
	var v3FaqObj map[string]any
	if e := json.Unmarshal(v3FaqPayloadRaw, &v3FaqObj); e != nil {
		t.Fatal(e)
	}
	if v3FaqObj["schema"] != "faq-payload" || v3FaqObj["version"] != float64(3) {
		t.Fatalf("FAQ payload must be V3, got %v", v3FaqObj)
	}
	if _, hasPV := v3FaqObj["applicableProductVersionIds"]; hasPV {
		t.Fatalf("FAQ Payload V3 must not contain applicableProductVersionIds: %v", v3FaqObj["applicableProductVersionIds"])
	}

	status, _, pubHead := request("v3coutsider", "GET", "/public/sites/"+siteID+"/publication", nil, nil)
	want(status, pubHead, 200, "")
	if pubHead["publicationId"] != v3PubID {
		t.Fatalf("expected active public publication %s, got %v", v3PubID, pubHead["publicationId"])
	}
	pubManifest := pubHead["manifest"].(map[string]any)
	if pubManifest["version"] != float64(3) {
		t.Fatalf("public manifest version wrong: %v", pubManifest["version"])
	}
	if _, hasPV := pubManifest["productVersion"]; hasPV {
		t.Fatalf("public V3 manifest must not expose productVersion: %v", pubManifest["productVersion"])
	}
	status, _, pubFaqRes := request("v3coutsider", "GET", "/public/sites/"+siteID+"/publication/resources?path="+v3FaqPayloadPath, nil, nil)
	want(status, pubFaqRes, 200, "")
	decodedFaqBytes, e := base64.StdEncoding.DecodeString(pubFaqRes["content"].(string))
	if e != nil {
		t.Fatal(e)
	}
	var decodedFaqV3 map[string]any
	if e := json.Unmarshal(decodedFaqBytes, &decodedFaqV3); e != nil {
		t.Fatal(e)
	}
	if decodedFaqV3["version"] != float64(3) {
		t.Fatalf("public FAQ resource not V3: %v", decodedFaqV3)
	}
	if _, hasPV := decodedFaqV3["applicableProductVersionIds"]; hasPV {
		t.Fatalf("public FAQ V3 resource must not have applicableProductVersionIds: %v", decodedFaqV3["applicableProductVersionIds"])
	}

	// Analytics page view + project analytics read against active V3 manifest.
	v3DocRoute := v3Manifest["documents"].([]any)[0].(map[string]any)["route"].(string)
	status, _, _ = request("v3coutsider", "POST", "/public/sites/"+siteID+"/analytics/page-views", map[string]any{
		"route":              v3DocRoute,
		"anonymousSessionId": "compat-session-0001",
	}, nil)
	if status != http.StatusNoContent {
		t.Fatalf("expected 204 recording V3 page view, got %d", status)
	}
	status, _, analyticsReport := request("v3cadmin", "GET", "/projects/v3cproj/analytics?siteId="+siteID, nil, nil)
	want(status, analyticsReport, 200, "")
	if analyticsReport["report"] == nil {
		t.Fatalf("expected non-null analytics report for active V3 site")
	}

	// 4. Verify historical V1 & V2 detail, closure health audit, and build history.
	status, _, v1Detail := request("v3cadmin", "GET", base+"/publications/"+v1PubID, nil, nil)
	want(status, v1Detail, 200, "")
	v1DetailManifest := v1Detail["manifest"].(map[string]any)
	if v1DetailManifest["version"] != float64(1) {
		t.Fatalf("V1 detail version wrong: %v", v1DetailManifest["version"])
	}
	v1PV, ok := v1DetailManifest["productVersion"].(map[string]any)
	if !ok || v1PV["productVersionId"] != "legacy-v1" {
		t.Fatalf("historical V1 productVersion lost: %v", v1DetailManifest["productVersion"])
	}

	status, _, v2Detail := request("v3cadmin", "GET", base+"/publications/"+v2PubID, nil, nil)
	want(status, v2Detail, 200, "")
	v2DetailManifest := v2Detail["manifest"].(map[string]any)
	if v2DetailManifest["version"] != float64(2) {
		t.Fatalf("V2 detail version wrong: %v", v2DetailManifest["version"])
	}
	if v2PV, hasPV := v2DetailManifest["productVersion"]; !hasPV || v2PV != nil {
		t.Fatalf("historical V2 productVersion altered: present=%v val=%v", hasPV, v2PV)
	}
	if _, hasExcerpts := v2DetailManifest["excerpts"].([]any); !hasExcerpts {
		t.Fatalf("historical V2 excerpts missing: %v", v2DetailManifest["excerpts"])
	}

	for _, pubID := range []string{v1PubID, v2PubID, v3PubID} {
		status, _, health := request("v3cadmin", "GET", base+"/publications/"+pubID+"/health", nil, nil)
		want(status, health, 200, "")
		if health["status"] != "healthy" {
			t.Fatalf("expected healthy closure audit for %s, got %v", pubID, health)
		}
	}

	status, _, hist := request("v3cadmin", "GET", base+"/history", nil, nil)
	want(status, hist, 200, "")
	histItems := hist["items"].([]any)
	if len(histItems) != 3 {
		t.Fatalf("expected 3 history items, got %d", len(histItems))
	}
	seenBuild := map[string]map[string]any{}
	for _, raw := range histItems {
		item := raw.(map[string]any)
		b := item["build"].(map[string]any)
		seenBuild[b["buildId"].(string)] = item
	}
	for _, bid := range []string{v1BuildID, v2BuildID} {
		item := seenBuild[bid]
		if item == nil {
			t.Fatalf("history missing historical build %s", bid)
		}
		if item["artifactStatus"] != "available" || item["rollbackEligible"] != true {
			t.Fatalf("historical build %s should be available & rollbackEligible: %v", bid, item)
		}
	}
	if seenBuild[v3BuildID]["isCurrent"] != true {
		t.Fatalf("expected V3 build to be current: %v", seenBuild[v3BuildID])
	}

	// Capture immutable state snapshots prior to rollback cycles.
	v1ManifestBefore := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, v1PubID)
	v2ManifestBefore := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, v2PubID)
	v3ManifestBefore := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, v3PubID)
	v1FaqBefore := string(bytesScalar(`SELECT content FROM publication_faq_payloads WHERE publication_id=$1 AND path=$2`, v1PubID, faqV1Path))
	v2FaqBefore := string(bytesScalar(`SELECT content FROM publication_faq_payloads WHERE publication_id=$1 AND path=$2`, v2PubID, faqV1Path))
	v3FaqBefore := string(v3FaqPayloadRaw)
	v1ShaBefore := scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, v1BuildID)
	v2ShaBefore := scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, v2BuildID)
	v3ShaBefore := scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, v3BuildID)
	buildCountBefore := scalar(`SELECT count(*)::text FROM publication_builds WHERE site_id=$1`, siteID)

	rollbackTo := func(targetBuildID, reason string) {
		t.Helper()
		status, _, rbCmp := request("v3cadmin", "GET", base+"/builds/"+targetBuildID+"/rollback", nil, nil)
		want(status, rbCmp, 200, "")
		status, _, rbDone := request("v3cadmin", "POST", base+"/builds/"+targetBuildID+"/rollback", map[string]any{
			"comparisonToken": rbCmp["comparisonToken"],
			"confirmed":       true,
			"policyConfirmed": true,
			"reason":          reason,
		}, nil)
		want(status, rbDone, 201, "")
	}

	verifyReaderSearchProjection := func(expectedPubID, expectedDocTitle string, expectedAPIs int) {
		t.Helper()
		serving, e := search.LoadServingPublication(ctx, pool, siteID)
		if e != nil || serving == nil || serving.PublicationID != expectedPubID {
			t.Fatalf("LoadServingPublication(%s) = %+v, %v", expectedPubID, serving, e)
		}
		docs, e := search.BuildReaderDocuments(siteID, serving.PublicationID, serving.Manifest)
		if e != nil || len(docs) != 1 || docs[0].Title != expectedDocTitle {
			t.Fatalf("BuildReaderDocuments(%s) = %+v, %v", expectedPubID, docs, e)
		}
		if verdict, issues, e := search.ValidateReaderDocument(docs[0]); e != nil || verdict != search.VerdictValid {
			t.Fatalf("ValidateReaderDocument(%s): %s %v %v", expectedPubID, verdict, issues, e)
		}
		faqs, e := search.BuildReaderFaqsForServing(ctx, pool, siteID, serving.PublicationID, serving.Manifest)
		if e != nil || len(faqs) != 1 || faqs[0].FaqID != "v3cfaq" {
			t.Fatalf("BuildReaderFaqsForServing(%s) = %+v, %v", expectedPubID, faqs, e)
		}
		if verdict, issues, e := search.ValidateReaderFaqDocument(faqs[0]); e != nil || verdict != search.VerdictValid {
			t.Fatalf("ValidateReaderFaqDocument(%s): %s %v %v", expectedPubID, verdict, issues, e)
		}
		apis, e := search.BuildReaderAPIsForServing(ctx, pool, siteID, serving.PublicationID, serving.Manifest)
		if e != nil || len(apis) != expectedAPIs {
			t.Fatalf("BuildReaderAPIsForServing(%s) = %+v, %v (want %d)", expectedPubID, apis, e, expectedAPIs)
		}
		for _, apiDoc := range apis {
			raw, _ := json.Marshal(apiDoc)
			var decoded any
			_ = json.Unmarshal(raw, &decoded)
			if verdict, issues := search.ValidateReader(decoded); verdict != search.VerdictValid {
				t.Fatalf("ValidateReader API(%s): %s %v", expectedPubID, verdict, issues)
			}
		}
	}
	verifyReaderSearchProjection(v3PubID, "Compat Guide", 1)

	// 5. Rollback V3 -> V2 -> V1 -> V3 and verify reader serves each exact immutable artifact.
	rollbackTo(v2BuildID, "rollback V3 to historical V2")
	status, _, headV2 := request("v3coutsider", "GET", "/public/sites/"+siteID+"/publication", nil, nil)
	want(status, headV2, 200, "")
	if headV2["publicationId"] != v2PubID || headV2["buildId"] != v2BuildID {
		t.Fatalf("rollback to V2 head wrong: %v", headV2)
	}
	if headV2["manifest"].(map[string]any)["version"] != float64(2) {
		t.Fatalf("expected V2 manifest after rollback, got %v", headV2["manifest"])
	}
	verifyReaderSearchProjection(v2PubID, "Compat Guide V2", 0)
	status, _, faqResV2 := request("v3coutsider", "GET", "/public/sites/"+siteID+"/publication/resources?path="+faqV1Path, nil, nil)
	want(status, faqResV2, 200, "")
	rawFaqV2, _ := base64.StdEncoding.DecodeString(faqResV2["content"].(string))
	var parsedFaqV2 map[string]any
	if e := json.Unmarshal(rawFaqV2, &parsedFaqV2); e != nil {
		t.Fatal(e)
	}
	if parsedFaqV2["version"] != float64(1) {
		t.Fatalf("expected historical FAQ v1 on V2 rollback, got %v", parsedFaqV2["version"])
	}

	rollbackTo(v1BuildID, "rollback V2 to historical V1")
	status, _, headV1 := request("v3coutsider", "GET", "/public/sites/"+siteID+"/publication", nil, nil)
	want(status, headV1, 200, "")
	if headV1["publicationId"] != v1PubID || headV1["buildId"] != v1BuildID {
		t.Fatalf("rollback to V1 head wrong: %v", headV1)
	}
	v1ReadManifest := headV1["manifest"].(map[string]any)
	if v1ReadManifest["version"] != float64(1) {
		t.Fatalf("expected V1 manifest after rollback, got %v", v1ReadManifest)
	}
	if pv, _ := v1ReadManifest["productVersion"].(map[string]any); pv["productVersionId"] != "legacy-v1" {
		t.Fatalf("expected historical V1 productVersion after rollback, got %v", v1ReadManifest["productVersion"])
	}
	verifyReaderSearchProjection(v1PubID, "Compat Guide V1", 0)

	rollbackTo(v3BuildID, "restore V3 after historical V1 verification")
	status, _, headV3 := request("v3coutsider", "GET", "/public/sites/"+siteID+"/publication", nil, nil)
	want(status, headV3, 200, "")
	if headV3["publicationId"] != v3PubID || headV3["buildId"] != v3BuildID {
		t.Fatalf("restore to V3 head wrong: %v", headV3)
	}
	v3RestoredManifest := headV3["manifest"].(map[string]any)
	if v3RestoredManifest["version"] != float64(3) {
		t.Fatalf("expected V3 manifest after restore, got %v", v3RestoredManifest)
	}
	if _, hasPV := v3RestoredManifest["productVersion"]; hasPV {
		t.Fatalf("restored V3 manifest must not expose productVersion")
	}
	verifyReaderSearchProjection(v3PubID, "Compat Guide", 1)

	// Verify zero new builds & byte-for-byte immutability across V1, V2, and V3.
	if got := scalar(`SELECT count(*)::text FROM publication_builds WHERE site_id=$1`, siteID); got != buildCountBefore {
		t.Fatalf("rollback unexpectedly changed build count: before=%s after=%s", buildCountBefore, got)
	}
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, v1BuildID) != v1ShaBefore ||
		scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, v2BuildID) != v2ShaBefore ||
		scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, v3BuildID) != v3ShaBefore {
		t.Fatal("rollback rewrote artifact sha256")
	}
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, v1PubID) != v1ManifestBefore ||
		scalar(`SELECT manifest::text FROM publications WHERE id=$1`, v2PubID) != v2ManifestBefore ||
		scalar(`SELECT manifest::text FROM publications WHERE id=$1`, v3PubID) != v3ManifestBefore {
		t.Fatal("rollback rewrote immutable manifest")
	}
	if string(bytesScalar(`SELECT content FROM publication_faq_payloads WHERE publication_id=$1 AND path=$2`, v1PubID, faqV1Path)) != v1FaqBefore ||
		string(bytesScalar(`SELECT content FROM publication_faq_payloads WHERE publication_id=$1 AND path=$2`, v2PubID, faqV1Path)) != v2FaqBefore ||
		string(bytesScalar(`SELECT content FROM publication_faq_payloads WHERE publication_id=$1 AND path=$2`, v3PubID, v3FaqPayloadPath)) != v3FaqBefore {
		t.Fatal("rollback rewrote immutable FAQ payload bytes")
	}
}
