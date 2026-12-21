package transfer

import (
	"encoding/json"
	"sort"
	"strconv"
	"strings"
)

const (
	inheritSimilarityThreshold = 0.45
	inheritSimilarityWindow    = 8
	inheritMaxLCSCells         = 250000
)

var inheritContainerTypes = map[string]bool{
	"blockquote":  true,
	"callout":     true,
	"bulletList":  true,
	"orderedList": true,
	"taskList":    true,
	"listItem":    true,
	"taskItem":    true,
	"table":       true,
	"tableRow":    true,
	"tableCell":   true,
	"tableHeader": true,
	"steps":       true,
	"step":        true,
	"tabs":        true,
	"tab":         true,
	"columns":     true,
	"column":      true,
	"details":     true,
}

var inheritCompatibleTextTypes = map[string]bool{
	"paragraph":  true,
	"heading":    true,
	"blockquote": true,
}

type inheritPair struct {
	left  int
	right int
	score float64
	dist  int
}

// InheritBlockIDs aligns an imported KDoc body against an existing draft body
// using canonical exact-content LCS plus local-window bigram Dice similarity,
// reusing valid existing block IDs wherever possible and assigning collision-free
// fresh IDs to unmatched blocks. The input maps are never mutated.
func InheritBlockIDs(existingBody, importedBody map[string]any) map[string]any {
	if importedBody == nil {
		return nil
	}
	cloned := cloneGenericMap(importedBody)
	if existingBody == nil {
		return cloned
	}
	existingContent, okE := existingBody["content"].([]any)
	importedContent, okI := cloned["content"].([]any)
	if !okE || !okI || len(existingContent) == 0 || len(importedContent) == 0 {
		return cloned
	}

	claimed := make(map[string]bool)
	inherited := make(map[string]string)

	inheritAlignList(existingContent, importedContent, "", claimed, inherited)

	alloc := NewBlockIDAllocatorWithUsed(claimed)
	assignInheritedBlockIDs(importedContent, "", inherited, alloc)
	return cloned
}

func cloneGenericMap(src map[string]any) map[string]any {
	raw, err := json.Marshal(src)
	if err != nil {
		return src
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return src
	}
	return out
}

func inheritAlignList(existing, imported []any, parentPath string, claimed map[string]bool, inherited map[string]string) {
	nL := len(existing)
	nR := len(imported)
	if nL == 0 || nR == 0 {
		return
	}

	leftNodes := make([]map[string]any, nL)
	rightNodes := make([]map[string]any, nR)
	leftSig := make([]string, nL)
	rightSig := make([]string, nR)
	for i := 0; i < nL; i++ {
		if m, ok := existing[i].(map[string]any); ok {
			leftNodes[i] = m
			leftSig[i] = canonicalInheritSignature(m)
		}
	}
	for j := 0; j < nR; j++ {
		if m, ok := imported[j].(map[string]any); ok {
			rightNodes[j] = m
			rightSig[j] = canonicalInheritSignature(m)
		}
	}

	usedL := make([]bool, nL)
	usedR := make([]bool, nR)
	var pairs []inheritPair

	// Stage A: exact canonical content LCS (ignoring block IDs, split adjacent
	// identical-mark text runs, and default-equivalent attributes).
	if nL*nR <= inheritMaxLCSCells {
		cols := nR + 1
		dp := make([]int32, (nL+1)*cols)
		for i := nL - 1; i >= 0; i-- {
			row := i * cols
			nextRow := (i + 1) * cols
			for j := nR - 1; j >= 0; j-- {
				if leftNodes[i] != nil && rightNodes[j] != nil && leftSig[i] == rightSig[j] {
					dp[row+j] = dp[nextRow+j+1] + 1
				} else {
					a := dp[nextRow+j]
					b := dp[row+j+1]
					if a >= b {
						dp[row+j] = a
					} else {
						dp[row+j] = b
					}
				}
			}
		}
		i, j := 0, 0
		for i < nL && j < nR {
			if leftNodes[i] != nil && rightNodes[j] != nil && leftSig[i] == rightSig[j] {
				pairs = append(pairs, inheritPair{left: i, right: j, score: 1})
				usedL[i] = true
				usedR[j] = true
				i++
				j++
			} else if dp[(i+1)*cols+j] >= dp[i*cols+j+1] {
				i++
			} else {
				j++
			}
		}
	} else {
		rightBuckets := make(map[string][]int, nR)
		for j := 0; j < nR; j++ {
			if rightNodes[j] == nil {
				continue
			}
			rightBuckets[rightSig[j]] = append(rightBuckets[rightSig[j]], j)
		}
		var rawMatches []inheritPair
		for i := 0; i < nL; i++ {
			if leftNodes[i] == nil {
				continue
			}
			bucket := rightBuckets[leftSig[i]]
			for _, rIdx := range bucket {
				if !usedR[rIdx] {
					usedR[rIdx] = true
					rawMatches = append(rawMatches, inheritPair{left: i, right: rIdx, score: 1})
					break
				}
			}
		}
		for k := range usedR {
			usedR[k] = false
		}
		for _, p := range longestIncreasingPairs(rawMatches) {
			pairs = append(pairs, p)
			usedL[p.left] = true
			usedR[p.right] = true
		}
	}

	// Also pair remaining exact canonical matches (moved unchanged blocks).
	// Skip dividers and empty paragraphs so deleting one in one section and inserting
	// another elsewhere does not cross-inherit an unrelated block ID.
	isNonMovableExact := func(node map[string]any) bool {
		t := canonicalBlockType(node)
		return t == "divider" || (t == "paragraph" && inheritReadableText(node) == "")
	}
	movedBuckets := make(map[string][]int)
	for j := 0; j < nR; j++ {
		if rightNodes[j] == nil || usedR[j] || isNonMovableExact(rightNodes[j]) {
			continue
		}
		movedBuckets[rightSig[j]] = append(movedBuckets[rightSig[j]], j)
	}
	for i := 0; i < nL; i++ {
		if leftNodes[i] == nil || usedL[i] || isNonMovableExact(leftNodes[i]) {
			continue
		}
		for _, rIdx := range movedBuckets[leftSig[i]] {
			if !usedR[rIdx] {
				pairs = append(pairs, inheritPair{left: i, right: rIdx, score: 1})
				usedL[i] = true
				usedR[rIdx] = true
				break
			}
		}
	}

	// Stage B: local-window bigram Dice similarity for compatible types, plus
	// exact assetId matching for image blocks.
	skeleton := longestIncreasingPairs(pairs)
	projectRight := func(lIdx int) float64 {
		if len(skeleton) == 0 {
			if nL <= 1 || nR <= 1 {
				return float64(lIdx)
			}
			return float64(lIdx) / float64(nL-1) * float64(nR-1)
		}
		prevL, prevR := -1, -1
		nextL, nextR := nL, nR
		for _, p := range skeleton {
			if p.left < lIdx {
				prevL, prevR = p.left, p.right
			} else {
				nextL, nextR = p.left, p.right
				break
			}
		}
		spanL := nextL - prevL
		if spanL < 1 {
			spanL = 1
		}
		return float64(prevR) + float64(lIdx-prevL)/float64(spanL)*float64(nextR-prevR)
	}

	var leftText []map[string]int
	var leftLen []int
	var rightText []map[string]int
	var rightLen []int
	leftText = make([]map[string]int, nL)
	leftLen = make([]int, nL)
	rightText = make([]map[string]int, nR)
	rightLen = make([]int, nR)
	for i := 0; i < nL; i++ {
		if !usedL[i] && leftNodes[i] != nil {
			leftText[i], leftLen[i] = inheritBigramProfile(inheritReadableText(leftNodes[i]))
		}
	}
	for j := 0; j < nR; j++ {
		if !usedR[j] && rightNodes[j] != nil {
			rightText[j], rightLen[j] = inheritBigramProfile(inheritReadableText(rightNodes[j]))
		}
	}

	var candidates []inheritPair
	for i := 0; i < nL; i++ {
		if usedL[i] || leftNodes[i] == nil {
			continue
		}
		lType := canonicalBlockType(leftNodes[i])
		expectedR := projectRight(i)
		lAsset := inheritImageAssetID(leftNodes[i])
		for j := 0; j < nR; j++ {
			if usedR[j] || rightNodes[j] == nil {
				continue
			}
			dist := int(expectedR - float64(j))
			if dist < 0 {
				dist = -dist
			}
			if dist > inheritSimilarityWindow {
				continue
			}
			rType := canonicalBlockType(rightNodes[j])
			if !inheritTypesCompatible(lType, rType) {
				continue
			}
			if lType == "image" && rType == "image" {
				rAsset := inheritImageAssetID(rightNodes[j])
				if lAsset != "" && lAsset == rAsset {
					candidates = append(candidates, inheritPair{left: i, right: j, score: 1, dist: dist})
				}
				continue
			}
			score := inheritDiceScore(leftText[i], leftLen[i], rightText[j], rightLen[j])
			if score >= inheritSimilarityThreshold {
				candidates = append(candidates, inheritPair{left: i, right: j, score: score, dist: dist})
			}
		}
	}

	sort.Slice(candidates, func(a, b int) bool {
		if candidates[a].score != candidates[b].score {
			return candidates[a].score > candidates[b].score
		}
		if candidates[a].dist != candidates[b].dist {
			return candidates[a].dist < candidates[b].dist
		}
		if candidates[a].left != candidates[b].left {
			return candidates[a].left < candidates[b].left
		}
		return candidates[a].right < candidates[b].right
	})
	for _, c := range candidates {
		if usedL[c.left] || usedR[c.right] {
			continue
		}
		usedL[c.left] = true
		usedR[c.right] = true
		pairs = append(pairs, c)
	}

	for _, p := range pairs {
		lNode := leftNodes[p.left]
		rNode := rightNodes[p.right]
		childPath := joinInheritPath(parentPath, p.right)
		if eID, ok := lNode["id"].(string); ok && IsValidKDocID(eID) && !claimed[eID] {
			inherited[childPath] = eID
			claimed[eID] = true
		}
		lType := canonicalBlockType(lNode)
		rType := canonicalBlockType(rNode)
		if lType == rType && inheritContainerTypes[lType] {
			if lChildren, ok1 := lNode["content"].([]any); ok1 {
				if rChildren, ok2 := rNode["content"].([]any); ok2 {
					inheritAlignList(lChildren, rChildren, childPath, claimed, inherited)
				}
			}
		}
	}
}

func assignInheritedBlockIDs(nodes []any, parentPath string, inherited map[string]string, alloc *BlockIDAllocator) {
	for idx, raw := range nodes {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		p := joinInheritPath(parentPath, idx)
		if _, hasID := m["id"].(string); hasID {
			if reused, ok := inherited[p]; ok && reused != "" {
				m["id"] = reused
			} else {
				m["id"] = alloc.NextBlockID()
			}
		}
		if children, ok := m["content"].([]any); ok {
			assignInheritedBlockIDs(children, p, inherited, alloc)
		}
	}
}

func joinInheritPath(parent string, idx int) string {
	s := strconv.Itoa(idx)
	if parent == "" {
		return s
	}
	return parent + "/" + s
}

func longestIncreasingPairs(pairs []inheritPair) []inheritPair {
	if len(pairs) <= 1 {
		out := make([]inheritPair, len(pairs))
		copy(out, pairs)
		return out
	}
	sorted := make([]inheritPair, len(pairs))
	copy(sorted, pairs)
	sort.Slice(sorted, func(a, b int) bool {
		if sorted[a].left != sorted[b].left {
			return sorted[a].left < sorted[b].left
		}
		return sorted[a].right < sorted[b].right
	})
	dp := make([]int, len(sorted))
	prev := make([]int, len(sorted))
	bestLen, bestEnd := 0, -1
	for i := range sorted {
		dp[i] = 1
		prev[i] = -1
		for j := 0; j < i; j++ {
			if sorted[j].right < sorted[i].right && dp[j]+1 > dp[i] {
				dp[i] = dp[j] + 1
				prev[i] = j
			}
		}
		if dp[i] > bestLen {
			bestLen = dp[i]
			bestEnd = i
		}
	}
	var out []inheritPair
	for cur := bestEnd; cur != -1; cur = prev[cur] {
		out = append(out, sorted[cur])
	}
	for l, r := 0, len(out)-1; l < r; l, r = l+1, r-1 {
		out[l], out[r] = out[r], out[l]
	}
	return out
}

func canonicalBlockType(node map[string]any) string {
	t, _ := node["type"].(string)
	if t == "horizontalRule" {
		return "divider"
	}
	return t
}

func inheritTypesCompatible(lType, rType string) bool {
	if lType == "" || rType == "" {
		return false
	}
	if lType == rType {
		return lType != "divider"
	}
	return inheritCompatibleTextTypes[lType] && inheritCompatibleTextTypes[rType]
}

func inheritImageAssetID(node map[string]any) string {
	attrs, _ := node["attrs"].(map[string]any)
	if attrs == nil {
		return ""
	}
	id, _ := attrs["assetId"].(string)
	return id
}

func canonicalInheritSignature(node map[string]any) string {
	raw, err := json.Marshal(canonicalizeInheritNode(node))
	if err != nil {
		return ""
	}
	return string(raw)
}

func canonicalizeInheritNode(value any) any {
	switch v := value.(type) {
	case []any:
		out := make([]any, 0, len(v))
		prevMarkKey := ""
		prevIsText := false
		for _, item := range v {
			c := canonicalizeInheritNode(item)
			m, ok := c.(map[string]any)
			if ok && m["type"] == "text" {
				txt, _ := m["text"].(string)
				if txt == "" {
					continue
				}
				markKey := ""
				if marks, ok := m["marks"].([]any); ok {
					rawMarks, _ := json.Marshal(marks)
					markKey = string(rawMarks)
				}
				if prevIsText && markKey == prevMarkKey {
					prev := out[len(out)-1].(map[string]any)
					prevTxt, _ := prev["text"].(string)
					prev["text"] = prevTxt + txt
					continue
				}
				out = append(out, m)
				prevMarkKey = markKey
				prevIsText = true
				continue
			}
			prevIsText = false
			prevMarkKey = ""
			out = append(out, c)
		}
		return out
	case map[string]any:
		typ := canonicalBlockType(v)
		out := make(map[string]any, len(v))
		for k, val := range v {
			if k == "id" || val == nil {
				continue
			}
			switch k {
			case "type":
				out["type"] = typ
			case "attrs":
				if am, ok := val.(map[string]any); ok {
					cleaned := canonicalizeInheritAttrs(typ, am)
					if len(cleaned) > 0 {
						out["attrs"] = cleaned
					}
				}
			case "marks":
				if typ == "text" {
					if marks, ok := val.([]any); ok {
						cleaned := canonicalizeInheritMarks(marks)
						if len(cleaned) > 0 {
							out["marks"] = cleaned
						}
					}
				} else {
					out[k] = canonicalizeInheritNode(val)
				}
			default:
				out[k] = canonicalizeInheritNode(val)
			}
		}
		return out
	default:
		return value
	}
}

func canonicalizeInheritAttrs(typ string, attrs map[string]any) map[string]any {
	out := make(map[string]any, len(attrs))
	numberingEnabled, _ := attrs["numbering"].(bool)
	for k, v := range attrs {
		if k == "id" || v == nil {
			continue
		}
		switch typ {
		case "paragraph":
			if k == "align" && v == "left" {
				continue
			}
			if k == "indent" && isJSONNumEqual(v, 0) {
				continue
			}
		case "heading":
			if k == "align" && v == "left" {
				continue
			}
			if k == "indent" && isJSONNumEqual(v, 0) {
				continue
			}
			if k == "numbering" && v == false {
				continue
			}
			if k == "numberingStart" && !numberingEnabled {
				continue
			}
		case "orderedList":
			if k == "start" && isJSONNumEqual(v, 1) {
				continue
			}
		case "tableCell", "tableHeader":
			if (k == "colspan" || k == "rowspan") && isJSONNumEqual(v, 1) {
				continue
			}
			if (k == "backgroundOpacity" || k == "borderOpacity") && isJSONNumEqual(v, 100) {
				continue
			}
			if k == "backgroundColor" || k == "borderColor" {
				out[k] = upperHexIfColor(v)
				continue
			}
		case "table":
			if k == "borderOpacity" && isJSONNumEqual(v, 100) {
				continue
			}
			if k == "borderColor" {
				out[k] = upperHexIfColor(v)
				continue
			}
		case "image":
			if k == "align" && v == "left" {
				continue
			}
		case "mathBlock", "mermaidBlock", "drawingBlock":
			if k == "align" && v == "center" {
				continue
			}
		}
		out[k] = v
	}
	return out
}

func canonicalizeInheritMarks(marks []any) []any {
	type keyedMark struct {
		key string
		val map[string]any
	}
	seen := make(map[string]bool, len(marks))
	items := make([]keyedMark, 0, len(marks))
	for _, raw := range marks {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		typ, _ := m["type"].(string)
		if typ == "" {
			continue
		}
		if typ == "strong" {
			typ = "bold"
		} else if typ == "em" {
			typ = "italic"
		}
		outMark := map[string]any{"type": typ}
		if am, ok := m["attrs"].(map[string]any); ok {
			attrs := make(map[string]any, len(am))
			for k, v := range am {
				if v == nil {
					continue
				}
				if typ == "highlight" && k == "opacity" && isJSONNumEqual(v, 100) {
					continue
				}
				if (typ == "highlight" || typ == "textStyle") && k == "color" {
					attrs[k] = upperHexIfColor(v)
					continue
				}
				attrs[k] = v
			}
			if len(attrs) > 0 {
				outMark["attrs"] = attrs
			}
		}
		rawKey, _ := json.Marshal(outMark)
		key := string(rawKey)
		if !seen[key] {
			seen[key] = true
			items = append(items, keyedMark{key: key, val: outMark})
		}
	}
	sort.Slice(items, func(a, b int) bool { return items[a].key < items[b].key })
	out := make([]any, len(items))
	for i, it := range items {
		out[i] = it.val
	}
	return out
}

func isJSONNumEqual(v any, target int) bool {
	switch n := v.(type) {
	case float64:
		return n == float64(target)
	case int:
		return n == target
	case int64:
		return n == int64(target)
	default:
		return false
	}
}

func upperHexIfColor(v any) any {
	s, ok := v.(string)
	if ok && IsValidKDocHex6(s) {
		return strings.ToUpper(s)
	}
	return v
}

func inheritReadableText(node map[string]any) string {
	var b strings.Builder
	var walk func(n map[string]any)
	walk = func(n map[string]any) {
		typ, _ := n["type"].(string)
		switch typ {
		case "text":
			if t, ok := n["text"].(string); ok {
				b.WriteString(t)
			}
		case "hardBreak":
			b.WriteByte(' ')
		case "inlineMath", "mathBlock":
			if attrs, ok := n["attrs"].(map[string]any); ok {
				if l, ok := attrs["latex"].(string); ok {
					b.WriteString(l)
				}
			}
		case "mermaidBlock":
			if attrs, ok := n["attrs"].(map[string]any); ok {
				if c, ok := attrs["code"].(string); ok {
					b.WriteString(c)
				}
			}
		case "image":
			if attrs, ok := n["attrs"].(map[string]any); ok {
				if alt, ok := attrs["altText"].(string); ok {
					b.WriteString(alt)
				}
				if aid, ok := attrs["assetId"].(string); ok {
					b.WriteByte(' ')
					b.WriteString(aid)
				}
			}
		default:
			if children, ok := n["content"].([]any); ok {
				for _, raw := range children {
					if cm, ok := raw.(map[string]any); ok {
						if b.Len() > 0 && typ != "paragraph" && typ != "heading" {
							b.WriteByte(' ')
						}
						walk(cm)
					}
				}
			}
		}
	}
	walk(node)
	return strings.Join(strings.Fields(b.String()), " ")
}

func inheritBigramProfile(normalized string) (map[string]int, int) {
	runes := []rune(normalized)
	if len(runes) < 2 {
		return nil, len(runes)
	}
	grams := make(map[string]int, len(runes)-1)
	for i := 0; i < len(runes)-1; i++ {
		g := string(runes[i : i+2])
		grams[g]++
	}
	return grams, len(runes)
}

func inheritDiceScore(a map[string]int, lenA int, b map[string]int, lenB int) float64 {
	if lenA == 0 || lenB == 0 {
		return 0
	}
	if lenA < 2 || lenB < 2 || a == nil || b == nil {
		return 0
	}
	smaller, larger := a, b
	if len(b) < len(a) {
		smaller, larger = b, a
	}
	intersection := 0
	for g, cntA := range smaller {
		if cntB := larger[g]; cntB > 0 {
			if cntA < cntB {
				intersection += cntA
			} else {
				intersection += cntB
			}
		}
	}
	total := (lenA - 1) + (lenB - 1)
	if total == 0 {
		return 0
	}
	return float64(2*intersection) / float64(total)
}
