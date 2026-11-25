package core

import (
	"context"
	"encoding/json"
	"errors"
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
	err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM documents WHERE id = $1`, docID).Scan(&projectID)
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
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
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
		WHERE document_id = $1 AND (locale = $2 OR lower(locale) = lower($2))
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
	var orgID string
	var projectID *string
	err := s.tx.QueryRow(s.ctx, `SELECT organization_id, project_id FROM ai_jobs WHERE id = $1`, jobID).Scan(&orgID, &projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if projectID == nil {
		return problem("NOT_FOUND"), nil
	}
	proj, _, reject, err := s.loadProject(*projectID, false)
	if reject != nil || err != nil {
		return reject, err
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

	var docRow documentRow
	if targetKind == "document_variant" {
		docRow, reject, err = s.loadDocument(targetID, true)
		if reject != nil || err != nil {
			return reject, err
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
	projRow, err := s.loadProjectAISettings(*projectID, orgID, false)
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
		WHERE document_id = $1 AND locale = $2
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
	if reject, err = s.validateInlineDocumentTargets(*projectID, preview.Body, "/body"); reject != nil || err != nil {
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
