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
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestPublicationBuildsIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('bdo','Builds');INSERT INTO users(id,display_name) VALUES('bdadmin','Admin'),('bdowner','Owner'),('bdviewer','Viewer');
 INSERT INTO organization_memberships VALUES('bdo','bdadmin','administrator'),('bdo','bdowner','viewer'),('bdo','bdviewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('bdp','bdo','Builds','en','bd0');
 INSERT INTO project_memberships VALUES('bdp','bdadmin','administrator'),('bdp','bdowner','viewer'),('bdp','bdviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('bdspace','bdp','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('bddoc','bdp','bdspace','bdm');
 INSERT INTO document_variants(document_id,locale) VALUES('bddoc','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES('bddoc','en',1,'bdw','Build guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"bdimage","attrs":{"assetId":"bdasset","altText":"fixed alt"}}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='bddoc';
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('bdasset','bdp','Logo','default alt');`)
	original := []byte("fixed resource bytes v1")
	hash := sha256.Sum256(original)
	key := store.Key("build-tests/source-v1")
	if err = store.Put(ctx, key, original, "image/png"); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('bdasset',1,$1,'image/png',$2,$3)`, key, len(original), hex.EncodeToString(hash[:]))
	tokens := map[string]string{}
	for _, user := range []string{"bdadmin", "bdowner", "bdviewer"} {
		token := "build-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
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
		raw, _ = io.ReadAll(response.Body)
		var decoded map[string]any
		// A conditional answer (P8-T015) carries validators and no body.
		if e = json.Unmarshal(raw, &decoded); e != nil && response.StatusCode != http.StatusNotModified {
			t.Fatal(e, string(raw))
		}
		op := ""
		switch {
		case strings.HasSuffix(strings.Split(path, "?")[0], "/builds"):
			op = "listPublicationBuilds"
			if method == "POST" {
				op = "createPublicationBuild"
			}
		case strings.HasSuffix(path, "/content"):
			op = "getPublicationBuildContent"
		case strings.Contains(path, "/builds/"):
			op = "getPublicationBuild"
		case strings.HasSuffix(path, "/publications") && method == "POST":
			op = "createSitePublication"
		}
		if op != "" && response.StatusCode != 500 {
			h := map[string]string{"cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("Content-Type"); v != "" {
				h["content-type"] = v
			}
			if v := response.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			if v := response.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": op, "status": response.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: response.StatusCode, body: decoded, raw: raw, etag: response.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d %s got %d %s", status, code, r.status, r.raw)
		}
	}
	headers := func(key string) map[string]string {
		return map[string]string{"Idempotency-Key": "build-integration-" + key}
	}
	created := request("POST", "/projects/bdp/sites", "bdadmin", map[string]any{"name": "Help", "template": "help-center", "ownerUserId": "bdowner"}, headers("site"))
	want(created, 201, "")
	site := created.body["siteId"].(string)
	base := "/sites/" + site
	source := request("GET", base+"/sources", "bdadmin", nil, nil)
	want(source, 200, "")
	want(request("PUT", base+"/sources", "bdadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "bdspace", "rootNodeId": nil}}}, map[string]string{"If-Match": source.etag}), 200, "")
	snapshot := request("POST", base+"/publications", "bdadmin", map[string]any{}, headers("snapshot"))
	want(snapshot, 201, "")
	pub := snapshot.body["publicationId"].(string)
	collection := base + "/publications/" + pub + "/builds"
	frozen := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, pub)
	exec(`UPDATE sites SET current_publication_id='retained-active' WHERE id=$1`, site)
	draftBefore := scalar(`SELECT row_to_json(s)::text FROM sites s WHERE id=$1`, site)
	handler := worker.PublicationBuildHandler(pool, store)
	event := func(id string) worker.Event {
		t.Helper()
		var e worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).Scan(&e.ID, &e.ProjectID, &e.Type, &e.AggregateID, &e.Payload, &e.OccurredAt, &e.AvailableAt, &e.Attempts); err != nil {
			t.Fatal(err)
		}
		return e
	}
	queue := func(label, user string, retry any) string {
		t.Helper()
		r := request("POST", collection, user, map[string]any{"retryOf": retry}, headers(label))
		want(r, 201, "")
		return r.body["buildId"].(string)
	}
	run := func(id string) {
		t.Helper()
		if e := handler(ctx, event(id)); e != nil {
			t.Fatal(e)
		}
	}
	checkState := func(id, state, code string) {
		t.Helper()
		r := request("GET", base+"/builds/"+id, "bdadmin", nil, nil)
		want(r, 200, "")
		if r.body["state"] != state || (code != "" && r.body["error"] != code) {
			t.Fatalf("unexpected state %s", r.raw)
		}
	}
	t.Run("admission_replay_and_scope", func(t *testing.T) {
		want(request("POST", collection, "", map[string]any{"retryOf": nil}, headers("denied")), 401, "UNAUTHENTICATED")
		want(request("POST", collection, "bdviewer", map[string]any{"retryOf": nil}, headers("denied")), 403, "FORBIDDEN")
		want(request("POST", collection, "bdadmin", map[string]any{"retryOf": nil}, nil), 400, "MALFORMED_REQUEST")
		want(request("POST", collection, "bdadmin", map[string]any{"retryOf": nil, "autoActivate": true}, headers("denied")), 422, "VALIDATION_FAILED")
		id := queue("success", "bdowner", nil)
		replay := queue("success", "bdowner", nil)
		if id != replay {
			t.Fatal("replay duplicated candidate")
		}
		want(request("POST", collection, "bdowner", map[string]any{"retryOf": id}, headers("success")), 409, "IDEMPOTENCY_KEY_REUSED")
		want(request("GET", base+"/builds/"+id+"/content", "bdadmin", nil, nil), 409, "BUILD_NOT_READY")
		want(request("GET", "/sites/missing/builds/"+id, "bdadmin", nil, nil), 404, "NOT_FOUND")
		want(request("POST", collection, "bdadmin", map[string]any{"retryOf": id}, headers("not-failed")), 422, "VALIDATION_FAILED")
		// Change latest Asset after snapshot creation. Candidate must still pack v1.
		newer := []byte("newer version bytes")
		h := sha256.Sum256(newer)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('bdasset',2,'unused-latest-key','image/png',$1,$2)`, len(newer), hex.EncodeToString(h[:]))
		var wg sync.WaitGroup
		errs := make(chan error, 2)
		for range 2 {
			wg.Add(1)
			go func() { defer wg.Done(); errs <- handler(ctx, event(id)) }()
		}
		wg.Wait()
		close(errs)
		for e := range errs {
			if e != nil {
				t.Fatal(e)
			}
		}
		checkState(id, "succeeded", "")
		if scalar(`SELECT count(*)::text FROM publication_build_artifacts WHERE build_id=$1`, id) != "1" || scalar(`SELECT count(*)::text FROM publication_build_inbox WHERE build_id=$1`, id) != "1" {
			t.Fatal("duplicate side effects")
		}
		got := request("GET", base+"/builds/"+id+"/content", "bdowner", nil, nil)
		want(got, 200, "")
		// P8-T015: the artifact is content-addressed; a caller holding it is
		// answered 304 without the archive, and another tag still gets it.
		held := request("GET", base+"/builds/"+id+"/content", "bdowner", nil, map[string]string{"If-None-Match": got.etag})
		want(held, 304, "")
		if held.etag != got.etag || len(held.raw) != 0 {
			t.Fatalf("conditional answer %d %q %s", held.status, held.etag, held.raw)
		}
		want(request("GET", base+"/builds/"+id+"/content", "bdowner", nil, map[string]string{"If-None-Match": `"another-tag"`}), 200, "")
		body, e := base64.StdEncoding.DecodeString(got.body["contentBase64"].(string))
		if e != nil {
			t.Fatal(e)
		}
		z, e := zip.NewReader(bytes.NewReader(body), int64(len(body)))
		if e != nil {
			t.Fatal(e)
		}
		files := map[string][]byte{}
		for _, f := range z.File {
			r, e := f.Open()
			if e != nil {
				t.Fatal(e)
			}
			files[f.Name], e = io.ReadAll(r)
			r.Close()
			if e != nil {
				t.Fatal(e)
			}
		}
		if string(files["assets/bdasset/v1.png"]) != string(original) || string(files["manifest.json"]) != frozen {
			t.Fatalf("package changed frozen inputs: %v", files)
		}
		want(request("GET", base+"/builds/"+id, "bdviewer", nil, nil), 403, "FORBIDDEN")
		// Complete the real Worker claim after the builder commit (crash gap). Inbox
		// must prevent a second artifact, while processed_at is now recorded.
		exec(`UPDATE outbox_events SET available_at='2000-01-01' WHERE id=$1`, event(id).ID)
		w := worker.New(pool, worker.Config{MaxAttempts: 3, RetryBackoff: time.Millisecond}, slog.New(slog.NewTextHandler(io.Discard, nil)), map[string]worker.Handler{worker.CoreChangeEventType: handler})
		claimed, e := w.ProcessOne(ctx)
		if e != nil || !claimed {
			t.Fatalf("Worker claim: %v %v", claimed, e)
		}
		if scalar(`SELECT (processed_at IS NOT NULL)::text FROM outbox_events WHERE id=$1`, event(id).ID) != "true" {
			t.Fatal("not processed")
		}
		if _, e = pool.Exec(ctx, `UPDATE publication_build_artifacts SET sha256=repeat('0',64) WHERE build_id=$1`, id); e == nil {
			t.Fatal("artifact metadata mutable")
		}
		if _, e = pool.Exec(ctx, `UPDATE publication_builds SET state='queued' WHERE id=$1`, id); e == nil {
			t.Fatal("terminal state mutable")
		}
	})
	t.Run("failure_explicit_retry_and_missing_bytes", func(t *testing.T) {
		if e := store.Put(ctx, key, []byte("corrupt"), "image/png"); e != nil {
			t.Fatal(e)
		}
		failed := queue("corrupt", "bdadmin", nil)
		run(failed)
		checkState(failed, "failed", "RESOURCE_INTEGRITY")
		if e := store.Put(ctx, key, original, "image/png"); e != nil {
			t.Fatal(e)
		}
		retry := queue("retry", "bdadmin", failed)
		run(retry)
		checkState(retry, "succeeded", "")
		checkState(failed, "failed", "RESOURCE_INTEGRITY")
		if e := store.Delete(ctx, key); e != nil {
			t.Fatal(e)
		}
		missing := queue("missing", "bdadmin", nil)
		run(missing)
		checkState(missing, "failed", "RESOURCE_UNAVAILABLE")
		if e := store.Put(ctx, key, original, "image/png"); e != nil {
			t.Fatal(e)
		}
		artifact := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, retry)
		if e := store.Delete(ctx, artifact); e != nil {
			t.Fatal(e)
		}
		want(request("GET", base+"/builds/"+retry+"/content", "bdadmin", nil, nil), 503, "STORAGE_UNAVAILABLE")
	})
	t.Run("rollback_after_upload_resume_and_pagination", func(t *testing.T) {
		id := queue("crash", "bdadmin", nil)
		exec(`CREATE FUNCTION bd_inbox_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected completion failure'; END $$;CREATE TRIGGER bd_inbox_fault BEFORE INSERT ON publication_build_inbox FOR EACH ROW EXECUTE FUNCTION bd_inbox_fault()`)
		if e := handler(ctx, event(id)); e == nil {
			t.Fatal("injected failure swallowed")
		}
		if scalar(`SELECT count(*)::text FROM publication_build_artifacts WHERE build_id=$1`, id) != "0" {
			t.Fatal("partial artifact metadata")
		}
		exec(`DROP TRIGGER bd_inbox_fault ON publication_build_inbox;DROP FUNCTION bd_inbox_fault()`)
		run(id)
		checkState(id, "succeeded", "")
		page := request("GET", collection+"?limit=1", "bdadmin", nil, nil)
		want(page, 200, "")
		cursor := page.body["nextCursor"].(string)
		want(request("GET", collection+"?limit=1&cursor="+cursor, "bdowner", nil, nil), 400, "INVALID_CURSOR")
		want(request("GET", collection+"?limit=1&cursor="+cursor, "bdadmin", nil, nil), 200, "")
	})
	t.Run("concurrent_queue_and_completion_admission", func(t *testing.T) {
		var wg sync.WaitGroup
		ids := make(chan string, 2)
		for range 2 {
			wg.Add(1)
			go func() { defer wg.Done(); ids <- queue("concurrent", "bdadmin", nil) }()
		}
		wg.Wait()
		close(ids)
		first := ""
		for id := range ids {
			if first != "" && id != first {
				t.Fatal("concurrent replay duplicated build")
			}
			first = id
		}
		run(first)
		id := queue("completion-revoke", "bdowner", nil)
		fault := buildFaultStore{ObjectStore: store, beforePut: func() { exec(`DELETE FROM project_memberships WHERE project_id='bdp' AND user_id='bdowner'`) }}
		if e := worker.PublicationBuildHandler(pool, fault)(ctx, event(id)); e != nil {
			t.Fatal(e)
		}
		checkState(id, "failed", "AUTHORIZATION_CHANGED")
		if scalar(`SELECT count(*)::text FROM publication_build_artifacts WHERE build_id=$1`, id) != "0" {
			t.Fatal("revoked final commit exposed artifact")
		}
		exec(`INSERT INTO project_memberships VALUES('bdp','bdowner','viewer')`)
		// A late replay-record failure must roll back build, event and paired audit.
		count := scalar(`SELECT count(*)::text FROM publication_builds`)
		events := scalar(`SELECT count(*)::text FROM outbox_events WHERE payload->'target'->>'kind'='publication_build'`)
		exec(`CREATE FUNCTION bd_request_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected queue failure'; END $$;CREATE TRIGGER bd_request_fault BEFORE INSERT ON publication_build_requests FOR EACH ROW EXECUTE FUNCTION bd_request_fault()`)
		want(request("POST", collection, "bdadmin", map[string]any{"retryOf": nil}, headers("rollback")), 500, "")
		exec(`DROP TRIGGER bd_request_fault ON publication_build_requests;DROP FUNCTION bd_request_fault()`)
		if scalar(`SELECT count(*)::text FROM publication_builds`) != count || scalar(`SELECT count(*)::text FROM outbox_events WHERE payload->'target'->>'kind'='publication_build'`) != events {
			t.Fatal("failed admission leaked side effects")
		}
	})
	t.Run("dead_letter_finishes_failed_candidate", func(t *testing.T) {
		id := queue("dead-letter", "bdadmin", nil)
		exec(`CREATE FUNCTION bd_artifact_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected repeated persistence failure'; END $$;CREATE TRIGGER bd_artifact_fault BEFORE INSERT ON publication_build_artifacts FOR EACH ROW EXECUTE FUNCTION bd_artifact_fault()`)
		e := event(id)
		exec(`UPDATE outbox_events SET available_at='1999-01-01' WHERE id=$1`, e.ID)
		w := worker.New(pool, worker.Config{MaxAttempts: 1, RetryBackoff: time.Millisecond}, slog.New(slog.NewTextHandler(io.Discard, nil)), map[string]worker.Handler{worker.CoreChangeEventType: handler}).WithDeadLetter(worker.DeadBuildFinalizer())
		claimed, err := w.ProcessOne(ctx)
		if err != nil || !claimed {
			t.Fatalf("dead letter completion %v %v", claimed, err)
		}
		exec(`DROP TRIGGER bd_artifact_fault ON publication_build_artifacts;DROP FUNCTION bd_artifact_fault()`)
		checkState(id, "failed", "BUILD_INTERRUPTED")
		if scalar(`SELECT attempts::text||'|'||(processed_at IS NULL)::text FROM outbox_events WHERE id=$1`, e.ID) != "1|true" || scalar(`SELECT count(*)::text FROM publication_build_inbox WHERE build_id=$1`, id) != "1" {
			t.Fatal("dead-letter/inbox not paired")
		}
		retry := queue("dead-letter-retry", "bdadmin", id)
		run(retry)
		checkState(retry, "succeeded", "")
	})
	t.Run("archive_and_permission_changes", func(t *testing.T) {
		id := queue("space-archive", "bdadmin", nil)
		exec(`UPDATE spaces SET lifecycle='archived' WHERE id='bdspace'`)
		run(id)
		checkState(id, "failed", "SOURCE_ARCHIVED")
		want(request("POST", collection, "bdadmin", map[string]any{"retryOf": nil}, headers("archived")), 409, "ARCHIVED")
		exec(`UPDATE spaces SET lifecycle='active' WHERE id='bdspace'`)
		revoked := queue("revoked", "bdowner", nil)
		exec(`DELETE FROM project_memberships WHERE project_id='bdp' AND user_id='bdowner'`)
		run(revoked)
		checkState(revoked, "failed", "AUTHORIZATION_CHANGED")
		want(request("GET", base+"/builds/"+revoked, "bdowner", nil, nil), 404, "NOT_FOUND")
		archived := queue("project-archive", "bdadmin", nil)
		exec(`UPDATE projects SET lifecycle='archived' WHERE id='bdp'`)
		run(archived)
		checkState(archived, "failed", "SOURCE_ARCHIVED")
		want(request("POST", collection, "bdadmin", map[string]any{"retryOf": nil}, headers("project-archived")), 409, "ARCHIVED")
		want(request("GET", collection, "bdadmin", nil, nil), 200, "")
	})
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, pub) != frozen || scalar(`SELECT row_to_json(s)::text FROM sites s WHERE id=$1`, site) != draftBefore {
		t.Fatal("build changed snapshot, draft or active pointer")
	}
	if scalar(`SELECT count(DISTINCT a.sha256)::text FROM publication_build_artifacts a JOIN publication_builds b ON b.id=a.build_id WHERE b.publication_id=$1`, pub) != "1" {
		t.Fatal("same frozen snapshot produced different archive bytes")
	}
	if handler(ctx, worker.Event{Type: worker.CoreChangeEventType, Payload: []byte(`{"target":{"kind":"document"}}`)}) == nil {
		t.Fatal("unrelated Core event acknowledged")
	}
	if scalar(`SELECT count(*)::text FROM outbox_events e LEFT JOIN core_change_audit a ON a.event_id=e.id WHERE e.payload->'target'->>'kind'='publication_build' AND (a.event_id IS NULL OR e.payload ? 'manifest' OR e.payload ? 'objectKey')`) != "0" {
		t.Fatal("event/audit boundary")
	}

	t.Run("concurrent_build_sequence_replay_and_retry", func(t *testing.T) {
		exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('bdp2','bdo','Builds 2','en','bd2');
		 INSERT INTO project_memberships VALUES('bdp2','bdadmin','administrator');
		 INSERT INTO spaces(id,project_id,name) VALUES('bdspace2','bdp2','Guides 2');
		 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('bddoc2','bdp2','bdspace2','bdm2');
		 INSERT INTO document_variants(document_id,locale) VALUES('bddoc2','en');
		 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES('bddoc2','en',1,'bdw2','Build guide 2','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"bd2-p1","content":[{"type":"text","text":"ok"}]}]}');
		 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='bddoc2';`)
		s1 := request("POST", "/projects/bdp2/sites", "bdadmin", map[string]any{"name": "SeqBuild1", "template": "blank", "ownerUserId": "bdadmin"}, headers("seq-s1"))
		want(s1, 201, "")
		s1ID := s1.body["siteId"].(string)
		s1Src := request("GET", "/sites/"+s1ID+"/sources", "bdadmin", nil, nil)
		want(request("PUT", "/sites/"+s1ID+"/sources", "bdadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "G2", "spaceId": "bdspace2", "rootNodeId": nil}}}, map[string]string{"If-Match": s1Src.etag}), 200, "")
		snap1 := request("POST", "/sites/"+s1ID+"/publications", "bdadmin", map[string]any{}, headers("seq-snap1"))
		want(snap1, 201, "")
		pub1 := snap1.body["publicationId"].(string)
		snap2 := request("POST", "/sites/"+s1ID+"/publications", "bdadmin", map[string]any{}, headers("seq-snap2"))
		want(snap2, 201, "")
		pub2 := snap2.body["publicationId"].(string)
		if snap1.body["snapshotNo"] != float64(1) || snap2.body["snapshotNo"] != float64(2) {
			t.Fatalf("expected snapshots 1 & 2, got %v & %v", snap1.body["snapshotNo"], snap2.body["snapshotNo"])
		}
		// Build #1 on pub1, verify replay returns buildNo=1.
		b1 := request("POST", "/sites/"+s1ID+"/publications/"+pub1+"/builds", "bdadmin", map[string]any{"retryOf": nil}, headers("seq-b1"))
		want(b1, 201, "")
		if b1.body["buildNo"] != float64(1) {
			t.Fatalf("expected buildNo=1, got %v", b1.body["buildNo"])
		}
		b1Replay := request("POST", "/sites/"+s1ID+"/publications/"+pub1+"/builds", "bdadmin", map[string]any{"retryOf": nil}, headers("seq-b1"))
		want(b1Replay, 201, "")
		if b1Replay.body["buildId"] != b1.body["buildId"] || b1Replay.body["buildNo"] != float64(1) {
			t.Fatalf("build replay altered buildId/buildNo: %v", b1Replay.body)
		}
		// Fail build #1 in DB/worker simulation, then retry -> must allocate buildNo=2 (never reuse 1).
		b1ID := b1.body["buildId"].(string)
		exec(`UPDATE publication_builds SET state='failed', error='ARTIFACT_STORAGE' WHERE id=$1`, b1ID)
		b2 := request("POST", "/sites/"+s1ID+"/publications/"+pub1+"/builds", "bdadmin", map[string]any{"retryOf": b1ID}, headers("seq-b2-retry"))
		want(b2, 201, "")
		if b2.body["buildNo"] != float64(2) {
			t.Fatalf("retry must allocate new buildNo=2, got %v", b2.body["buildNo"])
		}
		// 4 concurrent builds across pub1 and pub2 on the same Site must get 3..6 with zero collisions.
		var wg sync.WaitGroup
		ch := make(chan liveProjectResult, 4)
		for i := range 4 {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				targetPub := pub1
				if idx%2 == 1 {
					targetPub = pub2
				}
				ch <- request("POST", "/sites/"+s1ID+"/publications/"+targetPub+"/builds", "bdadmin", map[string]any{"retryOf": nil}, headers(fmt.Sprintf("seq-conc-b-%d", idx)))
			}(i)
		}
		wg.Wait()
		close(ch)
		seen := map[int]bool{}
		for res := range ch {
			want(res, 201, "")
			no := int(res.body["buildNo"].(float64))
			if seen[no] {
				t.Fatalf("duplicate buildNo %d", no)
			}
			seen[no] = true
		}
		for n := 3; n <= 6; n++ {
			if !seen[n] {
				t.Fatalf("missing buildNo %d in concurrent batch: %v", n, seen)
			}
		}
		// Rolled-back build insert consumes no buildNo -> next build gets 7.
		exec(`CREATE FUNCTION bd_seq_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected seq fault'; END $$;CREATE TRIGGER bd_seq_fault BEFORE INSERT ON publication_build_requests FOR EACH ROW EXECUTE FUNCTION bd_seq_fault()`)
		want(request("POST", "/sites/"+s1ID+"/publications/"+pub2+"/builds", "bdadmin", map[string]any{"retryOf": nil}, headers("seq-b-rollback")), 500, "")
		exec(`DROP TRIGGER bd_seq_fault ON publication_build_requests;DROP FUNCTION bd_seq_fault()`)
		b7 := request("POST", "/sites/"+s1ID+"/publications/"+pub2+"/builds", "bdadmin", map[string]any{"retryOf": nil}, headers("seq-b7"))
		want(b7, 201, "")
		if b7.body["buildNo"] != float64(7) {
			t.Fatalf("expected buildNo=7 after rollback, got %v", b7.body["buildNo"])
		}
		// Separate site gets independent sequence starting at 1.
		s2 := request("POST", "/projects/bdp2/sites", "bdadmin", map[string]any{"name": "SeqBuild2", "template": "blank", "ownerUserId": "bdadmin"}, headers("seq-s2"))
		want(s2, 201, "")
		s2ID := s2.body["siteId"].(string)
		s2Src := request("GET", "/sites/"+s2ID+"/sources", "bdadmin", nil, nil)
		want(request("PUT", "/sites/"+s2ID+"/sources", "bdadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "G2", "spaceId": "bdspace2", "rootNodeId": nil}}}, map[string]string{"If-Match": s2Src.etag}), 200, "")
		s2Snap := request("POST", "/sites/"+s2ID+"/publications", "bdadmin", map[string]any{}, headers("seq-s2-snap"))
		want(s2Snap, 201, "")
		if s2Snap.body["snapshotNo"] != float64(1) {
			t.Fatalf("independent site expected snapshotNo=1, got %v", s2Snap.body["snapshotNo"])
		}
		s2B1 := request("POST", "/sites/"+s2ID+"/publications/"+s2Snap.body["publicationId"].(string)+"/builds", "bdadmin", map[string]any{"retryOf": nil}, headers("seq-s2-b1"))
		want(s2B1, 201, "")
		if s2B1.body["buildNo"] != float64(1) {
			t.Fatalf("independent site expected buildNo=1, got %v", s2B1.body["buildNo"])
		}
	})
	t.Run("v3_contract_enforcement_rejects_retired_product_version", func(t *testing.T) {
		var frozenMap map[string]any
		if err := json.Unmarshal([]byte(frozen), &frozenMap); err != nil {
			t.Fatal(err)
		}
		if frozenMap["version"] != float64(3) {
			t.Fatalf("expected V3 frozen manifest, got version=%v", frozenMap["version"])
		}
		if _, hasPV := frozenMap["productVersion"]; hasPV {
			t.Fatalf("frozen V3 manifest must not contain productVersion: %v", frozenMap["productVersion"])
		}
		// Bypass Core transaction self-check via direct SQL to prove Worker
		// ValidateV3 rejects a V3 manifest that carries productVersion: null.
		frozenMap["publicationId"] = "bd_tampered_v3"
		frozenMap["productVersion"] = nil
		tamperedBytes, _ := json.Marshal(frozenMap)
		exec(`INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
			SELECT 'bd_tampered_v3', site_id, project_id, $1::jsonb, effective_theme, summary, created_by, 'bd_tamp_v3'
			FROM publications WHERE id=$2`, string(tamperedBytes), pub)
		exec(`UPDATE projects SET lifecycle='active' WHERE id='bdp'`)
		badBuild := request("POST", base+"/publications/bd_tampered_v3/builds", "bdadmin", map[string]any{"retryOf": nil}, headers("tampered-v3"))
		want(badBuild, 201, "")
		badID := badBuild.body["buildId"].(string)
		run(badID)
		checkState(badID, "failed", "SNAPSHOT_INVALID")
	})
	t.Log(fmt.Sprintf("builds keep exact snapshot, old resource bytes, draft and retained-active pointer; per-event inbox, visible stages, safe failures, retries, revocation and archive verified"))
}

// Fault injection mutates real authorization immediately before a real S3 write;
// the failure path still uses real PostgreSQL, RustFS and the production handler.
type buildFaultStore struct {
	core.ObjectStore
	beforePut func()
}

func (s buildFaultStore) Put(ctx context.Context, key string, body []byte, media string) error {
	s.beforePut()
	return s.ObjectStore.Put(ctx, key, body, media)
}
