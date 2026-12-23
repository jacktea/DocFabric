package worker

// P2-T106 (ADR-061 D2/D3/D6): the asynchronous export pipeline.
//
// Core enqueues one document_transfer_jobs row plus a transfer.job.v1 outbox
// event in the same transaction. The Worker claims the job row directly (lease +
// FOR UPDATE SKIP LOCKED, like ai_jobs) so a long Typst compile cannot hold an
// outbox event lock, while the outbox consumer only acknowledges the dispatch
// event and wakes the pool.
//
// Every job is resolved through internal/transfer/source against the Operator's
// live effective permission, so the artifact can never contain a Document that
// operator may not read, and such a Document never enters warnings or counts.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/docx"
	"github.com/jacktea/DocFabric/pkg/transfer/epub"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
	"github.com/jacktea/DocFabric/pkg/transfer/typst"
)

const (
	// TransferJobEventType is the outbox event Core emits when it queues an
	// export job (migration 0066 / ADR-061 D2).
	TransferJobEventType = "transfer.job.v1"

	// DefaultTransferConcurrency bounds simultaneous export jobs. A Typst
	// compile is CPU-heavy, so this is deliberately smaller than the outbox
	// concurrency (scope P2-T106: DOCFABRIC_WORKER_TRANSFER_CONCURRENCY).
	DefaultTransferConcurrency = 2
	// MaxTransferConcurrency caps a misconfigured deployment.
	MaxTransferConcurrency = 16
	// DefaultTransferLease bounds how long a claimed job stays owned by one
	// Worker before another may reclaim it after a crash.
	DefaultTransferLease = 15 * time.Minute
)

// Error codes stored on a failed job (error_code shape: 1..64 chars).
const (
	ErrorCodeEmptyScope          = "EXPORT_EMPTY_SCOPE"
	ErrorCodeRendererUnavailable = "EXPORT_RENDERER_UNAVAILABLE"
	ErrorCodeRenderFailed        = "EXPORT_RENDER_FAILED"
	ErrorCodeScopeUnavailable    = "EXPORT_SCOPE_UNAVAILABLE"
	ErrorCodeStorageUnavailable  = "EXPORT_STORAGE_UNAVAILABLE"
	ErrorCodeJobInterrupted      = "EXPORT_JOB_INTERRUPTED"
	ErrorCodePayloadInvalid      = "EXPORT_PAYLOAD_INVALID"
)

// TransferJobConfig configures the export scheduler. A nil Compiler means the
// offline Typst toolchain is missing; PDF jobs then fail with
// EXPORT_RENDERER_UNAVAILABLE instead of pretending to succeed.
type TransferJobConfig struct {
	Store                             storage.ObjectStore
	Compiler                          *typst.Compiler
	Logger                            *slog.Logger
	Concurrency                       int
	PollInterval                      time.Duration
	RetryBackoff                      time.Duration
	Lease                             time.Duration
	ImportArchiveMaxBytes             int64
	ImportArchiveMaxUncompressedBytes int64
	ExportMaxDocuments                int
	ImportMaxDocuments                int
	ImportMaxFiles                    int
	// BeforeNativeImportCommitTx is an optional test fault-injection hook invoked
	// at the tail of the native package import DB transaction, before Commit.
	BeforeNativeImportCommitTx func(ctx context.Context, tx pgx.Tx) error
	// Metrics optionally records transfer job outcomes.
	Metrics *WorkerMetrics
}

// TransferScheduler claims and executes export jobs directly from PostgreSQL.
type TransferScheduler struct {
	pool         *pgxpool.Pool
	cfg          TransferJobConfig
	logger       *slog.Logger
	concurrency  int
	pollInterval time.Duration
	retryBackoff time.Duration
	lease        time.Duration
	wakeCh       chan struct{}
	now          func() time.Time
}

// NewTransferScheduler builds the export scheduler over an explicit pool.
func NewTransferScheduler(pool *pgxpool.Pool, cfg TransferJobConfig) *TransferScheduler {
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	concurrency := cfg.Concurrency
	if concurrency <= 0 {
		concurrency = DefaultTransferConcurrency
	}
	poll := cfg.PollInterval
	if poll <= 0 {
		poll = DefaultPollInterval
	}
	backoff := cfg.RetryBackoff
	if backoff <= 0 {
		backoff = DefaultRetryBackoff
	}
	lease := cfg.Lease
	if lease <= 0 {
		lease = DefaultTransferLease
	}
	cfg.Logger = logger
	return &TransferScheduler{
		pool: pool, cfg: cfg, logger: logger, concurrency: concurrency,
		pollInterval: poll, retryBackoff: backoff, lease: lease,
		wakeCh: make(chan struct{}, concurrency),
		now:    time.Now,
	}
}

// Notify wakes an idle slot after a transfer.job.v1 dispatch event commits.
func (s *TransferScheduler) Notify() {
	if s == nil {
		return
	}
	select {
	case s.wakeCh <- struct{}{}:
	default:
	}
}

// Run executes the configured number of export slots until ctx ends.
func (s *TransferScheduler) Run(ctx context.Context) {
	if s == nil || s.pool == nil {
		return
	}
	s.logger.Info("transfer job scheduler started",
		"concurrency", s.concurrency,
		"poll_interval", s.pollInterval.String(),
		"lease", s.lease.String(),
		"renderer", s.cfg.Compiler != nil)
	var wg sync.WaitGroup
	for i := 0; i < s.concurrency; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.runLoop(ctx)
		}()
	}
	wg.Wait()
	s.logger.Info("transfer job scheduler stopped")
}

func (s *TransferScheduler) runLoop(ctx context.Context) {
	idleStreak := 0
	for {
		if ctx.Err() != nil {
			return
		}
		claimed, err := s.ProcessOne(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			s.logger.Error("transfer job scheduler iteration failed", "error", err.Error())
			if idleStreak < 10 {
				idleStreak++
			}
			if !s.wait(ctx, jitteredPollInterval(nextIdlePollDelay(s.pollInterval, idleStreak))) {
				return
			}
			continue
		}
		if claimed {
			idleStreak = 0
			continue
		}
		if idleStreak < 10 {
			idleStreak++
		}
		if !s.wait(ctx, jitteredPollInterval(nextIdlePollDelay(s.pollInterval, idleStreak))) {
			return
		}
	}
}

func (s *TransferScheduler) wait(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-s.wakeCh:
		return true
	case <-timer.C:
		return true
	}
}

// transferJobRecord is the claimed row the execution path needs.
type transferJobRecord struct {
	id, organization, project, jobType, direction, status string
	space, createdBy                                      *string
	input                                                 []byte
	attempts, maxAttempts, progressTotal                  int
}

// ProcessOne claims at most one due export job and runs it outside the claim
// transaction. It reports whether a job was claimed.
func (s *TransferScheduler) ProcessOne(ctx context.Context) (bool, error) {
	job, claimed, err := s.claim(ctx)
	if err != nil || !claimed {
		return claimed, err
	}
	if job == nil {
		return true, nil
	}
	if err := s.execute(ctx, *job); err != nil {
		// Execution records its own terminal/retry state; a storage or database
		// error here is a scheduler failure, not a business result.
		return true, err
	}
	return true, nil
}

// claim takes the oldest due export job with a lease. A job whose lease expired
// (a crashed Worker) becomes claimable again; when it has exhausted its attempts
// it is finalized as failed in the same transaction.
func (s *TransferScheduler) claim(ctx context.Context) (*transferJobRecord, bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var rec transferJobRecord
	err = tx.QueryRow(ctx, `
 SELECT id,organization_id,project_id,space_id,created_by_user_id,job_type,direction,status,
        input_payload,attempts,max_attempts,progress_total
 FROM document_transfer_jobs
 WHERE ((status='queued' AND available_at<=clock_timestamp())
        OR (status='running' AND available_at<=clock_timestamp()))
 ORDER BY available_at,created_at,id
 LIMIT 1
 FOR UPDATE SKIP LOCKED`).
		Scan(&rec.id, &rec.organization, &rec.project, &rec.space, &rec.createdBy, &rec.jobType,
			&rec.direction, &rec.status, &rec.input, &rec.attempts, &rec.maxAttempts, &rec.progressTotal)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if rec.attempts >= rec.maxAttempts {
		if _, err := tx.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='failed',error_code=COALESCE(error_code,$2),error_message=COALESCE(error_message,$3),
     updated_at=clock_timestamp()
 WHERE id=$1 AND status IN ('queued','running')`,
			rec.id, transferInterruptedCode(rec.direction), "transfer job exceeded its attempts after a worker interruption"); err != nil {
			return nil, false, err
		}
		if err := tx.Commit(ctx); err != nil {
			return nil, false, err
		}
		if s.cfg.Metrics != nil {
			s.cfg.Metrics.RecordTransferJob(rec.direction, "failed")
		}
		return nil, true, nil
	}
	if err := tx.QueryRow(ctx, `UPDATE document_transfer_jobs
 SET status='running',attempts=attempts+1,
     available_at=clock_timestamp()+($2::bigint * interval '1 microsecond'),
     error_code=NULL,error_message=NULL,updated_at=clock_timestamp()
 WHERE id=$1 AND status IN ('queued','running')
 RETURNING attempts,max_attempts`, rec.id, s.lease.Microseconds()).
		Scan(&rec.attempts, &rec.maxAttempts); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, false, nil
		}
		return nil, false, err
	}
	rec.status = "running"
	if err := tx.Commit(ctx); err != nil {
		return nil, false, err
	}
	return &rec, true, nil
}

// transferJobInput is the validated producer payload (migration 0066
// input_payload shape).
type transferJobInput struct {
	Format      string               `json:"format"`
	Locale      string               `json:"locale"`
	Locales     []string             `json:"locales"`
	ContentMode string               `json:"contentMode"`
	Source      string               `json:"source"`
	Revision    *int64               `json:"revision"`
	DocumentID  string               `json:"documentId"`
	SpaceID     string               `json:"spaceId"`
	RootNodeID  *string              `json:"rootNodeId"`
	PdfOptions  *coreapi.PdfOptions  `json:"pdfOptions"`
	EpubOptions *coreapi.EpubOptions `json:"epubOptions"`
}

// transferArtifact is one produced, uploadable artifact. Large ZIP exports
// write directly to filePath instead of keeping full archive bytes in RAM.
type transferArtifact struct {
	data      []byte
	filePath  string
	size      int64
	sha256    string
	mediaType string
	filename  string
}

func (a *transferArtifact) cleanup() {
	if a != nil && a.filePath != "" {
		_ = os.Remove(a.filePath)
		a.filePath = ""
	}
}

// errTransferFenced reports that this worker no longer owns the job: another
// instance reclaimed the expired lease (attempts advanced) or the job was
// cancelled. All further writes must be abandoned.
var errTransferFenced = errors.New("transfer job lease is no longer owned")

// execute runs one claimed job with a heartbeat lease and attempt fencing.
// The claimed attempts value is both the lease identity and the fencing token:
// every state transition re-asserts it, so a worker that lost its lease can
// never overwrite the new owner's result. A process shutdown releases the job
// without consuming an attempt.
func (s *TransferScheduler) execute(ctx context.Context, job transferJobRecord) error {
	leaseCtx, stopLease := s.startLeaseHeartbeat(ctx, job)
	defer stopLease()
	err := s.executeWithLease(leaseCtx, job)
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		s.releaseJobOnShutdown(job)
		return nil
	}
	if errors.Is(err, errTransferFenced) {
		s.logger.Warn("transfer job lease lost to another worker", "job_id", job.id, "attempt", job.attempts)
		if s.cfg.Metrics != nil {
			s.cfg.Metrics.RecordLeaseFenced("transfer_job")
		}
		return nil
	}
	return err
}

func (s *TransferScheduler) executeWithLease(ctx context.Context, job transferJobRecord) error {
	if job.direction == "import" {
		switch job.jobType {
		case "import_markdown_zip":
			return s.runImportJob(ctx, job)
		case "import_space_native", "import_new_space_native":
			return s.runNativeImportJob(ctx, job)
		default:
			return s.finishFailed(ctx, job, ErrorCodeImportPayloadInvalid,
				"unsupported import job type", false)
		}
	}
	var input transferJobInput
	if err := json.Unmarshal(job.input, &input); err != nil {
		return s.finishFailed(ctx, job, ErrorCodePayloadInvalid, "transfer job payload is not a valid export request", false)
	}
	artifact, warnings, progressTotal, skippedNonKdoc, err := s.produce(ctx, job, input)
	defer artifact.cleanup()
	if err != nil {
		code, message, retryable := classifyTransferError(err)
		return s.finishFailed(ctx, job, code, message, retryable)
	}
	key, size, digest, err := s.upload(ctx, job, artifact)
	if err != nil {
		return s.finishFailed(ctx, job, ErrorCodeStorageUnavailable, err.Error(), true)
	}
	return s.finishSucceeded(ctx, job, input, artifact, key, size, digest, warnings, progressTotal, skippedNonKdoc)
}

// startLeaseHeartbeat renews available_at while the job runs and cancels the
// derived context as soon as the row is no longer owned by this attempt.
func (s *TransferScheduler) startLeaseHeartbeat(ctx context.Context, job transferJobRecord) (context.Context, func()) {
	leaseCtx, cancel := context.WithCancel(ctx)
	interval := s.lease / 3
	if interval < time.Second {
		interval = time.Second
	}
	if interval > time.Minute {
		interval = time.Minute
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-leaseCtx.Done():
				return
			case <-ticker.C:
				hCtx, hCancel := context.WithTimeout(leaseCtx, 3*time.Second)
				tag, err := s.pool.Exec(hCtx, `UPDATE document_transfer_jobs
 SET available_at=clock_timestamp()+($3::bigint * interval '1 microsecond'),updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$2`, job.id, job.attempts, s.lease.Microseconds())
				hCancel()
				if err != nil {
					if leaseCtx.Err() == nil {
						s.logger.Warn("transfer job lease heartbeat failed", "job_id", job.id, "error", err.Error())
					}
					continue
				}
				if tag.RowsAffected() == 0 {
					cancel()
					return
				}
			}
		}
	}()
	return leaseCtx, func() {
		cancel()
		<-done
	}
}

// releaseJobOnShutdown returns a still-owned, interrupted job to the queue
// without consuming its attempt, so a SIGTERM does not dead-letter work.
func (s *TransferScheduler) releaseJobOnShutdown(job transferJobRecord) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := s.pool.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='queued',attempts=GREATEST(0,attempts-1),available_at=clock_timestamp(),updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$2`, job.id, job.attempts); err != nil {
		s.logger.Error("transfer job shutdown release failed", "job_id", job.id, "error", err.Error())
	}
}

// produce builds the export bundle and the requested artifact bytes.
func (s *TransferScheduler) produce(ctx context.Context, job transferJobRecord, input transferJobInput) (transferArtifact, []coreapi.ExportWarning, int, int, error) {
	if input.DocumentID == "" && input.SpaceID == "" {
		return transferArtifact{}, nil, 0, 0, source.ErrNoSpace
	}
	mode := transfer.ContentMode(input.ContentMode)
	if mode == "" {
		mode = transfer.ContentModeLatestDraft
	}
	loader := source.New(s.pool, s.cfg.Store, job.project, derefOrEmpty(job.createdBy), input.Locale, mode)
	if job.jobType == "export_space_markdown_zip" || job.jobType == "export_space_docx" || job.jobType == "export_space_docx_zip" {
		loader.LazyAssets = true
	}
	// Re-check the initiator's live Project admission: a member removed after
	// enqueue must not produce bytes from a stale captured scope.
	if err := loader.ValidateOperator(ctx); err != nil {
		return transferArtifact{}, nil, 0, 0, err
	}
	tracker := newTransferProgressTracker(job.progressTotal, func(pCtx context.Context, current int) (bool, error) {
		return s.updateTransferProgress(pCtx, job.id, job.attempts, current)
	})
	maxLive := tracker.maxLive
	loadEnd := maxLive / 2
	if job.jobType == "export_space_native" {
		loadEnd = maxLive
	}
	reportExportProgress := func(start, end, done, total int) {
		if err := tracker.report(ctx, mapTransferProgressRange(start, end, done, total)); err != nil && !errors.Is(err, errTransferFenced) {
			s.logger.Debug("export progress update failed", "job_id", job.id, "error", err.Error())
		}
	}
	loader.OnProgress = func(done, total int) {
		reportExportProgress(0, loadEnd, done, total)
	}
	if job.jobType == "export_space_native" {
		if s.cfg.ExportMaxDocuments > 0 {
			loader.MaxDocuments = s.cfg.ExportMaxDocuments
			loader.MaxFiles = max(40000, s.cfg.ExportMaxDocuments*8)
		}
		if input.SpaceID == "" {
			return transferArtifact{}, nil, 0, 0, source.ErrNoSpace
		}
		locales := input.Locales
		if len(locales) == 0 && strings.TrimSpace(input.Locale) != "" {
			locales = []string{strings.TrimSpace(input.Locale)}
		}
		root := ""
		if input.RootNodeID != nil {
			root = *input.RootNodeID
		}
		var nativeRes *source.NativeExportResult
		artifact, err := writeExportToTempFile(func(dst io.Writer) (string, string, error) {
			res, werr := loader.WriteNativeSpacePackage(ctx, dst, input.SpaceID, root, locales)
			if werr != nil {
				return "", "", werr
			}
			nativeRes = res
			return nativepkg.MIMEType, res.Filename, nil
		})
		if err != nil {
			return transferArtifact{}, nil, 0, 0, err
		}
		return artifact, nativeRes.Warnings, nativeRes.Manifest.Stats.DocumentCount, 0, nil
	}
	// No separate bulk-role check here: the caller's readable documents are the
	// produced scope, and an effectively empty scope is the documented
	// EXPORT_EMPTY_SCOPE failure rather than a permission error.
	var (
		bundle *transfer.ExportBundle
		err    error
	)
	if input.DocumentID != "" {
		meta, metaErr := loader.Document(ctx, input.DocumentID)
		if metaErr != nil {
			return transferArtifact{}, nil, 0, 0, metaErr
		}
		basis := input.Source
		if basis == "" {
			basis = "working_copy"
		}
		revision := int64(0)
		if input.Revision != nil {
			revision = *input.Revision
		}
		bundle, err = loader.SingleBundle(ctx, meta, basis, revision)
	} else {
		root := ""
		if input.RootNodeID != nil {
			root = *input.RootNodeID
		}
		bundle, err = loader.SpaceBundle(ctx, input.SpaceID, root)
	}
	if err != nil {
		return transferArtifact{}, nil, 0, 0, err
	}
	progressTotal := bundle.DocumentCount
	skippedNonKdoc := bundle.SkippedNonKdocCount
	renderStart := loadEnd
	renderEnd := maxLive
	if progressTotal > tracker.total {
		tracker.setTotal(progressTotal)
		renderEnd = tracker.maxLive
	}
	onRenderProgress := func(done, total int) {
		reportExportProgress(renderStart, renderEnd, done, total)
	}
	switch job.jobType {
	case "export_document_pdf", "export_space_pdf":
		if s.cfg.Compiler == nil {
			return transferArtifact{}, nil, progressTotal, skippedNonKdoc, typst.ErrRendererUnavailable
		}
		options := typst.Options{
			SingleDocument: job.jobType == "export_document_pdf",
			PdfOptions:     source.FromCoreAPIPDFOptions(input.PdfOptions),
			OnProgress:     onRenderProgress,
		}
		result, err := typst.ExportPDF(ctx, bundle, options, loader, s.cfg.Compiler)
		if err != nil {
			if errors.Is(err, typst.ErrRenderFailed) {
				s.logger.Warn("pdf export render failed",
					"job_id", job.id,
					"job_type", job.jobType,
					"error", err.Error(),
				)
			}
			return transferArtifact{}, nil, progressTotal, skippedNonKdoc, err
		}
		for _, diag := range result.Diagnostics {
			s.logger.Warn("pdf export fallback degradation applied",
				"job_id", job.id,
				"job_type", job.jobType,
				"code", string(diag.Code),
				"document_id", diag.DocumentID,
				"doc_rel_path", diag.DocRelPath,
				"block_idx", diag.BlockIdx,
				"block_id", diag.BlockID,
				"block_type", diag.BlockType,
				"reason", diag.Reason,
			)
		}
		return transferArtifact{data: result.PDF, mediaType: "application/pdf", filename: defaultTransferFilename(bundle, input, ".pdf")}, source.ToCoreAPIExportWarnings(result.Warnings), progressTotal, skippedNonKdoc, nil
	case "export_space_markdown_zip":
		artifact, err := writeExportToTempFile(func(dst io.Writer) (string, string, error) {
			return markdown.ExportSpaceZipToWriter(ctx, dst, bundle, markdown.Options{OnProgress: onRenderProgress})
		})
		if err != nil {
			return transferArtifact{}, nil, progressTotal, skippedNonKdoc, err
		}
		return artifact, source.ToCoreAPIExportWarnings(bundle.Warnings), progressTotal, skippedNonKdoc, nil
	case "export_space_docx":
		artifact, err := writeExportToTempFile(func(dst io.Writer) (string, string, error) {
			return docx.ExportSpaceSingleDocumentToWriter(ctx, dst, bundle, docx.Options{OnProgress: onRenderProgress})
		})
		if err != nil {
			return transferArtifact{}, nil, progressTotal, skippedNonKdoc, err
		}
		return artifact, source.ToCoreAPIExportWarnings(bundle.Warnings), progressTotal, skippedNonKdoc, nil
	case "export_space_docx_zip":
		artifact, err := writeExportToTempFile(func(dst io.Writer) (string, string, error) {
			return docx.ExportSpaceZipToWriter(ctx, dst, bundle, docx.Options{OnProgress: onRenderProgress})
		})
		if err != nil {
			return transferArtifact{}, nil, progressTotal, skippedNonKdoc, err
		}
		return artifact, source.ToCoreAPIExportWarnings(bundle.Warnings), progressTotal, skippedNonKdoc, nil
	case "export_space_epub":
		result, err := epub.ExportSpaceWithResolver(ctx, bundle, epub.Options{EpubOptions: source.FromCoreAPIEPUBOptions(input.EpubOptions), OnProgress: onRenderProgress}, loader)
		if err != nil {
			return transferArtifact{}, nil, progressTotal, skippedNonKdoc, err
		}
		return transferArtifact{data: result.Data, mediaType: result.MediaType, filename: result.Filename}, source.ToCoreAPIExportWarnings(bundle.Warnings), progressTotal, skippedNonKdoc, nil
	default:
		return transferArtifact{}, nil, progressTotal, skippedNonKdoc, fmt.Errorf("%w: unsupported export job type %q", source.ErrNoSpace, job.jobType)
	}
}

func defaultTransferFilename(bundle *transfer.ExportBundle, input transferJobInput, ext string) string {
	base := bundle.SpaceName
	if input.DocumentID != "" && len(bundle.OrderedDocs) == 1 {
		base = bundle.OrderedDocs[0].SanitizedName
	}
	name, _ := transfer.SanitizeFilename(base, "export")
	return strings.TrimSuffix(name, ext) + ext
}

func derefOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

type exportByteCounter int64

func (c *exportByteCounter) Write(p []byte) (int, error) {
	*c += exportByteCounter(len(p))
	return len(p), nil
}

func writeExportToTempFile(writeFn func(io.Writer) (string, string, error)) (transferArtifact, error) {
	tmpFile, err := os.CreateTemp("", "docfabric-export-*")
	if err != nil {
		return transferArtifact{}, err
	}
	tmpPath := tmpFile.Name()
	hasher := sha256.New()
	var written exportByteCounter
	mediaType, filename, writeErr := writeFn(io.MultiWriter(tmpFile, hasher, &written))
	closeErr := tmpFile.Close()
	if writeErr != nil {
		_ = os.Remove(tmpPath)
		return transferArtifact{}, writeErr
	}
	if closeErr != nil {
		_ = os.Remove(tmpPath)
		return transferArtifact{}, closeErr
	}
	return transferArtifact{
		filePath:  tmpPath,
		size:      int64(written),
		sha256:    hex.EncodeToString(hasher.Sum(nil)),
		mediaType: mediaType,
		filename:  filename,
	}, nil
}

// upload writes the artifact under transfer/exports/<orgId>/<jobId>/<filename>
// and returns the stored key, size and SHA-256.
func (s *TransferScheduler) upload(ctx context.Context, job transferJobRecord, artifact transferArtifact) (string, int64, string, error) {
	if s.cfg.Store == nil {
		return "", 0, "", errors.New("object storage is not configured")
	}
	relative := "transfer/exports/" + job.organization + "/" + job.id + "/" + artifact.filename
	key := s.cfg.Store.Key(relative)
	if artifact.filePath != "" {
		if artifact.size == 0 {
			return "", 0, "", transfer.ErrEmptyScope
		}
		if err := storage.PutFile(ctx, s.cfg.Store, key, artifact.filePath, artifact.size, artifact.sha256, artifact.mediaType); err != nil {
			return "", 0, "", err
		}
		return key, artifact.size, artifact.sha256, nil
	}
	if len(artifact.data) == 0 {
		return "", 0, "", transfer.ErrEmptyScope
	}
	sum := sha256.Sum256(artifact.data)
	shaHex := hex.EncodeToString(sum[:])
	if err := s.cfg.Store.PutStream(ctx, key, bytes.NewReader(artifact.data), int64(len(artifact.data)), shaHex, artifact.mediaType); err != nil {
		return "", 0, "", err
	}
	return key, int64(len(artifact.data)), shaHex, nil
}

const transferProgressMinInterval = 200 * time.Millisecond

// mapTransferProgressRange maps done/total linearly into [start, end].
func mapTransferProgressRange(start, end, done, total int) int {
	if end <= start || total <= 0 || done <= 0 {
		return start
	}
	if done >= total {
		return end
	}
	return start + (done*(end-start))/total
}

// transferProgressTracker throttles monotonic progress_current updates for one
// claimed job attempt. Values stay strictly below progress_total until the
// terminal success update commits atomically.
type transferProgressTracker struct {
	mu       sync.Mutex
	total    int
	maxLive  int
	lastSent int
	lastAt   time.Time
	minGap   time.Duration
	now      func() time.Time
	send     func(ctx context.Context, current int) (bool, error)
}

func newTransferProgressTracker(total int, send func(ctx context.Context, current int) (bool, error)) *transferProgressTracker {
	maxLive := total - 1
	if maxLive < 0 {
		maxLive = 0
	}
	return &transferProgressTracker{
		total:   total,
		maxLive: maxLive,
		minGap:  transferProgressMinInterval,
		now:     time.Now,
		send:    send,
	}
}

func (t *transferProgressTracker) setTotal(total int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if total <= t.total {
		return
	}
	t.total = total
	t.maxLive = total - 1
}

func (t *transferProgressTracker) report(ctx context.Context, value int) error {
	if t == nil || t.send == nil {
		return nil
	}
	now := t.now()
	t.mu.Lock()
	maxLive := t.maxLive
	if maxLive <= 0 {
		t.mu.Unlock()
		return nil
	}
	if value > maxLive {
		value = maxLive
	}
	if value <= 0 || value <= t.lastSent {
		t.mu.Unlock()
		return nil
	}
	first := t.lastSent == 0
	if !first && t.minGap > 0 && now.Sub(t.lastAt) < t.minGap {
		t.mu.Unlock()
		return nil
	}
	prev := t.lastSent
	prevAt := t.lastAt
	t.lastSent = value
	t.lastAt = now
	t.mu.Unlock()

	applied, err := t.send(ctx, value)
	if err != nil {
		return err
	}
	if !applied {
		t.mu.Lock()
		if t.lastSent == value {
			t.lastSent = prev
			t.lastAt = prevAt
		}
		t.mu.Unlock()
	}
	return nil
}

// updateTransferProgress commits a live, monotonic, attempt-fenced progress
// counter through the pool so active jobs stay observable in the task drawer.
func (s *TransferScheduler) updateTransferProgress(ctx context.Context, jobID string, attempts, current int) (bool, error) {
	if s.pool == nil {
		return false, nil
	}
	progCtx, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer cancel()
	tag, err := s.pool.Exec(progCtx, `UPDATE document_transfer_jobs
 SET progress_current=LEAST(progress_total,GREATEST(progress_current,$3)),updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$2`, jobID, attempts, current)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
			s.logger.Debug("skipping transfer progress update under pool contention", "job_id", jobID, "current", current)
			return false, nil
		}
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, errTransferFenced
	}
	return true, nil
}

// finishSucceeded records the artifact metadata, progress and warnings.
func (s *TransferScheduler) finishSucceeded(ctx context.Context, job transferJobRecord, input transferJobInput, artifact transferArtifact, key string, size int64, digest string, warnings []coreapi.ExportWarning, progressTotal, skippedNonKdoc int) error {
	payload := map[string]any{
		"warnings":      warningsOrEmpty(warnings),
		"documentCount": progressTotal,
		"format":        input.Format,
		"contentMode":   input.ContentMode,
		"filename":      artifact.filename,
	}
	if job.jobType != "export_space_native" {
		payload["skippedNonKdocCount"] = skippedNonKdoc
	}
	result, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	tag, err := s.pool.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='succeeded',artifact_storage_key=$2,artifact_media_type=$3,artifact_filename=$4,
     artifact_size_bytes=$5,artifact_sha256=$6,result_payload=$7::jsonb,
     progress_current=$8,progress_total=$8,error_code=NULL,error_message=NULL,
     updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$9`,
		job.id, key, artifact.mediaType, artifact.filename, size, digest, string(result), progressTotal, job.attempts)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		// Another instance reclaimed the expired lease (attempts advanced) or the
		// job was cancelled: the success must not be recorded as this attempt's.
		return errTransferFenced
	}
	s.logger.Info("transfer job succeeded",
		"job_id", job.id, "job_type", job.jobType, "documents", progressTotal,
		"bytes", size, "warnings", len(warnings))
	if s.cfg.Metrics != nil {
		s.cfg.Metrics.RecordTransferJob(job.direction, "succeeded")
	}
	return nil
}

func warningsOrEmpty(warnings []coreapi.ExportWarning) []coreapi.ExportWarning {
	if warnings == nil {
		return []coreapi.ExportWarning{}
	}
	return warnings
}

// finishFailed records a failure. A retryable failure returns the job to the
// queue with exponential backoff until max_attempts is exhausted; a business
// failure (empty scope, missing renderer, malformed payload) is terminal at once.
func (s *TransferScheduler) finishFailed(ctx context.Context, job transferJobRecord, code, message string, retryable bool) error {
	message = trimTransferError(message)
	if retryable && job.attempts < job.maxAttempts {
		backoff := NextBackoff(s.retryBackoff, job.attempts)
		tag, err := s.pool.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='queued',error_code=$2,error_message=$3,
     available_at=clock_timestamp()+($4::bigint * interval '1 microsecond'),
     updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$5`, job.id, code, message, backoff.Microseconds(), job.attempts)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errTransferFenced
		}
		s.logger.Warn("transfer job retryable failure",
			"job_id", job.id, "job_type", job.jobType, "attempts", job.attempts, "code", code)
		if s.cfg.Metrics != nil {
			s.cfg.Metrics.RecordTransferJob(job.direction, "retried")
		}
		return nil
	}
	tag, err := s.pool.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='failed',error_code=$2,error_message=$3,progress_current=0,updated_at=clock_timestamp()
 WHERE id=$1 AND status='running' AND attempts=$4`, job.id, code, message, job.attempts)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errTransferFenced
	}
	s.logger.Warn("transfer job failed", "job_id", job.id, "job_type", job.jobType, "code", code, "error", message)
	if s.cfg.Metrics != nil {
		s.cfg.Metrics.RecordTransferJob(job.direction, "failed")
	}
	return nil
}

// transferInterruptedCode names the closed dead-letter code per direction.
func transferInterruptedCode(direction string) string {
	if direction == "import" {
		return ErrorCodeImportJobInterrupted
	}
	return ErrorCodeJobInterrupted
}

const maxTransferErrorRunes = 1000

func trimTransferError(message string) string {
	runes := []rune(strings.TrimSpace(message))
	if len(runes) > maxTransferErrorRunes {
		runes = runes[:maxTransferErrorRunes]
	}
	if len(runes) == 0 {
		return "export failed"
	}
	return string(runes)
}

// classifyTransferError maps a process failure to the closed error_code,
// message and retry policy. Content-level absences are never retried.
func classifyTransferError(err error) (string, string, bool) {
	switch {
	case errors.Is(err, transfer.ErrEmptyScope):
		return ErrorCodeEmptyScope, "export scope contains no exportable document", false
	case errors.Is(err, typst.ErrRendererUnavailable):
		return ErrorCodeRendererUnavailable, "offline Typst renderer is unavailable in this worker", false
	case errors.Is(err, typst.ErrCompileTimeout):
		return ErrorCodeRenderFailed, err.Error(), true
	case errors.Is(err, typst.ErrRenderFailed):
		return ErrorCodeRenderFailed, "PDF export could not be rendered due to layout or content compatibility errors", false
	case errors.Is(err, transfer.ErrInvalidKDoc):
		return ErrorCodeRenderFailed, "a document body failed KDoc integrity validation", false
	case errors.Is(err, nativepkg.ErrLimitExceeded), errors.Is(err, nativepkg.ErrAssetTooLarge),
		errors.Is(err, nativepkg.ErrValidationFailed), errors.Is(err, nativepkg.ErrIntegrityFailed),
		errors.Is(err, nativepkg.ErrInvalidStructure):
		return ErrorCodeRenderFailed, err.Error(), false
	case errors.Is(err, source.ErrNoOperator), errors.Is(err, source.ErrNotReadable),
		errors.Is(err, source.ErrNoSpace), errors.Is(err, source.ErrNoRoot),
		errors.Is(err, source.ErrNoVariant), errors.Is(err, source.ErrNoApproved),
		errors.Is(err, source.ErrNoRevision), errors.Is(err, source.ErrUnsupportedDocumentKind):
		return ErrorCodeScopeUnavailable, err.Error(), false
	case errors.Is(err, context.DeadlineExceeded):
		return ErrorCodeRenderFailed, "export exceeded its deadline", true
	default:
		return ErrorCodeRenderFailed, err.Error(), true
	}
}

// TransferJobHandler consumes transfer.job.v1 dispatch events. With a scheduler
// attached it only wakes an idle slot; a missing scheduler (direct unit calls)
// claims and runs the job inline exactly once.
func TransferJobHandler(scheduler *TransferScheduler, pool *pgxpool.Pool, cfg TransferJobConfig) Handler {
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return func(ctx context.Context, event Event) error {
		var payload struct {
			JobID string `json:"jobId"`
		}
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			logger.Warn("transfer.job.v1 payload unparseable; falling back to aggregate id",
				"eventId", event.ID, "error", err.Error())
		}
		jobID := strings.TrimSpace(payload.JobID)
		if jobID == "" {
			jobID = strings.TrimSpace(event.AggregateID)
		}
		if jobID == "" {
			return errors.New("transfer.job.v1 missing jobId")
		}
		if scheduler != nil {
			scheduler.Notify()
			return nil
		}
		inline := NewTransferScheduler(pool, cfg)
		_, err := inline.ProcessOne(ctx)
		return err
	}
}

// RunTransferJobs runs the export scheduler in its own goroutine until ctx ends.
func RunTransferJobs(ctx context.Context, scheduler *TransferScheduler) {
	if scheduler == nil {
		return
	}
	scheduler.Run(ctx)
}

// NewTransferCompiler builds the sandboxed Typst compiler from Worker settings;
// an empty binary path yields a nil compiler (ErrRendererUnavailable at run time).
func NewTransferCompiler(bin, fontDir, packageCache string, timeout time.Duration) *typst.Compiler {
	if strings.TrimSpace(bin) == "" {
		return nil
	}
	return typst.NewCompiler(typst.CompilerConfig{
		BinPath:         bin,
		FontDir:         fontDir,
		PackageCacheDir: packageCache,
		Timeout:         timeout,
	})
}

// storageClient is the concrete store the Worker binary wires in.
var _ storage.ObjectStore = (*storage.Client)(nil)
