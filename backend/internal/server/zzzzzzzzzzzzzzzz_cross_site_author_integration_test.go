package server

// P3-T019: cross-site author entry and joint runtime acceptance. This suite runs
// against real PostgreSQL, RustFS, the real Worker build handler and two real
// Core HTTP instances: one with the authorized KDoc V2 write switch closed
// (default) and one with it open. It proves the author write path, the jointly
// filtered target read, the masked rejection of unreadable targets, the editorial
// approval path, the stopped-write rollback read, and that author-written V2
// content flows unchanged through candidate freezing, the real Worker build,
// Reader projection and managed follow/arrive navigation.
import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestCrossSiteAuthorIntegration(t *testing.T) {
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
	hash := func(value string) string {
		sum := sha256.Sum256([]byte(value))
		return hex.EncodeToString(sum[:])
	}
	exec(`INSERT INTO organizations(id,name) VALUES('xaorg','X Site Authors');
 INSERT INTO users(id,display_name) VALUES('xaadmin','Author Admin'),('xaedit','Author Editor'),('xaouts','Outside');
 INSERT INTO organization_memberships VALUES('xaorg','xaadmin','administrator'),('xaorg','xaedit','editor'),('xaorg','xaouts','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('xaproj','xaorg','X Site Project','en','xa0');
 INSERT INTO project_memberships VALUES('xaproj','xaadmin','administrator'),('xaproj','xaedit','editor');
 INSERT INTO spaces(id,project_id,name) VALUES
  ('xasrc','xaproj','Source'),('xatgt','xaproj','Target'),('xatgt2','xaproj','Target Two'),('xasecret','xaproj','Secret');
 -- A foreign Project site proves the same-Project requirement; no membership
 -- makes it invisible to both authors.
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('xaother','xaorg','X Other Project','en','xa1');
 INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version) VALUES('xatforeign','xaother','xaadmin','{}','xaf0')`)
	tokens := map[string]string{}
	for _, user := range []string{"xaadmin", "xaedit", "xaouts"} {
		token := "x-site-author-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hash(token), user)
	}

	var rendererHits atomic.Int64
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rendererHits.Add(1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<!doctype html><html><body><main data-path=%q>author target artifact</main></body></html>", r.URL.Path)
	}))
	defer renderer.Close()

	closedServer := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer closedServer.Close()
	openAPI := core.NewWithStorage(pool, store).WithCrossSiteDocumentLinks(true).WithNavigationHTTPClient(renderer.Client())
	openServer := httptest.NewServer(NewRouter(pool, openAPI))
	defer openServer.Close()
	servers := []*httptest.Server{closedServer, openServer}

	keyCounter := 0
	request := func(instance int, operation, user, method, path string, body any, headers map[string]string) (int, string, map[string]any) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		req, e := http.NewRequest(method, servers[instance].URL+"/api/v1"+path, strings.NewReader(string(raw)))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if method == "POST" || method == "PUT" || method == "PATCH" {
			keyCounter++
			req.Header.Set("Idempotency-Key", fmt.Sprintf("cross-site-author-%04d-%s", keyCounter, strings.Repeat("k", keyCounter%8)))
		}
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		response, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		payload, e := io.ReadAll(response.Body)
		if e != nil {
			t.Fatal(e)
		}
		var decoded map[string]any
		_ = json.Unmarshal(payload, &decoded)
		if response.StatusCode != 500 {
			h := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			for _, key := range []string{"ETag", "WWW-Authenticate"} {
				if value := response.Header.Get(key); value != "" {
					h[strings.ToLower(key)] = value
				}
			}
			capture, _ := json.Marshal(map[string]any{"suite": "cross-site-author", "operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return response.StatusCode, response.Header.Get("ETag"), decoded
	}
	want := func(status int, body map[string]any, code int, problem string) {
		t.Helper()
		if status != code {
			t.Fatalf("status %d want %d: %v", status, code, body)
		}
		if problem != "" && body["code"] != problem {
			t.Fatalf("problem %v want %s", body["code"], problem)
		}
	}
	kdocV1 := func(text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "heading", "id": "anchor-1", "attrs": map[string]any{"level": 2},
				"content": []any{map[string]any{"type": "text", "text": text}}},
		}}
	}
	// authorV2 is the exact body an author writes through the real API: one
	// block reference with an anchor, one formatted inline occurrence and one
	// same-site reference that freeze must degrade to text plus a warning.
	authorV2 := func(targetSite, targetDocument, selfSite, selfDocument string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 2, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": "xa-p1", "content": []any{
				map[string]any{"type": "text", "text": "Read the "},
				map[string]any{"type": "text", "text": "target guide", "marks": []any{map[string]any{
					"type": "crossSiteDocumentLink",
					"attrs": map[string]any{
						"occurrenceId": "xa-occ", "siteId": targetSite, "documentId": targetDocument,
					},
				}}},
			}},
			map[string]any{"type": "crossSiteDocumentRef", "id": "xa-ref", "attrs": map[string]any{
				"siteId": targetSite, "documentId": targetDocument, "blockId": "anchor-1", "label": "Author target card",
			}},
			map[string]any{"type": "crossSiteDocumentRef", "id": "xa-same", "attrs": map[string]any{
				"siteId": selfSite, "documentId": selfDocument, "label": "Same station",
			}},
		}}
	}
	createDocument := func(instance int, user, space, title string, body map[string]any) string {
		t.Helper()
		status, _, created := request(instance, "createDocument", user, "POST", "/spaces/"+space+"/documents", map[string]any{
			"locale": "en", "title": title, "audience": "Public", "body": body,
			"membership": map[string]any{"collectionIds": []string{}, "primaryCollectionId": nil},
		}, nil)
		want(status, created, 201, "")
		return created["documentId"].(string)
	}
	saveDraft := func(instance int, user, document string, body map[string]any, title string) (map[string]any, int) {
		t.Helper()
		_, _, draft := request(instance, "getWorkingCopy", user, "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
		_, draftTag, _ := request(instance, "getWorkingCopy", user, "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
		status, _, saved := request(instance, "saveWorkingCopy", user, "PUT", "/documents/"+document+"/draft?locale=en", map[string]any{
			"expectedApprovedRevision": draft["approvedRevision"], "title": title, "audience": "Public",
			"applicableProductVersionIds": []string{}, "body": body,
		}, map[string]string{"If-Match": draftTag})
		return saved, status
	}
	freezeRevision := func(instance int, user, document string) (int, int) {
		t.Helper()
		_, _, draft := request(instance, "getWorkingCopy", user, "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
		status, _, frozen := request(instance, "createRevision", user, "POST", "/documents/"+document+"/revisions?locale=en", map[string]any{
			"expectedWorkingCopyVersion": draft["workingCopyVersion"],
			"expectedApprovedRevision":   draft["approvedRevision"],
		}, nil)
		revision := 0
		if raw, ok := frozen["revision"].(float64); ok {
			revision = int(raw)
		}
		return status, revision
	}
	decideRevision := func(instance int, submitter, approver, document string, revision int) {
		t.Helper()
		_, tag, state := request(instance, "getEditorial", submitter, "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
		status, _, _ := request(instance, "applyEditorialAction", submitter, "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
			"action": "submit", "revision": revision, "expectedApprovedRevision": state["approvedRevision"],
		}, map[string]string{"If-Match": tag})
		want(status, map[string]any{}, 200, "")
		_, tag2, state2 := request(instance, "getEditorial", approver, "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
		status, _, _ = request(instance, "applyEditorialAction", approver, "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
			"action": "approve", "revision": revision, "expectedApprovedRevision": state2["approvedRevision"], "reason": "cross-site author acceptance",
		}, map[string]string{"If-Match": tag2})
		want(status, map[string]any{}, 200, "")
	}
	publishDoc := func(instance int, user, space, title string, body map[string]any) string {
		t.Helper()
		document := createDocument(instance, user, space, title, body)
		if _, status := saveDraft(instance, user, document, body, title); status != 200 {
			t.Fatalf("initial draft save = %d", status)
		}
		status, revision := freezeRevision(instance, user, document)
		if status != 201 {
			t.Fatalf("initial revision = %d", status)
		}
		decideRevision(instance, user, user, document, revision)
		return document
	}
	createSite := func(name, space string) (string, string) {
		t.Helper()
		status, _, created := request(0, "createSite", "xaadmin", "POST", "/projects/xaproj/sites", map[string]any{
			"name": name, "template": "help-center", "ownerUserId": "xaadmin",
		}, nil)
		want(status, created, 201, "")
		site := created["siteId"].(string)
		base := "/sites/" + site
		_, tag, read := request(0, "getSite", "xaadmin", "GET", base, nil, nil)
		draft := read["draft"].(map[string]any)
		draft["accessMode"] = "public"
		draft["enabledLocales"] = []string{"en"}
		draft["missingLocalePolicy"] = "hide"
		status, _, saved := request(0, "saveSiteDraft", "xaadmin", "PUT", base+"/draft", draft, map[string]string{"If-Match": tag})
		want(status, saved, 200, "")
		_, sourcesTag, _ := request(0, "getSiteSources", "xaadmin", "GET", base+"/sources", nil, nil)
		status, _, replaced := request(0, "replaceSiteSources", "xaadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
			{"kind": "space", "label": "Space", "spaceId": space, "collectionId": nil},
		}}, map[string]string{"If-Match": sourcesTag})
		want(status, replaced, 200, "")
		return site, base
	}
	entrypoint := func(site, host string) {
		t.Helper()
		id := "xaept_" + hash(site + host)[:24]
		exec(`INSERT INTO site_entrypoints(id,site_id,host,base_path,renderer_url,priority,verified,verified_at,metadata_version)
 VALUES($1,$2,$3,'',$4,0,true,now(),$5)`, id, site, host, renderer.URL, "tok_"+id)
	}
	runBuild := func(id string) {
		t.Helper()
		handler := worker.PublicationBuildHandler(pool, store)
		var event worker.Event
		if e := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts
 FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).
			Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); e != nil {
			t.Fatal(e)
		}
		if e := handler(ctx, event); e != nil {
			t.Fatal(e)
		}
	}
	publish := func(base string) (string, string) {
		t.Helper()
		status, _, snapshot := request(0, "createSitePublication", "xaadmin", "POST", base+"/publications", map[string]any{}, nil)
		want(status, snapshot, 201, "")
		publication := snapshot["publicationId"].(string)
		status, _, queued := request(0, "createPublicationBuild", "xaadmin", "POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
		want(status, queued, 201, "")
		build := queued["buildId"].(string)
		runBuild(build)
		state := scalar(`SELECT state FROM publication_builds WHERE id=$1`, build)
		if state != "succeeded" {
			t.Fatalf("build %s is %s (%s)", build, state, scalar(`SELECT coalesce(error,'') FROM publication_builds WHERE id=$1`, build))
		}
		status, _, comparison := request(0, "getSiteActivationComparison", "xaadmin", "GET", base+"/builds/"+build+"/activation", nil, nil)
		want(status, comparison, 200, "")
		status, _, activated := request(0, "activateSitePublication", "xaadmin", "POST", base+"/builds/"+build+"/activation", map[string]any{
			"confirmed": true, "comparisonToken": comparison["comparisonToken"],
		}, nil)
		want(status, activated, 201, "")
		return publication, build
	}
	navigation := func(host, path string) (*http.Response, string) {
		t.Helper()
		req, e := http.NewRequest("GET", closedServer.URL+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		req.Host = host
		client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		response, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		payload, _ := io.ReadAll(response.Body)
		return response, string(payload)
	}

	// ---- Target heads: two same-name Sites plus one unreadable Document -------
	targetDocA := publishDoc(0, "xaadmin", "xatgt", "Target guide", kdocV1("target guide body"))
	targetDocB := publishDoc(0, "xaadmin", "xatgt2", "Target guide", kdocV1("second target body"))
	// The Secret Document becomes custom with no grant: xaadmin keeps
	// administrator access while xaedit loses effective read with no response
	// difference.
	secretDoc := createDocument(0, "xaadmin", "xasecret", "Secret roadmap", kdocV1("secret body"))
	_, permissionTag, _ := request(0, "getPermissions", "xaadmin", "GET", "/projects/xaproj/permissions?spaceId=xasecret&documentId="+secretDoc, nil, nil)
	status, _, _ := request(0, "updatePermissions", "xaadmin", "PUT", "/projects/xaproj/permissions?spaceId=xasecret&documentId="+secretDoc,
		map[string]any{"userId": "xaedit", "role": nil, "mode": "custom"}, map[string]string{"If-Match": permissionTag})
	want(status, map[string]any{}, 200, "")
	siteA, siteABase := createSite("XA 帮助中心", "xatgt")
	siteB, siteBBase := createSite("XA 帮助中心", "xatgt2")
	siteS, siteSBase := createSite("XA 来源站", "xasrc")
	entrypoint(siteA, "target.a.test")
	entrypoint(siteB, "target.b.test")
	entrypoint(siteS, "source.author.test")
	publish(siteABase)
	publish(siteBBase)

	// ---- Jointly filtered target read ---------------------------------------
	targets := func(user, query string) (int, map[string]any) {
		t.Helper()
		status, _, page := request(0, "listCrossSiteDocumentTargets", user, "GET", "/projects/xaproj/cross-site-document-targets?"+query, nil, nil)
		return status, page
	}
	status, page := targets("xaedit", "locale=en&limit=100")
	want(status, page, 200, "")
	pairs := map[string]map[string]any{}
	sameNamePairs := 0
	for _, raw := range page["items"].([]any) {
		item := raw.(map[string]any)
		pairs[item["siteId"].(string)+"|"+item["documentId"].(string)] = item
		if item["siteId"] == "xatforeign" || item["documentId"] == secretDoc {
			t.Fatalf("unreadable target listed: %v", item)
		}
		if item["siteName"] == "XA 帮助中心" {
			sameNamePairs++
		}
	}
	for _, expected := range []string{siteA + "|" + targetDocA, siteB + "|" + targetDocB, siteA + "|" + targetDocB, siteS + "|" + targetDocA} {
		if pairs[expected] == nil {
			t.Fatalf("expected pair %s missing from %v", expected, page)
		}
	}
	if sameNamePairs == 0 {
		t.Fatalf("same-name Sites not distinguished: %v", page)
	}
	if pairs[siteA+"|"+targetDocA]["published"] != true {
		t.Fatalf("published hint wrong: %v", pairs[siteA+"|"+targetDocA])
	}
	pageJSON, _ := json.Marshal(page)
	for _, forbidden := range []string{secretDoc, "Secret roadmap", "xatforeign"} {
		if strings.Contains(string(pageJSON), forbidden) {
			t.Fatalf("target page leaks %q", forbidden)
		}
	}
	for key := range page {
		if key != "items" && key != "nextCursor" {
			t.Fatalf("target page exposes extra key %q", key)
		}
	}
	// Administrator sees the same readable Secret Document; the list never
	// invents a placeholder or a hidden count for the masked actor.
	_, adminPage := targets("xaadmin", "locale=en&limit=100")
	adminSeen := false
	for _, raw := range adminPage["items"].([]any) {
		item := raw.(map[string]any)
		if item["documentId"] == secretDoc {
			adminSeen = true
		}
		if item["siteId"] == "xatforeign" {
			t.Fatalf("foreign-project site listed: %v", item)
		}
	}
	if !adminSeen {
		t.Fatal("administrator cannot see the readable Secret Document")
	}
	// Keyword narrows to visible titles without ever consulting hidden ones.
	_, filtered := targets("xaedit", "locale=en&query=Target+guide&limit=100")
	if len(filtered["items"].([]any)) == 0 {
		t.Fatalf("keyword filter dropped every visible pair: %v", filtered)
	}
	for _, raw := range filtered["items"].([]any) {
		item := raw.(map[string]any)
		if !strings.Contains(item["documentTitle"].(string), "Target guide") && !strings.Contains(item["siteName"].(string), "Target guide") {
			t.Fatalf("keyword filter leaked %v", item)
		}
		if item["documentId"] == secretDoc {
			t.Fatalf("keyword filter leaked the unreadable target")
		}
	}
	// Consuming-site exclusion removes that Site before pairing or counting.
	_, excluded := targets("xaedit", "locale=en&limit=100&consumingSiteId="+siteA)
	for _, raw := range excluded["items"].([]any) {
		if raw.(map[string]any)["siteId"] == siteA {
			t.Fatalf("consuming site still listed: %v", raw)
		}
	}
	// Cursor binding: pagination, principal, scope and limit are all enforced.
	_, first := targets("xaedit", "locale=en&limit=1")
	cursor := first["nextCursor"]
	if cursor == nil {
		t.Fatal("single-item page has no cursor")
	}
	status, second := targets("xaedit", "locale=en&limit=1&cursor="+cursor.(string))
	want(status, second, 200, "")
	if len(first["items"].([]any)) != 1 || len(second["items"].([]any)) != 1 {
		t.Fatalf("page sizes %v/%v", first["items"], second["items"])
	}
	if first["items"].([]any)[0].(map[string]any)["documentId"] == second["items"].([]any)[0].(map[string]any)["documentId"] &&
		first["items"].([]any)[0].(map[string]any)["siteId"] == second["items"].([]any)[0].(map[string]any)["siteId"] {
		t.Fatal("cursor returned the same pair")
	}
	status, _ = targets("xaadmin", "locale=en&limit=1&cursor="+cursor.(string))
	if status != 400 {
		t.Fatalf("foreign principal cursor = %d", status)
	}
	status, _ = targets("xaedit", "locale=en&limit=1&query=zzz&cursor="+cursor.(string))
	if status != 400 {
		t.Fatalf("changed scope cursor = %d", status)
	}
	status, _ = targets("xaedit", "locale=en&limit=2&cursor="+cursor.(string))
	if status != 400 {
		t.Fatalf("changed limit cursor = %d", status)
	}
	// A principal without Project membership receives the masked 404.
	status, masked := targets("xaouts", "locale=en")
	want(status, masked, 404, "NOT_FOUND")

	// ---- Author write switch, target authorization and editorial path -------
	sourceDoc := createDocument(0, "xaadmin", "xasrc", "Author source guide", kdocV1("source placeholder"))
	sourceBody := authorV2(siteA, targetDocA, siteS, sourceDoc)
	// The closed instance keeps every V2 ingress rejected, including stored
	// content copied by editorial transitions.
	if _, status := saveDraft(0, "xaedit", sourceDoc, sourceBody, "Author source guide"); status != 422 {
		t.Fatalf("closed draft save = %d", status)
	}
	status, _, created := request(0, "createDocument", "xaedit", "POST", "/spaces/xasrc/documents", map[string]any{
		"locale": "en", "title": "Rejected V2", "audience": "Public", "body": sourceBody,
		"membership": map[string]any{"collectionIds": []string{}, "primaryCollectionId": nil},
	}, nil)
	want(status, created, 422, "VALIDATION_FAILED")
	// Unreadable, foreign-Project, missing Site and missing Document targets are
	// one masked validation verdict under the open instance.
	denied := []map[string]any{
		authorV2(siteA, secretDoc, siteS, sourceDoc),
		authorV2("xatforeign", targetDocA, siteS, sourceDoc),
		authorV2("missing-site", targetDocA, siteS, sourceDoc),
		authorV2(siteA, "missing-document", siteS, sourceDoc),
	}
	for _, body := range denied {
		if _, status := saveDraft(1, "xaedit", sourceDoc, body, "Author source guide"); status != 422 {
			t.Fatalf("unauthorized target admitted: %v", body)
		}
	}
	// The administrator can read the Secret Document, so the same body is
	// admitted for that actor, then discarded without saving.
	if _, status := saveDraft(1, "xaadmin", sourceDoc, authorV2(siteA, secretDoc, siteS, sourceDoc), "Author source guide"); status != 200 {
		t.Fatalf("administrator target rejected = %d", status)
	}
	// A same-Site target is accepted at write time; freeze degrades it to text.
	saved, status := saveDraft(1, "xaedit", sourceDoc, sourceBody, "Author source guide")
	want(status, saved, 200, "")
	_, _, readBack := request(1, "getWorkingCopy", "xaedit", "GET", "/documents/"+sourceDoc+"/draft?locale=en", nil, nil)
	bodyJSON, _ := json.Marshal(readBack["body"])
	for _, expected := range []string{`"version":2`, `"siteId":"` + siteA + `"`, `"blockId":"anchor-1"`, `"occurrenceId":"xa-occ"`, `"label":"Author target card"`} {
		if !strings.Contains(string(bodyJSON), expected) {
			t.Fatalf("read-back body missing %s: %s", expected, bodyJSON)
		}
	}
	status, revision := freezeRevision(1, "xaedit", sourceDoc)
	if status != 201 {
		t.Fatalf("open revision = %d", status)
	}
	// The editor submits the author-written revision; the Project administrator
	// approves it. The approval path copies the stored V2 body and revalidates it.
	decideRevision(1, "xaedit", "xaadmin", sourceDoc, revision)

	// ---- Stopped-write rollback: written V2 stays readable ------------------
	_, _, rolledBack := request(0, "getWorkingCopy", "xaedit", "GET", "/documents/"+sourceDoc+"/draft?locale=en", nil, nil)
	rolledJSON, _ := json.Marshal(rolledBack["body"])
	if !strings.Contains(string(rolledJSON), `"version":2`) {
		t.Fatalf("stopped-write read lost V2 body: %s", rolledJSON)
	}
	if _, status := saveDraft(0, "xaedit", sourceDoc, sourceBody, "Author source guide"); status != 422 {
		t.Fatalf("stopped-write V2 save = %d", status)
	}
	if status, _ := freezeRevision(0, "xaedit", sourceDoc); status != 422 {
		t.Fatalf("stopped-write revision = %d", status)
	}
	// The frozen V2 revision bytes are unchanged by any later draft write.
	_, _, historyBefore := request(0, "listRevisions", "xaedit", "GET", "/documents/"+sourceDoc+"/revisions?locale=en&revision=1", nil, nil)
	beforeJSON, _ := json.Marshal(historyBefore)
	if !strings.Contains(string(beforeJSON), `"version":2`) {
		t.Fatalf("frozen revision is not the written V2 body: %s", beforeJSON)
	}
	// Removing every cross-site reference yields the explicit V1 projection,
	// which the stopped-write deployment can still save.
	projection := map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
		map[string]any{"type": "paragraph", "id": "xa-p1", "content": []any{
			map[string]any{"type": "text", "text": "Read the "},
			map[string]any{"type": "text", "text": "target guide"},
		}},
		map[string]any{"type": "paragraph", "id": "xa-ref", "content": []any{map[string]any{"type": "text", "text": "Author target card"}}},
		map[string]any{"type": "paragraph", "id": "xa-same", "content": []any{map[string]any{"type": "text", "text": "Same station"}}},
	}}
	if _, status := saveDraft(0, "xaedit", sourceDoc, projection, "Author source guide"); status != 200 {
		t.Fatalf("removal projection save = %d", status)
	}
	_, _, historyAfter := request(0, "listRevisions", "xaedit", "GET", "/documents/"+sourceDoc+"/revisions?locale=en&revision=1", nil, nil)
	afterJSON, _ := json.Marshal(historyAfter)
	if string(beforeJSON) != string(afterJSON) {
		t.Fatalf("historical revision changed:\nbefore=%s\nafter=%s", beforeJSON, afterJSON)
	}
	// Restore the V2 approval for the freeze phase through the open instance.
	saved, status = saveDraft(1, "xaedit", sourceDoc, sourceBody, "Author source guide")
	want(status, saved, 200, "")
	status, revision = freezeRevision(1, "xaedit", sourceDoc)
	if status != 201 {
		t.Fatalf("restore revision = %d", status)
	}
	decideRevision(1, "xaedit", "xaadmin", sourceDoc, revision)

	// ---- Freeze, real Worker build, projection and navigation ---------------
	sourcePublication, sourceBuild := publish(siteSBase)
	warnings := scalar(`SELECT warnings::text FROM publication_builds WHERE id=$1`, sourceBuild)
	if !strings.Contains(warnings, "cross_site_text_only") {
		t.Fatalf("build warnings %s missing cross_site_text_only", warnings)
	}
	var readerBytes []byte
	var textOnly int
	if e := pool.QueryRow(ctx, `SELECT reader,text_only_count FROM publication_cross_site_candidates WHERE publication_id=$1`, sourcePublication).Scan(&readerBytes, &textOnly); e != nil {
		t.Fatal(e)
	}
	if textOnly != 1 {
		t.Fatalf("text-only decisions = %d, want 1 (same-site)", textOnly)
	}
	for _, forbidden := range []string{siteA, siteB, targetDocA, targetDocB} {
		if strings.Contains(string(readerBytes), forbidden) {
			t.Fatalf("Reader bytes leak %q", forbidden)
		}
	}
	if !strings.Contains(string(readerBytes), "Author target card") {
		t.Fatal("author label missing from frozen Reader bytes")
	}
	publicationManifest := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, sourcePublication)
	for _, forbidden := range []string{"crossSiteDocumentRef", "crossSiteDocumentLink", siteA, siteB, targetDocA, targetDocB} {
		if strings.Contains(publicationManifest, forbidden) {
			t.Fatalf("stored Reader manifest leaks %q", forbidden)
		}
	}
	if !strings.Contains(publicationManifest, "Author target card") {
		t.Fatal("author label missing from projection")
	}
	status, _, envelope := request(0, "getPublicSitePublication", "xaouts", "GET", "/public/sites/"+siteS+"/publication", nil, nil)
	want(status, envelope, 200, "")
	links := envelope["links"].([]any)
	if len(links) != 2 {
		t.Fatalf("reader links = %v", links)
	}
	handle := links[0].(map[string]any)["handle"].(string)
	handlePattern := regexp.MustCompile(`^[a-f0-9]{64}$`)
	if !handlePattern.MatchString(handle) {
		t.Fatalf("handle shape %q", handle)
	}
	envelopeJSON, _ := json.Marshal(envelope)
	for _, forbidden := range []string{siteA, siteB, targetDocA, targetDocB, "target guide body"} {
		if strings.Contains(string(envelopeJSON), forbidden) {
			t.Fatalf("public envelope leaks %q", forbidden)
		}
	}
	// The author-written handle navigates through the managed entrance to the
	// exact current target, and a replayed handoff is a same-shaped 404.
	follow, followBody := navigation("source.author.test", "/_docfabric/follow/"+handle)
	if follow.StatusCode != 303 {
		t.Fatalf("follow status %d: %s", follow.StatusCode, followBody)
	}
	if follow.Header.Get("Cache-Control") != "no-store" || follow.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("follow cache headers %v", follow.Header)
	}
	location := follow.Header.Get("Location")
	locationPattern := regexp.MustCompile(`^https://target\.a\.test/_docfabric/arrive/([a-f0-9]{64})$`)
	match := locationPattern.FindStringSubmatch(location)
	if match == nil {
		t.Fatalf("follow Location %q", location)
	}
	arrival, arrivalBody := navigation("target.a.test", "/_docfabric/arrive/"+match[1])
	if arrival.StatusCode != 200 || !strings.Contains(arrivalBody, "author target artifact") {
		t.Fatalf("arrival %d: %s", arrival.StatusCode, arrivalBody)
	}
	replay, _ := navigation("target.a.test", "/_docfabric/arrive/"+match[1])
	if replay.StatusCode != 404 {
		t.Fatalf("replayed handoff = %d", replay.StatusCode)
	}
	if rendererHits.Load() == 0 {
		t.Fatal("target renderer was never reached")
	}
	t.Logf("P3-T019 author joint acceptance complete: target pairs authorized, V2 writes gated, freeze and managed navigation verified")
}
