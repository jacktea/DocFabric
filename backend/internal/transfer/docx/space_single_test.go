package docx

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"io"
	"regexp"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func minimalPNG() []byte {
	// Valid 1x1 transparent PNG.
	return []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
		0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
		0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
		0x0d, 0x0a, 0x2d, 0xb4,
		0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
		0xae, 0x42, 0x60, 0x82,
	}
}

func TestExportSpaceSingleDocumentEmptyScope(t *testing.T) {
	if _, err := ExportSpaceSingleDocument(nil, Options{}); err != transfer.ErrEmptyScope {
		t.Fatalf("nil bundle err = %v, want ErrEmptyScope", err)
	}
	empty := transfer.NewExportBundle("sp-1", "Empty", "Proj", "", "zh-CN", transfer.ContentModeApproved)
	if _, err := ExportSpaceSingleDocument(empty, Options{}); err != transfer.ErrEmptyScope {
		t.Fatalf("empty bundle err = %v, want ErrEmptyScope", err)
	}
}

func TestExportSpaceSingleDocumentStructureLinksAssetsAndBookmarks(t *testing.T) {
	bundle := transfer.NewExportBundle("sp-1", "产品手册", "AirPLM", "", "zh-CN", transfer.ContentModeApproved)

	sharedImg := &transfer.ExportAsset{
		AssetID:   "asset-shared",
		Filename:  "logo.png",
		MediaType: "image/png",
		ByteSize:  int64(len(minimalPNG())),
		Data:      minimalPNG(),
		ZipPath:   "assets/logo.png",
	}
	bundle.Assets[sharedImg.AssetID] = sharedImg
	bundle.AssetOrder = []string{sharedImg.AssetID}

	doc1 := &transfer.ExportNode{
		ID:            "doc-1",
		Kind:          transfer.NodeKindDocument,
		Title:         "快速开始",
		Slug:          "quickstart",
		DocumentID:    "doc-1",
		SanitizedName: "quickstart",
		ResolvedBlocks: []transfer.ResolvedBlock{
			{
				ID:    "same-block-id",
				Type:  "heading",
				Attrs: map[string]any{"level": 1},
				Inlines: []transfer.ResolvedInline{
					{Type: "text", Text: "安装步骤"},
				},
			},
			{
				ID:    "p-img-1",
				Type:  "image",
				Asset: sharedImg,
				Attrs: map[string]any{
					"assetId": sharedImg.AssetID,
					"alt":     "Shared Logo",
				},
			},
		},
	}

	doc2 := &transfer.ExportNode{
		ID:            "doc-2",
		Kind:          transfer.NodeKindDocument,
		Title:         "进阶配置",
		Slug:          "advanced",
		DocumentID:    "doc-2",
		SanitizedName: "advanced",
		ResolvedBlocks: []transfer.ResolvedBlock{
			{
				ID:    "same-block-id",
				Type:  "heading",
				Attrs: map[string]any{"level": 1},
				Inlines: []transfer.ResolvedInline{
					{Type: "text", Text: "高级参数"},
				},
			},
			{
				ID:   "p-link",
				Type: "paragraph",
				Inlines: []transfer.ResolvedInline{
					{
						Type: "text",
						Text: "回到快速开始文档",
						Marks: []transfer.ResolvedMark{
							{
								Type: "documentLink",
								Attrs: map[string]any{
									"occurrenceId": "occ-doc",
									"documentId":   "doc-1",
								},
							},
						},
					},
					{
						Type: "text",
						Text: "跳转到安装步骤",
						Marks: []transfer.ResolvedMark{
							{
								Type: "documentLink",
								Attrs: map[string]any{
									"occurrenceId": "occ-blk",
									"documentId":   "doc-1",
									"blockId":      "same-block-id",
								},
							},
						},
					},
				},
			},
			{
				ID:    "p-img-2",
				Type:  "image",
				Asset: sharedImg,
				Attrs: map[string]any{
					"assetId": sharedImg.AssetID,
					"alt":     "Shared Logo Again",
				},
			},
		},
	}

	doc2.LinkTargets = map[string]transfer.LinkTarget{
		"occ:occ-doc": {
			DocumentID: "doc-1",
			InScope:    true,
			TargetNode: doc1,
		},
		"occ:occ-blk": {
			DocumentID: "doc-1",
			BlockID:    "same-block-id",
			InScope:    true,
			TargetNode: doc1,
		},
	}

	doc1.Children = []*transfer.ExportNode{doc2}
	folder := &transfer.ExportNode{
		ID:       "fld-1",
		Kind:     transfer.NodeKindFolder,
		Title:    "用户指南",
		Slug:     "user-guide",
		Children: []*transfer.ExportNode{doc1},
	}

	bundle.Nodes = []*transfer.ExportNode{folder}
	bundle.Documents["doc-1"] = doc1
	bundle.Documents["doc-2"] = doc2
	bundle.OrderedDocs = []*transfer.ExportNode{doc1, doc2}
	bundle.DocumentCount = 2

	var progressCalls [][2]int
	res, err := ExportSpaceSingleDocument(bundle, Options{
		OnProgress: func(current, total int) {
			progressCalls = append(progressCalls, [2]int{current, total})
		},
	})
	if err != nil {
		t.Fatalf("ExportSpaceSingleDocument failed: %v", err)
	}
	if res.IsZip {
		t.Fatalf("expected IsZip=false for single .docx")
	}
	if res.MediaType != MediaTypeDOCX {
		t.Fatalf("mediaType = %q, want %q", res.MediaType, MediaTypeDOCX)
	}
	if !strings.HasSuffix(res.Filename, ".docx") {
		t.Fatalf("filename = %q, expected .docx suffix", res.Filename)
	}
	if len(progressCalls) != 2 || progressCalls[0] != [2]int{1, 2} || progressCalls[1] != [2]int{2, 2} {
		t.Fatalf("unexpected progress calls: %v", progressCalls)
	}

	zr, err := zip.NewReader(bytes.NewReader(res.Data), int64(len(res.Data)))
	if err != nil {
		t.Fatalf("open zip: %v", err)
	}
	parts := make(map[string][]byte)
	mediaCount := 0
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open entry %s: %v", f.Name, err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read entry %s: %v", f.Name, err)
		}
		parts[f.Name] = data
		if strings.HasSuffix(f.Name, ".xml") || strings.HasSuffix(f.Name, ".rels") {
			dec := xml.NewDecoder(bytes.NewReader(data))
			for {
				_, derr := dec.Token()
				if derr == io.EOF {
					break
				}
				if derr != nil {
					t.Fatalf("invalid XML in %s: %v", f.Name, derr)
				}
			}
		}
		if strings.HasPrefix(f.Name, "word/media/") {
			mediaCount++
		}
	}

	for _, required := range []string{
		"[Content_Types].xml",
		"_rels/.rels",
		"word/document.xml",
		"word/styles.xml",
		"word/numbering.xml",
		"word/settings.xml",
		"word/_rels/document.xml.rels",
	} {
		if _, ok := parts[required]; !ok {
			t.Fatalf("missing required OOXML part %s", required)
		}
	}
	if mediaCount != 1 {
		t.Fatalf("expected shared asset to be deduplicated to 1 media file, got %d", mediaCount)
	}
	if !strings.Contains(string(parts["word/settings.xml"]), `<w:updateFields w:val="true"/>`) {
		t.Fatalf("settings.xml missing updateFields")
	}
	if !strings.Contains(string(parts["[Content_Types].xml"]), "/word/settings.xml") {
		t.Fatalf("content types missing /word/settings.xml override")
	}
	if !strings.Contains(string(parts["word/_rels/document.xml.rels"]), `Target="settings.xml"`) {
		t.Fatalf("document.xml.rels missing settings.xml relationship")
	}

	docXML := string(parts["word/document.xml"])
	if !strings.Contains(docXML, `TOC \o "1-3" \h \z \u`) {
		t.Fatalf("document.xml missing native Word TOC field")
	}
	if !strings.Contains(docXML, "产品手册") || !strings.Contains(docXML, "AirPLM") {
		t.Fatalf("document.xml missing cover title/subtitle")
	}

	// Verify bookmark uniqueness and length <= 40.
	bmRe := regexp.MustCompile(`<w:bookmarkStart w:id="(\d+)" w:name="([^"]+)"`)
	bmMatches := bmRe.FindAllStringSubmatch(docXML, -1)
	if len(bmMatches) < 5 {
		t.Fatalf("expected >=5 bookmarks (folder + 2 docs + 2 headings), got %d", len(bmMatches))
	}
	seenIDs := map[string]bool{}
	seenNames := map[string]bool{}
	for _, m := range bmMatches {
		if seenIDs[m[1]] {
			t.Fatalf("duplicate bookmark id %s", m[1])
		}
		seenIDs[m[1]] = true
		if seenNames[m[2]] {
			t.Fatalf("duplicate bookmark name %s", m[2])
		}
		seenNames[m[2]] = true
		if len(m[2]) > 40 {
			t.Fatalf("bookmark name %q exceeds 40 chars", m[2])
		}
	}

	// Verify heading level shifting: folder(1) -> doc1(2) -> h1 in doc1(3) -> doc2(3) -> h1 in doc2(4).
	if !strings.Contains(docXML, `<w:pStyle w:val="Heading1"/>`) ||
		!strings.Contains(docXML, `<w:pStyle w:val="Heading2"/>`) ||
		!strings.Contains(docXML, `<w:pStyle w:val="Heading3"/>`) ||
		!strings.Contains(docXML, `<w:pStyle w:val="Heading4"/>`) {
		t.Fatalf("expected shifted headings Heading1..Heading4 in document.xml")
	}

	// Verify cross-document hyperlinks target valid bookmarks in this document.
	linkRe := regexp.MustCompile(`<w:hyperlink w:anchor="([^"]+)"`)
	linkMatches := linkRe.FindAllStringSubmatch(docXML, -1)
	if len(linkMatches) != 2 {
		t.Fatalf("expected 2 cross-doc internal hyperlinks, got %d", len(linkMatches))
	}
	for _, m := range linkMatches {
		if !seenNames[m[1]] {
			t.Fatalf("hyperlink target bookmark %q does not exist in document.xml", m[1])
		}
	}
}
