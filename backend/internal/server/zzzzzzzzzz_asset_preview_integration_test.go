package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/assetpreview"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

type previewResponse struct {
	body map[string]any
	raw  []byte
	etag string
}

func TestAssetPreviewIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_PREVIEW_LEGACY_SOURCE") == "" {
		t.Skip("run pnpm core:integration with the isolated 0039 upgrade database")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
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
	execSQL := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	scalar := func(sql string, args ...any) (value string) {
		t.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	wait := func(label string, condition func() bool) {
		t.Helper()
		deadline := time.Now().Add(45 * time.Second)
		for time.Now().Before(deadline) && ctx.Err() == nil {
			if condition() {
				return
			}
			time.Sleep(30 * time.Millisecond)
		}
		t.Fatalf("timeout waiting for %s", label)
	}

	legacy, err := base64.StdEncoding.DecodeString(os.Getenv("DOCFABRIC_PREVIEW_LEGACY_SOURCE"))
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 102; i++ {
		key := fmt.Sprintf("core-integration/preview-legacy/pv-legacy-%03d", i)
		if err := store.Put(ctx, key, legacy, "image/png"); err != nil {
			t.Fatal(err)
		}
	}
	tokens := map[string]string{}
	for _, user := range []string{"admin", "viewer", "outsider"} {
		token := "asset-preview-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		execSQL("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')",
			assetpreview.Digest([]byte(token)), "pv-"+user)
	}
	api := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
	defer api.Close()
	request := func(op, method, path, user string, payload any, match string, status int) previewResponse {
		t.Helper()
		var data []byte
		if payload != nil {
			data, _ = json.Marshal(payload)
		}
		req, err := http.NewRequestWithContext(ctx, method, api.URL+"/api/v1"+path, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if method == "POST" {
			req.Header.Set("Idempotency-Key", "preview-integration-"+fmt.Sprint(time.Now().UnixNano()))
		}
		if match != "" {
			req.Header.Set("If-Match", match)
		}
		res, err := api.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		cc := res.Header.Get("Cache-Control")
		// The public resource and the content endpoint answer content-addressed
		// bytes under their own caching directives; everything else is no-store.
		validCC := cc == "no-store" || (op == "getPublicSitePublicationResource" && cc == "public, max-age=60") ||
			(op == "getAssetVersionContent" && cc == "private, max-age=31536000, immutable")
		if err != nil || res.StatusCode != status || !validCC {
			t.Fatalf("%s %s: status %d want %d, cache %q, error %v: %s", method, path, res.StatusCode, status, cc, err, raw)
		}
		var decoded map[string]any
		if err := json.Unmarshal(raw, &decoded); err != nil {
			t.Fatal(err)
		}
		captured := map[string]string{}
		for _, name := range []string{"Content-Type", "Cache-Control", "ETag", "WWW-Authenticate"} {
			if value := res.Header.Get(name); value != "" {
				captured[strings.ToLower(name)] = value
			}
		}
		line, _ := json.Marshal(map[string]any{"operationId": op, "status": status, "input": map[string]any{"headers": captured, "body": decoded}})
		t.Logf("LIVE_CONTRACT %s", line)
		return previewResponse{decoded, raw, res.Header.Get("ETag")}
	}
	const legacyPath = "/assets/pv-legacy-001/versions/1"
	get := func(op, path string) previewResponse { return request(op, "GET", path, "admin", nil, "", 200) }
	imageInfo := func(response previewResponse) coreapi.AssetImageInfo {
		t.Helper()
		var body struct{ Image coreapi.AssetImageInfo }
		if err := json.Unmarshal(response.raw, &body); err != nil {
			t.Fatal(err)
		}
		return body.Image
	}
	preview := func(path, variant, user string, status int) previewResponse {
		t.Helper()
		return request("getAssetVersionPreview", "GET", path+"/previews/"+variant, user, nil, "", status)
	}
	assertState := func(response previewResponse, state string, hasBytes bool) coreapi.AssetImageInfo {
		t.Helper()
		info := imageInfo(response)
		_, found := response.body["preview"]
		if string(info.PreviewState) != state || found != hasBytes || bytes.Contains(response.raw, []byte("object_key")) || bytes.Contains(response.raw, []byte("core-integration/")) {
			t.Fatalf("wrong preview state or leaked storage metadata: %s", response.raw)
		}
		return info
	}
	assertOriginal := func(path string, source []byte) {
		t.Helper()
		body := get("getAssetVersionContent", path+"/content").body
		if body["sha256"] != assetpreview.Digest(source) || body["content"] != base64.StdEncoding.EncodeToString(source) {
			t.Fatalf("source changed for %s", path)
		}
	}
	assertPNG := func(path, variant string, w, h int) {
		t.Helper()
		res := preview(path, variant, "admin", 200)
		assertState(res, "ready", true)
		var body coreapi.AssetPreviewResponse
		if err := json.Unmarshal(res.raw, &body); err != nil {
			t.Fatal(err)
		}
		if path != fmt.Sprintf("/assets/%s/versions/%d", body.AssetId, body.Version) || variant != string(body.Variant) {
			t.Fatalf("preview returned the wrong version or variant: %+v", body)
		}
		p := body.Preview
		spec, _ := assetpreview.Spec(body.Variant)
		decoded, err := png.Decode(bytes.NewReader(p.Content))
		if err != nil || decoded.Bounds().Dx() != w || decoded.Bounds().Dy() != h ||
			p.Width != w || p.Height != h || p.ByteSize != len(p.Content) || len(p.Content) > spec.Bytes ||
			p.Sha256 != assetpreview.Digest(p.Content) {
			t.Fatalf("invalid preview PNG for %s %s: %dx%d, error %v", path, variant, p.Width, p.Height, err)
		}
	}
	create := func(project, name, mime string, data []byte) string {
		t.Helper()
		res := request("createAsset", "POST", project+"/assets", "admin", map[string]any{
			"name": name, "mediaType": mime, "content": data,
		}, "", 201)
		return res.body["assetId"].(string)
	}
	pathFor := func(asset string, version int) string { return fmt.Sprintf("/assets/%s/versions/%d", asset, version) }
	keyFor := func(asset string, version int) string {
		return scalar("SELECT object_key FROM asset_versions WHERE asset_id=$1 AND version=$2", asset, version)
	}
	age := func(asset string) {
		t.Helper()
		execSQL("ALTER TABLE asset_versions DISABLE TRIGGER asset_versions_immutable")
		execSQL("UPDATE asset_versions SET created_at=clock_timestamp()-interval '1 day' WHERE asset_id=$1", asset)
		execSQL("ALTER TABLE asset_versions ENABLE TRIGGER asset_versions_immutable")
	}
	const project = "/projects/pv-project"
	const archive = "/projects/pv-archive"
	const retire = "/projects/pv-retire"
	assertState(preview(legacyPath, "thumbnail", "admin", 200), "pending", false)
	assertOriginal(legacyPath, legacy)

	bitmap := image.NewNRGBA(image.Rect(0, 0, 1000, 600))
	for y := 0; y < 600; y++ {
		for x := 0; x < 1000; x++ {
			bitmap.SetNRGBA(x, y, color.NRGBA{R: 210, G: uint8(x % 255), B: 30, A: 255})
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, bitmap); err != nil {
		t.Fatal(err)
	}
	v1 := bytes.Clone(buffer.Bytes())
	buffer.Reset()
	if err := jpeg.Encode(&buffer, image.NewRGBA(image.Rect(0, 0, 1920, 1080)), nil); err != nil {
		t.Fatal(err)
	}
	v2 := bytes.Clone(buffer.Bytes())
	buffer.Reset()
	if err := gif.Encode(&buffer, image.NewRGBA(image.Rect(0, 0, 2, 2)), nil); err != nil {
		t.Fatal(err)
	}
	gifSource := bytes.Clone(buffer.Bytes())
	webpSource, err := base64.StdEncoding.DecodeString("UklGRjgAAABXRUJQVlA4ICwAAABwAQCdASoBAAEAAgA0JaACdAFAAAD+7/3DBskU3I/+5wP/9sn//2yf+pAAAA==")
	if err != nil {
		t.Fatal(err)
	}

	var externalHits atomic.Int32
	external := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		externalHits.Add(1)
		_, _ = w.Write(legacy)
	}))
	defer external.Close()
	variableSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 360 180"><rect width="360" height="180" fill="#cf0040"/></svg>`)
	type testFormat struct {
		name, mime, kind, status, state string
		bytes                           []byte
		insert                          bool
		w, h                            int
		id                              string
	}
	formats := []testFormat{
		{name: "vector", mime: "image/svg+xml", kind: "vector", status: "verified", state: "ready", bytes: variableSVG, insert: true},
		{name: "fixed vector", mime: "image/svg+xml", kind: "vector", status: "verified", state: "ready", bytes: []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="120px" height="80" viewBox="0 0 30 30"><circle cx="15" cy="15" r="10"/></svg>`), insert: true, w: 120, h: 80},
		{name: "external vector", mime: "image/svg+xml", kind: "vector", status: "unsafe", state: "unavailable", bytes: []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><image href="` + external.URL + `/image"/><image href="file:///etc/passwd"/></svg>`), w: 20, h: 10},
		{name: "vector entity", mime: "image/svg+xml", kind: "vector", status: "unsafe", state: "unavailable", bytes: []byte(`<!DOCTYPE svg SYSTEM "` + external.URL + `/entity"><svg xmlns="http://www.w3.org/2000/svg"/>`)},
		{name: "text vector", mime: "image/svg+xml", kind: "vector", status: "verified", state: "unavailable", bytes: []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><text x="1" y="8">Text</text></svg>`), insert: true},
		{name: "PDF", mime: "application/pdf", kind: "pdf", status: "verified", state: "unavailable", bytes: []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n")},
		{name: "legacy GIF", mime: "image/gif", kind: "other", status: "unsupported", state: "unavailable", bytes: gifSource},
		{name: "damaged PNG", mime: "image/png", kind: "raster", status: "corrupt", state: "unavailable", bytes: v1[:20]},
		{name: "unknown", mime: "application/octet-stream", kind: "unknown", status: "unrecognized", state: "unavailable", bytes: []byte{0, 1, 2, 3, 4}},
		{name: "wrong MIME", mime: "image/png", kind: "raster", status: "mimeMismatch", state: "unavailable", bytes: v2, w: 1920, h: 1080},
		{name: "WebP", mime: "image/webp", kind: "raster", status: "verified", state: "ready", bytes: webpSource, insert: true, w: 1, h: 1},
	}
	for i := range formats {
		formats[i].id = create(project, formats[i].name, formats[i].mime, formats[i].bytes)
	}

	asset := create(retire, "Published photo", "image/png", v1)
	archiveAsset := create(archive, "Archived image", "image/png", legacy)
	request("archiveProject", "POST", archive+"/archive", "admin", nil, "", 200)
	request("replaceAsset", "POST", "/assets/"+archiveAsset+"/versions", "admin",
		map[string]any{"mediaType": "image/png", "content": legacy}, "", 409)
	removed := create(retire, "Retirement race", "image/png", legacy)
	age(removed)
	removedKey := keyFor(removed, 1)
	failedAsset := create(project, "Persistent preview storage fault", "image/png", legacy)
	failedKey := keyFor(failedAsset, 1)
	oldKey := keyFor(asset, 1)
	const legacyKey = "core-integration/preview-legacy/pv-legacy-001"
	legacyEntered, lateStarted, sendLate := make(chan struct{}), make(chan struct{}), make(chan struct{})
	lateResponse := make(chan error, 1)
	var stallLegacy, failLarge, stallLate, failDelete atomic.Bool
	failLarge.Store(true)
	failDelete.Store(true)
	backend, err := url.Parse(cfg.Endpoint)
	if err != nil {
		t.Fatal(err)
	}
	proxy := httputil.NewSingleHostReverseProxy(backend)
	proxy.ErrorLog = nil
	faults := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/"+legacyKey) && stallLegacy.CompareAndSwap(false, true):
			close(legacyEntered)
			<-r.Context().Done()
			return
		case r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/"+failedKey):
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		case r.Method == "PUT" && strings.HasSuffix(r.URL.Path, "/"+assetpreview.ObjectKey(oldKey, 1, "large")) && failLarge.CompareAndSwap(true, false):
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		case r.Method == "PUT" && strings.HasSuffix(r.URL.Path, "/"+assetpreview.ObjectKey(removedKey, 1, "large")) && stallLate.CompareAndSwap(false, true):
			// Save the signed request and send it to RustFS after retirement.
			// This models a server-side request that outlives client timeout.
			data, err := io.ReadAll(r.Body)
			if err != nil {
				lateResponse <- err
				return
			}
			delayed := r.Clone(ctx)
			delayed.URL.Host, delayed.URL.Scheme = backend.Host, backend.Scheme
			delayed.Body = io.NopCloser(bytes.NewReader(data))
			go func() {
				select {
				case <-sendLate:
				case <-ctx.Done():
					lateResponse <- ctx.Err()
					return
				}
				response, err := http.DefaultTransport.RoundTrip(delayed)
				if err == nil {
					_ = response.Body.Close()
					if response.StatusCode != 200 {
						err = fmt.Errorf("late RustFS PUT returned %d", response.StatusCode)
					}
				}
				lateResponse <- err
			}()
			close(lateStarted)
			<-r.Context().Done()
			return
		case r.Method == "DELETE" && strings.HasSuffix(r.URL.Path, "/"+assetpreview.ObjectKey(removedKey, 1, "large")) && failDelete.Load():
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		proxy.ServeHTTP(w, r)
	}))
	defer faults.Close()

	bin := filepath.Join(t.TempDir(), "worker")
	build := exec.CommandContext(ctx, "go", "build", "-o", bin, "./cmd/worker")
	build.Dir = "../.."
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("worker build: %v: %s", err, output)
	}
	startWorker := func() func(bool) {
		t.Helper()
		log, err := os.CreateTemp(t.TempDir(), "worker-*.log")
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(ctx, bin)
		cmd.Env = append(os.Environ(), "AWS_ENDPOINT_URL_S3="+faults.URL, "DOCFABRIC_WORKER_POLL_INTERVAL=25ms")
		cmd.Stdout, cmd.Stderr = log, log
		if err = cmd.Start(); err != nil {
			t.Fatal(err)
		}
		stopped := false
		stop := func(crash bool) {
			if stopped {
				return
			}
			stopped = true
			if crash {
				_ = cmd.Process.Kill()
			} else {
				_ = cmd.Process.Signal(os.Interrupt)
			}
			waitErr := cmd.Wait()
			_ = log.Close()
			if !crash && waitErr != nil {
				output, _ := os.ReadFile(log.Name())
				t.Errorf("worker stop: %v: %s", waitErr, output)
			}
		}
		t.Cleanup(func() {
			stop(true)
			if t.Failed() {
				output, _ := os.ReadFile(log.Name())
				t.Logf("Worker log tail: %s", output[max(0, len(output)-6000):])
			}
		})
		return stop
	}
	execSQL("UPDATE asset_preview_jobs SET available_at=clock_timestamp()+interval '1 hour'")
	first := startWorker()
	select {
	case <-legacyEntered:
	case <-time.After(15 * time.Second):
		t.Fatal("Worker did not reach the first historical source")
	}
	if count := scalar("SELECT count(*)::text FROM asset_preview_jobs WHERE asset_id LIKE 'pv-legacy-%'"); count != "100" {
		t.Fatalf("first backfill claimed %s instead of 100 versions", count)
	}
	first(true)
	if attempt := scalar("SELECT attempts::text FROM asset_preview_jobs WHERE asset_id='pv-legacy-001'"); attempt != "1" {
		t.Fatal("crash lost the durable lease")
	}
	execSQL("UPDATE asset_preview_jobs SET available_at=clock_timestamp()-interval '1 minute' WHERE asset_id NOT LIKE 'pv-legacy-%'")
	stop := startWorker()
	defer stop(false)
	// One additional process runs the same queue and cleanup claims.
	stopConcurrent := startWorker()
	defer stopConcurrent(false)
	select {
	case <-lateStarted:
	case <-time.After(30 * time.Second):
		t.Fatal("Worker never wrote the concurrent retirement preview")
	}
	cleanup := request("startAssetCleanup", "POST", retire+"/asset-cleanup", "admin", nil, "", 202).body["jobId"].(string)
	cleanupPath := retire + "/asset-cleanup/" + cleanup
	wait("cleanup scan", func() bool {
		return scalar("SELECT state FROM asset_cleanup_jobs WHERE id=$1", cleanup) == "awaiting_confirmation"
	})
	request("actOnAssetCleanup", "POST", cleanupPath, "admin", map[string]any{"action": "confirm"}, "", 200)
	if retired := scalar("SELECT count(*)::text FROM assets WHERE id=$1", removed); retired != "1" {
		t.Fatal("retirement ignored the in-flight generation lock")
	}
	wait("partial derivative cleanup failure", func() bool { return scalar("SELECT state FROM asset_cleanup_jobs WHERE id=$1", cleanup) == "failed" })
	preview(pathFor(removed, 1), "thumbnail", "admin", 404)
	preview(pathFor(removed, 1), "large", "admin", 404)
	request("getAssetVersionContent", "GET", pathFor(removed, 1)+"/content", "admin", nil, "", 404)
	if count := scalar("SELECT count(*)::text FROM asset_cleanup_objects WHERE job_id=$1 AND deleted_at IS NOT NULL", cleanup); count != "2" {
		t.Fatalf("partial failure should have deleted original and thumbnail, got %s objects", count)
	}
	failDelete.Store(false)
	request("actOnAssetCleanup", "POST", cleanupPath, "admin", map[string]any{"action": "retry"}, "", 200)
	wait("cleanup retry", func() bool { return scalar("SELECT state FROM asset_cleanup_jobs WHERE id=$1", cleanup) == "completed" })
	for _, key := range []string{removedKey, assetpreview.ObjectKey(removedKey, 1, "thumbnail"), assetpreview.ObjectKey(removedKey, 1, "large")} {
		if err := store.Head(ctx, key); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("reclaimed key still present: %v", err)
		}
	}
	close(sendLate)
	select {
	case err := <-lateResponse:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("delayed RustFS PUT did not finish")
	}
	lateKey := assetpreview.ObjectKey(removedKey, 1, "large")
	if err := store.Head(ctx, lateKey); err != nil {
		t.Fatal(err)
	}
	execSQL("UPDATE asset_cleanup_objects SET recheck_at=clock_timestamp() WHERE object_key=$1", lateKey)
	wait("durable late PUT recheck", func() bool { return errors.Is(store.Head(ctx, lateKey), storage.ErrNotFound) })
	t.Log("PASS P2-T037: generation lock, partial cleanup, administrator retry, and delayed RustFS PUT reclaimed after completed retirement")

	wait("both backfill batches and crashed lease", func() bool {
		return scalar("SELECT count(*)::text FROM asset_preview_jobs WHERE asset_id LIKE 'pv-legacy-%' AND state='ready'") == "102"
	})
	if attempt := scalar("SELECT attempts::text FROM asset_preview_jobs WHERE asset_id='pv-legacy-001'"); attempt != "2" {
		t.Fatal("legacy lease did not resume at attempt 2")
	}
	assertPNG(legacyPath, "large", 1, 1)
	assertOriginal(legacyPath, legacy)
	wait("bounded preview retries exhausted", func() bool {
		return scalar("SELECT state FROM asset_preview_jobs WHERE asset_id=$1", failedAsset) == "failed"
	})
	failedInfo := assertState(preview(pathFor(failedAsset, 1), "large", "admin", 200), "failed", false)
	if failedInfo.PreviewIssue == nil || *failedInfo.PreviewIssue != "storageUnavailable" ||
		scalar("SELECT attempts::text FROM asset_preview_jobs WHERE asset_id=$1", failedAsset) != "3" {
		t.Fatalf("unbounded or undisclosed preview failure: %+v", failedInfo)
	}
	assertOriginal(pathFor(failedAsset, 1), legacy)
	wait("first version preview retry", func() bool {
		return scalar("SELECT state FROM asset_preview_jobs WHERE asset_id=$1 AND version=1", asset) == "ready"
	})
	if attempt := scalar("SELECT attempts::text FROM asset_preview_jobs WHERE asset_id=$1 AND version=1", asset); attempt != "2" {
		t.Fatalf("partial PUT attempt not retried: %s", attempt)
	}
	if err := store.Head(ctx, assetpreview.ObjectKey(oldKey, 1, "thumbnail")); err != nil {
		t.Fatalf("expected partial object: %v", err)
	}
	assertPNG(pathFor(asset, 1), "thumbnail", 320, 192)
	assertPNG(pathFor(asset, 1), "large", 1000, 600)
	assertOriginal(pathFor(asset, 1), v1)
	readyKey := assetpreview.ObjectKey(oldKey, 2, "thumbnail")
	savedPreview, err := store.Get(ctx, readyKey)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Put(ctx, readyKey, legacy, "image/png"); err != nil {
		t.Fatal(err)
	}
	preview(pathFor(asset, 1), "thumbnail", "admin", 503)
	if err = store.Put(ctx, readyKey, savedPreview, "image/png"); err != nil {
		t.Fatal(err)
	}

	wait("archive background preview", func() bool {
		return scalar("SELECT state FROM asset_preview_jobs WHERE asset_id=$1", archiveAsset) == "ready"
	})
	assertPNG(pathFor(archiveAsset, 1), "large", 1, 1)
	preview(pathFor(archiveAsset, 1), "large", "viewer", 404)
	preview(pathFor(archiveAsset, 1), "large", "", 401)
	preview(pathFor(archiveAsset, 1), "original", "admin", 422)
	preview(pathFor(archiveAsset, 9), "large", "admin", 404)
	for _, sample := range formats {
		wait(sample.name, func() bool {
			return scalar("SELECT state FROM asset_preview_jobs WHERE asset_id=$1", sample.id) == sample.state
		})
		assetPath := pathFor(sample.id, 1)
		in := assertState(preview(assetPath, "thumbnail", "admin", 200), sample.state, sample.state == "ready").Inspection
		if string(in.Kind) != sample.kind || string(in.ContentStatus) != sample.status || in.CanInsertImage != sample.insert ||
			(sample.w == 0 && (in.Width != nil || in.Height != nil)) ||
			(sample.w > 0 && (in.Width == nil || in.Height == nil || *in.Width != float64(sample.w) || *in.Height != float64(sample.h))) {
			t.Fatalf("%s: unexpected inspection %+v", sample.name, in)
		}
	}
	if externalHits.Load() != 0 {
		t.Fatalf("SVG attempted to fetch external resources: %d", externalHits.Load())
	}
	assertPNG(pathFor(formats[0].id, 1), "thumbnail", 320, 160)
	assertPNG(pathFor(formats[1].id, 1), "large", 120, 80)
	visible := pathFor(formats[0].id, 1)
	preview(visible, "thumbnail", "viewer", 200)
	preview(visible, "thumbnail", "outsider", 404)
	execSQL("DELETE FROM project_memberships WHERE project_id='pv-project' AND user_id='pv-viewer'")
	preview(visible, "thumbnail", "viewer", 404)
	result := get("queryAssets", project+"/assets/query?canInsertImage=true&limit=100")
	for _, item := range result.body["items"].([]any) {
		row := item.(map[string]any)
		v := row["currentVersion"].(map[string]any)
		if v["image"].(map[string]any)["inspection"].(map[string]any)["canInsertImage"] != true {
			t.Fatalf("image capability filter yielded nonimage: %+v", row)
		}
	}
	if count := len(result.body["items"].([]any)); count != 4 {
		t.Fatalf("image capability filter: %d want 4", count)
	}
	t.Log("PASS P2-T037: two backfill batches, Worker SIGKILL/restart, generation retry, type and size inspection, SVG external fetch denied, archived reads and live access revocation")

	// Build and activate before replacement. The later cleanup scan must
	// preserve both exact versions after the first release pins its source.
	kdoc := fmt.Sprintf(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"release-image","attrs":{"assetId":%q}}]}`, asset)
	execSQL(`INSERT INTO spaces(id,project_id,name) VALUES('pv-space','pv-retire','Release');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('pv-document','pv-retire','pv-space','d1');
 INSERT INTO document_variants(document_id,locale) VALUES('pv-document','en');`)
	execSQL(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('pv-document','en',1,'w1','Published handbook','Public',$1::jsonb)`, kdoc)
	execSQL("UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id='pv-document'")
	created := request("createSite", "POST", retire+"/sites", "admin",
		map[string]any{"name": "Preview Release", "ownerUserId": "pv-admin", "template": "help-center"}, "", 201)
	site := "/sites/" + created.body["siteId"].(string)
	request("saveSiteDraft", "PUT", site+"/draft", "admin", map[string]any{
		"name": "Preview Release", "description": "", "basePath": "/", "canonicalUrl": "",
		"defaultLocale": "en", "enabledLocales": []string{"en"}, "missingLocalePolicy": "hide",
		"fallbackLocale": nil, "accessMode": "public", "themePreset": "help-center",
	}, created.etag, 200)
	sources := get("getSiteSources", site+"/sources")
	request("replaceSiteSources", "PUT", site+"/sources", "admin", map[string]any{"sources": []any{
		map[string]any{"kind": "space", "label": "Release", "spaceId": "pv-space", "rootNodeId": nil},
	}}, sources.etag, 200)
	nav := get("getSiteNavigation", site+"/navigation")
	request("replaceSiteNavigation", "PUT", site+"/navigation", "admin", map[string]any{"nodes": []any{
		map[string]any{"kind": "page", "nodeId": "release", "label": "Release", "route": "/release",
			"documentId": "pv-document", "children": nil, "spaceId": nil, "rootNodeId": nil},
	}}, nav.etag, 200)
	buildAndActivate := func() string {
		t.Helper()
		snapshot := request("createSitePublication", "POST", site+"/publications", "admin", map[string]any{}, "", 201)
		publication := snapshot.body["publicationId"].(string)
		built := request("createPublicationBuild", "POST", site+"/publications/"+publication+"/builds", "admin",
			map[string]any{"retryOf": nil}, "", 201).body["buildId"].(string)
		wait("actual Worker release build", func() bool { return scalar("SELECT state FROM publication_builds WHERE id=$1", built) == "succeeded" })
		activation := site + "/builds/" + built + "/activation"
		comparison := get("getSiteActivationComparison", activation)
		request("activateSitePublication", "POST", activation, "admin",
			map[string]any{"confirmed": true, "comparisonToken": comparison.body["comparisonToken"]}, "", 201)
		return built
	}
	firstBuild := buildAndActivate()
	artifactDigest := scalar("SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1", firstBuild)
	published := func(version float64, source []byte) {
		t.Helper()
		p := request("getPublicSitePublication", "GET", "/public"+site+"/publication", "", nil, "", 200)
		pin := p.body["manifest"].(map[string]any)["assets"].([]any)[0].(map[string]any)
		resource := pin["resource"].(map[string]any)
		if pin["assetId"] != asset || pin["version"] != version || resource["sha256"] != assetpreview.Digest(source) {
			t.Fatalf("wrong exact publication asset: %+v", pin)
		}
		actual := request("getPublicSitePublicationResource", "GET",
			"/public"+site+"/publication/resources?path="+url.QueryEscape(resource["path"].(string)), "", nil, "", 200)
		if actual.body["content"] != base64.StdEncoding.EncodeToString(source) || actual.body["sha256"] != assetpreview.Digest(source) {
			t.Fatal("Publication did not serve pinned original bytes")
		}
	}
	published(1, v1)

	request("replaceAsset", "POST", "/assets/"+asset+"/versions", "admin",
		map[string]any{"mediaType": "image/jpeg", "content": v2}, "", 201)
	wait("replacement preview", func() bool {
		return scalar("SELECT state FROM asset_preview_jobs WHERE asset_id=$1 AND version=2", asset) == "ready"
	})
	assertPNG(pathFor(asset, 1), "thumbnail", 320, 192)
	assertPNG(pathFor(asset, 2), "thumbnail", 320, 180)
	assertPNG(pathFor(asset, 2), "large", 1600, 900)
	assertOriginal(pathFor(asset, 2), v2)
	for _, exact := range []struct{ version, w, h int }{{1, 1000, 600}, {2, 1920, 1080}} {
		metadata := get("getAssetVersion", pathFor(asset, exact.version))
		info := imageInfo(metadata).Inspection
		if info.Width == nil || info.Height == nil || *info.Width != float64(exact.w) || *info.Height != float64(exact.h) ||
			metadata.body["content"] != nil {
			t.Fatalf("exact metadata borrowed another version or bytes: %s", metadata.raw)
		}
	}
	summary := get("queryAssets", retire+"/assets/query?canInsertImage=true").body["items"].([]any)
	current := summary[0].(map[string]any)["currentVersion"].(map[string]any)
	if len(summary) != 1 || current["version"] != float64(2) ||
		current["image"].(map[string]any)["inspection"].(map[string]any)["width"] != float64(1920) {
		t.Fatalf("query did not report the current replacement metadata: %v", summary)
	}
	buildAndActivate()
	published(2, v2)
	age(asset)
	protectedJob := request("startAssetCleanup", "POST", retire+"/asset-cleanup", "admin", nil, "", 202).body["jobId"]
	wait("publication protects versions", func() bool {
		return scalar("SELECT state FROM asset_cleanup_jobs WHERE id=$1", protectedJob) == "completed"
	})
	if count := scalar("SELECT count(*)::text FROM asset_cleanup_candidates WHERE job_id=$1", protectedJob); count != "0" {
		t.Fatal("retained Publication's asset entered retirement")
	}
	rollback := site + "/builds/" + firstBuild + "/rollback"
	comparison := get("getSiteRollbackComparison", rollback)
	rolled := request("rollbackSitePublication", "POST", rollback, "admin", map[string]any{
		"comparisonToken": comparison.body["comparisonToken"], "confirmed": true,
		"policyConfirmed": true, "reason": "Verify exact original after preview generation",
	}, "", 201)
	if rolled.body["buildId"] != firstBuild || scalar("SELECT sha256 FROM publication_build_artifacts WHERE build_id=$1", firstBuild) != artifactDigest {
		t.Fatal("rollback did not reuse the original artifact")
	}
	published(1, v1)
	assertOriginal(pathFor(asset, 1), v1)
	assertOriginal(pathFor(asset, 2), v2)
	t.Log("PASS P2-T037: replacement dimensions and PNGs remain exact; protected Publication builds both originals and rollback reuses v1 artifact and digest")
}
