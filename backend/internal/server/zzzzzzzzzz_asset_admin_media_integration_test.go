package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

// TestAssetAdminMediaIntegration exercises the P2-T040 strict console upload
// mode against real PostgreSQL, real object storage and HTTP. The generic
// contract stays unchanged, and rejected content writes neither an object nor
// metadata.
func TestAssetAdminMediaIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable PostgreSQL + RustFS + HTTP")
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
	exec(`INSERT INTO organizations(id,name) VALUES('am-org','Admin Media');
 INSERT INTO users(id,display_name) VALUES ('am-admin','Admin'),('am-viewer','Viewer');
 INSERT INTO organization_memberships VALUES ('am-org','am-admin','administrator'),('am-org','am-viewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
 VALUES ('am-project','am-org','Admin Media','en','am0');
 INSERT INTO project_memberships VALUES ('am-project','am-admin','administrator'),('am-project','am-viewer','viewer');`)
	tokens := map[string]string{}
	for _, user := range []string{"am-admin", "am-viewer"} {
		token := "asset-admin-media-" + user + strings.Repeat("m", 40)
		tokens[user] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')",
			hex.EncodeToString(sum[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
	defer server.Close()
	client := &http.Client{Timeout: 30 * time.Second}

	request := func(user, method, path, key string, body any, status int) (map[string]any, map[string]string) {
		t.Helper()
		encoded := []byte("")
		if body != nil {
			encoded, err = json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
		}
		req, err := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(encoded))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+tokens[user])
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			for len(key) < 16 {
				key += "_"
			}
			req.Header.Set("Idempotency-Key", key)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		var decoded map[string]any
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &decoded); err != nil {
				t.Fatalf("decode response %s: %v", raw, err)
			}
		}
		if res.StatusCode != status {
			t.Fatalf("%s %s: expected %d, got %d %s (key=%q)", method, path, status, res.StatusCode, raw, key)
		}
		return decoded, map[string]string{"etag": res.Header.Get("ETag")}
	}

	png := mustDecodeAssetBase64(t, "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg==")
	jpegBytes := func() []byte {
		source := image.NewRGBA(image.Rect(0, 0, 4, 4))
		source.Set(0, 0, color.RGBA{G: 255, A: 255})
		var buffer bytes.Buffer
		if err := jpeg.Encode(&buffer, source, nil); err != nil {
			t.Fatal(err)
		}
		return buffer.Bytes()
	}()
	svg := []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10"/></svg>`)
	pdf := []byte("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
	text := []byte("definitely not an image")

	create := func(name, mediaType string, content []byte, validation any, key string, status int) (map[string]any, map[string]string) {
		body := map[string]any{
			"name":      name,
			"mediaType": mediaType,
			"content":   base64.StdEncoding.EncodeToString(content),
		}
		if validation != nil {
			body["validation"] = validation
		}
		return request("am-admin", "POST", "/projects/am-project/assets", key, body, status)
	}
	assertIssue := func(body map[string]any, pointer, code string) {
		t.Helper()
		if body["code"] != "VALIDATION_FAILED" {
			t.Fatalf("expected VALIDATION_FAILED, got %v", body)
		}
		issues, ok := body["errors"].([]any)
		if !ok || len(issues) != 1 {
			t.Fatalf("errors = %#v", body["errors"])
		}
		issue, _ := issues[0].(map[string]any)
		if issue["pointer"] != pointer || issue["code"] != code {
			t.Fatalf("issue = %#v, want %s %s", issue, pointer, code)
		}
	}

	// The five documented management types are accepted in strict mode.
	for _, tc := range []struct {
		name, mediaType string
		content         []byte
	}{
		{"console.png", "image/png", png},
		{"console.jpg", "image/jpeg", jpegBytes},
		{"console.webp", "image/webp", mustDecodeAssetBase64(t, "UklGRjgAAABXRUJQVlA4ICwAAABwAQCdASoBAAEAAgA0JaACdAFAAAD+7/3DBskU3I/+5wP/9sn//2yf+pAAAA==")},
		{"console.svg", "image/svg+xml", svg},
		{"console.pdf", "application/pdf", pdf},
	} {
		created, _ := create(tc.name, tc.mediaType, tc.content, "adminMedia", "am-"+strings.ReplaceAll(tc.name, ".", "-")+"-key", 201)
		if created["name"] != tc.name || created["currentVersion"] != float64(1) {
			t.Fatalf("created = %#v", created)
		}
	}
	if n := count("SELECT count(*) FROM assets WHERE project_id='am-project'"); n != 5 {
		t.Fatalf("valid strict uploads = %d, want 5", n)
	}

	// Rejected strict uploads write nothing.
	mismatch, _ := create("mismatch.png", "image/png", jpegBytes, "adminMedia", "am-mismatch", 422)
	assertIssue(mismatch, "/content", "media_type_mismatch")
	unsupported, _ := create("text.png", "image/png", text, "adminMedia", "am-unsupported", 422)
	assertIssue(unsupported, "/content", "unsupported_media_type")
	declaredOther, _ := create("other.txt", "text/plain", text, "adminMedia", "am-declared", 422)
	assertIssue(declaredOther, "/mediaType", "unsupported_media_type")
	corrupt, _ := create("broken.png", "image/png", png[:24], "adminMedia", "am-corrupt", 422)
	assertIssue(corrupt, "/content", "content_corrupt")
	multipleRoots, _ := create("broken.svg", "image/svg+xml", []byte("<svg/><html/>"), "adminMedia", "am-multiple-roots", 422)
	assertIssue(multipleRoots, "/content", "content_corrupt")
	unknown, _ := create("unknown-mode.png", "image/png", png, "legacy", "am-unknown-mode", 422)
	assertIssue(unknown, "/validation", "invalid")
	if n := count("SELECT count(*) FROM assets WHERE project_id='am-project'"); n != 5 {
		t.Fatalf("rejected strict uploads wrote metadata: %d assets", n)
	}
	var rejectedObjects int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM asset_versions WHERE byte_size > 1024 AND media_type NOT IN ('image/png','image/jpeg','image/webp','image/svg+xml','application/pdf')`).Scan(&rejectedObjects); err != nil {
		t.Fatal(err)
	}
	if rejectedObjects != 0 {
		t.Fatalf("rejected uploads left versions: %d", rejectedObjects)
	}

	// The legacy generic contract still accepts the old mismatch; no older
	// client is broken by the strict console mode.
	legacy, _ := create("legacy.png", "image/png", jpegBytes, nil, "am-legacy", 201)
	legacyID, _ := legacy["assetId"].(string)
	if legacyID == "" {
		t.Fatalf("legacy create = %#v", legacy)
	}

	// A viewer cannot upload even in strict mode.
	viewerBody := map[string]any{
		"name":       "viewer.png",
		"mediaType":  "image/png",
		"content":    base64.StdEncoding.EncodeToString(png),
		"validation": "adminMedia",
	}
	request("am-viewer", "POST", "/projects/am-project/assets", "am-viewer", viewerBody, 403)

	// Replay with the same key and body returns the original identity; a
	// retry therefore cannot create a duplicate Asset.
	first, _ := create("retry.png", "image/png", png, "adminMedia", "am-retry-key", 201)
	second, _ := create("retry.png", "image/png", png, "adminMedia", "am-retry-key", 201)
	if first["assetId"] != second["assetId"] {
		t.Fatalf("retry created a second Asset: %v vs %v", first["assetId"], second["assetId"])
	}
	if n := count("SELECT count(*) FROM assets WHERE name='retry.png'"); n != 1 {
		t.Fatalf("retry rows = %d, want 1", n)
	}

	// Replacement uses the same strict mode and appends exactly one version.
	replaced, _ := request("am-admin", "POST", "/assets/"+legacyID+"/versions", "am-replace", map[string]any{
		"mediaType":  "image/jpeg",
		"content":    base64.StdEncoding.EncodeToString(jpegBytes),
		"validation": "adminMedia",
	}, 201)
	if replaced["version"] != float64(2) || replaced["mediaType"] != "image/jpeg" {
		t.Fatalf("replacement = %#v", replaced)
	}
	badReplace, _ := request("am-admin", "POST", "/assets/"+legacyID+"/versions", "am-replace-bad", map[string]any{
		"mediaType":  "image/png",
		"content":    base64.StdEncoding.EncodeToString(jpegBytes),
		"validation": "adminMedia",
	}, 422)
	assertIssue(badReplace, "/content", "media_type_mismatch")
	if n := count("SELECT count(*) FROM asset_versions WHERE asset_id=$1", legacyID); n != 2 {
		t.Fatalf("rejected replacement wrote a version: %d", n)
	}
}

func mustDecodeAssetBase64(t *testing.T, value string) []byte {
	t.Helper()
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		t.Fatal(err)
	}
	return decoded
}
