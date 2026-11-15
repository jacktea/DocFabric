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
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

// TestDocumentGovernanceIntegration is the P8-T001 real-stack proof. It uses
// the official HTTP operations for governance, snapshot creation, build and
// activation; SQL seeds only the identity/content fixtures that predecessor
// suites also seed directly.
func TestDocumentGovernanceIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('gvo','Governance'),('gvfo','Foreign');
 INSERT INTO users(id,display_name) VALUES('gvadmin','Admin'),('gveditor','Editor'),('gvviewer','Viewer'),('gvowner','Owner'),('gvforeign','Foreign');
 INSERT INTO organization_memberships VALUES('gvo','gvadmin','administrator'),('gvo','gveditor','editor'),('gvo','gvviewer','viewer'),('gvo','gvowner','editor'),('gvfo','gvforeign','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('gvp','gvo','Governance','en','gm0'),('gvfp','gvfo','Foreign','en','gm0');
 INSERT INTO project_memberships VALUES('gvp','gvadmin','administrator'),('gvp','gveditor','editor'),('gvp','gvviewer','viewer'),('gvp','gvowner','editor'),('gvfp','gvforeign','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('gvspace','gvp','Guides'),('gvarch','gvp','Archive'),('gvforeignspace','gvfp','Foreign');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('gvdoc','gvp','gvspace','gm1'),('gvarchdoc','gvp','gvarch','gm1'),('gvforeigndoc','gvfp','gvforeignspace','gm1');
 INSERT INTO document_variants(document_id,locale) VALUES('gvdoc','en'),('gvarchdoc','en'),('gvforeigndoc','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
  ('gvdoc','en',1,'gw1','Governance guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"gvp1","content":[{"type":"text","text":"stable body"}]}]}'),
  ('gvarchdoc','en',1,'gw2','Archived guide','Internal','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"gvp2","content":[{"type":"text","text":"archive body"}]}]}');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
  ('gvdoc','en','gvwc1','Governance guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"gvp1","content":[{"type":"text","text":"stable body"}]}]}'),
  ('gvarchdoc','en','gvwc2','Archived guide','Internal','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"gvp2","content":[{"type":"text","text":"archive body"}]}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id IN ('gvdoc','gvarchdoc');`)
	tokens := map[string]string{}
	for _, user := range []string{"gvadmin", "gveditor", "gvviewer", "gvowner", "gvforeign"} {
		token := "governance-" + user + strings.Repeat("x", 36)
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
		if response.StatusCode != 501 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("%d: %s", response.StatusCode, data)
			}
		}
		operation := ""
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/governance"):
			operation = "getDocumentGovernance"
			if method == "PUT" {
				operation = "updateDocumentGovernance"
			}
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
		case method == "GET":
			operation = "getDocument"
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
	putGovernance := func(user, etag string, body map[string]any) liveProjectResult {
		t.Helper()
		headers := map[string]string{}
		if etag != "" {
			headers["If-Match"] = etag
		}
		return request("PUT", "/documents/gvdoc/governance", user, body, headers)
	}
	today := time.Now().UTC().Format(time.DateOnly)
	yesterday := time.Now().UTC().AddDate(0, 0, -1).Format(time.DateOnly)
	tomorrow := time.Now().UTC().AddDate(0, 0, 1).Format(time.DateOnly)
	governanceBody := func(owner any, review, expiration any) map[string]any {
		return map[string]any{"ownerUserId": owner, "reviewDate": review, "expirationDate": expiration}
	}

	var governanceETag string
	t.Run("defaults_and_boundaries", func(t *testing.T) {
		got := request("GET", "/documents/gvdoc/governance", "gvviewer", nil, nil)
		want(got, 200, "")
		if got.body["ownerUserId"] != nil || got.body["reviewDate"] != nil || got.body["expirationDate"] != nil ||
			got.body["needsReview"] != false || got.body["expired"] != false || got.body["evaluatedOn"] != today {
			t.Fatalf("defaults %s", got.raw)
		}
		if got.etag == "" {
			t.Fatal("missing governance ETag")
		}
		governanceETag = got.etag
		// Boundary: review on today is due; expiration today is still valid.
		updated := putGovernance("gveditor", governanceETag, governanceBody("gvowner", today, today))
		want(updated, 200, "")
		if updated.body["needsReview"] != true || updated.body["expired"] != false || updated.body["ownerUserId"] != "gvowner" {
			t.Fatalf("today boundary %s", updated.raw)
		}
		if updated.etag == governanceETag {
			t.Fatal("real change did not rotate ETag")
		}
		governanceETag = updated.etag
		updated = putGovernance("gveditor", governanceETag, governanceBody("gvowner", tomorrow, today))
		want(updated, 200, "")
		if updated.body["needsReview"] != false || updated.body["expired"] != false {
			t.Fatalf("tomorrow/today boundary %s", updated.raw)
		}
		governanceETag = updated.etag
		updated = putGovernance("gveditor", governanceETag, governanceBody("gvowner", yesterday, yesterday))
		want(updated, 200, "")
		if updated.body["needsReview"] != true || updated.body["expired"] != true {
			t.Fatalf("yesterday boundary %s", updated.raw)
		}
		governanceETag = updated.etag
		// Document identity still reports the owner and keeps revision #1 approved.
		doc := request("GET", "/documents/gvdoc", "gvviewer", nil, nil)
		want(doc, 200, "")
		if doc.body["ownerUserId"] != "gvowner" || strings.Contains(string(doc.raw), "gvdoc-governance-revision") {
			t.Fatalf("document identity %s", doc.raw)
		}
		variants := doc.body["variants"].([]any)
		if variants[0].(map[string]any)["approvedRevision"] != float64(1) {
			t.Fatalf("approved pointer changed %s", doc.raw)
		}
	})

	t.Run("permissions_validation_and_noop", func(t *testing.T) {
		want(request("GET", "/documents/gvdoc/governance", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", "/documents/gvforeigndoc/governance", "gveditor", nil, nil), 404, "NOT_FOUND")
		want(putGovernance("gvviewer", governanceETag, governanceBody(nil, nil, nil)), 403, "FORBIDDEN")
		want(request("PUT", "/documents/gvforeigndoc/governance", "gveditor", governanceBody(nil, nil, nil), map[string]string{"If-Match": `"x"`}), 404, "NOT_FOUND")
		want(putGovernance("gveditor", "", governanceBody(nil, nil, nil)), 428, "PRECONDITION_REQUIRED")
		want(putGovernance("gveditor", "bad", governanceBody(nil, nil, nil)), 400, "MALFORMED_REQUEST")
		want(putGovernance("gveditor", `"stale"`, governanceBody(nil, nil, nil)), 412, "RESOURCE_CONFLICT")
		want(putGovernance("gveditor", governanceETag, map[string]any{"ownerUserId": nil, "reviewDate": nil}), 422, "VALIDATION_FAILED")
		want(putGovernance("gveditor", governanceETag, governanceBody(nil, "2026-02-30", nil)), 422, "VALIDATION_FAILED")
		want(putGovernance("gveditor", governanceETag, map[string]any{"ownerUserId": nil, "reviewDate": nil, "expirationDate": nil, "health": "green"}), 422, "VALIDATION_FAILED")
		want(putGovernance("gveditor", governanceETag, governanceBody("gvforeign", nil, nil)), 422, "VALIDATION_FAILED")
		before := scalar(`SELECT metadata_version FROM documents WHERE id='gvdoc'`)
		events := count(`SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='document' AND payload->>'operation'='document-governance-update' AND aggregate_id='gvdoc'`)
		same := putGovernance("gveditor", governanceETag, governanceBody("gvowner", yesterday, yesterday))
		want(same, 200, "")
		if same.etag != governanceETag || scalar(`SELECT metadata_version FROM documents WHERE id='gvdoc'`) != before {
			t.Fatal("identical replacement was not a no-op")
		}
		if count(`SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='document' AND payload->>'operation'='document-governance-update' AND aggregate_id='gvdoc'`) != events {
			t.Fatal("no-op wrote a Core change event")
		}
	})

	t.Run("history_and_active_publication_are_immutable", func(t *testing.T) {
		revisionBefore := scalar(`SELECT to_jsonb(r)::text FROM document_revisions r WHERE document_id='gvdoc' AND locale='en' AND revision_no=1`)
		approvedBefore := scalar(`SELECT approved_revision::text FROM document_variants WHERE document_id='gvdoc' AND locale='en'`)
		// This file sorts last so its official snapshot/build/activation does not
		// perturb predecessor suites that count publications globally.
		created := request("POST", "/projects/gvp/sites", "gvadmin", map[string]any{"name": "Governance Center", "template": "help-center", "ownerUserId": "gvadmin"}, map[string]string{"Idempotency-Key": "gv-site-create-0001"})
		want(created, 201, "")
		site := created.body["siteId"].(string)
		source := request("GET", "/sites/"+site+"/sources", "gvadmin", nil, nil)
		want(source, 200, "")
		want(request("PUT", "/sites/"+site+"/sources", "gvadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "gvspace", "collectionId": nil}}}, map[string]string{"If-Match": source.etag}), 200, "")
		snapshot := request("POST", "/sites/"+site+"/publications", "gvadmin", map[string]any{}, map[string]string{"Idempotency-Key": "gv-snapshot-0001"})
		want(snapshot, 201, "")
		publication := snapshot.body["publicationId"].(string)
		manifestBefore := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication)
		queued := request("POST", "/sites/"+site+"/publications/"+publication+"/builds", "gvadmin", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": "gv-build-create-0001"})
		want(queued, 201, "")
		build := queued.body["buildId"].(string)
		var event worker.Event
		if err = pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, build).Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); err != nil {
			t.Fatal(err)
		}
		if err = worker.PublicationBuildHandler(pool, store)(ctx, event); err != nil {
			t.Fatal(err)
		}
		built := request("GET", "/sites/"+site+"/builds/"+build, "gvadmin", nil, nil)
		want(built, 200, "")
		if built.body["state"] != "succeeded" {
			t.Fatalf("build %s", built.raw)
		}
		comparison := request("GET", "/sites/"+site+"/builds/"+build+"/activation", "gvadmin", nil, nil)
		want(comparison, 200, "")
		activated := request("POST", "/sites/"+site+"/builds/"+build+"/activation", "gvadmin", map[string]any{"confirmed": true, "comparisonToken": comparison.body["comparisonToken"]}, map[string]string{"Idempotency-Key": "gv-activate-0001"})
		want(activated, 201, "")
		headBefore := scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site)
		if headBefore != build {
			t.Fatal("activation head mismatch")
		}
		readerBefore := request("GET", "/public/sites/"+site+"/publication", "", nil, nil)
		want(readerBefore, 200, "")
		countsBefore := map[string]int{
			"publications":              count(`SELECT count(*) FROM publications WHERE site_id=$1`, site),
			"publication_builds":        count(`SELECT count(*) FROM publication_builds WHERE site_id=$1`, site),
			"publication_build_intents": count(`SELECT count(*) FROM publication_build_intents WHERE site_id=$1`, site),
			"site_activation_heads":     count(`SELECT count(*) FROM site_activation_heads WHERE site_id=$1`, site),
		}
		changed := putGovernance("gveditor", governanceETag, governanceBody("gvowner", yesterday, tomorrow))
		want(changed, 200, "")
		governanceETag = changed.etag
		if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != headBefore {
			t.Fatal("governance update moved the activation head")
		}
		if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication) != manifestBefore {
			t.Fatal("governance update rewrote the publication manifest")
		}
		countsAfter := map[string]int{
			"publications":              count(`SELECT count(*) FROM publications WHERE site_id=$1`, site),
			"publication_builds":        count(`SELECT count(*) FROM publication_builds WHERE site_id=$1`, site),
			"publication_build_intents": count(`SELECT count(*) FROM publication_build_intents WHERE site_id=$1`, site),
			"site_activation_heads":     count(`SELECT count(*) FROM site_activation_heads WHERE site_id=$1`, site),
		}
		for name, before := range countsBefore {
			if countsAfter[name] != before {
				t.Fatalf("governance update changed %s: %d -> %d", name, before, countsAfter[name])
			}
		}
		readerAfter := request("GET", "/public/sites/"+site+"/publication", "", nil, nil)
		want(readerAfter, 200, "")
		if !bytes.Equal(readerBefore.raw, readerAfter.raw) {
			t.Fatal("public reader output changed")
		}
		if scalar(`SELECT to_jsonb(r)::text FROM document_revisions r WHERE document_id='gvdoc' AND locale='en' AND revision_no=1`) != revisionBefore ||
			scalar(`SELECT approved_revision::text FROM document_variants WHERE document_id='gvdoc' AND locale='en'`) != approvedBefore {
			t.Fatal("governance update changed history or the approved pointer")
		}
		if search.AdmittedTrigger("document", "document-governance-update") {
			t.Fatal("governance update must not rebuild the admin search projection")
		}
	})

	t.Run("archive_keeps_reads_and_freezes_writes", func(t *testing.T) {
		want(request("POST", "/spaces/gvarch/archive", "gvadmin", nil, map[string]string{"Idempotency-Key": "gv-space-archive-0001"}), 200, "")
		read := request("GET", "/documents/gvarchdoc/governance", "gveditor", nil, nil)
		want(read, 200, "")
		want(request("PUT", "/documents/gvarchdoc/governance", "gveditor", governanceBody(nil, nil, nil), map[string]string{"If-Match": read.etag}), 409, "ARCHIVED")
		// The archived Document keeps its exact approved Revision.
		doc := request("GET", "/documents/gvarchdoc", "gveditor", nil, nil)
		want(doc, 200, "")
		variants := doc.body["variants"].([]any)
		if variants[0].(map[string]any)["approvedRevision"] != float64(1) {
			t.Fatalf("archive changed approved pointer %s", doc.raw)
		}
	})
}
