package ai

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

// StreamSegmentKind classifies each step in a compiled KDoc streaming plan so
// closing delimiters and standalone protected blocks flush as soon as a batch
// completes, while opening prefixes wait until the next unit begins streaming.
type StreamSegmentKind int

const (
	StreamSegPrefix StreamSegmentKind = iota
	StreamSegUnit
	StreamSegClosing
	StreamSegStandalone
)

// StreamTransform controls how streamed translation deltas are normalized so
// inline and block Markdown structures stay valid while typing.
type StreamTransform struct {
	SingleLine bool
	TableCell  bool
	AttrLabel  bool
	InlineCode bool
	LinkText   bool
	LinePrefix string
}

// StreamSegment represents either a static Markdown fragment or a translatable
// unit slot in document order.
type StreamSegment struct {
	Kind      StreamSegmentKind
	Text      string
	UnitID    string
	Transform StreamTransform
}

// TranslationStreamEmitter tracks cursor progress through a compiled KDoc
// Markdown stream plan, interleaving translated unit deltas with exact KDoc
// block syntax and protected non-translatable blocks (codeBlock, divider, refs).
type TranslationStreamEmitter struct {
	segs         []StreamSegment
	cursor       int
	activeUnit   bool
	emittedUnits map[string]bool
	pending      map[string]string
}

var streamEmbedLabels = map[string]string{
	"youtube": "YouTube",
	"vimeo":   "Vimeo",
}

var streamFenceBacktickRe = regexp.MustCompile("`+")

// NewStreamEmitter compiles the plan's isolated KDoc V1 document into an
// ordered Markdown streaming plan whose unit IDs match plan.Units() 1:1.
func (p *TranslationPlan) NewStreamEmitter() *TranslationStreamEmitter {
	if p == nil || p.cloned == nil {
		return &TranslationStreamEmitter{}
	}
	b := &streamPlanBuilder{}
	content, _ := p.cloned["content"].([]any)
	b.emitBlockList(content, blockEmitOpts{})
	return &TranslationStreamEmitter{
		segs:         b.segs,
		emittedUnits: make(map[string]bool, len(p.targets)),
		pending:      make(map[string]string),
	}
}

// Segments returns a copy of the compiled streaming segments (for diagnostics and tests).
func (e *TranslationStreamEmitter) Segments() []StreamSegment {
	if e == nil || len(e.segs) == 0 {
		return nil
	}
	out := make([]StreamSegment, len(e.segs))
	copy(out, e.segs)
	return out
}

// EmitUnitDelta advances the stream cursor to unitID (emitting any preceding
// structural prefixes and standalone protected blocks) and returns the formatted
// Markdown chunk to emit for this delta. If an earlier unit ahead of the cursor
// has not started streaming yet (for example due to sorted JSON keys such as
// "u10" arriving before "u7"), the out-of-order delta is buffered until the
// cursor catches up so no units are skipped or reordered.
func (e *TranslationStreamEmitter) EmitUnitDelta(unitID, delta string) string {
	if e == nil || delta == "" || unitID == "" || unitID == "__title__" {
		return ""
	}
	if e.activeUnit && e.cursor < len(e.segs) && e.segs[e.cursor].Kind == StreamSegUnit && e.segs[e.cursor].UnitID == unitID {
		return applyStreamTransform(delta, e.segs[e.cursor].Transform)
	}

	searchFrom := e.cursor
	if e.activeUnit {
		searchFrom++
	}
	targetIdx := -1
	hasEarlierUnemitted := false
	for i := searchFrom; i < len(e.segs); i++ {
		if e.segs[i].Kind == StreamSegUnit {
			if e.segs[i].UnitID == unitID {
				targetIdx = i
				break
			}
			if !e.emittedUnits[e.segs[i].UnitID] {
				hasEarlierUnemitted = true
			}
		}
	}
	if targetIdx < 0 {
		return ""
	}
	if hasEarlierUnemitted {
		e.pending[unitID] += delta
		return ""
	}

	var out strings.Builder
	if e.activeUnit {
		e.cursor++
		e.activeUnit = false
	}
	for e.cursor < targetIdx {
		seg := e.segs[e.cursor]
		if seg.Kind == StreamSegUnit {
			if buf, ok := e.pending[seg.UnitID]; ok {
				delete(e.pending, seg.UnitID)
				out.WriteString(applyStreamTransform(buf, seg.Transform))
			}
			e.emittedUnits[seg.UnitID] = true
		} else {
			out.WriteString(seg.Text)
		}
		e.cursor++
	}

	e.activeUnit = true
	e.emittedUnits[unitID] = true
	if buf, ok := e.pending[unitID]; ok {
		delete(e.pending, unitID)
		out.WriteString(applyStreamTransform(buf, e.segs[targetIdx].Transform))
	}
	out.WriteString(applyStreamTransform(delta, e.segs[targetIdx].Transform))
	return out.String()
}

// FinishBatch fills any batch units that were not emitted during SSE streaming
// (for example empty or out-of-order keys) and flushes immediately-following
// closing delimiters and standalone protected blocks before the next batch starts.
func (e *TranslationStreamEmitter) FinishBatch(items []TranslationUnit, translations map[string]string) string {
	if e == nil || e.cursor >= len(e.segs) {
		return ""
	}
	var out strings.Builder

	batchSet := make(map[string]struct{}, len(items))
	for _, item := range items {
		if item.ID != "" && item.ID != "__title__" {
			batchSet[item.ID] = struct{}{}
		}
	}

	if e.activeUnit && e.cursor < len(e.segs) {
		cur := e.segs[e.cursor]
		if cur.Kind == StreamSegUnit {
			if _, ok := batchSet[cur.UnitID]; ok {
				e.cursor++
				e.activeUnit = false
			}
		}
	}

	// Emit any remaining units of this batch in exact document order.

	for e.cursor < len(e.segs) {
		seg := e.segs[e.cursor]
		if seg.Kind == StreamSegUnit {
			if _, inBatch := batchSet[seg.UnitID]; !inBatch {
				break
			}
			if !e.emittedUnits[seg.UnitID] {
				val := translations[seg.UnitID]
				if strings.TrimSpace(val) == "" {
					if buf, ok := e.pending[seg.UnitID]; ok && strings.TrimSpace(buf) != "" {
						val = buf
					} else {
						val = seg.Text
					}
				}
				delete(e.pending, seg.UnitID)
				out.WriteString(applyStreamTransform(val, seg.Transform))
				e.emittedUnits[seg.UnitID] = true
			}
			e.cursor++
			continue
		}
		if seg.Kind == StreamSegPrefix {
			// Only consume Prefix if it leads to a unit in this batch (not the next batch).
			if !e.nextUnitInBatch(e.cursor+1, batchSet) {
				break
			}
		}
		out.WriteString(seg.Text)
		e.cursor++
	}

	return out.String()
}

func (e *TranslationStreamEmitter) nextUnitInBatch(from int, batchSet map[string]struct{}) bool {
	for i := from; i < len(e.segs); i++ {
		if e.segs[i].Kind == StreamSegUnit {
			_, ok := batchSet[e.segs[i].UnitID]
			return ok
		}
	}
	return false
}

// FlushRemaining emits any trailing closing delimiters or protected blocks after
// all translation batches complete.
func (e *TranslationStreamEmitter) FlushRemaining() string {
	if e == nil || e.cursor >= len(e.segs) {
		return ""
	}
	var out strings.Builder
	if e.activeUnit {
		e.cursor++
		e.activeUnit = false
	}
	for e.cursor < len(e.segs) {
		seg := e.segs[e.cursor]
		if seg.Kind != StreamSegUnit {
			out.WriteString(seg.Text)
		}
		e.cursor++
	}
	return out.String()
}

func applyStreamTransform(text string, tr StreamTransform) string {
	if text == "" {
		return ""
	}
	out := strings.ReplaceAll(text, "\r\n", "\n")
	out = strings.ReplaceAll(out, "\r", "\n")

	if tr.TableCell || tr.SingleLine || tr.AttrLabel || tr.InlineCode || tr.LinkText {
		out = strings.ReplaceAll(out, "\n", " ")
	} else if tr.LinePrefix != "" {
		out = strings.ReplaceAll(out, "\n", "\n"+tr.LinePrefix)
	}

	if tr.TableCell {
		out = strings.ReplaceAll(out, "|", "\\|")
	}
	if tr.AttrLabel {
		out = strings.ReplaceAll(out, "[", "(")
		out = strings.ReplaceAll(out, "]", ")")
	}
	if tr.InlineCode {
		out = strings.ReplaceAll(out, "`", "'")
	}
	if tr.LinkText {
		out = strings.ReplaceAll(out, "]", ")")
	}
	return out
}

type blockEmitOpts struct {
	blockquote  bool
	linePrefix  string
	inTableCell bool
	listDepth   int
}

type streamPlanBuilder struct {
	segs    []StreamSegment
	unitSeq int
}

func (b *streamPlanBuilder) nextUnitID() string {
	id := fmt.Sprintf("u%d", b.unitSeq)
	b.unitSeq++
	return id
}

func (b *streamPlanBuilder) emitBlockList(blocks []any, opts blockEmitOpts) {
	sub := b.buildBlockListSegments(blocks, opts)
	b.segs = append(b.segs, sub...)
}

func (b *streamPlanBuilder) buildBlockListSegments(blocks []any, opts blockEmitOpts) []StreamSegment {
	var out []StreamSegment
	emittedAny := false
	for _, raw := range blocks {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		sub := b.buildBlockSegments(node, opts)
		if len(sub) == 0 {
			continue
		}
		hasUnit := segmentsHaveUnit(sub)
		if emittedAny {
			sepKind := StreamSegPrefix
			if !hasUnit {
				sepKind = StreamSegStandalone
			}
			var sepText string
			if opts.inTableCell {
				sepText = " "
			} else if opts.blockquote {
				sepText = "\n" + strings.TrimRight(opts.linePrefix, " ") + "\n" + opts.linePrefix
			} else {
				sepText = "\n\n" + opts.linePrefix
			}
			out = append(out, StreamSegment{Kind: sepKind, Text: sepText})
		} else if opts.linePrefix != "" && !opts.inTableCell {
			prefixKind := StreamSegPrefix
			if !hasUnit {
				prefixKind = StreamSegStandalone
			}
			out = append(out, StreamSegment{Kind: prefixKind, Text: opts.linePrefix})
		}
		out = append(out, sub...)
		emittedAny = true
	}
	return out
}

func (b *streamPlanBuilder) buildBlockSegments(node map[string]any, opts blockEmitOpts) []StreamSegment {
	nodeType, _ := node["type"].(string)
	switch nodeType {
	case "heading":
		attrs, _ := node["attrs"].(map[string]any)
		level := intFromAny(attrs["level"], 2)
		if level < 1 || level > 6 {
			level = 2
		}
		content, _ := node["content"].([]any)
		inlines := b.buildInlineSegments(content, blockEmitOpts{
			inTableCell: opts.inTableCell,
			linePrefix:  opts.linePrefix,
		}, true)
		if len(inlines) == 0 {
			return nil
		}
		prefix := strings.Repeat("#", level) + " "
		if opts.inTableCell {
			prefix = ""
		}
		var out []StreamSegment
		if prefix != "" {
			kind := StreamSegPrefix
			if !segmentsHaveUnit(inlines) {
				kind = StreamSegStandalone
			}
			out = append(out, StreamSegment{Kind: kind, Text: prefix})
		}
		out = append(out, inlines...)
		return out

	case "paragraph":
		content, _ := node["content"].([]any)
		return b.buildInlineSegments(content, opts, false)

	case "blockquote":
		content, _ := node["content"].([]any)
		if opts.inTableCell {
			return b.buildBlockListSegments(content, opts)
		}
		inner := b.buildBlockListSegments(content, blockEmitOpts{
			blockquote: true,
			linePrefix: opts.linePrefix + "> ",
		})
		return normalizeStaticContainer(inner)

	case "callout":
		content, _ := node["content"].([]any)
		if opts.inTableCell {
			return b.buildBlockListSegments(content, opts)
		}
		attrs, _ := node["attrs"].(map[string]any)
		kind, _ := attrs["kind"].(string)
		switch strings.ToLower(strings.TrimSpace(kind)) {
		case "tip", "warning", "danger", "info":
			kind = strings.ToLower(strings.TrimSpace(kind))
		default:
			kind = "info"
		}
		inner := b.buildBlockListSegments(content, blockEmitOpts{linePrefix: opts.linePrefix})
		if len(inner) == 0 {
			return nil
		}
		var out []StreamSegment
		out = append(out, StreamSegment{
			Kind: StreamSegPrefix,
			Text: fmt.Sprintf(":::callout[%s]\n", kind),
		})
		out = append(out, inner...)
		out = append(out, StreamSegment{
			Kind: StreamSegClosing,
			Text: "\n" + opts.linePrefix + ":::",
		})
		return normalizeStaticContainer(out)

	case "bulletList", "orderedList", "taskList":
		return b.buildListSegments(node, nodeType, opts)

	case "table":
		return b.buildTableSegments(node, opts)

	case "steps":
		stepList, _ := node["content"].([]any)
		if opts.inTableCell {
			var out []StreamSegment
			for _, rawStep := range stepList {
				step, ok := rawStep.(map[string]any)
				if !ok {
					continue
				}
				stepContent, _ := step["content"].([]any)
				out = append(out, b.buildBlockListSegments(stepContent, opts)...)
			}
			return out
		}
		var out []StreamSegment
		out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: ":::steps"})
		stepCount := 0
		for _, rawStep := range stepList {
			step, ok := rawStep.(map[string]any)
			if !ok {
				continue
			}
			stepContent, _ := step["content"].([]any)
			inner := b.buildBlockListSegments(stepContent, blockEmitOpts{linePrefix: opts.linePrefix})
			if len(inner) == 0 {
				continue
			}
			stepCount++
			out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: "\n" + opts.linePrefix + ":::step\n"})
			out = append(out, inner...)
			out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "\n" + opts.linePrefix + ":::"})
		}
		if stepCount == 0 {
			return nil
		}
		out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "\n" + opts.linePrefix + ":::"})
		return normalizeStaticContainer(out)

	case "tabs":
		tabList, _ := node["content"].([]any)
		if len(tabList) == 0 {
			return nil
		}
		if opts.inTableCell {
			var out []StreamSegment
			for _, rawTab := range tabList {
				tab, ok := rawTab.(map[string]any)
				if !ok {
					continue
				}
				if attrs, ok := tab["attrs"].(map[string]any); ok {
					if label, ok := attrs["label"].(string); ok && strings.TrimSpace(label) != "" {
						out = append(out, StreamSegment{
							Kind:      StreamSegUnit,
							UnitID:    b.nextUnitID(),
							Text:      label,
							Transform: StreamTransform{TableCell: true},
						})
					}
				}
				tabContent, _ := tab["content"].([]any)
				out = append(out, b.buildBlockListSegments(tabContent, opts)...)
			}
			return out
		}
		var out []StreamSegment
		out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: ":::tabs"})
		for _, rawTab := range tabList {
			tab, ok := rawTab.(map[string]any)
			if !ok {
				continue
			}
			hasLabelUnit := false
			var labelUnitID, labelText string
			if attrs, ok := tab["attrs"].(map[string]any); ok {
				if label, ok := attrs["label"].(string); ok && strings.TrimSpace(label) != "" {
					hasLabelUnit = true
					labelUnitID = b.nextUnitID()
					labelText = label
				}
			}
			if hasLabelUnit {
				out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: "\n" + opts.linePrefix + ":::tab["})
				out = append(out, StreamSegment{
					Kind:      StreamSegUnit,
					UnitID:    labelUnitID,
					Text:      labelText,
					Transform: StreamTransform{AttrLabel: true},
				})
				out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "]\n"})
			} else {
				out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: "\n" + opts.linePrefix + ":::tab[Tab]\n"})
			}
			tabContent, _ := tab["content"].([]any)
			inner := b.buildBlockListSegments(tabContent, blockEmitOpts{linePrefix: opts.linePrefix})
			out = append(out, inner...)
			out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "\n" + opts.linePrefix + ":::"})
		}
		out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "\n" + opts.linePrefix + ":::"})
		return normalizeStaticContainer(out)

	case "details":
		var hasSummaryUnit bool
		var summaryUnitID, summaryText string
		if attrs, ok := node["attrs"].(map[string]any); ok {
			if summary, ok := attrs["summary"].(string); ok && strings.TrimSpace(summary) != "" {
				hasSummaryUnit = true
				summaryUnitID = b.nextUnitID()
				summaryText = summary
			}
		}
		content, _ := node["content"].([]any)
		if opts.inTableCell {
			var out []StreamSegment
			if hasSummaryUnit {
				out = append(out, StreamSegment{
					Kind:      StreamSegUnit,
					UnitID:    summaryUnitID,
					Text:      summaryText,
					Transform: StreamTransform{TableCell: true},
				})
			}
			out = append(out, b.buildBlockListSegments(content, opts)...)
			return out
		}
		var out []StreamSegment
		if hasSummaryUnit {
			out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: ":::details["})
			out = append(out, StreamSegment{
				Kind:      StreamSegUnit,
				UnitID:    summaryUnitID,
				Text:      summaryText,
				Transform: StreamTransform{AttrLabel: true},
			})
			out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "]\n"})
		} else {
			out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: ":::details[详情]\n"})
		}
		inner := b.buildBlockListSegments(content, blockEmitOpts{linePrefix: opts.linePrefix})
		out = append(out, inner...)
		out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "\n" + opts.linePrefix + ":::"})
		return normalizeStaticContainer(out)

	case "columns":
		colList, _ := node["content"].([]any)
		if len(colList) == 0 {
			return nil
		}
		if opts.inTableCell {
			var out []StreamSegment
			for _, rawCol := range colList {
				col, ok := rawCol.(map[string]any)
				if !ok {
					continue
				}
				colContent, _ := col["content"].([]any)
				out = append(out, b.buildBlockListSegments(colContent, opts)...)
			}
			return out
		}
		header := ":::columns"
		if attrs, ok := node["attrs"].(map[string]any); ok {
			if rawGap, exists := attrs["gap"]; exists {
				gap := intFromAny(rawGap, -1)
				if gap >= 0 && gap <= 64 {
					header = fmt.Sprintf(":::columns{gap=%d}", gap)
				}
			}
		}
		var out []StreamSegment
		out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: header})
		for _, rawCol := range colList {
			col, ok := rawCol.(map[string]any)
			if !ok {
				continue
			}
			colHeader := "\n" + opts.linePrefix + ":::column\n"
			if colAttrs, ok := col["attrs"].(map[string]any); ok {
				if rawW, exists := colAttrs["width"]; exists {
					w := intFromAny(rawW, -1)
					if w >= 10 && w <= 90 {
						colHeader = fmt.Sprintf("\n%s:::column{width=%d}\n", opts.linePrefix, w)
					}
				}
			}
			out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: colHeader})
			colContent, _ := col["content"].([]any)
			inner := b.buildBlockListSegments(colContent, blockEmitOpts{linePrefix: opts.linePrefix})
			out = append(out, inner...)
			out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "\n" + opts.linePrefix + ":::"})
		}
		out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "\n" + opts.linePrefix + ":::"})
		return normalizeStaticContainer(out)

	case "codeBlock":
		attrs, _ := node["attrs"].(map[string]any)
		lang, _ := attrs["language"].(string)
		lang = strings.TrimSpace(lang)
		if !codeLangRe.MatchString(lang) {
			lang = ""
		}
		codeParts := make([]string, 0)
		if rawContent, ok := node["content"].([]any); ok {
			for _, rawChild := range rawContent {
				if child, ok := rawChild.(map[string]any); ok {
					if txt, ok := child["text"].(string); ok {
						codeParts = append(codeParts, txt)
					}
				}
			}
		}
		code := strings.Join(codeParts, "\n")
		if opts.inTableCell {
			flat := strings.ReplaceAll(strings.ReplaceAll(code, "\r", ""), "\n", " ")
			flat = strings.ReplaceAll(flat, "|", "\\|")
			flat = strings.ReplaceAll(flat, "`", "'")
			if strings.TrimSpace(flat) == "" {
				return nil
			}
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "`" + flat + "`"}}
		}
		fence := chooseSafeFence(code)
		header := fence + lang
		var sb strings.Builder
		sb.WriteString(header)
		sb.WriteByte('\n')
		if code != "" {
			for i, line := range strings.Split(strings.TrimRight(code, "\n"), "\n") {
				if i > 0 {
					sb.WriteByte('\n')
				}
				if opts.linePrefix != "" {
					sb.WriteString(opts.linePrefix)
				}
				sb.WriteString(line)
			}
			sb.WriteByte('\n')
		}
		if opts.linePrefix != "" {
			sb.WriteString(opts.linePrefix)
		}
		sb.WriteString(fence)
		return []StreamSegment{{Kind: StreamSegStandalone, Text: sb.String()}}

	case "divider":
		if opts.inTableCell {
			return nil
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "---"}}

	case "mathBlock":
		attrs, _ := node["attrs"].(map[string]any)
		latex, _ := attrs["latex"].(string)
		if opts.inTableCell {
			flat := strings.ReplaceAll(strings.ReplaceAll(latex, "\r", ""), "\n", " ")
			flat = strings.ReplaceAll(flat, "|", "\\|")
			if strings.TrimSpace(flat) == "" {
				return nil
			}
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "$" + flat + "$"}}
		}
		body := strings.TrimRight(latex, "\n")
		if opts.linePrefix != "" {
			lines := strings.Split(body, "\n")
			var sb strings.Builder
			sb.WriteString("$$\n")
			for _, line := range lines {
				sb.WriteString(opts.linePrefix)
				sb.WriteString(line)
				sb.WriteByte('\n')
			}
			sb.WriteString(opts.linePrefix)
			sb.WriteString("$$")
			return []StreamSegment{{Kind: StreamSegStandalone, Text: sb.String()}}
		}
		if body == "" {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "$$\n$$"}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "$$\n" + body + "\n$$"}}

	case "mermaidBlock":
		attrs, _ := node["attrs"].(map[string]any)
		code, _ := attrs["code"].(string)
		body := strings.TrimRight(code, "\n")
		if opts.inTableCell {
			return nil
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "```mermaid\n" + body + "\n```"}}

	case "image":
		attrs, _ := node["attrs"].(map[string]any)
		if attrs != nil {
			if alt, ok := attrs["altText"].(string); ok && strings.TrimSpace(alt) != "" {
				unitID := b.nextUnitID()
				if opts.inTableCell {
					return []StreamSegment{
						{Kind: StreamSegPrefix, Text: "[图片] "},
						{Kind: StreamSegUnit, UnitID: unitID, Text: alt, Transform: StreamTransform{TableCell: true}},
					}
				}
				return []StreamSegment{
					{Kind: StreamSegPrefix, Text: "> [图片] "},
					{Kind: StreamSegUnit, UnitID: unitID, Text: alt, Transform: StreamTransform{SingleLine: true}},
				}
			}
		}
		if opts.inTableCell {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "[图片]"}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "> [图片] 保留原图片引用"}}

	case "attachment":
		if opts.inTableCell {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "[附件]"}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "> [附件] 保留原附件引用"}}

	case "snippetRef":
		if opts.inTableCell {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "[引用片段]"}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "> [引用片段] 保留原片段引用"}}

	case "documentRef":
		if opts.inTableCell {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "[文档引用]"}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "> [文档引用] 保留原文档引用"}}

	case "apiRef":
		if opts.inTableCell {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "[API 引用]"}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "> [API 引用] 保留原 API 引用"}}

	case "embed":
		attrs, _ := node["attrs"].(map[string]any)
		provider, _ := attrs["provider"].(string)
		label := streamEmbedLabels[strings.ToLower(strings.TrimSpace(provider))]
		if label == "" {
			label = strings.TrimSpace(provider)
		}
		if label == "" {
			label = "外部"
		}
		if opts.inTableCell {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: fmt.Sprintf("[外部嵌入 · %s]", label)}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: fmt.Sprintf("> [外部嵌入 · %s] 保留原嵌入内容", label)}}

	case "drawingBlock":
		attrs, _ := node["attrs"].(map[string]any)
		title, _ := attrs["title"].(string)
		title = strings.Join(strings.Fields(strings.TrimSpace(title)), " ")
		if opts.inTableCell {
			if title != "" {
				return []StreamSegment{{Kind: StreamSegStandalone, Text: fmt.Sprintf("[画板: %s]", title)}}
			}
			return []StreamSegment{{Kind: StreamSegStandalone, Text: "[画板]"}}
		}
		if title != "" {
			return []StreamSegment{{Kind: StreamSegStandalone, Text: fmt.Sprintf("> [画板] %s", title)}}
		}
		return []StreamSegment{{Kind: StreamSegStandalone, Text: "> [画板] 保留原画板引用"}}
	}
	return nil
}

func (b *streamPlanBuilder) buildListSegments(node map[string]any, listType string, opts blockEmitOpts) []StreamSegment {
	items, _ := node["content"].([]any)
	if len(items) == 0 {
		return nil
	}
	start := 1
	if listType == "orderedList" {
		if attrs, ok := node["attrs"].(map[string]any); ok {
			start = intFromAny(attrs["start"], 1)
			if start < 1 {
				start = 1
			}
		}
	}
	indent := strings.Repeat("  ", opts.listDepth)
	var out []StreamSegment
	itemIdx := 0
	for _, rawItem := range items {
		item, ok := rawItem.(map[string]any)
		if !ok {
			continue
		}
		marker := "- "
		if listType == "orderedList" {
			marker = fmt.Sprintf("%d. ", start+itemIdx)
		} else if listType == "taskList" {
			checked := false
			if attrs, ok := item["attrs"].(map[string]any); ok {
				checked, _ = attrs["checked"].(bool)
			}
			if checked {
				marker = "- [x] "
			} else {
				marker = "- [ ] "
			}
		}
		itemIdx++
		itemContent, _ := item["content"].([]any)
		var itemSegs []StreamSegment
		for childIdx, rawChild := range itemContent {
			child, ok := rawChild.(map[string]any)
			if !ok {
				continue
			}
			childType, _ := child["type"].(string)
			childOpts := blockEmitOpts{
				blockquote:  opts.blockquote,
				linePrefix:  opts.linePrefix,
				inTableCell: opts.inTableCell,
				listDepth:   opts.listDepth + 1,
			}
			sub := b.buildBlockSegments(child, childOpts)
			if len(sub) == 0 {
				continue
			}
			if childIdx == 0 {
				itemSegs = append(itemSegs, StreamSegment{Kind: StreamSegPrefix, Text: indent + marker})
				itemSegs = append(itemSegs, sub...)
			} else if childType == "bulletList" || childType == "orderedList" || childType == "taskList" {
				itemSegs = append(itemSegs, StreamSegment{Kind: StreamSegPrefix, Text: "\n" + opts.linePrefix})
				itemSegs = append(itemSegs, sub...)
			} else {
				sep := "\n" + opts.linePrefix + strings.Repeat("  ", opts.listDepth+1)
				if opts.inTableCell {
					sep = " "
				}
				itemSegs = append(itemSegs, StreamSegment{Kind: StreamSegPrefix, Text: sep})
				itemSegs = append(itemSegs, sub...)
			}
		}
		if len(itemSegs) == 0 {
			continue
		}
		itemSegs = normalizeStaticContainer(itemSegs)
		if len(out) > 0 {
			sepKind := StreamSegPrefix
			if !segmentsHaveUnit(itemSegs) {
				sepKind = StreamSegStandalone
			}
			sep := "\n" + opts.linePrefix
			if opts.inTableCell {
				sep = " "
			}
			out = append(out, StreamSegment{Kind: sepKind, Text: sep})
		}
		out = append(out, itemSegs...)
	}
	return normalizeStaticContainer(out)
}

func (b *streamPlanBuilder) buildTableSegments(node map[string]any, opts blockEmitOpts) []StreamSegment {
	rows, _ := node["content"].([]any)
	if len(rows) == 0 {
		return nil
	}
	activeRowspan := make(map[int]int)
	type tableSlot struct {
		cell map[string]any // nil means colspan/rowspan placeholder
	}
	grid := make([][]tableSlot, 0, len(rows))
	maxCols := 0

	for _, rawRow := range rows {
		row, ok := rawRow.(map[string]any)
		if !ok {
			continue
		}
		cells, _ := row["content"].([]any)
		var rowSlots []tableSlot
		col := 0
		for _, rawCell := range cells {
			for activeRowspan[col] > 0 {
				activeRowspan[col]--
				rowSlots = append(rowSlots, tableSlot{})
				col++
			}
			cell, ok := rawCell.(map[string]any)
			if !ok {
				continue
			}
			attrs, _ := cell["attrs"].(map[string]any)
			cs := intFromAny(attrs["colspan"], 1)
			if cs < 1 {
				cs = 1
			}
			rs := intFromAny(attrs["rowspan"], 1)
			if rs < 1 {
				rs = 1
			}
			rowSlots = append(rowSlots, tableSlot{cell: cell})
			for extra := 1; extra < cs; extra++ {
				rowSlots = append(rowSlots, tableSlot{})
			}
			if rs > 1 {
				for c := 0; c < cs; c++ {
					activeRowspan[col+c] = rs - 1
				}
			}
			col += cs
		}
		for activeRowspan[col] > 0 {
			activeRowspan[col]--
			rowSlots = append(rowSlots, tableSlot{})
			col++
		}
		if len(rowSlots) > maxCols {
			maxCols = len(rowSlots)
		}
		grid = append(grid, rowSlots)
	}
	if maxCols == 0 || len(grid) == 0 {
		return nil
	}

	var out []StreamSegment
	for rIdx, slots := range grid {
		for len(slots) < maxCols {
			slots = append(slots, tableSlot{})
		}
		rowStart := "| "
		if rIdx > 0 {
			rowStart = "\n" + opts.linePrefix + "| "
		}
		var rowSegs []StreamSegment
		for cIdx, slot := range slots {
			var cellSegs []StreamSegment
			if slot.cell != nil {
				cellContent, _ := slot.cell["content"].([]any)
				cellSegs = b.buildBlockListSegments(cellContent, blockEmitOpts{
					inTableCell: true,
					linePrefix:  opts.linePrefix,
				})
			}
			cellHasUnit := segmentsHaveUnit(cellSegs)
			if cIdx == 0 {
				kind := StreamSegPrefix
				if !cellHasUnit {
					kind = StreamSegStandalone
				}
				rowSegs = append(rowSegs, StreamSegment{Kind: kind, Text: rowStart})
			} else {
				kind := StreamSegPrefix
				if !cellHasUnit {
					kind = StreamSegClosing
				}
				rowSegs = append(rowSegs, StreamSegment{Kind: kind, Text: " | "})
			}
			rowSegs = append(rowSegs, cellSegs...)
		}
		rowSegs = append(rowSegs, StreamSegment{Kind: StreamSegClosing, Text: " |"})
		if rIdx == 0 {
			sepLine := "\n" + opts.linePrefix + "|" + strings.Repeat(" --- |", maxCols)
			rowSegs = append(rowSegs, StreamSegment{Kind: StreamSegClosing, Text: sepLine})
		}
		out = append(out, rowSegs...)
	}
	return normalizeStaticContainer(out)
}

func (b *streamPlanBuilder) buildInlineSegments(inlines []any, opts blockEmitOpts, singleLine bool) []StreamSegment {
	if len(inlines) == 0 {
		return nil
	}
	var out []StreamSegment
	for _, raw := range inlines {
		inline, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		switch inline["type"] {
		case "hardBreak":
			if opts.inTableCell || singleLine {
				out = append(out, StreamSegment{Kind: StreamSegClosing, Text: " "})
			} else {
				out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "  \n" + opts.linePrefix})
			}
		case "mention":
			out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "@"})
		case "inlineMath":
			attrs, _ := inline["attrs"].(map[string]any)
			latex, _ := attrs["latex"].(string)
			if latex != "" {
				out = append(out, StreamSegment{Kind: StreamSegClosing, Text: "$" + latex + "$"})
			}
		case "text":
			txt, ok := inline["text"].(string)
			if !ok {
				continue
			}
			if strings.TrimSpace(txt) == "" {
				if txt != "" {
					cleanWS := txt
					if opts.inTableCell || singleLine {
						cleanWS = strings.ReplaceAll(strings.ReplaceAll(cleanWS, "\r", ""), "\n", " ")
					}
					out = append(out, StreamSegment{Kind: StreamSegClosing, Text: cleanWS})
				}
				continue
			}
			unitID := b.nextUnitID()
			prefix, suffix, tr := inlineMarkWrappers(inline["marks"], opts, singleLine)
			if prefix != "" {
				out = append(out, StreamSegment{Kind: StreamSegPrefix, Text: prefix})
			}
			out = append(out, StreamSegment{
				Kind:      StreamSegUnit,
				UnitID:    unitID,
				Text:      txt,
				Transform: tr,
			})
			if suffix != "" {
				out = append(out, StreamSegment{Kind: StreamSegClosing, Text: suffix})
			}
		}
	}
	return out
}

func inlineMarkWrappers(rawMarks any, opts blockEmitOpts, singleLine bool) (prefix string, suffix string, tr StreamTransform) {
	tr = StreamTransform{
		SingleLine: singleLine,
		TableCell:  opts.inTableCell,
		LinePrefix: opts.linePrefix,
	}
	marks, _ := rawMarks.([]any)
	if len(marks) == 0 {
		return "", "", tr
	}

	var hasCode, hasBold, hasItalic, hasStrike bool
	var linkHref string
	for _, rawMark := range marks {
		mark, ok := rawMark.(map[string]any)
		if !ok {
			continue
		}
		mt, _ := mark["type"].(string)
		switch mt {
		case "code":
			hasCode = true
		case "bold", "strong":
			hasBold = true
		case "italic", "em":
			hasItalic = true
		case "strike":
			hasStrike = true
		case "link":
			if attrs, ok := mark["attrs"].(map[string]any); ok {
				if href, ok := attrs["href"].(string); ok {
					linkHref = normalizeSafeStreamHref(href)
				}
			}
		}
	}

	if hasCode {
		tr.InlineCode = true
		prefix = "`"
		suffix = "`"
		if linkHref != "" {
			prefix = "[" + prefix
			suffix = suffix + "](" + linkHref + ")"
		}
		return prefix, suffix, tr
	}

	if hasStrike {
		prefix += "~~"
		suffix = "~~" + suffix
	}
	if hasBold {
		prefix += "**"
		suffix = "**" + suffix
	}
	if hasItalic {
		if hasBold {
			prefix += "_"
			suffix = "_" + suffix
		} else {
			prefix += "*"
			suffix = "*" + suffix
		}
	}
	if linkHref != "" {
		tr.LinkText = true
		prefix = "[" + prefix
		suffix = suffix + "](" + linkHref + ")"
	}
	return prefix, suffix, tr
}

func normalizeSafeStreamHref(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.ContainsAny(trimmed, " \t\r\n()") {
		return ""
	}
	if strings.HasPrefix(trimmed, "/") && !strings.HasPrefix(trimmed, "//") {
		return trimmed
	}
	if strings.HasPrefix(trimmed, "#") {
		return trimmed
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme == "http" || scheme == "https" || scheme == "mailto" {
		return trimmed
	}
	return ""
}

func chooseSafeFence(code string) string {
	maxRun := 2
	for _, m := range streamFenceBacktickRe.FindAllString(code, -1) {
		if len(m) > maxRun {
			maxRun = len(m)
		}
	}
	return strings.Repeat("`", maxRun+1)
}

func segmentsHaveUnit(segs []StreamSegment) bool {
	for _, seg := range segs {
		if seg.Kind == StreamSegUnit {
			return true
		}
	}
	return false
}

func normalizeStaticContainer(segs []StreamSegment) []StreamSegment {
	if len(segs) == 0 || segmentsHaveUnit(segs) {
		return segs
	}
	for i := range segs {
		segs[i].Kind = StreamSegStandalone
	}
	return segs
}

func intFromAny(raw any, fallback int) int {
	switch v := raw.(type) {
	case int:
		return v
	case int64:
		return int(v)
	case float64:
		return int(v)
	default:
		return fallback
	}
}
