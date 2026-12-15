package worker

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

func TestPublicationDrawingPathAndArchiveRoundTrip(t *testing.T) {
	path := core.PublicationDrawingPath("drw_01JARCH", 2)
	if path != "assets/drawings/drw_01JARCH-v2.svg" {
		t.Fatalf("PublicationDrawingPath = %q", path)
	}
	if !drawingResourcePath.MatchString(path) {
		t.Fatalf("drawingResourcePath rejected canonical path %q", path)
	}
	if drawingResourcePath.MatchString("assets/drawings/drw_01JARCH-v0.svg") {
		t.Fatalf("drawingResourcePath must reject version 0")
	}

	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80"/></svg>`)
	sum := sha256.Sum256(svg)
	svgSha := hex.EncodeToString(sum[:])

	manifestMap := map[string]any{
		"schema":        "publication",
		"version":       3,
		"publicationId": "pub_1",
		"site":          map[string]any{"siteId": "site_1", "projectId": "proj_1", "name": "Docs", "access": map[string]any{"mode": "public"}},
		"theme": map[string]any{
			"name": "Default",
			"tokens": map[string]any{
				"primaryColor":    "#2563eb",
				"backgroundColor": "#ffffff",
				"textColor":       "#111827",
				"fontFamily":      "system-sans",
			},
		},
		"locales":    map[string]any{"default": "en", "targets": []string{"en"}, "missingTranslation": "hide"},
		"navigation": []any{map[string]any{"targetLocale": "en", "items": []any{}}},
		"documents": []any{
			map[string]any{
				"documentId": "doc_1",
				"spaceId":    "sp_1",
				"revision":   1,
				"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience":   "Public",
				"title":      "Guide",
				"route":      "/en/guide",
				"body": map[string]any{
					"schema": "kdoc", "version": 1, "type": "document",
					"content": []any{
						map[string]any{
							"type": "drawingBlock",
							"id":   "blk_drw_1",
							"attrs": map[string]any{
								"drawingId": "drw_01JARCH",
								"version":   2,
								"title":     "Frozen v2",
							},
						},
					},
				},
				"bindings": map[string]any{
					"assets":    []any{},
					"snippets":  []any{},
					"documents": []any{},
					"apis":      []any{},
					"drawings": []any{
						map[string]any{
							"blockId":   "blk_drw_1",
							"drawingId": "drw_01JARCH",
							"version":   2,
							"title":     "Frozen v2",
						},
					},
				},
			},
		},
		"snippets": []any{},
		"faqs":     []any{},
		"apis":     []any{},
		"assets":   []any{},
		"drawings": []any{
			map[string]any{
				"drawingId": "drw_01JARCH",
				"version":   2,
				"resource": map[string]any{
					"path":      path,
					"sha256":    svgSha,
					"mediaType": "image/svg+xml",
				},
			},
		},
		"resolution": map[string]any{"hidden": []any{}, "archivedSpaces": []any{}},
		"excerpts":   []any{},
	}
	manifestBytes, err := json.Marshal(manifestMap)
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{
		"manifest.json":        manifestBytes,
		"effective-theme.json": []byte(`{}`),
		path:                   svg,
	}
	if err := publicationcontract.ValidateV3(manifestBytes, files); err != nil {
		t.Fatalf("ValidateV3 failed: %v", err)
	}
	archiveBytes, err := buildArchive(files)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, f := range zr.File {
		if f.Name == path {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("frozen drawing SVG %q missing from built archive", path)
	}
}

// P8-T023: the staged archive must be byte-identical to the legacy in-memory
// builder while never holding all payloads at once.
func TestBuildStagingRoundTripMatchesLegacyArchive(t *testing.T) {
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`)
	files := map[string][]byte{
		"manifest.json":        []byte(`{"schema":"publication"}`),
		"effective-theme.json": []byte(`{}`),
		"assets/a/v1.svg":      svg,
	}
	legacy, err := buildArchive(files)
	if err != nil {
		t.Fatal(err)
	}
	staging, err := newBuildStaging()
	if err != nil {
		t.Fatal(err)
	}
	defer staging.cleanup()
	if err = staging.addInline("manifest.json", "application/json", buildDigest(files["manifest.json"]), files["manifest.json"], 1<<20); err != nil {
		t.Fatal(err)
	}
	if err = staging.addInline("effective-theme.json", "application/json", buildDigest(files["effective-theme.json"]), files["effective-theme.json"], 1<<20); err != nil {
		t.Fatal(err)
	}
	if _, err = staging.addStreamed("assets/a/v1.svg", "image/svg+xml", buildDigest(svg), int64(len(svg)), bytes.NewReader(svg), 1<<20); err != nil {
		t.Fatal(err)
	}
	size, sha, err := staging.writeArchive(filepath.Join(staging.dir, "artifact.zip"))
	if err != nil {
		t.Fatal(err)
	}
	streamed, err := os.ReadFile(filepath.Join(staging.dir, "artifact.zip"))
	if err != nil {
		t.Fatal(err)
	}
	if int64(len(streamed)) != size || buildDigest(streamed) != sha {
		t.Fatalf("staged archive size/digest mismatch: %d/%s", size, sha)
	}
	if buildDigest(streamed) != buildDigest(legacy) {
		t.Fatalf("staged archive differs from legacy builder")
	}
	for name, want := range files {
		zr, err := zip.NewReader(bytes.NewReader(streamed), int64(len(streamed)))
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, f := range zr.File {
			if f.Name != name {
				continue
			}
			found = true
			rc, err := f.Open()
			if err != nil {
				t.Fatal(err)
			}
			got, err := io.ReadAll(rc)
			_ = rc.Close()
			if err != nil || string(got) != string(want) {
				t.Fatalf("entry %q mismatch: %v", name, err)
			}
		}
		if !found {
			t.Fatalf("archive missing entry %q", name)
		}
	}
}

func TestBuildStagingRejectsIntegrityMismatchAndOverflow(t *testing.T) {
	staging, err := newBuildStaging()
	if err != nil {
		t.Fatal(err)
	}
	defer staging.cleanup()
	payload := bytes.Repeat([]byte("x"), 1024)
	// A wrong digest must fail without registering the entry.
	_, err = staging.addStreamed("assets/a/v1.png", "image/png", strings.Repeat("0", 64), int64(len(payload)), bytes.NewReader(payload), 1<<20)
	if !errors.Is(err, errBuildIntegrity) {
		t.Fatalf("digest mismatch error = %v", err)
	}
	if staging.has("assets/a/v1.png") {
		t.Fatalf("failed entry must not be staged")
	}
	// An archive over the total limit is rejected before writing the next file.
	if _, err = staging.addStreamed("assets/a/v2.png", "image/png", buildDigest(payload), int64(len(payload)), bytes.NewReader(payload), 512); !errors.Is(err, errBuildIntegrity) {
		t.Fatalf("total limit error = %v", err)
	}
	// Truncated payload is caught by the size check.
	_, err = staging.addStreamed("assets/a/v3.png", "image/png", buildDigest(payload[:10]), int64(len(payload)), bytes.NewReader(payload[:10]), 1<<20)
	if !errors.Is(err, errBuildIntegrity) {
		t.Fatalf("truncated payload error = %v", err)
	}
	// Limit <= 0 disables the archive ceiling cleanly.
	if _, err = staging.addStreamed("assets/a/v4.png", "image/png", buildDigest(payload), int64(len(payload)), bytes.NewReader(payload), 0); err != nil {
		t.Fatalf("unlimited staging rejected valid entry: %v", err)
	}
}

type repeatByteReader struct {
	remaining int64
	b         byte
}

func (r *repeatByteReader) Read(p []byte) (int, error) {
	if r.remaining <= 0 {
		return 0, io.EOF
	}
	n := len(p)
	if int64(n) > r.remaining {
		n = int(r.remaining)
	}
	for i := 0; i < n; i++ {
		p[i] = r.b
	}
	r.remaining -= int64(n)
	return n, nil
}

func TestStreamingZipWriterMatchesLegacyAndHandlesLargePayloads(t *testing.T) {
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`)
	files := map[string][]byte{
		"effective-theme.json": []byte(`{}`),
		"manifest.json":        []byte(`{"schema":"publication"}`),
		"assets/a/v1.svg":      svg,
	}
	legacy, err := buildArchive(files)
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	zipPath := filepath.Join(dir, "artifact.zip")
	zw, err := newStreamingZipWriter(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer zw.abort()
	if err := zw.writeStreamed("assets/a/v1.svg", buildDigest(svg), int64(len(svg)), func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(svg)), nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := zw.writeInline("effective-theme.json", files["effective-theme.json"]); err != nil {
		t.Fatal(err)
	}
	if err := zw.writeInline("manifest.json", files["manifest.json"]); err != nil {
		t.Fatal(err)
	}
	size, sha, err := zw.close()
	if err != nil {
		t.Fatal(err)
	}
	gotBytes, err := os.ReadFile(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	if int64(len(gotBytes)) != size || buildDigest(gotBytes) != sha {
		t.Fatalf("size/sha mismatch: %d/%s vs %d/%s", size, sha, len(gotBytes), buildDigest(gotBytes))
	}
	if buildDigest(gotBytes) != buildDigest(legacy) {
		t.Fatalf("streamingZipWriter archive differs from legacy buildArchive")
	}

	// Verify > 128 MiB streamed archive works with minimal heap and detects ErrBodyTooLarge.
	const chunkSize int64 = 36 << 20
	h := sha256.New()
	_, _ = io.Copy(h, &repeatByteReader{remaining: chunkSize, b: 'z'})
	chunkSHA := hex.EncodeToString(h.Sum(nil))

	largePath := filepath.Join(dir, "large.zip")
	largeWriter, err := newStreamingZipWriter(largePath)
	if err != nil {
		t.Fatal(err)
	}
	defer largeWriter.abort()
	for i := 0; i < 4; i++ { // 144 MiB total (> 128 MiB)
		name := "assets/" + strings.Repeat("a", i+1) + "/v1.bin"
		if err := largeWriter.writeStreamed(name, chunkSHA, chunkSize, func() (io.ReadCloser, error) {
			return io.NopCloser(&repeatByteReader{remaining: chunkSize, b: 'z'}), nil
		}); err != nil {
			t.Fatalf("large writeStreamed %s failed: %v", name, err)
		}
	}
	largeSize, largeSHA, err := largeWriter.close()
	if err != nil {
		t.Fatalf("close large zip: %v", err)
	}
	if largeSize <= 128<<20 || len(largeSHA) != 64 {
		t.Fatalf("unexpected large archive metadata: size=%d sha=%q", largeSize, largeSHA)
	}

	// Verify ErrBodyTooLarge maps cleanly to errBuildIntegrity.
	failPath := filepath.Join(dir, "fail.zip")
	failWriter, err := newStreamingZipWriter(failPath)
	if err != nil {
		t.Fatal(err)
	}
	defer failWriter.abort()
	err = failWriter.writeStreamed("assets/x/v1.bin", chunkSHA, 16, func() (io.ReadCloser, error) {
		return io.NopCloser(errReader{err: storage.ErrBodyTooLarge}), nil
	})
	if !errors.Is(err, errBuildIntegrity) {
		t.Fatalf("ErrBodyTooLarge error = %v, want errBuildIntegrity", err)
	}
}

type errReader struct{ err error }

func (e errReader) Read([]byte) (int, error) { return 0, e.err }

func TestTransientStorageErrorClassification(t *testing.T) {
	for _, tc := range []struct {
		name      string
		err       error
		transient bool
	}{
		{"nil", nil, false},
		{"not-found", storage.ErrNotFound, false},
		{"forbidden", &storage.Error{Op: "put", Status: 403, Code: "AccessDenied"}, false},
		{"server-error", &storage.Error{Op: "put", Status: 503}, true},
		{"rate-limited", &storage.Error{Op: "put", Status: 429}, true},
		{"network", errors.New("dial tcp: connection reset"), true},
		{"integrity", errBuildIntegrity, false},
	} {
		if got := isTransientStorageError(tc.err); got != tc.transient {
			t.Fatalf("%s: transient=%v want %v", tc.name, got, tc.transient)
		}
	}
}

type trackingBuildObjectStore struct {
	core.ObjectStore
	getsDuringTx *atomic.Int32
	inTx         *atomic.Bool
}

func (s *trackingBuildObjectStore) Get(ctx context.Context, key string) ([]byte, error) {
	if s.inTx.Load() {
		s.getsDuringTx.Add(1)
	}
	return s.ObjectStore.Get(ctx, key)
}

// P8-R2 P0: auto-activation verifies both the candidate archive and the current
// active archive outside any database transaction, so CompleteBuildActivationWithVerified
// performs zero storage.Get calls while holding the finish transaction / sites FOR UPDATE.
func TestAutoActivationVerifiesArchivesOutsideDBTransaction(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := "autoact"
	seedWebhookBase(t, pool, prefix)
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, statement, args...); err != nil {
			t.Fatalf("exec %s: %v", statement, err)
		}
	}
	actor := prefix + "-user"
	siteID := prefix + "-site"
	pubOld := prefix + "-pub1"
	buildOld := prefix + "-bld1"
	pubNew := prefix + "-pub2"
	buildNew := prefix + "-bld2"

	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator')`, prefix, actor)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'administrator')`, prefix, actor)
	exec(`INSERT INTO sites(id,project_id,organization_id,slug,lifecycle,owner_user_id,draft,metadata_version)
 VALUES($1,$2,$2,$3,'active',$4,'{"name":"Auto Site","accessMode":"public"}'::jsonb,'s1')`, siteID, prefix, prefix, actor)

	makeValidZip := func(pubID string) ([]byte, []byte, []byte) {
		theme := []byte(`{"name":"Default","tokens":{"primaryColor":"#2563eb","backgroundColor":"#ffffff","textColor":"#111827","fontFamily":"system-sans"}}`)
		manifestMap := map[string]any{
			"schema": "publication", "version": 3, "publicationId": pubID,
			"site":       map[string]any{"siteId": siteID, "projectId": prefix, "name": "Auto Site", "access": map[string]any{"mode": "public"}},
			"theme":      json.RawMessage(theme),
			"locales":    map[string]any{"default": "en", "targets": []string{"en"}, "missingTranslation": "hide"},
			"navigation": []any{map[string]any{"targetLocale": "en", "items": []any{}}},
			"documents":  []any{}, "snippets": []any{}, "faqs": []any{}, "apis": []any{}, "assets": []any{}, "drawings": []any{},
		}
		manifest, _ := json.Marshal(manifestMap)
		zipBytes, err := buildArchive(map[string][]byte{
			"manifest.json":        manifest,
			"effective-theme.json": theme,
		})
		if err != nil {
			t.Fatal(err)
		}
		return manifest, theme, zipBytes
	}

	mOld, tOld, zOld := makeValidZip(pubOld)
	mNew, tNew, zNew := makeValidZip(pubNew)
	keyOld := "publication-builds/" + buildOld + "/" + buildDigest(zOld) + ".zip"
	keyNew := "publication-builds/" + buildNew + "/" + buildDigest(zNew) + ".zip"

	mem := &memoryTransferStore{objects: map[string][]byte{
		keyOld: zOld,
		keyNew: zNew,
	}}
	inTx := &atomic.Bool{}
	getsDuringTx := &atomic.Int32{}
	trackedStore := &trackingBuildObjectStore{ObjectStore: mem, getsDuringTx: getsDuringTx, inTx: inTx}

	exec(`INSERT INTO publications(id,site_id,project_id,created_by,manifest,effective_theme,summary,metadata_version,snapshot_no)
 VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,'{}'::jsonb,'pm1',1)`, pubOld, siteID, prefix, actor, string(mOld), string(tOld))
	exec(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,build_no)
 VALUES($1,$2,$3,$4,$5,'bm1','queued',1)`, buildOld, pubOld, siteID, prefix, actor)
	for _, st := range []string{"resolving", "validating", "building"} {
		exec(`UPDATE publication_builds SET state=$2 WHERE id=$1`, buildOld, st)
	}
	exec(`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
 VALUES($1,$2,$3,$4,'application/zip')`, buildOld, keyOld, buildDigest(zOld), len(zOld))
	exec(`UPDATE publication_builds SET state='succeeded' WHERE id=$1`, buildOld)
	headTx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := headTx.Exec(ctx, `UPDATE sites SET current_publication_id=$2 WHERE id=$1`, siteID, pubOld); err != nil {
		_ = headTx.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err := headTx.Exec(ctx, `INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES($1,$2,'head1')`, siteID, buildOld); err != nil {
		_ = headTx.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err := headTx.Exec(ctx, `INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,mode,activated_by,metadata_version)
 VALUES($1,$2,$3,$4,$5,'explicit',$6,'act1')`, prefix+"-act1", siteID, prefix, pubOld, buildOld, actor); err != nil {
		_ = headTx.Rollback(ctx)
		t.Fatal(err)
	}
	if err := headTx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	basis := buildDigest([]byte(pubOld + "/" + buildOld + "/head1"))
	exec(`INSERT INTO publications(id,site_id,project_id,created_by,manifest,effective_theme,summary,metadata_version,snapshot_no)
 VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,'{}'::jsonb,'pm2',2)`, pubNew, siteID, prefix, actor, string(mNew), string(tNew))
	exec(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,build_no)
 VALUES($1,$2,$3,$4,$5,'bm2','queued',2)`, buildNew, pubNew, siteID, prefix, actor)
	exec(`INSERT INTO publication_build_intents(id,project_id,site_id,publication_id,principal_id,request_key,fingerprint,auto_activate,comparison_basis,status,response_body,metadata_version)
 VALUES($1,$2,$3,$4,$5,'req-auto-1','fp-auto-1',true,$6,'pending','{}'::jsonb,'im1')`, buildNew, prefix, siteID, pubNew, actor, basis)
	for _, st := range []string{"resolving", "validating", "building"} {
		exec(`UPDATE publication_builds SET state=$2 WHERE id=$1`, buildNew, st)
	}

	candidate := &core.PendingBuildArtifact{
		ObjectKey: keyNew,
		SHA256:    buildDigest(zNew),
		ByteSize:  int64(len(zNew)),
		Manifest:  mNew,
		Theme:     tNew,
	}
	verified, err := core.PrepareAutoActivationVerification(ctx, pool, trackedStore, actor, siteID, buildNew, candidate)
	if err != nil {
		t.Fatalf("PrepareAutoActivationVerification: %v", err)
	}
	if len(verified) != 2 {
		t.Fatalf("expected 2 pre-verified archive identities (candidate + active head), got %d", len(verified))
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		inTx.Store(false)
		_ = tx.Rollback(ctx)
	}()
	inTx.Store(true)
	execTx := func(statement string, args ...any) {
		t.Helper()
		if _, err := tx.Exec(ctx, statement, args...); err != nil {
			t.Fatalf("tx exec %s: %v", statement, err)
		}
	}
	execTx(`INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
 VALUES($1,$2,$3,$4,'application/zip')`, buildNew, keyNew, buildDigest(zNew), len(zNew))
	execTx(`UPDATE publication_builds SET state='succeeded',updated_at=clock_timestamp() WHERE id=$1`, buildNew)
	if err := core.CompleteBuildActivationWithVerified(ctx, tx, trackedStore, actor, siteID, buildNew, true, verified); err != nil {
		t.Fatalf("CompleteBuildActivationWithVerified: %v", err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	inTx.Store(false)

	if getsDuringTx.Load() != 0 {
		t.Fatalf("expected 0 storage.Get calls inside finish DB transaction, got %d", getsDuringTx.Load())
	}
	var intentStatus string
	if err := pool.QueryRow(ctx, `SELECT status FROM publication_build_intents WHERE id=$1`, buildNew).Scan(&intentStatus); err != nil {
		t.Fatal(err)
	}
	if intentStatus != "activated" {
		t.Fatalf("expected auto-activation intent status 'activated', got %q", intentStatus)
	}
	// Clean up tables inserted outside seedWebhookBase (publications/sites/activations)
	// before seedWebhookBase's t.Cleanup runs.
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `SET session_replication_role = replica`)
		for _, stmt := range []string{
			`DELETE FROM site_activation_heads WHERE site_id=$1`,
			`DELETE FROM publication_activations WHERE site_id=$1`,
			`DELETE FROM publication_build_intents WHERE site_id=$1`,
			`DELETE FROM publication_build_artifacts WHERE build_id IN ($1,$2)`,
			`DELETE FROM project_memberships WHERE project_id=$1`,
			`DELETE FROM organization_memberships WHERE organization_id=$1`,
		} {
			switch stmt {
			case `DELETE FROM publication_build_artifacts WHERE build_id IN ($1,$2)`:
				_, _ = pool.Exec(context.Background(), stmt, buildOld, buildNew)
			case `DELETE FROM project_memberships WHERE project_id=$1`, `DELETE FROM organization_memberships WHERE organization_id=$1`:
				_, _ = pool.Exec(context.Background(), stmt, prefix)
			default:
				_, _ = pool.Exec(context.Background(), stmt, siteID)
			}
		}
		_, _ = pool.Exec(context.Background(), `SET session_replication_role = origin`)
	})
}
