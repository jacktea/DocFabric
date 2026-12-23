package worker

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
)

// P9-T013: Worker consumption for the two Phase 9 stage 2 job types. Both read
// only KDoc V1 body text / the stored normalized OpenAPI document, never an
// annotation table, and persist a staged result_payload without touching FAQs
// or Documents. Core's commit-* operations own the write.

type faqDraftsJobInput struct {
	SourceDocumentIDs  []string `json:"sourceDocumentIds"`
	Locale             string   `json:"locale"`
	Basis              string   `json:"basis"`
	MaxItems           int      `json:"maxItems"`
	DefaultCategoryIDs []string `json:"defaultCategoryIds"`
	Guidance           string   `json:"guidance"`
}

type apiGuideJobInput struct {
	Revision      int      `json:"revision"`
	TargetSpaceID string   `json:"targetSpaceId"`
	ParentNodeID  *string  `json:"parentNodeId"`
	Locale        string   `json:"locale"`
	OperationIDs  []string `json:"operationIds"`
	GuideStyle    string   `json:"guideStyle"`
	Guidance      string   `json:"guidance"`
}

func supportedAIJobType(jobType, targetKind string) bool {
	switch jobType {
	case "translate_variant":
		return targetKind == "document_variant"
	case "generate_faq_drafts":
		return targetKind == "project"
	case "generate_api_guide":
		return targetKind == "api_definition_revision"
	default:
		return false
	}
}

func executeGenerateFaqDraftsJob(
	ctx context.Context,
	pool *pgxpool.Pool,
	client *ai.Client,
	usageWriter ai.UsageWriter,
	cfg AIJobConfig,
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
	metrics := cfg.Metrics
	recordAIStatus := func(status string) {
		if metrics != nil {
			metrics.RecordAIJob(status)
		}
	}
	var input faqDraftsJobInput
	if err := json.Unmarshal(job.inputRaw, &input); err != nil ||
		len(input.SourceDocumentIDs) < 1 || len(input.SourceDocumentIDs) > ai.CrossEntityMaxSourceDocuments ||
		strings.TrimSpace(input.Locale) == "" {
		if err := markAIJobFailed(ctx, pool, jobID, job.attempts, "INVALID_JOB_INPUT", "malformed generate_faq_drafts job input"); err != nil {
			return err
		}
		recordAIStatus("failed")
		return nil
	}
	if input.Basis == "" {
		input.Basis = "working_copy"
	}
	if input.MaxItems <= 0 {
		input.MaxItems = ai.CrossEntityDefaultFaqItems
	}

	recordUsage := newCrossEntityUsageRecorder(job, usageWriter)
	failPermanent := func(code, msg, model string, usage ai.TokenUsage, latencyMs int) error {
		if err := markAIJobFailed(ctx, pool, jobID, job.attempts, code, msg); err != nil {
			return err
		}
		recordUsage(model, usage, latencyMs, ai.UsageStatusFailed, &code)
		recordAIStatus("failed")
		return nil
	}

	ep, epCode, epMsg, err := resolveWorkerChatEndpoint(ctx, pool, job.organizationID, *job.projectID, cfg)
	if err != nil {
		return err
	}
	if epCode != "" {
		return failPermanent(epCode, epMsg, ep.Model, ai.TokenUsage{}, 0)
	}
	documents, code, msg, err := loadFaqDraftSourceDocuments(ctx, pool, *job.projectID, input)
	if err != nil {
		return err
	}
	if code != "" {
		return failPermanent(code, msg, ep.Model, ai.TokenUsage{}, 0)
	}

	started := time.Now()
	result, cancelled, err := runCrossEntityChat(ctx, pool, jobID, job.attempts, lease, logger, func(callCtx context.Context) (ai.GenerateFaqDraftsResult, error) {
		return ai.GenerateFaqDraftsWithChat(callCtx, client, ep, ai.GenerateFaqDraftsInput{
			Locale:    input.Locale,
			MaxItems:  input.MaxItems,
			Guidance:  input.Guidance,
			Documents: documents,
		})
	})
	if cancelled {
		cancelCode := "JOB_CANCELLED"
		recordUsage(ep.Model, result.Usage, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
		recordAIStatus("cancelled")
		return nil
	}
	if err != nil {
		if ctx.Err() != nil {
			requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
			return err
		}
		return retryOrFailCrossEntity(ctx, pool, job, err, ep.Model, result.Usage, started, retryBase, inlineOutboxMode, logger, cfg.Metrics, recordUsage, failPermanent)
	}
	if len(result.Items) == 0 {
		return failPermanent("AI_NO_CANDIDATES", "the chat model returned no usable FAQ candidates", ep.Model, result.Usage, elapsedMs(started))
	}

	payload := map[string]any{
		"items":              result.Items,
		"warnings":           result.Warnings,
		"sourceDocumentIds":  input.SourceDocumentIDs,
		"locale":             input.Locale,
		"basis":              input.Basis,
		"defaultCategoryIds": input.DefaultCategoryIDs,
		"model":              result.Model,
	}
	if result.Model == "" {
		payload["model"] = ep.Model
	}
	applied, err := persistCrossEntityJobResult(ctx, pool, jobID, job.attempts, payload)
	if err != nil {
		if ctx.Err() != nil {
			requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
		}
		return err
	}
	if !applied {
		cancelCode := "JOB_CANCELLED"
		recordUsage(ep.Model, result.Usage, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
		recordAIStatus("cancelled")
		return nil
	}
	recordUsage(usedModelOr(result.Model, ep.Model), result.Usage, elapsedMs(started), ai.UsageStatusSucceeded, nil)
	recordAIStatus("succeeded")
	logger.Info("ai generate_faq_drafts completed",
		"jobId", jobID,
		"organizationId", job.organizationID,
		"projectId", derefStr(job.projectID),
		"sourceDocuments", len(documents),
		"items", len(result.Items),
		"warnings", len(result.Warnings),
		"model", usedModelOr(result.Model, ep.Model),
	)
	return nil
}

func executeGenerateApiGuideJob(
	ctx context.Context,
	pool *pgxpool.Pool,
	client *ai.Client,
	usageWriter ai.UsageWriter,
	cfg AIJobConfig,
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
	metrics := cfg.Metrics
	recordAIStatus := func(status string) {
		if metrics != nil {
			metrics.RecordAIJob(status)
		}
	}
	var input apiGuideJobInput
	if err := json.Unmarshal(job.inputRaw, &input); err != nil ||
		input.Revision < 1 || strings.TrimSpace(input.Locale) == "" || strings.TrimSpace(input.TargetSpaceID) == "" {
		if err := markAIJobFailed(ctx, pool, jobID, job.attempts, "INVALID_JOB_INPUT", "malformed generate_api_guide job input"); err != nil {
			return err
		}
		recordAIStatus("failed")
		return nil
	}
	if input.GuideStyle == "" {
		input.GuideStyle = "quickstart"
	}

	recordUsage := newCrossEntityUsageRecorder(job, usageWriter)
	failPermanent := func(code, msg, model string, usage ai.TokenUsage, latencyMs int) error {
		if err := markAIJobFailed(ctx, pool, jobID, job.attempts, code, msg); err != nil {
			return err
		}
		recordUsage(model, usage, latencyMs, ai.UsageStatusFailed, &code)
		recordAIStatus("failed")
		return nil
	}

	ep, epCode, epMsg, err := resolveWorkerChatEndpoint(ctx, pool, job.organizationID, *job.projectID, cfg)
	if err != nil {
		return err
	}
	if epCode != "" {
		return failPermanent(epCode, epMsg, ep.Model, ai.TokenUsage{}, 0)
	}
	source, code, msg, err := loadApiGuideSource(ctx, pool, job, input)
	if err != nil {
		return err
	}
	if code != "" {
		return failPermanent(code, msg, ep.Model, ai.TokenUsage{}, 0)
	}

	started := time.Now()
	result, cancelled, err := runCrossEntityChat(ctx, pool, jobID, job.attempts, lease, logger, func(callCtx context.Context) (ai.GenerateApiGuideResult, error) {
		return ai.GenerateApiGuideWithChat(callCtx, client, ep, ai.GenerateApiGuideInput{
			ApiDefinitionID: job.targetID,
			Revision:        input.Revision,
			ApiTitle:        source.apiName,
			ApiDescription:  source.apiDescription,
			Locale:          input.Locale,
			GuideStyle:      input.GuideStyle,
			Guidance:        input.Guidance,
			OperationIDs:    input.OperationIDs,
			Contract:        source.contract,
		})
	})
	if cancelled {
		cancelCode := "JOB_CANCELLED"
		recordUsage(ep.Model, result.Usage, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
		recordAIStatus("cancelled")
		return nil
	}
	if err != nil {
		if ctx.Err() != nil {
			requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
			return err
		}
		return retryOrFailCrossEntity(ctx, pool, job, err, ep.Model, result.Usage, started, retryBase, inlineOutboxMode, logger, cfg.Metrics, recordUsage, failPermanent)
	}

	payload := map[string]any{
		"apiDefinitionId":        job.targetID,
		"sourceRevision":         input.Revision,
		"targetSpaceId":          input.TargetSpaceID,
		"parentNodeId":           input.ParentNodeID,
		"locale":                 input.Locale,
		"guideStyle":             input.GuideStyle,
		"title":                  result.Title,
		"suggestedSlug":          result.SuggestedSlug,
		"body":                   result.Body,
		"warnings":               result.Warnings,
		"referencedOperationIds": result.ReferencedOperationIDs,
		"model":                  usedModelOr(result.Model, ep.Model),
	}
	applied, err := persistCrossEntityJobResult(ctx, pool, jobID, job.attempts, payload)
	if err != nil {
		if ctx.Err() != nil {
			requeueInterruptedAIJob(pool, jobID, job.attempts, logger)
		}
		return err
	}
	if !applied {
		cancelCode := "JOB_CANCELLED"
		recordUsage(ep.Model, result.Usage, elapsedMs(started), ai.UsageStatusCancelled, &cancelCode)
		recordAIStatus("cancelled")
		return nil
	}
	recordUsage(usedModelOr(result.Model, ep.Model), result.Usage, elapsedMs(started), ai.UsageStatusSucceeded, nil)
	recordAIStatus("succeeded")
	logger.Info("ai generate_api_guide completed",
		"jobId", jobID,
		"organizationId", job.organizationID,
		"projectId", derefStr(job.projectID),
		"apiDefinitionId", job.targetID,
		"revision", input.Revision,
		"referencedOperations", len(result.ReferencedOperationIDs),
		"warnings", len(result.Warnings),
		"model", usedModelOr(result.Model, ep.Model),
	)
	return nil
}

func newCrossEntityUsageRecorder(job aiJobRecord, usageWriter ai.UsageWriter) func(string, ai.TokenUsage, int, ai.UsageStatus, *string) {
	return func(model string, usage ai.TokenUsage, latencyMs int, status ai.UsageStatus, errCode *string) {
		if model == "" {
			model = "unconfigured"
		}
		recCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		ai.RecordBestEffort(recCtx, usageWriter, ai.UsageEvent{
			OrganizationID:   job.organizationID,
			ProjectID:        job.projectID,
			ActorUserID:      job.createdByUserID,
			Feature:          job.jobType,
			Model:            model,
			PromptTokens:     max(usage.PromptTokens, 0),
			CompletionTokens: max(usage.CompletionTokens, 0),
			LatencyMs:        max(latencyMs, 0),
			Status:           status,
			ErrorCode:        errCode,
			CreatedAt:        time.Now().UTC(),
		})
	}
}

func retryOrFailCrossEntity(
	ctx context.Context,
	pool *pgxpool.Pool,
	job aiJobRecord,
	callErr error,
	model string,
	usage ai.TokenUsage,
	started time.Time,
	retryBase time.Duration,
	inlineOutboxMode bool,
	logger *slog.Logger,
	metrics *WorkerMetrics,
	recordUsage func(string, ai.TokenUsage, int, ai.UsageStatus, *string),
	failPermanent func(string, string, string, ai.TokenUsage, int) error,
) error {
	errCode, errMsg, retryable := classifyTranslationError(callErr)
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
			job.id, errCode, truncateErrorMessage(errMsg, 1000), backoff.Microseconds(), job.attempts)
		if updErr != nil {
			return updErr
		}
		if tag.RowsAffected() == 0 {
			return errTransferFenced
		}
		if metrics != nil {
			metrics.RecordAIJob("retried")
		}
		if inlineOutboxMode {
			return callErr
		}
		logger.Warn("ai cross-entity job retry scheduled",
			"jobId", job.id, "jobType", job.jobType, "attempt", job.attempts,
			"maxAttempts", job.maxAttempts, "backoff", backoff.String(), "errorCode", errCode)
		return nil
	}
	return failPermanent(errCode, errMsg, model, usage, elapsedMs(started))
}

// persistCrossEntityJobResult stages the generated payload only while the job
// is still running; a cancelled job keeps its terminal state and no preview.
func persistCrossEntityJobResult(ctx context.Context, pool *pgxpool.Pool, jobID string, attempts int, payload map[string]any) (bool, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return false, err
	}
	tag, err := pool.Exec(ctx, `
		UPDATE ai_jobs
		SET status = 'succeeded',
		    result_payload = $2::jsonb,
		    applied_at = NULL,
		    progress_current = progress_total,
		    error_code = NULL,
		    error_message = NULL,
		    updated_at = clock_timestamp()
		WHERE id = $1 AND status = 'running' AND attempts = $3`, jobID, string(raw), attempts)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func usedModelOr(primary, fallback string) string {
	if strings.TrimSpace(primary) != "" {
		return primary
	}
	return fallback
}

// runCrossEntityChat executes one upstream AI call (a cross-entity Chat call or
// a translation batch) while polling for cancellation and extending the lease.
// Both are bound to `attempts`: a job that is cancelled, no longer running or
// taken over by another attempt aborts the in-flight HTTP request, and a worker
// that lost its lease never renews the new owner's.
func runCrossEntityChat[T any](
	ctx context.Context,
	pool *pgxpool.Pool,
	jobID string,
	attempts int,
	lease time.Duration,
	logger *slog.Logger,
	call func(context.Context) (T, error),
) (T, bool, error) {
	if logger == nil {
		logger = slog.Default()
	}
	callCtx, cancel := context.WithCancel(ctx)
	var cancelled atomic.Bool
	done := make(chan struct{})
	go func() {
		defer close(done)
		cancelTicker := time.NewTicker(aiJobCancelCheckInterval)
		heartbeatTicker := time.NewTicker(aiJobHeartbeatInterval)
		defer cancelTicker.Stop()
		defer heartbeatTicker.Stop()
		for {
			select {
			case <-callCtx.Done():
				return
			case <-cancelTicker.C:
				qCtx, qCancel := context.WithTimeout(callCtx, 2*time.Second)
				var status string
				var storedAttempts int
				err := pool.QueryRow(qCtx, `SELECT status, attempts FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &storedAttempts)
				qCancel()
				if errors.Is(err, pgx.ErrNoRows) || (err == nil && (status != "running" || storedAttempts != attempts)) {
					cancelled.Store(true)
					cancel()
					return
				}
			case <-heartbeatTicker.C:
				hCtx, hCancel := context.WithTimeout(callCtx, 2*time.Second)
				if _, err := pool.Exec(hCtx, `
					UPDATE ai_jobs
					SET available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond'),
					    updated_at = clock_timestamp()
					WHERE id = $1 AND status = 'running' AND attempts = $3`, jobID, lease.Microseconds(), attempts); err != nil {
					logger.Warn("ai job lease heartbeat renewal failed",
						"jobId", jobID, "error", err.Error())
				}
				hCancel()
			}
		}
	}()
	result, err := call(callCtx)
	cancel()
	<-done
	if cancelled.Load() {
		return result, true, nil
	}
	return result, false, err
}

// ---- source loading (KDoc body text only; zero annotation reads) ----

func loadFaqDraftSourceDocuments(ctx context.Context, db aiDB, projectID string, input faqDraftsJobInput) ([]ai.CrossEntitySourceDocument, string, string, error) {
	documents := make([]ai.CrossEntitySourceDocument, 0, len(input.SourceDocumentIDs))
	for _, docID := range input.SourceDocumentIDs {
		var projectLifecycle, spaceLifecycle, documentKind string
		var deletedAt *time.Time
		err := db.QueryRow(ctx, `
			SELECT p.lifecycle::text, s.lifecycle::text, d.document_kind, d.deleted_at
			FROM documents d
			JOIN projects p ON p.id = d.project_id
			JOIN spaces s ON s.id = d.space_id
			WHERE d.id = $1 AND d.project_id = $2`, docID, projectID,
		).Scan(&projectLifecycle, &spaceLifecycle, &documentKind, &deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "AI_SOURCE_SCOPE_INVALID", "a selected source document is unavailable", nil
		}
		if err != nil {
			return nil, "", "", err
		}
		if documentKind != "kdoc" {
			return nil, "DOCUMENT_KIND_NOT_SUPPORTED", "only kdoc documents can be used as FAQ draft sources", nil
		}
		if deletedAt != nil {
			return nil, "CONTENT_DELETED", "a selected source document was deleted", nil
		}
		if projectLifecycle == "archived" || spaceLifecycle == "archived" {
			return nil, "ARCHIVED", "the project or a source space is archived", nil
		}

		var variantLocale, editorialState string
		var approvedRevision *int
		var variantDeletedAt *time.Time
		err = db.QueryRow(ctx, `
			SELECT locale, editorial_state::text, approved_revision, deleted_at
			FROM document_variants
			WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
			ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
			LIMIT 1`, docID, input.Locale,
		).Scan(&variantLocale, &editorialState, &approvedRevision, &variantDeletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "AI_SOURCE_SCOPE_INVALID", "a selected source document has no target locale", nil
		}
		if err != nil {
			return nil, "", "", err
		}
		if variantDeletedAt != nil {
			return nil, "CONTENT_DELETED", "a selected source locale was deleted", nil
		}
		if editorialState == "archived" {
			return nil, "ARCHIVED", "a selected source locale is archived", nil
		}

		var title string
		var rawBody []byte
		if input.Basis == "approved_revision" {
			if approvedRevision == nil {
				return nil, "AI_SOURCE_SCOPE_INVALID", "a selected source locale has no approved revision", nil
			}
			err = db.QueryRow(ctx, `
				SELECT title, body FROM document_revisions
				WHERE document_id = $1 AND locale = $2 AND revision_no = $3`,
				docID, variantLocale, *approvedRevision,
			).Scan(&title, &rawBody)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, "AI_SOURCE_SCOPE_INVALID", "a selected source approved revision is unavailable", nil
			}
		} else {
			err = db.QueryRow(ctx, `
				SELECT title, body FROM document_working_copies
				WHERE document_id = $1 AND locale = $2`, docID, variantLocale,
			).Scan(&title, &rawBody)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, "AI_SOURCE_SCOPE_INVALID", "a selected source working copy is unavailable", nil
			}
		}
		if err != nil {
			return nil, "", "", err
		}
		var body map[string]any
		if err = json.Unmarshal(rawBody, &body); err != nil {
			return nil, "INVALID_SOURCE_KDOC", "a selected source body is not KDoc JSON", nil
		}
		documents = append(documents, ai.CrossEntitySourceDocument{
			DocumentID: docID,
			Title:      title,
			Locale:     variantLocale,
			Body:       body,
		})
	}
	return documents, "", "", nil
}

type apiGuideSource struct {
	apiName        string
	apiDescription string
	contract       *coreapi.ApiDefinitionContract
}

func loadApiGuideSource(ctx context.Context, db aiDB, job aiJobRecord, input apiGuideJobInput) (apiGuideSource, string, string, error) {
	var out apiGuideSource
	var projectID, apiLifecycle, projectLifecycle string
	var deletedAt *time.Time
	var document string
	err := db.QueryRow(ctx, `
		SELECT d.project_id, d.name, d.description, d.lifecycle::text, d.deleted_at,
		       p.lifecycle::text, r.document
		FROM api_definition_revisions r
		JOIN api_definitions d ON d.id = r.api_definition_id
		JOIN projects p ON p.id = d.project_id
		WHERE r.api_definition_id = $1 AND r.revision_no = $2`, job.targetID, input.Revision,
	).Scan(&projectID, &out.apiName, &out.apiDescription, &apiLifecycle, &deletedAt, &projectLifecycle, &document)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, "AI_SOURCE_SCOPE_INVALID", "the exact API revision is unavailable", nil
	}
	if err != nil {
		return out, "", "", err
	}
	if job.projectID == nil || projectID != *job.projectID {
		return out, "AI_SOURCE_SCOPE_INVALID", "the API revision moved outside the job project", nil
	}
	if deletedAt != nil || apiLifecycle == "archived" || projectLifecycle == "archived" {
		return out, "ARCHIVED", "the API definition or project is archived", nil
	}

	var spaceProject, spaceLifecycle string
	err = db.QueryRow(ctx, `SELECT project_id, lifecycle::text FROM spaces WHERE id = $1`, input.TargetSpaceID).
		Scan(&spaceProject, &spaceLifecycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, "AI_SOURCE_SCOPE_INVALID", "the target space is unavailable", nil
	}
	if err != nil {
		return out, "", "", err
	}
	if spaceProject != projectID || spaceLifecycle == "archived" {
		return out, "AI_SOURCE_SCOPE_INVALID", "the target space is unavailable", nil
	}

	contract, err := openapiimport.Contract(document)
	if err != nil {
		return out, "AI_SOURCE_SCOPE_INVALID", "the stored API revision cannot be normalized", nil
	}
	allowed := map[string]struct{}{}
	for _, operation := range contract.Operations {
		if operation.OperationId.IsNull() {
			continue
		}
		id, _ := operation.OperationId.Get()
		if id != "" {
			allowed[id] = struct{}{}
		}
	}
	for _, operationID := range input.OperationIDs {
		if _, ok := allowed[operationID]; !ok {
			return out, "AI_SOURCE_SCOPE_INVALID", "a requested operation does not exist in the exact revision", nil
		}
	}
	out.contract = contract
	return out, "", "", nil
}
