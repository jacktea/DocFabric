package server

// P3-T012: explicit Site deactivation and the archive boundary (ADR-029).
// Real PostgreSQL, HTTP, RustFS and the real Worker build handler prove:
// only deactivation changes public accessibility; a deactivated Site keeps
// building/activating/rolling back with the public reads paused; Space
// archive excludes future snapshots with a warning; Project archive leaves
// the live Site serving while freezing new builds, and deactivation remains
// the explicit take-down on an archived Project.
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

func TestSiteDeactivationIntegration(t *testing.T) {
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
	resource := []byte("deactivation resource v1")
	resourceHash := sha256.Sum256(resource)
	exec(`INSERT INTO organizations(id,name) VALUES('sdorg','Deactivate');INSERT INTO users(id,display_name) VALUES('sdadmin','Admin'),('sdowner','Owner'),('sdother','Other');
 INSERT INTO organization_memberships VALUES('sdorg','sdadmin','administrator'),('sdorg','sdowner','viewer'),('sdorg','sdother','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('sdproj','sdorg','Deactivate','en','sd0');
 INSERT INTO project_memberships VALUES('sdproj','sdadmin','administrator'),('sdproj','sdowner','viewer'),('sdproj','sdother','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('sdspacea','sdproj','Kept'),('sdspaceb','sdproj','Archived');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('sddoca','sdproj','sdspacea','sdm1'),('sddocb','sdproj','sdspaceb','sdm2');
 INSERT INTO document_variants(document_id,locale) VALUES('sddoca','en'),('sddocb','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
  ('sddoca','en',1,'sdw1','Kept guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"sdp1","content":[{"type":"text","text":"Space A body"}]},{"type":"image","id":"sdimg1","attrs":{"assetId":"sdasset","altText":"kept alt"}}]}'),
  ('sddocb','en',1,'sdw2','Archived guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"sdp2","content":[{"type":"text","text":"Space B body"}]}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id IN ('sddoca','sddocb');
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('sdasset','sdproj','Logo','alt')`)
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('sdasset',1,$1,'image/png',$2,$3)`,
		store.Key("deactivation-tests/source-v1"), len(resource), hex.EncodeToString(resourceHash[:]))
	if err = store.Put(ctx, store.Key("deactivation-tests/source-v1"), resource, "image/png"); err != nil {
		t.Fatal(err)
	}
	for principal, user := range map[string]string{"sdadmin-token": "sdadmin", "sdowner-token": "sdowner", "sdother-token": "sdother"} {
		h := sha256.Sum256([]byte(principal + "-deactivation-suite-padding"))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer server.Close()
	keyCounter := 0
	request := func(token, method, path string, body any, headers map[string]string) (int, string, map[string]any) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+token+"-deactivation-suite-padding")
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		if method == "POST" {
			keyCounter++
			r.Header.Set("Idempotency-Key", "site-deactivation-"+strings.Repeat("0", 4)+string(rune('a'+keyCounter%26))+strings.Repeat("k", keyCounter))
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
		operation := ""
		switch {
		case strings.HasSuffix(path, "/deactivate") && method == "POST":
			operation = "deactivateSite"
		case strings.HasSuffix(path, "/activation") && method == "POST":
			operation = "activateSitePublication"
		case strings.HasSuffix(path, "/activation"):
			operation = "getSiteActivationComparison"
		case strings.HasSuffix(path, "/rollback") && method == "POST":
			operation = "rollbackSitePublication"
		case strings.HasSuffix(strings.Split(path, "?")[0], "/builds") && method == "POST":
			operation = "createPublicationBuild"
		case strings.HasSuffix(path, "/publications") && method == "POST":
			operation = "createSitePublication"
		case strings.HasSuffix(path, "/sources") && method == "PUT":
			operation = "replaceSiteSources"
		}
		if operation != "" && response.StatusCode != 500 {
			captureHeaders := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				captureHeaders["etag"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": captureHeaders, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, response.Header.Get("ETag"), decoded
	}
	// The public reader path carries no Authorization at all.
	publicRequest := func(path string) (int, map[string]any) {
		t.Helper()
		response, e := http.Get(server.URL + "/api/v1" + path)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		operation := ""
		if strings.HasSuffix(strings.Split(path, "?")[0], "/publication/resources") {
			operation = "getPublicSitePublicationResource"
		} else if strings.Contains(path, "/publication") {
			operation = "getPublicSitePublication"
		}
		if operation != "" {
			captureHeaders := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if etag := response.Header.Get("ETag"); etag != "" {
				captureHeaders["etag"] = etag
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": captureHeaders, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, decoded
	}
	want := func(status int, body map[string]any, wantStatus int, code string) {
		t.Helper()
		if status != wantStatus || (code != "" && body["code"] != code) {
			t.Fatalf("want %d %s got %d %v", wantStatus, code, status, body)
		}
	}
	admin := "sdadmin-token"
	owner := "sdowner-token"
	handler := worker.PublicationBuildHandler(pool, store)

	newSite := func(label string) (string, string) {
		t.Helper()
		_, _, created := request(admin, "POST", "/projects/sdproj/sites", map[string]any{"name": label, "template": "help-center", "ownerUserId": "sdowner"}, nil)
		site := created["siteId"].(string)
		_, eTag, _ := request(admin, "GET", "/sites/"+site+"/sources", nil, nil)
		request(admin, "PUT", "/sites/"+site+"/sources", map[string]any{"sources": []map[string]any{
			{"kind": "space", "label": "A", "spaceId": "sdspacea", "rootNodeId": nil},
			{"kind": "space", "label": "B", "spaceId": "sdspaceb", "rootNodeId": nil},
		}}, map[string]string{"If-Match": eTag})
		_, _, snapshot := request(admin, "POST", "/sites/"+site+"/publications", map[string]any{}, nil)
		return site, snapshot["publicationId"].(string)
	}
	build := func(site, publication string) string {
		t.Helper()
		_, _, r := request(admin, "POST", "/sites/"+site+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
		return r["buildId"].(string)
	}
	run := func(id string) {
		t.Helper()
		var e worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).Scan(&e.ID, &e.ProjectID, &e.Type, &e.AggregateID, &e.Payload, &e.OccurredAt, &e.AvailableAt, &e.Attempts); err != nil {
			t.Fatal(err)
		}
		if err := handler(ctx, e); err != nil {
			t.Fatal(err)
		}
	}
	activate := func(site, id string) {
		t.Helper()
		_, _, c := request(admin, "GET", "/sites/"+site+"/builds/"+id+"/activation", nil, nil)
		_, _, r := request(admin, "POST", "/sites/"+site+"/builds/"+id+"/activation", map[string]any{"confirmed": true, "comparisonToken": c["comparisonToken"]}, nil)
		if r["activationId"] == nil {
			t.Fatalf("activation failed: %v", r)
		}
	}

	// ---- Site one: live, then space archive, then deactivation ------------
	site, publication := newSite("Main")
	build1 := build(site, publication)
	run(build1)
	activate(site, build1)
	status, body := publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 200, "")

	// Space archive: the live head keeps serving untouched (archive never
	// deactivates), but future snapshots exclude the archived Space.
	status, _, _ = request(admin, "POST", "/spaces/sdspaceb/archive", nil, nil)
	if status != 200 {
		t.Fatalf("space archive failed: %d", status)
	}
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 200, "")
	if scalar(`SELECT lifecycle FROM spaces WHERE id='sdspaceb'`) != "archived" {
		t.Fatal("space not archived")
	}
	_, _, snapshot2 := request(admin, "POST", "/sites/"+site+"/publications", map[string]any{}, nil)
	publication2 := snapshot2["publicationId"].(string)
	if scalar(`SELECT summary->>'archivedSpaces' FROM publications WHERE id=$1`, publication2) != "1" {
		t.Fatal("archived Space was not excluded from the new snapshot")
	}
	build2 := build(site, publication2)
	run(build2)
	_, _, detail := request(admin, "GET", "/sites/"+site+"/builds/"+build2, nil, nil)
	warnings, _ := detail["warnings"].([]any)
	if len(warnings) != 1 || warnings[0] != "archived_sources" {
		t.Fatalf("archived-Space build must warn archived_sources, got %v", warnings)
	}
	// A build pinned to the pre-archive snapshot (its documents now live in an
	// archived Space) is refused; the historical artifact stays byte-identical.
	shaBefore := scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1)
	status, _, body = request(admin, "POST", "/sites/"+site+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, body, 409, "ARCHIVED")
	if scalar(`SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1`, build1) != shaBefore {
		t.Fatal("refused build mutated the historical artifact")
	}

	// Deactivation admission, validation and idempotency.
	status, _, body = request("sdother-token", "POST", "/sites/"+site+"/deactivate", map[string]any{"confirmed": true, "reason": "not mine"}, nil)
	want(status, body, 403, "FORBIDDEN")
	status, _, body = request(owner, "POST", "/sites/"+site+"/deactivate", map[string]any{"confirmed": false, "reason": ""}, nil)
	want(status, body, 422, "VALIDATION_FAILED")
	status, _, body = request(admin, "POST", "/sites/"+site+"/deactivate", map[string]any{"confirmed": true, "reason": "too long" + strings.Repeat("x", 501)}, nil)
	want(status, body, 422, "VALIDATION_FAILED")
	missingKey := func() (int, map[string]any) {
		t.Helper()
		r, e := http.NewRequest("POST", server.URL+"/api/v1/sites/"+site+"/deactivate", bytes.NewReader([]byte(`{"confirmed":true,"reason":""}`)))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer sdadmin-token-deactivation-suite-padding")
		r.Header.Set("Content-Type", "application/json")
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e)
		}
		return response.StatusCode, decoded
	}
	status, body = missingKey()
	want(status, body, 400, "MALFORMED_REQUEST")

	// The site owner (project viewer) is admitted; the record captures the head.
	status, _, record := request(owner, "POST", "/sites/"+site+"/deactivate", map[string]any{"confirmed": true, "reason": "维护下线"}, map[string]string{"Idempotency-Key": "sd-deactivate-key-1"})
	want(status, record, 201, "")
	if record["publicationId"] != publication || record["buildId"] != build1 || record["deactivatedByUserId"] != "sdowner" || record["reason"] != "维护下线" {
		t.Fatalf("deactivation record head capture wrong: %v", record)
	}
	// Public reads pause with the same anonymous 404 as an unknown Site.
	status, unknown := publicRequest("/public/sites/sdunknown/publication")
	want(status, unknown, 404, "NOT_FOUND")
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 404, "NOT_FOUND")
	if body["type"] != unknown["type"] || body["code"] != unknown["code"] || body["title"] != unknown["title"] {
		t.Fatal("deactivated Site discloses existence")
	}
	resourcePath := scalar(`SELECT manifest->'assets'->0->'resource'->>'path' FROM publications WHERE id=$1`, publication)
	status, body = publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
	want(status, body, 404, "NOT_FOUND")
	// Same key replay returns the exact record; another fingerprint on that key
	// is refused; a fresh key is the authorized no-op without a second row.
	status, _, replay := request(owner, "POST", "/sites/"+site+"/deactivate", map[string]any{"confirmed": true, "reason": "维护下线"}, map[string]string{"Idempotency-Key": "sd-deactivate-key-1"})
	want(status, replay, 201, "")
	if replay["deactivationId"] != record["deactivationId"] {
		t.Fatal("replay returned a different record")
	}
	status, _, body = request(owner, "POST", "/sites/"+site+"/deactivate", map[string]any{"confirmed": true, "reason": "different"}, map[string]string{"Idempotency-Key": "sd-deactivate-key-1"})
	want(status, body, 409, "IDEMPOTENCY_KEY_REUSED")
	eventsBefore := scalar(`SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='site_deactivation'`)
	status, _, noop := request(admin, "POST", "/sites/"+site+"/deactivate", map[string]any{"confirmed": true, "reason": "again"}, nil)
	want(status, noop, 200, "")
	if noop["deactivationId"] != record["deactivationId"] {
		t.Fatal("no-op returned a different record")
	}
	if scalar(`SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='site_deactivation'`) != eventsBefore {
		t.Fatal("no-op emitted a new event")
	}

	// Deactivation does not freeze publishing: the head still switches and
	// rollback still works while the public reads stay paused.
	activate(site, build2)
	if scalar(`SELECT current_publication_id FROM sites WHERE id=$1`, site) != publication2 {
		t.Fatal("activation while deactivated did not move the head")
	}
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 404, "NOT_FOUND")
	_, _, comparison := request(admin, "GET", "/sites/"+site+"/builds/"+build1+"/rollback", nil, nil)
	status, _, body = request(admin, "POST", "/sites/"+site+"/builds/"+build1+"/rollback", map[string]any{"comparisonToken": comparison["comparisonToken"], "confirmed": true, "policyConfirmed": comparison["policyChanged"].(bool), "reason": "paused rollback"}, nil)
	if status != 201 {
		t.Fatalf("rollback while deactivated failed: %d %v", status, body)
	}
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 404, "NOT_FOUND")

	// The deactivation gate sits ahead of any storage work: even a missing
	// artifact answers 404 here instead of disclosing a 503 gap.
	deactivatedKey := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, build1)
	deactivatedOriginal, err := store.Get(ctx, deactivatedKey)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Delete(ctx, deactivatedKey); err != nil {
		t.Fatal(err)
	}
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 404, "NOT_FOUND")
	status, body = publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
	want(status, body, 404, "NOT_FOUND")
	if err = store.Put(ctx, deactivatedKey, deactivatedOriginal, "application/zip"); err != nil {
		t.Fatal(err)
	}

	// ---- Site two: Project archive keeps serving; take-down stays explicit -
	site2, _ := newSite("Second")
	// Site two only resolves the still-active Space; drop the archived source.
	_, eTag2, _ := request(admin, "GET", "/sites/"+site2+"/sources", nil, nil)
	request(admin, "PUT", "/sites/"+site2+"/sources", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "A", "spaceId": "sdspacea", "rootNodeId": nil}}}, map[string]string{"If-Match": eTag2})
	_, _, snapshotA := request(admin, "POST", "/sites/"+site2+"/publications", map[string]any{}, nil)
	publicationA := snapshotA["publicationId"].(string)
	buildA := build(site2, publicationA)
	run(buildA)
	activate(site2, buildA)
	status, body = publicRequest("/public/sites/" + site2 + "/publication")
	want(status, body, 200, "")
	// Project archive freezes new builds but never the live reader.
	status, _, body = request(admin, "POST", "/projects/sdproj/archive", nil, nil)
	if status != 200 {
		t.Fatalf("project archive failed: %d %v", status, body)
	}
	status, body = publicRequest("/public/sites/" + site2 + "/publication")
	want(status, body, 200, "")
	status, _, body = request(admin, "POST", "/sites/"+site2+"/publications/"+publicationA+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, body, 409, "ARCHIVED")
	// Deactivation is still admitted on the archived Project: it is the
	// explicit take-down path, not another frozen write.
	status, _, body = request(admin, "POST", "/sites/"+site2+"/deactivate", map[string]any{"confirmed": true, "reason": "project archived, explicit shutdown"}, nil)
	if status != 201 {
		t.Fatalf("deactivation on archived Project failed: %d %v", status, body)
	}
	status, body = publicRequest("/public/sites/" + site2 + "/publication")
	want(status, body, 404, "NOT_FOUND")
	if scalar(`SELECT serving_state FROM sites WHERE id=$1`, site2) != "deactivated" {
		t.Fatal("site two not deactivated")
	}
}
