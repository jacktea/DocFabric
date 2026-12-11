package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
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

func TestPublicationActivationIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('axo','Builds');INSERT INTO users(id,display_name) VALUES('axadmin','Admin'),('axowner','Owner'),('axviewer','Viewer');
 INSERT INTO organization_memberships VALUES('axo','axadmin','administrator'),('axo','axowner','viewer'),('axo','axviewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('axp','axo','Builds','en','ax0');
 INSERT INTO project_memberships VALUES('axp','axadmin','administrator'),('axp','axowner','viewer'),('axp','axviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('axspace','axp','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('axdoc','axp','axspace','axm');
 INSERT INTO document_variants(document_id,locale) VALUES('axdoc','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES('axdoc','en',1,'axw','Build guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"aximage","attrs":{"assetId":"axasset","altText":"fixed alt"}}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='axdoc';
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('axasset','axp','Logo','default alt');
 INSERT INTO webhook_subscriptions
 (id, organization_id, project_id, name, channel, target_url, recipients, event_filters, secret_encrypted, created_by_user_id, metadata_version)
 VALUES ('axsub_publishing', 'axo', 'axp', 'Publishing', 'slack', 'https://hooks.slack.com/services/T0000000/B0000000/XXXXXXXXXXXXXXXXXXXXXXXX', NULL,
  '{"business":["site.activated","site.build_failed"],"raw":false}'::jsonb, NULL, 'axadmin', 'ax0');`)
	original := []byte("fixed resource bytes v1")
	hash := sha256.Sum256(original)
	key := store.Key("activation-tests/source-v1")
	if err = store.Put(ctx, key, original, "image/png"); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('axasset',1,$1,'image/png',$2,$3)`, key, len(original), hex.EncodeToString(hash[:]))
	tokens := map[string]string{}
	for _, user := range []string{"axadmin", "axowner", "axviewer"} {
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
	created := request("POST", "/projects/axp/sites", "axadmin", map[string]any{"name": "Help", "template": "help-center", "ownerUserId": "axowner"}, headers("site"))
	want(created, 201, "")
	site := created.body["siteId"].(string)
	base := "/sites/" + site
	source := request("GET", base+"/sources", "axadmin", nil, nil)
	want(source, 200, "")
	want(request("PUT", base+"/sources", "axadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "axspace", "rootNodeId": nil}}}, map[string]string{"If-Match": source.etag}), 200, "")
	snapshot := request("POST", base+"/publications", "axadmin", map[string]any{}, headers("snapshot"))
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
	checkState := func(id, state, code string) {
		t.Helper()
		r := request("GET", base+"/builds/"+id, "axadmin", nil, nil)
		want(r, 200, "")
		if r.body["state"] != state || (code != "" && r.body["error"] != code) {
			t.Fatalf("unexpected state %s", r.raw)
		}
	}

	autoQueue := func(label, user string, auto bool) string {
		t.Helper()
		r := request("POST", collection+"-with-activation", user, map[string]any{"retryOf": nil, "autoActivate": auto}, headers(label))
		want(r, 201, "")
		return r.body["buildId"].(string)
	}
	compare := func(id, user string) liveProjectResult {
		t.Helper()
		return request("GET", base+"/builds/"+id+"/activation", user, nil, nil)
	}
	activate := func(id, user, key string, c liveProjectResult) liveProjectResult {
		t.Helper()
		return request("POST", base+"/builds/"+id+"/activation", user, map[string]any{"confirmed": true, "comparisonToken": c.body["comparisonToken"]}, headers(key))
	}
	active := func() string {
		return scalar(`SELECT coalesce(current_publication_id,'') FROM sites WHERE id=$1`, site)
	}
	first := queue("legacy", "axadmin", nil)
	want(compare(first, "axadmin"), 409, "BUILD_NOT_READY")
	run(first)
	checkState(first, "succeeded", "")
	want(compare(first, ""), 401, "UNAUTHENTICATED")
	want(compare(first, "axviewer"), 403, "FORBIDDEN")
	c := compare(first, "axowner")
	want(c, 200, "")
	if c.body["current"] != nil || c.body["autoActivate"] != false {
		t.Fatal("fabricated active/auto")
	}
	if c.body["target"].(map[string]any)["snapshotNo"] != float64(1) || c.body["targetBuild"].(map[string]any)["buildNo"] != float64(1) {
		t.Fatalf("activation comparison missing sequence numbers: %v", c.body)
	}
	want(request("GET", base+"/theme/resolution-v2", "axadmin", nil, nil), 200, "")
	startAudit := scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='axp'`)
	want(request("POST", base+"/builds/"+first+"/activation", "axowner", map[string]any{"confirmed": false, "comparisonToken": c.body["comparisonToken"]}, headers("no-confirm")), 422, "VALIDATION_FAILED")
	if active() != "" || startAudit != scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='axp'`) {
		t.Fatal("denial wrote state")
	}
	a := activate(first, "axowner", "first", c)
	want(a, 201, "")
	replay := activate(first, "axowner", "first", c)
	want(replay, 201, "")
	if a.body["activationId"] != replay.body["activationId"] {
		t.Fatal("replay duplicated")
	}
	want(request("POST", base+"/builds/"+first+"/activation", "axowner", map[string]any{"confirmed": true, "comparisonToken": "changed"}, headers("first")), 409, "IDEMPOTENCY_KEY_REUSED")
	if active() != pub {
		t.Fatal("pointer not set")
	}
	theme := request("GET", base+"/theme/resolution-v2", "axowner", nil, nil)
	want(theme, 200, "")
	if theme.body["activeBuildId"] != first || theme.body["activeTokens"] == nil || theme.body["activeSnapshotNo"] != float64(1) || theme.body["activeBuildNo"] != float64(1) {
		t.Fatal("missing full active theme or active sequence numbers", theme.body)
	}
	siteRead := request("GET", base, "axowner", nil, nil)
	want(siteRead, 200, "")
	if siteRead.body["currentSnapshotNo"] != float64(1) {
		t.Fatalf("expected Site.currentSnapshotNo=1, got %v", siteRead.body["currentSnapshotNo"])
	}
	// Queue-time opt-in is explicit and replay/shape safe. No checkbox means no switch.
	second := autoQueue("no-auto", "axadmin", false)
	run(second)
	if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != first {
		t.Fatal("unselected auto switched")
	}
	if autoQueue("no-auto", "axadmin", false) != second {
		t.Fatal("queue replay")
	}
	want(request("POST", collection+"-with-activation", "axadmin", map[string]any{"retryOf": nil, "autoActivate": true}, headers("no-auto")), 409, "IDEMPOTENCY_KEY_REUSED")
	// Force a real late database failure after pointer/head writes; all must roll back.
	c2 := compare(second, "axadmin")
	want(c2, 200, "")
	exec(`CREATE FUNCTION ax_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'late activation failure'; END $$;CREATE TRIGGER ax_fail BEFORE INSERT ON publication_activations FOR EACH ROW EXECUTE FUNCTION ax_fail()`)
	want(activate(second, "axadmin", "late", c2), 500, "INTERNAL_ERROR")
	if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != first {
		t.Fatal("late failure damaged head")
	}
	exec(`DROP TRIGGER ax_fail ON publication_activations;DROP FUNCTION ax_fail()`)
	want(activate(second, "axadmin", "late", c2), 201, "")
	// Two confirmations over one base admit exactly one, even for the same snapshot.
	third := queue("third", "axadmin", nil)
	fourth := queue("fourth", "axadmin", nil)
	run(third)
	run(fourth)
	c3 := compare(third, "axadmin")
	c4 := compare(fourth, "axadmin")
	want(c3, 200, "")
	want(c4, 200, "")
	var wg sync.WaitGroup
	ch := make(chan liveProjectResult, 2)
	for i, id := range []string{third, fourth} {
		wg.Add(1)
		go func(i int, id string) {
			defer wg.Done()
			c := c3
			if i == 1 {
				c = c4
			}
			ch <- activate(id, "axadmin", fmt.Sprintf("race-%d", i), c)
		}(i, id)
	}
	wg.Wait()
	close(ch)
	wins := 0
	for r := range ch {
		if r.status == 201 {
			wins++
		} else {
			want(r, 409, "ACTIVATION_CONFLICT")
		}
	}
	if wins != 1 {
		t.Fatal("not single winner")
	}
	// Revocation is checked before durable replay or candidate disclosure.
	exec(`DELETE FROM project_memberships WHERE project_id='axp' AND user_id='axowner'`)
	want(activate(first, "axowner", "first", c), 404, "NOT_FOUND")
	exec(`INSERT INTO project_memberships VALUES('axp','axowner','viewer')`)
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='axp'`)
	want(activate(first, "axowner", "first", c), 409, "ARCHIVED")
	exec(`UPDATE projects SET lifecycle='active' WHERE id='axp'`)
	exec(`UPDATE sites SET lifecycle='archived' WHERE id=$1`, site)
	want(activate(first, "axowner", "first", c), 409, "ARCHIVED")
	exec(`UPDATE sites SET lifecycle='active' WHERE id=$1`, site)
	// Automatic winner updates the exact head; another completion against old base skips.
	auto1 := autoQueue("auto1", "axadmin", true)
	auto2 := autoQueue("auto2", "axadmin", true)
	run(auto1)
	run(auto2)
	if scalar(`SELECT status FROM publication_build_intents WHERE id=$1`, auto1) != "activated" || scalar(`SELECT status FROM publication_build_intents WHERE id=$1`, auto2) != "superseded" {
		t.Fatal("automatic race outcome")
	}
	currentHead := scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site)
	// Corrupt and missing object bytes cannot affect the current pointer.
	candidate := queue("broken", "axadmin", nil)
	run(candidate)
	cc := compare(candidate, "axadmin")
	want(cc, 200, "")
	artifactKey := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, candidate)
	bytes, e := store.Get(ctx, artifactKey)
	if e != nil {
		t.Fatal(e)
	}
	if e = store.Put(ctx, artifactKey, []byte("corrupt"), "application/zip"); e != nil {
		t.Fatal(e)
	}
	want(activate(candidate, "axadmin", "corrupt", cc), 503, "STORAGE_UNAVAILABLE")
	if e = store.Delete(ctx, artifactKey); e != nil {
		t.Fatal(e)
	}
	want(compare(candidate, "axadmin"), 503, "STORAGE_UNAVAILABLE")
	if e = store.Put(ctx, artifactKey, bytes, "application/zip"); e != nil {
		t.Fatal(e)
	}
	if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != currentHead {
		t.Fatal("storage failure damaged head")
	}
	// Failed resource build never switches; requested option remains audit-visible.
	if e = store.Put(ctx, key, []byte("bad source"), "image/png"); e != nil {
		t.Fatal(e)
	}
	fail := autoQueue("auto-failed", "axadmin", true)
	run(fail)
	checkState(fail, "failed", "RESOURCE_INTEGRITY")
	if scalar(`SELECT status FROM publication_build_intents WHERE id=$1`, fail) != "build_failed" {
		t.Fatal("failure intent")
	}
	if e = store.Put(ctx, key, original, "image/png"); e != nil {
		t.Fatal(e)
	}
	// Every frozen warning class blocks automatic activation. Use real snapshot
	// generation with locale hiding/fallback, archived sources and dropped navigation.
	for _, policy := range []string{"hide", "fallback"} {
		siteGet := request("GET", base, "axadmin", nil, nil)
		draft := siteGet.body["draft"].(map[string]any)
		draft["enabledLocales"] = []string{"en", "zh"}
		draft["missingLocalePolicy"] = policy
		if policy == "fallback" {
			draft["fallbackLocale"] = "en"
		} else {
			draft["fallbackLocale"] = nil
		}
		want(request("PUT", base+"/draft", "axadmin", draft, map[string]string{"If-Match": siteGet.etag}), 200, "")
		snap := request("POST", base+"/publications", "axadmin", map[string]any{}, headers("warning-"+policy))
		want(snap, 201, "")
		old := collection
		collection = base + "/publications/" + snap.body["publicationId"].(string) + "/builds"
		w := autoQueue("warning-"+policy, "axadmin", true)
		run(w)
		collection = old
		checkState(w, "succeeded", "")
		if scalar(`SELECT status FROM publication_build_intents WHERE id=$1`, w) != "warnings" {
			t.Fatal("locale warning auto activated")
		}
		want(compare(w, "axadmin"), 200, "")
	}
	// Restore the locale and create a snapshot with an excluded archived source.
	siteGet := request("GET", base, "axadmin", nil, nil)
	draft := siteGet.body["draft"].(map[string]any)
	draft["enabledLocales"] = []string{"en"}
	draft["missingLocalePolicy"] = "hide"
	draft["fallbackLocale"] = nil
	want(request("PUT", base+"/draft", "axadmin", draft, map[string]string{"If-Match": siteGet.etag}), 200, "")
	exec(`INSERT INTO spaces(id,project_id,name,lifecycle) VALUES('axarch','axp','Archived','archived')`)
	src := request("GET", base+"/sources", "axadmin", nil, nil)
	want(request("PUT", base+"/sources", "axadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "axspace", "rootNodeId": nil}, {"kind": "space", "label": "Archived", "spaceId": "axarch", "rootNodeId": nil}}}, map[string]string{"If-Match": src.etag}), 200, "")
	snap := request("POST", base+"/publications", "axadmin", map[string]any{}, headers("archived-warning"))
	want(snap, 201, "")
	collection = base + "/publications/" + snap.body["publicationId"].(string) + "/builds"
	w := autoQueue("archived-warning", "axadmin", true)
	run(w)
	if scalar(`SELECT status FROM publication_build_intents WHERE id=$1`, w) != "warnings" {
		t.Fatal("archive warning auto activated")
	}

	// Navigation loss is an independent warning even with a visible source document.
	src = request("GET", base+"/sources", "axadmin", nil, nil)
	want(request("PUT", base+"/sources", "axadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "axspace", "rootNodeId": nil}}}, map[string]string{"If-Match": src.etag}), 200, "")
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('axunapproved','axp','axspace','m0')`)
	nav := request("GET", base+"/navigation", "axadmin", nil, nil)
	want(request("PUT", base+"/navigation", "axadmin", map[string]any{"nodes": []map[string]any{{"kind": "page", "nodeId": "axpage", "label": "Unapproved", "route": "/unapproved", "children": nil, "documentId": "axunapproved", "spaceId": nil, "rootNodeId": nil}}}, map[string]string{"If-Match": nav.etag}), 200, "")
	snap = request("POST", base+"/publications", "axadmin", map[string]any{}, headers("nav-warning"))
	want(snap, 201, "")
	if snap.body["summary"].(map[string]any)["navDroppedPages"] != float64(1) {
		t.Fatal("not a real navigation warning")
	}
	collection = base + "/publications/" + snap.body["publicationId"].(string) + "/builds"
	w = autoQueue("nav-warning", "axadmin", true)
	run(w)
	checkState(w, "succeeded", "")
	if scalar(`SELECT status FROM publication_build_intents WHERE id=$1`, w) != "warnings" {
		t.Fatal("navigation warning auto activated")
	}
	cw := compare(w, "axowner")
	want(cw, 200, "")
	want(activate(w, "axowner", "explicit-warning", cw), 201, "")
	// Worker late failure rolls back success/artifact/head/inbox, then retries once.
	// This warned input records a skip; use the original zero-warning snapshot.
	collection = base + "/publications/" + pub + "/builds"
	autoLate := autoQueue("auto-late-clean", "axadmin", true)
	exec(`CREATE FUNCTION ax_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'late auto failure'; END $$;CREATE TRIGGER ax_fail BEFORE INSERT ON publication_activations FOR EACH ROW EXECUTE FUNCTION ax_fail()`)
	if e = handler(ctx, event(autoLate)); e == nil {
		t.Fatal("late auto failure accepted")
	}
	if scalar(`SELECT state FROM publication_builds WHERE id=$1`, autoLate) != "building" || scalar(`SELECT count(*)::text FROM publication_build_artifacts WHERE build_id=$1`, autoLate) != "0" || scalar(`SELECT count(*)::text FROM publication_build_inbox WHERE build_id=$1`, autoLate) != "0" || scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != w {
		t.Fatal("partial auto commit")
	}
	exec(`DROP TRIGGER ax_fail ON publication_activations;DROP FUNCTION ax_fail()`)
	run(autoLate)
	run(autoLate)
	if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != autoLate {
		t.Fatal("auto retry did not commit")
	}

	// Queue-time intent is not an authorization grant. Completion rechecks the
	// owner and both lifecycle scopes before persisting success or switching.
	revoked := autoQueue("auto-revoked", "axowner", true)
	exec(`DELETE FROM project_memberships WHERE project_id='axp' AND user_id='axowner'`)
	run(revoked)
	checkState(revoked, "failed", "AUTHORIZATION_CHANGED")
	exec(`INSERT INTO project_memberships VALUES('axp','axowner','viewer')`)
	archived := autoQueue("auto-project-archived", "axadmin", true)
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='axp'`)
	run(archived)
	checkState(archived, "failed", "SOURCE_ARCHIVED")
	exec(`UPDATE projects SET lifecycle='active' WHERE id='axp'`)
	archived = autoQueue("auto-site-archived", "axadmin", true)
	exec(`UPDATE sites SET lifecycle='archived' WHERE id=$1`, site)
	run(archived)
	checkState(archived, "failed", "SOURCE_ARCHIVED")
	exec(`UPDATE sites SET lifecycle='active' WHERE id=$1`, site)
	if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != autoLate {
		t.Fatal("revoked/archived auto damaged head")
	}
	// Intent cannot be granted or changed after queue, even through trusted SQL.
	if _, e = pool.Exec(ctx, `UPDATE publication_build_intents SET auto_activate=true WHERE id=$1`, second); e == nil {
		t.Fatal("mutable intent")
	}

	// A->B->A must invalidate an old confirmation even when Publication IDs
	// are unchanged. The rotating exact-build head generation is the basis.
	staleABA := compare(first, "axadmin")
	want(staleABA, 200, "")
	want(activate(first, "axadmin", "aba-away", staleABA), 201, "")
	back := compare(autoLate, "axadmin")
	want(back, 200, "")
	want(activate(autoLate, "axadmin", "aba-back", back), 201, "")
	want(activate(first, "axadmin", "aba-stale", staleABA), 409, "ACTIVATION_CONFLICT")
	// Expired command keys are not durable grants and can be used for a fresh
	// request only after current comparison and authorization are satisfied.
	exec(`UPDATE publication_activation_requests SET completed_at=clock_timestamp()-interval '25 hours' WHERE principal_id='axowner' AND site_id=$1 AND request_key=$2`, site, headers("first")["Idempotency-Key"])
	want(activate(first, "axowner", "first", c), 409, "ACTIVATION_CONFLICT")
	fresh := compare(first, "axowner")
	want(fresh, 200, "")
	want(activate(first, "axowner", "first", fresh), 201, "")
	// Retained expired queue choices cannot collide with a new live choice.
	expiredBuild := queue("old-intent-row", "axadmin", nil)
	exec(`INSERT INTO publication_build_intents(id,project_id,site_id,publication_id,principal_id,request_key,fingerprint,auto_activate,comparison_basis,status,response_body,completed_at,metadata_version) VALUES($1,'axp',$2,$3,'axadmin',$4,'old-fingerprint',false,'old-basis','not_requested','{}',clock_timestamp()-interval '25 hours','expired0')`, expiredBuild, site, pub, headers("expired-intent")["Idempotency-Key"])
	renewed := autoQueue("expired-intent", "axadmin", true)
	if renewed == expiredBuild || autoQueue("expired-intent", "axadmin", true) != renewed || scalar(`SELECT count(*)::text FROM publication_build_intents WHERE principal_id='axadmin' AND request_key=$1`, headers("expired-intent")["Idempotency-Key"]) != "2" {
		t.Fatal("expired intent request did not renew and replay")
	}
	if scalar(`SELECT manifest::text FROM publications WHERE id=$1`, pub) != frozen {
		t.Fatal("snapshot changed")
	}
	if scalar(`SELECT count(*)::text FROM core_change_audit a JOIN outbox_events e ON e.id=a.event_id WHERE a.project_id='axp' AND a.operation IN ('publication-activate','publication-auto-activate') AND e.payload->'target'->>'kind'='publication_activation'`) != "9" {
		t.Fatal("activation audit pairing count")
	}

	// P3-T065 (ADR-071 D3): each activation and each failed build above is
	// exactly one business notification, linked to the Site the console opens,
	// and the subscription seeded up front received one delivery per event.
	// An automatic activation differs from an explicit one only in its wording.
	const activationEvent = `FROM outbox_events e WHERE e.project_id='axp' AND e.event_type='notification.event.v1' AND e.payload->>'kind'='site.activated'`
	activations := scalar(`SELECT count(*)::text FROM publication_activations WHERE project_id='axp'`)
	if got := scalar(`SELECT count(*)::text ` + activationEvent); got != activations || got == "0" {
		t.Fatalf("site.activated events %s for %s activations", got, activations)
	}
	if scalar(`SELECT count(*)::text FROM publication_activations a WHERE NOT EXISTS (
		SELECT 1 `+activationEvent+` AND e.aggregate_id=a.publication_id AND e.payload->'target'->>'kind'='publication'
			AND e.payload->'actor'->>'userId'=a.activated_by
			AND e.payload->>'summary' LIKE '%' || CASE WHEN a.mode='automatic' THEN '自动激活了站点发布：' ELSE ' 激活了站点发布：' END || '%'
			AND e.payload->>'deepLink'='/projects/axp/sites?siteId='||a.site_id||'&siteTab=publications')`) != "0" {
		t.Fatal("an activation has no matching site.activated envelope")
	}
	if scalar(`SELECT count(*)::text `+activationEvent+` AND (e.payload->>'title'='' OR NOT EXISTS (
		SELECT 1 FROM publication_activations a WHERE a.publication_id=e.aggregate_id AND a.activated_by=e.payload->'actor'->>'userId'))`) != "0" {
		t.Fatal("a site.activated envelope matches no activation")
	}
	const buildFailedEvent = `FROM outbox_events e WHERE e.project_id='axp' AND e.event_type='notification.event.v1' AND e.payload->>'kind'='site.build_failed'`
	failed := scalar(`SELECT count(*)::text FROM publication_builds WHERE project_id='axp' AND state='failed'`)
	if got := scalar(`SELECT count(*)::text ` + buildFailedEvent); got != failed || got == "0" {
		t.Fatalf("site.build_failed events %s for %s failed builds", got, failed)
	}
	if scalar(`SELECT count(*)::text `+buildFailedEvent+` AND (e.payload->>'summary'<>'站点构建失败' OR e.payload->'target'->>'kind'<>'publication'
		OR e.payload->>'deepLink'<>'/projects/axp/sites?siteId='||e.aggregate_id||'&siteTab=publications' OR NOT EXISTS (
			SELECT 1 FROM publication_builds b WHERE b.project_id='axp' AND b.state='failed' AND b.site_id=e.aggregate_id
				AND b.publication_id=e.payload->'target'->>'id' AND b.created_by=e.payload->'actor'->>'userId'))`) != "0" {
		t.Fatal("a site.build_failed envelope matches no failed build")
	}
	for kind, want := range map[string]string{"site.activated": activations, "site.build_failed": failed} {
		if got := scalar(`SELECT count(*)::text FROM webhook_deliveries d JOIN outbox_events e ON e.id=d.event_id
			WHERE d.subscription_id='axsub_publishing' AND d.event_kind=$1 AND d.event_type='notification.event.v1' AND d.payload=e.payload`, kind); got != want {
			t.Fatalf("subscription received %s %s deliveries for %s events", got, kind, want)
		}
	}
	if scalar(`SELECT count(*)::text FROM webhook_deliveries d JOIN outbox_events e ON e.id=d.event_id
		WHERE d.subscription_id='axsub_publishing' AND (e.event_type<>'notification.event.v1' OR e.payload->>'kind' NOT IN ('site.activated','site.build_failed'))`) != "0" {
		t.Fatal("the publishing subscription received an event it did not select")
	}
}
