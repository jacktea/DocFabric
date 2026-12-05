package core

import (
	"encoding/json"
	"testing"
)

// drawingHarnessFiles builds the archive file map a Publication V3 build
// produces for one drawing: manifest.json, effective-theme.json and the frozen
// SVG at its canonical path.
func drawingHarnessFiles(svg string, manifest map[string]any) map[string][]byte {
	manifestBytes, _ := json.Marshal(manifest)
	themeBytes, _ := json.Marshal(map[string]any{"schema": "docfabric.publication.theme.v1"})
	return map[string][]byte{
		"manifest.json":                   manifestBytes,
		"effective-theme.json":            themeBytes,
		"assets/drawings/drw_test-v1.svg": []byte(svg),
	}
}

func drawingHarnessManifest(path, sha string) map[string]any {
	return map[string]any{
		"version": 3,
		"drawings": []any{
			map[string]any{
				"drawingId": "drw_test",
				"version":   1,
				"resource": map[string]any{
					"path":      path,
					"sha256":    sha,
					"mediaType": "image/svg+xml",
				},
			},
		},
	}
}

// TestActivationArchiveMatchesAcceptsFrozenDrawing is the regression for the
// P2-T126 defect: activation's archive check ignored manifest.drawings[], so
// every drawing-bearing Publication counted one file too many and answered a
// misleading 503 STORAGE_UNAVAILABLE, making a Site with a drawingBlock
// impossible to activate or roll back.
func TestActivationArchiveMatchesAcceptsFrozenDrawing(t *testing.T) {
	svg := `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>`
	manifest := drawingHarnessManifest(
		"assets/drawings/drw_test-v1.svg",
		sha256HexBytes([]byte(svg)),
	)
	files := drawingHarnessFiles(svg, manifest)
	manifestBytes, _ := json.Marshal(manifest)
	themeBytes, _ := json.Marshal(map[string]any{"schema": "docfabric.publication.theme.v1"})
	if !activationArchiveMatches(manifestBytes, themeBytes, files) {
		t.Fatalf("a V3 archive carrying a frozen drawing must pass the activation check")
	}
}

// TestActivationArchiveMatchesRejectsDrawingMismatch proves the drawing branch
// is enforced and not merely counted: swapped bytes, a non-canonical path, a
// wrong media type and a missing resource are all rejected.
func TestActivationArchiveMatchesRejectsDrawingMismatch(t *testing.T) {
	svg := `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>`
	digest := sha256HexBytes([]byte(svg))
	themeBytes, _ := json.Marshal(map[string]any{"schema": "docfabric.publication.theme.v1"})

	cases := []struct {
		name     string
		manifest map[string]any
		files    map[string][]byte
	}{
		{
			name:     "tampered svg bytes",
			manifest: drawingHarnessManifest("assets/drawings/drw_test-v1.svg", digest),
			files: func() map[string][]byte {
				f := drawingHarnessFiles(svg, drawingHarnessManifest("assets/drawings/drw_test-v1.svg", digest))
				f["assets/drawings/drw_test-v1.svg"] = []byte(`<svg></svg>`)
				return f
			}(),
		},
		{
			name:     "non-canonical path",
			manifest: drawingHarnessManifest("assets/drawings/drw_test-v9.svg", digest),
			files: func() map[string][]byte {
				f := drawingHarnessFiles(svg, drawingHarnessManifest("assets/drawings/drw_test-v9.svg", digest))
				delete(f, "assets/drawings/drw_test-v1.svg")
				f["assets/drawings/drw_test-v9.svg"] = []byte(svg)
				return f
			}(),
		},
		{
			name: "wrong media type",
			manifest: map[string]any{
				"version": 3,
				"drawings": []any{map[string]any{
					"drawingId": "drw_test", "version": 1,
					"resource": map[string]any{
						"path": "assets/drawings/drw_test-v1.svg", "sha256": digest, "mediaType": "image/png",
					},
				}},
			},
			files: drawingHarnessFiles(svg, map[string]any{
				"version": 3,
				"drawings": []any{map[string]any{
					"drawingId": "drw_test", "version": 1,
					"resource": map[string]any{
						"path": "assets/drawings/drw_test-v1.svg", "sha256": digest, "mediaType": "image/png",
					},
				}},
			}),
		},
		{
			name:     "missing frozen resource",
			manifest: drawingHarnessManifest("assets/drawings/drw_test-v1.svg", digest),
			files: func() map[string][]byte {
				f := drawingHarnessFiles(svg, drawingHarnessManifest("assets/drawings/drw_test-v1.svg", digest))
				delete(f, "assets/drawings/drw_test-v1.svg")
				return f
			}(),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			manifestBytes, err := json.Marshal(tc.manifest)
			if err != nil {
				t.Fatal(err)
			}
			if activationArchiveMatches(manifestBytes, themeBytes, tc.files) {
				t.Fatalf("%s must be rejected", tc.name)
			}
		})
	}
}

// TestActivationArchiveMatchesStillAcceptsDrawinglessV1 guarantees the fix did
// not tighten historical manifests: a V1 candidate without drawings[] still
// passes exactly as before.
func TestActivationArchiveMatchesStillAcceptsDrawinglessV1(t *testing.T) {
	manifest := map[string]any{"version": 1}
	manifestBytes, _ := json.Marshal(manifest)
	themeBytes, _ := json.Marshal(map[string]any{"schema": "docfabric.publication.theme.v1"})
	files := map[string][]byte{
		"manifest.json":        manifestBytes,
		"effective-theme.json": themeBytes,
	}
	if !activationArchiveMatches(manifestBytes, themeBytes, files) {
		t.Fatalf("a drawingless V1 archive must keep passing")
	}
	// An extra undeclared file must still be refused.
	files["assets/drawings/drw_x-v1.svg"] = []byte("<svg/>")
	if activationArchiveMatches(manifestBytes, themeBytes, files) {
		t.Fatalf("an undeclared extra resource must be refused")
	}
}

// TestArchiveRuleSharedByActivationAndPublicPath is the structural guard for the
// second half of the P2-T126 defect: the public reader endpoint had its own copy
// of the archive rule that also ignored manifest.drawings[], so a drawing-bearing
// Publication activated successfully and then served 503 to every reader. Both
// paths must answer identically to the same archive.
func TestArchiveRuleSharedByActivationAndPublicPath(t *testing.T) {
	svg := `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>`
	digest := sha256HexBytes([]byte(svg))
	manifest := drawingHarnessManifest("assets/drawings/drw_test-v1.svg", digest)
	files := drawingHarnessFiles(svg, manifest)
	manifestBytes, _ := json.Marshal(manifest)
	themeBytes, _ := json.Marshal(map[string]any{"schema": "docfabric.publication.theme.v1"})

	var resources frozenPublicationResources
	if err := json.Unmarshal(manifestBytes, &resources); err != nil {
		t.Fatal(err)
	}
	// Exactly what the public endpoint now calls.
	publicVerdict := archiveMatchesManifest(resources, manifestBytes, themeBytes, files)
	// Exactly what activation/rollback calls.
	activationVerdict := activationArchiveMatches(manifestBytes, themeBytes, files)
	if publicVerdict != activationVerdict {
		t.Fatalf("activation=%v public=%v must agree on the same archive", activationVerdict, publicVerdict)
	}
	if !publicVerdict {
		t.Fatalf("the shared rule must accept a valid drawing-bearing archive")
	}

	// And both must reject the same tampered archive.
	tampered := drawingHarnessFiles(svg, manifest)
	tampered["assets/drawings/drw_test-v1.svg"] = []byte(`<svg/>`)
	if archiveMatchesManifest(resources, manifestBytes, themeBytes, tampered) {
		t.Fatalf("public rule must reject tampered drawing bytes")
	}
	if activationArchiveMatches(manifestBytes, themeBytes, tampered) {
		t.Fatalf("activation rule must reject tampered drawing bytes")
	}
}

// TestPublicResourcePatternAdmitsFrozenDrawingPath guards the third face of the
// P2-T126 defect: the reader resource endpoint only published asset/faq/api pins,
// so a frozen drawing SVG answered 404 even though the manifest pinned it. The
// path shape must stay admissible by the reader query contract.
func TestPublicResourcePatternAdmitsFrozenDrawingPath(t *testing.T) {
	path := PublicationDrawingPath("drw_01JARCH", 7)
	if path != "assets/drawings/drw_01JARCH-v7.svg" {
		t.Fatalf("canonical drawing path changed: %q", path)
	}
	if !publicResourcePattern.MatchString(path) {
		t.Fatalf("reader resource pattern must admit the frozen drawing path %q", path)
	}
	if len(path) > 512 {
		t.Fatalf("canonical drawing path exceeds the reader 512-byte limit")
	}
}
