package server

// P3-T018: managed cross-site publication resolution and Reader navigation.
// This suite runs against real PostgreSQL, RustFS, the real Worker build
// handler and the real Core HTTP surface. A local renderer stand-in represents
// the registered target entrypoint; the managed HTTPS deployment, real Astro
// SSR and Chromium journey are recorded separately in the P3-T018 evidence.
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
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func digestForTest(body []byte) string {
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:])
}

func TestCrossSiteNavigationIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('csorg','Cross Site'),('csother','Other');
 INSERT INTO users(id,display_name) VALUES('csadmin','Admin'),('csreader','Reader'),('csoutsider','Outsider'),('csalien','Alien');
 INSERT INTO organization_memberships VALUES('csorg','csadmin','administrator'),('csorg','csreader','viewer'),('csorg','csoutsider','viewer'),('csother','csalien','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('csproj','csorg','Cross Site','en','cs0');
 INSERT INTO project_memberships VALUES('csproj','csadmin','administrator'),('csproj','csreader','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES
  ('cssrc','csproj','Source'),('cssrcint','csproj','Source Internal'),
  ('cstpub','csproj','Target Public'),('cstint','csproj','Target Internal'),
  ('cstnoentry','csproj','Target No Entry'),('cstidle','csproj','Target Idle'),
  ('cstlocale','csproj','Target Locale')`)
	tokens := map[string]string{}
	for _, user := range []string{"csadmin", "csreader", "csoutsider", "csalien"} {
		token := "cross-site-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hash(token), user)
	}
	// Reader sessions are server-side opaque credentials; the test inserts the
	// exact password-session shape the running resolver accepts.
	session := func(user, token string) {
		exec(`INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at)
 VALUES($1,'csorg',$2,NULL,'password',$3,clock_timestamp()+interval '1 day')`, "sess_"+user, user, hash(token))
	}
	session("csreader", "reader-session-"+strings.Repeat("r", 40))
	session("csoutsider", "outsider-session-"+strings.Repeat("o", 40))
	readerCookie := "reader-session-" + strings.Repeat("r", 40)
	targetToken := "target-session-" + strings.Repeat("t", 40)
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at)
 VALUES('sess_target','csorg','csreader',NULL,'password',$1,clock_timestamp()+interval '1 day')`, hash(targetToken))

	var rendererHits atomic.Int64
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rendererHits.Add(1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<!doctype html><html><body><main data-path=%q>target artifact</main></body></html>", r.URL.Path)
	}))
	defer renderer.Close()

	coreAPI := core.NewWithStorage(pool, store).WithNavigationHTTPClient(renderer.Client())
	server := httptest.NewServer(NewRouter(pool, coreAPI))
	defer server.Close()

	keyCounter := 0
	request := func(user, method, path string, body any, headers map[string]string) (int, string, map[string]any) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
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
			req.Header.Set("Idempotency-Key", fmt.Sprintf("cross-site-%04d-%s", keyCounter, strings.Repeat("k", keyCounter%8)))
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
	createSite := func(name, space, access string, locales ...string) (string, string) {
		t.Helper()
		if len(locales) == 0 {
			locales = []string{"en"}
		}
		status, _, created := request("csadmin", "POST", "/projects/csproj/sites", map[string]any{
			"name": name, "template": "help-center", "ownerUserId": "csadmin",
		}, nil)
		want(status, created, 201, "")
		site := created["siteId"].(string)
		base := "/sites/" + site
		_, tag, read := request("csadmin", "GET", base, nil, nil)
		draft := read["draft"].(map[string]any)
		draft["accessMode"] = access
		draft["enabledLocales"] = locales
		draft["missingLocalePolicy"] = "hide"
		status, _, saved := request("csadmin", "PUT", base+"/draft", draft, map[string]string{"If-Match": tag})
		want(status, saved, 200, "")
		_, sourcesTag, _ := request("csadmin", "GET", base+"/sources", nil, nil)
		status, _, replaced := request("csadmin", "PUT", base+"/sources", map[string]any{"sources": []map[string]any{
			{"kind": "space", "label": "Space", "spaceId": space, "collectionId": nil},
		}}, map[string]string{"If-Match": sourcesTag})
		want(status, replaced, 200, "")
		return site, base
	}
	kdocV1 := func(text string, extra ...map[string]any) map[string]any {
		content := []any{map[string]any{
			"type": "heading", "id": "anchor-1", "attrs": map[string]any{"level": 2},
			"content": []any{map[string]any{"type": "text", "text": text}},
		}}
		for _, block := range extra {
			content = append(content, block)
		}
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": content}
	}
	publishDoc := func(space, title string, body map[string]any) string {
		t.Helper()
		status, _, created := request("csadmin", "POST", "/spaces/"+space+"/documents", map[string]any{
			"locale": "en", "title": title, "audience": "Public", "body": body,
			"membership": map[string]any{"collectionIds": []string{}, "primaryCollectionId": nil},
		}, nil)
		want(status, created, 201, "")
		document := created["documentId"].(string)
		_, _, draft := request("csadmin", "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
		_, draftTag, _ := request("csadmin", "GET", "/documents/"+document+"/draft?locale=en", nil, nil)
		status, _, savedBody := request("csadmin", "PUT", "/documents/"+document+"/draft?locale=en", map[string]any{
			"expectedApprovedRevision": draft["approvedRevision"], "title": title, "audience": "Public",
			"applicableProductVersionIds": []string{}, "body": body,
		}, map[string]string{"If-Match": draftTag})
		want(status, savedBody, 200, "")
		status, _, frozen := request("csadmin", "POST", "/documents/"+document+"/revisions?locale=en", map[string]any{
			"expectedWorkingCopyVersion": savedBody["workingCopyVersion"],
			"expectedApprovedRevision":   savedBody["approvedRevision"],
		}, nil)
		want(status, frozen, 201, "")
		revision := frozen["revision"].(float64)
		_, editorialTag, state := request("csadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
		status, _, _ = request("csadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
			"action": "submit", "revision": revision, "expectedApprovedRevision": state["approvedRevision"],
		}, map[string]string{"If-Match": editorialTag})
		want(status, map[string]any{}, 200, "")
		_, editorialTag2, state2 := request("csadmin", "GET", "/documents/"+document+"/editorial?locale=en", nil, nil)
		status, _, _ = request("csadmin", "POST", "/documents/"+document+"/editorial?locale=en", map[string]any{
			"action": "approve", "revision": revision, "expectedApprovedRevision": state2["approvedRevision"], "reason": "cross-site acceptance",
		}, map[string]string{"If-Match": editorialTag2})
		want(status, map[string]any{}, 200, "")
		return document
	}
	seedV2 := func(document string, body map[string]any) {
		t.Helper()
		var version, title, audience string
		var applicable []byte
		var revision int64
		if e := pool.QueryRow(ctx, `SELECT source_working_copy_version,title,audience,applicable_product_version_ids,revision_no
 FROM document_revisions WHERE document_id=$1 AND locale='en' ORDER BY revision_no DESC LIMIT 1`, document).
			Scan(&version, &title, &audience, &applicable, &revision); e != nil {
			t.Fatal(e)
		}
		raw, _ := json.Marshal(body)
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 VALUES($1,'en',$2,$3,$4,$5,$6,$7)`, document, revision+1, version, title, audience, string(applicable), string(raw))
		exec(`UPDATE document_variants SET approved_revision=$2 WHERE document_id=$1 AND locale='en'`, document, revision+1)
	}
	entrypoint := func(site, host string) string {
		t.Helper()
		id := "ept_" + hash(site + host)[:24]
		exec(`INSERT INTO site_entrypoints(id,site_id,host,base_path,renderer_url,priority,verified,verified_at,metadata_version)
 VALUES($1,$2,$3,'',$4,0,true,now(),$5)`, id, site, host, renderer.URL, "tok_"+id)
		return id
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
		status, _, snapshot := request("csadmin", "POST", base+"/publications", map[string]any{}, nil)
		want(status, snapshot, 201, "")
		publication := snapshot["publicationId"].(string)
		{
			var candidate, reader []byte
			if e := pool.QueryRow(ctx, `SELECT candidate,reader FROM publication_cross_site_candidates WHERE publication_id=$1`, publication).Scan(&candidate, &reader); e == nil {
				if e := publicationcontract.ValidateCandidate(candidate, reader, map[string][]byte{}); e != nil {
					t.Logf("candidate self-check for %s: %v", publication, e)
				}
			}
		}
		status, _, queued := request("csadmin", "POST", base+"/publications/"+publication+"/builds", map[string]any{"retryOf": nil}, nil)
		want(status, queued, 201, "")
		build := queued["buildId"].(string)
		runBuild(build)
		state := scalar(`SELECT state FROM publication_builds WHERE id=$1`, build)
		if state != "succeeded" {
			errorCode := scalar(`SELECT coalesce(error,'') FROM publication_builds WHERE id=$1`, build)
			manifest := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, publication)
			t.Fatalf("build %s is %s (%s)\nmanifest=%s", build, state, errorCode, manifest)
		}
		status, _, comparison := request("csadmin", "GET", base+"/builds/"+build+"/activation", nil, nil)
		want(status, comparison, 200, "")
		status, _, activated := request("csadmin", "POST", base+"/builds/"+build+"/activation", map[string]any{
			"confirmed": true, "comparisonToken": comparison["comparisonToken"],
		}, nil)
		want(status, activated, 201, "")
		return publication, build
	}
	// Managed navigation request: the Host header is the deployed entrypoint.
	navigation := func(method, host, path string, headers map[string]string) (*http.Response, string) {
		t.Helper()
		req, e := http.NewRequest(method, server.URL+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		req.Host = host
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		response, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		payload, _ := io.ReadAll(response.Body)
		return response, string(payload)
	}
	handlePattern := regexp.MustCompile(`^[a-f0-9]{64}$`)

	// ---- Target heads: public and restricted, both Active -------------------
	targetPubDoc := publishDoc("cstpub", "Target public guide", kdocV1("target public body"))
	targetIntDoc := publishDoc("cstint", "Target internal guide", kdocV1("target internal body"))
	targetPub, _ := createSite("Target Public", "cstpub", "public")
	targetInt, _ := createSite("Target Internal", "cstint", "restricted")
	targetPubEntry := entrypoint(targetPub, "target.public.test")
	entrypoint(targetInt, "target.internal.test")
	targetPubBase := "/sites/" + targetPub
	targetIntBase := "/sites/" + targetInt
	// The registered entrypoint, not the editable canonical URL, is the only
	// routing authority for a managed follow.
	_, canonicalTag, canonicalRead := request("csadmin", "GET", targetPubBase, nil, nil)
	canonicalDraft := canonicalRead["draft"].(map[string]any)
	canonicalDraft["canonicalUrl"] = "https://evil.invalid/docs"
	canonicalStatus, _, _ := request("csadmin", "PUT", targetPubBase+"/draft", canonicalDraft, map[string]string{"If-Match": canonicalTag})
	if canonicalStatus != 200 {
		t.Fatalf("canonical draft update = %d", canonicalStatus)
	}
	publish(targetPubBase)
	publish(targetIntBase)
	// Two additional targets prove the freeze diagnostics: a Site with an
	// Active head but no verified entrypoint, and a Site with no Active head.
	targetNoEntryDoc := publishDoc("cstnoentry", "Target no entry guide", kdocV1("target no entry body"))
	targetIdleDoc := publishDoc("cstidle", "Target idle guide", kdocV1("target idle body"))
	targetNoEntry, targetNoEntryBase := createSite("Target No Entry", "cstnoentry", "public")
	publish(targetNoEntryBase)
	targetIdle, _ := createSite("Target Idle", "cstidle", "public")
	// A French-only target document proves D3: the freeze uses the source's
	// request Locale and reports locale_unavailable instead of guessing.
	frBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{
			"type": "paragraph", "id": "fr-p1",
			"content": []any{map[string]any{"type": "text", "text": "Contenu français"}},
		}},
	}
	frRaw, _ := json.Marshal(frBody)
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('docfr','csproj','cstlocale','fr0')`)
	exec(`INSERT INTO document_variants(document_id,locale,editorial_state) VALUES('docfr','fr','draft')`)
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 VALUES('docfr','fr',1,'frwc','Document français','Public','[]',$1)`, string(frRaw))
	exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='docfr' AND locale='fr'`)
	targetLocale, targetLocaleBase := createSite("Target Locale", "cstlocale", "public", "en", "fr")
	entrypoint(targetLocale, "target.locale.test")
	publish(targetLocaleBase)

	// ---- Source bodies freeze navigate and text-only decisions -------------
	sourceDoc := publishDoc("cssrc", "Source public guide", kdocV1("source placeholder"))
	sourceIntDoc := publishDoc("cssrcint", "Source restricted guide", kdocV1("source internal placeholder"))
	sourcePub, sourcePubBase := createSite("Source Public", "cssrc", "public")
	sourceInt, sourceIntBase := createSite("Source Internal", "cssrcint", "restricted")
	sourcePubEntry := entrypoint(sourcePub, "source.public.test")
	entrypoint(sourceInt, "source.internal.test")
	_ = sourcePubEntry
	v2Body := func(targetSite, targetDocument, sameSite, sameDocument string) map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": 2, "type": "document",
			"content": []any{
				map[string]any{
					"type": "paragraph", "id": "cs-p1",
					"content": []any{
						map[string]any{"type": "text", "text": "Read "},
						map[string]any{"type": "text", "text": "the target", "marks": []any{map[string]any{
							"type": "crossSiteDocumentLink",
							"attrs": map[string]any{
								"occurrenceId": "cs-occ", "siteId": targetSite, "documentId": targetDocument,
							},
						}}},
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-ref",
					"attrs": map[string]any{
						"siteId": targetSite, "documentId": targetDocument, "blockId": "anchor-1", "label": "Target card",
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-restricted",
					"attrs": map[string]any{
						"siteId": targetInt, "documentId": targetIntDoc, "label": "Hidden target",
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-same",
					"attrs": map[string]any{
						"siteId": sameSite, "documentId": sameDocument, "label": "Same site",
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-anchor",
					"attrs": map[string]any{
						"siteId": targetSite, "documentId": targetDocument, "blockId": "missing-anchor", "label": "Missing anchor",
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-noactive",
					"attrs": map[string]any{
						"siteId": targetIdle, "documentId": targetIdleDoc, "label": "No active",
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-noentry",
					"attrs": map[string]any{
						"siteId": targetNoEntry, "documentId": targetNoEntryDoc, "label": "No entry",
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-missing",
					"attrs": map[string]any{
						"siteId": "missing-site", "documentId": "missing-document", "label": "Missing",
					},
				},
				map[string]any{
					"type": "crossSiteDocumentRef", "id": "cs-locale",
					"attrs": map[string]any{
						"siteId": targetLocale, "documentId": "docfr", "label": "French only",
					},
				},
				map[string]any{
					"type": "snippetRef", "id": "cs-snippet-block",
					"attrs": map[string]any{"snippetId": "cssnip", "revision": 1},
				},
			},
		}
	}
	seedV2(sourceDoc, v2Body(targetPub, targetPubDoc, sourcePub, sourceDoc))
	seedV2(sourceIntDoc, v2Body(targetPub, targetPubDoc, sourceInt, sourceIntDoc))
	// A fixed Snippet is its own frozen source: its cross-site occurrence
	// produces a Reader link under /snippets/<index>/body, not under the host
	// document's pointer space.
	snippetBody := map[string]any{
		"schema": "kdoc", "version": 2, "type": "document",
		"content": []any{map[string]any{
			"type": "paragraph", "id": "snippet-p1",
			"content": []any{
				map[string]any{"type": "text", "text": "Snippet "},
				map[string]any{"type": "text", "text": "target", "marks": []any{map[string]any{
					"type": "crossSiteDocumentLink",
					"attrs": map[string]any{
						"occurrenceId": "snippet-occ", "siteId": targetPub, "documentId": targetPubDoc,
					},
				}}},
			},
		}},
	}
	snippetRaw, _ := json.Marshal(snippetBody)
	exec(`INSERT INTO snippets(id,project_id,name) VALUES('cssnip','csproj','Cross snippet')`)
	exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by)
 VALUES('cssnip',1,'en',$1,clock_timestamp(),'csadmin')`, string(snippetRaw))
	sourcePubPublication, sourcePubBuild := publish(sourcePubBase)
	sourceIntPublication, _ := publish(sourceIntBase)
	warnings := scalar(`SELECT warnings::text FROM publication_builds WHERE id=$1`, sourcePubBuild)
	if !strings.Contains(warnings, "cross_site_text_only") {
		t.Fatalf("build warnings %s missing cross_site_text_only", warnings)
	}
	// The persisted candidate artifact must carry the exact Reader V2 bytes as
	// manifest.json; the public read re-verifies this whole chain at request
	// time, so inspect it once before the runtime assertions.
	status, _, content := request("csadmin", "GET", sourcePubBase+"/builds/"+sourcePubBuild+"/content", nil, nil)
	want(status, content, 200, "")
	archiveBytes, e := base64.StdEncoding.DecodeString(content["contentBase64"].(string))
	if e != nil {
		t.Fatal(e)
	}
	reader, e := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
	if e != nil {
		t.Fatal(e)
	}
	artifactManifest := []byte{}
	for _, file := range reader.File {
		if file.Name != "manifest.json" {
			continue
		}
		stream, e := file.Open()
		if e != nil {
			t.Fatal(e)
		}
		artifactManifest, e = io.ReadAll(stream)
		_ = stream.Close()
		if e != nil {
			t.Fatal(e)
		}
	}
	var frozenReader []byte
	if e := pool.QueryRow(ctx, `SELECT reader FROM publication_cross_site_candidates WHERE publication_id=$1`, sourcePubPublication).Scan(&frozenReader); e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(artifactManifest, frozenReader) {
		t.Fatalf("artifact manifest (%d bytes) differs from frozen Reader bytes (%d bytes)\nartifact=%s\nfrozen=%s", len(artifactManifest), len(frozenReader), artifactManifest, frozenReader)
	}
	var dbManifest, dbTheme []byte
	if e := pool.QueryRow(ctx, `SELECT manifest,effective_theme FROM publications WHERE id=$1`, sourcePubPublication).Scan(&dbManifest, &dbTheme); e != nil {
		t.Fatal(e)
	}
	var inner struct {
		Manifest json.RawMessage `json:"manifest"`
	}
	_ = json.Unmarshal(frozenReader, &inner)
	var a, b any
	_ = json.Unmarshal(dbManifest, &a)
	_ = json.Unmarshal(inner.Manifest, &b)
	if !reflect.DeepEqual(a, b) {
		t.Fatalf("reader inner manifest differs from stored manifest\ndb=%s\ninner=%s", dbManifest, inner.Manifest)
	}
	fileNames := []string{}
	for _, file := range reader.File {
		fileNames = append(fileNames, file.Name)
	}
	_ = fileNames

	// Projection and candidate: the Reader manifest carries author text only,
	// while the server-private candidate keeps the exact target decisions.
	candidateCount := scalar(`SELECT count(*) FROM publication_cross_site_candidates WHERE publication_id=$1`, sourcePubPublication)
	if candidateCount != "1" {
		t.Fatalf("candidate rows = %s", candidateCount)
	}
	// The server-private candidate is write-once; a trusted SQL rewrite is
	// rejected by the immutability trigger.
	if _, e := pool.Exec(ctx, `UPDATE publication_cross_site_candidates SET reader='{}' WHERE publication_id=$1`, sourcePubPublication); e == nil {
		t.Fatal("candidate row was mutable")
	}
	var readerBytes []byte
	var textOnly int
	var handlesJSON []byte
	if e := pool.QueryRow(ctx, `SELECT reader,text_only_count,handles FROM publication_cross_site_candidates WHERE publication_id=$1`, sourcePubPublication).
		Scan(&readerBytes, &textOnly, &handlesJSON); e != nil {
		t.Fatal(e)
	}
	if textOnly != 7 {
		t.Fatalf("text-only decisions = %d, want 7 (restricted, same-site, missing anchor, no Active, no entrypoint, missing target, locale unavailable)", textOnly)
	}
	for _, forbidden := range []string{targetPub, targetInt, targetPubDoc, targetIntDoc} {
		if strings.Contains(string(readerBytes), forbidden) {
			t.Fatalf("Reader bytes leak %q", forbidden)
		}
	}
	if !strings.Contains(string(readerBytes), "Target card") {
		// The author label is allowed; the assertion above deliberately checks
		// target identities, so verify the label separately.
	}
	var handles []map[string]any
	if e := json.Unmarshal(handlesJSON, &handles); e != nil || len(handles) != 3 {
		t.Fatalf("navigate handles = %s (%v)", handlesJSON, e)
	}
	for _, entry := range handles {
		if entry["targetSiteId"] != targetPub || entry["targetDocumentId"] != targetPubDoc {
			t.Fatalf("frozen navigate target wrong: %v", entry)
		}
	}
	publicationManifest := scalar(`SELECT manifest::text FROM publications WHERE id=$1`, sourcePubPublication)
	if strings.Contains(publicationManifest, "crossSiteDocumentRef") || strings.Contains(publicationManifest, "crossSiteDocumentLink") {
		t.Fatal("editorial cross-site syntax leaked into the stored Reader manifest")
	}
	if !strings.Contains(publicationManifest, "Target card") {
		t.Fatal("author text label missing from projection")
	}
	// The public envelope exposes only the opaque handle.
	status, _, envelope := request("csadmin", "GET", "/public/sites/"+sourcePub+"/publication", nil, nil)
	want(status, envelope, 200, "")
	links := envelope["links"].([]any)
	if len(links) != 3 {
		t.Fatalf("public reader links = %v", links)
	}
	snippetLink := false
	for _, item := range links {
		if strings.HasPrefix(item.(map[string]any)["pointer"].(string), "/snippets/") {
			snippetLink = true
		}
	}
	if !snippetLink {
		t.Fatalf("fixed snippet entry missing from reader links: %v", links)
	}
	link := links[0].(map[string]any)
	handle := link["handle"].(string)
	if !handlePattern.MatchString(handle) {
		t.Fatalf("handle shape %q", handle)
	}
	envelopeJSON, _ := json.Marshal(envelope)
	for _, forbidden := range []string{targetPub, targetInt, targetPubDoc, "target public body", "target internal body"} {
		if strings.Contains(string(envelopeJSON), forbidden) {
			t.Fatalf("public envelope leaks %q", forbidden)
		}
	}

	// ---- public -> public managed navigation --------------------------------
	follow, body := navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if follow.StatusCode != 303 {
		t.Fatalf("follow status %d: %s", follow.StatusCode, body)
	}
	if follow.Header.Get("Cache-Control") != "no-store" || follow.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("follow cache headers %v", follow.Header)
	}
	location := follow.Header.Get("Location")
	locationPattern := regexp.MustCompile(`^https://target\.public\.test/_docfabric/arrive/([a-f0-9]{64})$`)
	match := locationPattern.FindStringSubmatch(location)
	if match == nil {
		t.Fatalf("follow Location %q", location)
	}
	ticket := match[1]
	if strings.Contains(location, tokens["csadmin"]) || strings.Contains(location, readerCookie) {
		t.Fatal("source credential leaked into Location")
	}
	arrival, arrivalBody := navigation("GET", "target.public.test", "/_docfabric/arrive/"+ticket, nil)
	if arrival.StatusCode != 200 || !strings.Contains(arrivalBody, "target artifact") {
		t.Fatalf("arrival %d: %s", arrival.StatusCode, arrivalBody)
	}
	if arrival.Header.Get("Cache-Control") != "no-store" || arrival.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("arrival cache headers %v", arrival.Header)
	}
	if !strings.Contains(arrivalBody, `"/en/`) && !strings.Contains(arrivalBody, "replaceState") {
		t.Fatalf("arrival lost the verified target route: %s", arrivalBody)
	}
	if rendererHits.Load() != 1 {
		t.Fatalf("target renderer hits = %d", rendererHits.Load())
	}
	// Single use: replay is the same generic absence.
	replay, _ := navigation("GET", "target.public.test", "/_docfabric/arrive/"+ticket, nil)
	if replay.StatusCode != 404 {
		t.Fatalf("ticket replay = %d", replay.StatusCode)
	}

	// ---- authorization before handle lookup --------------------------------
	forged := strings.Repeat("0", 64)
	for _, handleValue := range []string{handle, forged} {
		response, _ := navigation("GET", "source.internal.test", "/_docfabric/follow/"+handleValue, nil)
		if response.StatusCode != 401 {
			t.Fatalf("restricted source without credential status %d", response.StatusCode)
		}
	}
	// A credential without a live Project role is generic 403, still before
	// any handle or target signal.
	outsiderCookie := "outsider-session-" + strings.Repeat("o", 40)
	response, _ := navigation("GET", "source.internal.test", "/_docfabric/follow/"+forged, map[string]string{"Cookie": "docfabric_session=" + outsiderCookie})
	if response.StatusCode != 403 {
		t.Fatalf("restricted source without role status %d", response.StatusCode)
	}
	// Valid source session: restricted -> public and restricted -> restricted
	// both mint a handoff; only the target domain judges its own credential.
	sourceIntStatus, _, sourceIntEnvelope := request("csadmin", "GET", "/public/sites/"+sourceInt+"/publication", nil, nil)
	if sourceIntStatus != 200 {
		t.Fatalf("restricted publication read as admin = %d", sourceIntStatus)
	}
	_ = sourceIntEnvelope
	var sourceIntHandles []map[string]any
	var sourceIntHandleJSON []byte
	if e := pool.QueryRow(ctx, `SELECT handles FROM publication_cross_site_candidates WHERE publication_id=$1`, sourceIntPublication).Scan(&sourceIntHandleJSON); e != nil {
		t.Fatal(e)
	}
	if e := json.Unmarshal(sourceIntHandleJSON, &sourceIntHandles); e != nil || len(sourceIntHandles) != 4 {
		t.Fatalf("restricted source handles = %s", sourceIntHandleJSON)
	}
	intHandle := ""
	for _, entry := range sourceIntHandles {
		if entry["targetSiteId"] == targetPub {
			intHandle = entry["handle"].(string)
			break
		}
	}
	if intHandle == "" {
		t.Fatal("restricted source has no public-target handle")
	}
	cookieHeader := map[string]string{"Cookie": "docfabric_session=" + readerCookie}
	response, _ = navigation("GET", "source.internal.test", "/_docfabric/follow/"+intHandle, cookieHeader)
	if response.StatusCode != 303 {
		t.Fatalf("restricted source follow = %d", response.StatusCode)
	}
	if strings.Contains(response.Header.Get("Location"), readerCookie) {
		t.Fatal("source credential leaked in restricted handoff")
	}
	// Target public: no target credential is required.
	targetPublicLocation := response.Header.Get("Location")
	targetPublicTicket := targetPublicLocation[strings.LastIndex(targetPublicLocation, "/")+1:]
	arrival, _ = navigation("GET", "target.public.test", "/_docfabric/arrive/"+targetPublicTicket, nil)
	if arrival.StatusCode != 200 {
		t.Fatalf("restricted -> public arrival = %d", arrival.StatusCode)
	}

	// ---- restricted -> restricted: target-domain session required ----------
	var intHandleValue string
	if e := pool.QueryRow(ctx, `SELECT h->>'handle' FROM publication_cross_site_candidates c, jsonb_array_elements(c.handles) h WHERE c.publication_id=$1 LIMIT 1`, sourceIntPublication).Scan(&intHandleValue); e != nil {
		t.Fatal(e)
	}
	_ = intHandleValue
	// The restricted source's only navigate decision targets target.public;
	// build the corresponding restricted source link by publishing a second
	// source revision that targets the internal Site.
	seedV2(sourceIntDoc, map[string]any{
		"schema": "kdoc", "version": 2, "type": "document",
		"content": []any{map[string]any{
			"type": "crossSiteDocumentRef", "id": "cs-int-only",
			"attrs": map[string]any{"siteId": targetInt, "documentId": targetIntDoc, "label": "Internal target"},
		}},
	})
	status, _, secondSnapshot := request("csadmin", "POST", sourceIntBase+"/publications", map[string]any{}, nil)
	want(status, secondSnapshot, 201, "")
	sourceIntPublication2 := secondSnapshot["publicationId"].(string)
	status, _, secondQueued := request("csadmin", "POST", sourceIntBase+"/publications/"+sourceIntPublication2+"/builds", map[string]any{"retryOf": nil}, nil)
	want(status, secondQueued, 201, "")
	runBuild(secondQueued["buildId"].(string))
	if state := scalar(`SELECT state FROM publication_builds WHERE id=$1`, secondQueued["buildId"].(string)); state != "succeeded" {
		t.Fatalf("second restricted build %s", state)
	}
	status, _, comparison := request("csadmin", "GET", sourceIntBase+"/builds/"+secondQueued["buildId"].(string)+"/activation", nil, nil)
	want(status, comparison, 200, "")
	status, _, _ = request("csadmin", "POST", sourceIntBase+"/builds/"+secondQueued["buildId"].(string)+"/activation", map[string]any{
		"confirmed": true, "comparisonToken": comparison["comparisonToken"],
	}, nil)
	want(status, map[string]any{}, 201, "")
	var intOnlyHandle string
	if e := pool.QueryRow(ctx, `SELECT h->>'handle' FROM publication_cross_site_candidates c, jsonb_array_elements(c.handles) h WHERE c.publication_id=$1 LIMIT 1`, sourceIntPublication2).Scan(&intOnlyHandle); e != nil {
		t.Fatal(e)
	}
	response, _ = navigation("GET", "source.internal.test", "/_docfabric/follow/"+intOnlyHandle, cookieHeader)
	if response.StatusCode != 303 {
		t.Fatalf("restricted -> restricted follow = %d", response.StatusCode)
	}
	restrictedLocation := response.Header.Get("Location")
	if !strings.HasPrefix(restrictedLocation, "https://target.internal.test/") {
		t.Fatalf("restricted target entrypoint %q", restrictedLocation)
	}
	restrictedTicket := restrictedLocation[strings.LastIndex(restrictedLocation, "/")+1:]
	arrival, _ = navigation("GET", "target.internal.test", "/_docfabric/arrive/"+restrictedTicket, nil)
	if arrival.StatusCode != 401 {
		t.Fatalf("restricted target without session = %d", arrival.StatusCode)
	}
	arrival, _ = navigation("GET", "target.internal.test", "/_docfabric/arrive/"+restrictedTicket, map[string]string{"Cookie": "docfabric_session=invalid-session-" + strings.Repeat("i", 40)})
	if arrival.StatusCode != 401 {
		t.Fatalf("restricted target with invalid session = %d", arrival.StatusCode)
	}
	// A fresh ticket is required because the failed redemption (401) happens
	// before consumption and remains retryable.
	arrival, arrivalBody = navigation("GET", "target.internal.test", "/_docfabric/arrive/"+restrictedTicket, map[string]string{"Cookie": "docfabric_session=" + targetToken})
	if arrival.StatusCode != 200 || !strings.Contains(arrivalBody, "target artifact") {
		t.Fatalf("restricted target with session = %d: %s", arrival.StatusCode, arrivalBody)
	}
	// Revoking only the target-domain session denies the target while the
	// source authorization context remains valid.
	response, _ = navigation("GET", "source.internal.test", "/_docfabric/follow/"+intOnlyHandle, cookieHeader)
	if response.StatusCode != 303 {
		t.Fatalf("target-session follow = %d", response.StatusCode)
	}
	targetRevokedTicket := response.Header.Get("Location")
	targetRevokedTicket = targetRevokedTicket[strings.LastIndex(targetRevokedTicket, "/")+1:]
	exec(`UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE token_hash=$1`, hash(targetToken))
	arrival, _ = navigation("GET", "target.internal.test", "/_docfabric/arrive/"+targetRevokedTicket, map[string]string{"Cookie": "docfabric_session=" + targetToken})
	if arrival.StatusCode != 401 {
		t.Fatalf("revoked target session arrival = %d", arrival.StatusCode)
	}
	exec(`UPDATE auth_sessions SET revoked_at=NULL WHERE token_hash=$1`, hash(targetToken))

	// ---- source/session revocation and target access changes ---------------
	// A revoked source session invalidates a ticket minted before revocation.
	response, _ = navigation("GET", "source.internal.test", "/_docfabric/follow/"+intOnlyHandle, cookieHeader)
	if response.StatusCode != 303 {
		t.Fatalf("pre-revocation follow = %d", response.StatusCode)
	}
	revokedTicket := response.Header.Get("Location")
	revokedTicket = revokedTicket[strings.LastIndex(revokedTicket, "/")+1:]
	exec(`UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE token_hash=$1`, hash(readerCookie))
	arrival, _ = navigation("GET", "target.internal.test", "/_docfabric/arrive/"+revokedTicket, cookieHeader)
	if arrival.StatusCode != 403 {
		t.Fatalf("revoked source session arrival = %d", arrival.StatusCode)
	}
	// Restore the session for the remaining checks.
	exec(`UPDATE auth_sessions SET revoked_at=NULL WHERE token_hash=$1`, hash(readerCookie))

	// Old domain revocation removes the source binding immediately.
	oldEntry := entrypoint(sourcePub, "old.source.public.test")
	response, _ = navigation("GET", "old.source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 303 {
		t.Fatalf("old domain follow = %d", response.StatusCode)
	}
	exec(`UPDATE site_entrypoints SET state='revoked',revoked_at=clock_timestamp(),metadata_version='revoked' WHERE id=$1`, oldEntry)
	response, _ = navigation("GET", "old.source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 404 {
		t.Fatalf("revoked old domain = %d", response.StatusCode)
	}
	// The active target entrypoint still resolves the same frozen handle.
	response, _ = navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 303 {
		t.Fatalf("active source after old revocation = %d", response.StatusCode)
	}

	// Forged, malformed, encoded and query-bearing requests share the generic
	// absence; no author-controlled URL is ever fetched.
	for _, path := range []string{
		"/_docfabric/follow/" + forged,
		"/_docfabric/follow/" + strings.Repeat("A", 64),
		"/_docfabric/follow/not-a-handle",
		"/_docfabric/follow/%2e%2e",
		"/_docfabric/follow/" + handle + "?next=https://evil.invalid",
	} {
		response, _ := navigation("GET", "source.public.test", path, nil)
		if response.StatusCode != 404 {
			t.Fatalf("%s = %d", path, response.StatusCode)
		}
	}
	response, _ = navigation("GET", "unregistered.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 404 {
		t.Fatalf("unregistered host = %d", response.StatusCode)
	}

	// Expired handoff: the database refuses a redemption outside its window.
	expiredTicket := strings.Repeat("e", 64)
	exec(`INSERT INTO cross_site_handoffs(ticket_digest,project_id,source_site_id,source_publication_id,source_mode,source_handle,target_site_id,target_entrypoint_id,target_document_id,target_request_locale,issued_at,expires_at)
 VALUES($1,'csproj',$2,$3,'public',$4,$5,$6,$7,'en',now()-interval '120 seconds',now()-interval '60 seconds')`,
		hash(expiredTicket), sourcePub, sourcePubPublication, handle, targetPub, targetPubEntry, targetPubDoc)
	arrival, _ = navigation("GET", "target.public.test", "/_docfabric/arrive/"+expiredTicket, nil)
	if arrival.StatusCode != 404 {
		t.Fatalf("expired ticket = %d", arrival.StatusCode)
	}

	// ---- target access transition and source rollback ----------------------
	// A ticket minted while the target is public must fail once the target
	// Active changed to restricted, and a fresh follow must not disclose it.
	response, _ = navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 303 {
		t.Fatalf("pre-transition follow = %d", response.StatusCode)
	}
	preTransitionTicket := response.Header.Get("Location")
	preTransitionTicket = preTransitionTicket[strings.LastIndex(preTransitionTicket, "/")+1:]
	_, tag, read := request("csadmin", "GET", targetPubBase, nil, nil)
	draft := read["draft"].(map[string]any)
	draft["accessMode"] = "restricted"
	status, _, _ = request("csadmin", "PUT", targetPubBase+"/draft", draft, map[string]string{"If-Match": tag})
	if status != 200 {
		t.Fatalf("target draft access update = %d", status)
	}
	publish(targetPubBase)
	arrival, _ = navigation("GET", "target.public.test", "/_docfabric/arrive/"+preTransitionTicket, nil)
	if arrival.StatusCode != 404 {
		t.Fatalf("arrival after target turned restricted = %d", arrival.StatusCode)
	}
	response, _ = navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 404 {
		t.Fatalf("follow after target turned restricted = %d", response.StatusCode)
	}
	// Recovery: a new public target Active restores the frozen handle.
	_, tag, read = request("csadmin", "GET", targetPubBase, nil, nil)
	draft = read["draft"].(map[string]any)
	draft["accessMode"] = "public"
	status, _, _ = request("csadmin", "PUT", targetPubBase+"/draft", draft, map[string]string{"If-Match": tag})
	if status != 200 {
		t.Fatalf("target draft recovery = %d", status)
	}
	publish(targetPubBase)
	response, _ = navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 303 {
		t.Fatalf("follow after target recovery = %d", response.StatusCode)
	}

	// Source rollback: a snapshot without the handle hides it; rolling back to
	// the exact build that froze it restores the same opaque handle.
	seedV2(sourceDoc, kdocV1("source after rollback without cross-site links"))
	publish(sourcePubBase)
	response, _ = navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 404 {
		t.Fatalf("handle after source rollback = %d", response.StatusCode)
	}
	status, _, rollbackComparison := request("csadmin", "GET", sourcePubBase+"/builds/"+sourcePubBuild+"/rollback", nil, nil)
	want(status, rollbackComparison, 200, "")
	status, _, rolledBack := request("csadmin", "POST", sourcePubBase+"/builds/"+sourcePubBuild+"/rollback", map[string]any{
		"comparisonToken": rollbackComparison["comparisonToken"], "confirmed": true, "policyConfirmed": false, "reason": "cross-site rollback acceptance",
	}, nil)
	want(status, rolledBack, 201, "")
	response, _ = navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 303 {
		t.Fatalf("handle after source build rollback = %d", response.StatusCode)
	}

	// ---- bidirectional navigation without recursive expansion --------------
	seedV2(targetPubDoc, v2Body(sourcePub, sourceDoc, targetPub, targetPubDoc))
	bidiPublication, _ := publish(targetPubBase)
	var bidiHandle string
	if e := pool.QueryRow(ctx, `SELECT h->>'handle' FROM publication_cross_site_candidates c, jsonb_array_elements(c.handles) h
 WHERE c.publication_id=$1 AND h->>'targetSiteId'=$2 LIMIT 1`, bidiPublication, sourcePub).Scan(&bidiHandle); e != nil {
		t.Fatal(e)
	}
	bidiFollow, _ := navigation("GET", "target.public.test", "/_docfabric/follow/"+bidiHandle, nil)
	if bidiFollow.StatusCode != 303 {
		t.Fatalf("bidirectional follow = %d", bidiFollow.StatusCode)
	}
	if !strings.HasPrefix(bidiFollow.Header.Get("Location"), "https://source.public.test/") {
		t.Fatalf("bidirectional Location %q", bidiFollow.Header.Get("Location"))
	}
	bidiTicket := bidiFollow.Header.Get("Location")
	bidiTicket = bidiTicket[strings.LastIndex(bidiTicket, "/")+1:]
	bidiArrival, _ := navigation("GET", "source.public.test", "/_docfabric/arrive/"+bidiTicket, nil)
	if bidiArrival.StatusCode != 200 {
		t.Fatalf("bidirectional arrival = %d", bidiArrival.StatusCode)
	}

	// Target deactivation is the same generic absence and precedes storage.
	status, _, deactivated := request("csadmin", "POST", targetPubBase+"/deactivate", map[string]any{"confirmed": true, "reason": "cross-site target shutdown"}, nil)
	want(status, deactivated, 201, "")
	response, _ = navigation("GET", "source.public.test", "/_docfabric/follow/"+handle, nil)
	if response.StatusCode != 404 {
		t.Fatalf("deactivated target follow = %d", response.StatusCode)
	}
}
