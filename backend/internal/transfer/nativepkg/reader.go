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

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/pkgschema"
)

// ReadOptions configures size and safety guards for OpenArchive.
type ReadOptions struct {
	MaxExpansionRatio     int
	RatioThreshold        int64
	MaxFiles              int
	MaxDocuments          int
	MaxTreeDepth          int
	MaxAssetBytes         int64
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

// Archive represents a fully verified .dfpkg V1 archive whose blobs can be
// streamed on demand without buffering binary assets in memory.
type Archive struct {
	Manifest  Manifest
	Space     *SpaceSnapshot
	Documents []DocumentBundle
	Assets    []AssetEntry
	Drawings  []DrawingEntry
	Snippets  []SnippetEntry

	opts        ReadOptions
	zipEntries  map[string]*zip.File
	blobEntries map[string]FileEntry
	docsByID    map[string]DocumentBundle
}

// DocumentByID returns the parsed DocumentBundle for docID if present.
func (a *Archive) DocumentByID(docID string) (DocumentBundle, bool) {
	if a == nil {
		return DocumentBundle{}, false
	}
	b, ok := a.docsByID[docID]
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
	hasher := sha256.New()
	mw := io.MultiWriter(dst, hasher)
	written, err := transfer.CopyZipEntryBounded(mw, zf, a.opts.MaxAssetBytes, a.opts.MaxExpansionRatio, a.opts.RatioThreshold)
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
	if fv, ok := asWholeNumber(manifestMap["formatVersion"]); ok && fv > SupportedFormatVersion {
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

	jsonPayloads := make(map[string][]byte)
	blobEntries := make(map[string]FileEntry)
	for _, fe := range manifest.Files {
		zf := zipEntries[fe.Path]
		pathKind, _ := classifyPackagePath(fe.Path)

		if pathKind == pathKindBlob {
			hasher := sha256.New()
			written, err := transfer.CopyZipEntryBounded(hasher, zf, cfg.MaxAssetBytes, cfg.MaxExpansionRatio, cfg.RatioThreshold)
			if err != nil {
				return nil, classifyZipReadErr(fe.Path, err, true)
			}
			actualSHA := hex.EncodeToString(hasher.Sum(nil))
			declaredBlobSHA := strings.TrimPrefix(fe.Path, "blobs/")
			if written != fe.Bytes || actualSHA != fe.SHA256 || actualSHA != declaredBlobSHA {
				return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, fe.Path, fmt.Sprintf("blob integrity check failed (bytes=%d/%d, sha=%s/%s)", written, fe.Bytes, actualSHA, fe.SHA256), nil)
			}
			blobEntries[fe.Path] = fe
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

		varMap := docVariantPaths[docID]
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

	referencedBlobs := make(map[string]bool)
	assetIDs := make(map[string]bool, len(assets))
	for _, a := range assets {
		assetIDs[a.OriginalID] = true
		if a.ByteSize > cfg.MaxAssetBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, a.BlobPath, fmt.Sprintf("asset %q exceeds max size %d", a.OriginalID, cfg.MaxAssetBytes), nil)
		}
		fe, ok := blobEntries[a.BlobPath]
		if !ok {
			return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, a.BlobPath, fmt.Sprintf("asset %q missing blob %s", a.OriginalID, a.BlobPath), nil)
		}
		if fe.SHA256 != a.SHA256 || fe.Bytes != a.ByteSize {
			return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, a.BlobPath, fmt.Sprintf("asset %q metadata disagrees with blob entry", a.OriginalID), nil)
		}
		referencedBlobs[a.BlobPath] = true
	}

	if spaceSnapshot != nil && spaceSnapshot.Space.CoverImageAssetID != nil {
		if !assetIDs[*spaceSnapshot.Space.CoverImageAssetID] {
			return nil, newPackageError(ErrCodeValidationFailed, ErrValidationFailed, "space.json", fmt.Sprintf("coverImageAssetId %q missing from resources/assets.json", *spaceSnapshot.Space.CoverImageAssetID), nil)
		}
	}

	for _, d := range drawings {
		if d.SchemaBytes > cfg.MaxDrawingSchemaBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, d.SchemaBlobPath, fmt.Sprintf("drawing %q schema exceeds max size %d", d.OriginalID, cfg.MaxDrawingSchemaBytes), nil)
		}
		if d.SVGBytes > cfg.MaxDrawingSVGBytes {
			return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, d.SVGBlobPath, fmt.Sprintf("drawing %q svg exceeds max size %d", d.OriginalID, cfg.MaxDrawingSVGBytes), nil)
		}
		if err := verifyBlobEntryMatch(blobEntries, d.SchemaBlobPath, d.SchemaSHA256, d.SchemaBytes); err != nil {
			return nil, err
		}
		if err := verifyBlobEntryMatch(blobEntries, d.SVGBlobPath, d.SVGSHA256, d.SVGBytes); err != nil {
			return nil, err
		}
		referencedBlobs[d.SchemaBlobPath] = true
		referencedBlobs[d.SVGBlobPath] = true
		if d.PNGBlobPath != nil && d.PNGSHA256 != nil && d.PNGBytes != nil {
			if *d.PNGBytes > cfg.MaxDrawingPNGBytes {
				return nil, newPackageError(ErrCodeAssetTooLarge, ErrAssetTooLarge, *d.PNGBlobPath, fmt.Sprintf("drawing %q png exceeds max size %d", d.OriginalID, cfg.MaxDrawingPNGBytes), nil)
			}
			if err := verifyBlobEntryMatch(blobEntries, *d.PNGBlobPath, *d.PNGSHA256, *d.PNGBytes); err != nil {
				return nil, err
			}
			referencedBlobs[*d.PNGBlobPath] = true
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
		manifest.Stats.BlobCount != len(blobEntries) {
		return nil, newPackageError(ErrCodeIntegrityFailed, ErrIntegrityFailed, "manifest.json", "manifest.stats counts do not match archive contents", nil)
	}

	return &Archive{
		Manifest:    manifest,
		Space:       spaceSnapshot,
		Documents:   documents,
		Assets:      assets,
		Drawings:    drawings,
		Snippets:    snippets,
		opts:        cfg,
		zipEntries:  zipEntries,
		blobEntries: blobEntries,
		docsByID:    docsByID,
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
