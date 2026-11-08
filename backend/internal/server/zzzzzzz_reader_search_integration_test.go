package server

// P4-T005/P7-T005: reader search contract (ADR-030, ADR-041) over real
// PostgreSQL, HTTP and RustFS without a search engine. Unknown,
// never-activated and deactivated-style (no head) Sites share one 404 body
// with the public reader reads; parameter violations are 400; an absent engine
// or a half-set gate answers 503 SEARCH_UNAVAILABLE. P7-T005 adds restricted
// runtime authorization: anonymous/expired/revoked credentials are 401,
// Organization members without an effective Project role and cross-Project
// members are the generic 403, a live member reaches the engine layer and
// revocation takes effect on the very next request. No denial body ever
// carries titles, snippets, highlights, facets, counts or suggestions. The 200
// query behavior (head binding, highlights, facets, pagination) is proven by
// scripts/reader-search-query-core.mjs with a real Meilisearch.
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
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestReaderSearchIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP and RustFS")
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
	resource := []byte("reader search resource v1")
	resourceHash := sha256.Sum256(resource)
	exec(`INSERT INTO organizations(id,name) VALUES('rs','ReaderSearch');INSERT INTO users(id,display_name) VALUES('rsadmin','Admin'),('rsowner','Owner');
 INSERT INTO organization_memberships VALUES('rs','rsadmin','administrator'),('rs','rsowner','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('rsp','rs','ReaderSearch','en','rs0');
 INSERT INTO project_memberships VALUES('rsp','rsadmin','administrator'),('rsp','rsowner','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('rsspace','rsp','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('rsdoc1','rsp','rsspace','rsm1'),('rsdoc2','rsp','rsspace','rsm2');
 INSERT INTO document_variants(document_id,locale) VALUES('rsdoc1','en'),('rsdoc2','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
  ('rsdoc1','en',1,'rsw1','Searchable guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"rspara1","content":[{"type":"text","text":"Reader search body one"}]}]}'),
  ('rsdoc2','en',1,'rsw2','Second guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"rspara2","content":[{"type":"text","text":"Reader search body two"}]}]}');
 UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id IN ('rsdoc1','rsdoc2');
 INSERT INTO assets(id,project_id,name,default_alt_text) VALUES('rsasset','rsp','Logo','default alt')`)
	if err = store.Put(ctx, store.Key("reader-search-tests/source-v1"), resource, "image/png"); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('rsasset',1,$1,'image/png',$2,$3)`,
		store.Key("reader-search-tests/source-v1"), len(resource), hex.EncodeToString(resourceHash[:]))
	admin := strings.Repeat("r", 8) + "rsadmin-token-value-0001"
	adminHash := sha256.Sum256([]byte(admin))
	exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,'rsadmin',clock_timestamp()+interval '1 day')`,
		hex.EncodeToString(adminHash[:]))
	// P7-T005 restricted principals: an Organization member without a Project
	// role, a member of a different Project in the same Organization, and
	// expired/revoked credentials for the legitimate Project member.
	exec(`INSERT INTO users(id,display_name) VALUES('rsoutsider','Outsider'),('rscross','Cross');
 INSERT INTO organization_memberships VALUES('rs','rsoutsider','viewer'),('rs','rscross','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('rsp2','rs','Other','en','rs0');
 INSERT INTO project_memberships VALUES('rsp2','rscross','viewer');
 INSERT INTO organization_identity_providers(id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version)
 VALUES('rsidp','rs','https://idp.readersearch.example','reader-client','v1.bm9uY2U.Y2lwaGVy','https://reader.example/callback',ARRAY['https://reader.example/sites'],true,'rsid0')`)
	restrictedTokens := map[string]string{
		"owner":    "reader-search-owner" + strings.Repeat("o", 22),
		"expired":  "reader-search-expire" + strings.Repeat("e", 20),
		"revoked":  "reader-search-revoke" + strings.Repeat("v", 21),
		"outsider": "reader-search-outsid" + strings.Repeat("s", 20),
		"cross":    "reader-search-crossp" + strings.Repeat("c", 21),
	}
	for name, user := range map[string]string{"owner": "rsowner", "outsider": "rsoutsider", "cross": "rscross"} {
		raw := sha256.Sum256([]byte(restrictedTokens[name]))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(raw[:]), user)
	}
	expiredHash := sha256.Sum256([]byte(restrictedTokens["expired"]))
	exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,'rsowner',clock_timestamp()-interval '1 minute')`, hex.EncodeToString(expiredHash[:]))
	revokedHash := sha256.Sum256([]byte(restrictedTokens["revoked"]))
	exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at,revoked_at) VALUES($1,'rsowner',clock_timestamp()+interval '1 day',clock_timestamp())`, hex.EncodeToString(revokedHash[:]))
	ownerSession := "reader-search-session" + strings.Repeat("v", 20)
	sessionHash := sha256.Sum256([]byte(ownerSession))
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,token_hash,expires_at)
 VALUES('rssess','rs','rsowner','rsidp',$1,clock_timestamp()+interval '1 day')`, hex.EncodeToString(sessionHash[:]))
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
			r.Header.Set("Idempotency-Key", "reader-search-"+strings.Repeat("0", 4)+string(rune('a'+keyCounter%26))+strings.Repeat("k", keyCounter))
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
		case strings.HasSuffix(strings.Split(path, "?")[0], "/activation"):
			if method == "POST" {
				operation = "activateSitePublication"
			}
		case strings.HasSuffix(strings.Split(path, "?")[0], "/builds") && method == "POST":
			operation = "createPublicationBuild"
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
	// Search request with optional reader credentials. Contract-shaped
	// responses are captured; binding-layer plain-text rejections are not.
	searchRaw := func(siteID, query string, headers map[string]string) (int, http.Header, map[string]any) {
		t.Helper()
		path := "/public/sites/" + siteID + "/search"
		if query != "" {
			path += "?q=" + query
		}
		r, e := http.NewRequest(http.MethodGet, server.URL+"/api/v1"+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			decoded = map[string]any{"rawBody": string(raw)}
		}
		if decoded["rawBody"] == nil && response.StatusCode != 500 {
			captured := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("WWW-Authenticate"); v != "" {
				captured["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": "searchSite", "status": response.StatusCode, "input": map[string]any{"headers": captured, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, response.Header, decoded
	}
	searchRequest := func(siteID, query string) (int, map[string]any) {
		t.Helper()
		status, _, body := searchRaw(siteID, query, nil)
		return status, body
	}
	searchAs := func(siteID, query, bearer, cookie string) (int, http.Header, map[string]any) {
		t.Helper()
		headers := map[string]string{}
		if bearer != "" {
			headers["Authorization"] = "Bearer " + bearer
		}
		if cookie != "" {
			headers["Cookie"] = "docfabric_session=" + cookie
		}
		return searchRaw(siteID, query, headers)
	}
	wantProblem := func(status int, body map[string]any, wantStatus int, code string) {
		t.Helper()
		if status != wantStatus || (code != "" && body["code"] != code) {
			t.Fatalf("want %d %s got %d %v", wantStatus, code, status, body)
		}
		// A denial body carries only the problem shape: no search fields can
		// leak through a deny path, ever.
		keys := make([]string, 0, len(body))
		for key := range body {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if strings.Join(keys, ",") != "code,status,title,traceId,type" {
			t.Fatalf("denial body carries unexpected fields: %v", keys)
		}
	}

	// Unknown Site: the anonymous 404 with no existence disclosure.
	status, body := searchRequest("rsunknown", "guide")
	wantProblem(status, body, 404, "NOT_FOUND")
	unknownBody := body
	// The anonymous public reads are the only cross-origin surface (P4-T005):
	// deployed reader sites are static exports on their own origin. The
	// wildcard header must ride the public search path and never an
	// authenticated one.
	{
		corsProbe, e := http.Get(server.URL + "/api/v1/public/sites/rsunknown/search?q=guide")
		if e != nil {
			t.Fatal(e)
		}
		corsBody, _ := io.ReadAll(corsProbe.Body)
		_ = corsProbe.Body.Close()
		if corsProbe.Header.Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("public search must allow any origin, got %q (status %d body %s)",
				corsProbe.Header.Get("Access-Control-Allow-Origin"), corsProbe.StatusCode, string(corsBody))
		}
		authorized, e := http.NewRequest(http.MethodGet, server.URL+"/api/v1/projects", nil)
		if e != nil {
			t.Fatal(e)
		}
		authorized.Header.Set("Authorization", "Bearer "+admin)
		corsProbe, e = http.DefaultClient.Do(authorized)
		if e != nil {
			t.Fatal(e)
		}
		corsProbe.Body.Close()
		if corsProbe.Header.Get("Access-Control-Allow-Origin") != "" {
			t.Fatal("authenticated operations must never carry a wildcard CORS header")
		}
		preflight, e := http.NewRequest(http.MethodOptions, server.URL+"/api/v1/public/sites/rsunknown/search", nil)
		if e != nil {
			t.Fatal(e)
		}
		corsProbe, e = http.DefaultClient.Do(preflight)
		if e != nil {
			t.Fatal(e)
		}
		corsProbe.Body.Close()
		if corsProbe.StatusCode != http.StatusNoContent || corsProbe.Header.Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("OPTIONS preflight must answer 204 with the wildcard header, got %d %q",
				corsProbe.StatusCode, corsProbe.Header.Get("Access-Control-Allow-Origin"))
		}
	}

	_, _, created := request("POST", "/projects/rsp/sites", map[string]any{"name": "ReaderSearch", "template": "help-center", "ownerUserId": "rsowner"}, nil)
	site := created["siteId"].(string)
	base := "/sites/" + site
	_, sourcesETag, _ := request("GET", base+"/sources", nil, nil)
	request("PUT", base+"/sources", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "rsspace", "collectionId": nil}}}, map[string]string{"If-Match": sourcesETag})
	// Before any head exists the Site is invisible to search, exactly as to
	// the public reader, and the body is byte-identical to the unknown Site's.
	status, body = searchRequest(site, "guide")
	wantProblem(status, body, 404, "NOT_FOUND")
	if body["type"] != unknownBody["type"] || body["code"] != unknownBody["code"] || body["title"] != unknownBody["title"] || body["status"] != unknownBody["status"] {
		t.Fatal("absent head discloses existence in reader search")
	}
	// Parameter violations are contract 400s, never auth failures or leaks.
	invalidShapes := []string{"&limit=0", "&limit=101", "&offset=-1", "&locale=not%20a%20locale"}
	for _, suffix := range invalidShapes {
		response, e := http.Get(server.URL + "/api/v1/public/sites/" + site + "/search?q=guide" + suffix)
		if e != nil {
			t.Fatal(e)
		}
		raw, _ := io.ReadAll(response.Body)
		_ = response.Body.Close()
		var decoded map[string]any
		if json.Unmarshal(raw, &decoded) != nil {
			decoded = map[string]any{"rawBody": string(raw)}
		}
		if response.StatusCode != 400 {
			t.Fatalf("invalid param %q must answer 400, got %d", suffix, response.StatusCode)
		}
		if decoded["code"] != nil && decoded["code"] != "MALFORMED_REQUEST" {
			t.Fatalf("invalid param %q carries unexpected code: %v", suffix, decoded["code"])
		}
	}
	// A whitespace-only q trims to the empty query: an honest 400, never an
	// empty-term engine round trip.
	whitespace, e := http.Get(server.URL + "/api/v1/public/sites/" + site + "/search?q=%20")
	if e != nil {
		t.Fatal(e)
	}
	whitespaceBody, _ := io.ReadAll(whitespace.Body)
	_ = whitespace.Body.Close()
	if whitespace.StatusCode != 400 {
		t.Fatalf("whitespace-only q must answer 400, got %d %s", whitespace.StatusCode, string(whitespaceBody))
	}

	// Build and activate: the gate now passes, but this server has no search
	// engine configured, so the honest answer is 503 SEARCH_UNAVAILABLE.
	_, _, snapshot := request("POST", base+"/publications", map[string]any{}, nil)
	publication := snapshot["publicationId"].(string)
	handler := worker.PublicationBuildHandler(pool, store)
	runBuild := func(id string) {
		t.Helper()
		var e worker.Event
		if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).Scan(&e.ID, &e.ProjectID, &e.Type, &e.AggregateID, &e.Payload, &e.OccurredAt, &e.AvailableAt, &e.Attempts); err != nil {
			t.Fatal(err)
		}
		if err := handler(ctx, e); err != nil {
			t.Fatal(err)
		}
	}
	_, _, built := request("POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
	build1 := built["buildId"].(string)
	runBuild(build1)
	_, _, comparison := request("GET", base+"/builds/"+build1+"/activation", nil, nil)
	_, _, activation := request("POST", base+"/builds/"+build1+"/activation", map[string]any{"confirmed": true, "comparisonToken": comparison["comparisonToken"]}, nil)
	if activation["activationId"] == nil {
		t.Fatalf("activation failed: %v", activation)
	}
	status, body = searchRequest(site, "guide")
	wantProblem(status, body, 503, "SEARCH_UNAVAILABLE")

	// P7-T005: a public-mode Site ignores supplied credentials, valid-looking
	// or not, so its anonymous behavior and 503 family are unchanged.
	status, _, body = searchAs(site, "guide", strings.Repeat("z", 40), "")
	wantProblem(status, body, 503, "SEARCH_UNAVAILABLE")

	// A restricted-mode publication is authorized by the live reader gate
	// (synthetic head swap, same as the public reader suite). With this server
	// having no engine, a fully authorized member still gets the honest 503.
	// That intermediate state is also the index-delay case: the head exists but
	// no engine can answer, so nothing stale is served.
	exec(`INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
 SELECT 'rspubrestricted',site_id,project_id,jsonb_set(jsonb_set(manifest,'{publicationId}','"rspubrestricted"'),'{site,access}','{"mode":"restricted"}'), effective_theme, summary, created_by, 'rsX9' FROM publications WHERE id=$1`, publication)
	exec(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history)
 VALUES('rsbuildrestricted','rspubrestricted',$1,'rsp','rsadmin','rsX9','queued',jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())))`, site)
	exec(`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) SELECT 'rsbuildrestricted',object_key,sha256,byte_size,media_type FROM publication_build_artifacts WHERE build_id=$1`, build1)
	for _, state := range []string{"resolving", "validating", "building", "succeeded"} {
		exec(`UPDATE publication_builds SET state=$1 WHERE id='rsbuildrestricted'`, state)
	}
	exec(`UPDATE sites SET current_publication_id='rspubrestricted' WHERE id=$1`, site)
	exec(`UPDATE site_activation_heads SET build_id='rsbuildrestricted' WHERE site_id=$1`, site)

	restrictedDenials := func(rawBearer string, wantVary bool) {
		t.Helper()
		status, headers, body := searchAs(site, "guide", rawBearer, "")
		wantProblem(status, body, 401, "UNAUTHENTICATED")
		if headers.Get("WWW-Authenticate") != "Bearer" {
			t.Fatalf("401 must advertise Bearer, got %q", headers.Get("WWW-Authenticate"))
		}
		if headers.Get("Cache-Control") != "no-store" {
			t.Fatalf("401 must be no-store, got %q", headers.Get("Cache-Control"))
		}
		if wantVary && !strings.Contains(headers.Get("Vary"), "Authorization") {
			t.Fatalf("credentialed search must vary on Authorization, got %q", headers.Get("Vary"))
		}
	}

	// Anonymous restricted search: 401, no site/content detail, no counts.
	restrictedDenials("", false)
	// Expired and revoked credentials are invalid identities, not access grants.
	restrictedDenials(restrictedTokens["expired"], true)
	restrictedDenials(restrictedTokens["revoked"], true)
	// A malformed Authorization header fails closed instead of falling back to
	// the valid cookie (fails closed, no identity confusion).
	status, _, body = searchAs(site, "guide", "short", ownerSession)
	wantProblem(status, body, 401, "UNAUTHENTICATED")

	// Live credentials without an effective Project role are the generic 403.
	status, _, body = searchAs(site, "guide", restrictedTokens["outsider"], "")
	wantProblem(status, body, 403, "FORBIDDEN")
	// Cross-Project membership never grants this Site's Project.
	status, _, body = searchAs(site, "guide", restrictedTokens["cross"], "")
	wantProblem(status, body, 403, "FORBIDDEN")
	if body["title"] != "Action denied" {
		t.Fatalf("403 title differs from the shared forbidden problem: %v", body["title"])
	}
	// The rightful Project member reaches the engine layer (503 here because
	// this suite runs without a search engine), by bearer and by session.
	status, headers, body := searchAs(site, "guide", restrictedTokens["owner"], "")
	wantProblem(status, body, 503, "SEARCH_UNAVAILABLE")
	status, headers, body = searchAs(site, "guide", "", ownerSession)
	wantProblem(status, body, 503, "SEARCH_UNAVAILABLE")
	if !strings.Contains(headers.Get("Vary"), "Cookie") {
		t.Fatalf("session search must vary on Cookie, got %q", headers.Get("Vary"))
	}

	// Revocation is immediate: removing the Project role turns the very next
	// request into 403, with no stale authorized result.
	exec(`DELETE FROM project_memberships WHERE project_id='rsp' AND user_id='rsowner'`)
	status, _, body = searchAs(site, "guide", restrictedTokens["owner"], "")
	wantProblem(status, body, 403, "FORBIDDEN")
	exec(`INSERT INTO project_memberships VALUES('rsp','rsowner','viewer')`)
	// Session revocation is equal to credential loss: bearer still works,
	// session is 401 on the very next request.
	exec(`UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id='rssess'`)
	status, _, body = searchAs(site, "guide", "", ownerSession)
	wantProblem(status, body, 401, "UNAUTHENTICATED")
	status, _, body = searchAs(site, "guide", restrictedTokens["owner"], "")
	wantProblem(status, body, 503, "SEARCH_UNAVAILABLE")
}
