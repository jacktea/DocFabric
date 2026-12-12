package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

type interruptedCleanupStorage struct {
	*storage.Client
	fail bool
}

func (s *interruptedCleanupStorage) Delete(ctx context.Context, key string) error {
	if s.fail {
		return context.DeadlineExceeded
	}
	return s.Client.Delete(ctx, key)
}

// This suite seeds retained history after predecessor suites that assert empty tables.
func TestAssetCleanupIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration")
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
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
	defer server.Close()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	scalar := func(sql string, args ...any) (result string) {
		t.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	exec(`INSERT INTO organizations(id,name) VALUES('cleanup-org','Cleanup');
 INSERT INTO users(id,display_name) VALUES('cleanup-admin','Admin'),('cleanup-viewer','Viewer');
 INSERT INTO organization_memberships VALUES('cleanup-org','cleanup-admin','administrator'),('cleanup-org','cleanup-viewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
 ('cleanup-project','cleanup-org','Cleanup Project','en','cleanup1'),
 ('cleanup-other','cleanup-org','Other Project','en','cleanup1'),
 ('cleanup-archive','cleanup-org','Archived Project','en','cleanup1');
 INSERT INTO project_memberships VALUES
 ('cleanup-project','cleanup-admin','administrator'),('cleanup-project','cleanup-viewer','viewer'),
 ('cleanup-archive','cleanup-admin','administrator');
 UPDATE projects SET lifecycle='archived' WHERE id='cleanup-archive';
 INSERT INTO spaces(id,project_id,name) VALUES('cleanup-space','cleanup-project','Private source title');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
 ('cleanup-doc','cleanup-project','cleanup-space','doc1');
 INSERT INTO document_variants(document_id,locale) VALUES('cleanup-doc','en'),('cleanup-doc','zh');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES('cleanup-doc','en','wd1','Seed','Internal','{"schema":"kdoc","version":1,"type":"document","content":[]}'),
 ('cleanup-doc','zh','wd2','Second Locale','Internal','{"schema":"kdoc","version":1,"type":"document","content":[]}');
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('cleanup-faq','cleanup-project','faq1');
 INSERT INTO faq_variants(faq_id,locale) VALUES('cleanup-faq','en');
 INSERT INTO snippets(id,project_id,name) VALUES('cleanup-snippet','cleanup-project','Private snippet');
 INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version)
 VALUES('cleanup-site','cleanup-project','cleanup-admin',
 '{"name":"Cleanup Site","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}','site1');
 INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
 VALUES('cleanup-pub','cleanup-site','cleanup-project','{"assets":[{"assetId":"cleanup-pub-asset","version":1}]}','{}','{}','cleanup-admin','pub1');
 INSERT INTO site_previews(id,site_id,project_id,publication_id,created_by,metadata_version,configuration_digest,content_generation,permission_generation,lifecycle_context)
 VALUES('cleanup-preview','cleanup-site','cleanup-project','cleanup-pub','cleanup-admin','preview1',repeat('a',64),0,0,'active');
 INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
 SELECT 'cleanup-pub','cleanup-faq','en','faqs/cleanup-faq/r1-en.json',repeat('b',64),'application/json',length(payload),convert_to(payload,'UTF8')
 FROM (VALUES ('{"bindings":{"assets":[{"assetId":"cleanup-payload","version":1}]}}')) p(payload);
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('cleanup-doc','en',1,'wd1','Private revision','Internal',
 '{"type":"document","content":[{"type":"table","content":[{"type":"attachment","attrs":{"assetId":"cleanup-revision"}}]}]}');
 INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 VALUES('cleanup-faq','en','fq1','Private FAQ','Internal','{"content":[{"type":"image","attrs":{"assetId":"cleanup-faq-draft"}}]}');
 INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
 VALUES('cleanup-faq','en',1,'fq1','Private FAQ','Internal','{"content":[{"type":"image","attrs":{"assetId":"cleanup-faq-revision"}}]}');
 INSERT INTO snippet_working_copies(snippet_id,locale,version,body)
 VALUES('cleanup-snippet','en','sn1','{"content":[{"type":"image","attrs":{"assetId":"cleanup-snippet-draft"}}]}');
 INSERT INTO snippet_revisions(snippet_id,locale,revision_no,body)
 VALUES('cleanup-snippet','en',1,'{"content":[{"type":"attachment","attrs":{"assetId":"cleanup-snippet-revision"}}]}');`)
	tokens := map[string]string{}
	for _, role := range []string{"admin", "viewer"} {
		token := "cleanup-fixture-" + role + strings.Repeat("x", 40)
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')",
			hex.EncodeToString(sum[:]), "cleanup-"+role)
		tokens[role] = token
	}
	request := func(op, method, route, role, body string, headers map[string]string, status int) liveProjectResult {
		t.Helper()
		req, err := http.NewRequest(method, server.URL+"/api/v1"+route, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if token := tokens[role]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != status {
			t.Fatalf("%s %s: got %d, expected %d: %s", method, route, res.StatusCode, status, raw)
		}
		var decoded map[string]any
		if len(raw) > 0 && json.Unmarshal(raw, &decoded) != nil {
			t.Fatalf("invalid JSON: %s", raw)
		}
		wireHeaders := map[string]string{}
		for _, header := range []string{"Content-Type", "Cache-Control", "ETag", "WWW-Authenticate"} {
			if value := res.Header.Get(header); value != "" {
				wireHeaders[strings.ToLower(header)] = value
			}
		}
		capture, _ := json.Marshal(map[string]any{"operationId": op, "status": status,
			"input": map[string]any{"headers": wireHeaders, "body": decoded}})
		t.Logf("LIVE_CONTRACT %s", capture)
		return liveProjectResult{status: status, etag: res.Header.Get("ETag"), body: decoded, raw: raw}
	}
	const project = "/projects/cleanup-project"
	const path = project + "/asset-cleanup"
	key := func(value string) map[string]string {
		return map[string]string{"Idempotency-Key": "p2-t035-integration-" + strings.ReplaceAll(value, ".", "-")}
	}
	request("getLatestAssetCleanup", "GET", path, "", "", nil, 401)
	request("getLatestAssetCleanup", "GET", path, "viewer", "", nil, 403)
	request("getLatestAssetCleanup", "GET", "/projects/cleanup-other/asset-cleanup", "admin", "", nil, 404)
	request("startAssetCleanup", "POST", "/projects/cleanup-archive/asset-cleanup", "admin", "", key("archive"), 409)
	request("getLatestAssetCleanup", "GET", path, "admin", "", nil, 204)

	// Exact source/version guards. The Publication pins v1 and the identity
	// has v2; even unreferenced v2 must remain available.
	protected := []string{"cleanup-revision", "cleanup-faq-draft", "cleanup-faq-revision",
		"cleanup-snippet-draft", "cleanup-snippet-revision", "cleanup-pub-asset", "cleanup-payload"}
	for _, id := range protected {
		exec("INSERT INTO assets(id,project_id,name) VALUES($1::text,'cleanup-project',$1::text)", id)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
 SELECT id,1,'cleanup-test/'||id,'image/png',1,repeat('d',64),clock_timestamp()-interval '1 day'
 FROM assets WHERE project_id='cleanup-project';
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
 VALUES('cleanup-pub-asset',2,'cleanup-test/published-v2','image/png',1,repeat('e',64),clock_timestamp()-interval '1 day');`)
	// The writer paths above recorded all source types, including the nested
	// attachment and the standalone payload.
	if n := scalar(`SELECT count(*)::text FROM asset_content_references WHERE project_id='cleanup-project'`); n != "7" {
		t.Fatalf("reference ledger coverage = %s, expected 7", n)
	}
	create := func(name string) string {
		res := request("createAsset", "POST", project+"/assets", "admin",
			fmt.Sprintf(`{"name":%q,"mediaType":"image/png","content":"aW1hZ2U="}`, name), key(name), 201)
		return res.body["assetId"].(string)
	}
	replace := func(id, suffix string) {
		request("replaceAsset", "POST", "/assets/"+id+"/versions", "admin",
			`{"mediaType":"image/png","content":"djI="}`, key(suffix), 201)
	}
	unused := create("unreferenced.png")
	v1 := request("queryAssets", "GET", project+"/assets/query?q=unreferenced", "admin", "", nil, 200)
	if summary := v1.body["items"].([]any)[0].(map[string]any)["currentVersion"].(map[string]any); summary["version"] != float64(1) || summary["mediaType"] != "image/png" || summary["byteSize"] != float64(5) {
		t.Fatalf("wrong initial summary: %s", v1.raw)
	}
	request("replaceAsset", "POST", "/assets/"+unused+"/versions", "admin",
		`{"mediaType":"application/pdf","content":"djI="}`, key("unused-v2"), 201)
	v2 := request("queryAssets", "GET", project+"/assets/query?q=unreferenced&mediaType=application%2Fpdf", "admin", "", nil, 200)
	if summary := v2.body["items"].([]any)[0].(map[string]any)["currentVersion"].(map[string]any); summary["version"] != float64(2) || summary["mediaType"] != "application/pdf" || summary["byteSize"] != float64(2) {
		t.Fatalf("wrong replacement summary: %s", v2.raw)
	}
	original := request("getAssetVersionContent", "GET", "/assets/"+unused+"/versions/1/content", "admin", "", nil, 200)
	if original.body["content"] != "aW1hZ2U=" || original.body["mediaType"] != "image/png" {
		t.Fatalf("replacement changed original bytes: %s", original.raw)
	}
	racing := create("new-reference.png")
	replaced := create("replaced-later.png")
	moved := create("moved-later.png")
	// Use isolated historical timestamps without weakening the version
	// immutability guard in product code.
	exec(`ALTER TABLE asset_versions DISABLE TRIGGER asset_versions_immutable`)
	exec(`UPDATE asset_versions SET created_at=clock_timestamp()-interval '1 day'
 WHERE asset_id IN ($1,$2,$3,$4)`, unused, racing, replaced, moved)
	exec(`ALTER TABLE asset_versions ENABLE TRIGGER asset_versions_immutable`)
	fresh := create("first-save-grace.png")
	exec(`INSERT INTO assets(id,project_id,name) VALUES('0-cleanup-concurrent','cleanup-project','Concurrent writer');
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
 VALUES('0-cleanup-concurrent',1,'cleanup-test/concurrent','image/png',1,repeat('f',64),clock_timestamp()-interval '1 day')`)
	keys := []string{
		scalar("SELECT object_key FROM asset_versions WHERE asset_id=$1 AND version=1", unused),
		scalar("SELECT object_key FROM asset_versions WHERE asset_id=$1 AND version=2", unused),
	}
	cursor := request("listAssets", "GET", project+"/assets?limit=1", "admin", "", nil, 200).body["nextCursor"].(string)
	const browse = project + "/assets/query?limit=1&sort=name&direction=desc"
	browseBefore := request("queryAssets", "GET", browse, "admin", "", nil, 200)
	if browseBefore.body["items"].([]any)[0].(map[string]any)["assetId"] != unused {
		t.Fatalf("retirement fixture must be the browse cursor boundary: %s", browseBefore.raw)
	}
	browseCursor := browseBefore.body["nextCursor"].(string)
	initial := request("startAssetCleanup", "POST", path, "admin", "", key("start"), 202)
	id := initial.body["jobId"].(string)
	job := path + "/" + id
	dedupe := request("startAssetCleanup", "POST", path, "admin", "", key("alias"), 202)
	if dedupe.body["jobId"] != id {
		t.Fatal("parallel start did not converge to the same job")
	}
	conflict := request("actOnAssetCleanup", "POST", job, "admin", `{"action":"confirm"}`, nil, 409)
	if conflict.body["code"] != "ASSET_CLEANUP_STATE" {
		t.Fatal(conflict.body)
	}
	step := func(target worker.AssetCleanupStorage) {
		t.Helper()
		work, err := worker.ProcessAssetCleanup(ctx, pool, target, logger)
		if err != nil || !work {
			t.Fatalf("worker step did not progress: %t, %v", work, err)
		}
	}
	step(store)
	found := request("getAssetCleanup", "GET", job, "admin", "", nil, 200)
	if found.body["state"] != "awaiting_confirmation" || found.body["candidateCount"] != float64(5) ||
		strings.Contains(string(found.raw), "Private") || strings.Contains(string(found.raw), fresh) {
		t.Fatalf("wrong candidate set: %s", found.raw)
	}
	request("getAssetCleanup", "GET", "/projects/cleanup-archive/asset-cleanup/"+id, "admin", "", nil, 404)

	folder := request("createAssetFolder", "POST", project+"/asset-folders", "admin",
		`{"name":"Organized after scan"}`, key("cleanup-folder"), 201).body["assetFolderId"]
	basis := scalar("SELECT metadata_version FROM assets WHERE id=$1", moved)
	request("moveAssets", "POST", project+"/assets/move", "admin",
		fmt.Sprintf(`{"folderId":%q,"items":[{"assetId":%q,"metadataVersion":%q}]}`, folder, moved, basis), key("move-after-scan"), 200)
	request("actOnAssetCleanup", "POST", job, "admin", `{"action":"confirm"}`, nil, 200)
	request("actOnAssetCleanup", "POST", job, "admin", `{"action":"confirm"}`, nil, 200)
	const draftPath = "/documents/cleanup-doc/draft?locale=en"
	initialDraft := request("getWorkingCopy", "GET", draftPath, "admin", "", nil, 200)
	save := func(tag, ref string, status int) liveProjectResult {
		t.Helper()
		return request("saveWorkingCopy", "PUT", draftPath, "admin", fmt.Sprintf(
			`{"title":"New title","audience":"Internal","expectedApprovedRevision":null,
 "body":{"schema":"kdoc","version":1,"type":"document","content":[{"id":"cleanup-image","type":"image","attrs":{"assetId":%q}}]}}`, ref),
			map[string]string{"If-Match": tag}, status)
	}
	saved := save(initialDraft.etag, racing, 200)
	replace(replaced, "replaced-after-confirm")
	// Hold a new formal reference uncommitted while the cleanup tries to
	// retire the same identity. It cannot pass the asset row lock.
	writer, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback(ctx)
	_, err = writer.Exec(ctx, `UPDATE document_working_copies SET body='{
 "schema":"kdoc","version":1,"type":"document","content":[{"type":"attachment","id":"writer-lock","attrs":{"assetId":"0-cleanup-concurrent"}}]
 }' WHERE document_id='cleanup-doc' AND locale='zh'`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = worker.ProcessAssetCleanup(ctx, pool, store, logger)
	var dbErr *pgconn.PgError
	if !errors.As(err, &dbErr) || dbErr.Code != "55P03" {
		t.Fatalf("retirement must wait for the reference transaction: %v", err)
	}
	if err := writer.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	step(store)

	// Inject rollback after journal insertion and version-row deletion. All
	// bytes must remain readable and no object reclamation may be scheduled.
	exec(fmt.Sprintf(`CREATE FUNCTION cleanup_test_abort() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF OLD.id='%s' THEN RAISE EXCEPTION 'injected retirement rollback'; END IF; RETURN OLD; END $$;
 CREATE TRIGGER cleanup_test_abort BEFORE DELETE ON assets FOR EACH ROW EXECUTE FUNCTION cleanup_test_abort()`, unused))
	rolledBack := false
	for range 4 {
		_, err := worker.ProcessAssetCleanup(ctx, pool, store, logger)
		if err != nil {
			if !strings.Contains(err.Error(), "injected retirement rollback") {
				t.Fatal(err)
			}
			rolledBack = true
			break
		}
	}
	if !rolledBack {
		t.Fatal("did not exercise retirement rollback")
	}
	if n := scalar("SELECT count(*)::text FROM asset_cleanup_objects WHERE job_id=$1", id); n != "0" {
		t.Fatal("failed retirement left a deletion journal")
	}
	for _, object := range keys {
		if _, err := store.Get(ctx, object); err != nil {
			t.Fatal("failed retirement erased a readable object", err)
		}
	}
	exec("DROP TRIGGER cleanup_test_abort ON assets; DROP FUNCTION cleanup_test_abort()")

	fault := &interruptedCleanupStorage{Client: store, fail: true}
	for i := 0; i < 12; i++ {
		state := scalar("SELECT state FROM asset_cleanup_jobs WHERE id=$1", id)
		if state == "failed" {
			break
		}
		step(fault)
		exec("UPDATE asset_cleanup_objects SET available_at=clock_timestamp() WHERE job_id=$1", id)
	}
	failed := request("getAssetCleanup", "GET", job, "admin", "", nil, 200)
	if failed.body["state"] != "failed" || failed.body["failedCount"] != float64(1) {
		t.Fatalf("expected bounded failure: %s", failed.raw)
	}
	request("getAssetVersionContent", "GET", "/assets/"+unused+"/versions/1/content", "admin", "", nil, 404)
	continuedAssets := request("listAssets", "GET", project+"/assets?limit=1&cursor="+cursor, "admin", "", nil, 200)
	for next := continuedAssets.body["nextCursor"]; next != nil; {
		for _, rawItem := range continuedAssets.body["items"].([]any) {
			if rawItem.(map[string]any)["assetId"] == unused {
				t.Fatalf("retired asset appeared in keyset continuation: %s", continuedAssets.raw)
			}
		}
		continuedAssets = request("listAssets", "GET", project+"/assets?limit=1&cursor="+next.(string), "admin", "", nil, 200)
		next = continuedAssets.body["nextCursor"]
	}
	browseAfter := request("queryAssets", "GET", browse, "admin", "", nil, 200)
	browseContinued := request("queryAssets", "GET", browse+"&cursor="+browseCursor, "admin", "", nil, 200)
	afterID := browseAfter.body["items"].([]any)[0].(map[string]any)["assetId"]
	if afterID == unused || browseContinued.body["items"].([]any)[0].(map[string]any)["assetId"] != afterID {
		t.Fatalf("retired boundary did not resume on live data: %s; %s", browseAfter.raw, browseContinued.raw)
	}
	noRetired := request("queryAssets", "GET", project+"/assets/query?q=unreferenced", "admin", "", nil, 200)
	if len(noRetired.body["items"].([]any)) != 0 || noRetired.body["nextCursor"] != nil {
		t.Fatalf("query still exposes retired metadata: %s", noRetired.raw)
	}
	stale := save(saved.etag, unused, 422)
	issues := stale.body["errors"].([]any)
	if issues[0].(map[string]any)["code"] != "asset_unavailable" {
		t.Fatalf("retired reference did not return repair feedback: %s", stale.raw)
	}
	unchanged := request("getWorkingCopy", "GET", draftPath, "admin", "", nil, 200)
	if unchanged.etag != saved.etag || !strings.Contains(string(unchanged.raw), racing) {
		t.Fatal("failed reference save changed persisted draft")
	}

	request("actOnAssetCleanup", "POST", job, "admin", `{"action":"retry"}`, nil, 200)
	for i := 0; i < 8 && scalar("SELECT state FROM asset_cleanup_jobs WHERE id=$1", id) != "completed"; i++ {
		step(store)
	}
	complete := request("getAssetCleanup", "GET", job, "admin", "", nil, 200)
	if complete.body["state"] != "completed" || complete.body["deletedCount"] != float64(1) || complete.body["skippedCount"] != float64(4) {
		t.Fatalf("wrong cleanup outcome: %s", complete.raw)
	}
	if state := scalar("SELECT state FROM asset_cleanup_candidates WHERE job_id=$1 AND asset_id=$2", id, moved); state != "skipped" {
		t.Fatalf("moved candidate: got %s, want skipped", state)
	}
	request("getAssetVersionContent", "GET", "/assets/"+moved+"/versions/1/content", "admin", "", nil, 200)
	replay := request("startAssetCleanup", "POST", path, "admin", "", key("alias"), 202)
	if replay.body["jobId"] != id || replay.body["state"] != "completed" {
		t.Fatal("deduplicated key started a second scan")
	}
	request("createAsset", "POST", project+"/assets", "admin",
		`{"name":"unreferenced.png","mediaType":"image/png","content":"aW1hZ2U="}`, key("unreferenced.png"), 404)
	for _, object := range keys {
		if _, err := store.Get(ctx, object); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("exact source object was not reclaimed: %v", err)
		}
	}
	if n := scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='cleanup-project'
 AND operation='asset-cleanup-retire'`); n != "3" {
		t.Fatalf("expected one identity plus two version audit records: %s", n)
	}
	if n := scalar("SELECT count(*)::text FROM asset_versions WHERE asset_id='cleanup-pub-asset'"); n != "2" {
		t.Fatal("history pin did not retain the whole identity")
	}

	// A successful confirmation is not a permit to retire new identities
	// after Project archive.
	archiveAsset := create("keep-after-archive.png")
	exec(`ALTER TABLE asset_versions DISABLE TRIGGER asset_versions_immutable`)
	exec(`UPDATE asset_versions SET created_at=clock_timestamp()-interval '1 day' WHERE asset_id=$1`, archiveAsset)
	exec(`ALTER TABLE asset_versions ENABLE TRIGGER asset_versions_immutable`)
	archivedJob := request("startAssetCleanup", "POST", path, "admin", "", key("before-archive"), 202)
	archiveJob := path + "/" + archivedJob.body["jobId"].(string)
	step(store)
	request("actOnAssetCleanup", "POST", archiveJob, "admin", `{"action":"confirm"}`, nil, 200)
	request("archiveProject", "POST", project+"/archive", "admin", "", key("archive-project"), 200)
	// The still-unreferenced moved Asset is eligible again on a new scan.
	for range 3 {
		step(store)
	}
	retained := request("getAssetCleanup", "GET", archiveJob, "admin", "", nil, 200)
	if retained.body["skippedCount"] != float64(2) || retained.body["state"] != "completed" {
		t.Fatalf("archive failed to stop new retirement: %s", retained.raw)
	}
	request("getAssetVersionContent", "GET", "/assets/"+archiveAsset+"/versions/1/content", "admin", "", nil, 200)

}
