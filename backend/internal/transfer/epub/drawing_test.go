package epub

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func TestEPUBDrawingBlockEmbedsSVGAndDegradesWhenMissing(t *testing.T) {
	t.Parallel()

	pngBytes := tinyPNG(t)
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_svg",
				"attrs": map[string]any{
					"drawingId": "drw_epub_1",
					"version":   float64(2),
					"title":     "Event Pipeline",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_png",
				"attrs": map[string]any{
					"drawingId": "drw_epub_2",
					"version":   float64(1),
					"title":     "PNG Only",
				},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_missing",
				"attrs": map[string]any{
					"drawingId": "drw_epub_missing",
					"version":   float64(1),
					"title":     "Removed Diagram",
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			switch drawingID {
			case "drw_epub_1":
				return &transfer.ExportDrawing{
					DrawingID: drawingID,
					Version:   version,
					Title:     "Event Pipeline",
					SvgData:   []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="300" height="120"/></svg>`),
				}, nil
			case "drw_epub_2":
				return &transfer.ExportDrawing{
					DrawingID: drawingID,
					Version:   version,
					Title:     "PNG Only",
					PngData:   pngBytes,
				}, nil
			default:
				return nil, nil
			}
		},
	}

	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp_epub",
		SpaceName:   "Drawings",
		ProjectName: "DocFabric",
		Locale:      "en",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "n1",
				Kind:                transfer.NodeKindDocument,
				DocumentID:          "doc_1",
				Title:               "Architecture",
				Position:            1,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content: &transfer.DocumentContent{
					DocumentID: "doc_1",
					Locale:     "en",
					Title:      "Architecture",
					Body:       body,
				},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	res, err := ExportSpaceWithResolver(context.Background(), bundle, Options{BookTitle: "Drawings"}, resolver)
	if err != nil {
		t.Fatalf("ExportSpaceWithResolver: %v", err)
	}

	zr, err := zip.NewReader(bytes.NewReader(res.Data), int64(len(res.Data)))
	if err != nil {
		t.Fatalf("open epub zip: %v", err)
	}
	files := make(map[string]string, len(zr.File))
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(rc)
		_ = rc.Close()
		files[f.Name] = string(raw)
	}

	if _, ok := files["OEBPS/assets/drawings/drw_epub_1-v2.svg"]; !ok {
		t.Fatalf("expected SVG drawing asset in EPUB")
	}
	if _, ok := files["OEBPS/assets/drawings/drw_epub_2-v1.png"]; !ok {
		t.Fatalf("expected PNG fallback drawing asset in EPUB")
	}

	var chapterXHTML string
	for name, content := range files {
		if strings.HasPrefix(name, "OEBPS/chapters/") && strings.HasSuffix(name, ".xhtml") {
			assertValidXML(t, name, []byte(content))
			chapterXHTML += content
		}
	}
	if !strings.Contains(chapterXHTML, `src="../assets/drawings/drw_epub_1-v2.svg"`) {
		t.Fatalf("chapter XHTML missing SVG <img> ref:\n%s", chapterXHTML)
	}
	if !strings.Contains(chapterXHTML, `src="../assets/drawings/drw_epub_2-v1.png"`) {
		t.Fatalf("chapter XHTML missing PNG <img> ref:\n%s", chapterXHTML)
	}
	if !strings.Contains(chapterXHTML, "Removed Diagram") {
		t.Fatalf("chapter XHTML missing missing-drawing placeholder:\n%s", chapterXHTML)
	}
	if len(bundle.Warnings) == 0 || bundle.Warnings[0].Code != coreapi.ExportWarningImageUnavailable {
		t.Fatalf("expected image_unavailable warning for missing drawing, got %+v", bundle.Warnings)
	}
}
