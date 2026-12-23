package core

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"log/slog"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
)

// NativeImportMode selects whether CommitNativePackageImport creates a brand
// new Space or mounts nodes into an existing Space.
type NativeImportMode string

const (
	NativeImportModeExistingSpace NativeImportMode = "existing_space"
	NativeImportModeNewSpace      NativeImportMode = "new_space"
)

var (
	ErrImportForbidden                = errors.New("import caller lacks required privilege")
	ErrImportSnippetApprovalForbidden = errors.New("import requires Reviewer or Administrator to auto-approve missing snippets")
	ErrImportTreeDepthExceeded        = errors.New("import target depth exceeds limit")
	ErrImportInvalidPackageKind       = errors.New("native package kind is invalid for target")
	ErrImportPreviewExpired           = errors.New("import preview expired")
)

// SnippetApprovalError reports missing snippets that an Editor attempted to
// import without inline_expand fallback.
type SnippetApprovalError struct {
	Missing []coreapi.NativePackageMissingSnippet
}

func (e *SnippetApprovalError) Error() string {
	return ErrImportSnippetApprovalForbidden.Error()
}

func (e *SnippetApprovalError) Unwrap() error {
	return ErrImportSnippetApprovalForbidden
}

// NativeImportCommitInput drives CommitNativePackageImport for Worker batch
// jobs and synchronous Core Space single-document native imports.
type NativeImportCommitInput struct {
	Mode                NativeImportMode
	OrganizationID      string
	ProjectID           string
	SpaceID             string
	ActorID             string
	ParentNodeID        string
	Position            *int
	AssetFolderID       string
	SpaceNameOverride   *string
	SpaceSlugOverride   *string
	SnippetFallbackMode string // "" | "strict" | "inline_expand"
	Archive             *nativepkg.Archive
	PreviewWarnings     []coreapi.ImportWarning

	VerifyFence       func(ctx context.Context, tx pgx.Tx) error
	OnPrepareProgress func(done, total int)
	OnProgress        func(ctx context.Context, documentsCreated int) error
	BeforeCommitTx    func(ctx context.Context, tx pgx.Tx) error
	OnCommitTx        func(ctx context.Context, tx pgx.Tx, res NativeImportCommitResult) error
}

// NativeImportCommitResult records atomic import metrics and warnings.
type NativeImportCommitResult struct {
	CreatedSpaceID     string
	CreatedDocumentID  string
	CreatedDocKind     string
	CreatedDocSlug     string
	CreatedDocTitle    string
	CreatedDocLocale   string
	CreatedDocPosition int
	CreatedDocVersion  string
	FoldersCreated     int
	DocumentsCreated   int
	VariantsCreated    int
	FilesCreated       int
	BoardsCreated      int
	AssetsUploaded     int
	AssetsReused       int
	DrawingsCreated    int
	DrawingsReused     int
	SnippetsCreated    int
	SnippetsReused     int
	LinksResolved      int
	LinksUnresolved    int
	Warnings           []coreapi.ImportWarning
}

type stagedNativeAsset struct {
	Entry      nativepkg.AssetEntry
	AssetID    string
	MediaType  string
	ByteSize   int64
	ObjectKey  string
	FolderName *string
}

type stagedNativeDrawing struct {
	Ref       nativepkg.DrawingRef
	Validated validatedNativeDrawing
	DrawingID string
	SchemaKey string
	SVGKey    string
	PNGKey    string
}

type stagedNativeFileDoc struct {
	Entry            nativepkg.FileDocumentEntry
	DocID            string
	ObjectKey        string
	OriginalFilename string
	Extension        string
	ByteSize         int64
	MediaType        string
}

func prepareImportedFileBlob(filePath, originalFilename, rawExt string, written int64, policy fileUploadPolicy) (safeName, safeExt string, inspection filePreviewInspection, blocked bool) {
	safeName = sanitizeOriginalFilename(originalFilename)
	rawExt = strings.TrimSpace(rawExt)
	if policy.isBlockedExtension(originalFilename) || policy.isBlockedExtension(safeName) || (rawExt != "" && policy.isBlockedExtension("file"+rawExt)) {
		return safeName, "", filePreviewInspection{}, true
	}
	safeExt = normalizedFileExtension(safeName)
	if safeExt == "" && rawExt != "" {
		safeExt = normalizedFileExtension("file" + rawExt)
	}
	inspection = inspectUploadedFilePreview(filePath, safeExt, written)
	return safeName, safeExt, inspection, false
}

type stagedNativeBoardDoc struct {
	Entry          nativepkg.BoardDocumentEntry
	DocID          string
	DrawingID      string
	DraftSchemaKey string
	DraftSVGKey    string
	SchemaKey      string
	SVGKey         string
	PNGKey         string
	WidthPx        int
	HeightPx       int
	ExtractedText  string
	SchemaBytes    []byte
	SVGBytes       []byte
	PNGBytes       []byte
	HasPNG         bool
}

type preparedNativeBlobs struct {
	Assets         []stagedNativeAsset
	Drawings       []stagedNativeDrawing
	Files          map[string]stagedNativeFileDoc
	Boards         map[string]stagedNativeBoardDoc
	UploadedKeys   []string
	CleanupEntries []func()
}

func (p *preparedNativeBlobs) rollback() {
	for _, fn := range p.CleanupEntries {
		fn()
	}
	p.CleanupEntries = nil
}

// prepareNativeBlobsOutOfTx deduplicates against existing Project Assets &
// Drawings and uploads ONLY new binary blobs to ObjectStore outside any DB tx.
func prepareNativeBlobsOutOfTx(
	ctx context.Context,
	pool *pgxpool.Pool,
	store ObjectStore,
	projectID string,
	arch *nativepkg.Archive,
	assets []nativepkg.AssetEntry,
	drawings []nativepkg.DrawingEntry,
	docIDMap map[string]string,
	checkCover bool,
	idAllocator func(key, prefix string) string,
	onProgress func(done, total int),
) (*preparedNativeBlobs, error) {
	out := &preparedNativeBlobs{
		Files:  make(map[string]stagedNativeFileDoc, len(arch.Files)),
		Boards: make(map[string]stagedNativeBoardDoc, len(arch.Boards)),
	}
	if len(assets) == 0 && len(drawings) == 0 && len(arch.Files) == 0 && len(arch.Boards) == 0 {
		return out, nil
	}
	assetDedup, err := findNativeAssetDedups(ctx, pool, projectID, assets)
	if err != nil {
		return nil, err
	}
	drawingDedup, err := findNativeDrawingDedups(ctx, pool, projectID, drawings)
	if err != nil {
		return nil, err
	}
	filteredArch := *arch
	filteredArch.Assets = assets
	filteredArch.Drawings = drawings
	validatedDrawings, valErr := validateNativePackageAssetsAndDrawings(&filteredArch, checkCover, drawingDedup.DrawingMap)
	if valErr != nil {
		return nil, fmt.Errorf("%w: %v", ErrImportBodyInvalid, valErr)
	}

	registerCleanup := func(key string) {
		if store == nil || key == "" {
			return
		}
		out.CleanupEntries = append(out.CleanupEntries, func() {
			if pool != nil {
				checkCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				var referenced bool
				qErr := pool.QueryRow(checkCtx, `SELECT EXISTS(SELECT 1 FROM asset_versions WHERE object_key=$1)
 OR EXISTS(SELECT 1 FROM drawing_revisions WHERE schema_object_key=$1 OR svg_object_key=$1 OR png_object_key=$1)
 OR EXISTS(SELECT 1 FROM document_file_versions WHERE object_key=$1)
 OR EXISTS(SELECT 1 FROM document_board_states WHERE draft_schema_object_key=$1 OR draft_svg_object_key=$1)`, key).Scan(&referenced)
				cancel()
				if qErr != nil {
					slog.Default().Warn("failed checking native import object reference during rollback; preserving object",
						"key", key, "error", qErr.Error())
					return
				}
				if referenced {
					return
				}
			}
			delCtx, delCancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer delCancel()
			if delErr := store.Delete(delCtx, key); delErr != nil {
				slog.Default().Error("failed cleaning up orphaned native import object",
					"key", key, "error", delErr.Error())
			}
		})
	}

	totalPrepare := len(assets) + len(drawings)
	donePrepare := 0
	reportPrepare := func() {
		donePrepare++
		if onProgress != nil && totalPrepare > 0 {
			onProgress(donePrepare, totalPrepare)
		}
	}
	seenNewAssetSHA := make(map[string]bool)
	for _, a := range assets {
		if _, hit := assetDedup.ExistingBySHA[a.SHA256]; hit || seenNewAssetSHA[a.SHA256] {
			reportPrepare()
			continue
		}
		seenNewAssetSHA[a.SHA256] = true
		if store == nil {
			return nil, ErrImportImageStorage
		}
		data, readErr := arch.ReadBlobBytes(a.SHA256)
		if readErr != nil {
			return nil, readErr
		}
		if int64(len(data)) > MaxImportImageBytes {
			return nil, fmt.Errorf("%w: asset %s exceeds byte limit", ErrImportBodyInvalid, a.OriginalID)
		}
		assetID := idAllocator("native-asset-"+a.SHA256, "a")
		mediaType := normalizeTransferMediaType(a.MediaType)
		key := importAssetObjectKey(store, projectID, assetID, 1, a.SHA256)
		if putErr := store.Put(ctx, key, data, mediaType); putErr != nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		registerCleanup(key)
		out.UploadedKeys = append(out.UploadedKeys, key)
		out.Assets = append(out.Assets, stagedNativeAsset{
			Entry:      a,
			AssetID:    assetID,
			MediaType:  mediaType,
			ByteSize:   int64(len(data)),
			ObjectKey:  key,
			FolderName: a.FolderName,
		})
		reportPrepare()
	}

	seenDrawing := make(map[nativepkg.DrawingRef]bool)
	for _, d := range drawings {
		ref := nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}
		if _, hit := drawingDedup.DrawingMap[ref]; hit || seenDrawing[ref] {
			reportPrepare()
			continue
		}
		seenDrawing[ref] = true
		vd, ok := validatedDrawings[ref]
		if !ok {
			reportPrepare()
			continue
		}
		if store == nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		drawingID := idAllocator("native-drawing-"+d.OriginalID+":"+fmt.Sprintf("%d", d.Version), "drw")
		pngSHA := ""
		if d.PNGSHA256 != nil {
			pngSHA = *d.PNGSHA256
		}
		relSchema, relSVG, relPNG := drawingObjectKeys(projectID, drawingID, 1, d.SchemaSHA256, d.SVGSHA256, pngSHA, vd.HasPNG)
		schemaKey := store.Key(relSchema)
		svgKey := store.Key(relSVG)
		pngKey := ""
		if vd.HasPNG {
			pngKey = store.Key(relPNG)
		}

		if err := store.Put(ctx, schemaKey, vd.SchemaBytes, "application/json"); err != nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		registerCleanup(schemaKey)
		out.UploadedKeys = append(out.UploadedKeys, schemaKey)

		if err := store.Put(ctx, svgKey, vd.SVGBytes, "image/svg+xml"); err != nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		registerCleanup(svgKey)
		out.UploadedKeys = append(out.UploadedKeys, svgKey)

		if vd.HasPNG {
			if err := store.Put(ctx, pngKey, vd.PNGBytes, "image/png"); err != nil {
				out.rollback()
				return nil, ErrImportImageStorage
			}
			registerCleanup(pngKey)
			out.UploadedKeys = append(out.UploadedKeys, pngKey)
		}

		out.Drawings = append(out.Drawings, stagedNativeDrawing{
			Ref:       ref,
			Validated: vd,
			DrawingID: drawingID,
			SchemaKey: schemaKey,
			SVGKey:    svgKey,
			PNGKey:    pngKey,
		})
		reportPrepare()
	}

	// Stream v2 file documents out of tx via temporary file (zero 100 MiB heap buffer).
	filePolicy := loadFileUploadPolicyFromEnv()
	for _, f := range arch.Files {
		newDocID := docIDMap[f.DocumentID]
		if newDocID == "" {
			continue
		}
		if store == nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		if filePolicy.isBlockedExtension(f.OriginalFilename) || filePolicy.isBlockedExtension(sanitizeOriginalFilename(f.OriginalFilename)) || (strings.TrimSpace(f.Extension) != "" && filePolicy.isBlockedExtension("file"+strings.TrimSpace(f.Extension))) || f.ByteSize > filePolicy.maxBytes {
			out.rollback()
			return nil, fmt.Errorf("%w: file %s violates upload policy", ErrImportBodyInvalid, f.DocumentID)
		}
		tmpFile, tmpErr := os.CreateTemp("", "docfabric-native-file-*.bin")
		if tmpErr != nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		tmpPath := tmpFile.Name()
		written, copyErr := arch.CopyBlob(tmpFile, f.SHA256)
		closeErr := tmpFile.Close()
		if copyErr != nil || closeErr != nil || written != f.ByteSize {
			_ = os.Remove(tmpPath)
			out.rollback()
			if copyErr != nil {
				return nil, copyErr
			}
			return nil, ErrImportImageStorage
		}
		safeName, safeExt, inspection, blocked := prepareImportedFileBlob(tmpPath, f.OriginalFilename, f.Extension, written, filePolicy)
		if blocked {
			_ = os.Remove(tmpPath)
			out.rollback()
			return nil, fmt.Errorf("%w: file %s violates upload policy", ErrImportBodyInvalid, f.DocumentID)
		}
		objKey := store.Key(fileStorageObjectKey(projectID, newDocID, 1))
		mediaType := inspection.mediaType
		putErr := storage.PutFile(ctx, store, objKey, tmpPath, written, f.SHA256, mediaType)
		_ = os.Remove(tmpPath)
		if putErr != nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		registerCleanup(objKey)
		out.UploadedKeys = append(out.UploadedKeys, objKey)
		out.Files[f.DocumentID] = stagedNativeFileDoc{
			Entry:            f,
			DocID:            newDocID,
			ObjectKey:        objKey,
			OriginalFilename: safeName,
			Extension:        safeExt,
			ByteSize:         written,
			MediaType:        mediaType,
		}
	}

	// Validate & upload v2 standalone board draft + v1 snapshot artifacts out of tx.
	for _, b := range arch.Boards {
		newDocID := docIDMap[b.DocumentID]
		if newDocID == "" {
			continue
		}
		if store == nil {
			out.rollback()
			return nil, ErrImportImageStorage
		}
		if b.WidthPx < 1 || b.WidthPx > maxDrawingDimensionPx || b.HeightPx < 1 || b.HeightPx > maxDrawingDimensionPx {
			out.rollback()
			return nil, fmt.Errorf("%w: board %s dimensions out of range", ErrImportBodyInvalid, b.DocumentID)
		}
		schemaBytes, sErr := arch.ReadBlobBytes(b.SchemaSHA256)
		if sErr != nil || int64(len(schemaBytes)) > maxDrawingSchemaBytes {
			out.rollback()
			return nil, fmt.Errorf("%w: board %s schema invalid", ErrImportBodyInvalid, b.DocumentID)
		}
		schemaObj, vErr := transfer.ValidateDrawingSchema(string(schemaBytes))
		if vErr != nil {
			out.rollback()
			return nil, fmt.Errorf("%w: board %s schema invalid: %v", ErrImportBodyInvalid, b.DocumentID, vErr)
		}
		svgBytes, svErr := arch.ReadBlobBytes(b.SVGSHA256)
		if svErr != nil || int64(len(svgBytes)) > maxDrawingSvgBytes {
			out.rollback()
			return nil, fmt.Errorf("%w: board %s svg invalid", ErrImportBodyInvalid, b.DocumentID)
		}
		if err := transfer.ValidateDrawingSVG(svgBytes); err != nil {
			out.rollback()
			return nil, fmt.Errorf("%w: board %s svg invalid: %v", ErrImportBodyInvalid, b.DocumentID, err)
		}
		var (
			pngBytes []byte
			hasPNG   bool
			pngSHA   string
		)
		if b.PNGSHA256 != nil && *b.PNGSHA256 != "" {
			pngBytes, err = arch.ReadBlobBytes(*b.PNGSHA256)
			if err != nil || int64(len(pngBytes)) > maxDrawingPngBytes || !bytes.HasPrefix(pngBytes, pngMagicHeader) {
				out.rollback()
				return nil, fmt.Errorf("%w: board %s png invalid", ErrImportBodyInvalid, b.DocumentID)
			}
			cfg, pErr := png.DecodeConfig(bytes.NewReader(pngBytes))
			if pErr != nil || cfg.Width < 1 || cfg.Height < 1 {
				out.rollback()
				return nil, fmt.Errorf("%w: board %s png corrupt", ErrImportBodyInvalid, b.DocumentID)
			}
			hasPNG = true
			pngSHA = *b.PNGSHA256
		}
		extracted := transfer.ExtractDrawingText(schemaObj)
		if b.ExtractedText != nil && strings.TrimSpace(*b.ExtractedText) != "" && utf8.RuneCountInString(*b.ExtractedText) <= 32768 {
			extracted = *b.ExtractedText
		}
		drawingID := idAllocator("native-board-drawing-"+b.DocumentID, "drw")
		relDraftSchema, relDraftSVG := boardDraftObjectKeys(projectID, newDocID, b.SchemaSHA256, b.SVGSHA256)
		draftSchemaKey := store.Key(relDraftSchema)
		draftSVGKey := store.Key(relDraftSVG)
		relSchema, relSVG, relPNG := drawingObjectKeys(projectID, drawingID, 1, b.SchemaSHA256, b.SVGSHA256, pngSHA, hasPNG)
		schemaKey := store.Key(relSchema)
		svgKey := store.Key(relSVG)
		pngKey := ""
		if hasPNG {
			pngKey = store.Key(relPNG)
		}
		uploadOne := func(key string, data []byte, mt string) error {
			if err := store.Put(ctx, key, data, mt); err != nil {
				return ErrImportImageStorage
			}
			registerCleanup(key)
			out.UploadedKeys = append(out.UploadedKeys, key)
			return nil
		}
		if err := uploadOne(draftSchemaKey, schemaBytes, "application/json"); err != nil {
			out.rollback()
			return nil, err
		}
		if err := uploadOne(draftSVGKey, svgBytes, "image/svg+xml"); err != nil {
			out.rollback()
			return nil, err
		}
		if err := uploadOne(schemaKey, schemaBytes, "application/json"); err != nil {
			out.rollback()
			return nil, err
		}
		if err := uploadOne(svgKey, svgBytes, "image/svg+xml"); err != nil {
			out.rollback()
			return nil, err
		}
		if hasPNG {
			if err := uploadOne(pngKey, pngBytes, "image/png"); err != nil {
				out.rollback()
				return nil, err
			}
		}
		out.Boards[b.DocumentID] = stagedNativeBoardDoc{
			Entry:          b,
			DocID:          newDocID,
			DrawingID:      drawingID,
			DraftSchemaKey: draftSchemaKey,
			DraftSVGKey:    draftSVGKey,
			SchemaKey:      schemaKey,
			SVGKey:         svgKey,
			PNGKey:         pngKey,
			WidthPx:        b.WidthPx,
			HeightPx:       b.HeightPx,
			ExtractedText:  extracted,
			SchemaBytes:    schemaBytes,
			SVGBytes:       svgBytes,
			PNGBytes:       pngBytes,
			HasPNG:         hasPNG,
		}
	}
	return out, nil
}

type nativeResourcePersistResult struct {
	AssetIDMap       map[string]string
	DrawingMap       map[nativepkg.DrawingRef]nativepkg.DrawingRef
	SnippetMap       map[nativepkg.SnippetRef]nativepkg.SnippetRef
	MissingSnippets  []nativepkg.SnippetEntry
	UsedObjectKeys   map[string]bool
	AssetsUploaded   int
	AssetsReused     int
	DrawingsCreated  int
	DrawingsReused   int
	SnippetsCreated  int
	SnippetsReused   int
	Warnings         []coreapi.ImportWarning
	ExternalRefCache nativeExternalRefLookup
}

// persistNativeResourcesAndSnippetsTx re-checks dedup inside tx, inserts only
// truly missing Assets/Folders/Drawings/Snippets, and returns all remap tables.
func persistNativeResourcesAndSnippetsTx(
	ctx context.Context,
	tx pgx.Tx,
	projectID string,
	actorID string,
	projectRole string,
	explicitAssetFolderID *string,
	fallbackMode string,
	arch *nativepkg.Archive,
	pkgAssets []nativepkg.AssetEntry,
	pkgDrawings []nativepkg.DrawingEntry,
	pkgSnippets []nativepkg.SnippetEntry,
	stagedAssets []stagedNativeAsset,
	stagedDrawings []stagedNativeDrawing,
	pkgDocIDs map[string]bool,
	docIDMap map[string]string,
	assetUploadFn func(ctx context.Context, a stagedNativeAsset) error,
	drawingUploadFn func(ctx context.Context, d stagedNativeDrawing) error,
) (nativeResourcePersistResult, error) {
	out := nativeResourcePersistResult{
		UsedObjectKeys: make(map[string]bool),
	}

	// 1. Assets (dedup inside tx, then insert missing with folder resolution).
	assetDedup, err := findNativeAssetDedups(ctx, tx, projectID, pkgAssets)
	if err != nil {
		return out, err
	}
	out.AssetIDMap = assetDedup.AssetIDMap
	stagedBySHA := make(map[string]stagedNativeAsset, len(stagedAssets))
	for _, sa := range stagedAssets {
		stagedBySHA[sa.Entry.SHA256] = sa
	}
	folderByLower := make(map[string]string)
	createdAssetBySHA := make(map[string]string)

	for _, a := range pkgAssets {
		if existingID, ok := assetDedup.AssetIDMap[a.OriginalID]; ok && existingID != "" {
			out.AssetsReused++
			appendNativeWarning(&out.Warnings, coreapi.ImportWarningImageDeduplicated,
				fmt.Sprintf("asset %q matches existing Asset %s and was reused", a.Name, existingID), a.Name)
			continue
		}
		if batchID, ok := createdAssetBySHA[a.SHA256]; ok {
			out.AssetIDMap[a.OriginalID] = batchID
			out.AssetsReused++
			continue
		}
		sa, ok := stagedBySHA[a.SHA256]
		if !ok {
			return out, fmt.Errorf("missing staged asset for sha %s", a.SHA256)
		}
		if assetUploadFn != nil {
			if err := assetUploadFn(ctx, sa); err != nil {
				return out, err
			}
		}

		destFolderID := explicitAssetFolderID
		if destFolderID == nil && sa.FolderName != nil {
			trimmedFolder := strings.TrimSpace(*sa.FolderName)
			if trimmedFolder != "" && utf8.RuneCountInString(trimmedFolder) <= 120 {
				lowerKey := strings.ToLower(trimmedFolder)
				if cachedID, hit := folderByLower[lowerKey]; hit {
					destFolderID = &cachedID
				} else {
					var existingFolderID string
					fErr := tx.QueryRow(ctx, `SELECT id FROM asset_folders WHERE project_id=$1 AND lower(name)=lower($2) LIMIT 1`, projectID, trimmedFolder).Scan(&existingFolderID)
					if fErr == nil {
						folderByLower[lowerKey] = existingFolderID
						destFolderID = &existingFolderID
					} else if errors.Is(fErr, pgx.ErrNoRows) {
						newFolderID := newEntityID("af")
						if actorID != "" {
							if _, opErr := tx.Exec(ctx, `SELECT set_config('docfabric.operation','asset-folder-create',true)`); opErr != nil {
								return out, opErr
							}
						}
						if _, insErr := tx.Exec(ctx, `INSERT INTO asset_folders(id, project_id, name, metadata_version)
 VALUES($1,$2,$3,$4)`, newFolderID, projectID, trimmedFolder, randomSecretToken()); insErr != nil {
							return out, insErr
						}
						folderByLower[lowerKey] = newFolderID
						destFolderID = &newFolderID
					} else {
						return out, fErr
					}
				}
			}
		}

		name := strings.TrimSpace(sa.Entry.Name)
		if name == "" {
			name = "imported-asset"
		}
		if utf8.RuneCountInString(name) > 200 {
			name = string([]rune(name)[:200])
		}
		altText := ""
		if sa.Entry.DefaultAltText != nil {
			altText = *sa.Entry.DefaultAltText
			if utf8.RuneCountInString(altText) > 2000 {
				altText = string([]rune(altText)[:2000])
			}
		}

		if actorID != "" {
			if _, opErr := tx.Exec(ctx, `SELECT set_config('docfabric.operation','asset-create',true)`); opErr != nil {
				return out, opErr
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO assets(id, project_id, name, default_alt_text, metadata_version, folder_id)
 VALUES($1,$2,$3,$4,$5,$6)`,
			sa.AssetID, projectID, name, altText, randomSecretToken(), destFolderID); err != nil {
			return out, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO asset_versions(asset_id, version, object_key, media_type, byte_size, sha256)
 VALUES($1,1,$2,$3,$4,$5)`,
			sa.AssetID, sa.ObjectKey, sa.MediaType, sa.ByteSize, sa.Entry.SHA256); err != nil {
			return out, err
		}
		out.UsedObjectKeys[sa.ObjectKey] = true
		createdAssetBySHA[a.SHA256] = sa.AssetID
		out.AssetIDMap[a.OriginalID] = sa.AssetID
		out.AssetsUploaded++
	}

	// 2. Drawings (dedup inside tx, insert missing v1).
	drawingDedup, err := findNativeDrawingDedups(ctx, tx, projectID, pkgDrawings)
	if err != nil {
		return out, err
	}
	out.DrawingMap = drawingDedup.DrawingMap
	stagedDrawingByRef := make(map[nativepkg.DrawingRef]stagedNativeDrawing, len(stagedDrawings))
	for _, sd := range stagedDrawings {
		stagedDrawingByRef[sd.Ref] = sd
	}
	createdDrawingByRef := make(map[nativepkg.DrawingRef]nativepkg.DrawingRef)

	var actorPtr *string
	if strings.TrimSpace(actorID) != "" {
		actorPtr = &actorID
	}

	for _, d := range pkgDrawings {
		ref := nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}
		if _, ok := out.DrawingMap[ref]; ok {
			out.DrawingsReused++
			continue
		}
		if mapped, ok := createdDrawingByRef[ref]; ok {
			out.DrawingMap[ref] = mapped
			out.DrawingsReused++
			continue
		}
		sd, ok := stagedDrawingByRef[ref]
		if !ok {
			return out, fmt.Errorf("missing staged drawing %s@%d", d.OriginalID, d.Version)
		}
		if drawingUploadFn != nil {
			if err := drawingUploadFn(ctx, sd); err != nil {
				return out, err
			}
		}

		if _, err := tx.Exec(ctx, `INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
 VALUES($1,$2,$3,1,$4)`, sd.DrawingID, projectID, sd.Validated.Title, actorPtr); err != nil {
			return out, err
		}
		var pngKeyPtr, pngSHAPtr *string
		var pngBytesPtr *int64
		if sd.Validated.HasPNG {
			pngKeyPtr = &sd.PNGKey
			if sd.Validated.Entry.PNGSHA256 != nil {
				pngSHAPtr = sd.Validated.Entry.PNGSHA256
			}
			sz := int64(len(sd.Validated.PNGBytes))
			pngBytesPtr = &sz
		}
		if _, err := tx.Exec(ctx, `INSERT INTO drawing_revisions(
 drawing_id, version, project_id,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 png_object_key, png_sha256, png_byte_size,
 width_px, height_px, extracted_text, created_by_user_id)
 VALUES($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
			sd.DrawingID, projectID,
			sd.SchemaKey, sd.Validated.Entry.SchemaSHA256, int64(len(sd.Validated.SchemaBytes)),
			sd.SVGKey, sd.Validated.Entry.SVGSHA256, int64(len(sd.Validated.SVGBytes)),
			pngKeyPtr, pngSHAPtr, pngBytesPtr,
			sd.Validated.WidthPx, sd.Validated.HeightPx, sd.Validated.ExtractedText, actorPtr); err != nil {
			return out, err
		}
		out.UsedObjectKeys[sd.SchemaKey] = true
		out.UsedObjectKeys[sd.SVGKey] = true
		if sd.PNGKey != "" {
			out.UsedObjectKeys[sd.PNGKey] = true
		}
		mapped := nativepkg.DrawingRef{DrawingID: sd.DrawingID, Version: 1}
		createdDrawingByRef[ref] = mapped
		out.DrawingMap[ref] = mapped
		out.DrawingsCreated++
	}

	// Scan external references once across all documents + snippets.
	bodies := make([]map[string]any, 0, len(arch.Documents)+len(pkgSnippets))
	for _, doc := range arch.Documents {
		for _, v := range doc.Variants {
			bodies = append(bodies, v.Body)
		}
	}
	for _, sn := range pkgSnippets {
		for _, sv := range sn.Variants {
			bodies = append(bodies, sv.Body)
		}
	}
	extRefs, err := scanNativeExternalRefs(ctx, tx, projectID, actorID, pkgDocIDs, bodies)
	if err != nil {
		return out, err
	}
	out.ExternalRefCache = extRefs

	// 3. Snippets (dedup inside tx -> auto-create & approve or prepare inline_expand).
	snippetDedup, err := resolveNativeSnippets(ctx, tx, projectID, pkgSnippets)
	if err != nil {
		return out, err
	}
	out.SnippetMap = snippetDedup.SnippetMap
	out.MissingSnippets = snippetDedup.Missing
	out.SnippetsReused = snippetDedup.Reused

	if len(snippetDedup.Missing) > 0 {
		if !canApproveSnippets(projectRole) {
			if fallbackMode != "inline_expand" {
				return out, &SnippetApprovalError{Missing: toMissingSnippetsAPI(snippetDedup.Missing)}
			}
			// Caller is Editor with inline_expand: do not create snippets; leave out of
			// SnippetMap so RemapKDocBody expands missing snippetRefs inline.
		} else {
			orderedMissing := topoSortMissingSnippets(snippetDedup.Missing)
			for _, sn := range orderedMissing {
				origRef := nativepkg.SnippetRef{SnippetID: sn.OriginalID, Revision: sn.Revision}
				newSnippetID := newEntityID("snp")
				name := strings.TrimSpace(sn.Name)
				if name == "" {
					name = sn.OriginalID
				}
				if actorID != "" {
					if _, opErr := tx.Exec(ctx, `SELECT set_config('docfabric.operation','snippet-create',true)`); opErr != nil {
						return out, opErr
					}
				}
				if _, err := tx.Exec(ctx, `INSERT INTO snippets(id, project_id, name, lifecycle, metadata_version)
 VALUES($1,$2,$3,'active',$4)`, newSnippetID, projectID, name, randomSecretToken()); err != nil {
					return out, err
				}

				remappedVariants := make(map[string][]byte, len(sn.Variants))
				seenSnipLocales := make(map[string]bool, len(sn.Variants))
				for _, sv := range sn.Variants {
					normLoc := normalizeLocale(sv.Locale)
					locKey := strings.ToLower(normLoc)
					if seenSnipLocales[locKey] {
						return out, fmt.Errorf("%w: duplicate normalized locale %q in snippet %s", ErrImportBodyInvalid, normLoc, sn.OriginalID)
					}
					seenSnipLocales[locKey] = true
					remapped, remapRes, rErr := nativepkg.RemapKDocBody(sv.Body, nativepkg.RemapOptions{
						DocumentIDMap:          docIDMap,
						AssetIDMap:             out.AssetIDMap,
						DrawingMap:             out.DrawingMap,
						SnippetMap:             out.SnippetMap,
						ExpandSnippets:         false,
						ReadableExternalDocIDs: extRefs.ReadableDocIDs,
						KnownAPIDefinitionIDs:  extRefs.KnownAPIs,
						KnownUserIDs:           extRefs.KnownUsers,
					})
					if rErr != nil {
						return out, fmt.Errorf("%w: snippet %s (%v)", ErrImportBodyInvalid, sn.OriginalID, rErr)
					}
					for _, rw := range remapRes.Warnings {
						appendNativeWarning(&out.Warnings, source.ToCoreAPIImportWarningCode(rw.Code), rw.Message, "resources/snippets.json")
					}
					if err := verifyUnresolvedSnippetRefsTx(ctx, tx, projectID, normLoc, remapRes.UnresolvedSnippets); err != nil {
						return out, fmt.Errorf("%w: snippet %s (%v)", ErrImportBodyInvalid, sn.OriginalID, err)
					}
					if valErr := transfer.ValidateKDocBody(remapped); valErr != nil {
						return out, fmt.Errorf("%w: snippet %s", ErrImportBodyInvalid, sn.OriginalID)
					}
					raw, mErr := json.Marshal(remapped)
					if mErr != nil {
						return out, mErr
					}
					remappedVariants[normLoc] = raw
				}

				// IMPORTANT: core_snippet_draft_basis requires approved snippet_revisions
				// to exist BEFORE snippet_working_copies references approved_revision=1.
				if actorID != "" {
					if _, opErr := tx.Exec(ctx, `SELECT set_config('docfabric.operation','snippet-approve',true)`); opErr != nil {
						return out, opErr
					}
				}
				for _, sv := range sn.Variants {
					normLoc := normalizeLocale(sv.Locale)
					raw := remappedVariants[normLoc]
					if _, err := tx.Exec(ctx, `INSERT INTO snippet_revisions(snippet_id, revision_no, locale, body, approved_at, approved_by)
 VALUES($1, 1, $2, $3::jsonb, clock_timestamp(), $4)`,
						newSnippetID, normLoc, raw, actorPtr); err != nil {
						return out, err
					}
				}
				for _, sv := range sn.Variants {
					normLoc := normalizeLocale(sv.Locale)
					raw := remappedVariants[normLoc]
					if _, err := tx.Exec(ctx, `INSERT INTO snippet_working_copies(snippet_id, locale, version, body, approved_revision)
 VALUES($1, $2, $3, $4::jsonb, 1)`,
						newSnippetID, normLoc, randomSecretToken(), raw); err != nil {
						return out, err
					}
				}
				out.SnippetMap[origRef] = nativepkg.SnippetRef{SnippetID: newSnippetID, Revision: 1}
				out.SnippetsCreated++
			}
		}
	}

	return out, nil
}

// topoSortMissingSnippets orders missing snippets so referenced snippet
// dependencies are created and approved before dependents.
func topoSortMissingSnippets(missing []nativepkg.SnippetEntry) []nativepkg.SnippetEntry {
	if len(missing) <= 1 {
		return missing
	}
	byRef := make(map[nativepkg.SnippetRef]nativepkg.SnippetEntry, len(missing))
	for _, m := range missing {
		byRef[nativepkg.SnippetRef{SnippetID: m.OriginalID, Revision: m.Revision}] = m
	}
	state := make(map[nativepkg.SnippetRef]int, len(missing)) // 0=unvisited,1=visiting,2=done
	ordered := make([]nativepkg.SnippetEntry, 0, len(missing))

	var visit func(ref nativepkg.SnippetRef)
	visit = func(ref nativepkg.SnippetRef) {
		if state[ref] != 0 {
			return
		}
		entry, ok := byRef[ref]
		if !ok {
			return
		}
		state[ref] = 1
		for _, v := range entry.Variants {
			refs := nativepkg.InspectReferences(v.Body)
			for _, dep := range refs.Snippets {
				if _, isMissing := byRef[dep]; isMissing {
					visit(dep)
				}
			}
		}
		state[ref] = 2
		ordered = append(ordered, entry)
	}
	for _, m := range missing {
		visit(nativepkg.SnippetRef{SnippetID: m.OriginalID, Revision: m.Revision})
	}
	return ordered
}

func buildSnippetExpansionMapForLocale(missing []nativepkg.SnippetEntry, targetLocale string) map[nativepkg.SnippetRef]map[string]any {
	if len(missing) == 0 {
		return nil
	}
	out := make(map[nativepkg.SnippetRef]map[string]any, len(missing))
	for _, sn := range missing {
		if len(sn.Variants) == 0 {
			continue
		}
		chosen := sn.Variants[0].Body
		for _, sv := range sn.Variants {
			if strings.EqualFold(normalizeLocale(sv.Locale), normalizeLocale(targetLocale)) {
				chosen = sv.Body
				break
			}
		}
		out[nativepkg.SnippetRef{SnippetID: sn.OriginalID, Revision: sn.Revision}] = chosen
	}
	return out
}

// CommitNativePackageImport executes the 3-phase All-or-Nothing transaction
// specified in spec §8 and ADR-074/ADR-078.
func CommitNativePackageImport(
	ctx context.Context,
	pool *pgxpool.Pool,
	store ObjectStore,
	in NativeImportCommitInput,
) (NativeImportCommitResult, error) {
	var res NativeImportCommitResult
	res.Warnings = ImportWarningsOrEmpty(in.PreviewWarnings)

	if in.Archive == nil {
		return res, fmt.Errorf("%w: nil archive", ErrImportBodyInvalid)
	}
	if in.Mode == NativeImportModeNewSpace {
		if in.Archive.Manifest.Kind != nativepkg.KindSpace || in.Archive.Space == nil {
			return res, ErrImportInvalidPackageKind
		}
	} else {
		if in.Archive.Manifest.Kind == nativepkg.KindSpace && in.Archive.Space == nil {
			return res, ErrImportInvalidPackageKind
		}
		if in.Archive.Manifest.Kind == nativepkg.KindDocument && len(in.Archive.Documents) != 1 {
			return res, ErrImportInvalidPackageKind
		}
	}

	// Phase A quick precheck before uploading objects to storage.
	preRole, preErr := checkNativeCommitPreconditions(ctx, pool, in)
	if preErr != nil {
		return res, preErr
	}
	_ = preRole

	idAlloc := func(_, prefix string) string {
		return newEntityID(prefix)
	}
	pkgDocIDs := make(map[string]bool, len(in.Archive.Documents))
	docIDMap := make(map[string]string, len(in.Archive.Documents))
	for _, d := range in.Archive.Documents {
		pkgDocIDs[d.Document.OriginalID] = true
		docIDMap[d.Document.OriginalID] = newEntityID("d")
	}
	blobs, err := prepareNativeBlobsOutOfTx(ctx, pool, store, in.ProjectID, in.Archive, in.Archive.Assets, in.Archive.Drawings, docIDMap, in.Mode == NativeImportModeNewSpace, idAlloc, in.OnPrepareProgress)
	if err != nil {
		return res, err
	}
	committed := false
	defer func() {
		if !committed {
			blobs.rollback()
		}
	}()

	// Phase B: Single PostgreSQL transaction with canonical lock ordering.
	tx, err := pool.Begin(ctx)
	if err != nil {
		return res, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var orgID string
	var orgGen int64
	if err := tx.QueryRow(ctx, `SELECT o.id, o.permission_generation
 FROM projects p JOIN organizations o ON o.id=p.organization_id
 WHERE p.id=$1 FOR SHARE OF o`, in.ProjectID).Scan(&orgID, &orgGen); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return res, ErrImportScopeGone
		}
		return res, err
	}
	_ = orgGen

	var projLifecycle string
	projLockSQL := `SELECT lifecycle FROM projects WHERE id=$1 FOR SHARE`
	if in.Mode == NativeImportModeNewSpace {
		// core_guard_space_metadata acquires FOR UPDATE on projects during INSERT INTO spaces.
		projLockSQL = `SELECT lifecycle FROM projects WHERE id=$1 FOR UPDATE`
	}
	if err := tx.QueryRow(ctx, projLockSQL, in.ProjectID).Scan(&projLifecycle); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return res, ErrImportScopeGone
		}
		return res, err
	}
	if projLifecycle == "archived" {
		return res, ErrImportArchived
	}

	targetSpaceID := in.SpaceID
	var spaceRole string
	if in.Mode == NativeImportModeExistingSpace {
		var spaceLifecycle string
		if err := tx.QueryRow(ctx, `SELECT lifecycle FROM spaces WHERE id=$1 AND project_id=$2 FOR UPDATE`, in.SpaceID, in.ProjectID).Scan(&spaceLifecycle); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return res, ErrImportScopeGone
			}
			return res, err
		}
		if spaceLifecycle == "archived" {
			return res, ErrImportArchived
		}
		if in.ActorID != "" {
			var sr *string
			if err := tx.QueryRow(ctx, `SELECT core_space_role($1,$2)`, in.SpaceID, in.ActorID).Scan(&sr); err != nil {
				return res, err
			}
			if sr == nil || (*sr != "editor" && *sr != "administrator") {
				return res, ErrImportForbidden
			}
			spaceRole = *sr
		} else {
			spaceRole = "administrator"
		}
	}

	projectRole := "administrator"
	if in.ActorID != "" {
		pr, rErr := projectRoleFor(ctx, tx, in.ProjectID, in.ActorID)
		if rErr != nil {
			return res, rErr
		}
		projectRole = pr
		if in.Mode == NativeImportModeNewSpace && projectRole != "administrator" {
			return res, ErrImportForbidden
		}
		if in.Mode == NativeImportModeExistingSpace && projectRole == "" {
			return res, ErrImportForbidden
		}
	}
	_ = spaceRole

	if in.VerifyFence != nil {
		if err := in.VerifyFence(ctx, tx); err != nil {
			return res, err
		}
	}

	if strings.TrimSpace(in.ActorID) != "" {
		if _, err := tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation','document-create',true),
 set_config('docfabric.mutation_id',$2,true)`, in.ActorID, randomSecretToken()); err != nil {
			return res, err
		}
	}

	var parentPtr *string
	var explicitAssetFolderPtr *string
	if in.Mode == NativeImportModeExistingSpace {
		if in.ParentNodeID != "" {
			if !idPattern.MatchString(in.ParentNodeID) {
				return res, ErrImportParentInvalid
			}
			var parentKind string
			err := tx.QueryRow(ctx, `SELECT kind FROM space_nodes WHERE space_id=$1 AND id=$2`, in.SpaceID, in.ParentNodeID).Scan(&parentKind)
			if errors.Is(err, pgx.ErrNoRows) {
				return res, ErrImportParentInvalid
			}
			if err != nil {
				return res, err
			}
			if hasTopLevelNativeFolder(in.Archive) && parentKind != "folder" {
				return res, ErrImportParentInvalid
			}
			depth, dErr := spaceNodeDepthTx(ctx, tx, in.SpaceID, in.ParentNodeID)
			if dErr != nil {
				return res, dErr
			}
			totalDepth := depth + nativePackageMaxDepth(in.Archive)
			if depth == 0 || totalDepth > maxSpaceTreeDepth {
				return res, fmt.Errorf("%w: depth %d exceeds %d", ErrImportTreeDepthExceeded, totalDepth, maxSpaceTreeDepth)
			}
			p := in.ParentNodeID
			parentPtr = &p
		}
		if in.AssetFolderID != "" {
			fPtr, fReject, fErr := resolveImportAssetFolder(ctx, tx, in.ProjectID, in.AssetFolderID)
			if fErr != nil {
				return res, fErr
			}
			if fReject != nil {
				return res, ErrImportScopeGone
			}
			explicitAssetFolderPtr = fPtr
		}
	}

	resPersist, err := persistNativeResourcesAndSnippetsTx(
		ctx, tx, in.ProjectID, in.ActorID, projectRole, explicitAssetFolderPtr, in.SnippetFallbackMode,
		in.Archive, in.Archive.Assets, in.Archive.Drawings, in.Archive.Snippets,
		blobs.Assets, blobs.Drawings, pkgDocIDs, docIDMap, nil, nil,
	)
	if err != nil {
		return res, err
	}
	res.AssetsUploaded = resPersist.AssetsUploaded
	res.AssetsReused = resPersist.AssetsReused
	res.DrawingsCreated = resPersist.DrawingsCreated
	res.DrawingsReused = resPersist.DrawingsReused
	res.SnippetsCreated = resPersist.SnippetsCreated
	res.SnippetsReused = resPersist.SnippetsReused
	res.Warnings = mergeImportWarnings(res.Warnings, resPersist.Warnings)

	if in.Mode == NativeImportModeNewSpace {
		spaceCopy := in.Archive.Space.Space
		spaceSlugReg := nativepkg.NewSlugRegistry()
		rows, sErr := tx.Query(ctx, `SELECT slug FROM spaces WHERE project_id=$1`, in.ProjectID)
		if sErr != nil {
			return res, sErr
		}
		for rows.Next() {
			var sl string
			if scanErr := rows.Scan(&sl); scanErr != nil {
				rows.Close()
				return res, scanErr
			}
			spaceSlugReg.Seed("space", sl)
		}
		if sErr := rows.Err(); sErr != nil {
			rows.Close()
			return res, sErr
		}
		rows.Close()

		name := normalizeNativeSpaceName(spaceCopy.Name)
		if in.SpaceNameOverride != nil && strings.TrimSpace(*in.SpaceNameOverride) != "" {
			name = normalizeNativeSpaceName(*in.SpaceNameOverride)
		}
		desc := strings.TrimSpace(spaceCopy.Description)
		if utf8.RuneCountInString(desc) > 2000 {
			desc = string([]rune(desc)[:2000])
		}
		reqSlugRaw := spaceCopy.Slug
		if in.SpaceSlugOverride != nil && strings.TrimSpace(*in.SpaceSlugOverride) != "" {
			reqSlugRaw = strings.TrimSpace(*in.SpaceSlugOverride)
		}
		reqSlug := normalizeSpaceSlugBase(reqSlugRaw, name)
		resolvedSpaceSlug, spaceSlugAdjusted := spaceSlugReg.Reserve("space", reqSlug)
		if spaceSlugAdjusted {
			appendNativeWarning(&res.Warnings, coreapi.ImportWarningSlugDisambiguated,
				fmt.Sprintf("space slug %q collided and was adjusted to %q", reqSlug, resolvedSpaceSlug), "space.json")
		}

		var ownerUserID *string
		if spaceCopy.OwnerUserID != nil && *spaceCopy.OwnerUserID != "" {
			ok, oErr := checkSpaceOwnerUserEligible(ctx, tx, orgID, in.ProjectID, spaceCopy.OwnerUserID)
			if oErr != nil {
				return res, oErr
			}
			if ok {
				ownerUserID = spaceCopy.OwnerUserID
			} else {
				appendNativeWarning(&res.Warnings, coreapi.ImportWarningUnresolvedOwnerCleared,
					fmt.Sprintf("space owner user %q is not eligible in target project and was cleared", *spaceCopy.OwnerUserID), "space.json")
			}
		}
		var ownerTeamID *string
		if spaceCopy.OwnerTeamID != nil && *spaceCopy.OwnerTeamID != "" {
			ok, tErr := checkSpaceOwnerTeamEligible(ctx, tx, orgID, spaceCopy.OwnerTeamID)
			if tErr != nil {
				return res, tErr
			}
			if ok {
				ownerTeamID = spaceCopy.OwnerTeamID
			} else {
				appendNativeWarning(&res.Warnings, coreapi.ImportWarningUnresolvedOwnerCleared,
					fmt.Sprintf("space owner team %q does not exist in target organization and was cleared", *spaceCopy.OwnerTeamID), "space.json")
			}
		}

		nativepkg.RemapSpaceCoverAsset(&spaceCopy, resPersist.AssetIDMap)
		var coverAssetID *string
		if spaceCopy.CoverImageAssetID != nil && *spaceCopy.CoverImageAssetID != "" {
			var mt string
			qErr := tx.QueryRow(ctx, `SELECT v.media_type FROM assets a JOIN asset_versions v ON v.asset_id=a.id WHERE a.id=$1 AND a.project_id=$2
 AND NOT EXISTS (SELECT 1 FROM asset_cleanup_candidates c WHERE c.asset_id=a.id AND c.retired_at IS NOT NULL)
 ORDER BY v.version DESC LIMIT 1`,
				*spaceCopy.CoverImageAssetID, in.ProjectID).Scan(&mt)
			if qErr == nil && coverImageMediaTypeAllowed(mt) {
				coverAssetID = spaceCopy.CoverImageAssetID
			}
		}

		defaultAudience := spaceCopy.DefaultAudience
		if !audienceAllowed(defaultAudience) {
			defaultAudience = "Customer"
		}
		var defaultLocale *string
		if spaceCopy.DefaultLocale != nil && localePattern.MatchString(normalizeLocale(*spaceCopy.DefaultLocale)) {
			nl := normalizeLocale(*spaceCopy.DefaultLocale)
			defaultLocale = &nl
		}

		targetSpaceID = newEntityID("s")
		if strings.TrimSpace(in.ActorID) != "" {
			if _, err := tx.Exec(ctx, `SELECT set_config('docfabric.operation','space-create',true)`); err != nil {
				return res, err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO spaces(id, project_id, name, metadata_version, slug, description,
 default_audience, default_locale, owner_team_id, owner_user_id, cover_image_asset_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
			targetSpaceID, in.ProjectID, name, randomSecretToken(), resolvedSpaceSlug,
			desc, defaultAudience, defaultLocale,
			ownerTeamID, ownerUserID, coverAssetID); err != nil {
			return res, err
		}
		res.CreatedSpaceID = targetSpaceID
	}

	if strings.TrimSpace(in.ActorID) != "" {
		if _, err := tx.Exec(ctx, `SELECT set_config('docfabric.operation','document-create',true)`); err != nil {
			return res, err
		}
	}

	// Build slug registry for target Space documents and folders.
	treeSlugs := nativepkg.NewSlugRegistry()
	if in.Mode == NativeImportModeExistingSpace {
		rows, err := tx.Query(ctx, `SELECT 'document', slug FROM documents WHERE space_id=$1 AND deleted_at IS NULL AND slug IS NOT NULL
 UNION ALL SELECT 'folder', slug FROM space_nodes WHERE space_id=$1 AND kind='folder' AND slug IS NOT NULL`, targetSpaceID)
		if err != nil {
			return res, err
		}
		for rows.Next() {
			var k, sl string
			if scanErr := rows.Scan(&k, &sl); scanErr != nil {
				rows.Close()
				return res, scanErr
			}
			treeSlugs.Seed(k, sl)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return res, err
		}
		rows.Close()
	}

	startPos := 0
	if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position),0) FROM space_nodes WHERE space_id=$1 AND parent_node_id IS NOT DISTINCT FROM $2`,
		targetSpaceID, parentPtr).Scan(&startPos); err != nil {
		return res, err
	}

	mappedDocTargets := make(map[string]bool, len(docIDMap))
	for _, targetID := range docIDMap {
		if targetID != "" {
			mappedDocTargets[targetID] = true
		}
	}

	extRefs := resPersist.ExternalRefCache
	inlineExpand := in.SnippetFallbackMode == "inline_expand" && !canApproveSnippets(projectRole)

	insertOneDocument := func(bundle nativepkg.DocumentBundle, parentNode *string, pos int) (string, string, string, string, string, error) {
		docID := docIDMap[bundle.Document.OriginalID]
		if docID == "" {
			docID = newEntityID("d")
		}
		docPath := "documents/" + bundle.Document.OriginalID + "/document.json"
		var ownerPtr *string
		if bundle.Document.OwnerUserID != nil && *bundle.Document.OwnerUserID != "" {
			eligible, oErr := checkDocumentOwnerEligible(ctx, tx, in.ProjectID, bundle.Document.OwnerUserID)
			if oErr != nil {
				return "", "", "", "", "", oErr
			}
			if eligible {
				ownerPtr = bundle.Document.OwnerUserID
			} else {
				appendNativeWarning(&res.Warnings, coreapi.ImportWarningUnresolvedOwnerCleared,
					fmt.Sprintf("document %s owner %q is not eligible in target project and was cleared", bundle.Document.OriginalID, *bundle.Document.OwnerUserID),
					docPath)
			}
		}

		firstTitle := bundle.Document.OriginalID
		firstLocale := ""
		docKind := bundle.Document.EffectiveKind()
		if docKind == nativepkg.DocumentKindFile {
			if sf, ok := blobs.Files[bundle.Document.OriginalID]; ok && strings.TrimSpace(sf.Entry.Title) != "" {
				firstTitle = strings.TrimSpace(sf.Entry.Title)
			}
		} else if docKind == nativepkg.DocumentKindBoard {
			if sb, ok := blobs.Boards[bundle.Document.OriginalID]; ok && strings.TrimSpace(sb.Entry.Title) != "" {
				firstTitle = strings.TrimSpace(sb.Entry.Title)
			}
		} else if len(bundle.Variants) > 0 {
			if strings.TrimSpace(bundle.Variants[0].Title) != "" {
				firstTitle = strings.TrimSpace(bundle.Variants[0].Title)
			}
			firstLocale = normalizeLocale(bundle.Variants[0].Locale)
		}
		reqSlug := normalizeContentSlugBase(bundle.Document.Slug, firstTitle, "page")
		resolvedSlug, disambig := treeSlugs.Reserve("document", reqSlug)
		if disambig {
			appendNativeWarning(&res.Warnings, coreapi.ImportWarningSlugDisambiguated,
				fmt.Sprintf("document slug %q conflicted and was adjusted to %q", reqSlug, resolvedSlug), docPath)
		}

		reviewDate := parseOptionalNativeDate(bundle.Document.ReviewDate)
		expDate := parseOptionalNativeDate(bundle.Document.ExpirationDate)
		desc := strings.TrimSpace(bundle.Document.Description)
		if utf8.RuneCountInString(desc) > maxFileDescription {
			desc = string([]rune(desc)[:maxFileDescription])
		}

		metaVer := randomSecretToken()
		if _, err := tx.Exec(ctx, `INSERT INTO documents(id, project_id, space_id, owner_user_id, metadata_version, review_date, expiration_date, slug, document_kind, description)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			docID, in.ProjectID, targetSpaceID, ownerPtr, metaVer, reviewDate, expDate, resolvedSlug, string(docKind), desc); err != nil {
			return "", "", "", "", "", err
		}

		var actorPtr *string
		if strings.TrimSpace(in.ActorID) != "" {
			a := in.ActorID
			actorPtr = &a
		}
		if docKind == nativepkg.DocumentKindFile {
			sf, ok := blobs.Files[bundle.Document.OriginalID]
			if !ok {
				return "", "", "", "", "", fmt.Errorf("missing staged file document %s", bundle.Document.OriginalID)
			}
			note := ""
			if sf.Entry.Note != nil {
				note = strings.TrimSpace(*sf.Entry.Note)
				if utf8.RuneCountInString(note) > maxFileVersionNote {
					note = string([]rune(note)[:maxFileVersionNote])
				}
			}
			declaredMedia := normalizeTransferMediaType(sf.Entry.DeclaredMediaType)
			if declaredMedia == "" {
				declaredMedia = normalizeTransferMediaType(sf.Entry.MediaType)
			}
			if declaredMedia == "" {
				declaredMedia = sf.MediaType
			}
			if _, err := tx.Exec(ctx, `INSERT INTO document_file_versions(
 document_id, version, project_id, object_key, original_filename, extension,
 declared_media_type, media_type, byte_size, sha256, note, restored_from_version, created_by_user_id)
 VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11)`,
				docID, in.ProjectID, sf.ObjectKey, sf.OriginalFilename,
				sf.Extension, declaredMedia, sf.MediaType, sf.ByteSize, sf.Entry.SHA256, note, actorPtr); err != nil {
				return "", "", "", "", "", err
			}
			stateTitle := normalizeNativeTitle(sf.Entry.Title)
			if _, err := tx.Exec(ctx, `INSERT INTO document_file_states(
 document_id, project_id, title, current_version, editorial_state, review_version, approved_version)
 VALUES($1,$2,$3,1,'draft',NULL,NULL)`,
				docID, in.ProjectID, stateTitle); err != nil {
				return "", "", "", "", "", err
			}
			resPersist.UsedObjectKeys[sf.ObjectKey] = true
			if _, err := tx.Exec(ctx, `INSERT INTO space_nodes(id, space_id, kind, parent_node_id, position, document_id, labels, metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,'{}'::jsonb,$5)`,
				docID, targetSpaceID, parentNode, pos, randomSecretToken()); err != nil {
				return "", "", "", "", "", err
			}
			res.FilesCreated++
			res.DocumentsCreated++
			if in.OnProgress != nil {
				if err := in.OnProgress(ctx, res.DocumentsCreated); err != nil {
					return "", "", "", "", "", err
				}
			}
			return docID, resolvedSlug, stateTitle, "", metaVer, nil
		}

		if docKind == nativepkg.DocumentKindBoard {
			sb, ok := blobs.Boards[bundle.Document.OriginalID]
			if !ok {
				return "", "", "", "", "", fmt.Errorf("missing staged board document %s", bundle.Document.OriginalID)
			}
			boardTitle := normalizeNativeTitle(sb.Entry.Title)
			note := ""
			if sb.Entry.Note != nil {
				note = strings.TrimSpace(*sb.Entry.Note)
				if utf8.RuneCountInString(note) > maxBoardNoteRunes {
					note = string([]rune(note)[:maxBoardNoteRunes])
				}
			}
			if _, err := tx.Exec(ctx, `INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
 VALUES($1,$2,$3,1,$4)`, sb.DrawingID, in.ProjectID, boardTitle, actorPtr); err != nil {
				return "", "", "", "", "", err
			}
			var pngKeyPtr, pngSHAPtr *string
			var pngBytesPtr *int64
			if sb.HasPNG {
				pngKeyPtr = &sb.PNGKey
				pngSHAPtr = sb.Entry.PNGSHA256
				sz := int64(len(sb.PNGBytes))
				pngBytesPtr = &sz
			}
			if _, err := tx.Exec(ctx, `INSERT INTO drawing_revisions(
 drawing_id, version, project_id,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 png_object_key, png_sha256, png_byte_size,
 width_px, height_px, extracted_text, created_by_user_id)
 VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
				sb.DrawingID, in.ProjectID,
				sb.SchemaKey, sb.Entry.SchemaSHA256, int64(len(sb.SchemaBytes)),
				sb.SVGKey, sb.Entry.SVGSHA256, int64(len(sb.SVGBytes)),
				pngKeyPtr, pngSHAPtr, pngBytesPtr,
				sb.WidthPx, sb.HeightPx, sb.ExtractedText, actorPtr); err != nil {
				return "", "", "", "", "", err
			}
			draftVer := randomSecretToken()
			if _, err := tx.Exec(ctx, `INSERT INTO document_board_states(
 document_id, project_id, title, draft_version,
 draft_schema_object_key, draft_schema_sha256, draft_schema_byte_size,
 draft_svg_object_key, draft_svg_sha256, draft_svg_byte_size,
 draft_width_px, draft_height_px, draft_extracted_text,
 draft_updated_by_user_id, has_unapproved_changes, current_version,
 editorial_state, review_version, approved_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true,1,'draft',NULL,NULL)`,
				docID, in.ProjectID, boardTitle, draftVer,
				sb.DraftSchemaKey, sb.Entry.SchemaSHA256, int64(len(sb.SchemaBytes)),
				sb.DraftSVGKey, sb.Entry.SVGSHA256, int64(len(sb.SVGBytes)),
				sb.WidthPx, sb.HeightPx, sb.ExtractedText, actorPtr); err != nil {
				return "", "", "", "", "", err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO document_board_versions(
 document_id, version, project_id, drawing_id, drawing_version, note, restored_from_version, created_by_user_id)
 VALUES($1,1,$2,$3,1,$4,NULL,$5)`,
				docID, in.ProjectID, sb.DrawingID, note, actorPtr); err != nil {
				return "", "", "", "", "", err
			}
			resPersist.UsedObjectKeys[sb.DraftSchemaKey] = true
			resPersist.UsedObjectKeys[sb.DraftSVGKey] = true
			resPersist.UsedObjectKeys[sb.SchemaKey] = true
			resPersist.UsedObjectKeys[sb.SVGKey] = true
			if sb.PNGKey != "" {
				resPersist.UsedObjectKeys[sb.PNGKey] = true
			}
			if _, err := tx.Exec(ctx, `INSERT INTO space_nodes(id, space_id, kind, parent_node_id, position, document_id, labels, metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,'{}'::jsonb,$5)`,
				docID, targetSpaceID, parentNode, pos, randomSecretToken()); err != nil {
				return "", "", "", "", "", err
			}
			res.BoardsCreated++
			res.DocumentsCreated++
			if in.OnProgress != nil {
				if err := in.OnProgress(ctx, res.DocumentsCreated); err != nil {
					return "", "", "", "", "", err
				}
			}
			return docID, resolvedSlug, boardTitle, "", draftVer, nil
		}

		var firstVersion string
		seenDocLocales := make(map[string]bool, len(bundle.Variants))
		for vIdx, v := range bundle.Variants {
			normLoc := normalizeLocale(v.Locale)
			locKey := strings.ToLower(normLoc)
			if seenDocLocales[locKey] {
				return "", "", "", "", "", fmt.Errorf("%w: duplicate normalized locale %q in %s", ErrImportBodyInvalid, normLoc, docPath)
			}
			seenDocLocales[locKey] = true
			var snippetBodies map[nativepkg.SnippetRef]map[string]any
			if inlineExpand {
				snippetBodies = buildSnippetExpansionMapForLocale(resPersist.MissingSnippets, normLoc)
			}
			remappedBody, remapRes, rErr := nativepkg.RemapKDocBody(v.Body, nativepkg.RemapOptions{
				DocumentIDMap:          docIDMap,
				AssetIDMap:             resPersist.AssetIDMap,
				DrawingMap:             resPersist.DrawingMap,
				SnippetMap:             resPersist.SnippetMap,
				ExpandSnippets:         inlineExpand,
				SnippetBodies:          snippetBodies,
				ReadableExternalDocIDs: extRefs.ReadableDocIDs,
				KnownAPIDefinitionIDs:  extRefs.KnownAPIs,
				KnownUserIDs:           extRefs.KnownUsers,
			})
			if rErr != nil {
				return "", "", "", "", "", fmt.Errorf("%w: %s (%v)", ErrImportBodyInvalid, docPath, rErr)
			}
			for _, rw := range remapRes.Warnings {
				appendNativeWarning(&res.Warnings, source.ToCoreAPIImportWarningCode(rw.Code), rw.Message, "documents/"+bundle.Document.OriginalID+"/variants/"+normLoc+".json")
			}
			if err := verifyUnresolvedSnippetRefsTx(ctx, tx, in.ProjectID, normLoc, remapRes.UnresolvedSnippets); err != nil {
				return "", "", "", "", "", fmt.Errorf("%w: %s (%v)", ErrImportBodyInvalid, docPath, err)
			}
			refsAfter := nativepkg.InspectReferences(remappedBody)
			for _, targetID := range refsAfter.DocumentLinkDocIDs {
				if mappedDocTargets[targetID] || extRefs.ReadableDocIDs[targetID] {
					res.LinksResolved++
				}
			}
			for _, targetID := range refsAfter.DocumentRefDocIDs {
				if mappedDocTargets[targetID] || extRefs.ReadableDocIDs[targetID] {
					res.LinksResolved++
				}
			}
			res.LinksUnresolved += remapRes.FlattenedLinks
			if err := transfer.ValidateKDocBody(remappedBody); err != nil {
				return "", "", "", "", "", fmt.Errorf("%w: %s", ErrImportBodyInvalid, docPath)
			}
			bodyRaw, err := json.Marshal(remappedBody)
			if err != nil {
				return "", "", "", "", "", err
			}
			title := normalizeNativeTitle(v.Title)
			audience := v.Audience
			if !audienceAllowed(audience) {
				audience = "Customer"
			}
			wcVer := randomSecretToken()
			if vIdx == 0 {
				firstVersion = wcVer
			}
			if _, err := tx.Exec(ctx, `INSERT INTO document_variants(document_id, locale) VALUES($1,$2)`, docID, normLoc); err != nil {
				return "", "", "", "", "", err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO document_working_copies(document_id, locale, version, title, audience, body)
 VALUES($1,$2,$3,$4,$5,$6)`, docID, normLoc, wcVer, title, audience, bodyRaw); err != nil {
				return "", "", "", "", "", err
			}
			res.VariantsCreated++
		}

		if _, err := tx.Exec(ctx, `INSERT INTO space_nodes(id, space_id, kind, parent_node_id, position, document_id, labels, metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,'{}'::jsonb,$5)`,
			docID, targetSpaceID, parentNode, pos, randomSecretToken()); err != nil {
			return "", "", "", "", "", err
		}
		res.DocumentsCreated++
		if in.OnProgress != nil {
			if err := in.OnProgress(ctx, res.DocumentsCreated); err != nil {
				return "", "", "", "", "", err
			}
		}
		return docID, resolvedSlug, firstTitle, firstLocale, firstVersion, nil
	}

	if in.Archive.Manifest.Kind == nativepkg.KindDocument || in.Archive.Space == nil {
		if len(in.Archive.Documents) != 1 {
			return res, ErrImportInvalidPackageKind
		}
		pos := startPos + 1
		if in.Position != nil && *in.Position >= 1 && *in.Position <= startPos+1 {
			pos = *in.Position
			if pos <= startPos {
				if err := insertAndRenumberSiblingsTx(ctx, tx, targetSpaceID, parentPtr, pos); err != nil {
					return res, err
				}
			}
		}
		docID, sl, ti, loc, wcVer, err := insertOneDocument(in.Archive.Documents[0], parentPtr, pos)
		if err != nil {
			return res, err
		}
		res.CreatedDocumentID = docID
		res.CreatedDocKind = string(in.Archive.Documents[0].Document.EffectiveKind())
		res.CreatedDocSlug = sl
		res.CreatedDocTitle = ti
		res.CreatedDocLocale = loc
		res.CreatedDocPosition = pos
		res.CreatedDocVersion = wcVer
	} else {
		// Pre-order traversal from space.json nodes (already topologically ordered parent-before-child).
		newNodeByOrig := make(map[string]string, len(in.Archive.Space.Nodes))
		childPosByParent := make(map[string]int)
		for _, node := range in.Archive.Space.Nodes {
			var nodeParent *string
			parentKey := ""
			if node.ParentOriginalID != nil && *node.ParentOriginalID != "" {
				mappedParent, ok := newNodeByOrig[*node.ParentOriginalID]
				if !ok || mappedParent == "" {
					return res, ErrImportParentInvalid
				}
				nodeParent = &mappedParent
				parentKey = mappedParent
			} else {
				nodeParent = parentPtr
			}

			var pos int
			if parentKey == "" {
				startPos++
				pos = startPos
			} else {
				childPosByParent[parentKey]++
				pos = childPosByParent[parentKey]
			}

			switch node.Kind {
			case nativepkg.NodeKindFolder:
				folderID := newEntityID("f")
				name := "Folder"
				if node.Name != nil && strings.TrimSpace(*node.Name) != "" {
					name = strings.TrimSpace(*node.Name)
				}
				if utf8.RuneCountInString(name) > maxSpaceFolderName {
					name = string([]rune(name)[:maxSpaceFolderName])
				}
				reqSlug := normalizeContentSlugBase(node.Slug, name, "folder")
				resolvedSlug, disambig := treeSlugs.Reserve("folder", reqSlug)
				if disambig {
					appendNativeWarning(&res.Warnings, coreapi.ImportWarningSlugDisambiguated,
						fmt.Sprintf("folder slug %q conflicted and was adjusted to %q", reqSlug, resolvedSlug), "space.json")
				}
				labels := sanitizeNativeFolderLabels(node.Labels)
				labelsJSON, lErr := encodeFolderLabels(labels)
				if lErr != nil {
					return res, lErr
				}
				if strings.TrimSpace(in.ActorID) != "" {
					if _, opErr := tx.Exec(ctx, `SELECT set_config('docfabric.operation','space-folder-create',true)`); opErr != nil {
						return res, opErr
					}
				}
				if _, err := tx.Exec(ctx, `INSERT INTO space_nodes(id, space_id, kind, parent_node_id, position, name, slug, labels, metadata_version)
 VALUES($1,$2,'folder',$3,$4,$5,$6,$7::jsonb,$8)`,
					folderID, targetSpaceID, nodeParent, pos, name, resolvedSlug, labelsJSON, randomSecretToken()); err != nil {
					return res, err
				}
				if strings.TrimSpace(in.ActorID) != "" {
					if _, opErr := tx.Exec(ctx, `SELECT set_config('docfabric.operation','document-create',true)`); opErr != nil {
						return res, opErr
					}
				}
				newNodeByOrig[node.OriginalID] = folderID
				res.FoldersCreated++
			case nativepkg.NodeKindDocument:
				if node.DocumentID == nil || *node.DocumentID == "" {
					return res, ErrImportBodyInvalid
				}
				bundle, ok := in.Archive.DocumentByID(*node.DocumentID)
				if !ok {
					return res, ErrImportBodyInvalid
				}
				docID, _, _, _, _, err := insertOneDocument(bundle, nodeParent, pos)
				if err != nil {
					return res, err
				}
				newNodeByOrig[node.OriginalID] = docID
			default:
				return res, ErrImportBodyInvalid
			}
		}
	}

	if in.BeforeCommitTx != nil {
		if err := in.BeforeCommitTx(ctx, tx); err != nil {
			return res, err
		}
	}
	if in.OnCommitTx != nil {
		if err := in.OnCommitTx(ctx, tx, res); err != nil {
			return res, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return res, err
	}
	committed = true

	// Clean up any staged object key not adopted (e.g. concurrent dedup race).
	if store != nil {
		for _, k := range blobs.UploadedKeys {
			if !resPersist.UsedObjectKeys[k] {
				delCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				_ = store.Delete(delCtx, k)
				cancel()
			}
		}
	}
	return res, nil
}

func checkNativeCommitPreconditions(ctx context.Context, pool *pgxpool.Pool, in NativeImportCommitInput) (string, error) {
	if pool == nil {
		return "", nil
	}
	var projLifecycle string
	if err := pool.QueryRow(ctx, `SELECT lifecycle FROM projects WHERE id=$1`, in.ProjectID).Scan(&projLifecycle); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrImportScopeGone
		}
		return "", err
	}
	if projLifecycle == "archived" {
		return "", ErrImportArchived
	}
	projectRole := "administrator"
	if in.ActorID != "" {
		pr, err := projectRoleFor(ctx, pool, in.ProjectID, in.ActorID)
		if err != nil {
			return "", err
		}
		projectRole = pr
		if in.Mode == NativeImportModeNewSpace && projectRole != "administrator" {
			return "", ErrImportForbidden
		}
		if in.Mode == NativeImportModeExistingSpace && projectRole == "" {
			return "", ErrImportForbidden
		}
	}
	if in.Mode == NativeImportModeExistingSpace {
		var spaceLifecycle string
		if err := pool.QueryRow(ctx, `SELECT lifecycle FROM spaces WHERE id=$1 AND project_id=$2`, in.SpaceID, in.ProjectID).Scan(&spaceLifecycle); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return "", ErrImportScopeGone
			}
			return "", err
		}
		if spaceLifecycle == "archived" {
			return "", ErrImportArchived
		}
		if in.ActorID != "" {
			var sr *string
			if err := pool.QueryRow(ctx, `SELECT core_space_role($1,$2)`, in.SpaceID, in.ActorID).Scan(&sr); err != nil {
				return "", err
			}
			if sr == nil || (*sr != "editor" && *sr != "administrator") {
				return "", ErrImportForbidden
			}
		}
	}
	if !canApproveSnippets(projectRole) && in.SnippetFallbackMode != "inline_expand" {
		snDedup, err := resolveNativeSnippets(ctx, pool, in.ProjectID, in.Archive.Snippets)
		if err != nil {
			return "", err
		}
		if len(snDedup.Missing) > 0 {
			return "", &SnippetApprovalError{Missing: toMissingSnippetsAPI(snDedup.Missing)}
		}
	}
	return projectRole, nil
}

func hasTopLevelNativeFolder(arch *nativepkg.Archive) bool {
	if arch == nil || arch.Space == nil {
		return false
	}
	for _, n := range arch.Space.Nodes {
		if (n.ParentOriginalID == nil || *n.ParentOriginalID == "") && n.Kind == nativepkg.NodeKindFolder {
			return true
		}
	}
	return false
}

func parseOptionalNativeDate(raw *string) *time.Time {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil
	}
	t, err := time.Parse("2006-01-02", strings.TrimSpace(*raw))
	if err != nil {
		return nil
	}
	return &t
}

func verifyUnresolvedSnippetRefsTx(ctx context.Context, tx pgx.Tx, projectID, locale string, refs []nativepkg.SnippetRef) error {
	if len(refs) == 0 {
		return nil
	}
	ids := make([]string, len(refs))
	revs := make([]int, len(refs))
	for i, ref := range refs {
		ids[i] = ref.SnippetID
		revs[i] = ref.Revision
	}
	var allValid bool
	err := tx.QueryRow(ctx, `SELECT NOT EXISTS (
		SELECT 1 FROM unnest($1::text[], $2::int[]) AS refs(snippet_id, revision)
		WHERE NOT EXISTS (
			SELECT 1 FROM snippets sn JOIN snippet_revisions r ON r.snippet_id = sn.id
			WHERE sn.id = refs.snippet_id AND sn.project_id = $3
			  AND r.revision_no = refs.revision AND lower(r.locale) = lower($4)
			  AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL
		)
	)`, ids, revs, projectID, locale).Scan(&allValid)
	if err != nil {
		return err
	}
	if !allValid {
		return errors.New("unresolved snippetRef does not exist as an approved revision for target locale")
	}
	return nil
}
