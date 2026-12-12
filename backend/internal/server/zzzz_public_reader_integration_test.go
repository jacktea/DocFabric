package server

// P3-T010/P7-T004 reader serving (ADR-028, ADR-041). Real PostgreSQL, HTTP,
// RustFS and the real Worker build handler prove the exact-head contract:
// public Sites stay anonymous (unknown/absent share one 404), every artifact
// gap is 503, the served manifest/theme/resources always equal the immutable
// rows of the current head, activation plus rollback move the head atomically,
// and a restricted-mode publication created through the official
// snapshot/build/activate path answers 401/403 from a live Project role
// without disclosing titles, paths, counts or restricted groups.
import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestPublicReaderIntegration(t *testing.T) {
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
	resource := []byte("public reader resource v1")
	resourceHash := sha256.Sum256(resource)
	exec(`INSERT INTO organizations(id,name) VALUES('pro','Reader');INSERT INTO users(id,display_name) VALUES('pradmin','Admin'),('prowner','Owner');
 INSERT INTO organization_memberships VALUES('pro','pradmin','administrator'),('pro','prowner','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('prp','pro','Reader','en','pr0');
 INSERT INTO project_memberships VALUES('prp','pradmin','administrator'),('prp','prowner','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('prspace','prp','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('prdoc1','prp','prspace','prm1'),('prdoc2','prp','prspace','prm2');
 INSERT INTO document_variants(document_id,locale) VALUES('prdoc1','en'),('prdoc2','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
  ('prdoc1','en',1,'prw1','Reader guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"prpara1","content":[{"type":"text","text":"Version one body"}]},{"type":"image","id":"primage1","attrs":{"assetId":"proasset","altText":"override alt"}}]}'),
  ('prdoc2','en',1,'prw2','Second guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"prpara2","content":[{"type":"text","text":"Second document body"}]}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id IN ('prdoc1','prdoc2');
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('proasset','prp','Logo','default alt')`)
	// P7-T004 private reader principals: an Organization member without a
	// Project role, a Project member that gets revoked, and a member of a
	// different Project in the same Organization.
	exec(`INSERT INTO users(id,display_name) VALUES('proutsider','Outsider'),('prrevoked','Revoked'),('prcross','Cross');
 INSERT INTO organization_memberships VALUES('pro','proutsider','viewer'),('pro','prrevoked','viewer'),('pro','prcross','viewer');
 INSERT INTO project_memberships VALUES('prp','prrevoked','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('prp2','pro','Other','en','pr0');
 INSERT INTO project_memberships VALUES('prp2','prcross','viewer');
 INSERT INTO organization_identity_providers(id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version)
 VALUES('pridp','pro','https://idp.reader.example','reader-client','v1.bm9uY2U.Y2lwaGVy','https://reader.example/callback',ARRAY['https://reader.example/sites'],true,'prid0')`)
	privateTokens := map[string]string{
		"owner":    "private-reader-owner" + strings.Repeat("o", 20),
		"outsider": "private-reader-outside" + strings.Repeat("s", 18),
		"cross":    "private-reader-cross" + strings.Repeat("c", 20),
		"revoked":  "private-reader-revoked" + strings.Repeat("r", 18),
	}
	for name, user := range map[string]string{"owner": "prowner", "outsider": "proutsider", "cross": "prcross", "revoked": "prrevoked"} {
		raw := sha256.Sum256([]byte(privateTokens[name]))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(raw[:]), user)
	}
	expired := sha256.Sum256([]byte("private-reader-expired" + strings.Repeat("e", 20)))
	exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,'prowner',clock_timestamp()-interval '1 minute')`, hex.EncodeToString(expired[:]))
	ownerSession := "private-reader-session" + strings.Repeat("v", 20)
	sessionHash := sha256.Sum256([]byte(ownerSession))
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,token_hash,expires_at)
 VALUES('prsess','pro','prowner','pridp',$1,clock_timestamp()+interval '1 day')`, hex.EncodeToString(sessionHash[:]))
	// pgx multi-statement Exec cannot carry bind parameters (P3-T005 lesson).
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('proasset',1,$1,'image/png',$2,$3)`,
		store.Key("public-reader-tests/source-v1"), len(resource), hex.EncodeToString(resourceHash[:]))
	if err = store.Put(ctx, store.Key("public-reader-tests/source-v1"), resource, "image/png"); err != nil {
		t.Fatal(err)
	}
	admin := "public-reader-admin" + strings.Repeat("x", 24)
	h := sha256.Sum256([]byte(admin))
	exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,'pradmin',clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]))
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer server.Close()
	keyCounter := 0
	request := func(method, path string, body any, headers map[string]string) (int, string, map[string]any) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+admin)
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
			keyCounter++
			r.Header.Set("Idempotency-Key", "public-reader-"+strings.Repeat("0", 4)+string(rune('a'+keyCounter%26))+strings.Repeat("k", keyCounter))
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
		case strings.HasPrefix(path, "/public/sites/") && strings.HasSuffix(strings.Split(path, "?")[0], "/publication/resources"):
			operation = "getPublicSitePublicationResource"
		case strings.HasPrefix(path, "/public/sites/"):
			operation = "getPublicSitePublication"
		case strings.HasSuffix(path, "/activation"):
			operation = "getSiteActivationComparison"
			if method == "POST" {
				operation = "activateSitePublication"
			}
		case strings.HasSuffix(path, "/rollback"):
			operation = "getSiteRollbackComparison"
			if method == "POST" {
				operation = "rollbackSitePublication"
			}
		case strings.HasSuffix(strings.Split(path, "?")[0], "/builds"):
			operation = "listPublicationBuilds"
			if method == "POST" {
				operation = "createPublicationBuild"
			}
		case strings.HasSuffix(path, "/publications") && method == "POST":
			operation = "createSitePublication"
		}
		if operation != "" && response.StatusCode != 500 {
			headers := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				headers["etag"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": headers, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, response.Header.Get("ETag"), decoded
	}
	// readerRequest carries an optional bearer credential or a session cookie
	// (P7-T004). An empty credential is the anonymous public reader.
	readerRequest := func(path, credential string, session bool) (int, http.Header, map[string]any) {
		t.Helper()
		r, e := http.NewRequest("GET", server.URL+"/api/v1"+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		if credential != "" {
			if session {
				r.AddCookie(&http.Cookie{Name: "docfabric_session", Value: credential})
			} else {
				r.Header.Set("Authorization", "Bearer "+credential)
			}
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			// Binding failures keep the generated text/plain defaults; the
			// contract-shaped 400s are asserted through the business path.
			decoded = map[string]any{"rawBody": string(raw)}
		}
		operation := ""
		if strings.HasSuffix(strings.Split(path, "?")[0], "/publication/resources") {
			operation = "getPublicSitePublicationResource"
		} else if strings.Contains(path, "/publication") {
			operation = "getPublicSitePublication"
		}
		// Binding-layer defaults (plain text) are not contract captures.
		if operation != "" && decoded["rawBody"] == nil {
			headers := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if etag := response.Header.Get("ETag"); etag != "" {
				headers["etag"] = etag
			}
			if authenticate := response.Header.Get("WWW-Authenticate"); authenticate != "" {
				headers["www-authenticate"] = authenticate
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": headers, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, response.Header, decoded
	}
	// Public reader requests carry no Authorization header at all.
	publicRequest := func(path string) (int, map[string]any) {
		t.Helper()
		status, _, body := readerRequest(path, "", false)
		return status, body
	}
	want := func(status int, body map[string]any, wantStatus int, code string) {
		t.Helper()
		if status != wantStatus || (code != "" && body["code"] != code) {
			t.Fatalf("want %d %s got %d %v", wantStatus, code, status, body)
		}
	}
	_, _, created := request("POST", "/projects/prp/sites", map[string]any{"name": "Public", "template": "help-center", "ownerUserId": "prowner"}, nil)
	site := created["siteId"].(string)
	base := "/sites/" + site
	_, sourcesETag, _ := request("GET", base+"/sources", nil, nil)
	request("PUT", base+"/sources", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "prspace", "rootNodeId": nil}}}, map[string]string{"If-Match": sourcesETag})
	_, _, snapshot := request("POST", base+"/publications", map[string]any{}, nil)
	publication := snapshot["publicationId"].(string)
	frozenManifest := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication)
	frozenTheme := scalar(`SELECT effective_theme::text FROM publications WHERE id=$1`, publication)
	handler := worker.PublicationBuildHandler(pool, store)
	build := func(retry any) string {
		t.Helper()
		_, _, r := request("POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": retry}, nil)
		return r["buildId"].(string)
	}
	run := func(id string) {
		t.Helper()
		var e worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).Scan(&e.ID, &e.ProjectID, &e.Type, &e.AggregateID, &e.Payload, &e.OccurredAt, &e.AvailableAt, &e.Attempts); err != nil {
			t.Fatal(err)
		}
		if err = handler(ctx, e); err != nil {
			t.Fatal(err)
		}
	}
	activate := func(id string) {
		t.Helper()
		_, _, c := request("GET", base+"/builds/"+id+"/activation", nil, nil)
		_, _, r := request("POST", base+"/builds/"+id+"/activation", map[string]any{"confirmed": true, "comparisonToken": c["comparisonToken"]}, nil)
		if r["activationId"] == nil {
			t.Fatalf("activation failed: %v", r)
		}
	}
	build1 := build(nil)
	// Before activation (and for a completely unknown Site) the public reader
	// answers the same anonymous 404 with no existence disclosure.
	status, unknown := publicRequest("/public/sites/prunknown/publication")
	want(status, unknown, 404, "NOT_FOUND")
	status, body := publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 404, "NOT_FOUND")
	if body["type"] != unknown["type"] || body["code"] != unknown["code"] || body["title"] != unknown["title"] || body["status"] != unknown["status"] {
		t.Fatal("absent head discloses existence")
	}
	run(build1)
	activate(build1)
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 200, "")
	if body["publicationId"] != publication || body["buildId"] != build1 {
		t.Fatal("public head is not the exact activation head")
	}
	var manifestRow, themeRow any
	if err = json.Unmarshal([]byte(frozenManifest), &manifestRow); err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal([]byte(frozenTheme), &themeRow); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(body["manifest"], manifestRow) || !reflect.DeepEqual(body["effectiveTheme"], themeRow) {
		t.Fatal("served manifest/theme differ from the immutable rows")
	}
	resourcePath := scalar(`SELECT manifest->'assets'->0->'resource'->>'path' FROM publications WHERE id=$1`, publication)
	status, body = publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
	want(status, body, 200, "")
	if body["sha256"] != hex.EncodeToString(resourceHash[:]) || body["byteSize"] != float64(len(resource)) {
		t.Fatal("resource metadata differs from pinned bytes")
	}
	// P8-T012: matching If-None-Match answers 304 without re-sending body bytes.
	req304, _ := http.NewRequest("GET", server.URL+"/api/v1/public/sites/"+site+"/publication/resources?path="+resourcePath, nil)
	req304.Header.Set("If-None-Match", `"`+hex.EncodeToString(resourceHash[:])+`"`)
	resp304, err := http.DefaultClient.Do(req304)
	if err != nil {
		t.Fatal(err)
	}
	resp304.Body.Close()
	if resp304.StatusCode != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified on matching If-None-Match, got %d", resp304.StatusCode)
	}
	// Malformed and unpinned paths; a missing required query parameter is
	// rejected by the generated binding layer before any business code runs.
	status, body = publicRequest("/public/sites/" + site + "/publication/resources?path=..%2Fetc")
	want(status, body, 400, "MALFORMED_REQUEST")
	want(status, body, 400, "MALFORMED_REQUEST")
	status, body = publicRequest("/public/sites/" + site + "/publication/resources?path=assets%2Fother%2Fv1.png")
	want(status, body, 404, "NOT_FOUND")
	// Artifact gaps and corruption are 503 on both operations, never degraded.
	key := scalar(`SELECT object_key FROM publication_build_artifacts WHERE build_id=$1`, build1)
	original, err := store.Get(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 503, "STORAGE_UNAVAILABLE")
	status, body = publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
	want(status, body, 503, "STORAGE_UNAVAILABLE")
	if err = store.Put(ctx, key, original, "application/zip"); err != nil {
		t.Fatal(err)
	}
	if err = store.Put(ctx, key, []byte("corrupt"), "application/zip"); err != nil {
		t.Fatal(err)
	}
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 503, "STORAGE_UNAVAILABLE")
	if err = store.Put(ctx, key, original, "application/zip"); err != nil {
		t.Fatal(err)
	}
	// Artifact JSON that disagrees with the immutable rows is 503 (the digest
	// alone cannot prove the snapshot binding). Immutability triggers forbid
	// rewriting a recorded candidate, so the tampered candidate is a brand-new
	// build with its own artifact row and a head swap.
	tampered := tamperArtifact(t, original)
	tamperKey := key + ".tampered"
	if err = store.Put(ctx, tamperKey, tampered, "application/zip"); err != nil {
		t.Fatal(err)
	}
	tamperedHash := sha256.Sum256(tampered)
	exec(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history)
 VALUES('prbuildtamper',$2,$1,'prp','pradmin','prT1','queued',jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())))`, site, publication)
	exec(`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) VALUES('prbuildtamper',$1,$2,$3,'application/zip')`,
		tamperKey, hex.EncodeToString(tamperedHash[:]), len(tampered))
	for _, state := range []string{"resolving", "validating", "building", "succeeded"} {
		exec(`UPDATE publication_builds SET state=$1 WHERE id='prbuildtamper'`, state)
	}
	exec(`UPDATE site_activation_heads SET build_id='prbuildtamper' WHERE site_id=$1`, site)
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 503, "STORAGE_UNAVAILABLE")
	status, body = publicRequest("/public/sites/" + site + "/publication/resources?path=" + resourcePath)
	want(status, body, 503, "STORAGE_UNAVAILABLE")
	exec(`UPDATE site_activation_heads SET build_id=$2 WHERE site_id=$1`, site, build1)
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 200, "")
	// Approve revision two (trusted seed; the editorial loop has its own
	// suites), publish and activate: the public head follows exactly.
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('prdoc1','en',2,'prw1b','Reader guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"prpara1","content":[{"type":"text","text":"Version two body"}]},{"type":"image","id":"primage1","attrs":{"assetId":"proasset","altText":"override alt"}}]}');
 UPDATE document_variants SET approved_revision=2 WHERE document_id='prdoc1' AND locale='en'`)
	_, _, snapshot2 := request("POST", base+"/publications", map[string]any{}, nil)
	publication2 := snapshot2["publicationId"].(string)
	_, _, built2 := request("POST", base+"/publications/"+publication2+"/builds", map[string]any{"retryOf": nil}, nil)
	build2 := built2["buildId"].(string)
	run(build2)
	status, body = publicRequest("/public/sites/" + site + "/publication")
	if status != 200 || body["publicationId"] != publication {
		t.Fatal("new publication must not move the head before activation")
	}
	activate(build2)
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 200, "")
	if body["publicationId"] != publication2 || body["buildId"] != build2 {
		t.Fatal("activation did not move the public head atomically")
	}
	served, _ := json.Marshal(body["manifest"])
	if !strings.Contains(string(served), "Version two body") {
		t.Fatal("activated manifest does not carry revision two content")
	}
	// Rollback reuses the historical artifact; the public reader serves it.
	_, _, comparison := request("GET", base+"/builds/"+build1+"/rollback", nil, nil)
	_, _, rolled := request("POST", base+"/builds/"+build1+"/rollback", map[string]any{"comparisonToken": comparison["comparisonToken"], "confirmed": true, "policyConfirmed": false, "reason": "public reader rollback"}, nil)
	if rolled["rollbackId"] == nil {
		t.Fatalf("rollback failed: %v", rolled)
	}
	status, body = publicRequest("/public/sites/" + site + "/publication")
	want(status, body, 200, "")
	if body["publicationId"] != publication || body["buildId"] != build1 {
		t.Fatal("rollback did not restore the exact public head")
	}
	served, _ = json.Marshal(body["manifest"])
	if !strings.Contains(string(served), "Version one body") {
		t.Fatal("rolled-back manifest does not carry revision one content")
	}
	// Public Sites keep ignoring invalid credentials (regression).
	status, _, body = readerRequest("/public/sites/"+site+"/publication", "invalid-credential-"+strings.Repeat("i", 20), false)
	want(status, body, 200, "")
	// P7-T007: restricted access is an official publication path. Switch the
	// draft, generate the snapshot, build it with the real Worker handler and
	// activate it; no SQL-synthesized publication row is used.
	_, siteETag, siteDetail := request("GET", base, nil, nil)
	siteDraft, _ := siteDetail["draft"].(map[string]any)
	siteDraft["accessMode"] = "restricted"
	_, _, _ = request("PUT", base+"/draft", siteDraft, map[string]string{"If-Match": siteETag})
	_, _, restrictedSnapshot := request("POST", base+"/publications", map[string]any{}, nil)
	restrictedPublication, _ := restrictedSnapshot["publicationId"].(string)
	if restrictedPublication == "" {
		t.Fatalf("official restricted snapshot failed: %v", restrictedSnapshot)
	}
	_, _, restrictedDetail := request("GET", base+"/publications/"+restrictedPublication, nil, nil)
	restrictedManifest, _ := restrictedDetail["manifest"].(map[string]any)
	restrictedSite, _ := restrictedManifest["site"].(map[string]any)
	restrictedAccess, _ := restrictedSite["access"].(map[string]any)
	if restrictedAccess["mode"] != "restricted" {
		t.Fatalf("official restricted manifest must record mode=restricted: %v", restrictedAccess)
	}
	if _, exists := restrictedAccess["policy"]; exists {
		t.Fatalf("the official path must not invent a policy identity: %v", restrictedAccess)
	}
	_, _, restrictedBuilt := request("POST", base+"/publications/"+restrictedPublication+"/builds", map[string]any{"retryOf": nil}, nil)
	restrictedBuild, _ := restrictedBuilt["buildId"].(string)
	if restrictedBuild == "" {
		t.Fatalf("restricted build queue failed: %v", restrictedBuilt)
	}
	run(restrictedBuild)
	activate(restrictedBuild)
	restrictedResourcePath := scalar(`SELECT manifest->'assets'->0->'resource'->>'path' FROM publications WHERE id=$1`, restrictedPublication)
	if restrictedResourcePath != resourcePath {
		t.Fatalf("restricted snapshot must pin the same asset path, got %q", restrictedResourcePath)
	}

	readerCase := func(path, credential string, session bool, status int, code string) (http.Header, map[string]any) {
		t.Helper()
		got, headers, body := readerRequest(path, credential, session)
		want(got, body, status, code)
		if headers.Get("Cache-Control") != "no-store" {
			t.Fatalf("reader response must be no-store, got %q", headers.Get("Cache-Control"))
		}
		if status == 401 && headers.Get("WWW-Authenticate") != "Bearer" {
			t.Fatalf("401 must advertise Bearer, got %q", headers.Get("WWW-Authenticate"))
		}
		return headers, body
	}
	// A denial body must never disclose Site identity, document/collection
	// titles, routes, counts or the pinned resource path.
	assertNoLeak := func(body map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(body)
		for _, secret := range []string{site, "Reader guide", "Second guide", "Guides", "Version one body", "Version two body", resourcePath} {
			if strings.Contains(string(raw), secret) {
				t.Fatalf("denial leaks %q: %s", secret, raw)
			}
		}
	}
	manifestPath := "/public/sites/" + site + "/publication"
	resourceURL := manifestPath + "/resources?path=" + resourcePath
	// Anonymous, expired and revoked credentials are 401.
	_, body = readerCase(manifestPath, "", false, 401, "UNAUTHENTICATED")
	assertNoLeak(body)
	_, body = readerCase(manifestPath, "private-reader-expired"+strings.Repeat("e", 20), false, 401, "UNAUTHENTICATED")
	assertNoLeak(body)
	exec(`UPDATE identity_credentials SET revoked_at=clock_timestamp() WHERE user_id='prrevoked'`)
	_, body = readerCase(manifestPath, privateTokens["revoked"], false, 401, "UNAUTHENTICATED")
	assertNoLeak(body)
	exec(`UPDATE identity_credentials SET revoked_at=NULL WHERE user_id='prrevoked'`)
	// Organization members without a Project role and members of another
	// Project stay 403 with the same generic body.
	_, body = readerCase(manifestPath, privateTokens["outsider"], false, 403, "FORBIDDEN")
	assertNoLeak(body)
	_, body = readerCase(manifestPath, privateTokens["cross"], false, 403, "FORBIDDEN")
	assertNoLeak(body)
	_, body = readerCase(resourceURL, privateTokens["outsider"], false, 403, "FORBIDDEN")
	assertNoLeak(body)
	// A live viewer and a session cookie read the exact frozen restricted head.
	_, body = readerCase(manifestPath, privateTokens["owner"], false, 200, "")
	if body["publicationId"] != restrictedPublication || body["buildId"] != restrictedBuild {
		t.Fatalf("restricted reader served a different head: %v", body)
	}
	served, _ = json.Marshal(body["manifest"])
	restrictedServed, _ := body["manifest"].(map[string]any)
	restrictedServedSite, _ := restrictedServed["site"].(map[string]any)
	restrictedServedAccess, _ := restrictedServedSite["access"].(map[string]any)
	if restrictedServedAccess["mode"] != "restricted" {
		t.Fatalf("restricted reader served a non-restricted manifest: %v", restrictedServedAccess)
	}
	if !strings.Contains(string(served), "Version two body") || strings.Contains(string(served), "Version one body") {
		t.Fatal("restricted reader did not serve the exact official publication")
	}
	_, body = readerCase(manifestPath, ownerSession, true, 200, "")
	if body["publicationId"] != restrictedPublication {
		t.Fatal("session cookie did not authenticate the restricted reader")
	}
	_, body = readerCase(resourceURL, privateTokens["owner"], false, 200, "")
	if body["sha256"] != hex.EncodeToString(resourceHash[:]) || body["byteSize"] != float64(len(resource)) {
		t.Fatal("restricted resource bytes differ from the pinned artifact")
	}
	_, body = readerCase(resourceURL, "", false, 401, "UNAUTHENTICATED")
	assertNoLeak(body)
	// Revocation is effective on the very next request, and a revoked session
	// cannot fall back to anonymous or leave a cached success.
	exec(`DELETE FROM project_memberships WHERE project_id='prp' AND user_id='prrevoked'`)
	_, body = readerCase(manifestPath, privateTokens["revoked"], false, 403, "FORBIDDEN")
	assertNoLeak(body)
	exec(`UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id='prsess'`)
	_, body = readerCase(manifestPath, ownerSession, true, 401, "UNAUTHENTICATED")
	assertNoLeak(body)
}

// tamperArtifact rewrites the manifest.json entry inside a copy of the stored
// candidate, keeping every pinned resource byte: only the snapshot binding is
// broken, which the public reader must answer with 503.
func tamperArtifact(t *testing.T, original []byte) []byte {
	t.Helper()
	source, err := zip.NewReader(bytes.NewReader(original), int64(len(original)))
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for _, file := range source.File {
		r, e := file.Open()
		if e != nil {
			t.Fatal(e)
		}
		b, e := io.ReadAll(r)
		_ = r.Close()
		if e != nil {
			t.Fatal(e)
		}
		if file.Name == "manifest.json" {
			b = bytes.Replace(b, []byte(`"Version one body"`), []byte(`"Tampered body"`), 1)
		}
		entry, e := w.Create(file.Name)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = entry.Write(b); e != nil {
			t.Fatal(e)
		}
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}
