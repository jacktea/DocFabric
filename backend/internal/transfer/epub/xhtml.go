package epub

import (
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"unicode"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

type tocHeading struct {
	Level int
	Title string
	ID    string
}

type chapterOutput struct {
	XHTML      []byte
	UsedMathML bool
	Headings   []tocHeading
}

type chapterContext struct {
	bundle         *transfer.ExportBundle
	doc            *transfer.ExportNode
	chapterFiles   map[string]string // documentID -> "doc-001.xhtml"
	assetPaths     map[string]string // assetID -> "assets/..." (relative to OEBPS)
	drawingPaths   map[string]string // drawingKey -> "assets/drawings/..." (relative to OEBPS)
	mermaidPaths   map[string]string // sha256 -> "assets/mermaid-..." (relative to OEBPS)
	directBlocks   map[string]map[string]bool
	usedIDs        map[string]bool
	usedMathML     bool
	headings       []tocHeading
	headingTracker *transfer.HeadingTracker
	locale         string
}

func renderChapterXHTML(
	bundle *transfer.ExportBundle,
	doc *transfer.ExportNode,
	headingDepth int,
	chapterFiles map[string]string,
	assetPaths map[string]string,
	drawingPaths map[string]string,
	mermaidPaths map[string]string,
	directBlocks map[string]map[string]bool,
	locale string,
) chapterOutput {
	ctx := &chapterContext{
		bundle:         bundle,
		doc:            doc,
		chapterFiles:   chapterFiles,
		assetPaths:     assetPaths,
		drawingPaths:   drawingPaths,
		mermaidPaths:   mermaidPaths,
		directBlocks:   directBlocks,
		usedIDs:        make(map[string]bool),
		headingTracker: transfer.NewHeadingTracker(),
		locale:         locale,
	}

	title := docDisplayTitle(doc)
	var body strings.Builder

	// If the document body begins with an H1 identical to the document title,
	// skip duplicating it visually while preserving its block anchor and
	// advancing headingTracker if numbering is enabled.
	blocks := doc.ResolvedBlocks
	headingOffset := max(0, headingDepth)
	skippedFirstH1 := false
	firstNum := ""
	if len(blocks) > 0 && blocks[0].Type == "heading" && intAttr(blocks[0].Attrs, "level", 2) == 1 {
		firstText := strings.TrimSpace(transfer.PlainTextFromInlines(blocks[0].Inlines))
		if firstText == strings.TrimSpace(title) {
			firstNum = ctx.headingTracker.NextForBlock(blocks[0])
			skippedFirstH1 = true
		}
	}

	docAnchor := ctx.claimID("doc-top")
	if firstNum != "" {
		fmt.Fprintf(&body, "<h1 id=\"%s\"><span class=\"df-heading-number\">%s</span> %s</h1>\n",
			xmlEscapeAttr(docAnchor), xmlEscapeText(firstNum), xmlEscapeText(title))
	} else {
		fmt.Fprintf(&body, "<h1 id=\"%s\">%s</h1>\n", xmlEscapeAttr(docAnchor), xmlEscapeText(title))
	}

	if skippedFirstH1 {
		if blocks[0].ID != "" {
			if blkID := ctx.claimBlockID(blocks[0].ID); blkID != "" {
				fmt.Fprintf(&body, "<div id=\"%s\"></div>\n", xmlEscapeAttr(blkID))
			}
		}
		blocks = blocks[1:]
	}

	ctx.writeBlocks(&body, blocks, epubRenderCtx{headingOffset: headingOffset, allowIDs: true})

	xhtml := wrapXHTMLDocument(title, locale, "../styles/book.css", body.String())
	return chapterOutput{
		XHTML:      []byte(xhtml),
		UsedMathML: ctx.usedMathML,
		Headings:   ctx.headings,
	}
}

func renderSectionXHTML(title string, locale string, children []*transfer.ExportNode, sectionFiles map[string]string, chapterFiles map[string]string) []byte {
	var body strings.Builder
	fmt.Fprintf(&body, "<section class=\"df-section-intro\">\n<h1>%s</h1>\n", xmlEscapeText(title))
	if len(children) > 0 {
		body.WriteString("<ul class=\"df-section-links\">\n")
		for _, child := range children {
			if child == nil {
				continue
			}
			var href, label string
			if child.Kind == transfer.NodeKindFolder {
				href = sectionFiles[child.ID]
				label = folderDisplayTitle(child)
			} else {
				href = chapterFiles[child.DocumentID]
				label = docDisplayTitle(child)
			}
			if href == "" {
				continue
			}
			fmt.Fprintf(&body, "  <li><a href=\"%s\">%s</a></li>\n", xmlEscapeAttr(href), xmlEscapeText(label))
		}
		body.WriteString("</ul>\n")
	}
	body.WriteString("</section>\n")
	return []byte(wrapXHTMLDocument(title, locale, "../styles/book.css", body.String()))
}

func wrapXHTMLDocument(title, lang, cssHref, bodyInner string) string {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	b.WriteString(`<!DOCTYPE html>` + "\n")
	fmt.Fprintf(&b, `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="%s" lang="%s">`, xmlEscapeAttr(lang), xmlEscapeAttr(lang))
	b.WriteString("\n<head>\n")
	b.WriteString(`  <meta charset="utf-8"/>` + "\n")
	fmt.Fprintf(&b, "  <title>%s</title>\n", xmlEscapeText(title))
	if cssHref != "" {
		fmt.Fprintf(&b, "  <link rel=\"stylesheet\" type=\"text/css\" href=\"%s\"/>\n", xmlEscapeAttr(cssHref))
	}
	b.WriteString("</head>\n<body>\n")
	b.WriteString(bodyInner)
	b.WriteString("</body>\n</html>\n")
	return b.String()
}

func (c *chapterContext) t(zh, en string) string {
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(c.locale)), "zh") {
		return zh
	}
	return en
}

func (c *chapterContext) claimID(candidate string) string {
	id := validXMLID(candidate)
	if id == "" {
		id = "id-x"
	}
	if !c.usedIDs[id] {
		c.usedIDs[id] = true
		return id
	}
	for i := 2; ; i++ {
		next := fmt.Sprintf("%s-%d", id, i)
		if !c.usedIDs[next] {
			c.usedIDs[next] = true
			return next
		}
	}
}

func (c *chapterContext) claimBlockID(blockID string) string {
	if blockID == "" {
		return ""
	}
	cand := blockAnchorID(blockID)
	if c.usedIDs[cand] {
		return ""
	}
	c.usedIDs[cand] = true
	return cand
}

func (c *chapterContext) idAttr(blockID string, allowIDs bool) string {
	if !allowIDs || blockID == "" {
		return ""
	}
	if id := c.claimBlockID(blockID); id != "" {
		return fmt.Sprintf(` id="%s"`, xmlEscapeAttr(id))
	}
	return ""
}

type epubRenderCtx struct {
	headingOffset int
	allowIDs      bool
	inTableCell   bool
}

func (c *chapterContext) writeBlocks(b *strings.Builder, blocks []transfer.ResolvedBlock, ctx epubRenderCtx) {
	for _, blk := range blocks {
		c.writeBlock(b, blk, ctx)
	}
}

func (c *chapterContext) writeBlock(b *strings.Builder, blk transfer.ResolvedBlock, ctx epubRenderCtx) {
	switch blk.Type {
	case "heading":
		numLabel := c.headingTracker.NextForBlock(blk)
		kdocLevel := clamp(intAttr(blk.Attrs, "level", 2), 1, 6)
		effective := clamp(ctx.headingOffset+kdocLevel, 1, 6)
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		style := blockAlignIndentStyle(blk.Attrs)
		inner := c.renderInlines(blk.Inlines)
		if numLabel != "" {
			inner = fmt.Sprintf("<span class=\"df-heading-number\">%s</span> %s", xmlEscapeText(numLabel), inner)
		}
		if inner == "" {
			inner = "&#160;"
		}
		if ctx.inTableCell {
			// Table-cell headings render as compact emphasized block headings and
			// must not pollute EPUB's chapter <nav> TOC.
			fmt.Fprintf(b, "<p class=\"df-cell-heading df-cell-h%d\"%s%s><strong>%s</strong></p>\n", kdocLevel, idStr, style, inner)
			return
		}
		fmt.Fprintf(b, "<h%d%s%s>%s</h%d>\n", effective, idStr, style, inner, effective)
		if ctx.allowIDs && blk.ID != "" && effective <= 3 {
			plain := strings.TrimSpace(transfer.PlainTextFromInlines(blk.Inlines))
			if numLabel != "" && plain != "" {
				plain = numLabel + " " + plain
			}
			if plain != "" {
				c.headings = append(c.headings, tocHeading{
					Level: effective,
					Title: plain,
					ID:    blockAnchorID(blk.ID),
				})
			}
		}

	case "paragraph":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		style := blockAlignIndentStyle(blk.Attrs)
		inner := c.renderInlines(blk.Inlines)
		if inner == "" {
			fmt.Fprintf(b, "<p%s%s>&#160;</p>\n", idStr, style)
			return
		}
		fmt.Fprintf(b, "<p%s%s>%s</p>\n", idStr, style, inner)

	case "blockquote":
		fmt.Fprintf(b, "<blockquote class=\"df-quote\"%s>\n", c.idAttr(blk.ID, ctx.allowIDs))
		c.writeBlocks(b, blk.Content, ctx)
		b.WriteString("</blockquote>\n")

	case "codeBlock":
		lang, _ := blk.Attrs["language"].(string)
		lang = sanitizeLang(lang)
		var lines []string
		for _, inl := range blk.Inlines {
			if inl.Text != "" {
				lines = append(lines, inl.Text)
			}
		}
		code := strings.Join(lines, "\n")
		fmt.Fprintf(b, "<div class=\"df-codeblock\"%s>\n", c.idAttr(blk.ID, ctx.allowIDs))
		if lang != "" {
			fmt.Fprintf(b, "  <div class=\"df-codeblock-header\">%s</div>\n", xmlEscapeText(lang))
		}
		fmt.Fprintf(b, "  <pre><code>%s</code></pre>\n", xmlEscapeText(code))
		b.WriteString("</div>\n")

	case "divider":
		fmt.Fprintf(b, "<hr class=\"df-divider\"%s/>\n", c.idAttr(blk.ID, ctx.allowIDs))

	case "bulletList":
		fmt.Fprintf(b, "<ul%s>\n", c.idAttr(blk.ID, ctx.allowIDs))
		for _, item := range blk.Content {
			b.WriteString("  <li>\n")
			c.writeBlocks(b, item.Content, ctx)
			b.WriteString("  </li>\n")
		}
		b.WriteString("</ul>\n")

	case "orderedList":
		start := intAttr(blk.Attrs, "start", 1)
		if start < 1 {
			start = 1
		}
		startAttr := ""
		if start != 1 {
			startAttr = fmt.Sprintf(` start="%d"`, start)
		}
		fmt.Fprintf(b, "<ol%s%s>\n", startAttr, c.idAttr(blk.ID, ctx.allowIDs))
		for _, item := range blk.Content {
			b.WriteString("  <li>\n")
			c.writeBlocks(b, item.Content, ctx)
			b.WriteString("  </li>\n")
		}
		b.WriteString("</ol>\n")

	case "taskList":
		fmt.Fprintf(b, "<ul class=\"df-task-list\"%s>\n", c.idAttr(blk.ID, ctx.allowIDs))
		for _, item := range blk.Content {
			checked, _ := item.Attrs["checked"].(bool)
			sym := "☐"
			if checked {
				sym = "☑"
			}
			b.WriteString("  <li>\n")
			fmt.Fprintf(b, "    <span class=\"df-task-box\">%s</span>\n", sym)
			c.writeBlocks(b, item.Content, ctx)
			b.WriteString("  </li>\n")
		}
		b.WriteString("</ul>\n")

	case "drawingBlock":
		c.writeDrawingBlock(b, blk, ctx.allowIDs)

	case "image":
		c.writeImage(b, blk, ctx.allowIDs)

	case "attachment":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		if blk.Unavailable || blk.Asset == nil {
			fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
				idStr, xmlEscapeText(c.t("附件", "Attachment")), xmlEscapeText(c.t("附件不可用", "Attachment unavailable")))
			return
		}
		fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p><code class=\"df-inline-code\">%s</code> (%s, %s)</p></div>\n",
			idStr,
			xmlEscapeText(c.t("附件", "Attachment")),
			xmlEscapeText(blk.Asset.Filename),
			xmlEscapeText(blk.Asset.MediaType),
			xmlEscapeText(formatByteSize(blk.Asset.ByteSize)),
		)

	case "table":
		c.writeTable(b, blk, ctx)

	case "callout":
		kind, _ := blk.Attrs["kind"].(string)
		switch kind {
		case "info", "tip", "warning", "danger":
		default:
			kind = "info"
		}
		title := transfer.CalloutLabel(kind, c.locale)
		fmt.Fprintf(b, "<div class=\"df-callout df-callout-%s\"%s>\n", kind, c.idAttr(blk.ID, ctx.allowIDs))
		fmt.Fprintf(b, "  <div class=\"df-callout-title\">%s</div>\n", xmlEscapeText(title))
		c.writeBlocks(b, blk.Content, ctx)
		b.WriteString("</div>\n")

	case "steps":
		fmt.Fprintf(b, "<div class=\"df-steps\"%s>\n", c.idAttr(blk.ID, ctx.allowIDs))
		for idx, step := range blk.Content {
			b.WriteString("  <div class=\"df-step\">\n")
			fmt.Fprintf(b, "    <div class=\"df-step-badge\">%s</div>\n", xmlEscapeText(fmt.Sprintf(c.t("步骤 %d", "Step %d"), idx+1)))
			c.writeBlocks(b, step.Content, ctx)
			b.WriteString("  </div>\n")
		}
		b.WriteString("</div>\n")

	case "tabs":
		fmt.Fprintf(b, "<div class=\"df-tabs\"%s>\n", c.idAttr(blk.ID, ctx.allowIDs))
		for _, tab := range blk.Content {
			label, _ := tab.Attrs["label"].(string)
			if strings.TrimSpace(label) == "" {
				label = "Tab"
			}
			b.WriteString("  <div class=\"df-tab\">\n")
			fmt.Fprintf(b, "    <div class=\"df-tab-label\">%s</div>\n", xmlEscapeText(label))
			c.writeBlocks(b, tab.Content, ctx)
			b.WriteString("  </div>\n")
		}
		b.WriteString("</div>\n")

	case "details":
		summary, _ := blk.Attrs["summary"].(string)
		if strings.TrimSpace(summary) == "" {
			summary = c.t("详情", "Details")
		}
		fmt.Fprintf(b, "<div class=\"df-details\"%s>\n", c.idAttr(blk.ID, ctx.allowIDs))
		fmt.Fprintf(b, "  <div class=\"df-details-summary\">%s</div>\n", xmlEscapeText(summary))
		c.writeBlocks(b, blk.Content, ctx)
		b.WriteString("</div>\n")

	case "snippetRef":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		if blk.Unavailable {
			fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
				idStr, xmlEscapeText(c.t("引用片段", "Snippet")), xmlEscapeText(c.t("引用片段不可用", "Snippet unavailable")))
			return
		}
		snipCtx := ctx
		snipCtx.allowIDs = false
		if idStr != "" {
			fmt.Fprintf(b, "<div%s>\n", idStr)
			c.writeBlocks(b, blk.SnippetBlocks, snipCtx)
			b.WriteString("</div>\n")
		} else {
			c.writeBlocks(b, blk.SnippetBlocks, snipCtx)
		}

	case "documentRef":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		if blk.Unavailable || len(blk.DocumentRefBlocks) == 0 {
			fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
				idStr, xmlEscapeText(c.t("文档引用", "Document Reference")), xmlEscapeText(c.t("引用内容不可用", "Referenced content unavailable")))
			return
		}
		title := c.t("文档引用", "Document Reference")
		if blk.DocumentRefTitle != "" {
			title = c.t("引用: ", "Reference: ") + blk.DocumentRefTitle
		}
		refCtx := ctx
		refCtx.allowIDs = false
		fmt.Fprintf(b, "<div class=\"df-card\"%s>\n", idStr)
		fmt.Fprintf(b, "  <div class=\"df-card-title\">%s</div>\n", xmlEscapeText(title))
		c.writeBlocks(b, blk.DocumentRefBlocks, refCtx)
		b.WriteString("</div>\n")

	case "apiRef":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		apiID, _ := blk.Attrs["apiDefinitionId"].(string)
		opID, _ := blk.Attrs["operationId"].(string)
		var descHTML string
		if blk.APIInfo != nil {
			title := blk.APIInfo.Title
			if title == "" {
				title = apiID
			}
			if blk.APIInfo.Method != "" && blk.APIInfo.Path != "" {
				descHTML = fmt.Sprintf(`%s (<code class="df-inline-code">%s</code>)`, xmlEscapeText(title), xmlEscapeText(blk.APIInfo.Method+" "+blk.APIInfo.Path))
			} else if opID != "" {
				descHTML = fmt.Sprintf(`%s (<code class="df-inline-code">%s</code>)`, xmlEscapeText(title), xmlEscapeText(opID))
			} else {
				descHTML = xmlEscapeText(title)
			}
		} else if opID != "" {
			descHTML = fmt.Sprintf(`<code class="df-inline-code">%s</code>`, xmlEscapeText(apiID+"#"+opID))
		} else {
			descHTML = fmt.Sprintf(`<code class="df-inline-code">%s</code>`, xmlEscapeText(apiID))
		}
		fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
			idStr, xmlEscapeText(c.t("API 引用", "API Reference")), descHTML)

	case "embed":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		provider, _ := blk.Attrs["provider"].(string)
		resID, _ := blk.Attrs["resourceId"].(string)
		switch provider {
		case "youtube":
			href := "https://www.youtube.com/watch?v=" + url.PathEscape(resID)
			fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p><a href=\"%s\">%s</a></p></div>\n",
				idStr, xmlEscapeText(c.t("YouTube 视频", "YouTube Video")), xmlEscapeAttr(href), xmlEscapeText(href))
		case "vimeo":
			href := "https://vimeo.com/" + url.PathEscape(resID)
			fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p><a href=\"%s\">%s</a></p></div>\n",
				idStr, xmlEscapeText(c.t("Vimeo 视频", "Vimeo Video")), xmlEscapeAttr(href), xmlEscapeText(href))
		default:
			fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
				idStr, xmlEscapeText(c.t("嵌入内容", "Embed")), xmlEscapeText(c.t("嵌入内容不可用", "Embed unavailable")))
		}

	case "mathBlock":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		latex, _ := blk.Attrs["latex"].(string)
		align, _ := blk.Attrs["align"].(string)
		if mathml, err := LatexToMathML(latex, true); err == nil {
			c.usedMathML = true
			alignClass := ""
			if align == "left" {
				alignClass = " df-math-left"
			} else if align == "right" {
				alignClass = " df-math-right"
			}
			fmt.Fprintf(b, "<div class=\"df-math-block%s\"%s>%s</div>\n", alignClass, idStr, mathml)
			return
		}
		if c.bundle != nil {
			c.bundle.AddWarning(coreapi.ExportWarningMathDegraded, "complex mathBlock degraded to monospace box in EPUB", c.doc.DocumentID)
		}
		fmt.Fprintf(b, "<div class=\"df-codeblock\"%s>\n  <div class=\"df-codeblock-header\">%s</div>\n  <pre><code>%s</code></pre>\n</div>\n",
			idStr, xmlEscapeText(c.t("LaTeX 公式源码", "LaTeX Formula Source")), xmlEscapeText(strings.TrimSpace(latex)))

	case "mermaidBlock":
		idStr := c.idAttr(blk.ID, ctx.allowIDs)
		if blk.MermaidRender != nil {
			if rel, ok := c.mermaidPaths[blk.MermaidRender.CodeSha256]; ok && rel != "" {
				alignClass := figureAlignClass(blk.Attrs)
				fmt.Fprintf(b, "<figure class=\"df-figure%s\"%s>\n  <img src=\"../%s\" alt=\"Mermaid diagram\"/>\n</figure>\n",
					alignClass, idStr, xmlEscapeAttr(rel))
				return
			}
		}
		code, _ := blk.Attrs["code"].(string)
		if c.bundle != nil {
			c.bundle.AddWarning(coreapi.ExportWarningMermaidDegraded, "mermaidBlock exported as monospace diagram source card in EPUB", c.doc.DocumentID)
		}
		fmt.Fprintf(b, "<div class=\"df-codeblock\"%s>\n  <div class=\"df-codeblock-header\">%s</div>\n  <pre><code>%s</code></pre>\n</div>\n",
			idStr, xmlEscapeText(c.t("Mermaid 图表源码", "Mermaid Diagram Source")), xmlEscapeText(strings.TrimRight(code, "\n")))

	case "columns":
		cols := make([]transfer.ResolvedBlock, 0, len(blk.Content))
		for _, col := range blk.Content {
			if col.Type == "column" {
				cols = append(cols, col)
			}
		}
		if len(cols) == 0 {
			return
		}
		gapPx := clamp(intAttr(blk.Attrs, "gap", 24), 0, 64)
		tracks := make([]string, 0, len(cols))
		for _, col := range cols {
			if w := intAttr(col.Attrs, "width", 0); w > 0 {
				tracks = append(tracks, fmt.Sprintf("minmax(0, %dfr)", clamp(w, 10, 90)))
			} else {
				tracks = append(tracks, "minmax(0, 1fr)")
			}
		}
		fmt.Fprintf(b, "<div class=\"df-columns\"%s style=\"grid-template-columns:%s;gap:%dpx\">\n",
			c.idAttr(blk.ID, ctx.allowIDs), xmlEscapeAttr(strings.Join(tracks, " ")), gapPx)
		colCtx := ctx
		colCtx.inTableCell = false
		for _, col := range cols {
			fmt.Fprintf(b, "  <div class=\"df-column\"%s>\n", c.idAttr(col.ID, ctx.allowIDs))
			c.writeBlocks(b, col.Content, colCtx)
			b.WriteString("  </div>\n")
		}
		b.WriteString("</div>\n")

	default:
		if len(blk.Content) > 0 {
			c.writeBlocks(b, blk.Content, ctx)
		}
	}
}

func (c *chapterContext) writeDrawingBlock(b *strings.Builder, blk transfer.ResolvedBlock, allowIDs bool) {
	idStr := c.idAttr(blk.ID, allowIDs)
	title := transfer.EffectiveDrawingTitle(blk)
	var rel string
	if !blk.Unavailable && blk.Drawing != nil {
		key := transfer.DrawingKey(blk.Drawing.DrawingID, blk.Drawing.Version)
		rel = c.drawingPaths[key]
	}
	if rel == "" {
		if c.bundle != nil && c.doc != nil {
			c.bundle.AddWarning(coreapi.ExportWarningImageUnavailable, "drawing block unavailable during EPUB export", c.doc.DocumentID)
		}
		label := strings.TrimSpace(title)
		if label == "" {
			label = c.t("画板不可用", "Drawing unavailable")
		} else {
			label = c.t("画板不可用: ", "Drawing unavailable: ") + label
		}
		fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
			idStr, xmlEscapeText(c.t("画板", "Drawing")), xmlEscapeText(label))
		return
	}
	alignClass := figureAlignClass(blk.Attrs)
	styleAttr := ""
	if w := intAttr(blk.Attrs, "width", 0); w > 0 {
		styleAttr = fmt.Sprintf(` style="%s"`, xmlEscapeAttr(fmt.Sprintf("width: min(%dpx, 100%%)", w)))
	}
	alt := title
	if alt == "" {
		alt = c.t("画板", "Drawing")
	}
	fmt.Fprintf(b, "<figure class=\"df-figure%s\"%s>\n", alignClass, idStr)
	fmt.Fprintf(b, "  <img src=\"../%s\" alt=\"%s\"%s/>\n", xmlEscapeAttr(rel), xmlEscapeAttr(alt), styleAttr)
	if title != "" {
		fmt.Fprintf(b, "  <figcaption>%s</figcaption>\n", xmlEscapeText(title))
	}
	b.WriteString("</figure>\n")
}

func (c *chapterContext) writeImage(b *strings.Builder, blk transfer.ResolvedBlock, allowIDs bool) {
	idStr := c.idAttr(blk.ID, allowIDs)
	alt := transfer.EffectiveImageAltText(blk)
	if blk.Unavailable || blk.Asset == nil {
		label := strings.TrimSpace(alt)
		if label == "" {
			label = c.t("图片不可用", "Image unavailable")
		} else {
			label = c.t("图片不可用: ", "Image unavailable: ") + label
		}
		fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
			idStr, xmlEscapeText(c.t("图片", "Image")), xmlEscapeText(label))
		return
	}
	rel, ok := c.assetPaths[blk.Asset.AssetID]
	if !ok || rel == "" {
		fmt.Fprintf(b, "<div class=\"df-card\"%s><div class=\"df-card-title\">%s</div><p>%s</p></div>\n",
			idStr, xmlEscapeText(c.t("图片", "Image")), xmlEscapeText(c.t("图片不可用", "Image unavailable")))
		return
	}
	alignClass := figureAlignClass(blk.Attrs)
	var styleParts []string
	if w := intAttr(blk.Attrs, "width", 0); w > 0 {
		styleParts = append(styleParts, fmt.Sprintf("width: min(%dpx, 100%%)", w))
	}
	if h := intAttr(blk.Attrs, "height", 0); h > 0 {
		styleParts = append(styleParts, fmt.Sprintf("max-height: %dpx", h))
	}
	styleAttr := ""
	if len(styleParts) > 0 {
		styleAttr = fmt.Sprintf(` style="%s"`, xmlEscapeAttr(strings.Join(styleParts, "; ")))
	}
	fmt.Fprintf(b, "<figure class=\"df-figure%s\"%s>\n", alignClass, idStr)
	fmt.Fprintf(b, "  <img src=\"../%s\" alt=\"%s\"%s/>\n", xmlEscapeAttr(rel), xmlEscapeAttr(alt), styleAttr)
	if strings.TrimSpace(alt) != "" {
		fmt.Fprintf(b, "  <figcaption>%s</figcaption>\n", xmlEscapeText(alt))
	}
	b.WriteString("</figure>\n")
}

func (c *chapterContext) writeTable(b *strings.Builder, blk transfer.ResolvedBlock, ctx epubRenderCtx) {
	rows := blk.Content
	if len(rows) == 0 {
		return
	}
	tblStyle := tableBorderStyle(blk.Attrs)
	fmt.Fprintf(b, "<table class=\"df-table\"%s%s>\n", c.idAttr(blk.ID, ctx.allowIDs), tblStyle)

	headerRows := 0
	for _, r := range rows {
		if rowHasHeader(r) {
			headerRows++
		} else {
			break
		}
	}

	cellCtx := ctx
	cellCtx.inTableCell = true

	writeRows := func(slice []transfer.ResolvedBlock) {
		for _, row := range slice {
			b.WriteString("  <tr>\n")
			for _, cell := range row.Content {
				tag := "td"
				if cell.Type == "tableHeader" {
					tag = "th"
				}
				var attrs strings.Builder
				if cs := intAttr(cell.Attrs, "colspan", 1); cs > 1 {
					fmt.Fprintf(&attrs, ` colspan="%d"`, cs)
				}
				if rs := intAttr(cell.Attrs, "rowspan", 1); rs > 1 {
					fmt.Fprintf(&attrs, ` rowspan="%d"`, rs)
				}
				if st := cellStyle(cell.Attrs); st != "" {
					fmt.Fprintf(&attrs, ` style="%s"`, xmlEscapeAttr(st))
				}
				fmt.Fprintf(b, "    <%s%s>\n", tag, attrs.String())
				if len(cell.Content) == 0 {
					b.WriteString("      <p>&#160;</p>\n")
				} else {
					c.writeBlocks(b, cell.Content, cellCtx)
				}
				fmt.Fprintf(b, "    </%s>\n", tag)
			}
			b.WriteString("  </tr>\n")
		}
	}

	if headerRows > 0 {
		b.WriteString("<thead>\n")
		writeRows(rows[:headerRows])
		b.WriteString("</thead>\n")
	}
	if headerRows < len(rows) {
		b.WriteString("<tbody>\n")
		writeRows(rows[headerRows:])
		b.WriteString("</tbody>\n")
	}
	b.WriteString("</table>\n")
}

func rowHasHeader(row transfer.ResolvedBlock) bool {
	for _, cell := range row.Content {
		if cell.Type == "tableHeader" {
			return true
		}
	}
	return false
}

func (c *chapterContext) renderInlines(inlines []transfer.ResolvedInline) string {
	if len(inlines) == 0 {
		return ""
	}
	var b strings.Builder
	for _, inl := range inlines {
		switch inl.Type {
		case "hardBreak":
			b.WriteString("<br/>")
		case "mention":
			name := inl.DisplayName
			if name == "" {
				name = inl.UserID
			}
			fmt.Fprintf(&b, `<span class="df-mention">@%s</span>`, xmlEscapeText(name))
		case "inlineMath":
			if mathml, err := LatexToMathML(inl.Latex, false); err == nil {
				c.usedMathML = true
				b.WriteString(mathml)
			} else {
				if c.bundle != nil {
					c.bundle.AddWarning(coreapi.ExportWarningMathDegraded, "complex inlineMath degraded to monospace text in EPUB", c.doc.DocumentID)
				}
				fmt.Fprintf(&b, `<code class="df-inline-code">%s</code>`, xmlEscapeText(strings.TrimSpace(inl.Latex)))
			}
		case "text":
			if inl.Text == "" {
				continue
			}
			b.WriteString(c.renderTextRun(inl.Text, inl.Marks))
		}
	}
	return b.String()
}

func (c *chapterContext) renderTextRun(text string, marks []transfer.ResolvedMark) string {
	hasCode := false
	for _, m := range marks {
		if m.Type == "code" {
			hasCode = true
			break
		}
	}
	out := xmlEscapeText(text)
	if hasCode {
		out = fmt.Sprintf(`<code class="df-inline-code">%s</code>`, out)
	}
	for _, m := range marks {
		switch m.Type {
		case "code":
			// Handled on innermost element.
		case "bold", "strong":
			out = "<strong>" + out + "</strong>"
		case "italic", "em":
			out = "<em>" + out + "</em>"
		case "underline":
			out = "<u>" + out + "</u>"
		case "strike":
			out = "<s>" + out + "</s>"
		case "highlight":
			fill := "#FEF08A"
			if col, ok := m.Attrs["color"].(string); ok && isSafeHexColor(col) {
				fill = normalizeHexColor(col)
			}
			out = fmt.Sprintf(`<mark style="background-color: %s">%s</mark>`, xmlEscapeAttr(fill), out)
		case "textStyle":
			var styles []string
			if col, ok := m.Attrs["color"].(string); ok && isSafeHexColor(col) {
				styles = append(styles, "color: "+normalizeHexColor(col))
			}
			if sz := intAttr(m.Attrs, "fontSize", 0); sz >= 8 && sz <= 72 {
				styles = append(styles, fmt.Sprintf("font-size: %dpt", sz))
			}
			if len(styles) > 0 {
				out = fmt.Sprintf(`<span style="%s">%s</span>`, xmlEscapeAttr(strings.Join(styles, "; ")), out)
			}
		case "link":
			href, _ := m.Attrs["href"].(string)
			if targetID, ok := parseInternalAnchorHref(href); ok {
				if resolved := c.resolveLocalAnchor(targetID); resolved != "" {
					out = fmt.Sprintf(`<a href="#%s">%s</a>`, xmlEscapeAttr(resolved), out)
				}
			} else if isSafeExternalHref(href) {
				out = fmt.Sprintf(`<a href="%s">%s</a>`, xmlEscapeAttr(strings.TrimSpace(href)), out)
			}
		case "documentLink":
			if c.doc != nil {
				if target, ok := c.doc.LookupLinkTarget(m.Attrs); ok && target.InScope && target.TargetNode != nil {
					if href := c.resolveDocumentLinkHref(target); href != "" {
						out = fmt.Sprintf(`<a href="%s">%s</a>`, xmlEscapeAttr(href), out)
					}
				}
			}
		}
	}
	return out
}

func (c *chapterContext) resolveLocalAnchor(targetID string) string {
	if c.doc == nil || targetID == "" {
		return ""
	}
	blockSet := c.directBlocks[c.doc.DocumentID]
	if len(blockSet) == 0 {
		return ""
	}
	resolved := targetID
	if !blockSet[resolved] {
		if decoded, err := url.PathUnescape(targetID); err == nil && decoded != "" && blockSet[decoded] {
			resolved = decoded
		} else {
			return ""
		}
	}
	return blockAnchorID(resolved)
}

func (c *chapterContext) resolveDocumentLinkHref(target transfer.LinkTarget) string {
	if target.TargetNode == nil {
		return ""
	}
	targetDocID := target.TargetNode.DocumentID
	targetFile := c.chapterFiles[targetDocID]
	if targetFile == "" {
		return ""
	}
	if target.BlockID != "" {
		if blockSet := c.directBlocks[targetDocID]; blockSet[target.BlockID] {
			return targetFile + "#" + blockAnchorID(target.BlockID)
		}
	}
	return targetFile
}

func blockAnchorID(blockID string) string {
	return validXMLID("blk-" + blockID)
}

func validXMLID(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-.")
	if out == "" {
		return ""
	}
	first := out[0]
	if (first >= '0' && first <= '9') || first == '-' || first == '.' {
		out = "id-" + out
	}
	return out
}

func xmlEscapeText(s string) string {
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if !isValidXMLRune(r) {
			continue
		}
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func xmlEscapeAttr(s string) string {
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if !isValidXMLRune(r) {
			continue
		}
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '"':
			b.WriteString("&quot;")
		case '\'':
			b.WriteString("&#39;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isValidXMLRune(r rune) bool {
	return r == 0x9 || r == 0xA || r == 0xD ||
		(r >= 0x20 && r <= 0xD7FF) ||
		(r >= 0xE000 && r <= 0xFFFD) ||
		(r >= 0x10000 && r <= 0x10FFFF)
}

func blockAlignIndentStyle(attrs map[string]any) string {
	var parts []string
	if align, _ := attrs["align"].(string); align == "left" || align == "center" || align == "right" || align == "justify" {
		parts = append(parts, "text-align: "+align)
	}
	if indent := intAttr(attrs, "indent", 0); indent > 0 {
		parts = append(parts, fmt.Sprintf("margin-left: %dpt", indent*16))
	}
	if len(parts) == 0 {
		return ""
	}
	return fmt.Sprintf(` style="%s"`, xmlEscapeAttr(strings.Join(parts, "; ")))
}

func figureAlignClass(attrs map[string]any) string {
	if align, _ := attrs["align"].(string); align == "left" || align == "right" {
		return " df-align-" + align
	}
	return ""
}

func tableBorderStyle(attrs map[string]any) string {
	if attrs == nil {
		return ""
	}
	_, hasStyle := attrs["borderStyle"]
	_, hasWidth := attrs["borderWidth"]
	_, hasColor := attrs["borderColor"]
	_, hasOpacity := attrs["borderOpacity"]
	if !hasStyle && !hasWidth && !hasColor && !hasOpacity {
		return ""
	}
	style := "solid"
	if s, ok := attrs["borderStyle"].(string); ok && (s == "dashed" || s == "dotted" || s == "none" || s == "solid") {
		style = s
	}
	width := clamp(intAttr(attrs, "borderWidth", 1), 1, 8)
	color := "#CBD5E1"
	if c, ok := attrs["borderColor"].(string); ok && isSafeHexColor(c) {
		color = "#" + blendHexOnWhite(c, intAttr(attrs, "borderOpacity", 100))
	}
	return fmt.Sprintf(` style="border: %dpx %s %s"`, width, style, color)
}

func cellStyle(attrs map[string]any) string {
	if attrs == nil {
		return ""
	}
	var parts []string
	if bg, ok := attrs["backgroundColor"].(string); ok && isSafeHexColor(bg) {
		hex := blendHexOnWhite(bg, intAttr(attrs, "backgroundOpacity", 100))
		parts = append(parts, "background-color: #"+hex)
	}
	_, hasStyle := attrs["borderStyle"]
	_, hasWidth := attrs["borderWidth"]
	_, hasColor := attrs["borderColor"]
	_, hasOpacity := attrs["borderOpacity"]
	if hasStyle || hasWidth || hasColor || hasOpacity {
		style := "solid"
		if s, ok := attrs["borderStyle"].(string); ok && (s == "dashed" || s == "dotted" || s == "none" || s == "solid") {
			style = s
		}
		width := clamp(intAttr(attrs, "borderWidth", 1), 1, 8)
		color := "#CBD5E1"
		if c, ok := attrs["borderColor"].(string); ok && isSafeHexColor(c) {
			color = "#" + blendHexOnWhite(c, intAttr(attrs, "borderOpacity", 100))
		}
		parts = append(parts, fmt.Sprintf("border: %dpx %s %s", width, style, color))
	}
	return strings.Join(parts, "; ")
}

func blendHexOnWhite(raw string, opacity int) string {
	c := strings.TrimPrefix(strings.TrimSpace(raw), "#")
	if len(c) == 3 {
		c = string([]byte{c[0], c[0], c[1], c[1], c[2], c[2]})
	}
	if len(c) != 6 {
		return "CBD5E1"
	}
	r, errR := strconv.ParseInt(c[0:2], 16, 64)
	g, errG := strconv.ParseInt(c[2:4], 16, 64)
	b, errB := strconv.ParseInt(c[4:6], 16, 64)
	if errR != nil || errG != nil || errB != nil {
		return "CBD5E1"
	}
	if opacity < 0 {
		opacity = 0
	}
	if opacity > 100 {
		opacity = 100
	}
	blend := func(ch int64) int64 {
		return (ch*int64(opacity) + 255*int64(100-opacity)) / 100
	}
	return fmt.Sprintf("%02X%02X%02X", blend(r), blend(g), blend(b))
}

func parseInternalAnchorHref(href string) (string, bool) {
	trimmed := strings.TrimSpace(href)
	if !strings.HasPrefix(trimmed, "#") {
		return "", false
	}
	target := strings.TrimSpace(strings.TrimPrefix(trimmed, "#"))
	if target == "" {
		return "", false
	}
	return target, true
}

func isSafeExternalHref(href string) bool {
	trimmed := strings.TrimSpace(strings.ToLower(href))
	return strings.HasPrefix(trimmed, "https://") ||
		strings.HasPrefix(trimmed, "http://") ||
		strings.HasPrefix(trimmed, "mailto:")
}

func isSafeHexColor(raw string) bool {
	c := strings.TrimPrefix(strings.TrimSpace(raw), "#")
	if len(c) != 3 && len(c) != 6 {
		return false
	}
	for _, ch := range c {
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')) {
			return false
		}
	}
	return true
}

func normalizeHexColor(raw string) string {
	c := strings.TrimPrefix(strings.TrimSpace(raw), "#")
	if len(c) == 3 {
		c = string([]byte{c[0], c[0], c[1], c[1], c[2], c[2]})
	}
	return "#" + strings.ToUpper(c)
}

func sanitizeLang(lang string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(lang) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '+' || r == '#' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func intAttr(attrs map[string]any, key string, fallback int) int {
	if attrs == nil {
		return fallback
	}
	v, ok := attrs[key]
	if !ok {
		return fallback
	}
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	default:
		return fallback
	}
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

func formatByteSize(n int64) string {
	if n < 1024 {
		return fmt.Sprintf("%d B", n)
	}
	if n < 1024*1024 {
		return fmt.Sprintf("%.1f KB", float64(n)/1024)
	}
	return fmt.Sprintf("%.1f MB", float64(n)/(1024*1024))
}

func docDisplayTitle(n *transfer.ExportNode) string {
	if n == nil {
		return "Document"
	}
	if strings.TrimSpace(n.Title) != "" {
		return n.Title
	}
	if strings.TrimSpace(n.Slug) != "" {
		return n.Slug
	}
	if strings.TrimSpace(n.DocumentID) != "" {
		return n.DocumentID
	}
	return "Document"
}

func folderDisplayTitle(n *transfer.ExportNode) string {
	if n == nil {
		return "Section"
	}
	if strings.TrimSpace(n.Title) != "" {
		return n.Title
	}
	if strings.TrimSpace(n.Slug) != "" {
		return n.Slug
	}
	return "Section"
}
