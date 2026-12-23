// Package console embeds the production admin-web build and serves it
// same-origin from docfabric-server under /admin/ (P3-T028 / ADR-054).
//
// The repository tracks only a marker file inside dist/, so a bare
// `go build ./...` never depends on a frontend build. `pnpm console:embed`
// rebuilds apps/admin-web with the /admin/ base and copies the artifacts into
// dist/; the same handler then serves the real single-page app. Without that
// build the handler answers with a self-contained placeholder page.
package console

import (
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"
)

// Prefix is the URL prefix the embedded console is mounted under.
const Prefix = "/admin/"

//go:embed all:dist
var embedded embed.FS

// contentTypes fixes the MIME types the Vite build emits. ServeContent only
// sniffs when the type is absent, so these win over host-specific mime.types.
var contentTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        "application/json",
	".map":         "application/json",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".gif":         "image/gif",
	".webp":        "image/webp",
	".ico":         "image/x-icon",
	".woff":        "font/woff",
	".woff2":       "font/woff2",
	".ttf":         "font/ttf",
	".otf":         "font/otf",
	".eot":         "application/vnd.ms-fontobject",
	".wasm":        "application/wasm",
	".bcmap":       "application/octet-stream",
	".pfb":         "application/octet-stream",
	".txt":         "text/plain; charset=utf-8",
	".webmanifest": "application/manifest+json",
}

const placeholderHTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>DocFabric Admin</title>
  </head>
  <body style="font-family: system-ui, sans-serif; margin: 4rem auto; max-width: 40rem; line-height: 1.7">
    <h1>管理端产物未嵌入</h1>
    <p>此 docfabric-server 二进制编译时没有 admin-web 生产产物。运行 <code>pnpm console:embed</code> 重新构建并同步前端产物后再编译 server。</p>
    <p>本地开发请直接使用 Vite dev server：<code>pnpm --dir apps/admin-web dev</code>（http://127.0.0.1:5173）。</p>
  </body>
</html>
`

// Handler serves the embedded admin-web build mounted at /admin/.
func Handler() http.Handler {
	dist, err := fs.Sub(embedded, "dist")
	if err != nil {
		// The embedded tree is fixed at compile time; this cannot happen for a
		// binary built from this repository.
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "admin console assets unavailable", http.StatusInternalServerError)
		})
	}
	return NewHandler(dist)
}

// Built reports whether the binary carries a real admin-web build (an
// index.html inside the embedded tree) or only the placeholder marker.
func Built() bool {
	dist, err := fs.Sub(embedded, "dist")
	if err != nil {
		return false
	}
	_, err = fs.Stat(dist, "index.html")
	return err == nil
}

// NewHandler serves an admin-web build from fsys (a dist/ tree). Tests use it
// with in-memory trees; the server uses Handler for the embedded build.
func NewHandler(fsys fs.FS) http.Handler {
	return &handler{fsys: fsys, etags: make(map[string]string)}
}

type handler struct {
	fsys fs.FS

	mu    sync.Mutex
	etags map[string]string
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// /admin without the trailing slash is redirected by the route
	// registration in internal/server; keep the same answer here so direct
	// handler use cannot serve an index at the wrong base.
	if r.URL.Path == "/admin" {
		http.Redirect(w, r, Prefix, http.StatusSeeOther)
		return
	}
	name := consolePath(r.URL.Path)
	if name == "" || name == "index.html" {
		h.serveIndex(w, r)
		return
	}
	if !h.serveFile(w, r, name) {
		// SPA fallback: unknown paths render index.html, which keeps deep
		// links working even though admin-web routes by hash.
		h.serveIndex(w, r)
	}
}

// consolePath maps a request path below /admin/ to a slash-separated name
// inside the embedded tree, or "" for the SPA entry point. Cleaning against a
// virtual root clamps ".." segments, so a request can never escape the tree;
// hidden names (the tracked .gitignore marker) are never served.
func consolePath(urlPath string) string {
	rest := strings.TrimPrefix(urlPath, Prefix)
	if rest == "" || strings.HasSuffix(rest, "/") {
		return ""
	}
	cleaned := strings.TrimPrefix(path.Clean("/"+rest), "/")
	if cleaned == "" || cleaned == "." {
		return ""
	}
	for _, segment := range strings.Split(cleaned, "/") {
		if strings.HasPrefix(segment, ".") {
			return ""
		}
	}
	return cleaned
}

func (h *handler) serveFile(w http.ResponseWriter, r *http.Request, name string) bool {
	data, err := fs.ReadFile(h.fsys, name)
	if err != nil {
		return false
	}
	w.Header().Set("Cache-Control", cacheControl(name))
	extension := strings.ToLower(path.Ext(name))
	if contentType, ok := contentTypes[extension]; ok {
		w.Header().Set("Content-Type", contentType)
	} else if guessed := mime.TypeByExtension(extension); guessed != "" {
		w.Header().Set("Content-Type", guessed)
	}
	w.Header().Set("ETag", h.etag(name, data))
	http.ServeContent(w, r, path.Base(name), time.Time{}, bytes.NewReader(data))
	return true
}

func (h *handler) serveIndex(w http.ResponseWriter, r *http.Request) {
	data, err := fs.ReadFile(h.fsys, "index.html")
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = io.WriteString(w, placeholderHTML)
		}
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("ETag", h.etag("index.html", data))
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(data))
}

// cacheControl: Vite writes content-hashed bundles under assets/, so those are
// immutable; the entry document and everything without a content hash stay
// uncached so a redeployed binary is picked up immediately.
func cacheControl(name string) string {
	if strings.HasPrefix(name, "assets/") {
		return "public, max-age=31536000, immutable"
	}
	return "no-store"
}

// etag derives a validator from the file content once per name. Embedded files
// have no modification time, so the content hash is the only stable validator.
func (h *handler) etag(name string, data []byte) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if tag, ok := h.etags[name]; ok {
		return tag
	}
	sum := sha256.Sum256(data)
	tag := `"` + hex.EncodeToString(sum[:16]) + `"`
	h.etags[name] = tag
	return tag
}
