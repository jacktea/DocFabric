package worker

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
)

// AIJobEventType is the outbox event_type emitted when Core enqueues an
// asynchronous AI job (such as DocumentVariant structured translation).
const AIJobEventType = "ai.job.v1"

// AIJobConfig configures the asynchronous ai_jobs scheduler and outbox consumer.
type AIJobConfig struct {
	EnvAI         ai.EnvConfig
	SecretKey     []byte
	Client        *ai.Client
	Usage         ai.UsageWriter
	RetryBackoff  time.Duration
	BatchSize     int
	Concurrency   int
	PollInterval  time.Duration
	LeaseDuration time.Duration
	Scheduler     *AIJobScheduler
	Logger        *slog.Logger
}

type aiDB interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Begin(ctx context.Context) (pgx.Tx, error)
}

type aiJobOutboxPayload struct {
	JobID string `json:"jobId"`
}

type translateJobInput struct {
	SourceLocale string `json:"sourceLocale"`
	TargetLocale string `json:"targetLocale"`
	Basis        string `json:"basis"`
}

type aiJobRecord struct {
	id              string
	organizationID  string
	projectID       *string
	createdByUserID *string
	jobType         string
	status          string
	targetKind      string
	targetID        string
	inputRaw        []byte
	attempts        int
	maxAttempts     int
	checkpointRaw   []byte
	billedPrompt    int64
}

// translateCheckpoint is the durable resume state of a translation job.
type translateCheckpoint struct {
	CompletedBatches int               `json:"completedBatches"`
	Translations     map[string]string `json:"translations"`
	// SourceFingerprint binds the resume state to the source content it was
	// produced from. Unit ids are positional (u<N>) and every attempt re-reads
	// the source, so a checkpoint written for other content must not be reused.
	SourceFingerprint string `json:"sourceFingerprint,omitempty"`
}

// translationSourceFingerprint hashes the title and KDoc body the plan was
// extracted from. json.Marshal sorts map keys, so equal content is always
// equal bytes.
func translationSourceFingerprint(title string, body any) string {
	raw, err := json.Marshal(struct {
		Title string
		Body  any
	}{title, body})
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func decodeTranslateCheckpoint(raw []byte) translateCheckpoint {
	checkpoint := translateCheckpoint{Translations: map[string]string{}}
	if len(raw) == 0 {
		return checkpoint
	}
	if err := json.Unmarshal(raw, &checkpoint); err != nil || checkpoint.Translations == nil {
		return translateCheckpoint{Translations: map[string]string{}}
	}
	if checkpoint.CompletedBatches < 0 {
		checkpoint.CompletedBatches = 0
	}
	return checkpoint
}

type storedOrgAISlot struct {
	ProviderType    string   `json:"providerType"`
	BaseURL         string   `json:"baseUrl"`
	Model           string   `json:"model"`
	Temperature     *float32 `json:"temperature,omitempty"`
	MaxOutputTokens *int     `json:"maxOutputTokens,omitempty"`
}

// AIJobScheduler claims due ai_jobs directly with FOR UPDATE SKIP LOCKED and
// short lease transactions, eliminating outbox head-of-line blocking and
// single-point-of-failure stranding when an outbox event is delayed or dead.
type AIJobScheduler struct {
	pool         *pgxpool.Pool
	cfg          AIJobConfig
	client       *ai.Client
	usageWriter  ai.UsageWriter
	logger       *slog.Logger
	batchSize    int
	retryBase    time.Duration
	concurrency  int
	pollInterval time.Duration
	lease        time.Duration
	wakeCh       chan struct{}
}

// NewAIJobScheduler constructs a concurrent lease-based ai_jobs scheduler.
func NewAIJobScheduler(pool *pgxpool.Pool, cfg AIJobConfig) *AIJobScheduler {
	client, usageWriter, logger, batchSize, retryBase, lease := resolveAIJobRuntime(pool, cfg)
	concurrency := max(cfg.Concurrency, 1)
	pollInterval := cfg.PollInterval
	if pollInterval <= 0 {
		pollInterval = DefaultPollInterval
	}
	return &AIJobScheduler{
		pool:         pool,
		cfg:          cfg,
		client:       client,
		usageWriter:  usageWriter,
		logger:       logger,
		batchSize:    batchSize,
		retryBase:    retryBase,
		concurrency:  concurrency,
		pollInterval: pollInterval,
		lease:        lease,
		wakeCh:       make(chan struct{}, max(concurrency, 4)),
	}
}

// Notify wakes an idle AI job worker slot immediately after enqueue.
func (s *AIJobScheduler) Notify() {
	if s == nil {
		return
	}
	select {
	case s.wakeCh <- struct{}{}:
	default:
	}
}

// Run runs the configured concurrent AI job worker pool until ctx ends.
func (s *AIJobScheduler) Run(ctx context.Context) {
	if s == nil || s.pool == nil {
		return
	}
	s.logger.Info("ai job scheduler started",
		"concurrency", s.concurrency,
		"poll_interval", s.pollInterval.String(),
		"lease", s.lease.String(),
	)
	var wg sync.WaitGroup
	for i := 0; i < s.concurrency; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.runLoop(ctx)
		}()
	}
	wg.Wait()
	s.logger.Info("ai job scheduler stopped")
}

func (s *AIJobScheduler) runLoop(ctx context.Context) {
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
			s.logger.Error("ai job scheduler iteration failed", "error", err.Error())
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

func (s *AIJobScheduler) wait(ctx context.Context, d time.Duration) bool {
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

// ProcessOne claims at most one due ai_jobs row (queued or expired running lease)
// in a short transaction, then executes it outside the claim transaction.
func (s *AIJobScheduler) ProcessOne(ctx context.Context) (bool, error) {
	job, claimed, err := claimNextAIJob(ctx, s.pool, s.lease)
	if err != nil || !claimed {
		return claimed, err
	}
	if job == nil {
		// Claimed an expired running job that already exhausted max_attempts and
		// finalized it as JOB_INTERRUPTED in the claim transaction.
		return true, nil
	}
	if err := executeClaimedAIJob(ctx, s.pool, s.client, s.usageWriter, s.cfg, s.batchSize, s.retryBase, s.lease, *job, false); err != nil {
		return true, err
	}
	return true, nil
}

func resolveAIJobRuntime(pool *pgxpool.Pool, cfg AIJobConfig) (*ai.Client, ai.UsageWriter, *slog.Logger, int, time.Duration, time.Duration) {
	client := cfg.Client
	if client == nil {
		client = ai.NewClient(cfg.EnvAI)
	}
	usageWriter := cfg.Usage
	if usageWriter == nil && pool != nil {
		usageWriter = ai.NewPostgresUsageWriter(pool)
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	batchSize := cfg.BatchSize
	if batchSize <= 0 {
		batchSize = ai.DefaultTranslateBatchSize
	}
	retryBase := cfg.RetryBackoff
	if retryBase <= 0 {
		retryBase = DefaultRetryBackoff
	}
	lease := cfg.LeaseDuration
	if lease <= 0 {
		lease = DefaultAIJobLease
		if cfg.EnvAI.RequestTimeout > 0 && cfg.EnvAI.RequestTimeout*2 > lease {
			lease = cfg.EnvAI.RequestTimeout * 2
		}
	}
	return client, usageWriter, logger, batchSize, retryBase, lease
}

func claimNextAIJob(ctx context.Context, pool *pgxpool.Pool, lease time.Duration) (*aiJobRecord, bool, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var rec aiJobRecord
	err = tx.QueryRow(ctx, `
		SELECT id, organization_id, project_id, created_by_user_id,
		       job_type, status, target_kind, target_id, input_payload,
		       attempts, max_attempts, checkpoint_payload, billed_prompt_tokens
		FROM ai_jobs
		WHERE (status = 'queued' AND available_at <= clock_timestamp())
		   OR (status = 'running' AND available_at <= clock_timestamp())
		ORDER BY available_at ASC, created_at ASC, id ASC
		LIMIT 1
		FOR UPDATE SKIP LOCKED`,
	).Scan(
		&rec.id, &rec.organizationID, &rec.projectID, &rec.createdByUserID,
		&rec.jobType, &rec.status, &rec.targetKind, &rec.targetID, &rec.inputRaw,
		&rec.attempts, &rec.maxAttempts, &rec.checkpointRaw, &rec.billedPrompt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}

	if rec.attempts >= rec.maxAttempts {
		if _, err := tx.Exec(ctx, `
			UPDATE ai_jobs
			SET status = 'failed',
			    error_code = COALESCE(error_code, 'JOB_INTERRUPTED'),
			    error_message = COALESCE(error_message, 'AI job exceeded max attempts after worker interruption'),
			    updated_at = clock_timestamp()
			WHERE id = $1 AND status IN ('queued', 'running')`, rec.id,
		); err != nil {
			return nil, false, err
		}
		if err := tx.Commit(ctx); err != nil {
			return nil, false, err
		}
		return nil, true, nil
	}

	err = tx.QueryRow(ctx, `
		UPDATE ai_jobs
		SET status = 'running',
		    attempts = attempts + 1,
		    error_code = NULL,
		    error_message = NULL,
		    available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond'),
		    updated_at = clock_timestamp()
		WHERE id = $1 AND status IN ('queued', 'running')
		RETURNING attempts, max_attempts`,
		rec.id, lease.Microseconds(),
	).Scan(&rec.attempts, &rec.maxAttempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	rec.status = "running"

	if err := tx.Commit(ctx); err != nil {
		return nil, false, err
	}
	return &rec, true, nil
}

// AIJobHandler processes asynchronous ai.job.v1 outbox notifications. When an
// AIJobScheduler is attached, it wakes the dedicated pool immediately and
// acknowledges the outbox row so long LLM jobs never block core.change.v1.
// When Scheduler is nil (e.g. direct unit/integration calls), it claims and
// runs the job inline.
func AIJobHandler(pool *pgxpool.Pool, cfg AIJobConfig) Handler {
	client, usageWriter, logger, batchSize, retryBase, lease := resolveAIJobRuntime(pool, cfg)

	return func(ctx context.Context, event Event) error {
		var payload aiJobOutboxPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			logger.Warn("ai.job.v1 payload unparseable; falling back to aggregate id",
				"eventId", event.ID, "error", err.Error())
		}
		jobID := strings.TrimSpace(payload.JobID)
		if jobID == "" {
			jobID = strings.TrimSpace(event.AggregateID)
		}
		if jobID == "" {
			return errors.New("ai.job.v1 missing jobId")
		}

		if cfg.Scheduler != nil {
			cfg.Scheduler.Notify()
			return nil
		}

		conn, err := pool.Acquire(ctx)
		if err != nil {
			return err
		}
		defer conn.Release()

		if _, err = conn.Exec(ctx, `SELECT pg_advisory_lock(hashtextextended($1, 0))`, "ai_job:"+jobID); err != nil {
			return err
		}
		defer func() {
			unlockCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, e := conn.Exec(unlockCtx, `SELECT pg_advisory_unlock(hashtextextended($1, 0))`, "ai_job:"+jobID); e != nil {
				_ = conn.Conn().Close(unlockCtx)
			}
		}()

		job, found, err := loadAIJobRecord(ctx, conn, jobID)
		if err != nil {
			return err
		}
		if !found {
			return nil
		}
		if job.status == "succeeded" || job.status == "cancelled" || job.status == "failed" {
			return nil
		}
		if !supportedAIJobType(job.jobType, job.targetKind) || job.projectID == nil {
			return markAIJobFailed(ctx, conn, jobID, job.attempts, "UNSUPPORTED_JOB_TYPE", "unsupported asynchronous AI job type or target")
		}

		err = conn.QueryRow(ctx, `
			UPDATE ai_jobs
			SET status = 'running',
			    attempts = attempts + 1,
			    error_code = NULL,
			    error_message = NULL,
			    available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond'),
			    updated_at = clock_timestamp()
			WHERE id = $1 AND status IN ('queued', 'running')
			RETURNING attempts, max_attempts`, jobID, lease.Microseconds(),
		).Scan(&job.attempts, &job.maxAttempts)
		if errors.Is(err, pgx.ErrNoRows) {
			// Concurrent cancellation transitioned status to 'cancelled'.
			return nil
		}
		if err != nil {
			return err
		}
		job.status = "running"

		return executeClaimedAIJob(ctx, pool, client, usageWriter, AIJobConfig{
			EnvAI:        cfg.EnvAI,
			SecretKey:    cfg.SecretKey,
			RetryBackoff: retryBase,
			BatchSize:    batchSize,
			Logger:       logger,
		}, batchSize, retryBase, lease, job, true)
	}
}

func executeClaimedAIJob(
	ctx context.Context,
	pool *pgxpool.Pool,
	client *ai.Client,
	usageWriter ai.UsageWriter,
	cfg AIJobConfig,
	batchSize int,
	retryBase time.Duration,
	lease time.Duration,
	job aiJobRecord,
	inlineOutboxMode bool,
) error {
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	jobID := job.id
	if job.projectID != nil {
		switch job.jobType {
		case "generate_faq_drafts":
			if job.targetKind == "project" {
				return executeGenerateFaqDraftsJob(ctx, pool, client, usageWriter, cfg, retryBase, lease, job, inlineOutboxMode)
			}
		case "generate_api_guide":
			if job.targetKind == "api_definition_revision" {
				return executeGenerateApiGuideJob(ctx, pool, client, usageWriter, cfg, retryBase, lease, job, inlineOutboxMode)
			}
		}
	}
	if job.jobType != "translate_variant" || job.targetKind != "document_variant" || job.projectID == nil {
		return markAIJobFailed(ctx, pool, jobID, job.attempts, "UNSUPPORTED_JOB_TYPE", "unsupported asynchronous AI job type or target")
	}

	var input translateJobInput
	if err := json.Unmarshal(job.inputRaw, &input); err != nil ||
		strings.TrimSpace(input.SourceLocale) == "" ||
		strings.TrimSpace(input.TargetLocale) == "" {
		return markAIJobFailed(ctx, pool, jobID, job.attempts, "INVALID_JOB_INPUT", "malformed translate_variant job input")
	}
	if input.Basis == "" {
		input.Basis = "working_copy"
	}

	recordUsage := func(model string, usage ai.TokenUsage, latencyMs int, status ai.UsageStatus, errCode *string) {
		if model == "" {
			model = "unconfigured"
		}
		recCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		ai.RecordBestEffort(recCtx, usageWriter, ai.UsageEvent{
			OrganizationID:   job.organizationID,
			ProjectID:        job.projectID,
			ActorUserID:      job.createdByUserID,
			Feature:          "translate_variant",
			Model:            model,
			PromptTokens:     max(usage.PromptTokens, 0),
			CompletionTokens: max(usage.CompletionTokens, 0),
			LatencyMs:        max(latencyMs, 0),
			Status:           status,
			ErrorCode:        errCode,
			CreatedAt:        time.Now().UTC(),
		})
	}

	failPermanent := func(code, msg, model string, usage ai.TokenUsage, latencyMs int) error {
		if err := markAIJobFailed(ctx, pool, jobID, job.attempts, code, msg); err != nil {
			return err
		}
		recordUsage(model, usage, latencyMs, ai.UsageStatusFailed, &code)
		return nil
	}

	ep, epCode, epMsg, err := resolveWorkerChatEndpoint(ctx, pool, job.organizationID, *job.projectID, cfg)
	if err != nil {
		return err
	}
	if epCode != "" {
		return failPermanent(epCode, epMsg, ep.Model, ai.TokenUsage{}, 0)
	}

	src, srcCode, srcMsg, err := loadTranslationSource(ctx, pool, job.targetID, input)
	if err != nil {
		return err
	}
	if srcCode != "" {
		return failPermanent(srcCode, srcMsg, ep.Model, ai.TokenUsage{}, 0)
	}

	plan, err := ai.ExtractKDocTranslationPlan(src.body)
	if err != nil {
		return failPermanent("INVALID_SOURCE_KDOC", err.Error(), ep.Model, ai.TokenUsage{}, 0)
	}
	batches := plan.BuildBatches(src.title, batchSize)
	totalSteps := max(len(batches), 1)

	tag, err := pool.Exec(ctx, `
		UPDATE ai_jobs
		SET progress_total = $2, progress_current = 0, updated_at = clock_timestamp()
		WHERE id = $1 AND status = 'running' AND attempts = $3`, jobID, totalSteps, job.attempts)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		cancelCode := "JOB_CANCELLED"
		recordUsage(ep.Model, ai.TokenUsage{}, 0, ai.UsageStatusCancelled, &cancelCode)
		return nil
	}

	fingerprint := translationSourceFingerprint(src.title, src.body)
	checkpoint := decodeTranslateCheckpoint(job.checkpointRaw)
	if checkpoint.SourceFingerprint != fingerprint {
		// First attempt, a checkpoint from before fingerprints existed, or the
		// source working copy changed while the job was queued for a retry:
		// the positional resume state cannot be trusted, so translate the
		// current source from the first batch. Already billed batches stay billed.
		if len(checkpoint.Translations) > 0 {
			logger.Warn("ai translate_variant checkpoint discarded because the source changed",
				"jobId", jobID, "attempt", job.attempts, "completedBatches", checkpoint.CompletedBatches)
		}
		checkpoint = translateCheckpoint{Translations: map[string]string{}, SourceFingerprint: fingerprint}
	}
	startIdx := min(checkpoint.CompletedBatches, len(batches))
	allTranslations := make(map[string]string, len(checkpoint.Translations))
	for k, v := range checkpoint.Translations {
		allTranslations[k] = v
	}
	billedPrompt := job.billedPrompt

	// Resume without resetting progress: a retried attempt continues after the
	// last checkpointed batch instead of re-billing the whole document.
	tag, err = pool.Exec(ctx, `
		UPDATE ai_jobs
		SET progress_total = $2, progress_current = $3, updated_at = clock_timestamp()
		WHERE id = $1 AND status = 'running' AND attempts = $4`, jobID, totalSteps, startIdx, job.attempts)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		cancelCode := "JOB_CANCELLED"
		recordUsage(ep.Model, ai.TokenUsage{}, 0, ai.UsageStatusCancelled, &cancelCode)
		return nil
	}

	started := time.Now()
	var totalUsage ai.TokenUsage
	var missingKeys []string
	usedModel := ep.Model

	for idx := startIdx; idx < len(batches); idx++ {
		batch := batches[idx]
		cancelled, checkErr := isAIJobCancelled(ctx, pool, jobID, job.attempts)
		if checkErr != nil {
			if ctx.Err() != nil {
				requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
			}
			return checkErr
		}
		if cancelled {
			cancelCode := "JOB_CANCELLED"
			// Token usage for completed batches was already billed; the status
			// event must not double-count it.
			recordUsage(usedModel, ai.TokenUsage{}, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
			return nil
		}

		batchStarted := time.Now()
		res, batchErr := translateBatchWithCancelAndHeartbeat(ctx, pool, jobID, job.attempts, lease, client, ep, src.locale, input.TargetLocale, batch, logger)
		totalUsage.PromptTokens += res.Usage.PromptTokens
		totalUsage.CompletionTokens += res.Usage.CompletionTokens
		totalUsage.TotalTokens += res.Usage.TotalTokens
		if res.Model != "" {
			usedModel = res.Model
		}

		if batchErr != nil {
			if cancelled, checkErr := isAIJobCancelled(context.Background(), pool, jobID, job.attempts); checkErr == nil && cancelled {
				cancelCode := "JOB_CANCELLED"
				recordUsage(usedModel, ai.TokenUsage{}, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
				return nil
			}
			if ctx.Err() != nil {
				requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
				return batchErr
			}
			errCode, errMsg, retryable := classifyTranslationError(batchErr)
			if retryable && job.attempts < job.maxAttempts {
				backoff := NextBackoff(retryBase, job.attempts)
				tag, updErr := pool.Exec(ctx, `
					UPDATE ai_jobs
					SET status = 'queued',
					    error_code = $2,
					    error_message = $3,
					    available_at = clock_timestamp() + ($4::bigint * interval '1 microsecond'),
					    updated_at = clock_timestamp()
					WHERE id = $1 AND status = 'running' AND attempts = $5`,
					jobID, errCode, truncateErrorMessage(errMsg, 1000), backoff.Microseconds(), job.attempts)
				if updErr != nil {
					return updErr
				}
				if tag.RowsAffected() == 0 {
					return errTransferFenced
				}
				if inlineOutboxMode {
					return batchErr
				}
				logger.Warn("ai translate_variant retry scheduled",
					"jobId", jobID, "attempt", job.attempts, "maxAttempts", job.maxAttempts,
					"backoff", backoff.String(), "errorCode", errCode)
				return nil
			}
			return failPermanent(errCode, errMsg, usedModel, res.Usage, elapsedMs(batchStarted))
		}

		for k, v := range res.Translations {
			allTranslations[k] = v
		}
		for _, item := range batch.Items {
			if strings.TrimSpace(res.Translations[item.ID]) == "" {
				missingKeys = append(missingKeys, item.ID)
			}
		}
		billedPrompt += int64(max(res.Usage.PromptTokens, 0))
		if persistErr := persistTranslationCheckpoint(ctx, pool, jobID, job.attempts, idx+1, allTranslations, billedPrompt, fingerprint, lease); persistErr != nil {
			if errors.Is(persistErr, errTransferFenced) {
				// Cancelled or reclaimed while the batch was in flight. Completed
				// batches were already billed; the job keeps its terminal state.
				cancelCode := "JOB_CANCELLED"
				recordUsage(usedModel, ai.TokenUsage{}, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
				return nil
			}
			if ctx.Err() != nil {
				requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
			}
			return persistErr
		}
		// Bill each completed batch immediately; a later retry resumes after it
		// and is fenced against another attempt's checkpoint.
		recordUsage(usedModel, res.Usage, elapsedMs(batchStarted), ai.UsageStatusSucceeded, nil)
	}
	if len(missingKeys) > 0 {
		// Missing keys fall back to source text in Apply; warn instead of
		// silently accepting an incomplete translation.
		logger.Warn("translation response omitted keys; source text was kept",
			"jobId", jobID, "missingKeys", len(missingKeys), "totalUnits", len(plan.Units())+1)
	}

	translatedTitle, translatedBody, applyErr := plan.Apply(src.title, allTranslations)
	if applyErr != nil {
		// Completed batches were already billed per-batch; avoid double-counting totalUsage.
		return failPermanent("KDOC_VALIDATION_FAILED", applyErr.Error(), usedModel, ai.TokenUsage{}, elapsedMs(started))
	}

	outcomeCode, outcomeMsg, cancelledInTx, err := commitTranslationOutcome(
		ctx, pool, job, src, input, totalSteps, translatedTitle, translatedBody,
	)
	if err != nil {
		if ctx.Err() != nil {
			requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
		}
		return err
	}
	if cancelledInTx {
		cancelCode := "JOB_CANCELLED"
		recordUsage(usedModel, ai.TokenUsage{}, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
		return nil
	}
	if outcomeCode != "" {
		recordUsage(usedModel, ai.TokenUsage{}, elapsedMs(started), ai.UsageStatusFailed, &outcomeCode)
		logger.Warn("ai translate_variant failed in commit", "jobId", jobID, "code", outcomeCode, "message", outcomeMsg)
		return nil
	}

	// Batches were billed individually as they completed; do not record the
	// same tokens again for the terminal success.
	logger.Info("ai translate_variant completed",
		"jobId", jobID,
		"organizationId", job.organizationID,
		"projectId", derefStr(job.projectID),
		"documentId", job.targetID,
		"sourceLocale", src.locale,
		"targetLocale", input.TargetLocale,
		"model", usedModel,
		"promptTokens", totalUsage.PromptTokens,
		"completionTokens", totalUsage.CompletionTokens,
	)
	return nil
}

func requeueInterruptedAIJob(pool *pgxpool.Pool, jobID string, attempts int, logger *slog.Logger) {
	if pool == nil {
		return
	}
	if logger == nil {
		logger = slog.Default()
	}
	rqCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := pool.Exec(rqCtx, `
		UPDATE ai_jobs
		SET status = 'queued',
		    attempts = GREATEST(0, attempts - 1),
		    available_at = clock_timestamp(),
		    updated_at = clock_timestamp()
		WHERE id = $1 AND status = 'running' AND attempts = $2`, jobID, attempts); err != nil {
		// The job stays 'running' when this fails; RecoverStaleAIJobs finalizes it
		// after the stale window, so surface the loss of the requeue attempt loudly.
		logger.Error("ai job requeue after interruption failed; watchdog will finalize the job",
			"jobId", jobID, "error", err.Error())
	}
}

type translationSource struct {
	locale          string
	title           string
	audience        string
	body            any
	baseVersion     *string
	approvedRev     *int
	sourceBasisName string
}

func loadAIJobRecord(ctx context.Context, db aiDB, jobID string) (aiJobRecord, bool, error) {
	var rec aiJobRecord
	err := db.QueryRow(ctx, `
		SELECT id, organization_id, project_id, created_by_user_id,
		       job_type, status, target_kind, target_id, input_payload,
		       attempts, max_attempts, checkpoint_payload, billed_prompt_tokens
		FROM ai_jobs
		WHERE id = $1`, jobID,
	).Scan(
		&rec.id, &rec.organizationID, &rec.projectID, &rec.createdByUserID,
		&rec.jobType, &rec.status, &rec.targetKind, &rec.targetID, &rec.inputRaw,
		&rec.attempts, &rec.maxAttempts, &rec.checkpointRaw, &rec.billedPrompt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return rec, false, nil
	}
	return rec, err == nil, err
}

func resolveWorkerChatEndpoint(ctx context.Context, db aiDB, orgID, projectID string, cfg AIJobConfig) (ai.ResolvedEndpoint, string, string, error) {
	var orgEnabled bool
	var chatRaw, chatKeyEnc []byte
	err := db.QueryRow(ctx, `
		SELECT enabled, chat_config, chat_api_key_encrypted
		FROM organization_ai_settings
		WHERE organization_id = $1`, orgID,
	).Scan(&orgEnabled, &chatRaw, &chatKeyEnc)
	if errors.Is(err, pgx.ErrNoRows) {
		return ai.ResolvedEndpoint{}, "AI_FEATURE_DISABLED", "organization AI settings are disabled", nil
	}
	if err != nil {
		return ai.ResolvedEndpoint{}, "", "", err
	}
	var authoringEnabled bool
	err = db.QueryRow(ctx, `
		SELECT authoring_enabled
		FROM project_ai_settings
		WHERE project_id = $1`, projectID,
	).Scan(&authoringEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return ai.ResolvedEndpoint{}, "AI_FEATURE_DISABLED", "project AI authoring is disabled", nil
	}
	if err != nil {
		return ai.ResolvedEndpoint{}, "", "", err
	}
	if !orgEnabled || !authoringEnabled {
		return ai.ResolvedEndpoint{}, "AI_FEATURE_DISABLED", "AI authoring is disabled for this organization or project", nil
	}

	orgCfg := ai.OrganizationConfig{Enabled: orgEnabled}
	if len(chatRaw) > 2 && string(chatRaw) != "{}" && string(chatRaw) != "null" {
		var slot storedOrgAISlot
		if json.Unmarshal(chatRaw, &slot) == nil && slot.BaseURL != "" && slot.Model != "" {
			apiKey := ""
			if len(chatKeyEnc) > 0 {
				if len(cfg.SecretKey) != 32 {
					return ai.ResolvedEndpoint{}, "AI_UNAVAILABLE", "worker missing secret key to decrypt organization AI API key", nil
				}
				decrypted, decErr := ai.OpenSecret(cfg.SecretKey, string(chatKeyEnc))
				if decErr != nil {
					return ai.ResolvedEndpoint{}, "AI_UNAVAILABLE", "failed to decrypt organization AI API key", nil
				}
				apiKey = decrypted
			}
			orgCfg.Chat = &ai.SlotConfig{
				ProviderType:    slot.ProviderType,
				BaseURL:         slot.BaseURL,
				Model:           slot.Model,
				APIKey:          apiKey,
				Temperature:     slot.Temperature,
				MaxOutputTokens: slot.MaxOutputTokens,
			}
		}
	}

	ep, epErr := ai.ResolveCapability(orgCfg, cfg.EnvAI, ai.CapabilityChat, false)
	if epErr != nil || ep.Source == ai.SourceUnconfigured || ep.BaseURL == "" || ep.Model == "" {
		return ep, "AI_UNAVAILABLE", "chat model endpoint is not configured", nil
	}
	if _, ssrfErr := ai.ValidateEndpointURLSSRF(ep.BaseURL, cfg.EnvAI.AllowLoopback, cfg.EnvAI.AllowPrivate); ssrfErr != nil {
		return ep, "SSRF_BLOCKED", "chat endpoint rejected by SSRF policy", nil
	}
	return ep, "", "", nil
}

func loadTranslationSource(ctx context.Context, db aiDB, docID string, input translateJobInput) (translationSource, string, string, error) {
	var out translationSource
	out.sourceBasisName = input.Basis
	var projLifecycle, spaceLifecycle string
	var docDeletedAt *time.Time
	err := db.QueryRow(ctx, `
		SELECT p.lifecycle::text, s.lifecycle::text, d.deleted_at
		FROM documents d
		JOIN projects p ON p.id = d.project_id
		JOIN spaces s ON s.id = d.space_id
		WHERE d.id = $1`, docID,
	).Scan(&projLifecycle, &spaceLifecycle, &docDeletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, "SOURCE_NOT_FOUND", "source document not found", nil
	}
	if err != nil {
		return out, "", "", err
	}
	if docDeletedAt != nil {
		return out, "CONTENT_DELETED", "source document is deleted", nil
	}
	if projLifecycle == "archived" || spaceLifecycle == "archived" {
		return out, "ARCHIVED", "project or space is archived", nil
	}

	var srcState string
	var approvedRev *int
	var srcDeletedAt *time.Time
	err = db.QueryRow(ctx, `
		SELECT locale, editorial_state::text, approved_revision, deleted_at
		FROM document_variants
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1`, docID, input.SourceLocale,
	).Scan(&out.locale, &srcState, &approvedRev, &srcDeletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, "SOURCE_NOT_FOUND", "source locale variant not found", nil
	}
	if err != nil {
		return out, "", "", err
	}
	if srcDeletedAt != nil {
		return out, "CONTENT_DELETED", "source locale variant is deleted", nil
	}
	if srcState == "archived" {
		return out, "ARCHIVED", "source locale variant is archived", nil
	}

	var targetDeletedAt *time.Time
	err = db.QueryRow(ctx, `
		SELECT deleted_at
		FROM document_variants
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1`, docID, input.TargetLocale,
	).Scan(&targetDeletedAt)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, "", "", err
	}
	if err == nil && targetDeletedAt != nil {
		return out, "CONTENT_DELETED", "target locale variant is deleted", nil
	}

	var rawBody []byte
	if input.Basis == "approved_revision" {
		if approvedRev == nil {
			return out, "SOURCE_NOT_FOUND", "source locale has no approved revision", nil
		}
		var srcWCVersion string
		err = db.QueryRow(ctx, `
			SELECT title, audience::text, body, source_working_copy_version
			FROM document_revisions
			WHERE document_id = $1 AND locale = $2 AND revision_no = $3`,
			docID, out.locale, *approvedRev,
		).Scan(&out.title, &out.audience, &rawBody, &srcWCVersion)
		if errors.Is(err, pgx.ErrNoRows) {
			return out, "SOURCE_NOT_FOUND", "source approved revision not found", nil
		}
		if err != nil {
			return out, "", "", err
		}
		out.approvedRev = approvedRev
		if srcWCVersion != "" {
			out.baseVersion = &srcWCVersion
		}
	} else {
		var wcVersion string
		err = db.QueryRow(ctx, `
			SELECT version, title, audience::text, body
			FROM document_working_copies
			WHERE document_id = $1 AND locale = $2`,
			docID, out.locale,
		).Scan(&wcVersion, &out.title, &out.audience, &rawBody)
		if errors.Is(err, pgx.ErrNoRows) {
			return out, "SOURCE_NOT_FOUND", "source working copy not found", nil
		}
		if err != nil {
			return out, "", "", err
		}
		out.baseVersion = &wcVersion
	}
	if err = json.Unmarshal(rawBody, &out.body); err != nil {
		return out, "INVALID_SOURCE_KDOC", "failed to decode source KDoc body", nil
	}
	return out, "", "", nil
}

func commitTranslationOutcome(
	ctx context.Context,
	db aiDB,
	job aiJobRecord,
	src translationSource,
	input translateJobInput,
	totalSteps int,
	translatedTitle string,
	translatedBody map[string]any,
) (failCode, failMsg string, cancelled bool, err error) {
	tx, err := db.Begin(ctx)
	if err != nil {
		return "", "", false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status string
	var storedAttempts int
	if err = tx.QueryRow(ctx, `SELECT status, attempts FROM ai_jobs WHERE id = $1 FOR UPDATE`, job.id).Scan(&status, &storedAttempts); err != nil {
		return "", "", false, err
	}
	// Fencing: another attempt took over this job while the LLM call ran, so
	// this worker must not write the translated draft.
	if status != "running" || storedAttempts != job.attempts {
		return "", "", true, nil
	}

	var projLifecycle, spaceLifecycle string
	var docDeletedAt *time.Time
	err = tx.QueryRow(ctx, `
		SELECT p.lifecycle::text, s.lifecycle::text, d.deleted_at
		FROM documents d
		JOIN projects p ON p.id = d.project_id
		JOIN spaces s ON s.id = d.space_id
		WHERE d.id = $1
		FOR UPDATE OF d`, job.targetID,
	).Scan(&projLifecycle, &spaceLifecycle, &docDeletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		if err = markAIJobFailedTx(ctx, tx, job.id, job.attempts, "SOURCE_NOT_FOUND", "document no longer exists"); err != nil {
			return "", "", false, err
		}
		return "SOURCE_NOT_FOUND", "document no longer exists", false, tx.Commit(ctx)
	}
	if err != nil {
		return "", "", false, err
	}
	if docDeletedAt != nil {
		if err = markAIJobFailedTx(ctx, tx, job.id, job.attempts, "CONTENT_DELETED", "document was deleted during translation"); err != nil {
			return "", "", false, err
		}
		return "CONTENT_DELETED", "document was deleted during translation", false, tx.Commit(ctx)
	}
	if projLifecycle == "archived" || spaceLifecycle == "archived" {
		if err = markAIJobFailedTx(ctx, tx, job.id, job.attempts, "ARCHIVED", "project or space was archived during translation"); err != nil {
			return "", "", false, err
		}
		return "ARCHIVED", "project or space was archived during translation", false, tx.Commit(ctx)
	}

	var srcDeletedAt *time.Time
	err = tx.QueryRow(ctx, `
		SELECT deleted_at
		FROM document_variants
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1
		FOR UPDATE`, job.targetID, src.locale,
	).Scan(&srcDeletedAt)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && srcDeletedAt != nil) {
		if err = markAIJobFailedTx(ctx, tx, job.id, job.attempts, "CONTENT_DELETED", "source locale variant was deleted during translation"); err != nil {
			return "", "", false, err
		}
		return "CONTENT_DELETED", "source locale variant was deleted during translation", false, tx.Commit(ctx)
	}
	if err != nil {
		return "", "", false, err
	}

	var existingTargetLocale, existingState string
	var targetDeletedAt *time.Time
	err = tx.QueryRow(ctx, `
		SELECT locale, editorial_state::text, deleted_at
		FROM document_variants
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1
		FOR UPDATE`, job.targetID, input.TargetLocale,
	).Scan(&existingTargetLocale, &existingState, &targetDeletedAt)

	targetExists := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, err
	}

	effectiveTargetLocale := input.TargetLocale
	if targetExists {
		if targetDeletedAt != nil {
			if err = markAIJobFailedTx(ctx, tx, job.id, job.attempts, "CONTENT_DELETED", "target locale variant was deleted during translation"); err != nil {
				return "", "", false, err
			}
			return "CONTENT_DELETED", "target locale variant was deleted during translation", false, tx.Commit(ctx)
		}
		if existingState == "archived" {
			if err = markAIJobFailedTx(ctx, tx, job.id, job.attempts, "ARCHIVED", "target locale variant is archived"); err != nil {
				return "", "", false, err
			}
			return "ARCHIVED", "target locale variant is archived", false, tx.Commit(ctx)
		}
		effectiveTargetLocale = existingTargetLocale
	}

	// P9-T006 follow-up: Worker writes the draft directly, so it must enforce
	// the same exact Snippet revision/Locale approval rule as Core's save path.
	// Otherwise a translation that copied a source-Locale snippetRef would
	// succeed here and then become unsavable in the editor (ADR-018).
	approved, err := translationSnippetRefsApproved(ctx, tx, *job.projectID, effectiveTargetLocale, translatedBody)
	if err != nil {
		return "", "", false, err
	}
	if !approved {
		if err = markAIJobFailedTx(ctx, tx, job.id, job.attempts, "SNIPPET_REF_UNAPPROVED", "snippet reference has no approved revision in the target locale"); err != nil {
			return "", "", false, err
		}
		return "SNIPPET_REF_UNAPPROVED", "snippet reference has no approved revision in the target locale", false, tx.Commit(ctx)
	}

	preview := map[string]any{
		"sourceLocale":      src.locale,
		"targetLocale":      effectiveTargetLocale,
		"sourceBasis":       src.sourceBasisName,
		"sourceBaseVersion": src.baseVersion,
		"sourceRevision":    src.approvedRev,
		"title":             translatedTitle,
		"body":              translatedBody,
	}
	previewJSON, err := json.Marshal(preview)
	if err != nil {
		return "", "", false, err
	}
	bodyJSON, err := json.Marshal(translatedBody)
	if err != nil {
		return "", "", false, err
	}

	if !targetExists {
		if job.createdByUserID != nil && *job.createdByUserID != "" {
			if _, err = tx.Exec(ctx, `
				SELECT set_config('docfabric.actor_id', $1, true),
				       set_config('docfabric.operation', 'document-variant-create', true),
				       set_config('docfabric.mutation_id', $2, true)`,
				*job.createdByUserID, randomWorkerToken(),
			); err != nil {
				return "", "", false, err
			}
		}
		if _, err = tx.Exec(ctx, `INSERT INTO document_variants (document_id, locale) VALUES ($1, $2)`,
			job.targetID, effectiveTargetLocale,
		); err != nil {
			return "", "", false, err
		}
		if _, err = tx.Exec(ctx, `
			INSERT INTO document_working_copies (document_id, locale, version, title, audience, body)
			VALUES ($1, $2, $3, $4, $5::core_audience, $6::jsonb)`,
			job.targetID, effectiveTargetLocale, randomWorkerToken(), translatedTitle, src.audience, string(bodyJSON),
		); err != nil {
			return "", "", false, err
		}
		if _, err = tx.Exec(ctx, `UPDATE documents SET metadata_version = $2 WHERE id = $1`,
			job.targetID, randomWorkerToken(),
		); err != nil {
			return "", "", false, err
		}
		if _, err = tx.Exec(ctx, `
			UPDATE ai_jobs
			SET status = 'succeeded',
			    result_payload = $2::jsonb,
			    applied_at = clock_timestamp(),
			    progress_current = $3,
			    progress_total = $3,
			    error_code = NULL,
			    error_message = NULL,
			    updated_at = clock_timestamp()
			WHERE id = $1`, job.id, string(previewJSON), totalSteps,
		); err != nil {
			return "", "", false, err
		}
	} else {
		// Target variant already exists: stage preview in result_payload without
		// modifying the existing WorkingCopy (applied_at stays NULL until explicit apply).
		if _, err = tx.Exec(ctx, `
			UPDATE ai_jobs
			SET status = 'succeeded',
			    result_payload = $2::jsonb,
			    applied_at = NULL,
			    progress_current = $3,
			    progress_total = $3,
			    error_code = NULL,
			    error_message = NULL,
			    updated_at = clock_timestamp()
			WHERE id = $1`, job.id, string(previewJSON), totalSteps,
		); err != nil {
			return "", "", false, err
		}
	}

	if err = tx.Commit(ctx); err != nil {
		return "", "", false, err
	}
	return "", "", false, nil
}

type translatedSnippetRef struct {
	snippetID string
	revision  int
}

func collectTranslatedSnippetRefs(value any) []translatedSnippetRef {
	var refs []translatedSnippetRef
	var walk func(any)
	walk = func(value any) {
		switch node := value.(type) {
		case map[string]any:
			if node["type"] == "snippetRef" {
				if attrs, ok := node["attrs"].(map[string]any); ok {
					snippetID, _ := attrs["snippetId"].(string)
					revision := 0
					switch n := attrs["revision"].(type) {
					case float64:
						revision = int(n)
					case int:
						revision = n
					case int64:
						revision = int(n)
					case json.Number:
						parsed, _ := n.Int64()
						revision = int(parsed)
					}
					if snippetID != "" && revision > 0 {
						refs = append(refs, translatedSnippetRef{snippetID: snippetID, revision: revision})
					}
				}
			}
			for _, child := range node {
				walk(child)
			}
		case []any:
			for _, child := range node {
				walk(child)
			}
		}
	}
	walk(value)
	return refs
}

func translationSnippetRefsApproved(
	ctx context.Context,
	tx pgx.Tx,
	projectID, locale string,
	body map[string]any,
) (bool, error) {
	for _, ref := range collectTranslatedSnippetRefs(body) {
		var approved bool
		err := tx.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1
				FROM snippets s
				JOIN snippet_revisions r ON r.snippet_id = s.id
				WHERE s.id = $1
				  AND s.project_id = $2
				  AND r.revision_no = $3
				  AND r.locale = $4
				  AND r.approved_at IS NOT NULL
				  AND r.approved_by IS NOT NULL
			)`, ref.snippetID, projectID, ref.revision, locale).Scan(&approved)
		if err != nil {
			return false, err
		}
		if !approved {
			return false, nil
		}
	}
	return true, nil
}

// Watch cadence of the shared AI-job watcher (cancellation poll and lease
// heartbeat). Variables so tests can tighten them.
var (
	aiJobCancelCheckInterval = 2 * time.Second
	aiJobHeartbeatInterval   = 5 * time.Second
)

const (
	DefaultAIJobLease            = 2 * time.Minute
	DefaultAIJobStaleAfter       = 3 * time.Minute
	DefaultAIJobWatchdogInterval = 30 * time.Second
)

// translateBatchWithCancelAndHeartbeat runs one translation batch under the
// shared AI-job watcher: the lease heartbeat is bound to this attempt, and the
// upstream HTTP call is aborted as soon as the job is cancelled, requeued,
// failed or taken over by another attempt. A taken-over job is reported as
// context.Canceled so the caller records it as cancelled and writes nothing.
func translateBatchWithCancelAndHeartbeat(
	ctx context.Context,
	pool *pgxpool.Pool,
	jobID string,
	jobAttempts int,
	lease time.Duration,
	client *ai.Client,
	ep ai.ResolvedEndpoint,
	sourceLocale string,
	targetLocale string,
	batch ai.TranslationBatch,
	logger *slog.Logger,
) (ai.BatchTranslationResult, error) {
	res, cancelled, err := runCrossEntityChat(ctx, pool, jobID, jobAttempts, lease, logger, func(callCtx context.Context) (ai.BatchTranslationResult, error) {
		return ai.TranslateBatchWithChat(callCtx, client, ep, sourceLocale, targetLocale, batch)
	})
	if cancelled {
		return res, context.Canceled
	}
	return res, err
}

// RecoverStaleAIJobs recovers orphaned running ai_jobs rows whose outbox event
// is no longer pending/eligible, whose updated_at is older than staleAfter, and
// whose retry/lease available_at is not in the future. Jobs with remaining
// attempts (attempts < max_attempts) are requeued for retry instead of being
// permanently killed as JOB_STALLED; exhausted jobs are marked failed.
func RecoverStaleAIJobs(ctx context.Context, pool *pgxpool.Pool, staleAfter time.Duration, maxOutboxAttempts int, logger *slog.Logger) (int, error) {
	if pool == nil || staleAfter <= 0 {
		return 0, nil
	}
	if maxOutboxAttempts < 1 {
		maxOutboxAttempts = DefaultMaxAttempts
	}
	requeueTag, err := pool.Exec(ctx, `
		UPDATE ai_jobs j
		SET status = 'queued',
		    available_at = clock_timestamp(),
		    error_code = COALESCE(j.error_code, 'JOB_STALLED_RETRY'),
		    error_message = COALESCE(j.error_message, 'stalled job returned to queue for retry'),
		    updated_at = clock_timestamp()
		WHERE j.status = 'running'
		  AND j.attempts < j.max_attempts
		  AND j.available_at <= clock_timestamp()
		  AND j.updated_at < clock_timestamp() - ($1::bigint * interval '1 microsecond')
		  AND NOT EXISTS (
			SELECT 1
			FROM outbox_events e
			WHERE e.event_type = $2
			  AND e.aggregate_id = j.id
			  AND e.processed_at IS NULL
			  AND e.attempts < $3
		  )`, staleAfter.Microseconds(), AIJobEventType, maxOutboxAttempts)
	if err != nil {
		return 0, err
	}
	failTag, err := pool.Exec(ctx, `
		UPDATE ai_jobs j
		SET status = 'failed',
		    error_code = COALESCE(j.error_code, 'JOB_STALLED'),
		    error_message = COALESCE(j.error_message, 'translation job stalled without an active worker event; please retry'),
		    updated_at = clock_timestamp()
		WHERE j.status = 'running'
		  AND j.attempts >= j.max_attempts
		  AND j.available_at <= clock_timestamp()
		  AND j.updated_at < clock_timestamp() - ($1::bigint * interval '1 microsecond')
		  AND NOT EXISTS (
			SELECT 1
			FROM outbox_events e
			WHERE e.event_type = $2
			  AND e.aggregate_id = j.id
			  AND e.processed_at IS NULL
			  AND e.attempts < $3
		  )`, staleAfter.Microseconds(), AIJobEventType, maxOutboxAttempts)
	if err != nil {
		return int(requeueTag.RowsAffected()), err
	}
	requeued := int(requeueTag.RowsAffected())
	failed := int(failTag.RowsAffected())
	if (requeued > 0 || failed > 0) && logger != nil {
		logger.Warn("recovered stale ai_jobs", "requeued", requeued, "failed", failed, "staleAfter", staleAfter.String())
	}
	return requeued + failed, nil
}

// RunAIJobWatchdog periodically recovers orphaned/stalled ai_jobs until ctx ends.
func RunAIJobWatchdog(ctx context.Context, pool *pgxpool.Pool, staleAfter time.Duration, maxOutboxAttempts int, interval time.Duration, logger *slog.Logger) {
	RunJobWatchdogs(ctx, pool, staleAfter, 0, maxOutboxAttempts, interval, logger)
}

// RunJobWatchdogs periodically recovers stalled ai_jobs and (when buildStaleAfter > 0)
// orphaned publication_builds until ctx ends.
func RunJobWatchdogs(ctx context.Context, pool *pgxpool.Pool, aiStaleAfter, buildStaleAfter time.Duration, maxOutboxAttempts int, interval time.Duration, logger *slog.Logger) {
	if aiStaleAfter <= 0 {
		aiStaleAfter = DefaultAIJobStaleAfter
	}
	if interval <= 0 {
		interval = DefaultAIJobWatchdogInterval
	}
	runSweep := func() {
		if _, err := RecoverStaleAIJobs(ctx, pool, aiStaleAfter, maxOutboxAttempts, logger); err != nil && logger != nil && ctx.Err() == nil {
			logger.Warn("ai job watchdog failed", "error", err.Error())
		}
		if buildStaleAfter > 0 {
			if _, err := RecoverStalePublicationBuilds(ctx, pool, buildStaleAfter, maxOutboxAttempts, logger); err != nil && logger != nil && ctx.Err() == nil {
				logger.Warn("publication build watchdog failed", "error", err.Error())
			}
		}
	}
	runSweep()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			runSweep()
		}
	}
}

func isAIJobCancelled(ctx context.Context, db aiDB, jobID string, attempts int) (bool, error) {
	var status string
	var storedAttempts int
	err := db.QueryRow(ctx, `SELECT status, attempts FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &storedAttempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	// A different attempt owns the job: this worker lost its lease and must
	// stop before writing anything.
	if storedAttempts != attempts {
		return true, nil
	}
	return status == "cancelled", nil
}

func markAIJobFailed(ctx context.Context, db aiDB, jobID string, attempts int, code, msg string) error {
	tag, err := db.Exec(ctx, `
		UPDATE ai_jobs
		SET status = 'failed',
		    error_code = $3,
		    error_message = $4,
		    updated_at = clock_timestamp()
		WHERE id = $1 AND attempts = $2 AND status IN ('queued', 'running')`,
		jobID, attempts, truncateErrorMessage(code, 64), truncateErrorMessage(msg, 1000),
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errTransferFenced
	}
	return nil
}

func markAIJobFailedTx(ctx context.Context, tx pgx.Tx, jobID string, attempts int, code, msg string) error {
	tag, err := tx.Exec(ctx, `
		UPDATE ai_jobs
		SET status = 'failed',
		    error_code = $3,
		    error_message = $4,
		    updated_at = clock_timestamp()
		WHERE id = $1 AND attempts = $2 AND status IN ('queued', 'running')`,
		jobID, attempts, truncateErrorMessage(code, 64), truncateErrorMessage(msg, 1000),
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errTransferFenced
	}
	return nil
}

func finishDeadAIJob(ctx context.Context, tx pgx.Tx, event Event, logger *slog.Logger) error {
	if event.Type != AIJobEventType {
		return nil
	}
	if logger == nil {
		logger = slog.Default()
	}
	var payload aiJobOutboxPayload
	if err := json.Unmarshal(event.Payload, &payload); err != nil {
		logger.Warn("ai.job.v1 dead-letter payload unparseable; falling back to aggregate id",
			"eventId", event.ID, "error", err.Error())
	}
	jobID := strings.TrimSpace(payload.JobID)
	if jobID == "" {
		jobID = strings.TrimSpace(event.AggregateID)
	}
	if jobID == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `
		UPDATE ai_jobs
		SET status = 'failed',
		    error_code = COALESCE(error_code, 'JOB_INTERRUPTED'),
		    error_message = COALESCE(error_message, 'AI job exhausted delivery retries'),
		    updated_at = clock_timestamp()
		WHERE id = $1 AND status IN ('queued', 'running')`, jobID)
	return err
}

func classifyTranslationError(err error) (code string, msg string, retryable bool) {
	var uErr *ai.UpstreamError
	if errors.As(err, &uErr) {
		code = uErr.DiagnosticCode
		if code == "" {
			code = "AI_UNAVAILABLE"
		}
		msg = uErr.Message
		if msg == "" {
			msg = err.Error()
		}
		switch {
		case uErr.StatusCode == http.StatusTooManyRequests || uErr.StatusCode >= 500:
			return code, msg, true
		case code == "RATE_LIMITED" || code == "UPSTREAM_ERROR" || code == "TIMEOUT" ||
			code == "UNREACHABLE" || code == "READ_FAILED" || code == "STREAM_READ_FAILED" ||
			code == "INVALID_RESPONSE" || code == "INVALID_STREAM_PAYLOAD":
			return code, msg, true
		default:
			return code, msg, false
		}
	}
	return "TRANSLATION_FAILED", err.Error(), false
}

func truncateErrorMessage(s string, maxRunes int) string {
	trimmed := strings.TrimSpace(s)
	runes := []rune(trimmed)
	if len(runes) <= maxRunes {
		return trimmed
	}
	return string(runes[:maxRunes])
}

func elapsedMs(started time.Time) int {
	ms := int(time.Since(started).Milliseconds())
	if ms < 0 {
		return 0
	}
	return ms
}

func randomWorkerToken() string {
	var b [32]byte
	if _, err := io.ReadFull(rand.Reader, b[:]); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// persistTranslationCheckpoint stores the completed batch count, translated
// units so far, the source fingerprint and cumulative billed prompt tokens. The
// attempts predicate is the fencing token: a reclaiming worker's checkpoint is
// never overwritten.
func persistTranslationCheckpoint(
	ctx context.Context,
	pool *pgxpool.Pool,
	jobID string,
	attempts, completed int,
	translations map[string]string,
	billedPrompt int64,
	sourceFingerprint string,
	lease time.Duration,
) error {
	raw, err := json.Marshal(translateCheckpoint{
		CompletedBatches:  completed,
		Translations:      translations,
		SourceFingerprint: sourceFingerprint,
	})
	if err != nil {
		return err
	}
	tag, err := pool.Exec(ctx, `
		UPDATE ai_jobs
		SET checkpoint_payload = $2::jsonb,
		    billed_prompt_tokens = $3,
		    progress_current = $4,
		    available_at = clock_timestamp() + ($5::bigint * interval '1 microsecond'),
		    updated_at = clock_timestamp()
		WHERE id = $1 AND status = 'running' AND attempts = $6`,
		jobID, string(raw), billedPrompt, completed, lease.Microseconds(), attempts)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errTransferFenced
	}
	return nil
}
