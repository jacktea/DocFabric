package transfer

import (
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

// NestingNormalizeStats records deterministic container-flattening actions
// performed during import normalization so callers can emit ImportWarnings.
type NestingNormalizeStats struct {
	FlattenedNestedTables   int
	FlattenedNestedTabs     int
	FlattenedNestedColumns  int
	FlattenedColumnsInTable int
	FlattenedOverDepth      int
}

// NormalizeKDocNesting enforces P2-T127 / ADR-067 nesting rules (no table-in-table,
// no tabs-in-tabs, no columns-in-columns, no columns-in-table, structural container
// depth <= 3, and 2..6 columns per columns block) on an imported KDoc document by
// deterministically flattening violating inner containers while preserving text,
// inline marks, lists, code blocks, and images.
func NormalizeKDocNesting(body map[string]any, ids *BlockIDAllocator) NestingNormalizeStats {
	var stats NestingNormalizeStats
	if body == nil {
		return stats
	}
	if ids == nil {
		ids = NewBlockIDAllocator()
	}
	rawContent, ok := body["content"].([]any)
	if !ok {
		return stats
	}
	body["content"] = normalizeBlockList(rawContent, false, false, false, 0, ids, &stats)
	return stats
}

func normalizeBlockList(
	blocks []any,
	inTable bool,
	inTabs bool,
	inColumns bool,
	depth int,
	ids *BlockIDAllocator,
	stats *NestingNormalizeStats,
) []any {
	out := make([]any, 0, len(blocks))
	for _, raw := range blocks {
		blk, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		blkType, _ := blk["type"].(string)
		if blkType == "column" {
			// Orphan column nodes are unwrapped into enclosing blocks.
			inner, _ := blk["content"].([]any)
			out = append(out, normalizeBlockList(inner, inTable, inTabs, inColumns, depth, ids, stats)...)
			continue
		}
		isStructural := kdoc.IsStructuralContainer(blkType)

		isNestedTable := blkType == "table" && inTable
		isNestedTabs := blkType == "tabs" && inTabs
		isNestedColumns := blkType == "columns" && inColumns
		isColumnsInTable := blkType == "columns" && inTable
		isOverDepth := isStructural && (depth+1 > kdoc.MaxStructuralNestingDepth)

		if isNestedTable || isNestedTabs || isNestedColumns || isColumnsInTable || isOverDepth {
			switch {
			case isNestedTable:
				stats.FlattenedNestedTables++
			case isNestedTabs:
				stats.FlattenedNestedTabs++
			case isNestedColumns:
				stats.FlattenedNestedColumns++
			case isColumnsInTable:
				stats.FlattenedColumnsInTable++
			default:
				stats.FlattenedOverDepth++
			}
			flattened := flattenStructuralBlock(blk, ids)
			out = append(out, normalizeBlockList(flattened, inTable, inTabs, inColumns, depth, ids, stats)...)
			continue
		}

		nextInTable := inTable || blkType == "table"
		nextInTabs := inTabs || blkType == "tabs"
		nextInColumns := inColumns || blkType == "columns"
		nextDepth := depth
		if isStructural {
			nextDepth++
		}

		switch blkType {
		case "table":
			if rows, ok := blk["content"].([]any); ok {
				for _, rRaw := range rows {
					row, ok := rRaw.(map[string]any)
					if !ok {
						continue
					}
					if cells, ok := row["content"].([]any); ok {
						for _, cRaw := range cells {
							cell, ok := cRaw.(map[string]any)
							if !ok {
								continue
							}
							cellBlocks, _ := cell["content"].([]any)
							normalized := normalizeBlockList(cellBlocks, true, nextInTabs, nextInColumns, nextDepth, ids, stats)
							cell["content"] = ensureMinOneBlock(normalized, ids)
						}
					}
				}
			}

		case "tabs":
			if tabs, ok := blk["content"].([]any); ok {
				for _, tRaw := range tabs {
					tab, ok := tRaw.(map[string]any)
					if !ok {
						continue
					}
					tabBlocks, _ := tab["content"].([]any)
					normalized := normalizeBlockList(tabBlocks, nextInTable, true, nextInColumns, nextDepth, ids, stats)
					tab["content"] = ensureMinOneBlock(normalized, ids)
				}
			}

		case "columns":
			rawCols, _ := blk["content"].([]any)
			validCols := make([]map[string]any, 0, len(rawCols))
			for _, cRaw := range rawCols {
				col, ok := cRaw.(map[string]any)
				if !ok {
					continue
				}
				if colType, _ := col["type"].(string); colType != "column" {
					continue
				}
				colBlocks, _ := col["content"].([]any)
				normalized := normalizeBlockList(colBlocks, nextInTable, nextInTabs, true, nextDepth, ids, stats)
				col["content"] = ensureMinOneBlock(normalized, ids)
				validCols = append(validCols, col)
			}
			if len(validCols) == 0 {
				continue
			}
			if len(validCols) < 2 {
				colBlocks, _ := validCols[0]["content"].([]any)
				out = append(out, colBlocks...)
				continue
			}
			if len(validCols) > 6 {
				sixthContent, _ := validCols[5]["content"].([]any)
				for _, extra := range validCols[6:] {
					extraBlocks, _ := extra["content"].([]any)
					sixthContent = append(sixthContent, extraBlocks...)
				}
				validCols[5]["content"] = ensureMinOneBlock(sixthContent, ids)
				validCols = validCols[:6]
			}
			colsAny := make([]any, len(validCols))
			for i, col := range validCols {
				colsAny[i] = col
			}
			blk["content"] = colsAny

		case "steps":
			if steps, ok := blk["content"].([]any); ok {
				for _, sRaw := range steps {
					step, ok := sRaw.(map[string]any)
					if !ok {
						continue
					}
					stepBlocks, _ := step["content"].([]any)
					normalized := normalizeBlockList(stepBlocks, nextInTable, nextInTabs, nextInColumns, nextDepth, ids, stats)
					step["content"] = ensureMinOneBlock(normalized, ids)
				}
			}

		case "bulletList", "orderedList", "taskList":
			if items, ok := blk["content"].([]any); ok {
				for _, iRaw := range items {
					item, ok := iRaw.(map[string]any)
					if !ok {
						continue
					}
					itemBlocks, _ := item["content"].([]any)
					// Lists do not increment structural container depth.
					normalized := normalizeBlockList(itemBlocks, nextInTable, nextInTabs, nextInColumns, depth, ids, stats)
					item["content"] = ensureMinOneBlock(normalized, ids)
				}
			}

		case "details", "callout", "blockquote":
			inner, _ := blk["content"].([]any)
			normalized := normalizeBlockList(inner, nextInTable, nextInTabs, nextInColumns, nextDepth, ids, stats)
			blk["content"] = ensureMinOneBlock(normalized, ids)
		}

		out = append(out, blk)
	}
	return out
}

func flattenStructuralBlock(blk map[string]any, ids *BlockIDAllocator) []any {
	blkType, _ := blk["type"].(string)
	var collected []any

	switch blkType {
	case "table":
		rows, _ := blk["content"].([]any)
		for _, rRaw := range rows {
			row, ok := rRaw.(map[string]any)
			if !ok {
				continue
			}
			cells, _ := row["content"].([]any)
			for _, cRaw := range cells {
				cell, ok := cRaw.(map[string]any)
				if !ok {
					continue
				}
				cellBlocks, _ := cell["content"].([]any)
				for _, cb := range cellBlocks {
					if m, ok := cb.(map[string]any); ok && isEmptyParagraphBlock(m) {
						continue
					}
					collected = append(collected, cb)
				}
			}
		}

	case "tabs":
		tabs, _ := blk["content"].([]any)
		for _, tRaw := range tabs {
			tab, ok := tRaw.(map[string]any)
			if !ok {
				continue
			}
			if attrs, ok := tab["attrs"].(map[string]any); ok {
				if label, _ := attrs["label"].(string); strings.TrimSpace(label) != "" && strings.TrimSpace(label) != "Tab" {
					collected = append(collected, boldTextParagraph(strings.TrimSpace(label), ids))
				}
			}
			tabBlocks, _ := tab["content"].([]any)
			collected = append(collected, tabBlocks...)
		}

	case "steps":
		steps, _ := blk["content"].([]any)
		for _, sRaw := range steps {
			step, ok := sRaw.(map[string]any)
			if !ok {
				continue
			}
			stepBlocks, _ := step["content"].([]any)
			collected = append(collected, stepBlocks...)
		}

	case "details":
		if attrs, ok := blk["attrs"].(map[string]any); ok {
			if summary, _ := attrs["summary"].(string); strings.TrimSpace(summary) != "" {
				collected = append(collected, boldTextParagraph(strings.TrimSpace(summary), ids))
			}
		}
		inner, _ := blk["content"].([]any)
		collected = append(collected, inner...)

	case "columns":
		cols, _ := blk["content"].([]any)
		for _, cRaw := range cols {
			col, ok := cRaw.(map[string]any)
			if !ok {
				continue
			}
			colBlocks, _ := col["content"].([]any)
			for _, cb := range colBlocks {
				if m, ok := cb.(map[string]any); ok && isEmptyParagraphBlock(m) {
					continue
				}
				collected = append(collected, cb)
			}
		}

	case "column":
		colBlocks, _ := blk["content"].([]any)
		collected = append(collected, colBlocks...)

	default:
		inner, _ := blk["content"].([]any)
		collected = append(collected, inner...)
	}

	return collected
}

func boldTextParagraph(text string, ids *BlockIDAllocator) map[string]any {
	return map[string]any{
		"type": "paragraph",
		"id":   ids.NextBlockID(),
		"content": []any{
			map[string]any{
				"type":  "text",
				"text":  text,
				"marks": []any{map[string]any{"type": "bold"}},
			},
		},
	}
}

func isEmptyParagraphBlock(blk map[string]any) bool {
	if blk["type"] != "paragraph" {
		return false
	}
	content, _ := blk["content"].([]any)
	return len(content) == 0
}

func ensureMinOneBlock(blocks []any, ids *BlockIDAllocator) []any {
	if len(blocks) > 0 {
		return blocks
	}
	return []any{
		map[string]any{
			"type":    "paragraph",
			"id":      ids.NextBlockID(),
			"content": []any{},
		},
	}
}
