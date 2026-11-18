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
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestPublicationHistoryIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('rxo','Builds');INSERT INTO users(id,display_name) VALUES('rxadmin','Admin'),('rxowner','Owner'),('rxviewer','Viewer');
 INSERT INTO organization_memberships VALUES('rxo','rxadmin','administrator'),('rxo','rxowner','viewer'),('rxo','rxviewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('rxp','rxo','Builds','en','rx0');
 INSERT INTO project_memberships VALUES('rxp','rxadmin','administrator'),('rxp','rxowner','viewer'),('rxp','rxviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('rxspace','rxp','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('rxdoc','rxp','rxspace','rxm');
 INSERT INTO document_variants(document_id,locale) VALUES('rxdoc','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES('rxdoc','en',1,'rxw','Build guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"rximage","attrs":{"assetId":"rxasset","altText":"fixed alt"}}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='rxdoc';
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('rxasset','rxp','Logo','default alt');`)
	original := []byte("fixed resource bytes v1")
	hash := sha256.Sum256(original)
	key := store.Key("rollback-tests/source-v1")
	if err = store.Put(ctx, key, original, "image/png"); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('rxasset',1,$1,'image/png',$2,$3)`, key, len(original), hex.EncodeToString(hash[:]))
	tokens := map[string]string{}
	for _, user := range []string{"rxadmin", "rxowner", "rxviewer"} {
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
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		op := ""
		switch {
		case strings.HasSuffix(path, "/audience-risk"):
			op = "getSiteAudienceRisk"
			if method == "POST" {
				op = "confirmSiteAudienceRisk"
			}
		case strings.Contains(path, "/history"):
			op = "listSitePublicationHistory"
		case strings.HasSuffix(path, "/rollback"):
			op = "getSiteRollbackComparison"
			if method == "POST" {
				op = "rollbackSitePublication"
			}
		case strings.HasSuffix(path, "/activation"):
			op = "getSiteActivationComparison"
			if method == "POST" {
				op = "activateSitePublication"
			}
		case strings.HasSuffix(path, "/builds-with-activation"):
			op = "createSiteActivationBuild"
		case strings.HasSuffix(path, "/navigation"):
			op = "getSiteNavigation"
			if method == "PUT" {
				op = "replaceSiteNavigation"
			}
		case strings.HasSuffix(path, "/resolution-v2"):
			op = "resolveSiteThemeV2"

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
			h := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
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
	created := request("POST", "/projects/rxp/sites", "rxadmin", map[string]any{"name": "Help", "template": "help-center", "ownerUserId": "rxowner"}, headers("site"))
	want(created, 201, "")
	site := created.body["siteId"].(string)
	base := "/sites/" + site
	source := request("GET", base+"/sources", "rxadmin", nil, nil)
	want(source, 200, "")
	want(request("PUT", base+"/sources", "rxadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "rxspace", "collectionId": nil}}}, map[string]string{"If-Match": source.etag}), 200, "")
	snapshot := request("POST", base+"/publications", "rxadmin", map[string]any{}, headers("snapshot"))
	want(snapshot, 201, "")
	pub := snapshot.body["publicationId"].(string)
	collection := base + "/publications/" + pub + "/builds"
	frozen := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, pub)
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
	// All production HTTP responses pass the formal validator in the outer runner.
	compare := func(id, user string) liveProjectResult {
		return request("GET", base+"/builds/"+id+"/rollback", user, nil, nil)
	}
	activate := func(id string) {
		c := request("GET", base+"/builds/"+id+"/activation", "rxadmin", nil, nil)
		want(c, 200, "")
		want(request("POST", base+"/builds/"+id+"/activation", "rxadmin", map[string]any{"confirmed": true, "comparisonToken": c.body["comparisonToken"]}, headers("activate-"+id+scalar(`SELECT count(*)::text FROM publication_activations WHERE site_id=$1`, site))), 201, "")
	}
	body := func(c liveProjectResult, policy bool) map[string]any {
		return map[string]any{"comparisonToken": c.body["comparisonToken"], "confirmed": true, "policyConfirmed": policy, "reason": "rollback integration reason"}
	}
	rollback := func(id, user, key string, c liveProjectResult, policy bool) liveProjectResult {
		return request("POST", base+"/builds/"+id+"/rollback", user, body(c, policy), headers(key))
	}
	head := func() string { return scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) }
	// Empty/no current, failed/queued candidates, retained candidates and exact head.
	empty := request("GET", base+"/history", "rxowner", nil, nil)
	want(empty, 200, "")
	if len(empty.body["items"].([]any)) != 0 {
		t.Fatal("empty history fabricated")
	}
	first := queue("first", "rxadmin", nil)
	run(first)
	want(compare(first, "rxadmin"), 409, "ACTIVATION_CONFLICT")
	activate(first)
	second := queue("second", "rxadmin", nil)
	run(second)
	queued := queue("queued", "rxadmin", nil)
	want(compare(queued, "rxadmin"), 409, "BUILD_NOT_READY")
	failed := queue("failed", "rxadmin", nil)
	if err = store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	run(failed)
	if err = store.Put(ctx, key, original, "image/png"); err != nil {
		t.Fatal(err)
	}
	want(compare(failed, "rxowner"), 409, "BUILD_NOT_READY")

	want(compare(first, "rxadmin"), 409, "ACTIVATION_CONFLICT")
	want(compare(second, ""), 401, "UNAUTHENTICATED")
	want(compare(second, "rxviewer"), 403, "FORBIDDEN")
	want(request("GET", base+"/history", "rxviewer", nil, nil), 403, "FORBIDDEN")
	c := compare(second, "rxowner")
	want(c, 200, "")
	if c.body["current"].(map[string]any)["snapshotNo"] != float64(1) || c.body["currentBuild"].(map[string]any)["buildNo"] != float64(1) ||
		c.body["target"].(map[string]any)["snapshotNo"] != float64(1) || c.body["targetBuild"].(map[string]any)["buildNo"] != float64(2) {
		t.Fatalf("rollback comparison sequence numbers mismatch: %v", c.body)
	}
	hist := request("GET", base+"/history", "rxowner", nil, nil)
	want(hist, 200, "")
	if hist.body["currentSnapshotNo"] != float64(1) || hist.body["currentBuildNo"] != float64(1) {
		t.Fatalf("history header missing current sequence numbers: %v", hist.body)
	}
	for _, rawEntry := range hist.body["items"].([]any) {
		entry := rawEntry.(map[string]any)
		if entry["snapshot"].(map[string]any)["snapshotNo"] == nil || entry["build"].(map[string]any)["buildNo"] == nil {
			t.Fatalf("history item missing sequence numbers: %v", entry)
		}
	}
	want(c, 200, "")
	if c.body["policyChanged"] != false {
		t.Fatal("fabricated policy change")
	}
	// Compare tokens are bound to rollback, principal and head generation.
	want(rollback(second, "rxadmin", "wrong-principal", c, false), 409, "ACTIVATION_CONFLICT")
	want(request("POST", base+"/builds/"+second+"/activation", "rxowner", map[string]any{"confirmed": true, "comparisonToken": c.body["comparisonToken"]}, headers("wrong-operation")), 409, "ACTIVATION_CONFLICT")
	// Stable page identity; no storage status or authorization is trusted from cursor.
	page := request("GET", base+"/history?limit=1", "rxowner", nil, nil)
	want(page, 200, "")
	cursor := page.body["nextCursor"].(string)
	want(request("GET", base+"/history?limit=1&cursor="+cursor, "rxadmin", nil, nil), 400, "INVALID_CURSOR")
	want(request("GET", base+"/history?limit=2&cursor="+cursor, "rxowner", nil, nil), 400, "INVALID_CURSOR")
	want(request("GET", base+"/history?limit=1&cursor="+cursor, "rxowner", nil, nil), 200, "")
	want(request("GET", base+"/history?limit=0", "rxowner", nil, nil), 422, "VALIDATION_FAILED")
	want(request("GET", base+"/history?unknown=1", "rxowner", nil, nil), 400, "MALFORMED_REQUEST")
	// Valid target metadata remains immutable while its physical object disappears/corrupts.
	object := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, second)
	bytes, err := store.Get(ctx, object)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Delete(ctx, object); err != nil {
		t.Fatal(err)
	}
	want(compare(second, "rxowner"), 503, "STORAGE_UNAVAILABLE")
	want(rollback(second, "rxowner", "missing", c, false), 503, "STORAGE_UNAVAILABLE")
	want(request("GET", base+"/history", "rxowner", nil, nil), 200, "")
	if head() != first {
		t.Fatal("missing artifact changed head")
	}
	if err = store.Put(ctx, object, []byte("corrupt"), "application/zip"); err != nil {
		t.Fatal(err)
	}
	want(compare(second, "rxowner"), 503, "STORAGE_UNAVAILABLE")
	if err = store.Put(ctx, object, bytes, "application/zip"); err != nil {
		t.Fatal(err)
	}
	// Late audit rejection must undo pointer/head/history/replay/events together.
	before := scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='rxp'`)
	exec(`CREATE FUNCTION reject_rollback_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation='publication-rollback' AND EXISTS(SELECT 1 FROM publication_rollbacks WHERE site_id='` + site + `') THEN RAISE EXCEPTION 'late rollback audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_rollback_audit BEFORE INSERT ON core_change_audit FOR EACH ROW EXECUTE FUNCTION reject_rollback_audit()`)
	want(rollback(second, "rxowner", "late", c, false), 500, "")
	exec(`DROP TRIGGER reject_rollback_audit ON core_change_audit;DROP FUNCTION reject_rollback_audit()`)
	if head() != first || scalar(`SELECT count(*)::text FROM publication_rollbacks WHERE site_id=$1`, site) != "0" || before != scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='rxp'`) {
		t.Fatal("late rollback was partial")
	}
	result := rollback(second, "rxowner", "late", c, false)
	want(result, 201, "")
	replay := rollback(second, "rxowner", "late", c, false)
	want(replay, 201, "")
	if result.body["rollbackId"] != replay.body["rollbackId"] || head() != second {
		t.Fatal("replay duplicated rollback")
	}
	changed := body(c, false)
	changed["reason"] = "changed reason"
	want(request("POST", base+"/builds/"+second+"/rollback", "rxowner", changed, headers("late")), 409, "IDEMPOTENCY_KEY_REUSED")
	want(rollback(first, "rxowner", "late", c, false), 409, "IDEMPOTENCY_KEY_REUSED")
	// Authorization revocation beats replay, restored owner can replay exactly.
	exec(`UPDATE sites SET owner_user_id='rxadmin' WHERE id=$1`, site)
	want(rollback(second, "rxowner", "late", c, false), 403, "FORBIDDEN")
	exec(`UPDATE sites SET owner_user_id='rxowner' WHERE id=$1`, site)
	want(rollback(second, "rxowner", "late", c, false), 201, "")
	exec(`UPDATE organizations SET permission_generation=permission_generation+1 WHERE id='rxo'`)
	want(request("GET", base+"/history?limit=1&cursor="+cursor, "rxowner", nil, nil), 400, "INVALID_CURSOR")
	// A->B->A invalidates old head token. Replays do not move it back.
	stale := compare(first, "rxowner")
	want(stale, 200, "")
	activate(first)
	activate(second)
	want(rollback(first, "rxowner", "aba", stale, false), 409, "ACTIVATION_CONFLICT")
	current := compare(first, "rxowner")
	want(current, 200, "")
	outcomes := make(chan liveProjectResult, 2)
	var wg sync.WaitGroup
	for _, label := range []string{"race-a", "race-b"} {
		wg.Add(1)
		go func(key string) { defer wg.Done(); outcomes <- rollback(first, "rxowner", key, current, false) }(label)
	}
	wg.Wait()
	close(outcomes)
	successes, conflicts := 0, 0
	for r := range outcomes {
		if r.status == 201 {
			successes++
		} else if r.status == 409 {
			conflicts++
		} else {
			t.Fatalf("race %s", r.raw)
		}
	}
	if successes != 1 || conflicts != 1 {
		t.Fatal("rollback concurrency was not single winner")
	}
	want(rollback(second, "rxowner", "late", c, false), 201, "")
	if head() != first {
		t.Fatal("replay moved later head")
	}
	// The frozen original and all terminal metadata/activation records stay intact.
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, pub) != frozen {
		t.Fatal("history mutated")
	}
	// A real Public -> Customer classification change requires a second acknowledgment.
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) SELECT document_id,locale,2,'rxw2',title,'Customer',applicable_product_version_ids,body FROM document_revisions WHERE document_id='rxdoc' AND revision_no=1;UPDATE document_variants SET approved_revision=2 WHERE document_id='rxdoc'`)
	risk := request("GET", base+"/audience-risk", "rxadmin", nil, nil)
	want(risk, 200, "")
	want(request("POST", base+"/audience-risk", "rxadmin", map[string]any{"covered": []map[string]any{{"documentId": "rxdoc", "audience": "Customer"}}}, headers("risk")), 201, "")
	snap := request("POST", base+"/publications", "rxadmin", map[string]any{}, headers("policy-snap"))
	want(snap, 201, "")
	policyPub := snap.body["publicationId"].(string)
	policyBuildResponse := request("POST", base+"/publications/"+policyPub+"/builds", "rxadmin", map[string]any{"retryOf": nil}, headers("policy-build"))
	want(policyBuildResponse, 201, "")
	policyBuild := policyBuildResponse.body["buildId"].(string)
	run(policyBuild)
	pc := compare(policyBuild, "rxowner")
	want(pc, 200, "")
	if pc.body["policyChanged"] != true {
		t.Fatal("classification change hidden")
	}
	want(rollback(policyBuild, "rxowner", "policy", pc, false), 422, "VALIDATION_FAILED")
	want(rollback(policyBuild, "rxowner", "policy", pc, true), 201, "")
	// No re-resolution of the old public snapshot after source/archive/editorial changes.
	exec(`UPDATE spaces SET lifecycle='archived' WHERE id='rxspace'`)
	old := compare(first, "rxowner")
	want(old, 200, "")
	want(rollback(first, "rxowner", "source-archived", old, true), 201, "")
	// Missing current artifact also protects against rollback, not only missing target.
	currentObject := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, first)
	currentBytes, err := store.Get(ctx, currentObject)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Delete(ctx, currentObject); err != nil {
		t.Fatal(err)
	}
	want(compare(second, "rxowner"), 503, "STORAGE_UNAVAILABLE")
	if head() != first {
		t.Fatal("missing current moved head")
	}
	if err = store.Put(ctx, currentObject, currentBytes, "application/zip"); err != nil {
		t.Fatal(err)
	}
	// No new snapshot, build, draft or activation row is created by a rollback.
	if scalar(`SELECT count(*)::text FROM publication_activations WHERE site_id=$1`, site) != "3" {
		t.Fatal("rollback rewrote ordinary activation history")
	}
	// Cross-Project Site ownership still requires current Project membership.
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('rxhidden','rxo','Hidden','en','hidden0'); INSERT INTO project_memberships VALUES('rxhidden','rxadmin','administrator')`)
	hidden := request("POST", "/projects/rxhidden/sites", "rxadmin", map[string]any{"name": "Hidden", "template": "blank", "ownerUserId": "rxadmin"}, headers("hidden-site"))
	want(hidden, 201, "")
	want(request("GET", "/sites/"+hidden.body["siteId"].(string)+"/history", "rxowner", nil, nil), 404, "NOT_FOUND")
	// Cross-Site and cross-Project identities are masked before their content.
	other := request("POST", "/projects/rxp/sites", "rxadmin", map[string]any{"name": "Other", "template": "blank", "ownerUserId": "rxowner"}, headers("other-site"))
	want(other, 201, "")
	otherBase := "/sites/" + other.body["siteId"].(string)
	want(request("GET", base+"/builds/unknown-build/rollback", "rxowner", nil, nil), 404, "NOT_FOUND")
	want(request("POST", otherBase+"/builds/"+first+"/rollback", "rxowner", body(c, false), headers("other-site-mask")), 404, "NOT_FOUND")
	want(request("GET", "/sites/unknown-site/history", "rxowner", nil, nil), 404, "NOT_FOUND")
	// Expired replay allows a new request; old historical record remains append-only.
	exec(`UPDATE publication_rollback_requests SET completed_at=clock_timestamp()-interval '25 hours' WHERE principal_id='rxowner' AND site_id=$1 AND request_key=$2`, site, headers("late")["Idempotency-Key"])
	renewed := compare(second, "rxowner")
	want(renewed, 200, "")
	want(rollback(second, "rxowner", "late", renewed, false), 201, "")
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='rxp'`)
	want(request("GET", base+"/history", "rxowner", nil, nil), 200, "")
	want(rollback(second, "rxowner", "late", renewed, false), 409, "ARCHIVED")
	// Every rollback event/audit is paired, metadata-only and history is immutable.
	if scalar(`SELECT count(*)::text FROM publication_rollbacks r LEFT JOIN core_change_audit a ON a.operation='publication-rollback' AND a.event_id IN (SELECT id FROM outbox_events WHERE aggregate_id=r.id AND payload->'target'->>'kind'='publication_rollback') WHERE r.site_id=$1 AND a.event_id IS NULL`, site) != "0" {
		t.Fatal("missing paired audit")
	}
	if scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='rxp' AND payload->>'operation'='publication-rollback' AND payload::text LIKE '%rollback integration reason%'`) != "0" {
		t.Fatal("reason leaked into event")
	}
	if _, err = pool.Exec(ctx, `UPDATE publication_rollbacks SET reason='tampered' WHERE site_id=$1`, site); err == nil {
		t.Fatal("rollback history mutable")
	}
	if _, err = pool.Exec(ctx, `DELETE FROM publication_rollbacks WHERE site_id=$1`, site); err == nil {
		t.Fatal("rollback history deletable")
	}
}
