package kdoc

import (
	"encoding/json"
	"fmt"
	"strings"
)

// ExtractedBlock captures human-readable text for one block along with its
// owning top-level block ID so callers can index block-level hits (for example
// SQLite FTS5) while still jumping to or collapsing onto the outer container.
type ExtractedBlock struct {
	BlockID         string `json:"block_id"`
	TopLevelBlockID string `json:"top_level_block_id"`
	BlockType       string `json:"block_type"`
	HeadingLevel    int    `json:"heading_level,omitempty"`
	Text            string `json:"text"`
}

// HeadingItem records one heading entry for outline views and MCP navigation.
type HeadingItem struct {
	BlockID string `json:"block_id"`
	Level   int    `json:"level"`
	Text    string `json:"text"`
}

// DocumentLinkRef records one contiguous documentLink mark occurrence inside a
// KDoc body.
type DocumentLinkRef struct {
	OccurrenceID  string `json:"occurrence_id,omitempty"`
	SourceBlockID string `json:"source_block_id"`
	DocumentID    string `json:"document_id"`
	BlockID       string `json:"block_id,omitempty"`
}

// DrawingRef identifies one immutable drawing revision referenced by a
// drawingBlock node.
type DrawingRef struct {
	DrawingID string `json:"drawing_id"`
	Version   int64  `json:"version"`
}

// ExtractOptions supplies optional external overlays during extraction without
// coupling pkg/kdoc to storage or database layers.
type ExtractOptions struct {
	// DrawingTexts maps "<drawingId>:<version>" to preloaded searchable text
	// extracted from drawing revisions.
	DrawingTexts map[string]string
}

// ExtractedIndex holds all search, outline, link, asset, and drawing signals
// gathered in a single document-order traversal of a KDoc V1 document.
type ExtractedIndex struct {
	PlainText   string            `json:"plain_text"`
	Blocks      []ExtractedBlock  `json:"blocks"`
	Headings    []HeadingItem     `json:"headings"`
	DocLinks    []DocumentLinkRef `json:"doc_links"`
	AssetIDs    []string          `json:"asset_ids"`
	DrawingRefs []DrawingRef      `json:"drawing_refs"`
}

// ExtractIndex walks doc once in document order and returns its plain text,
// block-level entries, headings, documentLink references, asset IDs (both
// image and attachment), and drawing references.
func ExtractIndex(doc Document) ExtractedIndex {
	return ExtractIndexWithOptions(doc, ExtractOptions{})
}

// ExtractIndexWithOptions behaves like ExtractIndex while optionally overlaying
// preloaded drawing revision text from opts.DrawingTexts.
func ExtractIndexWithOptions(doc Document, opts ExtractOptions) ExtractedIndex {
	idx := ExtractedIndex{
		Blocks:      []ExtractedBlock{},
		Headings:    []HeadingItem{},
		DocLinks:    []DocumentLinkRef{},
		AssetIDs:    []string{},
		DrawingRefs: []DrawingRef{},
	}
	if doc == nil {
		return idx
	}
	w := indexWalker{
		opts:        opts,
		seenAssets:  map[string]bool{},
		seenDrawing: map[string]bool{},
		seenOccIDs:  map[string]bool{},
		out:         &idx,
	}
	w.blocks(nodeContent(doc), "")
	idx.PlainText = strings.TrimRight(w.plain.String(), "\n")
	return idx
}

type indexWalker struct {
	opts        ExtractOptions
	plain       strings.Builder
	seenAssets  map[string]bool
	seenDrawing map[string]bool
	seenOccIDs  map[string]bool
	out         *ExtractedIndex
}

func (w *indexWalker) blocks(nodes []any, topLevelBlockID string) {
	for _, raw := range nodes {
		block, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		blockID, _ := block["id"].(string)
		topID := topLevelBlockID
		if topID == "" {
			topID = blockID
		}
		blockType, _ := block["type"].(string)
		switch blockType {
		case "heading":
			text := w.inlines(nodeContent(block), blockID)
			level := int(nodeAttrInt64(block, "level"))
			w.out.Headings = append(w.out.Headings, HeadingItem{
				BlockID: blockID,
				Level:   level,
				Text:    text,
			})
			if strings.TrimSpace(text) != "" {
				w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
					BlockID:         blockID,
					TopLevelBlockID: topID,
					BlockType:       blockType,
					HeadingLevel:    level,
					Text:            text,
				})
			}
			w.plain.WriteString(text)
			w.plain.WriteByte('\n')

		case "paragraph":
			text := w.inlines(nodeContent(block), blockID)
			if strings.TrimSpace(text) != "" {
				w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
					BlockID:         blockID,
					TopLevelBlockID: topID,
					BlockType:       blockType,
					Text:            text,
				})
			}
			w.plain.WriteString(text)
			w.plain.WriteByte('\n')

		case "codeBlock":
			var parts []string
			for _, child := range nodeContent(block) {
				code, ok := child.(map[string]any)
				if !ok {
					continue
				}
				if text, ok := code["text"].(string); ok {
					parts = append(parts, text)
					w.plain.WriteString(text)
					w.plain.WriteByte('\n')
				}
			}
			if len(parts) > 0 {
				joined := strings.Join(parts, "\n")
				if strings.TrimSpace(joined) != "" {
					w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
						BlockID:         blockID,
						TopLevelBlockID: topID,
						BlockType:       blockType,
						Text:            joined,
					})
				}
			}

		case "mathBlock":
			if latex := nodeAttrString(block, "latex"); latex != "" {
				w.plain.WriteString(latex)
				w.plain.WriteByte('\n')
				if strings.TrimSpace(latex) != "" {
					w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
						BlockID:         blockID,
						TopLevelBlockID: topID,
						BlockType:       blockType,
						Text:            latex,
					})
				}
			}

		case "mermaidBlock":
			if code := nodeAttrString(block, "code"); code != "" {
				w.plain.WriteString(code)
				w.plain.WriteByte('\n')
				if strings.TrimSpace(code) != "" {
					w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
						BlockID:         blockID,
						TopLevelBlockID: topID,
						BlockType:       blockType,
						Text:            code,
					})
				}
			}

		case "image":
			w.recordAsset(nodeAttrString(block, "assetId"))
			if alt := nodeAttrString(block, "altText"); alt != "" {
				w.plain.WriteString(alt)
				w.plain.WriteByte('\n')
				if strings.TrimSpace(alt) != "" {
					w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
						BlockID:         blockID,
						TopLevelBlockID: topID,
						BlockType:       blockType,
						Text:            alt,
					})
				}
			}

		case "attachment":
			w.recordAsset(nodeAttrString(block, "assetId"))

		case "drawingBlock":
			drawingID := nodeAttrString(block, "drawingId")
			version := nodeAttrInt64(block, "version")
			if drawingID != "" && version >= 1 {
				key := fmt.Sprintf("%s:%d", drawingID, version)
				if !w.seenDrawing[key] {
					w.seenDrawing[key] = true
					w.out.DrawingRefs = append(w.out.DrawingRefs, DrawingRef{
						DrawingID: drawingID,
						Version:   version,
					})
				}
			}
			var parts []string
			if title := strings.TrimSpace(nodeAttrString(block, "title")); title != "" {
				w.plain.WriteString(title)
				w.plain.WriteByte('\n')
				parts = append(parts, title)
			}
			if w.opts.DrawingTexts != nil && drawingID != "" && version >= 1 {
				key := fmt.Sprintf("%s:%d", drawingID, version)
				if extracted := strings.TrimSpace(w.opts.DrawingTexts[key]); extracted != "" {
					w.plain.WriteString(extracted)
					w.plain.WriteByte('\n')
					parts = append(parts, extracted)
				}
			}
			if len(parts) > 0 {
				w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
					BlockID:         blockID,
					TopLevelBlockID: topID,
					BlockType:       blockType,
					Text:            strings.Join(parts, "\n"),
				})
			}

		case "tab":
			if label := nodeAttrString(block, "label"); label != "" {
				w.plain.WriteString(label)
				w.plain.WriteByte('\n')
				if strings.TrimSpace(label) != "" {
					w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
						BlockID:         blockID,
						TopLevelBlockID: topID,
						BlockType:       blockType,
						Text:            label,
					})
				}
			}
			w.blocks(nodeContent(block), topID)

		case "details":
			if summary := nodeAttrString(block, "summary"); summary != "" {
				w.plain.WriteString(summary)
				w.plain.WriteByte('\n')
				if strings.TrimSpace(summary) != "" {
					w.out.Blocks = append(w.out.Blocks, ExtractedBlock{
						BlockID:         blockID,
						TopLevelBlockID: topID,
						BlockType:       blockType,
						Text:            summary,
					})
				}
			}
			w.blocks(nodeContent(block), topID)

		case "divider", "snippetRef", "documentRef", "apiRef", "embed":
			// Leaf blocks without searchable text or asset/drawing references.

		default:
			// Container blocks (blockquote, bulletList, orderedList, taskList,
			// listItem, taskItem, table, tableRow, tableCell, tableHeader,
			// callout, steps, step, tabs, columns, column) recurse into content.
			w.blocks(nodeContent(block), topID)
		}
	}
}

func (w *indexWalker) inlines(nodes []any, sourceBlockID string) string {
	var b strings.Builder
	var previousOccID string
	for _, raw := range nodes {
		inline, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		var occID string
		if marks, ok := inline["marks"].([]any); ok {
			for _, rawMark := range marks {
				mark, ok := rawMark.(map[string]any)
				if !ok || mark["type"] != "documentLink" {
					continue
				}
				attrs, _ := mark["attrs"].(map[string]any)
				id, _ := attrs["occurrenceId"].(string)
				docID, _ := attrs["documentId"].(string)
				targetBlockID, _ := attrs["blockId"].(string)
				occID = id
				if docID == "" {
					break
				}
				if id != "" {
					if previousOccID != id && !w.seenOccIDs[id] {
						w.seenOccIDs[id] = true
						w.out.DocLinks = append(w.out.DocLinks, DocumentLinkRef{
							OccurrenceID:  id,
							SourceBlockID: sourceBlockID,
							DocumentID:    docID,
							BlockID:       targetBlockID,
						})
					}
				} else {
					w.out.DocLinks = append(w.out.DocLinks, DocumentLinkRef{
						SourceBlockID: sourceBlockID,
						DocumentID:    docID,
						BlockID:       targetBlockID,
					})
				}
				break
			}
		}
		previousOccID = occID
		switch inline["type"] {
		case "text":
			if text, ok := inline["text"].(string); ok {
				b.WriteString(text)
			}
		case "hardBreak":
			b.WriteByte('\n')
		case "inlineMath":
			if latex := nodeAttrString(inline, "latex"); latex != "" {
				b.WriteString(latex)
			}
		default:
			// mention carries a user ID, not searchable words.
		}
	}
	return b.String()
}

func (w *indexWalker) recordAsset(assetID string) {
	if assetID == "" || w.seenAssets[assetID] {
		return
	}
	w.seenAssets[assetID] = true
	w.out.AssetIDs = append(w.out.AssetIDs, assetID)
}

func nodeContent(node map[string]any) []any {
	content, _ := node["content"].([]any)
	return content
}

func nodeAttrString(node map[string]any, name string) string {
	attrs, _ := node["attrs"].(map[string]any)
	text, _ := attrs[name].(string)
	return text
}

func nodeAttrInt64(node map[string]any, name string) int64 {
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
