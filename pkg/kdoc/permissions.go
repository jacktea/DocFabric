package kdoc

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// BlockPermissionPreset identifies a built-in full permission preset.
type BlockPermissionPreset string

const (
	PermissionPresetEditable BlockPermissionPreset = "editable"
	PermissionPresetReadonly BlockPermissionPreset = "readonly"
)

// NewBlockPolicy controls how session-created, unregistered root blocks behave.
type NewBlockPolicy string

const (
	NewBlockPolicyInherit  NewBlockPolicy = "inherit"
	NewBlockPolicyEditable NewBlockPolicy = "editable"
	NewBlockPolicyDefault  NewBlockPolicy = "default"
)

// BlockPermissionBits stores the 6 runtime capability bits for a block.
type BlockPermissionBits struct {
	Edit         bool `json:"edit"`
	Delete       bool `json:"delete"`
	Move         bool `json:"move"`
	InsertBefore bool `json:"insertBefore"`
	InsertAfter  bool `json:"insertAfter"`
	InsertChild  bool `json:"insertChild"`
}

// EditablePermission enables all 6 block capability bits.
var EditablePermission = BlockPermissionBits{
	Edit:         true,
	Delete:       true,
	Move:         true,
	InsertBefore: true,
	InsertAfter:  true,
	InsertChild:  true,
}

// ReadonlyPermission disables all 6 block capability bits.
var ReadonlyPermission = BlockPermissionBits{
	Edit:         false,
	Delete:       false,
	Move:         false,
	InsertBefore: false,
	InsertAfter:  false,
	InsertChild:  false,
}

// BlockPermissionPatch overrides a subset of capability bits.
type BlockPermissionPatch struct {
	Edit         *bool `json:"edit,omitempty"`
	Delete       *bool `json:"delete,omitempty"`
	Move         *bool `json:"move,omitempty"`
	InsertBefore *bool `json:"insertBefore,omitempty"`
	InsertAfter  *bool `json:"insertAfter,omitempty"`
	InsertChild  *bool `json:"insertChild,omitempty"`
}

// BlockPermissionOverride accepts either a preset ("editable"|"readonly") or a partial bit patch.
type BlockPermissionOverride struct {
	Preset  BlockPermissionPreset
	Patch   BlockPermissionPatch
	present bool
}

// EditableOverride returns an explicit "editable" override.
func EditableOverride() BlockPermissionOverride {
	return BlockPermissionOverride{Preset: PermissionPresetEditable, present: true}
}

// ReadonlyOverride returns an explicit "readonly" override.
func ReadonlyOverride() BlockPermissionOverride {
	return BlockPermissionOverride{Preset: PermissionPresetReadonly, present: true}
}

// PartialOverride returns an explicit partial bit override.
func PartialOverride(patch BlockPermissionPatch) BlockPermissionOverride {
	return BlockPermissionOverride{Patch: patch, present: true}
}

// UnmarshalJSON decodes a preset string, null, or partial permission object.
func (o *BlockPermissionOverride) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		*o = BlockPermissionOverride{}
		return nil
	}
	if len(trimmed) > 0 && trimmed[0] == '"' {
		var preset string
		if err := json.Unmarshal(trimmed, &preset); err != nil {
			return err
		}
		switch BlockPermissionPreset(preset) {
		case PermissionPresetEditable, PermissionPresetReadonly:
			*o = BlockPermissionOverride{Preset: BlockPermissionPreset(preset), present: true}
			return nil
		default:
			return fmt.Errorf("unknown block permission preset %q", preset)
		}
	}
	var patch BlockPermissionPatch
	if err := json.Unmarshal(trimmed, &patch); err != nil {
		return err
	}
	*o = BlockPermissionOverride{Patch: patch, present: true}
	return nil
}

// MarshalJSON encodes the override as a preset string, null, or partial object.
func (o BlockPermissionOverride) MarshalJSON() ([]byte, error) {
	if !o.present {
		return []byte("null"), nil
	}
	if o.Preset != "" {
		return json.Marshal(o.Preset)
	}
	return json.Marshal(o.Patch)
}

func (o BlockPermissionOverride) expand() BlockPermissionPatch {
	if !o.present {
		return BlockPermissionPatch{}
	}
	if o.Preset == PermissionPresetEditable {
		return patchFromBits(EditablePermission)
	}
	if o.Preset == PermissionPresetReadonly {
		return patchFromBits(ReadonlyPermission)
	}
	return o.Patch
}

func patchFromBits(bits BlockPermissionBits) BlockPermissionPatch {
	e, d, m, ib, ia, ic := bits.Edit, bits.Delete, bits.Move, bits.InsertBefore, bits.InsertAfter, bits.InsertChild
	return BlockPermissionPatch{
		Edit:         &e,
		Delete:       &d,
		Move:         &m,
		InsertBefore: &ib,
		InsertAfter:  &ia,
		InsertChild:  &ic,
	}
}

func mergePatches(base, overlay BlockPermissionPatch) BlockPermissionPatch {
	out := base
	if overlay.Edit != nil {
		out.Edit = overlay.Edit
	}
	if overlay.Delete != nil {
		out.Delete = overlay.Delete
	}
	if overlay.Move != nil {
		out.Move = overlay.Move
	}
	if overlay.InsertBefore != nil {
		out.InsertBefore = overlay.InsertBefore
	}
	if overlay.InsertAfter != nil {
		out.InsertAfter = overlay.InsertAfter
	}
	if overlay.InsertChild != nil {
		out.InsertChild = overlay.InsertChild
	}
	return out
}

func boolOr(ptr *bool, fallback bool) bool {
	if ptr != nil {
		return *ptr
	}
	return fallback
}

// BlockPermissionContext supplies node metadata to a dynamic resolver callback.
type BlockPermissionContext struct {
	BlockID     string
	NodeType    string
	Depth       int
	ParentID    *string
	AncestorIDs []string
}

// BlockPermissionResolver optionally overrides static block permissions dynamically.
type BlockPermissionResolver func(ctx BlockPermissionContext) *BlockPermissionOverride

// DocumentRootPermission configures insertion permission at the document root.
type DocumentRootPermission struct {
	InsertChild *bool `json:"insertChild,omitempty"`
}

// BlockPermissionConfig mirrors TS BlockPermissionConfig.
type BlockPermissionConfig struct {
	DefaultPermission BlockPermissionOverride            `json:"defaultPermission,omitempty"`
	DocumentRoot      *DocumentRootPermission            `json:"documentRoot,omitempty"`
	Blocks            map[string]BlockPermissionOverride `json:"blocks,omitempty"`
	Resolve           BlockPermissionResolver            `json:"-"`
	NewBlockPolicy    NewBlockPolicy                     `json:"newBlockPolicy,omitempty"`
}

// StructureViolation mirrors TS KdocStructureViolation.
type StructureViolation struct {
	Code    string  `json:"code"`
	Message string  `json:"message"`
	Path    string  `json:"path,omitempty"`
	BlockID *string `json:"blockId,omitempty"`
}

// PermissionViolation codes emitted by ValidateBlockPermissionChanges.
const (
	ViolationEditForbidden         = "edit_forbidden"
	ViolationDeleteForbidden       = "delete_forbidden"
	ViolationMoveForbidden         = "move_forbidden"
	ViolationInsertChildForbidden  = "insert_child_forbidden"
	ViolationInsertBeforeForbidden = "insert_before_forbidden"
	ViolationInsertAfterForbidden  = "insert_after_forbidden"
)

// PermissionViolation mirrors TS PermissionViolation.
type PermissionViolation struct {
	BlockID *string        `json:"blockId"`
	Code    string         `json:"code"`
	Path    string         `json:"path"`
	Message string         `json:"message"`
	Detail  map[string]any `json:"detail,omitempty"`
}

// PermissionValidationResult mirrors TS PermissionValidationResult.
type PermissionValidationResult struct {
	OK         bool                  `json:"ok"`
	Violations []PermissionViolation `json:"violations"`
}

type permissionOptions struct {
	sessionCreatedRootIDs map[string]bool
	structureValidator    func(doc Document) []StructureViolation
}

// PermissionOption configures ResolveBlockPermissions or ValidateBlockPermissionChanges.
type PermissionOption func(*permissionOptions)

// WithSessionCreatedRootIDs registers root block IDs created during the current session.
func WithSessionCreatedRootIDs(ids []string) PermissionOption {
	return func(o *permissionOptions) {
		if len(ids) == 0 {
			return
		}
		if o.sessionCreatedRootIDs == nil {
			o.sessionCreatedRootIDs = make(map[string]bool, len(ids))
		}
		for _, id := range ids {
			o.sessionCreatedRootIDs[id] = true
		}
	}
}

// WithStructureValidator appends a host-supplied generic structure validator.
func WithStructureValidator(fn func(doc Document) []StructureViolation) PermissionOption {
	return func(o *permissionOptions) {
		o.structureValidator = fn
	}
}

func buildPermissionOptions(opts []PermissionOption) permissionOptions {
	var cfg permissionOptions
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	return cfg
}

var (
	inlineHostBlockTypes = map[string]bool{
		"paragraph": true,
		"heading":   true,
		"codeBlock": true,
	}
	hexColorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	hexColorAttrs   = map[string]bool{
		"color":           true,
		"backgroundColor": true,
		"borderColor":     true,
	}
	opacityAttrs = map[string]bool{
		"opacity":           true,
		"backgroundOpacity": true,
		"borderOpacity":     true,
	}
)

func resolveDocDefaults(config BlockPermissionConfig) (BlockPermissionBits, bool) {
	expanded := config.DefaultPermission.expand()
	docDefault := BlockPermissionBits{
		Edit:         boolOr(expanded.Edit, EditablePermission.Edit),
		Delete:       boolOr(expanded.Delete, EditablePermission.Delete),
		Move:         boolOr(expanded.Move, EditablePermission.Move),
		InsertBefore: boolOr(expanded.InsertBefore, EditablePermission.InsertBefore),
		InsertAfter:  boolOr(expanded.InsertAfter, EditablePermission.InsertAfter),
		InsertChild:  boolOr(expanded.InsertChild, EditablePermission.InsertChild),
	}
	rootInsertChild := docDefault.InsertChild
	if config.DocumentRoot != nil && config.DocumentRoot.InsertChild != nil {
		rootInsertChild = *config.DocumentRoot.InsertChild
	}
	return docDefault, rootInsertChild
}

// ResolveBlockPermissions resolves effective 6-bit permissions for every block
// with an id in doc. Mirrors @docfabric/kdoc-tiptap/permissions.
func ResolveBlockPermissions(doc any, config BlockPermissionConfig, opts ...PermissionOption) map[string]BlockPermissionBits {
	result := make(map[string]BlockPermissionBits)
	root, ok := doc.(map[string]any)
	if !ok {
		return result
	}
	rootContent, ok := root["content"].([]any)
	if !ok {
		return result
	}

	opt := buildPermissionOptions(opts)
	docDefault, rootInsertChild := resolveDocDefaults(config)
	policy := config.NewBlockPolicy
	if policy == "" {
		policy = NewBlockPolicyInherit
	}

	var walk func(raw any, parentEffective *BlockPermissionBits, parentID *string, depth int, ancestorIDs []string)
	walk = func(raw any, parentEffective *BlockPermissionBits, parentID *string, depth int, ancestorIDs []string) {
		node, ok := raw.(map[string]any)
		if !ok {
			return
		}
		nodeType, _ := node["type"].(string)
		nodeID, ok := node["id"].(string)
		if !ok || nodeID == "" {
			return
		}

		var staticOv BlockPermissionOverride
		hasStatic := false
		if config.Blocks != nil {
			staticOv, hasStatic = config.Blocks[nodeID]
		}
		var dynamicOv *BlockPermissionOverride
		if config.Resolve != nil {
			ancCopy := append([]string(nil), ancestorIDs...)
			dynamicOv = config.Resolve(BlockPermissionContext{
				BlockID:     nodeID,
				NodeType:    nodeType,
				Depth:       depth,
				ParentID:    parentID,
				AncestorIDs: ancCopy,
			})
		}
		hasAnyExplicit := (hasStatic && staticOv.present) || (dynamicOv != nil && dynamicOv.present)

		var dynExpanded BlockPermissionPatch
		if dynamicOv != nil {
			dynExpanded = dynamicOv.expand()
		}
		explicit := mergePatches(staticOv.expand(), dynExpanded)

		isSessionRoot := parentEffective == nil && !hasAnyExplicit && opt.sessionCreatedRootIDs[nodeID]
		sessionEditableAll := isSessionRoot && policy == NewBlockPolicyEditable
		sessionEditableStruct := isSessionRoot && (policy == NewBlockPolicyInherit || policy == NewBlockPolicyEditable)

		parentEdit := docDefault.Edit
		parentInsertChild := rootInsertChild
		if parentEffective != nil {
			parentEdit = parentEffective.Edit
			parentInsertChild = parentEffective.InsertChild
		}

		editFallback := parentEdit
		insertChildFallback := parentInsertChild
		if sessionEditableAll {
			editFallback = true
			insertChildFallback = true
		}
		edit := boolOr(explicit.Edit, editFallback)
		insertChild := boolOr(explicit.InsertChild, insertChildFallback)

		var structFallback *bool
		if parentEffective != nil {
			val := parentEffective.InsertChild
			structFallback = &val
		} else if sessionEditableStruct {
			val := true
			structFallback = &val
		}

		resolveStruct := func(explicitBit *bool, docFallback bool) bool {
			if explicitBit != nil {
				return *explicitBit
			}
			if structFallback != nil {
				return *structFallback
			}
			return docFallback
		}

		effective := BlockPermissionBits{
			Edit:         edit,
			Delete:       resolveStruct(explicit.Delete, docDefault.Delete),
			Move:         resolveStruct(explicit.Move, docDefault.Move),
			InsertBefore: resolveStruct(explicit.InsertBefore, docDefault.InsertBefore),
			InsertAfter:  resolveStruct(explicit.InsertAfter, docDefault.InsertAfter),
			InsertChild:  insertChild,
		}
		result[nodeID] = effective

		if !inlineHostBlockTypes[nodeType] {
			if children, ok := node["content"].([]any); ok {
				idCopy := nodeID
				nextAncestors := append(append([]string(nil), ancestorIDs...), nodeID)
				for _, child := range children {
					walk(child, &effective, &idCopy, depth+1, nextAncestors)
				}
			}
		}
	}

	for _, child := range rootContent {
		walk(child, nil, nil, 0, nil)
	}
	return result
}

func isExactNumber(v any, target float64) bool {
	switch n := v.(type) {
	case float64:
		return n == target
	case float32:
		return float64(n) == target
	case int:
		return float64(n) == target
	case int64:
		return float64(n) == target
	case int32:
		return float64(n) == target
	default:
		return false
	}
}

func normalizeJSONValue(value any, key string) (any, bool) {
	if value == nil {
		return nil, false
	}
	switch v := value.(type) {
	case string:
		if key != "" && hexColorAttrs[key] && hexColorPattern.MatchString(v) {
			return strings.ToUpper(v), true
		}
		return v, true
	case bool, float64, float32, int, int64, int32:
		return v, true
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			norm, ok := normalizeJSONValue(item, "")
			if ok {
				out[i] = norm
			} else {
				out[i] = nil
			}
		}
		return out, true
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, item := range v {
			if norm, ok := normalizeJSONValue(item, k); ok {
				out[k] = norm
			}
		}
		return out, true
	default:
		return value, true
	}
}

func normalizeAttrs(nodeType string, raw map[string]any) map[string]any {
	if len(raw) == 0 {
		return nil
	}
	out := make(map[string]any, len(raw))
	for key, value := range raw {
		if value == nil {
			continue
		}
		if opacityAttrs[key] && isExactNumber(value, 100) {
			continue
		}
		if nodeType == "paragraph" || nodeType == "heading" {
			if key == "align" && value == "left" {
				continue
			}
			if key == "indent" && isExactNumber(value, 0) {
				continue
			}
		}
		if nodeType == "heading" && key == "numbering" && value == false {
			continue
		}
		if nodeType == "codeBlock" {
			if (key == "wrap" && value == false) ||
				(key == "collapsed" && value == false) ||
				(key == "title" && value == "") ||
				(key == "language" && value == "") {
				continue
			}
		}
		if nodeType == "image" && key == "align" && value == "left" {
			continue
		}
		if nodeType == "tableCell" || nodeType == "tableHeader" {
			if (key == "colspan" && isExactNumber(value, 1)) ||
				(key == "rowspan" && isExactNumber(value, 1)) {
				continue
			}
		}
		if (nodeType == "mathBlock" || nodeType == "mermaidBlock" || nodeType == "drawingBlock") &&
			key == "align" && value == "center" {
			continue
		}
		if nodeType == "documentInclude" && key == "headingOffset" && isExactNumber(value, 0) {
			continue
		}
		if norm, ok := normalizeJSONValue(value, key); ok {
			out[key] = norm
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func encodeJSONString(s string) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return strings.TrimSuffix(buf.String(), "\n")
}

func canonicalStringify(value any) string {
	if value == nil {
		return "null"
	}
	switch v := value.(type) {
	case bool:
		if v {
			return "true"
		}
		return "false"
	case string:
		return encodeJSONString(v)
	case float64:
		if v == math.Trunc(v) && math.Abs(v) < 1e21 {
			return strconv.FormatFloat(v, 'f', 0, 64)
		}
		return strconv.FormatFloat(v, 'g', -1, 64)
	case float32:
		return canonicalStringify(float64(v))
	case int:
		return strconv.Itoa(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case int32:
		return strconv.FormatInt(int64(v), 10)
	case []any:
		parts := make([]string, len(v))
		for i, item := range v {
			parts[i] = canonicalStringify(item)
		}
		return "[" + strings.Join(parts, ",") + "]"
	case map[string]any:
		keys := make([]string, 0, len(v))
		for k := range v {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		parts := make([]string, len(keys))
		for i, k := range keys {
			parts[i] = encodeJSONString(k) + ":" + canonicalStringify(v[k])
		}
		return "{" + strings.Join(parts, ",") + "}"
	default:
		b, _ := json.Marshal(v)
		return string(b)
	}
}

type keyedValue struct {
	key   string
	value any
}

func normalizeMarks(raw []any) []any {
	if len(raw) == 0 {
		return []any{}
	}
	entries := make([]keyedValue, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, item := range raw {
		mark, ok := item.(map[string]any)
		if !ok {
			continue
		}
		markType, _ := mark["type"].(string)
		rawAttrs, _ := mark["attrs"].(map[string]any)
		attrs := normalizeAttrs(markType, rawAttrs)
		if markType == "textStyle" && attrs == nil {
			continue
		}
		normalized := map[string]any{"type": markType}
		if attrs != nil {
			normalized["attrs"] = attrs
		}
		key := canonicalStringify(normalized)
		if !seen[key] {
			seen[key] = true
			entries = append(entries, keyedValue{key: key, value: normalized})
		}
	}
	sort.Slice(entries, func(i, j int) bool {
		return entries[i].key < entries[j].key
	})
	out := make([]any, len(entries))
	for i, e := range entries {
		out[i] = e.value
	}
	return out
}

func normalizeInlineContent(raw []any) []any {
	if len(raw) == 0 {
		return []any{}
	}
	out := make([]any, 0, len(raw))
	hasPrevMarks := false
	prevMarksKey := ""

	for _, item := range raw {
		inline, ok := item.(map[string]any)
		if !ok {
			continue
		}
		inlineType, _ := inline["type"].(string)
		if inlineType == "text" {
			text, _ := inline["text"].(string)
			if text == "" {
				continue
			}
			rawMarks, _ := inline["marks"].([]any)
			marks := normalizeMarks(rawMarks)
			marksKey := canonicalStringify(marks)
			if len(out) > 0 && hasPrevMarks && prevMarksKey == marksKey {
				if last, ok := out[len(out)-1].(map[string]any); ok && last["type"] == "text" {
					last["text"] = last["text"].(string) + text
					continue
				}
			}
			nextText := map[string]any{"type": "text", "text": text}
			if len(marks) > 0 {
				nextText["marks"] = marks
			}
			out = append(out, nextText)
			hasPrevMarks = true
			prevMarksKey = marksKey
			continue
		}

		rawAttrs, _ := inline["attrs"].(map[string]any)
		attrs := normalizeAttrs(inlineType, rawAttrs)
		nextInline := map[string]any{"type": inlineType}
		if attrs != nil {
			nextInline["attrs"] = attrs
		}
		out = append(out, nextInline)
		hasPrevMarks = false
		prevMarksKey = ""
	}
	return out
}

func canonicalSelfSignature(node map[string]any) string {
	nodeType, _ := node["type"].(string)
	payload := map[string]any{"type": nodeType}
	if rawAttrs, ok := node["attrs"].(map[string]any); ok {
		if attrs := normalizeAttrs(nodeType, rawAttrs); attrs != nil {
			payload["attrs"] = attrs
		}
	}
	if inlineHostBlockTypes[nodeType] {
		rawContent, _ := node["content"].([]any)
		payload["content"] = normalizeInlineContent(rawContent)
	}
	return canonicalStringify(payload)
}

type indexedBlock struct {
	blockID        string
	nodeType       string
	path           string
	hasParent      bool
	parentID       string
	indexInParent  int
	directChildIDs []string
	selfSignature  string
}

type indexedDocument struct {
	blocks       map[string]indexedBlock
	order        []string
	rootChildIDs []string
}

func indexDocument(doc map[string]any) indexedDocument {
	idx := indexedDocument{
		blocks: make(map[string]indexedBlock),
	}
	var visit func(raw any, path string, hasParent bool, parentID string, indexInParent int)
	visit = func(raw any, path string, hasParent bool, parentID string, indexInParent int) {
		node, ok := raw.(map[string]any)
		if !ok {
			return
		}
		blockID, ok := node["id"].(string)
		if !ok || blockID == "" {
			return
		}
		nodeType, _ := node["type"].(string)
		var directChildIDs []string
		if !inlineHostBlockTypes[nodeType] {
			if children, ok := node["content"].([]any); ok {
				for childIdx, child := range children {
					if childObj, ok := child.(map[string]any); ok {
						if childID, ok := childObj["id"].(string); ok && childID != "" {
							directChildIDs = append(directChildIDs, childID)
						}
					}
					visit(child, path+"/content/"+strconv.Itoa(childIdx), true, blockID, childIdx)
				}
			}
		}
		idx.order = append(idx.order, blockID)
		idx.blocks[blockID] = indexedBlock{
			blockID:        blockID,
			nodeType:       nodeType,
			path:           path,
			hasParent:      hasParent,
			parentID:       parentID,
			indexInParent:  indexInParent,
			directChildIDs: directChildIDs,
			selfSignature:  canonicalSelfSignature(node),
		}
	}

	if rootChildren, ok := doc["content"].([]any); ok {
		for i, child := range rootChildren {
			if childObj, ok := child.(map[string]any); ok {
				if childID, ok := childObj["id"].(string); ok && childID != "" {
					idx.rootChildIDs = append(idx.rootChildIDs, childID)
				}
			}
			visit(child, "/content/"+strconv.Itoa(i), false, "", i)
		}
	}
	return idx
}

func stringPtr(s string) *string {
	v := s
	return &v
}

func ptrVal(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func sortPermissionViolations(violations []PermissionViolation) []PermissionViolation {
	sort.SliceStable(violations, func(i, j int) bool {
		if order := comparePaths(violations[i].Path, violations[j].Path); order != 0 {
			return order < 0
		}
		if violations[i].Code != violations[j].Code {
			return violations[i].Code < violations[j].Code
		}
		if a, b := ptrVal(violations[i].BlockID), ptrVal(violations[j].BlockID); a != b {
			return a < b
		}
		return violations[i].Message < violations[j].Message
	})
	return violations
}

func checkSiblingContainer(
	hasParent bool,
	parentID string,
	parentAllowsInsertChild bool,
	baseChildIDs []string,
	nextChildIDs []string,
	basePerms map[string]BlockPermissionBits,
	nextBlocks map[string]indexedBlock,
	reportedMoveIDs map[string]bool,
	violations *[]PermissionViolation,
) {
	baseSet := make(map[string]bool, len(baseChildIDs))
	for _, id := range baseChildIDs {
		baseSet[id] = true
	}

	// 1. Protected sibling relative order must stay strictly increasing.
	prevNextIdx := -1
	for _, id := range baseChildIDs {
		perm, ok := basePerms[id]
		if !ok || perm.Move {
			continue
		}
		nextEntry, ok := nextBlocks[id]
		if !ok || nextEntry.hasParent != hasParent || nextEntry.parentID != parentID {
			continue
		}
		if nextEntry.indexInParent <= prevNextIdx {
			if !reportedMoveIDs[id] {
				reportedMoveIDs[id] = true
				*violations = append(*violations, PermissionViolation{
					BlockID: stringPtr(id),
					Code:    ViolationMoveForbidden,
					Path:    nextEntry.path,
					Message: fmt.Sprintf("Block '%s' cannot be reordered", id),
				})
			}
		} else {
			prevNextIdx = nextEntry.indexInParent
		}
	}

	// 2. Newly inserted or reparented direct children check insertChild + anchor insertBefore/insertAfter.
	for i, childID := range nextChildIDs {
		if baseSet[childID] {
			continue
		}
		nextEntry, ok := nextBlocks[childID]
		if !ok {
			continue
		}
		if !parentAllowsInsertChild {
			msg := "Inserting top-level blocks is forbidden"
			if hasParent {
				msg = fmt.Sprintf("Inserting child blocks into '%s' is forbidden", parentID)
			}
			*violations = append(*violations, PermissionViolation{
				BlockID: stringPtr(childID),
				Code:    ViolationInsertChildForbidden,
				Path:    nextEntry.path,
				Message: msg,
			})
		}

		leftAnchor := ""
		for l := i - 1; l >= 0; l-- {
			if baseSet[nextChildIDs[l]] {
				leftAnchor = nextChildIDs[l]
				break
			}
		}
		rightAnchor := ""
		for r := i + 1; r < len(nextChildIDs); r++ {
			if baseSet[nextChildIDs[r]] {
				rightAnchor = nextChildIDs[r]
				break
			}
		}
		if leftAnchor != "" {
			if perm, ok := basePerms[leftAnchor]; ok && !perm.InsertAfter {
				*violations = append(*violations, PermissionViolation{
					BlockID: stringPtr(childID),
					Code:    ViolationInsertAfterForbidden,
					Path:    nextEntry.path,
					Message: fmt.Sprintf("Inserting a block after '%s' is forbidden", leftAnchor),
				})
			}
		}
		if rightAnchor != "" {
			if perm, ok := basePerms[rightAnchor]; ok && !perm.InsertBefore {
				*violations = append(*violations, PermissionViolation{
					BlockID: stringPtr(childID),
					Code:    ViolationInsertBeforeForbidden,
					Path:    nextEntry.path,
					Message: fmt.Sprintf("Inserting a block before '%s' is forbidden", rightAnchor),
				})
			}
		}
	}
}

func normalizeJSONCarrier(value any) (any, error) {
	if value == nil {
		return nil, nil
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var decoded any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return nil, err
	}
	return decoded, nil
}

// ValidateBlockPermissionChanges deterministically verifies all 6 block
// permission invariants between baseDoc and nextDoc plus optional structure
// constraints. Mirrors @docfabric/kdoc-tiptap/permissions.
func ValidateBlockPermissionChanges(baseDoc, nextDoc any, policy BlockPermissionConfig, opts ...PermissionOption) PermissionValidationResult {
	baseNorm, baseErr := normalizeJSONCarrier(baseDoc)
	nextNorm, nextErr := normalizeJSONCarrier(nextDoc)
	if baseErr != nil || nextErr != nil {
		violations := []PermissionViolation{}
		if baseErr != nil {
			violations = append(violations, PermissionViolation{
				BlockID: nil, Code: "invalid_json", Path: "", Message: "baseDoc: " + baseErr.Error(),
			})
		}
		if nextErr != nil {
			violations = append(violations, PermissionViolation{
				BlockID: nil, Code: "invalid_json", Path: "", Message: "nextDoc: " + nextErr.Error(),
			})
		}
		return PermissionValidationResult{OK: false, Violations: sortPermissionViolations(violations)}
	}

	validator := NewFormal()
	baseVerdict, baseIssues := validator.Validate(baseNorm)
	nextVerdict, nextIssues := validator.Validate(nextNorm)
	if baseVerdict != VerdictValid || nextVerdict != VerdictValid {
		violations := []PermissionViolation{}
		for _, issue := range baseIssues {
			violations = append(violations, PermissionViolation{
				BlockID: nil, Code: issue.Code, Path: issue.Path, Message: "baseDoc: " + issue.Message,
			})
		}
		for _, issue := range nextIssues {
			violations = append(violations, PermissionViolation{
				BlockID: nil, Code: issue.Code, Path: issue.Path, Message: "nextDoc: " + issue.Message,
			})
		}
		return PermissionValidationResult{OK: false, Violations: sortPermissionViolations(violations)}
	}

	baseMap := baseNorm.(map[string]any)
	nextMap := nextNorm.(map[string]any)
	basePerms := ResolveBlockPermissions(baseMap, policy, opts...)
	_, rootInsertChild := resolveDocDefaults(policy)
	opt := buildPermissionOptions(opts)

	baseIndex := indexDocument(baseMap)
	nextIndex := indexDocument(nextMap)
	violations := []PermissionViolation{}
	reportedMoveIDs := make(map[string]bool)

	for _, blockID := range baseIndex.order {
		baseBlock := baseIndex.blocks[blockID]
		perm, ok := basePerms[blockID]
		if !ok {
			continue
		}
		nextBlock, exists := nextIndex.blocks[blockID]
		if !exists {
			if !perm.Delete {
				violations = append(violations, PermissionViolation{
					BlockID: stringPtr(blockID),
					Code:    ViolationDeleteForbidden,
					Path:    baseBlock.path,
					Message: fmt.Sprintf("Block '%s' cannot be deleted", blockID),
				})
			}
			continue
		}
		if !perm.Edit && baseBlock.selfSignature != nextBlock.selfSignature {
			violations = append(violations, PermissionViolation{
				BlockID: stringPtr(blockID),
				Code:    ViolationEditForbidden,
				Path:    nextBlock.path,
				Message: fmt.Sprintf("Block '%s' cannot be edited", blockID),
			})
		}
		if !perm.Move && (baseBlock.hasParent != nextBlock.hasParent || baseBlock.parentID != nextBlock.parentID) {
			reportedMoveIDs[blockID] = true
			violations = append(violations, PermissionViolation{
				BlockID: stringPtr(blockID),
				Code:    ViolationMoveForbidden,
				Path:    nextBlock.path,
				Message: fmt.Sprintf("Block '%s' cannot be moved to another container", blockID),
			})
		}
	}

	checkSiblingContainer(
		false,
		"",
		rootInsertChild,
		baseIndex.rootChildIDs,
		nextIndex.rootChildIDs,
		basePerms,
		nextIndex.blocks,
		reportedMoveIDs,
		&violations,
	)

	for _, blockID := range baseIndex.order {
		baseBlock := baseIndex.blocks[blockID]
		nextBlock, exists := nextIndex.blocks[blockID]
		if !exists {
			continue
		}
		if len(baseBlock.directChildIDs) == 0 && len(nextBlock.directChildIDs) == 0 {
			continue
		}
		allowsInsertChild := true
		if perm, ok := basePerms[blockID]; ok {
			allowsInsertChild = perm.InsertChild
		}
		checkSiblingContainer(
			true,
			blockID,
			allowsInsertChild,
			baseBlock.directChildIDs,
			nextBlock.directChildIDs,
			basePerms,
			nextIndex.blocks,
			reportedMoveIDs,
			&violations,
		)
	}

	if opt.structureValidator != nil {
		for _, item := range opt.structureValidator(nextMap) {
			var blockID *string
			if item.BlockID != nil {
				blockID = stringPtr(*item.BlockID)
			}
			violations = append(violations, PermissionViolation{
				BlockID: blockID,
				Code:    item.Code,
				Path:    item.Path,
				Message: item.Message,
			})
		}
	}

	sortPermissionViolations(violations)
	return PermissionValidationResult{
		OK:         len(violations) == 0,
		Violations: violations,
	}
}
