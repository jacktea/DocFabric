package typst_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
)

type mediaSample struct {
	id        string
	filename  string
	mediaType string
	data      []byte
	valid     bool
}

var (
	fuzzValidPNG        []byte
	fuzzTruncatedPNG    []byte
	fuzzValidJPEG       []byte
	fuzzTruncatedJPEG   []byte
	fuzzValidGIF        []byte
	fuzzValidWebP       []byte
	fuzzCorruptWebP     []byte
	fuzzValidSVG        []byte
	fuzzMalformedSVG    []byte
	fuzzUnsupportedAVIF []byte
	fuzzUnsupportedBMP  []byte
	fuzzUnsupportedICO  []byte
	fuzzUnsupportedTIFF []byte
	fuzzUnsupportedHEIC []byte
	fuzzMediaCatalog    []mediaSample
)

func init() {
	fuzzValidPNG = makeTestPNGBytes(4, 4)
	if len(fuzzValidPNG) > 33 {
		fuzzTruncatedPNG = append([]byte(nil), fuzzValidPNG[:33]...)
	} else {
		fuzzTruncatedPNG = append([]byte(nil), fuzzValidPNG...)
	}
	fuzzValidJPEG = makeTestJPEGBytes(4, 4)
	if idx := bytes.Index(fuzzValidJPEG, []byte{0xFF, 0xDA}); idx > 0 {
		fuzzTruncatedJPEG = append([]byte(nil), fuzzValidJPEG[:idx]...)
	} else {
		fuzzTruncatedJPEG = []byte{0xFF, 0xD8, 0xFF, 0xE0}
	}
	fuzzValidGIF = makeTestGIFBytes(4, 4)
	var err error
	fuzzValidWebP, err = base64.StdEncoding.DecodeString("UklGRjgAAABXRUJQVlA4ICwAAABwAQCdASoBAAEAAgA0JaACdAFAAAD+7/3DBskU3I/+5wP/9sn//2yf+pAAAA==")
	if err != nil {
		panic(err)
	}
	fuzzCorruptWebP = []byte("RIFF\x20\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00corrupt-webp!")
	fuzzValidSVG = []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="0 0 80 40"><rect width="80" height="40" fill="#2563EB"/><text x="10" y="24" fill="#FFFFFF">DF</text></svg>`)
	fuzzMalformedSVG = []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect>`)
	fuzzUnsupportedAVIF = []byte("\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf")
	fuzzUnsupportedBMP = []byte("BM\x1e\x00\x00\x00\x00\x00\x00\x00\x1a\x00\x00\x00\x0c\x00\x00\x00\x01\x00\x01\x00\x01\x00\x18\x00\x00\x00\xff\x00")
	fuzzUnsupportedICO = []byte{0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x20, 0x00}
	fuzzUnsupportedTIFF = []byte{'I', 'I', 42, 0, 8, 0, 0, 0}
	fuzzUnsupportedHEIC = []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heic")

	fuzzMediaCatalog = []mediaSample{
		{id: "asset-png", filename: "valid.png", mediaType: "image/png", data: fuzzValidPNG, valid: true},
		{id: "asset-jpg", filename: "valid.jpg", mediaType: "image/jpeg", data: fuzzValidJPEG, valid: true},
		{id: "asset-gif", filename: "valid.gif", mediaType: "image/gif", data: fuzzValidGIF, valid: true},
		{id: "asset-webp", filename: "valid.webp", mediaType: "image/webp", data: fuzzValidWebP, valid: true},
		{id: "asset-svg", filename: "valid.svg", mediaType: "image/svg+xml", data: fuzzValidSVG, valid: true},
		{id: "asset-mismatch", filename: "mismatch.png", mediaType: "image/png", data: fuzzValidJPEG, valid: true},
		{id: "asset-corrupt-webp", filename: "bad.webp", mediaType: "image/webp", data: fuzzCorruptWebP, valid: false},
		{id: "asset-trunc-png", filename: "trunc.png", mediaType: "image/png", data: fuzzTruncatedPNG, valid: false},
		{id: "asset-trunc-jpg", filename: "trunc.jpg", mediaType: "image/jpeg", data: fuzzTruncatedJPEG, valid: false},
		{id: "asset-bad-svg", filename: "bad.svg", mediaType: "image/svg+xml", data: fuzzMalformedSVG, valid: false},
		{id: "asset-avif", filename: "pic.avif", mediaType: "image/avif", data: fuzzUnsupportedAVIF, valid: false},
		{id: "asset-bmp", filename: "pic.bmp", mediaType: "image/bmp", data: fuzzUnsupportedBMP, valid: false},
		{id: "asset-ico", filename: "pic.ico", mediaType: "image/x-icon", data: fuzzUnsupportedICO, valid: false},
		{id: "asset-tiff", filename: "pic.tiff", mediaType: "image/tiff", data: fuzzUnsupportedTIFF, valid: false},
		{id: "asset-heic", filename: "pic.heic", mediaType: "image/heic", data: fuzzUnsupportedHEIC, valid: false},
	}
}

func makeTestPNGBytes(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 29, G: 78, B: 216, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func makeTestJPEGBytes(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 15, G: 118, B: 110, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85})
	return buf.Bytes()
}

func makeTestGIFBytes(w, h int) []byte {
	pal := color.Palette{color.RGBA{R: 255, G: 255, B: 255, A: 255}, color.RGBA{R: 37, G: 99, B: 235, A: 255}}
	img := image.NewPaletted(image.Rect(0, 0, w, h), pal)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetColorIndex(x, y, 1)
		}
	}
	var buf bytes.Buffer
	_ = gif.Encode(&buf, img, nil)
	return buf.Bytes()
}

var hostileTextPool = []string{
	`plain text`,
	`1. ordered lookalike`,
	`  42. indented item`,
	"1.\twith tab",
	"1.\u00a0nbsp",
	"1.",
	`1.4 decimal version`,
	`.yaml extension`,
	`trailing backslash \`,
	`even backslashes \\`,
	`odd backslashes \\\`,
	`bracket ] close [ open`,
	`escaped \] bracket`,
	`#import "/etc/passwd": *`,
	`#include "evil.typ"`,
	`#eval("panic")`,
	`#panic("boom")`,
	`$E = mc^2$ and @ref <blk-fake> > <unclosed`,
	"*bold* _em_ `code` ~strike~ = heading - bullet + plus // comment /* block */",
	"line1\n1. line2\nline3\\",
	"unicode 🚀 中文排版 café αβγ\x00\x07\x1f",
	"invalid utf8 \xff\xfe end",
	`"quoted" 'single' "" empty`,
	`1`,
	`. split ordered`,
}

type fuzzByteReader struct {
	data []byte
	pos  int
}

func (r *fuzzByteReader) nextByte() byte {
	if len(r.data) == 0 {
		return 0
	}
	b := r.data[r.pos%len(r.data)]
	r.pos++
	return b
}

func (r *fuzzByteReader) nextInt(n int) int {
	if n <= 0 {
		return 0
	}
	return int(r.nextByte()) % n
}

func (r *fuzzByteReader) nextString() string {
	idx := r.nextInt(len(hostileTextPool) + 2)
	if idx < len(hostileTextPool) {
		return hostileTextPool[idx]
	}
	// Slice raw fuzz bytes to stress arbitrary byte/UTF-8 combinations.
	if len(r.data) == 0 {
		return "raw"
	}
	start := r.nextInt(len(r.data))
	end := start + 1 + r.nextInt(24)
	if end > len(r.data) {
		end = len(r.data)
	}
	s := string(r.data[start:end])
	if s == "" {
		return "x"
	}
	return s
}

type fuzzKDocBuilder struct {
	r      *fuzzByteReader
	seq    int
	occSeq int
	docIDs []string
	blkIDs map[string][]string
}

func (b *fuzzKDocBuilder) nextID(prefix string) string {
	b.seq++
	return fmt.Sprintf("%s_%d", prefix, b.seq)
}

func (b *fuzzKDocBuilder) nextOccID() string {
	b.occSeq++
	return fmt.Sprintf("occ_%d", b.occSeq)
}

func (b *fuzzKDocBuilder) recordBlockID(docID, blkID string) {
	if b.blkIDs == nil {
		b.blkIDs = make(map[string][]string)
	}
	b.blkIDs[docID] = append(b.blkIDs[docID], blkID)
}

func (b *fuzzKDocBuilder) buildInlines(docID string, allowCode bool) []any {
	count := 1 + b.r.nextInt(4)
	out := make([]any, 0, count)
	for i := 0; i < count; i++ {
		kind := b.r.nextInt(6)
		switch kind {
		case 0:
			out = append(out, map[string]any{"type": "hardBreak"})
		case 1:
			out = append(out, map[string]any{
				"type":  "mention",
				"attrs": map[string]any{"userId": []string{"user-1", "user-2", "user-missing"}[b.r.nextInt(3)]},
			})
		case 2:
			latices := []string{`\frac{1}{2}`, `\alpha + \beta`, `\newcommand{\bad}{1}`, `x^2 + y_i`, `unbalanced {`, `$bad$`}
			out = append(out, map[string]any{
				"type":  "inlineMath",
				"attrs": map[string]any{"latex": latices[b.r.nextInt(len(latices))]},
			})
		default:
			txt := b.r.nextString()
			node := map[string]any{"type": "text", "text": txt}
			if b.r.nextInt(2) == 1 {
				node["marks"] = b.buildMarks(docID, allowCode)
			}
			out = append(out, node)
		}
	}
	// Occasionally ensure a trailing hardBreak.
	if b.r.nextInt(3) == 0 {
		out = append(out, map[string]any{"type": "hardBreak"})
	}
	return out
}

func (b *fuzzKDocBuilder) buildMarks(docID string, allowCode bool) []any {
	var marks []any
	candidates := []string{"bold", "italic", "underline", "strike", "highlight", "textStyle", "link", "documentLink"}
	if allowCode {
		candidates = append(candidates, "code")
	}
	count := 1 + b.r.nextInt(3)
	used := make(map[string]bool)
	hasLink := false
	for i := 0; i < count; i++ {
		mt := candidates[b.r.nextInt(len(candidates))]
		if used[mt] {
			continue
		}
		if (mt == "link" || mt == "documentLink") && hasLink {
			continue
		}
		used[mt] = true
		if mt == "link" || mt == "documentLink" {
			hasLink = true
		}
		switch mt {
		case "highlight":
			marks = append(marks, map[string]any{
				"type":  "highlight",
				"attrs": map[string]any{"color": []string{"#FEF08A", "#BFDBFE"}[b.r.nextInt(2)], "opacity": float64(50 + b.r.nextInt(51))},
			})
		case "textStyle":
			marks = append(marks, map[string]any{
				"type":  "textStyle",
				"attrs": map[string]any{"color": "#1D4ED8", "fontSize": float64(10 + b.r.nextInt(20))},
			})
		case "link":
			href := "https://example.org/docs"
			if b.r.nextInt(3) == 0 && len(b.blkIDs[docID]) > 0 {
				targets := b.blkIDs[docID]
				href = "#" + targets[b.r.nextInt(len(targets))]
			} else if b.r.nextInt(4) == 0 {
				href = "#nonexistent-anchor"
			}
			marks = append(marks, map[string]any{"type": "link", "attrs": map[string]any{"href": href}})
		case "documentLink":
			targetDoc := "doc-missing"
			attrs := map[string]any{"occurrenceId": b.nextOccID(), "documentId": targetDoc}
			if len(b.docIDs) > 0 && b.r.nextInt(4) != 0 {
				targetDoc = b.docIDs[b.r.nextInt(len(b.docIDs))]
				attrs["documentId"] = targetDoc
				if ids := b.blkIDs[targetDoc]; len(ids) > 0 && b.r.nextInt(2) == 0 {
					attrs["blockId"] = ids[b.r.nextInt(len(ids))]
				}
			}
			marks = append(marks, map[string]any{"type": "documentLink", "attrs": attrs})
		default:
			marks = append(marks, map[string]any{"type": mt})
		}
	}
	return marks
}

func (b *fuzzKDocBuilder) buildParagraph(docID string) map[string]any {
	id := b.nextID("p")
	b.recordBlockID(docID, id)
	p := map[string]any{
		"type":    "paragraph",
		"id":      id,
		"content": b.buildInlines(docID, true),
	}
	if b.r.nextInt(4) == 0 {
		p["attrs"] = map[string]any{
			"align":  []string{"left", "center", "right"}[b.r.nextInt(3)],
			"indent": float64(1 + b.r.nextInt(3)),
		}
	}
	return p
}

func (b *fuzzKDocBuilder) buildBlock(docID string, depth int, allowContainers bool) map[string]any {
	if !allowContainers || depth >= 5 {
		switch b.r.nextInt(10) {
		case 0:
			id := b.nextID("h")
			b.recordBlockID(docID, id)
			attrs := map[string]any{"level": float64(1 + b.r.nextInt(6))}
			if b.r.nextInt(2) == 0 {
				attrs["numbering"] = true
			}
			return map[string]any{
				"type":    "heading",
				"id":      id,
				"attrs":   attrs,
				"content": b.buildInlines(docID, true),
			}
		case 1:
			id := b.nextID("cb")
			b.recordBlockID(docID, id)
			return map[string]any{
				"type":    "codeBlock",
				"id":      id,
				"attrs":   map[string]any{"language": []string{"go", "typst", "c#", "text"}[b.r.nextInt(4)]},
				"content": []any{map[string]any{"type": "text", "text": b.r.nextString()}},
			}
		case 2:
			id := b.nextID("div")
			b.recordBlockID(docID, id)
			return map[string]any{"type": "divider", "id": id}
		case 3:
			id := b.nextID("img")
			b.recordBlockID(docID, id)
			sample := fuzzMediaCatalog[b.r.nextInt(len(fuzzMediaCatalog))]
			return map[string]any{
				"type": "image",
				"id":   id,
				"attrs": map[string]any{
					"assetId": sample.id,
					"altText": b.r.nextString(),
					"width":   float64(80 + b.r.nextInt(320)),
					"align":   []string{"left", "center", "right"}[b.r.nextInt(3)],
				},
			}
		case 4:
			id := b.nextID("att")
			b.recordBlockID(docID, id)
			return map[string]any{"type": "attachment", "id": id, "attrs": map[string]any{"assetId": "att-pdf"}}
		case 5:
			id := b.nextID("math")
			b.recordBlockID(docID, id)
			latices := []string{`\int_0^1 x^2\,dx`, `\sum_{i=1}^n i`, `\def\bad{1}`, `1 + \frac{a}{b}`}
			return map[string]any{
				"type":  "mathBlock",
				"id":    id,
				"attrs": map[string]any{"latex": latices[b.r.nextInt(len(latices))], "align": []string{"left", "center", "right"}[b.r.nextInt(3)]},
			}
		case 6:
			id := b.nextID("mmd")
			b.recordBlockID(docID, id)
			codes := []string{"flowchart LR\n  A --> B", "sequenceDiagram\n  A->>B: BadPNG", "graph TD\n  X-->Y"}
			return map[string]any{"type": "mermaidBlock", "id": id, "attrs": map[string]any{"code": codes[b.r.nextInt(len(codes))]}}
		case 7:
			id := b.nextID("drw")
			b.recordBlockID(docID, id)
			drwIDs := []string{"drw-svg", "drw-png", "drw-missing"}
			return map[string]any{
				"type":  "drawingBlock",
				"id":    id,
				"attrs": map[string]any{"drawingId": drwIDs[b.r.nextInt(len(drwIDs))], "version": float64(1), "title": b.r.nextString()},
			}
		case 8:
			id := b.nextID("ref")
			b.recordBlockID(docID, id)
			switch b.r.nextInt(3) {
			case 0:
				return map[string]any{"type": "apiRef", "id": id, "attrs": map[string]any{"apiDefinitionId": "api-1", "operationId": "op-1"}}
			case 1:
				return map[string]any{"type": "embed", "id": id, "attrs": map[string]any{"provider": "youtube", "resourceId": "dQw4w9WgXcQ"}}
			default:
				return map[string]any{"type": "embed", "id": id, "attrs": map[string]any{"provider": "vimeo", "resourceId": "12345678"}}
			}
		default:
			return b.buildParagraph(docID)
		}
	}

	switch b.r.nextInt(14) {
	case 0:
		id := b.nextID("bq")
		b.recordBlockID(docID, id)
		return map[string]any{"type": "blockquote", "id": id, "content": []any{b.buildBlock(docID, depth+1, true)}}
	case 1:
		id := b.nextID("co")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type":    "callout",
			"id":      id,
			"attrs":   map[string]any{"kind": []string{"info", "tip", "warning", "danger"}[b.r.nextInt(4)]},
			"content": []any{b.buildBlock(docID, depth+1, true)},
		}
	case 2:
		id := b.nextID("st")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type": "steps", "id": id,
			"content": []any{
				map[string]any{"type": "step", "id": b.nextID("step"), "content": []any{b.buildBlock(docID, depth+1, true)}},
			},
		}
	case 3:
		id := b.nextID("tb")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type": "tabs", "id": id,
			"content": []any{
				map[string]any{"type": "tab", "id": b.nextID("tab"), "attrs": map[string]any{"label": b.r.nextString()}, "content": []any{b.buildBlock(docID, depth+1, true)}},
			},
		}
	case 4:
		id := b.nextID("det")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type": "details", "id": id,
			"attrs":   map[string]any{"summary": b.r.nextString()},
			"content": []any{b.buildBlock(docID, depth+1, true)},
		}
	case 5:
		id := b.nextID("cols")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type": "columns", "id": id, "attrs": map[string]any{"gap": float64(16)},
			"content": []any{
				map[string]any{"type": "column", "id": b.nextID("col"), "attrs": map[string]any{"width": float64(40)}, "content": []any{b.buildBlock(docID, depth+1, true)}},
				map[string]any{"type": "column", "id": b.nextID("col"), "attrs": map[string]any{"width": float64(60)}, "content": []any{b.buildBlock(docID, depth+1, true)}},
			},
		}
	case 6:
		id := b.nextID("bl")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type": "bulletList", "id": id,
			"content": []any{map[string]any{"type": "listItem", "id": b.nextID("li"), "content": []any{b.buildBlock(docID, depth+1, true)}}},
		}
	case 7:
		id := b.nextID("ol")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type": "orderedList", "id": id, "attrs": map[string]any{"start": float64(1 + b.r.nextInt(5))},
			"content": []any{map[string]any{"type": "listItem", "id": b.nextID("oli"), "content": []any{b.buildBlock(docID, depth+1, true)}}},
		}
	case 8:
		id := b.nextID("tl")
		b.recordBlockID(docID, id)
		return map[string]any{
			"type": "taskList", "id": id,
			"content": []any{map[string]any{"type": "taskItem", "id": b.nextID("ti"), "attrs": map[string]any{"checked": b.r.nextInt(2) == 1}, "content": []any{b.buildBlock(docID, depth+1, true)}}},
		}
	case 9:
		return b.buildTableBlock(docID, depth)
	case 10:
		id := b.nextID("snip")
		b.recordBlockID(docID, id)
		snipID := []string{"snip-deep", "snip-table", "snip-missing"}[b.r.nextInt(3)]
		return map[string]any{"type": "snippetRef", "id": id, "attrs": map[string]any{"snippetId": snipID, "revision": float64(1)}}
	case 11:
		id := b.nextID("dref")
		b.recordBlockID(docID, id)
		refDoc := "doc-missing"
		if len(b.docIDs) > 0 && b.r.nextInt(3) != 0 {
			refDoc = b.docIDs[b.r.nextInt(len(b.docIDs))]
		}
		return map[string]any{"type": "documentRef", "id": id, "attrs": map[string]any{"documentId": refDoc, "blockId": "blk-target"}}
	default:
		return b.buildBlock(docID, depth, false)
	}
}

func (b *fuzzKDocBuilder) buildTableBlock(docID string, depth int) map[string]any {
	id := b.nextID("tbl")
	b.recordBlockID(docID, id)
	return map[string]any{
		"type": "table",
		"id":   id,
		"content": []any{
			map[string]any{
				"type": "tableRow", "id": b.nextID("tr"),
				"content": []any{
					map[string]any{
						"type": "tableHeader", "id": b.nextID("th"),
						"attrs":   map[string]any{"rowspan": float64(1 + b.r.nextInt(3)), "colwidth": []any{float64(120)}},
						"content": []any{b.buildBlock(docID, depth+1, b.r.nextInt(2) == 0)},
					},
					map[string]any{
						"type": "tableHeader", "id": b.nextID("th"),
						"attrs":   map[string]any{"colwidth": []any{float64(180)}},
						"content": []any{b.buildParagraph(docID)},
					},
					map[string]any{
						"type": "tableHeader", "id": b.nextID("th"),
						"attrs":   map[string]any{"colwidth": []any{float64(140)}},
						"content": []any{b.buildParagraph(docID)},
					},
				},
			},
			map[string]any{
				"type": "tableRow", "id": b.nextID("tr"),
				"content": []any{
					map[string]any{
						"type": "tableCell", "id": b.nextID("td"),
						"attrs":   map[string]any{"colspan": float64(1 + b.r.nextInt(2))},
						"content": []any{b.buildBlock(docID, depth+1, false)},
					},
					map[string]any{
						"type": "tableCell", "id": b.nextID("td"),
						"attrs":   map[string]any{"rowspan": float64(2)},
						"content": []any{b.buildParagraph(docID)},
					},
				},
			},
			map[string]any{
				"type": "tableRow", "id": b.nextID("tr"),
				"content": []any{
					map[string]any{
						"type": "tableCell", "id": b.nextID("td"),
						"attrs":   map[string]any{"colspan": float64(3)},
						"content": []any{b.buildBlock(docID, depth+1, b.r.nextInt(2) == 0)},
					},
				},
			},
		},
	}
}

func fuzzResolver() transfer.FuncResolver {
	assetByID := make(map[string]mediaSample, len(fuzzMediaCatalog))
	for _, m := range fuzzMediaCatalog {
		assetByID[m.id] = m
	}
	return transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			if assetID == "att-pdf" {
				raw := []byte("%PDF-1.4\n%fuzz-attachment\n")
				return &transfer.ExportAsset{
					AssetID:   assetID,
					Filename:  "spec-v1.pdf",
					MediaType: "application/pdf",
					ByteSize:  int64(len(raw)),
					Data:      raw,
				}, nil
			}
			if m, ok := assetByID[assetID]; ok {
				return &transfer.ExportAsset{
					AssetID:   m.id,
					Filename:  m.filename,
					MediaType: m.mediaType,
					ByteSize:  int64(len(m.data)),
					Data:      m.data,
				}, nil
			}
			return nil, os.ErrNotExist
		},
		Mermaid: func(_ context.Context, sha string) (*transfer.MermaidRender, error) {
			if sha == transfer.MermaidCodeSha256("flowchart LR\n  A --> B") {
				return &transfer.MermaidRender{
					CodeSha256: sha,
					MediaType:  "image/png",
					ByteSize:   int64(len(fuzzValidPNG)),
					WidthPx:    200,
					HeightPx:   100,
					Data:       fuzzValidPNG,
				}, nil
			}
			if sha == transfer.MermaidCodeSha256("sequenceDiagram\n  A->>B: BadPNG") {
				return &transfer.MermaidRender{
					CodeSha256: sha,
					MediaType:  "image/png",
					ByteSize:   int64(len(fuzzTruncatedPNG)),
					WidthPx:    200,
					HeightPx:   100,
					Data:       fuzzTruncatedPNG,
				}, nil
			}
			return nil, nil
		},
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			switch drawingID {
			case "drw-svg":
				return &transfer.ExportDrawing{
					DrawingID: drawingID, Version: version, Title: "Vector Arch",
					WidthPx: 80, HeightPx: 40, SvgData: fuzzValidSVG,
				}, nil
			case "drw-png":
				return &transfer.ExportDrawing{
					DrawingID: drawingID, Version: version, Title: "Raster Arch",
					WidthPx: 40, HeightPx: 40, PngData: fuzzValidPNG,
				}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
		Snippet: func(_ context.Context, snippetID string, revision int64) (*transfer.SnippetContent, error) {
			switch snippetID {
			case "snip-deep":
				return &transfer.SnippetContent{
					SnippetID: snippetID, Revision: revision,
					Blocks: []map[string]any{
						{
							"type": "callout", "id": "sn-co", "attrs": map[string]any{"kind": "tip"},
							"content": []any{
								map[string]any{
									"type": "blockquote", "id": "sn-bq",
									"content": []any{
										map[string]any{
											"type": "details", "id": "sn-det", "attrs": map[string]any{"summary": "Nested Snippet"},
											"content": []any{
												map[string]any{"type": "paragraph", "id": "sn-p", "content": []any{
													map[string]any{"type": "text", "text": "1. snippet line"},
													map[string]any{"type": "hardBreak"},
												}},
											},
										},
									},
								},
							},
						},
					},
				}, nil
			case "snip-table":
				return &transfer.SnippetContent{
					SnippetID: snippetID, Revision: revision,
					Blocks: []map[string]any{
						{
							"type": "table", "id": "sn-tbl",
							"content": []any{
								map[string]any{
									"type": "tableRow", "id": "sn-tr",
									"content": []any{
										map[string]any{"type": "tableCell", "id": "sn-td", "content": []any{
											map[string]any{"type": "paragraph", "id": "sn-tdp", "content": []any{map[string]any{"type": "text", "text": "Snippet Table"}}},
										}},
									},
								},
							},
						},
					},
				}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
		DocumentRef: func(_ context.Context, documentID, blockID string) (*transfer.DocumentRefContent, error) {
			if documentID == "doc-missing" {
				return nil, os.ErrNotExist
			}
			return &transfer.DocumentRefContent{
				DocumentID:    documentID,
				DocumentTitle: "Ref Title #import <tag>",
				BlockID:       blockID,
				Blocks: []map[string]any{
					{
						"type": "columns", "id": "dr-cols",
						"content": []any{
							map[string]any{"type": "column", "id": "dr-c1", "content": []any{map[string]any{"type": "paragraph", "id": "dr-p1", "content": []any{map[string]any{"type": "text", "text": "Col A\\"}}}}},
							map[string]any{"type": "column", "id": "dr-c2", "content": []any{map[string]any{"type": "paragraph", "id": "dr-p2", "content": []any{map[string]any{"type": "text", "text": "1. Col B"}}}}},
						},
					},
				},
			}, nil
		},
		User: func(_ context.Context, userID string) (string, bool) {
			switch userID {
			case "user-1":
				return "Alice [Admin]", true
			case "user-2":
				return "Bob #test\\", true
			default:
				return "", false
			}
		},
		API: func(_ context.Context, apiID, opID string) (*transfer.APIRefInfo, bool) {
			return &transfer.APIRefInfo{APIDefinitionID: apiID, Title: "API <V1>", Method: "GET", Path: "/v1/items"}, true
		},
	}
}

func FuzzTypstGenerate(f *testing.F) {
	f.Add([]byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15})
	f.Add([]byte(`1. foo\n#import "/etc/passwd"\n\]\n<bad>`))
	f.Add([]byte{255, 254, 0, 1, 2, 10, 20, 30, 40, 50, 60, 70, 80, 90})
	f.Add([]byte("blockquote-hardbreak-table-columns-snippet-documentRef-webp"))

	ctx := context.Background()
	resolver := fuzzResolver()

	f.Fuzz(func(t *testing.T, raw []byte) {
		if len(raw) == 0 {
			raw = []byte{1, 2, 3}
		}
		reader := &fuzzByteReader{data: raw}
		docIDs := []string{"doc-f1", "doc-f2", "doc-f3"}
		builder := &fuzzKDocBuilder{r: reader, docIDs: docIDs}

		docNodes := make([]*transfer.TreeNodeInput, 0, len(docIDs))
		for idx, docID := range docIDs {
			blockCount := 2 + reader.nextInt(5)
			blocks := make([]any, 0, blockCount)
			for j := 0; j < blockCount; j++ {
				blocks = append(blocks, builder.buildBlock(docID, 0, true))
			}
			body := map[string]any{
				"schema":  "kdoc",
				"version": float64(1),
				"type":    "document",
				"content": blocks,
			}
			docNodes = append(docNodes, &transfer.TreeNodeInput{
				ID:                  docID,
				DocumentID:          docID,
				Kind:                transfer.NodeKindDocument,
				Title:               builder.r.nextString(),
				Slug:                fmt.Sprintf("doc-%d", idx),
				Position:            idx + 1,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content: &transfer.DocumentContent{
					DocumentID: docID,
					Locale:     []string{"zh-CN", "en-US"}[idx%2],
					Title:      builder.r.nextString(),
					Slug:       fmt.Sprintf("doc-%d", idx),
					Body:       body,
				},
			})
		}

		// Nest docNodes[2] under docNodes[0] to cover container documents, and wrap
		// docNodes[1] inside a folder to exercise section headings and pagebreaks.
		docNodes[0].Children = []*transfer.TreeNodeInput{docNodes[2]}
		roots := []*transfer.TreeNodeInput{
			docNodes[0],
			{
				ID:       "fld-fuzz",
				Kind:     transfer.NodeKindFolder,
				Title:    builder.r.nextString(),
				Position: 2,
				Children: []*transfer.TreeNodeInput{docNodes[1]},
			},
		}

		bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
			SpaceID:     "sp-fuzz",
			SpaceName:   builder.r.nextString(),
			ProjectName: builder.r.nextString(),
			Locale:      "zh-CN",
			ContentMode: transfer.ContentModeLatestDraft,
			Roots:       roots,
		}, resolver)
		if err != nil {
			for idx, dn := range docNodes {
				if v, issues := kdoc.NewFormal().ValidateIntegrity(dn.Content.Body); v != kdoc.VerdictValid {
					t.Fatalf("BuildSpaceBundle failed (%v) on doc %d: issues=%+v", err, idx, issues)
				}
			}
			t.Fatalf("BuildSpaceBundle failed: %v", err)
		}

		coverSample := fuzzMediaCatalog[reader.nextInt(len(fuzzMediaCatalog))]
		logoSample := fuzzMediaCatalog[reader.nextInt(len(fuzzMediaCatalog))]
		opts := typst.Options{
			SingleDocument: false,
			CoverDate:      "2026-12-18",
			CoverLogoAsset: &transfer.ExportAsset{
				AssetID:   "cover-logo-" + logoSample.id,
				Filename:  logoSample.filename,
				MediaType: logoSample.mediaType,
				ByteSize:  int64(len(logoSample.data)),
				Data:      logoSample.data,
			},
			CoverImageAsset: &transfer.ExportAsset{
				AssetID:   "cover-img-" + coverSample.id,
				Filename:  coverSample.filename,
				MediaType: coverSample.mediaType,
				ByteSize:  int64(len(coverSample.data)),
				Data:      coverSample.data,
			},
		}
		pkg, err := typst.Generate(bundle, opts)
		if err != nil {
			t.Fatalf("typst.Generate failed: %v", err)
		}
		if err := verifySourcePackageInvariants(pkg); err != nil {
			t.Fatalf("invariant violation: %v\nMainTypst:\n%s", err, pkg.MainTypst)
		}

		// Also exercise SingleDocument mode on the first document.
		singleBundle, err := transfer.BuildSingleDocumentBundle(ctx, docNodes[0].Content, resolver)
		if err != nil {
			t.Fatalf("BuildSingleDocumentBundle failed: %v", err)
		}
		singlePkg, err := typst.Generate(singleBundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-18"})
		if err != nil {
			t.Fatalf("typst.Generate(single) failed: %v", err)
		}
		if err := verifySourcePackageInvariants(singlePkg); err != nil {
			t.Fatalf("single-doc invariant violation: %v\nMainTypst:\n%s", err, singlePkg.MainTypst)
		}
	})
}

func resolveTypstPackageCacheForTest() string {
	if env := strings.TrimSpace(os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE")); env != "" {
		return env
	}
	if cacheDir, err := os.UserCacheDir(); err == nil && cacheDir != "" {
		candidate := filepath.Join(cacheDir, "typst", "packages")
		if info, statErr := os.Stat(candidate); statErr == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}

func TestTypstDeterministicMultiDocRealCompileProperty(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	rng := rand.New(rand.NewSource(20261218))
	const docCount = 40

	docIDs := make([]string, docCount)
	for i := 0; i < docCount; i++ {
		docIDs[i] = fmt.Sprintf("prop-doc-%02d", i+1)
	}

	seedBytes := make([]byte, 512)
	_, _ = rng.Read(seedBytes)
	reader := &fuzzByteReader{data: seedBytes}
	builder := &fuzzKDocBuilder{r: reader, docIDs: docIDs}

	docNodes := make([]*transfer.TreeNodeInput, docCount)
	for i, docID := range docIDs {
		blockCount := 4 + rng.Intn(4)
		blocks := make([]any, 0, blockCount+2)

		// Include targeted edge blocks on deterministic slices so all 40 docs together
		// cover every high-risk combination.
		switch i % 8 {
		case 0:
			// Trailing hardBreak + leading 1. foo inside blockquote & taskList.
			blocks = append(blocks, map[string]any{
				"type": "blockquote", "id": builder.nextID("bq"),
				"content": []any{
					map[string]any{"type": "paragraph", "id": builder.nextID("p"), "content": []any{
						map[string]any{"type": "text", "text": "1. ordered text in quote"},
						map[string]any{"type": "hardBreak"},
					}},
				},
			})
		case 1:
			// Merged table with overflowing header rowspan & colliding body colspan.
			blocks = append(blocks, builder.buildTableBlock(docID, 0))
		case 2:
			// Columns block targeted by internal anchor + narrow 6-column figure.
			colsID := builder.nextID("cols")
			builder.recordBlockID(docID, colsID)
			var cols []any
			for c := 0; c < 6; c++ {
				cols = append(cols, map[string]any{
					"type": "column", "id": builder.nextID("col"),
					"content": []any{
						map[string]any{
							"type": "image", "id": builder.nextID("cimg"),
							"attrs": map[string]any{"assetId": "asset-png", "altText": "Narrow column image"},
						},
					},
				})
			}
			blocks = append(blocks, map[string]any{"type": "columns", "id": colsID, "content": cols})
			blocks = append(blocks, map[string]any{
				"type": "paragraph", "id": builder.nextID("p"),
				"content": []any{
					map[string]any{"type": "text", "text": "Jump to columns", "marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": "#" + colsID}}}},
				},
			})
		case 3:
			// Deeply nested containers (4+ levels) + snippetRef expanding a nested table.
			blocks = append(blocks, map[string]any{
				"type": "callout", "id": builder.nextID("co"), "attrs": map[string]any{"kind": "info"},
				"content": []any{
					map[string]any{
						"type": "blockquote", "id": builder.nextID("bq"),
						"content": []any{
							map[string]any{
								"type": "details", "id": builder.nextID("det"), "attrs": map[string]any{"summary": "L3"},
								"content": []any{
									map[string]any{
										"type": "blockquote", "id": builder.nextID("bq4"),
										"content": []any{
											map[string]any{"type": "snippetRef", "id": builder.nextID("sn"), "attrs": map[string]any{"snippetId": "snip-deep", "revision": float64(1)}},
										},
									},
								},
							},
						},
					},
				},
			})
		}

		for j := 0; j < blockCount; j++ {
			blocks = append(blocks, builder.buildBlock(docID, 0, true))
		}
		// Ensure cross-document link targeting earlier document.
		if i > 0 {
			prevDoc := docIDs[i-1]
			linkAttrs := map[string]any{"occurrenceId": builder.nextOccID(), "documentId": prevDoc}
			if ids := builder.blkIDs[prevDoc]; len(ids) > 0 {
				linkAttrs["blockId"] = ids[0]
			}
			blocks = append(blocks, map[string]any{
				"type": "paragraph", "id": builder.nextID("xlink"),
				"content": []any{
					map[string]any{"type": "text", "text": "See previous", "marks": []any{map[string]any{"type": "documentLink", "attrs": linkAttrs}}},
				},
			})
		}

		body := map[string]any{
			"schema":  "kdoc",
			"version": float64(1),
			"type":    "document",
			"content": blocks,
		}
		docNodes[i] = &transfer.TreeNodeInput{
			ID:                  docID,
			DocumentID:          docID,
			Kind:                transfer.NodeKindDocument,
			Title:               fmt.Sprintf("章节 %02d — 测试 #import [1. item]", i+1),
			Slug:                docID,
			Position:            i + 1,
			Readable:            true,
			HasLocale:           true,
			HasApprovedRevision: true,
			Content: &transfer.DocumentContent{
				DocumentID: docID,
				Locale:     "zh-CN",
				Title:      fmt.Sprintf("章节 %02d — 测试 #import [1. item]", i+1),
				Slug:       docID,
				Body:       body,
			},
		}
	}

	// Arrange 40 documents across 4 folders (including container documents).
	roots := make([]*transfer.TreeNodeInput, 0, 4)
	for f := 0; f < 4; f++ {
		chunk := docNodes[f*10 : (f+1)*10]
		chunk[0].Children = []*transfer.TreeNodeInput{chunk[1], chunk[2]}
		folderChildren := append([]*transfer.TreeNodeInput{chunk[0]}, chunk[3:]...)
		roots = append(roots, &transfer.TreeNodeInput{
			ID:       fmt.Sprintf("prop-fld-%d", f+1),
			Kind:     transfer.NodeKindFolder,
			Title:    fmt.Sprintf("第 %d 部分", f+1),
			Position: f + 1,
			Children: folderChildren,
		})
	}

	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "sp-prop-40",
		SpaceName:   "40-Doc Robustness Property Book",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots:       roots,
	}, fuzzResolver())
	if err != nil {
		t.Fatalf("BuildSpaceBundle(40 docs): %v", err)
	}
	if bundle.DocumentCount != docCount {
		t.Fatalf("expected %d documents in bundle, got %d", docCount, bundle.DocumentCount)
	}

	pkg, err := typst.Generate(bundle, typst.Options{
		SingleDocument: false,
		CoverDate:      "2026-12-18",
		CoverLogoAsset: &transfer.ExportAsset{
			AssetID:   "prop-cover-logo",
			Filename:  "logo.webp",
			MediaType: "image/webp",
			Data:      fuzzValidWebP,
		},
		CoverImageAsset: &transfer.ExportAsset{
			AssetID:   "prop-bad-cover",
			Filename:  "bad-cover.webp",
			MediaType: "image/webp",
			Data:      fuzzCorruptWebP,
		},
	})
	if err != nil {
		t.Fatalf("typst.Generate(40 docs): %v", err)
	}
	if err := verifySourcePackageInvariants(pkg); err != nil {
		t.Fatalf("40-doc invariant verification failed: %v", err)
	}

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed; skipping 40-doc real Typst compile property test")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: resolveTypstPackageCacheForTest(),
		Timeout:         90 * time.Second,
	})
	res, err := compiler.CompileWithFallback(ctx, pkg, typst.Options{SingleDocument: false, CoverDate: "2026-12-18", StrictMode: true})
	if err != nil {
		if errors.Is(err, typst.ErrRenderFailed) {
			t.Fatalf("40-doc real typst compile failed deterministically under StrictMode: %v", err)
		}
		t.Fatalf("40-doc real typst compile failed: %v", err)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) || len(res.PDF) < 2000 {
		t.Fatalf("expected valid 40-doc PDF output, got %d bytes", len(res.PDF))
	}
}
