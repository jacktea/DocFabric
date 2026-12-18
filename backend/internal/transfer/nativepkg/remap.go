package nativepkg

import (
	"fmt"
	"sort"
	"strconv"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

const maxSnippetExpansionDepth = 5

// DrawingRef identifies an exact version of a drawing board.
type DrawingRef struct {
	DrawingID string
	Version   int
}

// SnippetRef identifies an exact revision of a reusable snippet.
type SnippetRef struct {
	SnippetID string
	Revision  int
}

// KDocReferences summarizes all external/project references found inside a KDoc body.
type KDocReferences struct {
	AssetIDs           []string
	Drawings           []DrawingRef
	Snippets           []SnippetRef
	DocumentLinkDocIDs []string
	DocumentRefDocIDs  []string
	APIDefinitionIDs   []string
	MentionUserIDs     []string
}

// InspectReferences walks a KDoc body and collects sorted, deduplicated
// references to assets, drawings, snippets, documents, APIs, and users.
func InspectReferences(body map[string]any) KDocReferences {
	assetSet := make(map[string]bool)
	drawingSet := make(map[DrawingRef]bool)
	snippetSet := make(map[SnippetRef]bool)
	docLinkSet := make(map[string]bool)
	docRefSet := make(map[string]bool)
	apiSet := make(map[string]bool)
	mentionSet := make(map[string]bool)

	var walk func(any)
	walk = func(v any) {
		switch typed := v.(type) {
		case map[string]any:
			nodeType, _ := typed["type"].(string)
			attrs, _ := typed["attrs"].(map[string]any)
			switch nodeType {
			case "image", "attachment":
				if id, _ := attrs["assetId"].(string); id != "" {
					assetSet[id] = true
				}
			case "drawingBlock":
				did, _ := attrs["drawingId"].(string)
				ver, okVer := asWholeNumber(attrs["version"])
				if did != "" && okVer && ver >= 1 {
					drawingSet[DrawingRef{DrawingID: did, Version: int(ver)}] = true
				}
			case "snippetRef":
				sid, _ := attrs["snippetId"].(string)
				rev, okRev := asWholeNumber(attrs["revision"])
				if sid != "" && okRev && rev >= 1 {
					snippetSet[SnippetRef{SnippetID: sid, Revision: int(rev)}] = true
				}
			case "documentRef":
				if did, _ := attrs["documentId"].(string); did != "" {
					docRefSet[did] = true
				}
			case "apiRef":
				if aid, _ := attrs["apiDefinitionId"].(string); aid != "" {
					apiSet[aid] = true
				}
			case "mention":
				if uid, _ := attrs["userId"].(string); uid != "" {
					mentionSet[uid] = true
				}
			case "text":
				if marks, ok := typed["marks"].([]any); ok {
					for _, rawMark := range marks {
						mark, _ := rawMark.(map[string]any)
						if mark["type"] == "documentLink" {
							mAttrs, _ := mark["attrs"].(map[string]any)
							if did, _ := mAttrs["documentId"].(string); did != "" {
								docLinkSet[did] = true
							}
						}
					}
				}
			}
			if content, ok := typed["content"].([]any); ok {
				for _, child := range content {
					walk(child)
				}
			}
		case []any:
			for _, item := range typed {
				walk(item)
			}
		}
	}
	walk(body)

	out := KDocReferences{
		AssetIDs:           sortedKeys(assetSet),
		DocumentLinkDocIDs: sortedKeys(docLinkSet),
		DocumentRefDocIDs:  sortedKeys(docRefSet),
		APIDefinitionIDs:   sortedKeys(apiSet),
		MentionUserIDs:     sortedKeys(mentionSet),
	}
	for dr := range drawingSet {
		out.Drawings = append(out.Drawings, dr)
	}
	sort.Slice(out.Drawings, func(i, j int) bool {
		if out.Drawings[i].DrawingID != out.Drawings[j].DrawingID {
			return out.Drawings[i].DrawingID < out.Drawings[j].DrawingID
		}
		return out.Drawings[i].Version < out.Drawings[j].Version
	})
	for sr := range snippetSet {
		out.Snippets = append(out.Snippets, sr)
	}
	sort.Slice(out.Snippets, func(i, j int) bool {
		if out.Snippets[i].SnippetID != out.Snippets[j].SnippetID {
			return out.Snippets[i].SnippetID < out.Snippets[j].SnippetID
		}
		return out.Snippets[i].Revision < out.Snippets[j].Revision
	})
	return out
}

// RemapOptions configures deterministic KDoc reference rewriting, external
// link flattening, and optional snippet inline expansion.
type RemapOptions struct {
	DocumentIDMap map[string]string
	AssetIDMap    map[string]string
	DrawingMap    map[DrawingRef]DrawingRef
	SnippetMap    map[SnippetRef]SnippetRef

	ExpandSnippets bool
	SnippetBodies  map[SnippetRef]map[string]any

	// ReadableExternalDocIDs identifies external document IDs known to exist and
	// be readable in the target environment. Any documentLink not in DocumentIDMap
	// and not in ReadableExternalDocIDs is flattened to plain text.
	ReadableExternalDocIDs map[string]bool

	// Optional target environment existence sets; when non-nil, missing targets
	// emit unresolved_api_ref / unresolved_mention warnings while preserving nodes.
	KnownAPIDefinitionIDs map[string]bool
	KnownUserIDs          map[string]bool
}

// RemapWarning records one non-blocking downgrade or unresolved reference.
type RemapWarning struct {
	Code    coreapi.ImportWarningCode
	Path    string
	Message string
}

// RemapResult summarizes changes and warnings produced by RemapKDocBody.
type RemapResult struct {
	Warnings           []RemapWarning
	UnresolvedSnippets []SnippetRef
	ExpandedSnippets   []SnippetRef
	FlattenedLinks     int
}

// RemapSpaceCoverAsset rewrites SpaceMetadata.CoverImageAssetID when mapped.
func RemapSpaceCoverAsset(space *SpaceMetadata, assetIDMap map[string]string) {
	if space == nil || space.CoverImageAssetID == nil || len(assetIDMap) == 0 {
		return
	}
	if mapped, ok := assetIDMap[*space.CoverImageAssetID]; ok && mapped != "" {
		space.CoverImageAssetID = &mapped
	}
}

// RemapKDocBody returns a deep-copied, remapped KDoc V1 body without mutating
// the input map, preserving original block IDs and occurrenceIds for unexpanded
// nodes, flattening dangling external documentLinks, optionally expanding
// missing snippetRefs with fresh unique blockIds, and guaranteeing final
// kdoc.NewFormal().Validate compliance.
func RemapKDocBody(body map[string]any, opts RemapOptions) (map[string]any, RemapResult, error) {
	var res RemapResult
	if body == nil {
		return nil, res, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "", "nil kdoc body", nil)
	}

	cloned := cloneValue(body).(map[string]any)
	transfer.NormalizeKDocArrays(cloned)

	usedBlockIDs, usedOccIDs := collectExistingIDs(cloned)
	alloc := &uniqueIDGen{
		usedBlocks: usedBlockIDs,
		usedOccs:   usedOccIDs,
	}

	state := &remapState{
		opts:          opts,
		alloc:         alloc,
		seenDangling:  make(map[string]bool),
		seenUnresSnap: make(map[SnippetRef]bool),
		snippetStack:  make(map[SnippetRef]bool),
	}

	rawBlocks, _ := cloned["content"].([]any)
	remappedBlocks, expanded, err := state.remapBlockList(rawBlocks, "", false, 0, nil)
	if err != nil {
		return nil, res, err
	}
	cloned["content"] = remappedBlocks
	transfer.NormalizeKDocArrays(cloned)

	res.Warnings = state.warnings
	res.UnresolvedSnippets = state.unresolvedSnippets
	res.ExpandedSnippets = state.expandedSnippets
	res.FlattenedLinks = state.flattenedLinks

	kdocVal := kdoc.NewFormal()
	verdict, issues := kdocVal.Validate(cloned)
	if verdict != kdoc.VerdictValid && expanded && hasNestingIssue(issues) {
		normAlloc := transfer.NewBlockIDAllocator()
		transfer.NormalizeKDocNesting(cloned, normAlloc)
		ensureUniqueNormalizedIDs(cloned, alloc)
		transfer.NormalizeKDocArrays(cloned)
		verdict, issues = kdocVal.Validate(cloned)
	}
	if verdict != kdoc.VerdictValid || len(issues) > 0 {
		return nil, res, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "", fmt.Sprintf("remapped kdoc failed validation: %s", issues[0].Message), nil, issues...)
	}
	return cloned, res, nil
}

type remapState struct {
	opts               RemapOptions
	alloc              *uniqueIDGen
	warnings           []RemapWarning
	unresolvedSnippets []SnippetRef
	expandedSnippets   []SnippetRef
	flattenedLinks     int
	seenDangling       map[string]bool
	seenUnresSnap      map[SnippetRef]bool
	snippetStack       map[SnippetRef]bool
}

func (s *remapState) remapBlockList(
	blocks []any,
	containerType string,
	reassignBlockIDs bool,
	expansionDepth int,
	occRemap map[string]string,
) ([]any, bool, error) {
	out := make([]any, 0, len(blocks))
	anyExpanded := false

	for idx, raw := range blocks {
		blk, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		nodeType, _ := blk["type"].(string)
		if reassignBlockIDs {
			if _, hasID := blk["id"]; hasID {
				blk["id"] = s.alloc.nextBlockID()
			}
		}

		if nodeType == "snippetRef" {
			attrs, _ := blk["attrs"].(map[string]any)
			sid, _ := attrs["snippetId"].(string)
			revFloat, _ := asWholeNumber(attrs["revision"])
			ref := SnippetRef{SnippetID: sid, Revision: int(revFloat)}

			if mapped, ok := s.opts.SnippetMap[ref]; ok {
				attrs["snippetId"] = mapped.SnippetID
				attrs["revision"] = float64(mapped.Revision)
				out = append(out, blk)
				continue
			}

			if s.opts.ExpandSnippets {
				snippetBody, hasBody := s.opts.SnippetBodies[ref]
				if hasBody {
					if s.snippetStack[ref] {
						return nil, anyExpanded, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, fmt.Sprintf("/content/%d", idx), fmt.Sprintf("cyclic snippetRef %s@%d detected during inline expansion", ref.SnippetID, ref.Revision), nil)
					}
					if expansionDepth >= maxSnippetExpansionDepth {
						return nil, anyExpanded, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, fmt.Sprintf("/content/%d", idx), fmt.Sprintf("snippet inline expansion depth exceeds %d", maxSnippetExpansionDepth), nil)
					}
					s.snippetStack[ref] = true
					clonedSnippet := cloneValue(snippetBody).(map[string]any)
					transfer.NormalizeKDocArrays(clonedSnippet)
					snippetBlocks, _ := clonedSnippet["content"].([]any)
					localOccMap := make(map[string]string)
					expandedBlocks, _, err := s.remapBlockList(snippetBlocks, "", true, expansionDepth+1, localOccMap)
					delete(s.snippetStack, ref)
					if err != nil {
						return nil, anyExpanded, err
					}
					anyExpanded = true
					s.expandedSnippets = append(s.expandedSnippets, ref)
					s.warnings = append(s.warnings, RemapWarning{
						Code:    coreapi.ImportWarningSnippetInlineExpanded,
						Message: fmt.Sprintf("snippet %s (revision %d) was inline expanded", ref.SnippetID, ref.Revision),
					})
					out = append(out, expandedBlocks...)
					continue
				}
			}

			if !s.seenUnresSnap[ref] {
				s.seenUnresSnap[ref] = true
				s.unresolvedSnippets = append(s.unresolvedSnippets, ref)
			}
			out = append(out, blk)
			continue
		}

		attrs, _ := blk["attrs"].(map[string]any)
		switch nodeType {
		case "image", "attachment":
			if assetID, _ := attrs["assetId"].(string); assetID != "" {
				if mapped, ok := s.opts.AssetIDMap[assetID]; ok && mapped != "" {
					attrs["assetId"] = mapped
				}
			}
		case "drawingBlock":
			did, _ := attrs["drawingId"].(string)
			ver, okVer := asWholeNumber(attrs["version"])
			if did != "" && okVer {
				key := DrawingRef{DrawingID: did, Version: int(ver)}
				if mapped, ok := s.opts.DrawingMap[key]; ok {
					attrs["drawingId"] = mapped.DrawingID
					attrs["version"] = float64(mapped.Version)
				}
			}
		case "documentRef":
			did, _ := attrs["documentId"].(string)
			if did != "" {
				if mapped, ok := s.opts.DocumentIDMap[did]; ok && mapped != "" {
					attrs["documentId"] = mapped
				} else if !s.opts.ReadableExternalDocIDs[did] {
					s.warnings = append(s.warnings, RemapWarning{
						Code:    coreapi.ImportWarningUnresolvedDocumentRef,
						Message: fmt.Sprintf("external documentRef target %s is unresolved in target project", did),
					})
				}
			}
		case "apiRef":
			did, _ := attrs["apiDefinitionId"].(string)
			if did != "" && s.opts.KnownAPIDefinitionIDs != nil && !s.opts.KnownAPIDefinitionIDs[did] {
				s.warnings = append(s.warnings, RemapWarning{
					Code:    coreapi.ImportWarningUnresolvedApiRef,
					Message: fmt.Sprintf("apiRef definition %s not found in target project", did),
				})
			}
		}

		if content, ok := blk["content"].([]any); ok {
			if isInlineCarrierBlock(nodeType) {
				s.remapInlines(content, occRemap)
			} else {
				childExpanded, subExpanded, err := s.remapBlockList(content, nodeType, reassignBlockIDs, expansionDepth, occRemap)
				if err != nil {
					return nil, anyExpanded, err
				}
				if subExpanded {
					anyExpanded = true
				}
				blk["content"] = childExpanded
			}
		}
		out = append(out, blk)
	}

	if len(out) == 0 && requiresMinOneBlock(containerType) {
		out = append(out, map[string]any{
			"type":    "paragraph",
			"id":      s.alloc.nextBlockID(),
			"content": []any{},
		})
	}
	return out, anyExpanded, nil
}

func (s *remapState) remapInlines(inlines []any, occRemap map[string]string) {
	for _, raw := range inlines {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		nodeType, _ := node["type"].(string)
		switch nodeType {
		case "mention":
			attrs, _ := node["attrs"].(map[string]any)
			uid, _ := attrs["userId"].(string)
			if uid != "" && s.opts.KnownUserIDs != nil && !s.opts.KnownUserIDs[uid] {
				s.warnings = append(s.warnings, RemapWarning{
					Code:    coreapi.ImportWarningUnresolvedMention,
					Message: fmt.Sprintf("mentioned user %s not found in target project", uid),
				})
			}
		case "text":
			marks, ok := node["marks"].([]any)
			if !ok || len(marks) == 0 {
				continue
			}
			keptMarks := make([]any, 0, len(marks))
			modified := false
			for _, rawMark := range marks {
				mark, ok := rawMark.(map[string]any)
				if !ok || mark["type"] != "documentLink" {
					keptMarks = append(keptMarks, rawMark)
					continue
				}
				attrs, _ := mark["attrs"].(map[string]any)
				did, _ := attrs["documentId"].(string)
				occID, _ := attrs["occurrenceId"].(string)

				if mapped, ok := s.opts.DocumentIDMap[did]; ok && mapped != "" {
					attrs["documentId"] = mapped
					if occRemap != nil && occID != "" {
						attrs["occurrenceId"] = reassignOccurrence(occID, occRemap, s.alloc)
					}
					keptMarks = append(keptMarks, mark)
					continue
				}
				if s.opts.ReadableExternalDocIDs[did] {
					if occRemap != nil && occID != "" {
						attrs["occurrenceId"] = reassignOccurrence(occID, occRemap, s.alloc)
					}
					keptMarks = append(keptMarks, mark)
					continue
				}

				// External dangling documentLink -> flatten to plain text by removing only documentLink mark.
				modified = true
				dedupKey := occID
				if dedupKey == "" {
					dedupKey = did
				}
				if !s.seenDangling[dedupKey] {
					s.seenDangling[dedupKey] = true
					s.flattenedLinks++
					s.warnings = append(s.warnings, RemapWarning{
						Code:    coreapi.ImportWarningDanglingDocumentLinkFlattened,
						Message: fmt.Sprintf("external documentLink to %s was flattened to plain text", did),
					})
				}
			}
			if modified {
				if len(keptMarks) == 0 {
					delete(node, "marks")
				} else {
					node["marks"] = keptMarks
				}
			}
		}
	}
}

func reassignOccurrence(orig string, occRemap map[string]string, alloc *uniqueIDGen) string {
	if mapped, ok := occRemap[orig]; ok {
		return mapped
	}
	next := alloc.nextOccID()
	occRemap[orig] = next
	return next
}

func isInlineCarrierBlock(nodeType string) bool {
	return nodeType == "paragraph" || nodeType == "heading" || nodeType == "codeBlock"
}

func requiresMinOneBlock(containerType string) bool {
	switch containerType {
	case "blockquote", "listItem", "taskItem", "tableCell", "tableHeader", "callout", "step", "tab", "details", "column":
		return true
	default:
		return false
	}
}

func hasNestingIssue(issues []kdoc.Issue) bool {
	for _, iss := range issues {
		switch iss.Code {
		case "nested_table", "nested_tabs", "nested_columns", "columns_in_table", "max_nesting_depth":
			return true
		}
	}
	return false
}

type uniqueIDGen struct {
	blockSeq   int
	occSeq     int
	usedBlocks map[string]bool
	usedOccs   map[string]bool
}

func (g *uniqueIDGen) nextBlockID() string {
	for {
		g.blockSeq++
		cand := "b_nat_" + strconv.Itoa(g.blockSeq)
		if !g.usedBlocks[cand] {
			g.usedBlocks[cand] = true
			return cand
		}
	}
}

func (g *uniqueIDGen) nextOccID() string {
	for {
		g.occSeq++
		cand := "occ_nat_" + strconv.Itoa(g.occSeq)
		if !g.usedOccs[cand] {
			g.usedOccs[cand] = true
			return cand
		}
	}
}

func collectExistingIDs(doc map[string]any) (map[string]bool, map[string]bool) {
	blocks := make(map[string]bool)
	occs := make(map[string]bool)
	var walk func(any)
	walk = func(v any) {
		switch typed := v.(type) {
		case map[string]any:
			if id, ok := typed["id"].(string); ok && id != "" {
				blocks[id] = true
			}
			if marks, ok := typed["marks"].([]any); ok {
				for _, rawMark := range marks {
					mark, _ := rawMark.(map[string]any)
					if mark["type"] == "documentLink" {
						attrs, _ := mark["attrs"].(map[string]any)
						if occ, ok := attrs["occurrenceId"].(string); ok && occ != "" {
							occs[occ] = true
						}
					}
				}
			}
			if content, ok := typed["content"].([]any); ok {
				for _, child := range content {
					walk(child)
				}
			}
		case []any:
			for _, item := range typed {
				walk(item)
			}
		}
	}
	walk(doc)
	return blocks, occs
}

func ensureUniqueNormalizedIDs(doc map[string]any, alloc *uniqueIDGen) {
	seen := make(map[string]bool)
	var walk func(any)
	walk = func(v any) {
		node, ok := v.(map[string]any)
		if !ok {
			return
		}
		if id, ok := node["id"].(string); ok && id != "" {
			if seen[id] {
				next := alloc.nextBlockID()
				node["id"] = next
				seen[next] = true
			} else {
				seen[id] = true
				alloc.usedBlocks[id] = true
			}
		}
		if content, ok := node["content"].([]any); ok {
			for _, child := range content {
				walk(child)
			}
		}
	}
	walk(doc)
}

func cloneValue(v any) any {
	switch typed := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(typed))
		for k, val := range typed {
			out[k] = cloneValue(val)
		}
		return out
	case []any:
		out := make([]any, len(typed))
		for i, item := range typed {
			out[i] = cloneValue(item)
		}
		return out
	case int:
		return float64(typed)
	case int64:
		return float64(typed)
	default:
		return typed
	}
}

func sortedKeys(set map[string]bool) []string {
	if len(set) == 0 {
		return nil
	}
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
