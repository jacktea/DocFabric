package core

// P2-T111 (ADR-061 D5): import image ingestion shared by the synchronous
// single-file commit, the in-document If-Match apply and the Worker's archive
// batch import.
//
// Two invariants decide every branch here:
//   - KDoc V1 `image` nodes may only carry an `assetId`, so every referenced
//     image either becomes a Project Asset or is safely degraded to a link /
//     text paragraph BEFORE the body is validated and written;
//   - an image is an addition, never a reason to abort an import. A corrupt,
//     oversized or unreachable image therefore records a structured warning
//     instead of failing the whole upload.
//
// Deduplication is exact: the newest version of an active Asset in the same
// Project carrying the same content SHA-256 is reused, so importing the same
// Markdown tree twice does not multiply identical bytes in RustFS. A retired
// Asset (cleanup tombstone) is never reused.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/oapi-codegen/nullable"
)

const (
	// ImportSingleFileLimit is the documented 20 MB ceiling for one .md/.docx
	// upload (spec §4).
	ImportSingleFileLimit int64 = 20 << 20
	// ImportArchiveLimit is the default archive ceiling (0 means unlimited;
	// operators can override via DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES).
	ImportArchiveLimit int64 = 0
	// MaxImportImageBytes caps one imported image asset (matches maxAssetBytes).
	MaxImportImageBytes int64 = maxAssetBytes
	// ImportPreviewTTL is the staged two-step preview window (ADR-061 D2).
	ImportPreviewTTL = time.Hour
)

var (
	// ErrImportImageStorage marks object storage unavailability while an image
	// is uploaded. The import degrades that image and keeps going.
	ErrImportImageStorage  = errors.New("core: import image object storage unavailable")
	errImportImageRejected = errors.New("core: import image was rejected by the media policy")
	errImportBodyShape     = errors.New("core: import body is not a KDoc document")
)

// importImageOutcome is the resolved state of one upload's image references.
type importImageOutcome struct {
	// AssetIDs maps placeholderAssetId -> real stored Asset id. A reference
	// without an entry could not be resolved and must be degraded.
	AssetIDs map[string]string
	// Warnings carries deduplication, skip and fetch degradations, always in
	// the frozen ImportWarningCode vocabulary.
	Warnings []coreapi.ImportWarning
	// Uploaded and Reused are the batch statistics of ImportJobResult.
	Uploaded int
	Reused   int
}

func (o *importImageOutcome) warn(code coreapi.ImportWarningCode, message, sourceRef string) {
	if len(o.Warnings) >= transfer.MaxImportWarnings {
		return
	}
	o.Warnings = append(o.Warnings, source.NewCoreAPIImportWarning(code, message, sourceRef))
}

// importImagePipeline stores or reuses Project Assets inside one transaction.
// Bytes are written to object storage BEFORE their metadata rows, and every
// written object is registered so the caller can delete it when the
// surrounding transaction rolls back.
type importImagePipeline struct {
	ctx    context.Context
	tx     pgx.Tx
	store  ObjectStore
	client *http.Client
	// allowLoopback mirrors ImportAssetFromUrl's test seam: an injected client
	// also permits a loopback address so an httptest server can be fetched.
	allowLoopback bool
	cleanup       []func()
	// session is set when the pipeline runs inside projectOperation: its
	// objects are then staged for the transaction-free write pass instead of
	// being written inside the transaction, and both passes of the operation
	// share the identities by stable content/placeholder keys.
	session           *projectSession
	preparedExternal  map[string]fetchedImportImage
	preparedAssets    map[string]string
	preparedDrawings  map[string]string
	preuploaded       map[string]bool
	preparedFailed    map[string]bool
	imageLoader       func(placeholderAssetID string) ([]byte, error)
	preparedLocalMeta map[string]preparedLocalImageMeta
	onPrepareProgress func(done, total int)
}

type preparedLocalImageMeta struct {
	mediaType string
	sha       string
	size      int64
	missing   bool
	invalid   bool
}

// setImageLoader configures an optional lazy per-image loader (used by Worker
// streaming archive imports so only one image is held in memory at a time).
func (p *importImagePipeline) setImageLoader(fn func(placeholderAssetID string) ([]byte, error)) {
	p.imageLoader = fn
}

func (p *importImagePipeline) loadLocalImage(placeholder string, bytesMap map[string][]byte) ([]byte, error) {
	if bytesMap != nil {
		if data := bytesMap[placeholder]; len(data) > 0 {
			return data, nil
		}
	}
	if p.imageLoader != nil {
		return p.imageLoader(placeholder)
	}
	return nil, nil
}

// plannedEntityID names one imported identity. Inside projectOperation both
// passes of the operation share it by stable key (content digest or archive
// placeholder id), so concurrent deduplication between passes cannot shift
// subsequent identities. When PrepareWorkerObjects ran outside a transaction,
// the pre-allocated identity is reused verbatim.
func (p *importImagePipeline) plannedEntityID(key, prefix string) string {
	if p.session == nil {
		if strings.HasPrefix(key, "import-image-") && p.preparedAssets != nil {
			if id := p.preparedAssets[strings.TrimPrefix(key, "import-image-")]; id != "" {
				return id
			}
		}
		if strings.HasPrefix(key, "import-drawing-") && p.preparedDrawings != nil {
			if id := p.preparedDrawings[strings.TrimPrefix(key, "import-drawing-")]; id != "" {
				return id
			}
		}
		return newEntityID(prefix)
	}
	return p.session.plannedID(key, prefix)
}

// writeObject stores one object. A pipeline inside projectOperation stages the
// object: it is written once the validation transaction has closed, and the
// authoritative transaction finds it stored or sees errObjectNotStored when the
// store declined it. A Worker pipeline that ran PrepareWorkerObjects reuses
// the already-uploaded object without performing storage I/O inside tx.
func (p *importImagePipeline) writeObject(key string, in assetUpload) error {
	if p.session == nil {
		if p.preparedFailed != nil && p.preparedFailed[key] {
			return errObjectNotStored
		}
		if p.preuploaded != nil && p.preuploaded[key] {
			return nil
		}
		return p.store.Put(p.ctx, key, in.body, in.mediaType)
	}
	return p.session.putBestEffort(key, in.body, in.mediaType)
}

// newImportImagePipeline binds the pipeline to one transaction and one object
// store. client may be nil, in which case a SSRF-hardened client is used, and
// a non-nil client is the documented test seam that also permits loopback.
// Rollback must run when the surrounding transaction does not commit.
func newImportImagePipeline(ctx context.Context, tx pgx.Tx, store ObjectStore, client *http.Client) *importImagePipeline {
	p := &importImagePipeline{ctx: ctx, tx: tx, store: store, client: client}
	if client != nil {
		p.allowLoopback = true
	}
	return p
}

// bindTx attaches a database transaction and context after prepareWorkerObjects
// completed external HTTP and object storage writes outside any transaction.
func (p *importImagePipeline) bindTx(ctx context.Context, tx pgx.Tx) {
	p.ctx = ctx
	p.tx = tx
}

// rollback deletes every object this pipeline wrote; it is a no-op after a
// successful commit.
func (p *importImagePipeline) rollback() {
	for _, undo := range p.cleanup {
		undo()
	}
	p.cleanup = nil
}

func (p *importImagePipeline) fetcher() *http.Client {
	if p.client != nil {
		return p.client
	}
	return newExternalImageHTTPClient(externalImageFetchTimeout)
}

// importImageMediaTypeAllowed reports whether a sniffed media type belongs to
// the frozen PNG/JPEG/WebP/GIF/SVG import whitelist.
func importImageMediaTypeAllowed(mediaType string) bool {
	return transfer.SupportedImportImageMediaTypes[mediaType]
}

// validateImportImageBytes applies the whitelist and the 8 MiB per-image
// ceiling to bytes already in hand (archive entries or OOXML media parts).
func validateImportImageBytes(data []byte, hintedName string) (string, bool) {
	if len(data) == 0 || len(data) > maxAssetBytes {
		return "", false
	}
	mediaType, ok := transfer.SniffImportImageMediaType(data, hintedName)
	if !ok || !importImageMediaTypeAllowed(mediaType) {
		return "", false
	}
	return mediaType, true
}

// importImageRefName derives a stable, human-readable Asset name from one
// reference: the archive/OOXML basename, or the URL stem plus detected type.
func importImageRefName(ref coreapi.ImportImageRef, mediaType string) string {
	if ref.Kind == coreapi.ImportImageKindExternal {
		if mediaType == "" {
			mediaType = "image/png"
		}
		return deriveImportedAssetName(ref.SourceRef, mediaType)
	}
	base := path.Base(strings.ReplaceAll(ref.SourceRef, "\\", "/"))
	base = strings.TrimSpace(base)
	if base == "" || base == "." || base == "/" {
		base = "imported-image"
	}
	if utf8.RuneCountInString(base) > 200 {
		base = string([]rune(base)[:200])
	}
	return base
}

func importAltText(ref coreapi.ImportImageRef) string {
	if !ref.AltText.IsSpecified() || ref.AltText.IsNull() {
		return ""
	}
	value, err := ref.AltText.Get()
	if err != nil {
		return ""
	}
	if utf8.RuneCountInString(value) > 2000 {
		return string([]rune(value)[:2000])
	}
	return value
}

// findImportAsset returns one live Asset of the Project whose newest version
// carries exactly this content digest.
func findImportAsset(ctx context.Context, tx rowQuerier, project, sha string) (string, bool, error) {
	var id string
	err := tx.QueryRow(ctx, `SELECT a.id FROM assets a
 JOIN asset_versions v ON v.asset_id=a.id
   AND v.version=(SELECT max(version) FROM asset_versions WHERE asset_id=a.id)
 WHERE a.project_id=$1 AND v.sha256=$2
   AND NOT EXISTS (SELECT 1 FROM asset_cleanup_candidates c
     WHERE c.asset_id=a.id AND c.retired_at IS NOT NULL)
 ORDER BY a.id COLLATE "C" LIMIT 1`, project, sha).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return id, true, nil
}

// resolveImportAssetFolder resolves the optional destination folder strictly
// inside the owning Project. An absent or cross-Project folder is a masked 404.
func resolveImportAssetFolder(ctx context.Context, tx pgx.Tx, project, folderID string) (*string, *projectResponse, error) {
	if folderID == "" {
		return nil, nil, nil
	}
	if !idPattern.MatchString(folderID) {
		return nil, invalid("/assetFolderId"), nil
	}
	var found string
	err := tx.QueryRow(ctx, "SELECT id FROM asset_folders WHERE id=$1 AND project_id=$2 FOR SHARE", folderID, project).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	return &found, nil, nil
}

// importAssetObjectKey mirrors projectSession.storageKey for a standalone
// store: version-specific and self-describing, exactly like Core uploads.
func importAssetObjectKey(store ObjectStore, project, asset string, version int, sha string) string {
	relative := "projects/" + project + "/assets/" + asset + "/" + strconv.Itoa(version) + "-" + sha
	if store == nil {
		return relative
	}
	return store.Key(relative)
}

func (p *importImagePipeline) storeObject(key string, in assetUpload) error {
	if p.store == nil {
		return ErrImportImageStorage
	}
	if err := p.writeObject(key, in); err != nil {
		if !errors.Is(err, errObjectNotStored) {
			return err
		}
		slog.Default().Warn("import image object write failed; no metadata committed",
			"operation", "put", "key", key, "error", err.Error())
		return ErrImportImageStorage
	}
	// The validation pass of a staged operation stored nothing it would have
	// to compensate for.
	if p.preuploaded != nil && p.preuploaded[key] {
		return nil
	}
	if p.session != nil && p.session.objects != nil && p.session.objects.uploaded == nil {
		return nil
	}
	if p.session != nil && p.session.api != nil {
		p.session.stageObjectCleanup(key)
		return nil
	}
	store := p.store
	p.cleanup = append(p.cleanup, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := store.Delete(ctx, key); err != nil {
			slog.Default().Error("orphaned import image object after failed commit; unreferenced and never served",
				"key", key, "error", err.Error())
		}
	})
	return nil
}

func (p *importImagePipeline) createImportAsset(project string, folder *string, name, altText, mediaType, sha string, data []byte) (string, error) {
	return p.createImportAssetWithSize(project, folder, name, altText, mediaType, sha, int64(len(data)), data)
}

func (p *importImagePipeline) createImportAssetWithSize(project string, folder *string, name, altText, mediaType, sha string, size int64, data []byte) (string, error) {
	id := p.plannedEntityID("import-image-"+sha, "a")
	key := importAssetObjectKey(p.store, project, id, 1, sha)
	if err := p.storeObject(key, assetUpload{name: name, altText: altText, mediaType: mediaType, sha: sha, body: data}); err != nil {
		return "", err
	}
	if _, err := p.tx.Exec(p.ctx, `INSERT INTO assets(id,project_id,name,default_alt_text,metadata_version,folder_id)
 VALUES($1,$2,$3,$4,$5,$6)`, id, project, name, altText, randomSecretToken(), folder); err != nil {
		return "", err
	}
	if _, err := p.tx.Exec(p.ctx, `INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
 VALUES($1,1,$2,$3,$4,$5)`, id, key, mediaType, size, sha); err != nil {
		return "", err
	}
	return id, nil
}

// resolve turns every image reference into a stored Asset id, uploading new
// bytes, reusing an identical existing Asset and degrading every unresolvable
// reference with a structured warning instead of failing the upload.
func (p *importImagePipeline) resolve(project string, folder *string, refs []coreapi.ImportImageRef, bytes map[string][]byte, fetchExternal bool) (importImageOutcome, error) {
	out := importImageOutcome{AssetIDs: make(map[string]string, len(refs)), Warnings: []coreapi.ImportWarning{}}
	for _, ref := range refs {
		placeholder := string(ref.PlaceholderAssetId)
		sourceRef := ref.SourceRef
		var (
			data      []byte
			mediaType string
			sha       string
			size      int64
		)
		switch ref.Kind {
		case coreapi.ImportImageKindExternal:
			if !fetchExternal {
				out.warn(coreapi.ImportWarningExternalImageSkipped,
					fmt.Sprintf("external image %q was kept as an ordinary link because external image transfer is disabled", sourceRef), sourceRef)
				continue
			}
			parsed, _, urlErr := validateExternalImageURL(sourceRef, p.allowLoopback, false)
			if urlErr != nil {
				out.warn(coreapi.ImportWarningExternalImageFetchFailed,
					fmt.Sprintf("external image %q was refused by the SSRF policy and kept as an ordinary link: %v", sourceRef, urlErr), sourceRef)
				continue
			}
			fetched, fetchErr := p.fetchImage(parsed.String())
			if fetchErr != nil {
				detail := "could not be transferred"
				switch {
				case errors.Is(fetchErr, ai.ErrSSRFBlocked):
					detail = "resolves to a blocked network address"
				case errors.Is(fetchErr, errImportImageRejected):
					detail = "is not an allowed image format or exceeds the size ceiling"
				}
				out.warn(coreapi.ImportWarningExternalImageFetchFailed,
					fmt.Sprintf("external image %q %s and was kept as an ordinary link", sourceRef, detail), sourceRef)
				continue
			}
			data, mediaType = fetched.Data, fetched.MediaType
			sum := sha256.Sum256(data)
			sha = hex.EncodeToString(sum[:])
			size = int64(len(data))
		default:
			if meta, hasMeta := p.preparedLocalMeta[placeholder]; hasMeta {
				if meta.missing {
					out.warn(coreapi.ImportWarningImageUnavailable,
						fmt.Sprintf("image %q has no bytes in this upload and was degraded to text", sourceRef), sourceRef)
					continue
				}
				if meta.invalid {
					out.warn(coreapi.ImportWarningImageUnavailable,
						fmt.Sprintf("image %q is not an allowed image format within the size ceiling and was degraded to text", sourceRef), sourceRef)
					continue
				}
				mediaType = meta.mediaType
				sha = meta.sha
				size = meta.size
			} else {
				loaded, loadErr := p.loadLocalImage(placeholder, bytes)
				if loadErr != nil || len(loaded) == 0 {
					out.warn(coreapi.ImportWarningImageUnavailable,
						fmt.Sprintf("image %q has no bytes in this upload and was degraded to text", sourceRef), sourceRef)
					continue
				}
				detected, ok := validateImportImageBytes(loaded, sourceRef)
				if !ok {
					out.warn(coreapi.ImportWarningImageUnavailable,
						fmt.Sprintf("image %q is not an allowed image format within the size ceiling and was degraded to text", sourceRef), sourceRef)
					continue
				}
				data = loaded
				mediaType = detected
				sum := sha256.Sum256(data)
				sha = hex.EncodeToString(sum[:])
				size = int64(len(data))
			}
		}
		existing, hit, err := findImportAsset(p.ctx, p.tx, project, sha)
		if err != nil {
			return out, err
		}
		if hit {
			out.AssetIDs[placeholder] = existing
			out.Reused++
			out.warn(coreapi.ImportWarningImageDeduplicated,
				fmt.Sprintf("image %q reuses existing Asset %s with identical content", sourceRef, existing), sourceRef)
			continue
		}
		if ref.Kind != coreapi.ImportImageKindExternal && len(data) == 0 {
			candidateID := p.plannedEntityID("import-image-"+sha, "a")
			candidateKey := importAssetObjectKey(p.store, project, candidateID, 1, sha)
			if !(p.preuploaded != nil && p.preuploaded[candidateKey]) && !(p.preparedFailed != nil && p.preparedFailed[candidateKey]) {
				loaded, loadErr := p.loadLocalImage(placeholder, bytes)
				if loadErr != nil || len(loaded) == 0 {
					out.warn(coreapi.ImportWarningImageUnavailable,
						fmt.Sprintf("image %q has no bytes in this upload and was degraded to text", sourceRef), sourceRef)
					continue
				}
				data = loaded
				size = int64(len(data))
			}
		}
		name := importImageRefName(ref, mediaType)
		id, err := p.createImportAssetWithSize(project, folder, name, importAltText(ref), mediaType, sha, size, data)
		if errors.Is(err, ErrImportImageStorage) {
			out.warn(coreapi.ImportWarningImageUnavailable,
				fmt.Sprintf("image %q could not be stored because object storage is unavailable", sourceRef), sourceRef)
			continue
		}
		if err != nil {
			return out, err
		}
		out.AssetIDs[placeholder] = id
		out.Uploaded++
	}
	return out, nil
}

// fetchImage downloads one external image once per request: the validation
// and the authoritative pass of a staged import must judge the same bytes.
// A failed download is kept as well, so both passes degrade the image alike.
// prepareWorkerObjects fetches external images and uploads all new image and
// drawing objects to object storage BEFORE opening the write transaction.
// Rollback checks whether committed metadata already references an uploaded key
// so a fenced/aborted attempt never deletes a concurrently adopted object.
func (p *importImagePipeline) prepareWorkerObjects(ctx context.Context, db *pgxpool.Pool, project string, refs []coreapi.ImportImageRef, bytes map[string][]byte, fetchExternal bool, drawings []ImportDrawingSpec) {
	if p.preparedExternal == nil {
		p.preparedExternal = map[string]fetchedImportImage{}
	}
	if p.preparedAssets == nil {
		p.preparedAssets = map[string]string{}
	}
	if p.preparedDrawings == nil {
		p.preparedDrawings = map[string]string{}
	}
	if p.preuploaded == nil {
		p.preuploaded = map[string]bool{}
	}
	if p.preparedFailed == nil {
		p.preparedFailed = map[string]bool{}
	}
	if p.preparedLocalMeta == nil {
		p.preparedLocalMeta = map[string]preparedLocalImageMeta{}
	}
	registerWorkerCleanup := func(key string) {
		store := p.store
		p.cleanup = append(p.cleanup, func() {
			if db != nil {
				var referenced bool
				checkCtx, checkCancel := context.WithTimeout(context.Background(), 5*time.Second)
				err := db.QueryRow(checkCtx, `SELECT EXISTS(SELECT 1 FROM asset_versions WHERE object_key=$1)
 OR EXISTS(SELECT 1 FROM drawing_revisions WHERE svg_object_key=$1 OR png_object_key=$1 OR schema_object_key=$1)`, key).Scan(&referenced)
				checkCancel()
				if err != nil {
					slog.Default().Warn("failed to verify import object references during rollback; preserving object",
						"key", key, "error", err.Error())
					return
				}
				if referenced {
					return
				}
			}
			delCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if err := store.Delete(delCtx, key); err != nil {
				slog.Default().Error("orphaned import object after failed commit; unreferenced and never served",
					"key", key, "error", err.Error())
			}
		})
	}
	totalSteps := len(refs) + len(drawings)
	doneSteps := 0
	reportPrepare := func() {
		doneSteps++
		if p.onPrepareProgress != nil && totalSteps > 0 {
			p.onPrepareProgress(doneSteps, totalSteps)
		}
	}
	for _, ref := range refs {
		if ctx.Err() != nil {
			return
		}
		placeholder := string(ref.PlaceholderAssetId)
		var data []byte
		var mediaType string
		switch ref.Kind {
		case coreapi.ImportImageKindExternal:
			if !fetchExternal {
				reportPrepare()
				continue
			}
			parsed, _, urlErr := validateExternalImageURL(ref.SourceRef, p.allowLoopback, false)
			if urlErr != nil {
				reportPrepare()
				continue
			}
			targetURL := parsed.String()
			cached, ok := p.preparedExternal[targetURL]
			if !ok {
				fetched, fetchErr := fetchExternalImportImage(ctx, p.fetcher(), targetURL)
				cached = fetchedImportImage{image: fetched, err: fetchErr}
				p.preparedExternal[targetURL] = cached
			}
			if cached.err != nil {
				reportPrepare()
				continue
			}
			data, mediaType = cached.image.Data, cached.image.MediaType
		default:
			loaded, loadErr := p.loadLocalImage(placeholder, bytes)
			if loadErr != nil || len(loaded) == 0 {
				p.preparedLocalMeta[placeholder] = preparedLocalImageMeta{missing: true}
				reportPrepare()
				continue
			}
			detected, ok := validateImportImageBytes(loaded, ref.SourceRef)
			if !ok {
				p.preparedLocalMeta[placeholder] = preparedLocalImageMeta{invalid: true}
				reportPrepare()
				continue
			}
			data = loaded
			mediaType = detected
		}
		sum := sha256.Sum256(data)
		sha := hex.EncodeToString(sum[:])
		if ref.Kind != coreapi.ImportImageKindExternal {
			p.preparedLocalMeta[placeholder] = preparedLocalImageMeta{
				mediaType: mediaType,
				sha:       sha,
				size:      int64(len(data)),
			}
		}
		if p.preparedAssets[sha] != "" {
			reportPrepare()
			continue
		}
		if db != nil {
			if _, hit, err := findImportAsset(ctx, db, project, sha); err == nil && hit {
				reportPrepare()
				continue
			}
		}
		if p.store == nil {
			reportPrepare()
			continue
		}
		id := newEntityID("a")
		p.preparedAssets[sha] = id
		key := importAssetObjectKey(p.store, project, id, 1, sha)
		if err := p.store.Put(ctx, key, data, mediaType); err != nil {
			p.preparedFailed[key] = true
			reportPrepare()
			continue
		}
		p.preuploaded[key] = true
		registerWorkerCleanup(key)
		reportPrepare()
	}
	for _, drw := range drawings {
		if ctx.Err() != nil {
			return
		}
		placeholder := drw.PlaceholderDrawingID
		if placeholder == "" || p.preparedDrawings[placeholder] != "" || p.store == nil {
			reportPrepare()
			continue
		}
		if len(drw.SchemaBytes) == 0 || len(drw.SchemaBytes) > maxDrawingSchemaBytes {
			reportPrepare()
			continue
		}
		if _, schemaErr := transfer.ValidateDrawingSchema(string(drw.SchemaBytes)); schemaErr != nil {
			reportPrepare()
			continue
		}
		if len(drw.SvgBytes) == 0 || len(drw.SvgBytes) > maxDrawingSvgBytes || transfer.ValidateDrawingSVG(drw.SvgBytes) != nil {
			reportPrepare()
			continue
		}
		schemaSha := transfer.SHA256Hex(drw.SchemaBytes)
		svgSha := transfer.SHA256Hex(drw.SvgBytes)
		drawingID := newEntityID("drw")
		p.preparedDrawings[placeholder] = drawingID
		relSchema, relSvg, _ := drawingObjectKeys(project, drawingID, 1, schemaSha, svgSha, "", false)
		schemaKey := p.store.Key(relSchema)
		svgKey := p.store.Key(relSvg)
		if err := p.store.Put(ctx, schemaKey, drw.SchemaBytes, "application/json"); err != nil {
			p.preparedFailed[schemaKey] = true
			reportPrepare()
			continue
		}
		p.preuploaded[schemaKey] = true
		registerWorkerCleanup(schemaKey)
		if err := p.store.Put(ctx, svgKey, drw.SvgBytes, "image/svg+xml"); err != nil {
			p.preparedFailed[svgKey] = true
			reportPrepare()
			continue
		}
		p.preuploaded[svgKey] = true
		registerWorkerCleanup(svgKey)
		reportPrepare()
	}
}

func (p *importImagePipeline) fetchImage(rawURL string) (externalImportImage, error) {
	if p.session == nil {
		if p.preparedExternal != nil {
			if cached, ok := p.preparedExternal[rawURL]; ok {
				return cached.image, cached.err
			}
		}
		return fetchExternalImportImage(p.ctx, p.fetcher(), rawURL)
	}
	wire := p.session.wire
	if cached, ok := wire.importImages[rawURL]; ok {
		return cached.image, cached.err
	}
	image, err := fetchExternalImportImage(p.ctx, p.fetcher(), rawURL)
	if wire.importImages == nil {
		wire.importImages = map[string]fetchedImportImage{}
	}
	wire.importImages[rawURL] = fetchedImportImage{image: image, err: err}
	return image, err
}

// externalImportImage is one successfully fetched, validated image blob.
type externalImportImage struct {
	Data      []byte
	MediaType string
	FinalURL  string
}

// fetchExternalImportImage downloads one Markdown http(s) image under the
// shared SSRF policy plus the 8 MiB / whitelist / decodability checks. A
// private or loopback target surfaces ai.ErrSSRFBlocked.
func fetchExternalImportImage(ctx context.Context, client *http.Client, rawURL string) (externalImportImage, error) {
	if client == nil {
		client = newExternalImageHTTPClient(externalImageFetchTimeout)
	}
	fetched, reject := fetchAndValidateExternalImage(ctx, client, rawURL)
	if reject != nil {
		return externalImportImage{}, errImportImageRejected
	}
	return externalImportImage{Data: fetched.data, MediaType: fetched.mediaType, FinalURL: fetched.finalURL}, nil
}

// replaceImportImagePlaceholders walks a KDoc body and substitutes every image
// placeholder with its resolved Asset id. An unresolved external image becomes
// a link paragraph (keeping alt text and URL); an unresolved local/embedded
// image becomes an explicit "image unavailable" paragraph. The input is never
// mutated.
func replaceImportImagePlaceholders(body map[string]any, resolved map[string]string, refs []coreapi.ImportImageRef) (map[string]any, error) {
	clone, err := cloneKDocMap(body)
	if err != nil {
		return nil, err
	}
	if clone == nil {
		return nil, errImportBodyShape
	}
	externalURLs := make(map[string]string, len(refs))
	for _, ref := range refs {
		if ref.Kind == coreapi.ImportImageKindExternal {
			externalURLs[string(ref.PlaceholderAssetId)] = ref.SourceRef
		}
	}
	var transform func(value any) any
	transform = func(value any) any {
		switch node := value.(type) {
		case []any:
			out := make([]any, 0, len(node))
			for _, item := range node {
				out = append(out, transform(item))
			}
			return out
		case map[string]any:
			if assetID, alt, ok := importImageSource(node); ok {
				if real, hit := resolved[assetID]; hit && real != "" {
					attrs, _ := node["attrs"].(map[string]any)
					if attrs == nil {
						attrs = map[string]any{}
						node["attrs"] = attrs
					}
					attrs["assetId"] = real
					return node
				}
				return importImageFallback(node, externalURLs[assetID], alt)
			}
			for key, item := range node {
				// `attrs` never carries block ids; skipping it keeps image
				// attribute maps assetId-only and everything else untouched.
				if key == "attrs" {
					continue
				}
				node[key] = transform(item)
			}
			return node
		default:
			return value
		}
	}
	updated, ok := transform(clone).(map[string]any)
	if !ok {
		return nil, errImportBodyShape
	}
	return updated, nil
}

// rewriteDocumentLinkPlaceholders replaces every documentLink target that
// still names a same-import placeholder with its real documentId.
func rewriteDocumentLinkPlaceholders(body map[string]any, resolved map[string]string) {
	var transform func(value any)
	transform = func(value any) {
		switch node := value.(type) {
		case []any:
			for _, item := range node {
				transform(item)
			}
		case map[string]any:
			if node["type"] == "documentLink" {
				if attrs, ok := node["attrs"].(map[string]any); ok {
					if docID, _ := attrs["documentId"].(string); docID != "" {
						if real, hit := resolved[docID]; hit && real != "" {
							attrs["documentId"] = real
						}
					}
				}
			}
			for key, item := range node {
				if key == "attrs" {
					continue
				}
				transform(item)
			}
		}
	}
	transform(body)
}

// importImageFallback renders an unresolved image as ordinary content: a KDoc
// link when the URL satisfies the frozen href pattern, otherwise plain text.
// The block id is preserved so ids stay unique and references do not move.
func importImageFallback(block map[string]any, href, alt string) map[string]any {
	id, _ := block["id"].(string)
	label := strings.TrimSpace(alt)
	if label == "" {
		if href != "" {
			label = href
		} else {
			label = "image unavailable"
		}
	}
	var inline map[string]any
	if href != "" && transfer.IsSafeKDocLinkHref(href) {
		inline = map[string]any{
			"type":  "text",
			"text":  label,
			"marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": href}}},
		}
	} else {
		inline = map[string]any{"type": "text", "text": "[" + label + "]"}
	}
	return map[string]any{
		"type":    "paragraph",
		"id":      id,
		"content": []any{inline},
	}
}

// importImageSource returns the placeholder asset id and alt text of an image
// block, when it is one.
func importImageSource(node map[string]any) (string, string, bool) {
	if node["type"] != "image" {
		return "", "", false
	}
	attrs, ok := node["attrs"].(map[string]any)
	if !ok {
		return "", "", false
	}
	assetID, _ := attrs["assetId"].(string)
	alt, _ := attrs["altText"].(string)
	if assetID == "" {
		return "", "", false
	}
	return assetID, alt, true
}

// mergeImportWarnings concatenates warning lists, capped at the frozen limit.
func mergeImportWarnings(lists ...[]coreapi.ImportWarning) []coreapi.ImportWarning {
	out := make([]coreapi.ImportWarning, 0, transfer.MaxImportWarnings)
	for _, list := range lists {
		for _, warning := range list {
			if len(out) >= transfer.MaxImportWarnings {
				return out
			}
			out = append(out, warning)
		}
	}
	return out
}

// ImportWarningsOrEmpty normalizes a nil warning slice for the wire contract.
func ImportWarningsOrEmpty(warnings []coreapi.ImportWarning) []coreapi.ImportWarning {
	if warnings == nil {
		return []coreapi.ImportWarning{}
	}
	return warnings
}

// importNullableID builds the nullable id used by image references.
func importNullableID(value string) nullable.Nullable[coreapi.Id] {
	if value == "" {
		return nullable.NewNullNullable[coreapi.Id]()
	}
	return nullable.NewNullableWithValue(coreapi.Id(value))
}

// ImportDrawingSpec describes one paired .svg + .drawing.json drawing
// extracted from a Space Markdown ZIP archive for atomic Project creation.
type ImportDrawingSpec struct {
	PlaceholderDrawingID string
	SourceSvgPath        string
	Title                string
	WidthPx              int
	HeightPx             int
	SvgBytes             []byte
	SchemaBytes          []byte
}

// importDrawingOutcome holds placeholderDrawingId -> real drawingId mappings
// and any degradation warnings produced while persisting drawings.
type importDrawingOutcome struct {
	DrawingIDs map[string]string
	Warnings   []coreapi.ImportWarning
}

// resolveDrawings validates and atomically stores every paired drawing from a
// Space Markdown ZIP archive as a brand-new Project drawing (version: 1).
// Objects are written to object storage before metadata rows; rollback removes
// written objects if the surrounding transaction does not commit.
func (p *importImagePipeline) resolveDrawings(project, actorID string, drawings []ImportDrawingSpec) (importDrawingOutcome, error) {
	out := importDrawingOutcome{
		DrawingIDs: make(map[string]string, len(drawings)),
		Warnings:   []coreapi.ImportWarning{},
	}
	if len(drawings) == 0 {
		return out, nil
	}
	var createdBy *string
	if strings.TrimSpace(actorID) != "" {
		v := strings.TrimSpace(actorID)
		createdBy = &v
	}
	for _, drw := range drawings {
		placeholder := drw.PlaceholderDrawingID
		if placeholder == "" {
			continue
		}
		if len(drw.SchemaBytes) == 0 || len(drw.SchemaBytes) > maxDrawingSchemaBytes {
			out.Warnings = append(out.Warnings, source.NewCoreAPIImportWarning(
				coreapi.ImportWarningImageUnavailable,
				fmt.Sprintf("drawing schema for %q exceeded size limit or was empty and degraded", drw.SourceSvgPath),
				drw.SourceSvgPath,
			))
			continue
		}
		schemaObj, schemaErr := transfer.ValidateDrawingSchema(string(drw.SchemaBytes))
		if schemaErr != nil {
			out.Warnings = append(out.Warnings, source.NewCoreAPIImportWarning(
				coreapi.ImportWarningImageUnavailable,
				fmt.Sprintf("drawing schema for %q failed validation and degraded", drw.SourceSvgPath),
				drw.SourceSvgPath,
			))
			continue
		}
		if len(drw.SvgBytes) == 0 || len(drw.SvgBytes) > maxDrawingSvgBytes || transfer.ValidateDrawingSVG(drw.SvgBytes) != nil {
			out.Warnings = append(out.Warnings, source.NewCoreAPIImportWarning(
				coreapi.ImportWarningImageUnavailable,
				fmt.Sprintf("drawing SVG %q failed security validation and degraded", drw.SourceSvgPath),
				drw.SourceSvgPath,
			))
			continue
		}
		if p.store == nil {
			out.Warnings = append(out.Warnings, source.NewCoreAPIImportWarning(
				coreapi.ImportWarningImageUnavailable,
				fmt.Sprintf("drawing %q could not be stored because object storage is unavailable", drw.SourceSvgPath),
				drw.SourceSvgPath,
			))
			continue
		}

		widthPx, heightPx := drw.WidthPx, drw.HeightPx
		if widthPx < 1 || heightPx < 1 {
			widthPx, heightPx = transfer.ExtractSVGDimensions(drw.SvgBytes)
		}
		if widthPx > maxDrawingDimensionPx {
			widthPx = maxDrawingDimensionPx
		}
		if heightPx > maxDrawingDimensionPx {
			heightPx = maxDrawingDimensionPx
		}
		title := strings.TrimSpace(drw.Title)
		if utf8.RuneCountInString(title) > maxDrawingTitleRunes {
			runes := []rune(title)
			title = strings.TrimSpace(string(runes[:maxDrawingTitleRunes]))
		}
		extractedText := transfer.ExtractDrawingText(schemaObj)
		schemaSha := transfer.SHA256Hex(drw.SchemaBytes)
		svgSha := transfer.SHA256Hex(drw.SvgBytes)

		drawingID := p.plannedEntityID("import-drawing-"+placeholder, "drw")
		relSchema, relSvg, _ := drawingObjectKeys(project, drawingID, 1, schemaSha, svgSha, "", false)
		schemaKey := p.store.Key(relSchema)
		svgKey := p.store.Key(relSvg)

		if err := p.storeObject(schemaKey, assetUpload{mediaType: "application/json", body: drw.SchemaBytes}); err != nil {
			if errors.Is(err, ErrImportImageStorage) {
				out.Warnings = append(out.Warnings, source.NewCoreAPIImportWarning(
					coreapi.ImportWarningImageUnavailable,
					fmt.Sprintf("drawing %q could not be stored because object storage is unavailable", drw.SourceSvgPath),
					drw.SourceSvgPath,
				))
				continue
			}
			return out, err
		}
		if err := p.storeObject(svgKey, assetUpload{mediaType: "image/svg+xml", body: drw.SvgBytes}); err != nil {
			if errors.Is(err, ErrImportImageStorage) {
				out.Warnings = append(out.Warnings, source.NewCoreAPIImportWarning(
					coreapi.ImportWarningImageUnavailable,
					fmt.Sprintf("drawing %q could not be stored because object storage is unavailable", drw.SourceSvgPath),
					drw.SourceSvgPath,
				))
				continue
			}
			return out, err
		}

		if _, err := p.tx.Exec(p.ctx, `INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
 VALUES($1, $2, $3, 1, $4)`, drawingID, project, title, createdBy); err != nil {
			return out, err
		}
		if _, err := p.tx.Exec(p.ctx, `INSERT INTO drawing_revisions(
 drawing_id, version, project_id,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 width_px, height_px, extracted_text, created_by_user_id)
 VALUES($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
			drawingID, project,
			schemaKey, schemaSha, len(drw.SchemaBytes),
			svgKey, svgSha, len(drw.SvgBytes),
			widthPx, heightPx, extractedText, createdBy); err != nil {
			return out, err
		}
		out.DrawingIDs[placeholder] = drawingID
	}
	return out, nil
}

// replaceImportDrawingPlaceholders rewrites every drawingBlock placeholder
// drawingId to its newly created Project drawingId (version 1). Any unresolved
// placeholder degrades safely to a text paragraph preserving the block id.
func replaceImportDrawingPlaceholders(body map[string]any, resolved map[string]string) (map[string]any, error) {
	clone, err := cloneKDocMap(body)
	if err != nil {
		return nil, err
	}
	if clone == nil {
		return nil, errImportBodyShape
	}
	var transform func(value any) any
	transform = func(value any) any {
		switch node := value.(type) {
		case []any:
			out := make([]any, 0, len(node))
			for _, item := range node {
				out = append(out, transform(item))
			}
			return out
		case map[string]any:
			if node["type"] == "drawingBlock" {
				attrs, _ := node["attrs"].(map[string]any)
				placeholder, _ := attrs["drawingId"].(string)
				if real, hit := resolved[placeholder]; hit && real != "" {
					if attrs == nil {
						attrs = map[string]any{}
						node["attrs"] = attrs
					}
					attrs["drawingId"] = real
					attrs["version"] = float64(1)
					return node
				}
				id, _ := node["id"].(string)
				title, _ := attrs["title"].(string)
				label := strings.TrimSpace(title)
				if label == "" {
					label = "画板不可用"
				} else {
					label = "画板不可用: " + label
				}
				return map[string]any{
					"type":    "paragraph",
					"id":      id,
					"content": []any{map[string]any{"type": "text", "text": "[" + label + "]"}},
				}
			}
			for key, item := range node {
				if key == "attrs" {
					continue
				}
				node[key] = transform(item)
			}
			return node
		default:
			return value
		}
	}
	updated, ok := transform(clone).(map[string]any)
	if !ok {
		return nil, errImportBodyShape
	}
	return updated, nil
}
