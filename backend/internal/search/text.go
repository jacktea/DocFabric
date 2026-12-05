package search

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// DrawingTextRef identifies one immutable drawing revision referenced by a
// drawingBlock in KDoc.
type DrawingTextRef struct {
	DrawingID string
	Version   int64
}

// DrawingTextKey returns the canonical map key "<drawingId>:<version>" for
// passing preloaded drawing_revisions.extracted_text into search projection.
func DrawingTextKey(drawingID string, version int64) string {
	return fmt.Sprintf("%s:%d", drawingID, version)
}

// PlainText extracts the searchable text of one KDoc V1 body. The isolation
// contract fixes the source (the exact WorkingCopy body), not the algorithm:
// this walker keeps every human-readable string — inline text, code lines,
// tab labels, detail summaries, image alt text, and drawing titles — in
// document order, and drops pure identity nodes (block IDs, mention user IDs,
// asset/snippet/API reference IDs) that carry no searchable words. Block-level
// segments are separated by newlines; the result is trimmed and deterministic.
func PlainText(body any) string {
	return PlainTextWithDrawings(body, nil)
}

// PlainTextWithDrawings extracts searchable text from a KDoc V1 body and
// enriches drawingBlock nodes with preloaded drawing_revisions.extracted_text.
func PlainTextWithDrawings(body any, drawingTexts map[string]string) string {
	builder := textBuilder{drawingTexts: drawingTexts}
	if document, ok := body.(map[string]any); ok {
		builder.blocks(contentOf(document))
	}
	return strings.TrimRight(builder.text.String(), "\n")
}

// CollectDrawingRefs walks a decoded KDoc V1 body and returns all distinct
// (drawingId, version) pairs referenced by drawingBlock nodes.
func CollectDrawingRefs(body any) []DrawingTextRef {
	doc, ok := body.(map[string]any)
	if !ok {
		return nil
	}
	seen := map[string]bool{}
	var refs []DrawingTextRef
	var walk func(nodes []any)
	walk = func(nodes []any) {
		for _, node := range nodes {
			block, ok := node.(map[string]any)
			if !ok {
				continue
			}
			if block["type"] == "drawingBlock" {
				id := attrText(block, "drawingId")
				ver := attrInt64(block, "version")
				if id != "" && ver >= 1 {
					key := DrawingTextKey(id, ver)
					if !seen[key] {
						seen[key] = true
						refs = append(refs, DrawingTextRef{DrawingID: id, Version: ver})
					}
				}
				continue
			}
			if children := contentOf(block); len(children) > 0 {
				walk(children)
			}
		}
	}
	walk(contentOf(doc))
	return refs
}

// CollectDrawingRefsFromRaw inspects raw JSON KDoc payloads and returns distinct
// (drawingId, version) references, skipping JSON decoding when "drawingBlock"
// does not appear in the raw bytes.
func CollectDrawingRefsFromRaw(rawBodies ...[]byte) []DrawingTextRef {
	seen := map[string]bool{}
	var out []DrawingTextRef
	marker := []byte(`"drawingBlock"`)
	for _, raw := range rawBodies {
		if len(raw) == 0 || !bytes.Contains(raw, marker) {
			continue
		}
		var body any
		if err := json.Unmarshal(raw, &body); err != nil {
			continue
		}
		for _, ref := range CollectDrawingRefs(body) {
			key := DrawingTextKey(ref.DrawingID, ref.Version)
			if !seen[key] {
				seen[key] = true
				out = append(out, ref)
			}
		}
	}
	return out
}

// CollectDrawingRefsFromPublicationManifest returns every distinct
// (drawingId, version) referenced by drawingBlock nodes inside the inline KDoc
// bodies of a Publication Manifest (V1/V2/V3). The manifest envelope itself has
// no top-level "content", so CollectDrawingRefsFromRaw cannot be applied to it
// directly; each documents[*].body is walked instead.
func CollectDrawingRefsFromPublicationManifest(manifestBytes []byte) ([]DrawingTextRef, error) {
	var manifest struct {
		Documents []struct {
			Body json.RawMessage `json:"body"`
		} `json:"documents"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return nil, fmt.Errorf("parse publication manifest for drawing refs: %w", err)
	}
	bodies := make([][]byte, 0, len(manifest.Documents))
	for _, document := range manifest.Documents {
		if len(document.Body) > 0 {
			bodies = append(bodies, document.Body)
		}
	}
	return CollectDrawingRefsFromRaw(bodies...), nil
}

// LoadDrawingTexts batch-loads drawing_revisions.extracted_text for the given
// project-scoped (drawingId, version) references. When refs is empty, no query
// is issued.
func LoadDrawingTexts(ctx context.Context, q Queryer, projectID string, refs []DrawingTextRef) (map[string]string, error) {
	if q == nil || projectID == "" || len(refs) == 0 {
		return nil, nil
	}
	wanted := make(map[string]bool, len(refs))
	drawingIDs := make([]string, 0, len(refs))
	seenID := make(map[string]bool, len(refs))
	for _, ref := range refs {
		if ref.DrawingID == "" || ref.Version < 1 {
			continue
		}
		wanted[DrawingTextKey(ref.DrawingID, ref.Version)] = true
		if !seenID[ref.DrawingID] {
			seenID[ref.DrawingID] = true
			drawingIDs = append(drawingIDs, ref.DrawingID)
		}
	}
	if len(drawingIDs) == 0 {
		return nil, nil
	}
	rows, err := q.Query(ctx, `SELECT dr.drawing_id, dr.version, dr.extracted_text
 FROM drawing_revisions dr
 WHERE dr.project_id=$1 AND dr.drawing_id = ANY($2)`, projectID, drawingIDs)
	if err != nil {
		return nil, fmt.Errorf("load drawing extracted text: %w", err)
	}
	defer rows.Close()
	out := make(map[string]string, len(wanted))
	for rows.Next() {
		var id string
		var version int64
		var extracted string
		if err := rows.Scan(&id, &version, &extracted); err != nil {
			return nil, fmt.Errorf("scan drawing extracted text: %w", err)
		}
		key := DrawingTextKey(id, version)
		if wanted[key] && strings.TrimSpace(extracted) != "" {
			out[key] = extracted
		}
	}
	return out, rows.Err()
}

type textBuilder struct {
	text         strings.Builder
	drawingTexts map[string]string
}

// blocks walks block-level nodes. Unknown node shapes contribute nothing:
// the stored bodies are schema-validated KDoc, so unknown means "no text".
func (b *textBuilder) blocks(blocks []any) {
	for _, node := range blocks {
		block, ok := node.(map[string]any)
		if !ok {
			continue
		}
		switch block["type"] {
		case "heading", "paragraph":
			b.inlines(contentOf(block))
			b.lineBreak()
		case "codeBlock":
			for _, child := range contentOf(block) {
				code, ok := child.(map[string]any)
				if !ok {
					continue
				}
				if text, ok := code["text"].(string); ok {
					b.text.WriteString(text)
					b.lineBreak()
				}
			}
		case "mathBlock":
			if latex := attrText(block, "latex"); latex != "" {
				b.text.WriteString(latex)
				b.lineBreak()
			}
		case "mermaidBlock":
			if code := attrText(block, "code"); code != "" {
				b.text.WriteString(code)
				b.lineBreak()
			}
		case "image":
			if alt := attrText(block, "altText"); alt != "" {
				b.text.WriteString(alt)
				b.lineBreak()
			}
		case "drawingBlock":
			title := strings.TrimSpace(attrText(block, "title"))
			if title != "" {
				b.text.WriteString(title)
				b.lineBreak()
			}
			if b.drawingTexts != nil {
				drawingID := attrText(block, "drawingId")
				version := attrInt64(block, "version")
				if drawingID != "" && version >= 1 {
					if extracted := strings.TrimSpace(b.drawingTexts[DrawingTextKey(drawingID, version)]); extracted != "" {
						b.text.WriteString(extracted)
						b.lineBreak()
					}
				}
			}
		case "tab":
			if label := attrText(block, "label"); label != "" {
				b.text.WriteString(label)
				b.lineBreak()
			}
			b.blocks(contentOf(block))
		case "details":
			if summary := attrText(block, "summary"); summary != "" {
				b.text.WriteString(summary)
				b.lineBreak()
			}
			b.blocks(contentOf(block))
		default:
			// Container blocks (lists, tables, callouts, steps, blockquotes,
			// task items) recurse; leaf blocks (divider, references, embed,
			// attachment) have no searchable text.
			b.blocks(contentOf(block))
		}
	}
}

// inlines walks inline nodes inside one heading or paragraph.
func (b *textBuilder) inlines(inlines []any) {
	for _, node := range inlines {
		inline, ok := node.(map[string]any)
		if !ok {
			continue
		}
		switch inline["type"] {
		case "text":
			if text, ok := inline["text"].(string); ok {
				b.text.WriteString(text)
			}
		case "hardBreak":
			b.lineBreak()
		case "inlineMath":
			if latex := attrText(inline, "latex"); latex != "" {
				b.text.WriteString(latex)
			}
		default:
			// mention carries a user ID, not words.
		}
	}
}

func (b *textBuilder) lineBreak() { b.text.WriteString("\n") }

func contentOf(node map[string]any) []any {
	content, _ := node["content"].([]any)
	return content
}

func attrText(node map[string]any, name string) string {
	attrs, _ := node["attrs"].(map[string]any)
	text, _ := attrs[name].(string)
	return text
}

func attrInt64(node map[string]any, name string) int64 {
	attrs, _ := node["attrs"].(map[string]any)
	switch v := attrs[name].(type) {
	case int:
		return int64(v)
	case int64:
		return v
	case float64:
		return int64(v)
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return n
		}
		return 0
	default:
		return 0
	}
}
