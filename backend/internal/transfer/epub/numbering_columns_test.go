package epub_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"io"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/epub"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
)

func TestEPUBNumberingListCyclesAndColumnsExport(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-epub-1",
				"attrs":   map[string]any{"level": float64(1), "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "Guide Intro"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-epub-2",
				"attrs":   map[string]any{"level": float64(2), "numbering": true, "numberingStart": float64(3)},
				"content": []any{map[string]any{"type": "text", "text": "Grid Details"}},
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-epub",
				"attrs": map[string]any{"start": float64(4)},
				"content": []any{
					map[string]any{"type": "listItem", "id": "li-e1", "content": []any{map[string]any{"type": "paragraph", "id": "p-e1", "content": []any{map[string]any{"type": "text", "text": "Fourth item"}}}}},
				},
			},
			map[string]any{
				"type":  "columns",
				"id":    "cols-epub",
				"attrs": map[string]any{"gap": float64(20)},
				"content": []any{
					map[string]any{
						"type":    "column",
						"id":      "col-e1",
						"attrs":   map[string]any{"width": float64(35)},
						"content": []any{map[string]any{"type": "paragraph", "id": "p-ce1", "content": []any{map[string]any{"type": "text", "text": "Left EPUB col"}}}},
					},
					map[string]any{
						"type":    "column",
						"id":      "col-e2",
						"attrs":   map[string]any{"width": float64(65)},
						"content": []any{map[string]any{"type": "paragraph", "id": "p-ce2", "content": []any{map[string]any{"type": "text", "text": "Right EPUB col"}}}},
					},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-epub-num-cols",
		Locale:     "zh-CN",
		Title:      "Guide Intro",
		Body:       body,
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	res, err := epub.ExportSpace(bundle, epub.Options{BookTitle: "EPUB Book"})
	if err != nil {
		t.Fatalf("epub.ExportSpace: %v", err)
	}

	zr, err := zip.NewReader(bytes.NewReader(res.Data), int64(len(res.Data)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}

	var bookCSS, docXHTML, navXHTML string
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		raw, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasSuffix(f.Name, ".xhtml") {
			dec := xml.NewDecoder(bytes.NewReader(raw))
			for {
				if _, err := dec.Token(); err != nil {
					if err == io.EOF {
						break
					}
					t.Fatalf("%s invalid XHTML: %v\n%s", f.Name, err, string(raw))
				}
			}
		}
		switch f.Name {
		case "OEBPS/styles/book.css":
			bookCSS = string(raw)
		case "OEBPS/nav.xhtml":
			navXHTML = string(raw)
		default:
			if strings.HasPrefix(f.Name, "OEBPS/chapters/doc-") {
				docXHTML = string(raw)
			}
		}
	}

	for _, cssRule := range []string{
		"list-style-type: disc",
		"list-style-type: circle",
		"list-style-type: square",
		"list-style-type: decimal",
		"list-style-type: lower-alpha",
		"list-style-type: lower-roman",
		"div.df-columns",
		"@media (max-width: 720px)",
	} {
		if !strings.Contains(bookCSS, cssRule) {
			t.Errorf("book.css missing %q", cssRule)
		}
	}

	for _, xhtmlBit := range []string{
		`<span class="df-heading-number">1</span> Guide Intro`,
		`<span class="df-heading-number">1.3</span> Grid Details`,
		`<ol start="4"`,
		`<div class="df-columns"`,
		`grid-template-columns:minmax(0, 35fr) minmax(0, 65fr);gap:20px`,
		`Left EPUB col`,
		`Right EPUB col`,
	} {
		if !strings.Contains(docXHTML, xhtmlBit) {
			t.Errorf("chapter XHTML missing %q\n%s", xhtmlBit, docXHTML)
		}
	}
	if !strings.Contains(navXHTML, "1.3 Grid Details") {
		t.Errorf("expected numbered subheading in nav.xhtml, got:\n%s", navXHTML)
	}
}
