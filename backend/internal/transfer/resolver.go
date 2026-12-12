package transfer

import (
	"context"
	"encoding/json"
	"fmt"
	"path"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

// ResolvedBlock represents a KDoc block normalized for export rendering after
// static expansion of snippetRef/documentRef, asset collection, and link mapping.
type ResolvedBlock struct {
	Type    string
	ID      string
	Attrs   map[string]any
	Content []ResolvedBlock
	Inlines []ResolvedInline

	// Reference / placeholder metadata produced during resolution:
	Unavailable       bool
	PlaceholderText   string
	SnippetBlocks     []ResolvedBlock
	DocumentRefTitle  string
	DocumentRefBlocks []ResolvedBlock
	APIDisplayTitle   string
	APIInfo           *APIRefInfo
	Asset             *ExportAsset
	Drawing           *ExportDrawing
	MermaidRender     *MermaidRender
}

// ResolvedInline represents one inline node (text, hardBreak, mention, inlineMath).
type ResolvedInline struct {
	Type        string
	Text        string
	Marks       []ResolvedMark
	UserID      string
	DisplayName string
	Latex       string
}

// ResolvedMark represents one inline mark on a text run.
type ResolvedMark struct {
	Type  string
	Attrs map[string]any
}

var mediaTypeExtensions = map[string]string{
	"image/png":       ".png",
	"image/jpeg":      ".jpg",
	"image/jpg":       ".jpg",
	"image/webp":      ".webp",
	"image/gif":       ".gif",
	"image/svg+xml":   ".svg",
	"application/pdf": ".pdf",
}

var formalValidator = kdoc.NewFormal()

func resolveDocumentNode(ctx context.Context, bundle *ExportBundle, docNode *ExportNode, body map[string]any, resolver Resolver) error {
	if body == nil {
		return ErrInvalidKDoc
	}
	// Validate stored KDoc integrity using the shared KDoc validator when full
	// envelope fields exist.
	if _, hasSchema := body["schema"]; hasSchema {
		if verdict, _ := formalValidator.ValidateIntegrity(body); verdict != kdoc.VerdictValid {
			return ErrInvalidKDoc
		}
	}

	rawBlocks, _ := body["content"].([]any)
	state := &resolveState{
		ctx:              ctx,
		bundle:           bundle,
		docNode:          docNode,
		resolver:         resolver,
		snippetStack:     make(map[string]bool),
		seenAssetInDoc:   make(map[string]bool),
		seenDrawingInDoc: make(map[string]bool),
	}

	resolved, err := state.resolveBlocks(rawBlocks, 0, 0)
	if err != nil {
		return err
	}
	docNode.ResolvedBlocks = resolved
	return nil
}

type resolveState struct {
	ctx              context.Context
	bundle           *ExportBundle
	docNode          *ExportNode
	resolver         Resolver
	snippetStack     map[string]bool
	seenAssetInDoc   map[string]bool
	seenDrawingInDoc map[string]bool
}

func (s *resolveState) resolveBlocks(rawBlocks []any, snippetDepth, docRefDepth int) ([]ResolvedBlock, error) {
	if len(rawBlocks) == 0 {
		return nil, nil
	}
	out := make([]ResolvedBlock, 0, len(rawBlocks))
	for _, raw := range rawBlocks {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		blk, err := s.resolveBlock(m, snippetDepth, docRefDepth)
		if err != nil {
			return nil, err
		}
		out = append(out, blk)
	}
	return out, nil
}

func (s *resolveState) resolveBlock(raw map[string]any, snippetDepth, docRefDepth int) (ResolvedBlock, error) {
	typ, _ := raw["type"].(string)
	id, _ := raw["id"].(string)
	attrs, _ := raw["attrs"].(map[string]any)
	if attrs == nil {
		attrs = map[string]any{}
	}

	blk := ResolvedBlock{
		Type:  typ,
		ID:    id,
		Attrs: attrs,
	}

	switch typ {
	case "heading", "paragraph":
		rawInlines, _ := raw["content"].([]any)
		blk.Inlines = s.resolveInlines(rawInlines)
		if typ == "heading" && id != "" {
			s.docNode.HeadingAnchors[id] = PlainTextFromInlines(blk.Inlines)
		}
		return blk, nil

	case "codeBlock":
		rawInlines, _ := raw["content"].([]any)
		blk.Inlines = s.resolveCodeInlines(rawInlines)
		return blk, nil

	case "divider", "mathBlock":
		return blk, nil

	case "mermaidBlock":
		code, _ := attrs["code"].(string)
		canonical := CanonicalMermaidCode(code)
		if canonical == "" || s.resolver == nil {
			return blk, nil
		}
		mr, ok := s.resolver.(MermaidResolver)
		if !ok {
			return blk, nil
		}
		sha := MermaidCodeSha256(canonical)
		if s.bundle != nil {
			if cached, exists := s.bundle.MermaidRenders[sha]; exists {
				blk.MermaidRender = cached
				return blk, nil
			}
		}
		rendered, err := mr.ResolveMermaid(s.ctx, sha)
		if err != nil || rendered == nil || len(rendered.Data) == 0 {
			return blk, nil
		}
		if s.bundle != nil {
			if s.bundle.MermaidRenders == nil {
				s.bundle.MermaidRenders = make(map[string]*MermaidRender)
			}
			s.bundle.MermaidRenders[sha] = rendered
			s.bundle.MermaidRenderOrder = append(s.bundle.MermaidRenderOrder, sha)
		}
		blk.MermaidRender = rendered
		return blk, nil

	case "drawingBlock":
		drawingID, _ := attrs["drawingId"].(string)
		version := int64FromAny(attrs["version"])
		dr, hasDrawingResolver := s.resolver.(DrawingResolver)
		if drawingID == "" || version < 1 || s.resolver == nil || !hasDrawingResolver {
			blk.Unavailable = true
			blk.PlaceholderText = unavailableDrawingText(attrs)
			s.bundle.AddWarning(coreapi.ExportWarningImageUnavailable, "drawing block unavailable during export", s.docNode.DocumentID)
			return blk, nil
		}
		drawing, err := s.ensureDrawing(drawingID, version, dr)
		if err != nil || drawing == nil || (!drawing.MetadataOnly && len(drawing.SvgData) == 0 && len(drawing.PngData) == 0) {
			blk.Unavailable = true
			blk.PlaceholderText = unavailableDrawingText(attrs)
			s.bundle.AddWarning(coreapi.ExportWarningImageUnavailable, fmt.Sprintf("drawing %q version %d unavailable", drawingID, version), s.docNode.DocumentID)
			return blk, nil
		}
		blk.Drawing = drawing
		key := DrawingKey(drawingID, version)
		if !s.seenDrawingInDoc[key] {
			s.seenDrawingInDoc[key] = true
			s.docNode.ReferencedDrawings = append(s.docNode.ReferencedDrawings, key)
		}
		return blk, nil

	case "image":
		assetID, _ := attrs["assetId"].(string)
		if assetID == "" || s.resolver == nil {
			blk.Unavailable = true
			blk.PlaceholderText = unavailableImageText(attrs)
			s.bundle.AddWarning(coreapi.ExportWarningImageUnavailable, "image asset unavailable during export", s.docNode.DocumentID)
			return blk, nil
		}
		asset, err := s.ensureAsset(assetID)
		if err != nil || asset == nil {
			blk.Unavailable = true
			blk.PlaceholderText = unavailableImageText(attrs)
			s.bundle.AddWarning(coreapi.ExportWarningImageUnavailable, fmt.Sprintf("image asset %q unavailable", assetID), s.docNode.DocumentID)
			return blk, nil
		}
		blk.Asset = asset
		if !s.seenAssetInDoc[assetID] {
			s.seenAssetInDoc[assetID] = true
			s.docNode.ReferencedAssets = append(s.docNode.ReferencedAssets, assetID)
		}
		return blk, nil

	case "attachment":
		assetID, _ := attrs["assetId"].(string)
		s.bundle.AddWarning(coreapi.ExportWarningAttachmentMetadataOnly, "attachment exported as metadata card only", s.docNode.DocumentID)
		if assetID != "" && s.resolver != nil {
			if asset, err := s.resolver.ResolveAsset(s.ctx, assetID); err == nil && asset != nil {
				blk.Asset = asset
				return blk, nil
			}
		}
		blk.Unavailable = true
		blk.PlaceholderText = "附件不可用"
		return blk, nil

	case "snippetRef":
		snippetID, _ := attrs["snippetId"].(string)
		revision := int64FromAny(attrs["revision"])
		stackKey := fmt.Sprintf("%s#%d", snippetID, revision)
		if snippetDepth >= MaxSnippetDepth || s.snippetStack[stackKey] || snippetID == "" || revision <= 0 || s.resolver == nil {
			blk.Unavailable = true
			blk.PlaceholderText = "引用片段不可用"
			s.bundle.AddWarning(coreapi.ExportWarningSnippetUnavailable, "snippet reference could not be expanded (missing, unapproved, or cycle limit reached)", s.docNode.DocumentID)
			return blk, nil
		}
		snippet, err := s.resolver.ResolveSnippet(s.ctx, snippetID, revision)
		if err != nil || snippet == nil {
			blk.Unavailable = true
			blk.PlaceholderText = "引用片段不可用"
			s.bundle.AddWarning(coreapi.ExportWarningSnippetUnavailable, fmt.Sprintf("snippet %q revision %d unavailable or unapproved", snippetID, revision), s.docNode.DocumentID)
			return blk, nil
		}
		s.snippetStack[stackKey] = true
		defer delete(s.snippetStack, stackKey)
		snippetAnys := make([]any, len(snippet.Blocks))
		for i, b := range snippet.Blocks {
			snippetAnys[i] = b
		}
		expanded, err := s.resolveBlocks(snippetAnys, snippetDepth+1, docRefDepth)
		if err != nil {
			return blk, err
		}
		blk.SnippetBlocks = expanded
		return blk, nil

	case "documentRef":
		targetDocID, _ := attrs["documentId"].(string)
		targetBlockID, _ := attrs["blockId"].(string)
		if docRefDepth >= MaxDocumentRefDepth || targetDocID == "" || s.resolver == nil {
			blk.Unavailable = true
			blk.PlaceholderText = "引用内容不可用"
			s.bundle.AddWarning(coreapi.ExportWarningDocumentRefUnavailable, "referenced document content is unavailable or restricted", s.docNode.DocumentID)
			return blk, nil
		}
		ref, err := s.resolver.ResolveDocumentRef(s.ctx, targetDocID, targetBlockID)
		if err != nil || ref == nil || len(ref.Blocks) == 0 {
			// Neutral placeholder: never disclose target title, ID or existence when unauthorized.
			blk.Unavailable = true
			blk.PlaceholderText = "引用内容不可用"
			s.bundle.AddWarning(coreapi.ExportWarningDocumentRefUnavailable, "referenced document content is unavailable or restricted", s.docNode.DocumentID)
			return blk, nil
		}
		refAnys := make([]any, len(ref.Blocks))
		for i, b := range ref.Blocks {
			refAnys[i] = b
		}
		expanded, err := s.resolveBlocks(refAnys, snippetDepth, docRefDepth+1)
		if err != nil {
			return blk, err
		}
		blk.DocumentRefTitle = ref.DocumentTitle
		blk.DocumentRefBlocks = expanded
		return blk, nil

	case "apiRef":
		apiDefID, _ := attrs["apiDefinitionId"].(string)
		opID, _ := attrs["operationId"].(string)
		if s.resolver != nil && apiDefID != "" {
			if info, ok := s.resolver.ResolveAPI(s.ctx, apiDefID, opID); ok && info != nil {
				blk.APIInfo = info
				blk.APIDisplayTitle = info.Title
				return blk, nil
			}
		}
		blk.APIDisplayTitle = apiDefID
		return blk, nil

	case "embed":
		return blk, nil

	default:
		// Container blocks: blockquote, bulletList, orderedList, listItem,
		// taskList, taskItem, table, tableRow, tableCell, tableHeader,
		// callout, steps, step, tabs, tab, details.
		rawChildren, _ := raw["content"].([]any)
		children, err := s.resolveBlocks(rawChildren, snippetDepth, docRefDepth)
		if err != nil {
			return blk, err
		}
		blk.Content = children
		return blk, nil
	}
}

func (s *resolveState) resolveCodeInlines(rawInlines []any) []ResolvedInline {
	out := make([]ResolvedInline, 0, len(rawInlines))
	for _, raw := range rawInlines {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		txt, _ := m["text"].(string)
		if txt == "" {
			continue
		}
		out = append(out, ResolvedInline{Type: "text", Text: txt})
	}
	return out
}

func (s *resolveState) resolveInlines(rawInlines []any) []ResolvedInline {
	out := make([]ResolvedInline, 0, len(rawInlines))
	for _, raw := range rawInlines {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		typ, _ := m["type"].(string)
		attrs, _ := m["attrs"].(map[string]any)
		switch typ {
		case "hardBreak":
			out = append(out, ResolvedInline{Type: "hardBreak"})
		case "mention":
			userID, _ := attrs["userId"].(string)
			displayName := userID
			if s.resolver != nil && userID != "" {
				if name, ok := s.resolver.ResolveUser(s.ctx, userID); ok && name != "" {
					displayName = name
				}
			}
			out = append(out, ResolvedInline{
				Type:        "mention",
				UserID:      userID,
				DisplayName: displayName,
			})
		case "inlineMath":
			latex, _ := attrs["latex"].(string)
			out = append(out, ResolvedInline{
				Type:  "inlineMath",
				Latex: latex,
			})
		case "text":
			txt, _ := m["text"].(string)
			if txt == "" {
				continue
			}
			rawMarks, _ := m["marks"].([]any)
			marks := make([]ResolvedMark, 0, len(rawMarks))
			for _, rm := range rawMarks {
				mm, ok := rm.(map[string]any)
				if !ok {
					continue
				}
				mt, _ := mm["type"].(string)
				ma, _ := mm["attrs"].(map[string]any)
				if mt == "" {
					continue
				}
				if mt == "documentLink" && ma != nil {
					s.recordDocumentLink(ma)
				}
				marks = append(marks, ResolvedMark{Type: mt, Attrs: ma})
			}
			out = append(out, ResolvedInline{
				Type:  "text",
				Text:  txt,
				Marks: marks,
			})
		}
	}
	return out
}

func (s *resolveState) recordDocumentLink(attrs map[string]any) {
	targetDocID, _ := attrs["documentId"].(string)
	targetBlockID, _ := attrs["blockId"].(string)
	occID, _ := attrs["occurrenceId"].(string)
	if targetDocID == "" {
		return
	}
	targetNode := s.bundle.Documents[targetDocID]
	inScope := targetNode != nil
	if !inScope {
		s.bundle.AddWarning(
			coreapi.ExportWarningLinkTargetOutsideScope,
			"document link target is outside the current export scope and degraded to plain text",
			s.docNode.DocumentID,
		)
	}
	key := linkTargetKey(occID, targetDocID, targetBlockID)
	s.docNode.LinkTargets[key] = LinkTarget{
		DocumentID: targetDocID,
		BlockID:    targetBlockID,
		InScope:    inScope,
		TargetNode: targetNode,
	}
}

func linkTargetKey(occurrenceID, documentID, blockID string) string {
	if occurrenceID != "" {
		return "occ:" + occurrenceID
	}
	return "doc:" + documentID + "#" + blockID
}

// LookupLinkTarget resolves a documentLink mark against the enclosing document's
// resolved LinkTargets map.
func (n *ExportNode) LookupLinkTarget(attrs map[string]any) (LinkTarget, bool) {
	if n == nil || attrs == nil {
		return LinkTarget{}, false
	}
	occID, _ := attrs["occurrenceId"].(string)
	docID, _ := attrs["documentId"].(string)
	blkID, _ := attrs["blockId"].(string)
	if occID != "" {
		if t, ok := n.LinkTargets["occ:"+occID]; ok {
			return t, true
		}
	}
	t, ok := n.LinkTargets["doc:"+docID+"#"+blkID]
	return t, ok
}

func (s *resolveState) ensureDrawing(drawingID string, version int64, dr DrawingResolver) (*ExportDrawing, error) {
	key := DrawingKey(drawingID, version)
	if s.bundle != nil && s.bundle.Drawings != nil {
		if existing, ok := s.bundle.Drawings[key]; ok {
			return existing, nil
		}
	}
	resolved, err := dr.ResolveDrawing(s.ctx, drawingID, version)
	if err != nil || resolved == nil {
		return nil, err
	}
	copyDrawing := *resolved
	if copyDrawing.DrawingID == "" {
		copyDrawing.DrawingID = drawingID
	}
	if copyDrawing.Version < 1 {
		copyDrawing.Version = version
	}
	if copyDrawing.ZipSvgPath == "" {
		copyDrawing.ZipSvgPath = DrawingZipSvgPath(copyDrawing.DrawingID, copyDrawing.Version)
	}
	if s.bundle != nil {
		if s.bundle.Drawings == nil {
			s.bundle.Drawings = make(map[string]*ExportDrawing)
		}
		s.bundle.Drawings[key] = &copyDrawing
		s.bundle.DrawingOrder = append(s.bundle.DrawingOrder, key)
	}
	return &copyDrawing, nil
}

func unavailableDrawingText(attrs map[string]any) string {
	if title, ok := attrs["title"].(string); ok && strings.TrimSpace(title) != "" {
		return strings.TrimSpace(title)
	}
	return "画板不可用"
}

func (s *resolveState) ensureAsset(assetID string) (*ExportAsset, error) {
	if existing, ok := s.bundle.Assets[assetID]; ok {
		return existing, nil
	}
	resolved, err := s.resolver.ResolveAsset(s.ctx, assetID)
	if err != nil || resolved == nil {
		return nil, err
	}
	copyAsset := *resolved
	if copyAsset.AssetID == "" {
		copyAsset.AssetID = assetID
	}
	fallbackExt := mediaTypeExtensions[strings.ToLower(copyAsset.MediaType)]
	sanitized, _ := SanitizeAssetFilename(copyAsset.Filename, assetID, fallbackExt)
	uniqueName, _ := s.bundle.assetDedup.AllocateWithExt(sanitized)
	copyAsset.ZipPath = path.Join("assets", uniqueName)
	s.bundle.Assets[assetID] = &copyAsset
	s.bundle.AssetOrder = append(s.bundle.AssetOrder, assetID)
	return &copyAsset, nil
}

// EffectiveImageAltText resolves an image block's description/caption text:
// an explicit string attr (including "" to suppress the caption) overrides the
// asset default, while an omitted or nil attr falls back to Asset.DefaultAltText.
func EffectiveImageAltText(blk ResolvedBlock) string {
	if raw, present := blk.Attrs["altText"]; present && raw != nil {
		if alt, ok := raw.(string); ok {
			return alt
		}
	}
	if blk.Asset != nil {
		return blk.Asset.DefaultAltText
	}
	return ""
}

func unavailableImageText(attrs map[string]any) string {
	if alt, ok := attrs["altText"].(string); ok && strings.TrimSpace(alt) != "" {
		return alt
	}
	return "图片不可用"
}

// PlainTextFromInlines extracts concatenated plain text from resolved inline nodes.
func PlainTextFromInlines(inlines []ResolvedInline) string {
	var b strings.Builder
	for _, inl := range inlines {
		switch inl.Type {
		case "text":
			b.WriteString(inl.Text)
		case "hardBreak":
			b.WriteByte(' ')
		case "mention":
			b.WriteByte('@')
			if inl.DisplayName != "" {
				b.WriteString(inl.DisplayName)
			} else {
				b.WriteString(inl.UserID)
			}
		case "inlineMath":
			b.WriteString(inl.Latex)
		}
	}
	return b.String()
}

// MermaidDiagramRef represents one deduplicated Mermaid block extracted from a
// permission-trimmed ExportBundle.
type MermaidDiagramRef struct {
	CodeSha256 string
	Code       string
}

// CollectUniqueMermaidDiagrams walks every resolved block tree (including
// expanded snippetRef/documentRef blocks) and returns distinct non-empty
// Mermaid sources in deterministic encounter order.
func CollectUniqueMermaidDiagrams(bundle *ExportBundle) []MermaidDiagramRef {
	if bundle == nil {
		return nil
	}
	seen := make(map[string]bool)
	var out []MermaidDiagramRef
	var walk func(blocks []ResolvedBlock)
	walk = func(blocks []ResolvedBlock) {
		for _, blk := range blocks {
			if blk.Type == "mermaidBlock" {
				code, _ := blk.Attrs["code"].(string)
				canonical := CanonicalMermaidCode(code)
				if canonical != "" {
					sha := MermaidCodeSha256(canonical)
					if !seen[sha] {
						seen[sha] = true
						out = append(out, MermaidDiagramRef{CodeSha256: sha, Code: canonical})
					}
				}
			}
			if len(blk.Content) > 0 {
				walk(blk.Content)
			}
			if len(blk.SnippetBlocks) > 0 {
				walk(blk.SnippetBlocks)
			}
			if len(blk.DocumentRefBlocks) > 0 {
				walk(blk.DocumentRefBlocks)
			}
		}
	}
	for _, doc := range bundle.OrderedDocs {
		walk(doc.ResolvedBlocks)
	}
	return out
}

func int64FromAny(v any) int64 {
	switch x := v.(type) {
	case int:
		return int64(x)
	case int64:
		return x
	case float64:
		return int64(x)
	case json.Number:
		if val, err := x.Int64(); err == nil {
			return val
		}
		return 0
	default:
		return 0
	}
}
