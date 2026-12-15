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
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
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
	var written int64
	if getter, ok := s.cfg.Store.(transferStreamGetter); ok {
		rc, getErr := getter.GetStream(ctx, input.StorageKey, 0)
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
		written = copied
	} else {
		archiveBytes, getErr := s.cfg.Store.Get(ctx, input.StorageKey)
		if getErr != nil {
			return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
				"the staged import archive could not be read from object storage", true)
		}
		n, writeErr := mw.Write(archiveBytes)
		if writeErr != nil {
			return s.finishFailed(ctx, job, ErrorCodeImportStorageMissing,
				"the staged import archive could not be buffered to temporary disk", true)
		}
		written = int64(n)
	}

	actualSha := hex.EncodeToString(hasher.Sum(nil))
	if input.SourceSha256 != "" && actualSha != input.SourceSha256 {
		return s.finishFailed(ctx, job, ErrorCodeImportSourceChanged,
			"the staged import archive no longer matches the digest the preview was built from", false)
	}
	parsedArchive, err := markdown.ParseArchiveReader(tmpFile, written, actualSha, markdown.ArchiveParseOptions{
		MaxCompressedBytes:   s.cfg.ImportArchiveMaxBytes,
		MaxUncompressedBytes: s.cfg.ImportArchiveMaxUncompressedBytes,
		SkipImageBytes:       true,
	})
	if err != nil || parsedArchive.State != coreapi.ImportArchiveStateReady {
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
// database transaction, then opens one short write transaction that acquires locks
// in Core order (organizations -> projects -> spaces -> asset_folders), re-checks
// archive status under lock, writes metadata, and atomically commits both content
// and job completion with attempt fencing.
func (s *TransferScheduler) importArchive(ctx context.Context, job transferJobRecord, input importJobInput, archive *markdown.ParsedArchive) (importJobOutput, error) {
	output := importJobOutput{Warnings: core.ImportWarningsOrEmpty(archive.Warnings)}

	// 1) Short unlocked pre-check before touching external URLs or S3.
	var project, lifecycle, spaceLifecycle string
	if err := s.pool.QueryRow(ctx, `SELECT p.id,p.lifecycle,s.lifecycle FROM spaces s
 JOIN projects p ON p.id=s.project_id WHERE s.id=$1`, input.SpaceID).Scan(&project, &lifecycle, &spaceLifecycle); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return output, errImportScopeGone
		}
		return output, err
	}
	if lifecycle == "archived" || spaceLifecycle == "archived" {
		return output, errImportArchived
	}
	if project != job.project {
		return output, errImportScopeGone
	}
	if input.AssetFolderID != "" {
		var folderExists bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM asset_folders WHERE id=$1 AND project_id=$2)`, input.AssetFolderID, project).Scan(&folderExists); err != nil {
			return output, err
		}
		if !folderExists {
			return output, errImportScopeGone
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

	// 2) External HTTP fetches and S3 object uploads run with ZERO DB transaction open.
	// Load local archive images one entry at a time so multi-GiB ZIPs keep constant memory.
	pipeline := core.NewImportImagePipeline(ctx, nil, s.cfg.Store, nil)
	pipeline.SetImageLoader(func(placeholderAssetID string) ([]byte, error) {
		return archive.ReadImageBytes(placeholderAssetID, core.MaxImportImageBytes)
	})
	pipeline.PrepareWorkerObjects(ctx, s.pool, project, archive.Images, archive.ImageBytes, input.ImportExternalImages, drawingSpecs)

	// 3) Single short write transaction with strict lock order & fencing.
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		pipeline.Rollback()
		return output, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Lock Organization -> Project -> Space in Core's canonical order so
	// concurrent archive operations serialize cleanly instead of TOCTOU-writing
	// into an archived Space or racing FK locks.
	var orgGen int64
	if err := tx.QueryRow(ctx, `SELECT o.permission_generation FROM projects p
 JOIN organizations o ON o.id=p.organization_id WHERE p.id=$1 FOR SHARE OF o`, project).Scan(&orgGen); err != nil {
		pipeline.Rollback()
		if errors.Is(err, pgx.ErrNoRows) {
			return output, errImportScopeGone
		}
		return output, err
	}
	if err := tx.QueryRow(ctx, `SELECT lifecycle FROM projects WHERE id=$1 FOR SHARE`, project).Scan(&lifecycle); err != nil {
		pipeline.Rollback()
		if errors.Is(err, pgx.ErrNoRows) {
			return output, errImportScopeGone
		}
		return output, err
	}
	if err := tx.QueryRow(ctx, `SELECT lifecycle FROM spaces WHERE id=$1 AND project_id=$2 FOR SHARE`, input.SpaceID, project).Scan(&spaceLifecycle); err != nil {
		pipeline.Rollback()
		if errors.Is(err, pgx.ErrNoRows) {
			return output, errImportScopeGone
		}
		return output, err
	}
	if lifecycle == "archived" || spaceLifecycle == "archived" {
		pipeline.Rollback()
		return output, errImportArchived
	}

	// Verify this attempt still holds the job before inserting metadata.
	var currentStatus string
	var currentAttempts int
	if err := tx.QueryRow(ctx, `SELECT status, attempts FROM document_transfer_jobs WHERE id=$1`, job.id).Scan(&currentStatus, &currentAttempts); err != nil {
		pipeline.Rollback()
		if errors.Is(err, pgx.ErrNoRows) {
			return output, errTransferFenced
		}
		return output, err
	}
	if currentStatus != "running" || currentAttempts != job.attempts {
		pipeline.Rollback()
		return output, errTransferFenced
	}

	// The Core change triggers need a complete context; without it the draft
	// inserts would commit un-audited and the search projection would never run.
	if _, err := tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation','document-create',true),
 set_config('docfabric.mutation_id',$2,true)`,
		derefOrEmpty(job.createdBy), core.NewImportVersionToken()); err != nil {
		pipeline.Rollback()
		return output, err
	}

	folder, reject, err := core.ResolveImportAssetFolder(ctx, tx, project, input.AssetFolderID)
	if reject != nil {
		pipeline.Rollback()
		return output, errImportScopeGone
	}
	if err != nil {
		pipeline.Rollback()
		return output, err
	}
	pipeline.BindTx(ctx, tx)
	images, err := pipeline.Resolve(project, folder, archive.Images, archive.ImageBytes, input.ImportExternalImages)
	if err != nil {
		pipeline.Rollback()
		return output, err
	}
	drawingsOut, err := pipeline.ResolveDrawings(project, derefOrEmpty(job.createdBy), drawingSpecs)
	if err != nil {
		pipeline.Rollback()
		return output, err
	}
	output.AssetsUploaded = images.Uploaded
	output.AssetsReused = images.Reused
	output.LinksResolved = archive.LinkStats.Resolved
	output.LinksUnresolved = archive.LinkStats.Unresolved
	output.Warnings = core.MergeImportWarnings(archive.Warnings, images.Warnings, drawingsOut.Warnings)

	var parentNode *string
	if input.ParentNodeID != "" {
		if !idShape(input.ParentNodeID) {
			pipeline.Rollback()
			return output, errImportParentInvalid
		}
		parentNode = &input.ParentNodeID
	}

	// Two-phase identity allocation: every prospective Document gets its real
	// id before any row is written, so same-archive documentLink marks can be
	// rewritten to the final identities in the very same pass.
	docIDs := make(map[string]string, archive.DocumentCount)
	bodyByDoc := make(map[string]map[string]any, archive.DocumentCount)
	if err := allocateImportDocumentIDs(archive, docIDs, images.AssetIDs, drawingsOut.DrawingIDs, bodyByDoc); err != nil {
		pipeline.Rollback()
		return output, err
	}

	usedSlugs, err := loadSpaceSlugs(ctx, tx, input.SpaceID)
	if err != nil {
		pipeline.Rollback()
		return output, err
	}
	siblings, err := countImportSiblings(ctx, tx, input.SpaceID, parentNode)
	if err != nil {
		pipeline.Rollback()
		return output, err
	}
	builder := &importTreeBuilder{
		ctx: ctx, tx: tx, space: input.SpaceID, project: project, locale: input.Locale,
		audience: input.Audience, usedSlugs: usedSlugs, attempts: job.attempts,
		docIDs: docIDs, bodyByDoc: bodyByDoc,
	}
	if _, err := builder.buildNodes(ctx, archive.Tree, parentNode, siblings, &output, job.id, s); err != nil {
		pipeline.Rollback()
		return output, err
	}
	if err := finishImportSucceededTx(ctx, tx, job, output); err != nil {
		pipeline.Rollback()
		return output, err
	}
	if err := tx.Commit(ctx); err != nil {
		pipeline.Rollback()
		return output, err
	}
	s.logger.Info("import job succeeded",
		"job_id", job.id, "documents", output.DocumentsCreated, "folders", output.FoldersCreated,
		"assets_uploaded", output.AssetsUploaded, "assets_reused", output.AssetsReused,
		"warnings", len(output.Warnings))
	return output, nil
}

var (
	errImportScopeGone     = errors.New("import target Space or Project is gone")
	errImportArchived      = errors.New("import target Space is archived")
	errImportParentInvalid = errors.New("import parent node is invalid")
	errImportBodyInvalid   = errors.New("import document body is invalid")
)

// allocateImportDocumentIDs assigns a real Document id per prospective document
// and prepares its final body: images and paired drawings resolved, same-archive
// links rewritten and the whole KDoc re-validated before any row is written.
func allocateImportDocumentIDs(archive *markdown.ParsedArchive, docIDs map[string]string, assetIDs map[string]string, drawingIDs map[string]string, bodyByDoc map[string]map[string]any) error {
	for _, target := range archive.OrderedDocs {
		docIDs[target.PlaceholderDocID] = core.NewImportEntityID("d")
	}
	for _, target := range archive.OrderedDocs {
		body, err := core.ReplaceImportImagePlaceholders(target.Parsed.Body, assetIDs, archive.Images)
		if err != nil {
			return errImportBodyInvalid
		}
		body, err = core.ReplaceImportDrawingPlaceholders(body, drawingIDs)
		if err != nil {
			return errImportBodyInvalid
		}
		core.RewriteDocumentLinkPlaceholders(body, docIDs)
		if err := transfer.ValidateKDocBody(body); err != nil {
			return fmt.Errorf("%w: %s", errImportBodyInvalid, target.EntryPath)
		}
		bodyByDoc[target.PlaceholderDocID] = body
	}
	return nil
}

// importTreeBuilder writes the symmetrical tree parent-before-child.
type importTreeBuilder struct {
	ctx       context.Context
	tx        pgx.Tx
	space     string
	project   string
	locale    string
	audience  string
	usedSlugs map[string]bool
	docIDs    map[string]string
	bodyByDoc map[string]map[string]any
	attempts  int
}

// buildNodes walks one level of the prospective tree and returns the number of
// sibling slots consumed so the caller can append the next level correctly.
func (b *importTreeBuilder) buildNodes(ctx context.Context, nodes []*markdown.ParsedArchiveNode, parent *string, startPosition int, output *importJobOutput, jobID string, scheduler *TransferScheduler) (int, error) {
	position := startPosition
	for _, node := range nodes {
		position++
		var nodeID string
		switch node.Kind {
		case coreapi.SpaceNodeKindFolder:
			id, err := b.createFolder(node.Title, parent, position)
			if err != nil {
				return position, err
			}
			nodeID = id
			output.FoldersCreated++
			if _, err := scheduler.progressImport(ctx, jobID, b.attempts, output.DocumentsCreated, output); err != nil {
				return position, err
			}
			if _, err := b.buildNodes(ctx, node.Children, &nodeID, 0, output, jobID, scheduler); err != nil {
				return position, err
			}
		case coreapi.SpaceNodeKindDocument:
			documentID := b.docIDs[node.PlaceholderDocID]
			if documentID == "" {
				return position, errImportBodyInvalid
			}
			body := b.bodyByDoc[node.PlaceholderDocID]
			if body == nil {
				return position, errImportBodyInvalid
			}
			documentNodeID, err := b.createDocument(node.Title, documentID, body, parent, position)
			if err != nil {
				return position, err
			}
			output.DocumentsCreated++
			if _, err := scheduler.progressImport(ctx, jobID, b.attempts, output.DocumentsCreated, output); err != nil {
				return position, err
			}
			nodeID = documentNodeID
			if _, err := b.buildNodes(ctx, node.Children, &nodeID, 0, output, jobID, scheduler); err != nil {
				return position, err
			}
		default:
			return position, errImportBodyInvalid
		}
	}
	return position, nil
}

// createFolder inserts one pure Space folder node with a unique slug.
func (b *importTreeBuilder) createFolder(title string, parent *string, position int) (string, error) {
	id := core.NewImportEntityID("f")
	slug := b.allocateSlug(title, "folder")
	if _, err := b.tx.Exec(b.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version)
 VALUES($1,$2,'folder',$3,$4,$5,$6,$7)`,
		id, b.space, parent, position, title, slug, core.NewImportVersionToken()); err != nil {
		return "", err
	}
	return id, nil
}

// createDocument inserts the Document identity, its single Locale variant, the
// draft WorkingCopy and the tree node with the given body.
func (b *importTreeBuilder) createDocument(title, documentID string, body map[string]any, parent *string, position int) (string, error) {
	slug := b.allocateSlug(title, "page")
	bodyRaw, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	// One pipelined batch per document keeps the four identity/variant/draft/
	// tree writes in a single round trip while staying inside the caller's
	// transaction (P8-T023).
	batch := &pgx.Batch{}
	batch.Queue(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
 VALUES($1,$2,$3,$4,$5)`, documentID, b.project, b.space, core.NewImportVersionToken(), slug)
	batch.Queue(`INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, documentID, b.locale)
	batch.Queue(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)`, documentID, b.locale, core.NewImportVersionToken(), title, b.audience, bodyRaw)
	batch.Queue(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, documentID, b.space, parent, position, core.NewImportVersionToken())
	if err := b.tx.SendBatch(b.ctx, batch).Close(); err != nil {
		return "", err
	}
	return documentID, nil
}

// allocateSlug derives one unique slug from a title, appending -2, -3 ... until
// it is free inside this Space. Folder and Document slugs live in separate
// tables with separate uniqueness constraints, so the same base may exist once
// in each kind.
func (b *importTreeBuilder) allocateSlug(title, fallback string) string {
	base := core.SlugFromTitle(title, fallback)
	candidate := base
	for suffix := 2; b.usedSlugs[candidate]; suffix++ {
		tail := fmt.Sprintf("-%d", suffix)
		trimmed := base
		if len(trimmed)+len(tail) > 64 {
			trimmed = strings.TrimRight(trimmed[:64-len(tail)], "-")
		}
		candidate = trimmed + tail
	}
	b.usedSlugs[candidate] = true
	return candidate
}

// loadSpaceSlugs reads every slug already used in the Space (Documents and
// folders) so the allocator never collides.
func loadSpaceSlugs(ctx context.Context, tx pgx.Tx, space string) (map[string]bool, error) {
	used := map[string]bool{}
	rows, err := tx.Query(ctx, `SELECT slug FROM documents WHERE space_id=$1 AND slug IS NOT NULL
 UNION ALL SELECT slug FROM space_nodes WHERE space_id=$1 AND slug IS NOT NULL`, space)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var slug string
		if err := rows.Scan(&slug); err != nil {
			rows.Close()
			return nil, err
		}
		used[slug] = true
	}
	err = rows.Err()
	rows.Close()
	return used, err
}

// countImportSiblings returns how many node slots the target parent already
// holds, so an archive appends its levels after the existing siblings.
func countImportSiblings(ctx context.Context, tx pgx.Tx, space string, parent *string) (int, error) {
	var count int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM space_nodes
 WHERE space_id=$1 AND parent_node_id IS NOT DISTINCT FROM $2`, space, parent).Scan(&count); err != nil {
		return 0, err
	}
	if parent != nil {
		var kind string
		if err := tx.QueryRow(ctx, "SELECT kind FROM space_nodes WHERE space_id=$1 AND id=$2", space, *parent).Scan(&kind); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return 0, errImportParentInvalid
			}
			return 0, err
		}
		if kind != "folder" {
			// A folder may only sit at the Space root or under another folder.
			return 0, errImportParentInvalid
		}
	}
	return count, nil
}

// progressImport commits the live progress counter so the task drawer updates
// while the transaction is still open. The counter is written through the pool
// (not the open transaction) and clamped so it never exceeds the total. The
// attempts predicate fences a worker that lost its lease: a reclaimed job
// cancels the open transaction instead of racing the new owner.
func (s *TransferScheduler) progressImport(ctx context.Context, jobID string, attempts, created int, output *importJobOutput) (bool, error) {
	progCtx, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer cancel()
	tag, err := s.pool.Exec(progCtx, `UPDATE document_transfer_jobs
 SET progress_current=LEAST(progress_total,GREATEST(progress_current,$3)),updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$2`, jobID, attempts, created)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
			s.logger.Debug("skipping import progress update under pool contention", "job_id", jobID, "created", created)
			return false, nil
		}
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, errTransferFenced
	}
	return true, nil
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
     error_code=NULL,error_message=NULL,updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$4`,
		job.id, string(raw), total, job.attempts)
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
	switch {
	case errors.Is(err, errImportArchived):
		return "ARCHIVED", "the import target Space was archived after the preview", false
	case errors.Is(err, errImportScopeGone), errors.Is(err, errImportParentInvalid):
		return ErrorCodeImportScopeUnavailable, err.Error(), false
	case errors.Is(err, errImportBodyInvalid):
		return ErrorCodeImportTreeInvalid, "an imported body failed KDoc integrity validation", false
	case errors.Is(err, core.ErrImportImageStorage):
		return ErrorCodeImportStorageMissing, "object storage rejected an image upload", true
	case errors.Is(err, context.DeadlineExceeded):
		return ErrorCodeImportTreeInvalid, "import exceeded its deadline", true
	default:
		return ErrorCodeImportTreeInvalid, err.Error(), true
	}
}
