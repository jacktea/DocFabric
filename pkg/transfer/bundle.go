// Package transfer implements DocFabric's pure-Go document export domain
// model, permission-safe tree collector, static KDoc reference/link resolver,
// and format converters (Markdown/ZIP and OOXML .docx).
package transfer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"path"
	"sort"
	"strings"
)

// NodeKind mirrors space_nodes.kind.
type NodeKind string

const (
	NodeKindFolder   NodeKind = "folder"
	NodeKindDocument NodeKind = "document"
)

// ContentMode controls whole-scope revision selection.
type ContentMode string

const (
	ContentModeApproved    ContentMode = "approved"
	ContentModeLatestDraft ContentMode = "latest_draft"
)

const (
	// MaxSnippetDepth bounds recursive snippetRef expansion to prevent cycles.
	MaxSnippetDepth = 8
	// MaxDocumentRefDepth bounds recursive documentRef excerpt expansion.
	MaxDocumentRefDepth = 3
)

var (
	// ErrEmptyScope indicates no readable, non-empty document remains after
	// permission trimming, locale/revision filtering and folder pruning.
	ErrEmptyScope = errors.New("transfer: export scope contains no exportable documents")
	// ErrInvalidKDoc indicates a document body failed KDoc integrity checks.
	ErrInvalidKDoc = errors.New("transfer: invalid kdoc body")
)

// TreeNodeInput is the storage-agnostic space tree node provided by callers
// (Core sync endpoint, Worker async pipeline, or unit tests).
type TreeNodeInput struct {
	ID       string
	Kind     NodeKind
	Title    string
	Slug     string
	Position int

	// Document-specific fields (when Kind == NodeKindDocument):
	DocumentID   string
	DocumentKind string // "" | "kdoc" | "file" | "board" (empty defaults to "kdoc")
	// Readable MUST reflect the caller's live effective permission. Unreadable
	// documents are silently dropped without emitting warnings or counts.
	Readable bool
	// HasLocale reports whether the requested target locale variant exists.
	HasLocale bool
	// HasApprovedRevision reports whether an approved revision exists in the
	// requested locale (relevant when ContentMode == ContentModeApproved).
	HasApprovedRevision bool
	// Content holds the exact resolved document body for the requested mode.
	Content *DocumentContent

	Children []*TreeNodeInput
}

// DocumentContent carries one resolved Document locale body.
type DocumentContent struct {
	DocumentID string
	Locale     string
	Title      string
	Slug       string
	Revision   *int64
	Body       map[string]any
}

// SnippetContent holds one resolved, exact approved snippet revision.
type SnippetContent struct {
	SnippetID string
	Revision  int64
	Locale    string
	// Blocks are the KDoc top-level blocks inside the approved snippet body.
	Blocks []map[string]any
}

// DocumentRefContent holds an authorized, resolved target block or excerpt.
type DocumentRefContent struct {
	DocumentID    string
	DocumentTitle string
	BlockID       string
	// Blocks are the authorized KDoc blocks for the referenced block (or lead blocks).
	Blocks []map[string]any
}

// ExportAsset represents one deduplicated Project asset collected for export.
type ExportAsset struct {
	AssetID        string
	Filename       string
	MediaType      string
	ByteSize       int64
	Data           []byte
	DefaultAltText string
	// MetadataOnly marks an Asset resolved from its committed metadata without
	// loading bytes, for a consumer that names the file instead of embedding
	// it (the read-only MCP Markdown export).
	MetadataOnly bool
	// ZipPath is the canonical relative path inside an exported ZIP (e.g. "assets/diagram.png").
	ZipPath string
	// ObjectKey, SHA256, and OpenStream allow lazy streaming exporters to copy
	// large assets straight from object storage without loading all Space assets
	// into memory simultaneously.
	ObjectKey  string
	SHA256     string
	OpenStream func(ctx context.Context) (io.ReadCloser, error)
}

// LoadBytes returns the asset payload, loading it once from OpenStream when
// Data is empty. It does not cache loaded bytes back onto a.Data so large
// exports can release memory immediately after use.
func (a *ExportAsset) LoadBytes(ctx context.Context) ([]byte, error) {
	if a == nil {
		return nil, errors.New("transfer: nil export asset")
	}
	if len(a.Data) > 0 || a.OpenStream == nil {
		return a.Data, nil
	}
	rc, err := a.OpenStream(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rc.Close() }()
	return io.ReadAll(rc)
}

// ExportDrawing holds one immutable drawing revision resolved for export
// (sanitized SVG, optional PNG raster, and ViewSchema JSON).
type ExportDrawing struct {
	DrawingID  string
	Version    int64
	Title      string
	WidthPx    int
	HeightPx   int
	SvgData    []byte
	PngData    []byte
	SchemaData []byte
	ZipSvgPath string
	// MetadataOnly marks a drawing resolved from its committed metadata without
	// loading bytes, for a consumer that references the file instead of
	// embedding it (the read-only MCP Markdown export). The SVG and PNG sizes
	// are committed with the Revision, so the drawing counts as available.
	MetadataOnly bool
}

// ZipSchemaPath returns the paired .drawing.json ZIP path beside ZipSvgPath.
func (d *ExportDrawing) ZipSchemaPath() string {
	if d == nil {
		return ""
	}
	if d.ZipSvgPath != "" {
		if strings.HasSuffix(strings.ToLower(d.ZipSvgPath), ".svg") {
			return d.ZipSvgPath[:len(d.ZipSvgPath)-4] + ".drawing.json"
		}
		return d.ZipSvgPath + ".drawing.json"
	}
	return DrawingZipSchemaPath(d.DrawingID, d.Version)
}

// MermaidRender holds one deduplicated browser-rendered PNG diagram keyed by
// canonical Mermaid source SHA-256.
type MermaidRender struct {
	CodeSha256 string
	MediaType  string
	ByteSize   int64
	WidthPx    int
	HeightPx   int
	Data       []byte
}

// CanonicalMermaidCode normalizes line endings and surrounding whitespace so
// frontend and backend compute identical SHA-256 cache keys.
func CanonicalMermaidCode(code string) string {
	s := strings.ReplaceAll(code, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return strings.TrimSpace(s)
}

// MermaidCodeSha256 returns the lowercase hex SHA-256 of canonical Mermaid code.
func MermaidCodeSha256(code string) string {
	sum := sha256.Sum256([]byte(CanonicalMermaidCode(code)))
	return hex.EncodeToString(sum[:])
}

// APIRefInfo supplies optional display metadata for apiRef blocks.
type APIRefInfo struct {
	APIDefinitionID string
	Title           string
	OperationID     string
	Method          string
	Path            string
}

// Resolver provides read-only, permission-enforced lookups decoupled from
// database or object storage drivers. Nil fields degrade gracefully.
type Resolver interface {
	ResolveSnippet(ctx context.Context, snippetID string, revision int64) (*SnippetContent, error)
	ResolveDocumentRef(ctx context.Context, documentID, blockID string) (*DocumentRefContent, error)
	ResolveAsset(ctx context.Context, assetID string) (*ExportAsset, error)
	ResolveUser(ctx context.Context, userID string) (displayName string, ok bool)
	ResolveAPI(ctx context.Context, apiDefinitionID, operationID string) (*APIRefInfo, bool)
}

// MermaidResolver optionally resolves pre-rendered PNG diagrams by canonical
// source sha256 without breaking existing Resolver implementations.
type MermaidResolver interface {
	ResolveMermaid(ctx context.Context, codeSha256 string) (*MermaidRender, error)
}

// DrawingResolver optionally resolves immutable drawing revision artifacts
// (SVG, optional PNG, and ViewSchema JSON) by (drawingId, version).
type DrawingResolver interface {
	ResolveDrawing(ctx context.Context, drawingID string, version int64) (*ExportDrawing, error)
}

// FuncResolver is a convenient struct implementation of Resolver for tests and
// lightweight callers.
type FuncResolver struct {
	Snippet     func(ctx context.Context, snippetID string, revision int64) (*SnippetContent, error)
	DocumentRef func(ctx context.Context, documentID, blockID string) (*DocumentRefContent, error)
	Asset       func(ctx context.Context, assetID string) (*ExportAsset, error)
	User        func(ctx context.Context, userID string) (string, bool)
	API         func(ctx context.Context, apiDefinitionID, operationID string) (*APIRefInfo, bool)
	Mermaid     func(ctx context.Context, codeSha256 string) (*MermaidRender, error)
	Drawing     func(ctx context.Context, drawingID string, version int64) (*ExportDrawing, error)
}

func (f FuncResolver) ResolveSnippet(ctx context.Context, snippetID string, revision int64) (*SnippetContent, error) {
	if f.Snippet == nil {
		return nil, errors.New("snippet resolver unavailable")
	}
	return f.Snippet(ctx, snippetID, revision)
}

func (f FuncResolver) ResolveDocumentRef(ctx context.Context, documentID, blockID string) (*DocumentRefContent, error) {
	if f.DocumentRef == nil {
		return nil, errors.New("documentRef resolver unavailable")
	}
	return f.DocumentRef(ctx, documentID, blockID)
}

func (f FuncResolver) ResolveAsset(ctx context.Context, assetID string) (*ExportAsset, error) {
	if f.Asset == nil {
		return nil, errors.New("asset resolver unavailable")
	}
	return f.Asset(ctx, assetID)
}

func (f FuncResolver) ResolveUser(ctx context.Context, userID string) (string, bool) {
	if f.User == nil {
		return "", false
	}
	return f.User(ctx, userID)
}

func (f FuncResolver) ResolveAPI(ctx context.Context, apiDefinitionID, operationID string) (*APIRefInfo, bool) {
	if f.API == nil {
		return nil, false
	}
	return f.API(ctx, apiDefinitionID, operationID)
}

func (f FuncResolver) ResolveMermaid(ctx context.Context, codeSha256 string) (*MermaidRender, error) {
	if f.Mermaid == nil {
		return nil, nil
	}
	return f.Mermaid(ctx, codeSha256)
}

func (f FuncResolver) ResolveDrawing(ctx context.Context, drawingID string, version int64) (*ExportDrawing, error) {
	if f.Drawing == nil {
		return nil, errors.New("drawing resolver unavailable")
	}
	return f.Drawing(ctx, drawingID, version)
}

// ExportNode is a pruned, permission-trimmed node ready for format serialization.
type ExportNode struct {
	ID             string
	Kind           NodeKind
	Title          string
	Slug           string
	DocumentID     string
	Locale         string
	Revision       *int64
	SanitizedName  string
	DirPath        string
	IsContainerDoc bool

	// ResolvedBlocks contains the document's KDoc blocks after static snippetRef
	// and documentRef resolution.
	ResolvedBlocks []ResolvedBlock
	// HeadingAnchors maps blockId -> heading plain text for internal link anchors.
	HeadingAnchors map[string]string
	// LinkTargets maps occurrenceId / target key -> resolved LinkTarget.
	LinkTargets map[string]LinkTarget
	// ReferencedAssets lists assetIds referenced by image blocks in this doc.
	ReferencedAssets []string
	// ReferencedDrawings lists drawing keys (<drawingId>#<version>) referenced by drawingBlock in this doc.
	ReferencedDrawings []string

	Children []*ExportNode
}

// FilePath returns the relative ZIP path for this document using ext (e.g. ".md" or ".docx").
// Container documents live inside a directory of their own name: "<dir>/<name>/<name><ext>".
// Leaf documents live directly under their parent directory: "<dir>/<name><ext>".
func (n *ExportNode) FilePath(ext string) string {
	if n == nil || n.Kind != NodeKindDocument {
		return ""
	}
	if n.IsContainerDoc {
		return path.Join(n.DirPath, n.SanitizedName, n.SanitizedName+ext)
	}
	return path.Join(n.DirPath, n.SanitizedName+ext)
}

// LinkTarget describes how a KDoc documentLink resolves within an export bundle.
type LinkTarget struct {
	DocumentID    string
	BlockID       string
	InScope       bool
	TargetNode    *ExportNode
	TargetHeading string
}

// ExportBundle is the complete, self-contained domain payload produced by the
// tree collector and static reference resolver.
type ExportBundle struct {
	SpaceID                string
	SpaceName              string
	SpaceCoverImageAssetID string
	ProjectName            string
	RootNodeID             string
	Locale                 string
	ContentMode            ContentMode
	Nodes                  []*ExportNode
	Documents              map[string]*ExportNode
	OrderedDocs            []*ExportNode
	Assets                 map[string]*ExportAsset
	AssetOrder             []string
	Drawings               map[string]*ExportDrawing
	DrawingOrder           []string
	MermaidRenders         map[string]*MermaidRender
	MermaidRenderOrder     []string
	Warnings               []ExportWarning
	DocumentCount          int
	SkippedNonKdocCount    int

	assetDedup *NameDeduplicator
	warnIndex  map[ExportWarningCode]int
}

// NewExportBundle initializes an empty ExportBundle.
func NewExportBundle(spaceID, spaceName, projectName, rootNodeID, locale string, mode ContentMode) *ExportBundle {
	return &ExportBundle{
		SpaceID:        spaceID,
		SpaceName:      spaceName,
		ProjectName:    projectName,
		RootNodeID:     rootNodeID,
		Locale:         locale,
		ContentMode:    mode,
		Documents:      make(map[string]*ExportNode),
		Assets:         make(map[string]*ExportAsset),
		Drawings:       make(map[string]*ExportDrawing),
		MermaidRenders: make(map[string]*MermaidRender),
		assetDedup:     NewNameDeduplicator(),
		warnIndex:      make(map[ExportWarningCode]int),
	}
}

// AddWarning appends a structured warning while deduplicating code + documentId.
// Empty documentID is allowed for package-wide warnings, though callers should
// pass the affected readable source documentId whenever known.
func (b *ExportBundle) AddWarning(code ExportWarningCode, message, documentID string) {
	if b == nil {
		return
	}
	if b.warnIndex == nil {
		b.warnIndex = make(map[ExportWarningCode]int)
	}
	if idx, exists := b.warnIndex[code]; exists {
		if documentID != "" {
			w := &b.Warnings[idx]
			for _, existing := range w.DocumentIDs {
				if existing == documentID {
					return
				}
			}
			w.DocumentIDs = append(w.DocumentIDs, documentID)
		}
		return
	}
	docIDs := []string{}
	if documentID != "" {
		docIDs = []string{documentID}
	}
	b.warnIndex[code] = len(b.Warnings)
	b.Warnings = append(b.Warnings, ExportWarning{
		Code:        code,
		Message:     message,
		DocumentIDs: docIDs,
	})
}

// WarningCodes returns the deduplicated, deterministically sorted list of
// ExportWarningCode values for HTTP X-DocFabric-Export-Warnings headers.
func (b *ExportBundle) WarningCodes() []ExportWarningCode {
	if b == nil || len(b.Warnings) == 0 {
		return []ExportWarningCode{}
	}
	seen := make(map[ExportWarningCode]bool, len(b.Warnings))
	codes := make([]ExportWarningCode, 0, len(b.Warnings))
	for _, w := range b.Warnings {
		if !seen[w.Code] {
			seen[w.Code] = true
			codes = append(codes, w.Code)
		}
	}
	sort.Slice(codes, func(i, j int) bool { return codes[i] < codes[j] })
	return codes
}

// BuildSingleDocumentBundle validates and resolves a single document into a
// one-document ExportBundle.
func BuildSingleDocumentBundle(ctx context.Context, doc *DocumentContent, resolver Resolver) (*ExportBundle, error) {
	if doc == nil || !hasExportableBody(doc.Body) {
		return nil, ErrEmptyScope
	}
	bundle := NewExportBundle("", "", "", "", doc.Locale, ContentModeLatestDraft)
	name, altered := SanitizeFilename(doc.Title, doc.Slug)
	if altered {
		bundle.AddWarning(
			ExportWarningFilenameNormalized,
			fmt.Sprintf("normalized export filename to %q", name),
			doc.DocumentID,
		)
	}
	node := &ExportNode{
		ID:             doc.DocumentID,
		Kind:           NodeKindDocument,
		Title:          doc.Title,
		Slug:           doc.Slug,
		DocumentID:     doc.DocumentID,
		Locale:         doc.Locale,
		Revision:       doc.Revision,
		SanitizedName:  name,
		DirPath:        "",
		IsContainerDoc: false,
		HeadingAnchors: make(map[string]string),
		LinkTargets:    make(map[string]LinkTarget),
	}
	bundle.Nodes = []*ExportNode{node}
	bundle.Documents[doc.DocumentID] = node
	bundle.OrderedDocs = []*ExportNode{node}
	bundle.DocumentCount = 1

	if err := resolveDocumentNode(ctx, bundle, node, doc.Body, resolver); err != nil {
		return nil, err
	}
	if len(node.ResolvedBlocks) == 0 {
		return nil, ErrEmptyScope
	}
	return bundle, nil
}

// SpaceBundleInput describes a whole-Space or subtree export request.
type SpaceBundleInput struct {
	SpaceID                string
	SpaceName              string
	SpaceCoverImageAssetID string
	ProjectName            string
	RootNodeID             string
	Locale                 string
	ContentMode            ContentMode
	Roots                  []*TreeNodeInput
}

// BuildSpaceBundle traverses the provided space tree, applies permission
// trimming (lifting readable descendants of unreadable parent documents, zero
// leak for unreadable nodes), filters by locale/approved mode, prunes empty
// folders, assigns deterministic deduplicated paths (including container-doc
// directories), and statically resolves all snippetRef/documentRef/assets/links.
func BuildSpaceBundle(ctx context.Context, in SpaceBundleInput, resolver Resolver) (*ExportBundle, error) {
	bundle := NewExportBundle(in.SpaceID, in.SpaceName, in.ProjectName, in.RootNodeID, in.Locale, in.ContentMode)
	bundle.SpaceCoverImageAssetID = strings.TrimSpace(in.SpaceCoverImageAssetID)

	type collectedItem struct {
		node     *ExportNode
		rawBody  map[string]any
		children []*collectedItem
	}

	var collectList func(inputs []*TreeNodeInput) []*collectedItem
	collectList = func(inputs []*TreeNodeInput) []*collectedItem {
		sorted := make([]*TreeNodeInput, len(inputs))
		copy(sorted, inputs)
		sort.SliceStable(sorted, func(i, j int) bool {
			if sorted[i].Position != sorted[j].Position {
				return sorted[i].Position < sorted[j].Position
			}
			return sorted[i].ID < sorted[j].ID
		})

		var out []*collectedItem
		for _, inp := range sorted {
			if inp == nil {
				continue
			}
			if inp.Kind == NodeKindFolder {
				childItems := collectList(inp.Children)
				// Empty folder pruning after permission + locale/revision filtering.
				if len(childItems) == 0 {
					continue
				}
				title := inp.Title
				if title == "" {
					title = inp.Slug
				}
				out = append(out, &collectedItem{
					node: &ExportNode{
						ID:    inp.ID,
						Kind:  NodeKindFolder,
						Title: title,
						Slug:  inp.Slug,
					},
					children: childItems,
				})
				continue
			}

			// Document node: check live readability FIRST (zero leak on unreadable).
			childItems := collectList(inp.Children)
			if !inp.Readable {
				// Unreadable parent documents never appear in warnings or counts,
				// while readable descendants lift to the nearest visible ancestor.
				out = append(out, childItems...)
				continue
			}

			docID := inp.DocumentID
			if docID == "" {
				docID = inp.ID
			}

			if inp.DocumentKind != "" && inp.DocumentKind != "kdoc" {
				bundle.SkippedNonKdocCount++
				bundle.AddWarning(
					ExportWarningNonKdocSkipped,
					fmt.Sprintf("skipped %s document (not supported for this export format)", inp.DocumentKind),
					docID,
				)
				out = append(out, childItems...)
				continue
			}

			skipReason := checkDocumentAvailability(inp, in.ContentMode)
			if skipReason != "" {
				switch skipReason {
				case ExportWarningMissingLocale:
					bundle.AddWarning(
						ExportWarningMissingLocale,
						fmt.Sprintf("skipped document missing locale %q", in.Locale),
						docID,
					)
				case ExportWarningNoApprovedRevision:
					bundle.AddWarning(
						ExportWarningNoApprovedRevision,
						fmt.Sprintf("skipped document without approved revision in locale %q", in.Locale),
						docID,
					)
				}
				// Readable descendants still surface when parent is skipped for missing locale/revision.
				out = append(out, childItems...)
				continue
			}

			title := inp.Content.Title
			if title == "" {
				title = inp.Title
			}
			slug := inp.Content.Slug
			if slug == "" {
				slug = inp.Slug
			}

			item := &collectedItem{
				node: &ExportNode{
					ID:             inp.ID,
					Kind:           NodeKindDocument,
					Title:          title,
					Slug:           slug,
					DocumentID:     docID,
					Locale:         inp.Content.Locale,
					Revision:       inp.Content.Revision,
					HeadingAnchors: make(map[string]string),
					LinkTargets:    make(map[string]LinkTarget),
				},
				rawBody:  inp.Content.Body,
				children: childItems,
			}
			out = append(out, item)
		}
		return out
	}

	collected := collectList(in.Roots)

	// Assign sanitized, deduplicated filenames and container-doc directories.
	var assignPaths func(items []*collectedItem, dirPath string) []*ExportNode
	assignPaths = func(items []*collectedItem, dirPath string) []*ExportNode {
		dedup := NewNameDeduplicator()
		var nodes []*ExportNode
		for _, item := range items {
			n := item.node
			fallback := n.Slug
			if fallback == "" {
				fallback = n.ID
			}
			sanitized, altered := SanitizeFilename(n.Title, fallback)
			uniqueName, deduped := dedup.Allocate(sanitized)
			if (altered || deduped) && n.Kind == NodeKindDocument {
				bundle.AddWarning(
					ExportWarningFilenameNormalized,
					fmt.Sprintf("normalized export filename to %q", uniqueName),
					n.DocumentID,
				)
			}
			n.SanitizedName = uniqueName
			n.DirPath = dirPath

			if n.Kind == NodeKindDocument {
				n.IsContainerDoc = len(item.children) > 0
				bundle.Documents[n.DocumentID] = n
				bundle.OrderedDocs = append(bundle.OrderedDocs, n)
				bundle.DocumentCount++
			}

			if len(item.children) > 0 {
				subDir := path.Join(dirPath, uniqueName)
				n.Children = assignPaths(item.children, subDir)
			}
			nodes = append(nodes, n)
		}
		return nodes
	}

	bundle.Nodes = assignPaths(collected, "")
	if bundle.DocumentCount == 0 {
		return nil, ErrEmptyScope
	}

	// Second pass: resolve all KDoc bodies now that bundle.Documents contains
	// the complete in-scope document index for documentLink resolution.
	rawBodies := make(map[string]map[string]any, bundle.DocumentCount)
	var collectBodies func(items []*collectedItem)
	collectBodies = func(items []*collectedItem) {
		for _, item := range items {
			if item.node.Kind == NodeKindDocument {
				rawBodies[item.node.DocumentID] = item.rawBody
			}
			collectBodies(item.children)
		}
	}
	collectBodies(collected)

	for _, docNode := range bundle.OrderedDocs {
		if err := resolveDocumentNode(ctx, bundle, docNode, rawBodies[docNode.DocumentID], resolver); err != nil {
			return nil, err
		}
	}

	return bundle, nil
}

func checkDocumentAvailability(inp *TreeNodeInput, mode ContentMode) ExportWarningCode {
	if !inp.HasLocale {
		return ExportWarningMissingLocale
	}
	if mode == ContentModeApproved && !inp.HasApprovedRevision {
		return ExportWarningNoApprovedRevision
	}
	if inp.Content == nil || !hasExportableBody(inp.Content.Body) {
		if mode == ContentModeApproved {
			return ExportWarningNoApprovedRevision
		}
		return ExportWarningMissingLocale
	}
	return ""
}

// HasExportableBody reports whether a KDoc body holds at least one block.
func HasExportableBody(body map[string]any) bool { return hasExportableBody(body) }

func hasExportableBody(body map[string]any) bool {
	if body == nil {
		return false
	}
	content, ok := body["content"].([]any)
	return ok && len(content) > 0
}
