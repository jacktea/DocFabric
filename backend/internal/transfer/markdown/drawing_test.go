package markdown_test

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
)

func TestMarkdownSingleAndSpaceZipDrawingRoundtripAndSecurity(t *testing.T) {
	t.Parallel()

	schemaJSON := []byte(`{"schemaVersion":1,"viewport":{"width":480,"height":240},"elements":[{"id":"el_1","kind":"rectangle","text":"Core Router"},{"id":"el_2","kind":"text","text":"Edge POP"}],"edges":[{"id":"ed_1","label":"gRPC"}]}`)
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240"><rect width="120" height="60" fill="#1D4ED8"/></svg>`)

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "heading",
				"id":   "h1",
				"attrs": map[string]any{
					"level": float64(1),
				},
				"content": []any{
					map[string]any{"type": "text", "text": "Network Guide"},
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_1",
				"attrs": map[string]any{
					"drawingId": "drw_net",
					"version":   float64(3),
					"title":     "Routing Topology",
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			if drawingID == "drw_net" && version == 3 {
				return &transfer.ExportDrawing{
					DrawingID:  drawingID,
					Version:    version,
					Title:      "Routing Topology",
					WidthPx:    480,
					HeightPx:   240,
					SvgData:    svgBytes,
					SchemaData: schemaJSON,
				}, nil
			}
			return nil, nil
		},
	}

	// 1. Single-document Markdown export yields a ZIP when drawing SVG is referenced.
	singleBundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc_single",
		Locale:     "en",
		Title:      "Network Guide",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	singleRes, err := markdown.ExportSingleDocument(singleBundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	if !singleRes.IsZip {
		t.Fatalf("expected single doc with drawing to export zip")
	}

	// 2. Space Markdown ZIP export writes paired .svg + .drawing.json + reversible metadata.
	spaceBundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp_net",
		SpaceName:   "Networking",
		ProjectName: "DocFabric",
		Locale:      "en",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "n1",
				Kind:                transfer.NodeKindDocument,
				DocumentID:          "doc_single",
				Title:               "Network Guide",
				Position:            1,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc_single",
					Locale:     "en",
					Title:      "Network Guide",
					Body:       body,
				},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}
	spaceRes, err := markdown.ExportSpaceZip(spaceBundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSpaceZip: %v", err)
	}

	zr, err := zip.NewReader(bytes.NewReader(spaceRes.Data), int64(len(spaceRes.Data)))
	if err != nil {
		t.Fatalf("open space zip: %v", err)
	}
	entries := make(map[string]string, len(zr.File))
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(rc)
		_ = rc.Close()
		entries[f.Name] = string(raw)
	}

	svgPath := "assets/drawings/drw_net-v3.svg"
	schemaPath := "assets/drawings/drw_net-v3.drawing.json"
	if entries[svgPath] != string(svgBytes) {
		t.Fatalf("exported SVG mismatch: %q", entries[svgPath])
	}
	if entries[schemaPath] != string(schemaJSON) {
		t.Fatalf("exported schema JSON mismatch: %q", entries[schemaPath])
	}
	mdContent := entries["Network Guide.md"]
	if !strings.Contains(mdContent, `<!-- docfabric:drawing`) || !strings.Contains(mdContent, `"drawingId":"drw_net"`) {
		t.Fatalf("exported Markdown missing reversible drawing comment:\n%s", mdContent)
	}
	if !strings.Contains(mdContent, `![Routing Topology](./assets/drawings/drw_net-v3.svg)`) {
		t.Fatalf("exported Markdown missing drawing image link:\n%s", mdContent)
	}

	// 3. Roundtrip Space Markdown ZIP import reconstructs drawingBlock + ImportedDrawing.
	parsed, err := markdown.ParseArchive(spaceRes.Data, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(roundtrip): %v", err)
	}
	if len(parsed.Drawings) != 1 {
		t.Fatalf("expected 1 parsed drawing, got %d (%+v)", len(parsed.Drawings), parsed.Drawings)
	}
	drw := parsed.Drawings[0]
	if drw.Title != "Routing Topology" || drw.WidthPx != 480 || drw.HeightPx != 240 {
		t.Fatalf("parsed drawing metadata mismatch: %+v", drw)
	}
	parsedSchema, err := transfer.ValidateDrawingSchema(string(drw.SchemaBytes))
	if err != nil {
		t.Fatalf("ValidateDrawingSchema(roundtrip): %v", err)
	}
	extracted := transfer.ExtractDrawingText(parsedSchema)
	if !strings.Contains(extracted, "Core Router") || !strings.Contains(extracted, "gRPC") {
		t.Fatalf("parsed drawing extractedText missing nodes/edges: %q", extracted)
	}
	if len(parsed.OrderedDocs) != 1 {
		t.Fatalf("expected 1 document, got %d", len(parsed.OrderedDocs))
	}
	docBody := parsed.OrderedDocs[0].Parsed.Body
	assertValidKDoc(t, docBody)
	blocks := docBody["content"].([]any)
	foundDrawingBlock := false
	for _, rawBlk := range blocks {
		blk, _ := rawBlk.(map[string]any)
		if blk["type"] == "drawingBlock" {
			foundDrawingBlock = true
			attrs := blk["attrs"].(map[string]any)
			if attrs["drawingId"] != drw.PlaceholderDrawingID || fmt.Sprint(attrs["version"]) != "1" {
				t.Fatalf("unexpected rebuilt drawingBlock attrs: %+v (want drawingId=%q version=1)", attrs, drw.PlaceholderDrawingID)
			}
		}
	}
	if !foundDrawingBlock {
		t.Fatalf("roundtrip ParseArchive did not rebuild drawingBlock: %+v", blocks)
	}

	// 4. Unsafe paired SVG (<script>) rejects paired import safely with image_unavailable warning.
	unsafeZip := buildTestZip(t, map[string]string{
		"guide.md":                            "# Guide\n\n![Evil](assets/drawings/bad-v1.svg)\n",
		"assets/drawings/bad-v1.svg":          `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script>alert(1)</script></svg>`,
		"assets/drawings/bad-v1.drawing.json": string(schemaJSON),
	})
	unsafeParsed, err := markdown.ParseArchive(unsafeZip, markdown.ArchiveParseOptions{})
	if err != nil {
		t.Fatalf("ParseArchive(unsafe SVG) err=%v", err)
	}
	if len(unsafeParsed.Drawings) != 0 {
		t.Fatalf("unsafe drawing SVG must not produce ImportedDrawing, got %+v", unsafeParsed.Drawings)
	}
	if len(unsafeParsed.Warnings) == 0 || unsafeParsed.Warnings[0].Code != coreapi.ImportWarningImageUnavailable {
		t.Fatalf("expected image_unavailable warning for unsafe SVG, got %+v", unsafeParsed.Warnings)
	}
	for _, rawBlk := range unsafeParsed.OrderedDocs[0].Parsed.Body["content"].([]any) {
		if blk, _ := rawBlk.(map[string]any); blk["type"] == "drawingBlock" {
			t.Fatalf("unsafe SVG must not produce a drawingBlock")
		}
	}
}
