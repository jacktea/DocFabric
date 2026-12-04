package worker

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/publicationcontract"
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
