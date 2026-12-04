package docx_test

import (
	"context"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/docx"
)

func TestDOCXDrawingBlockEmbedsPNGAndDegradesWhenMissing(t *testing.T) {
	t.Parallel()

	pngData := makeTestPNG(120, 80)
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_ok",
				"attrs": map[string]any{
					"drawingId": "drw_docx_1",
					"version":   float64(3),
					"title":     "Deployment Topology",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_nopng",
				"attrs": map[string]any{
					"drawingId": "drw_docx_svgonly",
					"version":   float64(1),
					"title":     "SVG Only Diagram",
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			switch drawingID {
			case "drw_docx_1":
				return &transfer.ExportDrawing{
					DrawingID: drawingID,
					Version:   version,
					Title:     "Deployment Topology",
					WidthPx:   120,
					HeightPx:  80,
					PngData:   pngData,
				}, nil
			case "drw_docx_svgonly":
				return &transfer.ExportDrawing{
					DrawingID: drawingID,
					Version:   version,
					Title:     "SVG Only Diagram",
					SvgData:   []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"></svg>`),
				}, nil
			default:
				return nil, nil
			}
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc_docx_draw",
		Locale:     "en",
		Title:      "Docx Drawings",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	docxBytes, err := docx.RenderDocument(bundle, bundle.OrderedDocs[0], docx.Options{})
	if err != nil {
		t.Fatalf("docx.RenderDocument: %v", err)
	}
	parts := validateAllXMLParts(t, docxBytes)

	hasMedia := false
	for name := range parts {
		if strings.HasPrefix(name, "word/media/") {
			hasMedia = true
		}
	}
	if !hasMedia {
		t.Fatalf("expected embedded PNG under word/media/, got %d parts", len(parts))
	}

	docXML := string(parts["word/document.xml"])
	if !strings.Contains(docXML, "Deployment Topology") {
		t.Fatalf("document.xml missing caption for embedded drawing")
	}
	if !strings.Contains(docXML, "SVG Only Diagram") {
		t.Fatalf("document.xml missing degraded title placeholder box for PNG-less drawing")
	}

	foundWarn := false
	for _, w := range bundle.Warnings {
		if w.Code == coreapi.ExportWarningImageUnavailable {
			foundWarn = true
		}
	}
	if !foundWarn {
		t.Fatalf("expected image_unavailable warning for PNG-less drawingBlock, got %+v", bundle.Warnings)
	}
}
