package transfer_test

import (
	"context"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func TestValidateDrawingHelpers(t *testing.T) {
	t.Parallel()

	schemaRaw := `{
		"schemaVersion": 1,
		"viewport": {"width": 640, "height": 360},
		"elements": [
			{"id": "el_1", "kind": "rectangle", "text": "API Gateway"},
			{"id": "el_2", "kind": "text", "text": "Auth Service"}
		],
		"edges": [
			{"id": "ed_1", "label": "JWT"}
		]
	}`
	parsed, err := transfer.ValidateDrawingSchema(schemaRaw)
	if err != nil {
		t.Fatalf("ValidateDrawingSchema(valid): %v", err)
	}
	if _, err := transfer.ValidateDrawingSchema(`{"schemaVersion":2,"elements":[],"edges":[]}`); err == nil {
		t.Fatalf("expected invalid schemaVersion rejected")
	}

	gotText := transfer.ExtractDrawingText(parsed)
	for _, want := range []string{"API Gateway", "Auth Service", "JWT"} {
		if !strings.Contains(gotText, want) {
			t.Fatalf("ExtractDrawingText missing %q in %q", want, gotText)
		}
	}

	validSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="100" height="50"/></svg>`)
	if err := transfer.ValidateDrawingSVG(validSVG); err != nil {
		t.Fatalf("ValidateDrawingSVG(valid): %v", err)
	}
	w, h := transfer.ExtractSVGDimensions(validSVG)
	if w != 640 || h != 360 {
		t.Fatalf("ExtractSVGDimensions = (%d,%d), want (640,360)", w, h)
	}

	unsafeSVGs := [][]byte{
		[]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`),
		[]byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect onclick="evil()"/></svg>`),
		[]byte(`<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)">x</a></svg>`),
		[]byte(`<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>hi</div></foreignObject></svg>`),
	}
	for i, bad := range unsafeSVGs {
		if err := transfer.ValidateDrawingSVG(bad); err == nil {
			t.Fatalf("unsafe SVG case %d must be rejected", i)
		}
	}
}

func TestResolveDrawingBlockAndUnavailableDegradation(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_ok",
				"attrs": map[string]any{
					"drawingId": "drw_arch",
					"version":   float64(2),
					"title":     "System Architecture",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_missing",
				"attrs": map[string]any{
					"drawingId": "drw_missing",
					"version":   float64(1),
					"title":     "Missing Diagram",
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			if drawingID == "drw_arch" && version == 2 {
				return &transfer.ExportDrawing{
					DrawingID:  "drw_arch",
					Version:    2,
					Title:      "System Architecture",
					WidthPx:    640,
					HeightPx:   360,
					SvgData:    []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="64" height="36"/></svg>`),
					SchemaData: []byte(`{"schemaVersion":1,"viewport":{"width":640,"height":360},"elements":[],"edges":[]}`),
				}, nil
			}
			return nil, nil
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc_1",
		Locale:     "en",
		Title:      "Architecture",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	key := transfer.DrawingKey("drw_arch", 2)
	if len(bundle.Drawings) != 1 || bundle.Drawings[key] == nil {
		t.Fatalf("expected 1 resolved drawing in bundle at %q, got %+v", key, bundle.Drawings)
	}
	if len(bundle.OrderedDocs[0].ReferencedDrawings) != 1 || bundle.OrderedDocs[0].ReferencedDrawings[0] != key {
		t.Fatalf("ReferencedDrawings = %+v, want [%s]", bundle.OrderedDocs[0].ReferencedDrawings, key)
	}
	if len(bundle.Warnings) != 1 || bundle.Warnings[0].Code != coreapi.ExportWarningImageUnavailable {
		t.Fatalf("expected 1 image_unavailable warning for missing drawing, got %+v", bundle.Warnings)
	}
	blkMissing := bundle.OrderedDocs[0].ResolvedBlocks[1]
	if !blkMissing.Unavailable || !strings.Contains(blkMissing.PlaceholderText, "Missing Diagram") {
		t.Fatalf("unexpected degraded block: %+v", blkMissing)
	}
}
