// Package markdown implements deterministic KDoc-to-Markdown serialization
// and symmetric ZIP archive generation per ADR-061 D3/D4 and KDoc V1.
package markdown

import (
	"context"
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
)

// Options controls Markdown serialization behavior.
type Options struct {
	// IncludeBlockIDs appends/prepends <!-- id=... --> metadata comments when true.
	IncludeBlockIDs bool
	// BlockIDFilter limits rendering to matching block IDs (in document order)
	// while keeping true heading numbering. Nested targets are located recursively;
	// selecting a parent renders the whole parent without duplicating its children.
	BlockIDFilter []string
	// UseKDocURIs emits canonical kdoc://doc/<doc_id>[#<block_id>] and
	// kdoc://asset/<asset_id> URIs instead of relative ZIP paths or out-of-scope
	// degradation. Defaults to false to preserve Space ZIP / export isolation.
	UseKDocURIs bool
	// IncludeFrontMatter prepends a minimal title heading when the document does
	// not already begin with an H1 heading.
	PrependTitleIfMissing bool
	// IncludeDrawingMetadata emits a reversible <!-- docfabric:drawing ... -->
	// comment above exported drawingBlock links (enabled automatically in Space ZIP).
	IncludeDrawingMetadata bool
	// OnProgress reports completed/total document rendering progress when set.
	OnProgress func(current, total int)
}

var calloutAlertKinds = map[string]struct {
	tag   string
	label string
}{
	"info":    {tag: "NOTE", label: "说明"},
	"tip":     {tag: "TIP", label: "提示"},
	"warning": {tag: "WARNING", label: "警告"},
	"danger":  {tag: "CAUTION", label: "重要"},
}

var markOrder = map[string]int{
	"code":         1,
	"bold":         2,
	"strong":       2,
	"italic":       3,
	"em":           3,
	"strike":       4,
	"underline":    5,
	"highlight":    6,
	"textStyle":    7,
	"link":         8,
	"documentLink": 9,
}

var htmlTagLikeRe = regexp.MustCompile(`<([A-Za-z!/][^\s>]*)`)

// RenderKDoc serializes a standalone KDoc V1 document without requiring a
// storage resolver or ExportBundle wrapper. An empty content array yields "".
func RenderKDoc(doc kdoc.Document, opts Options) (string, error) {
	if doc == nil {
		return "", transfer.ErrInvalidKDoc
	}
	if _, hasSchema := doc["schema"]; hasSchema {
		if verdict, _ := kdoc.NewFormal().ValidateIntegrity(doc); verdict != kdoc.VerdictValid {
			return "", transfer.ErrInvalidKDoc
		}
	}
	if !transfer.HasExportableBody(doc) {
		return "", nil
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc_standalone",
		Body:       doc,
	}, nil)
	if err != nil {
		return "", err
	}
	if len(bundle.OrderedDocs) == 0 {
		return "", nil
	}
	return RenderDocument(bundle, bundle.OrderedDocs[0], opts), nil
}

// RenderAnnotatedMarkdown renders a standalone KDoc V1 document with
// <!-- id=<block_id> --> anchors and canonical kdoc://doc|asset URIs enabled.
func RenderAnnotatedMarkdown(doc kdoc.Document, opts Options) (string, error) {
	opts.IncludeBlockIDs = true
	opts.UseKDocURIs = true
	return RenderKDoc(doc, opts)
}

// RenderDocument serializes one resolved ExportNode into deterministic
// GitHub-Flavored Markdown. Relative asset and documentLink paths are computed
// from currentDoc.FilePath(".md").
func RenderDocument(bundle *transfer.ExportBundle, doc *transfer.ExportNode, opts Options) string {
	if doc == nil {
		return ""
	}
	filterSet := makeBlockIDFilterSet(opts.BlockIDFilter)
	ctx := &renderContext{
		bundle:         bundle,
		doc:            doc,
		currentPath:    doc.FilePath(".md"),
		opts:           opts,
		filterSet:      filterSet,
		headingTracker: transfer.NewHeadingTracker(),
	}
	body := ctx.renderRootBlocks(doc.ResolvedBlocks)
	if len(filterSet) == 0 && opts.PrependTitleIfMissing && doc.Title != "" && !startsWithH1(doc.ResolvedBlocks) {
		titleLine := "# " + escapeInlinePlain(doc.Title)
		if body == "" {
			return titleLine + "\n"
		}
		return titleLine + "\n\n" + body + "\n"
	}
	if body == "" {
		return ""
	}
	return body + "\n"
}

func makeBlockIDFilterSet(ids []string) map[string]bool {
	if len(ids) == 0 {
		return nil
	}
	set := make(map[string]bool, len(ids))
	for _, raw := range ids {
		if id := strings.TrimSpace(raw); id != "" {
			set[id] = true
		}
	}
	if len(set) == 0 {
		return nil
	}
	return set
}

func startsWithH1(blocks []transfer.ResolvedBlock) bool {
	if len(blocks) == 0 {
		return false
	}
	if blocks[0].Type != "heading" {
		return false
	}
	return intAttr(blocks[0].Attrs, "level", 2) == 1
}

type renderContext struct {
	bundle         *transfer.ExportBundle
	doc            *transfer.ExportNode
	currentPath    string
	opts           Options
	filterSet      map[string]bool
	inTableCell    bool
	headingTracker *transfer.HeadingTracker
}

func (c *renderContext) renderRootBlocks(blocks []transfer.ResolvedBlock) string {
	if len(c.filterSet) == 0 {
		return c.renderBlocks(blocks)
	}
	var parts []string
	c.collectFilteredBlocks(blocks, &parts)
	return strings.Join(parts, "\n\n")
}

func (c *renderContext) collectFilteredBlocks(blocks []transfer.ResolvedBlock, parts *[]string) {
	for _, blk := range blocks {
		if blk.ID != "" && c.filterSet[blk.ID] {
			if rendered := c.renderBlock(blk); rendered != "" {
				*parts = append(*parts, rendered)
			}
			// Parent matched: render whole parent without duplicating matched descendants.
			continue
		}
		if blk.Type == "heading" {
			// Advance tracker so subsequent matched headings keep real document numbering.
			c.headingTracker.NextForBlock(blk)
		}
		if len(blk.Content) > 0 {
			c.collectFilteredBlocks(blk.Content, parts)
		}
		if len(blk.SnippetBlocks) > 0 {
			c.collectFilteredBlocks(blk.SnippetBlocks, parts)
		}
		if len(blk.DocumentRefBlocks) > 0 {
			c.collectFilteredBlocks(blk.DocumentRefBlocks, parts)
		}
	}
}

func (c *renderContext) renderBlocks(blocks []transfer.ResolvedBlock) string {
	if len(blocks) == 0 {
		return ""
	}
	parts := make([]string, 0, len(blocks))
	for _, blk := range blocks {
		rendered := c.renderBlock(blk)
		if rendered != "" {
			parts = append(parts, rendered)
		}
	}
	return strings.Join(parts, "\n\n")
}

func (c *renderContext) renderBlock(blk transfer.ResolvedBlock) string {
	switch blk.Type {
	case "heading":
		numLabel := c.headingTracker.NextForBlock(blk)
		level := clamp(intAttr(blk.Attrs, "level", 2), 1, 6)
		text := c.renderInlines(blk.Inlines, false)
		if numLabel != "" {
			metaMap := map[string]any{"numbering": true}
			if _, _, start, hasStart := transfer.HeadingNumberingConfig(blk.Attrs); hasStart {
				metaMap["numberingStart"] = start
			}
			encoded, _ := json.Marshal(metaMap)
			return fmt.Sprintf("<!-- docfabric:heading %s -->\n%s %s %s%s",
				string(encoded), strings.Repeat("#", level), numLabel, text, c.blockIDSuffix(blk.ID))
		}
		return strings.Repeat("#", level) + " " + text + c.blockIDSuffix(blk.ID)

	case "paragraph":
		text := c.renderInlines(blk.Inlines, false)
		return text + c.blockIDSuffix(blk.ID)

	case "blockquote":
		inner := c.renderBlocks(blk.Content)
		if inner == "" {
			return c.blockIDPrefix(blk.ID) + ">"
		}
		return c.blockIDPrefix(blk.ID) + prefixLines(inner, "> ")

	case "codeBlock":
		lang, _ := blk.Attrs["language"].(string)
		lang = sanitizeFenceLang(lang)
		var lines []string
		for _, inl := range blk.Inlines {
			if inl.Text != "" {
				lines = append(lines, inl.Text)
			}
		}
		code := strings.Join(lines, "\n")
		fence := codeFenceFor(code)
		return c.blockIDPrefix(blk.ID) + fmt.Sprintf("%s%s\n%s\n%s", fence, lang, code, fence)

	case "divider":
		return c.blockIDPrefix(blk.ID) + "---"

	case "bulletList":
		lines := make([]string, 0, len(blk.Content))
		for _, item := range blk.Content {
			body := c.renderBlocks(item.Content)
			lines = append(lines, indentListItemBody(body, "- ", "  "))
		}
		return c.blockIDPrefix(blk.ID) + strings.Join(lines, "\n")

	case "orderedList":
		start := intAttr(blk.Attrs, "start", 1)
		if start < 1 {
			start = 1
		}
		lines := make([]string, 0, len(blk.Content))
		for idx, item := range blk.Content {
			marker := strconv.Itoa(start+idx) + ". "
			contIndent := strings.Repeat(" ", len(marker))
			body := c.renderBlocks(item.Content)
			lines = append(lines, indentListItemBody(body, marker, contIndent))
		}
		return c.blockIDPrefix(blk.ID) + strings.Join(lines, "\n")

	case "taskList":
		lines := make([]string, 0, len(blk.Content))
		for _, item := range blk.Content {
			checked, _ := item.Attrs["checked"].(bool)
			marker := "- [ ] "
			if checked {
				marker = "- [x] "
			}
			body := c.renderBlocks(item.Content)
			lines = append(lines, indentListItemBody(body, marker, "  "))
		}
		return c.blockIDPrefix(blk.ID) + strings.Join(lines, "\n")

	case "drawingBlock":
		title := transfer.EffectiveDrawingTitle(blk)
		if blk.Unavailable || blk.Drawing == nil || (!blk.Drawing.MetadataOnly && len(blk.Drawing.SvgData) == 0) {
			if c.bundle != nil && c.doc != nil {
				c.bundle.AddWarning(transfer.ExportWarningImageUnavailable, "drawing block unavailable during markdown export", c.doc.DocumentID)
			}
			if strings.TrimSpace(title) != "" {
				return c.blockIDPrefix(blk.ID) + fmt.Sprintf("[画板不可用: %s]", escapeBracketText(title))
			}
			return c.blockIDPrefix(blk.ID) + "[画板不可用]"
		}
		relSVG := c.relativeZipPath(blk.Drawing.ZipSvgPath)
		imgLine := fmt.Sprintf("![%s](%s)", escapeBracketText(title), relSVG)
		if !c.opts.IncludeDrawingMetadata {
			return c.blockIDPrefix(blk.ID) + imgLine
		}
		meta := map[string]any{
			"drawingId": blk.Drawing.DrawingID,
			"version":   blk.Drawing.Version,
		}
		if title != "" {
			meta["title"] = title
		}
		if w := intAttr(blk.Attrs, "width", 0); w > 0 {
			meta["width"] = w
		}
		if align, _ := blk.Attrs["align"].(string); align == "left" || align == "center" || align == "right" {
			meta["align"] = align
		}
		encoded, err := json.Marshal(meta)
		if err != nil {
			return c.blockIDPrefix(blk.ID) + imgLine
		}
		return c.blockIDPrefix(blk.ID) + fmt.Sprintf("<!-- docfabric:drawing %s -->\n%s", string(encoded), imgLine)

	case "image":
		alt := transfer.EffectiveImageAltText(blk)
		if c.opts.UseKDocURIs {
			assetID, _ := blk.Attrs["assetId"].(string)
			if transfer.IsValidKDocID(assetID) {
				return c.blockIDPrefix(blk.ID) + fmt.Sprintf("![%s](kdoc://asset/%s)", escapeBracketText(alt), assetID)
			}
		}
		if blk.Unavailable || blk.Asset == nil {
			label := alt
			if strings.TrimSpace(label) == "" {
				label = "图片不可用"
			}
			return c.blockIDPrefix(blk.ID) + fmt.Sprintf("[图片不可用: %s]", escapeBracketText(label))
		}
		relAsset := c.relativeZipPath(blk.Asset.ZipPath)
		return c.blockIDPrefix(blk.ID) + fmt.Sprintf("![%s](%s)", escapeBracketText(alt), relAsset)

	case "attachment":
		if blk.Unavailable || blk.Asset == nil {
			return c.blockIDPrefix(blk.ID) + "> **附件**: 附件不可用"
		}
		return c.blockIDPrefix(blk.ID) + fmt.Sprintf("> **附件**: `%s` (%s)", escapeInlineCodeText(blk.Asset.Filename), formatByteSize(blk.Asset.ByteSize))

	case "table":
		return c.blockIDPrefix(blk.ID) + c.renderTable(blk)

	case "callout":
		kind, _ := blk.Attrs["kind"].(string)
		meta, ok := calloutAlertKinds[kind]
		if !ok {
			meta = calloutAlertKinds["info"]
		}
		header := fmt.Sprintf("> [!%s]", meta.tag)
		inner := c.renderBlocks(blk.Content)
		if inner == "" {
			return c.blockIDPrefix(blk.ID) + header
		}
		if len(blk.Content) > 0 && blk.Content[0].Type != "paragraph" {
			return c.blockIDPrefix(blk.ID) + header + "\n>\n" + prefixLines(inner, "> ")
		}
		return c.blockIDPrefix(blk.ID) + header + "\n" + prefixLines(inner, "> ")

	case "steps":
		lines := make([]string, 0, len(blk.Content))
		for idx, step := range blk.Content {
			marker := strconv.Itoa(idx+1) + ". "
			contIndent := strings.Repeat(" ", len(marker))
			body := c.renderBlocks(step.Content)
			if body == "" {
				body = fmt.Sprintf("**步骤 %d**", idx+1)
			}
			lines = append(lines, indentListItemBody(body, marker, contIndent))
		}
		return c.blockIDPrefix(blk.ID) + strings.Join(lines, "\n\n")

	case "tabs":
		sections := make([]string, 0, len(blk.Content))
		for _, tab := range blk.Content {
			label, _ := tab.Attrs["label"].(string)
			if strings.TrimSpace(label) == "" {
				label = "Tab"
			}
			header := "#### [Tab: " + escapeInlinePlain(label) + "]"
			body := c.renderBlocks(tab.Content)
			if body != "" {
				sections = append(sections, header+"\n\n"+body)
			} else {
				sections = append(sections, header)
			}
		}
		return c.blockIDPrefix(blk.ID) + strings.Join(sections, "\n\n")

	case "details":
		summary, _ := blk.Attrs["summary"].(string)
		if strings.TrimSpace(summary) == "" {
			summary = "详情"
		}
		header := "> **摘要**: " + escapeInlinePlain(summary)
		body := c.renderBlocks(blk.Content)
		if body == "" {
			return c.blockIDPrefix(blk.ID) + header
		}
		return c.blockIDPrefix(blk.ID) + header + "\n>\n" + prefixLines(body, "> ")

	case "snippetRef":
		if blk.Unavailable {
			return "> [引用片段不可用]"
		}
		return c.renderBlocks(blk.SnippetBlocks)

	case "documentRef":
		if blk.Unavailable {
			return "> [引用内容不可用]"
		}
		inner := c.renderBlocks(blk.DocumentRefBlocks)
		if inner == "" {
			return "> [引用内容不可用]"
		}
		if blk.DocumentRefTitle != "" {
			return "> **引用: " + escapeInlinePlain(blk.DocumentRefTitle) + "**\n>\n" + prefixLines(inner, "> ")
		}
		return prefixLines(inner, "> ")

	case "apiRef":
		apiID, _ := blk.Attrs["apiDefinitionId"].(string)
		opID, _ := blk.Attrs["operationId"].(string)
		if blk.APIInfo != nil {
			title := blk.APIInfo.Title
			if title == "" {
				title = apiID
			}
			if blk.APIInfo.Method != "" && blk.APIInfo.Path != "" {
				return c.blockIDPrefix(blk.ID) + fmt.Sprintf("> **API 引用**: %s (`%s %s`)", escapeInlinePlain(title), blk.APIInfo.Method, blk.APIInfo.Path)
			}
			if opID != "" {
				return c.blockIDPrefix(blk.ID) + fmt.Sprintf("> **API 引用**: %s (`%s`)", escapeInlinePlain(title), escapeInlineCodeText(opID))
			}
			return c.blockIDPrefix(blk.ID) + fmt.Sprintf("> **API 引用**: %s", escapeInlinePlain(title))
		}
		if opID != "" {
			return c.blockIDPrefix(blk.ID) + fmt.Sprintf("> **API 引用**: `%s#%s`", escapeInlineCodeText(apiID), escapeInlineCodeText(opID))
		}
		return c.blockIDPrefix(blk.ID) + fmt.Sprintf("> **API 引用**: `%s`", escapeInlineCodeText(apiID))

	case "embed":
		provider, _ := blk.Attrs["provider"].(string)
		resID, _ := blk.Attrs["resourceId"].(string)
		switch provider {
		case "youtube":
			return c.blockIDPrefix(blk.ID) + fmt.Sprintf("[YouTube 视频](https://www.youtube.com/watch?v=%s)", resID)
		case "vimeo":
			return c.blockIDPrefix(blk.ID) + fmt.Sprintf("[Vimeo 视频](https://vimeo.com/%s)", resID)
		default:
			return c.blockIDPrefix(blk.ID) + "[嵌入内容不可用]"
		}

	case "mathBlock":
		latex, _ := blk.Attrs["latex"].(string)
		body := strings.TrimRight(latex, "\n")
		if body == "" {
			return c.blockIDPrefix(blk.ID) + "$$\n$$"
		}
		return c.blockIDPrefix(blk.ID) + "$$\n" + body + "\n$$"

	case "mermaidBlock":
		code, _ := blk.Attrs["code"].(string)
		body := strings.TrimRight(code, "\n")
		fence := codeFenceFor(body)
		return c.blockIDPrefix(blk.ID) + fmt.Sprintf("%smermaid\n%s\n%s", fence, body, fence)

	case "columns":
		cols := make([]transfer.ResolvedBlock, 0, len(blk.Content))
		for _, col := range blk.Content {
			if col.Type == "column" {
				cols = append(cols, col)
			}
		}
		if len(cols) == 0 {
			return ""
		}
		gap, hasGap := intAttrOK(blk.Attrs, "gap")
		var sb strings.Builder
		sb.WriteString(c.blockIDPrefix(blk.ID))
		if hasGap && gap >= 0 && gap <= 64 {
			fmt.Fprintf(&sb, ":::columns{gap=%d}\n", gap)
		} else {
			sb.WriteString(":::columns\n")
		}
		for _, col := range cols {
			if w, hasW := intAttrOK(col.Attrs, "width"); hasW && w >= 10 && w <= 90 {
				fmt.Fprintf(&sb, ":::column{width=%d}\n", w)
			} else {
				sb.WriteString(":::column\n")
			}
			body := c.renderBlocks(col.Content)
			if body != "" {
				sb.WriteString(body)
				sb.WriteByte('\n')
			}
			sb.WriteString(":::\n")
		}
		sb.WriteString(":::")
		return sb.String()

	default:
		if len(blk.Content) > 0 {
			return c.renderBlocks(blk.Content)
		}
		return ""
	}
}

func (c *renderContext) renderTable(blk transfer.ResolvedBlock) string {
	rows := blk.Content
	if len(rows) == 0 {
		return "| |\n| --- |"
	}

	// Build a normalized grid so merged cells (colspan/rowspan) flatten cleanly
	// into valid GFM rows and emit ExportWarningTableMergedCellsFlattened.
	var grid [][]string
	occupied := make(map[[2]int]bool)
	hasMerged := false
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
			colspan := intAttr(cell.Attrs, "colspan", 1)
			rowspan := intAttr(cell.Attrs, "rowspan", 1)
			if colspan < 1 {
				colspan = 1
			}
			if rowspan < 1 {
				rowspan = 1
			}
			if colspan > 1 || rowspan > 1 {
				hasMerged = true
			}
			cellText := c.renderTableCell(cell)
			for dr := 0; dr < rowspan; dr++ {
				rr := rIdx + dr
				for len(grid) <= rr {
					grid = append(grid, nil)
				}
				for dc := 0; dc < colspan; dc++ {
					cc := cIdx + dc
					occupied[[2]int{rr, cc}] = true
					for len(grid[rr]) <= cc {
						grid[rr] = append(grid[rr], "")
					}
					if dr == 0 && dc == 0 {
						grid[rr][cc] = cellText
					}
				}
			}
			if cIdx+colspan > maxCols {
				maxCols = cIdx + colspan
			}
			cIdx += colspan
		}
	}

	if hasMerged && c.bundle != nil {
		c.bundle.AddWarning(
			transfer.ExportWarningTableMergedCellsFlattened,
			"table with merged cells was flattened for Markdown GFM compatibility",
			c.doc.DocumentID,
		)
	}

	if maxCols < 1 {
		maxCols = 1
	}

	formatRow := func(cells []string) string {
		padded := make([]string, maxCols)
		for i := 0; i < maxCols; i++ {
			if i < len(cells) {
				padded[i] = cells[i]
			}
		}
		return "| " + strings.Join(padded, " | ") + " |"
	}

	var out []string
	out = append(out, formatRow(grid[0]))
	seps := make([]string, maxCols)
	for i := range seps {
		seps[i] = "---"
	}
	out = append(out, "| "+strings.Join(seps, " | ")+" |")
	for _, r := range grid[1:] {
		out = append(out, formatRow(r))
	}
	return strings.Join(out, "\n")
}

func (c *renderContext) renderTableCell(cell transfer.ResolvedBlock) string {
	prevInTableCell := c.inTableCell
	c.inTableCell = true
	defer func() { c.inTableCell = prevInTableCell }()
	parts := make([]string, 0, len(cell.Content))
	for _, child := range cell.Content {
		switch child.Type {
		case "paragraph", "heading":
			rendered := c.renderInlines(child.Inlines, true)
			rendered = normalizeTableCellText(rendered, false)
			parts = append(parts, rendered)
		case "codeBlock":
			var lines []string
			for _, inl := range child.Inlines {
				if inl.Text != "" {
					lines = append(lines, strings.Split(strings.ReplaceAll(inl.Text, "\r\n", "\n"), "\n")...)
				}
			}
			var codeParts []string
			for _, line := range lines {
				if line == "" {
					continue
				}
				codeParts = append(codeParts, wrapInlineCode(escapeTableCellPipes(line)))
			}
			if len(codeParts) == 0 {
				codeParts = append(codeParts, "``")
			}
			parts = append(parts, strings.Join(codeParts, "<br>"))
		case "mathBlock":
			latex, _ := child.Attrs["latex"].(string)
			latex = strings.TrimSpace(latex)
			if latex != "" {
				parts = append(parts, "$"+normalizeTableCellText(latex, true)+"$")
			}
		case "drawingBlock":
			md := c.renderBlock(child)
			// Preserve valid JSON inside <!-- docfabric:drawing {...} --> if title contains '|'.
			if strings.HasPrefix(md, "<!-- docfabric:drawing ") {
				if nl := strings.IndexByte(md, '\n'); nl > 0 {
					comment := strings.ReplaceAll(md[:nl], "|", `\u007c`)
					rest := normalizeTableCellText(md[nl+1:], true)
					parts = append(parts, comment+"<br>"+rest)
					continue
				}
			}
			parts = append(parts, normalizeTableCellText(md, true))
		default:
			md := c.renderBlock(child)
			parts = append(parts, normalizeTableCellText(md, true))
		}
	}
	return strings.TrimSpace(strings.Join(parts, "<br>"))
}

func normalizeTableCellText(s string, escapePipes bool) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.ReplaceAll(s, "\n", "<br>")
	if escapePipes {
		s = escapeTableCellPipes(s)
	}
	return s
}

func escapeTableCellPipes(s string) string {
	if !strings.Contains(s, "|") {
		return s
	}
	var b strings.Builder
	b.Grow(len(s) + 4)
	for i := 0; i < len(s); i++ {
		if s[i] == '|' {
			// Avoid double-escaping an already escaped \|.
			if i == 0 || s[i-1] != '\\' {
				b.WriteString(`\|`)
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func (c *renderContext) renderInlines(inlines []transfer.ResolvedInline, inTableCell bool) string {
	if len(inlines) == 0 {
		return ""
	}
	var b strings.Builder
	for _, inl := range inlines {
		switch inl.Type {
		case "hardBreak":
			if inTableCell {
				b.WriteString("<br>")
			} else {
				b.WriteString("  \n")
			}
		case "mention":
			name := inl.DisplayName
			if name == "" {
				name = inl.UserID
			}
			b.WriteByte('@')
			out := escapeInlinePlain(name)
			if inTableCell {
				out = escapeTableCellPipes(out)
			}
			b.WriteString(out)
		case "inlineMath":
			b.WriteByte('$')
			latex := inl.Latex
			if inTableCell {
				latex = escapeTableCellPipes(latex)
			}
			b.WriteString(latex)
			b.WriteByte('$')
		case "text":
			if inl.Text == "" {
				continue
			}
			marks := normalizeMarks(inl.Marks)
			hasCode := hasMarkType(marks, "code")
			out := inl.Text
			if !hasCode {
				out = escapeHTMLTagsInText(out)
			}
			if inTableCell {
				out = strings.ReplaceAll(out, "|", "\\|")
			}
			for _, m := range marks {
				out = c.applyMark(out, m)
			}
			b.WriteString(out)
		}
	}
	return b.String()
}

func (c *renderContext) applyMark(text string, mark transfer.ResolvedMark) string {
	switch mark.Type {
	case "code":
		return wrapInlineCode(text)
	case "bold", "strong":
		return "**" + text + "**"
	case "italic", "em":
		return "*" + text + "*"
	case "strike":
		return "~~" + text + "~~"
	case "underline", "textStyle":
		// Natural degradation in pure Markdown without injecting raw HTML tags.
		return text
	case "highlight":
		return "==" + text + "=="
	case "link":
		href, _ := mark.Attrs["href"].(string)
		if !isSafeHref(href) {
			return text
		}
		trimmed := strings.TrimSpace(href)
		if strings.HasPrefix(trimmed, "#") && c.doc != nil {
			targetID := strings.TrimPrefix(trimmed, "#")
			if headingText, found := c.doc.HeadingAnchors[targetID]; found && headingText != "" {
				trimmed = "#" + githubHeadingSlug(headingText)
			}
			return fmt.Sprintf("[%s](%s)", escapeBracketText(text), escapeLinkDest(trimmed))
		}
		return fmt.Sprintf("[%s](%s)", escapeBracketText(text), escapeLinkDest(href))
	case "documentLink":
		if c.opts.UseKDocURIs {
			docID, _ := mark.Attrs["documentId"].(string)
			if !transfer.IsValidKDocID(docID) {
				return text
			}
			targetURI := "kdoc://doc/" + docID
			if blockID, _ := mark.Attrs["blockId"].(string); transfer.IsValidKDocID(blockID) {
				targetURI += "#" + blockID
			}
			return fmt.Sprintf("[%s](%s)", escapeBracketText(text), targetURI)
		}
		target, ok := c.doc.LookupLinkTarget(mark.Attrs)
		if !ok || !target.InScope || target.TargetNode == nil {
			// Out-of-scope documentLink degrades cleanly to author text.
			return text
		}
		anchor := ""
		if target.BlockID != "" {
			if headingText, found := target.TargetNode.HeadingAnchors[target.BlockID]; found && headingText != "" {
				anchor = "#" + githubHeadingSlug(headingText)
			} else {
				anchor = "#" + target.BlockID
			}
		}
		if target.TargetNode.DocumentID == c.doc.DocumentID {
			if anchor == "" {
				anchor = "#"
			}
			return fmt.Sprintf("[%s](%s)", escapeBracketText(text), anchor)
		}
		rel := c.relativeZipPath(target.TargetNode.FilePath(".md"))
		return fmt.Sprintf("[%s](%s%s)", escapeBracketText(text), rel, anchor)
	default:
		return text
	}
}

func (c *renderContext) relativeZipPath(targetZipPath string) string {
	if targetZipPath == "" {
		return ""
	}
	fromDir := path.Dir(c.currentPath)
	if fromDir == "." || fromDir == "" {
		if strings.HasPrefix(targetZipPath, "./") {
			return targetZipPath
		}
		return "./" + targetZipPath
	}
	rel := relativePosixPath(fromDir, targetZipPath)
	if !strings.HasPrefix(rel, ".") && !strings.HasPrefix(rel, "/") {
		rel = "./" + rel
	}
	return rel
}

func relativePosixPath(fromDir, target string) string {
	fromParts := splitCleanPath(fromDir)
	toParts := splitCleanPath(target)
	common := 0
	for common < len(fromParts) && common < len(toParts) && fromParts[common] == toParts[common] {
		common++
	}
	ups := len(fromParts) - common
	parts := make([]string, 0, ups+len(toParts)-common)
	for i := 0; i < ups; i++ {
		parts = append(parts, "..")
	}
	parts = append(parts, toParts[common:]...)
	if len(parts) == 0 {
		return "."
	}
	return strings.Join(parts, "/")
}

func splitCleanPath(p string) []string {
	cleaned := path.Clean(p)
	if cleaned == "." || cleaned == "" || cleaned == "/" {
		return nil
	}
	return strings.Split(strings.TrimPrefix(cleaned, "/"), "/")
}

func normalizeMarks(marks []transfer.ResolvedMark) []transfer.ResolvedMark {
	if len(marks) == 0 {
		return nil
	}
	copied := make([]transfer.ResolvedMark, len(marks))
	copy(copied, marks)
	sort.SliceStable(copied, func(i, j int) bool {
		oi := markOrder[copied[i].Type]
		if oi == 0 {
			oi = 99
		}
		oj := markOrder[copied[j].Type]
		if oj == 0 {
			oj = 99
		}
		if oi != oj {
			return oi < oj
		}
		return copied[i].Type < copied[j].Type
	})
	return copied
}

func hasMarkType(marks []transfer.ResolvedMark, target string) bool {
	for _, m := range marks {
		if m.Type == target {
			return true
		}
	}
	return false
}

func wrapInlineCode(text string) string {
	maxRun := 0
	cur := 0
	for _, r := range text {
		if r == '`' {
			cur++
			if cur > maxRun {
				maxRun = cur
			}
		} else {
			cur = 0
		}
	}
	fence := strings.Repeat("`", maxRun+1)
	if maxRun > 0 || strings.HasPrefix(text, "`") || strings.HasSuffix(text, "`") {
		return fence + " " + text + " " + fence
	}
	return fence + text + fence
}

func codeFenceFor(code string) string {
	maxRun := 2
	cur := 0
	for _, r := range code {
		if r == '`' {
			cur++
			if cur > maxRun {
				maxRun = cur
			}
		} else {
			cur = 0
		}
	}
	return strings.Repeat("`", maxRun+1)
}

func sanitizeFenceLang(lang string) string {
	lang = strings.TrimSpace(lang)
	lang = strings.ReplaceAll(lang, "`", "")
	lang = strings.ReplaceAll(lang, "\n", "")
	lang = strings.ReplaceAll(lang, "\r", "")
	return lang
}

func prefixLines(text, prefix string) string {
	lines := strings.Split(text, "\n")
	trimmedPrefix := strings.TrimRight(prefix, " ")
	for i, l := range lines {
		if l == "" {
			lines[i] = trimmedPrefix
		} else {
			lines[i] = prefix + l
		}
	}
	return strings.Join(lines, "\n")
}

func indentContinuationLines(text, firstPrefix, contIndent string) string {
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		if i == 0 {
			lines[i] = firstPrefix + l
		} else if l != "" {
			lines[i] = contIndent + l
		}
	}
	return strings.Join(lines, "\n")
}

// indentListItemBody ensures blocks that cannot open on the list-marker line
// (GFM pipe tables, fenced code blocks, display math blocks, dividers) start
// on the next indented line under the list marker so CommonMark/GFM parses
// them as child blocks rather than plain paragraphs.
func indentListItemBody(text, firstPrefix, contIndent string) string {
	trimmed := strings.TrimLeft(text, " ")
	if strings.HasPrefix(trimmed, "|") ||
		strings.HasPrefix(trimmed, "```") ||
		strings.HasPrefix(trimmed, "~~~") ||
		strings.HasPrefix(trimmed, "$$") ||
		strings.HasPrefix(trimmed, "---") ||
		strings.HasPrefix(trimmed, "<!--") {
		lines := strings.Split(text, "\n")
		out := make([]string, 0, len(lines)+1)
		out = append(out, strings.TrimRight(firstPrefix, " "))
		for _, l := range lines {
			if l == "" {
				out = append(out, "")
			} else {
				out = append(out, contIndent+l)
			}
		}
		return strings.Join(out, "\n")
	}
	return indentContinuationLines(text, firstPrefix, contIndent)
}

func (c *renderContext) blockIDSuffix(id string) string {
	if !c.opts.IncludeBlockIDs || c.inTableCell || id == "" {
		return ""
	}
	return " <!-- id=" + id + " -->"
}

func (c *renderContext) blockIDPrefix(id string) string {
	if !c.opts.IncludeBlockIDs || c.inTableCell || id == "" {
		return ""
	}
	return "<!-- id=" + id + " -->\n"
}

func escapeBracketText(s string) string {
	s = strings.ReplaceAll(s, "[", "\\[")
	s = strings.ReplaceAll(s, "]", "\\]")
	return s
}

func escapeInlineCodeText(s string) string {
	return strings.ReplaceAll(s, "`", "'")
}

func escapeInlinePlain(s string) string {
	return escapeHTMLTagsInText(s)
}

func escapeHTMLTagsInText(s string) string {
	return htmlTagLikeRe.ReplaceAllString(s, "\\<$1")
}

func isSafeHref(href string) bool {
	if href == "" {
		return false
	}
	lower := strings.ToLower(strings.TrimSpace(href))
	return strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "http://") ||
		strings.HasPrefix(lower, "mailto:") ||
		strings.HasPrefix(lower, "#")
}

func escapeLinkDest(href string) string {
	href = strings.ReplaceAll(href, " ", "%20")
	href = strings.ReplaceAll(href, "(", "%28")
	href = strings.ReplaceAll(href, ")", "%29")
	return href
}

func githubHeadingSlug(text string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(text)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' {
			b.WriteRune(r)
			prevDash = false
		} else if unicode.IsSpace(r) || r == '-' {
			if !prevDash && b.Len() > 0 {
				b.WriteByte('-')
				prevDash = true
			}
		}
	}
	return strings.Trim(b.String(), "-")
}

func intAttrOK(attrs map[string]any, key string) (int, bool) {
	if attrs == nil {
		return 0, false
	}
	raw, exists := attrs[key]
	if !exists || raw == nil {
		return 0, false
	}
	switch v := raw.(type) {
	case int:
		return v, true
	case int64:
		return int(v), true
	case float64:
		iv := int(v)
		if float64(iv) == v {
			return iv, true
		}
	}
	return 0, false
}

func intAttr(attrs map[string]any, key string, def int) int {
	if attrs == nil {
		return def
	}
	switch v := attrs[key].(type) {
	case int:
		return v
	case int64:
		return int(v)
	case float64:
		return int(v)
	default:
		return def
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
