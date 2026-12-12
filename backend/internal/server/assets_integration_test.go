package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
)

// TestAssetsIntegration exercises the P1-T007 Asset library against real
// PostgreSQL, real S3-compatible object storage (RustFS in core:integration)
// and real HTTP: creation, append-only immutable versions, exact-version byte
// reads, default/override AltText independence, permission and archive
// boundaries, idempotent replay, concurrency and both halves of the
// database/object-storage failure recovery.
func TestAssetsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + RustFS + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	storeConfig, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatalf("object storage environment: %v", err)
	}
	store := storage.New(storeConfig)
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatalf("object storage bucket: %v", err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	objectKey := func(asset string, version int) string {
		t.Helper()
		var key string
		if e := pool.QueryRow(ctx, "SELECT object_key FROM asset_versions WHERE asset_id=$1 AND version=$2", asset, version).Scan(&key); e != nil {
			t.Fatal(e)
		}
		return key
	}
	exec(`INSERT INTO organizations(id,name) VALUES('ao','Asset Org'),('ax','Foreign Org');
 INSERT INTO users(id,display_name) VALUES('aad','Asset Admin'),('aed','Editor'),('arv','Reviewer'),('avw','Viewer'),('asv','Space Editor Only'),('aorg','Org Only'),('afx','Foreign');
 INSERT INTO organization_memberships VALUES('ao','aad','administrator'),('ao','aed','editor'),('ao','arv','reviewer'),('ao','avw','viewer'),('ao','asv','viewer'),('ao','aorg','administrator'),('ax','afx','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('apj','ao','Asset Project','en','am0'),('apj2','ao','Second','en','am0'),('aarch','ao','To Archive','en','am0'),('afxj','ax','Foreign','en','am0');
 INSERT INTO project_memberships VALUES('apj','aad','administrator'),('apj','aed','editor'),('apj','arv','reviewer'),('apj','avw','viewer'),('apj','asv','viewer'),
  ('apj2','aad','administrator'),('aarch','aad','administrator'),('aarch','aed','editor'),('afxj','afx','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('asp','apj','Docs');
 INSERT INTO space_role_grants VALUES('asp','asv','editor');`)
	tokens := map[string]string{}
	for _, user := range []string{"aad", "aed", "arv", "avw", "asv", "aorg", "afx"} {
		token := "asset-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}
	newHTTP := func(api *core.API) *httptest.Server {
		s := httptest.NewServer(NewRouter(pool, api, store))
		t.Cleanup(s.Close)
		return s
	}
	active := newHTTP(core.NewWithStorage(pool, store))
	client := &http.Client{Timeout: 60 * time.Second}
	requestOn := func(server *httptest.Server, method, path, user, body string, headers map[string]string) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewBufferString(body))
		if e != nil {
			t.Fatal(e)
		}
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		response, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		data, e := io.ReadAll(response.Body)
		if e != nil {
			t.Fatal(e)
		}
		var decoded map[string]any
		if e = json.Unmarshal(data, &decoded); e != nil {
			t.Fatalf("response %d: %s", response.StatusCode, data)
		}
		// Everything is no-store except the content-addressed bytes of one
		// Asset version, which a caller may cache (P8-T015).
		if cache := response.Header.Get("Cache-Control"); cache != "no-store" &&
			!(method == "GET" && strings.HasPrefix(path, "/assets/") && strings.HasSuffix(strings.SplitN(path, "?", 2)[0], "/content") &&
				cache == "private, max-age=31536000, immutable") {
			t.Fatalf("unexpected Cache-Control %q on %s %s", cache, method, path)
		}
		route := path
		if i := strings.IndexByte(path, '?'); i >= 0 {
			route = path[:i]
		}
		parts := strings.Split(strings.Trim(route, "/"), "/")
		operation := ""
		switch {
		case parts[0] == "projects" && len(parts) == 3 && parts[2] == "assets":
			operation = map[string]string{"GET": "listAssets", "POST": "createAsset"}[method]
		case parts[0] == "assets" && len(parts) == 2:
			operation = map[string]string{"GET": "getAsset", "PATCH": "updateAsset"}[method]
		case parts[0] == "assets" && len(parts) == 3:
			operation = map[string]string{"GET": "listAssetVersions", "POST": "replaceAsset"}[method]
		case parts[0] == "assets" && len(parts) == 4:
			operation = "getAssetVersion"
		case parts[0] == "assets" && len(parts) == 5:
			operation = "getAssetVersionContent"
		case parts[0] == "projects" && len(parts) == 3 && parts[2] == "archive":
			operation = "archiveProject"
		case parts[0] == "projects" && len(parts) == 3 && parts[2] == "permissions":
			operation = map[string]string{"GET": "getPermissions", "PUT": "updatePermissions"}[method]
		case parts[0] == "spaces" && len(parts) == 3 && parts[2] == "documents":
			operation = "createDocument"
		case parts[0] == "documents" && len(parts) == 3 && parts[2] == "draft":
			operation = "getWorkingCopy"
		}
		if operation == "" {
			t.Fatalf("unmapped route %s %s", method, path)
		}
		// Every declared outcome, including the declared 503, is validated by
		// the Node runner against the formal OpenAPI; only the undeclared 500
		// integrity/injected-failure answers are excluded.
		if response.StatusCode != 500 {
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
	request := func(method, path, user, body string, headers map[string]string) liveProjectResult {
		t.Helper()
		return requestOn(active, method, path, user, body, headers)
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status {
			t.Fatalf("status %d want %d: %s", r.status, status, r.raw)
		}
		if code != "" && r.body["code"] != code {
			t.Fatalf("code %v want %s: %s", r.body["code"], code, r.raw)
		}
	}
	encode := func(b []byte) string { return base64.StdEncoding.EncodeToString(b) }
	digest := func(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }
	createBody := func(name, alt, media string, content []byte) string {
		b, _ := json.Marshal(map[string]any{"name": name, "defaultAltText": alt, "mediaType": media, "content": encode(content)})
		return string(b)
	}
	replaceBody := func(media string, content []byte) string {
		b, _ := json.Marshal(map[string]any{"mediaType": media, "content": encode(content)})
		return string(b)
	}
	key := func(n int) map[string]string {
		return map[string]string{"Idempotency-Key": fmt.Sprintf("asset-key-%012d", n)}
	}
	v1 := []byte("PNG-like bytes, version one of the wing diagram")
	v2 := []byte("PNG-like bytes, version two: the replaced wing diagram with more detail")

	t.Run("visibility_and_input_shape", func(t *testing.T) {
		want(request("GET", "/projects/apj/assets", "", "", nil), 401, "UNAUTHENTICATED")
		want(request("GET", "/projects/apj/assets", "aorg", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/afxj/assets", "aad", "", nil), 404, "NOT_FOUND")
		empty := request("GET", "/projects/apj/assets", "avw", "", nil)
		want(empty, 200, "")
		if len(empty.body["items"].([]any)) != 0 || empty.body["nextCursor"] != nil {
			t.Fatalf("library must start empty: %s", empty.raw)
		}
		absent := request("GET", "/assets/absent", "aad", "", nil)
		want(absent, 404, "NOT_FOUND")
		want(request("GET", "/assets/bad id", "aad", "", nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/assets/absent/versions/0", "aad", "", nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/assets/absent/versions/x1", "aad", "", nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/assets/absent/versions/1", "aad", "", nil), 404, "NOT_FOUND")
		want(request("GET", "/projects/apj/assets?extra=1", "aad", "", nil), 400, "MALFORMED_REQUEST")
	})

	t.Run("create_permissions_and_validation", func(t *testing.T) {
		body := createBody("Wing diagram", "Exploded wing", "image/png", v1)
		want(request("POST", "/projects/apj/assets", "avw", body, key(1)), 403, "FORBIDDEN")
		// A Space grant never reaches the Project-level library.
		want(request("POST", "/projects/apj/assets", "asv", body, key(1)), 403, "FORBIDDEN")
		want(request("POST", "/projects/apj/assets", "aorg", body, key(1)), 404, "NOT_FOUND")
		want(request("POST", "/projects/apj/assets", "aed", body, nil), 400, "MALFORMED_REQUEST")
		for _, bad := range []string{
			`{"name":"x","mediaType":"image/png","content":"not base64!"}`,
			`{"name":"x","mediaType":"image/png","content":"QUJD"}` + "x",
			`{"name":"x","mediaType":"Image/PNG","content":"QUJDRA=="}`,
			`{"name":"","mediaType":"image/png","content":"QUJDRA=="}`,
			`{"mediaType":"image/png","content":"QUJDRA=="}`,
			`{"name":"x","content":"QUJDRA=="}`,
			`{"name":"x","mediaType":"image/png","content":"QUJDRA==","byteSize":4}`,
			`{"name":"x","mediaType":"image/png","content":"QUJ="}`,
			`{"name":"x","defaultAltText":null,"mediaType":"image/png","content":"QUJDRA=="}`,
			`{"name":null,"mediaType":"image/png","content":"QUJDRA=="}`,
		} {
			r := request("POST", "/projects/apj/assets", "aed", bad, key(2))
			if r.status != 422 && r.status != 400 {
				t.Fatalf("invalid body accepted (%d): %s -> %s", r.status, bad, r.raw)
			}
		}
		// Decoded 8 MiB + 1 byte is invalid input; the transport cap above the
		// contract maximum is a malformed request. Neither leaves metadata.
		oversized := request("POST", "/projects/apj/assets", "aed", createBody("Huge", "", "image/png", bytes.Repeat([]byte{0xAB}, 8<<20+1)), key(3))
		want(oversized, 422, "VALIDATION_FAILED")
		want(request("POST", "/projects/apj/assets", "aed", createBody("Huger", "", "image/png", bytes.Repeat([]byte{0xAB}, 9<<20+512<<10)), key(4)), 400, "MALFORMED_REQUEST")
		if count("SELECT count(*) FROM assets WHERE project_id='apj'") != 0 || count("SELECT count(*) FROM asset_create_requests") != 0 {
			t.Fatal("rejected uploads left metadata")
		}
	})

	var wing, cockpit string
	t.Run("create_read_replace_and_exact_version_bytes", func(t *testing.T) {
		created := request("POST", "/projects/apj/assets", "aed", createBody("Wing diagram", "Exploded wing", "image/png", v1), key(10))
		want(created, 201, "")
		wing = created.body["assetId"].(string)
		if created.body["projectId"] != "apj" || created.body["currentVersion"] != float64(1) || created.body["defaultAltText"] != "Exploded wing" || created.etag == "" {
			t.Fatalf("created representation wrong: %s", created.raw)
		}
		if created.body["authorization"].(map[string]any)["role"] != "editor" {
			t.Fatal("editor role not represented")
		}
		got := request("GET", "/assets/"+wing, "avw", "", nil)
		want(got, 200, "")
		if got.body["currentVersion"] != float64(1) || got.body["authorization"].(map[string]any)["role"] != "viewer" {
			t.Fatalf("read representation wrong: %s", got.raw)
		}
		meta := request("GET", "/assets/"+wing+"/versions/1", "avw", "", nil)
		want(meta, 200, "")
		if meta.body["sha256"] != digest(v1) || meta.body["byteSize"] != float64(len(v1)) || meta.body["mediaType"] != "image/png" || meta.body["version"] != float64(1) {
			t.Fatalf("version metadata wrong: %s", meta.raw)
		}
		if meta.etag != "" {
			t.Fatal("immutable version metadata carries no If-Match basis")
		}
		content := request("GET", "/assets/"+wing+"/versions/1/content", "avw", "", nil)
		want(content, 200, "")
		decoded, e := base64.StdEncoding.DecodeString(content.body["content"].(string))
		if e != nil || !bytes.Equal(decoded, v1) || content.body["sha256"] != digest(v1) {
			t.Fatalf("content differs from upload: %s", content.raw)
		}
		// The object store holds exactly those bytes under the committed key.
		stored, e := store.Get(ctx, objectKey(wing, 1))
		if e != nil || !bytes.Equal(stored, v1) {
			t.Fatalf("object store bytes differ: %v", e)
		}
		if !strings.HasPrefix(objectKey(wing, 1), storeConfig.Prefix+"projects/apj/assets/"+wing+"/1-"+digest(v1)) {
			t.Fatalf("object key is not version-specific: %s", objectKey(wing, 1))
		}
		want(request("GET", "/assets/"+wing+"/versions/2", "avw", "", nil), 404, "NOT_FOUND")

		want(request("POST", "/assets/"+wing+"/versions", "avw", replaceBody("image/png", v2), key(11)), 403, "FORBIDDEN")
		want(request("POST", "/assets/"+wing+"/versions", "afx", replaceBody("image/png", v2), key(11)), 404, "NOT_FOUND")
		replaced := request("POST", "/assets/"+wing+"/versions", "arv", replaceBody("image/png", v2), key(11))
		want(replaced, 201, "")
		if replaced.body["version"] != float64(2) || replaced.body["sha256"] != digest(v2) || replaced.body["byteSize"] != float64(len(v2)) || replaced.etag != "" {
			t.Fatalf("appended version wrong: %s", replaced.raw)
		}
		after := request("GET", "/assets/"+wing, "aed", "", nil)
		want(after, 200, "")
		if after.body["currentVersion"] != float64(2) || after.body["name"] != "Wing diagram" || after.body["defaultAltText"] != "Exploded wing" {
			t.Fatalf("replacement must only move currentVersion: %s", after.raw)
		}
		stale := request("GET", "/assets/"+wing, "aed", "", nil)
		if stale.etag == created.etag {
			t.Fatal("appending a version must rotate the Asset ETag")
		}
		// Version 1 keeps its bytes, digest and object; the new version has
		// its own key, so an existing Publication pin keeps resolving.
		old := request("GET", "/assets/"+wing+"/versions/1/content", "avw", "", nil)
		want(old, 200, "")
		oldBytes, _ := base64.StdEncoding.DecodeString(old.body["content"].(string))
		if !bytes.Equal(oldBytes, v1) || old.body["sha256"] != digest(v1) {
			t.Fatalf("old version changed after replacement: %s", old.raw)
		}
		if objectKey(wing, 1) == objectKey(wing, 2) {
			t.Fatal("versions share an object key")
		}
		if stored, e := store.Get(ctx, objectKey(wing, 1)); e != nil || !bytes.Equal(stored, v1) {
			t.Fatalf("old object rewritten: %v", e)
		}
		newContent := request("GET", "/assets/"+wing+"/versions/2/content", "avw", "", nil)
		want(newContent, 200, "")
		newBytes, _ := base64.StdEncoding.DecodeString(newContent.body["content"].(string))
		if !bytes.Equal(newBytes, v2) {
			t.Fatal("new version bytes differ")
		}
		history := request("GET", "/assets/"+wing+"/versions", "avw", "", nil)
		want(history, 200, "")
		items := history.body["items"].([]any)
		if len(items) != 2 || items[0].(map[string]any)["version"] != float64(1) || items[1].(map[string]any)["version"] != float64(2) || history.body["nextCursor"] != nil {
			t.Fatalf("history wrong: %s", history.raw)
		}
		library := request("GET", "/projects/apj/assets", "avw", "", nil)
		want(library, 200, "")
		if len(library.body["items"].([]any)) != 1 || library.body["items"].([]any)[0].(map[string]any)["assetId"] != wing {
			t.Fatalf("library wrong: %s", library.raw)
		}
		// Replace across Projects is masked; the foreign asset stays invisible.
		exec("INSERT INTO assets(id,project_id,name,metadata_version) VALUES('afx_asset','afxj','Foreign','fm1'); INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('afx_asset',1,'foreign/1','image/png',1,repeat('a',64))")
		foreign := request("GET", "/assets/afx_asset", "aad", "", nil)
		want(foreign, 404, "NOT_FOUND")
		absent := request("GET", "/assets/absent", "aad", "", nil)
		delete(foreign.body, "traceId")
		delete(absent.body, "traceId")
		fa, _ := json.Marshal(foreign.body)
		ab, _ := json.Marshal(absent.body)
		if !bytes.Equal(fa, ab) {
			t.Fatal("foreign/absent masks differ")
		}
		want(request("GET", "/assets/afx_asset/versions/1/content", "aad", "", nil), 404, "NOT_FOUND")
	})

	t.Run("default_alt_text_independent_of_reference_overrides", func(t *testing.T) {
		image := func(id, alt string, override bool) map[string]any {
			attrs := map[string]any{"assetId": wing}
			if override {
				attrs["altText"] = alt
			}
			return map[string]any{"type": "image", "id": id, "attrs": attrs}
		}
		doc, _ := json.Marshal(map[string]any{"locale": "en", "title": "Wing guide", "audience": "Public",
			"body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{image("img-override", "Overridden caption", true), image("img-empty", "", true), image("img-default", "", false)}}})
		created := request("POST", "/spaces/asp/documents", "aed", string(doc), key(20))
		want(created, 201, "")
		documentID := created.body["documentId"].(string)
		patch := func(user, body string, headers map[string]string) liveProjectResult {
			return request("PATCH", "/assets/"+wing, user, body, headers)
		}
		current := request("GET", "/assets/"+wing, "aed", "", nil)
		want(current, 200, "")
		want(patch("aed", `{"defaultAltText":"Library default, revised"}`, nil), 428, "PRECONDITION_REQUIRED")
		want(patch("aed", `{"defaultAltText":"Library default, revised"}`, map[string]string{"If-Match": `W/"weak"`}), 400, "MALFORMED_REQUEST")
		want(patch("aed", `{"defaultAltText":"Library default, revised"}`, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
		want(patch("aed", `{}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(patch("aed", `{"name":""}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(patch("aed", `{"currentVersion":9}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		// Explicit null is not a no-op and not "empty": it is invalid input.
		want(patch("aed", `{"defaultAltText":null}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(patch("aed", `{"name":null}`, map[string]string{"If-Match": current.etag}), 422, "VALIDATION_FAILED")
		want(patch("avw", `{"defaultAltText":"x"}`, map[string]string{"If-Match": current.etag}), 403, "FORBIDDEN")
		// The ETag binds the represented principal/role: a reviewer must use the
		// reviewer's own representation as the If-Match basis.
		want(patch("arv", `{"defaultAltText":"x"}`, map[string]string{"If-Match": current.etag}), 412, "RESOURCE_CONFLICT")
		reviewerView := request("GET", "/assets/"+wing, "arv", "", nil)
		want(reviewerView, 200, "")
		updated := patch("arv", `{"defaultAltText":"Library default, revised","name":"Wing diagram (final)"}`, map[string]string{"If-Match": reviewerView.etag})
		want(updated, 200, "")
		if updated.body["defaultAltText"] != "Library default, revised" || updated.body["name"] != "Wing diagram (final)" || updated.body["currentVersion"] != float64(2) || updated.etag == reviewerView.etag {
			t.Fatalf("update wrong: %s", updated.raw)
		}
		want(patch("arv", `{"name":"again"}`, map[string]string{"If-Match": reviewerView.etag}), 412, "RESOURCE_CONFLICT")
		// The Document reference keeps its own override (including the explicit
		// empty override) and the no-override node stays without altText: the
		// library default is never written into references.
		draft := request("GET", "/documents/"+documentID+"/draft?locale=en", "aed", "", nil)
		want(draft, 200, "")
		blocks := draft.body["body"].(map[string]any)["content"].([]any)
		attrsOf := func(i int) map[string]any { return blocks[i].(map[string]any)["attrs"].(map[string]any) }
		if attrsOf(0)["altText"] != "Overridden caption" || attrsOf(1)["altText"] != "" {
			t.Fatalf("reference overrides changed: %s", draft.raw)
		}
		if _, present := attrsOf(2)["altText"]; present {
			t.Fatalf("library default was written into a reference: %s", draft.raw)
		}
		if count("SELECT count(*) FROM asset_versions WHERE asset_id=$1", wing) != 2 {
			t.Fatal("metadata update created a version")
		}
		if count("SELECT count(*) FROM document_revisions") != 0 {
			t.Fatal("asset metadata update touched Document history")
		}
	})

	t.Run("idempotent_replay_and_concurrency", func(t *testing.T) {
		body := createBody("Cockpit", "", "image/jpeg", []byte("cockpit v1"))
		first := request("POST", "/projects/apj/assets", "aed", body, key(30))
		want(first, 201, "")
		replay := request("POST", "/projects/apj/assets", "aed", body, key(30))
		want(replay, 201, "")
		if replay.body["assetId"] != first.body["assetId"] || replay.etag != first.etag || !bytes.Equal(replay.raw, first.raw) {
			t.Fatalf("replay differs: %s vs %s", replay.raw, first.raw)
		}
		want(request("POST", "/projects/apj/assets", "aed", createBody("Cockpit", "", "image/jpeg", []byte("cockpit v1!")), key(30)), 409, "IDEMPOTENCY_KEY_REUSED")
		// Another principal's identical key is a separate intent.
		other := request("POST", "/projects/apj/assets", "arv", body, key(30))
		want(other, 201, "")
		if other.body["assetId"] == first.body["assetId"] {
			t.Fatal("keys leaked across principals")
		}
		cockpit = first.body["assetId"].(string)
		rep := request("POST", "/assets/"+cockpit+"/versions", "aed", replaceBody("image/jpeg", []byte("cockpit v2")), key(31))
		want(rep, 201, "")
		repReplay := request("POST", "/assets/"+cockpit+"/versions", "aed", replaceBody("image/jpeg", []byte("cockpit v2")), key(31))
		want(repReplay, 201, "")
		if !bytes.Equal(rep.raw, repReplay.raw) {
			t.Fatalf("replace replay differs: %s vs %s", rep.raw, repReplay.raw)
		}
		want(request("POST", "/assets/"+cockpit+"/versions", "aed", replaceBody("image/webp", []byte("cockpit v2")), key(31)), 409, "IDEMPOTENCY_KEY_REUSED")
		if count("SELECT count(*) FROM asset_versions WHERE asset_id=$1", cockpit) != 2 {
			t.Fatal("replay re-executed the replacement")
		}
		// Concurrent replacements serialize on the identity row: both commit
		// with consecutive versions and distinct objects, never a gap.
		var wg sync.WaitGroup
		results := make([]liveProjectResult, 2)
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = request("POST", "/assets/"+cockpit+"/versions", "aed", replaceBody("image/jpeg", []byte(fmt.Sprintf("cockpit concurrent %d", i))), key(40+i))
			}(i)
		}
		wg.Wait()
		versions := map[float64]bool{}
		for _, r := range results {
			want(r, 201, "")
			versions[r.body["version"].(float64)] = true
		}
		if !versions[3] || !versions[4] {
			t.Fatalf("concurrent versions %v", versions)
		}
		if count("SELECT count(*) FROM asset_versions WHERE asset_id=$1", cockpit) != 4 || objectKey(cockpit, 3) == objectKey(cockpit, 4) {
			t.Fatal("concurrent allocation produced gaps or shared keys")
		}
		// Same key, same body in parallel: exactly one identity exists; the
		// loser replays or reports the pending original.
		same := createBody("Parallel", "", "image/png", []byte("parallel"))
		parallel := make([]liveProjectResult, 2)
		for i := range parallel {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				parallel[i] = request("POST", "/projects/apj/assets", "aed", same, key(50))
			}(i)
		}
		wg.Wait()
		ids := map[string]bool{}
		for _, r := range parallel {
			switch r.status {
			case 201:
				ids[r.body["assetId"].(string)] = true
			case 409:
				if r.body["code"] != "IDEMPOTENCY_IN_PROGRESS" {
					t.Fatalf("unexpected 409: %s", r.raw)
				}
			default:
				t.Fatalf("unexpected %d: %s", r.status, r.raw)
			}
		}
		if len(ids) != 1 || count("SELECT count(*) FROM assets WHERE project_id='apj' AND name='Parallel'") != 1 {
			t.Fatalf("same-key race created %v identities", ids)
		}
	})

	t.Run("listing_cursor_pagination", func(t *testing.T) {
		first := request("GET", "/projects/apj/assets?limit=2", "avw", "", nil)
		want(first, 200, "")
		items := first.body["items"].([]any)
		if len(items) != 2 || items[0].(map[string]any)["assetId"].(string) >= items[1].(map[string]any)["assetId"].(string) {
			t.Fatalf("order/limit wrong: %s", first.raw)
		}
		cursor, _ := first.body["nextCursor"].(string)
		if cursor == "" {
			t.Fatal("missing continuation")
		}
		second := request("GET", "/projects/apj/assets?limit=2&cursor="+cursor, "avw", "", nil)
		want(second, 200, "")
		if second.body["nextCursor"] != nil || len(second.body["items"].([]any)) != 2 {
			t.Fatalf("second page wrong: %s", second.raw)
		}
		want(request("GET", "/projects/apj/assets?limit=1&cursor="+cursor, "avw", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/apj/assets?limit=2&cursor="+cursor, "aed", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/apj2/assets?limit=2&cursor="+cursor, "aad", "", nil), 400, "INVALID_CURSOR")
		want(request("GET", "/projects/apj/assets?limit=0", "avw", "", nil), 422, "VALIDATION_FAILED")
		// The four-version asset from the concurrency subtest pages its history.
		page := request("GET", "/assets/"+cockpit+"/versions?limit=3", "avw", "", nil)
		want(page, 200, "")
		if len(page.body["items"].([]any)) != 3 {
			t.Fatalf("version page wrong: %s", page.raw)
		}
		vcursor := page.body["nextCursor"].(string)
		last := request("GET", "/assets/"+cockpit+"/versions?limit=3&cursor="+vcursor, "avw", "", nil)
		want(last, 200, "")
		if len(last.body["items"].([]any)) != 1 || last.body["items"].([]any)[0].(map[string]any)["version"] != float64(4) || last.body["nextCursor"] != nil {
			t.Fatalf("final version page wrong: %s", last.raw)
		}
		want(request("GET", "/assets/"+wing+"/versions?limit=3&cursor="+vcursor, "avw", "", nil), 400, "INVALID_CURSOR")
		// A permission mutation advances the generation and invalidates cursors.
		perm := request("GET", "/projects/apj/permissions", "aad", "", nil)
		want(perm, 200, "")
		want(request("PUT", "/projects/apj/permissions", "aad", `{"userId":"avw","role":"viewer"}`, map[string]string{"If-Match": perm.etag}), 200, "")
		want(request("GET", "/assets/"+cockpit+"/versions?limit=3&cursor="+vcursor, "avw", "", nil), 400, "INVALID_CURSOR")
	})

	t.Run("archive_freezes_writes_and_keeps_reads", func(t *testing.T) {
		created := request("POST", "/projects/aarch/assets", "aed", createBody("Frozen", "", "image/png", []byte("frozen")), key(60))
		want(created, 201, "")
		frozen := created.body["assetId"].(string)
		want(request("POST", "/projects/aarch/archive", "aad", "", key(61)), 200, "")
		want(request("POST", "/projects/aarch/assets", "aad", createBody("Late", "", "image/png", []byte("late")), key(62)), 409, "ARCHIVED")
		want(request("POST", "/assets/"+frozen+"/versions", "aad", replaceBody("image/png", []byte("late")), key(63)), 409, "ARCHIVED")
		current := request("GET", "/assets/"+frozen, "aad", "", nil)
		want(current, 200, "")
		want(request("PATCH", "/assets/"+frozen, "aad", `{"name":"Late"}`, map[string]string{"If-Match": current.etag}), 409, "ARCHIVED")
		// Non-editors are denied before the archive state is disclosed.
		want(request("POST", "/assets/"+frozen+"/versions", "avw", replaceBody("image/png", []byte("late")), key(64)), 404, "NOT_FOUND")
		want(request("GET", "/assets/"+frozen+"/versions/1/content", "aed", "", nil), 200, "")
		want(request("GET", "/projects/aarch/assets", "aed", "", nil), 200, "")
		// A replay of the earlier success is also refused once archived.
		want(request("POST", "/projects/aarch/assets", "aed", createBody("Frozen", "", "image/png", []byte("frozen")), key(60)), 409, "ARCHIVED")
		if count("SELECT count(*) FROM assets WHERE project_id='aarch'") != 1 || count("SELECT count(*) FROM asset_versions WHERE asset_id=$1", frozen) != 1 {
			t.Fatal("archived Project accepted asset writes")
		}
	})

	t.Run("storage_and_database_failure_recovery", func(t *testing.T) {
		// Object store rejects the write (the bucket does not exist): 503 with
		// no identity, version or replay record; the key is not consumed.
		missing := storeConfig
		missing.Bucket = "docfabric-absent-" + strings.ToLower(hex.EncodeToString([]byte(fmt.Sprint(time.Now().UnixNano()))))[:12]
		broken := newHTTP(core.NewWithStorage(pool, storage.New(missing)))
		body := createBody("Recovered", "", "image/png", []byte("recovered bytes"))
		before := count("SELECT count(*) FROM assets")
		want(requestOn(broken, "POST", "/projects/apj/assets", "aed", body, key(70)), 503, "STORAGE_UNAVAILABLE")
		if count("SELECT count(*) FROM assets") != before || count("SELECT count(*) FROM asset_create_requests WHERE request_key=$1", key(70)["Idempotency-Key"]) != 0 {
			t.Fatal("storage failure left pseudo-success metadata")
		}
		retried := request("POST", "/projects/apj/assets", "aed", body, key(70))
		want(retried, 201, "")
		recovered := retried.body["assetId"].(string)
		want(requestOn(broken, "POST", "/assets/"+recovered+"/versions", "aed", replaceBody("image/png", []byte("v2")), key(71)), 503, "STORAGE_UNAVAILABLE")
		if count("SELECT count(*) FROM asset_versions WHERE asset_id=$1", recovered) != 1 {
			t.Fatal("storage failure left a version row")
		}
		want(requestOn(broken, "GET", "/assets/"+recovered+"/versions/1/content", "aed", "", nil), 503, "STORAGE_UNAVAILABLE")
		want(requestOn(broken, "GET", "/assets/"+recovered+"/versions/1", "aed", "", nil), 200, "")

		// Database failure after the object was written: the transaction rolls
		// back, no metadata is visible and the new object is removed again.
		exec(`CREATE FUNCTION asset_test_fail_after_put() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.request_key LIKE 'asset-fail-%' THEN RAISE EXCEPTION 'injected failure after object write'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER asset_test_fail_version BEFORE INSERT ON asset_version_create_requests FOR EACH ROW EXECUTE FUNCTION asset_test_fail_after_put();
 CREATE TRIGGER asset_test_fail_create BEFORE INSERT ON asset_create_requests FOR EACH ROW EXECUTE FUNCTION asset_test_fail_after_put();`)
		v2 := []byte("recovered v2 after injected failure")
		expectedKey := storeConfig.Prefix + "projects/apj/assets/" + recovered + "/2-" + digest(v2)
		failed := request("POST", "/assets/"+recovered+"/versions", "aed", replaceBody("image/png", v2), map[string]string{"Idempotency-Key": "asset-fail-000000000001"})
		want(failed, 500, "INTERNAL_ERROR")
		if count("SELECT count(*) FROM asset_versions WHERE asset_id=$1", recovered) != 1 {
			t.Fatal("failed commit left a version row")
		}
		if err := store.Head(ctx, expectedKey); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("object written before the failed commit was not removed: %v", err)
		}
		before = count("SELECT count(*) FROM assets")
		want(request("POST", "/projects/apj/assets", "aed", createBody("Never", "", "image/png", []byte("never")), map[string]string{"Idempotency-Key": "asset-fail-000000000002"}), 500, "INTERNAL_ERROR")
		if count("SELECT count(*) FROM assets") != before || count("SELECT count(*) FROM assets WHERE name='Never'") != 0 {
			t.Fatal("failed commit left an identity")
		}
		exec("DROP TRIGGER asset_test_fail_version ON asset_version_create_requests; DROP TRIGGER asset_test_fail_create ON asset_create_requests; DROP FUNCTION asset_test_fail_after_put()")
		// The same key and intent succeed once the failure is gone.
		retry := request("POST", "/assets/"+recovered+"/versions", "aed", replaceBody("image/png", v2), map[string]string{"Idempotency-Key": "asset-fail-000000000001"})
		want(retry, 201, "")
		if err := store.Head(ctx, expectedKey); err != nil {
			t.Fatalf("retried version object missing: %v", err)
		}

		// Integrity: bytes that differ from the committed metadata are never
		// served; a missing object is a storage failure, not a silent fallback.
		storedKey := objectKey(recovered, 2)
		if err := store.Put(ctx, storedKey, []byte("tampered"), "image/png"); err != nil {
			t.Fatal(err)
		}
		want(request("GET", "/assets/"+recovered+"/versions/2/content", "aed", "", nil), 500, "INTERNAL_ERROR")
		if err := store.Delete(ctx, storedKey); err != nil {
			t.Fatal(err)
		}
		want(request("GET", "/assets/"+recovered+"/versions/2/content", "aed", "", nil), 503, "STORAGE_UNAVAILABLE")
		if err := store.Put(ctx, storedKey, v2, "image/png"); err != nil {
			t.Fatal(err)
		}
		restored := request("GET", "/assets/"+recovered+"/versions/2/content", "aed", "", nil)
		want(restored, 200, "")
		if restored.body["sha256"] != digest(v2) {
			t.Fatalf("restored digest wrong: %s", restored.raw)
		}
		// Core change notifications are private invalidations, not Site work.
		if count("SELECT count(*) FROM outbox_events WHERE event_type <> 'core.change.v1'") != 0 {
			t.Fatal("asset operations enqueued publication work")
		}
		// Publication snapshot storage arrives with P3-T005; asset operations
		// must never write into it.
		if count("SELECT count(*) FROM publications") != 0 {
			t.Fatal("asset operations created publication snapshots")
		}
	})
}
