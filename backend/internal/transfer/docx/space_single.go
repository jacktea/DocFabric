package docx

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

const maxBookmarkLen = 40

// ExportSpaceSingleDocument merges an entire pruned Space/subtree ExportBundle
// into one valid OOXML .docx document with a cover page, native Word TOC field,
// heading hierarchy aligned to the tree depth, and cross-document bookmarks.
func ExportSpaceSingleDocument(bundle *transfer.ExportBundle, opts Options) (*ExportResult, error) {
	var buf bytes.Buffer
	mediaType, filename, err := ExportSpaceSingleDocumentToWriter(context.Background(), &buf, bundle, opts)
	if err != nil {
		return nil, err
	}
	return &ExportResult{
		Data:      buf.Bytes(),
		MediaType: mediaType,
		Filename:  filename,
		IsZip:     false,
	}, nil
}

// ExportSpaceSingleDocumentToWriter streams a single combined Space/subtree
// OOXML .docx package directly into dst.
func ExportSpaceSingleDocumentToWriter(_ context.Context, dst io.Writer, bundle *transfer.ExportBundle, opts Options) (string, string, error) {
	if bundle == nil || len(bundle.OrderedDocs) == 0 {
		return "", "", transfer.ErrEmptyScope
	}

	w := &docWriter{
		bundle:         bundle,
		doc:            bundle.OrderedDocs[0],
		opts:           opts,
		mediaExts:      make(map[string]bool),
		assetMedia:     make(map[string]assetMediaRef),
		headingTracker: transfer.NewHeadingTracker(),
		nextRelSeq:     1,
		nextNumID:      3,
		nextBookID:     1,
		nextImgSeq:     1,
		multiDoc:       true,
		docBookmarks:   make(map[string]string, len(bundle.OrderedDocs)),
		blockBookmarks: make(map[string]map[string]string, len(bundle.OrderedDocs)),
	}

	folderBookmarks := make(map[string]string)
	usedBookmarks := make(map[string]bool)
	claimBookmark := func(prefix, raw string) string {
		candidate := scopedBookmarkName(prefix, raw)
		if !usedBookmarks[candidate] {
			usedBookmarks[candidate] = true
			return candidate
		}
		sum := sha256.Sum256([]byte(prefix + ":" + raw))
		hash := hex.EncodeToString(sum[:])
		base := fmt.Sprintf("b_%s", hash[:12])
		if !usedBookmarks[base] {
			usedBookmarks[base] = true
			return base
		}
		for i := 2; ; i++ {
			alt := fmt.Sprintf("b_%s_%d", hash[:10], i)
			if len(alt) > maxBookmarkLen {
				alt = alt[:maxBookmarkLen]
			}
			if !usedBookmarks[alt] {
				usedBookmarks[alt] = true
				return alt
			}
		}
	}

	// Pre-register globally unique bookmarks for every folder, document, and block ID.
	var indexNode func(n *transfer.ExportNode)
	indexNode = func(n *transfer.ExportNode) {
		if n == nil {
			return
		}
		if n.Kind == transfer.NodeKindFolder {
			folderBookmarks[n.ID] = claimBookmark("fld", n.ID)
		}
		for _, child := range n.Children {
			indexNode(child)
		}
	}
	for _, root := range bundle.Nodes {
		indexNode(root)
	}
	for docIdx, doc := range bundle.OrderedDocs {
		prefix := fmt.Sprintf("d%d", docIdx+1)
		w.docBookmarks[doc.DocumentID] = claimBookmark(prefix, "title")
		byBlock := make(map[string]string)
		w.blockBookmarks[doc.DocumentID] = byBlock
		var collectBlockIDs func(blocks []transfer.ResolvedBlock)
		collectBlockIDs = func(blocks []transfer.ResolvedBlock) {
			for _, blk := range blocks {
				if blk.ID != "" {
					if _, exists := byBlock[blk.ID]; !exists {
						byBlock[blk.ID] = claimBookmark(prefix, blk.ID)
					}
				}
				if len(blk.Content) > 0 {
					collectBlockIDs(blk.Content)
				}
				if len(blk.SnippetBlocks) > 0 {
					collectBlockIDs(blk.SnippetBlocks)
				}
				if len(blk.DocumentRefBlocks) > 0 {
					collectBlockIDs(blk.DocumentRefBlocks)
				}
			}
		}
		collectBlockIDs(doc.ResolvedBlocks)
	}

	var bodyXML strings.Builder

	// Cover page
	bookTitle := strings.TrimSpace(bundle.SpaceName)
	if bookTitle == "" {
		bookTitle = "Knowledge Space Export"
	}
	subtitle := strings.TrimSpace(bundle.ProjectName)
	writeSpaceCover(&bodyXML, bookTitle, subtitle, bundle.Locale)
	writePageBreak(&bodyXML)

	// Word native TOC field
	writeSpaceTOC(&bodyXML, bundle.Locale)
	writePageBreak(&bodyXML)

	// Walk space tree recursively so folder hierarchy and nested documents are preserved.
	hasEmittedDoc := false
	inFreshFolderGroup := false
	renderedDocs := 0
	totalDocs := len(bundle.OrderedDocs)

	var writeTree func(nodes []*transfer.ExportNode, depth int)
	writeTree = func(nodes []*transfer.ExportNode, depth int) {
		for _, n := range nodes {
			if n == nil {
				continue
			}
			if n.Kind == transfer.NodeKindFolder {
				if hasEmittedDoc && !inFreshFolderGroup {
					writePageBreak(&bodyXML)
				}
				title := firstNonEmpty(n.Title, n.Slug, "Section")
				bm := folderBookmarks[n.ID]
				writeBookmarkedHeading(&bodyXML, w.allocBookmarkID(), clamp(depth, 1, 6), title, bm)
				inFreshFolderGroup = true
				writeTree(n.Children, depth+1)
				continue
			}

			if hasEmittedDoc && !inFreshFolderGroup {
				writePageBreak(&bodyXML)
			}
			title := firstNonEmpty(n.Title, n.Slug, n.DocumentID)
			bm := w.docBookmarks[n.DocumentID]
			writeBookmarkedHeading(&bodyXML, w.allocBookmarkID(), clamp(depth, 1, 6), title, bm)

			w.doc = n
			w.headingOffset = depth
			w.headingTracker = transfer.NewHeadingTracker()
			w.writeBlocks(&bodyXML, n.ResolvedBlocks, 0, maxContentWidthTwips)

			hasEmittedDoc = true
			inFreshFolderGroup = false
			renderedDocs++
			if opts.OnProgress != nil {
				opts.OnProgress(renderedDocs, totalDocs)
			}

			if len(n.Children) > 0 {
				writeTree(n.Children, depth+1)
			}
		}
	}

	if len(bundle.Nodes) > 0 {
		writeTree(bundle.Nodes, 1)
	} else {
		// Fallback when tests construct OrderedDocs without Nodes.
		for _, doc := range bundle.OrderedDocs {
			if hasEmittedDoc {
				writePageBreak(&bodyXML)
			}
			title := firstNonEmpty(doc.Title, doc.Slug, doc.DocumentID)
			writeBookmarkedHeading(&bodyXML, w.allocBookmarkID(), 1, title, w.docBookmarks[doc.DocumentID])
			w.doc = doc
			w.headingOffset = 1
			w.headingTracker = transfer.NewHeadingTracker()
			w.writeBlocks(&bodyXML, doc.ResolvedBlocks, 0, maxContentWidthTwips)
			hasEmittedDoc = true
			renderedDocs++
			if opts.OnProgress != nil {
				opts.OnProgress(renderedDocs, totalDocs)
			}
		}
	}

	// Ensure Word body ends with A4 portrait sectPr (1 inch margins).
	bodyXML.WriteString(`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`)

	documentXML := buildDocumentXML(bodyXML.String())
	stylesXML := buildStylesXML()
	numberingXML := buildNumberingXML(w.orderedLists)
	settingsXML := buildSettingsXML(true)
	docRelsXML := buildDocumentRelsXMLWithSettings(w.rels, true)
	contentTypesXML := buildContentTypesXMLWithSettings(w.mediaExts, true)
	rootRelsXML := buildRootRelsXML()

	zw := zip.NewWriter(dst)
	parts := []struct {
		name string
		data []byte
	}{
		{"[Content_Types].xml", contentTypesXML},
		{"_rels/.rels", rootRelsXML},
		{"word/document.xml", documentXML},
		{"word/styles.xml", stylesXML},
		{"word/numbering.xml", numberingXML},
		{"word/settings.xml", settingsXML},
		{"word/_rels/document.xml.rels", docRelsXML},
	}
	for _, p := range parts {
		if err := writeZipEntry(zw, p.name, p.data); err != nil {
			_ = zw.Close()
			return "", "", err
		}
	}
	for _, m := range w.mediaFiles {
		if err := writeZipEntry(zw, m.zipPath, m.data); err != nil {
			_ = zw.Close()
			return "", "", err
		}
	}
	if err := zw.Close(); err != nil {
		return "", "", err
	}

	baseName, _ := transfer.SanitizeFilename(bundle.SpaceName, "space-export")
	return MediaTypeDOCX, baseName + ".docx", nil
}

func writePageBreak(b *strings.Builder) {
	b.WriteString(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`)
}

func writeBookmarkedHeading(b *strings.Builder, bmID, level int, text, bmName string) {
	b.WriteString(`<w:p><w:pPr>`)
	fmt.Fprintf(b, `<w:pStyle w:val="Heading%d"/>`, clamp(level, 1, 6))
	b.WriteString(`</w:pPr>`)
	if bmName != "" {
		fmt.Fprintf(b, `<w:bookmarkStart w:id="%d" w:name="%s"/>`, bmID, xmlEscapeAttr(bmName))
	}
	fmt.Fprintf(b, `<w:r><w:t xml:space="preserve">%s</w:t></w:r>`, xmlEscapeText(text))
	if bmName != "" {
		fmt.Fprintf(b, `<w:bookmarkEnd w:id="%d"/>`, bmID)
	}
	b.WriteString(`</w:p>`)
}

func writeSpaceCover(b *strings.Builder, title, subtitle, locale string) {
	b.WriteString(`<w:p><w:pPr><w:spacing w:before="2800" w:after="200"/></w:pPr></w:p>`)
	fmt.Fprintf(b, `<w:p><w:pPr><w:pStyle w:val="Title"/><w:pBdr><w:bottom w:val="single" w:sz="18" w:space="12" w:color="1D4ED8"/></w:pBdr></w:pPr><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>`,
		xmlEscapeText(title))
	if subtitle != "" {
		fmt.Fprintf(b, `<w:p><w:pPr><w:pStyle w:val="Subtitle"/><w:spacing w:before="240" w:after="160"/></w:pPr><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>`,
			xmlEscapeText(subtitle))
	}
	metaDate := time.Now().UTC().Format("2006-01-02")
	var meta string
	if strings.HasPrefix(strings.ToLower(locale), "zh") {
		if locale != "" {
			meta = fmt.Sprintf("导出语言：%s  ·  导出日期：%s", locale, metaDate)
		} else {
			meta = fmt.Sprintf("导出日期：%s", metaDate)
		}
	} else {
		if locale != "" {
			meta = fmt.Sprintf("Locale: %s  ·  Exported: %s", locale, metaDate)
		} else {
			meta = fmt.Sprintf("Exported: %s", metaDate)
		}
	}
	fmt.Fprintf(b, `<w:p><w:pPr><w:spacing w:before="160" w:after="120"/></w:pPr><w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r></w:p>`,
		xmlEscapeText(meta))
}

func writeSpaceTOC(b *strings.Builder, locale string) {
	isZH := strings.HasPrefix(strings.ToLower(locale), "zh")
	heading := "Table of Contents"
	hint := "Right-click and update field in Word to refresh page numbers."
	if isZH {
		heading = "目录"
		hint = "在 Word 中打开后，右键点击此处并选择“更新域”以刷新目录与页码。"
	}
	fmt.Fprintf(b, `<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>`,
		xmlEscapeText(heading))
	b.WriteString(`<w:p>`)
	b.WriteString(`<w:r><w:fldChar w:fldCharType="begin"/></w:r>`)
	b.WriteString(`<w:r><w:instrText xml:space="preserve"> TOC \o "1-3" \h \z \u </w:instrText></w:r>`)
	b.WriteString(`<w:r><w:fldChar w:fldCharType="separate"/></w:r>`)
	fmt.Fprintf(b, `<w:r><w:rPr><w:i/><w:color w:val="64748B"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r>`,
		xmlEscapeText(hint))
	b.WriteString(`<w:r><w:fldChar w:fldCharType="end"/></w:r>`)
	b.WriteString(`</w:p>`)
}

func scopedBookmarkName(prefix, raw string) string {
	var b strings.Builder
	b.WriteString(prefix)
	b.WriteByte('_')
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
		if b.Len() >= maxBookmarkLen {
			break
		}
	}
	return b.String()
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
