package search

import "strings"

// PlainText extracts the searchable text of one KDoc V1 body. The isolation
// contract fixes the source (the exact WorkingCopy body), not the algorithm:
// this walker keeps every human-readable string — inline text, code lines,
// tab labels, detail summaries and image alt text — in document order, and
// drops pure identity nodes (block IDs, mention user IDs, asset/snippet/API
// reference IDs) that carry no searchable words. Block-level segments are
// separated by newlines; the result is trimmed and deterministic.
func PlainText(body any) string {
	var builder textBuilder
	if document, ok := body.(map[string]any); ok {
		builder.blocks(contentOf(document))
	}
	return strings.TrimRight(builder.text.String(), "\n")
}

type textBuilder struct{ text strings.Builder }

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
