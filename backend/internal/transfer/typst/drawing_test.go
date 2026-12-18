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
	combined := pkg.CombinedTypst()
	if !strings.Contains(combined, `/assets/drawings/drw_svg-v1.svg`) || !strings.Contains(combined, `Vector Topology`) {
		t.Fatalf("CombinedTypst missing SVG drawing embed:\n%s", combined)
	}
	if !strings.Contains(combined, `/assets/drawings/drw_png-v2.png`) || !strings.Contains(combined, `PNG Fallback Flow`) {
		t.Fatalf("CombinedTypst missing PNG fallback embed:\n%s", combined)
	}
	if !strings.Contains(combined, `Lost Whiteboard`) || !strings.Contains(combined, `#df-card("Drawing"`) {
		t.Fatalf("CombinedTypst missing degraded placeholder card:\n%s", combined)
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

func TestTypstImageAndDrawingHorizontalAlignment(t *testing.T) {
	t.Parallel()

	pngBytes := makeInlinePNG(120, 60)
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120"><rect width="240" height="120" fill="#2563EB"/></svg>`)

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "image",
				"id":   "img_default_left",
				"attrs": map[string]any{
					"assetId": "ast_img",
					"altText": "Default Left Image",
					"width":   float64(180),
				},
			},
			map[string]any{
				"type": "image",
				"id":   "img_right_nocap",
				"attrs": map[string]any{
					"assetId": "ast_img",
					"altText": "",
					"width":   float64(180),
					"align":   "right",
				},
			},
			map[string]any{
				"type": "image",
				"id":   "img_center_cap",
				"attrs": map[string]any{
					"assetId": "ast_img",
					"altText": "Centered Image",
					"width":   float64(180),
					"align":   "center",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "drw_left",
				"attrs": map[string]any{
					"drawingId": "drw_align",
					"version":   float64(1),
					"title":     "Left Drawing",
					"width":     float64(200),
					"align":     "left",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "drw_right",
				"attrs": map[string]any{
					"drawingId": "drw_align",
					"version":   float64(1),
					"title":     "Right Drawing",
					"width":     float64(200),
					"align":     "right",
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID:   assetID,
				Filename:  "sample.png",
				MediaType: "image/png",
				ByteSize:  int64(len(pngBytes)),
				Data:      pngBytes,
			}, nil
		},
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			return &transfer.ExportDrawing{
				DrawingID: drawingID,
				Version:   version,
				Title:     "Board",
				WidthPx:   240,
				HeightPx:  120,
				SvgData:   svgBytes,
			}, nil
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc_align",
		Locale:     "zh-CN",
		Title:      "Alignment Test",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}

	combined := pkg.CombinedTypst()
	for _, want := range []string{
		`#df-figure(left, box(width: auto, image("/assets/`,
		`Default Left Image]`,
		`#block(above: 0.85em, below: 0.95em, width: 100%, align(right, box(width: auto, image("/assets/`,
		`#df-figure(center, box(width: auto, image("/assets/`,
		`Centered Image]`,
		`Left Drawing]`,
		`Right Drawing]`,
		`#df-figure(right, box(width: auto, image("/assets/drawings/drw_align-v1.svg"`,
	} {
		if !strings.Contains(combined, want) {
			t.Fatalf("expected CombinedTypst to contain %q, got:\n%s", want, combined)
		}
	}

	if typstPath, lookErr := exec.LookPath("typst"); lookErr == nil {
		res, compileErr := typst.NewCompiler(typst.CompilerConfig{BinPath: typstPath}).Compile(context.Background(), pkg)
		if compileErr != nil {
			t.Fatalf("real typst compile for image/drawing alignment failed: %v", compileErr)
		}
		if len(res.PDF) < 100 || string(res.PDF[:4]) != "%PDF" {
			t.Fatalf("unexpected PDF output (%d bytes)", len(res.PDF))
		}
	}
}
