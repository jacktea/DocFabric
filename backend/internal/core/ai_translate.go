package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func (s *projectSession) translateDocumentVariant(docID string) (*projectResponse, error) {
	if !idPattern.MatchString(docID) {
		return invalid("/documentId"), nil
	}
	var projectID string
	err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM documents WHERE id = $1 AND deleted_at IS NULL`, docID).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	proj, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if proj.Lifecycle == "archived" || docRow.projectArchived || docRow.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	orgRow, err := s.loadOrgAISettings(proj.OrganizationId, false)
	if err != nil {
		return nil, err
	}
	projRow, err := s.loadProjectAISettings(projectID, proj.OrganizationId, false)
	if err != nil {
		return nil, err
	}
	if !orgRow.enabled || !projRow.authoringEnabled {
		return problem("AI_FEATURE_DISABLED"), nil
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)

	var existingID, existingTargetID, existingFP string
	err = s.tx.QueryRow(s.ctx, `
		SELECT id, target_id, COALESCE(input_payload->>'_requestFingerprint', '')
		FROM ai_jobs
		WHERE created_by_user_id = $1
		  AND job_type = 'translate_variant'
		  AND target_kind = 'document_variant'
		  AND input_payload->>'_idempotencyKey' = $2
		  AND created_at > clock_timestamp() - interval '24 hours'
		ORDER BY created_at DESC
		LIMIT 1`,
		s.principal, key,
	).Scan(&existingID, &existingTargetID, &existingFP)
	if err == nil {
		if existingTargetID != docID || existingFP != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		job, scanErr := scanAIJob(s.tx.QueryRow(s.ctx, selectAIJobCols+` WHERE id = $1`, existingID))
		if scanErr != nil {
			return nil, scanErr
		}
		return &projectResponse{status: http.StatusAccepted, body: job}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	for k := range body {
		if k != "sourceLocale" && k != "targetLocale" && k != "basis" {
			return invalid(""), nil
		}
	}
	rawSourceLocale, reject := parseRequiredLocale(body["sourceLocale"], "/sourceLocale")
	if reject != nil {
		return reject, nil
	}
	rawTargetLocale, reject := parseRequiredLocale(body["targetLocale"], "/targetLocale")
	if reject != nil {
		return reject, nil
	}
	basis := "working_copy"
	if rawBasis, hasBasis := body["basis"]; hasBasis {
		if rawBasis == nil || string(rawBasis) == "null" {
			return invalid("/basis"), nil
		}
		var parsedBasis string
		if json.Unmarshal(rawBasis, &parsedBasis) != nil || (parsedBasis != "working_copy" && parsedBasis != "approved_revision") {
			return invalid("/basis"), nil
		}
		basis = parsedBasis
	}
	if strings.EqualFold(rawSourceLocale, rawTargetLocale) {
		return invalid("/targetLocale"), nil
	}

	var srcLocale, srcState string
	var srcApprovedRev *int
	err = s.tx.QueryRow(s.ctx, `
		SELECT locale, editorial_state, approved_revision
		FROM document_variants
		WHERE document_id = $1 AND deleted_at IS NULL AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1`,
		docID, rawSourceLocale,
	).Scan(&srcLocale, &srcState, &srcApprovedRev)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("/sourceLocale"), nil
	}
	if err != nil {
		return nil, err
	}
	if srcState == "archived" {
		return problem("ARCHIVED"), nil
	}

	var srcTitle string
	var srcRawBody []byte
	if basis == "approved_revision" {
		if srcApprovedRev == nil {
			return invalid("/basis"), nil
		}
		err = s.tx.QueryRow(s.ctx, `
			SELECT title, body
			FROM document_revisions
			WHERE document_id = $1 AND locale = $2 AND revision_no = $3`,
			docID, srcLocale, *srcApprovedRev,
		).Scan(&srcTitle, &srcRawBody)
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("/basis"), nil
		}
	} else {
		err = s.tx.QueryRow(s.ctx, `
			SELECT title, body
			FROM document_working_copies
			WHERE document_id = $1 AND locale = $2`,
			docID, srcLocale,
		).Scan(&srcTitle, &srcRawBody)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
	}
	if err != nil {
		return nil, err
	}
	var srcBodyAny any
	if err = json.Unmarshal(srcRawBody, &srcBodyAny); err != nil {
		return nil, err
	}

	targetLocale := normalizeLocale(rawTargetLocale)
	var existingTargetLocale, targetState string
	err = s.tx.QueryRow(s.ctx, `
		SELECT locale, editorial_state
		FROM document_variants
		WHERE document_id = $1 AND deleted_at IS NULL AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1`,
		docID, rawTargetLocale,
	).Scan(&existingTargetLocale, &targetState)
	if err == nil {
		if targetState == "archived" {
			return problem("ARCHIVED"), nil
		}
		targetLocale = existingTargetLocale
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if strings.EqualFold(srcLocale, targetLocale) {
		return invalid("/targetLocale"), nil
	}

	// P9-T006 follow-up: a translated snippetRef stays byte-identical, but the
	// consumer-side save validates the exact revision against the consuming
	// Locale (ADR-018). Refuse to enqueue a job that can only produce a draft
	// the editor cannot save when the target Locale has no matching approved
	// revision.
	if reject, err = s.validateSnippetRefsAt(projectID, targetLocale, srcBodyAny, "/snippetRefs"); reject != nil || err != nil {
		return reject, err
	}

	rpmLimit := s.api.aiMaxRateLimitRPM()
	decision := s.api.aiLimiter.Allow("translate:"+projectID+":"+s.principal, rpmLimit)
	if !decision.Allowed {
		modelName := s.resolveChatModelLabel(orgRow)
		errCode := "AI_RATE_LIMITED"
		orgCopy := proj.OrganizationId
		projCopy := projectID
		actorCopy := s.principal
		usageWriter := s.api.aiUsage
		s.afterAbort = append(s.afterAbort, func() {
			recCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			ai.RecordBestEffort(recCtx, usageWriter, ai.UsageEvent{
				OrganizationID: orgCopy,
				ProjectID:      &projCopy,
				ActorUserID:    &actorCopy,
				Feature:        "translate_variant",
				Model:          modelName,
				Status:         ai.UsageStatusRateLimited,
				ErrorCode:      &errCode,
				CreatedAt:      time.Now().UTC(),
			})
		})
		return rateLimitedResponse(decision), nil
	}

	progressTotal := ai.CountTranslationBatches(srcBodyAny, srcTitle, ai.DefaultTranslateBatchSize)
	jobID := newEntityID("aij")
	inputPayload := map[string]any{
		"sourceLocale":        srcLocale,
		"targetLocale":        targetLocale,
		"basis":               basis,
		"_idempotencyKey":     key,
		"_requestFingerprint": fingerprint,
	}
	inputJSON, err := json.Marshal(inputPayload)
	if err != nil {
		return nil, err
	}

	createdJob, err := scanAIJob(s.tx.QueryRow(s.ctx, `
		INSERT INTO ai_jobs (
			id, organization_id, project_id, created_by_user_id,
			job_type, status, target_kind, target_id,
			input_payload, progress_current, progress_total,
			attempts, max_attempts, available_at, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4,
			'translate_variant', 'queued', 'document_variant', $5,
			$6::jsonb, 0, $7,
			0, 3, clock_timestamp(), clock_timestamp(), clock_timestamp()
		)
		RETURNING id, organization_id, project_id, created_by_user_id,
		          job_type, status, target_kind, target_id,
		          progress_current, progress_total, attempts, max_attempts,
		          input_payload, result_payload, error_code, error_message,
		          applied_at, created_at, updated_at`,
		jobID, proj.OrganizationId, projectID, s.principal, docID, string(inputJSON), progressTotal,
	))
	if err != nil {
		return nil, err
	}

	outboxPayload, err := json.Marshal(map[string]any{
		"jobId":          jobID,
		"jobType":        "translate_variant",
		"organizationId": proj.OrganizationId,
		"projectId":      projectID,
		"targetKind":     "document_variant",
		"targetId":       docID,
	})
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `
		INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at)
		VALUES ($1, $2, 'ai.job.v1', $3, $4::jsonb, clock_timestamp())`,
		newEntityID("evt"), projectID, jobID, string(outboxPayload),
	); err != nil {
		return nil, err
	}

	return &projectResponse{status: http.StatusAccepted, body: createdJob}, nil
}

func (s *projectSession) resolveChatModelLabel(orgRow orgAISettingsRow) string {
	if slot := decodeStoredAISlot(orgRow.chatRaw); slot != nil && slot.Model != "" {
		return slot.Model
	}
	if s.api.aiConfig.Chat.Model != "" {
		return s.api.aiConfig.Chat.Model
	}
	return "unconfigured"
}

func (s *projectSession) applyAiJob(jobID string) (*projectResponse, error) {
	if !idPattern.MatchString(jobID) {
		return invalid("/jobId"), nil
	}
	scopedProjectID, orgID, err := s.lockOrganizationThrough(`SELECT organization_id, project_id FROM ai_jobs WHERE id = $1 AND project_id IS NOT NULL`, jobID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	proj, _, reject, err := s.loadProject(scopedProjectID, false)
	if reject != nil || err != nil {
		return reject, err
	}

	var preTargetKind, preTargetID string
	err = s.tx.QueryRow(s.ctx, `SELECT target_kind, target_id FROM ai_jobs WHERE id = $1`, jobID).Scan(&preTargetKind, &preTargetID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	var docRow documentRow
	if preTargetKind == "document_variant" {
		docRow, reject, err = s.loadDocument(preTargetID, true)
		if reject != nil || err != nil {
			return reject, err
		}
	}

	var jobType, status, targetKind, targetID string
	var resultRaw []byte
	var appliedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `
		SELECT job_type, status, target_kind, target_id, result_payload, applied_at
		FROM ai_jobs
		WHERE id = $1
		FOR UPDATE`, jobID,
	).Scan(&jobType, &status, &targetKind, &targetID, &resultRaw, &appliedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	// Phase 9 stage 2 jobs own the dedicated commit-* endpoints. /apply stays
	// bound to translate_variant; OpenAPI 0.93.0 expresses that 409 conflict as
	// AiJobNotApplicableProblem (the spec's APPLY_AI_JOB_CONFLICT name is not a
	// declared problem code).
	if jobType == aiJobTypeGenerateFaqDrafts || jobType == aiJobTypeGenerateApiGuide {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}

	if targetKind == "document_variant" {
		if preTargetKind != "document_variant" || preTargetID != targetID {
			docRow, reject, err = s.loadDocument(targetID, true)
			if reject != nil || err != nil {
				return reject, err
			}
		}
		if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if proj.Lifecycle == "archived" || docRow.projectArchived || docRow.spaceArchived {
			return problem("ARCHIVED"), nil
		}
	} else {
		if !slices.Contains(actionsFor(string(proj.Authorization.Role)), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if proj.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}
	}

	orgRow, err := s.loadOrgAISettings(orgID, false)
	if err != nil {
		return nil, err
	}
	projRow, err := s.loadProjectAISettings(scopedProjectID, orgID, false)
	if err != nil {
		return nil, err
	}
	if !orgRow.enabled || !projRow.authoringEnabled {
		return problem("AI_FEATURE_DISABLED"), nil
	}

	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}

	hasExpected, expectedRev, reject := parseApplyAiJobRequest(s.wire.body)
	if reject != nil {
		return reject, nil
	}

	if targetKind != "document_variant" || jobType != "translate_variant" || status != "succeeded" || appliedAt != nil || len(resultRaw) == 0 || string(resultRaw) == "null" {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}

	var preview struct {
		TargetLocale string `json:"targetLocale"`
		Title        string `json:"title"`
		Body         any    `json:"body"`
	}
	if json.Unmarshal(resultRaw, &preview) != nil || !localePattern.MatchString(preview.TargetLocale) || strings.TrimSpace(preview.Title) == "" || preview.Body == nil {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}

	var variantState string
	err = s.tx.QueryRow(s.ctx, `
		SELECT editorial_state
		FROM document_variants
		WHERE document_id = $1 AND locale = $2 AND deleted_at IS NULL
		FOR UPDATE`, targetID, preview.TargetLocale,
	).Scan(&variantState)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	if err != nil {
		return nil, err
	}
	if variantState == "archived" {
		return problem("ARCHIVED"), nil
	}

	current, err := s.draftRepresentation(targetID, preview.TargetLocale, docRow.role())
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	if err != nil {
		return nil, err
	}
	currentETag := strconv.Quote(current.WorkingCopyVersion)

	comparable := true
	if hasExpected {
		comparable = expectedRev.IsNull() == current.ApprovedRevision.IsNull()
		if comparable && !expectedRev.IsNull() {
			exp, _ := expectedRev.Get()
			app, _ := current.ApprovedRevision.Get()
			comparable = exp == app
		}
	}
	if conditions[0] != currentETag || !comparable {
		conflictStatus := http.StatusConflict
		if conditions[0] != currentETag {
			conflictStatus = http.StatusPreconditionFailed
		}
		return s.draftConflict(current, expectedRev, comparable, conflictStatus)
	}

	if !s.validKDocForWrite(preview.Body) {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	if reject, err = s.validateInlineDocumentTargets(scopedProjectID, preview.Body, "/body"); reject != nil || err != nil {
		return reject, err
	}
	// P9-T006 follow-up: re-check exact Snippet approvals at apply time too.
	// A job may have been staged before the target-Locale revision was revoked;
	// never write a WorkingCopy the editor's own save path would reject.
	if reject, err = s.validateSnippetRefsAt(scopedProjectID, preview.TargetLocale, preview.Body, "/snippetRefs"); reject != nil || err != nil {
		return reject, err
	}

	bodyBytes, err := json.Marshal(preview.Body)
	if err != nil {
		return nil, err
	}

	// Applying staged translation uses standard draft-save Core event semantics.
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation', 'draft-save', true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `
		UPDATE document_working_copies
		SET version = $3, title = $4, body = $5, updated_at = clock_timestamp()
		WHERE document_id = $1 AND locale = $2`,
		targetID, preview.TargetLocale, randomSecretToken(), preview.Title, bodyBytes,
	); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version = $2 WHERE id = $1`, targetID, randomSecretToken()); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE ai_jobs SET applied_at = clock_timestamp(), updated_at = clock_timestamp() WHERE id = $1`, jobID); err != nil {
		return nil, err
	}

	updated, err := s.draftRepresentation(targetID, preview.TargetLocale, docRow.role())
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status: http.StatusOK,
		body:   updated,
		etag:   strconv.Quote(updated.WorkingCopyVersion),
	}, nil
}

func parseApplyAiJobRequest(body map[string]json.RawMessage) (hasExpected bool, expected nullable.Nullable[coreapi.NullableRevisionNumber], reject *projectResponse) {
	expected = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	for k := range body {
		if k != "expectedApprovedRevision" {
			return false, expected, invalid("")
		}
	}
	raw, ok := body["expectedApprovedRevision"]
	if !ok {
		return false, expected, nil
	}
	if string(raw) == "null" {
		return true, expected, nil
	}
	var number int64
	if json.Unmarshal(raw, &number) != nil || number < 1 || number > 9007199254740991 {
		return false, expected, invalid("/expectedApprovedRevision")
	}
	return true, nullable.NewNullableWithValue(int(number)), nil
}

type preparedTranslateStream struct {
	orgID        string
	projectID    string
	actorID      string
	documentID   string
	sourceLocale string
	targetLocale string
	basis        string
	srcTitle     string
	srcBody      any
	endpoint     ai.ResolvedEndpoint
}

func (a *API) streamTranslateDocumentVariantHTTP(ctx context.Context, w http.ResponseWriter, docID string, wire *projectWire) {
	if a.db == nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	prepared, reject, err := a.prepareTranslateVariantStream(ctx, docID, wire)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if reject != nil {
		_ = reject.write(w)
		return
	}

	plan, planErr := ai.ExtractKDocTranslationPlan(prepared.srcBody)
	if planErr != nil {
		_ = problem("VALIDATION_FAILED").write(w)
		return
	}
	batches := plan.BuildBatches(prepared.srcTitle, ai.DefaultTranslateBatchSize)

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	rc := http.NewResponseController(w)
	_ = rc.Flush()

	writeSSE := func(eventName string, payload any) error {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", eventName, encoded); err != nil {
			return err
		}
		_ = rc.Flush()
		return nil
	}

	recordStreamUsage := func(model string, usage ai.TokenUsage, latencyMs int, status ai.UsageStatus, errCode *string) {
		if model == "" {
			model = "unconfigured"
		}
		recCtx, cancel := context.WithTimeout(context.Background(), aiUsageRecordingTimeout)
		defer cancel()
		projCopy := prepared.projectID
		actorCopy := prepared.actorID
		ai.RecordBestEffort(recCtx, a.aiUsage, ai.UsageEvent{
			OrganizationID:   prepared.orgID,
			ProjectID:        &projCopy,
			ActorUserID:      &actorCopy,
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

	if len(batches) == 0 {
		_ = writeSSE("done", map[string]any{
			"finishReason": "stop",
			"title":        prepared.srcTitle,
			"body":         prepared.srcBody,
		})
		recordStreamUsage(prepared.endpoint.Model, ai.TokenUsage{}, 0, ai.UsageStatusSucceeded, nil)
		return
	}

	started := time.Now()
	totalBatches := len(batches)
	if err := writeSSE("delta", map[string]any{
		"text":            "",
		"progressCurrent": 0,
		"progressTotal":   totalBatches,
	}); err != nil {
		errCode := "CLIENT_CANCELLED"
		recordStreamUsage(prepared.endpoint.Model, ai.TokenUsage{}, 0, ai.UsageStatusCancelled, &errCode)
		return
	}
	allTranslations := make(map[string]string)
	var totalUsage ai.TokenUsage
	usedModel := prepared.endpoint.Model
	streamEmitter := plan.NewStreamEmitter()
	var writeErr error

	for idx, batch := range batches {
		if ctx.Err() != nil {
			errCode := "CLIENT_CANCELLED"
			recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusCancelled, &errCode)
			return
		}
		unitMap := make(map[string]ai.TranslationUnit, len(batch.Items))
		for _, item := range batch.Items {
			unitMap[item.ID] = item
		}

		res, batchErr := ai.TranslateBatchStreamWithChat(
			ctx,
			a.aiHTTPClient(),
			prepared.endpoint,
			prepared.sourceLocale,
			prepared.targetLocale,
			batch,
			func(unitID, delta string) error {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				if delta == "" {
					return nil
				}
				if unitID == "__title__" {
					if err := writeSSE("delta", map[string]any{
						"titleDelta":      delta,
						"progressCurrent": idx,
						"progressTotal":   totalBatches,
					}); err != nil {
						writeErr = err
						return err
					}
					return nil
				}
				if _, ok := unitMap[unitID]; !ok {
					return nil
				}
				textChunk := streamEmitter.EmitUnitDelta(unitID, delta)
				if textChunk == "" {
					return nil
				}
				if err := writeSSE("delta", map[string]any{
					"text":            textChunk,
					"progressCurrent": idx,
					"progressTotal":   totalBatches,
				}); err != nil {
					writeErr = err
					return err
				}
				return nil
			},
		)

		totalUsage.PromptTokens += res.Usage.PromptTokens
		totalUsage.CompletionTokens += res.Usage.CompletionTokens
		totalUsage.TotalTokens += res.Usage.TotalTokens
		if res.Model != "" {
			usedModel = res.Model
		}

		if ctx.Err() != nil || errors.Is(batchErr, context.Canceled) || writeErr != nil {
			errCode := "CLIENT_CANCELLED"
			recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusCancelled, &errCode)
			return
		}
		if batchErr != nil {
			diagCode := "AI_UNAVAILABLE"
			msg := "upstream AI provider unavailable"
			var uErr *ai.UpstreamError
			if errors.As(batchErr, &uErr) && uErr.DiagnosticCode != "" {
				diagCode = uErr.DiagnosticCode
				if uErr.Message != "" {
					msg = uErr.Message
				}
			}
			recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusFailed, &diagCode)
			_ = writeSSE("error", map[string]any{
				"code":    "AI_UNAVAILABLE",
				"message": msg,
				"status":  http.StatusServiceUnavailable,
			})
			return
		}

		for k, v := range res.Translations {
			allTranslations[k] = v
		}

		postBatchText := streamEmitter.FinishBatch(batch.Items, res.Translations)
		progressPayload := map[string]any{
			"text":            postBatchText,
			"progressCurrent": idx + 1,
			"progressTotal":   totalBatches,
		}
		if translatedTitle := strings.TrimSpace(res.Translations["__title__"]); translatedTitle != "" {
			progressPayload["title"] = translatedTitle
		}
		if err := writeSSE("delta", progressPayload); err != nil {
			errCode := "CLIENT_CANCELLED"
			recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusCancelled, &errCode)
			return
		}
	}

	if tail := streamEmitter.FlushRemaining(); tail != "" {
		if err := writeSSE("delta", map[string]any{
			"text":            tail,
			"progressCurrent": totalBatches,
			"progressTotal":   totalBatches,
		}); err != nil {
			errCode := "CLIENT_CANCELLED"
			recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusCancelled, &errCode)
			return
		}
	}

	finalTitle, finalBody, applyErr := plan.Apply(prepared.srcTitle, allTranslations)
	if applyErr != nil {
		errCode := "KDOC_VALIDATION_FAILED"
		recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusFailed, &errCode)
		_ = writeSSE("error", map[string]any{
			"code":    "AI_UNAVAILABLE",
			"message": "failed to validate translated content as KDoc V1",
			"status":  http.StatusServiceUnavailable,
		})
		return
	}

	if err := writeSSE("done", map[string]any{
		"finishReason": "stop",
		"title":        finalTitle,
		"body":         finalBody,
		"usage": map[string]any{
			"promptTokens":     totalUsage.PromptTokens,
			"completionTokens": totalUsage.CompletionTokens,
		},
	}); err != nil {
		errCode := "CLIENT_CANCELLED"
		recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusCancelled, &errCode)
		return
	}
	recordStreamUsage(usedModel, totalUsage, int(time.Since(started).Milliseconds()), ai.UsageStatusSucceeded, nil)
}

func (a *API) prepareTranslateVariantStream(ctx context.Context, docID string, wire *projectWire) (preparedTranslateStream, *projectResponse, error) {
	var out preparedTranslateStream
	if len(wire.request.URL.Query()) > 0 {
		return out, problem("MALFORMED_REQUEST"), nil
	}
	if !idPattern.MatchString(docID) {
		return out, invalid("/documentId"), nil
	}

	tx, err := a.db.Begin(ctx)
	if err != nil {
		return out, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if reject != nil || err != nil {
		return out, reject, err
	}
	if auth.Method != "bearer" {
		if rej := a.csrfReject(wire.request); rej != nil {
			return out, rej, nil
		}
	}
	if auth.MustChangePassword {
		return out, problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(auth, wire.request.Method); reject != nil {
		return out, reject, nil
	}

	var projectID string
	err = tx.QueryRow(ctx, `SELECT project_id FROM documents WHERE id = $1 AND deleted_at IS NULL`, docID).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return out, nil, err
	}

	s := &projectSession{
		ctx:       ctx,
		tx:        tx,
		principal: auth.UserID,
		auth:      auth,
		wire:      wire,
		api:       a,
	}

	proj, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return out, reject, err
	}
	docRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return out, reject, err
	}
	if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
		return out, problem("FORBIDDEN"), nil
	}
	if proj.Lifecycle == "archived" || docRow.projectArchived || docRow.spaceArchived {
		return out, problem("ARCHIVED"), nil
	}
	orgRow, err := s.loadOrgAISettings(proj.OrganizationId, false)
	if err != nil {
		return out, nil, err
	}
	projRow, err := s.loadProjectAISettings(projectID, proj.OrganizationId, false)
	if err != nil {
		return out, nil, err
	}
	if !orgRow.enabled || !projRow.authoringEnabled {
		return out, problem("AI_FEATURE_DISABLED"), nil
	}

	body := wire.body
	if len(body) == 0 {
		return out, invalid(""), nil
	}
	for k := range body {
		if k != "sourceLocale" && k != "targetLocale" && k != "basis" {
			return out, invalid(""), nil
		}
	}
	rawSourceLocale, reject := parseRequiredLocale(body["sourceLocale"], "/sourceLocale")
	if reject != nil {
		return out, reject, nil
	}
	rawTargetLocale, reject := parseRequiredLocale(body["targetLocale"], "/targetLocale")
	if reject != nil {
		return out, reject, nil
	}
	basis := "working_copy"
	if rawBasis, hasBasis := body["basis"]; hasBasis {
		if rawBasis == nil || string(rawBasis) == "null" {
			return out, invalid("/basis"), nil
		}
		var parsedBasis string
		if json.Unmarshal(rawBasis, &parsedBasis) != nil || (parsedBasis != "working_copy" && parsedBasis != "approved_revision") {
			return out, invalid("/basis"), nil
		}
		basis = parsedBasis
	}
	if strings.EqualFold(rawSourceLocale, rawTargetLocale) {
		return out, invalid("/targetLocale"), nil
	}

	var srcLocale, srcState string
	var srcApprovedRev *int
	err = tx.QueryRow(ctx, `
		SELECT locale, editorial_state, approved_revision
		FROM document_variants
		WHERE document_id = $1 AND deleted_at IS NULL AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1`,
		docID, rawSourceLocale,
	).Scan(&srcLocale, &srcState, &srcApprovedRev)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, invalid("/sourceLocale"), nil
	}
	if err != nil {
		return out, nil, err
	}
	if srcState == "archived" {
		return out, problem("ARCHIVED"), nil
	}

	var srcTitle string
	var srcRawBody []byte
	if basis == "approved_revision" {
		if srcApprovedRev == nil {
			return out, invalid("/basis"), nil
		}
		err = tx.QueryRow(ctx, `
			SELECT title, body
			FROM document_revisions
			WHERE document_id = $1 AND locale = $2 AND revision_no = $3`,
			docID, srcLocale, *srcApprovedRev,
		).Scan(&srcTitle, &srcRawBody)
		if errors.Is(err, pgx.ErrNoRows) {
			return out, invalid("/basis"), nil
		}
	} else {
		err = tx.QueryRow(ctx, `
			SELECT title, body
			FROM document_working_copies
			WHERE document_id = $1 AND locale = $2`,
			docID, srcLocale,
		).Scan(&srcTitle, &srcRawBody)
		if errors.Is(err, pgx.ErrNoRows) {
			return out, problem("NOT_FOUND"), nil
		}
	}
	if err != nil {
		return out, nil, err
	}
	var srcBodyAny any
	if err = json.Unmarshal(srcRawBody, &srcBodyAny); err != nil {
		return out, nil, err
	}

	targetLocale := normalizeLocale(rawTargetLocale)
	var existingTargetLocale, targetState string
	err = tx.QueryRow(ctx, `
		SELECT locale, editorial_state
		FROM document_variants
		WHERE document_id = $1 AND deleted_at IS NULL AND (locale = $2 OR lower(locale) = lower($2))
		ORDER BY (locale = $2) DESC, locale COLLATE "C" ASC
		LIMIT 1`,
		docID, rawTargetLocale,
	).Scan(&existingTargetLocale, &targetState)
	if err == nil {
		if targetState == "archived" {
			return out, problem("ARCHIVED"), nil
		}
		targetLocale = existingTargetLocale
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return out, nil, err
	}
	if strings.EqualFold(srcLocale, targetLocale) {
		return out, invalid("/targetLocale"), nil
	}

	// P9-T006 follow-up: same guard as the async enqueue path. A live stream
	// preview with a target-Locale-unapproved snippetRef would otherwise be
	// inserted into the editor and fail only on the next save.
	if reject, err = s.validateSnippetRefsAt(projectID, targetLocale, srcBodyAny, "/snippetRefs"); reject != nil || err != nil {
		return out, reject, err
	}

	orgCfg, err := a.buildOrgAIConfig(orgRow)
	if err != nil {
		return out, nil, err
	}
	ep, epErr := ai.ResolveCapability(orgCfg, a.aiConfig, ai.CapabilityChat, false)
	if epErr != nil && !errors.Is(epErr, ai.ErrProviderUnconfigured) {
		if errors.Is(epErr, ai.ErrOrganizationDisabled) {
			return out, problem("AI_FEATURE_DISABLED"), nil
		}
		return out, nil, epErr
	}

	rpmLimit := a.aiMaxRateLimitRPM()
	decision := a.aiLimiter.Allow("translate:"+projectID+":"+auth.UserID, rpmLimit)
	if !decision.Allowed {
		modelName := ep.Model
		if modelName == "" {
			modelName = s.resolveChatModelLabel(orgRow)
		}
		errCode := "AI_RATE_LIMITED"
		projCopy := projectID
		actorCopy := auth.UserID
		_ = tx.Rollback(ctx)
		ai.RecordBestEffort(context.Background(), a.aiUsage, ai.UsageEvent{
			OrganizationID: proj.OrganizationId,
			ProjectID:      &projCopy,
			ActorUserID:    &actorCopy,
			Feature:        "translate_variant",
			Model:          modelName,
			Status:         ai.UsageStatusRateLimited,
			ErrorCode:      &errCode,
			CreatedAt:      time.Now().UTC(),
		})
		return out, rateLimitedResponse(decision), nil
	}

	if ep.Source == ai.SourceUnconfigured || ep.BaseURL == "" || ep.Model == "" {
		return out, problem("AI_UNAVAILABLE"), nil
	}
	if _, err := ai.ValidateEndpointURLSSRF(ep.BaseURL, a.aiConfig.AllowLoopback, a.aiConfig.AllowPrivate); err != nil {
		return out, problem("AI_UNAVAILABLE"), nil
	}

	out = preparedTranslateStream{
		orgID:        proj.OrganizationId,
		projectID:    projectID,
		actorID:      auth.UserID,
		documentID:   docID,
		sourceLocale: srcLocale,
		targetLocale: targetLocale,
		basis:        basis,
		srcTitle:     srcTitle,
		srcBody:      srcBodyAny,
		endpoint:     ep,
	}
	return out, nil, nil
}
