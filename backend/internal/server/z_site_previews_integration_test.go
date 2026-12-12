package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSitePreviewsIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('pvo','Builds');INSERT INTO users(id,display_name) VALUES('pvadmin','Admin'),('pvowner','Owner'),('pvviewer','Viewer');
 INSERT INTO organization_memberships VALUES('pvo','pvadmin','administrator'),('pvo','pvowner','viewer'),('pvo','pvviewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('pvp','pvo','Builds','en','pv0');
 INSERT INTO project_memberships VALUES('pvp','pvadmin','administrator'),('pvp','pvowner','viewer'),('pvp','pvviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('pvspace','pvp','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('pvdoc','pvp','pvspace','pvm');
 INSERT INTO document_variants(document_id,locale) VALUES('pvdoc','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES('pvdoc','en',1,'pvw','Build guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"pvimage","attrs":{"assetId":"pvasset","altText":"fixed alt"}}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='pvdoc';
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('pvasset','pvp','Logo','default alt');`)
	original := []byte("fixed resource bytes v1")
	hash := sha256.Sum256(original)
	key := store.Key("preview-tests/source-v1")
	if err = store.Put(ctx, key, original, "image/png"); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('pvasset',1,$1,'image/png',$2,$3)`, key, len(original), hex.EncodeToString(hash[:]))
	tokens := map[string]string{}
	for _, user := range []string{"pvadmin", "pvowner", "pvviewer"} {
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
		case strings.HasSuffix(path, "/content") && strings.Contains(path, "/previews/"):
			op = "getSitePreviewAssetContent"
		case strings.HasSuffix(path, "/builds") && strings.Contains(path, "/previews/"):
			op = "createSitePreviewBuild"
		case strings.HasSuffix(path, "/previews"):
			op = "createSitePreview"
			if method == "GET" {
				op = "getSitePreviews"
			}
		case strings.Contains(path, "/previews/"):
			op = "getSitePreview"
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
	created := request("POST", "/projects/pvp/sites", "pvadmin", map[string]any{"name": "Preview help", "template": "help-center", "ownerUserId": "pvowner"}, headers("site"))
	want(created, 201, "")
	site := created.body["siteId"].(string)
	base := "/sites/" + site
	source := request("GET", base+"/sources", "pvadmin", nil, nil)
	want(request("PUT", base+"/sources", "pvadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "pvspace", "rootNodeId": nil}}}, map[string]string{"If-Match": source.etag}), 200, "")
	sequence := 0
	fresh := func() liveProjectResult {
		t.Helper()
		sequence++
		r := request("POST", base+"/previews", "pvadmin", map[string]any{}, headers(fmt.Sprint("fresh-", sequence)))
		want(r, 201, "")
		if r.body["stale"] != false {
			t.Fatal(r.body)
		}
		return r
	}
	get := func(r liveProjectResult, user string) liveProjectResult {
		return request("GET", base+"/previews/"+r.body["previewId"].(string), user, nil, nil)
	}
	build := func(r liveProjectResult, key string) liveProjectResult {
		return request("POST", base+"/previews/"+r.body["previewId"].(string)+"/builds", "pvadmin", map[string]any{}, headers(key))
	}
	stale := func(r liveProjectResult, reason string) {
		t.Helper()
		current := get(r, "pvadmin")
		want(current, 200, "")
		if current.body["stale"] != true || !strings.Contains(string(current.raw), reason) {
			t.Fatal(current.body)
		}
		want(build(r, "stale-queue"), 409, "PREVIEW_STALE")
	}
	first := fresh()
	firstID := first.body["previewId"].(string)
	pub := first.body["publicationId"].(string)
	if first.body["snapshotNo"] != float64(1) || first.body["snapshot"].(map[string]any)["snapshotNo"] != float64(1) {
		t.Fatalf("expected preview snapshotNo=1, got %v / %v", first.body["snapshotNo"], first.body["snapshot"].(map[string]any)["snapshotNo"])
	}
	frozen := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, pub)
	stateBefore := scalar(`SELECT draft::text||'|'||coalesce(current_publication_id,'none') FROM sites WHERE id=$1`, site)
	firstPath := base + "/previews/" + firstID
	assetPath := firstPath + "/assets/pvasset/content"
	for _, path := range []string{firstPath, assetPath} {
		want(request("GET", path, "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", path, "pvviewer", nil, nil), 403, "FORBIDDEN")
	}
	want(request("POST", base+"/previews", "pvviewer", map[string]any{}, headers("denied")), 403, "FORBIDDEN")
	want(request("POST", firstPath+"/builds", "pvviewer", map[string]any{}, headers("denied")), 403, "FORBIDDEN")
	want(request("POST", base+"/previews", "pvadmin", map[string]any{}, nil), 400, "MALFORMED_REQUEST")
	want(request("POST", base+"/previews", "pvadmin", map[string]any{"activate": true}, headers("shape")), 422, "VALIDATION_FAILED")
	want(request("GET", base+"/previews/unknown", "pvadmin", nil, nil), 404, "NOT_FOUND")
	want(request("GET", firstPath+"/assets/not-pinned/content", "pvadmin", nil, nil), 404, "NOT_FOUND")
	want(get(first, "pvowner"), 200, "")
	// P3-T013 summary list: identity records with per-read derived staleness,
	// admitted like every other preview read and bound to the exact Site.
	listPath := base + "/previews"
	want(request("GET", listPath, "", nil, nil), 401, "UNAUTHENTICATED")
	want(request("GET", listPath, "pvviewer", nil, nil), 403, "FORBIDDEN")
	other := request("POST", "/projects/pvp/sites", "pvadmin", map[string]any{"name": "Other", "template": "help-center", "ownerUserId": "pvowner"}, headers("other-site"))
	want(other, 201, "")
	want(request("GET", "/sites/"+other.body["siteId"].(string)+"/previews/"+firstID, "pvadmin", nil, nil), 404, "NOT_FOUND")
	if get(first, "pvadmin").body["stale"] != false {
		t.Fatal("unrelated Site creation expired preview")
	}
	// The summary list is Site-scoped and reports derived staleness per read.
	otherList := request("GET", "/sites/"+other.body["siteId"].(string)+"/previews", "pvadmin", nil, nil)
	want(otherList, 200, "")
	if len(otherList.body["items"].([]any)) != 0 {
		t.Fatal(otherList.body)
	}
	adminList := request("GET", listPath, "pvadmin", nil, nil)
	want(adminList, 200, "")
	items := adminList.body["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["previewId"] != firstID || items[0].(map[string]any)["stale"] != false || items[0].(map[string]any)["snapshotNo"] != float64(1) {
		t.Fatal(adminList.body)
	}

	t.Run("replay_restart_concurrency_and_separate_snapshot_keys", func(t *testing.T) {
		replay := request("POST", base+"/previews", "pvadmin", map[string]any{}, headers("fresh-1"))
		want(replay, 201, "")
		if replay.body["previewId"] != firstID {
			t.Fatal("replay changed identity")
		}
		server.Close()
		server = httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
		defer server.Close()
		want(get(first, "pvadmin"), 200, "")
		direct := request("POST", base+"/publications", "pvadmin", map[string]any{}, headers("fresh-1"))
		want(direct, 201, "")
		if direct.body["publicationId"] == pub {
			t.Fatal("public key namespaces collided")
		}
		var wg sync.WaitGroup
		results := make(chan liveProjectResult, 2)
		for range 2 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				results <- request("POST", base+"/previews", "pvadmin", map[string]any{}, headers("concurrent"))
			}()
		}
		wg.Wait()
		close(results)
		ids := map[any]bool{}
		for r := range results {
			want(r, 201, "")
			ids[r.body["previewId"]] = true
		}
		if len(ids) != 1 {
			t.Fatal("concurrent preview replay split")
		}
	})
	// The restarted server must remain available after the subtest.
	server = httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer server.Close()
	t.Run("fixed_resources_and_successful_candidate_do_not_adopt_latest", func(t *testing.T) {
		r := request("GET", assetPath, "pvadmin", nil, nil)
		want(r, 200, "")
		if r.body["content"] != base64.StdEncoding.EncodeToString(original) || r.body["version"] != float64(1) {
			t.Fatal(r.body)
		}
		// P8-T015: the pinned bytes are content-addressed. A caller holding
		// them is answered 304 without the bytes, and only once authorized;
		// another tag still answers the bytes.
		held := request("GET", assetPath, "pvadmin", nil, map[string]string{"If-None-Match": r.etag})
		want(held, 304, "")
		if held.etag != r.etag || len(held.raw) != 0 {
			t.Fatalf("conditional answer %d %q %s", held.status, held.etag, held.raw)
		}
		want(request("GET", assetPath, "pvviewer", nil, map[string]string{"If-None-Match": r.etag}), 403, "FORBIDDEN")
		want(request("GET", assetPath, "pvadmin", nil, map[string]string{"If-None-Match": `"another-tag"`}), 200, "")
		queued := build(first, "first-queue")
		want(queued, 201, "")
		if queued.body["publicationId"] != pub {
			t.Fatal("queue changed snapshot")
		}
		bid := queued.body["buildId"].(string)
		var event worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, bid).Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); err != nil {
			t.Fatal(err)
		}
		if err := worker.PublicationBuildHandler(pool, store)(ctx, event); err != nil {
			t.Fatal(err)
		}
		if scalar(`SELECT state FROM publication_builds WHERE id=$1`, bid) != "succeeded" {
			t.Fatal("real Worker did not finish")
		}
		if get(first, "pvadmin").body["stale"] != false {
			t.Fatal("candidate creation/completion expired preview")
		}
		replay := build(first, "first-queue")
		want(replay, 201, "")
		if replay.body["buildId"] != bid {
			t.Fatal("queue replay changed candidate")
		}
		if err := store.Put(ctx, key, []byte("corrupt"), "image/png"); err != nil {
			t.Fatal(err)
		}
		want(request("GET", assetPath, "pvadmin", nil, nil), 503, "STORAGE_UNAVAILABLE")
		if err := store.Put(ctx, key, original, "image/png"); err != nil {
			t.Fatal(err)
		}
		replacement := request("POST", "/assets/pvasset/versions", "pvadmin", map[string]any{"mediaType": "image/png", "content": base64.StdEncoding.EncodeToString([]byte("new version bytes"))}, headers("replacement"))
		want(replacement, 201, "")
		stale(first, "content_changed")
		// The list reflects derived staleness without touching the records;
		// every record created by the flow so far reads stale after the
		// content invalidation.
		afterStale := request("GET", listPath, "pvadmin", nil, nil)
		want(afterStale, 200, "")
		staleItems := afterStale.body["items"].([]any)
		if len(staleItems) == 0 {
			t.Fatal(afterStale.body)
		}
		for _, item := range staleItems {
			if item.(map[string]any)["stale"] != true {
				t.Fatal(afterStale.body)
			}
		}
		// Even an already accepted key cannot queue from an expired context again.
		want(build(first, "first-queue"), 409, "PREVIEW_STALE")
		old := request("GET", assetPath, "pvadmin", nil, nil)
		want(old, 200, "")
		if old.body["content"] != base64.StdEncoding.EncodeToString(original) {
			t.Fatal("old preview resource changed")
		}
		replay = request("POST", base+"/previews", "pvadmin", map[string]any{}, headers("fresh-1"))
		want(replay, 201, "")
		if replay.body["previewId"] != firstID || replay.body["stale"] != true {
			t.Fatal("replay lost expired context")
		}
	})
	t.Run("site_config_and_project_defaults", func(t *testing.T) {
		r := fresh()
		project := request("GET", "/projects/pvp", "pvadmin", nil, nil)
		want(request("PATCH", "/projects/pvp", "pvadmin", map[string]any{"defaultLocale": "fr"}, map[string]string{"If-Match": project.etag}), 200, "")
		if get(r, "pvadmin").body["stale"] != false {
			t.Fatal("future-only Project default expired existing preview")
		}
		for _, part := range []string{"draft", "sources", "navigation", "theme"} {
			r = fresh()
			path := base + "/" + part
			var body any
			var etag string
			if part == "draft" {
				v := request("GET", base, "pvadmin", nil, nil)
				body = v.body["draft"]
				body.(map[string]any)["name"] = "Renamed preview"
				etag = v.etag
			} else {
				v := request("GET", path, "pvadmin", nil, nil)
				etag = v.etag
				if part == "sources" {
					body = map[string]any{"sources": v.body["sources"]}
				}
				if part == "navigation" {
					body = map[string]any{"nodes": v.body["nodes"]}
				}
				if part == "theme" {
					body = map[string]any{"overrides": v.body["overrides"]}
				}
			}
			want(request("PUT", path, "pvadmin", body, map[string]string{"If-Match": etag}), 200, "")
			stale(r, "site_changed")
		}
	})
	t.Run("working_copy_approval_membership_and_permission_expiry", func(t *testing.T) {
		r := fresh()
		doc := request("POST", "/spaces/pvspace/documents", "pvadmin", map[string]any{"locale": "en", "title": "New draft", "audience": "Public", "body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{}}}, headers("doc"))
		want(doc, 201, "")
		stale(r, "content_changed")
		did := doc.body["documentId"].(string)
		path := "/documents/" + did
		r = fresh()
		w := request("GET", path+"/draft?locale=en", "pvadmin", nil, nil)
		edit := map[string]any{"title": "Edited draft", "audience": "Public", "body": w.body["body"], "expectedApprovedRevision": nil}
		want(request("PUT", path+"/draft?locale=en", "pvadmin", edit, map[string]string{"If-Match": w.etag}), 200, "")
		stale(r, "content_changed")
		r = fresh()
		w = request("GET", path+"/draft?locale=en", "pvadmin", nil, nil)
		rev := request("POST", path+"/revisions?locale=en", "pvadmin", map[string]any{"expectedWorkingCopyVersion": w.body["workingCopyVersion"], "expectedApprovedRevision": nil}, headers("rev"))
		want(rev, 201, "")
		stale(r, "content_changed")
		editorial := request("GET", path+"/editorial?locale=en", "pvadmin", nil, nil)
		want(request("POST", path+"/editorial?locale=en", "pvadmin", map[string]any{"action": "submit", "revision": rev.body["revision"], "expectedApprovedRevision": nil}, map[string]string{"If-Match": editorial.etag, "Idempotency-Key": "preview-submit-key-123"}), 200, "")
		r = fresh()
		editorial = request("GET", path+"/editorial?locale=en", "pvadmin", nil, nil)
		want(request("POST", path+"/editorial?locale=en", "pvadmin", map[string]any{"action": "approve", "revision": rev.body["revision"], "expectedApprovedRevision": nil}, map[string]string{"If-Match": editorial.etag, "Idempotency-Key": "preview-approve-key-123"}), 200, "")
		stale(r, "content_changed")
		r = fresh()
		exec(`UPDATE organizations SET permission_generation=permission_generation+1 WHERE id='pvo'`)
		stale(r, "authorization_changed")
		exec(`DELETE FROM project_memberships WHERE project_id='pvp' AND user_id='pvowner'`)
		want(get(r, "pvowner"), 404, "NOT_FOUND")
		exec(`INSERT INTO project_memberships VALUES('pvp','pvowner','viewer')`)
	})
	t.Run("late_failure_rolls_back_snapshot_context_requests_and_events", func(t *testing.T) {
		before := scalar(`SELECT (SELECT count(*) FROM publications)::text||':'||(SELECT count(*) FROM site_previews)||':'||(SELECT count(*) FROM core_change_audit)||':'||(SELECT count(*) FROM publication_create_requests)`)
		exec(`CREATE FUNCTION pv_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'preview request failure'; END $$;CREATE TRIGGER pv_fault BEFORE INSERT ON site_preview_requests FOR EACH ROW EXECUTE FUNCTION pv_fault()`)
		want(request("POST", base+"/previews", "pvadmin", map[string]any{}, headers("late-failure")), 500, "")
		exec(`DROP TRIGGER pv_fault ON site_preview_requests;DROP FUNCTION pv_fault()`)
		after := scalar(`SELECT (SELECT count(*) FROM publications)::text||':'||(SELECT count(*) FROM site_previews)||':'||(SELECT count(*) FROM core_change_audit)||':'||(SELECT count(*) FROM publication_create_requests)`)
		if before != after {
			t.Fatal("partial preview transaction survived", before, after)
		}
	})
	t.Run("concurrent_edit_serializes_before_guarded_queue", func(t *testing.T) {
		r := fresh()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, `SELECT permission_generation FROM organizations WHERE id='pvo' FOR UPDATE;UPDATE sites SET metadata_version='preview-concurrent-edit' WHERE id='`+site+`'`); err != nil {
			t.Fatal(err)
		}
		result := make(chan liveProjectResult, 1)
		go func() { result <- build(r, "racing-edit") }()
		select {
		case <-result:
			t.Fatal("queue crossed writer lock")
		case <-time.After(50 * time.Millisecond):
		}
		if err = tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want(<-result, 409, "PREVIEW_STALE")
	})
	t.Run("archive_and_blocking_resolution", func(t *testing.T) {
		r := fresh()
		current := request("GET", base, "pvadmin", nil, nil)
		draft := current.body["draft"].(map[string]any)
		draft["accessMode"] = "restricted"
		want(request("PUT", base+"/draft", "pvadmin", draft, map[string]string{"If-Match": current.etag}), 200, "")
		before := scalar(`SELECT count(*)::text FROM site_previews`)
		// P7-T007: a restricted draft is a valid preview source; the frozen
		// preview manifest records the draft access mode.
		preview := request("POST", base+"/previews", "pvadmin", map[string]any{}, headers("blocked"))
		want(preview, 201, "")
		previewManifest := preview.body["snapshot"].(map[string]any)["manifest"].(map[string]any)
		previewAccess := previewManifest["site"].(map[string]any)["access"].(map[string]any)
		if previewAccess["mode"] != "restricted" {
			t.Fatalf("restricted preview must freeze mode=restricted: %v", previewAccess)
		}
		if scalar(`SELECT count(*)::text FROM site_previews`) == before {
			t.Fatal("accepted preview must store context")
		}
		current = request("GET", base, "pvadmin", nil, nil)
		draft["accessMode"] = "public"
		want(request("PUT", base+"/draft", "pvadmin", draft, map[string]string{"If-Match": current.etag}), 200, "")
		r = fresh()
		want(request("POST", "/spaces/pvspace/archive", "pvadmin", nil, headers("archive-space")), 200, "")
		stale(r, "content_changed")
		excluded := fresh()
		if excluded.body["snapshot"].(map[string]any)["summary"].(map[string]any)["archivedSpaces"] != float64(1) {
			t.Fatal("archived source warning lost")
		}
		want(request("POST", "/projects/pvp/archive", "pvadmin", nil, headers("archive-project")), 200, "")
		archived := get(excluded, "pvadmin")
		want(archived, 200, "")
		if archived.body["stale"] != true {
			t.Fatal("archived preview looks current")
		}
		want(request("POST", base+"/previews", "pvadmin", map[string]any{}, headers("archived")), 409, "ARCHIVED")
		want(build(excluded, "archived-build"), 409, "ARCHIVED")
	})
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, pub) != frozen {
		t.Fatal("preview refresh rewrote old snapshot")
	}
	// Draft changed explicitly in tests; the current-publication pointer never did.
	if scalar(`SELECT coalesce(current_publication_id,'none') FROM sites WHERE id=$1`, site) != "none" {
		t.Fatal("preview activated Site")
	}
	if !strings.Contains(stateBefore, "none") {
		t.Fatal("bad initial pointer")
	}
	t.Log("authenticated preview: replay/restart/concurrency, fixed RustFS resources, real build, all configuration and content invalidation, stale queue refusal, rollback, archive and retained immutable snapshot passed")
}
