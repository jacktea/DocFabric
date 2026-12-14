package server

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
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P3-T077/ADR-076: the bundled docfabric CLI builds are served by two
// authenticated read operations. The test runs against disposable PostgreSQL
// (pnpm core:integration) and a temporary dist directory shaped exactly like
// scripts/cli-dist.sh output.
func TestCliDownloadsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES ('clidorg','CLI Download Org');
INSERT INTO users(id,display_name) VALUES ('clidadm','CLI Admin');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ('clidorg','clidadm','administrator');`)

	// A read_only token is enough to read the inventory and download a build.
	token := "clidtok-" + strings.Repeat("y", 34)
	sum := sha256.Sum256([]byte(token))
	exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at,access_scope)
VALUES ($1,'clidadm',clock_timestamp()+interval '1 day','read_only')`, hex.EncodeToString(sum[:]))

	linuxBuild := []byte("clid-fake-linux-amd64-binary")
	windowsBuild := []byte("clid-fake-windows-arm64-binary")
	distDir := t.TempDir()
	for name, data := range map[string][]byte{
		"docfabric-linux-amd64":        linuxBuild,
		"docfabric-windows-arm64.exe":  windowsBuild,
		"VERSION":                      []byte("1.2.3\n"),
		"SHA256SUMS":                   []byte("ignored"),
		"docfabric-linux-mips64.notes": []byte("ignored"),
	} {
		if e := os.WriteFile(filepath.Join(distDir, name), data, 0o755); e != nil {
			t.Fatal(e)
		}
	}

	srv := httptest.NewServer(NewRouter(pool, core.New(pool).WithCliDist(distDir)))
	t.Cleanup(srv.Close)
	client := &http.Client{Timeout: 10 * time.Second}

	type result struct {
		status  int
		headers http.Header
		body    []byte
	}
	call := func(path, tok string) result {
		t.Helper()
		req, e := http.NewRequest("GET", srv.URL+"/api/v1"+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		if tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		return result{status: res.StatusCode, headers: res.Header, body: raw}
	}
	// Binary operations keep the raw bytes as a string; the protocol runner
	// accepts that for `format: binary` responses.
	capture := func(operation string, r result) {
		t.Helper()
		var body any
		var decoded map[string]any
		if json.Unmarshal(r.body, &decoded) == nil {
			body = decoded
		} else {
			body = string(r.body)
		}
		headers := map[string]string{
			"content-type":  r.headers.Get("Content-Type"),
			"cache-control": r.headers.Get("Cache-Control"),
		}
		for _, name := range []string{"Content-Disposition", "X-Content-Type-Options", "WWW-Authenticate"} {
			if value := r.headers.Get(name); value != "" {
				headers[strings.ToLower(name)] = value
			}
		}
		encoded, _ := json.Marshal(map[string]any{
			"operationId": operation,
			"status":      r.status,
			"input":       map[string]any{"headers": headers, "body": body},
		})
		t.Logf("LIVE_CONTRACT %s", encoded)
	}
	decode := func(operation string, r result) map[string]any {
		t.Helper()
		var body map[string]any
		if e := json.Unmarshal(r.body, &body); e != nil {
			t.Fatalf("%s (%d): %s", operation, r.status, r.body)
		}
		return body
	}

	// 1) Unauthenticated reads are rejected; the inventory never leaks.
	unauth := call("/cli/downloads", "")
	if unauth.status != 401 {
		t.Fatalf("unauthenticated list = %d %s", unauth.status, unauth.body)
	}
	capture("listCliDownloads", unauth)
	if unauthDownload := call("/cli/downloads/docfabric-linux-amd64", ""); unauthDownload.status != 401 {
		t.Fatalf("unauthenticated download = %d", unauthDownload.status)
	}

	// 2) A read_only token sees exactly the bundled, script-named builds.
	list := call("/cli/downloads", token)
	if list.status != 200 {
		t.Fatalf("list = %d %s", list.status, list.body)
	}
	capture("listCliDownloads", list)
	if got := list.headers.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("list Cache-Control = %q", got)
	}
	body := decode("listCliDownloads", list)
	if body["available"] != true || body["version"] != "1.2.3" {
		t.Fatalf("inventory header = %+v", body)
	}
	files, ok := body["files"].([]any)
	if !ok || len(files) != 2 {
		t.Fatalf("inventory files = %+v", body["files"])
	}
	want := []struct {
		fileName string
		os       string
		arch     string
		data     []byte
	}{
		{"docfabric-linux-amd64", "linux", "amd64", linuxBuild},
		{"docfabric-windows-arm64.exe", "windows", "arm64", windowsBuild},
	}
	for i, expected := range want {
		file, _ := files[i].(map[string]any)
		digest := sha256.Sum256(expected.data)
		if file["fileName"] != expected.fileName || file["os"] != expected.os || file["arch"] != expected.arch ||
			file["sha256"] != hex.EncodeToString(digest[:]) || file["size"] != float64(len(expected.data)) {
			t.Fatalf("inventory file[%d] = %+v, want %+v", i, file, expected)
		}
	}

	// 3) The download returns the exact bytes with attachment semantics.
	for _, expected := range want {
		download := call("/cli/downloads/"+expected.fileName, token)
		if download.status != 200 {
			t.Fatalf("download %s = %d %s", expected.fileName, download.status, download.body)
		}
		if string(download.body) != string(expected.data) {
			t.Fatalf("download %s bytes = %q", expected.fileName, download.body)
		}
		if got := download.headers.Get("Content-Type"); got != "application/octet-stream" {
			t.Fatalf("download Content-Type = %q", got)
		}
		if got := download.headers.Get("Content-Disposition"); got != fmt.Sprintf("attachment; filename=\"%s\"", expected.fileName) {
			t.Fatalf("download Content-Disposition = %q", got)
		}
		if got := download.headers.Get("X-Content-Type-Options"); got != "nosniff" {
			t.Fatalf("download X-Content-Type-Options = %q", got)
		}
		if got := download.headers.Get("Content-Length"); got != fmt.Sprint(len(expected.data)) {
			t.Fatalf("download Content-Length = %q", got)
		}
		capture("downloadCliBuild", download)
	}

	// 4) Anything outside the manifest is a masked 404: decoys and traversal
	// attempts cannot enumerate or escape the directory.
	for _, name := range []string{"secret.txt", "docfabric-raw-binary", "%2e%2e%2fetc%2fpasswd"} {
		miss := call("/cli/downloads/"+name, token)
		if miss.status != 404 {
			t.Fatalf("download %s = %d %s", name, miss.status, miss.body)
		}
		if strings.Contains(string(miss.body), "clid-fake") {
			t.Fatalf("404 for %s leaked build bytes", name)
		}
	}
	capture("downloadCliBuild", call("/cli/downloads/secret.txt", token))

	// 5) A deployment without the bundled directory reports unavailable
	// instead of failing, and answers 404 for every download.
	bare := httptest.NewServer(NewRouter(pool, core.New(pool)))
	t.Cleanup(bare.Close)
	bareReq, e := http.NewRequest("GET", bare.URL+"/api/v1/cli/downloads", nil)
	if e != nil {
		t.Fatal(e)
	}
	bareReq.Header.Set("Authorization", "Bearer "+token)
	bareRes, e := client.Do(bareReq)
	if e != nil {
		t.Fatal(e)
	}
	defer bareRes.Body.Close()
	bareBody, e := io.ReadAll(bareRes.Body)
	if e != nil {
		t.Fatal(e)
	}
	if bareRes.StatusCode != 200 {
		t.Fatalf("unavailable list = %d %s", bareRes.StatusCode, bareBody)
	}
	var bareList map[string]any
	if e := json.Unmarshal(bareBody, &bareList); e != nil {
		t.Fatal(e)
	}
	if bareList["available"] != false || bareList["version"] != nil {
		t.Fatalf("unavailable list = %s", bareBody)
	}
	if files, ok := bareList["files"].([]any); !ok || len(files) != 0 {
		t.Fatalf("unavailable files = %+v", bareList["files"])
	}
	bareDownload, e := http.NewRequest("GET", bare.URL+"/api/v1/cli/downloads/docfabric-linux-amd64", nil)
	if e != nil {
		t.Fatal(e)
	}
	bareDownload.Header.Set("Authorization", "Bearer "+token)
	bareDownloadRes, e := client.Do(bareDownload)
	if e != nil {
		t.Fatal(e)
	}
	defer bareDownloadRes.Body.Close()
	if bareDownloadRes.StatusCode != 404 {
		t.Fatalf("unavailable download = %d", bareDownloadRes.StatusCode)
	}

	// 6) The reads write nothing: the CLI principal gains no audit rows.
	var audits int
	if e := pool.QueryRow(ctx, `SELECT count(*)::int FROM core_change_audit WHERE actor_id='clidadm'`).Scan(&audits); e != nil {
		t.Fatal(e)
	}
	if audits != 0 {
		t.Fatalf("CLI downloads wrote %d audit rows", audits)
	}
}
