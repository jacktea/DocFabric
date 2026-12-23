package worker

// P2-T111 (ADR-061 D5): the asynchronous Markdown-archive import.
//
// Core stages the confirmed ZIP under transfer/imports/<orgId>/<jobId>/upload.zip
// and advances the job from `pending_confirm` to `queued` with a
// transfer.job.v1 dispatch event. This consumer claims the job row, pulls the
// staged bytes back, rebuilds the symmetrical Space tree parent-before-child,
// uploads or deduplicates every referenced image in the owning Project,
// rewrites the same-archive documentLink placeholders to the real Document
// identities it just created, writes one draft WorkingCopy per Document and
// finally deletes the staged object.
//
// Every write happens inside ONE transaction with the Core change context, so
// the existing core.change.v1 triggers emit the admin-search and chunk
// projection events exactly like any other draft create. Nothing here touches a
// Revision, review state or Publication.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
)

// Import job error codes (shape: 1..64 uppercase chars).
const (
	ErrorCodeImportPayloadInvalid   = "IMPORT_PAYLOAD_INVALID"
	ErrorCodeImportArchiveUnsafe    = "IMPORT_ARCHIVE_UNSAFE"
	ErrorCodeImportStorageMissing   = "IMPORT_STAGING_UNAVAILABLE"
	ErrorCodeImportSourceChanged    = "IMPORT_SOURCE_CHANGED"
	ErrorCodeImportTreeInvalid      = "IMPORT_TREE_INVALID"
	ErrorCodeImportJobInterrupted   = "IMPORT_JOB_INTERRUPTED"
	ErrorCodeImportPreviewExpired   = "IMPORT_PREVIEW_EXPIRED"
	ErrorCodeImportScopeUnavailable = "IMPORT_SCOPE_UNAVAILABLE"
)

// importJobInput is the Core-produced commit payload (input_payload shape).
type importJobInput struct {
	Locale               string `json:"locale"`
	Audience             string `json:"audience"`
	ParentNodeID         string `json:"parentNodeId"`
	AssetFolderID        string `json:"assetFolderId"`
	ImportExternalImages bool   `json:"importExternalImages"`
	SpaceID              string `json:"spaceId"`
	OrganizationID       string `json:"organizationId"`
	FileName             string `json:"fileName"`
	SourceSha256         string `json:"sourceSha256"`
	StorageKey           string `json:"storageKey"`
	ProgressTotal        int    `json:"progressTotal"`
}

// importJobOutput is the ImportJobResult written to result_payload.
type importJobOutput struct {
	FoldersCreated   int                     `json:"foldersCreated"`
	DocumentsCreated int                     `json:"documentsCreated"`
	AssetsUploaded   int                     `json:"assetsUploaded"`
	AssetsReused     int                     `json:"assetsReused"`
	LinksResolved    int                     `json:"linksResolved"`
	LinksUnresolved  int                     `json:"linksUnresolved"`
	Warnings         []coreapi.ImportWarning `json:"warnings"`
	CreatedSpaceID   string                  `json:"createdSpaceId,omitempty"`
	VariantsCreated  *int                    `json:"variantsCreated,omitempty"`
	DrawingsCreated  *int                    `json:"drawingsCreated,omitempty"`
	DrawingsReused   *int                    `json:"drawingsReused,omitempty"`
	SnippetsCreated  *int                    `json:"snippetsCreated,omitempty"`
	SnippetsReused   *int                    `json:"snippetsReused,omitempty"`
	FilesCreated     *int                    `json:"filesCreated,omitempty"`
	BoardsCreated    *int                    `json:"boardsCreated,omitempty"`
}

// nativeImportJobInput is the Core-produced commit payload for
// import_space_native and import_new_space_native jobs.
type nativeImportJobInput struct {
	Mode                string                  `json:"mode"`
	OrganizationID      string                  `json:"organizationId"`
	ProjectID           string                  `json:"projectId"`
	SpaceID             string                  `json:"spaceId"`
	ParentNodeID        string                  `json:"parentNodeId"`
	AssetFolderID       string                  `json:"assetFolderId"`
	FileName            string                  `json:"fileName"`
	SourceSha256        string                  `json:"sourceSha256"`
	StorageKey          string                  `json:"storageKey"`
	ProgressTotal       int                     `json:"progressTotal"`
	SpaceNameOverride   *string                 `json:"spaceNameOverride"`
	SpaceSlugOverride   *string                 `json:"spaceSlugOverride"`
	SnippetFallbackMode string                  `json:"snippetFallbackMode"`
	PreviewWarnings     []coreapi.ImportWarning `json:"previewWarnings"`
}

// runImportJob executes one claimed import_markdown_zip job and records its
// terminal state. The staged object is deleted only after a successful commit.
func (s *TransferScheduler) runImportJob(ctx context.Context, job transferJobRecord) error {
	var input importJobInput
	if len(job.input) == 0 || json.Unmarshal(job.input, &input) != nil || input.StorageKey == "" ||
		!idShape(input.SpaceID) || !idShape(input.OrganizationID) || input.Locale == "" {
		return s.finishFailed(ctx, job, ErrorCodeImportPayloadInvalid,
			"import job payload is not a valid archive commit", false)
	}
	if s.cfg.Store == nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing, "object storage is not configured", true)
	}
	tmpFile, err := os.CreateTemp("", "docfabric-worker-import-*.zip")
	if err != nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
			"the worker could not create a temporary staging file for import", true)
	}
	tmpPath := tmpFile.Name()
	fileClosed := false
	cleanupTmp := func() {
		if !fileClosed {
			_ = tmpFile.Close()
			fileClosed = true
		}
		_ = os.Remove(tmpPath)
	}
	defer cleanupTmp()

	hasher := sha256.New()
	mw := io.MultiWriter(tmpFile, hasher)
	rc, getErr := s.cfg.Store.GetStream(ctx, input.StorageKey, 0)
	if getErr != nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
			"the staged import archive could not be read from object storage", true)
	}
	copied, copyErr := io.Copy(mw, rc)
	closeErr := rc.Close()
	if copyErr != nil || closeErr != nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
			"the staged import archive could not be streamed from object storage", true)
	}
	written := copied

	actualSha := hex.EncodeToString(hasher.Sum(nil))
	if input.SourceSha256 != "" && actualSha != input.SourceSha256 {
		return s.finishFailed(ctx, job, ErrorCodeImportSourceChanged,
			"the staged import archive no longer matches the digest the preview was built from", false)
	}
	maxDocs := s.cfg.ImportMaxDocuments
	if maxDocs <= 0 {
		maxDocs = 10000
	}
	maxFiles := s.cfg.ImportMaxFiles
	if maxFiles <= 0 {
		maxFiles = max(40000, maxDocs*8)
	}
	parsedArchive, err := markdown.ParseArchiveReader(tmpFile, written, actualSha, markdown.ArchiveParseOptions{
		MaxCompressedBytes:   s.cfg.ImportArchiveMaxBytes,
		MaxUncompressedBytes: s.cfg.ImportArchiveMaxUncompressedBytes,
		MaxDocuments:         maxDocs,
		MaxFiles:             maxFiles,
		SkipImageBytes:       true,
	})
	if err != nil || parsedArchive.State != transfer.ImportArchiveStateReady {
		return s.finishFailed(ctx, job, ErrorCodeImportArchiveUnsafe,
			"the staged import archive can no longer be enumerated safely", false)
	}
	_, err = s.importArchive(ctx, job, input, parsedArchive)
	cleanupTmp()
	if err != nil {
		if errors.Is(err, errTransferFenced) {
			return err
		}
		code, message, retryable := classifyImportError(err)
		s.logger.Warn("import archive failed", "job_id", job.id, "code", code, "error", err.Error())
		return s.finishFailed(ctx, job, code, message, retryable)
	}
	// The staged package is consumed ONLY after importArchive committed both the
	// imported content and the succeeded job status under fencing.
	if err := s.cfg.Store.Delete(ctx, input.StorageKey); err != nil {
		s.logger.Warn("consumed import staging object could not be deleted; tombstone recorded for retry",
			"job_id", job.id, "error", err.Error())
		recordObjectTombstone(ctx, s.pool, "transfer", job.id, input.StorageKey, err)
	}
	return nil
}

// runNativeImportJob executes one claimed import_space_native or
// import_new_space_native job using core.CommitNativePackageImport so all Core
// table writes stay routed through the core package (ADR-074 / ADR-078).
func (s *TransferScheduler) runNativeImportJob(ctx context.Context, job transferJobRecord) error {
	var input nativeImportJobInput
	if len(job.input) == 0 || json.Unmarshal(job.input, &input) != nil || input.StorageKey == "" ||
		!idShape(input.OrganizationID) || !idShape(input.ProjectID) {
		return s.finishFailed(ctx, job, ErrorCodeImportPayloadInvalid,
			"native import job payload is not a valid commit", false)
	}
	mode := core.NativeImportMode(input.Mode)
	if job.jobType == "import_new_space_native" {
		mode = core.NativeImportModeNewSpace
	} else if job.jobType == "import_space_native" {
		mode = core.NativeImportModeExistingSpace
	}
	if mode == core.NativeImportModeExistingSpace && !idShape(input.SpaceID) {
		return s.finishFailed(ctx, job, ErrorCodeImportPayloadInvalid,
			"existing space native import requires a valid spaceId", false)
	}
	if input.ProjectID != job.project {
		return s.finishFailed(ctx, job, ErrorCodeImportScopeUnavailable,
			"native import project does not match job scope", false)
	}
	if s.cfg.Store == nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing, "object storage is not configured", true)
	}

	tmpFile, err := os.CreateTemp("", "docfabric-worker-native-import-*.dfpkg")
	if err != nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
			"the worker could not create a temporary staging file for native import", true)
	}
	tmpPath := tmpFile.Name()
	fileClosed := false
	cleanupTmp := func() {
		if !fileClosed {
			_ = tmpFile.Close()
			fileClosed = true
		}
		_ = os.Remove(tmpPath)
	}
	defer cleanupTmp()

	hasher := sha256.New()
	rc, getErr := s.cfg.Store.GetStream(ctx, input.StorageKey, 0)
	if getErr != nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
			"the staged native package could not be read from object storage", true)
	}
	_, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), rc)
	closeErr := rc.Close()
	if copyErr != nil || closeErr != nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
			"the staged native package could not be streamed from object storage", true)
	}
	actualSha := hex.EncodeToString(hasher.Sum(nil))
	if input.SourceSha256 != "" && actualSha != input.SourceSha256 {
		return s.finishFailed(ctx, job, ErrorCodeImportSourceChanged,
			"the staged native package no longer matches the digest the preview was built from", false)
	}
	if closeTmpErr := tmpFile.Close(); closeTmpErr != nil {
		return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
			"failed finalizing temporary native package file", true)
	}
	fileClosed = true

	nativeMaxDocs := s.cfg.ImportMaxDocuments
	if nativeMaxDocs <= 0 {
		nativeMaxDocs = 10000
	}
	nativeMaxFiles := s.cfg.ImportMaxFiles
	if nativeMaxFiles <= 0 {
		nativeMaxFiles = max(40000, nativeMaxDocs*8)
	}
	arch, closer, openErr := nativepkg.OpenArchiveFile(tmpPath, &nativepkg.ReadOptions{
		MaxDocuments: nativeMaxDocs,
		MaxFiles:     nativeMaxFiles,
	})
	if openErr != nil {
		code, message, retryable := classifyImportError(openErr)
		s.logger.Warn("native package open failed", "job_id", job.id, "code", code, "error", openErr.Error())
		return s.finishFailed(ctx, job, code, message, retryable)
	}
	defer func() {
		if closer != nil {
			_ = closer.Close()
		}
	}()

	nativeDocTotal := job.progressTotal
	if nativeDocTotal < len(arch.Documents) {
		nativeDocTotal = len(arch.Documents)
	}
	nativeTracker := newTransferProgressTracker(nativeDocTotal, func(pCtx context.Context, current int) (bool, error) {
		return s.progressImport(pCtx, job.id, job.attempts, current)
	})
	nativePrepareMax := 0
	if len(arch.Assets)+len(arch.Drawings) > 0 {
		nativePrepareMax = (nativeTracker.maxLive * 2) / 5
	}
	commitRes, err := core.CommitNativePackageImport(ctx, s.pool, s.cfg.Store, core.NativeImportCommitInput{
		Mode:                mode,
		OrganizationID:      input.OrganizationID,
		ProjectID:           input.ProjectID,
		SpaceID:             input.SpaceID,
		ActorID:             derefOrEmpty(job.createdBy),
		ParentNodeID:        input.ParentNodeID,
		AssetFolderID:       input.AssetFolderID,
		SpaceNameOverride:   input.SpaceNameOverride,
		SpaceSlugOverride:   input.SpaceSlugOverride,
		SnippetFallbackMode: input.SnippetFallbackMode,
		Archive:             arch,
		PreviewWarnings:     input.PreviewWarnings,
		VerifyFence: func(vCtx context.Context, tx pgx.Tx) error {
			var currentStatus string
			var currentAttempts int
			if qErr := tx.QueryRow(vCtx, `SELECT status, attempts FROM document_transfer_jobs WHERE id=$1`, job.id).Scan(&currentStatus, &currentAttempts); qErr != nil {
				if errors.Is(qErr, pgx.ErrNoRows) {
					return errTransferFenced
				}
				return qErr
			}
			if currentStatus != "running" || currentAttempts != job.attempts {
				return errTransferFenced
			}
			return nil
		},
		OnPrepareProgress: func(done, total int) {
			if pErr := nativeTracker.report(ctx, mapTransferProgressRange(0, nativePrepareMax, done, total)); pErr != nil && !errors.Is(pErr, errTransferFenced) {
				s.logger.Debug("native import prepare progress update failed", "job_id", job.id, "error", pErr.Error())
			}
		},
		OnProgress: func(pCtx context.Context, documentsCreated int) error {
			return nativeTracker.report(pCtx, mapTransferProgressRange(nativePrepareMax, nativeTracker.maxLive, documentsCreated, len(arch.Documents)))
		},
		BeforeCommitTx: s.cfg.BeforeNativeImportCommitTx,
		OnCommitTx: func(cCtx context.Context, tx pgx.Tx, res core.NativeImportCommitResult) error {
			variants := res.VariantsCreated
			drwCreated := res.DrawingsCreated
			drwReused := res.DrawingsReused
			snpCreated := res.SnippetsCreated
			snpReused := res.SnippetsReused
			filesCreated := res.FilesCreated
			boardsCreated := res.BoardsCreated
			out := importJobOutput{
				FoldersCreated:   res.FoldersCreated,
				DocumentsCreated: res.DocumentsCreated,
				AssetsUploaded:   res.AssetsUploaded,
				AssetsReused:     res.AssetsReused,
				LinksResolved:    res.LinksResolved,
				LinksUnresolved:  res.LinksUnresolved,
				Warnings:         res.Warnings,
				CreatedSpaceID:   res.CreatedSpaceID,
				VariantsCreated:  &variants,
				DrawingsCreated:  &drwCreated,
				DrawingsReused:   &drwReused,
				SnippetsCreated:  &snpCreated,
				SnippetsReused:   &snpReused,
				FilesCreated:     &filesCreated,
				BoardsCreated:    &boardsCreated,
			}
			return finishImportSucceededTx(cCtx, tx, job, out)
		},
	})
	cleanupTmp()
	if err != nil {
		if errors.Is(err, errTransferFenced) {
			return err
		}
		code, message, retryable := classifyImportError(err)
		s.logger.Warn("native import failed", "job_id", job.id, "code", code, "error", err.Error())
		return s.finishFailed(ctx, job, code, message, retryable)
	}
	if err := s.cfg.Store.Delete(ctx, input.StorageKey); err != nil {
		s.logger.Warn("consumed native import staging object could not be deleted; tombstone recorded for retry",
			"job_id", job.id, "error", err.Error())
		recordObjectTombstone(ctx, s.pool, "transfer", job.id, input.StorageKey, err)
	}
	s.logger.Info("native import job succeeded",
		"job_id", job.id, "created_space_id", commitRes.CreatedSpaceID,
		"documents", commitRes.DocumentsCreated, "variants", commitRes.VariantsCreated,
		"folders", commitRes.FoldersCreated, "assets_uploaded", commitRes.AssetsUploaded,
		"assets_reused", commitRes.AssetsReused, "drawings_created", commitRes.DrawingsCreated,
		"drawings_reused", commitRes.DrawingsReused, "snippets_created", commitRes.SnippetsCreated,
		"snippets_reused", commitRes.SnippetsReused, "warnings", len(commitRes.Warnings))
	if s.cfg.Metrics != nil {
		s.cfg.Metrics.RecordTransferJob(job.direction, "succeeded")
	}
	return nil
}

// idShape mirrors the Core id lexical rule without importing the domain package.
func idShape(value string) bool {
	if value == "" || len(value) > 128 {
		return false
	}
	for i, r := range value {
		switch {
		case r >= 'A' && r <= 'Z', r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '_', r == '-':
			if i == 0 && (r == '_' || r == '-') {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// importArchive prepares external images and object storage uploads OUTSIDE any
// database transaction, then delegates transactional tree persistence and
// job completion to core.CommitSpaceImportTree under attempt fencing.
func (s *TransferScheduler) importArchive(ctx context.Context, job transferJobRecord, input importJobInput, archive *markdown.ParsedArchive) (importJobOutput, error) {
	output := importJobOutput{
		LinksResolved:   archive.LinkStats.Resolved,
		LinksUnresolved: archive.LinkStats.Unresolved,
		Warnings:        core.ImportWarningsOrEmpty(source.ToCoreAPIImportWarnings(archive.Warnings)),
	}

	// 1) Short unlocked pre-check before touching external URLs or S3.
	var project, lifecycle, spaceLifecycle string
	if err := s.pool.QueryRow(ctx, `SELECT p.id,p.lifecycle,s.lifecycle FROM spaces s
 JOIN projects p ON p.id=s.project_id WHERE s.id=$1`, input.SpaceID).Scan(&project, &lifecycle, &spaceLifecycle); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return output, core.ErrImportScopeGone
		}
		return output, err
	}
	if lifecycle == "archived" || spaceLifecycle == "archived" {
		return output, core.ErrImportArchived
	}
	if project != job.project {
		return output, core.ErrImportScopeGone
	}
	if input.AssetFolderID != "" {
		var folderExists bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM asset_folders WHERE id=$1 AND project_id=$2)`, input.AssetFolderID, project).Scan(&folderExists); err != nil {
			return output, err
		}
		if !folderExists {
			return output, core.ErrImportScopeGone
		}
	}

	drawingSpecs := make([]core.ImportDrawingSpec, 0, len(archive.Drawings))
	for _, drw := range archive.Drawings {
		drawingSpecs = append(drawingSpecs, core.ImportDrawingSpec{
			PlaceholderDrawingID: drw.PlaceholderDrawingID,
			SourceSvgPath:        drw.SourceSvgPath,
			Title:                drw.Title,
			WidthPx:              drw.WidthPx,
			HeightPx:             drw.HeightPx,
			SvgBytes:             drw.SvgBytes,
			SchemaBytes:          drw.SchemaBytes,
		})
	}
	orderedDocs := make([]core.ImportDocInput, 0, len(archive.OrderedDocs))
	for _, target := range archive.OrderedDocs {
		orderedDocs = append(orderedDocs, core.ImportDocInput{
			PlaceholderDocID: target.PlaceholderDocID,
			EntryPath:        target.EntryPath,
			Body:             target.Parsed.Body,
		})
	}

	importDocTotal := job.progressTotal
	if importDocTotal < len(orderedDocs) {
		importDocTotal = len(orderedDocs)
	}
	importTracker := newTransferProgressTracker(importDocTotal, func(pCtx context.Context, current int) (bool, error) {
		return s.progressImport(pCtx, job.id, job.attempts, current)
	})
	importPrepareMax := 0
	if len(archive.Images)+len(drawingSpecs) > 0 {
		importPrepareMax = (importTracker.maxLive * 2) / 5
	}
	commitRes, err := core.CommitSpaceImportTree(ctx, s.pool, s.cfg.Store, core.SpaceImportCommitInput{
		ProjectID:            project,
		SpaceID:              input.SpaceID,
		ActorID:              derefOrEmpty(job.createdBy),
		Locale:               input.Locale,
		Audience:             input.Audience,
		ParentNodeID:         input.ParentNodeID,
		AssetFolderID:        input.AssetFolderID,
		ImportExternalImages: input.ImportExternalImages,
		ArchiveWarnings:      source.ToCoreAPIImportWarnings(archive.Warnings),
		ImageRefs:            source.ToCoreAPIImportImageRefs(archive.Images),
		ImageBytes:           archive.ImageBytes,
		Drawings:             drawingSpecs,
		Tree:                 convertImportTree(archive.Tree),
		OrderedDocs:          orderedDocs,
		ImageLoader: func(placeholderAssetID string) ([]byte, error) {
			return archive.ReadImageBytes(placeholderAssetID, core.MaxImportImageBytes)
		},
		VerifyFence: func(ctx context.Context, tx pgx.Tx) error {
			var currentStatus string
			var currentAttempts int
			if err := tx.QueryRow(ctx, `SELECT status, attempts FROM document_transfer_jobs WHERE id=$1`, job.id).Scan(&currentStatus, &currentAttempts); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errTransferFenced
				}
				return err
			}
			if currentStatus != "running" || currentAttempts != job.attempts {
				return errTransferFenced
			}
			return nil
		},
		OnPrepareProgress: func(done, total int) {
			if pErr := importTracker.report(ctx, mapTransferProgressRange(0, importPrepareMax, done, total)); pErr != nil && !errors.Is(pErr, errTransferFenced) {
				s.logger.Debug("import prepare progress update failed", "job_id", job.id, "error", pErr.Error())
			}
		},
		OnProgress: func(ctx context.Context, documentsCreated int) error {
			return importTracker.report(ctx, mapTransferProgressRange(importPrepareMax, importTracker.maxLive, documentsCreated, len(orderedDocs)))
		},
		OnCommitTx: func(ctx context.Context, tx pgx.Tx, res core.SpaceImportCommitResult) error {
			out := importJobOutput{
				FoldersCreated:   res.FoldersCreated,
				DocumentsCreated: res.DocumentsCreated,
				AssetsUploaded:   res.AssetsUploaded,
				AssetsReused:     res.AssetsReused,
				LinksResolved:    output.LinksResolved,
				LinksUnresolved:  output.LinksUnresolved,
				Warnings:         res.Warnings,
			}
			return finishImportSucceededTx(ctx, tx, job, out)
		},
	})
	if err != nil {
		return output, err
	}
	output.FoldersCreated = commitRes.FoldersCreated
	output.DocumentsCreated = commitRes.DocumentsCreated
	output.AssetsUploaded = commitRes.AssetsUploaded
	output.AssetsReused = commitRes.AssetsReused
	output.Warnings = commitRes.Warnings
	s.logger.Info("import job succeeded",
		"job_id", job.id, "documents", output.DocumentsCreated, "folders", output.FoldersCreated,
		"assets_uploaded", output.AssetsUploaded, "assets_reused", output.AssetsReused,
		"warnings", len(output.Warnings))
	if s.cfg.Metrics != nil {
		s.cfg.Metrics.RecordTransferJob(job.direction, "succeeded")
	}
	return output, nil
}

func convertImportTree(nodes []*markdown.ParsedArchiveNode) []core.ImportTreeNodeInput {
	if len(nodes) == 0 {
		return nil
	}
	out := make([]core.ImportTreeNodeInput, 0, len(nodes))
	for _, n := range nodes {
		out = append(out, core.ImportTreeNodeInput{
			Kind:             source.ToCoreAPISpaceNodeKind(n.Kind),
			Title:            n.Title,
			PlaceholderDocID: n.PlaceholderDocID,
			Children:         convertImportTree(n.Children),
		})
	}
	return out
}

// progressImport commits the live progress counter so the task drawer updates
// while the transaction is still open. The counter is written through the pool
// (not the open transaction) and clamped so it never exceeds the total. The
// attempts predicate fences a worker that lost its lease: a reclaimed job
// cancels the open transaction instead of racing the new owner.
func (s *TransferScheduler) progressImport(ctx context.Context, jobID string, attempts, created int) (bool, error) {
	return s.updateTransferProgress(ctx, jobID, attempts, created)
}

// finishImportSucceededTx records the final statistics and completed progress
// inside the import write transaction so content and job completion commit atomically.
func finishImportSucceededTx(ctx context.Context, tx pgx.Tx, job transferJobRecord, output importJobOutput) error {
	if output.Warnings == nil {
		output.Warnings = []coreapi.ImportWarning{}
	}
	raw, err := json.Marshal(output)
	if err != nil {
		return err
	}
	total := job.progressTotal
	if total < output.DocumentsCreated {
		total = output.DocumentsCreated
	}
	tag, err := tx.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='succeeded',result_payload=$2::jsonb,progress_current=$3,progress_total=$3,
     space_id=COALESCE(space_id,NULLIF($5,'')),
     error_code=NULL,error_message=NULL,updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$4`,
		job.id, string(raw), total, job.attempts, output.CreatedSpaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errTransferFenced
	}
	return nil
}

// classifyImportError maps an import failure to the closed error_code, message
// and retry policy. Content-level refusals are never retried.
func classifyImportError(err error) (string, string, bool) {
	var pkgErr *nativepkg.PackageError
	if errors.As(err, &pkgErr) {
		switch pkgErr.Code {
		case nativepkg.ErrCodeIntegrityFailed:
			return "PACKAGE_INTEGRITY_FAILED", pkgErr.Error(), false
		case nativepkg.ErrCodeInvalidStructure:
			return "INVALID_PACKAGE_STRUCTURE", pkgErr.Error(), false
		case nativepkg.ErrCodeUnsupportedVersion:
			return "UNSUPPORTED_PACKAGE_VERSION", pkgErr.Error(), false
		case nativepkg.ErrCodeTransferLimit:
			return "TRANSFER_LIMIT_EXCEEDED", pkgErr.Error(), false
		case nativepkg.ErrCodeAssetTooLarge, nativepkg.ErrCodeValidationFailed:
			return ErrorCodeImportTreeInvalid, pkgErr.Error(), false
		}
	}
	var snipErr *core.SnippetApprovalError
	if errors.As(err, &snipErr) || errors.Is(err, core.ErrImportSnippetApprovalForbidden) {
		return "SNIPPET_APPROVAL_FORBIDDEN", "missing snippets require Reviewer or Administrator approval or explicit inline_expand fallback", false
	}
	switch {
	case errors.Is(err, core.ErrImportArchived):
		return "ARCHIVED", "the import target was archived after the preview", false
	case errors.Is(err, core.ErrImportForbidden):
		return "FORBIDDEN", "caller lacks permission to execute this import", false
	case errors.Is(err, core.ErrImportInvalidPackageKind):
		return "INVALID_PACKAGE_KIND", err.Error(), false
	case errors.Is(err, core.ErrImportTreeDepthExceeded):
		return "IMPORT_TREE_DEPTH_EXCEEDED", err.Error(), false
	case errors.Is(err, core.ErrImportScopeGone), errors.Is(err, core.ErrImportParentInvalid):
		return ErrorCodeImportScopeUnavailable, err.Error(), false
	case errors.Is(err, core.ErrImportBodyInvalid):
		return ErrorCodeImportTreeInvalid, "an imported body failed KDoc integrity validation", false
	case errors.Is(err, core.ErrImportImageStorage):
		return ErrorCodeImportStorageMissing, "object storage rejected an object upload", true
	case errors.Is(err, context.DeadlineExceeded):
		return ErrorCodeImportTreeInvalid, "import exceeded its deadline", true
	default:
		return ErrorCodeImportTreeInvalid, err.Error(), true
	}
}
