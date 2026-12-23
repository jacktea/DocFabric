package publicationcontract

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func v3FaqPayload(t *testing.T) map[string]any {
	t.Helper()
	return map[string]any{
		"schema":    "faq-payload",
		"version":   3,
		"projectId": "project-1",
		"faqId":     "faq-1",
		"revision":  1,
		"locale":    map[string]any{"target": "en", "actual": "en", "fallback": false},
		"question":  "How does V3 work?",
		"audience":  "Public",
		"answer": map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": "faq-p1", "content": []any{
					map[string]any{"type": "text", "text": "See "},
					map[string]any{"type": "text", "text": "target", "marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{
							"occurrenceId": "faq-occ-1", "documentId": "doc-target", "blockId": "p-target",
						}},
					}},
				}},
			},
		},
		"bindings": map[string]any{
			"assets":   []any{},
			"snippets": []any{},
			"documents": []any{
				map[string]any{"blockId": "faq-p1", "occurrenceId": "faq-occ-1", "documentId": "doc-target", "targetLocale": "en"},
			},
			"apis": []any{},
		},
		"categories": []any{
			map[string]any{"categoryId": "cat-1", "name": "General", "sortOrder": 1},
		},
	}
}

func v3Manifest(t *testing.T, faqPayloadBytes []byte) map[string]any {
	t.Helper()
	m := v2Manifest(t)
	m["version"] = 3
	delete(m, "productVersion")
	m["faqs"] = []any{
		map[string]any{
			"scope":     "project",
			"projectId": "project-1",
			"faqId":     "faq-1",
			"revision":  1,
			"locale":    map[string]any{"target": "en", "actual": "en", "fallback": false},
			"audience":  "Public",
			"title":     "How does V3 work?",
			"route":     "/en/faq/faq-1",
			"payload": map[string]any{
				"path":      "faqs/faq-1/r1-en.json",
				"sha256":    sha256Hex(faqPayloadBytes),
				"mediaType": "application/json",
			},
		},
	}
	return m
}

func TestValidateV3ValidAndFixtures(t *testing.T) {
	faqBytes := encodeManifest(t, v3FaqPayload(t))
	manifest := v3Manifest(t, faqBytes)
	files := map[string][]byte{"faqs/faq-1/r1-en.json": faqBytes}
	if err := ValidateV3(encodeManifest(t, manifest), files); err != nil {
		t.Fatalf("valid V3 manifest rejected: %v", err)
	}
	// ADR-068: generatedAt is optional and must be RFC3339 when present.
	withGeneratedAt := v3Manifest(t, faqBytes)
	withGeneratedAt["generatedAt"] = "2026-12-11T00:00:00Z"
	if err := ValidateV3(encodeManifest(t, withGeneratedAt), files); err != nil {
		t.Fatalf("V3 manifest with generatedAt rejected: %v", err)
	}

	readFixture := func(parts ...string) []byte {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join(append([]string{"../../../packages/publication-schema"}, parts...)...))
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	fixtureFaq := readFixture("examples", "faq-payload-v3.json")
	var validFixture map[string]any
	if err := json.Unmarshal(readFixture("fixtures", "v3", "valid.json"), &validFixture); err != nil {
		t.Fatal(err)
	}
	validFixture["faqs"].([]any)[0].(map[string]any)["payload"].(map[string]any)["sha256"] = sha256Hex(fixtureFaq)
	fixtureFiles := map[string][]byte{"faq/faq-1-r7.json": fixtureFaq}
	if err := ValidateV3(encodeManifest(t, validFixture), fixtureFiles); err != nil {
		t.Fatalf("schema-v3 fixture valid.json rejected: %v", err)
	}

	for _, name := range []string{"invalid-product-version.json", "invalid-product-version-object.json"} {
		var bad map[string]any
		if err := json.Unmarshal(readFixture("fixtures", "v3", name), &bad); err != nil {
			t.Fatal(err)
		}
		bad["faqs"].([]any)[0].(map[string]any)["payload"].(map[string]any)["sha256"] = sha256Hex(fixtureFaq)
		if err := ValidateV3(encodeManifest(t, bad), fixtureFiles); err == nil {
			t.Fatalf("fixture %s with productVersion was accepted by ValidateV3", name)
		}
	}

	var validAppearance map[string]any
	if err := json.Unmarshal(readFixture("fixtures", "v3", "valid-appearance.json"), &validAppearance); err != nil {
		t.Fatal(err)
	}
	appearanceFiles := map[string][]byte{
		"faq/faq-1-r7.json": fixtureFaq,
	}
	validAppearance["faqs"].([]any)[0].(map[string]any)["payload"].(map[string]any)["sha256"] = sha256Hex(fixtureFaq)
	if err := ValidateV3(encodeManifest(t, validAppearance), appearanceFiles); err != nil {
		t.Fatalf("schema-v3 fixture valid-appearance.json rejected: %v", err)
	}

	for _, name := range []string{
		"invalid-appearance-javascript-url.json",
		"invalid-appearance-header-links-limit.json",
		"invalid-appearance-missing-dark-token.json",
		"invalid-appearance-unknown-field.json",
		"invalid-appearance-dangling-asset.json",
		"invalid-drawing-dangling-binding.json",
		"invalid-drawing-media-type.json",
	} {
		var bad map[string]any
		if err := json.Unmarshal(readFixture("fixtures", "v3", name), &bad); err != nil {
			t.Fatal(err)
		}
		bad["faqs"].([]any)[0].(map[string]any)["payload"].(map[string]any)["sha256"] = sha256Hex(fixtureFaq)
		if err := ValidateV3(encodeManifest(t, bad), appearanceFiles); err == nil {
			t.Fatalf("fixture %s was accepted by ValidateV3", name)
		}
	}

	var validDrawings map[string]any
	if err := json.Unmarshal(readFixture("fixtures", "v3", "valid-drawings.json"), &validDrawings); err != nil {
		t.Fatal(err)
	}
	validDrawings["faqs"].([]any)[0].(map[string]any)["payload"].(map[string]any)["sha256"] = sha256Hex(fixtureFaq)
	if err := ValidateV3(encodeManifest(t, validDrawings), appearanceFiles); err != nil {
		t.Fatalf("schema-v3 fixture valid-drawings.json rejected: %v", err)
	}

	faqWithDrawings := v3FaqPayload(t)
	faqWithDrawings["answer"].(map[string]any)["content"] = append(
		faqWithDrawings["answer"].(map[string]any)["content"].([]any),
		map[string]any{
			"type": "drawingBlock",
			"id":   "faq-drw-1",
			"attrs": map[string]any{
				"drawingId": "drw_faq_1",
				"version":   1,
				"title":     "FAQ Flow",
			},
		},
	)
	faqWithDrawings["bindings"].(map[string]any)["drawings"] = []any{
		map[string]any{"blockId": "faq-drw-1", "drawingId": "drw_faq_1", "version": 1, "title": "FAQ Flow"},
	}
	faqDrawingsBytes := encodeManifest(t, faqWithDrawings)
	manifestWithFaqDrawing := v3Manifest(t, faqDrawingsBytes)
	manifestWithFaqDrawing["drawings"] = []any{
		map[string]any{
			"drawingId": "drw_faq_1",
			"version":   1,
			"resource": map[string]any{
				"path":      "assets/drawings/drw_faq_1-v1.svg",
				"sha256":    sha256Hex([]byte("<svg/>")),
				"mediaType": "image/svg+xml",
			},
		},
	}
	if err := ValidateV3(encodeManifest(t, manifestWithFaqDrawing), map[string][]byte{
		"faqs/faq-1/r1-en.json":            faqDrawingsBytes,
		"assets/drawings/drw_faq_1-v1.svg": []byte("<svg/>"),
	}); err != nil {
		t.Fatalf("V3 manifest with FAQ drawing binding rejected: %v", err)
	}
}

func TestValidateV3RejectsInvalidCases(t *testing.T) {
	cases := []struct {
		name      string
		mutate    func(manifest, faq map[string]any)
		dropFaq   bool
		corrupt   bool
		extraFile map[string][]byte
	}{
		{
			name:   "version 2 rejected",
			mutate: func(m, _ map[string]any) { m["version"] = 2 },
		},
		{
			name:   "version 1 rejected",
			mutate: func(m, _ map[string]any) { m["version"] = 1 },
		},
		{
			name:   "productVersion null rejected",
			mutate: func(m, _ map[string]any) { m["productVersion"] = nil },
		},
		{
			name: "productVersion object rejected",
			mutate: func(m, _ map[string]any) {
				m["productVersion"] = map[string]any{"productVersionId": "v1", "label": "1.0"}
			},
		},
		{
			name:   "unknown top-level field rejected",
			mutate: func(m, _ map[string]any) { m["unexpected"] = true },
		},
		{
			name:   "malformed generatedAt rejected",
			mutate: func(m, _ map[string]any) { m["generatedAt"] = "not-rfc3339" },
		},
		{
			name:   "non-string generatedAt rejected",
			mutate: func(m, _ map[string]any) { m["generatedAt"] = 123 },
		},
		{
			name:   "missing excerpts field rejected",
			mutate: func(m, _ map[string]any) { delete(m, "excerpts") },
		},
		{
			name:   "missing navigation field rejected",
			mutate: func(m, _ map[string]any) { delete(m, "navigation") },
		},
		{
			name:   "missing excerpt entry rejected",
			mutate: func(m, _ map[string]any) { m["excerpts"] = []any{} },
		},
		{
			name: "orphan excerpt rejected",
			mutate: func(m, _ map[string]any) {
				excerpts := m["excerpts"].([]any)
				m["excerpts"] = append(excerpts, map[string]any{"sourceBlockId": "not-a-ref", "available": false})
			},
		},
		{
			name: "unavailable excerpt with target rejected",
			mutate: func(m, _ map[string]any) {
				entry := m["excerpts"].([]any)[0].(map[string]any)
				entry["available"] = false
			},
		},
		{
			name: "unavailable excerpt with null target rejected",
			mutate: func(m, _ map[string]any) {
				entry := m["excerpts"].([]any)[0].(map[string]any)
				entry["available"] = false
				entry["target"] = nil
			},
		},
		{
			name: "excerpt identity mismatch rejected",
			mutate: func(m, _ map[string]any) {
				entry := m["excerpts"].([]any)[0].(map[string]any)
				entry["target"].(map[string]any)["blockId"] = "p-other"
			},
		},
		{
			name: "fallback excerpt rejected",
			mutate: func(m, _ map[string]any) {
				entry := m["excerpts"].([]any)[0].(map[string]any)
				entry["target"].(map[string]any)["locale"].(map[string]any)["fallback"] = true
			},
		},
		{
			name: "binding block in excerpt rejected",
			mutate: func(m, _ map[string]any) {
				entry := m["excerpts"].([]any)[0].(map[string]any)
				entry["target"].(map[string]any)["content"] = []any{
					map[string]any{"type": "image", "id": "p-target", "attrs": map[string]any{"assetId": "asset-1"}},
				}
			},
		},
		{
			name: "binding target absent rejected",
			mutate: func(m, _ map[string]any) {
				docs := m["documents"].([]any)
				docs[0].(map[string]any)["bindings"].(map[string]any)["documents"] = []any{
					map[string]any{"blockId": "p-source", "occurrenceId": "occ-1", "documentId": "doc-ghost", "targetLocale": "en"},
				}
			},
		},
		{
			name: "binding anchor absent rejected",
			mutate: func(m, _ map[string]any) {
				docs := m["documents"].([]any)
				docs[0].(map[string]any)["bindings"].(map[string]any)["documents"] = []any{
					map[string]any{"blockId": "ref-1", "documentId": "doc-target", "targetLocale": "en"},
				}
				body := docs[0].(map[string]any)["body"].(map[string]any)
				for _, item := range body["content"].([]any) {
					if block, ok := item.(map[string]any); ok && block["type"] == "documentRef" {
						block["attrs"].(map[string]any)["blockId"] = "p-nope"
					}
				}
				entry := m["excerpts"].([]any)[0].(map[string]any)
				entry["target"].(map[string]any)["blockId"] = "p-nope"
			},
		},
		{
			name:   "faq payload v1 rejected",
			mutate: func(_, f map[string]any) { f["version"] = 1 },
		},
		{
			name:   "faq payload v2 rejected",
			mutate: func(_, f map[string]any) { f["version"] = 2 },
		},
		{
			name:   "faq payload with empty applicableProductVersionIds rejected",
			mutate: func(_, f map[string]any) { f["applicableProductVersionIds"] = []any{} },
		},
		{
			name:   "faq payload with applicableProductVersionIds values rejected",
			mutate: func(_, f map[string]any) { f["applicableProductVersionIds"] = []any{"v1"} },
		},
		{
			name:   "faq payload with unknown key rejected",
			mutate: func(_, f map[string]any) { f["extra"] = "nope" },
		},
		{
			name:    "faq payload missing file rejected",
			dropFaq: true,
		},
		{
			name:    "faq payload sha256 mismatch rejected",
			corrupt: true,
		},
		{
			name: "asset resource sha256 mismatch rejected",
			mutate: func(m, _ map[string]any) {
				m["assets"] = []any{
					map[string]any{
						"assetId": "asset-1", "version": 1, "defaultAltText": "",
						"resource": map[string]any{
							"path":      "assets/asset-1/v1.png",
							"sha256":    sha256Hex([]byte("expected")),
							"mediaType": "image/png",
						},
					},
				}
			},
			extraFile: map[string][]byte{"assets/asset-1/v1.png": []byte("tampered")},
		},
		{
			name: "api resource sha256 mismatch rejected",
			mutate: func(m, _ map[string]any) {
				m["apis"] = []any{
					map[string]any{
						"scope": "project", "projectId": "project-1", "apiDefinitionId": "api-1",
						"definitionRevision": 1, "apiVersion": "1.0.0",
						"locale":   map[string]any{"target": "en", "actual": "en", "fallback": false},
						"audience": "Public", "title": "API", "route": "/en/api/api-1",
						"payload": map[string]any{
							"path":      "apis/api-1/r1-en.json",
							"sha256":    sha256Hex([]byte("expected")),
							"mediaType": "application/json",
						},
					},
				}
			},
			extraFile: map[string][]byte{"apis/api-1/r1-en.json": []byte("tampered")},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			faq := v3FaqPayload(t)
			faqBytes := encodeManifest(t, faq)
			manifest := v3Manifest(t, faqBytes)
			if tc.mutate != nil {
				tc.mutate(manifest, faq)
				faqBytes = encodeManifest(t, faq)
				if tc.name != "faq payload sha256 mismatch rejected" {
					manifest["faqs"].([]any)[0].(map[string]any)["payload"].(map[string]any)["sha256"] = sha256Hex(faqBytes)
				}
			}
			files := map[string][]byte{}
			if !tc.dropFaq {
				if tc.corrupt {
					files["faqs/faq-1/r1-en.json"] = []byte(`{"broken":true}`)
				} else {
					files["faqs/faq-1/r1-en.json"] = faqBytes
				}
			}
			for k, v := range tc.extraFile {
				files[k] = v
			}
			if err := ValidateV3(encodeManifest(t, manifest), files); err == nil {
				t.Fatalf("%s: invalid V3 manifest was accepted", tc.name)
			}
		})
	}
}

func TestValidateV3AcceptsDanglingLinkAndUnavailableExcerpt(t *testing.T) {
	faqBytes := encodeManifest(t, v3FaqPayload(t))
	manifest := v3Manifest(t, faqBytes)
	docs := manifest["documents"].([]any)
	source := docs[0].(map[string]any)
	source["bindings"].(map[string]any)["documents"] = []any{
		map[string]any{"blockId": "ref-1", "documentId": "doc-target", "targetLocale": "en"},
	}
	entry := manifest["excerpts"].([]any)[0].(map[string]any)
	delete(entry, "target")
	entry["available"] = false
	files := map[string][]byte{"faqs/faq-1/r1-en.json": faqBytes}
	if err := ValidateV3(encodeManifest(t, manifest), files); err != nil {
		t.Fatalf("degraded V3 manifest rejected: %v", err)
	}
}

func TestValidateV3AcceptsAndValidatesAssetMetadata(t *testing.T) {
	faqBytes := encodeManifest(t, v3FaqPayload(t))
	manifest := v3Manifest(t, faqBytes)
	payload := []byte("%PDF-1.4\n%ok\n")
	manifest["assets"] = []any{
		map[string]any{
			"assetId":        "asset-pdf-1",
			"version":        1,
			"defaultAltText": "",
			"name":           "领域驱动设计参考.pdf",
			"byteSize":       len(payload),
			"resource": map[string]any{
				"path":      "assets/asset-pdf-1/v1.pdf",
				"sha256":    sha256Hex(payload),
				"mediaType": "application/pdf",
			},
		},
	}
	files := map[string][]byte{
		"faqs/faq-1/r1-en.json":     faqBytes,
		"assets/asset-pdf-1/v1.pdf": payload,
	}
	if err := ValidateV3(encodeManifest(t, manifest), files); err != nil {
		t.Fatalf("V3 manifest with asset name and byteSize rejected: %v", err)
	}

	// Empty name rejected
	badName := v3Manifest(t, faqBytes)
	badName["assets"] = []any{
		map[string]any{
			"assetId":        "asset-pdf-1",
			"version":        1,
			"defaultAltText": "",
			"name":           "",
			"resource": map[string]any{
				"path":      "assets/asset-pdf-1/v1.pdf",
				"sha256":    sha256Hex(payload),
				"mediaType": "application/pdf",
			},
		},
	}
	if err := ValidateV3(encodeManifest(t, badName), files); err == nil {
		t.Fatalf("expected empty asset name to be rejected")
	}

	// Negative byteSize rejected
	badSize := v3Manifest(t, faqBytes)
	badSize["assets"] = []any{
		map[string]any{
			"assetId":        "asset-pdf-1",
			"version":        1,
			"defaultAltText": "",
			"byteSize":       -1,
			"resource": map[string]any{
				"path":      "assets/asset-pdf-1/v1.pdf",
				"sha256":    sha256Hex(payload),
				"mediaType": "application/pdf",
			},
		},
	}
	if err := ValidateV3(encodeManifest(t, badSize), files); err == nil {
		t.Fatalf("expected negative asset byteSize to be rejected")
	}
}

func TestValidateV3FilesBoardsAndInlineLinks(t *testing.T) {
	pdfBytes := []byte("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n")
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>`)
	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	faqBytes := encodeManifest(t, v3FaqPayload(t))
	manifest := v3Manifest(t, faqBytes)

	manifest["files"] = []any{
		map[string]any{
			"documentId":       "file-1",
			"spaceId":          "space-1",
			"version":          1,
			"locale":           map[string]any{"target": "en", "actual": "en", "fallback": false},
			"audience":         "Public",
			"title":            "Guide PDF",
			"description":      "Reference guide",
			"route":            "/en/guide-pdf",
			"originalFilename": "guide.pdf",
			"extension":        ".pdf",
			"mediaType":        "application/pdf",
			"byteSize":         len(pdfBytes),
			"previewKind":      "pdf",
			"resource": map[string]any{
				"path":      "files/file-1/v1.pdf",
				"sha256":    sha256Hex(pdfBytes),
				"mediaType": "application/pdf",
			},
		},
	}
	manifest["boards"] = []any{
		map[string]any{
			"documentId":     "board-1",
			"spaceId":        "space-1",
			"version":        1,
			"drawingId":      "drw-1",
			"drawingVersion": 1,
			"locale":         map[string]any{"target": "en", "actual": "en", "fallback": false},
			"audience":       "Public",
			"title":          "Arch Board",
			"description":    "System topology",
			"route":          "/en/arch-board",
			"extractedText":  "Gateway Billing DB",
			"svg": map[string]any{
				"path":      "assets/drawings/drw-1-v1.svg",
				"sha256":    sha256Hex(svgBytes),
				"mediaType": "image/svg+xml",
			},
			"png": map[string]any{
				"path":      "assets/drawings/drw-1-v1.png",
				"sha256":    sha256Hex(pngBytes),
				"mediaType": "image/png",
			},
		},
	}
	manifest["navigation"] = []any{
		map[string]any{
			"targetLocale": "en",
			"items": []any{
				map[string]any{"kind": "page", "id": "nav-f1", "label": "Guide PDF", "target": map[string]any{"kind": "file", "documentId": "file-1"}},
				map[string]any{"kind": "page", "id": "nav-b1", "label": "Arch Board", "target": map[string]any{"kind": "board", "documentId": "board-1"}},
			},
		},
	}
	// Inline documentLink pointing to file-1 and board-1 inside document 0.
	doc := manifest["documents"].([]any)[0].(map[string]any)
	bodyContent := doc["body"].(map[string]any)["content"].([]any)
	bodyContent = append(bodyContent, map[string]any{
		"type": "paragraph",
		"id":   "p-links",
		"content": []any{
			map[string]any{"type": "text", "text": "PDF", "marks": []any{
				map[string]any{"type": "documentLink", "attrs": map[string]any{
					"occurrenceId": "occ-file-1", "documentId": "file-1",
				}},
			}},
			map[string]any{"type": "text", "text": " and "},
			map[string]any{"type": "text", "text": "Board", "marks": []any{
				map[string]any{"type": "documentLink", "attrs": map[string]any{
					"occurrenceId": "occ-board-1", "documentId": "board-1",
				}},
			}},
		},
	})
	doc["body"].(map[string]any)["content"] = bodyContent
	docBindings := doc["bindings"].(map[string]any)["documents"].([]any)
	docBindings = append(docBindings,
		map[string]any{"blockId": "p-links", "occurrenceId": "occ-file-1", "documentId": "file-1", "targetLocale": "en"},
		map[string]any{"blockId": "p-links", "occurrenceId": "occ-board-1", "documentId": "board-1", "targetLocale": "en"},
	)
	doc["bindings"].(map[string]any)["documents"] = docBindings

	files := map[string][]byte{
		"faqs/faq-1/r1-en.json":        faqBytes,
		"files/file-1/v1.pdf":          pdfBytes,
		"assets/drawings/drw-1-v1.svg": svgBytes,
		"assets/drawings/drw-1-v1.png": pngBytes,
	}
	if err := ValidateV3(encodeManifest(t, manifest), files); err != nil {
		t.Fatalf("V3 manifest with files/boards and inline links rejected: %v", err)
	}

	// Shared drawing SVG with identical metadata in drawings[] is valid.
	withDrawing := manifest
	withDrawing["drawings"] = []any{
		map[string]any{
			"drawingId": "drw-1",
			"version":   1,
			"resource": map[string]any{
				"path":      "assets/drawings/drw-1-v1.svg",
				"sha256":    sha256Hex(svgBytes),
				"mediaType": "image/svg+xml",
			},
		},
	}
	if err := ValidateV3(encodeManifest(t, withDrawing), files); err != nil {
		t.Fatalf("V3 manifest sharing drawing SVG between drawings[] and boards[] rejected: %v", err)
	}

	// Invalid previewKind rejected.
	badPreview := manifest
	badPreview["files"].([]any)[0].(map[string]any)["previewKind"] = "docx"
	if err := ValidateV3(encodeManifest(t, badPreview), files); err == nil {
		t.Fatalf("expected invalid previewKind to be rejected")
	}
	badPreview["files"].([]any)[0].(map[string]any)["previewKind"] = "pdf"

	// Non-SVG board svg mediaType rejected.
	badSvg := manifest
	badSvg["boards"].([]any)[0].(map[string]any)["svg"].(map[string]any)["mediaType"] = "image/png"
	if err := ValidateV3(encodeManifest(t, badSvg), files); err == nil {
		t.Fatalf("expected non-SVG board svg mediaType to be rejected")
	}
}
