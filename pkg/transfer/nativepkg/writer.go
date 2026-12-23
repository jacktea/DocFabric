package nativepkg

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"time"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/pkgschema"
)

// WriterConfig configures a streaming .dfpkg writer.
type WriterConfig struct {
	Kind                   PackageKind
	Scope                  PackageScope
	ContentMode            ContentMode
	ExportedAt             time.Time
	Locales                []string
	Source                 ManifestSource
	SkippedUnapprovedCount int
	// TemplateMeta optionally records template metadata in manifest.json
	// without changing formatVersion (ADR-078 D8 / ADR-079 D1).
	TemplateMeta *TemplateMeta

	// Optional safety limits (zero defaults to spec values).
	MaxFiles              int
	MaxDocuments          int
	MaxTreeDepth          int
	MaxAssetBytes         int64
	MaxFileBytes          int64
	MaxKDocJSONBytes      int64
	MaxDrawingSchemaBytes int64
	MaxDrawingSVGBytes    int64
	MaxDrawingPNGBytes    int64
}

func (c *WriterConfig) normalize() {
	if c.MaxFiles <= 0 {
		c.MaxFiles = DefaultMaxFiles
	}
	if c.MaxDocuments <= 0 {
		c.MaxDocuments = DefaultMaxDocuments
	}
	if c.MaxTreeDepth <= 0 {
		c.MaxTreeDepth = DefaultMaxTreeDepth
	}
	if c.MaxAssetBytes <= 0 {
		c.MaxAssetBytes = DefaultMaxAssetBytes
	}
	if c.MaxFileBytes <= 0 {
		c.MaxFileBytes = DefaultMaxFileBytes
	}
	if c.MaxKDocJSONBytes <= 0 {
		c.MaxKDocJSONBytes = DefaultMaxKDocJSONBytes
	}
	if c.MaxDrawingSchemaBytes <= 0 {
		c.MaxDrawingSchemaBytes = DefaultMaxDrawingSchemaBytes
	}
	if c.MaxDrawingSVGBytes <= 0 {
		c.MaxDrawingSVGBytes = DefaultMaxDrawingSVGBytes
	}
	if c.MaxDrawingPNGBytes <= 0 {
		c.MaxDrawingPNGBytes = DefaultMaxDrawingPNGBytes
	}
	if c.ExportedAt.IsZero() {
		c.ExportedAt = time.Now().UTC()
	}
}

// PackageInput is an ergonomic batch input accepted by WritePackage.
type PackageInput struct {
	Config      WriterConfig
	Space       *SpaceSnapshot
	Documents   []DocumentBundle
	Assets      []AssetEntry
	Drawings    []DrawingEntry
	Snippets    []SnippetEntry
	Files       []FileDocumentEntry
	Boards      []BoardDocumentEntry
	Blobs       map[string][]byte
	BlobStreams map[string]func() (io.ReadCloser, error)
}

// StreamWriter streams a .dfpkg archive directly to an io.Writer in a single
// pass while deduplicating blobs by SHA-256 and validating all JSON payloads
// against pkgschema and kdoc contracts.
type StreamWriter struct {
	zw  *zip.Writer
	cfg WriterConfig

	writtenBlobs    map[string]int64
	referencedBlobs map[string]bool
	files           map[string]FileEntry

	spaceWritten   bool
	folderCount    int
	spaceDocIDs    map[string]bool
	spaceDocKinds  map[string]DocumentKind
	writtenDocs    map[string]bool
	docKinds       map[string]DocumentKind
	docVariants    map[string]map[string]bool
	variantLocales map[string]bool
	variantCount   int

	assetsWritten   bool
	assetCount      int
	assetIDs        map[string]bool
	coverAssetID    *string
	drawingsWritten bool
	drawingCount    int
	snippetsWritten bool
	snippetCount    int
	filesWritten    bool
	fileCount       int
	fileDocIDs      map[string]bool
	boardsWritten   bool
	boardCount      int
	boardDocIDs     map[string]bool

	closed bool
}

// NewStreamWriter initializes a single-pass streaming .dfpkg writer.
func NewStreamWriter(dst io.Writer, cfg WriterConfig) (*StreamWriter, error) {
	if dst == nil {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "nil destination writer", nil)
	}
	cfg.normalize()
	if cfg.Kind != KindSpace && cfg.Kind != KindDocument {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/kind", fmt.Sprintf("unsupported package kind %q", cfg.Kind), nil)
	}
	if cfg.Kind == KindDocument && cfg.Scope != ScopeDocument {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/scope", "document package must declare scope 'document'", nil)
	}
	if cfg.Kind == KindSpace && cfg.Scope != ScopeFull && cfg.Scope != ScopeSubtree {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/scope", "space package must declare scope 'full' or 'subtree'", nil)
	}
	if cfg.ContentMode != ContentModeWorkingCopy && cfg.ContentMode != ContentModeApproved {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/contentMode", fmt.Sprintf("unsupported contentMode %q", cfg.ContentMode), nil)
	}
	if cfg.SkippedUnapprovedCount < 0 {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/stats/skippedUnapprovedCount", "skippedUnapprovedCount cannot be negative", nil)
	}

	return &StreamWriter{
		zw:              zip.NewWriter(dst),
		cfg:             cfg,
		writtenBlobs:    make(map[string]int64),
		referencedBlobs: make(map[string]bool),
		files:           make(map[string]FileEntry),
		spaceDocIDs:     make(map[string]bool),
		spaceDocKinds:   make(map[string]DocumentKind),
		writtenDocs:     make(map[string]bool),
		docKinds:        make(map[string]DocumentKind),
		docVariants:     make(map[string]map[string]bool),
		variantLocales:  make(map[string]bool),
		assetIDs:        make(map[string]bool),
		fileDocIDs:      make(map[string]bool),
		boardDocIDs:     make(map[string]bool),
	}, nil
}

// HasBlob reports whether a blob with the given SHA-256 hex has already been written.
func (w *StreamWriter) HasBlob(sha256Hex string) bool {
	_, ok := w.writtenBlobs[sha256Hex]
	return ok
}

// WriteBlob streams a blob with known SHA-256 into blobs/<sha256>, deduplicating
// repeated writes and enforcing maxBytes and SHA-256 integrity.
func (w *StreamWriter) WriteBlob(expectedSHA256 string, r io.Reader, maxBytes int64) (BlobRef, error) {
	return w.writeBlobWithMethod(expectedSHA256, r, maxBytes, zip.Deflate)
}

// WriteStoredBlob streams a blob using zip.Store (1:1 expansion ratio, zero
// double-compression CPU overhead), ideal for file documents up to 100 MiB.
func (w *StreamWriter) WriteStoredBlob(expectedSHA256 string, r io.Reader, maxBytes int64) (BlobRef, error) {
	if maxBytes <= 0 {
		maxBytes = w.cfg.MaxFileBytes
	}
	return w.writeBlobWithMethod(expectedSHA256, r, maxBytes, zip.Store)
}

func (w *StreamWriter) writeBlobWithMethod(expectedSHA256 string, r io.Reader, maxBytes int64, method uint16) (BlobRef, error) {
	if w.closed {
		return BlobRef{}, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "writer already closed", nil)
	}
	if !sha256HexPattern.MatchString(expectedSHA256) {
		return BlobRef{}, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "", fmt.Sprintf("invalid blob sha256 %q", expectedSHA256), nil)
	}
	if maxBytes <= 0 {
		maxBytes = w.cfg.MaxAssetBytes
	}
	blobPath := "blobs/" + expectedSHA256
	if size, exists := w.writtenBlobs[expectedSHA256]; exists {
		if size > maxBytes {
			return BlobRef{}, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, blobPath, fmt.Sprintf("blob size %d exceeds limit %d", size, maxBytes), nil)
		}
		return BlobRef{SHA256: expectedSHA256, Bytes: size, Path: blobPath}, nil
	}
	if r == nil {
		return BlobRef{}, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, blobPath, "nil blob reader", nil)
	}
	if err := w.reserveEntrySlot(blobPath); err != nil {
		return BlobRef{}, err
	}

	var (
		entryWriter io.Writer
		err         error
	)
	if method == zip.Store {
		entryWriter, err = w.zw.CreateHeader(&zip.FileHeader{
			Name:   blobPath,
			Method: zip.Store,
		})
	} else {
		entryWriter, err = w.zw.Create(blobPath)
	}
	if err != nil {
		return BlobRef{}, fmt.Errorf("nativepkg: create zip entry %s: %w", blobPath, err)
	}
	hasher := sha256.New()
	limited := io.LimitReader(r, maxBytes+1)
	buf := make([]byte, 32<<10)
	written, copyErr := io.CopyBuffer(io.MultiWriter(entryWriter, hasher), limited, buf)
	if copyErr != nil {
		return BlobRef{}, fmt.Errorf("nativepkg: write blob %s: %w", blobPath, copyErr)
	}
	if written > maxBytes {
		return BlobRef{}, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, blobPath, fmt.Sprintf("blob exceeds max size %d bytes", maxBytes), nil)
	}
	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if actualSHA != expectedSHA256 {
		return BlobRef{}, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, fmt.Sprintf("blob sha256 mismatch: expected %s, got %s", expectedSHA256, actualSHA), nil)
	}

	w.writtenBlobs[expectedSHA256] = written
	w.files[blobPath] = FileEntry{
		Path:   blobPath,
		SHA256: actualSHA,
		Bytes:  written,
	}
	return BlobRef{SHA256: actualSHA, Bytes: written, Path: blobPath}, nil
}

// WriteBlobBytes hashes data, deduplicates by SHA-256, and writes blobs/<sha256>.
func (w *StreamWriter) WriteBlobBytes(data []byte, maxBytes int64) (BlobRef, error) {
	if maxBytes <= 0 {
		maxBytes = w.cfg.MaxAssetBytes
	}
	if int64(len(data)) > maxBytes {
		return BlobRef{}, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, "", fmt.Sprintf("blob size %d exceeds limit %d", len(data), maxBytes), nil)
	}
	sum := sha256.Sum256(data)
	hexSum := hex.EncodeToString(sum[:])
	return w.WriteBlob(hexSum, bytes.NewReader(data), maxBytes)
}

// WriteBlobFromReader buffers up to maxBytes to compute SHA-256 and writes blobs/<sha256>.
func (w *StreamWriter) WriteBlobFromReader(r io.Reader, maxBytes int64) (BlobRef, error) {
	if maxBytes <= 0 {
		maxBytes = w.cfg.MaxAssetBytes
	}
	if r == nil {
		return BlobRef{}, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "nil blob reader", nil)
	}
	limited := io.LimitReader(r, maxBytes+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		return BlobRef{}, fmt.Errorf("nativepkg: read blob stream: %w", err)
	}
	if int64(len(data)) > maxBytes {
		return BlobRef{}, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, "", fmt.Sprintf("blob exceeds max size %d bytes", maxBytes), nil)
	}
	return w.WriteBlobBytes(data, maxBytes)
}

// WriteSpace validates and writes space.json for kind="space" packages.
func (w *StreamWriter) WriteSpace(space SpaceSnapshot) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", "writer already closed", nil)
	}
	if w.cfg.Kind != KindSpace {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", "space.json is only allowed in kind=space packages", nil)
	}
	if w.spaceWritten {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", "space.json already written", nil)
	}
	if space.Nodes == nil {
		space.Nodes = []SpaceNode{}
	}

	rawBytes, err := w.validateAndMarshal("space", "space.json", space)
	if err != nil {
		return err
	}

	depths, folderCount, docIDs, err := validateSpaceTree(space.Nodes, w.cfg.MaxTreeDepth)
	if err != nil {
		return err
	}
	_ = depths

	if err := w.writeEntryBytes("space.json", rawBytes); err != nil {
		return err
	}
	w.spaceWritten = true
	w.folderCount = folderCount
	w.spaceDocIDs = docIDs
	w.spaceDocKinds = make(map[string]DocumentKind, len(space.Nodes))
	for _, n := range space.Nodes {
		if n.Kind == NodeKindDocument && n.DocumentID != nil {
			dk := n.DocumentKind
			if dk == "" {
				dk = DocumentKindKDoc
			}
			w.spaceDocKinds[*n.DocumentID] = dk
		}
	}
	w.coverAssetID = space.Space.CoverImageAssetID
	return nil
}

// WriteDocument validates and writes documents/<docId>/document.json.
func (w *StreamWriter) WriteDocument(doc DocumentMetadata) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "writer already closed", nil)
	}
	if !idPattern.MatchString(doc.OriginalID) {
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/originalId", fmt.Sprintf("invalid document id %q", doc.OriginalID), nil)
	}
	kind := doc.EffectiveKind()
	if kind != DocumentKindKDoc && kind != DocumentKindFile && kind != DocumentKindBoard {
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/documentKind", fmt.Sprintf("invalid documentKind %q", doc.DocumentKind), nil)
	}
	if w.writtenDocs[doc.OriginalID] {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "documents/"+doc.OriginalID+"/document.json", "duplicate document entry", nil)
	}
	if len(w.writtenDocs)+1 > w.cfg.MaxDocuments {
		return newPackageError(ErrCodeTransferLimit, ErrLimitExceeded, "", fmt.Sprintf("document count exceeds max %d", w.cfg.MaxDocuments), nil)
	}
	if w.cfg.Kind == KindDocument && len(w.writtenDocs) >= 1 {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "kind=document package can contain only one document", nil)
	}

	entryPath := "documents/" + doc.OriginalID + "/document.json"
	rawBytes, err := w.validateAndMarshal("document", entryPath, doc)
	if err != nil {
		return err
	}
	if err := w.writeEntryBytes(entryPath, rawBytes); err != nil {
		return err
	}
	w.writtenDocs[doc.OriginalID] = true
	w.docKinds[doc.OriginalID] = kind
	w.docVariants[doc.OriginalID] = make(map[string]bool)
	return nil
}

// WriteVariant validates and writes documents/<docId>/variants/<locale>.json.
func (w *StreamWriter) WriteVariant(docID string, variant Variant) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "writer already closed", nil)
	}
	if !w.writtenDocs[docID] {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", fmt.Sprintf("must call WriteDocument(%q) before WriteVariant", docID), nil)
	}
	if w.docKinds[docID] != DocumentKindKDoc {
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "documents/"+docID, fmt.Sprintf("%s document cannot have locale variants", w.docKinds[docID]), nil)
	}
	if !localePattern.MatchString(variant.Locale) {
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/locale", fmt.Sprintf("invalid locale %q", variant.Locale), nil)
	}
	if w.docVariants[docID][variant.Locale] {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "documents/"+docID+"/variants/"+variant.Locale+".json", "duplicate variant locale", nil)
	}
	if variant.Body != nil {
		transfer.NormalizeKDocArrays(variant.Body)
	}

	entryPath := "documents/" + docID + "/variants/" + variant.Locale + ".json"
	rawBytes, err := w.validateAndMarshal("variant", entryPath, variant)
	if err != nil {
		return err
	}
	if int64(len(rawBytes)) > w.cfg.MaxKDocJSONBytes {
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, fmt.Sprintf("variant JSON size %d exceeds limit %d", len(rawBytes), w.cfg.MaxKDocJSONBytes), nil)
	}
	if err := w.writeEntryBytes(entryPath, rawBytes); err != nil {
		return err
	}
	w.docVariants[docID][variant.Locale] = true
	w.variantLocales[variant.Locale] = true
	w.variantCount++
	return nil
}

// WriteAssets validates and writes resources/assets.json.
func (w *StreamWriter) WriteAssets(assets []AssetEntry) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/assets.json", "writer already closed", nil)
	}
	if w.assetsWritten {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/assets.json", "resources/assets.json already written", nil)
	}
	if assets == nil {
		assets = []AssetEntry{}
	}
	for idx, a := range assets {
		if a.ByteSize > w.cfg.MaxAssetBytes {
			return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/byteSize", idx), fmt.Sprintf("asset %q size %d exceeds limit %d", a.OriginalID, a.ByteSize, w.cfg.MaxAssetBytes), nil)
		}
		writtenSize, ok := w.writtenBlobs[a.SHA256]
		if !ok {
			return newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, a.BlobPath, fmt.Sprintf("asset %q references unwritten blob %s", a.OriginalID, a.SHA256), nil)
		}
		if writtenSize != a.ByteSize {
			return newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, a.BlobPath, fmt.Sprintf("asset %q byteSize %d does not match blob bytes %d", a.OriginalID, a.ByteSize, writtenSize), nil)
		}
	}

	rawBytes, err := w.validateAndMarshal("assets", "resources/assets.json", assets)
	if err != nil {
		return err
	}
	if err := w.writeEntryBytes("resources/assets.json", rawBytes); err != nil {
		return err
	}
	for _, a := range assets {
		w.referencedBlobs[a.SHA256] = true
		w.assetIDs[a.OriginalID] = true
	}
	w.assetsWritten = true
	w.assetCount = len(assets)
	return nil
}

// WriteDrawings validates and writes resources/drawings.json.
func (w *StreamWriter) WriteDrawings(drawings []DrawingEntry) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/drawings.json", "writer already closed", nil)
	}
	if w.drawingsWritten {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/drawings.json", "resources/drawings.json already written", nil)
	}
	if drawings == nil {
		drawings = []DrawingEntry{}
	}
	for idx, d := range drawings {
		if d.SchemaBytes > w.cfg.MaxDrawingSchemaBytes {
			return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/schemaBytes", idx), fmt.Sprintf("drawing %q schema exceeds limit %d", d.OriginalID, w.cfg.MaxDrawingSchemaBytes), nil)
		}
		if d.SVGBytes > w.cfg.MaxDrawingSVGBytes {
			return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/svgBytes", idx), fmt.Sprintf("drawing %q svg exceeds limit %d", d.OriginalID, w.cfg.MaxDrawingSVGBytes), nil)
		}
		if err := w.verifyBlobWritten(d.SchemaSHA256, d.SchemaBytes, d.SchemaBlobPath); err != nil {
			return err
		}
		if err := w.verifyBlobWritten(d.SVGSHA256, d.SVGBytes, d.SVGBlobPath); err != nil {
			return err
		}
		if d.PNGSHA256 != nil || d.PNGBytes != nil || d.PNGBlobPath != nil {
			if d.PNGSHA256 == nil || d.PNGBytes == nil || d.PNGBlobPath == nil {
				return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, fmt.Sprintf("/%d", idx), "incomplete png triple in drawing", nil)
			}
			if *d.PNGBytes > w.cfg.MaxDrawingPNGBytes {
				return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/pngBytes", idx), fmt.Sprintf("drawing %q png exceeds limit %d", d.OriginalID, w.cfg.MaxDrawingPNGBytes), nil)
			}
			if err := w.verifyBlobWritten(*d.PNGSHA256, *d.PNGBytes, *d.PNGBlobPath); err != nil {
				return err
			}
		}
	}

	rawBytes, err := w.validateAndMarshal("drawings", "resources/drawings.json", drawings)
	if err != nil {
		return err
	}
	if err := w.writeEntryBytes("resources/drawings.json", rawBytes); err != nil {
		return err
	}
	for _, d := range drawings {
		w.referencedBlobs[d.SchemaSHA256] = true
		w.referencedBlobs[d.SVGSHA256] = true
		if d.PNGSHA256 != nil {
			w.referencedBlobs[*d.PNGSHA256] = true
		}
	}
	w.drawingsWritten = true
	w.drawingCount = len(drawings)
	return nil
}

// WriteSnippets validates and writes resources/snippets.json, automatically filling
// missing bodySha256 fields deterministically via CanonicalJSONSHA256.
func (w *StreamWriter) WriteSnippets(snippets []SnippetEntry) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/snippets.json", "writer already closed", nil)
	}
	if w.snippetsWritten {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/snippets.json", "resources/snippets.json already written", nil)
	}
	if snippets == nil {
		snippets = []SnippetEntry{}
	}
	copied := make([]SnippetEntry, len(snippets))
	for i, s := range snippets {
		copied[i] = s
		if s.Variants != nil {
			variants := make([]SnippetVariant, len(s.Variants))
			for j, v := range s.Variants {
				variants[j] = v
				if variants[j].Body != nil {
					transfer.NormalizeKDocArrays(variants[j].Body)
				}
				if variants[j].BodySHA256 == "" && variants[j].Body != nil {
					sum, err := CanonicalJSONSHA256(variants[j].Body)
					if err != nil {
						return err
					}
					variants[j].BodySHA256 = sum
				}
			}
			copied[i].Variants = variants
		}
	}

	rawBytes, err := w.validateAndMarshal("snippets", "resources/snippets.json", copied)
	if err != nil {
		return err
	}
	if err := w.writeEntryBytes("resources/snippets.json", rawBytes); err != nil {
		return err
	}
	w.snippetsWritten = true
	w.snippetCount = len(copied)
	return nil
}

// WriteFiles validates and writes resources/files.json for .dfpkg V2 archives.
// When empty, no resources/files.json entry is emitted so KDoc-only packages
// remain byte-shape compatible with V1.
func (w *StreamWriter) WriteFiles(files []FileDocumentEntry) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/files.json", "writer already closed", nil)
	}
	if w.filesWritten {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/files.json", "resources/files.json already written", nil)
	}
	if len(files) == 0 {
		w.filesWritten = true
		return nil
	}
	for idx, f := range files {
		if !w.writtenDocs[f.DocumentID] || w.docKinds[f.DocumentID] != DocumentKindFile {
			return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, fmt.Sprintf("/%d/documentId", idx), fmt.Sprintf("file entry %q does not match a written file document", f.DocumentID), nil)
		}
		if f.ByteSize > w.cfg.MaxFileBytes {
			return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/byteSize", idx), fmt.Sprintf("file %q size %d exceeds limit %d", f.DocumentID, f.ByteSize, w.cfg.MaxFileBytes), nil)
		}
		if err := w.verifyBlobWritten(f.SHA256, f.ByteSize, f.BlobPath); err != nil {
			return err
		}
	}
	rawBytes, err := w.validateAndMarshal("files", "resources/files.json", files)
	if err != nil {
		return err
	}
	if err := w.writeEntryBytes("resources/files.json", rawBytes); err != nil {
		return err
	}
	for _, f := range files {
		w.referencedBlobs[f.SHA256] = true
		w.fileDocIDs[f.DocumentID] = true
	}
	w.filesWritten = true
	w.fileCount = len(files)
	return nil
}

// WriteBoards validates and writes resources/boards.json for .dfpkg V2 archives.
// When empty, no resources/boards.json entry is emitted so KDoc-only packages
// remain byte-shape compatible with V1.
func (w *StreamWriter) WriteBoards(boards []BoardDocumentEntry) error {
	if w.closed {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/boards.json", "writer already closed", nil)
	}
	if w.boardsWritten {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/boards.json", "resources/boards.json already written", nil)
	}
	if len(boards) == 0 {
		w.boardsWritten = true
		return nil
	}
	for idx, b := range boards {
		if !w.writtenDocs[b.DocumentID] || w.docKinds[b.DocumentID] != DocumentKindBoard {
			return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, fmt.Sprintf("/%d/documentId", idx), fmt.Sprintf("board entry %q does not match a written board document", b.DocumentID), nil)
		}
		if b.SchemaBytes > w.cfg.MaxDrawingSchemaBytes {
			return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/schemaBytes", idx), fmt.Sprintf("board %q schema exceeds limit %d", b.DocumentID, w.cfg.MaxDrawingSchemaBytes), nil)
		}
		if b.SVGBytes > w.cfg.MaxDrawingSVGBytes {
			return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/svgBytes", idx), fmt.Sprintf("board %q svg exceeds limit %d", b.DocumentID, w.cfg.MaxDrawingSVGBytes), nil)
		}
		if err := w.verifyBlobWritten(b.SchemaSHA256, b.SchemaBytes, b.SchemaBlobPath); err != nil {
			return err
		}
		if err := w.verifyBlobWritten(b.SVGSHA256, b.SVGBytes, b.SVGBlobPath); err != nil {
			return err
		}
		if b.PNGSHA256 != nil || b.PNGBytes != nil || b.PNGBlobPath != nil {
			if b.PNGSHA256 == nil || b.PNGBytes == nil || b.PNGBlobPath == nil {
				return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, fmt.Sprintf("/%d", idx), "incomplete png triple in board", nil)
			}
			if *b.PNGBytes > w.cfg.MaxDrawingPNGBytes {
				return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, fmt.Sprintf("/%d/pngBytes", idx), fmt.Sprintf("board %q png exceeds limit %d", b.DocumentID, w.cfg.MaxDrawingPNGBytes), nil)
			}
			if err := w.verifyBlobWritten(*b.PNGSHA256, *b.PNGBytes, *b.PNGBlobPath); err != nil {
				return err
			}
		}
	}
	rawBytes, err := w.validateAndMarshal("boards", "resources/boards.json", boards)
	if err != nil {
		return err
	}
	if err := w.writeEntryBytes("resources/boards.json", rawBytes); err != nil {
		return err
	}
	for _, b := range boards {
		w.referencedBlobs[b.SchemaSHA256] = true
		w.referencedBlobs[b.SVGSHA256] = true
		if b.PNGSHA256 != nil {
			w.referencedBlobs[*b.PNGSHA256] = true
		}
		w.boardDocIDs[b.DocumentID] = true
	}
	w.boardsWritten = true
	w.boardCount = len(boards)
	return nil
}

// Close finalizes resource manifests (writing empty arrays if omitted), verifies
// cross-file consistency, writes manifest.json, and closes the ZIP archive.
func (w *StreamWriter) Close() (*Manifest, error) {
	if w.closed {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", "writer already closed", nil)
	}
	w.closed = true

	if !w.assetsWritten {
		w.closed = false
		if err := w.WriteAssets(nil); err != nil {
			w.closed = true
			return nil, err
		}
		w.closed = true
	}
	if !w.drawingsWritten {
		w.closed = false
		if err := w.WriteDrawings(nil); err != nil {
			w.closed = true
			return nil, err
		}
		w.closed = true
	}
	if !w.snippetsWritten {
		w.closed = false
		if err := w.WriteSnippets(nil); err != nil {
			w.closed = true
			return nil, err
		}
		w.closed = true
	}
	if !w.filesWritten {
		w.filesWritten = true
	}
	if !w.boardsWritten {
		w.boardsWritten = true
	}

	if w.cfg.Kind == KindSpace {
		if !w.spaceWritten {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", "kind=space package requires space.json", nil)
		}
		if len(w.spaceDocIDs) != len(w.writtenDocs) {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", fmt.Sprintf("space document node count %d does not match written documents %d", len(w.spaceDocIDs), len(w.writtenDocs)), nil)
		}
		for docID := range w.spaceDocIDs {
			if !w.writtenDocs[docID] {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", fmt.Sprintf("space node references unwritten document %q", docID), nil)
			}
			if w.spaceDocKinds[docID] != w.docKinds[docID] {
				return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("space node documentKind %q does not match document %q kind %q", w.spaceDocKinds[docID], docID, w.docKinds[docID]), nil)
			}
		}
		if w.coverAssetID != nil && !w.assetIDs[*w.coverAssetID] {
			return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("coverImageAssetId %q not found in assets.json", *w.coverAssetID), nil)
		}
	} else {
		if len(w.writtenDocs) != 1 {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "kind=document package requires exactly one document", nil)
		}
	}

	fileDocs := 0
	boardDocs := 0
	for docID, kind := range w.docKinds {
		switch kind {
		case DocumentKindKDoc:
			if len(w.docVariants[docID]) == 0 {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "documents/"+docID, "each kdoc document must contain at least one variant", nil)
			}
		case DocumentKindFile:
			fileDocs++
			if !w.fileDocIDs[docID] {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/files.json", fmt.Sprintf("file document %q missing entry in resources/files.json", docID), nil)
			}
		case DocumentKindBoard:
			boardDocs++
			if !w.boardDocIDs[docID] {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/boards.json", fmt.Sprintf("board document %q missing entry in resources/boards.json", docID), nil)
			}
		}
	}
	if fileDocs != w.fileCount || boardDocs != w.boardCount {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", "file/board entry counts do not match written documents", nil)
	}
	for sha := range w.writtenBlobs {
		if !w.referencedBlobs[sha] {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "blobs/"+sha, fmt.Sprintf("unreferenced orphan blob %s", sha), nil)
		}
	}

	formatVersion := FormatVersionV1
	if w.fileCount > 0 || w.boardCount > 0 {
		formatVersion = FormatVersionV2
	}

	locales := make([]string, 0)
	if len(w.cfg.Locales) > 0 {
		seen := make(map[string]bool, len(w.cfg.Locales))
		for _, loc := range w.cfg.Locales {
			if !seen[loc] {
				seen[loc] = true
				locales = append(locales, loc)
			}
		}
		for loc := range w.variantLocales {
			if !seen[loc] {
				return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/locales", fmt.Sprintf("variant locale %q missing from manifest locales", loc), nil)
			}
		}
	} else {
		for loc := range w.variantLocales {
			locales = append(locales, loc)
		}
	}
	sort.Strings(locales)
	if formatVersion == FormatVersionV1 && len(locales) == 0 {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "/locales", "package must include at least one locale", nil)
	}

	fileList := make([]FileEntry, 0, len(w.files))
	for _, entry := range w.files {
		fileList = append(fileList, entry)
	}
	sort.Slice(fileList, func(i, j int) bool {
		return fileList[i].Path < fileList[j].Path
	})

	manifest := Manifest{
		Format:            FormatName,
		FormatVersion:     formatVersion,
		Kind:              w.cfg.Kind,
		Scope:             w.cfg.Scope,
		KDocSchemaVersion: SupportedKDocVersion,
		ExportedAt:        w.cfg.ExportedAt.UTC().Format(time.RFC3339Nano),
		ContentMode:       w.cfg.ContentMode,
		Locales:           locales,
		Source:            w.cfg.Source,
		Stats: ManifestStats{
			DocumentCount:          len(w.writtenDocs),
			VariantCount:           w.variantCount,
			FolderCount:            w.folderCount,
			AssetCount:             w.assetCount,
			DrawingCount:           w.drawingCount,
			SnippetCount:           w.snippetCount,
			BlobCount:              len(w.writtenBlobs),
			SkippedUnapprovedCount: w.cfg.SkippedUnapprovedCount,
			FileCount:              w.fileCount,
			BoardCount:             w.boardCount,
		},
		Files:        fileList,
		TemplateMeta: w.cfg.TemplateMeta,
	}

	manifestBytes, err := w.validateAndMarshal("manifest", "manifest.json", manifest)
	if err != nil {
		return nil, err
	}
	if err := w.reserveEntrySlot("manifest.json"); err != nil {
		return nil, err
	}
	ew, err := w.zw.Create("manifest.json")
	if err != nil {
		return nil, fmt.Errorf("nativepkg: create manifest.json: %w", err)
	}
	if _, err := ew.Write(manifestBytes); err != nil {
		return nil, fmt.Errorf("nativepkg: write manifest.json: %w", err)
	}
	if err := w.zw.Close(); err != nil {
		return nil, fmt.Errorf("nativepkg: close zip writer: %w", err)
	}
	return &manifest, nil
}

// WritePackage writes a complete PackageInput through StreamWriter in deterministic order.
func WritePackage(dst io.Writer, input PackageInput) (*Manifest, error) {
	sw, err := NewStreamWriter(dst, input.Config)
	if err != nil {
		return nil, err
	}

	blobHashes := make([]string, 0, len(input.Blobs)+len(input.BlobStreams))
	seenBlob := make(map[string]bool)
	for sha := range input.Blobs {
		if !seenBlob[sha] {
			seenBlob[sha] = true
			blobHashes = append(blobHashes, sha)
		}
	}
	for sha := range input.BlobStreams {
		if !seenBlob[sha] {
			seenBlob[sha] = true
			blobHashes = append(blobHashes, sha)
		}
	}
	sort.Strings(blobHashes)

	fileBlobSHAs := make(map[string]bool, len(input.Files))
	for _, f := range input.Files {
		fileBlobSHAs[f.SHA256] = true
	}

	for _, sha := range blobHashes {
		writeBlob := func(r io.Reader) error {
			if fileBlobSHAs[sha] {
				_, err := sw.WriteStoredBlob(sha, r, sw.cfg.MaxFileBytes)
				return err
			}
			_, err := sw.WriteBlob(sha, r, sw.cfg.MaxAssetBytes)
			return err
		}
		if data, ok := input.Blobs[sha]; ok {
			if err := writeBlob(bytes.NewReader(data)); err != nil {
				return nil, err
			}
			continue
		}
		opener := input.BlobStreams[sha]
		if opener == nil {
			continue
		}
		rc, err := opener()
		if err != nil {
			return nil, fmt.Errorf("nativepkg: open blob stream %s: %w", sha, err)
		}
		werr := writeBlob(rc)
		_ = rc.Close()
		if werr != nil {
			return nil, werr
		}
	}

	if input.Space != nil {
		if err := sw.WriteSpace(*input.Space); err != nil {
			return nil, err
		}
	}

	docs := make([]DocumentBundle, len(input.Documents))
	copy(docs, input.Documents)
	sort.Slice(docs, func(i, j int) bool {
		return docs[i].Document.OriginalID < docs[j].Document.OriginalID
	})
	for _, bundle := range docs {
		if err := sw.WriteDocument(bundle.Document); err != nil {
			return nil, err
		}
		variants := make([]Variant, len(bundle.Variants))
		copy(variants, bundle.Variants)
		sort.Slice(variants, func(i, j int) bool {
			return variants[i].Locale < variants[j].Locale
		})
		for _, v := range variants {
			if err := sw.WriteVariant(bundle.Document.OriginalID, v); err != nil {
				return nil, err
			}
		}
	}

	if err := sw.WriteAssets(input.Assets); err != nil {
		return nil, err
	}
	if err := sw.WriteDrawings(input.Drawings); err != nil {
		return nil, err
	}
	if err := sw.WriteSnippets(input.Snippets); err != nil {
		return nil, err
	}
	if len(input.Files) > 0 {
		sortedFiles := make([]FileDocumentEntry, len(input.Files))
		copy(sortedFiles, input.Files)
		sort.Slice(sortedFiles, func(i, j int) bool { return sortedFiles[i].DocumentID < sortedFiles[j].DocumentID })
		if err := sw.WriteFiles(sortedFiles); err != nil {
			return nil, err
		}
	}
	if len(input.Boards) > 0 {
		sortedBoards := make([]BoardDocumentEntry, len(input.Boards))
		copy(sortedBoards, input.Boards)
		sort.Slice(sortedBoards, func(i, j int) bool { return sortedBoards[i].DocumentID < sortedBoards[j].DocumentID })
		if err := sw.WriteBoards(sortedBoards); err != nil {
			return nil, err
		}
	}
	return sw.Close()
}

func (w *StreamWriter) reserveEntrySlot(entryPath string) error {
	// Total files in ZIP include manifest.json plus len(w.files).
	if len(w.files)+1 >= w.cfg.MaxFiles {
		return newPackageError(ErrCodeTransferLimit, ErrLimitExceeded, entryPath, fmt.Sprintf("archive file count exceeds max %d", w.cfg.MaxFiles), nil)
	}
	return nil
}

func (w *StreamWriter) writeEntryBytes(entryPath string, data []byte) error {
	if err := w.reserveEntrySlot(entryPath); err != nil {
		return err
	}
	ew, err := w.zw.Create(entryPath)
	if err != nil {
		return fmt.Errorf("nativepkg: create zip entry %s: %w", entryPath, err)
	}
	if _, err := ew.Write(data); err != nil {
		return fmt.Errorf("nativepkg: write zip entry %s: %w", entryPath, err)
	}
	sum := sha256.Sum256(data)
	w.files[entryPath] = FileEntry{
		Path:   entryPath,
		SHA256: hex.EncodeToString(sum[:]),
		Bytes:  int64(len(data)),
	}
	return nil
}

func (w *StreamWriter) verifyBlobWritten(sha256Hex string, expectedBytes int64, blobPath string) error {
	writtenSize, ok := w.writtenBlobs[sha256Hex]
	if !ok {
		return newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, fmt.Sprintf("referenced blob %s has not been written", sha256Hex), nil)
	}
	if writtenSize != expectedBytes {
		return newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, fmt.Sprintf("declared bytes %d does not match written blob bytes %d", expectedBytes, writtenSize), nil)
	}
	return nil
}

func (w *StreamWriter) validateAndMarshal(target, entryPath string, value any) ([]byte, error) {
	rawBytes, err := json.Marshal(value)
	if err != nil {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, fmt.Sprintf("marshal %s failed", target), err)
	}
	var generic any
	if err := json.Unmarshal(rawBytes, &generic); err != nil {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, fmt.Sprintf("decode %s failed", target), err)
	}
	verdict, issues, err := pkgschema.Validate(target, generic)
	if err != nil {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, err.Error(), err)
	}
	if verdict != kdoc.VerdictValid || len(issues) > 0 {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, fmt.Sprintf("%s failed schema validation (%s)", target, issues[0].Message), nil, issues...)
	}
	return rawBytes, nil
}

func validateSpaceTree(nodes []SpaceNode, maxDepth int) (map[string]int, int, map[string]bool, error) {
	depths := make(map[string]int, len(nodes))
	kinds := make(map[string]SpaceNodeKind, len(nodes))
	docKinds := make(map[string]DocumentKind, len(nodes))
	docIDs := make(map[string]bool)
	folderCount := 0

	for _, node := range nodes {
		depth := 1
		if node.ParentOriginalID != nil {
			parentID := *node.ParentOriginalID
			parentDepth, ok := depths[parentID]
			if !ok {
				return nil, 0, nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("parent node %q missing or not in preorder before %q", parentID, node.OriginalID), nil)
			}
			if parentDK := docKinds[parentID]; parentDK == DocumentKindFile || parentDK == DocumentKindBoard {
				return nil, 0, nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("leaf %s document %q cannot have child %q", parentDK, parentID, node.OriginalID), nil)
			}
			if node.Kind == NodeKindFolder && kinds[parentID] != NodeKindFolder {
				return nil, 0, nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("parent node %q of folder %q must be a folder", parentID, node.OriginalID), nil)
			}
			depth = parentDepth + 1
		}
		if maxDepth > 0 && depth > maxDepth {
			return nil, 0, nil, newPackageError(ErrCodeTransferLimit, ErrLimitExceeded, "space.json", fmt.Sprintf("space tree depth %d exceeds limit %d", depth, maxDepth), nil)
		}
		depths[node.OriginalID] = depth
		kinds[node.OriginalID] = node.Kind
		switch node.Kind {
		case NodeKindFolder:
			folderCount++
		case NodeKindDocument:
			dk := node.DocumentKind
			if dk == "" {
				dk = DocumentKindKDoc
			}
			docKinds[node.OriginalID] = dk
			if node.DocumentID != nil {
				docIDs[*node.DocumentID] = true
			}
		}
	}
	return depths, folderCount, docIDs, nil
}
