// Package docx implements a pure-Go OOXML (.docx) generator using standard
// library archive/zip and encoding/xml for all 20 KDoc block types, inline
// marks, merged tables, embedded images, and base LaTeX-to-OMML formulas.
package docx

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"path"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/srwiley/oksvg"
	"github.com/srwiley/rasterx"
	_ "golang.org/x/image/webp"
)

// Options controls .docx document rendering.
type Options struct {
	// PrependTitleIfMissing inserts a Heading1 document title when the body
	// does not start with an H1 heading.
	PrependTitleIfMissing bool
	// OnProgress reports completed/total document rendering progress when set.
	OnProgress func(current, total int)
}

var deterministicModTime = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

var calloutPalette = map[string]struct {
	accent string
	fill   string
}{
	"info":    {accent: "3B82F6", fill: "EFF6FF"},
	"tip":     {accent: "10B981", fill: "ECFDF5"},
	"warning": {accent: "F59E0B", fill: "FFFBEB"},
	"danger":  {accent: "EF4444", fill: "FEF2F2"},
}

type mediaEntry struct {
	zipPath  string
	data     []byte
	widthPx  int
	heightPx int
}

// RenderDocument serializes a single ExportNode into a valid 7-part OOXML .docx package.
func RenderDocument(bundle *transfer.ExportBundle, doc *transfer.ExportNode, opts Options) ([]byte, error) {
	if doc == nil {
		return nil, transfer.ErrEmptyScope
	}
	w := &docWriter{
		bundle:         bundle,
		doc:            doc,
		opts:           opts,
		mediaExts:      make(map[string]bool),
		assetMedia:     make(map[string]assetMediaRef),
		headingTracker: transfer.NewHeadingTracker(),
		nextRelSeq:     1,
		nextNumID:      3,
		nextBookID:     1,
		nextImgSeq:     1,
	}

	var bodyXML strings.Builder
	if opts.PrependTitleIfMissing && doc.Title != "" && !startsWithH1(doc.ResolvedBlocks) {
		bodyXML.WriteString(w.renderSimpleHeading(1, doc.Title, "doc-title"))
	}
	w.writeBlocks(&bodyXML, doc.ResolvedBlocks, 0, maxContentWidthTwips)

	// Ensure Word body always ends with sectPr (A4 portrait with 1 inch margins).
	bodyXML.WriteString(`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`)

	documentXML := buildDocumentXML(bodyXML.String())
	stylesXML := buildStylesXML()
	numberingXML := buildNumberingXML(w.orderedLists)
	docRelsXML := buildDocumentRelsXML(w.rels)
	contentTypesXML := buildContentTypesXML(w.mediaExts)
	rootRelsXML := buildRootRelsXML()

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	parts := []struct {
		name string
		data []byte
	}{
		{"[Content_Types].xml", contentTypesXML},
		{"_rels/.rels", rootRelsXML},
		{"word/document.xml", documentXML},
		{"word/styles.xml", stylesXML},
		{"word/numbering.xml", numberingXML},
		{"word/_rels/document.xml.rels", docRelsXML},
	}
	for _, p := range parts {
		if err := writeZipEntry(zw, p.name, p.data); err != nil {
			return nil, err
		}
	}
	for _, m := range w.mediaFiles {
		if err := writeZipEntry(zw, m.zipPath, m.data); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func buildDocumentXML(bodyInner string) []byte {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`)
	b.WriteString(`<w:document xmlns:w="` + nsWordprocessingML + `" xmlns:r="` + nsRelationships + `" xmlns:wp="` + nsDrawingML + `" xmlns:a="` + nsDrawingMain + `" xmlns:pic="` + nsPicture + `" xmlns:m="` + nsMath + `">`)
	b.WriteString(`<w:body>`)
	b.WriteString(bodyInner)
	b.WriteString(`</w:body></w:document>`)
	return []byte(b.String())
}

type assetMediaRef struct {
	rID      string
	widthPx  int
	heightPx int
}

type docWriter struct {
	bundle         *transfer.ExportBundle
	doc            *transfer.ExportNode
	opts           Options
	rels           []docRelationship
	mediaExts      map[string]bool
	assetMedia     map[string]assetMediaRef // assetId -> embedded media ref
	mediaFiles     []mediaEntry
	orderedLists   []orderedListInstance
	usedDefaultOrd bool
	headingTracker *transfer.HeadingTracker
	nextRelSeq     int
	nextNumID      int
	nextBookID     int
	nextImgSeq     int

	multiDoc       bool
	headingOffset  int
	docBookmarks   map[string]string
	blockBookmarks map[string]map[string]string
}

type writeCtx struct {
	inTableCell bool
	isFirst     bool
	isLast      bool
}

func (w *docWriter) allocRelID() string {
	id := fmt.Sprintf("rIdDoc%d", w.nextRelSeq)
	w.nextRelSeq++
	return id
}

func (w *docWriter) allocNumID(start, level int) int {
	if level == 0 && start <= 1 && !w.usedDefaultOrd {
		w.usedDefaultOrd = true
		return 2
	}
	if start < 1 {
		start = 1
	}
	id := w.nextNumID
	w.nextNumID++
	w.orderedLists = append(w.orderedLists, orderedListInstance{NumID: id, Start: start, Level: level})
	return id
}

func (w *docWriter) allocBookmarkID() int {
	id := w.nextBookID
	w.nextBookID++
	return id
}

func (w *docWriter) writeBlocks(b *strings.Builder, blocks []transfer.ResolvedBlock, indentTwips int, availWidthTwips int) {
	w.writeBlockList(b, blocks, indentTwips, availWidthTwips, false, false, false)
}

func (w *docWriter) writeCellBlocks(b *strings.Builder, blocks []transfer.ResolvedBlock, availWidthTwips int) {
	w.writeBlockList(b, blocks, 0, availWidthTwips, true, true, true)
}

func (w *docWriter) writeBlockList(b *strings.Builder, blocks []transfer.ResolvedBlock, indentTwips int, availWidthTwips int, inTableCell, canFirst, canLast bool) {
	for i, blk := range blocks {
		ctx := writeCtx{
			inTableCell: inTableCell,
			isFirst:     inTableCell && canFirst && i == 0,
			isLast:      inTableCell && canLast && i == len(blocks)-1,
		}
		w.writeBlock(b, blk, indentTwips, availWidthTwips, ctx)
	}
}

func writeCellParaSpacing(b *strings.Builder, before, after int) {
	fmt.Fprintf(b, `<w:spacing w:before="%d" w:after="%d" w:line="240" w:lineRule="auto"/>`, before, after)
}

func writeTrailingTableSpacer(b *strings.Builder, ctx writeCtx) {
	if !ctx.inTableCell {
		b.WriteString(`<w:p><w:pPr><w:spacing w:after="80"/></w:pPr></w:p>`)
		return
	}
	if ctx.isLast {
		b.WriteString(`<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>`)
		return
	}
	b.WriteString(`<w:p><w:pPr><w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto"/><w:rPr><w:sz w:val="8"/><w:szCs w:val="8"/></w:rPr></w:pPr></w:p>`)
}

func shrinkAvailWidth(availTwips, delta int) int {
	if availTwips <= 0 {
		return 240
	}
	rem := availTwips - delta
	if rem < 240 {
		if availTwips < 240 {
			return availTwips
		}
		return 240
	}
	return rem
}

func clampAvailWidth(availTwips int) int {
	if availTwips <= 0 {
		return 240
	}
	return availTwips
}

func twipsToMaxEMU(availTwips int) int64 {
	if availTwips >= maxContentWidthTwips {
		return maxContentWidthEMU
	}
	if availTwips <= 0 {
		return 240 * 635
	}
	return int64(availTwips) * 635
}

func ensureCellEndsWithParagraph(cellInnerXML string) string {
	trimmed := strings.TrimSpace(cellInnerXML)
	if trimmed == "" {
		return `<w:p/>`
	}
	if strings.HasSuffix(trimmed, `</w:p>`) || strings.HasSuffix(trimmed, `<w:p/>`) {
		return cellInnerXML
	}
	return cellInnerXML + `<w:p/>`
}

func (w *docWriter) writeBlock(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	switch blk.Type {
	case "heading":
		numLabel := w.headingTracker.NextForBlock(blk)
		level := intAttr(blk.Attrs, "level", 2)
		if w.multiDoc {
			level += w.headingOffset
		}
		level = clamp(level, 1, 6)
		align, _ := blk.Attrs["align"].(string)
		indentAttr := intAttr(blk.Attrs, "indent", 0)
		b.WriteString(`<w:p><w:pPr>`)
		fmt.Fprintf(b, `<w:pStyle w:val="Heading%d"/>`, level)
		if ctx.inTableCell {
			before := 140
			if ctx.isFirst {
				before = 0
			}
			after := 100
			if ctx.isLast {
				after = 0
			}
			writeCellParaSpacing(b, before, after)
		}
		w.writeAlignAndIndent(b, align, indentTwips+indentAttr*360)
		b.WriteString(`</w:pPr>`)
		bmName := w.resolveBlockBookmark(w.doc.DocumentID, blk.ID)
		bmID := 0
		if bmName != "" {
			bmID = w.allocBookmarkID()
			fmt.Fprintf(b, `<w:bookmarkStart w:id="%d" w:name="%s"/>`, bmID, xmlEscapeAttr(bmName))
		}
		if numLabel != "" {
			fmt.Fprintf(b, `<w:r><w:t xml:space="preserve">%s </w:t></w:r>`, xmlEscapeText(numLabel))
		}
		w.writeInlines(b, blk.Inlines)
		if bmName != "" {
			fmt.Fprintf(b, `<w:bookmarkEnd w:id="%d"/>`, bmID)
		}
		b.WriteString(`</w:p>`)

	case "paragraph":
		align, _ := blk.Attrs["align"].(string)
		indentAttr := intAttr(blk.Attrs, "indent", 0)
		b.WriteString(`<w:p>`)
		if ctx.inTableCell || align != "" || indentTwips+indentAttr*360 > 0 {
			b.WriteString(`<w:pPr>`)
			if ctx.inTableCell {
				after := 80
				if ctx.isLast {
					after = 0
				}
				writeCellParaSpacing(b, 0, after)
			}
			w.writeAlignAndIndent(b, align, indentTwips+indentAttr*360)
			b.WriteString(`</w:pPr>`)
		}
		w.writeInlines(b, blk.Inlines)
		b.WriteString(`</w:p>`)

	case "blockquote":
		w.writeBlockquote(b, blk.Content, indentTwips+360, shrinkAvailWidth(availWidthTwips, 360), ctx)

	case "codeBlock":
		w.writeCodeBlock(b, blk, indentTwips, availWidthTwips, ctx)

	case "divider":
		if ctx.inTableCell {
			before := 60
			if ctx.isFirst {
				before = 0
			}
			after := 60
			if ctx.isLast {
				after = 0
			}
			fmt.Fprintf(b, `<w:p><w:pPr><w:spacing w:before="%d" w:after="%d" w:line="240" w:lineRule="auto"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>`, before, after)
		} else {
			b.WriteString(`<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>`)
		}

	case "bulletList":
		w.writeList(b, blk, 1, 0, false, indentTwips, availWidthTwips, ctx)

	case "orderedList":
		start := intAttr(blk.Attrs, "start", 1)
		numID := w.allocNumID(start, 0)
		w.writeList(b, blk, numID, 0, false, indentTwips, availWidthTwips, ctx)

	case "taskList":
		w.writeTaskList(b, blk, 0, indentTwips, availWidthTwips, ctx)

	case "image":
		w.writeImage(b, blk, indentTwips, availWidthTwips, ctx)

	case "attachment":
		w.writeAttachment(b, blk, indentTwips, ctx)

	case "table":
		w.writeTable(b, blk, indentTwips, availWidthTwips, ctx)

	case "columns":
		w.writeColumns(b, blk, indentTwips, availWidthTwips, ctx)

	case "callout":
		w.writeCallout(b, blk, indentTwips, availWidthTwips, ctx)

	case "steps":
		w.writeSteps(b, blk, indentTwips, availWidthTwips, ctx)

	case "tabs":
		w.writeTabs(b, blk, indentTwips, availWidthTwips, ctx)

	case "details":
		w.writeDetails(b, blk, indentTwips, availWidthTwips, ctx)

	case "snippetRef":
		if blk.Unavailable {
			w.writeNeutralBox(b, w.t("引用片段不可用", "Snippet unavailable"), indentTwips, ctx)
		} else {
			w.writeBlockList(b, blk.SnippetBlocks, indentTwips, availWidthTwips, ctx.inTableCell, ctx.isFirst, ctx.isLast)
		}

	case "documentRef":
		if blk.Unavailable || len(blk.DocumentRefBlocks) == 0 {
			w.writeNeutralBox(b, w.t("引用内容不可用", "Referenced content unavailable"), indentTwips, ctx)
		} else {
			w.writeDocumentRefBox(b, blk, indentTwips, availWidthTwips, ctx)
		}

	case "apiRef":
		w.writeAPIRefBox(b, blk, indentTwips, ctx)

	case "embed":
		w.writeEmbedBox(b, blk, indentTwips, ctx)

	case "mathBlock":
		w.writeMathBlock(b, blk, indentTwips, availWidthTwips, ctx)
	case "mermaidBlock":
		w.writeMermaidBlock(b, blk, indentTwips, availWidthTwips, ctx)
	case "drawingBlock":
		w.writeDrawingBlock(b, blk, indentTwips, availWidthTwips, ctx)

	default:
		if len(blk.Content) > 0 {
			w.writeBlockList(b, blk.Content, indentTwips, availWidthTwips, ctx.inTableCell, ctx.isFirst, ctx.isLast)
		}
	}
}

func (w *docWriter) renderSimpleHeading(level int, text, id string) string {
	var b strings.Builder
	b.WriteString(`<w:p><w:pPr>`)
	fmt.Fprintf(&b, `<w:pStyle w:val="Heading%d"/>`, clamp(level, 1, 6))
	b.WriteString(`</w:pPr>`)
	bmID := w.allocBookmarkID()
	fmt.Fprintf(&b, `<w:bookmarkStart w:id="%d" w:name="%s"/>`, bmID, xmlEscapeAttr(bookmarkName(id)))
	fmt.Fprintf(&b, `<w:r><w:t xml:space="preserve">%s</w:t></w:r>`, xmlEscapeText(text))
	fmt.Fprintf(&b, `<w:bookmarkEnd w:id="%d"/>`, bmID)
	b.WriteString(`</w:p>`)
	return b.String()
}

func (w *docWriter) writeAlignAndIndent(b *strings.Builder, align string, indentTwips int) {
	if jc := alignToOOXML(align); jc != "" {
		fmt.Fprintf(b, `<w:jc w:val="%s"/>`, jc)
	}
	if indentTwips > 0 {
		fmt.Fprintf(b, `<w:ind w:left="%d"/>`, indentTwips)
	}
}

func (w *docWriter) writeBlockquote(b *strings.Builder, children []transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	for i, child := range children {
		childCtx := writeCtx{
			inTableCell: ctx.inTableCell,
			isFirst:     ctx.isFirst && i == 0,
			isLast:      ctx.isLast && i == len(children)-1,
		}
		switch child.Type {
		case "paragraph", "heading":
			b.WriteString(`<w:p><w:pPr>`)
			if childCtx.inTableCell {
				after := 60
				if childCtx.isLast {
					after = 0
				}
				writeCellParaSpacing(b, 0, after)
			}
			b.WriteString(`<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="CBD5E1"/></w:pBdr>`)
			fmt.Fprintf(b, `<w:ind w:left="%d"/>`, indentTwips)
			b.WriteString(`</w:pPr>`)
			w.writeInlines(b, child.Inlines)
			b.WriteString(`</w:p>`)
		default:
			w.writeBlock(b, child, indentTwips, availWidthTwips, childCtx)
		}
	}
}

func (w *docWriter) writeCodeBlock(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	lang, _ := blk.Attrs["language"].(string)
	title, _ := blk.Attrs["title"].(string)
	title = strings.TrimSpace(title)
	var rawLines []string
	for _, inl := range blk.Inlines {
		if inl.Text != "" {
			rawLines = append(rawLines, strings.Split(inl.Text, "\n")...)
		}
	}
	if len(rawLines) == 0 {
		rawLines = []string{""}
	}

	cellWidth := clampAvailWidth(availWidthTwips)

	b.WriteString(`<w:tbl><w:tblPr>`)
	fmt.Fprintf(b, `<w:tblW w:w="%d" w:type="dxa"/>`, cellWidth)
	if indentTwips > 0 {
		fmt.Fprintf(b, `<w:tblInd w:w="%d" w:type="dxa"/>`, indentTwips)
	}
	b.WriteString(`<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/><w:left w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/><w:right w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/></w:tblBorders>`)
	b.WriteString(`<w:tblCellMar><w:top w:w="120" w:type="dxa"/><w:left w:w="160" w:type="dxa"/><w:bottom w:w="120" w:type="dxa"/><w:right w:w="160" w:type="dxa"/></w:tblCellMar>`)
	fmt.Fprintf(b, `</w:tblPr><w:tblGrid><w:gridCol w:w="%d"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/></w:tcPr>`, cellWidth, cellWidth)

	// Export always expands code blocks and ignores viewport height so Word shows full content with no scrollbar.
	if title != "" || lang != "" {
		b.WriteString(`<w:p><w:pPr><w:spacing w:after="60"/>`)
		if title != "" && lang != "" {
			fmt.Fprintf(b, `<w:tabs><w:tab w:val="right" w:pos="%d"/></w:tabs>`, max(1000, cellWidth-320))
		}
		b.WriteString(`<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="E2E8F0"/></w:pBdr></w:pPr>`)
		if title != "" {
			fmt.Fprintf(b, `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Noto Sans Mono CJK SC" w:cs="Consolas"/><w:b/><w:color w:val="334155"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r>`,
				xmlEscapeText(title))
		}
		if title != "" && lang != "" {
			b.WriteString(`<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/></w:rPr><w:tab/></w:r>`)
		}
		if lang != "" {
			fmt.Fprintf(b, `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:b/><w:color w:val="64748B"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r>`,
				xmlEscapeText(lang))
		}
		b.WriteString(`</w:p>`)
	}
	for idx, line := range rawLines {
		after := 0
		if idx == len(rawLines)-1 {
			after = 0
		}
		fmt.Fprintf(b, `<w:p><w:pPr><w:spacing w:after="%d" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Noto Sans Mono CJK SC" w:cs="Consolas"/><w:color w:val="0F172A"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r></w:p>`,
			after, xmlEscapeText(line))
	}
	b.WriteString(`</w:tc></w:tr></w:tbl>`)
	writeTrailingTableSpacer(b, ctx)
}

func (w *docWriter) writeList(b *strings.Builder, blk transfer.ResolvedBlock, numID int, level int, isTask bool, indentTwips int, availWidthTwips int, ctx writeCtx) {
	if level > 8 {
		level = 8
	}
	for itemIdx, item := range blk.Content {
		checked, _ := item.Attrs["checked"].(bool)
		wroteFirstPara := false
		for childIdx, child := range item.Content {
			isLastInList := itemIdx == len(blk.Content)-1 && childIdx == len(item.Content)-1
			childCtx := writeCtx{
				inTableCell: ctx.inTableCell,
				isFirst:     false,
				isLast:      ctx.isLast && isLastInList,
			}
			switch child.Type {
			case "bulletList":
				w.writeList(b, child, 1, level+1, false, indentTwips, availWidthTwips, childCtx)
			case "orderedList":
				subNumID := w.allocNumID(intAttr(child.Attrs, "start", 1), level+1)
				w.writeList(b, child, subNumID, level+1, false, indentTwips, availWidthTwips, childCtx)
			case "taskList":
				w.writeTaskList(b, child, level+1, indentTwips, availWidthTwips, childCtx)
			case "paragraph", "heading":
				b.WriteString(`<w:p><w:pPr>`)
				if ctx.inTableCell {
					after := 40
					if isLastInList {
						if ctx.isLast {
							after = 0
						} else {
							after = 80
						}
					}
					writeCellParaSpacing(b, 0, after)
				}
				if !wroteFirstPara && !isTask {
					fmt.Fprintf(b, `<w:numPr><w:ilvl w:val="%d"/><w:numId w:val="%d"/></w:numPr>`, level, numID)
				} else {
					fmt.Fprintf(b, `<w:ind w:left="%d"/>`, indentTwips+(level+1)*360)
				}
				b.WriteString(`</w:pPr>`)
				if isTask && !wroteFirstPara {
					box := "☐ "
					if checked {
						box = "☑ "
					}
					fmt.Fprintf(b, `<w:r><w:t xml:space="preserve">%s</w:t></w:r>`, box)
				}
				w.writeInlines(b, child.Inlines)
				b.WriteString(`</w:p>`)
				wroteFirstPara = true
			default:
				delta := (level + 1) * 360
				w.writeBlock(b, child, indentTwips+delta, shrinkAvailWidth(availWidthTwips, delta), childCtx)
				wroteFirstPara = true
			}
		}
	}
}

func (w *docWriter) writeTaskList(b *strings.Builder, blk transfer.ResolvedBlock, level int, indentTwips int, availWidthTwips int, ctx writeCtx) {
	w.writeList(b, blk, 0, level, true, indentTwips, availWidthTwips, ctx)
}

func (w *docWriter) writeTable(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	rows := blk.Content
	if len(rows) == 0 {
		return
	}

	type cellSlot struct {
		isOrigin   bool
		isVCont    bool
		isHCovered bool
		cell       transfer.ResolvedBlock
		colspan    int
		rowspan    int
	}

	occupied := make(map[[2]int]bool)
	var grid [][]cellSlot
	maxCols := 0

	for rIdx, row := range rows {
		for len(grid) <= rIdx {
			grid = append(grid, nil)
		}
		cIdx := 0
		for _, cell := range row.Content {
			for occupied[[2]int{rIdx, cIdx}] {
				cIdx++
			}
			colspan := clamp(intAttr(cell.Attrs, "colspan", 1), 1, 1000)
			rowspan := clamp(intAttr(cell.Attrs, "rowspan", 1), 1, 1000)
			for dr := 0; dr < rowspan; dr++ {
				rr := rIdx + dr
				for len(grid) <= rr {
					grid = append(grid, nil)
				}
				for dc := 0; dc < colspan; dc++ {
					cc := cIdx + dc
					occupied[[2]int{rr, cc}] = true
					for len(grid[rr]) <= cc {
						grid[rr] = append(grid[rr], cellSlot{})
					}
					switch {
					case dr == 0 && dc == 0:
						grid[rr][cc] = cellSlot{
							isOrigin: true,
							cell:     cell,
							colspan:  colspan,
							rowspan:  rowspan,
						}
					case dr > 0 && dc == 0:
						grid[rr][cc] = cellSlot{
							isVCont: true,
							cell:    cell,
							colspan: colspan,
						}
					default:
						grid[rr][cc] = cellSlot{isHCovered: true}
					}
				}
			}
			if cIdx+colspan > maxCols {
				maxCols = cIdx + colspan
			}
			cIdx += colspan
		}
	}
	if maxCols < 1 {
		return
	}

	// Determine grid column widths (in twips).
	availWidth := clampAvailWidth(availWidthTwips)
	colWidths := make([]int, maxCols)
	sized := make([]bool, maxCols)
	defaultW := availWidth / maxCols
	if defaultW < 120 {
		defaultW = 120
	}
	for i := range colWidths {
		colWidths[i] = defaultW
	}
	for _, rowSlots := range grid {
		for cIdx, slot := range rowSlots {
			if !slot.isOrigin {
				continue
			}
			if cwRaw, ok := slot.cell.Attrs["colwidth"].([]any); ok && len(cwRaw) == slot.colspan {
				for dc, cwItem := range cwRaw {
					if cIdx+dc < maxCols {
						if px := intFromAny(cwItem); px > 0 {
							colWidths[cIdx+dc] = pxToTwips(px)
							sized[cIdx+dc] = true
						}
					}
				}
			}
		}
	}

	allSized := maxCols > 0
	totalColTwips := 0
	for i, cw := range colWidths {
		if !sized[i] {
			allSized = false
		}
		totalColTwips += cw
	}
	narrowTable := allSized && totalColTwips > 0 && totalColTwips < availWidth
	tableWidthTwips := availWidth
	if narrowTable {
		tableWidthTwips = totalColTwips
	} else if totalColTwips > availWidth && totalColTwips > 0 {
		// Scale oversized authored columns proportionally to stay inside availWidth.
		scaledSum := 0
		for i, cw := range colWidths {
			scaled := cw * availWidth / totalColTwips
			if scaled < 120 && availWidth >= maxCols*120 {
				scaled = 120
			}
			colWidths[i] = scaled
			scaledSum += scaled
		}
		if diff := availWidth - scaledSum; diff != 0 && len(colWidths) > 0 {
			colWidths[len(colWidths)-1] += diff
		}
	}

	// Outer table border attributes: emit direct borders only when customized;
	// otherwise let the DocFabricTable style supply default borders and margins.
	hasCustomTableBorder := false
	if blk.Attrs != nil {
		for _, k := range []string{"borderStyle", "borderWidth", "borderColor", "borderOpacity"} {
			if _, ok := blk.Attrs[k]; ok {
				hasCustomTableBorder = true
				break
			}
		}
	}
	firstRowIsHeader := len(rows) > 0 && rowHasHeaderCell(rows[0])
	firstRowLook := "0"
	if firstRowIsHeader {
		firstRowLook = "1"
	}

	b.WriteString(`<w:tbl><w:tblPr>`)
	b.WriteString(`<w:tblStyle w:val="DocFabricTable"/>`)
	fmt.Fprintf(b, `<w:tblW w:w="%d" w:type="dxa"/>`, tableWidthTwips)
	if indentTwips > 0 {
		fmt.Fprintf(b, `<w:tblInd w:w="%d" w:type="dxa"/>`, indentTwips)
	}
	if hasCustomTableBorder {
		tblBorderVal := borderStyleToOOXML(strAttr(blk.Attrs, "borderStyle", "solid"))
		tblBorderSz := pxToBorderEighthPoints(intAttr(blk.Attrs, "borderWidth", 1))
		tblBorderColor := blendHexOnWhite(strAttr(blk.Attrs, "borderColor", "#CBD5E1"), intAttr(blk.Attrs, "borderOpacity", 100))
		fmt.Fprintf(b, `<w:tblBorders><w:top w:val="%s" w:sz="%d" w:space="0" w:color="%s"/><w:left w:val="%s" w:sz="%d" w:space="0" w:color="%s"/><w:bottom w:val="%s" w:sz="%d" w:space="0" w:color="%s"/><w:right w:val="%s" w:sz="%d" w:space="0" w:color="%s"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/></w:tblBorders>`,
			tblBorderVal, tblBorderSz, tblBorderColor,
			tblBorderVal, tblBorderSz, tblBorderColor,
			tblBorderVal, tblBorderSz, tblBorderColor,
			tblBorderVal, tblBorderSz, tblBorderColor)
	}
	if narrowTable {
		b.WriteString(`<w:tblLayout w:type="fixed"/>`)
	}
	fmt.Fprintf(b, `<w:tblLook w:val="04A0" w:firstRow="%s" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>`, firstRowLook)
	b.WriteString(`</w:tblPr>`)

	b.WriteString(`<w:tblGrid>`)
	for _, cw := range colWidths {
		fmt.Fprintf(b, `<w:gridCol w:w="%d"/>`, cw)
	}
	b.WriteString(`</w:tblGrid>`)

	for rIdx, rowSlots := range grid {
		b.WriteString(`<w:tr>`)
		isHeaderRow := rIdx < len(rows) && rowHasHeaderCell(rows[rIdx])
		if isHeaderRow {
			b.WriteString(`<w:trPr><w:tblHeader/></w:trPr>`)
		}
		for cIdx := 0; cIdx < maxCols; cIdx++ {
			if cIdx >= len(rowSlots) {
				fmt.Fprintf(b, `<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/></w:tcPr><w:p/></w:tc>`, colWidths[cIdx])
				continue
			}
			slot := rowSlots[cIdx]
			if slot.isHCovered {
				continue
			}
			if !slot.isOrigin && !slot.isVCont {
				fmt.Fprintf(b, `<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/></w:tcPr><w:p/></w:tc>`, colWidths[cIdx])
				continue
			}

			span := slot.colspan
			if span < 1 {
				span = 1
			}
			tcWidth := 0
			for dc := 0; dc < span && cIdx+dc < maxCols; dc++ {
				tcWidth += colWidths[cIdx+dc]
			}

			b.WriteString(`<w:tc><w:tcPr>`)
			fmt.Fprintf(b, `<w:tcW w:w="%d" w:type="dxa"/>`, tcWidth)
			if span > 1 {
				fmt.Fprintf(b, `<w:gridSpan w:val="%d"/>`, span)
			}
			if slot.isOrigin && slot.rowspan > 1 {
				b.WriteString(`<w:vMerge w:val="restart"/>`)
			} else if slot.isVCont {
				b.WriteString(`<w:vMerge/>`)
			}

			// Cell shading (with alpha composite on white) and cell borders.
			// First-row header cells inherit default #F1F5F9 fill from DocFabricTable.
			fillHex := ""
			if bg, ok := slot.cell.Attrs["backgroundColor"].(string); ok && bg != "" {
				fillHex = blendHexOnWhite(bg, intAttr(slot.cell.Attrs, "backgroundOpacity", 100))
			} else if slot.cell.Type == "tableHeader" && rIdx > 0 {
				fillHex = "F1F5F9"
			}
			if fillHex != "" {
				fmt.Fprintf(b, `<w:shd w:val="clear" w:color="auto" w:fill="%s"/>`, fillHex)
			}
			w.writeCellBorders(b, slot.cell.Attrs)
			if slot.cell.Type == "tableHeader" {
				b.WriteString(`<w:vAlign w:val="center"/>`)
			}
			b.WriteString(`</w:tcPr>`)

			if slot.isVCont {
				b.WriteString(`<w:p/>`)
			} else if len(slot.cell.Content) == 0 {
				b.WriteString(`<w:p/>`)
			} else {
				cellAvailWidth := shrinkAvailWidth(tcWidth, 280)
				var cellBuf strings.Builder
				w.writeCellBlocks(&cellBuf, slot.cell.Content, cellAvailWidth)
				b.WriteString(ensureCellEndsWithParagraph(cellBuf.String()))
			}
			b.WriteString(`</w:tc>`)
		}
		b.WriteString(`</w:tr>`)
	}

	b.WriteString(`</w:tbl>`)
	writeTrailingTableSpacer(b, ctx)
}

func (w *docWriter) writeColumns(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	cols := make([]transfer.ResolvedBlock, 0, len(blk.Content))
	for _, c := range blk.Content {
		if c.Type == "column" {
			cols = append(cols, c)
		}
	}
	if len(cols) == 0 {
		return
	}

	availWidth := clampAvailWidth(availWidthTwips - indentTwips)
	if availWidth < 600 {
		availWidth = 600
	}

	gapPx := clamp(intAttr(blk.Attrs, "gap", 24), 0, 64)
	halfGapTwips := (gapPx * 15) / 2

	weights := make([]int, len(cols))
	unspecified := 0
	specifiedSum := 0
	for i, col := range cols {
		if wp := intAttr(col.Attrs, "width", 0); wp > 0 {
			clamped := clamp(wp, 10, 90)
			weights[i] = clamped
			specifiedSum += clamped
		} else {
			unspecified++
		}
	}
	if unspecified > 0 {
		rem := 100 - specifiedSum
		fill := 100 / len(cols)
		if rem >= unspecified*10 {
			fill = rem / unspecified
		}
		for i := range weights {
			if weights[i] == 0 {
				weights[i] = fill
			}
		}
	}
	totalWeight := 0
	for _, wt := range weights {
		totalWeight += wt
	}
	if totalWeight <= 0 {
		totalWeight = len(cols) * 10
		for i := range weights {
			weights[i] = 10
		}
	}

	colWidths := make([]int, len(cols))
	allocated := 0
	for i := range cols {
		if i == len(cols)-1 {
			rem := availWidth - allocated
			if rem < 240 {
				rem = 240
			}
			colWidths[i] = rem
		} else {
			cw := availWidth * weights[i] / totalWeight
			if cw < 240 {
				cw = 240
			}
			colWidths[i] = cw
			allocated += cw
		}
	}

	b.WriteString(`<w:tbl><w:tblPr>`)
	fmt.Fprintf(b, `<w:tblW w:w="%d" w:type="dxa"/>`, availWidth)
	if indentTwips > 0 {
		fmt.Fprintf(b, `<w:tblInd w:w="%d" w:type="dxa"/>`, indentTwips)
	}
	b.WriteString(`<w:tblLayout w:type="fixed"/>`)
	b.WriteString(`<w:tblBorders><w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tblBorders>`)
	b.WriteString(`<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>`)
	b.WriteString(`</w:tblPr><w:tblGrid>`)
	for _, cw := range colWidths {
		fmt.Fprintf(b, `<w:gridCol w:w="%d"/>`, cw)
	}
	b.WriteString(`</w:tblGrid><w:tr>`)

	for i, col := range cols {
		padLeft := 0
		padRight := 0
		if i > 0 {
			padLeft = halfGapTwips
		}
		if i < len(cols)-1 {
			padRight = halfGapTwips
		}
		tcW := colWidths[i]
		b.WriteString(`<w:tc><w:tcPr>`)
		fmt.Fprintf(b, `<w:tcW w:w="%d" w:type="dxa"/>`, tcW)
		b.WriteString(`<w:tcBorders><w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tcBorders>`)
		if padLeft > 0 || padRight > 0 {
			fmt.Fprintf(b, `<w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="%d" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="%d" w:type="dxa"/></w:tcMar>`, padLeft, padRight)
		}
		b.WriteString(`<w:vAlign w:val="top"/></w:tcPr>`)

		if len(col.Content) == 0 {
			b.WriteString(`<w:p/>`)
		} else {
			cellAvail := shrinkAvailWidth(tcW, padLeft+padRight)
			var cellBuf strings.Builder
			w.writeCellBlocks(&cellBuf, col.Content, cellAvail)
			b.WriteString(ensureCellEndsWithParagraph(cellBuf.String()))
		}
		b.WriteString(`</w:tc>`)
	}
	b.WriteString(`</w:tr></w:tbl>`)
	writeTrailingTableSpacer(b, ctx)
}

func (w *docWriter) writeCellBorders(b *strings.Builder, attrs map[string]any) {
	if attrs == nil {
		return
	}
	_, hasStyle := attrs["borderStyle"]
	_, hasWidth := attrs["borderWidth"]
	_, hasColor := attrs["borderColor"]
	_, hasOpacity := attrs["borderOpacity"]
	if !hasStyle && !hasWidth && !hasColor && !hasOpacity {
		return
	}
	bStyle := borderStyleToOOXML(strAttr(attrs, "borderStyle", "solid"))
	bSz := pxToBorderEighthPoints(intAttr(attrs, "borderWidth", 1))
	bColor := blendHexOnWhite(strAttr(attrs, "borderColor", "#CBD5E1"), intAttr(attrs, "borderOpacity", 100))
	fmt.Fprintf(b, `<w:tcBorders><w:top w:val="%s" w:sz="%d" w:space="0" w:color="%s"/><w:left w:val="%s" w:sz="%d" w:space="0" w:color="%s"/><w:bottom w:val="%s" w:sz="%d" w:space="0" w:color="%s"/><w:right w:val="%s" w:sz="%d" w:space="0" w:color="%s"/></w:tcBorders>`,
		bStyle, bSz, bColor,
		bStyle, bSz, bColor,
		bStyle, bSz, bColor,
		bStyle, bSz, bColor)
}

func rowHasHeaderCell(row transfer.ResolvedBlock) bool {
	for _, cell := range row.Content {
		if cell.Type == "tableHeader" {
			return true
		}
	}
	return false
}

func (w *docWriter) locale() string {
	if w.doc != nil && strings.TrimSpace(w.doc.Locale) != "" {
		return w.doc.Locale
	}
	if w.bundle != nil && strings.TrimSpace(w.bundle.Locale) != "" {
		return w.bundle.Locale
	}
	return "zh-CN"
}

func (w *docWriter) t(zh, en string) string {
	if transfer.IsChineseLocale(w.locale()) {
		return zh
	}
	return en
}

func (w *docWriter) writeCallout(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	kind, _ := blk.Attrs["kind"].(string)
	pal, ok := calloutPalette[kind]
	if !ok {
		kind = "info"
		pal = calloutPalette["info"]
	}
	label := transfer.CalloutLabel(kind, w.locale())
	cellWidth := clampAvailWidth(availWidthTwips)

	b.WriteString(`<w:tbl><w:tblPr>`)
	fmt.Fprintf(b, `<w:tblW w:w="%d" w:type="dxa"/>`, cellWidth)
	if indentTwips > 0 {
		fmt.Fprintf(b, `<w:tblInd w:w="%d" w:type="dxa"/>`, indentTwips)
	}
	fmt.Fprintf(b, `<w:tblBorders><w:top w:val="none"/><w:bottom w:val="none"/><w:right w:val="none"/><w:left w:val="single" w:sz="24" w:space="0" w:color="%s"/></w:tblBorders>`, pal.accent)
	b.WriteString(`<w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:left w:w="180" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="140" w:type="dxa"/></w:tblCellMar>`)
	fmt.Fprintf(b, `</w:tblPr><w:tblGrid><w:gridCol w:w="%d"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="%s"/></w:tcPr>`, cellWidth, cellWidth, pal.fill)
	var cellBuf strings.Builder
	fmt.Fprintf(&cellBuf, `<w:p><w:pPr><w:spacing w:after="60"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="%s"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r></w:p>`, pal.accent, xmlEscapeText(label))
	if len(blk.Content) > 0 {
		w.writeBlockList(&cellBuf, blk.Content, 0, shrinkAvailWidth(cellWidth, 320), true, false, true)
	}
	b.WriteString(ensureCellEndsWithParagraph(cellBuf.String()))
	b.WriteString(`</w:tc></w:tr></w:tbl>`)
	writeTrailingTableSpacer(b, ctx)
}

func (w *docWriter) writeSteps(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	childAvail := shrinkAvailWidth(availWidthTwips, 360)
	for idx, step := range blk.Content {
		b.WriteString(`<w:p><w:pPr>`)
		if ctx.inTableCell {
			before := 80
			if ctx.isFirst && idx == 0 {
				before = 0
			}
			writeCellParaSpacing(b, before, 40)
		} else {
			b.WriteString(`<w:spacing w:before="80" w:after="40"/>`)
		}
		fmt.Fprintf(b, `<w:ind w:left="%d"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="1D4ED8"/></w:rPr><w:t xml:space="preserve">`+w.t("步骤 %d", "Step %d")+`</w:t></w:r></w:p>`,
			indentTwips, idx+1)
		w.writeBlockList(b, step.Content, indentTwips+360, childAvail, ctx.inTableCell, false, ctx.isLast && idx == len(blk.Content)-1)
	}
}

func (w *docWriter) writeTabs(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	childAvail := shrinkAvailWidth(availWidthTwips, 240)
	for idx, tab := range blk.Content {
		label, _ := tab.Attrs["label"].(string)
		if strings.TrimSpace(label) == "" {
			label = "Tab"
		}
		b.WriteString(`<w:p><w:pPr>`)
		if ctx.inTableCell {
			before := 100
			if ctx.isFirst && idx == 0 {
				before = 0
			}
			writeCellParaSpacing(b, before, 60)
		} else {
			b.WriteString(`<w:spacing w:before="100" w:after="60"/>`)
		}
		fmt.Fprintf(b, `<w:ind w:left="%d"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="2" w:color="CBD5E1"/></w:pBdr></w:pPr><w:r><w:rPr><w:b/><w:color w:val="0F172A"/></w:rPr><w:t xml:space="preserve">[Tab] %s</w:t></w:r></w:p>`,
			indentTwips, xmlEscapeText(label))
		w.writeBlockList(b, tab.Content, indentTwips+240, childAvail, ctx.inTableCell, false, ctx.isLast && idx == len(blk.Content)-1)
	}
}

func (w *docWriter) writeDetails(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	summary, _ := blk.Attrs["summary"].(string)
	if strings.TrimSpace(summary) == "" {
		summary = w.t("详情", "Details")
	}
	b.WriteString(`<w:p><w:pPr>`)
	if ctx.inTableCell {
		before := 80
		if ctx.isFirst {
			before = 0
		}
		after := 40
		if ctx.isLast && len(blk.Content) == 0 {
			after = 0
		}
		writeCellParaSpacing(b, before, after)
	} else {
		b.WriteString(`<w:spacing w:before="80" w:after="40"/>`)
	}
	fmt.Fprintf(b, `<w:ind w:left="%d"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">▸ %s</w:t></w:r></w:p>`,
		indentTwips, xmlEscapeText(summary))
	w.writeBlockList(b, blk.Content, indentTwips+360, shrinkAvailWidth(availWidthTwips, 360), ctx.inTableCell, false, ctx.isLast)
}

func (w *docWriter) writeImage(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	alt := transfer.EffectiveImageAltText(blk)
	caption := strings.TrimSpace(alt)
	align, _ := blk.Attrs["align"].(string)

	if blk.Unavailable || blk.Asset == nil || (len(blk.Asset.Data) == 0 && blk.Asset.OpenStream == nil) {
		label := caption
		if label == "" {
			label = w.t("图片不可用", "Image unavailable")
		}
		w.writeNeutralBox(b, "["+w.t("图片不可用", "Image unavailable")+": "+label+"]", indentTwips, ctx)
		return
	}

	rID, cx, cy, ok := w.ensureEmbeddedImage(blk.Asset, intAttr(blk.Attrs, "width", 0), intAttr(blk.Attrs, "height", 0), twipsToMaxEMU(availWidthTwips))
	if !ok {
		w.bundle.AddWarning(transfer.ExportWarningImageUnavailable, fmt.Sprintf("unsupported or corrupt image %q", blk.Asset.AssetID), w.doc.DocumentID)
		if caption != "" {
			w.writeNeutralBox(b, "["+w.t("图片不可用", "Image unavailable")+": "+caption+"]", indentTwips, ctx)
		} else {
			w.writeNeutralBox(b, "["+w.t("图片不可用", "Image unavailable")+"]", indentTwips, ctx)
		}
		return
	}

	b.WriteString(`<w:p>`)
	if ctx.inTableCell || align != "" || indentTwips > 0 || caption != "" {
		b.WriteString(`<w:pPr>`)
		if ctx.inTableCell {
			after := 100
			if caption != "" {
				after = 80
			} else if ctx.isLast {
				after = 0
			}
			writeCellParaSpacing(b, 0, after)
		} else if caption != "" {
			b.WriteString(`<w:spacing w:after="80"/>`)
		}
		if caption != "" {
			b.WriteString(`<w:keepNext/>`)
		}
		w.writeAlignAndIndent(b, align, indentTwips)
		b.WriteString(`</w:pPr>`)
	}
	docPrID := w.nextImgSeq
	w.nextImgSeq++
	fmt.Fprintf(b, `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="%d" cy="%d"/><wp:docPr id="%d" name="Image %d" descr="%s"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="%d" name="Image %d"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
		cx, cy, docPrID, docPrID, xmlEscapeAttr(alt), docPrID, docPrID, xmlEscapeAttr(rID), cx, cy)
	b.WriteString(`</w:p>`)

	if caption != "" {
		writeCenteredCaptionParagraph(b, caption, align, indentTwips, availWidthTwips, cx, ctx)
	}
}

func writeCenteredCaptionParagraph(b *strings.Builder, caption, align string, indentTwips, availWidthTwips int, imgWidthEMU int64, ctx writeCtx) {
	b.WriteString(`<w:p><w:pPr><w:pStyle w:val="Caption"/>`)
	if ctx.inTableCell {
		after := 120
		if ctx.isLast {
			after = 0
		}
		writeCellParaSpacing(b, 0, after)
	}
	b.WriteString(`<w:jc w:val="center"/>`)

	avail := clampAvailWidth(availWidthTwips)
	imgTwips := int(imgWidthEMU / 635)
	if imgTwips <= 0 {
		imgTwips = avail
	}
	boxTwips := min(avail, max(imgTwips, 1600))
	leftInd := indentTwips
	rightInd := 0
	switch align {
	case "center":
		leftInd = indentTwips
		rightInd = 0
	case "right":
		if boxTwips < avail-indentTwips {
			leftInd = avail - boxTwips
		}
	default:
		if boxTwips < avail-indentTwips {
			rightInd = avail - indentTwips - boxTwips
		}
	}
	if leftInd > 0 && rightInd > 0 {
		fmt.Fprintf(b, `<w:ind w:left="%d" w:right="%d"/>`, leftInd, rightInd)
	} else if leftInd > 0 {
		fmt.Fprintf(b, `<w:ind w:left="%d"/>`, leftInd)
	} else if rightInd > 0 {
		fmt.Fprintf(b, `<w:ind w:right="%d"/>`, rightInd)
	}
	b.WriteString(`</w:pPr>`)
	writeCaptionTextRuns(b, caption)
	b.WriteString(`</w:p>`)
}

func writeCaptionTextRuns(b *strings.Builder, caption string) {
	lines := strings.Split(caption, "\n")
	for i, line := range lines {
		if i > 0 {
			b.WriteString(`<w:r><w:br/></w:r>`)
		}
		if line != "" {
			fmt.Fprintf(b, `<w:r><w:t xml:space="preserve">%s</w:t></w:r>`, xmlEscapeText(line))
		}
	}
}

func (w *docWriter) ensureEmbeddedImage(asset *transfer.ExportAsset, reqW, reqH int, maxWidthEMU int64) (rID string, cx, cy int64, ok bool) {
	if existing, found := w.assetMedia["asset:"+asset.AssetID]; found {
		cx, cy = scaleEMU(existing.widthPx, existing.heightPx, reqW, reqH, maxWidthEMU)
		return existing.rID, cx, cy, true
	}
	data := asset.Data
	if len(data) == 0 && asset.OpenStream != nil {
		loaded, err := asset.LoadBytes(context.Background())
		if err != nil || len(loaded) == 0 {
			return "", 0, 0, false
		}
		data = loaded
	}
	ext := strings.TrimPrefix(strings.ToLower(path.Ext(asset.ZipPath)), ".")
	return w.ensureEmbeddedBytes("asset:"+asset.AssetID, data, ext, asset.MediaType, reqW, reqH, maxWidthEMU)
}

func (w *docWriter) ensureEmbeddedBytes(cacheKey string, data []byte, ext, mediaType string, reqW, reqH int, maxWidthEMU int64) (rID string, cx, cy int64, ok bool) {
	if existing, found := w.assetMedia[cacheKey]; found {
		cx, cy = scaleEMU(existing.widthPx, existing.heightPx, reqW, reqH, maxWidthEMU)
		return existing.rID, cx, cy, true
	}

	var pxW, pxH int

	if ext == "svg" || strings.EqualFold(mediaType, "image/svg+xml") {
		pngBytes, svgW, svgH, err := rasterizeSVG(data)
		if err != nil {
			return "", 0, 0, false
		}
		data = pngBytes
		ext = "png"
		pxW, pxH = svgW, svgH
	} else {
		cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return "", 0, 0, false
		}
		pxW, pxH = cfg.Width, cfg.Height
		if ext == "" || defaultMediaContentTypes[ext] == "" {
			ext = format
		}
	}
	if _, supported := defaultMediaContentTypes[ext]; !supported {
		return "", 0, 0, false
	}

	w.mediaExts[ext] = true
	fileIdx := len(w.mediaFiles) + 1
	mediaRelTarget := fmt.Sprintf("media/image%d.%s", fileIdx, ext)
	zipPath := "word/" + mediaRelTarget

	rID = w.allocRelID()
	w.rels = append(w.rels, docRelationship{
		ID:     rID,
		Type:   relTypeImage,
		Target: mediaRelTarget,
	})
	w.assetMedia[cacheKey] = assetMediaRef{rID: rID, widthPx: pxW, heightPx: pxH}
	w.mediaFiles = append(w.mediaFiles, mediaEntry{
		zipPath:  zipPath,
		data:     data,
		widthPx:  pxW,
		heightPx: pxH,
	})
	cx, cy = scaleEMU(pxW, pxH, reqW, reqH, maxWidthEMU)
	return rID, cx, cy, true
}

func rasterizeSVG(svgData []byte) ([]byte, int, int, error) {
	icon, err := oksvg.ReadIconStream(bytes.NewReader(svgData))
	if err != nil {
		return nil, 0, 0, err
	}
	w := int(icon.ViewBox.W)
	h := int(icon.ViewBox.H)
	if w <= 0 {
		w = 400
	}
	if h <= 0 {
		h = 300
	}
	if w > 1200 {
		h = h * 1200 / w
		w = 1200
	}
	icon.SetTarget(0, 0, float64(w), float64(h))
	rgba := image.NewRGBA(image.Rect(0, 0, w, h))
	scanner := rasterx.NewScannerGV(w, h, rgba, rgba.Bounds())
	raster := rasterx.NewDasher(w, h, scanner)
	icon.Draw(raster, 1.0)
	var out bytes.Buffer
	if err := encodePNG(&out, rgba); err != nil {
		return nil, 0, 0, err
	}
	return out.Bytes(), w, h, nil
}

func scaleEMU(natW, natH, reqW, reqH int, maxWidthEMU int64) (int64, int64) {
	if maxWidthEMU <= 0 || maxWidthEMU > maxContentWidthEMU {
		maxWidthEMU = maxContentWidthEMU
	}
	if natW <= 0 {
		natW = 400
	}
	if natH <= 0 {
		natH = 300
	}
	targetW := natW
	targetH := natH
	if reqW > 0 && reqH > 0 {
		targetW = reqW
		targetH = reqH
	} else if reqW > 0 {
		targetW = reqW
		targetH = max(1, natH*reqW/natW)
	} else if reqH > 0 {
		targetH = reqH
		targetW = max(1, natW*reqH/natH)
	}
	cx := int64(targetW) * emusPerPixel
	cy := int64(targetH) * emusPerPixel
	if cx > maxWidthEMU {
		cy = cy * maxWidthEMU / cx
		cx = maxWidthEMU
	}
	if cy < emusPerPixel {
		cy = emusPerPixel
	}
	return cx, cy
}

func (w *docWriter) writeAttachment(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, ctx writeCtx) {
	if blk.Unavailable || blk.Asset == nil {
		w.writeNeutralBox(b, w.t("附件不可用", "Attachment unavailable"), indentTwips, ctx)
		return
	}
	msg := fmt.Sprintf(w.t("附件: %s (%s, %d bytes)", "Attachment: %s (%s, %d bytes)"), blk.Asset.Filename, blk.Asset.MediaType, blk.Asset.ByteSize)
	w.writeNeutralBox(b, msg, indentTwips, ctx)
}

func (w *docWriter) writeDocumentRefBox(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	cellWidth := clampAvailWidth(availWidthTwips)
	b.WriteString(`<w:tbl><w:tblPr>`)
	fmt.Fprintf(b, `<w:tblW w:w="%d" w:type="dxa"/>`, cellWidth)
	if indentTwips > 0 {
		fmt.Fprintf(b, `<w:tblInd w:w="%d" w:type="dxa"/>`, indentTwips)
	}
	b.WriteString(`<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="18" w:space="0" w:color="64748B"/></w:tblBorders>`)
	b.WriteString(`<w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="140" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="140" w:type="dxa"/></w:tblCellMar>`)
	fmt.Fprintf(b, `</w:tblPr><w:tblGrid><w:gridCol w:w="%d"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/></w:tcPr>`, cellWidth, cellWidth)
	var cellBuf strings.Builder
	if blk.DocumentRefTitle != "" {
		fmt.Fprintf(&cellBuf, `<w:p><w:pPr><w:spacing w:after="40"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="475569"/></w:rPr><w:t xml:space="preserve">`+w.t("引用: %s", "Reference: %s")+`</w:t></w:r></w:p>`, xmlEscapeText(blk.DocumentRefTitle))
	}
	w.writeBlockList(&cellBuf, blk.DocumentRefBlocks, 0, shrinkAvailWidth(cellWidth, 280), true, blk.DocumentRefTitle == "", true)
	b.WriteString(ensureCellEndsWithParagraph(cellBuf.String()))
	b.WriteString(`</w:tc></w:tr></w:tbl>`)
	writeTrailingTableSpacer(b, ctx)
}

func (w *docWriter) writeAPIRefBox(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, ctx writeCtx) {
	apiID, _ := blk.Attrs["apiDefinitionId"].(string)
	opID, _ := blk.Attrs["operationId"].(string)
	prefix := w.t("API 引用: ", "API Reference: ")
	label := prefix + apiID
	if blk.APIInfo != nil {
		title := blk.APIInfo.Title
		if title == "" {
			title = apiID
		}
		if blk.APIInfo.Method != "" && blk.APIInfo.Path != "" {
			label = fmt.Sprintf("%s%s (%s %s)", prefix, title, blk.APIInfo.Method, blk.APIInfo.Path)
		} else {
			label = prefix + title
		}
	} else if opID != "" {
		label = fmt.Sprintf("%s%s#%s", prefix, apiID, opID)
	}
	w.writeNeutralBox(b, label, indentTwips, ctx)
}

func (w *docWriter) writeEmbedBox(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, ctx writeCtx) {
	provider, _ := blk.Attrs["provider"].(string)
	resID, _ := blk.Attrs["resourceId"].(string)
	var label, href string
	switch provider {
	case "youtube":
		label = w.t("YouTube 视频", "YouTube Video")
		href = "https://www.youtube.com/watch?v=" + resID
	case "vimeo":
		label = w.t("Vimeo 视频", "Vimeo Video")
		href = "https://vimeo.com/" + resID
	default:
		w.writeNeutralBox(b, w.t("嵌入内容不可用", "Embed unavailable"), indentTwips, ctx)
		return
	}
	rID := w.registerExternalLink(href)
	b.WriteString(`<w:p><w:pPr>`)
	if ctx.inTableCell {
		after := 80
		if ctx.isLast {
			after = 0
		}
		writeCellParaSpacing(b, 0, after)
	}
	fmt.Fprintf(b, `<w:ind w:left="%d"/></w:pPr><w:hyperlink r:id="%s"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t xml:space="preserve">%s (%s)</w:t></w:r></w:hyperlink></w:p>`,
		indentTwips, xmlEscapeAttr(rID), xmlEscapeText(label), xmlEscapeText(href))
}

func (w *docWriter) writeMathBlock(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	latex, _ := blk.Attrs["latex"].(string)
	align, _ := blk.Attrs["align"].(string)
	if align == "" {
		align = "center"
	}
	omml, err := LatexToOMMLAligned(latex, true, align)
	if err == nil {
		b.WriteString(`<w:p>`)
		b.WriteString(`<w:pPr>`)
		if ctx.inTableCell {
			after := 80
			if ctx.isLast {
				after = 0
			}
			writeCellParaSpacing(b, 0, after)
		}
		w.writeAlignAndIndent(b, align, indentTwips)
		b.WriteString(`</w:pPr>`)
		b.WriteString(omml)
		b.WriteString(`</w:p>`)
		return
	}
	if w.bundle != nil {
		w.bundle.AddWarning(transfer.ExportWarningMathDegraded, "complex mathBlock degraded to monospace box in .docx", w.doc.DocumentID)
	}
	w.writeCodeBlock(b, transfer.ResolvedBlock{
		Type:    "codeBlock",
		Attrs:   map[string]any{"language": "latex"},
		Inlines: []transfer.ResolvedInline{{Type: "text", Text: latex}},
	}, indentTwips, availWidthTwips, ctx)
}

func (w *docWriter) writeMermaidBlock(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	if blk.MermaidRender != nil && len(blk.MermaidRender.Data) > 0 {
		reqW := 0
		if blk.MermaidRender.WidthPx > 0 {
			reqW = max(1, blk.MermaidRender.WidthPx/2)
		}
		rID, cx, cy, ok := w.ensureEmbeddedBytes(
			"mermaid:"+blk.MermaidRender.CodeSha256,
			blk.MermaidRender.Data,
			"png",
			blk.MermaidRender.MediaType,
			reqW,
			0,
			twipsToMaxEMU(availWidthTwips),
		)
		if ok {
			align, _ := blk.Attrs["align"].(string)
			if align == "" {
				align = "center"
			}
			b.WriteString(`<w:p>`)
			if ctx.inTableCell || align != "" || indentTwips > 0 {
				b.WriteString(`<w:pPr>`)
				if ctx.inTableCell {
					after := 80
					if ctx.isLast {
						after = 0
					}
					writeCellParaSpacing(b, 0, after)
				}
				w.writeAlignAndIndent(b, align, indentTwips)
				b.WriteString(`</w:pPr>`)
			}
			docPrID := w.nextImgSeq
			w.nextImgSeq++
			fmt.Fprintf(b, `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="%d" cy="%d"/><wp:docPr id="%d" name="Mermaid %d" descr="Mermaid Diagram"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="%d" name="Mermaid %d"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
				cx, cy, docPrID, docPrID, docPrID, docPrID, xmlEscapeAttr(rID), cx, cy)
			return
		}
	}
	code, _ := blk.Attrs["code"].(string)
	if w.bundle != nil {
		w.bundle.AddWarning(transfer.ExportWarningMermaidDegraded, "mermaidBlock exported as source card in .docx", w.doc.DocumentID)
	}
	w.writeCodeBlock(b, transfer.ResolvedBlock{
		Type:    "codeBlock",
		Attrs:   map[string]any{"language": "mermaid"},
		Inlines: []transfer.ResolvedInline{{Type: "text", Text: code}},
	}, indentTwips, availWidthTwips, ctx)
}

func (w *docWriter) writeDrawingBlock(b *strings.Builder, blk transfer.ResolvedBlock, indentTwips int, availWidthTwips int, ctx writeCtx) {
	title := transfer.EffectiveDrawingTitle(blk)
	align, _ := blk.Attrs["align"].(string)
	if align == "" {
		align = "center"
	}

	degrade := func() {
		if w.bundle != nil && w.doc != nil {
			w.bundle.AddWarning(transfer.ExportWarningImageUnavailable, "drawing block has no PNG preview for .docx export", w.doc.DocumentID)
		}
		if title != "" {
			w.writeNeutralBox(b, w.t("[画板] ", "[Drawing] ")+title, indentTwips, ctx)
			return
		}
		w.writeNeutralBox(b, w.t("[画板不可用]", "[Drawing unavailable]"), indentTwips, ctx)
	}

	if blk.Unavailable || blk.Drawing == nil || len(blk.Drawing.PngData) == 0 {
		degrade()
		return
	}

	key := "drawing:" + transfer.DrawingKey(blk.Drawing.DrawingID, blk.Drawing.Version)
	rID, cx, cy, ok := w.ensureEmbeddedBytes(
		key,
		blk.Drawing.PngData,
		"png",
		"image/png",
		intAttr(blk.Attrs, "width", 0),
		0,
		twipsToMaxEMU(availWidthTwips),
	)
	if !ok {
		degrade()
		return
	}

	b.WriteString(`<w:p>`)
	if ctx.inTableCell || align != "" || indentTwips > 0 || title != "" {
		b.WriteString(`<w:pPr>`)
		if ctx.inTableCell {
			after := 100
			if title != "" {
				after = 80
			} else if ctx.isLast {
				after = 0
			}
			writeCellParaSpacing(b, 0, after)
		} else if title != "" {
			b.WriteString(`<w:spacing w:after="80"/>`)
		}
		if title != "" {
			b.WriteString(`<w:keepNext/>`)
		}
		w.writeAlignAndIndent(b, align, indentTwips)
		b.WriteString(`</w:pPr>`)
	}
	docPrID := w.nextImgSeq
	w.nextImgSeq++
	descr := title
	if descr == "" {
		descr = "Drawing"
	}
	fmt.Fprintf(b, `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="%d" cy="%d"/><wp:docPr id="%d" name="Drawing %d" descr="%s"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="%d" name="Drawing %d"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
		cx, cy, docPrID, docPrID, xmlEscapeAttr(descr), docPrID, docPrID, xmlEscapeAttr(rID), cx, cy)
	b.WriteString(`</w:p>`)

	if title != "" {
		writeCenteredCaptionParagraph(b, title, align, indentTwips, availWidthTwips, cx, ctx)
	}
}

func (w *docWriter) writeNeutralBox(b *strings.Builder, text string, indentTwips int, ctx writeCtx) {
	b.WriteString(`<w:p><w:pPr>`)
	if ctx.inTableCell {
		after := 80
		if ctx.isLast {
			after = 0
		}
		writeCellParaSpacing(b, 0, after)
	}
	fmt.Fprintf(b, `<w:ind w:left="%d"/><w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="6" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="6" w:color="CBD5E1"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/></w:pPr><w:r><w:rPr><w:color w:val="475569"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r></w:p>`,
		indentTwips, xmlEscapeText(text))
}

func (w *docWriter) writeInlines(b *strings.Builder, inlines []transfer.ResolvedInline) {
	for _, inl := range inlines {
		switch inl.Type {
		case "hardBreak":
			b.WriteString(`<w:r><w:br/></w:r>`)
		case "mention":
			name := inl.DisplayName
			if name == "" {
				name = inl.UserID
			}
			fmt.Fprintf(b, `<w:r><w:rPr><w:b/><w:color w:val="2563EB"/></w:rPr><w:t xml:space="preserve">@%s</w:t></w:r>`, xmlEscapeText(name))
		case "inlineMath":
			omml, err := LatexToOMML(inl.Latex, false)
			if err == nil {
				b.WriteString(omml)
			} else {
				if w.bundle != nil {
					w.bundle.AddWarning(transfer.ExportWarningMathDegraded, "complex inlineMath degraded to monospace text in .docx", w.doc.DocumentID)
				}
				fmt.Fprintf(b, `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/></w:rPr><w:t xml:space="preserve">%s</w:t></w:r>`,
					xmlEscapeText(inl.Latex))
			}
		case "text":
			w.writeTextRun(b, inl.Text, inl.Marks)
		}
	}
}

func (w *docWriter) writeTextRun(b *strings.Builder, text string, marks []transfer.ResolvedMark) {
	if text == "" {
		return
	}
	var extHref string
	var anchor string
	var isLink bool

	for _, m := range marks {
		switch m.Type {
		case "link":
			href, _ := m.Attrs["href"].(string)
			if strings.HasPrefix(href, "#") {
				isLink = true
				anchor = w.resolveBlockBookmark(w.doc.DocumentID, strings.TrimPrefix(href, "#"))
			} else if isSafeExternalHref(href) {
				isLink = true
				extHref = href
			}
		case "documentLink":
			target, ok := w.doc.LookupLinkTarget(m.Attrs)
			if !ok || !target.InScope || target.TargetNode == nil {
				continue
			}
			if w.multiDoc {
				isLink = true
				if target.BlockID != "" {
					anchor = w.resolveBlockBookmark(target.TargetNode.DocumentID, target.BlockID)
				} else {
					anchor = w.resolveDocBookmark(target.TargetNode.DocumentID)
				}
			} else if target.TargetNode.DocumentID == w.doc.DocumentID {
				isLink = true
				if target.BlockID != "" {
					anchor = bookmarkName(target.BlockID)
				} else {
					anchor = bookmarkName("doc-title")
				}
			}
		}
	}

	writeRun := func(hyperStyle bool) {
		b.WriteString(`<w:r>`)
		rpr := buildRunPropsXML(marks, hyperStyle)
		if rpr != "" {
			b.WriteString(rpr)
		}
		fmt.Fprintf(b, `<w:t xml:space="preserve">%s</w:t></w:r>`, xmlEscapeText(text))
	}

	if isLink && extHref != "" {
		rID := w.registerExternalLink(extHref)
		fmt.Fprintf(b, `<w:hyperlink r:id="%s">`, xmlEscapeAttr(rID))
		writeRun(true)
		b.WriteString(`</w:hyperlink>`)
		return
	}
	if isLink && anchor != "" {
		fmt.Fprintf(b, `<w:hyperlink w:anchor="%s">`, xmlEscapeAttr(anchor))
		writeRun(true)
		b.WriteString(`</w:hyperlink>`)
		return
	}
	writeRun(false)
}

func buildRunPropsXML(marks []transfer.ResolvedMark, hyperlinkStyle bool) string {
	if len(marks) == 0 && !hyperlinkStyle {
		return ""
	}
	var b strings.Builder
	b.WriteString(`<w:rPr>`)
	if hyperlinkStyle {
		b.WriteString(`<w:rStyle w:val="Hyperlink"/>`)
	}
	for _, m := range marks {
		switch m.Type {
		case "bold", "strong":
			b.WriteString(`<w:b/>`)
		case "italic", "em":
			b.WriteString(`<w:i/>`)
		case "underline":
			b.WriteString(`<w:u w:val="single"/>`)
		case "strike":
			b.WriteString(`<w:strike/>`)
		case "code":
			b.WriteString(`<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>`)
		case "highlight":
			color := strAttr(m.Attrs, "color", "#FEF08A")
			opacity := intAttr(m.Attrs, "opacity", 100)
			fill := blendHexOnWhite(color, opacity)
			fmt.Fprintf(&b, `<w:shd w:val="clear" w:color="auto" w:fill="%s"/>`, fill)
		case "textStyle":
			if color, ok := m.Attrs["color"].(string); ok && color != "" {
				hex := strings.ToUpper(strings.TrimPrefix(color, "#"))
				if len(hex) == 6 {
					fmt.Fprintf(&b, `<w:color w:val="%s"/>`, xmlEscapeAttr(hex))
				}
			}
			if fs := intAttr(m.Attrs, "fontSize", 0); fs >= 10 && fs <= 72 {
				hp := pxToHalfPoints(fs)
				fmt.Fprintf(&b, `<w:sz w:val="%d"/><w:szCs w:val="%d"/>`, hp, hp)
			}
		}
	}
	b.WriteString(`</w:rPr>`)
	if b.String() == `<w:rPr></w:rPr>` {
		return ""
	}
	return b.String()
}

func (w *docWriter) registerExternalLink(href string) string {
	rID := w.allocRelID()
	w.rels = append(w.rels, docRelationship{
		ID:         rID,
		Type:       relTypeHyperlink,
		Target:     href,
		TargetMode: "External",
	})
	return rID
}

func (w *docWriter) resolveDocBookmark(docID string) string {
	if w.multiDoc && w.docBookmarks != nil {
		if bm, ok := w.docBookmarks[docID]; ok && bm != "" {
			return bm
		}
	}
	return bookmarkName("doc-title")
}

func (w *docWriter) resolveBlockBookmark(docID, blockID string) string {
	if blockID == "" {
		return ""
	}
	if w.multiDoc && w.blockBookmarks != nil {
		if byBlock, ok := w.blockBookmarks[docID]; ok {
			if bm, ok := byBlock[blockID]; ok && bm != "" {
				return bm
			}
		}
	}
	return bookmarkName(blockID)
}

func bookmarkName(id string) string {
	if id == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("blk_")
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
		if b.Len() >= 40 {
			break
		}
	}
	return b.String()
}

func alignToOOXML(align string) string {
	switch align {
	case "left":
		return "left"
	case "center":
		return "center"
	case "right":
		return "right"
	case "justify":
		return "both"
	default:
		return ""
	}
}

func isSafeExternalHref(href string) bool {
	lower := strings.ToLower(strings.TrimSpace(href))
	return strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "http://") ||
		strings.HasPrefix(lower, "mailto:")
}

func startsWithH1(blocks []transfer.ResolvedBlock) bool {
	if len(blocks) == 0 || blocks[0].Type != "heading" {
		return false
	}
	return intAttr(blocks[0].Attrs, "level", 2) == 1
}

func writeZipEntry(zw *zip.Writer, name string, data []byte) error {
	hdr := &zip.FileHeader{
		Name:     name,
		Method:   zip.Deflate,
		Modified: deterministicModTime,
	}
	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func intAttr(attrs map[string]any, key string, def int) int {
	if attrs == nil {
		return def
	}
	if v := intFromAny(attrs[key]); v != 0 {
		return v
	}
	return def
}

func intFromAny(val any) int {
	switch x := val.(type) {
	case int:
		return x
	case int64:
		return int(x)
	case float64:
		return int(x)
	default:
		return 0
	}
}

func strAttr(attrs map[string]any, key, def string) string {
	if attrs == nil {
		return def
	}
	if s, ok := attrs[key].(string); ok && s != "" {
		return s
	}
	return def
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
