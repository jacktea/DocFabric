package markdown

import (
	"bytes"
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	extast "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
	"gopkg.in/yaml.v3"
)

// ResolvedLocalDrawing describes one paired .svg + .drawing.json resource
// matched inside a Markdown ZIP archive.
type ResolvedLocalDrawing struct {
	Valid            bool
	Reason           string
	SourceSvgPath    string
	SourceSchemaPath string
	Title            string
	WidthPx          int
	HeightPx         int
	SvgBytes         []byte
	SchemaBytes      []byte
}

// ImportedDrawing holds one paired drawing artifact collected during parsing,
// keyed by its deterministic placeholder drawingId until Worker/Core persists
// a real project drawingId (version: 1).
type ImportedDrawing struct {
	PlaceholderDrawingID string
	SourceSvgPath        string
	SourceSchemaPath     string
	Title                string
	WidthPx              int
	HeightPx             int
	SvgBytes             []byte
	SchemaBytes          []byte
}

// ParseOptions configures single-document or archive-member Markdown parsing.
type ParseOptions struct {
	// FileName is used as a fallback for suggestedTitle when frontmatter title
	// and a single leading top-level H1 heading are absent.
	FileName string
	// EntryPath is recorded on ImportWarning.path (e.g. "Guide/Guide.md").
	EntryPath string
	// ResolveLocalDrawing optionally resolves paired .svg + .drawing.json
	// drawing resources before falling back to ResolveLocalImage.
	ResolveLocalDrawing func(rawDest string) (ResolvedLocalDrawing, bool)
	// ResolveLocalImage resolves relative image references (used by ZIP archive
	// parser). When nil, local relative images are recorded as unresolved-bytes
	// placeholders with an image_unavailable warning.
	ResolveLocalImage func(rawDest string) (resolvedSourceRef string, data []byte, mediaType string, ok bool)
	// ResolveLocalImageMeta resolves relative image metadata without buffering
	// image bytes in memory during streaming archive preflight/import.
	ResolveLocalImageMeta func(rawDest string) (resolvedSourceRef string, byteSize int, mediaType string, ok bool)
	// DeferLinks leaves relative/anchor links as internal __pendingLink marks so
	// ParseArchive can resolve them in Phase 2 across all documents.
	DeferLinks bool
}

// ParsedDocument holds the parsed KDoc V1 body and import metadata for one
// Markdown document.
type ParsedDocument struct {
	SuggestedTitle string
	// ExplicitTitle holds the document title when explicitly supplied by YAML
	// frontmatter (`title:`) or a single leading top-level H1 heading, and is
	// empty when SuggestedTitle fell back to opts.FileName / default.
	ExplicitTitle      string
	Body               map[string]any
	Images             []transfer.ImportImageRef
	ImageBytes         map[string][]byte // placeholderAssetId -> raw image bytes (when available)
	Drawings           []ImportedDrawing
	Warnings           []transfer.ImportWarning
	LinkStats          transfer.ImportLinkStats
	HeadingSlugToBlock map[string]string // github slug (and blockId) -> blockId
	SourceSHA256       string
	ByteSize           int
}

var (
	htmlCommentRe         = regexp.MustCompile(`(?s)<!--.*?-->`)
	htmlScriptBlockRe     = regexp.MustCompile(`(?is)<\s*script\b[^>]*>.*?<\s*/\s*script\s*>|<\s*style\b[^>]*>.*?<\s*/\s*style\s*>|<\s*iframe\b[^>]*>.*?<\s*/\s*iframe\s*>|<\s*object\b[^>]*>.*?<\s*/\s*object\s*>|<\s*embed\b[^>]*>.*?<\s*/\s*embed\s*>`)
	htmlTagStripRe        = regexp.MustCompile(`(?s)<[^>]*>`)
	brTagRe               = regexp.MustCompile(`(?i)^<\s*br\s*/?\s*>$`)
	alertPrefixRe         = regexp.MustCompile(`(?i)^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+|$)`)
	columnsOpenRe         = regexp.MustCompile(`^\s*:::\s*columns(?:\{([^}]*)\})?\s*$`)
	columnOpenRe          = regexp.MustCompile(`^\s*:::\s*column(?:\{([^}]*)\})?\s*$`)
	headingNumberPrefixRe = regexp.MustCompile(`^\d+(?:\.\d+)*\s+`)
)

// Parse converts UTF-8 Markdown into a validated KDoc V1 document, extracting
// YAML frontmatter titles, GFM blocks/marks/alerts, math blocks/inlines,
// image placeholders, and stripping any raw HTML with structured warnings.
func Parse(raw []byte, opts ParseOptions) (*ParsedDocument, error) {
	if !utf8.Valid(raw) {
		return nil, fmt.Errorf("transfer/markdown: input is not valid UTF-8")
	}

	res := &ParsedDocument{
		ImageBytes:         make(map[string][]byte),
		HeadingSlugToBlock: make(map[string]string),
		SourceSHA256:       transfer.SHA256Hex(raw),
		ByteSize:           len(raw),
	}

	normalized := normalizeMarkdownNewlines(raw)
	fmTitle, bodySrc, hadFM := extractYAMLFrontmatter(normalized)
	if hadFM {
		res.addWarning(
			transfer.ImportWarningFrontMatterRemoved,
			"YAML frontmatter was removed during import",
			opts.EntryPath,
		)
	}

	source := []byte(bodySrc)
	mdParser := newMarkdownParser()
	docNode := mdParser.Parse(text.NewReader(source))

	builder := &kdocBuilder{
		source:           source,
		opts:             opts,
		doc:              res,
		ids:              transfer.NewBlockIDAllocator(),
		seenImgByKey:     make(map[string]int),
		seenDrawingByKey: make(map[string]bool),
		headingSlugSeen:  make(map[string]int),
	}

	blocks := builder.convertContainerBlocks(docNode)
	res.Body = map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": blocks,
	}
	normStats := transfer.NormalizeKDocNesting(res.Body, builder.ids)
	if normStats.FlattenedNestedTables > 0 {
		res.addWarning(
			transfer.ImportWarningTableMergedCellsFlattened,
			"nested table was flattened to satisfy KDoc nesting rules",
			opts.EntryPath,
		)
	}
	if normStats.FlattenedNestedTabs > 0 || normStats.FlattenedNestedColumns > 0 || normStats.FlattenedColumnsInTable > 0 || normStats.FlattenedOverDepth > 0 {
		res.addWarning(
			transfer.ImportWarningStyleIgnored,
			"overly deep nested containers were flattened to satisfy KDoc nesting rules",
			opts.EntryPath,
		)
	}
	// An empty heading, paragraph or list item carries no inline nodes: keep the
	// JSON form an array (`content: []`) instead of `null`.
	transfer.NormalizeKDocArrays(res.Body)
	ensureContiguousDocumentLinkOccurrences(res.Body, builder.ids)

	if !opts.DeferLinks {
		resolveSingleDocLinks(res, opts.EntryPath)
		if err := transfer.ValidateKDocBody(res.Body); err != nil {
			return nil, err
		}
	}

	explicitTitle := strings.TrimSpace(fmTitle)
	if explicitTitle == "" && builder.topLevelH1Count == 1 && builder.leadingTopLevelH1 != "" {
		explicitTitle = builder.leadingTopLevelH1
	}
	if explicitTitle != "" {
		res.ExplicitTitle = transfer.ClampTitle(explicitTitle, "")
	}

	title := res.ExplicitTitle
	if title == "" && opts.FileName != "" {
		title = transfer.TitleFromFilename(opts.FileName)
	}
	res.SuggestedTitle = transfer.ClampTitle(title, "Untitled Document")

	return res, nil
}

// ParseBlocks parses a Markdown fragment into normalized, uniquely-ID'd KDoc
// blocks suitable for passing directly to kdoc.ApplyBlockOps.
func ParseBlocks(src string) ([]kdoc.Block, error) {
	parsed, err := Parse([]byte(src), ParseOptions{})
	if err != nil {
		return nil, err
	}
	rawBlocks, _ := parsed.Body["content"].([]any)
	out := make([]kdoc.Block, 0, len(rawBlocks))
	for _, raw := range rawBlocks {
		if blk, ok := raw.(map[string]any); ok {
			out = append(out, blk)
		}
	}
	return out, nil
}

func (d *ParsedDocument) addWarning(code transfer.ImportWarningCode, message, entryPath string) {
	if len(d.Warnings) >= transfer.MaxImportWarnings {
		return
	}
	d.Warnings = append(d.Warnings, transfer.NewImportWarning(code, message, entryPath))
}

func normalizeMarkdownNewlines(raw []byte) string {
	s := strings.TrimPrefix(string(raw), "\xEF\xBB\xBF")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return s
}

func extractYAMLFrontmatter(src string) (title string, body string, found bool) {
	if !strings.HasPrefix(src, "---\n") {
		return "", src, false
	}
	lines := strings.Split(src, "\n")
	endIdx := -1
	for i := 1; i < len(lines); i++ {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed == "---" || trimmed == "..." {
			endIdx = i
			break
		}
	}
	if endIdx <= 1 {
		return "", src, false
	}
	fmRaw := strings.Join(lines[1:endIdx], "\n")
	var meta map[string]any
	if err := yaml.Unmarshal([]byte(fmRaw), &meta); err != nil || len(meta) == 0 {
		return "", src, false
	}
	if t, ok := meta["title"].(string); ok {
		title = strings.TrimSpace(t)
	}
	rest := strings.Join(lines[endIdx+1:], "\n")
	rest = strings.TrimLeft(rest, "\n")
	return title, rest, true
}

func newMarkdownParser() parser.Parser {
	md := goldmark.New(
		goldmark.WithExtensions(extension.GFM),
		goldmark.WithParserOptions(
			parser.WithBlockParsers(
				util.Prioritized(&columnsBlockParser{}, 740),
				util.Prioritized(&columnBlockParser{}, 745),
				util.Prioritized(&mathBlockParser{}, 750),
			),
			parser.WithInlineParsers(
				util.Prioritized(&inlineMathParser{}, 190),
				util.Prioritized(&highlightInlineParser{}, 490),
			),
		),
	)
	return md.Parser()
}

// --- Custom goldmark AST nodes & parsers (columns, mathBlock, inlineMath, highlight) ---

var (
	kindColumnsBlock = ast.NewNodeKind("KDocColumnsBlock")
	kindColumnBlock  = ast.NewNodeKind("KDocColumnBlock")
	kindMathBlock    = ast.NewNodeKind("KDocMathBlock")
	kindInlineMath   = ast.NewNodeKind("KDocInlineMath")
	kindHighlight    = ast.NewNodeKind("KDocHighlight")
)

type astColumnsBlock struct {
	ast.BaseBlock
	Gap    int
	HasGap bool
}

func (n *astColumnsBlock) Kind() ast.NodeKind { return kindColumnsBlock }
func (n *astColumnsBlock) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{"Gap": strconv.Itoa(n.Gap)}, nil)
}

type astColumnBlock struct {
	ast.BaseBlock
	Width    int
	HasWidth bool
}

func (n *astColumnBlock) Kind() ast.NodeKind { return kindColumnBlock }
func (n *astColumnBlock) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{"Width": strconv.Itoa(n.Width)}, nil)
}

func parseDirectiveIntAttrs(raw string) map[string]int {
	attrs := make(map[string]int)
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return unicode.IsSpace(r) || r == ',' || r == ';'
	})
	for _, field := range fields {
		k, v, ok := strings.Cut(field, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		if n, err := strconv.Atoi(v); err == nil {
			attrs[strings.ToLower(k)] = n
		}
	}
	return attrs
}

func hasOpenNestedFenceOrColumn(pc parser.Context, self ast.Node) bool {
	if pc == nil {
		return false
	}
	seenSelf := false
	for _, ob := range pc.OpenedBlocks() {
		n := ob.Node
		if !seenSelf {
			if n == self {
				seenSelf = true
			}
			continue
		}
		switch n.(type) {
		case *astColumnsBlock, *astColumnBlock, *ast.FencedCodeBlock, *astMathBlock:
			return true
		}
	}
	return false
}

type columnsBlockParser struct{}

func (p *columnsBlockParser) Trigger() []byte { return []byte{':'} }

func (p *columnsBlockParser) Open(_ ast.Node, reader text.Reader, _ parser.Context) (ast.Node, parser.State) {
	line, segment := reader.PeekLine()
	trimmed := strings.TrimRight(string(line), "\r\n")
	m := columnsOpenRe.FindStringSubmatch(trimmed)
	if m == nil {
		return nil, parser.NoChildren
	}
	node := &astColumnsBlock{}
	if attrs := parseDirectiveIntAttrs(m[1]); len(attrs) > 0 {
		if gap, ok := attrs["gap"]; ok && gap >= 0 && gap <= 64 {
			node.Gap = gap
			node.HasGap = true
		}
	}
	newline := 0
	if len(line) > 0 && line[len(line)-1] == '\n' {
		newline = 1
	}
	reader.Advance(segment.Len() - newline)
	return node, parser.HasChildren
}

func (p *columnsBlockParser) Continue(node ast.Node, reader text.Reader, pc parser.Context) parser.State {
	if hasOpenNestedFenceOrColumn(pc, node) {
		return parser.Continue | parser.HasChildren
	}
	line, segment := reader.PeekLine()
	if bytes.Equal(bytes.TrimSpace(line), []byte(":::")) {
		newline := 0
		if len(line) > 0 && line[len(line)-1] == '\n' {
			newline = 1
		}
		reader.Advance(segment.Len() - newline)
		return parser.Close
	}
	return parser.Continue | parser.HasChildren
}

func (p *columnsBlockParser) Close(_ ast.Node, _ text.Reader, _ parser.Context) {}
func (p *columnsBlockParser) CanInterruptParagraph() bool                       { return true }
func (p *columnsBlockParser) CanAcceptIndentedLine() bool                       { return false }

type columnBlockParser struct{}

func (p *columnBlockParser) Trigger() []byte { return []byte{':'} }

func (p *columnBlockParser) Open(_ ast.Node, reader text.Reader, _ parser.Context) (ast.Node, parser.State) {
	line, segment := reader.PeekLine()
	trimmed := strings.TrimRight(string(line), "\r\n")
	m := columnOpenRe.FindStringSubmatch(trimmed)
	if m == nil {
		return nil, parser.NoChildren
	}
	node := &astColumnBlock{}
	if attrs := parseDirectiveIntAttrs(m[1]); len(attrs) > 0 {
		if width, ok := attrs["width"]; ok && width >= 10 && width <= 90 {
			node.Width = width
			node.HasWidth = true
		}
	}
	newline := 0
	if len(line) > 0 && line[len(line)-1] == '\n' {
		newline = 1
	}
	reader.Advance(segment.Len() - newline)
	return node, parser.HasChildren
}

func (p *columnBlockParser) Continue(node ast.Node, reader text.Reader, pc parser.Context) parser.State {
	if hasOpenNestedFenceOrColumn(pc, node) {
		return parser.Continue | parser.HasChildren
	}
	line, segment := reader.PeekLine()
	if bytes.Equal(bytes.TrimSpace(line), []byte(":::")) {
		newline := 0
		if len(line) > 0 && line[len(line)-1] == '\n' {
			newline = 1
		}
		reader.Advance(segment.Len() - newline)
		return parser.Close
	}
	return parser.Continue | parser.HasChildren
}

func (p *columnBlockParser) Close(_ ast.Node, _ text.Reader, _ parser.Context) {}
func (p *columnBlockParser) CanInterruptParagraph() bool                       { return true }
func (p *columnBlockParser) CanAcceptIndentedLine() bool                       { return false }

type astMathBlock struct {
	ast.BaseBlock
	Latex    string
	rawLines []string
	closed   bool
}

func (n *astMathBlock) Kind() ast.NodeKind { return kindMathBlock }
func (n *astMathBlock) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{"Latex": n.Latex}, nil)
}

type astInlineMath struct {
	ast.BaseInline
	Latex string
}

func (n *astInlineMath) Kind() ast.NodeKind { return kindInlineMath }
func (n *astInlineMath) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, map[string]string{"Latex": n.Latex}, nil)
}

type astHighlight struct {
	ast.BaseInline
}

func (n *astHighlight) Kind() ast.NodeKind { return kindHighlight }
func (n *astHighlight) Dump(source []byte, level int) {
	ast.DumpHelper(n, source, level, nil, nil)
}

type mathBlockParser struct{}

func (p *mathBlockParser) Trigger() []byte { return []byte{'$'} }

func (p *mathBlockParser) Open(_ ast.Node, reader text.Reader, _ parser.Context) (ast.Node, parser.State) {
	line, _ := reader.PeekLine()
	trimmedLeft := bytes.TrimLeft(line, " ")
	indent := len(line) - len(trimmedLeft)
	if indent > 3 || !bytes.HasPrefix(trimmedLeft, []byte("$$")) {
		return nil, parser.NoChildren
	}
	afterOpen := bytes.TrimSpace(trimmedLeft[2:])
	// Single-line $$ formula $$: goldmark advances past this line after Open returns.
	if len(afterOpen) > 0 && bytes.HasSuffix(afterOpen, []byte("$$")) && len(afterOpen) >= 2 {
		inner := strings.TrimSpace(string(afterOpen[:len(afterOpen)-2]))
		return &astMathBlock{Latex: inner, closed: true}, parser.NoChildren
	}
	// Only open multi-line mathBlock if nothing non-whitespace follows opening $$.
	if len(afterOpen) > 0 {
		return nil, parser.NoChildren
	}
	return &astMathBlock{closed: false}, parser.NoChildren
}

func (p *mathBlockParser) Continue(node ast.Node, reader text.Reader, _ parser.Context) parser.State {
	mb, ok := node.(*astMathBlock)
	if !ok || mb.closed {
		return parser.Close
	}
	line, segment := reader.PeekLine()
	newline := 0
	if len(line) > 0 && line[len(line)-1] == '\n' {
		newline = 1
	}
	if bytes.Equal(bytes.TrimSpace(line), []byte("$$")) {
		mb.closed = true
		reader.Advance(segment.Len() - newline)
		return parser.Close
	}
	mb.rawLines = append(mb.rawLines, string(line))
	reader.Advance(segment.Len() - newline)
	return parser.Continue | parser.NoChildren
}

func (p *mathBlockParser) Close(node ast.Node, _ text.Reader, _ parser.Context) {
	mb, ok := node.(*astMathBlock)
	if !ok || mb.Latex != "" {
		return
	}
	mb.Latex = strings.TrimRight(strings.Join(mb.rawLines, ""), "\r\n")
}

func (p *mathBlockParser) CanInterruptParagraph() bool { return true }
func (p *mathBlockParser) CanAcceptIndentedLine() bool { return false }

type inlineMathParser struct{}

func (p *inlineMathParser) Trigger() []byte { return []byte{'$'} }

func (p *inlineMathParser) Parse(_ ast.Node, block text.Reader, _ parser.Context) ast.Node {
	line, _ := block.PeekLine()
	if len(line) < 3 || line[0] != '$' || line[1] == '$' {
		return nil
	}
	// Do not trigger if line begins with "$ " (currency/space).
	if unicode.IsSpace(rune(line[1])) {
		return nil
	}
	for i := 1; i < len(line); i++ {
		if line[i] == '\\' && i+1 < len(line) {
			i++
			continue
		}
		if line[i] == '\n' {
			return nil
		}
		if line[i] == '$' {
			if i == 1 {
				return nil
			}
			// Closing delimiter must not be preceded by whitespace if single-char safety applies,
			// and must not be followed immediately by another '$'.
			if unicode.IsSpace(rune(line[i-1])) {
				return nil
			}
			latex := strings.TrimSpace(string(line[1:i]))
			if latex == "" {
				return nil
			}
			block.Advance(i + 1)
			return &astInlineMath{Latex: latex}
		}
	}
	return nil
}

type highlightInlineParser struct{}

func (p *highlightInlineParser) Trigger() []byte { return []byte{'='} }

func (p *highlightInlineParser) Parse(parent ast.Node, block text.Reader, pc parser.Context) ast.Node {
	line, _ := block.PeekLine()
	if len(line) < 5 || line[0] != '=' || line[1] != '=' {
		return nil
	}
	// Find closing '==' on current block text.
	end := bytes.Index(line[2:], []byte("=="))
	if end <= 0 {
		return nil
	}
	inner := line[2 : 2+end]
	if len(bytes.TrimSpace(inner)) == 0 {
		return nil
	}
	node := &astHighlight{}
	node.AppendChild(node, ast.NewString(inner))
	block.Advance(2 + end + 2)
	return node
}

// --- AST -> KDoc V1 Converter ---

type drawingCommentMeta struct {
	DrawingID string `json:"drawingId"`
	Version   int64  `json:"version"`
	Title     string `json:"title"`
	Width     int    `json:"width"`
	Align     string `json:"align"`
}

var blockIDCommentRe = regexp.MustCompile(`(?s)^\s*<!--\s*id=([A-Za-z0-9][A-Za-z0-9_-]{0,127})\s*-->\s*$`)
var drawingCommentRe = regexp.MustCompile(`(?s)^\s*<!--\s*docfabric:drawing\s+(\{.*\})\s*-->\s*$`)
var headingCommentRe = regexp.MustCompile(`(?s)^\s*<!--\s*docfabric:heading\s+(\{.*\})\s*-->\s*$`)
var kdocHeadingCommentRe = regexp.MustCompile(`(?s)^\s*<!--\s*kdoc:heading\s+(.*?)\s*-->\s*$`)

func parseBlockIDComment(raw string) (string, bool) {
	m := blockIDCommentRe.FindStringSubmatch(raw)
	if len(m) != 2 {
		return "", false
	}
	id := strings.TrimSpace(m[1])
	if !transfer.IsValidKDocID(id) {
		return "", false
	}
	return id, true
}

type headingCommentMeta struct {
	Numbering      bool `json:"numbering"`
	NumberingStart int  `json:"numberingStart,omitempty"`
}

func parseDocFabricHeadingComment(raw string) (headingCommentMeta, bool) {
	var meta headingCommentMeta
	if m := headingCommentRe.FindStringSubmatch(raw); len(m) == 2 {
		if err := json.Unmarshal([]byte(m[1]), &meta); err == nil {
			return meta, true
		}
	}
	if m := kdocHeadingCommentRe.FindStringSubmatch(raw); len(m) == 2 {
		matched := false
		for _, tok := range strings.Fields(m[1]) {
			k, v, ok := strings.Cut(tok, "=")
			if !ok {
				continue
			}
			switch strings.ToLower(k) {
			case "numbering":
				if v == "true" {
					meta.Numbering = true
					matched = true
				}
			case "start":
				if n, err := strconv.Atoi(v); err == nil && n >= 1 {
					meta.NumberingStart = n
					matched = true
				}
			}
		}
		if matched {
			return meta, true
		}
	}
	return meta, false
}

func stripLeadingHeadingNumber(inlines []any) []any {
	if len(inlines) == 0 {
		return inlines
	}
	first, ok := inlines[0].(map[string]any)
	if !ok || first["type"] != "text" {
		return inlines
	}
	txt, _ := first["text"].(string)
	loc := headingNumberPrefixRe.FindStringIndex(txt)
	if loc == nil {
		return inlines
	}
	rest := txt[loc[1]:]
	out := make([]any, 0, len(inlines))
	if rest != "" {
		cloned := copyMapShallow(first)
		cloned["text"] = rest
		out = append(out, cloned)
	}
	out = append(out, inlines[1:]...)
	return out
}

func parseDocFabricDrawingComment(raw string) (drawingCommentMeta, bool) {
	var meta drawingCommentMeta
	m := drawingCommentRe.FindStringSubmatch(raw)
	if len(m) != 2 {
		return meta, false
	}
	if err := json.Unmarshal([]byte(m[1]), &meta); err != nil {
		return meta, false
	}
	return meta, true
}

type kdocBuilder struct {
	source               []byte
	opts                 ParseOptions
	doc                  *ParsedDocument
	ids                  *transfer.BlockIDAllocator
	seenImgByKey         map[string]int
	seenDrawingByKey     map[string]bool
	headingSlugSeen      map[string]int
	seenTopLevelHeading  bool
	topLevelH1Count      int
	leadingTopLevelH1    string
	pendingDrawingMeta   *drawingCommentMeta
	pendingHeadingMeta   *headingCommentMeta
	pendingBlockID       string
	pendingInlineBlockID string
	inTableCell          bool
}

func (b *kdocBuilder) takePendingBlockID() string {
	id := b.pendingBlockID
	b.pendingBlockID = ""
	return id
}

func (b *kdocBuilder) allocateBlockID(preferred ...string) string {
	for _, cand := range preferred {
		if cand != "" {
			return b.ids.ClaimBlockID(cand)
		}
	}
	return b.ids.NextBlockID()
}

type inlineMark struct {
	Type  string
	Attrs map[string]any
}

type flowPiece struct {
	isBlock bool
	block   any
	inline  map[string]any
}

func (b *kdocBuilder) convertContainerBlocks(parent ast.Node) []any {
	blocks := make([]any, 0)
	for child := parent.FirstChild(); child != nil; child = child.NextSibling() {
		blocks = append(blocks, b.convertBlock(child)...)
	}
	return blocks
}

func (b *kdocBuilder) convertBlock(node ast.Node) []any {
	switch node.(type) {
	case *ast.HTMLBlock, *ast.Paragraph, *ast.TextBlock:
	default:
		b.pendingDrawingMeta = nil
	}
	switch node.(type) {
	case *ast.HTMLBlock, *ast.Heading:
	default:
		b.pendingHeadingMeta = nil
	}
	switch n := node.(type) {
	case *ast.Heading:
		prefixID := b.takePendingBlockID()
		b.pendingInlineBlockID = ""
		level := n.Level
		if level < 1 {
			level = 1
		}
		if level > 6 {
			level = 6
		}
		inlines, trailingImgs := b.extractInlineFlow(n, nil)
		inlineID := b.pendingInlineBlockID
		b.pendingInlineBlockID = ""
		attrs := map[string]any{"level": float64(level)}
		if b.pendingHeadingMeta != nil {
			if b.pendingHeadingMeta.Numbering {
				attrs["numbering"] = true
				if b.pendingHeadingMeta.NumberingStart >= 1 {
					attrs["numberingStart"] = float64(b.pendingHeadingMeta.NumberingStart)
				}
				inlines = stripLeadingHeadingNumber(inlines)
			}
			b.pendingHeadingMeta = nil
		}
		id := b.allocateBlockID(inlineID, prefixID)
		plain := plainTextFromKDocInlines(inlines)
		if n.Parent() != nil && n.Parent().Kind() == ast.KindDocument {
			trimmed := strings.TrimSpace(plain)
			if level == 1 {
				b.topLevelH1Count++
				if !b.seenTopLevelHeading && trimmed != "" {
					b.leadingTopLevelH1 = trimmed
				}
			}
			if trimmed != "" {
				b.seenTopLevelHeading = true
			}
		}
		b.registerHeadingAnchor(id, plain)
		out := []any{
			map[string]any{
				"type":    "heading",
				"id":      id,
				"attrs":   attrs,
				"content": inlines,
			},
		}
		out = append(out, trailingImgs...)
		return out

	case *astColumnsBlock:
		colGroupID := b.takePendingBlockID()
		children := b.convertContainerBlocks(n)
		blk := map[string]any{
			"type":    "columns",
			"id":      b.allocateBlockID(colGroupID),
			"content": children,
		}
		if n.HasGap {
			blk["attrs"] = map[string]any{"gap": float64(n.Gap)}
		}
		return []any{blk}

	case *astColumnBlock:
		colID := b.takePendingBlockID()
		children := b.convertContainerBlocks(n)
		if len(children) == 0 {
			children = []any{b.emptyParagraph()}
		}
		blk := map[string]any{
			"type":    "column",
			"id":      b.allocateBlockID(colID),
			"content": children,
		}
		if n.HasWidth {
			blk["attrs"] = map[string]any{"width": float64(n.Width)}
		}
		return []any{blk}

	case *ast.Paragraph:
		return b.convertParagraphOrTextBlock(n)

	case *ast.TextBlock:
		return b.convertParagraphOrTextBlock(n)

	case *ast.Blockquote:
		return b.convertBlockquote(n)

	case *ast.FencedCodeBlock:
		prefixID := b.takePendingBlockID()
		var lang string
		if n.Info != nil {
			info := strings.TrimSpace(string(n.Info.Value(b.source)))
			if fields := strings.Fields(info); len(fields) > 0 {
				lang = fields[0]
			}
		}
		code := readNodeLines(n, b.source)
		if strings.EqualFold(lang, "mermaid") {
			return []any{b.buildMermaidBlockWithID(code, prefixID)}
		}
		return []any{b.buildCodeBlockWithID(lang, code, prefixID)}

	case *ast.CodeBlock:
		prefixID := b.takePendingBlockID()
		return []any{b.buildCodeBlockWithID("", readNodeLines(n, b.source), prefixID)}

	case *astMathBlock:
		prefixID := b.takePendingBlockID()
		latex := n.Latex
		if latex == "" && n.Lines().Len() > 0 {
			latex = strings.TrimRight(readNodeLines(n, b.source), "\n")
		}
		return []any{
			map[string]any{
				"type":  "mathBlock",
				"id":    b.allocateBlockID(prefixID),
				"attrs": map[string]any{"latex": latex},
			},
		}

	case *ast.ThematicBreak:
		prefixID := b.takePendingBlockID()
		return []any{
			map[string]any{
				"type": "divider",
				"id":   b.allocateBlockID(prefixID),
			},
		}

	case *ast.List:
		return b.convertList(n)

	case *extast.Table:
		return b.convertTable(n)

	case *ast.HTMLBlock:
		rawHTML := readNodeLines(n, b.source)
		return b.handleHTMLBlock(rawHTML)

	default:
		if n.HasChildren() {
			return b.convertContainerBlocks(n)
		}
		return nil
	}
}

func (b *kdocBuilder) buildCodeBlockWithID(lang, code, preferredID string) map[string]any {
	code = strings.TrimSuffix(code, "\n")
	attrs := map[string]any{}
	if transfer.IsValidKDocCodeLanguage(lang) {
		attrs["language"] = lang
	}
	content := make([]any, 0, 1)
	if code != "" {
		content = append(content, map[string]any{
			"type": "text",
			"text": code,
		})
	}
	return map[string]any{
		"type":    "codeBlock",
		"id":      b.allocateBlockID(preferredID),
		"attrs":   attrs,
		"content": content,
	}
}

func (b *kdocBuilder) buildMermaidBlockWithID(code, preferredID string) map[string]any {
	code = strings.TrimSuffix(code, "\n")
	return map[string]any{
		"type": "mermaidBlock",
		"id":   b.allocateBlockID(preferredID),
		"attrs": map[string]any{
			"code": code,
		},
	}
}

func (b *kdocBuilder) convertParagraphOrTextBlock(n ast.Node) []any {
	prefixID := b.takePendingBlockID()
	b.pendingInlineBlockID = ""
	pieces := b.collectFlowPieces(n, nil)
	inlineID := b.pendingInlineBlockID
	b.pendingInlineBlockID = ""
	b.pendingDrawingMeta = nil
	if len(pieces) == 0 {
		return nil
	}
	out := make([]any, 0, 1)
	usedPrefix := false
	consumePreferred := func() string {
		if usedPrefix {
			return ""
		}
		usedPrefix = true
		if inlineID != "" {
			return inlineID
		}
		return prefixID
	}
	var curInlines []any
	flushPara := func() {
		trimmed := trimWhitespaceInlines(curInlines)
		if len(trimmed) > 0 {
			out = append(out, map[string]any{
				"type":    "paragraph",
				"id":      b.allocateBlockID(consumePreferred()),
				"content": trimmed,
			})
		}
		curInlines = nil
	}
	for _, pc := range pieces {
		if pc.isBlock {
			flushPara()
			if blkMap, ok := pc.block.(map[string]any); ok && !usedPrefix && prefixID != "" && inlineID == "" {
				// Apply prefix <!-- id=... --> onto standalone image/drawing block when paragraph had no text before it.
				if curID, _ := blkMap["id"].(string); curID != "" {
					blkMap["id"] = b.ids.ClaimBlockID(prefixID)
					usedPrefix = true
				}
			}
			out = append(out, pc.block)
		} else {
			curInlines = append(curInlines, pc.inline)
		}
	}
	flushPara()
	return out
}

func (b *kdocBuilder) convertBlockquote(bq *ast.Blockquote) []any {
	prefixID := b.takePendingBlockID()
	children := b.convertContainerBlocks(bq)
	if len(children) > 0 {
		if firstPara, ok := children[0].(map[string]any); ok && firstPara["type"] == "paragraph" {
			if alertKind, updatedPara, matched := detectAndStripGFMAlert(firstPara); matched {
				if updatedPara == nil {
					children = children[1:]
				} else {
					children[0] = updatedPara
				}
				if len(children) == 0 {
					children = []any{b.emptyParagraph()}
				}
				return []any{
					map[string]any{
						"type":    "callout",
						"id":      b.allocateBlockID(prefixID),
						"attrs":   map[string]any{"kind": alertKind},
						"content": children,
					},
				}
			}
		}
	}
	if len(children) == 0 {
		children = []any{b.emptyParagraph()}
	}
	return []any{
		map[string]any{
			"type":    "blockquote",
			"id":      b.allocateBlockID(prefixID),
			"content": children,
		},
	}
}

func detectAndStripGFMAlert(para map[string]any) (kind string, updated map[string]any, matched bool) {
	inlines, _ := para["content"].([]any)
	if len(inlines) == 0 {
		return "", nil, false
	}
	first, _ := inlines[0].(map[string]any)
	if first == nil || first["type"] != "text" {
		return "", nil, false
	}
	txt, _ := first["text"].(string)
	m := alertPrefixRe.FindStringSubmatchIndex(txt)
	if m == nil {
		return "", nil, false
	}
	tag := strings.ToUpper(txt[m[2]:m[3]])
	switch tag {
	case "NOTE", "IMPORTANT":
		kind = "info"
	case "TIP":
		kind = "tip"
	case "WARNING":
		kind = "warning"
	case "CAUTION":
		kind = "danger"
	default:
		return "", nil, false
	}
	restText := txt[m[1]:]
	newInlines := make([]any, 0, len(inlines))
	if restText != "" {
		clonedFirst := copyMapShallow(first)
		clonedFirst["text"] = restText
		newInlines = append(newInlines, clonedFirst)
	}
	startIdx := 1
	// If [!NOTE] was followed immediately by hardBreak, drop that leading hardBreak.
	if restText == "" && len(inlines) > 1 {
		if nextNode, ok := inlines[1].(map[string]any); ok && nextNode["type"] == "hardBreak" {
			startIdx = 2
		}
	}
	newInlines = append(newInlines, inlines[startIdx:]...)
	if len(newInlines) == 0 {
		return kind, nil, true
	}
	clonedPara := copyMapShallow(para)
	clonedPara["content"] = newInlines
	return kind, clonedPara, true
}

func (b *kdocBuilder) convertList(list *ast.List) []any {
	listID := b.takePendingBlockID()
	isTask := false
	for item := list.FirstChild(); item != nil; item = item.NextSibling() {
		if hasTaskCheckBox(item) {
			isTask = true
			break
		}
	}
	if isTask {
		items := make([]any, 0)
		for item := list.FirstChild(); item != nil; item = item.NextSibling() {
			checked := extractTaskChecked(item)
			content := b.convertContainerBlocks(item)
			if len(content) == 0 {
				content = []any{b.emptyParagraph()}
			}
			items = append(items, map[string]any{
				"type":    "taskItem",
				"id":      b.ids.NextBlockID(),
				"attrs":   map[string]any{"checked": checked},
				"content": content,
			})
		}
		if len(items) == 0 {
			return nil
		}
		return []any{
			map[string]any{
				"type":    "taskList",
				"id":      b.allocateBlockID(listID),
				"content": items,
			},
		}
	}

	items := make([]any, 0)
	for item := list.FirstChild(); item != nil; item = item.NextSibling() {
		content := b.convertContainerBlocks(item)
		if len(content) == 0 {
			content = []any{b.emptyParagraph()}
		}
		items = append(items, map[string]any{
			"type":    "listItem",
			"id":      b.ids.NextBlockID(),
			"content": content,
		})
	}
	if len(items) == 0 {
		return nil
	}
	if list.IsOrdered() {
		start := list.Start
		if start < 1 {
			start = 1
		}
		return []any{
			map[string]any{
				"type":    "orderedList",
				"id":      b.allocateBlockID(listID),
				"attrs":   map[string]any{"start": float64(start)},
				"content": items,
			},
		}
	}
	return []any{
		map[string]any{
			"type":    "bulletList",
			"id":      b.allocateBlockID(listID),
			"content": items,
		},
	}
}

func hasTaskCheckBox(listItem ast.Node) bool {
	for child := listItem.FirstChild(); child != nil; child = child.NextSibling() {
		for gc := child.FirstChild(); gc != nil; gc = gc.NextSibling() {
			if _, ok := gc.(*extast.TaskCheckBox); ok {
				return true
			}
		}
	}
	return false
}

func extractTaskChecked(listItem ast.Node) bool {
	for child := listItem.FirstChild(); child != nil; child = child.NextSibling() {
		for gc := child.FirstChild(); gc != nil; gc = gc.NextSibling() {
			if cb, ok := gc.(*extast.TaskCheckBox); ok {
				return cb.IsChecked
			}
		}
	}
	return false
}

func (b *kdocBuilder) convertTable(tbl *extast.Table) []any {
	tableID := b.takePendingBlockID()
	rows := make([]any, 0)
	for rowNode := tbl.FirstChild(); rowNode != nil; rowNode = rowNode.NextSibling() {
		isHeader := false
		switch rowNode.(type) {
		case *extast.TableHeader:
			isHeader = true
		case *extast.TableRow:
			isHeader = false
		default:
			continue
		}
		cells := make([]any, 0)
		for cellNode := rowNode.FirstChild(); cellNode != nil; cellNode = cellNode.NextSibling() {
			cellType := "tableCell"
			if isHeader {
				cellType = "tableHeader"
			}
			b.inTableCell = true
			cellBlocks := b.convertParagraphOrTextBlock(cellNode)
			b.inTableCell = false
			if len(cellBlocks) == 0 {
				cellBlocks = []any{b.emptyParagraph()}
			}
			cells = append(cells, map[string]any{
				"type":    cellType,
				"id":      b.ids.NextBlockID(),
				"content": cellBlocks,
			})
		}
		if len(cells) == 0 {
			continue
		}
		rows = append(rows, map[string]any{
			"type":    "tableRow",
			"id":      b.ids.NextBlockID(),
			"content": cells,
		})
	}
	if len(rows) == 0 {
		return nil
	}
	return []any{
		map[string]any{
			"type":    "table",
			"id":      b.allocateBlockID(tableID),
			"content": rows,
		},
	}
}

func (b *kdocBuilder) handleHTMLBlock(rawHTML string) []any {
	if blockID, ok := parseBlockIDComment(rawHTML); ok {
		b.pendingBlockID = blockID
		return nil
	}
	if meta, ok := parseDocFabricDrawingComment(rawHTML); ok {
		b.pendingDrawingMeta = &meta
		b.pendingHeadingMeta = nil
		return nil
	}
	if hMeta, ok := parseDocFabricHeadingComment(rawHTML); ok {
		b.pendingHeadingMeta = &hMeta
		b.pendingDrawingMeta = nil
		return nil
	}
	if src, alt, ok := extractWhitelistedHTMLImageBlock(rawHTML); ok {
		prefixID := b.takePendingBlockID()
		b.pendingHeadingMeta = nil
		blk := b.handleImage(src, alt)
		if prefixID != "" {
			blk["id"] = b.ids.ClaimBlockID(prefixID)
		}
		return []any{blk}
	}
	prefixID := b.takePendingBlockID()
	b.pendingDrawingMeta = nil
	b.pendingHeadingMeta = nil
	// Always strip HTML comments and dangerous elements completely; emit html_stripped.
	b.doc.addWarning(
		transfer.ImportWarningHTMLStripped,
		"raw HTML block was stripped or converted to plain text",
		b.opts.EntryPath,
	)
	plain := stripHTMLToPlainText(rawHTML)
	if plain == "" {
		return nil
	}
	return []any{
		map[string]any{
			"type": "paragraph",
			"id":   b.allocateBlockID(prefixID),
			"content": []any{
				map[string]any{"type": "text", "text": plain},
			},
		},
	}
}

func (b *kdocBuilder) extractInlineFlow(parent ast.Node, marks []inlineMark) (inlines []any, trailingBlocks []any) {
	pieces := b.collectFlowPieces(parent, marks)
	inlines = make([]any, 0, len(pieces))
	for _, pc := range pieces {
		if pc.isBlock {
			trailingBlocks = append(trailingBlocks, pc.block)
		} else {
			inlines = append(inlines, pc.inline)
		}
	}
	inlines = trimWhitespaceInlines(inlines)
	return inlines, trailingBlocks
}

func (b *kdocBuilder) collectFlowPieces(parent ast.Node, marks []inlineMark) []flowPiece {
	var out []flowPiece
	for child := parent.FirstChild(); child != nil; child = child.NextSibling() {
		switch n := child.(type) {
		case *extast.TaskCheckBox:
			// Already captured on the enclosing taskItem.
			continue

		case *ast.Text:
			txt := string(n.Segment.Value(b.source))
			if b.inTableCell {
				txt = strings.ReplaceAll(txt, `\|`, `|`)
			}
			if txt != "" {
				out = append(out, flowPiece{inline: makeTextInline(txt, marks)})
			}
			if n.HardLineBreak() {
				out = append(out, flowPiece{inline: map[string]any{"type": "hardBreak"}})
			} else if n.SoftLineBreak() {
				out = append(out, flowPiece{inline: makeTextInline(" ", marks)})
			}

		case *ast.String:
			txt := string(n.Value)
			if txt != "" {
				out = append(out, flowPiece{inline: makeTextInline(txt, marks)})
			}

		case *ast.CodeSpan:
			txt := collectPlainText(n, b.source)
			if txt != "" {
				out = append(out, flowPiece{inline: makeTextInline(txt, appendMark(marks, inlineMark{Type: "code"}))})
			}

		case *ast.Emphasis:
			markType := "italic"
			if n.Level >= 2 {
				markType = "bold"
			}
			out = append(out, b.collectFlowPieces(n, appendMark(marks, inlineMark{Type: markType}))...)

		case *extast.Strikethrough:
			out = append(out, b.collectFlowPieces(n, appendMark(marks, inlineMark{Type: "strike"}))...)

		case *astHighlight:
			out = append(out, b.collectFlowPieces(n, appendMark(marks, inlineMark{Type: "highlight"}))...)

		case *astInlineMath:
			if n.Latex != "" {
				latex := n.Latex
				if b.inTableCell {
					latex = strings.ReplaceAll(latex, `\|`, `|`)
				}
				out = append(out, flowPiece{
					inline: map[string]any{
						"type":  "inlineMath",
						"attrs": map[string]any{"latex": latex},
					},
				})
			}

		case *ast.AutoLink:
			rawURL := string(n.URL(b.source))
			label := string(n.Label(b.source))
			if docID, blockID, isKDoc, valid := parseKDocDocURI(rawURL); isKDoc {
				if valid {
					occID := b.ids.NextOccurrenceID()
					attrs := map[string]any{
						"occurrenceId": occID,
						"documentId":   docID,
					}
					if blockID != "" {
						attrs["blockId"] = blockID
					}
					m := appendLinkMark(marks, inlineMark{Type: "documentLink", Attrs: attrs})
					out = append(out, flowPiece{inline: makeTextInline(label, m)})
				} else {
					b.doc.addWarning(transfer.ImportWarningLinkTargetUnresolved, fmt.Sprintf("invalid kdoc link %q degraded to plain text", rawURL), b.opts.EntryPath)
					out = append(out, flowPiece{inline: makeTextInline(label, marks)})
				}
				continue
			}
			if n.AutoLinkType == ast.AutoLinkEmail && !strings.HasPrefix(strings.ToLower(rawURL), "mailto:") {
				rawURL = "mailto:" + rawURL
			}
			if label == "" {
				label = rawURL
			}
			if transfer.IsSafeKDocLinkHref(rawURL) {
				b.doc.LinkStats.External++
				m := appendLinkMark(marks, inlineMark{Type: "link", Attrs: map[string]any{"href": rawURL}})
				out = append(out, flowPiece{inline: makeTextInline(label, m)})
			} else {
				b.doc.addWarning(transfer.ImportWarningLinkTargetUnresolved, fmt.Sprintf("unsafe auto-link %q degraded to plain text", rawURL), b.opts.EntryPath)
				out = append(out, flowPiece{inline: makeTextInline(label, marks)})
			}

		case *ast.Link:
			dest := strings.TrimSpace(string(n.Destination))
			lowerDest := strings.ToLower(dest)
			if docID, blockID, isKDoc, valid := parseKDocDocURI(dest); isKDoc {
				if valid {
					occID := b.ids.NextOccurrenceID()
					attrs := map[string]any{
						"occurrenceId": occID,
						"documentId":   docID,
					}
					if blockID != "" {
						attrs["blockId"] = blockID
					}
					m := appendLinkMark(marks, inlineMark{Type: "documentLink", Attrs: attrs})
					out = append(out, b.collectFlowPieces(n, m)...)
				} else {
					b.doc.addWarning(transfer.ImportWarningLinkTargetUnresolved, fmt.Sprintf("invalid kdoc link %q degraded to plain text", dest), b.opts.EntryPath)
					out = append(out, b.collectFlowPieces(n, marks)...)
				}
				continue
			}
			switch {
			case strings.HasPrefix(lowerDest, "javascript:") || strings.HasPrefix(lowerDest, "data:") || strings.HasPrefix(lowerDest, "vbscript:"):
				b.doc.addWarning(transfer.ImportWarningHTMLStripped, fmt.Sprintf("unsafe link scheme in %q stripped to plain text", dest), b.opts.EntryPath)
				out = append(out, b.collectFlowPieces(n, marks)...)
			case strings.HasPrefix(lowerDest, "http://") || strings.HasPrefix(lowerDest, "https://") || strings.HasPrefix(lowerDest, "mailto:"):
				if transfer.IsSafeKDocLinkHref(dest) {
					b.doc.LinkStats.External++
					m := appendLinkMark(marks, inlineMark{Type: "link", Attrs: map[string]any{"href": dest}})
					out = append(out, b.collectFlowPieces(n, m)...)
				} else {
					b.doc.addWarning(transfer.ImportWarningLinkTargetUnresolved, fmt.Sprintf("external link %q contains invalid characters and degraded to plain text", dest), b.opts.EntryPath)
					out = append(out, b.collectFlowPieces(n, marks)...)
				}
			default:
				// Relative link or #anchor: attach deferred pendingLink mark for Phase 2.
				occID := b.ids.NextOccurrenceID()
				m := appendLinkMark(marks, inlineMark{
					Type: "__pendingLink",
					Attrs: map[string]any{
						"occurrenceId": occID,
						"rawHref":      dest,
					},
				})
				out = append(out, b.collectFlowPieces(n, m)...)
			}

		case *ast.Image:
			dest := strings.TrimSpace(string(n.Destination))
			alt := strings.TrimSpace(collectPlainText(n, b.source))
			if b.inTableCell {
				alt = strings.ReplaceAll(alt, `\|`, `|`)
			}
			imgBlock := b.handleImage(dest, alt)
			out = append(out, flowPiece{isBlock: true, block: imgBlock})

		case *ast.RawHTML:
			raw := string(n.Segments.Value(b.source))
			if blockID, ok := parseBlockIDComment(raw); ok {
				b.pendingInlineBlockID = blockID
				if len(out) > 0 && !out[len(out)-1].isBlock && out[len(out)-1].inline["type"] == "text" {
					if txt, _ := out[len(out)-1].inline["text"].(string); strings.HasSuffix(txt, " ") {
						trimmed := txt[:len(txt)-1]
						if trimmed == "" {
							out = out[:len(out)-1]
						} else {
							out[len(out)-1].inline["text"] = trimmed
						}
					}
				}
				continue
			}
			if meta, ok := parseDocFabricDrawingComment(raw); ok {
				b.pendingDrawingMeta = &meta
				continue
			}
			if brTagRe.MatchString(strings.TrimSpace(raw)) {
				out = append(out, flowPiece{inline: map[string]any{"type": "hardBreak"}})
				continue
			}
			if src, alt, ok := extractWhitelistedHTMLImageInline(raw); ok {
				if b.inTableCell {
					alt = strings.ReplaceAll(alt, `\|`, `|`)
				}
				imgBlock := b.handleImage(src, alt)
				out = append(out, flowPiece{isBlock: true, block: imgBlock})
				continue
			}
			b.doc.addWarning(
				transfer.ImportWarningHTMLStripped,
				"inline raw HTML tag was stripped",
				b.opts.EntryPath,
			)
			plain := stripHTMLToPlainText(raw)
			if plain != "" {
				out = append(out, flowPiece{inline: makeTextInline(plain, marks)})
			}

		default:
			if n.HasChildren() {
				out = append(out, b.collectFlowPieces(n, marks)...)
			}
		}
	}
	return out
}

const (
	kdocURISchemePrefix     = "kdoc://"
	kdocDocURIPrefix        = "kdoc://doc/"
	kdocAssetURIPrefix      = "kdoc://asset/"
	docfabricURIScheme      = "docfabric://"
	docfabricAssetURIPrefix = "docfabric://asset/"
)

// parseKDocDocURI validates kdoc://doc/<doc_id>[#<block_id>] URIs so callers
// never leak kdoc:// destinations into ordinary link.attrs.href.
func parseKDocDocURI(dest string) (docID, blockID string, isKDocScheme bool, valid bool) {
	trimmed := strings.TrimSpace(dest)
	lower := strings.ToLower(trimmed)
	if !strings.HasPrefix(lower, kdocURISchemePrefix) {
		return "", "", false, false
	}
	if !strings.HasPrefix(lower, kdocDocURIPrefix) {
		return "", "", true, false
	}
	rest := trimmed[len(kdocDocURIPrefix):]
	rawDocID, rawBlockID, hasFrag := strings.Cut(rest, "#")
	if !transfer.IsValidKDocID(rawDocID) {
		return "", "", true, false
	}
	if hasFrag {
		if rawBlockID == "" || !transfer.IsValidKDocID(rawBlockID) {
			return "", "", true, false
		}
		return rawDocID, rawBlockID, true, true
	}
	return rawDocID, "", true, true
}

func (b *kdocBuilder) handleImage(dest, alt string) map[string]any {
	meta := b.pendingDrawingMeta
	b.pendingDrawingMeta = nil

	dest = strings.TrimSpace(dest)
	if !isSafeHTMLImageSrc(dest) {
		b.doc.addWarning(transfer.ImportWarningImageUnavailable, "unsupported or empty image source degraded to text", b.opts.EntryPath)
		return b.unavailableImageParagraph(alt)
	}

	lower := strings.ToLower(dest)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		if len(dest) > 2048 {
			b.doc.addWarning(transfer.ImportWarningImageUnavailable, "external image URL exceeds maximum length", b.opts.EntryPath)
			return b.unavailableImageParagraph(alt)
		}
		placeholder := b.recordImageRef(transfer.ImportImageKindExternal, dest, alt, "", 0, nil)
		return b.makeImageBlock(placeholder, alt)
	}

	if strings.HasPrefix(lower, kdocAssetURIPrefix) || strings.HasPrefix(lower, docfabricAssetURIPrefix) {
		prefix := docfabricAssetURIPrefix
		if strings.HasPrefix(lower, kdocAssetURIPrefix) {
			prefix = kdocAssetURIPrefix
		}
		assetID := strings.TrimSpace(dest[len(prefix):])
		if !transfer.IsValidKDocID(assetID) {
			b.doc.addWarning(
				transfer.ImportWarningImageUnavailable,
				fmt.Sprintf("invalid asset reference %q degraded to text", dest),
				b.opts.EntryPath,
			)
			return b.unavailableImageParagraph(alt)
		}
		canonicalRef := prefix + assetID
		b.recordDirectAssetRef(canonicalRef, assetID, alt)
		return b.makeImageBlock(assetID, alt)
	}
	if strings.HasPrefix(lower, kdocURISchemePrefix) || strings.HasPrefix(lower, docfabricURIScheme) {
		b.doc.addWarning(
			transfer.ImportWarningImageUnavailable,
			fmt.Sprintf("unsupported asset URI %q degraded to text", dest),
			b.opts.EntryPath,
		)
		return b.unavailableImageParagraph(alt)
	}

	unescapedDest, hasUnescaped := unescapeLocalImagePath(dest)

	if b.opts.ResolveLocalDrawing != nil {
		if drw, matched := b.opts.ResolveLocalDrawing(dest); matched {
			return b.handleResolvedDrawing(drw, alt, meta)
		}
		if hasUnescaped {
			if drw, matched := b.opts.ResolveLocalDrawing(unescapedDest); matched {
				return b.handleResolvedDrawing(drw, alt, meta)
			}
		}
	}

	// Local relative image path (metadata-only streaming mode).
	if b.opts.ResolveLocalImageMeta != nil {
		resolvedRef, byteSize, mediaType, ok := b.opts.ResolveLocalImageMeta(dest)
		if !ok && hasUnescaped {
			resolvedRef, byteSize, mediaType, ok = b.opts.ResolveLocalImageMeta(unescapedDest)
		}
		if !ok || !transfer.SupportedImportImageMediaTypes[mediaType] || byteSize <= 0 {
			b.doc.addWarning(
				transfer.ImportWarningImageUnavailable,
				fmt.Sprintf("referenced local image %q was missing or unsupported", dest),
				b.opts.EntryPath,
			)
			return b.unavailableImageParagraph(alt)
		}
		placeholder := b.recordImageRef(transfer.ImportImageKindLocal, resolvedRef, alt, mediaType, byteSize, nil)
		return b.makeImageBlock(placeholder, alt)
	}

	// Local relative image path.
	if b.opts.ResolveLocalImage != nil {
		resolvedRef, data, mediaType, ok := b.opts.ResolveLocalImage(dest)
		if !ok && hasUnescaped {
			resolvedRef, data, mediaType, ok = b.opts.ResolveLocalImage(unescapedDest)
		}
		if !ok || !transfer.SupportedImportImageMediaTypes[mediaType] || len(data) == 0 {
			b.doc.addWarning(
				transfer.ImportWarningImageUnavailable,
				fmt.Sprintf("referenced local image %q was missing or unsupported", dest),
				b.opts.EntryPath,
			)
			return b.unavailableImageParagraph(alt)
		}
		placeholder := b.recordImageRef(transfer.ImportImageKindLocal, resolvedRef, alt, mediaType, len(data), data)
		return b.makeImageBlock(placeholder, alt)
	}

	// Standalone single-file Markdown upload: keep placeholder ref + warn that local bytes are absent.
	sourceRef := dest
	if hasUnescaped {
		sourceRef = unescapedDest
	}
	b.doc.addWarning(
		transfer.ImportWarningImageUnavailable,
		fmt.Sprintf("local relative image %q has no file bytes in single-file Markdown upload", sourceRef),
		b.opts.EntryPath,
	)
	placeholder := b.recordImageRef(transfer.ImportImageKindLocal, sourceRef, alt, "", 0, nil)
	return b.makeImageBlock(placeholder, alt)
}

func extractWhitelistedHTMLImageBlock(rawHTML string) (src, alt string, ok bool) {
	i := 0
	n := len(rawHTML)
	seenImg := false
	for i < n {
		for i < n {
			r, size := utf8.DecodeRuneInString(rawHTML[i:])
			if !unicode.IsSpace(r) {
				break
			}
			i += size
		}
		if i >= n {
			break
		}
		if rawHTML[i] != '<' {
			return "", "", false
		}
		tagEnd, validTag := scanHTMLTagEnd(rawHTML, i)
		if !validTag {
			return "", "", false
		}
		tag := rawHTML[i:tagEnd]
		i = tagEnd

		if brTagRe.MatchString(tag) {
			continue
		}
		imgSrc, imgAlt, isImg := parseSingleImgTag(tag)
		if !isImg || seenImg {
			return "", "", false
		}
		src = imgSrc
		alt = imgAlt
		seenImg = true
	}
	if !seenImg {
		return "", "", false
	}
	return src, alt, true
}

func extractWhitelistedHTMLImageInline(rawHTML string) (src, alt string, ok bool) {
	trimmed := strings.TrimSpace(rawHTML)
	if len(trimmed) < 5 || trimmed[0] != '<' {
		return "", "", false
	}
	tagEnd, validTag := scanHTMLTagEnd(trimmed, 0)
	if !validTag || tagEnd != len(trimmed) {
		return "", "", false
	}
	return parseSingleImgTag(trimmed)
}

func scanHTMLTagEnd(s string, start int) (int, bool) {
	if start < 0 || start >= len(s) || s[start] != '<' {
		return 0, false
	}
	var quote byte
	for i := start + 1; i < len(s); i++ {
		ch := s[i]
		if quote != 0 {
			if ch == quote {
				quote = 0
			}
			continue
		}
		switch ch {
		case '"', '\'':
			quote = ch
		case '<':
			return 0, false
		case '>':
			return i + 1, true
		}
	}
	return 0, false
}

func parseSingleImgTag(rawTag string) (src, alt string, ok bool) {
	trimmed := strings.TrimSpace(rawTag)
	if len(trimmed) < 5 || trimmed[0] != '<' || trimmed[len(trimmed)-1] != '>' {
		return "", "", false
	}
	inner := trimmed[1 : len(trimmed)-1]
	if len(inner) < 3 || !strings.EqualFold(inner[:3], "img") {
		return "", "", false
	}
	i := 3
	if i < len(inner) && !isHTMLSpace(inner[i]) && inner[i] != '/' {
		return "", "", false
	}

	var hasSrc, hasAlt bool
	for i < len(inner) {
		for i < len(inner) && isHTMLSpace(inner[i]) {
			i++
		}
		if i >= len(inner) {
			break
		}
		if inner[i] == '/' {
			i++
			for i < len(inner) && isHTMLSpace(inner[i]) {
				i++
			}
			if i != len(inner) {
				return "", "", false
			}
			break
		}

		nameStart := i
		for i < len(inner) && !isHTMLSpace(inner[i]) && inner[i] != '=' && inner[i] != '/' {
			if inner[i] == '"' || inner[i] == '\'' || inner[i] == '<' {
				return "", "", false
			}
			i++
		}
		attrName := strings.ToLower(inner[nameStart:i])
		if attrName == "" {
			return "", "", false
		}

		for i < len(inner) && isHTMLSpace(inner[i]) {
			i++
		}

		attrVal := ""
		if i < len(inner) && inner[i] == '=' {
			i++
			for i < len(inner) && isHTMLSpace(inner[i]) {
				i++
			}
			if i >= len(inner) {
				return "", "", false
			}
			switch inner[i] {
			case '"', '\'':
				q := inner[i]
				i++
				valStart := i
				for i < len(inner) && inner[i] != q {
					i++
				}
				if i >= len(inner) {
					return "", "", false
				}
				attrVal = inner[valStart:i]
				i++
			default:
				valStart := i
				for i < len(inner) && !isHTMLSpace(inner[i]) {
					if inner[i] == '"' || inner[i] == '\'' || inner[i] == '=' || inner[i] == '<' || inner[i] == '`' {
						return "", "", false
					}
					i++
				}
				attrVal = inner[valStart:i]
				if attrVal == "" {
					return "", "", false
				}
			}
		}

		switch attrName {
		case "src":
			if !hasSrc {
				src = strings.TrimSpace(html.UnescapeString(attrVal))
				hasSrc = true
			}
		case "alt":
			if !hasAlt {
				alt = strings.TrimSpace(html.UnescapeString(attrVal))
				hasAlt = true
			}
		}
	}

	if !hasSrc || !isSafeHTMLImageSrc(src) {
		return "", "", false
	}
	return src, alt, true
}

func isHTMLSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r' || b == '\f'
}

func isSafeHTMLImageSrc(src string) bool {
	if src == "" || strings.ContainsRune(src, 0) {
		return false
	}
	var norm strings.Builder
	norm.Grow(len(src))
	for _, r := range src {
		if r <= 0x20 || unicode.IsSpace(r) {
			continue
		}
		norm.WriteRune(unicode.ToLower(r))
	}
	s := norm.String()
	if s == "" {
		return false
	}
	return !strings.HasPrefix(s, "javascript:") &&
		!strings.HasPrefix(s, "data:") &&
		!strings.HasPrefix(s, "vbscript:")
}

func unescapeLocalImagePath(raw string) (string, bool) {
	if raw == "" {
		return "", false
	}
	unescaped, err := url.PathUnescape(raw)
	if err != nil || unescaped == "" || unescaped == raw {
		return raw, false
	}
	return unescaped, true
}

func (b *kdocBuilder) handleResolvedDrawing(drw ResolvedLocalDrawing, alt string, meta *drawingCommentMeta) map[string]any {
	if !drw.Valid {
		reason := strings.TrimSpace(drw.Reason)
		if reason == "" {
			reason = "paired drawing resource failed validation and was degraded"
		}
		b.doc.addWarning(transfer.ImportWarningImageUnavailable, reason, b.opts.EntryPath)
		label := strings.TrimSpace(alt)
		if label == "" && meta != nil {
			label = strings.TrimSpace(meta.Title)
		}
		if label == "" {
			label = "画板不可用"
		} else {
			label = "画板不可用: " + label
		}
		return map[string]any{
			"type": "paragraph",
			"id":   b.ids.NextBlockID(),
			"content": []any{
				map[string]any{"type": "text", "text": "[" + label + "]"},
			},
		}
	}

	title := strings.TrimSpace(alt)
	if title == "" && meta != nil {
		title = strings.TrimSpace(meta.Title)
	}
	if title == "" {
		title = strings.TrimSpace(drw.Title)
	}
	if utf8.RuneCountInString(title) > transfer.MaxDrawingTitleRunes {
		runes := []rune(title)
		title = strings.TrimSpace(string(runes[:transfer.MaxDrawingTitleRunes]))
	}

	placeholderID := transfer.DeterministicPlaceholderDrawingID(drw.SourceSvgPath)
	if !b.seenDrawingByKey[placeholderID] {
		b.seenDrawingByKey[placeholderID] = true
		b.doc.Drawings = append(b.doc.Drawings, ImportedDrawing{
			PlaceholderDrawingID: placeholderID,
			SourceSvgPath:        drw.SourceSvgPath,
			SourceSchemaPath:     drw.SourceSchemaPath,
			Title:                title,
			WidthPx:              drw.WidthPx,
			HeightPx:             drw.HeightPx,
			SvgBytes:             drw.SvgBytes,
			SchemaBytes:          drw.SchemaBytes,
		})
	}

	attrs := map[string]any{
		"drawingId": placeholderID,
		"version":   float64(1),
	}
	if title != "" {
		attrs["title"] = title
	}
	if meta != nil {
		if meta.Width >= 1 && meta.Width <= 2000 {
			attrs["width"] = float64(meta.Width)
		}
		if meta.Align == "left" || meta.Align == "center" || meta.Align == "right" {
			attrs["align"] = meta.Align
		}
	}
	return map[string]any{
		"type":  "drawingBlock",
		"id":    b.ids.NextBlockID(),
		"attrs": attrs,
	}
}

func (b *kdocBuilder) recordImageRef(
	kind transfer.ImportImageKind,
	sourceRef, altText, mediaType string,
	byteSize int,
	data []byte,
) string {
	placeholderID := transfer.DeterministicPlaceholderAssetID(kind, sourceRef)
	if len(b.doc.Images) >= transfer.MaxImportImages {
		return placeholderID
	}
	if _, exists := b.seenImgByKey[placeholderID]; exists {
		return placeholderID
	}
	ref := transfer.ImportImageRef{
		Kind:               kind,
		SourceRef:          sourceRef,
		AltText:            clampTrimmedString(altText, 2000),
		MediaType:          clampTrimmedString(mediaType, 255),
		ByteSize:           optionalIntPtr(byteSize, byteSize > 0 || len(data) > 0),
		PlaceholderAssetID: placeholderID,
	}
	b.seenImgByKey[placeholderID] = len(b.doc.Images)
	b.doc.Images = append(b.doc.Images, ref)
	if len(data) > 0 {
		b.doc.ImageBytes[placeholderID] = data
	}
	return placeholderID
}

// recordDirectAssetRef records a kdoc://asset/<id> or docfabric://asset/<id>
// reference keeping the real assetId directly on both image.attrs.assetId and
// ImportImageRef.PlaceholderAssetID so standalone SDK round-trips and server
// MCP binding both work without extra placeholder remapping.
func (b *kdocBuilder) recordDirectAssetRef(sourceRef, assetID, altText string) {
	if len(b.doc.Images) >= transfer.MaxImportImages {
		return
	}
	if _, exists := b.seenImgByKey[assetID]; exists {
		return
	}
	ref := transfer.ImportImageRef{
		Kind:               transfer.ImportImageKindLocal,
		SourceRef:          sourceRef,
		AltText:            clampTrimmedString(altText, 2000),
		PlaceholderAssetID: assetID,
	}
	b.seenImgByKey[assetID] = len(b.doc.Images)
	b.doc.Images = append(b.doc.Images, ref)
}

func (b *kdocBuilder) makeImageBlock(placeholderAssetID, altText string) map[string]any {
	attrs := map[string]any{
		"assetId": placeholderAssetID,
	}
	if altText != "" {
		attrs["altText"] = altText
	}
	return map[string]any{
		"type":  "image",
		"id":    b.ids.NextBlockID(),
		"attrs": attrs,
	}
}

func (b *kdocBuilder) unavailableImageParagraph(alt string) map[string]any {
	label := strings.TrimSpace(alt)
	if label == "" {
		label = "图片不可用"
	} else {
		label = "图片不可用: " + label
	}
	return map[string]any{
		"type": "paragraph",
		"id":   b.ids.NextBlockID(),
		"content": []any{
			map[string]any{"type": "text", "text": "[" + label + "]"},
		},
	}
}

func (b *kdocBuilder) emptyParagraph() map[string]any {
	return map[string]any{
		"type":    "paragraph",
		"id":      b.ids.NextBlockID(),
		"content": []any{},
	}
}

func (b *kdocBuilder) registerHeadingAnchor(blockID, plain string) {
	if blockID == "" {
		return
	}
	b.doc.HeadingSlugToBlock[blockID] = blockID
	slug := GithubHeadingSlug(plain)
	if slug == "" {
		return
	}
	count := b.headingSlugSeen[slug]
	b.headingSlugSeen[slug] = count + 1
	if count == 0 {
		b.doc.HeadingSlugToBlock[slug] = blockID
	} else {
		b.doc.HeadingSlugToBlock[fmt.Sprintf("%s-%d", slug, count)] = blockID
	}
}

// ensureContiguousDocumentLinkOccurrences reassigns a fresh unique
// occurrenceId whenever an existing documentLink occurrence is split across
// non-adjacent inline nodes (e.g. hardBreak/inlineMath) or repeated targets.
func ensureContiguousDocumentLinkOccurrences(body map[string]any, ids *transfer.BlockIDAllocator) {
	if body == nil || ids == nil {
		return
	}
	seen := make(map[string]bool)
	var walk func(node any)
	walk = func(node any) {
		m, ok := node.(map[string]any)
		if !ok {
			return
		}
		content, ok := m["content"].([]any)
		if !ok {
			return
		}
		prevOcc := ""
		prevTarget := ""
		for _, item := range content {
			child, ok := item.(map[string]any)
			if !ok {
				prevOcc = ""
				prevTarget = ""
				continue
			}
			if child["type"] == "text" {
				rawMarks, _ := child["marks"].([]any)
				var activeOcc, activeTarget string
				for markIdx, rm := range rawMarks {
					mm, ok := rm.(map[string]any)
					if !ok || mm["type"] != "documentLink" {
						continue
					}
					attrs, _ := mm["attrs"].(map[string]any)
					if attrs == nil {
						continue
					}
					occ, _ := attrs["occurrenceId"].(string)
					docID, _ := attrs["documentId"].(string)
					blkID, _ := attrs["blockId"].(string)
					target := docID + "#" + blkID
					if occ == "" {
						occ = ids.NextOccurrenceID()
						clonedAttrs := copyMapShallow(attrs)
						clonedAttrs["occurrenceId"] = occ
						clonedMark := copyMapShallow(mm)
						clonedMark["attrs"] = clonedAttrs
						rawMarks[markIdx] = clonedMark
					} else if seen[occ] && (prevOcc != occ || prevTarget != target) {
						occ = ids.NextOccurrenceID()
						clonedAttrs := copyMapShallow(attrs)
						clonedAttrs["occurrenceId"] = occ
						clonedMark := copyMapShallow(mm)
						clonedMark["attrs"] = clonedAttrs
						rawMarks[markIdx] = clonedMark
					}
					seen[occ] = true
					activeOcc = occ
					activeTarget = target
				}
				prevOcc = activeOcc
				prevTarget = activeTarget
				continue
			}
			prevOcc = ""
			prevTarget = ""
			walk(child)
		}
	}
	walk(body)
}

// resolveSingleDocLinks resolves #anchors and degrades relative .md links when
// parsing a standalone Markdown file without an archive.
func resolveSingleDocLinks(doc *ParsedDocument, entryPath string) {
	walkPendingLinks(doc.Body, func(rawHref, occID string) (replacement map[string]any, keep bool) {
		if strings.HasPrefix(rawHref, "#") {
			frag := strings.TrimPrefix(rawHref, "#")
			if targetID, ok := resolveAnchorSlug(doc.HeadingSlugToBlock, frag); ok {
				return map[string]any{
					"type":  "link",
					"attrs": map[string]any{"href": "#" + targetID},
				}, true
			}
			if transfer.IsSafeKDocLinkHref(rawHref) {
				return map[string]any{
					"type":  "link",
					"attrs": map[string]any{"href": rawHref},
				}, true
			}
			doc.addWarning(transfer.ImportWarningLinkTargetUnresolved, fmt.Sprintf("anchor link %q could not be resolved", rawHref), entryPath)
			return nil, false
		}
		doc.LinkStats.RelativeTotal++
		doc.LinkStats.Unresolved++
		doc.addWarning(transfer.ImportWarningLinkTargetUnresolved, fmt.Sprintf("relative link %q cannot be resolved in single-file upload", rawHref), entryPath)
		return nil, false
	})
}

// walkPendingLinks traverses a KDoc document tree and resolves all temporary
// __pendingLink marks in-place.
func walkPendingLinks(node any, resolve func(rawHref, occID string) (map[string]any, bool)) {
	m, ok := node.(map[string]any)
	if !ok {
		return
	}
	content, ok := m["content"].([]any)
	if !ok {
		return
	}
	for _, item := range content {
		child, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if child["type"] == "text" {
			rawMarks, hasMarks := child["marks"].([]any)
			if !hasMarks {
				continue
			}
			newMarks := make([]any, 0, len(rawMarks))
			for _, rm := range rawMarks {
				markMap, ok := rm.(map[string]any)
				if !ok {
					continue
				}
				if markMap["type"] == "__pendingLink" {
					attrs, _ := markMap["attrs"].(map[string]any)
					rawHref, _ := attrs["rawHref"].(string)
					occID, _ := attrs["occurrenceId"].(string)
					if replacement, keep := resolve(rawHref, occID); keep && replacement != nil {
						newMarks = append(newMarks, replacement)
					}
					continue
				}
				newMarks = append(newMarks, markMap)
			}
			if len(newMarks) == 0 {
				delete(child, "marks")
			} else {
				child["marks"] = newMarks
			}
			continue
		}
		walkPendingLinks(child, resolve)
	}
}

func resolveAnchorSlug(slugMap map[string]string, rawFrag string) (string, bool) {
	if rawFrag == "" || len(slugMap) == 0 {
		return "", false
	}
	if id, ok := slugMap[rawFrag]; ok {
		return id, true
	}
	if unescaped, err := url.PathUnescape(rawFrag); err == nil && unescaped != "" {
		if id, ok := slugMap[unescaped]; ok {
			return id, true
		}
		if id, ok := slugMap[strings.ToLower(unescaped)]; ok {
			return id, true
		}
	}
	if id, ok := slugMap[strings.ToLower(rawFrag)]; ok {
		return id, true
	}
	return "", false
}

// GithubHeadingSlug computes the deterministic GFM anchor slug matching
// pkg/transfer/markdown/export.go.
func GithubHeadingSlug(text string) string {
	return githubHeadingSlug(text)
}

func makeTextInline(txt string, marks []inlineMark) map[string]any {
	m := map[string]any{
		"type": "text",
		"text": txt,
	}
	if len(marks) > 0 {
		arr := make([]any, 0, len(marks))
		for _, mk := range marks {
			item := map[string]any{"type": mk.Type}
			if len(mk.Attrs) > 0 {
				item["attrs"] = copyMapShallow(mk.Attrs)
			}
			arr = append(arr, item)
		}
		m["marks"] = arr
	}
	return m
}

func appendMark(marks []inlineMark, extra inlineMark) []inlineMark {
	for _, existing := range marks {
		if existing.Type == extra.Type {
			return marks
		}
	}
	out := make([]inlineMark, len(marks)+1)
	copy(out, marks)
	out[len(marks)] = extra
	return out
}

func appendLinkMark(marks []inlineMark, link inlineMark) []inlineMark {
	for _, existing := range marks {
		if existing.Type == "link" || existing.Type == "__pendingLink" || existing.Type == "documentLink" {
			return marks
		}
	}
	out := make([]inlineMark, len(marks)+1)
	copy(out, marks)
	out[len(marks)] = link
	return out
}

func trimWhitespaceInlines(inlines []any) []any {
	if len(inlines) == 0 {
		return nil
	}
	out := make([]any, 0, len(inlines))
	for _, item := range inlines {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if m["type"] == "text" {
			t, _ := m["text"].(string)
			if t == "" {
				continue
			}
			if len(out) > 0 {
				if prev, ok := out[len(out)-1].(map[string]any); ok && prev["type"] == "text" && marksEqual(prev["marks"], m["marks"]) {
					prevText, _ := prev["text"].(string)
					prev["text"] = prevText + t
					continue
				}
			}
		}
		out = append(out, m)
	}
	return out
}

func marksEqual(a, b any) bool {
	if a == nil && b == nil {
		return true
	}
	ma, okA := a.([]any)
	mb, okB := b.([]any)
	if !okA || !okB || len(ma) != len(mb) {
		return false
	}
	for i := range ma {
		xa, _ := ma[i].(map[string]any)
		xb, _ := mb[i].(map[string]any)
		if xa["type"] != xb["type"] {
			return false
		}
		if fmt.Sprint(xa["attrs"]) != fmt.Sprint(xb["attrs"]) {
			return false
		}
	}
	return true
}

func collectPlainText(node ast.Node, source []byte) string {
	var b strings.Builder
	for c := node.FirstChild(); c != nil; c = c.NextSibling() {
		switch n := c.(type) {
		case *ast.Text:
			b.Write(n.Segment.Value(source))
			if n.HardLineBreak() || n.SoftLineBreak() {
				b.WriteByte(' ')
			}
		case *ast.String:
			b.Write(n.Value)
		default:
			if c.HasChildren() {
				b.WriteString(collectPlainText(c, source))
			}
		}
	}
	return b.String()
}

func plainTextFromKDocInlines(inlines []any) string {
	var b strings.Builder
	for _, item := range inlines {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		switch m["type"] {
		case "text":
			t, _ := m["text"].(string)
			b.WriteString(t)
		case "hardBreak":
			b.WriteByte(' ')
		case "inlineMath":
			if attrs, ok := m["attrs"].(map[string]any); ok {
				l, _ := attrs["latex"].(string)
				b.WriteString(l)
			}
		}
	}
	return b.String()
}

func readNodeLines(n ast.Node, source []byte) string {
	var b strings.Builder
	lines := n.Lines()
	for i := 0; i < lines.Len(); i++ {
		seg := lines.At(i)
		b.Write(seg.Value(source))
	}
	return b.String()
}

func stripHTMLToPlainText(raw string) string {
	s := htmlCommentRe.ReplaceAllString(raw, "")
	s = htmlScriptBlockRe.ReplaceAllString(s, "")
	s = htmlTagStripRe.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

func copyMapShallow(src map[string]any) map[string]any {
	dst := make(map[string]any, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

func clampTrimmedString(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if maxLen > 0 && utf8.RuneCountInString(s) > maxLen {
		count := 0
		for i := range s {
			if count == maxLen {
				s = s[:i]
				break
			}
			count++
		}
	}
	return s
}

func optionalIntPtr(v int, present bool) *int {
	if !present || v < 0 {
		return nil
	}
	cp := v
	return &cp
}
