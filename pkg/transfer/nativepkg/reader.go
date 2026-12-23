package nativepkg

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/pkgschema"
)

// ReadOptions configures size and safety guards for OpenArchive.
type ReadOptions struct {
	MaxExpansionRatio     int
	RatioThreshold        int64
	MaxFiles              int
	MaxDocuments          int
	MaxTreeDepth          int
	MaxAssetBytes         int64
	MaxFileBytes          int64
	MaxKDocJSONBytes      int64
	MaxDrawingSchemaBytes int64
	MaxDrawingSVGBytes    int64
	MaxDrawingPNGBytes    int64
	MaxMetadataBytes      int64
}

func (o *ReadOptions) withDefaults() ReadOptions {
	var out ReadOptions
	if o != nil {
		out = *o
	}
	if out.MaxExpansionRatio <= 0 {
		out.MaxExpansionRatio = DefaultMaxExpansionRatio
	}
	if out.RatioThreshold <= 0 {
		out.RatioThreshold = transfer.ZipBombRatioThreshold
	}
	if out.MaxFiles <= 0 {
		out.MaxFiles = DefaultMaxFiles
	}
	if out.MaxDocuments <= 0 {
		out.MaxDocuments = DefaultMaxDocuments
	}
	if out.MaxTreeDepth <= 0 {
		out.MaxTreeDepth = DefaultMaxTreeDepth
	}
	if out.MaxAssetBytes <= 0 {
		out.MaxAssetBytes = DefaultMaxAssetBytes
	}
	if out.MaxFileBytes <= 0 {
		out.MaxFileBytes = DefaultMaxFileBytes
	}
	if out.MaxKDocJSONBytes <= 0 {
		out.MaxKDocJSONBytes = DefaultMaxKDocJSONBytes
	}
	if out.MaxDrawingSchemaBytes <= 0 {
		out.MaxDrawingSchemaBytes = DefaultMaxDrawingSchemaBytes
	}
	if out.MaxDrawingSVGBytes <= 0 {
		out.MaxDrawingSVGBytes = DefaultMaxDrawingSVGBytes
	}
	if out.MaxDrawingPNGBytes <= 0 {
		out.MaxDrawingPNGBytes = DefaultMaxDrawingPNGBytes
	}
	if out.MaxMetadataBytes <= 0 {
		out.MaxMetadataBytes = DefaultMaxMetadataBytes
	}
	return out
}

// Archive represents a fully verified .dfpkg V1/V2 archive whose blobs can be
// streamed on demand without buffering binary assets or files in memory.
type Archive struct {
	Manifest  Manifest
	Space     *SpaceSnapshot
	Documents []DocumentBundle
	Assets    []AssetEntry
	Drawings  []DrawingEntry
	Snippets  []SnippetEntry
	Files     []FileDocumentEntry
	Boards    []BoardDocumentEntry

	opts         ReadOptions
	zipEntries   map[string]*zip.File
	blobEntries  map[string]FileEntry
	blobMaxBytes map[string]int64
	docsByID     map[string]DocumentBundle
	fileByDocID  map[string]FileDocumentEntry
	boardByDocID map[string]BoardDocumentEntry
}

// DocumentByID returns the parsed DocumentBundle for docID if present.
func (a *Archive) DocumentByID(docID string) (DocumentBundle, bool) {
	if a == nil {
		return DocumentBundle{}, false
	}
	b, ok := a.docsByID[docID]
	return b, ok
}

// FileForDocument returns the parsed FileDocumentEntry for a file document ID.
func (a *Archive) FileForDocument(docID string) (FileDocumentEntry, bool) {
	if a == nil {
		return FileDocumentEntry{}, false
	}
	f, ok := a.fileByDocID[docID]
	return f, ok
}

// BoardForDocument returns the parsed BoardDocumentEntry for a board document ID.
func (a *Archive) BoardForDocument(docID string) (BoardDocumentEntry, bool) {
	if a == nil {
		return BoardDocumentEntry{}, false
	}
	b, ok := a.boardByDocID[docID]
	return b, ok
}

// CopyBlob streams the blob identified by sha256Hex into dst while enforcing
// ZIP bomb guards, exact byte size, and SHA-256 verification.
func (a *Archive) CopyBlob(dst io.Writer, sha256Hex string) (int64, error) {
	if a == nil {
		return 0, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "nil archive", nil)
	}
	if !sha256HexPattern.MatchString(sha256Hex) {
		return 0, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "", fmt.Sprintf("invalid blob sha256 %q", sha256Hex), nil)
	}
	blobPath := "blobs/" + sha256Hex
	entry, ok := a.blobEntries[blobPath]
	if !ok {
		return 0, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, "requested blob not found in archive", nil)
	}
	zf, ok := a.zipEntries[blobPath]
	if !ok {
		return 0, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, "requested blob entry missing from zip", nil)
	}
	if dst == nil {
		dst = io.Discard
	}
	maxBytes := a.opts.MaxAssetBytes
	if capBytes, ok := a.blobMaxBytes[blobPath]; ok && capBytes > 0 {
		maxBytes = capBytes
	}
	hasher := sha256.New()
	mw := io.MultiWriter(dst, hasher)
	written, err := transfer.CopyZipEntryBounded(mw, zf, maxBytes, a.opts.MaxExpansionRatio, a.opts.RatioThreshold)
	if err != nil {
		return written, classifyZipReadErr(blobPath, err, true)
	}
	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if written != entry.Bytes || actualSHA != entry.SHA256 || actualSHA != sha256Hex {
		return written, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, fmt.Sprintf("blob integrity mismatch (bytes=%d/%d, sha=%s/%s)", written, entry.Bytes, actualSHA, entry.SHA256), nil)
	}
	return written, nil
}

// ReadBlobBytes reads a verified blob into memory (bounded by MaxAssetBytes).
func (a *Archive) ReadBlobBytes(sha256Hex string) ([]byte, error) {
	if a == nil {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "nil archive", nil)
	}
	if !sha256HexPattern.MatchString(sha256Hex) {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "", fmt.Sprintf("invalid blob sha256 %q", sha256Hex), nil)
	}
	blobPath := "blobs/" + sha256Hex
	entry, ok := a.blobEntries[blobPath]
	if !ok {
		return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, "requested blob not found in archive", nil)
	}
	zf := a.zipEntries[blobPath]
	data, err := transfer.ReadZipEntryBounded(zf, a.opts.MaxAssetBytes, a.opts.MaxExpansionRatio, a.opts.RatioThreshold)
	if err != nil {
		return nil, classifyZipReadErr(blobPath, err, true)
	}
	sum := sha256.Sum256(data)
	actualSHA := hex.EncodeToString(sum[:])
	if int64(len(data)) != entry.Bytes || actualSHA != entry.SHA256 || actualSHA != sha256Hex {
		return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, "blob integrity mismatch", nil)
	}
	return data, nil
}

// OpenArchiveBytes opens and verifies a .dfpkg archive from an in-memory byte slice.
func OpenArchiveBytes(data []byte, opts *ReadOptions) (*Archive, error) {
	return OpenArchive(bytesReaderAt(data), int64(len(data)), opts)
}

type bytesReaderAt []byte

func (b bytesReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 {
		return 0, errors.New("nativepkg: negative offset")
	}
	if off >= int64(len(b)) {
		return 0, io.EOF
	}
	n := copy(p, b[off:])
	if n < len(p) {
		return n, io.EOF
	}
	return n, nil
}

// OpenArchiveFile opens a .dfpkg file from disk and returns the verified Archive
// alongside the underlying file closer (needed for subsequent CopyBlob calls).
func OpenArchiveFile(filePath string, opts *ReadOptions) (*Archive, io.Closer, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	arch, err := OpenArchive(f, info.Size(), opts)
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	return arch, f, nil
}

// OpenArchive executes the full .dfpkg V1 verification pipeline:
// path/symlink/duplicate entry safety, ZIP bomb & limit checks, version
// compatibility, 1:1 manifest.files[] streaming SHA-256 & byte-length checks,
// pkgschema + kdoc V1 validation, and cross-file consistency verification.
func OpenArchive(r io.ReaderAt, size int64, opts *ReadOptions) (*Archive, error) {
	if r == nil || size < 0 {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "invalid archive reader", nil)
	}
	cfg := opts.withDefaults()

	zr, err := zip.NewReader(r, size)
	if err != nil {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", "invalid zip archive", err)
	}
	if len(zr.File) > cfg.MaxFiles {
		return nil, newPackageError(ErrCodeTransferLimit, ErrLimitExceeded, "", fmt.Sprintf("archive entry count %d exceeds max %d", len(zr.File), cfg.MaxFiles), nil)
	}

	zipEntries := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		if f.FileInfo().IsDir() || strings.HasSuffix(f.Name, "/") {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, f.Name, "directory entries are not allowed in .dfpkg", nil)
		}
		if f.Mode()&os.ModeSymlink != 0 {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, f.Name, "symbolic links are not allowed in .dfpkg", nil)
		}
		if !isSafeArchivePath(f.Name) {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, f.Name, "unsafe archive entry path", nil)
		}
		if _, dup := zipEntries[f.Name]; dup {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, f.Name, "duplicate archive entry", nil)
		}
		zipEntries[f.Name] = f
	}

	manifestFile, hasManifest := zipEntries["manifest.json"]
	if !hasManifest {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", "missing manifest.json", nil)
	}

	manifestRawBytes, err := transfer.ReadZipEntryBounded(manifestFile, cfg.MaxMetadataBytes, cfg.MaxExpansionRatio, cfg.RatioThreshold)
	if err != nil {
		return nil, classifyZipReadErr("manifest.json", err, false)
	}

	var rawManifest any
	if err := json.Unmarshal(manifestRawBytes, &rawManifest); err != nil {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", "malformed manifest.json", err)
	}
	manifestMap, ok := rawManifest.(map[string]any)
	if !ok {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", "manifest.json must be a JSON object", nil)
	}

	if fmtVal, hasFmt := manifestMap["format"]; hasFmt {
		if fmtStr, ok := fmtVal.(string); ok && fmtStr != FormatName {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", fmt.Sprintf("unexpected package format %q", fmtStr), nil)
		}
	}
	if fv, ok := asWholeNumber(manifestMap["formatVersion"]); ok && (fv < FormatVersionV1 || fv > MaxSupportedFormatVersion) {
		return nil, newPackageError(ErrCodeUnsupportedVersion, ErrUnsupportedVersion, "manifest.json", fmt.Sprintf("unsupported formatVersion %d", fv), nil)
	}
	if kv, ok := asWholeNumber(manifestMap["kdocSchemaVersion"]); ok && kv > SupportedKDocVersion {
		return nil, newPackageError(ErrCodeUnsupportedVersion, ErrUnsupportedVersion, "manifest.json", fmt.Sprintf("unsupported kdocSchemaVersion %d", kv), nil)
	}

	if verdict, issues, err := pkgschema.Validate("manifest", rawManifest); err != nil {
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "manifest.json", err.Error(), err)
	} else if verdict != kdoc.VerdictValid {
		for _, iss := range issues {
			if iss.Code == "unsafe_path" || iss.Code == "reserved_path" || iss.Code == "duplicate_path" {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", iss.Message, nil, issues...)
			}
		}
		return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "manifest.json", issues[0].Message, nil, issues...)
	}

	var manifest Manifest
	if err := json.Unmarshal(manifestRawBytes, &manifest); err != nil {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "manifest.json", "decode manifest.json failed", err)
	}

	// Stage 3: Verify layout whitelist & 1:1 correspondence between ZIP entries
	// (excluding manifest.json) and manifest.files[], then stream-verify SHA-256 and bytes.
	manifestFiles := make(map[string]FileEntry, len(manifest.Files))
	for _, fe := range manifest.Files {
		if _, kindOK := classifyPackagePath(fe.Path); !kindOK {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, fe.Path, "unrecognized archive path layout", nil)
		}
		manifestFiles[fe.Path] = fe
		if _, exists := zipEntries[fe.Path]; !exists {
			return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, fe.Path, "file declared in manifest.files is missing from archive", nil)
		}
	}
	for entryPath := range zipEntries {
		if entryPath == "manifest.json" {
			continue
		}
		if _, declared := manifestFiles[entryPath]; !declared {
			return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, entryPath, "archive contains undeclared file missing from manifest.files", nil)
		}
	}

	// Stage 3a: Read and verify all JSON metadata entries first so per-blob
	// category caps (8 MiB for KDoc assets, 100 MiB for file documents) can be
	// applied during streaming blob verification without buffering blobs in RAM.
	jsonPayloads := make(map[string][]byte)
	declaredBlobs := make([]FileEntry, 0)
	for _, fe := range manifest.Files {
		zf := zipEntries[fe.Path]
		pathKind, _ := classifyPackagePath(fe.Path)

		if pathKind == pathKindFiles || pathKind == pathKindBoards {
			if manifest.FormatVersion == FormatVersionV1 {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, fe.Path, "formatVersion 1 archive cannot contain v2 resource entries", nil)
			}
		}
		if pathKind == pathKindBlob {
			declaredBlobs = append(declaredBlobs, fe)
			continue
		}

		maxBytes := cfg.MaxMetadataBytes
		if pathKind == pathKindVariant {
			maxBytes = cfg.MaxKDocJSONBytes
		}
		data, err := transfer.ReadZipEntryBounded(zf, maxBytes, cfg.MaxExpansionRatio, cfg.RatioThreshold)
		if err != nil {
			return nil, classifyZipReadErr(fe.Path, err, false)
		}
		sum := sha256.Sum256(data)
		actualSHA := hex.EncodeToString(sum[:])
		if int64(len(data)) != fe.Bytes || actualSHA != fe.SHA256 {
			return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, fe.Path, fmt.Sprintf("file integrity check failed (bytes=%d/%d, sha=%s/%s)", len(data), fe.Bytes, actualSHA, fe.SHA256), nil)
		}
		jsonPayloads[fe.Path] = data
	}

	// Stage 4: Per-file pkgschema/kdoc validation & cross-file consistency checks.
	var spaceSnapshot *SpaceSnapshot
	spaceBytes, hasSpace := jsonPayloads["space.json"]
	switch manifest.Kind {
	case KindSpace:
		if !hasSpace {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", "kind=space package missing space.json", nil)
		}
		var sp SpaceSnapshot
		if err := validateAndDecodeJSON("space", "space.json", spaceBytes, &sp); err != nil {
			return nil, err
		}
		_, _, _, err := validateSpaceTree(sp.Nodes, cfg.MaxTreeDepth)
		if err != nil {
			return nil, err
		}
		spaceSnapshot = &sp
	case KindDocument:
		if hasSpace {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", "kind=document package cannot include space.json", nil)
		}
	}

	// Collect document & variant paths deterministically.
	docMetaPaths := make(map[string]string)
	docVariantPaths := make(map[string]map[string]string)
	for entryPath := range jsonPayloads {
		kind, _ := classifyPackagePath(entryPath)
		switch kind {
		case pathKindDocument:
			docID := parseDocumentIDFromDocPath(entryPath)
			docMetaPaths[docID] = entryPath
		case pathKindVariant:
			docID, loc := parseVariantPath(entryPath)
			if docVariantPaths[docID] == nil {
				docVariantPaths[docID] = make(map[string]string)
			}
			docVariantPaths[docID][loc] = entryPath
		}
	}

	for docID := range docVariantPaths {
		if _, ok := docMetaPaths[docID]; !ok {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "documents/"+docID, "variant exists without document.json", nil)
		}
	}

	if len(docMetaPaths) > cfg.MaxDocuments {
		return nil, newPackageError(ErrCodeTransferLimit, ErrLimitExceeded, "", fmt.Sprintf("document count %d exceeds limit %d", len(docMetaPaths), cfg.MaxDocuments), nil)
	}
	if manifest.Kind == KindDocument && len(docMetaPaths) != 1 {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "", fmt.Sprintf("kind=document package must contain exactly 1 document, got %d", len(docMetaPaths)), nil)
	}

	docIDs := make([]string, 0, len(docMetaPaths))
	for docID := range docMetaPaths {
		docIDs = append(docIDs, docID)
	}
	sort.Strings(docIDs)

	manifestLocaleSet := make(map[string]bool, len(manifest.Locales))
	for _, loc := range manifest.Locales {
		manifestLocaleSet[loc] = true
	}

	documents := make([]DocumentBundle, 0, len(docIDs))
	docsByID := make(map[string]DocumentBundle, len(docIDs))
	docKinds := make(map[string]DocumentKind, len(docIDs))
	totalVariants := 0
	for _, docID := range docIDs {
		docPath := docMetaPaths[docID]
		var docMeta DocumentMetadata
		if err := validateAndDecodeJSON("document", docPath, jsonPayloads[docPath], &docMeta); err != nil {
			return nil, err
		}
		if docMeta.OriginalID != docID {
			return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, docPath, fmt.Sprintf("document originalId %q does not match path id %q", docMeta.OriginalID, docID), nil)
		}
		docKind := docMeta.EffectiveKind()
		if manifest.FormatVersion == FormatVersionV1 && docKind != DocumentKindKDoc {
			return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, docPath, fmt.Sprintf("formatVersion 1 cannot contain %s document %q", docKind, docID), nil)
		}
		docKinds[docID] = docKind

		varMap := docVariantPaths[docID]
		if docKind != DocumentKindKDoc {
			if len(varMap) > 0 {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "documents/"+docID, fmt.Sprintf("%s document cannot contain locale variants", docKind), nil)
			}
			bundle := DocumentBundle{Document: docMeta}
			documents = append(documents, bundle)
			docsByID[docID] = bundle
			continue
		}

		if len(varMap) == 0 {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "documents/"+docID, "document has no variants", nil)
		}
		locs := make([]string, 0, len(varMap))
		for loc := range varMap {
			locs = append(locs, loc)
		}
		sort.Strings(locs)

		variants := make([]Variant, 0, len(locs))
		for _, loc := range locs {
			varPath := varMap[loc]
			var variant Variant
			if err := validateAndDecodeJSON("variant", varPath, jsonPayloads[varPath], &variant); err != nil {
				return nil, err
			}
			if variant.Locale != loc {
				return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, varPath, fmt.Sprintf("variant locale %q does not match path locale %q", variant.Locale, loc), nil)
			}
			if !manifestLocaleSet[loc] {
				return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, varPath, fmt.Sprintf("variant locale %q is missing from manifest.locales", loc), nil)
			}
			variants = append(variants, variant)
			totalVariants++
		}
		bundle := DocumentBundle{Document: docMeta, Variants: variants}
		documents = append(documents, bundle)
		docsByID[docID] = bundle
	}

	folderCount := 0
	if spaceSnapshot != nil {
		spaceDocIDs := make(map[string]bool)
		for _, n := range spaceSnapshot.Nodes {
			switch n.Kind {
			case NodeKindFolder:
				folderCount++
			case NodeKindDocument:
				if n.DocumentID != nil {
					spaceDocIDs[*n.DocumentID] = true
					nodeDK := n.DocumentKind
					if nodeDK == "" {
						nodeDK = DocumentKindKDoc
					}
					if actualDK, exists := docKinds[*n.DocumentID]; exists && nodeDK != actualDK {
						return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("space node documentKind %q disagrees with document %q kind %q", nodeDK, *n.DocumentID, actualDK), nil)
					}
				}
			}
		}
		if len(spaceDocIDs) != len(docsByID) {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", fmt.Sprintf("space document node count %d does not match packaged documents %d", len(spaceDocIDs), len(docsByID)), nil)
		}
		for docID := range spaceDocIDs {
			if _, ok := docsByID[docID]; !ok {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "space.json", fmt.Sprintf("space references missing document %q", docID), nil)
			}
		}
	}

	assets := []AssetEntry{}
	if assetsBytes, ok := jsonPayloads["resources/assets.json"]; ok {
		if err := validateAndDecodeJSON("assets", "resources/assets.json", assetsBytes, &assets); err != nil {
			return nil, err
		}
	} else {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/assets.json", "missing resources/assets.json", nil)
	}

	drawings := []DrawingEntry{}
	if drawingsBytes, ok := jsonPayloads["resources/drawings.json"]; ok {
		if err := validateAndDecodeJSON("drawings", "resources/drawings.json", drawingsBytes, &drawings); err != nil {
			return nil, err
		}
	} else {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/drawings.json", "missing resources/drawings.json", nil)
	}

	snippets := []SnippetEntry{}
	if snippetsBytes, ok := jsonPayloads["resources/snippets.json"]; ok {
		if err := validateAndDecodeJSON("snippets", "resources/snippets.json", snippetsBytes, &snippets); err != nil {
			return nil, err
		}
	} else {
		return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/snippets.json", "missing resources/snippets.json", nil)
	}

	files := []FileDocumentEntry{}
	if filesBytes, ok := jsonPayloads["resources/files.json"]; ok {
		if err := validateAndDecodeJSON("files", "resources/files.json", filesBytes, &files); err != nil {
			return nil, err
		}
	}

	boards := []BoardDocumentEntry{}
	if boardsBytes, ok := jsonPayloads["resources/boards.json"]; ok {
		if err := validateAndDecodeJSON("boards", "resources/boards.json", boardsBytes, &boards); err != nil {
			return nil, err
		}
	}

	// Build per-blob streaming size caps from validated manifests before reading blobs.
	blobMaxBytes := make(map[string]int64, len(declaredBlobs))
	raiseCap := func(blobPath string, limit int64) {
		if limit > blobMaxBytes[blobPath] {
			blobMaxBytes[blobPath] = limit
		}
	}
	for _, a := range assets {
		if a.ByteSize > cfg.MaxAssetBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, a.BlobPath, fmt.Sprintf("asset %q exceeds max size %d", a.OriginalID, cfg.MaxAssetBytes), nil)
		}
		raiseCap(a.BlobPath, cfg.MaxAssetBytes)
	}
	for _, d := range drawings {
		if d.SchemaBytes > cfg.MaxDrawingSchemaBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, d.SchemaBlobPath, fmt.Sprintf("drawing %q schema exceeds max size %d", d.OriginalID, cfg.MaxDrawingSchemaBytes), nil)
		}
		if d.SVGBytes > cfg.MaxDrawingSVGBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, d.SVGBlobPath, fmt.Sprintf("drawing %q svg exceeds max size %d", d.OriginalID, cfg.MaxDrawingSVGBytes), nil)
		}
		raiseCap(d.SchemaBlobPath, cfg.MaxDrawingSchemaBytes)
		raiseCap(d.SVGBlobPath, cfg.MaxDrawingSVGBytes)
		if d.PNGBlobPath != nil && d.PNGBytes != nil {
			if *d.PNGBytes > cfg.MaxDrawingPNGBytes {
				return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, *d.PNGBlobPath, fmt.Sprintf("drawing %q png exceeds max size %d", d.OriginalID, cfg.MaxDrawingPNGBytes), nil)
			}
			raiseCap(*d.PNGBlobPath, cfg.MaxDrawingPNGBytes)
		}
	}
	fileByDocID := make(map[string]FileDocumentEntry, len(files))
	for _, f := range files {
		if docKinds[f.DocumentID] != DocumentKindFile {
			return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "resources/files.json", fmt.Sprintf("file entry %q does not match a file document", f.DocumentID), nil)
		}
		if f.ByteSize > cfg.MaxFileBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, f.BlobPath, fmt.Sprintf("file %q exceeds max size %d", f.DocumentID, cfg.MaxFileBytes), nil)
		}
		fileByDocID[f.DocumentID] = f
		raiseCap(f.BlobPath, cfg.MaxFileBytes)
	}
	boardByDocID := make(map[string]BoardDocumentEntry, len(boards))
	for _, b := range boards {
		if docKinds[b.DocumentID] != DocumentKindBoard {
			return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "resources/boards.json", fmt.Sprintf("board entry %q does not match a board document", b.DocumentID), nil)
		}
		if b.SchemaBytes > cfg.MaxDrawingSchemaBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, b.SchemaBlobPath, fmt.Sprintf("board %q schema exceeds max size %d", b.DocumentID, cfg.MaxDrawingSchemaBytes), nil)
		}
		if b.SVGBytes > cfg.MaxDrawingSVGBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, b.SVGBlobPath, fmt.Sprintf("board %q svg exceeds max size %d", b.DocumentID, cfg.MaxDrawingSVGBytes), nil)
		}
		raiseCap(b.SchemaBlobPath, cfg.MaxDrawingSchemaBytes)
		raiseCap(b.SVGBlobPath, cfg.MaxDrawingSVGBytes)
		if b.PNGBlobPath != nil && b.PNGBytes != nil {
			if *b.PNGBytes > cfg.MaxDrawingPNGBytes {
				return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, *b.PNGBlobPath, fmt.Sprintf("board %q png exceeds max size %d", b.DocumentID, cfg.MaxDrawingPNGBytes), nil)
			}
			raiseCap(*b.PNGBlobPath, cfg.MaxDrawingPNGBytes)
		}
		boardByDocID[b.DocumentID] = b
	}

	for docID, kind := range docKinds {
		if kind == DocumentKindFile {
			if _, ok := fileByDocID[docID]; !ok {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/files.json", fmt.Sprintf("file document %q missing entry in resources/files.json", docID), nil)
			}
		}
		if kind == DocumentKindBoard {
			if _, ok := boardByDocID[docID]; !ok {
				return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, "resources/boards.json", fmt.Sprintf("board document %q missing entry in resources/boards.json", docID), nil)
			}
		}
	}

	// Stage 3b: Stream-verify every declared blob against its category cap,
	// ZIP bomb guard, exact byte count, and SHA-256.
	blobEntries := make(map[string]FileEntry, len(declaredBlobs))
	for _, fe := range declaredBlobs {
		capBytes, referenced := blobMaxBytes[fe.Path]
		if !referenced {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, fe.Path, "unreferenced orphan blob in archive", nil)
		}
		zf := zipEntries[fe.Path]
		hasher := sha256.New()
		written, err := transfer.CopyZipEntryBounded(hasher, zf, capBytes, cfg.MaxExpansionRatio, cfg.RatioThreshold)
		if err != nil {
			return nil, classifyZipReadErr(fe.Path, err, true)
		}
		actualSHA := hex.EncodeToString(hasher.Sum(nil))
		declaredBlobSHA := strings.TrimPrefix(fe.Path, "blobs/")
		if written != fe.Bytes || actualSHA != fe.SHA256 || actualSHA != declaredBlobSHA {
			return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, fe.Path, fmt.Sprintf("blob integrity check failed (bytes=%d/%d, sha=%s/%s)", written, fe.Bytes, actualSHA, fe.SHA256), nil)
		}
		blobEntries[fe.Path] = fe
	}

	referencedBlobs := make(map[string]bool)
	assetIDs := make(map[string]bool, len(assets))
	for _, a := range assets {
		assetIDs[a.OriginalID] = true
		if err := verifyBlobEntryMatch(blobEntries, a.BlobPath, a.SHA256, a.ByteSize); err != nil {
			return nil, err
		}
		referencedBlobs[a.BlobPath] = true
	}

	if spaceSnapshot != nil && spaceSnapshot.Space.CoverImageAssetID != nil {
		if !assetIDs[*spaceSnapshot.Space.CoverImageAssetID] {
			return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("coverImageAssetId %q missing from resources/assets.json", *spaceSnapshot.Space.CoverImageAssetID), nil)
		}
	}

	for _, d := range drawings {
		if err := verifyBlobEntryMatch(blobEntries, d.SchemaBlobPath, d.SchemaSHA256, d.SchemaBytes); err != nil {
			return nil, err
		}
		if err := verifyBlobEntryMatch(blobEntries, d.SVGBlobPath, d.SVGSHA256, d.SVGBytes); err != nil {
			return nil, err
		}
		referencedBlobs[d.SchemaBlobPath] = true
		referencedBlobs[d.SVGBlobPath] = true
		if d.PNGBlobPath != nil && d.PNGSHA256 != nil && d.PNGBytes != nil {
			if err := verifyBlobEntryMatch(blobEntries, *d.PNGBlobPath, *d.PNGSHA256, *d.PNGBytes); err != nil {
				return nil, err
			}
			referencedBlobs[*d.PNGBlobPath] = true
		}
	}
	for _, f := range files {
		if err := verifyBlobEntryMatch(blobEntries, f.BlobPath, f.SHA256, f.ByteSize); err != nil {
			return nil, err
		}
		referencedBlobs[f.BlobPath] = true
	}
	for _, b := range boards {
		if err := verifyBlobEntryMatch(blobEntries, b.SchemaBlobPath, b.SchemaSHA256, b.SchemaBytes); err != nil {
			return nil, err
		}
		if err := verifyBlobEntryMatch(blobEntries, b.SVGBlobPath, b.SVGSHA256, b.SVGBytes); err != nil {
			return nil, err
		}
		referencedBlobs[b.SchemaBlobPath] = true
		referencedBlobs[b.SVGBlobPath] = true
		if b.PNGBlobPath != nil && b.PNGSHA256 != nil && b.PNGBytes != nil {
			if err := verifyBlobEntryMatch(blobEntries, *b.PNGBlobPath, *b.PNGSHA256, *b.PNGBytes); err != nil {
				return nil, err
			}
			referencedBlobs[*b.PNGBlobPath] = true
		}
	}

	for blobPath := range blobEntries {
		if !referencedBlobs[blobPath] {
			return nil, newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, blobPath, "unreferenced orphan blob in archive", nil)
		}
	}

	if manifest.Stats.DocumentCount != len(documents) ||
		manifest.Stats.VariantCount != totalVariants ||
		manifest.Stats.FolderCount != folderCount ||
		manifest.Stats.AssetCount != len(assets) ||
		manifest.Stats.DrawingCount != len(drawings) ||
		manifest.Stats.SnippetCount != len(snippets) ||
		manifest.Stats.BlobCount != len(blobEntries) ||
		manifest.Stats.FileCount != len(files) ||
		manifest.Stats.BoardCount != len(boards) {
		return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, "manifest.json", "manifest.stats counts do not match archive contents", nil)
	}

	return &Archive{
		Manifest:     manifest,
		Space:        spaceSnapshot,
		Documents:    documents,
		Assets:       assets,
		Drawings:     drawings,
		Snippets:     snippets,
		Files:        files,
		Boards:       boards,
		opts:         cfg,
		zipEntries:   zipEntries,
		blobEntries:  blobEntries,
		blobMaxBytes: blobMaxBytes,
		docsByID:     docsByID,
		fileByDocID:  fileByDocID,
		boardByDocID: boardByDocID,
	}, nil
}

func validateAndDecodeJSON(target, entryPath string, rawBytes []byte, out any) error {
	var generic any
	if err := json.Unmarshal(rawBytes, &generic); err != nil {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, entryPath, fmt.Sprintf("malformed JSON in %s", entryPath), err)
	}
	verdict, issues, err := pkgschema.Validate(target, generic)
	if err != nil {
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, err.Error(), err)
	}
	if verdict != kdoc.VerdictValid || len(issues) > 0 {
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, fmt.Sprintf("%s failed validation: %s", entryPath, issues[0].Message), nil, issues...)
	}
	if err := json.Unmarshal(rawBytes, out); err != nil {
		return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, entryPath, fmt.Sprintf("decode %s failed", entryPath), err)
	}
	return nil
}

func verifyBlobEntryMatch(blobs map[string]FileEntry, blobPath, expectedSHA string, expectedBytes int64) error {
	fe, ok := blobs[blobPath]
	if !ok {
		return newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, fmt.Sprintf("missing referenced blob %s", blobPath), nil)
	}
	if fe.SHA256 != expectedSHA || fe.Bytes != expectedBytes {
		return newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, blobPath, fmt.Sprintf("blob %s metadata mismatch", blobPath), nil)
	}
	return nil
}

func classifyZipReadErr(entryPath string, err error, isAsset bool) error {
	if errors.Is(err, transfer.ErrZipExpansionTooLarge) {
		return newPackageError(ErrCodeTransferLimit, ErrLimitExceeded, entryPath, "zip entry exceeds max expansion ratio", err)
	}
	if errors.Is(err, transfer.ErrZipEntryTooLarge) {
		if isAsset {
			return newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, entryPath, "asset exceeds max size limit", err)
		}
		return newPackageError(ErrCodeValidationFailed, ErrValidationFailed, entryPath, "entry exceeds max size limit", err)
	}
	return newPackageError(ErrCodeInvalidStructure, ErrInvalidStructure, entryPath, "failed to read zip entry", err)
}

func asWholeNumber(v any) (int64, bool) {
	f, ok := v.(float64)
	if !ok {
		return 0, false
	}
	if f != float64(int64(f)) {
		return 0, false
	}
	return int64(f), true
}

func isSafeArchivePath(p string) bool {
	if p == "" || strings.HasPrefix(p, "/") || strings.Contains(p, "\\") || strings.HasSuffix(p, "/") {
		return false
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "" || seg == "." || seg == ".." || !safeSegmentRegexp.MatchString(seg) {
			return false
		}
	}
	return true
}

type packagePathKind int

const (
	pathKindSpace packagePathKind = iota + 1
	pathKindDocument
	pathKindVariant
	pathKindAssets
	pathKindDrawings
	pathKindSnippets
	pathKindFiles
	pathKindBoards
	pathKindBlob
)

func classifyPackagePath(p string) (packagePathKind, bool) {
	switch p {
	case "space.json":
		return pathKindSpace, true
	case "resources/assets.json":
		return pathKindAssets, true
	case "resources/drawings.json":
		return pathKindDrawings, true
	case "resources/snippets.json":
		return pathKindSnippets, true
	case "resources/files.json":
		return pathKindFiles, true
	case "resources/boards.json":
		return pathKindBoards, true
	}
	if strings.HasPrefix(p, "blobs/") {
		sha := strings.TrimPrefix(p, "blobs/")
		if sha256HexPattern.MatchString(sha) {
			return pathKindBlob, true
		}
		return 0, false
	}
	if strings.HasPrefix(p, "documents/") {
		parts := strings.Split(p, "/")
		if len(parts) == 3 && idPattern.MatchString(parts[1]) && parts[2] == "document.json" {
			return pathKindDocument, true
		}
		if len(parts) == 4 && idPattern.MatchString(parts[1]) && parts[2] == "variants" && strings.HasSuffix(parts[3], ".json") {
			loc := strings.TrimSuffix(parts[3], ".json")
			if localePattern.MatchString(loc) {
				return pathKindVariant, true
			}
		}
	}
	return 0, false
}

func parseDocumentIDFromDocPath(p string) string {
	parts := strings.Split(p, "/")
	if len(parts) >= 2 {
		return parts[1]
	}
	return ""
}

func parseVariantPath(p string) (string, string) {
	parts := strings.Split(p, "/")
	if len(parts) == 4 {
		return parts[1], strings.TrimSuffix(parts[3], ".json")
	}
	return "", ""
}
