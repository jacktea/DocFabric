package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

// DefaultTranslateBatchSize bounds how many translatable units are sent per
// Chat LLM request during asynchronous DocumentVariant translation. Units are
// grouped by block until the rune budget is reached, so a paragraph made of
// several inline spans is one request rather than one request per span.
const (
	DefaultTranslateBatchSize  = 24
	DefaultTranslateBatchRunes = 6000
)

// TranslationUnitKind identifies what KDoc slot a TranslationUnit maps to.
type TranslationUnitKind string

const (
	UnitTitle          TranslationUnitKind = "title"
	UnitInlineText     TranslationUnitKind = "inline_text"
	UnitImageAltText   TranslationUnitKind = "image_alt"
	UnitTabLabel       TranslationUnitKind = "tab_label"
	UnitDetailsSummary TranslationUnitKind = "details_summary"
)

// TranslationUnit represents one translatable human-language string extracted
// from a KDoc V1 document while keeping structure, block IDs, and references intact.
type TranslationUnit struct {
	ID        string              `json:"id"`
	BlockID   string              `json:"blockId,omitempty"`
	Kind      TranslationUnitKind `json:"kind"`
	NodeType  string              `json:"nodeType"`
	Text      string              `json:"text"`
	MarkTypes []string            `json:"markTypes,omitempty"`
	Context   string              `json:"context,omitempty"`
}

// TranslationBatch holds one ordered batch of units for LLM translation.
type TranslationBatch struct {
	Index int               `json:"index"`
	Items []TranslationUnit `json:"items"`
}

// BatchTranslationResult carries the translated key-value map and token usage
// for one Chat LLM batch call.
type BatchTranslationResult struct {
	Translations map[string]string
	Model        string
	Usage        TokenUsage
}

type unitTarget struct {
	unit   TranslationUnit
	apply  func(translated string)
	source string
}

// TranslationPlan holds an isolated clone of a KDoc V1 document along with
// deterministic extracted translation units and their direct reassembly setters.
type TranslationPlan struct {
	cloned  map[string]any
	targets []unitTarget
}

// ExtractKDocTranslationPlan parses a KDoc V1 document, clones it so the
// caller's map is never mutated, and extracts only translatable human-language
// units across all 19 KDoc V1 block types while strictly protecting codeBlock,
// image.assetId/dimensions/align, attachment, snippetRef, documentRef, apiRef,
// embed, mention, link href, documentLink attrs, block IDs, and table/style attrs.
func ExtractKDocTranslationPlan(body any) (*TranslationPlan, error) {
	if body == nil {
		return nil, errors.New("kdoc body is nil")
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("marshal kdoc body: %w", err)
	}
	var clonedAny any
	if err := json.Unmarshal(raw, &clonedAny); err != nil {
		return nil, fmt.Errorf("unmarshal kdoc body: %w", err)
	}
	docMap, ok := clonedAny.(map[string]any)
	if !ok {
		return nil, errors.New("kdoc body must be a JSON object")
	}
	verdict, issues := kdoc.NewFormal().Validate(docMap)
	if verdict != kdoc.VerdictValid {
		return nil, fmt.Errorf("source kdoc is invalid: %v", issues)
	}

	plan := &TranslationPlan{cloned: docMap}
	content, _ := docMap["content"].([]any)
	plan.walkBlocks(content)
	return plan, nil
}

// Units returns a copy of all extracted translatable KDoc units in document order.
func (p *TranslationPlan) Units() []TranslationUnit {
	if p == nil {
		return nil
	}
	out := make([]TranslationUnit, len(p.targets))
	for i, tgt := range p.targets {
		out[i] = tgt.unit
	}
	return out
}

// BuildBatches partitions the document title (when non-empty) and extracted
// KDoc units into deterministic batches bounded by both unit count and a rune
// budget. P8-T023: a per-inline-span split multiplied round trips; grouping
// whole blocks keeps latency and cost proportional to document size.
// Even an empty document produces at least 1 batch when title is non-empty.
func (p *TranslationPlan) BuildBatches(title string, batchSize int) []TranslationBatch {
	if batchSize <= 0 {
		batchSize = DefaultTranslateBatchSize
	}
	var all []TranslationUnit
	if strings.TrimSpace(title) != "" {
		all = append(all, TranslationUnit{
			ID:       "__title__",
			Kind:     UnitTitle,
			NodeType: "document",
			Text:     title,
		})
	}
	if p != nil {
		for _, tgt := range p.targets {
			all = append(all, tgt.unit)
		}
	}
	if len(all) == 0 {
		return nil
	}
	batches := make([]TranslationBatch, 0, (len(all)+batchSize-1)/batchSize)
	current := make([]TranslationUnit, 0, batchSize)
	runes := 0
	flush := func() {
		if len(current) == 0 {
			return
		}
		items := make([]TranslationUnit, len(current))
		copy(items, current)
		batches = append(batches, TranslationBatch{Index: len(batches), Items: items})
		current = current[:0]
		runes = 0
	}
	for _, unit := range all {
		unitRunes := utf8.RuneCountInString(unit.Text)
		// Flush before adding when this unit would exceed either bound. A
		// single oversized unit still forms its own batch.
		if len(current) > 0 && (len(current) >= batchSize || runes+unitRunes > DefaultTranslateBatchRunes) {
			flush()
		}
		current = append(current, unit)
		runes += unitRunes
	}
	flush()
	return batches
}

// MissingUnits reports unit IDs the model failed to translate. Callers warn
// instead of silently substituting the source text.
func (p *TranslationPlan) MissingUnits(translations map[string]string) []string {
	if p == nil {
		return nil
	}
	var missing []string
	for _, tgt := range p.targets {
		if strings.TrimSpace(translations[tgt.unit.ID]) == "" {
			missing = append(missing, tgt.unit.ID)
		}
	}
	return missing
}

// CountTranslationBatches estimates progress_total for an asynchronous
// DocumentVariant translation job before execution starts.
func CountTranslationBatches(body any, title string, batchSize int) int {
	plan, err := ExtractKDocTranslationPlan(body)
	if err != nil {
		return 1
	}
	batches := plan.BuildBatches(title, batchSize)
	if len(batches) == 0 {
		return 1
	}
	return len(batches)
}

// Apply writes translated strings back into the isolated KDoc clone, preserves
// non-empty schema invariants, and verifies the final document via
// kdoc.NewFormal().Validate.
func (p *TranslationPlan) Apply(fallbackTitle string, translations map[string]string) (string, map[string]any, error) {
	if p == nil || p.cloned == nil {
		return "", nil, errors.New("translation plan is empty")
	}
	finalTitle := strings.TrimSpace(translations["__title__"])
	if finalTitle == "" {
		finalTitle = fallbackTitle
	}

	for _, tgt := range p.targets {
		translated, ok := translations[tgt.unit.ID]
		if !ok || translated == "" || strings.TrimSpace(translated) == "" {
			// Preserve original non-empty text so minLength: 1 invariants remain valid.
			tgt.apply(tgt.source)
			continue
		}
		tgt.apply(translated)
	}

	normalized, err := roundTripJSON(p.cloned)
	if err != nil {
		return "", nil, fmt.Errorf("marshal translated kdoc: %w", err)
	}
	docMap, ok := normalized.(map[string]any)
	if !ok {
		return "", nil, errors.New("translated kdoc must be an object")
	}
	verdict, issues := kdoc.NewFormal().Validate(docMap)
	if verdict != kdoc.VerdictValid {
		return "", nil, fmt.Errorf("translated kdoc failed formal validation: %v", issues)
	}
	return finalTitle, docMap, nil
}

func (p *TranslationPlan) addTarget(blockID string, kind TranslationUnitKind, nodeType, text string, markTypes []string, contextText string, applyFn func(string)) {
	id := fmt.Sprintf("u%d", len(p.targets))
	p.targets = append(p.targets, unitTarget{
		unit: TranslationUnit{
			ID:        id,
			BlockID:   blockID,
			Kind:      kind,
			NodeType:  nodeType,
			Text:      text,
			MarkTypes: markTypes,
			Context:   contextText,
		},
		apply:  applyFn,
		source: text,
	})
}

func (p *TranslationPlan) walkBlocks(blocks []any) {
	for _, raw := range blocks {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		p.walkBlock(node)
	}
}

func (p *TranslationPlan) walkBlock(node map[string]any) {
	nodeType, _ := node["type"].(string)
	blockID, _ := node["id"].(string)

	switch nodeType {
	case "heading", "paragraph":
		content, _ := node["content"].([]any)
		p.extractInlineUnits(blockID, nodeType, content)

	case "blockquote", "callout":
		content, _ := node["content"].([]any)
		p.walkBlocks(content)

	case "bulletList", "orderedList":
		items, _ := node["content"].([]any)
		for _, rawItem := range items {
			item, ok := rawItem.(map[string]any)
			if !ok {
				continue
			}
			itemContent, _ := item["content"].([]any)
			p.walkBlocks(itemContent)
		}

	case "taskList":
		items, _ := node["content"].([]any)
		for _, rawItem := range items {
			item, ok := rawItem.(map[string]any)
			if !ok {
				continue
			}
			itemContent, _ := item["content"].([]any)
			p.walkBlocks(itemContent)
		}

	case "image":
		attrs, _ := node["attrs"].(map[string]any)
		if attrs != nil {
			if alt, ok := attrs["altText"].(string); ok && strings.TrimSpace(alt) != "" {
				attrsRef := attrs
				p.addTarget(blockID, UnitImageAltText, "image", alt, nil, "", func(val string) {
					attrsRef["altText"] = val
				})
			}
		}

	case "table":
		rows, _ := node["content"].([]any)
		for _, rawRow := range rows {
			row, ok := rawRow.(map[string]any)
			if !ok {
				continue
			}
			cells, _ := row["content"].([]any)
			for _, rawCell := range cells {
				cell, ok := rawCell.(map[string]any)
				if !ok {
					continue
				}
				cellContent, _ := cell["content"].([]any)
				p.walkBlocks(cellContent)
			}
		}

	case "steps":
		stepList, _ := node["content"].([]any)
		for _, rawStep := range stepList {
			step, ok := rawStep.(map[string]any)
			if !ok {
				continue
			}
			stepContent, _ := step["content"].([]any)
			p.walkBlocks(stepContent)
		}

	case "tabs":
		tabList, _ := node["content"].([]any)
		for _, rawTab := range tabList {
			tab, ok := rawTab.(map[string]any)
			if !ok {
				continue
			}
			tabID, _ := tab["id"].(string)
			if attrs, ok := tab["attrs"].(map[string]any); ok {
				if label, ok := attrs["label"].(string); ok && strings.TrimSpace(label) != "" {
					attrsRef := attrs
					p.addTarget(tabID, UnitTabLabel, "tab", label, nil, "", func(val string) {
						attrsRef["label"] = val
					})
				}
			}
			tabContent, _ := tab["content"].([]any)
			p.walkBlocks(tabContent)
		}

	case "details":
		if attrs, ok := node["attrs"].(map[string]any); ok {
			if summary, ok := attrs["summary"].(string); ok && strings.TrimSpace(summary) != "" {
				attrsRef := attrs
				p.addTarget(blockID, UnitDetailsSummary, "details", summary, nil, "", func(val string) {
					attrsRef["summary"] = val
				})
			}
		}
		content, _ := node["content"].([]any)
		p.walkBlocks(content)

	case "columns":
		colList, _ := node["content"].([]any)
		for _, rawCol := range colList {
			col, ok := rawCol.(map[string]any)
			if !ok {
				continue
			}
			if colContent, ok := col["content"].([]any); ok {
				p.walkBlocks(colContent)
			}
		}

	case "column":
		colContent, _ := node["content"].([]any)
		p.walkBlocks(colContent)

	case "codeBlock", "divider", "attachment", "snippetRef", "documentRef", "apiRef", "embed", "mathBlock", "mermaidBlock", "drawingBlock":
		// Strictly protected: byte-for-byte untouched.
	}
}

func (p *TranslationPlan) extractInlineUnits(blockID, nodeType string, inlines []any) {
	if len(inlines) == 0 {
		return
	}
	var contextBuilder strings.Builder
	for _, raw := range inlines {
		inline, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		switch inline["type"] {
		case "text":
			if txt, ok := inline["text"].(string); ok {
				contextBuilder.WriteString(txt)
			}
		case "hardBreak":
			contextBuilder.WriteByte('\n')
		case "mention":
			contextBuilder.WriteString("[mention]")
		case "inlineMath":
			if attrs, ok := inline["attrs"].(map[string]any); ok {
				if latex, _ := attrs["latex"].(string); latex != "" {
					contextBuilder.WriteByte('$')
					contextBuilder.WriteString(latex)
					contextBuilder.WriteByte('$')
				}
			}
		}
	}
	blockContext := strings.TrimSpace(contextBuilder.String())

	for _, raw := range inlines {
		inline, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if inline["type"] != "text" {
			continue
		}
		txt, ok := inline["text"].(string)
		if !ok || strings.TrimSpace(txt) == "" {
			continue
		}
		var markTypes []string
		if marks, ok := inline["marks"].([]any); ok {
			for _, rawMark := range marks {
				if mark, ok := rawMark.(map[string]any); ok {
					if mt, ok := mark["type"].(string); ok && mt != "" {
						markTypes = append(markTypes, mt)
					}
				}
			}
		}
		inlineRef := inline
		p.addTarget(blockID, UnitInlineText, nodeType, txt, markTypes, blockContext, func(val string) {
			inlineRef["text"] = val
		})
	}
}

// TranslateBatchWithChat calls an OpenAI-Compatible Chat endpoint to translate
// one TranslationBatch into targetLocale using strict JSON output.
func TranslateBatchWithChat(ctx context.Context, client *Client, ep ResolvedEndpoint, sourceLocale, targetLocale string, batch TranslationBatch) (BatchTranslationResult, error) {
	if client == nil {
		return BatchTranslationResult{}, errors.New("ai client is nil")
	}
	if len(batch.Items) == 0 {
		return BatchTranslationResult{Translations: map[string]string{}, Model: ep.Model}, nil
	}
	reqPayload := map[string]any{
		"sourceLocale": sourceLocale,
		"targetLocale": targetLocale,
		"items":        batch.Items,
	}
	encodedPayload, err := json.Marshal(reqPayload)
	if err != nil {
		return BatchTranslationResult{}, err
	}
	sysPrompt := "You are DocFabric's technical documentation translator. " +
		"Translate every item's \"text\" field from sourceLocale to targetLocale accurately while preserving technical accuracy, leading/trailing spacing where meaningful, and inline code identifiers when markTypes contains \"code\". " +
		"Do NOT invent HTML tags, markdown wrappers, or change item IDs. " +
		"Return ONLY a single JSON object with shape {\"translations\": {\"<id>\": \"<translated text>\"}} containing one string entry per input item id."
	respFormat := "json_object"
	resp, err := client.ChatCompletion(ctx, ep, ChatRequest{
		Messages: []ChatMessage{
			{Role: "system", Content: sysPrompt},
			{Role: "user", Content: string(encodedPayload)},
		},
		Temperature:     ep.Temperature,
		MaxOutputTokens: ep.MaxOutputTokens,
		ResponseFormat:  &respFormat,
	})
	if err != nil {
		return BatchTranslationResult{Model: ep.Model, Usage: resp.Usage}, err
	}
	parsed, parseErr := parseBatchTranslations(resp.Content)
	if parseErr != nil {
		return BatchTranslationResult{Model: resp.Model, Usage: resp.Usage}, parseErr
	}
	return BatchTranslationResult{
		Translations: parsed,
		Model:        resp.Model,
		Usage:        resp.Usage,
	}, nil
}

func parseBatchTranslations(raw string) (map[string]string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "empty translation response"}
	}
	if m := jsonFenceRe.FindStringSubmatch(trimmed); len(m) == 2 {
		trimmed = strings.TrimSpace(m[1])
	}
	var root map[string]any
	if err := json.Unmarshal([]byte(trimmed), &root); err != nil {
		return nil, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "malformed JSON translation payload"}
	}
	sourceMap := root
	if nested, ok := root["translations"]; ok {
		nestedMap, ok := nested.(map[string]any)
		if !ok {
			return nil, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "translations field must be a JSON object"}
		}
		sourceMap = nestedMap
	}
	out := make(map[string]string, len(sourceMap))
	for k, v := range sourceMap {
		str, ok := v.(string)
		if !ok {
			return nil, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: fmt.Sprintf("translation entry %q must be a string", k)}
		}
		out[k] = str
	}
	return out, nil
}

// TranslateBatchStreamWithChat streams a single TranslationBatch from an
// OpenAI-Compatible Chat endpoint via SSE, invoking onUnitDelta with clean
// unescaped text deltas per translation unit ID as tokens arrive, then validates
// the final JSON response identically to TranslateBatchWithChat.
func TranslateBatchStreamWithChat(
	ctx context.Context,
	client *Client,
	ep ResolvedEndpoint,
	sourceLocale string,
	targetLocale string,
	batch TranslationBatch,
	onUnitDelta func(unitID, delta string) error,
) (BatchTranslationResult, error) {
	if client == nil {
		return BatchTranslationResult{}, errors.New("ai client is nil")
	}
	if len(batch.Items) == 0 {
		return BatchTranslationResult{Translations: map[string]string{}, Model: ep.Model}, nil
	}
	reqPayload := map[string]any{
		"sourceLocale": sourceLocale,
		"targetLocale": targetLocale,
		"items":        batch.Items,
	}
	encodedPayload, err := json.Marshal(reqPayload)
	if err != nil {
		return BatchTranslationResult{}, err
	}
	sysPrompt := "You are DocFabric's technical documentation translator. " +
		"Translate every item's \"text\" field from sourceLocale to targetLocale accurately while preserving technical accuracy, leading/trailing spacing where meaningful, and inline code identifiers when markTypes contains \"code\". " +
		"Do NOT invent HTML tags, markdown wrappers, or change item IDs. " +
		"Return ONLY a single JSON object with shape {\"translations\": {\"<id>\": \"<translated text>\"}} containing one string entry per input item id."
	respFormat := "json_object"

	allowedIDs := make(map[string]struct{}, len(batch.Items))
	for _, item := range batch.Items {
		allowedIDs[item.ID] = struct{}{}
	}
	extractor := newStreamingTranslationExtractor(allowedIDs, onUnitDelta)

	resp, err := client.ChatCompletionStream(ctx, ep, ChatRequest{
		Messages: []ChatMessage{
			{Role: "system", Content: sysPrompt},
			{Role: "user", Content: string(encodedPayload)},
		},
		Temperature:     ep.Temperature,
		MaxOutputTokens: ep.MaxOutputTokens,
		ResponseFormat:  &respFormat,
	}, func(chunk ChatStreamChunk) error {
		if chunk.Delta == "" {
			return nil
		}
		return extractor.Feed(chunk.Delta)
	})
	if err != nil {
		return BatchTranslationResult{Model: ep.Model, Usage: resp.Usage}, err
	}
	parsed, parseErr := parseBatchTranslations(resp.Content)
	if parseErr != nil {
		return BatchTranslationResult{Model: resp.Model, Usage: resp.Usage}, parseErr
	}
	return BatchTranslationResult{
		Translations: parsed,
		Model:        resp.Model,
		Usage:        resp.Usage,
	}, nil
}

type streamExtractorState int

const (
	extScan streamExtractorState = iota
	extInString
	extAfterKey
	extExpectValue
)

type streamingTranslationExtractor struct {
	allowedIDs map[string]struct{}
	onDelta    func(unitID, delta string) error

	state        streamExtractorState
	braceDepth   int
	inKeyString  bool
	inValString  bool
	currentKey   string
	strBuf       strings.Builder
	escapeNext   bool
	unicodeCount int
	unicodeHex   [4]byte
	pendingHigh  rune
	hasHigh      bool
	utf8Carry    []byte
}

func newStreamingTranslationExtractor(allowedIDs map[string]struct{}, onDelta func(unitID, delta string) error) *streamingTranslationExtractor {
	return &streamingTranslationExtractor{
		allowedIDs: allowedIDs,
		onDelta:    onDelta,
		state:      extScan,
	}
}

func (e *streamingTranslationExtractor) Feed(chunk string) error {
	if e.onDelta == nil || chunk == "" {
		return nil
	}
	var out strings.Builder
	flushVal := func(force bool) error {
		if len(e.utf8Carry) > 0 {
			combined := make([]byte, 0, len(e.utf8Carry)+out.Len())
			combined = append(combined, e.utf8Carry...)
			combined = append(combined, out.String()...)
			out.Reset()
			e.utf8Carry = nil
			out.Write(combined)
		}
		if out.Len() == 0 {
			return nil
		}
		raw := out.String()
		out.Reset()
		if !force {
			// Hold back an incomplete trailing UTF-8 sequence (max 3 bytes)
			// until the next SSE chunk completes the rune.
			hold := 0
			for check := 1; check <= 3 && check <= len(raw); check++ {
				tail := raw[len(raw)-check:]
				b0 := tail[0]
				if b0 >= 0x80 && !utf8.FullRuneInString(tail) {
					hold = check
					break
				}
			}
			if hold > 0 {
				e.utf8Carry = append([]byte(nil), raw[len(raw)-hold:]...)
				raw = raw[:len(raw)-hold]
			}
		}
		if raw == "" {
			return nil
		}
		return e.onDelta(e.currentKey, raw)
	}

	for i := 0; i < len(chunk); i++ {
		b := chunk[i]
		if e.state == extInString {
			if e.unicodeCount > 0 {
				e.unicodeHex[4-e.unicodeCount] = b
				e.unicodeCount--
				if e.unicodeCount == 0 {
					v, err := strconv.ParseUint(string(e.unicodeHex[:]), 16, 16)
					if err == nil {
						r := rune(v)
						var decoded string
						if e.hasHigh {
							if utf16.IsSurrogate(r) && r >= 0xDC00 && r <= 0xDFFF {
								decoded = string(utf16.DecodeRune(e.pendingHigh, r))
								e.hasHigh = false
							} else {
								decoded = string(e.pendingHigh) + string(r)
								e.hasHigh = false
							}
						} else if utf16.IsSurrogate(r) && r >= 0xD800 && r <= 0xDBFF {
							e.pendingHigh = r
							e.hasHigh = true
						} else {
							decoded = string(r)
						}
						if decoded != "" {
							if e.inKeyString {
								e.strBuf.WriteString(decoded)
							} else if e.inValString {
								out.WriteString(decoded)
							}
						}
					}
				}
				continue
			}
			if e.escapeNext {
				e.escapeNext = false
				var decoded byte
				hasByte := true
				switch b {
				case '"', '\\', '/':
					decoded = b
				case 'n':
					decoded = '\n'
				case 'r':
					decoded = '\r'
				case 't':
					decoded = '\t'
				case 'b':
					decoded = '\b'
				case 'f':
					decoded = '\f'
				case 'u':
					e.unicodeCount = 4
					hasByte = false
				default:
					decoded = b
				}
				if hasByte {
					if e.inKeyString {
						e.strBuf.WriteByte(decoded)
					} else if e.inValString {
						out.WriteByte(decoded)
					}
				}
				continue
			}
			if b == '\\' {
				e.escapeNext = true
				continue
			}
			if b == '"' {
				if e.hasHigh {
					if e.inKeyString {
						e.strBuf.WriteRune(e.pendingHigh)
					} else if e.inValString {
						out.WriteRune(e.pendingHigh)
					}
					e.hasHigh = false
				}
				if e.inKeyString {
					e.currentKey = e.strBuf.String()
					e.strBuf.Reset()
					e.inKeyString = false
					e.state = extAfterKey
				} else if e.inValString {
					if err := flushVal(true); err != nil {
						return err
					}
					e.inValString = false
					e.currentKey = ""
					e.state = extScan
				}
				continue
			}
			if e.inKeyString {
				e.strBuf.WriteByte(b)
			} else if e.inValString {
				out.WriteByte(b)
			}
			continue
		}

		// Outside string literals
		switch b {
		case ' ', '\t', '\r', '\n':
			continue
		case '{':
			e.braceDepth++
			e.state = extScan
		case '}':
			if e.braceDepth > 0 {
				e.braceDepth--
			}
			e.state = extScan
		case ':':
			if e.state == extAfterKey {
				e.state = extExpectValue
			}
		case ',':
			e.state = extScan
		case '"':
			if e.state == extExpectValue {
				if _, ok := e.allowedIDs[e.currentKey]; ok {
					e.inValString = true
				} else {
					e.inValString = false
				}
				e.inKeyString = false
				e.state = extInString
			} else if e.braceDepth >= 1 {
				e.strBuf.Reset()
				e.inKeyString = true
				e.inValString = false
				e.state = extInString
			}
		default:
			if e.state == extAfterKey || e.state == extExpectValue {
				e.state = extScan
			}
		}
	}
	return flushVal(false)
}
