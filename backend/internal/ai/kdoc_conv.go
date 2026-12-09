package ai

import (
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

// ConvertOptions controls deterministic conversion from model output into
// validated KDoc V1 JSON.
type ConvertOptions struct {
	// SingleSourceBlockID is preserved only when output collapses cleanly to one
	// compatible leaf block.
	SingleSourceBlockID string
	// SingleSourceBlockType optionally identifies the selected source block type
	// (for example "paragraph" or "heading") so type-changing conversions such as
	// paragraph -> steps allocate a fresh block ID.
	SingleSourceBlockType string
	// IDPrefix customizes generated node IDs; defaults to "ai_blk".
	IDPrefix string
}

// ConvertResult returns a formal KDoc V1 document plus conversion telemetry.
type ConvertResult struct {
	Document          map[string]any
	PreservedSourceID bool
	DegradedCount     int
}

var (
	kdocNodeIDRe   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	codeLangRe     = regexp.MustCompile(`^[A-Za-z0-9_+.-]{1,64}$`)
	anchorHrefRe   = regexp.MustCompile(`^#[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	dangerousOpen  = regexp.MustCompile(`(?is)<\s*(script|style|iframe|object|embed|svg|math|noscript)\b[^>]*>`)
	anyHTMLTagRe   = regexp.MustCompile(`(?s)<\s*/?[A-Za-z!][^>]*>`)
	orderedLineRe  = regexp.MustCompile(`^(\d{1,6})\.\s+(.*)$`)
	headingLineRe  = regexp.MustCompile(`^(#{1,6})\s+(.*)$`)
	fenceOpenRe    = regexp.MustCompile("^```([A-Za-z0-9_+.-]{1,64})?\\s*$")
	jsonFenceRe    = regexp.MustCompile("(?s)^\\s*```(?:json|kdoc)?\\s*\\n([\\s\\S]*?)\\n```\\s*$")
	calloutOpenRe  = regexp.MustCompile(`^:::\s*callout(?:\[([a-zA-Z]+)\]|\s+([a-zA-Z]+))?\s*$`)
	stepsOpenRe    = regexp.MustCompile(`^:::\s*steps(?:\s|\[|\{|$)`)
	stepOpenRe     = regexp.MustCompile(`^:::\s*step(?:\[([^\]]+)\]|(?:\{title="([^"]+)"\})|\s+(.+))?\s*$`)
	tabOpenRe      = regexp.MustCompile(`^:::\s*tab(?:\[([^\]]+)\]|(?:\{label="([^"]+)"\})|\s+(.+))?\s*$`)
	detailsOpenRe  = regexp.MustCompile(`^:::\s*details(?:\[([^\]]+)\]|(?:\{summary="([^"]+)"\})|\s+(.+))?\s*$`)
	columnsOpenRe  = regexp.MustCompile(`^:::\s*columns(?:\{([^}]*)\})?\s*$`)
	columnOpenRe   = regexp.MustCompile(`^:::\s*column(?:\{([^}]*)\})?\s*$`)
	blockquoteNote = regexp.MustCompile(`^\[!(NOTE|INFO|TIP|WARNING|CAUTION|DANGER)\]\s*(.*)$`)
)

// ExtractSingleSourceBlock checks whether a selected KDoc V1 document fragment
// represents exactly one valid block and returns its ID and type.
func ExtractSingleSourceBlock(selectedKdoc map[string]any) (blockID string, blockType string, ok bool) {
	if len(selectedKdoc) == 0 {
		return "", "", false
	}
	raw, err := json.Marshal(selectedKdoc)
	if err != nil {
		return "", "", false
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return "", "", false
	}
	blocks, _ := doc["content"].([]any)
	if len(blocks) != 1 {
		return "", "", false
	}
	first, _ := blocks[0].(map[string]any)
	if first == nil {
		return "", "", false
	}
	id, _ := first["id"].(string)
	t, _ := first["type"].(string)
	if !kdocNodeIDRe.MatchString(id) || t == "" {
		return "", "", false
	}
	return id, t, true
}

// ConvertAuthoringOutputToKDoc deterministically converts structured safe-block
// JSON or controlled Markdown from an LLM into a strictly validated KDoc V1 document.
// Arbitrary HTML, scripts, unsafe links, and forged entity references are stripped
// or safely degraded to plain text, and validation via kdoc.NewFormal().Validate
// is guaranteed to succeed.
func ConvertAuthoringOutputToKDoc(raw string, opts ConvertOptions) (ConvertResult, error) {
	prefix := opts.IDPrefix
	if !kdocNodeIDRe.MatchString(prefix) {
		prefix = "ai_blk"
	}
	conv := &kdocConverter{
		idPrefix: prefix,
		usedIDs:  make(map[string]struct{}),
	}

	var topBlocks []map[string]any
	trimmed := strings.TrimSpace(raw)
	if trimmed != "" {
		if structured, ok := tryParseStructuredKDoc(trimmed); ok {
			topBlocks = conv.convertStructuredTopLevel(structured)
		} else {
			lines := normalizeMarkdownLines(trimmed)
			topBlocks = conv.parseMarkdownBlocks(lines)
		}
	}

	preserved := false
	if len(topBlocks) == 1 && kdocNodeIDRe.MatchString(opts.SingleSourceBlockID) {
		if isCompatibleSingleBlockRewrite(opts.SingleSourceBlockType, stringValue(topBlocks[0]["type"])) {
			topBlocks[0]["id"] = opts.SingleSourceBlockID
			preserved = true
		}
	}

	// Reassign unique IDs across the whole tree while preserving topBlocks[0]["id"] if chosen.
	if preserved {
		conv.usedIDs[opts.SingleSourceBlockID] = struct{}{}
	}
	content := make([]any, 0, len(topBlocks))
	for i, blk := range topBlocks {
		conv.ensureUniqueIDs(blk, i == 0 && preserved)
		content = append(content, blk)
	}

	doc := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": content,
	}

	normalized, err := roundTripJSON(doc)
	if err != nil {
		return ConvertResult{}, err
	}
	docMap, _ := normalized.(map[string]any)
	verdict, issues := kdoc.NewFormal().Validate(docMap)
	if verdict != kdoc.VerdictValid {
		// Fail closed into an explicitly safe plain-text fallback rather than ever emitting invalid KDoc.
		fallback := conv.safeFallbackDocument(trimmed, prefix)
		fbNorm, fbErr := roundTripJSON(fallback)
		if fbErr != nil {
			return ConvertResult{}, fmt.Errorf("kdoc fallback marshal failed: %w", fbErr)
		}
		fbMap, _ := fbNorm.(map[string]any)
		fbVerdict, fbIssues := kdoc.NewFormal().Validate(fbMap)
		if fbVerdict != kdoc.VerdictValid {
			return ConvertResult{}, fmt.Errorf("kdoc validation failed after fallback: %v (%v)", issues, fbIssues)
		}
		return ConvertResult{
			Document:          fbMap,
			PreservedSourceID: false,
			DegradedCount:     conv.degraded + 1,
		}, nil
	}

	return ConvertResult{
		Document:          docMap,
		PreservedSourceID: preserved,
		DegradedCount:     conv.degraded,
	}, nil
}

type apiRefWhitelistConfig struct {
	apiDefinitionID   string
	allowedOperations map[string]struct{}
	referencedOrder   []string
	referencedSeen    map[string]struct{}
	warnings          []CrossEntityWarning
}

type kdocConverter struct {
	idPrefix        string
	seq             int
	usedIDs         map[string]struct{}
	degraded        int
	apiRefWhitelist *apiRefWhitelistConfig
}

func (c *kdocConverter) nextID() string {
	for {
		c.seq++
		candidate := fmt.Sprintf("%s_%d", c.idPrefix, c.seq)
		if _, exists := c.usedIDs[candidate]; !exists {
			c.usedIDs[candidate] = struct{}{}
			return candidate
		}
	}
}

func (c *kdocConverter) ensureUniqueIDs(node map[string]any, keepCurrent bool) {
	if _, hasType := node["type"]; hasType {
		// Inline nodes (text, hardBreak, inlineMath, mention) must never receive a block ID.
		t := stringValue(node["type"])
		if t != "text" && t != "hardBreak" && t != "inlineMath" && t != "mention" {
			cur, _ := node["id"].(string)
			if keepCurrent && kdocNodeIDRe.MatchString(cur) {
				c.usedIDs[cur] = struct{}{}
			} else if kdocNodeIDRe.MatchString(cur) {
				if _, exists := c.usedIDs[cur]; !exists {
					c.usedIDs[cur] = struct{}{}
				} else {
					node["id"] = c.nextID()
				}
			} else {
				node["id"] = c.nextID()
			}
		}
	}
	if children, ok := node["content"].([]any); ok {
		for _, item := range children {
			if childMap, ok := item.(map[string]any); ok {
				c.ensureUniqueIDs(childMap, false)
			}
		}
	} else if childrenMaps, ok := node["content"].([]map[string]any); ok {
		for _, childMap := range childrenMaps {
			c.ensureUniqueIDs(childMap, false)
		}
	}
}

func (c *kdocConverter) safeFallbackDocument(raw, prefix string) map[string]any {
	clean, _ := c.sanitizePlainText(raw, false)
	content := make([]any, 0, 1)
	if clean != "" {
		content = append(content, map[string]any{
			"type": "paragraph",
			"id":   prefix + "_fallback_1",
			"content": []any{
				map[string]any{"type": "text", "text": clean},
			},
		})
	}
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": content,
	}
}

func isCompatibleSingleBlockRewrite(sourceType, outType string) bool {
	if outType == "steps" || outType == "table" || outType == "tabs" || outType == "details" || outType == "columns" ||
		outType == "callout" || outType == "bulletList" || outType == "orderedList" || outType == "taskList" {
		return sourceType != "" && sourceType == outType
	}
	if sourceType == "" {
		return outType == "paragraph" || outType == "heading" || outType == "blockquote" || outType == "codeBlock"
	}
	if sourceType == outType {
		return true
	}
	return (sourceType == "paragraph" || sourceType == "heading") &&
		(outType == "paragraph" || outType == "heading")
}

func tryParseStructuredKDoc(trimmed string) (any, bool) {
	candidate := trimmed
	if m := jsonFenceRe.FindStringSubmatch(trimmed); len(m) == 2 {
		candidate = strings.TrimSpace(m[1])
	}
	if !strings.HasPrefix(candidate, "{") && !strings.HasPrefix(candidate, "[") {
		return nil, false
	}
	var parsed any
	if err := json.Unmarshal([]byte(candidate), &parsed); err != nil {
		return nil, false
	}
	return parsed, true
}

func (c *kdocConverter) convertStructuredTopLevel(parsed any) []map[string]any {
	var rawBlocks []any
	switch v := parsed.(type) {
	case []any:
		rawBlocks = v
	case map[string]any:
		switch {
		case isSlice(v["content"]):
			rawBlocks, _ = v["content"].([]any)
		case isSlice(v["blocks"]):
			rawBlocks, _ = v["blocks"].([]any)
		default:
			rawBlocks = []any{v}
		}
	default:
		c.degraded++
		return nil
	}
	return c.sanitizeBlockSlice(rawBlocks)
}

func (c *kdocConverter) sanitizeBlockSlice(rawBlocks []any) []map[string]any {
	out := make([]map[string]any, 0, len(rawBlocks))
	for _, raw := range rawBlocks {
		m, ok := raw.(map[string]any)
		if !ok {
			c.degraded++
			if s, ok := raw.(string); ok {
				if p := c.makeTextParagraph(s); p != nil {
					out = append(out, p)
				}
			}
			continue
		}
		if blk := c.sanitizeBlock(m); blk != nil {
			out = append(out, blk)
		}
	}
	return out
}

func (c *kdocConverter) sanitizeBlock(m map[string]any) map[string]any {
	t := stringValue(m["type"])
	switch t {
	case "heading":
		attrs, _ := m["attrs"].(map[string]any)
		level := intValue(attrs["level"], 2)
		if level < 1 {
			level = 1
		} else if level > 6 {
			level = 6
		}
		headingAttrs := map[string]any{"level": float64(level)}
		if align := stringValue(attrs["align"]); align == "left" || align == "center" || align == "right" || align == "justify" {
			headingAttrs["align"] = align
		}
		if indent, has := floatIntInRange(attrs["indent"], 1, 6); has {
			headingAttrs["indent"] = float64(indent)
		}
		if numbering, ok := attrs["numbering"].(bool); ok && numbering {
			headingAttrs["numbering"] = true
			if start, hasStart := floatIntInRange(attrs["numberingStart"], 1, 2_147_483_647); hasStart {
				headingAttrs["numberingStart"] = float64(start)
			}
		}
		inlines := c.sanitizeInlineSlice(m["content"], m["text"])
		return map[string]any{
			"type":    "heading",
			"id":      c.candidateID(m["id"]),
			"attrs":   headingAttrs,
			"content": inlines,
		}

	case "paragraph":
		blk := map[string]any{
			"type":    "paragraph",
			"id":      c.candidateID(m["id"]),
			"content": c.sanitizeInlineSlice(m["content"], m["text"]),
		}
		if attrs, ok := m["attrs"].(map[string]any); ok {
			pAttrs := map[string]any{}
			if align := stringValue(attrs["align"]); align == "left" || align == "center" || align == "right" || align == "justify" {
				pAttrs["align"] = align
			}
			if indent, has := floatIntInRange(attrs["indent"], 1, 6); has {
				pAttrs["indent"] = float64(indent)
			}
			if len(pAttrs) > 0 {
				blk["attrs"] = pAttrs
			}
		}
		return blk

	case "divider":
		return map[string]any{
			"type": "divider",
			"id":   c.candidateID(m["id"]),
		}

	case "codeBlock":
		attrs, _ := m["attrs"].(map[string]any)
		codeAttrs := map[string]any{}
		if lang := strings.TrimSpace(stringValue(attrs["language"])); codeLangRe.MatchString(lang) {
			codeAttrs["language"] = lang
		}
		text := c.extractCodeBlockText(m)
		content := make([]any, 0, 1)
		if text != "" {
			content = append(content, map[string]any{"type": "text", "text": text})
		}
		return map[string]any{
			"type":    "codeBlock",
			"id":      c.candidateID(m["id"]),
			"attrs":   codeAttrs,
			"content": content,
		}

	case "mathBlock":
		attrs, _ := m["attrs"].(map[string]any)
		latex := stringValue(attrs["latex"])
		mathAttrs := map[string]any{"latex": latex}
		if align := stringValue(attrs["align"]); align == "left" || align == "center" || align == "right" {
			mathAttrs["align"] = align
		}
		return map[string]any{
			"type":  "mathBlock",
			"id":    c.candidateID(m["id"]),
			"attrs": mathAttrs,
		}

	case "mermaidBlock":
		attrs, _ := m["attrs"].(map[string]any)
		code := stringValue(attrs["code"])
		mermaidAttrs := map[string]any{"code": code}
		if align := stringValue(attrs["align"]); align == "left" || align == "center" || align == "right" {
			mermaidAttrs["align"] = align
		}
		return map[string]any{
			"type":  "mermaidBlock",
			"id":    c.candidateID(m["id"]),
			"attrs": mermaidAttrs,
		}

	case "blockquote":
		children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
		if len(children) == 0 {
			return nil
		}
		return map[string]any{
			"type":    "blockquote",
			"id":      c.candidateID(m["id"]),
			"content": mapsToAny(children),
		}

	case "bulletList", "orderedList":
		items := make([]any, 0)
		for _, raw := range asAnySlice(m["content"]) {
			if item := c.sanitizeListItem(raw); item != nil {
				items = append(items, item)
			}
		}
		if len(items) == 0 {
			c.degraded++
			return nil
		}
		blk := map[string]any{
			"type":    t,
			"id":      c.candidateID(m["id"]),
			"content": items,
		}
		if t == "orderedList" {
			attrs, _ := m["attrs"].(map[string]any)
			start := intValue(attrs["start"], 1)
			if start < 1 {
				start = 1
			}
			blk["attrs"] = map[string]any{"start": float64(start)}
		}
		return blk

	case "taskList":
		items := make([]any, 0)
		for _, raw := range asAnySlice(m["content"]) {
			if item := c.sanitizeTaskItem(raw); item != nil {
				items = append(items, item)
			}
		}
		if len(items) == 0 {
			c.degraded++
			return nil
		}
		return map[string]any{
			"type":    "taskList",
			"id":      c.candidateID(m["id"]),
			"content": items,
		}

	case "callout":
		attrs, _ := m["attrs"].(map[string]any)
		kind := normalizeCalloutKind(stringValue(attrs["kind"]))
		children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
		if len(children) == 0 {
			return nil
		}
		return map[string]any{
			"type":    "callout",
			"id":      c.candidateID(m["id"]),
			"attrs":   map[string]any{"kind": kind},
			"content": mapsToAny(children),
		}

	case "steps":
		steps := make([]any, 0)
		for _, raw := range asAnySlice(m["content"]) {
			if step := c.sanitizeStep(raw); step != nil {
				steps = append(steps, step)
			}
		}
		if len(steps) == 0 {
			c.degraded++
			return nil
		}
		return map[string]any{
			"type":    "steps",
			"id":      c.candidateID(m["id"]),
			"content": steps,
		}

	case "tabs":
		tabs := make([]any, 0)
		for _, raw := range asAnySlice(m["content"]) {
			if tab := c.sanitizeTab(raw); tab != nil {
				tabs = append(tabs, tab)
			}
		}
		if len(tabs) == 0 {
			c.degraded++
			return nil
		}
		return map[string]any{
			"type":    "tabs",
			"id":      c.candidateID(m["id"]),
			"content": tabs,
		}

	case "details":
		attrs, _ := m["attrs"].(map[string]any)
		summary, _ := c.sanitizePlainText(stringValue(attrs["summary"]), false)
		summary = strings.TrimSpace(summary)
		if summary == "" {
			summary = "Details"
		}
		children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
		if len(children) == 0 {
			return nil
		}
		return map[string]any{
			"type":    "details",
			"id":      c.candidateID(m["id"]),
			"attrs":   map[string]any{"summary": summary},
			"content": mapsToAny(children),
		}

	case "columns":
		rawCols := asAnySlice(m["content"])
		cols := make([]any, 0, len(rawCols))
		for _, rawCol := range rawCols {
			if col := c.sanitizeColumnBlock(rawCol); col != nil {
				cols = append(cols, col)
			}
		}
		if len(cols) == 0 {
			c.degraded++
			return nil
		}
		if len(cols) == 1 {
			// A 1-column container violates schema minItems=2; unwrap first block safely.
			c.degraded++
			colMap, _ := cols[0].(map[string]any)
			inner, _ := colMap["content"].([]any)
			if len(inner) > 0 {
				if firstBlk, ok := inner[0].(map[string]any); ok {
					return firstBlk
				}
			}
			return nil
		}
		if len(cols) > 6 {
			sixthMap := cols[5].(map[string]any)
			sixthBlocks, _ := sixthMap["content"].([]any)
			for _, extra := range cols[6:] {
				if extraMap, ok := extra.(map[string]any); ok {
					extraBlocks, _ := extraMap["content"].([]any)
					sixthBlocks = append(sixthBlocks, extraBlocks...)
				}
			}
			sixthMap["content"] = sixthBlocks
			cols = cols[:6]
		}
		out := map[string]any{
			"type":    "columns",
			"id":      c.candidateID(m["id"]),
			"content": cols,
		}
		if attrs, ok := m["attrs"].(map[string]any); ok {
			if gap, hasGap := floatIntInRange(attrs["gap"], 0, 64); hasGap {
				out["attrs"] = map[string]any{"gap": float64(gap)}
			}
		}
		return out

	case "table":
		rows := make([]any, 0)
		for _, raw := range asAnySlice(m["content"]) {
			if row := c.sanitizeTableRow(raw); row != nil {
				rows = append(rows, row)
			}
		}
		if len(rows) == 0 {
			c.degraded++
			return nil
		}
		return map[string]any{
			"type":    "table",
			"id":      c.candidateID(m["id"]),
			"content": rows,
		}

	case "apiRef":
		if c.apiRefWhitelist != nil {
			return c.sanitizeAllowedAPIRefBlock(m)
		}
		// Strictly degrade forbidden apiRef in standard authoring mode.
		c.degraded++
		if fallbackText := c.extractDegradedText(m); fallbackText != "" {
			return c.makeTextParagraph(fallbackText)
		}
		return nil

	case "drawingBlock":
		// Strictly degrade drawingBlock in AI rewrite/authoring conversion without leaking
		// drawingId, version, or primitive coordinates.
		c.degraded++
		if attrs, ok := m["attrs"].(map[string]any); ok {
			if title, ok := attrs["title"].(string); ok {
				if trimmed := strings.TrimSpace(title); trimmed != "" {
					return c.makeTextParagraph(trimmed)
				}
			}
		}
		return nil

	default:
		// Strictly degrade forbidden entities (image, attachment, snippetRef, documentRef,
		// apiRef, embed), raw html/script blocks, or any unknown node into safe plain text.
		c.degraded++
		if t == "script" || t == "style" || t == "iframe" {
			return nil
		}
		if fallbackText := c.extractDegradedText(m); fallbackText != "" {
			return c.makeTextParagraph(fallbackText)
		}
		return nil
	}
}

func (c *kdocConverter) sanitizeListItem(raw any) map[string]any {
	m, ok := raw.(map[string]any)
	if !ok {
		c.degraded++
		return nil
	}
	if stringValue(m["type"]) != "listItem" && stringValue(m["type"]) != "" {
		c.degraded++
	}
	children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
	if len(children) == 0 {
		return nil
	}
	return map[string]any{
		"type":    "listItem",
		"id":      c.candidateID(m["id"]),
		"content": mapsToAny(children),
	}
}

func (c *kdocConverter) sanitizeTaskItem(raw any) map[string]any {
	m, ok := raw.(map[string]any)
	if !ok {
		c.degraded++
		return nil
	}
	attrs, _ := m["attrs"].(map[string]any)
	checked, _ := attrs["checked"].(bool)
	children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
	if len(children) == 0 {
		return nil
	}
	return map[string]any{
		"type":    "taskItem",
		"id":      c.candidateID(m["id"]),
		"attrs":   map[string]any{"checked": checked},
		"content": mapsToAny(children),
	}
}

func (c *kdocConverter) sanitizeStep(raw any) map[string]any {
	m, ok := raw.(map[string]any)
	if !ok {
		c.degraded++
		return nil
	}
	children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
	if len(children) == 0 {
		return nil
	}
	return map[string]any{
		"type":    "step",
		"id":      c.candidateID(m["id"]),
		"content": mapsToAny(children),
	}
}

func (c *kdocConverter) sanitizeTab(raw any) map[string]any {
	m, ok := raw.(map[string]any)
	if !ok {
		c.degraded++
		return nil
	}
	attrs, _ := m["attrs"].(map[string]any)
	label, _ := c.sanitizePlainText(stringValue(attrs["label"]), false)
	label = strings.TrimSpace(label)
	if label == "" {
		label = "Tab"
	}
	children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
	if len(children) == 0 {
		return nil
	}
	return map[string]any{
		"type":    "tab",
		"id":      c.candidateID(m["id"]),
		"attrs":   map[string]any{"label": label},
		"content": mapsToAny(children),
	}
}

func (c *kdocConverter) sanitizeTableRow(raw any) map[string]any {
	m, ok := raw.(map[string]any)
	if !ok {
		c.degraded++
		return nil
	}
	cells := make([]any, 0)
	for _, cellRaw := range asAnySlice(m["content"]) {
		cm, ok := cellRaw.(map[string]any)
		if !ok {
			c.degraded++
			continue
		}
		cellType := stringValue(cm["type"])
		if cellType != "tableHeader" {
			if cellType != "tableCell" && cellType != "" {
				c.degraded++
			}
			cellType = "tableCell"
		}
		children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(cm["content"])), cm["text"])
		if len(children) == 0 {
			children = []map[string]any{c.emptyParagraph()}
		}
		cells = append(cells, map[string]any{
			"type":    cellType,
			"id":      c.candidateID(cm["id"]),
			"content": mapsToAny(children),
		})
	}
	if len(cells) == 0 {
		return nil
	}
	return map[string]any{
		"type":    "tableRow",
		"id":      c.candidateID(m["id"]),
		"content": cells,
	}
}

func (c *kdocConverter) sanitizeInlineSlice(raw any, fallbackText any) []any {
	items := asAnySlice(raw)
	out := make([]any, 0, len(items))
	for _, item := range items {
		m, ok := item.(map[string]any)
		if !ok {
			if s, ok := item.(string); ok {
				if node := c.makeTextInline(s, nil); node != nil {
					out = append(out, node)
				}
			} else {
				c.degraded++
			}
			continue
		}
		switch stringValue(m["type"]) {
		case "text":
			textVal := stringValue(m["text"])
			cleanMarks, isCode := c.sanitizeMarks(asAnySlice(m["marks"]))
			cleanText, stripped := c.sanitizePlainText(textVal, isCode)
			if stripped {
				c.degraded++
			}
			if cleanText != "" {
				node := map[string]any{
					"type": "text",
					"text": cleanText,
				}
				if len(cleanMarks) > 0 {
					node["marks"] = cleanMarks
				}
				out = append(out, node)
			}
		case "hardBreak":
			out = append(out, map[string]any{"type": "hardBreak"})
		case "inlineMath":
			attrs, _ := m["attrs"].(map[string]any)
			if latex := stringValue(attrs["latex"]); latex != "" {
				out = append(out, map[string]any{
					"type":  "inlineMath",
					"attrs": map[string]any{"latex": latex},
				})
			} else {
				c.degraded++
			}
		default:
			if c.apiRefWhitelist != nil && stringValue(m["type"]) == "apiRef" {
				if node := c.degradeInlineAPIRef(m); node != nil {
					out = append(out, node)
				}
				continue
			}
			// Forbid mention / forged inline entities.
			c.degraded++
			if fb := c.extractDegradedText(m); fb != "" {
				if node := c.makeTextInline(fb, nil); node != nil {
					out = append(out, node)
				}
			}
		}
	}
	if len(out) == 0 && fallbackText != nil {
		if s, ok := fallbackText.(string); ok {
			out = append(out, c.parseInlineMarkdown(s)...)
		}
	}
	return out
}

func (c *kdocConverter) sanitizeMarks(rawMarks []any) ([]any, bool) {
	if len(rawMarks) == 0 {
		return nil, false
	}
	seen := make(map[string]struct{}, len(rawMarks))
	out := make([]any, 0, len(rawMarks))
	hasCode := false
	for _, item := range rawMarks {
		m, ok := item.(map[string]any)
		if !ok {
			c.degraded++
			continue
		}
		t := stringValue(m["type"])
		switch t {
		case "bold", "italic", "underline", "strike", "code":
			if t == "code" {
				hasCode = true
			}
			if _, dup := seen[t]; !dup {
				seen[t] = struct{}{}
				out = append(out, map[string]any{"type": t})
			}
		case "link":
			attrs, _ := m["attrs"].(map[string]any)
			href := sanitizeSafeHref(stringValue(attrs["href"]))
			if href == "" {
				c.degraded++
				continue
			}
			key := "link:" + href
			if _, dup := seen[key]; !dup {
				seen[key] = struct{}{}
				out = append(out, map[string]any{
					"type":  "link",
					"attrs": map[string]any{"href": href},
				})
			}
		default:
			// Block documentLink and unknown marks.
			c.degraded++
		}
	}
	return out, hasCode
}

func (c *kdocConverter) extractCodeBlockText(m map[string]any) string {
	var parts []string
	for _, raw := range asAnySlice(m["content"]) {
		switch item := raw.(type) {
		case map[string]any:
			if t := stringValue(item["text"]); t != "" {
				parts = append(parts, t)
			}
		case string:
			parts = append(parts, item)
		}
	}
	if len(parts) == 0 {
		if rawText := stringValue(m["text"]); rawText != "" {
			parts = append(parts, rawText)
		}
	}
	return strings.Join(parts, "")
}

func (c *kdocConverter) extractDegradedText(m map[string]any) string {
	if s := stringValue(m["text"]); s != "" {
		clean, _ := c.sanitizePlainText(s, false)
		return clean
	}
	if attrs, ok := m["attrs"].(map[string]any); ok {
		for _, key := range []string{"altText", "label", "summary", "title"} {
			if s := stringValue(attrs[key]); s != "" {
				clean, _ := c.sanitizePlainText(s, false)
				return clean
			}
		}
	}
	return ""
}

func (c *kdocConverter) makeTextParagraph(text string) map[string]any {
	inlines := c.parseInlineMarkdown(text)
	if len(inlines) == 0 {
		return nil
	}
	return map[string]any{
		"type":    "paragraph",
		"id":      c.nextID(),
		"content": inlines,
	}
}

func (c *kdocConverter) emptyParagraph() map[string]any {
	return map[string]any{
		"type":    "paragraph",
		"id":      c.nextID(),
		"content": []any{},
	}
}

func (c *kdocConverter) ensureMinOneBlock(children []map[string]any, fallbackText any) []map[string]any {
	if len(children) > 0 {
		return children
	}
	if s, ok := fallbackText.(string); ok {
		if p := c.makeTextParagraph(s); p != nil {
			return []map[string]any{p}
		}
	}
	return nil
}

func (c *kdocConverter) makeTextInline(text string, marks []any) map[string]any {
	clean, stripped := c.sanitizePlainText(text, false)
	if stripped {
		c.degraded++
	}
	if clean == "" {
		return nil
	}
	node := map[string]any{"type": "text", "text": clean}
	if len(marks) > 0 {
		node["marks"] = marks
	}
	return node
}

func (c *kdocConverter) candidateID(raw any) string {
	if s, ok := raw.(string); ok && kdocNodeIDRe.MatchString(s) {
		return s
	}
	return c.nextID()
}

// sanitizePlainText strips executable/raw HTML elements. When preserveAngleLiterals
// is true (e.g., inside inline code spans), literal tags such as <div> stay intact
// while dangerous <script>...</script> tags are still removed.
func (c *kdocConverter) sanitizePlainText(input string, preserveAngleLiterals bool) (string, bool) {
	if input == "" {
		return "", false
	}
	cleaned, stripped := stripDangerousElements(input)
	if !preserveAngleLiterals {
		cleaned = anyHTMLTagRe.ReplaceAllStringFunc(cleaned, func(match string) string {
			stripped = true
			return ""
		})
	}
	// Unescape harmless HTML entities such as &amp; after stripping tags so plain prose stays readable.
	if stripped {
		cleaned = html.UnescapeString(cleaned)
		var again bool
		cleaned, again = stripDangerousElements(cleaned)
		if again {
			stripped = true
		}
		if !preserveAngleLiterals {
			cleaned = anyHTMLTagRe.ReplaceAllString(cleaned, "")
		}
	}
	return cleaned, stripped
}

func stripDangerousElements(input string) (string, bool) {
	var b strings.Builder
	stripped := false
	pos := 0
	for pos < len(input) {
		loc := dangerousOpen.FindStringSubmatchIndex(input[pos:])
		if loc == nil {
			b.WriteString(input[pos:])
			break
		}
		stripped = true
		start := pos + loc[0]
		openEnd := pos + loc[1]
		tagName := strings.ToLower(input[pos+loc[2] : pos+loc[3]])
		b.WriteString(input[pos:start])
		closeRe := regexp.MustCompile(`(?is)<\s*/\s*` + regexp.QuoteMeta(tagName) + `\s*>`)
		if closeLoc := closeRe.FindStringIndex(input[openEnd:]); closeLoc != nil {
			pos = openEnd + closeLoc[1]
		} else {
			// Unclosed dangerous tag eats to end of string so payload cannot leak.
			pos = len(input)
		}
	}
	if !stripped {
		return input, false
	}
	return b.String(), true
}

func sanitizeSafeHref(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if anchorHrefRe.MatchString(trimmed) {
		return trimmed
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" && scheme != "mailto" {
		return ""
	}
	if scheme != "mailto" && u.Host == "" {
		return ""
	}
	// Reject any whitespace or disallowed delimiter per schema.json link regex.
	for _, r := range trimmed {
		if r <= 0x20 || r == '<' || r == '>' || r == '"' || r == '\\' || r == '\u00a0' {
			return ""
		}
	}
	return trimmed
}

func normalizeCalloutKind(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "tip":
		return "tip"
	case "warning", "warn":
		return "warning"
	case "danger", "caution", "error":
		return "danger"
	default:
		return "info"
	}
}

func normalizeMarkdownLines(raw string) []string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return strings.Split(s, "\n")
}

func (c *kdocConverter) parseMarkdownBlocks(lines []string) []map[string]any {
	blocks := make([]map[string]any, 0)
	i := 0
	for i < len(lines) {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed == "" {
			i++
			continue
		}

		// Fenced math block ($$ ... $$ single-line or multi-line).
		if strings.HasPrefix(trimmed, "$$") {
			rest := strings.TrimSpace(trimmed[2:])
			if rest != "" && strings.HasSuffix(rest, "$$") && len(rest) >= 2 {
				latex := strings.TrimSpace(rest[:len(rest)-2])
				blocks = append(blocks, map[string]any{
					"type":  "mathBlock",
					"id":    c.nextID(),
					"attrs": map[string]any{"latex": latex},
				})
				i++
				continue
			}
			if rest == "" {
				j := i + 1
				var mathLines []string
				closed := false
				for j < len(lines) {
					if strings.TrimSpace(lines[j]) == "$$" {
						closed = true
						j++
						break
					}
					mathLines = append(mathLines, lines[j])
					j++
				}
				if closed {
					blocks = append(blocks, map[string]any{
						"type":  "mathBlock",
						"id":    c.nextID(),
						"attrs": map[string]any{"latex": strings.TrimSpace(strings.Join(mathLines, "\n"))},
					})
					i = j
					continue
				}
			}
		}

		// Fenced code block.
		if m := fenceOpenRe.FindStringSubmatch(trimmed); m != nil {
			lang := strings.TrimSpace(m[1])
			i++
			var codeLines []string
			for i < len(lines) && strings.TrimSpace(lines[i]) != "```" {
				codeLines = append(codeLines, lines[i])
				i++
			}
			if i < len(lines) && strings.TrimSpace(lines[i]) == "```" {
				i++
			}
			text := strings.Join(codeLines, "\n")
			if strings.EqualFold(lang, "mermaid") {
				blocks = append(blocks, map[string]any{
					"type":  "mermaidBlock",
					"id":    c.nextID(),
					"attrs": map[string]any{"code": text},
				})
				continue
			}
			codeAttrs := map[string]any{}
			if codeLangRe.MatchString(lang) {
				codeAttrs["language"] = lang
			}
			content := make([]any, 0, 1)
			if text != "" {
				content = append(content, map[string]any{"type": "text", "text": text})
			}
			blocks = append(blocks, map[string]any{
				"type":    "codeBlock",
				"id":      c.nextID(),
				"attrs":   codeAttrs,
				"content": content,
			})
			continue
		}

		// Custom containers: :::steps, :::tabs, :::details, :::callout
		if strings.HasPrefix(trimmed, ":::") {
			if blk, nextIdx, ok := c.parseContainerDirective(lines, i); ok {
				if blk != nil {
					blocks = append(blocks, blk)
				}
				i = nextIdx
				continue
			}
		}

		// Divider line.
		if isDividerLine(trimmed) {
			blocks = append(blocks, map[string]any{
				"type": "divider",
				"id":   c.nextID(),
			})
			i++
			continue
		}

		// Heading line.
		if m := headingLineRe.FindStringSubmatch(trimmed); m != nil {
			level := len(m[1])
			inlines := c.parseInlineMarkdown(strings.TrimSpace(m[2]))
			blocks = append(blocks, map[string]any{
				"type":    "heading",
				"id":      c.nextID(),
				"attrs":   map[string]any{"level": float64(level)},
				"content": inlines,
			})
			i++
			continue
		}

		// Blockquote or GitHub-style Callout (> [!NOTE]).
		if strings.HasPrefix(trimmed, ">") {
			blk, nextIdx := c.parseBlockquoteOrCallout(lines, i)
			if blk != nil {
				blocks = append(blocks, blk)
			}
			i = nextIdx
			continue
		}

		// GFM pipe table.
		if i+1 < len(lines) && isTableRowLine(trimmed) && isTableDelimiterLine(strings.TrimSpace(lines[i+1])) {
			blk, nextIdx := c.parseTable(lines, i)
			if blk != nil {
				blocks = append(blocks, blk)
			}
			i = nextIdx
			continue
		}

		// Lists (task, bullet, ordered).
		if isTaskListLine(trimmed) || isBulletListLine(trimmed) || orderedLineRe.MatchString(trimmed) {
			blk, nextIdx := c.parseList(lines, i)
			if blk != nil {
				blocks = append(blocks, blk)
			}
			i = nextIdx
			continue
		}

		// Paragraph until blank line or next block boundary.
		var paraLines []string
		for i < len(lines) {
			cur := strings.TrimSpace(lines[i])
			if cur == "" || strings.HasPrefix(cur, "$$") || fenceOpenRe.MatchString(cur) || isDividerLine(cur) ||
				headingLineRe.MatchString(cur) || strings.HasPrefix(cur, ">") ||
				isContainerDirectiveStart(cur) || isTaskListLine(cur) ||
				isBulletListLine(cur) || orderedLineRe.MatchString(cur) ||
				(i+1 < len(lines) && isTableRowLine(cur) && isTableDelimiterLine(strings.TrimSpace(lines[i+1]))) {
				break
			}
			paraLines = append(paraLines, cur)
			i++
		}
		// Defensive progress guarantee: if cur wasn't consumed as a structured block, consume 1 line.
		if len(paraLines) == 0 && i < len(lines) {
			paraLines = append(paraLines, strings.TrimSpace(lines[i]))
			i++
		}
		inlines := c.parseParagraphInlines(paraLines)
		if len(inlines) > 0 {
			blocks = append(blocks, map[string]any{
				"type":    "paragraph",
				"id":      c.nextID(),
				"content": inlines,
			})
		}
	}
	return blocks
}

func (c *kdocConverter) parseContainerDirective(lines []string, start int) (map[string]any, int, bool) {
	head := strings.TrimSpace(lines[start])
	switch {
	case stepsOpenRe.MatchString(head):
		inner, endIdx := collectDirectiveBody(lines, start+1, "steps")
		steps := parseStepDirectiveItems(c, inner)
		if len(steps) == 0 {
			c.degraded++
			return nil, endIdx, true
		}
		return map[string]any{
			"type":    "steps",
			"id":      c.nextID(),
			"content": steps,
		}, endIdx, true

	case strings.HasPrefix(head, ":::tabs"):
		inner, endIdx := collectDirectiveBody(lines, start+1, "tabs")
		tabs := parseTabDirectiveItems(c, inner)
		if len(tabs) == 0 {
			c.degraded++
			return nil, endIdx, true
		}
		return map[string]any{
			"type":    "tabs",
			"id":      c.nextID(),
			"content": tabs,
		}, endIdx, true

	case strings.HasPrefix(head, ":::details"):
		inner, endIdx := collectDirectiveBody(lines, start+1, "details")
		summary := "Details"
		if m := detailsOpenRe.FindStringSubmatch(head); len(m) == 4 {
			summary = firstNonEmptyTrimmed(m[1], m[2], m[3], "Details")
		}
		cleanSummary, stripped := c.sanitizePlainText(summary, false)
		if stripped {
			c.degraded++
		}
		if strings.TrimSpace(cleanSummary) == "" {
			cleanSummary = "Details"
		}
		children := c.parseMarkdownBlocks(inner)
		if len(children) == 0 {
			children = []map[string]any{c.emptyParagraph()}
		}
		return map[string]any{
			"type":    "details",
			"id":      c.nextID(),
			"attrs":   map[string]any{"summary": strings.TrimSpace(cleanSummary)},
			"content": mapsToAny(children),
		}, endIdx, true

	case calloutOpenRe.MatchString(head):
		inner, endIdx := collectDirectiveBody(lines, start+1, "callout")
		kind := "info"
		if m := calloutOpenRe.FindStringSubmatch(head); len(m) == 3 {
			kind = normalizeCalloutKind(firstNonEmptyTrimmed(m[1], m[2], "info"))
		}
		children := c.parseMarkdownBlocks(inner)
		if len(children) == 0 {
			children = []map[string]any{c.emptyParagraph()}
		}
		return map[string]any{
			"type":    "callout",
			"id":      c.nextID(),
			"attrs":   map[string]any{"kind": kind},
			"content": mapsToAny(children),
		}, endIdx, true

	case columnsOpenRe.MatchString(head):
		inner, endIdx := collectDirectiveBody(lines, start+1, "columns")
		cols := parseColumnDirectiveItems(c, inner)
		if len(cols) == 0 {
			c.degraded++
			return nil, endIdx, true
		}
		if len(cols) == 1 {
			c.degraded++
			if firstCol, ok := cols[0].(map[string]any); ok {
				if innerBlocks, ok := firstCol["content"].([]any); ok && len(innerBlocks) > 0 {
					if blk, ok := innerBlocks[0].(map[string]any); ok {
						return blk, endIdx, true
					}
				}
			}
			return nil, endIdx, true
		}
		if len(cols) > 6 {
			sixthMap := cols[5].(map[string]any)
			sixthBlocks, _ := sixthMap["content"].([]any)
			for _, extra := range cols[6:] {
				if extraMap, ok := extra.(map[string]any); ok {
					extraBlocks, _ := extraMap["content"].([]any)
					sixthBlocks = append(sixthBlocks, extraBlocks...)
				}
			}
			sixthMap["content"] = sixthBlocks
			cols = cols[:6]
		}
		out := map[string]any{
			"type":    "columns",
			"id":      c.nextID(),
			"content": cols,
		}
		if m := columnsOpenRe.FindStringSubmatch(head); len(m) == 2 {
			if attrs := parseConvDirectiveIntAttrs(m[1]); len(attrs) > 0 {
				if gap, ok := attrs["gap"]; ok && gap >= 0 && gap <= 64 {
					out["attrs"] = map[string]any{"gap": float64(gap)}
				}
			}
		}
		return out, endIdx, true
	}
	return nil, start, false
}

func isContainerDirectiveStart(trimmed string) bool {
	return stepsOpenRe.MatchString(trimmed) ||
		strings.HasPrefix(trimmed, ":::tabs") ||
		strings.HasPrefix(trimmed, ":::details") ||
		columnsOpenRe.MatchString(trimmed) ||
		calloutOpenRe.MatchString(trimmed)
}

func collectDirectiveBody(lines []string, start int, kind string) ([]string, int) {
	stack := []string{kind}
	var body []string
	i := start
	inFence := false
	for i < len(lines) {
		trimmed := strings.TrimSpace(lines[i])
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			body = append(body, lines[i])
			i++
			continue
		}
		if !inFence {
			if trimmed == ":::" {
				stack = stack[:len(stack)-1]
				if len(stack) == 0 {
					return body, i + 1
				}
				body = append(body, lines[i])
				i++
				continue
			}
			if subKind, isOpen := directiveLineKind(trimmed); isOpen {
				top := stack[len(stack)-1]
				if !((subKind == "step" && top == "step") || (subKind == "tab" && top == "tab") || (subKind == "column" && top == "column")) {
					stack = append(stack, subKind)
				}
			}
		}
		body = append(body, lines[i])
		i++
	}
	return body, i
}

func directiveLineKind(trimmed string) (string, bool) {
	switch {
	case stepsOpenRe.MatchString(trimmed):
		return "steps", true
	case stepOpenRe.MatchString(trimmed):
		return "step", true
	case strings.HasPrefix(trimmed, ":::tabs"):
		return "tabs", true
	case strings.HasPrefix(trimmed, ":::tab"):
		return "tab", true
	case strings.HasPrefix(trimmed, ":::details"):
		return "details", true
	case columnsOpenRe.MatchString(trimmed):
		return "columns", true
	case columnOpenRe.MatchString(trimmed):
		return "column", true
	case calloutOpenRe.MatchString(trimmed):
		return "callout", true
	default:
		return "", false
	}
}

func parseStepDirectiveItems(c *kdocConverter, inner []string) []any {
	steps := make([]any, 0)
	var loose []string

	appendExplicitStep := func(stepLines []string) {
		children := c.parseMarkdownBlocks(stepLines)
		if len(children) == 0 {
			children = []map[string]any{c.emptyParagraph()}
		}
		steps = append(steps, map[string]any{
			"type":    "step",
			"id":      c.nextID(),
			"content": mapsToAny(children),
		})
	}

	flushLooseSteps := func() {
		if len(loose) == 0 {
			return
		}
		blocks := c.parseMarkdownBlocks(loose)
		loose = nil
		if len(blocks) == 0 {
			return
		}
		canAppendToLast := false
		for _, blk := range blocks {
			blkType := stringValue(blk["type"])
			if blkType == "orderedList" || blkType == "bulletList" {
				items, _ := blk["content"].([]any)
				for _, rawItem := range items {
					itemMap, ok := rawItem.(map[string]any)
					if !ok {
						continue
					}
					itemContent, _ := itemMap["content"].([]any)
					if len(itemContent) == 0 {
						itemContent = []any{c.emptyParagraph()}
					}
					steps = append(steps, map[string]any{
						"type":    "step",
						"id":      c.nextID(),
						"content": itemContent,
					})
					canAppendToLast = true
				}
				continue
			}
			if blkType == "heading" {
				steps = append(steps, map[string]any{
					"type":    "step",
					"id":      c.nextID(),
					"content": []any{blk},
				})
				canAppendToLast = true
				continue
			}
			if canAppendToLast && len(steps) > 0 {
				if lastStep, ok := steps[len(steps)-1].(map[string]any); ok {
					existing, _ := lastStep["content"].([]any)
					lastStep["content"] = append(existing, blk)
					continue
				}
			}
			steps = append(steps, map[string]any{
				"type":    "step",
				"id":      c.nextID(),
				"content": []any{blk},
			})
		}
	}

	i := 0
	for i < len(inner) {
		trimmed := strings.TrimSpace(inner[i])
		if m := stepOpenRe.FindStringSubmatch(trimmed); m != nil {
			flushLooseSteps()
			var stepLines []string
			stepTitle := firstNonEmptyTrimmed(m[1], m[2], m[3], "")
			if stepTitle != "" {
				stepLines = append(stepLines, "### "+stepTitle)
			}
			i++
			nestedDepth := 0
			inFence := false
			for i < len(inner) {
				curTrim := strings.TrimSpace(inner[i])
				if strings.HasPrefix(curTrim, "```") || strings.HasPrefix(curTrim, "~~~") {
					inFence = !inFence
					stepLines = append(stepLines, inner[i])
					i++
					continue
				}
				if !inFence {
					if curTrim == ":::" {
						if nestedDepth > 0 {
							nestedDepth--
							stepLines = append(stepLines, inner[i])
							i++
							continue
						}
						i++
						break
					}
					if nestedDepth == 0 && stepOpenRe.MatchString(curTrim) {
						break
					}
					if subKind, isOpen := directiveLineKind(curTrim); isOpen && subKind != "step" {
						nestedDepth++
					}
				}
				stepLines = append(stepLines, inner[i])
				i++
			}
			appendExplicitStep(stepLines)
			continue
		}
		loose = append(loose, inner[i])
		i++
	}
	flushLooseSteps()
	return steps
}

func parseTabDirectiveItems(c *kdocConverter, inner []string) []any {
	tabs := make([]any, 0)
	i := 0
	for i < len(inner) {
		trimmed := strings.TrimSpace(inner[i])
		if trimmed == "" {
			i++
			continue
		}
		label := "Tab"
		if strings.HasPrefix(trimmed, ":::tab") {
			if m := tabOpenRe.FindStringSubmatch(trimmed); len(m) == 4 {
				label = firstNonEmptyTrimmed(m[1], m[2], m[3], "Tab")
			}
			i++
		}
		var body []string
		for i < len(inner) {
			nextTrim := strings.TrimSpace(inner[i])
			if nextTrim == ":::" {
				i++
				break
			}
			if strings.HasPrefix(nextTrim, ":::tab") {
				break
			}
			body = append(body, inner[i])
			i++
		}
		cleanLabel, stripped := c.sanitizePlainText(label, false)
		if stripped {
			c.degraded++
		}
		if strings.TrimSpace(cleanLabel) == "" {
			cleanLabel = "Tab"
		}
		children := c.parseMarkdownBlocks(body)
		if len(children) == 0 {
			children = []map[string]any{c.emptyParagraph()}
		}
		tabs = append(tabs, map[string]any{
			"type":    "tab",
			"id":      c.nextID(),
			"attrs":   map[string]any{"label": strings.TrimSpace(cleanLabel)},
			"content": mapsToAny(children),
		})
	}
	return tabs
}

func (c *kdocConverter) sanitizeColumnBlock(raw any) map[string]any {
	m, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	if stringValue(m["type"]) != "column" {
		return nil
	}
	children := c.ensureMinOneBlock(c.sanitizeBlockSlice(asAnySlice(m["content"])), m["text"])
	if len(children) == 0 {
		return nil
	}
	col := map[string]any{
		"type":    "column",
		"id":      c.candidateID(m["id"]),
		"content": mapsToAny(children),
	}
	if attrs, ok := m["attrs"].(map[string]any); ok {
		if width, hasWidth := floatIntInRange(attrs["width"], 10, 90); hasWidth {
			col["attrs"] = map[string]any{"width": float64(width)}
		}
	}
	return col
}

func parseConvDirectiveIntAttrs(raw string) map[string]int {
	attrs := make(map[string]int)
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ' ' || r == '\t' || r == ',' || r == ';'
	})
	for _, field := range fields {
		k, v, ok := strings.Cut(field, "=")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		if n, err := strconv.Atoi(v); err == nil {
			attrs[strings.ToLower(strings.TrimSpace(k))] = n
		}
	}
	return attrs
}

func parseColumnDirectiveItems(c *kdocConverter, inner []string) []any {
	cols := make([]any, 0)
	i := 0
	for i < len(inner) {
		trimmed := strings.TrimSpace(inner[i])
		if trimmed == "" {
			i++
			continue
		}
		var width int
		hasWidth := false
		if m := columnOpenRe.FindStringSubmatch(trimmed); m != nil {
			if attrs := parseConvDirectiveIntAttrs(m[1]); len(attrs) > 0 {
				if w, ok := attrs["width"]; ok && w >= 10 && w <= 90 {
					width = w
					hasWidth = true
				}
			}
			i++
		}
		var body []string
		depth := 1
		inFence := false
		for i < len(inner) {
			nextTrim := strings.TrimSpace(inner[i])
			if strings.HasPrefix(nextTrim, "```") || strings.HasPrefix(nextTrim, "~~~") {
				inFence = !inFence
				body = append(body, inner[i])
				i++
				continue
			}
			if !inFence {
				if nextTrim == ":::" {
					depth--
					if depth == 0 {
						i++
						break
					}
					body = append(body, inner[i])
					i++
					continue
				}
				if subKind, isOpen := directiveLineKind(nextTrim); isOpen {
					if subKind == "column" && depth == 1 {
						break
					}
					depth++
				}
			}
			body = append(body, inner[i])
			i++
		}
		children := c.parseMarkdownBlocks(body)
		if len(children) == 0 {
			children = []map[string]any{c.emptyParagraph()}
		}
		col := map[string]any{
			"type":    "column",
			"id":      c.nextID(),
			"content": mapsToAny(children),
		}
		if hasWidth {
			col["attrs"] = map[string]any{"width": float64(width)}
		}
		cols = append(cols, col)
	}
	return cols
}

func (c *kdocConverter) parseBlockquoteOrCallout(lines []string, start int) (map[string]any, int) {
	var inner []string
	i := start
	for i < len(lines) {
		trimmed := strings.TrimSpace(lines[i])
		if !strings.HasPrefix(trimmed, ">") {
			break
		}
		stripped := strings.TrimPrefix(trimmed, ">")
		stripped = strings.TrimPrefix(stripped, " ")
		inner = append(inner, stripped)
		i++
	}
	if len(inner) > 0 {
		if m := blockquoteNote.FindStringSubmatch(strings.TrimSpace(inner[0])); len(m) == 3 {
			kind := normalizeCalloutKind(m[1])
			rest := strings.TrimSpace(m[2])
			if rest != "" {
				inner[0] = rest
			} else {
				inner = inner[1:]
			}
			children := c.parseMarkdownBlocks(inner)
			if len(children) == 0 {
				children = []map[string]any{c.emptyParagraph()}
			}
			return map[string]any{
				"type":    "callout",
				"id":      c.nextID(),
				"attrs":   map[string]any{"kind": kind},
				"content": mapsToAny(children),
			}, i
		}
	}
	children := c.parseMarkdownBlocks(inner)
	if len(children) == 0 {
		return nil, i
	}
	return map[string]any{
		"type":    "blockquote",
		"id":      c.nextID(),
		"content": mapsToAny(children),
	}, i
}

func (c *kdocConverter) parseTable(lines []string, start int) (map[string]any, int) {
	headers := splitTableCells(lines[start])
	i := start + 2
	var bodyRows [][]string
	for i < len(lines) && isTableRowLine(strings.TrimSpace(lines[i])) {
		bodyRows = append(bodyRows, splitTableCells(lines[i]))
		i++
	}
	rows := make([]any, 0, 1+len(bodyRows))
	rows = append(rows, c.buildTableRow(headers, true))
	for _, r := range bodyRows {
		rows = append(rows, c.buildTableRow(r, false))
	}
	return map[string]any{
		"type":    "table",
		"id":      c.nextID(),
		"content": rows,
	}, i
}

func (c *kdocConverter) buildTableRow(cells []string, isHeader bool) map[string]any {
	cellType := "tableCell"
	if isHeader {
		cellType = "tableHeader"
	}
	out := make([]any, 0, len(cells))
	for _, text := range cells {
		inlines := c.parseInlineMarkdown(strings.TrimSpace(text))
		out = append(out, map[string]any{
			"type": cellType,
			"id":   c.nextID(),
			"content": []any{
				map[string]any{
					"type":    "paragraph",
					"id":      c.nextID(),
					"content": inlines,
				},
			},
		})
	}
	return map[string]any{
		"type":    "tableRow",
		"id":      c.nextID(),
		"content": out,
	}
}

func (c *kdocConverter) parseList(lines []string, start int) (map[string]any, int) {
	first := strings.TrimSpace(lines[start])
	switch {
	case isTaskListLine(first):
		items := make([]any, 0)
		i := start
		for i < len(lines) {
			trimmed := strings.TrimSpace(lines[i])
			if !isTaskListLine(trimmed) {
				break
			}
			checked, body := parseTaskListLine(trimmed)
			inlines := c.parseInlineMarkdown(body)
			items = append(items, map[string]any{
				"type":  "taskItem",
				"id":    c.nextID(),
				"attrs": map[string]any{"checked": checked},
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      c.nextID(),
						"content": inlines,
					},
				},
			})
			i++
		}
		return map[string]any{
			"type":    "taskList",
			"id":      c.nextID(),
			"content": items,
		}, i

	case orderedLineRe.MatchString(first):
		items := make([]any, 0)
		startNum := 1
		i := start
		for i < len(lines) {
			trimmed := strings.TrimSpace(lines[i])
			m := orderedLineRe.FindStringSubmatch(trimmed)
			if m == nil {
				break
			}
			if len(items) == 0 {
				if n, err := strconv.Atoi(m[1]); err == nil && n >= 1 {
					startNum = n
				}
			}
			inlines := c.parseInlineMarkdown(m[2])
			items = append(items, map[string]any{
				"type": "listItem",
				"id":   c.nextID(),
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      c.nextID(),
						"content": inlines,
					},
				},
			})
			i++
		}
		return map[string]any{
			"type":    "orderedList",
			"id":      c.nextID(),
			"attrs":   map[string]any{"start": float64(startNum)},
			"content": items,
		}, i

	default:
		items := make([]any, 0)
		i := start
		for i < len(lines) {
			trimmed := strings.TrimSpace(lines[i])
			if !isBulletListLine(trimmed) || isTaskListLine(trimmed) {
				break
			}
			body := strings.TrimSpace(trimmed[2:])
			inlines := c.parseInlineMarkdown(body)
			items = append(items, map[string]any{
				"type": "listItem",
				"id":   c.nextID(),
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      c.nextID(),
						"content": inlines,
					},
				},
			})
			i++
		}
		return map[string]any{
			"type":    "bulletList",
			"id":      c.nextID(),
			"content": items,
		}, i
	}
}

func (c *kdocConverter) parseParagraphInlines(paraLines []string) []any {
	out := make([]any, 0)
	for idx, line := range paraLines {
		if idx > 0 {
			out = append(out, map[string]any{"type": "hardBreak"})
		}
		out = append(out, c.parseInlineMarkdown(line)...)
	}
	return out
}

// parseInlineMarkdown parses bold, italic, underline, strike, inline code, safe links,
// and degrades Markdown images & raw HTML without inventing entities or script nodes.
func (c *kdocConverter) parseInlineMarkdown(input string) []any {
	clean, stripped := c.sanitizePlainText(input, false)
	if stripped {
		c.degraded++
	}
	if clean == "" {
		return []any{}
	}
	return c.parseInlineTokens(clean, nil)
}

func (c *kdocConverter) parseInlineTokens(s string, activeMarks []any) []any {
	out := make([]any, 0)
	var buf strings.Builder
	flushText := func() {
		if buf.Len() == 0 {
			return
		}
		node := map[string]any{
			"type": "text",
			"text": buf.String(),
		}
		if len(activeMarks) > 0 {
			node["marks"] = cloneMarks(activeMarks)
		}
		out = append(out, node)
		buf.Reset()
	}

	i := 0
	for i < len(s) {
		// Disallowed Markdown image ![alt](url) -> degrade cleanly to plain text alt.
		if i+1 < len(s) && s[i] == '!' && s[i+1] == '[' {
			if closeBracket, closeParen, alt, _, ok := parseMarkdownBracketLink(s[i+1:]); ok {
				flushText()
				c.degraded++
				if strings.TrimSpace(alt) != "" {
					out = append(out, c.parseInlineTokens(alt, activeMarks)...)
				}
				i += 1 + closeBracket + 1 + closeParen + 1
				continue
			}
		}

		// Markdown link [label](url).
		if s[i] == '[' {
			if closeBracket, closeParen, label, rawHref, ok := parseMarkdownBracketLink(s[i:]); ok {
				flushText()
				safeHref := sanitizeSafeHref(rawHref)
				if safeHref == "" {
					c.degraded++
					out = append(out, c.parseInlineTokens(label, activeMarks)...)
				} else {
					nextMarks := appendMark(activeMarks, map[string]any{
						"type":  "link",
						"attrs": map[string]any{"href": safeHref},
					})
					out = append(out, c.parseInlineTokens(label, nextMarks)...)
				}
				i += closeBracket + 1 + closeParen + 1
				continue
			}
		}

		// Inline math $...$ (non-empty, non-whitespace boundaries).
		if s[i] == '$' && (i == 0 || s[i-1] != '\\') && (i+1 >= len(s) || s[i+1] != '$') {
			if latex, consumed, ok := parseInlineLatexSpan(s[i:]); ok {
				flushText()
				out = append(out, map[string]any{
					"type":  "inlineMath",
					"attrs": map[string]any{"latex": latex},
				})
				i += consumed
				continue
			}
		}

		// Inline code `...`.
		if s[i] == '`' {
			if end := strings.IndexByte(s[i+1:], '`'); end >= 0 {
				flushText()
				inner := s[i+1 : i+1+end]
				if inner != "" {
					nextMarks := appendMark(activeMarks, map[string]any{"type": "code"})
					out = append(out, map[string]any{
						"type":  "text",
						"text":  inner,
						"marks": nextMarks,
					})
				}
				i += end + 2
				continue
			}
		}

		// Delimiters for bold (** / __), strike (~~), underline (++), italic (* / _).
		if consumed, nextOut, ok := c.tryDelimitedMark(s[i:], activeMarks, &out, flushText); ok {
			_ = nextOut
			i += consumed
			continue
		}

		buf.WriteByte(s[i])
		i++
	}
	flushText()
	return out
}

func (c *kdocConverter) tryDelimitedMark(sub string, activeMarks []any, out *[]any, flushText func()) (int, []any, bool) {
	specs := []struct {
		delim    string
		markType string
	}{
		{"**", "bold"},
		{"__", "bold"},
		{"~~", "strike"},
		{"++", "underline"},
		{"*", "italic"},
		{"_", "italic"},
	}
	for _, spec := range specs {
		if !strings.HasPrefix(sub, spec.delim) {
			continue
		}
		if spec.delim == "_" && len(sub) > 1 && isWordASCII(sub[1]) {
			// Avoid breaking identifiers like my_variable_name when _ is single; still match _foo_.
		}
		rest := sub[len(spec.delim):]
		closeIdx := strings.Index(rest, spec.delim)
		if closeIdx <= 0 {
			continue
		}
		// Prevent **foo** matching inside * by preferring multi-char delimiter first (ordered above).
		if len(spec.delim) == 1 && strings.HasPrefix(rest, spec.delim) {
			continue
		}
		inner := rest[:closeIdx]
		flushText()
		nextMarks := appendMark(activeMarks, map[string]any{"type": spec.markType})
		*out = append(*out, c.parseInlineTokens(inner, nextMarks)...)
		return len(spec.delim) + closeIdx + len(spec.delim), nil, true
	}
	return 0, nil, false
}

func parseInlineLatexSpan(s string) (latex string, consumed int, ok bool) {
	if len(s) < 3 || s[0] != '$' || s[1] == '$' || s[1] == ' ' || s[1] == '\t' {
		return "", 0, false
	}
	for i := 1; i < len(s); i++ {
		if s[i] == '\n' || s[i] == '\r' {
			return "", 0, false
		}
		if s[i] == '$' && s[i-1] != '\\' {
			if i == 1 || s[i-1] == ' ' || s[i-1] == '\t' {
				return "", 0, false
			}
			// Avoid matching currency like $5 and $10 if immediately followed by a digit.
			if i+1 < len(s) && s[i+1] >= '0' && s[i+1] <= '9' {
				return "", 0, false
			}
			inner := s[1:i]
			if strings.TrimSpace(inner) == "" {
				return "", 0, false
			}
			return inner, i + 1, true
		}
	}
	return "", 0, false
}

func parseMarkdownBracketLink(s string) (closeBracket int, closeParen int, label string, href string, ok bool) {
	if !strings.HasPrefix(s, "[") {
		return 0, 0, "", "", false
	}
	cb := strings.IndexByte(s[1:], ']')
	if cb < 0 {
		return 0, 0, "", "", false
	}
	cb += 1
	if cb+1 >= len(s) || s[cb+1] != '(' {
		return 0, 0, "", "", false
	}
	cp := strings.IndexByte(s[cb+2:], ')')
	if cp < 0 {
		return 0, 0, "", "", false
	}
	return cb, cp + 1, s[1:cb], s[cb+2 : cb+2+cp], true
}

func appendMark(existing []any, added map[string]any) []any {
	out := cloneMarks(existing)
	addedType := stringValue(added["type"])
	for _, m := range out {
		if mm, ok := m.(map[string]any); ok && stringValue(mm["type"]) == addedType {
			return out
		}
	}
	return append(out, added)
}

func cloneMarks(marks []any) []any {
	if len(marks) == 0 {
		return nil
	}
	out := make([]any, len(marks))
	copy(out, marks)
	return out
}

func roundTripJSON(v any) (any, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var out any
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func isDividerLine(s string) bool {
	if len(s) < 3 {
		return false
	}
	return strings.Trim(s, "-") == "" || strings.Trim(s, "*") == "" || strings.Trim(s, "_") == ""
}

func isTaskListLine(s string) bool {
	return strings.HasPrefix(s, "- [ ] ") || strings.HasPrefix(s, "- [x] ") || strings.HasPrefix(s, "- [X] ")
}

func parseTaskListLine(s string) (bool, string) {
	checked := strings.HasPrefix(s, "- [x] ") || strings.HasPrefix(s, "- [X] ")
	return checked, strings.TrimSpace(s[6:])
}

func isBulletListLine(s string) bool {
	return strings.HasPrefix(s, "- ") || strings.HasPrefix(s, "* ")
}

func isTableRowLine(s string) bool {
	return strings.HasPrefix(s, "|") && strings.Contains(s[1:], "|")
}

func isTableDelimiterLine(s string) bool {
	if !strings.HasPrefix(s, "|") {
		return false
	}
	cells := splitTableCells(s)
	if len(cells) == 0 {
		return false
	}
	for _, cell := range cells {
		c := strings.TrimSpace(cell)
		c = strings.TrimPrefix(c, ":")
		c = strings.TrimSuffix(c, ":")
		if len(c) < 3 || strings.Trim(c, "-") != "" {
			return false
		}
	}
	return true
}

func splitTableCells(line string) []string {
	trimmed := strings.TrimSpace(line)
	trimmed = strings.TrimPrefix(trimmed, "|")
	trimmed = strings.TrimSuffix(trimmed, "|")
	return strings.Split(trimmed, "|")
}

func isWordASCII(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

func firstNonEmptyTrimmed(values ...string) string {
	for _, v := range values {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func stringValue(v any) string {
	s, _ := v.(string)
	return s
}

func intValue(v any, fallback int) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	default:
		return fallback
	}
}

func floatIntInRange(v any, minVal, maxVal int) (int, bool) {
	n, ok := v.(float64)
	if !ok {
		return 0, false
	}
	iv := int(n)
	if float64(iv) != n || iv < minVal || iv > maxVal {
		return 0, false
	}
	return iv, true
}

func isSlice(v any) bool {
	_, ok := v.([]any)
	return ok
}

func asAnySlice(v any) []any {
	s, _ := v.([]any)
	return s
}

func mapsToAny(items []map[string]any) []any {
	out := make([]any, len(items))
	for i, item := range items {
		out[i] = item
	}
	return out
}
