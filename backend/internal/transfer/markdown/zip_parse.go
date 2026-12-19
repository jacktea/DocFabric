package markdown

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/oapi-codegen/nullable"
)

const (
	DefaultMaxZipCompressedBytes    int64 = 0        // 0 means unlimited unless explicitly capped
	DefaultMaxZipUncompressedBytes  int64 = 0        // 0 means unlimited unless explicitly capped
	DefaultMaxZipMarkdownEntryBytes int64 = 20 << 20 // 20 MiB per .md document entry
	DefaultMaxZipExpansionRatio     int   = 20       // 20:1
	DefaultMaxZipFiles              int   = 40000
	DefaultMaxZipDocuments          int   = 10000
	// zipBombRatioThreshold prevents false positives on tiny (<64KB) test archives
	// whose ZIP headers inflate small uncompressed strings slightly.
	zipBombRatioThreshold int64 = 64 * 1024
	zipImageSniffPrefix         = 64 << 10
)

var ErrInvalidZipArchive = errors.New("transfer/markdown: invalid or corrupt zip archive")

// ArchiveParseOptions configures ZIP safety limits and Space parent depth.
type ArchiveParseOptions struct {
	// MaxCompressedBytes caps compressed archive size when > 0; 0 means unlimited.
	MaxCompressedBytes int64
	// MaxUncompressedBytes caps total expanded archive size when > 0; 0 means unlimited.
	MaxUncompressedBytes int64
	// MaxMarkdownEntryBytes caps a single Markdown document entry; <= 0 defaults to 20 MiB.
	MaxMarkdownEntryBytes int64
	MaxExpansionRatio     int
	MaxFiles              int
	MaxDocuments          int
	MaxTreeDepth          int
	ParentDepth           int
	// SkipImageBytes validates and sniffs images without retaining their raw bytes
	// in memory; callers can later load individual images via ParsedArchive.ReadImageBytes.
	SkipImageBytes bool
}

func (o ArchiveParseOptions) withDefaults() ArchiveParseOptions {
	if o.MaxCompressedBytes < 0 {
		o.MaxCompressedBytes = DefaultMaxZipCompressedBytes
	}
	if o.MaxUncompressedBytes < 0 {
		o.MaxUncompressedBytes = DefaultMaxZipUncompressedBytes
	}
	if o.MaxMarkdownEntryBytes <= 0 {
		o.MaxMarkdownEntryBytes = DefaultMaxZipMarkdownEntryBytes
	}
	if o.MaxExpansionRatio <= 0 {
		o.MaxExpansionRatio = DefaultMaxZipExpansionRatio
	}
	if o.MaxFiles <= 0 {
		o.MaxFiles = DefaultMaxZipFiles
	}
	if o.MaxDocuments <= 0 {
		o.MaxDocuments = DefaultMaxZipDocuments
	}
	if o.MaxTreeDepth <= 0 {
		o.MaxTreeDepth = transfer.MaxSpaceTreeDepth
	}
	if o.ParentDepth < 0 {
		o.ParentDepth = 0
	}
	return o
}

// ParsedArchiveDocument represents one parsed Markdown document inside a ZIP.
type ParsedArchiveDocument struct {
	PlaceholderDocID string
	ParentDocID      string
	EntryPath        string
	NodePath         string
	Title            string
	Depth            int
	DirectoryFolded  bool
	Parsed           *ParsedDocument
}

// ParsedArchiveNode represents one node (folder or document) in the parsed tree.
type ParsedArchiveNode struct {
	Path             string
	Kind             coreapi.SpaceNodeKind
	Title            string
	Depth            int
	DirectoryFolded  bool
	EntryPath        string
	PlaceholderDocID string
	DocumentCount    int
	ByteSize         int
	Children         []*ParsedArchiveNode
}

// ParsedArchive holds the complete result of parsing a Markdown ZIP archive.
type ParsedArchive struct {
	State             coreapi.ImportArchiveState
	Tree              []*ParsedArchiveNode
	Documents         map[string]*ParsedArchiveDocument // PlaceholderDocID -> doc
	OrderedDocs       []*ParsedArchiveDocument
	DocumentCount     int
	FolderCount       int
	ImageCount        int
	Images            []coreapi.ImportImageRef
	ImageBytes        map[string][]byte // PlaceholderAssetId -> raw bytes (empty in SkipImageBytes mode)
	ImageEntryPaths   map[string]string // PlaceholderAssetId -> normalized archive entry path
	Drawings          []ImportedDrawing
	LinkStats         coreapi.ImportLinkStats
	Warnings          []coreapi.ImportWarning
	BlockingErrors    []coreapi.ImportBlockingError
	SourceSHA256      string
	ByteSize          int
	ByteSize64        int64
	zipFilesByPath    map[string]*zip.File
	maxExpansionRatio int
}

// ReadImageBytes lazily loads the raw bytes of one archive-local image entry
// without keeping all archive images resident in memory at once.
func (a *ParsedArchive) ReadImageBytes(placeholderAssetID string, maxBytes int64) ([]byte, error) {
	if a == nil {
		return nil, errors.New("transfer/markdown: nil parsed archive")
	}
	if raw := a.ImageBytes[placeholderAssetID]; len(raw) > 0 {
		if maxBytes > 0 && int64(len(raw)) > maxBytes {
			return nil, fmt.Errorf("%w: image %q", transfer.ErrZipEntryTooLarge, placeholderAssetID)
		}
		return raw, nil
	}
	entryPath := a.ImageEntryPaths[placeholderAssetID]
	if entryPath == "" {
		return nil, fmt.Errorf("transfer/markdown: archive entry path missing for image %q", placeholderAssetID)
	}
	f := a.zipFilesByPath[entryPath]
	if f == nil {
		return nil, fmt.Errorf("transfer/markdown: zip handle unavailable for image %q", entryPath)
	}
	ratio := a.maxExpansionRatio
	if ratio <= 0 {
		ratio = DefaultMaxZipExpansionRatio
	}
	return transfer.ReadZipEntryBounded(f, maxBytes, ratio, transfer.ZipBombRatioThreshold)
}

// ToArchiveImportPreview converts ParsedArchive into the frozen OpenAPI
// ArchiveImportPreview contract shape.
func (a *ParsedArchive) ToArchiveImportPreview(previewJobID *string, expiresAt *time.Time) coreapi.ArchiveImportPreview {
	outTree := make([]coreapi.ImportTreeNode, 0, len(a.Tree))
	for _, n := range a.Tree {
		outTree = append(outTree, toContractTreeNode(n))
	}
	warnings := a.Warnings
	if warnings == nil {
		warnings = []coreapi.ImportWarning{}
	}
	blocking := a.BlockingErrors
	if blocking == nil {
		blocking = []coreapi.ImportBlockingError{}
	}
	jobID := nullable.NewNullNullable[string]()
	exp := nullable.NewNullNullable[time.Time]()
	if a.State == coreapi.ImportArchiveStateReady && previewJobID != nil && *previewJobID != "" && expiresAt != nil {
		jobID = nullable.NewNullableWithValue(*previewJobID)
		exp = nullable.NewNullableWithValue(*expiresAt)
	}
	byteSize := a.ByteSize
	if byteSize == 0 && a.ByteSize64 > 0 {
		byteSize = clampInt64ToInt(a.ByteSize64)
	}
	return coreapi.ArchiveImportPreview{
		State:          a.State,
		Mode:           coreapi.ArchiveImportPreviewModeArchive,
		Format:         coreapi.ArchiveImportPreviewFormatArchiveMarkdown,
		Tree:           outTree,
		DocumentCount:  a.DocumentCount,
		FolderCount:    a.FolderCount,
		ImageCount:     a.ImageCount,
		LinkStats:      a.LinkStats,
		Warnings:       warnings,
		BlockingErrors: blocking,
		SourceSha256:   a.SourceSHA256,
		ByteSize:       byteSize,
		PreviewJobId:   jobID,
		ExpiresAt:      exp,
	}
}

func toContractTreeNode(n *ParsedArchiveNode) coreapi.ImportTreeNode {
	children := make([]coreapi.ImportTreeNode, 0, len(n.Children))
	for _, ch := range n.Children {
		children = append(children, toContractTreeNode(ch))
	}
	entry := nullable.NewNullNullable[string]()
	if n.EntryPath != "" {
		entry = nullable.NewNullableWithValue(n.EntryPath)
	}
	return coreapi.ImportTreeNode{
		Path:            n.Path,
		Kind:            n.Kind,
		Title:           n.Title,
		Depth:           n.Depth,
		DirectoryFolded: n.DirectoryFolded,
		EntryPath:       entry,
		DocumentCount:   n.DocumentCount,
		ByteSize:        n.ByteSize,
		Children:        children,
	}
}

// ParseArchive validates a Markdown ZIP archive against 5 security defenses,
// builds the symmetric folder/document tree (folding <name>/<name>.md,
// index.md, README.md), enforces the 10-level Space tree depth cap, and runs
// two-phase same-archive relative .md link resolution into KDoc documentLink.
func ParseArchive(zipBytes []byte, opts ArchiveParseOptions) (*ParsedArchive, error) {
	return ParseArchiveReader(bytes.NewReader(zipBytes), int64(len(zipBytes)), transfer.SHA256Hex(zipBytes), opts)
}

// ParseArchiveReader streams and validates a Markdown ZIP archive from an
// io.ReaderAt (such as an *os.File) without loading the archive or (when
// opts.SkipImageBytes is true) its image blobs into memory.
func ParseArchiveReader(r io.ReaderAt, size int64, sourceSHA256 string, opts ArchiveParseOptions) (*ParsedArchive, error) {
	if r == nil || size < 0 {
		return nil, fmt.Errorf("%w: unreadable archive stream", ErrInvalidZipArchive)
	}
	opts = opts.withDefaults()
	if sourceSHA256 == "" {
		h := sha256.New()
		if _, err := io.Copy(h, io.NewSectionReader(r, 0, size)); err != nil {
			return nil, fmt.Errorf("%w: hash archive: %v", ErrInvalidZipArchive, err)
		}
		sourceSHA256 = hex.EncodeToString(h.Sum(nil))
	}

	archive := &ParsedArchive{
		State:             coreapi.ImportArchiveStateReady,
		Documents:         make(map[string]*ParsedArchiveDocument),
		ImageBytes:        make(map[string][]byte),
		ImageEntryPaths:   make(map[string]string),
		SourceSHA256:      sourceSHA256,
		ByteSize:          clampInt64ToInt(size),
		ByteSize64:        size,
		zipFilesByPath:    make(map[string]*zip.File),
		maxExpansionRatio: opts.MaxExpansionRatio,
	}

	if opts.MaxCompressedBytes > 0 && size > opts.MaxCompressedBytes {
		archive.addBlocking(
			coreapi.ImportBlockingCodeImportPayloadTooLarge,
			fmt.Sprintf("compressed archive size %d exceeds limit %d bytes", size, opts.MaxCompressedBytes),
			"",
		)
		return archive, nil
	}

	zr, err := zip.NewReader(r, size)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidZipArchive, err)
	}

	type rawMDEntry struct {
		path string
		data []byte
	}
	type zipImageEntry struct {
		path      string
		mediaType string
		byteSize  int
		data      []byte
		file      *zip.File
	}

	mdEntries := make(map[string]rawMDEntry)
	mdOrder := make([]string, 0)
	imageEntries := make(map[string]zipImageEntry)
	imageLower := make(map[string]string)
	drawingSchemaEntries := make(map[string][]byte)
	drawingSchemaLower := make(map[string]string)
	drawingSvgCache := make(map[string][]byte)
	explicitDirs := make(map[string]bool)
	explicitDirOrder := make([]string, 0)

	var totalUncompressed int64
	nonSystemFiles := 0

	recordReadFailure := func(cleanPath string, readErr error, sizeMsg string) (abort bool) {
		switch {
		case errors.Is(readErr, transfer.ErrZipEntryTooLarge):
			archive.addBlocking(coreapi.ImportBlockingCodeImportPayloadTooLarge, sizeMsg, cleanPath)
			return true
		case errors.Is(readErr, transfer.ErrZipExpansionTooLarge):
			archive.addBlocking(
				coreapi.ImportBlockingCodeImportArchiveUnsafe,
				fmt.Sprintf("archive entry %q exceeds max expansion ratio %d:1", cleanPath, opts.MaxExpansionRatio),
				cleanPath,
			)
			return true
		default:
			archive.addBlocking(
				coreapi.ImportBlockingCodeImportArchiveUnsafe,
				fmt.Sprintf("failed to read archive entry %q: %v", cleanPath, readErr),
				cleanPath,
			)
			return false
		}
	}

	for _, f := range zr.File {
		rawName := f.Name
		if f.Mode()&os.ModeSymlink != 0 {
			archive.addBlocking(
				coreapi.ImportBlockingCodeImportArchiveUnsafe,
				fmt.Sprintf("symlink entry %q is not allowed in archive", rawName),
				rawName,
			)
			continue
		}

		cleanPath, isDir, ignored, unsafeReason := inspectZipEntryPath(rawName, f.FileInfo().IsDir())
		if unsafeReason != "" {
			archive.addBlocking(
				coreapi.ImportBlockingCodeImportArchiveUnsafe,
				unsafeReason,
				rawName,
			)
			continue
		}
		if ignored {
			archive.addWarning(
				coreapi.ImportWarningSystemFileIgnored,
				fmt.Sprintf("ignored system or hidden archive entry %q", rawName),
				cleanPath,
			)
			continue
		}
		if isDir {
			if cleanPath != "" && !explicitDirs[cleanPath] {
				explicitDirs[cleanPath] = true
				explicitDirOrder = append(explicitDirOrder, cleanPath)
			}
			continue
		}

		nonSystemFiles++
		if nonSystemFiles > opts.MaxFiles {
			archive.addBlocking(
				coreapi.ImportBlockingCodeImportArchiveUnsafe,
				fmt.Sprintf("archive file count exceeds limit %d", opts.MaxFiles),
				cleanPath,
			)
			return archive, nil
		}

		remaining := int64(-1)
		if opts.MaxUncompressedBytes > 0 {
			rem := opts.MaxUncompressedBytes - totalUncompressed
			if rem < 0 {
				rem = 0
			}
			remaining = rem
		}

		ext := strings.ToLower(path.Ext(cleanPath))
		switch ext {
		case ".md", ".markdown":
			_, exists := mdEntries[cleanPath]
			if !exists && len(mdEntries) >= opts.MaxDocuments {
				archive.addBlocking(
					coreapi.ImportBlockingCodeImportArchiveUnsafe,
					fmt.Sprintf("archive document count exceeds limit %d", opts.MaxDocuments),
					cleanPath,
				)
				return archive, nil
			}
			mdBudget := opts.MaxMarkdownEntryBytes
			sizeMsg := fmt.Sprintf("markdown entry %q exceeds limit %d bytes", cleanPath, mdBudget)
			if remaining >= 0 && remaining < mdBudget {
				mdBudget = remaining
				sizeMsg = fmt.Sprintf("uncompressed archive size exceeds limit %d bytes", opts.MaxUncompressedBytes)
			}
			data, readErr := transfer.ReadZipEntryBounded(f, mdBudget, opts.MaxExpansionRatio, transfer.ZipBombRatioThreshold)
			if readErr != nil {
				if recordReadFailure(cleanPath, readErr, sizeMsg) {
					return archive, nil
				}
				continue
			}
			totalUncompressed += int64(len(data))
			if !exists {
				mdOrder = append(mdOrder, cleanPath)
			}
			mdEntries[cleanPath] = rawMDEntry{path: cleanPath, data: data}

		default:
			if strings.HasSuffix(strings.ToLower(cleanPath), ".drawing.json") {
				capW := &prefixCaptureWriter{cap: transfer.MaxDrawingSchemaBytes + 1}
				sizeMsg := fmt.Sprintf("uncompressed archive size exceeds limit %d bytes", opts.MaxUncompressedBytes)
				entrySize, copyErr := transfer.CopyZipEntryBounded(capW, f, remaining, opts.MaxExpansionRatio, transfer.ZipBombRatioThreshold)
				if copyErr != nil {
					if recordReadFailure(cleanPath, copyErr, sizeMsg) {
						return archive, nil
					}
					continue
				}
				totalUncompressed += entrySize
				if entrySize > int64(transfer.MaxDrawingSchemaBytes) {
					archive.addWarning(
						coreapi.ImportWarningImageUnavailable,
						fmt.Sprintf("drawing schema %q exceeds 4 MiB limit and was ignored", cleanPath),
						cleanPath,
					)
				} else {
					drawingSchemaEntries[cleanPath] = capW.Bytes()
					drawingSchemaLower[strings.ToLower(cleanPath)] = cleanPath
				}
				continue
			}

			sizeMsg := fmt.Sprintf("uncompressed archive size exceeds limit %d bytes", opts.MaxUncompressedBytes)
			if opts.SkipImageBytes {
				capW := &prefixCaptureWriter{cap: zipImageSniffPrefix}
				entrySize, copyErr := transfer.CopyZipEntryBounded(capW, f, remaining, opts.MaxExpansionRatio, transfer.ZipBombRatioThreshold)
				if copyErr != nil {
					if recordReadFailure(cleanPath, copyErr, sizeMsg) {
						return archive, nil
					}
					continue
				}
				totalUncompressed += entrySize
				sample := capW.Bytes()
				if mt, ok := transfer.SniffImportImageMediaType(sample, cleanPath); ok {
					archive.zipFilesByPath[cleanPath] = f
					imageEntries[cleanPath] = zipImageEntry{
						path:      cleanPath,
						mediaType: mt,
						byteSize:  clampInt64ToInt(entrySize),
						file:      f,
					}
					imageLower[strings.ToLower(cleanPath)] = cleanPath
				}
				continue
			}

			var buf bytes.Buffer
			entrySize, copyErr := transfer.CopyZipEntryBounded(&buf, f, remaining, opts.MaxExpansionRatio, transfer.ZipBombRatioThreshold)
			if copyErr != nil {
				if recordReadFailure(cleanPath, copyErr, sizeMsg) {
					return archive, nil
				}
				continue
			}
			totalUncompressed += entrySize
			data := buf.Bytes()
			if mt, ok := transfer.SniffImportImageMediaType(data, cleanPath); ok {
				archive.zipFilesByPath[cleanPath] = f
				imageEntries[cleanPath] = zipImageEntry{
					path:      cleanPath,
					mediaType: mt,
					byteSize:  len(data),
					data:      data,
					file:      f,
				}
				imageLower[strings.ToLower(cleanPath)] = cleanPath
			}
		}
	}

	if totalUncompressed > zipBombRatioThreshold && size > 0 &&
		totalUncompressed > int64(opts.MaxExpansionRatio)*size {
		archive.addBlocking(
			coreapi.ImportBlockingCodeImportArchiveUnsafe,
			fmt.Sprintf("total archive expansion ratio exceeds limit %d:1", opts.MaxExpansionRatio),
			"",
		)
		return archive, nil
	}

	// If security errors already occurred, return blocked state immediately.
	if len(archive.BlockingErrors) > 0 {
		return archive, nil
	}

	if len(mdEntries) == 0 {
		archive.addBlocking(
			coreapi.ImportBlockingCodeImportUnsupportedFormat,
			"archive contains no Markdown (.md) documents",
			"",
		)
		return archive, nil
	}

	// Build directory hierarchy from Markdown entries (preserving ZIP order) and explicit directories.
	rootDir := &zipDirNode{
		name:      "",
		path:      "",
		subdirs:   make(map[string]*zipDirNode),
		childSeen: make(map[zipDirChild]bool),
	}
	ensureDir := func(dirPath string) *zipDirNode {
		if dirPath == "" || dirPath == "." {
			return rootDir
		}
		cur := rootDir
		for _, seg := range strings.Split(dirPath, "/") {
			if seg == "" {
				continue
			}
			next, ok := cur.subdirs[seg]
			if !ok {
				nextPath := seg
				if cur.path != "" {
					nextPath = cur.path + "/" + seg
				}
				next = &zipDirNode{
					name:      seg,
					path:      nextPath,
					subdirs:   make(map[string]*zipDirNode),
					childSeen: make(map[zipDirChild]bool),
				}
				cur.subdirs[seg] = next
				cur.addChild(zipDirChild{isDir: true, name: seg})
			}
			cur = next
		}
		return cur
	}

	for _, entryPath := range mdOrder {
		dir := path.Dir(entryPath)
		if dir == "." {
			dir = ""
		}
		d := ensureDir(dir)
		d.mdFiles = append(d.mdFiles, entryPath)
		d.addChild(zipDirChild{isDir: false, name: entryPath})
	}
	for _, dirPath := range explicitDirOrder {
		ensureDir(dirPath)
	}
	markAssetsAncestors := func(entryPath string) {
		dir := path.Dir(entryPath)
		for dir != "" && dir != "." {
			if d := findDir(rootDir, dir); d != nil {
				d.hasImages = true
			}
			next := path.Dir(dir)
			if next == dir {
				break
			}
			dir = next
		}
	}
	for imgPath := range imageEntries {
		markAssetsAncestors(imgPath)
	}
	for schemaPath := range drawingSchemaEntries {
		markAssetsAncestors(schemaPath)
	}

	// Phase 1: parse all Markdown documents so we have titles + heading anchors.
	parsedByEntry := make(map[string]*ParsedDocument, len(mdEntries))
	for _, entryPath := range mdOrder {
		entry := mdEntries[entryPath]
		entryDir := path.Dir(entryPath)
		if entryDir == "." {
			entryDir = ""
		}
		parseOpts := ParseOptions{
			FileName:   path.Base(entryPath),
			EntryPath:  entryPath,
			DeferLinks: true,
			ResolveLocalDrawing: func(rawDest string) (ResolvedLocalDrawing, bool) {
				targetPath, escapes := resolveRelativeZipPath(entryDir, rawDest)
				if escapes || targetPath == "" || !strings.HasSuffix(strings.ToLower(targetPath), ".svg") {
					return ResolvedLocalDrawing{}, false
				}
				schemaCandidate := targetPath[:len(targetPath)-4] + ".drawing.json"
				schemaPath := ""
				if _, ok := drawingSchemaEntries[schemaCandidate]; ok {
					schemaPath = schemaCandidate
				} else if canon, ok := drawingSchemaLower[strings.ToLower(schemaCandidate)]; ok {
					schemaPath = canon
				}
				if schemaPath == "" {
					return ResolvedLocalDrawing{}, false
				}
				svgEntry, hasSvg := imageEntries[targetPath]
				if !hasSvg {
					if canon, ok := imageLower[strings.ToLower(targetPath)]; ok {
						svgEntry, hasSvg = imageEntries[canon]
						targetPath = canon
					}
				}
				if !hasSvg || svgEntry.byteSize == 0 {
					return ResolvedLocalDrawing{Valid: false, Reason: fmt.Sprintf("paired drawing SVG %q is missing for schema %q", targetPath, schemaPath)}, true
				}
				svgData := svgEntry.data
				if len(svgData) == 0 && svgEntry.file != nil {
					if cached, ok := drawingSvgCache[targetPath]; ok {
						svgData = cached
					} else {
						loaded, loadErr := transfer.ReadZipEntryBounded(svgEntry.file, transfer.MaxDrawingSvgBytes, opts.MaxExpansionRatio, transfer.ZipBombRatioThreshold)
						if loadErr != nil {
							return ResolvedLocalDrawing{Valid: false, Reason: fmt.Sprintf("paired drawing SVG %q failed security validation", targetPath)}, true
						}
						svgData = loaded
						drawingSvgCache[targetPath] = loaded
					}
				}
				if len(svgData) == 0 {
					return ResolvedLocalDrawing{Valid: false, Reason: fmt.Sprintf("paired drawing SVG %q is missing for schema %q", targetPath, schemaPath)}, true
				}
				if err := transfer.ValidateDrawingSVG(svgData); err != nil {
					return ResolvedLocalDrawing{Valid: false, Reason: fmt.Sprintf("paired drawing SVG %q failed security validation", targetPath)}, true
				}
				schemaBytes := drawingSchemaEntries[schemaPath]
				if _, err := transfer.ValidateDrawingSchema(string(schemaBytes)); err != nil {
					return ResolvedLocalDrawing{Valid: false, Reason: fmt.Sprintf("paired drawing schema %q failed ViewSchema validation", schemaPath)}, true
				}
				w, h := transfer.ExtractSVGDimensions(svgData)
				return ResolvedLocalDrawing{
					Valid:            true,
					SourceSvgPath:    targetPath,
					SourceSchemaPath: schemaPath,
					SvgBytes:         svgData,
					SchemaBytes:      schemaBytes,
					WidthPx:          w,
					HeightPx:         h,
				}, true
			},
		}
		if opts.SkipImageBytes {
			parseOpts.ResolveLocalImageMeta = func(rawDest string) (string, int, string, bool) {
				targetPath, escapes := resolveRelativeZipPath(entryDir, rawDest)
				if escapes || targetPath == "" {
					return "", 0, "", false
				}
				if img, ok := imageEntries[targetPath]; ok {
					return img.path, img.byteSize, img.mediaType, true
				}
				if canonical, ok := imageLower[strings.ToLower(targetPath)]; ok {
					img := imageEntries[canonical]
					return img.path, img.byteSize, img.mediaType, true
				}
				return "", 0, "", false
			}
		} else {
			parseOpts.ResolveLocalImage = func(rawDest string) (string, []byte, string, bool) {
				targetPath, escapes := resolveRelativeZipPath(entryDir, rawDest)
				if escapes || targetPath == "" {
					return "", nil, "", false
				}
				if img, ok := imageEntries[targetPath]; ok {
					return img.path, img.data, img.mediaType, true
				}
				if canonical, ok := imageLower[strings.ToLower(targetPath)]; ok {
					img := imageEntries[canonical]
					return img.path, img.data, img.mediaType, true
				}
				return "", nil, "", false
			}
		}
		parsed, err := Parse(entry.data, parseOpts)
		if err != nil {
			return nil, fmt.Errorf("transfer/markdown: failed parsing %q: %w", entryPath, err)
		}
		parsedByEntry[entryPath] = parsed
	}

	// Build symmetric node tree & enforce max depth.
	docSeq := 0
	docByEntryPath := make(map[string]*ParsedArchiveDocument)
	docByLowerPath := make(map[string]*ParsedArchiveDocument)
	foldedDocByDir := make(map[string]*ParsedArchiveDocument)

	var buildChildren func(dir *zipDirNode, parentDepth int, parentDocID string) []*ParsedArchiveNode
	buildChildren = func(dir *zipDirNode, parentDepth int, parentDocID string) []*ParsedArchiveNode {
		var nodes []*ParsedArchiveNode

		for _, child := range dir.childrenOrder {
			if !child.isDir {
				mdPath := child.name
				if mdPath == dir.foldedEntryPath {
					continue
				}
				depth := parentDepth + 1
				nodePath := mdPath
				if !transfer.IsValidTreeNodePath(nodePath) {
					archive.addBlocking(coreapi.ImportBlockingCodeImportArchiveUnsafe, fmt.Sprintf("unsafe tree node path %q", nodePath), mdPath)
					continue
				}
				if depth > opts.MaxTreeDepth {
					archive.addBlocking(
						coreapi.ImportBlockingCodeImportTreeDepthExceeded,
						fmt.Sprintf("node %q reaches depth %d, exceeding Space max depth %d", nodePath, depth, opts.MaxTreeDepth),
						mdPath,
					)
					continue
				}
				docSeq++
				pdoc := parsedByEntry[mdPath]
				placeholderID := transfer.DeterministicDocPlaceholderID(mdPath, docSeq)
				archDoc := &ParsedArchiveDocument{
					PlaceholderDocID: placeholderID,
					ParentDocID:      parentDocID,
					EntryPath:        mdPath,
					NodePath:         nodePath,
					Title:            pdoc.SuggestedTitle,
					Depth:            depth,
					DirectoryFolded:  false,
					Parsed:           pdoc,
				}
				archive.Documents[placeholderID] = archDoc
				archive.OrderedDocs = append(archive.OrderedDocs, archDoc)
				archive.DocumentCount++
				docByEntryPath[mdPath] = archDoc
				docByLowerPath[strings.ToLower(mdPath)] = archDoc

				nodes = append(nodes, &ParsedArchiveNode{
					Path:             nodePath,
					Kind:             coreapi.SpaceNodeKindDocument,
					Title:            pdoc.SuggestedTitle,
					Depth:            depth,
					DirectoryFolded:  false,
					EntryPath:        mdPath,
					PlaceholderDocID: placeholderID,
					DocumentCount:    1,
					ByteSize:         pdoc.ByteSize,
				})
				continue
			}

			sub := dir.subdirs[child.name]
			if sub == nil {
				continue
			}
			if !hasAnyMarkdown(sub) {
				// Skip image-only asset directories quietly; emit empty_folder_skipped for empty dirs.
				if !(strings.EqualFold(sub.name, "assets") && sub.hasImages) {
					archive.addWarning(
						coreapi.ImportWarningEmptyFolderSkipped,
						fmt.Sprintf("skipped empty directory %q without Markdown documents", sub.path),
						sub.path,
					)
				}
				continue
			}

			depth := parentDepth + 1
			if depth > opts.MaxTreeDepth {
				archive.addBlocking(
					coreapi.ImportBlockingCodeImportTreeDepthExceeded,
					fmt.Sprintf("directory %q reaches depth %d, exceeding Space max depth %d", sub.path, depth, opts.MaxTreeDepth),
					sub.path,
				)
				continue
			}

			foldedEntry := selectFoldedEntry(sub)
			if foldedEntry != "" {
				sub.foldedEntryPath = foldedEntry
				docSeq++
				pdoc := parsedByEntry[foldedEntry]
				nodeTitle := pdoc.SuggestedTitle
				if pdoc.ExplicitTitle == "" && isGenericIndexFile(path.Base(foldedEntry)) {
					nodeTitle = transfer.ClampTitle(sub.name, pdoc.SuggestedTitle)
				}
				placeholderID := transfer.DeterministicDocPlaceholderID(foldedEntry, docSeq)
				archDoc := &ParsedArchiveDocument{
					PlaceholderDocID: placeholderID,
					ParentDocID:      parentDocID,
					EntryPath:        foldedEntry,
					NodePath:         sub.path,
					Title:            nodeTitle,
					Depth:            depth,
					DirectoryFolded:  true,
					Parsed:           pdoc,
				}
				archive.Documents[placeholderID] = archDoc
				archive.OrderedDocs = append(archive.OrderedDocs, archDoc)
				archive.DocumentCount++
				docByEntryPath[foldedEntry] = archDoc
				docByLowerPath[strings.ToLower(foldedEntry)] = archDoc
				foldedDocByDir[sub.path] = archDoc
				foldedDocByDir[strings.ToLower(sub.path)] = archDoc

				children := buildChildren(sub, depth, placeholderID)
				subtreeDocCount := 1
				subtreeBytes := pdoc.ByteSize
				for _, ch := range children {
					subtreeDocCount += ch.DocumentCount
					subtreeBytes += ch.ByteSize
				}
				nodes = append(nodes, &ParsedArchiveNode{
					Path:             sub.path,
					Kind:             coreapi.SpaceNodeKindDocument,
					Title:            nodeTitle,
					Depth:            depth,
					DirectoryFolded:  true,
					EntryPath:        foldedEntry,
					PlaceholderDocID: placeholderID,
					DocumentCount:    subtreeDocCount,
					ByteSize:         subtreeBytes,
					Children:         children,
				})
			} else {
				children := buildChildren(sub, depth, "")
				subtreeDocCount := 0
				subtreeBytes := 0
				for _, ch := range children {
					subtreeDocCount += ch.DocumentCount
					subtreeBytes += ch.ByteSize
				}
				if subtreeDocCount == 0 && len(children) == 0 {
					continue
				}
				archive.FolderCount++
				nodes = append(nodes, &ParsedArchiveNode{
					Path:          sub.path,
					Kind:          coreapi.SpaceNodeKindFolder,
					Title:         transfer.ClampTitle(sub.name, "Folder"),
					Depth:         depth,
					DocumentCount: subtreeDocCount,
					ByteSize:      subtreeBytes,
					Children:      children,
				})
			}
		}

		return nodes
	}

	archive.Tree = buildChildren(rootDir, opts.ParentDepth, "")

	// Aggregate images, paired drawings & Phase-1 warnings.
	seenImg := make(map[string]bool)
	seenDrawing := make(map[string]bool)
	for _, archDoc := range archive.OrderedDocs {
		pdoc := archDoc.Parsed
		archive.LinkStats.External += pdoc.LinkStats.External
		for _, w := range pdoc.Warnings {
			archive.appendWarning(w)
		}
		for _, img := range pdoc.Images {
			if seenImg[img.PlaceholderAssetId] {
				continue
			}
			if len(archive.Images) >= transfer.MaxImportImages {
				break
			}
			seenImg[img.PlaceholderAssetId] = true
			archive.Images = append(archive.Images, img)
			if img.Kind == coreapi.ImportImageKindLocal && img.SourceRef != "" {
				archive.ImageEntryPaths[string(img.PlaceholderAssetId)] = img.SourceRef
			}
			if raw, ok := pdoc.ImageBytes[img.PlaceholderAssetId]; ok {
				archive.ImageBytes[img.PlaceholderAssetId] = raw
			}
		}
		for _, drw := range pdoc.Drawings {
			if seenDrawing[drw.PlaceholderDrawingID] {
				continue
			}
			seenDrawing[drw.PlaceholderDrawingID] = true
			archive.Drawings = append(archive.Drawings, drw)
		}
	}
	archive.ImageCount = len(archive.Images)

	// Phase 2: resolve same-archive relative .md links into KDoc documentLink marks.
	for _, archDoc := range archive.OrderedDocs {
		entryDir := path.Dir(archDoc.EntryPath)
		if entryDir == "." {
			entryDir = ""
		}
		pdoc := archDoc.Parsed
		walkPendingLinks(pdoc.Body, func(rawHref, occID string) (map[string]any, bool) {
			if strings.HasPrefix(rawHref, "#") {
				frag := strings.TrimPrefix(rawHref, "#")
				if targetID, ok := resolveAnchorSlug(pdoc.HeadingSlugToBlock, frag); ok {
					return map[string]any{
						"type":  "link",
						"attrs": map[string]any{"href": "#" + targetID},
					}, true
				}
				if transfer.IsSafeKDocLinkHref(rawHref) {
					return map[string]any{
						"type":  "link",
						"attrs": map[string]any{"href": rawHref},
					}, true
				}
				archive.addWarning(coreapi.ImportWarningLinkTargetUnresolved, fmt.Sprintf("anchor %q unresolved in %q", rawHref, archDoc.EntryPath), archDoc.EntryPath)
				return nil, false
			}

			archive.LinkStats.RelativeTotal++
			relTarget, frag, _ := strings.Cut(rawHref, "#")
			resolvedPath, escapes := resolveRelativeZipPath(entryDir, relTarget)
			if escapes {
				archive.LinkStats.Unresolved++
				archive.addWarning(
					coreapi.ImportWarningLinkTargetOutsideArchive,
					fmt.Sprintf("relative link %q escapes archive root", rawHref),
					archDoc.EntryPath,
				)
				return nil, false
			}

			targetDoc := lookupArchiveTargetDoc(resolvedPath, docByEntryPath, docByLowerPath, foldedDocByDir)
			if targetDoc == nil {
				archive.LinkStats.Unresolved++
				archive.addWarning(
					coreapi.ImportWarningLinkTargetUnresolved,
					fmt.Sprintf("relative link target %q not found in archive", rawHref),
					archDoc.EntryPath,
				)
				return nil, false
			}

			attrs := map[string]any{
				"occurrenceId": occID,
				"documentId":   targetDoc.PlaceholderDocID,
			}
			if frag != "" {
				if blkID, ok := resolveAnchorSlug(targetDoc.Parsed.HeadingSlugToBlock, frag); ok {
					attrs["blockId"] = blkID
				}
			}
			archive.LinkStats.Resolved++
			return map[string]any{
				"type":  "documentLink",
				"attrs": attrs,
			}, true
		})

		if err := transfer.ValidateKDocBody(pdoc.Body); err != nil {
			return nil, fmt.Errorf("transfer/markdown: post-link validation failed for %q: %w", archDoc.EntryPath, err)
		}
	}

	return archive, nil
}

func (a *ParsedArchive) addWarning(code coreapi.ImportWarningCode, message, entryPath string) {
	a.appendWarning(transfer.NewImportWarning(code, message, entryPath))
}

func (a *ParsedArchive) appendWarning(w coreapi.ImportWarning) {
	if len(a.Warnings) >= transfer.MaxImportWarnings {
		return
	}
	a.Warnings = append(a.Warnings, w)
}

func (a *ParsedArchive) addBlocking(code coreapi.ImportBlockingCode, message, entryPath string) {
	a.State = coreapi.ImportArchiveStateBlocked
	if len(a.BlockingErrors) >= transfer.MaxImportWarnings {
		return
	}
	a.BlockingErrors = append(a.BlockingErrors, transfer.NewImportBlockingError(code, message, entryPath))
}

type zipDirChild struct {
	isDir bool
	name  string // subdirectory segment name when isDir, full entry path when !isDir
}

type zipDirNode struct {
	name            string
	path            string
	mdFiles         []string
	subdirs         map[string]*zipDirNode
	childrenOrder   []zipDirChild
	childSeen       map[zipDirChild]bool
	foldedEntryPath string
	hasImages       bool
}

func (d *zipDirNode) addChild(child zipDirChild) {
	if d.childSeen == nil {
		d.childSeen = make(map[zipDirChild]bool)
	}
	if d.childSeen[child] {
		return
	}
	d.childSeen[child] = true
	d.childrenOrder = append(d.childrenOrder, child)
}

func findDir(root *zipDirNode, dirPath string) *zipDirNode {
	if dirPath == "" || dirPath == "." {
		return root
	}
	cur := root
	for _, seg := range strings.Split(dirPath, "/") {
		if seg == "" {
			continue
		}
		cur = cur.subdirs[seg]
		if cur == nil {
			return nil
		}
	}
	return cur
}

func hasAnyMarkdown(d *zipDirNode) bool {
	if len(d.mdFiles) > 0 {
		return true
	}
	for _, sub := range d.subdirs {
		if hasAnyMarkdown(sub) {
			return true
		}
	}
	return false
}

func isGenericIndexFile(base string) bool {
	return strings.EqualFold(base, "index.md") ||
		strings.EqualFold(base, "index.markdown") ||
		strings.EqualFold(base, "readme.md") ||
		strings.EqualFold(base, "readme.markdown")
}

func selectFoldedEntry(d *zipDirNode) string {
	if len(d.mdFiles) == 0 {
		return ""
	}
	sorted := make([]string, len(d.mdFiles))
	copy(sorted, d.mdFiles)
	sort.Strings(sorted)

	sanitizedDir, _ := transfer.SanitizeFilename(d.name, "")
	for _, p := range sorted {
		base := path.Base(p)
		stem := strings.TrimSuffix(base, path.Ext(base))
		if strings.EqualFold(stem, d.name) || (sanitizedDir != "" && strings.EqualFold(stem, sanitizedDir)) {
			return p
		}
	}
	for _, p := range sorted {
		base := path.Base(p)
		if strings.EqualFold(base, "index.md") || strings.EqualFold(base, "index.markdown") {
			return p
		}
	}
	for _, p := range sorted {
		base := path.Base(p)
		if strings.EqualFold(base, "readme.md") || strings.EqualFold(base, "readme.markdown") {
			return p
		}
	}
	return ""
}

func inspectZipEntryPath(raw string, isDir bool) (cleanPath string, outIsDir bool, ignored bool, unsafeReason string) {
	if raw == "" {
		return "", false, false, "empty archive entry path"
	}
	if strings.ContainsRune(raw, '\x00') {
		return "", false, false, "archive entry path contains NUL byte"
	}
	if strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "\\") {
		return "", false, false, fmt.Sprintf("absolute archive entry path %q is forbidden", raw)
	}
	if len(raw) >= 2 && raw[1] == ':' && ((raw[0] >= 'a' && raw[0] <= 'z') || (raw[0] >= 'A' && raw[0] <= 'Z')) {
		return "", false, false, fmt.Sprintf("drive-prefixed archive entry path %q is forbidden", raw)
	}

	norm := strings.ReplaceAll(raw, "\\", "/")
	outIsDir = isDir || strings.HasSuffix(norm, "/")
	trimmed := strings.TrimSuffix(norm, "/")
	if trimmed == "" {
		return "", true, true, ""
	}

	segs := strings.Split(trimmed, "/")
	for _, seg := range segs {
		if seg == "" || seg == "." || seg == ".." {
			return "", false, false, fmt.Sprintf("unsafe path segment %q in %q", seg, raw)
		}
		if strings.EqualFold(seg, "__MACOSX") ||
			strings.EqualFold(seg, ".DS_Store") ||
			strings.EqualFold(seg, "Thumbs.db") ||
			strings.EqualFold(seg, "desktop.ini") ||
			strings.HasPrefix(seg, ".") {
			return trimmed, outIsDir, true, ""
		}
	}

	return trimmed, outIsDir, false, ""
}

func resolveRelativeZipPath(fromDir, rawTarget string) (resolved string, escapes bool) {
	target := strings.TrimSpace(rawTarget)
	if target == "" {
		return "", false
	}
	if unescaped, err := url.PathUnescape(target); err == nil {
		target = unescaped
	}
	target = strings.ReplaceAll(target, "\\", "/")
	if strings.HasPrefix(target, "/") {
		return "", true
	}
	joined := target
	if fromDir != "" && fromDir != "." {
		joined = fromDir + "/" + target
	}
	cleaned := path.Clean(joined)
	if cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return "", true
	}
	if cleaned == "." {
		return "", false
	}
	return cleaned, false
}

func lookupArchiveTargetDoc(
	resolvedPath string,
	byExact map[string]*ParsedArchiveDocument,
	byLower map[string]*ParsedArchiveDocument,
	byDir map[string]*ParsedArchiveDocument,
) *ParsedArchiveDocument {
	if resolvedPath == "" {
		return nil
	}
	if d, ok := byExact[resolvedPath]; ok {
		return d
	}
	if d, ok := byLower[strings.ToLower(resolvedPath)]; ok {
		return d
	}
	trimmedDir := strings.TrimSuffix(resolvedPath, "/")
	if d, ok := byDir[trimmedDir]; ok {
		return d
	}
	if d, ok := byDir[strings.ToLower(trimmedDir)]; ok {
		return d
	}
	return nil
}

type prefixCaptureWriter struct {
	buf []byte
	cap int
}

func (w *prefixCaptureWriter) Write(p []byte) (int, error) {
	if remain := w.cap - len(w.buf); remain > 0 {
		take := p
		if len(take) > remain {
			take = take[:remain]
		}
		w.buf = append(w.buf, take...)
	}
	return len(p), nil
}

func (w *prefixCaptureWriter) Bytes() []byte {
	return w.buf
}

func clampInt64ToInt(v int64) int {
	if v > int64(math.MaxInt) {
		return math.MaxInt
	}
	if v < 0 {
		return 0
	}
	return int(v)
}
