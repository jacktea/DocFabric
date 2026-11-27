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

func TestPublicationDeletionIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('dlo','DelOrg');INSERT INTO users(id,display_name) VALUES('dladmin','Admin'),('dlowner','Owner'),('dlviewer','Viewer');
 INSERT INTO organization_memberships VALUES('dlo','dladmin','administrator'),('dlo','dlowner','viewer'),('dlo','dlviewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('dlp','dlo','DelProj','en','dl0');
 INSERT INTO project_memberships VALUES('dlp','dladmin','administrator'),('dlp','dlowner','viewer'),('dlp','dlviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('dlspace','dlp','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('dldoc','dlp','dlspace','dlm');
 INSERT INTO document_variants(document_id,locale) VALUES('dldoc','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES('dldoc','en',1,'dlw','Del guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"dlimage","attrs":{"assetId":"dlasset","altText":"alt"}}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='dldoc';
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('dlasset','dlp','Logo','default alt');`)
	original := []byte("deletion test asset v1")
	hash := sha256.Sum256(original)
	key := store.Key("deletion-tests/source-v1")
	if err = store.Put(ctx, key, original, "image/png"); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('dlasset',1,$1,'image/png',$2,$3)`, key, len(original), hex.EncodeToString(hash[:]))

	tokens := map[string]string{}
	for _, user := range []string{"dladmin", "dlowner", "dlviewer"} {
		token := "del-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
	}
	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer srv.Close()

	req := func(method, path, user string, body any, headers map[string]string) (int, map[string]any, string) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, srv.URL+"/api/v1"+path, bytes.NewReader(raw))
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
		resp, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		raw, _ = io.ReadAll(resp.Body)
		var decoded map[string]any
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &decoded)
		}
		route := strings.Split(path, "?")[0]
		var operation string
		if method == http.MethodDelete {
			switch {
			case strings.Contains(route, "/publications/") && !strings.HasSuffix(route, "/publications"):
				operation = "deleteSitePublication"
			case strings.Contains(route, "/builds/") && !strings.HasSuffix(route, "/builds"):
				operation = "deletePublicationBuild"
			case strings.Contains(route, "/rollbacks/") && !strings.HasSuffix(route, "/rollbacks"):
				operation = "deletePublicationRollback"
			}
		}
		if operation != "" && resp.StatusCode < 500 {
			h := map[string]string{
				"cache-control": resp.Header.Get("Cache-Control"),
			}
			for _, k := range []string{"Content-Type", "ETag", "WWW-Authenticate"} {
				if v := resp.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			var contractBody any = decoded
			if resp.StatusCode == http.StatusNoContent || len(raw) == 0 {
				contractBody = nil
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": operation,
				"status":      resp.StatusCode,
				"input":       map[string]any{"headers": h, "body": contractBody},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return resp.StatusCode, decoded, string(raw)
	}

	hdr := func(k string) map[string]string {
		return map[string]string{"Idempotency-Key": "deletion-integration-" + k}
	}

	st, siteBody, raw := req("POST", "/projects/dlp/sites", "dladmin", map[string]any{"name": "Main", "template": "help-center", "ownerUserId": "dlowner"}, hdr("site1"))
	if st != 201 {
		t.Fatalf("create site: %d %s", st, raw)
	}
	site := siteBody["siteId"].(string)
	base := "/sites/" + site
	srcReq, _ := http.NewRequest("GET", srv.URL+"/api/v1"+base+"/sources", nil)
	srcReq.Header.Set("Authorization", "Bearer "+tokens["dlowner"])
	srcResp, err := http.DefaultClient.Do(srcReq)
	if err != nil {
		t.Fatal(err)
	}
	srcETag := srcResp.Header.Get("ETag")
	_ = srcResp.Body.Close()
	if st, _, raw = req("PUT", base+"/sources", "dlowner", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "dlspace", "rootNodeId": nil}}}, map[string]string{"If-Match": srcETag}); st != 200 {
		t.Fatalf("put sources: %d %s", st, raw)
	}

	st, otherBody, raw := req("POST", "/projects/dlp/sites", "dladmin", map[string]any{"name": "Other", "template": "help-center", "ownerUserId": "dlowner"}, hdr("site2"))
	if st != 201 {
		t.Fatalf("create other site: %d %s", st, raw)
	}
	otherSite := otherBody["siteId"].(string)

	runBuild := func(buildID string) {
		t.Helper()
		var ev worker.Event
		if e := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->>'operation'='publication-build-create'`, buildID).Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); e != nil {
			t.Fatal(e)
		}
		if e := worker.PublicationBuildHandler(pool, store)(ctx, ev); e != nil {
			t.Fatal(e)
		}
	}

	// Create 3 snapshots: pub1 (build1), pub2 (build2), pub3 (queued build3, then finished).
	_, s1, _ := req("POST", base+"/publications", "dlowner", map[string]any{}, hdr("s1"))
	pub1 := s1["publicationId"].(string)
	_, b1, _ := req("POST", base+"/publications/"+pub1+"/builds", "dlowner", map[string]any{"retryOf": nil}, hdr("b1"))
	build1 := b1["buildId"].(string)
	runBuild(build1)

	_, cmp1, _ := req("GET", base+"/builds/"+build1+"/activation", "dlowner", nil, nil)
	st, _, raw = req("POST", base+"/builds/"+build1+"/activation", "dlowner", map[string]any{"comparisonToken": cmp1["comparisonToken"], "confirmed": true}, hdr("act1"))
	if st != 201 {
		t.Fatalf("activate1: %d %s", st, raw)
	}

	_, s2, _ := req("POST", base+"/publications", "dlowner", map[string]any{}, hdr("s2"))
	pub2 := s2["publicationId"].(string)
	_, b2, _ := req("POST", base+"/publications/"+pub2+"/builds", "dlowner", map[string]any{"retryOf": nil}, hdr("b2"))
	build2 := b2["buildId"].(string)
	runBuild(build2)

	_, cmp2, _ := req("GET", base+"/builds/"+build2+"/activation", "dlowner", nil, nil)
	st, _, raw = req("POST", base+"/builds/"+build2+"/activation", "dlowner", map[string]any{"comparisonToken": cmp2["comparisonToken"], "confirmed": true}, hdr("act2"))
	if st != 201 {
		t.Fatalf("activate2: %d %s", st, raw)
	}

	// Rollback from build2 to build1, then back to build2 so build2 is live and build1 has both activation & rollback records.
	_, rcmp1, _ := req("GET", base+"/builds/"+build1+"/rollback", "dlowner", nil, nil)
	st, rb1Body, raw := req("POST", base+"/builds/"+build1+"/rollback", "dlowner", map[string]any{"comparisonToken": rcmp1["comparisonToken"], "confirmed": true, "policyConfirmed": false, "reason": "test rb1"}, hdr("rb1"))
	if st != 201 {
		t.Fatalf("rollback1: %d %s", st, raw)
	}
	rb1 := rb1Body["rollbackId"].(string)

	_, rcmp2, _ := req("GET", base+"/builds/"+build2+"/rollback", "dlowner", nil, nil)
	st, rb2Body, raw := req("POST", base+"/builds/"+build2+"/rollback", "dlowner", map[string]any{"comparisonToken": rcmp2["comparisonToken"], "confirmed": true, "policyConfirmed": false, "reason": "test rb2"}, hdr("rb2"))
	if st != 201 {
		t.Fatalf("rollback2: %d %s", st, raw)
	}
	rb2 := rb2Body["rollbackId"].(string)

	// pub3 with queued build3.
	_, s3, _ := req("POST", base+"/publications", "dlowner", map[string]any{}, hdr("s3"))
	pub3 := s3["publicationId"].(string)
	_, b3, _ := req("POST", base+"/publications/"+pub3+"/builds", "dlowner", map[string]any{"retryOf": nil}, hdr("b3"))
	build3 := b3["buildId"].(string)

	// Auth & cross-site & in-use & in-progress protections.
	if code, _, _ := req("DELETE", base+"/publications/"+pub1, "dlviewer", nil, nil); code != 403 {
		t.Fatalf("viewer delete snapshot want 403, got %d", code)
	}
	if code, _, _ := req("DELETE", "/sites/"+otherSite+"/publications/"+pub1, "dlowner", nil, nil); code != 404 {
		t.Fatalf("cross-site delete snapshot want 404, got %d", code)
	}
	if code, body, _ := req("DELETE", base+"/publications/"+pub2, "dlowner", nil, nil); code != 409 || body["code"] != "PUBLICATION_IN_USE" {
		t.Fatalf("active snapshot delete want 409 PUBLICATION_IN_USE, got %d %v", code, body)
	}
	if code, body, _ := req("DELETE", base+"/builds/"+build2, "dlowner", nil, nil); code != 409 || body["code"] != "PUBLICATION_IN_USE" {
		t.Fatalf("active build delete want 409 PUBLICATION_IN_USE, got %d %v", code, body)
	}
	if code, body, _ := req("DELETE", base+"/publications/"+pub3, "dlowner", nil, nil); code != 409 || body["code"] != "PUBLICATION_BUILD_IN_PROGRESS" {
		t.Fatalf("building snapshot delete want 409 PUBLICATION_BUILD_IN_PROGRESS, got %d %v", code, body)
	}
	if code, body, _ := req("DELETE", base+"/builds/"+build3, "dlowner", nil, nil); code != 409 || body["code"] != "PUBLICATION_BUILD_IN_PROGRESS" {
		t.Fatalf("queued build delete want 409 PUBLICATION_BUILD_IN_PROGRESS, got %d %v", code, body)
	}

	// Finish build3 so we can delete it later.
	runBuild(build3)

	// Direct SQL without confirmation GUC still fails.
	if _, e := pool.Exec(ctx, `DELETE FROM publications WHERE id=$1`, pub1); e == nil {
		t.Fatal("direct SQL delete publication must fail")
	}
	if _, e := pool.Exec(ctx, `DELETE FROM publication_builds WHERE id=$1`, build1); e == nil {
		t.Fatal("direct SQL delete build must fail")
	}
	if _, e := pool.Exec(ctx, `DELETE FROM publication_rollbacks WHERE id=$1`, rb1); e == nil {
		t.Fatal("direct SQL delete rollback must fail")
	}

	// Delete individual rollback record rb2 (even on active build2).
	if code, _, r := req("DELETE", base+"/rollbacks/"+rb2, "dlowner", nil, nil); code != 204 {
		t.Fatalf("delete rollback2 want 204, got %d %s", code, r)
	}
	if scalar(`SELECT count(*)::text FROM publication_rollbacks WHERE id=$1`, rb2) != "0" {
		t.Fatal("rollback2 should be deleted")
	}
	if code, _, _ := req("DELETE", base+"/rollbacks/"+rb2, "dlowner", nil, nil); code != 404 {
		t.Fatalf("repeat delete rollback2 want 404, got %d", code)
	}

	// Delete non-active build1 (build2's activation/rollback previous pointers should become NULL, artifact deleted from DB & storage).
	b1Object := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, build1)
	if code, _, r := req("DELETE", base+"/builds/"+build1, "dlowner", nil, nil); code != 204 {
		t.Fatalf("delete build1 want 204, got %d %s", code, r)
	}
	if scalar(`SELECT count(*)::text FROM publication_builds WHERE id=$1`, build1) != "0" {
		t.Fatal("build1 should be deleted")
	}
	if scalar(`SELECT count(*)::text FROM publication_rollbacks WHERE id=$1`, rb1) != "0" {
		t.Fatal("rb1 tied to build1 should be deleted")
	}
	if _, e := store.Get(ctx, b1Object); e == nil {
		t.Fatal("build1 artifact object should be removed from storage")
	}
	// History should still list build2 and build3 cleanly.
	if code, hist, r := req("GET", base+"/history", "dlowner", nil, nil); code != 200 || len(hist["items"].([]any)) != 2 {
		t.Fatalf("history after build1 delete: %d %s", code, r)
	}

	// Delete snapshot pub3 (which has build3). Verify asset_content_references releases pub3 while keeping pub1/pub2.
	refsBefore := scalar(`SELECT count(*)::text FROM asset_content_references WHERE project_id='dlp' AND source_kind='publications'`)
	if refsBefore != "3" {
		t.Fatalf("expected 3 publication asset_content_references, got %s", refsBefore)
	}
	if code, _, r := req("DELETE", base+"/publications/"+pub3, "dladmin", nil, nil); code != 204 {
		t.Fatalf("delete pub3 want 204, got %d %s", code, r)
	}
	if scalar(`SELECT count(*)::text FROM publications WHERE id=$1`, pub3) != "0" {
		t.Fatal("pub3 should be deleted")
	}
	if scalar(`SELECT count(*)::text FROM publication_builds WHERE id=$1`, build3) != "0" {
		t.Fatal("build3 under pub3 should be deleted")
	}
	if refsAfter := scalar(`SELECT count(*)::text FROM asset_content_references WHERE project_id='dlp' AND source_kind='publications'`); refsAfter != "2" {
		t.Fatalf("expected 2 publication asset_content_references after deleting pub3, got %s", refsAfter)
	}
	if auditCount := scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='dlp' AND payload->>'operation'='publication-snapshot-delete' AND aggregate_id=$1`, pub3); auditCount != "1" {
		t.Fatalf("expected 1 publication-snapshot-delete event, got %s", auditCount)
	}

	// Archived project blocks remaining deletes with 409 ARCHIVED.
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='dlp'`)
	if code, body, _ := req("DELETE", base+"/publications/"+pub1, "dladmin", nil, nil); code != 409 || body["code"] != "ARCHIVED" {
		t.Fatalf("archived delete snapshot want 409 ARCHIVED, got %d %v", code, body)
	}
}
