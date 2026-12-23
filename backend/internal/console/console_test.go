package console

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

// builtTree is a minimal stand-in for a Vite production build: a hashed
// bundle under assets/ plus the entry document.
func builtTree() fstest.MapFS {
	return fstest.MapFS{
		"index.html": {Data: []byte(`<!doctype html><script type="module" src="/admin/assets/index-abc123.js"></script>`)},
		"assets/index-abc123.js": {
			Data: []byte("console.log('docfabric admin');"),
		},
		"assets/index-abc123.css": {
			Data: []byte("body{color:#111}"),
		},
		"assets/inter-latin-400-normal-abc.woff2": {
			Data: []byte("wOF2"),
		},
	}
}

func get(t *testing.T, handler http.Handler, method, target string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, target, nil)
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func TestPlaceholderStateExplainsMissingBuild(t *testing.T) {
	handler := NewHandler(fstest.MapFS{})

	index := get(t, handler, http.MethodGet, "/admin/", nil)
	if index.Code != http.StatusOK {
		t.Fatalf("index status = %d, want 200", index.Code)
	}
	if got := index.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("index cache-control = %q, want no-store", got)
	}
	if contentType := index.Header().Get("Content-Type"); !strings.HasPrefix(contentType, "text/html") {
		t.Errorf("index content-type = %q, want text/html", contentType)
	}
	if body := index.Body.String(); !strings.Contains(body, "pnpm console:embed") {
		t.Errorf("placeholder body = %q, want the build hint", body)
	}

	// Unbuilt binaries must not pretend an asset exists; unknown paths take the
	// same placeholder answer as the entry point.
	asset := get(t, handler, http.MethodGet, "/admin/assets/index-abc123.js", nil)
	if asset.Code != http.StatusOK || !strings.Contains(asset.Body.String(), "pnpm console:embed") {
		t.Errorf("placeholder asset status %d body %q, want the placeholder page", asset.Code, asset.Body.String())
	}
}

func TestEmbeddedHandlerServesEntryDocument(t *testing.T) {
	// The binary compiled from this repository may or may not carry a build,
	// depending on whether `pnpm console:embed` ran. Either way /admin/ must
	// answer with the entry document and never cache it.
	recorder := get(t, Handler(), http.MethodGet, "/admin/", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("cache-control = %q, want no-store", got)
	}
}

func TestAdminWithoutTrailingSlashRedirects(t *testing.T) {
	recorder := get(t, NewHandler(builtTree()), http.MethodGet, "/admin", nil)
	if recorder.Code != http.StatusSeeOther {
		t.Fatalf("status = %d, want 303", recorder.Code)
	}
	if location := recorder.Header().Get("Location"); location != "/admin/" {
		t.Errorf("location = %q, want /admin/", location)
	}
}

func TestBuiltStateServesIndexAndHashedAssets(t *testing.T) {
	handler := NewHandler(builtTree())

	index := get(t, handler, http.MethodGet, "/admin/", nil)
	if index.Code != http.StatusOK {
		t.Fatalf("index status = %d, want 200", index.Code)
	}
	if got := index.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("index cache-control = %q, want no-store", got)
	}
	if !strings.Contains(index.Body.String(), `src="/admin/assets/index-abc123.js"`) {
		t.Errorf("index body = %q, want the built entry document", index.Body.String())
	}

	for _, target := range []string{
		"/admin/assets/index-abc123.js",
		"/admin/assets/index-abc123.css",
		"/admin/assets/inter-latin-400-normal-abc.woff2",
	} {
		asset := get(t, handler, http.MethodGet, target, nil)
		if asset.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", target, asset.Code)
		}
		if got := asset.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
			t.Errorf("%s cache-control = %q, want immutable", target, got)
		}
		if asset.Header().Get("ETag") == "" {
			t.Errorf("%s has no ETag", target)
		}
	}

	js := get(t, handler, http.MethodGet, "/admin/assets/index-abc123.js", nil)
	if contentType := js.Header().Get("Content-Type"); !strings.HasPrefix(contentType, "text/javascript") {
		t.Errorf("js content-type = %q, want text/javascript", contentType)
	}
}

func TestHashedAssetHonorsIfNoneMatch(t *testing.T) {
	handler := NewHandler(builtTree())
	first := get(t, handler, http.MethodGet, "/admin/assets/index-abc123.js", nil)
	etag := first.Header().Get("ETag")
	if etag == "" {
		t.Fatal("first response has no ETag")
	}
	second := get(t, handler, http.MethodGet, "/admin/assets/index-abc123.js", map[string]string{"If-None-Match": etag})
	if second.Code != http.StatusNotModified {
		t.Fatalf("status = %d, want 304", second.Code)
	}
	if second.Body.Len() != 0 {
		t.Errorf("304 body = %q, want empty", second.Body.String())
	}
}

func TestHeadReturnsHeadersWithoutBody(t *testing.T) {
	recorder := get(t, NewHandler(builtTree()), http.MethodHead, "/admin/assets/index-abc123.js", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	if recorder.Body.Len() != 0 {
		t.Errorf("HEAD body = %q, want empty", recorder.Body.String())
	}
}

func TestUnknownPathsFallBackToIndex(t *testing.T) {
	handler := NewHandler(builtTree())
	for _, target := range []string{
		"/admin/org/project/deep-link",
		"/admin/assets/missing-bundle.js",
		"/admin/index.html",
	} {
		recorder := get(t, handler, http.MethodGet, target, nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", target, recorder.Code)
		}
		if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s cache-control = %q, want no-store", target, got)
		}
		if !strings.Contains(recorder.Body.String(), "<!doctype html>") {
			t.Errorf("%s body = %q, want index.html", target, recorder.Body.String())
		}
	}
}

func TestPathTraversalAndHiddenNamesNeverServeFiles(t *testing.T) {
	root := t.TempDir()
	dist := filepath.Join(root, "dist")
	if err := os.MkdirAll(filepath.Join(dist, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dist, "index.html"), []byte("<!doctype html>index"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dist, ".gitignore"), []byte("TOP-SECRET-MARKER"), 0o644); err != nil {
		t.Fatal(err)
	}
	// A file next to dist/ must stay unreachable no matter how the request
	// path is encoded.
	if err := os.WriteFile(filepath.Join(root, "secret.txt"), []byte("TOP-SECRET-MARKER"), 0o644); err != nil {
		t.Fatal(err)
	}
	handler := NewHandler(os.DirFS(dist))

	for _, target := range []string{
		"/admin/../secret.txt",
		"/admin/%2e%2e/secret.txt",
		"/admin/.gitignore",
		"/admin/assets/../../secret.txt",
		"/admin/assets/%2e%2e/%2e%2e/secret.txt",
	} {
		recorder := get(t, handler, http.MethodGet, target, nil)
		body := recorder.Body.String()
		if strings.Contains(body, "TOP-SECRET-MARKER") {
			t.Fatalf("%s leaked content outside the console tree: %q", target, body)
		}
		if recorder.Code != http.StatusOK || !strings.Contains(body, "<!doctype html>") {
			t.Errorf("%s status %d body %q, want the SPA fallback", target, recorder.Code, body)
		}
	}
}

func TestEmbeddedTreeIsAlwaysServiceable(t *testing.T) {
	dist, err := fs.Sub(embedded, "dist")
	if err != nil {
		t.Fatalf("embedded dist: %v", err)
	}
	if _, err := fs.Stat(dist, ".gitignore"); err != nil {
		t.Errorf("tracked dist marker missing from the embedded tree: %v", err)
	}
}

func TestPdfjsRuntimeAssetContentTypes(t *testing.T) {
	handler := NewHandler(fstest.MapFS{
		"index.html":                          {Data: []byte(`<!doctype html>`)},
		"pdfjs/pdf.worker.min.mjs":            {Data: []byte("export {};")},
		"pdfjs/wasm/openjpeg.wasm":            {Data: []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}},
		"pdfjs/cmaps/Adobe-GB1-UCS2.bcmap":    {Data: []byte("bcmap")},
		"pdfjs/standard_fonts/FoxitFixed.pfb": {Data: []byte("pfb")},
	})

	cases := []struct {
		path string
		want string
	}{
		{"/admin/pdfjs/pdf.worker.min.mjs", "text/javascript; charset=utf-8"},
		{"/admin/pdfjs/wasm/openjpeg.wasm", "application/wasm"},
		{"/admin/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap", "application/octet-stream"},
		{"/admin/pdfjs/standard_fonts/FoxitFixed.pfb", "application/octet-stream"},
	}

	for _, tc := range cases {
		rec := get(t, handler, http.MethodGet, tc.path, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", tc.path, rec.Code)
		}
		if got := rec.Header().Get("Content-Type"); got != tc.want {
			t.Errorf("%s Content-Type = %q, want %q", tc.path, got, tc.want)
		}
	}
}
