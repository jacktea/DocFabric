package server

// P6-T005: API Definition publication joint journey (ADR-038). Real
// PostgreSQL, HTTP, S3-compatible storage and the real Worker build handler
// consume exact immutable api_definition_revisions through a Project-owned
// api_definition Site source: draft resolution exposes four exclusion
// classes (archived / missing revision / newest invalid / product-version
// mismatch), snapshot freezes one payload per enabled locale, the Worker
// packages those exact bytes, activation serves them anonymously and a later
// revision never rewrites the old Publication or artifact. apiRef consumers
// bind the exact frozen Revision, and references outside that set stay 422.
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

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestApiPublicationIntegration(t *testing.T) {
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
	documentSha := func(document string) (string, int) {
		sum := sha256.Sum256([]byte(document))
		return hex.EncodeToString(sum[:]), len(document)
	}
	doc := importValid30
	docSHA, docSize := documentSha(doc)
	kdoc := func(text string) string {
		return jsonText(map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{"type": "paragraph", "id": "ap-p1", "content": []any{map[string]any{"type": "text", "text": text}}}},
		})
	}
	exec(`INSERT INTO organizations(id,name) VALUES('aporg','API Publish'),('apo2','API Other');
 INSERT INTO users(id,display_name) VALUES('apadmin','Admin'),('apoutsider','Outsider');
 INSERT INTO organization_memberships VALUES('aporg','apadmin','administrator'),('apo2','apadmin','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('approj','aporg','API Site','en','ap0'),('apro2','apo2','Other','en','ap02');
 INSERT INTO project_memberships VALUES('approj','apadmin','administrator'),('apro2','apadmin','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('apspace','approj','Guides'),('apotherspace','apro2','Other');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('apdoc','approj','apspace','ap1'),('apotherdoc','apro2','apotherspace','ap-other-1');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES('apdoc','en','draft',NULL),('apotherdoc','en','draft',NULL);
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('apdoc','en',1,'apwc1','Related guide','Public',$1);
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='apdoc' AND locale='en';
 INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,metadata_version) VALUES
 ('apok','approj','accounts-api','Accounts API','Accounts and balances.','active','ad1'),
 ('apinvalid','approj','legacy-api','Legacy API','Old surface.','active','ad2'),
 ('apmissing','approj','pending-api','Pending API','No revision yet.','active','ad3'),
 ('apversion','approj','beta-api','Beta API','Other product line.','active','ad4'),
 ('apvar','approj','staff-api','Staff API','Staff surface.','active','ad5'),
 ('aparchived','approj','retired-api','Retired API','Retired.','active','ad6'),
 ('apforeign','apro2','foreign-api','Foreign API','Other project.','active','ad7');
 INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at) VALUES
 ('apok',1,'1.3.0','3.0.3','yaml',$2,'{}','{"state":"valid"}','apadmin',$3,$4,clock_timestamp()-interval '2 days'),
 ('apok',2,'1.4.0','3.0.3','yaml',$2,'{}','{"state":"valid"}','apadmin',$3,$4,clock_timestamp()-interval '1 day'),
 ('apinvalid',1,'1.0.0','3.0.3','yaml',$2,'{}','{"state":"valid"}','apadmin',$3,$4,clock_timestamp()-interval '2 days'),
 ('apinvalid',2,'1.0.0-broken','3.0.3','yaml',$2,'{}','{"state":"invalid"}','apadmin',$3,$4,clock_timestamp()),
 ('apversion',1,'2.0.0','3.0.3','yaml',$2,'{}','{"state":"valid"}','apadmin',$3,$4,clock_timestamp()),
 ('apvar',1,'1.0.0','3.0.3','yaml',$2,'{}','{"state":"valid"}','apadmin',$3,$4,clock_timestamp()),
 ('aparchived',1,'1.0.0','3.0.3','yaml',$2,'{}','{"state":"valid"}','apadmin',$3,$4,clock_timestamp());
-- Revisions cannot target an archived definition, so archive after seeding.
 UPDATE api_definitions SET lifecycle='archived' WHERE id='aparchived'`, kdoc("related document body"), doc, docSize, docSHA)
	tokens := map[string]string{}
	for _, user := range []string{"apadmin", "apoutsider"} {
		token := "api-publish-" + user + strings.Repeat("x", 40)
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
			r.Header.Set("Idempotency-Key", fmt.Sprintf("api-publication-%04d-%s", keyCounter, strings.Repeat("k", keyCounter%8)))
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

	status, _, created := request("apadmin", "POST", "/projects/approj/sites", map[string]any{
		"name": "API Portal", "template": "help-center", "ownerUserId": "apadmin",
	}, nil)
	want(status, created, 201, "")
	site := created["siteId"].(string)
	base := "/sites/" + site
	_, siteTag, siteRead := request("apadmin", "GET", base, nil, nil)
	draft := siteRead["draft"].(map[string]any)
	draft["enabledLocales"] = []string{"en", "zh"}
	draft["missingLocalePolicy"] = "hide"
	status, _, saved := request("apadmin", "PUT", base+"/draft", draft, map[string]string{"If-Match": siteTag})
	want(status, saved, 200, "")

	_, sourcesTag, _ := request("apadmin", "GET", base+"/sources", nil, nil)
	status, _, replaced := request("apadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "Guides", "spaceId": "apspace", "rootNodeId": nil},
		{"kind": "api_definition", "label": "Accounts", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apok"},
		{"kind": "api_definition", "label": "Legacy", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apinvalid"},
		{"kind": "api_definition", "label": "Pending", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apmissing"},
		{"kind": "api_definition", "label": "Beta", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apversion"},
		{"kind": "api_definition", "label": "Staff", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apvar"},
		{"kind": "api_definition", "label": "Retired", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "aparchived"},
	}}, map[string]string{"If-Match": sourcesTag})
	want(status, replaced, 200, "")
	// A foreign-Project Definition is the same uniform 422 as an unknown scope.
	_, currentTag, _ := request("apadmin", "GET", base+"/sources", nil, nil)
	status, _, crossProject := request("apadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "api_definition", "label": "Foreign", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apforeign"},
	}}, map[string]string{"If-Match": currentTag})
	want(status, crossProject, 422, "VALIDATION_FAILED")
	// Mixed shape is rejected too: an API source never carries a Space.
	_, currentTag, _ = request("apadmin", "GET", base+"/sources", nil, nil)
	status, _, mixed := request("apadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "api_definition", "label": "Mixed", "spaceId": "apspace", "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apok"},
	}}, map[string]string{"If-Match": currentTag})
	want(status, mixed, 422, "VALIDATION_FAILED")
	if scalar(`SELECT sources::text FROM site_sources WHERE site_id=$1`, site) == "" {
		t.Fatal("rejected source replacement erased the stored draft")
	}

	status, _, resolution := request("apadmin", "GET", base+"/sources/resolution", nil, nil)
	want(status, resolution, 200, "")
	apiResolution := resolution["apis"].(map[string]any)
	if _, hasVersionMismatch := apiResolution["excludedVersionMismatch"]; hasVersionMismatch {
		t.Fatalf("unexpected excludedVersionMismatch on API resolution: %v", apiResolution)
	}
	if apiResolution["definitions"] != float64(6) || apiResolution["candidates"] != float64(3) ||
		apiResolution["publishedRevisions"] != float64(6) || apiResolution["noUsableRevision"] != float64(2) ||
		apiResolution["excludedInvalidRevision"] != float64(1) || apiResolution["excludedMissingRevision"] != float64(1) {
		t.Fatalf("API draft funnel wrong: %v", apiResolution)
	}
	archived := apiResolution["archivedDefinitions"].([]any)
	if len(archived) != 1 || archived[0] != "aparchived" {
		t.Fatalf("archived definition not observed: %v", archived)
	}
	if resolution["dedupedCandidates"] != float64(1) {
		t.Fatalf("API sources leaked into the Document pool: %v", resolution["dedupedCandidates"])
	}
	entries := resolution["sources"].([]any)
	invalidEntry := map[string]any{}
	for _, raw := range entries {
		entry := raw.(map[string]any)
		if entry["apiDefinitionId"] == "apinvalid" {
			invalidEntry = entry
		}
	}
	invalidAPI := invalidEntry["api"].(map[string]any)
	if invalidEntry["kind"] != "api_definition" || invalidAPI["definitionRevision"] != float64(2) ||
		invalidAPI["validationState"] != "invalid" || invalidAPI["noUsableRevision"] != true ||
		invalidAPI["excludedReason"] != "invalid_revision" {
		t.Fatalf("invalid newest revision must stay visible and rejected: %v", invalidEntry)
	}

	// ---- Snapshot: one exact revision per definition and target locale ------
	status, _, snapshot := request("apadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot, 201, "")
	publication := snapshot["publicationId"].(string)
	manifestText := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication)
	var manifest map[string]any
	if err := json.Unmarshal([]byte(manifestText), &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest["schema"] != "publication" || manifest["version"] != float64(3) {
		t.Fatalf("manifest schema/version wrong: schema=%v version=%v", manifest["schema"], manifest["version"])
	}
	if _, hasPV := manifest["productVersion"]; hasPV {
		t.Fatalf("V3 manifest must not contain productVersion: %v", manifest["productVersion"])
	}
	apis := manifest["apis"].([]any)
	if len(apis) != 6 {
		t.Fatalf("manifest apis wrong: %d", len(apis))
	}
	for _, raw := range apis {
		entry := raw.(map[string]any)
		if entry["audience"] != "Public" || entry["scope"] != "project" || entry["projectId"] != "approj" {
			t.Fatalf("API entry identity wrong: %v", entry)
		}
		if entry["apiDefinitionId"] == "apok" && entry["definitionRevision"] != float64(2) {
			t.Fatalf("API snapshot did not pin the newest revision: %v", entry)
		}
		if entry["apiDefinitionId"] == "apinvalid" {
			t.Fatalf("invalid revision entered the snapshot: %v", entry)
		}
		locale := entry["locale"].(map[string]any)
		if locale["fallback"] != false || locale["actual"] != locale["target"] {
			t.Fatalf("API locale binding wrong: %v", entry)
		}
		if !strings.Contains(entry["route"].(string), "/api/accounts-api") && entry["apiDefinitionId"] == "apok" {
			t.Fatalf("API route missing slug: %v", entry)
		}
	}
	// apiVersion stays a snapshot field and never replaces the product version.
	for _, raw := range apis {
		entry := raw.(map[string]any)
		if entry["apiDefinitionId"] == "apok" && entry["apiVersion"] != "1.4.0" {
			t.Fatalf("apiVersion wrong: %v", entry)
		}
	}
	summaryText := scalar(`SELECT summary::text FROM publications WHERE id=$1`, publication)
	var summary map[string]any
	if err := json.Unmarshal([]byte(summaryText), &summary); err != nil {
		t.Fatal(err)
	}
	apiSummary := summary["apis"].(map[string]any)
	if apiSummary["definitions"] != float64(3) || apiSummary["published"] != float64(3) ||
		apiSummary["entries"] != float64(6) || apiSummary["noUsableRevision"] != float64(2) {
		t.Fatalf("API snapshot summary wrong: %v", apiSummary)
	}
	payloadRows := scalar(`SELECT count(*)::text FROM publication_api_payloads WHERE publication_id=$1`, publication)
	if payloadRows != "6" {
		t.Fatalf("API payload rows wrong: %s", payloadRows)
	}
	payloadText := func(definition, locale string) string {
		var content []byte
		if err := pool.QueryRow(ctx, `SELECT content FROM publication_api_payloads WHERE publication_id=$1 AND api_definition_id=$2 AND locale=$3`, publication, definition, locale).Scan(&content); err != nil {
			t.Fatal(err)
		}
		return string(content)
	}
	firstPayloadText := payloadText("apok", "en")
	var firstPayload map[string]any
	if err := json.Unmarshal([]byte(firstPayloadText), &firstPayload); err != nil {
		t.Fatal(err)
	}
	if firstPayload["schema"] != "api-payload" || firstPayload["version"] != float64(1) ||
		firstPayload["apiDefinitionId"] != "apok" || firstPayload["definitionRevision"] != float64(2) ||
		firstPayload["apiVersion"] != "1.4.0" {
		t.Fatalf("API payload identity wrong: %v", firstPayload)
	}
	if firstPayload["document"] != doc || firstPayload["documentSha256"] != docSHA || firstPayload["documentByteSize"] != float64(docSize) {
		t.Fatal("API payload lost the verbatim revision bytes")
	}
	if firstPayload["contract"] == nil {
		t.Fatal("API payload lost the parsed contract")
	}

	// ---- Worker packages the frozen bytes; activation serves them ----------
	status, _, queued := request("apadmin", "POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, queued, 201, "")
	build1 := queued["buildId"].(string)
	if e := runBuild(build1); e != nil {
		t.Fatalf("worker build failed: %v", e)
	}
	status, _, built := request("apadmin", "GET", base+"/builds/"+build1, nil, nil)
	want(status, built, 200, "")
	if built["state"] != "succeeded" {
		t.Fatalf("API build not succeeded: %v", built)
	}
	warnings, _ := built["warnings"].([]any)
	sawHidden, sawArchived := false, false
	for _, warning := range warnings {
		if warning == "hidden_content" {
			sawHidden = true
		}
		if warning == "archived_sources" {
			sawArchived = true
		}
	}
	if !sawHidden || !sawArchived {
		t.Fatalf("API build warnings wrong: %v", warnings)
	}
	status, _, content := request("apadmin", "GET", base+"/builds/"+build1+"/content", nil, nil)
	want(status, content, 200, "")
	archiveBytes, e := base64.StdEncoding.DecodeString(content["contentBase64"].(string))
	if e != nil {
		t.Fatal(e)
	}
	zr, e := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
	if e != nil {
		t.Fatal(e)
	}
	apiFiles := 0
	for _, file := range zr.File {
		if strings.HasPrefix(file.Name, "apis/") {
			apiFiles++
		}
	}
	if len(zr.File) != 8 || apiFiles != 6 {
		t.Fatalf("artifact file set wrong: %d total / %d API payloads", len(zr.File), apiFiles)
	}
	status, _, comparison := request("apadmin", "GET", base+"/builds/"+build1+"/activation", nil, nil)
	want(status, comparison, 200, "")
	status, _, activated := request("apadmin", "POST", base+"/builds/"+build1+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, activated, 201, "")
	status, publicHead := publicRequest("/public/sites/" + site + "/publication")
	want(status, publicHead, 200, "")
	publicApis := publicHead["manifest"].(map[string]any)["apis"].([]any)
	if len(publicApis) != 6 {
		t.Fatal("public manifest lost API entries")
	}
	path := ""
	for _, raw := range publicApis {
		entry := raw.(map[string]any)
		if entry["apiDefinitionId"] == "apok" && entry["locale"].(map[string]any)["target"] == "en" {
			path = entry["payload"].(map[string]any)["path"].(string)
		}
	}
	if path != "apis/apok/r2-en.json" {
		t.Fatalf("API payload path wrong: %s", path)
	}
	status, resource := publicRequest("/public/sites/" + site + "/publication/resources?path=" + path)
	want(status, resource, 200, "")
	resourceBytes, e := base64.StdEncoding.DecodeString(resource["content"].(string))
	if e != nil || string(resourceBytes) != payloadText("apok", "en") {
		t.Fatal("public API payload is not the frozen payload")
	}
	if !strings.Contains(string(resourceBytes), "Accounts API") {
		t.Fatal("public API payload lost the definition title")
	}

	// ---- A later revision never rewrites the frozen Publication/artifact ----
	exec(`INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at)
 VALUES('apok',3,'1.5.0','3.0.3','yaml',$1,'{}','{"state":"valid"}','apadmin',$2,$3,clock_timestamp())`, doc, docSize, docSHA)
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifestText {
		t.Fatal("a later revision rewrote the frozen snapshot")
	}
	if payloadText("apok", "en") != firstPayloadText {
		t.Fatal("a later revision rewrote the frozen payload")
	}
	status, _, resolution2 := request("apadmin", "GET", base+"/sources/resolution", nil, nil)
	want(status, resolution2, 200, "")
	if resolution2["apis"].(map[string]any)["candidates"] != float64(3) {
		t.Fatalf("resolution drifted after new revision: %v", resolution2["apis"])
	}
	status, _, snapshot2 := request("apadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, snapshot2, 201, "")
	publication2 := snapshot2["publicationId"].(string)
	if scalar(`SELECT manifest->'apis' FROM publications WHERE id=$1`, publication2) == "" {
		t.Fatal("second snapshot missing APIs")
	}
	apis2Text := scalar(`SELECT manifest->'apis' FROM publications WHERE id=$1`, publication2)
	if !strings.Contains(apis2Text, `"definitionRevision": 3`) || !strings.Contains(apis2Text, `"apiVersion": "1.5.0"`) {
		t.Fatalf("second snapshot did not pin the new revision: %s", apis2Text)
	}

	// ---- Archived definition drops out of new snapshots, old bytes stay ----
	exec(`UPDATE api_definitions SET lifecycle='archived', metadata_version='ad8' WHERE id='apok'`)
	status, _, resolution3 := request("apadmin", "GET", base+"/sources/resolution", nil, nil)
	want(status, resolution3, 200, "")
	apis3 := resolution3["apis"].(map[string]any)
	if apis3["candidates"] != float64(2) {
		t.Fatalf("archived definition still candidate: %v", apis3)
	}
	archived3 := apis3["archivedDefinitions"].([]any)
	foundArchived := false
	for _, id := range archived3 {
		if id == "apok" {
			foundArchived = true
		}
	}
	if !foundArchived {
		t.Fatalf("archived definition not listed: %v", archived3)
	}
	if payloadText("apok", "en") != firstPayloadText {
		t.Fatal("archive rewrote the first fixed payload")
	}

	// ---- apiRef binds the exact frozen Revision; outside that set is 422 ----
	// apok is archived and apinvalid has an invalid latest revision, so apvar is
	// one of the active fixed candidates while apinvalid is outside the funnel. A
	// consumer referencing apvar binds r1 for the document's target locale; a
	// consumer referencing apinvalid must not resolve an older valid revision or
	// silently drop the block.
	exec(`INSERT INTO spaces(id,project_id,name) VALUES('aprefspace','approj','Bindings'),('aprefbad','approj','Bad');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('aprefgood','approj','aprefspace','ap-ref-1'),('aprefbad','approj','aprefbad','ap-ref-2');
 INSERT INTO document_variants(document_id,locale,editorial_state,approved_revision) VALUES('aprefgood','en','draft',NULL),('aprefbad','en','draft',NULL);
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('aprefgood','en',1,'ap-ref-wc','API reference','Public',$1),
        ('aprefbad','en',1,'ap-ref-wc-2','Bad reference','Public',$2);
 UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('aprefgood','aprefbad') AND locale='en'`,
		jsonText(map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{"type": "apiRef", "id": "ap-ref", "attrs": map[string]any{"apiDefinitionId": "apvar"}}},
		}),
		jsonText(map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{"type": "apiRef", "id": "ap-ref-bad", "attrs": map[string]any{"apiDefinitionId": "apinvalid"}}},
		}))
	_, refTag, _ := request("apadmin", "GET", base+"/sources", nil, nil)
	status, _, refSources := request("apadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "api_definition", "label": "Staff", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apvar"},
		{"kind": "space", "label": "Bindings", "spaceId": "aprefspace", "rootNodeId": nil},
	}}, map[string]string{"If-Match": refTag})
	want(status, refSources, 200, "")
	status, _, bound := request("apadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, bound, 201, "")
	boundManifestText := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, bound["publicationId"])
	var boundManifest map[string]any
	if e := json.Unmarshal([]byte(boundManifestText), &boundManifest); e != nil {
		t.Fatal(e)
	}
	boundDocs := boundManifest["documents"].([]any)
	if len(boundDocs) != 1 {
		t.Fatalf("binding snapshot documents wrong: %v", boundDocs)
	}
	bindings := boundDocs[0].(map[string]any)["bindings"].(map[string]any)
	apiBindings := bindings["apis"].([]any)
	if len(apiBindings) != 1 {
		t.Fatalf("apiRef binding missing: %v", bindings)
	}
	binding := apiBindings[0].(map[string]any)
	if binding["blockId"] != "ap-ref" || binding["apiDefinitionId"] != "apvar" ||
		binding["definitionRevision"] != float64(1) || binding["targetLocale"] != "en" {
		t.Fatalf("apiRef binding wrong: %v", binding)
	}
	// Replacing the source space with the bad reference's Space makes only the
	// out-of-funnel consumer visible; generation must reject it by pointer.
	_, badTag, _ := request("apadmin", "GET", base+"/sources", nil, nil)
	status, _, badSources := request("apadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
		{"kind": "api_definition", "label": "Staff", "spaceId": nil, "rootNodeId": nil, "categoryId": nil, "apiDefinitionId": "apvar"},
		{"kind": "space", "label": "Bad", "spaceId": "aprefbad", "rootNodeId": nil},
	}}, map[string]string{"If-Match": badTag})
	want(status, badSources, 200, "")
	status, _, rejected := request("apadmin", "POST", base+"/publications", map[string]any{}, nil)
	want(status, rejected, 422, "VALIDATION_FAILED")
	issues, _ := rejected["errors"].([]any)
	found := false
	for _, item := range issues {
		issue := item.(map[string]any)
		if strings.Contains(issue["pointer"].(string), "/blocks/ap-ref-bad") && issue["code"] == "inconsistent" {
			found = true
		}
	}
	if !found {
		t.Fatalf("out-of-funnel apiRef block was not rejected: %v", rejected)
	}
}
