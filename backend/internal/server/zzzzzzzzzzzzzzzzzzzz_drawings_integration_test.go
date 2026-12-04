package server

import (
	"archive/zip"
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
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

type failingPutStore struct {
	inner           core.ObjectStore
	failOnSubstring string
	puts            []string
}

func (f *failingPutStore) Key(relative string) string { return f.inner.Key(relative) }
func (f *failingPutStore) Put(ctx context.Context, key string, body []byte, mediaType string) error {
	if f.failOnSubstring != "" && strings.Contains(key, f.failOnSubstring) {
		return errors.New("injected partial storage failure")
	}
	if err := f.inner.Put(ctx, key, body, mediaType); err != nil {
		return err
	}
	f.puts = append(f.puts, key)
	return nil
}
func (f *failingPutStore) Get(ctx context.Context, key string) ([]byte, error) {
	return f.inner.Get(ctx, key)
}
func (f *failingPutStore) Delete(ctx context.Context, key string) error {
	return f.inner.Delete(ctx, key)
}

func TestDrawingsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + RustFS + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	storeCfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatalf("object storage environment: %v", err)
	}
	store := storage.New(storeCfg)
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatalf("object storage bucket: %v", err)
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
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}

	exec(`INSERT INTO organizations(id,name) VALUES('drwo','Drawing Org'),('drwx','Foreign Drawing Org');
 INSERT INTO users(id,display_name) VALUES
  ('drwad','Drawing Admin'),('drwed','Drawing Editor'),('drwrv','Drawing Reviewer'),
  ('drwvw','Drawing Viewer'),('drwout','Outsider'),('drwfx','Foreign Admin');
 INSERT INTO organization_memberships VALUES
  ('drwo','drwad','administrator'),('drwo','drwed','editor'),('drwo','drwrv','reviewer'),
  ('drwo','drwvw','viewer'),('drwo','drwout','viewer'),('drwx','drwfx','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('drwpj','drwo','Drawing Project','en','dm0'),
  ('drwarch','drwo','Archived Drawing Project','en','dm0'),
  ('drwfxpj','drwx','Foreign Drawing Project','en','dm0');
 INSERT INTO project_memberships VALUES
  ('drwpj','drwad','administrator'),('drwpj','drwed','editor'),('drwpj','drwrv','reviewer'),('drwpj','drwvw','viewer'),
  ('drwarch','drwad','administrator'),('drwarch','drwed','editor'),('drwarch','drwvw','viewer'),
  ('drwfxpj','drwfx','administrator');`)

	tokens := map[string]string{}
	for _, user := range []string{"drwad", "drwed", "drwrv", "drwvw", "drwout", "drwfx"} {
		token := "drawing-" + user + strings.Repeat("z", 38)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(h[:]), user)
	}

	newHTTP := func(api *core.API) *httptest.Server {
		s := httptest.NewServer(NewRouter(pool, api, store))
		t.Cleanup(s.Close)
		return s
	}
	active := newHTTP(core.NewWithStorage(pool, store))
	client := &http.Client{Timeout: 60 * time.Second}

	type rawResult struct {
		status  int
		raw     []byte
		body    map[string]any
		headers http.Header
		etag    string
	}
	doReq := func(server *httptest.Server, method, path, user, body string, headers map[string]string, captureOp string) rawResult {
		t.Helper()
		var reader io.Reader
		if body != "" {
			reader = bytes.NewBufferString(body)
		}
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, reader)
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		raw, e := io.ReadAll(resp.Body)
		if e != nil {
			t.Fatal(e)
		}
		var decoded map[string]any
		_ = json.Unmarshal(raw, &decoded)
		if captureOp != "" && resp.StatusCode != 500 {
			h := map[string]string{
				"content-type":  resp.Header.Get("Content-Type"),
				"cache-control": resp.Header.Get("Cache-Control"),
			}
			if v := resp.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			if v := resp.Header.Get("X-Content-Type-Options"); v != "" {
				h["x-content-type-options"] = v
			}
			if v := resp.Header.Get("Content-Security-Policy"); v != "" {
				h["content-security-policy"] = v
			}
			if v := resp.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			var captureBody any = decoded
			if captureOp == "getDrawingRevisionSvg" && resp.StatusCode == 200 {
				captureBody = base64.StdEncoding.EncodeToString(raw)
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": captureOp,
				"status":      resp.StatusCode,
				"input":       map[string]any{"headers": h, "body": captureBody},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return rawResult{
			status:  resp.StatusCode,
			raw:     raw,
			body:    decoded,
			headers: resp.Header.Clone(),
			etag:    resp.Header.Get("ETag"),
		}
	}

	samplePNG := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII="
	schemaV1 := `{"schemaVersion":1,"elements":[{"visualId":"n1","text":{"value":"Gateway"}},{"visualId":"n2","label":"Billing DB"}],"edges":[{"edgeId":"e1","labels":[{"text":{"value":"gRPC"}}]}]}`
	svgV1 := `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#ffffff"/><text x="20" y="40">v1</text></svg>`
	schemaV2 := `{"schemaVersion":1,"elements":[{"visualId":"n1","text":{"value":"Gateway v2"}}],"edges":[]}`
	svgV2 := `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240"><rect width="400" height="240" fill="#f8fafc"/><text x="20" y="40">v2</text></svg>`

	makeBody := func(title, schema, svg string, png any, w, h int) string {
		b, _ := json.Marshal(map[string]any{
			"title":      title,
			"schemaJson": schema,
			"svgContent": svg,
			"pngBase64":  png,
			"widthPx":    w,
			"heightPx":   h,
		})
		return string(b)
	}

	// 1. Create drawing v1 with all three artifacts (schema + svg + png)
	createBody1 := makeBody("System Topology", schemaV1, svgV1, samplePNG, 320, 180)
	res := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", createBody1, map[string]string{"Idempotency-Key": "drw-create-key-0001"}, "createProjectDrawing")
	if res.status != 201 {
		t.Fatalf("createProjectDrawing = %d %s", res.status, res.raw)
	}
	drwID := res.body["drawingId"].(string)
	if !strings.HasPrefix(drwID, "drw_") || int(res.body["version"].(float64)) != 1 || res.body["hasPng"] != true {
		t.Fatalf("unexpected createProjectDrawing response: %s", res.raw)
	}

	// Verify DB extracted_text, audit outbox_events, and all 3 objects in real RustFS
	if got := scalar("SELECT extracted_text FROM drawing_revisions WHERE drawing_id=$1 AND version=1", drwID); got != "Gateway Billing DB gRPC" {
		t.Fatalf("extracted_text = %q", got)
	}
	if count("SELECT count(*) FROM outbox_events WHERE project_id='drwpj' AND event_type='drawing.revision.v1' AND aggregate_id=$1 AND processed_at IS NOT NULL", drwID) != 1 {
		t.Fatalf("missing immutable drawing audit outbox event for %s", drwID)
	}
	var sKey, svgKey, pngKey string
	if err := pool.QueryRow(ctx, "SELECT schema_object_key, svg_object_key, png_object_key FROM drawing_revisions WHERE drawing_id=$1 AND version=1", drwID).Scan(&sKey, &svgKey, &pngKey); err != nil {
		t.Fatal(err)
	}
	if gotSchema, err := store.Get(ctx, sKey); err != nil || string(gotSchema) != schemaV1 {
		t.Fatalf("RustFS schema mismatch: err=%v got=%q", err, gotSchema)
	}
	if gotSvg, err := store.Get(ctx, svgKey); err != nil || string(gotSvg) != svgV1 {
		t.Fatalf("RustFS svg mismatch: err=%v got=%q", err, gotSvg)
	}
	expectedPng, _ := base64.StdEncoding.DecodeString(samplePNG)
	if gotPng, err := store.Get(ctx, pngKey); err != nil || !bytes.Equal(gotPng, expectedPng) {
		t.Fatalf("RustFS png mismatch: err=%v len=%d", err, len(gotPng))
	}

	// 2. Idempotency replay & key reuse conflict on createProjectDrawing
	replay := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", createBody1, map[string]string{"Idempotency-Key": "drw-create-key-0001"}, "createProjectDrawing")
	if replay.status != 201 || replay.body["drawingId"] != drwID || count("SELECT count(*) FROM drawings WHERE project_id='drwpj'") != 1 {
		t.Fatalf("idempotent replay failed: status=%d body=%s", replay.status, replay.raw)
	}
	conflict := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", makeBody("Other", schemaV1, svgV1, nil, 320, 180), map[string]string{"Idempotency-Key": "drw-create-key-0001"}, "createProjectDrawing")
	if conflict.status != 409 || conflict.body["code"] != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("expected 409 IDEMPOTENCY_KEY_REUSED, got %d %s", conflict.status, conflict.raw)
	}

	// 3. Read metadata, SVG (with strict security headers), and Schema as viewer
	meta := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1", drwID), "drwvw", "", nil, "getDrawingRevision")
	if meta.status != 200 || meta.body["drawingId"] != drwID || meta.headers.Get("Cache-Control") != "no-store" {
		t.Fatalf("getDrawingRevision = %d %s", meta.status, meta.raw)
	}
	svgRes := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1/svg", drwID), "drwvw", "", nil, "getDrawingRevisionSvg")
	if svgRes.status != 200 || string(svgRes.raw) != svgV1 {
		t.Fatalf("getDrawingRevisionSvg = %d %s", svgRes.status, svgRes.raw)
	}
	if svgRes.headers.Get("Content-Type") != "image/svg+xml" ||
		svgRes.headers.Get("X-Content-Type-Options") != "nosniff" ||
		svgRes.headers.Get("Content-Security-Policy") != "sandbox" ||
		svgRes.headers.Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Fatalf("unexpected SVG security/cache headers: %#v", svgRes.headers)
	}
	schemaRes := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1/schema", drwID), "drwvw", "", nil, "getDrawingRevisionSchema")
	if schemaRes.status != 200 || schemaRes.body["schemaJson"] != schemaV1 {
		t.Fatalf("getDrawingRevisionSchema = %d %s", schemaRes.status, schemaRes.raw)
	}

	// 4. Append revision v2 (reviewer, pngBase64=null) + idempotent replay/conflict
	revBody2 := makeBody("System Topology v2", schemaV2, svgV2, nil, 400, 240)
	rev2 := doReq(active, "POST", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions", drwID), "drwrv", revBody2, map[string]string{"Idempotency-Key": "drw-rev-key-0002"}, "createDrawingRevision")
	if rev2.status != 201 || int(rev2.body["version"].(float64)) != 2 || rev2.body["hasPng"] != false {
		t.Fatalf("createDrawingRevision v2 = %d %s", rev2.status, rev2.raw)
	}
	rev2Replay := doReq(active, "POST", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions", drwID), "drwrv", revBody2, map[string]string{"Idempotency-Key": "drw-rev-key-0002"}, "createDrawingRevision")
	if rev2Replay.status != 201 || int(rev2Replay.body["version"].(float64)) != 2 {
		t.Fatalf("createDrawingRevision replay = %d %s", rev2Replay.status, rev2Replay.raw)
	}
	rev2Conflict := doReq(active, "POST", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions", drwID), "drwrv", makeBody("Conflict", schemaV2, svgV2, nil, 400, 240), map[string]string{"Idempotency-Key": "drw-rev-key-0002"}, "createDrawingRevision")
	if rev2Conflict.status != 409 || rev2Conflict.body["code"] != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("createDrawingRevision conflict = %d %s", rev2Conflict.status, rev2Conflict.raw)
	}
	// Verify v1 SVG remains untouched
	svgV1After := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1/svg", drwID), "drwvw", "", nil, "")
	if svgV1After.status != 200 || string(svgV1After.raw) != svgV1 {
		t.Fatalf("v1 SVG altered after v2 creation: %d", svgV1After.status)
	}

	// 5. Concurrent revision appends serialize strictly via FOR UPDATE -> versions 3,4,5,6
	var wg sync.WaitGroup
	concVersions := make(chan int, 4)
	for i := range 4 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			r := doReq(active, "POST", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions", drwID), "drwed",
				makeBody("Concurrent", schemaV2, svgV2, nil, 400, 240),
				map[string]string{"Idempotency-Key": fmt.Sprintf("drw-conc-key-000%d", idx+10)}, "")
			if r.status != 201 {
				t.Errorf("concurrent rev %d failed: %d %s", idx, r.status, r.raw)
				return
			}
			concVersions <- int(r.body["version"].(float64))
		}(i)
	}
	wg.Wait()
	close(concVersions)
	seenConc := map[int]bool{}
	for v := range concVersions {
		seenConc[v] = true
	}
	for expected := 3; expected <= 6; expected++ {
		if !seenConc[expected] {
			t.Fatalf("missing monotonic concurrent version %d in %v", expected, seenConc)
		}
	}
	if scalar("SELECT current_version::text FROM drawings WHERE id=$1", drwID) != "6" {
		t.Fatalf("current_version != 6")
	}

	// 6. Security, Schema, Size Ceiling, Roles, 404 Masking, Archived 409, and 503 + Rollback
	if r := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", makeBody("BadSchema", `{"schemaVersion":2}`, svgV1, nil, 100, 100), map[string]string{"Idempotency-Key": "drw-bad-schema-001"}, "createProjectDrawing"); r.status != 422 || r.body["code"] != "DRAWING_SCHEMA_INVALID" {
		t.Fatalf("expected 422 DRAWING_SCHEMA_INVALID, got %d %s", r.status, r.raw)
	}
	if r := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", makeBody("BadSVG", schemaV1, `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`, nil, 100, 100), map[string]string{"Idempotency-Key": "drw-bad-svg-001"}, "createProjectDrawing"); r.status != 422 || r.body["code"] != "DRAWING_SVG_UNSAFE" {
		t.Fatalf("expected 422 DRAWING_SVG_UNSAFE, got %d %s", r.status, r.raw)
	}
	oversizedSchema := `{"schemaVersion":1,"elements":[],"edges":[],"pad":"` + strings.Repeat("x", 4<<20) + `"}`
	if r := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", makeBody("BigSchema", oversizedSchema, svgV1, nil, 100, 100), map[string]string{"Idempotency-Key": "drw-big-schema-01"}, "createProjectDrawing"); r.status != 413 || r.body["code"] != "DRAWING_PAYLOAD_TOO_LARGE" {
		t.Fatalf("expected 413 DRAWING_PAYLOAD_TOO_LARGE, got %d %s", r.status, r.raw)
	}

	// Viewer write -> 403
	if r := doReq(active, "POST", "/projects/drwpj/drawings", "drwvw", createBody1, map[string]string{"Idempotency-Key": "drw-viewer-forbid-1"}, "createProjectDrawing"); r.status != 403 || r.body["code"] != "FORBIDDEN" {
		t.Fatalf("viewer createProjectDrawing = %d %s", r.status, r.raw)
	}
	if r := doReq(active, "POST", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions", drwID), "drwvw", revBody2, map[string]string{"Idempotency-Key": "drw-viewer-forbid-2"}, "createDrawingRevision"); r.status != 403 || r.body["code"] != "FORBIDDEN" {
		t.Fatalf("viewer createDrawingRevision = %d %s", r.status, r.raw)
	}

	// Unauthenticated -> 401
	if r := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1", drwID), "", "", nil, "getDrawingRevision"); r.status != 401 {
		t.Fatalf("unauthenticated getDrawingRevision = %d", r.status)
	}
	if r := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1/svg", drwID), "", "", nil, "getDrawingRevisionSvg"); r.status != 401 {
		t.Fatalf("unauthenticated getDrawingRevisionSvg = %d", r.status)
	}
	if r := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1/schema", drwID), "", "", nil, "getDrawingRevisionSchema"); r.status != 401 {
		t.Fatalf("unauthenticated getDrawingRevisionSchema = %d", r.status)
	}

	// Non-member / Cross-project -> masked 404 across all 5 endpoints
	for _, tc := range []struct {
		op, method, path, user, body string
		headers                      map[string]string
	}{
		{"createProjectDrawing", "POST", "/projects/drwpj/drawings", "drwout", createBody1, map[string]string{"Idempotency-Key": "drw-mask-key-00001"}},
		{"createDrawingRevision", "POST", fmt.Sprintf("/projects/drwfxpj/drawings/%s/revisions", drwID), "drwfx", revBody2, map[string]string{"Idempotency-Key": "drw-mask-key-00002"}},
		{"getDrawingRevision", "GET", fmt.Sprintf("/projects/drwfxpj/drawings/%s/revisions/1", drwID), "drwfx", "", nil},
		{"getDrawingRevisionSvg", "GET", fmt.Sprintf("/projects/drwfxpj/drawings/%s/revisions/1/svg", drwID), "drwfx", "", nil},
		{"getDrawingRevisionSchema", "GET", fmt.Sprintf("/projects/drwfxpj/drawings/%s/revisions/1/schema", drwID), "drwfx", "", nil},
		{"getDrawingRevision", "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/99", drwID), "drwvw", "", nil},
	} {
		r := doReq(active, tc.method, tc.path, tc.user, tc.body, tc.headers, tc.op)
		if r.status != 404 || r.body["code"] != "NOT_FOUND" {
			t.Fatalf("%s mask test = %d %s", tc.op, r.status, r.raw)
		}
	}

	// Bad version path segment -> 400
	if r := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/0", drwID), "drwvw", "", nil, "getDrawingRevision"); r.status != 400 {
		t.Fatalf("version 0 getDrawingRevision = %d", r.status)
	}
	if r := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/0/svg", drwID), "drwvw", "", nil, "getDrawingRevisionSvg"); r.status != 400 {
		t.Fatalf("version 0 getDrawingRevisionSvg = %d", r.status)
	}
	if r := doReq(active, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/0/schema", drwID), "drwvw", "", nil, "getDrawingRevisionSchema"); r.status != 400 {
		t.Fatalf("version 0 getDrawingRevisionSchema = %d", r.status)
	}

	// Archived project: create a drawing before archive, archive project, verify writes 409 ARCHIVED and reads 200 OK
	archDrw := doReq(active, "POST", "/projects/drwarch/drawings", "drwed", createBody1, map[string]string{"Idempotency-Key": "drw-arch-seed-0001"}, "")
	if archDrw.status != 201 {
		t.Fatalf("seed archived project drawing = %d %s", archDrw.status, archDrw.raw)
	}
	archDrwID := archDrw.body["drawingId"].(string)
	if r := doReq(active, "POST", "/projects/drwarch/archive", "drwad", "", map[string]string{"Idempotency-Key": "drw-arch-proj-0001"}, ""); r.status != 200 {
		t.Fatalf("archive project = %d %s", r.status, r.raw)
	}
	if r := doReq(active, "POST", "/projects/drwarch/drawings", "drwed", createBody1, map[string]string{"Idempotency-Key": "drw-arch-write-001"}, "createProjectDrawing"); r.status != 409 || r.body["code"] != "ARCHIVED" {
		t.Fatalf("archived createProjectDrawing = %d %s", r.status, r.raw)
	}
	if r := doReq(active, "POST", fmt.Sprintf("/projects/drwarch/drawings/%s/revisions", archDrwID), "drwed", revBody2, map[string]string{"Idempotency-Key": "drw-arch-write-002"}, "createDrawingRevision"); r.status != 409 || r.body["code"] != "ARCHIVED" {
		t.Fatalf("archived createDrawingRevision = %d %s", r.status, r.raw)
	}
	if r := doReq(active, "GET", fmt.Sprintf("/projects/drwarch/drawings/%s/revisions/1/svg", archDrwID), "drwvw", "", nil, ""); r.status != 200 {
		t.Fatalf("archived read SVG = %d", r.status)
	}

	// Storage unavailable -> 503 + partial write rollback via s.cleanup
	noStoreSrv := newHTTP(core.New(pool))
	if r := doReq(noStoreSrv, "POST", "/projects/drwpj/drawings", "drwed", createBody1, map[string]string{"Idempotency-Key": "drw-nostore-key-01"}, "createProjectDrawing"); r.status != 503 || r.body["code"] != "STORAGE_UNAVAILABLE" {
		t.Fatalf("noStore createProjectDrawing = %d %s", r.status, r.raw)
	}
	if r := doReq(noStoreSrv, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1/svg", drwID), "drwvw", "", nil, "getDrawingRevisionSvg"); r.status != 503 || r.body["code"] != "STORAGE_UNAVAILABLE" {
		t.Fatalf("noStore getDrawingRevisionSvg = %d %s", r.status, r.raw)
	}
	if r := doReq(noStoreSrv, "GET", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions/1/schema", drwID), "drwvw", "", nil, "getDrawingRevisionSchema"); r.status != 503 || r.body["code"] != "STORAGE_UNAVAILABLE" {
		t.Fatalf("noStore getDrawingRevisionSchema = %d %s", r.status, r.raw)
	}
	partialStore := &failingPutStore{inner: store, failOnSubstring: ".png"}
	partialSrv := newHTTP(core.NewWithStorage(pool, partialStore))
	beforeCount := count("SELECT count(*) FROM drawings WHERE project_id='drwpj'")
	if r := doReq(partialSrv, "POST", "/projects/drwpj/drawings", "drwed", createBody1, map[string]string{"Idempotency-Key": "drw-partial-fail-1"}, ""); r.status != 503 {
		t.Fatalf("partialStore = %d %s", r.status, r.raw)
	}
	if count("SELECT count(*) FROM drawings WHERE project_id='drwpj'") != beforeCount {
		t.Fatalf("drawing metadata leaked after partial store failure")
	}
	for _, leakedKey := range partialStore.puts {
		if _, err := store.Get(ctx, leakedKey); err == nil {
			t.Fatalf("orphaned object %q was not cleaned up by s.cleanup", leakedKey)
		}
	}

	// 7. Publication V3 + Snippet + FAQ + Missing/Cross-project skip + Worker SVG Freeze
	// Create a foreign drawing in drwfxpj (to prove cross-project reference is skipped with warning),
	// a snippet drawing, and a FAQ drawing in drwpj.
	foreignDrw := doReq(active, "POST", "/projects/drwfxpj/drawings", "drwfx", createBody1, map[string]string{"Idempotency-Key": "drw-foreign-pub-01"}, "")
	if foreignDrw.status != 201 {
		t.Fatalf("foreign drawing = %d %s", foreignDrw.status, foreignDrw.raw)
	}
	foreignDrwID := foreignDrw.body["drawingId"].(string)

	snipDrw := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", makeBody("Snippet Diagram", schemaV1, svgV1, nil, 320, 180), map[string]string{"Idempotency-Key": "drw-snip-pub-00001"}, "")
	if snipDrw.status != 201 {
		t.Fatalf("snippet drawing = %d %s", snipDrw.status, snipDrw.raw)
	}
	snipDrwID := snipDrw.body["drawingId"].(string)

	faqDrw := doReq(active, "POST", "/projects/drwpj/drawings", "drwed", makeBody("FAQ Diagram", schemaV1, svgV1, nil, 320, 180), map[string]string{"Idempotency-Key": "drw-faq-pub-000001"}, "")
	if faqDrw.status != 201 {
		t.Fatalf("faq drawing = %d %s", faqDrw.status, faqDrw.raw)
	}
	faqDrwID := faqDrw.body["drawingId"].(string)

	// Seed approved Snippet, Document (with drwID v1 + snippetRef + missing + cross-project drawingBlock),
	// and FAQ (with faqDrwID v1) in drwpj.
	docBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "drawingBlock", "id": "b-doc-drw", "attrs": map[string]any{"drawingId": drwID, "version": 1, "title": "Main Diagram"}},
			map[string]any{"type": "snippetRef", "id": "b-doc-snip", "attrs": map[string]any{"snippetId": "drw-snip", "revision": 1}},
			map[string]any{"type": "drawingBlock", "id": "b-doc-missing", "attrs": map[string]any{"drawingId": "drw_missing_999", "version": 1}},
			map[string]any{"type": "drawingBlock", "id": "b-doc-foreign", "attrs": map[string]any{"drawingId": foreignDrwID, "version": 1}},
		},
	})
	snipBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "drawingBlock", "id": "b-snip-drw", "attrs": map[string]any{"drawingId": snipDrwID, "version": 1, "title": "Snippet Diagram"}},
		},
	})
	faqAnswer, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "drawingBlock", "id": "b-faq-drw", "attrs": map[string]any{"drawingId": faqDrwID, "version": 1, "title": "FAQ Diagram"}},
		},
	})
	exec(`INSERT INTO spaces(id,project_id,name) VALUES('drwsp','drwpj','Guides');
 INSERT INTO snippets(id,project_id,name,metadata_version) VALUES('drw-snip','drwpj','Shared Diagram','sm0');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('drwdoc','drwpj','drwsp','dm0');
 INSERT INTO document_variants(document_id,locale) VALUES('drwdoc','en');
 INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version) VALUES('drwcat','drwpj','General',0,'active','fc0');
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('drwfaq','drwpj','fq0');
 INSERT INTO faq_variants(faq_id,locale) VALUES('drwfaq','en');
 INSERT INTO faq_category_assignments(faq_id,category_id) VALUES('drwfaq','drwcat');`)
	exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by)
 VALUES('drw-snip',1,'en',$1::jsonb,clock_timestamp(),'drwad')`, string(snipBody))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('drwdoc','en',1,'w1','Drawing Guide','Public',$1::jsonb)`, string(docBody))
	exec(`UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='drwdoc' AND locale='en'`)
	exec(`INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
 VALUES('drwfaq','en',1,'fw1','How is it drawn?','Public',$1::jsonb)`, string(faqAnswer))
	exec(`UPDATE faq_variants SET approved_revision=1,editorial_state='approved' WHERE faq_id='drwfaq' AND locale='en'`)

	siteCreated := doReq(active, "POST", "/projects/drwpj/sites", "drwad", `{"name":"Drawing Site","template":"help-center","ownerUserId":"drwad"}`, map[string]string{"Idempotency-Key": "drw-site-create-01"}, "")
	if siteCreated.status != 201 {
		t.Fatalf("createSite = %d %s", siteCreated.status, siteCreated.raw)
	}
	siteID := siteCreated.body["siteId"].(string)
	srcRes := doReq(active, "GET", "/sites/"+siteID+"/sources", "drwad", "", nil, "")
	sourcesBody, _ := json.Marshal(map[string]any{"sources": []map[string]any{
		{"kind": "space", "label": "Guides", "spaceId": "drwsp", "rootNodeId": nil},
		{"kind": "faq_category", "label": "FAQ", "spaceId": nil, "rootNodeId": nil, "categoryId": "drwcat"},
	}})
	if r := doReq(active, "PUT", "/sites/"+siteID+"/sources", "drwad", string(sourcesBody), map[string]string{"If-Match": srcRes.etag}, ""); r.status != 200 {
		t.Fatalf("replaceSources = %d %s", r.status, r.raw)
	}
	snapRes := doReq(active, "POST", "/sites/"+siteID+"/publications", "drwad", "{}", map[string]string{"Idempotency-Key": "drw-pub-snap-00001"}, "")
	if snapRes.status != 201 {
		t.Fatalf("createSitePublication = %d %s", snapRes.status, snapRes.raw)
	}
	pubID := snapRes.body["publicationId"].(string)

	buildRes := doReq(active, "POST", fmt.Sprintf("/sites/%s/publications/%s/builds", siteID, pubID), "drwad", `{"retryOf":null}`, map[string]string{"Idempotency-Key": "drw-pub-build-0001"}, "")
	if buildRes.status != 201 {
		t.Fatalf("createPublicationBuild = %d %s", buildRes.status, buildRes.raw)
	}
	buildID := buildRes.body["buildId"].(string)

	var ev worker.Event
	if err := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts
 FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, buildID).
		Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); err != nil {
		t.Fatal(err)
	}
	// Create v7 on drwID BEFORE running the build to verify Worker freezes v1 bytes
	if r := doReq(active, "POST", fmt.Sprintf("/projects/drwpj/drawings/%s/revisions", drwID), "drwed", makeBody("v7", schemaV2, svgV2, nil, 400, 240), map[string]string{"Idempotency-Key": "drw-v7-after-pub-1"}, ""); r.status != 201 {
		t.Fatalf("v7 create failed: %d %s", r.status, r.raw)
	}
	if err := worker.PublicationBuildHandler(pool, store)(ctx, ev); err != nil {
		t.Fatalf("PublicationBuildHandler failed: %v", err)
	}
	if scalar("SELECT state FROM publication_builds WHERE id=$1", buildID) != "succeeded" {
		t.Fatalf("publication build did not succeed: state=%s error=%s",
			scalar("SELECT state FROM publication_builds WHERE id=$1", buildID),
			scalar("SELECT coalesce(error,'') FROM publication_builds WHERE id=$1", buildID))
	}

	buildContent := doReq(active, "GET", fmt.Sprintf("/sites/%s/builds/%s/content", siteID, buildID), "drwad", "", nil, "")
	if buildContent.status != 200 {
		t.Fatalf("getPublicationBuildContent = %d %s", buildContent.status, buildContent.raw)
	}
	zipBytes, err := base64.StdEncoding.DecodeString(buildContent.body["contentBase64"].(string))
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatal(err)
	}
	zipFiles := map[string][]byte{}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		zipFiles[f.Name] = b
	}
	for _, expectedID := range []string{drwID, snipDrwID, faqDrwID} {
		p := core.PublicationDrawingPath(expectedID, 1)
		if string(zipFiles[p]) != svgV1 {
			t.Fatalf("frozen drawing %s mismatch: got %q, want v1 %q", p, zipFiles[p], svgV1)
		}
	}
	if _, exists := zipFiles[core.PublicationDrawingPath("drw_missing_999", 1)]; exists {
		t.Fatalf("missing drawing must not enter build archive")
	}
	if _, exists := zipFiles[core.PublicationDrawingPath(foreignDrwID, 1)]; exists {
		t.Fatalf("cross-project drawing must not enter build archive")
	}
}
