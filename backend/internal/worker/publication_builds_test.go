package worker

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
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
	// A truncated upload is caught by the size check.
	_, err = staging.addStreamed("assets/a/v3.png", "image/png", buildDigest(payload[:10]), int64(len(payload)), bytes.NewReader(payload[:10]), 1<<20)
	if !errors.Is(err, errBuildIntegrity) {
		t.Fatalf("truncated payload error = %v", err)
	}
}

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
