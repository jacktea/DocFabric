package kdoc

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// BlockPatchOp describes one atomic block-level edit operation.
type BlockPatchOp struct {
	Op            string  `json:"op"`                       // "insert_after" | "insert_before" | "replace" | "delete" | "move"
	TargetBlockID string  `json:"target_block_id"`          // Target block ID; empty with insert_after appends to end, empty with insert_before prepends to start.
	AfterBlockID  string  `json:"after_block_id,omitempty"` // Only used by move; empty moves to start of document.
	Markdown      string  `json:"markdown,omitempty"`       // Preferred mode: parsed via mdParser into KDoc blocks.
	Blocks        []Block `json:"blocks,omitempty"`         // Exact mode: direct KDoc block maps (mutually exclusive with Markdown).
}

// PatchResult contains the validated copy-on-write document and touched IDs.
type PatchResult struct {
	Doc              Document `json:"doc"`
	AffectedBlockIDs []string `json:"affected_block_ids"`
	Warnings         []string `json:"warnings,omitempty"`
}

// PatchErrorCode classifies structured, self-healing ApplyBlockOps failures.
type PatchErrorCode string

const (
	PatchErrInvalidDocument  PatchErrorCode = "invalid_document"
	PatchErrInvalidOp        PatchErrorCode = "invalid_op"
	PatchErrInvalidPayload   PatchErrorCode = "invalid_payload"
	PatchErrMarkdownParse    PatchErrorCode = "markdown_parse_failed"
	PatchErrTargetNotFound   PatchErrorCode = "target_not_found"
	PatchErrProtectedNode    PatchErrorCode = "protected_structural_node"
	PatchErrEmptyContainer   PatchErrorCode = "empty_container"
	PatchErrMoveCycle        PatchErrorCode = "move_cycle"
	PatchErrNestingViolation PatchErrorCode = "nesting_violation"
	PatchErrValidationFailed PatchErrorCode = "validation_failed"
)

// PatchError carries the failing op index, JSON path, optional enclosing
// replaceable container hint, and underlying validation issues.
type PatchError struct {
	OpIndex            int
	Op                 string
	Code               PatchErrorCode
	TargetBlockID      string
	EnclosingBlockID   string
	EnclosingBlockType string
	Path               string
	Message            string
	Issues             []Issue
	Cause              error
}

func (e *PatchError) Error() string {
	if e == nil {
		return ""
	}
	prefix := fmt.Sprintf("patch[%d]", e.OpIndex)
	if e.Op != "" {
		prefix = fmt.Sprintf("patch[%d] (%s)", e.OpIndex, e.Op)
	}
	if e.Path != "" {
		return fmt.Sprintf("%s at %s: %s", prefix, e.Path, e.Message)
	}
	return fmt.Sprintf("%s: %s", prefix, e.Message)
}

func (e *PatchError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

var kdocIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

var protectedShellTypes = map[string]bool{
	"tableRow":    true,
	"tableCell":   true,
	"tableHeader": true,
	"tab":         true,
	"step":        true,
	"column":      true,
	"listItem":    true,
	"taskItem":    true,
}

var nonIDNodeTypes = map[string]bool{
	"document":   true,
	"text":       true,
	"hardBreak":  true,
	"mention":    true,
	"inlineMath": true,
}

var nestingIssueCodes = map[string]bool{
	"nested_table":      true,
	"nested_tabs":       true,
	"nested_columns":    true,
	"columns_in_table":  true,
	"max_nesting_depth": true,
}

// NormalizeArrays recursively converts nil slice values inside doc into
// non-nil empty []any slices so JSON round-trips preserve empty arrays instead
// of emitting null.
func NormalizeArrays(doc Document) {
	if doc == nil {
		return
	}
	normalizeValueInPlace(doc)
}

func normalizeValueInPlace(value any) {
	switch typed := value.(type) {
	case map[string]any:
		for key, child := range typed {
			if normalized, changed := normalizeSlice(child); changed {
				typed[key] = normalized
				continue
			}
			normalizeValueInPlace(child)
		}
	case []any:
		for i, item := range typed {
			if normalized, changed := normalizeSlice(item); changed {
				typed[i] = normalized
				continue
			}
			normalizeValueInPlace(item)
		}
	}
}

func normalizeSlice(value any) (any, bool) {
	switch list := value.(type) {
	case []any:
		if list == nil {
			return []any{}, true
		}
		for i, item := range list {
			list[i] = cloneNormalized(item)
		}
		return list, true
	case []Block:
		out := make([]any, len(list))
		for i, item := range list {
			out[i] = cloneNormalized(item)
		}
		return out, true
	default:
		return value, false
	}
}

// cloneNormalized deep-clones JSON-like Go structures, normalizes typed nil
// slices and []Block slices to []any, and normalizes integer/float32/json.Number
// scalars to float64 so kdoc.Validator sees the same shape as json.Unmarshal.
func cloneNormalized(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		if typed == nil {
			return nil
		}
		out := make(map[string]any, len(typed))
		for key, child := range typed {
			out[key] = cloneNormalized(child)
		}
		return out
	case []any:
		out := make([]any, len(typed))
		for i, child := range typed {
			out[i] = cloneNormalized(child)
		}
		return out
	case []Block:
		out := make([]any, len(typed))
		for i, child := range typed {
			out[i] = cloneNormalized(child)
		}
		return out
	case int:
		return float64(typed)
	case int8:
		return float64(typed)
	case int16:
		return float64(typed)
	case int32:
		return float64(typed)
	case int64:
		return float64(typed)
	case uint:
		return float64(typed)
	case uint8:
		return float64(typed)
	case uint16:
		return float64(typed)
	case uint32:
		return float64(typed)
	case uint64:
		return float64(typed)
	case float32:
		return float64(typed)
	case json.Number:
		if f, err := typed.Float64(); err == nil {
			return f
		}
		return typed.String()
	default:
		return value
	}
}

type locatedBlock struct {
	parent    map[string]any
	index     int
	node      map[string]any
	path      string
	ancestors []map[string]any // root document first, direct parent last
}

// locateBlock searches content arrays recursively starting from rootDoc.
func locateBlock(rootDoc map[string]any, targetID string) (locatedBlock, bool) {
	var walk func(parent map[string]any, parentPath string, ancestors []map[string]any) (locatedBlock, bool)
	walk = func(parent map[string]any, parentPath string, ancestors []map[string]any) (locatedBlock, bool) {
		content, ok := parent["content"].([]any)
		if !ok {
			return locatedBlock{}, false
		}
		nextAncestors := append(ancestors, parent)
		for idx, raw := range content {
			child, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			childPath := parentPath + "/content/" + strconv.Itoa(idx)
			if id, _ := child["id"].(string); id == targetID {
				ancCopy := make([]map[string]any, len(nextAncestors))
				copy(ancCopy, nextAncestors)
				return locatedBlock{
					parent:    parent,
					index:     idx,
					node:      child,
					path:      childPath,
					ancestors: ancCopy,
				}, true
			}
			if found, ok := walk(child, childPath, nextAncestors); ok {
				return found, true
			}
		}
		return locatedBlock{}, false
	}
	return walk(rootDoc, "", nil)
}

func enclosingReplaceable(ancestors []map[string]any) (blockID string, blockType string) {
	for i := len(ancestors) - 1; i >= 0; i-- {
		node := ancestors[i]
		t, _ := node["type"].(string)
		if t == "" || t == "document" || protectedShellTypes[t] {
			continue
		}
		id, _ := node["id"].(string)
		return id, t
	}
	return "", ""
}

func collectUsedIDs(rootDoc map[string]any, skipNode map[string]any) map[string]bool {
	used := map[string]bool{}
	var walk func(node map[string]any)
	walk = func(node map[string]any) {
		if node == nil {
			return
		}
		if skipNode != nil && sameMap(node, skipNode) {
			return
		}
		if id, ok := node["id"].(string); ok && id != "" {
			used[id] = true
		}
		content, ok := node["content"].([]any)
		if !ok {
			return
		}
		for _, raw := range content {
			if child, ok := raw.(map[string]any); ok {
				walk(child)
			}
		}
	}
	walk(rootDoc)
	return used
}

// sameMap checks map pointer identity without copying or mutating.
func sameMap(a, b map[string]any) bool {
	if len(a) != len(b) {
		return false
	}
	return fmt.Sprintf("%p", a) == fmt.Sprintf("%p", b)
}

func subtreeContains(root map[string]any, targetID string) bool {
	content, ok := root["content"].([]any)
	if !ok {
		return false
	}
	for _, raw := range content {
		child, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := child["id"].(string); id == targetID {
			return true
		}
		if subtreeContains(child, targetID) {
			return true
		}
	}
	return false
}

type blockIDGen struct {
	used map[string]bool
	seq  int
}

func (g *blockIDGen) next() string {
	for {
		g.seq++
		cand := "blk_" + strconv.Itoa(g.seq)
		if !g.used[cand] {
			g.used[cand] = true
			return cand
		}
	}
}

func assignUniqueBlockIDs(blocks []Block, used map[string]bool, affected *[]string, seenAffected map[string]bool) {
	gen := &blockIDGen{used: used}
	record := func(id string) {
		if id == "" || seenAffected[id] {
			return
		}
		seenAffected[id] = true
		*affected = append(*affected, id)
	}
	var walk func(node map[string]any, isRoot bool)
	walk = func(node map[string]any, isRoot bool) {
		nodeType, _ := node["type"].(string)
		if nonIDNodeTypes[nodeType] {
			delete(node, "id")
		} else {
			curID, _ := node["id"].(string)
			if curID == "" || !kdocIDPattern.MatchString(curID) || gen.used[curID] {
				newID := gen.next()
				node["id"] = newID
				record(newID)
			} else {
				gen.used[curID] = true
				if isRoot {
					record(curID)
				}
			}
		}
		content, ok := node["content"].([]any)
		if !ok {
			return
		}
		for _, raw := range content {
			if child, ok := raw.(map[string]any); ok {
				walk(child, false)
			}
		}
	}
	for _, blk := range blocks {
		walk(blk, true)
	}
}

func resolveOpBlocks(opIndex int, op BlockPatchOp, mdParser func(string) ([]Block, error)) ([]Block, error) {
	hasMD := strings.TrimSpace(op.Markdown) != ""
	hasBlocks := len(op.Blocks) > 0
	if hasMD == hasBlocks {
		return nil, &PatchError{
			OpIndex:       opIndex,
			Op:            op.Op,
			Code:          PatchErrInvalidPayload,
			TargetBlockID: op.TargetBlockID,
			Message:       "operation requires exactly one of non-empty markdown or blocks",
		}
	}
	var rawBlocks []Block
	if hasMD {
		if mdParser == nil {
			return nil, &PatchError{
				OpIndex:       opIndex,
				Op:            op.Op,
				Code:          PatchErrInvalidPayload,
				TargetBlockID: op.TargetBlockID,
				Message:       "markdown payload provided but mdParser is nil",
			}
		}
		parsed, err := mdParser(op.Markdown)
		if err != nil {
			return nil, &PatchError{
				OpIndex:       opIndex,
				Op:            op.Op,
				Code:          PatchErrMarkdownParse,
				TargetBlockID: op.TargetBlockID,
				Message:       fmt.Sprintf("failed to parse markdown: %v", err),
				Cause:         err,
			}
		}
		if len(parsed) == 0 {
			return nil, &PatchError{
				OpIndex:       opIndex,
				Op:            op.Op,
				Code:          PatchErrMarkdownParse,
				TargetBlockID: op.TargetBlockID,
				Message:       "markdown parsed into zero blocks",
			}
		}
		rawBlocks = parsed
	} else {
		rawBlocks = op.Blocks
	}
	cloned := make([]Block, 0, len(rawBlocks))
	for i, blk := range rawBlocks {
		if blk == nil {
			return nil, &PatchError{
				OpIndex:       opIndex,
				Op:            op.Op,
				Code:          PatchErrInvalidPayload,
				TargetBlockID: op.TargetBlockID,
				Message:       fmt.Sprintf("blocks[%d] must not be nil", i),
			}
		}
		norm, ok := cloneNormalized(blk).(map[string]any)
		if !ok {
			return nil, &PatchError{
				OpIndex:       opIndex,
				Op:            op.Op,
				Code:          PatchErrInvalidPayload,
				TargetBlockID: op.TargetBlockID,
				Message:       fmt.Sprintf("blocks[%d] must be an object", i),
			}
		}
		cloned = append(cloned, norm)
	}
	return cloned, nil
}

func protectedNodeError(opIndex int, op BlockPatchOp, loc locatedBlock) *PatchError {
	nodeType, _ := loc.node["type"].(string)
	targetID, _ := loc.node["id"].(string)
	encID, encType := enclosingReplaceable(loc.ancestors)
	msg := fmt.Sprintf("block '%s' is a structural %s; modify the enclosing %s '%s' instead", targetID, nodeType, encType, encID)
	if encID == "" {
		msg = fmt.Sprintf("block '%s' is a structural %s and cannot be modified directly", targetID, nodeType)
	}
	return &PatchError{
		OpIndex:            opIndex,
		Op:                 op.Op,
		Code:               PatchErrProtectedNode,
		TargetBlockID:      targetID,
		EnclosingBlockID:   encID,
		EnclosingBlockType: encType,
		Path:               loc.path,
		Message:            msg,
	}
}

func emptyContainerError(opIndex int, op BlockPatchOp, loc locatedBlock) *PatchError {
	parentType, _ := loc.parent["type"].(string)
	parentID, _ := loc.parent["id"].(string)
	encID, encType := enclosingReplaceable(loc.ancestors)
	msg := fmt.Sprintf("cannot remove the last block from %s '%s'; replace the enclosing %s '%s' instead", parentType, parentID, encType, encID)
	if encID == "" {
		msg = fmt.Sprintf("cannot remove the last block from %s '%s'", parentType, parentID)
	} else if encID == parentID {
		msg = fmt.Sprintf("cannot remove the last block from %s '%s'; replace '%s' instead", parentType, parentID, encID)
	}
	return &PatchError{
		OpIndex:            opIndex,
		Op:                 op.Op,
		Code:               PatchErrEmptyContainer,
		TargetBlockID:      op.TargetBlockID,
		EnclosingBlockID:   encID,
		EnclosingBlockType: encType,
		Path:               loc.path,
		Message:            msg,
	}
}

func blocksToAny(blocks []Block) []any {
	out := make([]any, len(blocks))
	for i, blk := range blocks {
		out[i] = blk
	}
	return out
}

func insertAt(slice []any, index int, items []any) []any {
	out := make([]any, 0, len(slice)+len(items))
	out = append(out, slice[:index]...)
	out = append(out, items...)
	out = append(out, slice[index:]...)
	return out
}

func replaceAt(slice []any, index int, items []any) []any {
	out := make([]any, 0, len(slice)-1+len(items))
	out = append(out, slice[:index]...)
	out = append(out, items...)
	out = append(out, slice[index+1:]...)
	return out
}

func removeAt(slice []any, index int) []any {
	out := make([]any, 0, len(slice)-1)
	out = append(out, slice[:index]...)
	out = append(out, slice[index+1:]...)
	return out
}

// ApplyBlockOps applies ops sequentially on a deep copy of doc, enforcing free-
// block container recursion, structural shell protection, empty-container
// rejection, unique non-inline block ID assignment, array normalization,
// nesting rules, and full KDoc V1 schema validation. The input doc and op
// payloads are never mutated.
func ApplyBlockOps(
	doc Document,
	ops []BlockPatchOp,
	mdParser func(string) ([]Block, error),
) (*PatchResult, error) {
	if doc == nil {
		return nil, &PatchError{
			OpIndex: -1,
			Code:    PatchErrInvalidDocument,
			Message: "document must not be nil",
		}
	}
	cloned, ok := cloneNormalized(doc).(map[string]any)
	if !ok || cloned["type"] != "document" {
		return nil, &PatchError{
			OpIndex: -1,
			Code:    PatchErrInvalidDocument,
			Message: "document must be a KDoc document object",
		}
	}
	if _, ok := cloned["content"].([]any); !ok {
		return nil, &PatchError{
			OpIndex: -1,
			Code:    PatchErrInvalidDocument,
			Path:    "/content",
			Message: "document content must be an array",
		}
	}

	affected := []string{}
	seenAffected := map[string]bool{}
	recordAffected := func(id string) {
		if id == "" || seenAffected[id] {
			return
		}
		seenAffected[id] = true
		affected = append(affected, id)
	}

	for i, op := range ops {
		switch op.Op {
		case "insert_after":
			blocks, err := resolveOpBlocks(i, op, mdParser)
			if err != nil {
				return nil, err
			}
			used := collectUsedIDs(cloned, nil)
			assignUniqueBlockIDs(blocks, used, &affected, seenAffected)
			if op.TargetBlockID == "" {
				cur, _ := cloned["content"].([]any)
				cloned["content"] = insertAt(cur, len(cur), blocksToAny(blocks))
				continue
			}
			loc, found := locateBlock(cloned, op.TargetBlockID)
			if !found {
				return nil, &PatchError{
					OpIndex:       i,
					Op:            op.Op,
					Code:          PatchErrTargetNotFound,
					TargetBlockID: op.TargetBlockID,
					Message:       fmt.Sprintf("target block '%s' not found", op.TargetBlockID),
				}
			}
			if nodeType, _ := loc.node["type"].(string); protectedShellTypes[nodeType] {
				return nil, protectedNodeError(i, op, loc)
			}
			parentContent, _ := loc.parent["content"].([]any)
			loc.parent["content"] = insertAt(parentContent, loc.index+1, blocksToAny(blocks))

		case "insert_before":
			blocks, err := resolveOpBlocks(i, op, mdParser)
			if err != nil {
				return nil, err
			}
			used := collectUsedIDs(cloned, nil)
			assignUniqueBlockIDs(blocks, used, &affected, seenAffected)
			if op.TargetBlockID == "" {
				cur, _ := cloned["content"].([]any)
				cloned["content"] = insertAt(cur, 0, blocksToAny(blocks))
				continue
			}
			loc, found := locateBlock(cloned, op.TargetBlockID)
			if !found {
				return nil, &PatchError{
					OpIndex:       i,
					Op:            op.Op,
					Code:          PatchErrTargetNotFound,
					TargetBlockID: op.TargetBlockID,
					Message:       fmt.Sprintf("target block '%s' not found", op.TargetBlockID),
				}
			}
			if nodeType, _ := loc.node["type"].(string); protectedShellTypes[nodeType] {
				return nil, protectedNodeError(i, op, loc)
			}
			parentContent, _ := loc.parent["content"].([]any)
			loc.parent["content"] = insertAt(parentContent, loc.index, blocksToAny(blocks))

		case "replace":
			if op.TargetBlockID == "" {
				return nil, &PatchError{
					OpIndex: i,
					Op:      op.Op,
					Code:    PatchErrTargetNotFound,
					Message: "replace requires a non-empty target_block_id",
				}
			}
			loc, found := locateBlock(cloned, op.TargetBlockID)
			if !found {
				return nil, &PatchError{
					OpIndex:       i,
					Op:            op.Op,
					Code:          PatchErrTargetNotFound,
					TargetBlockID: op.TargetBlockID,
					Message:       fmt.Sprintf("target block '%s' not found", op.TargetBlockID),
				}
			}
			if nodeType, _ := loc.node["type"].(string); protectedShellTypes[nodeType] {
				return nil, protectedNodeError(i, op, loc)
			}
			blocks, err := resolveOpBlocks(i, op, mdParser)
			if err != nil {
				return nil, err
			}
			used := collectUsedIDs(cloned, loc.node)
			assignUniqueBlockIDs(blocks, used, &affected, seenAffected)
			parentContent, _ := loc.parent["content"].([]any)
			loc.parent["content"] = replaceAt(parentContent, loc.index, blocksToAny(blocks))

		case "delete":
			if op.TargetBlockID == "" {
				return nil, &PatchError{
					OpIndex: i,
					Op:      op.Op,
					Code:    PatchErrTargetNotFound,
					Message: "delete requires a non-empty target_block_id",
				}
			}
			loc, found := locateBlock(cloned, op.TargetBlockID)
			if !found {
				return nil, &PatchError{
					OpIndex:       i,
					Op:            op.Op,
					Code:          PatchErrTargetNotFound,
					TargetBlockID: op.TargetBlockID,
					Message:       fmt.Sprintf("target block '%s' not found", op.TargetBlockID),
				}
			}
			if nodeType, _ := loc.node["type"].(string); protectedShellTypes[nodeType] {
				return nil, protectedNodeError(i, op, loc)
			}
			parentContent, _ := loc.parent["content"].([]any)
			if loc.parent["type"] != "document" && len(parentContent) <= 1 {
				return nil, emptyContainerError(i, op, loc)
			}
			loc.parent["content"] = removeAt(parentContent, loc.index)
			recordAffected(op.TargetBlockID)

		case "move":
			if op.TargetBlockID == "" {
				return nil, &PatchError{
					OpIndex: i,
					Op:      op.Op,
					Code:    PatchErrTargetNotFound,
					Message: "move requires a non-empty target_block_id",
				}
			}
			src, found := locateBlock(cloned, op.TargetBlockID)
			if !found {
				return nil, &PatchError{
					OpIndex:       i,
					Op:            op.Op,
					Code:          PatchErrTargetNotFound,
					TargetBlockID: op.TargetBlockID,
					Message:       fmt.Sprintf("target block '%s' not found", op.TargetBlockID),
				}
			}
			if nodeType, _ := src.node["type"].(string); protectedShellTypes[nodeType] {
				return nil, protectedNodeError(i, op, src)
			}
			if op.AfterBlockID == op.TargetBlockID {
				recordAffected(op.TargetBlockID)
				continue
			}
			var dstParent map[string]any
			sameContainer := false
			if op.AfterBlockID == "" {
				dstParent = cloned
				sameContainer = sameMap(src.parent, cloned)
			} else {
				dst, found := locateBlock(cloned, op.AfterBlockID)
				if !found {
					return nil, &PatchError{
						OpIndex:       i,
						Op:            op.Op,
						Code:          PatchErrTargetNotFound,
						TargetBlockID: op.AfterBlockID,
						Message:       fmt.Sprintf("after_block_id '%s' not found", op.AfterBlockID),
					}
				}
				if nodeType, _ := dst.node["type"].(string); protectedShellTypes[nodeType] {
					return nil, protectedNodeError(i, op, dst)
				}
				if subtreeContains(src.node, op.AfterBlockID) {
					return nil, &PatchError{
						OpIndex:       i,
						Op:            op.Op,
						Code:          PatchErrMoveCycle,
						TargetBlockID: op.TargetBlockID,
						Path:          dst.path,
						Message:       fmt.Sprintf("cannot move block '%s' after its own descendant '%s'", op.TargetBlockID, op.AfterBlockID),
					}
				}
				dstParent = dst.parent
				sameContainer = sameMap(src.parent, dstParent)
			}
			srcContent, _ := src.parent["content"].([]any)
			if !sameContainer && src.parent["type"] != "document" && len(srcContent) <= 1 {
				return nil, emptyContainerError(i, op, src)
			}
			src.parent["content"] = removeAt(srcContent, src.index)
			if op.AfterBlockID == "" {
				dstContent, _ := cloned["content"].([]any)
				cloned["content"] = insertAt(dstContent, 0, []any{src.node})
			} else {
				dstAfter, _ := locateBlock(cloned, op.AfterBlockID)
				dstContent, _ := dstAfter.parent["content"].([]any)
				dstAfter.parent["content"] = insertAt(dstContent, dstAfter.index+1, []any{src.node})
			}
			recordAffected(op.TargetBlockID)

		default:
			return nil, &PatchError{
				OpIndex:       i,
				Op:            op.Op,
				Code:          PatchErrInvalidOp,
				TargetBlockID: op.TargetBlockID,
				Message:       fmt.Sprintf("unsupported patch op '%s'", op.Op),
			}
		}
	}

	NormalizeArrays(cloned)
	verdict, issues := NewFormal().Validate(cloned)
	if verdict != VerdictValid {
		code := PatchErrValidationFailed
		for _, iss := range issues {
			if nestingIssueCodes[iss.Code] {
				code = PatchErrNestingViolation
				break
			}
		}
		path := ""
		msg := "patched document failed KDoc V1 validation"
		if len(issues) > 0 {
			path = issues[0].Path
			msg = fmt.Sprintf("patched document failed validation (%s): %s", issues[0].Code, issues[0].Message)
		}
		return nil, &PatchError{
			OpIndex: len(ops) - 1,
			Code:    code,
			Path:    path,
			Message: msg,
			Issues:  issues,
		}
	}

	return &PatchResult{
		Doc:              cloned,
		AffectedBlockIDs: affected,
	}, nil
}
