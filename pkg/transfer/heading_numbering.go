package transfer

import (
	"fmt"
	"strings"
)

// FormatOrderedMarker formats an ordered list item marker using the ADR-067
// 3-layer cycle:
//
//	depth % 3 == 0 -> decimal ("1.")
//	depth % 3 == 1 -> lower-alpha ("a.", "aa.")
//	depth % 3 == 2 -> lower-roman ("i.", "iv.")
func FormatOrderedMarker(value, depth int) string {
	if value < 1 {
		value = 1
	}
	cycle := ((depth % 3) + 3) % 3
	switch cycle {
	case 1:
		return formatLowerAlpha(value) + "."
	case 2:
		return formatLowerRoman(value) + "."
	default:
		return fmt.Sprintf("%d.", value)
	}
}

func formatLowerAlpha(value int) string {
	if value < 1 {
		return "a"
	}
	var out strings.Builder
	buf := make([]byte, 0, 8)
	for value > 0 {
		value--
		buf = append(buf, byte('a'+(value%26)))
		value /= 26
	}
	for i := len(buf) - 1; i >= 0; i-- {
		out.WriteByte(buf[i])
	}
	return out.String()
}

func formatLowerRoman(value int) string {
	if value > 3999 {
		return fmt.Sprintf("%d", value)
	}
	if value < 1 {
		return "i"
	}
	units := []struct {
		val int
		sym string
	}{
		{1000, "m"},
		{900, "cm"},
		{500, "d"},
		{400, "cd"},
		{100, "c"},
		{90, "xc"},
		{50, "l"},
		{40, "xl"},
		{10, "x"},
		{9, "ix"},
		{5, "v"},
		{4, "iv"},
		{1, "i"},
	}
	var out strings.Builder
	rem := value
	for _, u := range units {
		for rem >= u.val {
			out.WriteString(u.sym)
			rem -= u.val
		}
	}
	return out.String()
}

// NormalizeHeadingLevel clamps/normalizes a heading level into 1..6, defaulting
// to 2 when missing or out of range (matching @docfabric/kdoc-renderer).
func NormalizeHeadingLevel(raw any) int {
	switch v := raw.(type) {
	case int:
		if v >= 1 && v <= 6 {
			return v
		}
	case int64:
		if v >= 1 && v <= 6 {
			return int(v)
		}
	case float64:
		iv := int(v)
		if float64(iv) == v && iv >= 1 && iv <= 6 {
			return iv
		}
	}
	return 2
}

// HeadingNumberingConfig extracts heading level, explicit numbering opt-in,
// and optional positive numberingStart from heading.attrs.
func HeadingNumberingConfig(attrs map[string]any) (enabled bool, level int, start int, hasStart bool) {
	level = NormalizeHeadingLevel(attrs["level"])
	if b, ok := attrs["numbering"].(bool); ok {
		enabled = b
	}
	if !enabled || attrs == nil {
		return enabled, level, 0, false
	}
	if rawStart, exists := attrs["numberingStart"]; exists && rawStart != nil {
		switch v := rawStart.(type) {
		case int:
			if v >= 1 {
				return enabled, level, v, true
			}
		case int64:
			if v >= 1 {
				return enabled, level, int(v), true
			}
		case float64:
			iv := int(v)
			if float64(iv) == v && iv >= 1 {
				return enabled, level, iv, true
			}
		}
	}
	return enabled, level, 0, false
}

// HeadingTracker maintains a 6-level mutable counter matching ADR-067 §D3 and
// packages/kdoc-renderer/src/numbering.ts.
type HeadingTracker struct {
	counters [6]int
}

// NewHeadingTracker allocates a fresh 6-level heading numbering tracker.
func NewHeadingTracker() *HeadingTracker {
	return &HeadingTracker{}
}

// Advance steps the counter for one numbered heading and returns its formatted
// dot-separated label (e.g. "1", "1.1", "1.1.1").
func (t *HeadingTracker) Advance(level int, start int, hasStart bool) string {
	norm := NormalizeHeadingLevel(level)
	idx := norm - 1
	if hasStart && start >= 1 {
		t.counters[idx] = start
	} else {
		t.counters[idx]++
	}
	for i := idx + 1; i < 6; i++ {
		t.counters[i] = 0
	}
	parts := make([]string, 0, idx+1)
	for i := 0; i <= idx; i++ {
		val := t.counters[i]
		if val <= 0 {
			val = 1
		}
		parts = append(parts, fmt.Sprintf("%d", val))
	}
	return strings.Join(parts, ".")
}

// NextForBlock advances the tracker when blk is a heading with
// attrs.numbering == true, returning the formatted label or "" otherwise.
func (t *HeadingTracker) NextForBlock(blk ResolvedBlock) string {
	if blk.Type != "heading" {
		return ""
	}
	enabled, level, start, hasStart := HeadingNumberingConfig(blk.Attrs)
	if !enabled {
		return ""
	}
	return t.Advance(level, start, hasStart)
}

// ComputeHeadingNumbers walks a ResolvedBlock tree in document DFS order and
// returns a map keyed by non-empty blk.ID -> formatted heading number string.
// Callers whose headings might lack IDs can use HeadingTracker directly in DFS
// rendering order.
func ComputeHeadingNumbers(blocks []ResolvedBlock) map[string]string {
	out := make(map[string]string)
	tracker := NewHeadingTracker()
	var walk func(list []ResolvedBlock)
	walk = func(list []ResolvedBlock) {
		for _, blk := range list {
			if blk.Type == "codeBlock" {
				continue
			}
			if blk.Type == "heading" {
				if label := tracker.NextForBlock(blk); label != "" && blk.ID != "" {
					out[blk.ID] = label
				}
				continue
			}
			if len(blk.Content) > 0 {
				walk(blk.Content)
			}
		}
	}
	walk(blocks)
	return out
}
