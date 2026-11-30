package core

import (
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"
)

const removedMemberDisplayName = "已移除成员"

const maxBlockExcerptRunes = 80

func nullableText(value string) nullable.Nullable[string] {
	if strings.TrimSpace(value) == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(value)
}

func (s *projectSession) resolveMemberDisplayName(orgID, userID string) (string, error) {
	if userID == "" {
		return removedMemberDisplayName, nil
	}
	var name *string
	err := s.tx.QueryRow(s.ctx, `SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om
 JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND om.user_id=$2`, orgID, userID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return removedMemberDisplayName, nil
	}
	if err != nil {
		return "", err
	}
	if name == nil {
		return removedMemberDisplayName, nil
	}
	return *name, nil
}

func (s *projectSession) resolveProjectMemberDisplayName(projectID, userID string) (string, error) {
	if userID == "" {
		return removedMemberDisplayName, nil
	}
	var name *string
	err := s.tx.QueryRow(s.ctx, `SELECT NULLIF(btrim(u.display_name),'') FROM projects pr
 JOIN organization_memberships om ON om.organization_id=pr.organization_id AND om.user_id=$2
 JOIN users u ON u.id=om.user_id
 WHERE pr.id=$1`, projectID, userID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return removedMemberDisplayName, nil
	}
	if err != nil {
		return "", err
	}
	if name == nil {
		return removedMemberDisplayName, nil
	}
	return *name, nil
}

func truncateRunes(value string, limit int) string {
	trimmed := strings.Join(strings.Fields(value), " ")
	if trimmed == "" || limit <= 0 {
		return ""
	}
	runes := []rune(trimmed)
	if len(runes) <= limit {
		return trimmed
	}
	if limit == 1 {
		return "…"
	}
	return string(runes[:limit-1]) + "…"
}

func kdocNodeText(node map[string]any) string {
	nodeType, _ := node["type"].(string)
	switch nodeType {
	case "text":
		text, _ := node["text"].(string)
		return text
	case "hardBreak":
		return " "
	case "mathBlock", "inlineMath":
		attrs, _ := node["attrs"].(map[string]any)
		if latex, _ := attrs["latex"].(string); strings.TrimSpace(latex) != "" {
			return strings.TrimSpace(latex)
		}
		return ""
	case "mermaidBlock":
		attrs, _ := node["attrs"].(map[string]any)
		if code, _ := attrs["code"].(string); strings.TrimSpace(code) != "" {
			return strings.TrimSpace(code)
		}
		return ""
	case "image":
		attrs, _ := node["attrs"].(map[string]any)
		if alt, _ := attrs["altText"].(string); strings.TrimSpace(alt) != "" {
			return "[图片: " + strings.TrimSpace(alt) + "]"
		}
		return ""
	case "attachment":
		attrs, _ := node["attrs"].(map[string]any)
		if name, _ := attrs["fileName"].(string); strings.TrimSpace(name) != "" {
			return "[附件: " + strings.TrimSpace(name) + "]"
		}
		return ""
	case "apiRef":
		attrs, _ := node["attrs"].(map[string]any)
		if op, _ := attrs["operationId"].(string); strings.TrimSpace(op) != "" {
			return "API: " + strings.TrimSpace(op)
		}
		return ""
	case "documentRef", "snippetRef", "divider", "embed":
		return ""
	}
	var parts []string
	if attrs, ok := node["attrs"].(map[string]any); ok {
		switch nodeType {
		case "tab":
			if label, _ := attrs["label"].(string); strings.TrimSpace(label) != "" {
				parts = append(parts, strings.TrimSpace(label))
			}
		case "details":
			if summary, _ := attrs["summary"].(string); strings.TrimSpace(summary) != "" {
				parts = append(parts, strings.TrimSpace(summary))
			}
		}
	}
	if content, ok := node["content"].([]any); ok {
		inline := nodeType == "paragraph" || nodeType == "heading" || nodeType == "codeBlock"
		if inline {
			var b strings.Builder
			for _, child := range content {
				if cm, ok := child.(map[string]any); ok {
					b.WriteString(kdocNodeText(cm))
				}
			}
			if b.Len() > 0 {
				parts = append(parts, b.String())
			}
		} else {
			for _, child := range content {
				if cm, ok := child.(map[string]any); ok {
					if t := strings.TrimSpace(kdocNodeText(cm)); t != "" {
						parts = append(parts, t)
					}
				}
			}
		}
	}
	return strings.Join(parts, " ")
}

type kdocLocated struct {
	node      map[string]any
	ancestors []map[string]any
	parent    []any
	index     int
}

func findBlockByID(root map[string]any, blockID string) *kdocLocated {
	if blockID == "" {
		return nil
	}
	var walk func(node map[string]any, ancestors []map[string]any, parent []any, idx int) *kdocLocated
	walk = func(node map[string]any, ancestors []map[string]any, parent []any, idx int) *kdocLocated {
		nodeType, _ := node["type"].(string)
		if id, _ := node["id"].(string); id == blockID && nodeType != "text" {
			return &kdocLocated{node: node, ancestors: ancestors, parent: parent, index: idx}
		}
		content, _ := node["content"].([]any)
		nextAncestors := append(append([]map[string]any{}, ancestors...), node)
		for i, child := range content {
			cm, ok := child.(map[string]any)
			if !ok {
				continue
			}
			if found := walk(cm, nextAncestors, content, i); found != nil {
				return found
			}
		}
		return nil
	}
	return walk(root, nil, nil, -1)
}

func findBlockByPointer(root map[string]any, pointer string) *kdocLocated {
	if pointer == "" || !strings.HasPrefix(pointer, "/") {
		return nil
	}
	segments := strings.Split(strings.TrimPrefix(pointer, "/"), "/")
	var cur any = root
	var ancestors []map[string]any
	var lastBlock *kdocLocated
	for _, rawSeg := range segments {
		seg := strings.ReplaceAll(strings.ReplaceAll(rawSeg, "~1", "/"), "~0", "~")
		if seg == "marks" {
			break
		}
		switch typed := cur.(type) {
		case map[string]any:
			if seg == "content" {
				cur = typed["content"]
				continue
			}
			next, ok := typed[seg]
			if !ok {
				return lastBlock
			}
			cur = next
		case []any:
			idx, err := strconv.Atoi(seg)
			if err != nil || idx < 0 || idx >= len(typed) {
				return lastBlock
			}
			child, ok := typed[idx].(map[string]any)
			if !ok {
				return lastBlock
			}
			nodeType, _ := child["type"].(string)
			if nodeType != "text" {
				lastBlock = &kdocLocated{
					node:      child,
					ancestors: append([]map[string]any{}, ancestors...),
					parent:    typed,
					index:     idx,
				}
				ancestors = append(ancestors, child)
			}
			cur = child
		default:
			return lastBlock
		}
	}
	return lastBlock
}

// extractBlockExcerpt derives a short human-readable snippet for a block in a
// KDoc body. For text-bearing blocks (paragraphs, headings, list items, etc.)
// it returns the normalized block text; for void reference blocks (snippetRef,
// documentRef, apiRef, attachment) it checks enclosing container labels or the
// nearest preceding heading in the same container.
func extractBlockExcerpt(body any, blockID, pointer string) string {
	doc, ok := body.(map[string]any)
	if !ok || doc == nil {
		return ""
	}
	located := findBlockByID(doc, blockID)
	if located == nil {
		located = findBlockByPointer(doc, pointer)
	}
	if located == nil {
		return ""
	}
	if text := truncateRunes(kdocNodeText(located.node), maxBlockExcerptRunes); text != "" {
		return text
	}
	for i := len(located.ancestors) - 1; i >= 0; i-- {
		anc := located.ancestors[i]
		ancType, _ := anc["type"].(string)
		if ancType == "document" {
			break
		}
		if attrs, ok := anc["attrs"].(map[string]any); ok {
			if ancType == "tab" {
				if label, _ := attrs["label"].(string); strings.TrimSpace(label) != "" {
					return truncateRunes("选项卡「"+strings.TrimSpace(label)+"」", maxBlockExcerptRunes)
				}
			}
			if ancType == "details" {
				if summary, _ := attrs["summary"].(string); strings.TrimSpace(summary) != "" {
					return truncateRunes("折叠块「"+strings.TrimSpace(summary)+"」", maxBlockExcerptRunes)
				}
			}
		}
		if text := truncateRunes(kdocNodeText(anc), maxBlockExcerptRunes); text != "" {
			return text
		}
	}
	if located.parent != nil && located.index > 0 {
		for i := located.index - 1; i >= 0; i-- {
			prev, ok := located.parent[i].(map[string]any)
			if !ok {
				continue
			}
			if prev["type"] == "heading" {
				if headingText := strings.Join(strings.Fields(kdocNodeText(prev)), " "); headingText != "" {
					if utf8.RuneCountInString(headingText) > maxBlockExcerptRunes-8 {
						headingText = truncateRunes(headingText, maxBlockExcerptRunes-8)
					}
					return "章节「" + headingText + "」"
				}
			}
		}
	}
	return ""
}
