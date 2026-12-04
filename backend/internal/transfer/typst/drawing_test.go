package typst_test

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"os/exec"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
)

func makeInlinePNG(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 37, G: 99, B: 235, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func TestGenerateDrawingBlockVectorSVGPNGFallbackAndMissingCard(t *testing.T) {
	t.Parallel()

	pngBytes := makeInlinePNG(16, 16)

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_svg",
				"attrs": map[string]any{
					"drawingId": "drw_svg",
					"version":   float64(1),
					"title":     "Vector Topology",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_png",
				"attrs": map[string]any{
					"drawingId": "drw_png",
					"version":   float64(2),
					"title":     "PNG Fallback Flow",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_missing",
				"attrs": map[string]any{
					"drawingId": "drw_missing",
					"version":   float64(1),
					"title":     "Lost Whiteboard",
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			switch drawingID {
			case "drw_svg":
				return &transfer.ExportDrawing{
					DrawingID: drawingID,
					Version:   version,
					Title:     "Vector Topology",
					WidthPx:   320,
					HeightPx:  180,
					SvgData:   []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect x="10" y="10" width="120" height="60" fill="#2563EB"/><text x="20" y="45" fill="#FFFFFF">Gateway</text></svg>`),
				}, nil
			case "drw_png":
				return &transfer.ExportDrawing{
					DrawingID: drawingID,
					Version:   version,
					Title:     "PNG Fallback Flow",
					WidthPx:   16,
					HeightPx:  16,
					PngData:   pngBytes,
				}, nil
			default:
				return nil, nil
			}
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc_draw",
		Locale:     "en",
		Title:      "Drawing PDF",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}

	filePaths := make(map[string]bool, len(pkg.Files))
	for _, f := range pkg.Files {
		filePaths[f.RelPath] = true
	}
	if !filePaths["assets/drawings/drw_svg-v1.svg"] {
		t.Fatalf("expected SVG staged in typst package files, got=%v", filePaths)
	}
	if !filePaths["assets/drawings/drw_png-v2.png"] {
		t.Fatalf("expected fallback PNG staged in typst package files, got=%v", filePaths)
	}
	if !strings.Contains(pkg.MainTypst, `assets/drawings/drw_svg-v1.svg`) || !strings.Contains(pkg.MainTypst, `Vector Topology`) {
		t.Fatalf("MainTypst missing SVG drawing embed:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `assets/drawings/drw_png-v2.png`) || !strings.Contains(pkg.MainTypst, `PNG Fallback Flow`) {
		t.Fatalf("MainTypst missing PNG fallback embed:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `Lost Whiteboard`) || !strings.Contains(pkg.MainTypst, `#df-card("Drawing"`) {
		t.Fatalf("MainTypst missing degraded placeholder card:\n%s", pkg.MainTypst)
	}

	if len(bundle.Warnings) == 0 || bundle.Warnings[0].Code != coreapi.ExportWarningImageUnavailable {
		t.Fatalf("expected image_unavailable warning, got %+v", bundle.Warnings)
	}

	// Compile end-to-end with real typst binary when present on host.
	if typstPath, lookErr := exec.LookPath("typst"); lookErr == nil {
		res, compileErr := typst.NewCompiler(typst.CompilerConfig{BinPath: typstPath}).Compile(context.Background(), pkg)
		if compileErr != nil {
			t.Fatalf("real typst compile with drawingBlock SVG/PNG failed: %v", compileErr)
		}
		if len(res.PDF) < 100 || string(res.PDF[:4]) != "%PDF" {
			t.Fatalf("unexpected PDF output (%d bytes)", len(res.PDF))
		}
	}
}
