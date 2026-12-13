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
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
)

// P9-T013: Phase 9 stage 2 cross-entity generation runtime (ADR-063).
// Four operations own enqueue and commit; generation itself stays in the
// Worker. Both commits lock ai_jobs FOR UPDATE, set applied_at once and replay
// a stored 201 for the same Idempotency-Key inside 24 hours.
const (
	opAiGenerateFaqDrafts = "ai-generate-faq-drafts"
	opAiCommitFaqDrafts   = "ai-commit-faq-drafts"
	opAiGenerateApiGuide  = "ai-generate-api-guide"
	opAiCommitApiGuide    = "ai-commit-api-guide"

	aiJobTypeGenerateFaqDrafts = "generate_faq_drafts"
	aiJobTypeGenerateApiGuide  = "generate_api_guide"

	aiJobTargetProject               = "project"
	aiJobTargetApiDefinitionRevision = "api_definition_revision"

	aiFaqDraftMaxItemsDefault = 6
	aiFaqDraftMaxItemsLimit   = 15
	aiFaqDraftMaxSources      = 5
	aiFaqDraftMaxCategories   = 100
	aiFaqQuestionMaxRunes     = 300
	aiFaqParagraphMaxRunes    = 5000
	aiFaqParagraphMaxCount    = 40
	aiGuideMaxOperations      = 30
	aiGuideMaxTitleRunes      = 200
	aiGuidanceMaxRunes        = 500
)

func (p *projectResponse) VisitGenerateProjectFaqDraftsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCommitAiFaqDraftsJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGenerateApiDefinitionGuideResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCommitAiApiGuideJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}

// GenerateProjectFaqDrafts enqueues generate_faq_drafts for 1..5 live source
// Documents of one Project. Any unreadable, cross-Project, archived or missing
// source (or missing approved revision) is one masked 422 without titles.
func (a *API) GenerateProjectFaqDrafts(ctx context.Context, r coreapi.GenerateProjectFaqDraftsRequestObject) (coreapi.GenerateProjectFaqDraftsResponseObject, error) {
	return a.projectOperation(ctx, opAiGenerateFaqDrafts, r.ProjectId, r)
}

// CommitAiFaqDraftsJob turns one succeeded generate_faq_drafts result into FAQ
// drafts. It creates no Revision, never submits review or publishes.
func (a *API) CommitAiFaqDraftsJob(ctx context.Context, r coreapi.CommitAiFaqDraftsJobRequestObject) (coreapi.CommitAiFaqDraftsJobResponseObject, error) {
	return a.projectOperation(ctx, opAiCommitFaqDrafts, r.JobId, r)
}

// GenerateApiDefinitionGuide enqueues generate_api_guide pinned to one exact
// ApiDefinitionRevision and one live, editable target Space.
func (a *API) GenerateApiDefinitionGuide(ctx context.Context, r coreapi.GenerateApiDefinitionGuideRequestObject) (coreapi.GenerateApiDefinitionGuideResponseObject, error) {
	return a.projectOperation(ctx, opAiGenerateApiGuide, r.ApiDefinitionId, r.Revision)
}

// CommitAiApiGuideJob creates a new Document draft from one succeeded
// generate_api_guide result. Existing drafts are never overwritten.
func (a *API) CommitAiApiGuideJob(ctx context.Context, r coreapi.CommitAiApiGuideJobRequestObject) (coreapi.CommitAiApiGuideJobResponseObject, error) {
	return a.projectOperation(ctx, opAiCommitApiGuide, r.JobId, r)
}

// ---- enqueue: 文档 -> FAQ 草稿 ----

func (s *projectSession) generateProjectFaqDrafts(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject, err := s.crossEntityAIAvailable(p.OrganizationId, projectID); reject != nil || err != nil {
		return reject, err
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	replay, err := s.replayCrossEntityJob(aiJobTypeGenerateFaqDrafts, aiJobTargetProject, projectID, key, fingerprint)
	if err != nil || replay != nil {
		return replay, err
	}

	body := s.wire.body
	for k := range body {
		switch k {
		case "sourceDocumentIds", "locale", "basis", "maxItems", "defaultCategoryIds", "guidance":
		default:
			return invalid(""), nil
		}
	}
	sourceIDs, reject := crossEntityIDList(body["sourceDocumentIds"], "/sourceDocumentIds", 1, aiFaqDraftMaxSources)
	if reject != nil {
		return reject, nil
	}
	rawLocale, reject := parseRequiredLocale(body["locale"], "/locale")
	if reject != nil {
		return reject, nil
	}
	basis, reject := crossEntityBasis(body["basis"])
	if reject != nil {
		return reject, nil
	}
	maxItems, reject := crossEntityFaqMaxItems(body["maxItems"])
	if reject != nil {
		return reject, nil
	}
	guidance, reject := crossEntityGuidance(body["guidance"])
	if reject != nil {
		return reject, nil
	}
	categoryIDs, reject := crossEntityOptionalIDList(body["defaultCategoryIds"], "/defaultCategoryIds", aiFaqDraftMaxCategories)
	if reject != nil {
		return reject, nil
	}
	locale := normalizeLocale(rawLocale)

	if reject, err = s.validateFaqSourceDocuments(projectID, sourceIDs, locale, basis); reject != nil || err != nil {
		return reject, err
	}
	if reject, err = s.validateActiveFaqCategories(projectID, categoryIDs, "/defaultCategoryIds"); reject != nil || err != nil {
		return reject, err
	}

	inputPayload := map[string]any{
		"sourceDocumentIds":   sourceIDs,
		"locale":              locale,
		"basis":               basis,
		"maxItems":            maxItems,
		"defaultCategoryIds":  categoryIDs,
		"_idempotencyKey":     key,
		"_requestFingerprint": fingerprint,
	}
	if guidance != "" {
		inputPayload["guidance"] = guidance
	}
	return s.insertCrossEntityJob(p, projectID, aiJobTypeGenerateFaqDrafts, aiJobTargetProject, projectID, inputPayload)
}

// validateFaqSourceDocuments re-checks every selected source under the acting
// principal. Every failure is the same masked 422 with no title, count or
// existence disclosure.
func (s *projectSession) validateFaqSourceDocuments(projectID string, sourceIDs []string, locale, basis string) (*projectResponse, error) {
	for _, docID := range sourceIDs {
		row, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+` WHERE d.id=$1 AND d.project_id=$3 AND d.deleted_at IS NULL FOR SHARE OF d`, docID, s.principal, projectID))
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("AI_SOURCE_SCOPE_INVALID"), nil
		}
		if err != nil {
			return nil, err
		}
		if !slices.Contains(actionsFor(row.role()), coreapi.PermissionAction("read")) {
			return problem("AI_SOURCE_SCOPE_INVALID"), nil
		}
		if row.projectArchived || row.spaceArchived {
			return problem("AI_SOURCE_SCOPE_INVALID"), nil
		}
		var variantLocale, editorialState string
		var approvedRevision *int
		var deletedAt *time.Time
		err = s.tx.QueryRow(s.ctx, `
			SELECT locale, editorial_state::text, approved_revision, deleted_at
			FROM document_variants
			WHERE document_id=$1 AND (locale=$2 OR lower(locale)=lower($2))
			ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC
			LIMIT 1
			FOR SHARE`, docID, locale,
		).Scan(&variantLocale, &editorialState, &approvedRevision, &deletedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("AI_SOURCE_SCOPE_INVALID"), nil
		}
		if err != nil {
			return nil, err
		}
		if deletedAt != nil || editorialState == "archived" {
			return problem("AI_SOURCE_SCOPE_INVALID"), nil
		}
		if basis == "approved_revision" {
			if approvedRevision == nil {
				return problem("AI_SOURCE_SCOPE_INVALID"), nil
			}
			var exists bool
			if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3)`,
				docID, variantLocale, *approvedRevision).Scan(&exists); err != nil {
				return nil, err
			}
			if !exists {
				return problem("AI_SOURCE_SCOPE_INVALID"), nil
			}
		} else {
			var exists bool
			if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM document_working_copies WHERE document_id=$1 AND locale=$2)`,
				docID, variantLocale).Scan(&exists); err != nil {
				return nil, err
			}
			if !exists {
				return problem("AI_SOURCE_SCOPE_INVALID"), nil
			}
		}
	}
	return nil, nil
}

// ---- enqueue: OpenAPI -> 入门指南 ----

func (s *projectSession) generateApiDefinitionGuide(apiDefinitionID string, revision int) (*projectResponse, error) {
	if !idPattern.MatchString(apiDefinitionID) {
		return invalid("/apiDefinitionId"), nil
	}
	var projectID, apiName, apiDescription, lifecycle string
	var deletedAt *time.Time
	err := s.tx.QueryRow(s.ctx, `
		SELECT project_id, name, description, lifecycle::text, deleted_at
		FROM api_definitions WHERE id=$1`, apiDefinitionID,
	).Scan(&projectID, &apiName, &apiDescription, &lifecycle, &deletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if deletedAt != nil {
		return problem("NOT_FOUND"), nil
	}
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !apiDefinitionAction(string(p.Authorization.Role), "read") {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject, err := s.crossEntityAIAvailable(p.OrganizationId, projectID); reject != nil || err != nil {
		return reject, err
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	replay, err := s.replayCrossEntityJob(aiJobTypeGenerateApiGuide, aiJobTargetApiDefinitionRevision, apiDefinitionID, key, fingerprint)
	if err != nil || replay != nil {
		return replay, err
	}

	if revision < 1 || revision > 9007199254740991 {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	body := s.wire.body
	for k := range body {
		switch k {
		case "targetSpaceId", "parentNodeId", "locale", "operationIds", "guideStyle", "guidance":
		default:
			return invalid(""), nil
		}
	}
	rawLocale, reject := parseRequiredLocale(body["locale"], "/locale")
	if reject != nil {
		return reject, nil
	}
	locale := normalizeLocale(rawLocale)
	targetSpaceID, reject := crossEntityRequiredID(body["targetSpaceId"], "/targetSpaceId")
	if reject != nil {
		return reject, nil
	}
	parentNodeID, reject := parseOptionalParentNodeID(body["parentNodeId"])
	if reject != nil {
		return reject, nil
	}
	operationIDs, reject := crossEntityOperationIDs(body["operationIds"])
	if reject != nil {
		return reject, nil
	}
	guideStyle, reject := crossEntityGuideStyle(body["guideStyle"])
	if reject != nil {
		return reject, nil
	}
	guidance, reject := crossEntityGuidance(body["guidance"])
	if reject != nil {
		return reject, nil
	}

	contract, reject, err := s.loadExactApiContract(apiDefinitionID, revision)
	if reject != nil || err != nil {
		return reject, err
	}
	if len(operationIDs) > 0 {
		allowed := crossEntityContractOperationIDs(contract)
		for _, operationID := range operationIDs {
			if _, ok := allowed[operationID]; !ok {
				return problem("AI_SOURCE_SCOPE_INVALID"), nil
			}
		}
	}
	if reject, err = s.validateGuideTargetSpace(projectID, targetSpaceID, parentNodeID); reject != nil || err != nil {
		return reject, err
	}

	inputPayload := map[string]any{
		"revision":            revision,
		"targetSpaceId":       targetSpaceID,
		"locale":              locale,
		"operationIds":        operationIDs,
		"guideStyle":          guideStyle,
		"apiName":             apiName,
		"apiDescription":      apiDescription,
		"_idempotencyKey":     key,
		"_requestFingerprint": fingerprint,
	}
	if parentNodeID != nil {
		inputPayload["parentNodeId"] = *parentNodeID
	} else {
		inputPayload["parentNodeId"] = nil
	}
	if guidance != "" {
		inputPayload["guidance"] = guidance
	}
	return s.insertCrossEntityJob(p, projectID, aiJobTypeGenerateApiGuide, aiJobTargetApiDefinitionRevision, apiDefinitionID, inputPayload)
}

func (s *projectSession) loadExactApiContract(apiDefinitionID string, revision int) (*coreapi.ApiDefinitionContract, *projectResponse, error) {
	var document string
	err := s.tx.QueryRow(s.ctx, `
		SELECT document FROM api_definition_revisions
		WHERE api_definition_id=$1 AND revision_no=$2`, apiDefinitionID, revision,
	).Scan(&document)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	contract, err := openapiimport.Contract(document)
	if err != nil {
		return nil, problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	contract.ApiDefinitionId = coreapi.Id(apiDefinitionID)
	contract.Revision = coreapi.RevisionNumber(revision)
	return contract, nil, nil
}

func crossEntityContractOperationIDs(contract *coreapi.ApiDefinitionContract) map[string]struct{} {
	allowed := map[string]struct{}{}
	if contract == nil {
		return allowed
	}
	for _, operation := range contract.Operations {
		if operation.OperationId.IsNull() {
			continue
		}
		id, _ := operation.OperationId.Get()
		if id != "" {
			allowed[id] = struct{}{}
		}
	}
	return allowed
}

// validateGuideTargetSpace masks a missing, cross-Project, archived or
// non-editable Space, and an invalid parent node, as one 422 so a probe cannot
// distinguish them.
func (s *projectSession) validateGuideTargetSpace(projectID, spaceID string, parentNodeID *string) (*projectResponse, error) {
	var spaceProject, spaceLifecycle string
	err := s.tx.QueryRow(s.ctx, `
		SELECT project_id, lifecycle::text FROM spaces WHERE id=$1 FOR SHARE`, spaceID,
	).Scan(&spaceProject, &spaceLifecycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	if err != nil {
		return nil, err
	}
	if spaceProject != projectID || spaceLifecycle == "archived" {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	space, reject, err := s.loadSpace(spaceID, projectID, false)
	if reject != nil {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	if err != nil {
		return nil, err
	}
	if !slices.Contains(actionsFor(space.role), coreapi.PermissionAction("edit")) {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	if parentNodeID != nil {
		if reject, err := s.validateTargetParent(spaceID, "", "document", parentNodeID, 1); reject != nil || err != nil {
			if reject != nil {
				return problem("AI_SOURCE_SCOPE_INVALID"), nil
			}
			return nil, err
		}
	}
	return nil, nil
}

// ---- shared enqueue helpers ----

func (s *projectSession) crossEntityAIAvailable(orgID, projectID string) (*projectResponse, error) {
	orgRow, err := s.loadOrgAISettings(orgID, false)
	if err != nil {
		return nil, err
	}
	projRow, err := s.loadProjectAISettings(projectID, orgID, false)
	if err != nil {
		return nil, err
	}
	if !orgRow.enabled || !projRow.authoringEnabled {
		// Contract 0.93.0 declares 403 for a disabled AI toggle on all AI
		// operations (the frozen spec's 409 wording predates the contract).
		return problem("AI_FEATURE_DISABLED"), nil
	}
	return nil, nil
}

func (s *projectSession) replayCrossEntityJob(jobType, targetKind, targetID, key, fingerprint string) (*projectResponse, error) {
	var existingID, existingTargetID, existingFingerprint string
	err := s.tx.QueryRow(s.ctx, `
		SELECT id, target_id, COALESCE(input_payload->>'_requestFingerprint','')
		FROM ai_jobs
		WHERE created_by_user_id=$1
		  AND job_type=$2
		  AND target_kind=$3
		  AND input_payload->>'_idempotencyKey'=$4
		  AND created_at > clock_timestamp() - interval '24 hours'
		ORDER BY created_at DESC
		LIMIT 1`,
		s.principal, jobType, targetKind, key,
	).Scan(&existingID, &existingTargetID, &existingFingerprint)
	if err == nil {
		if existingTargetID != targetID || existingFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		job, scanErr := scanAIJob(s.tx.QueryRow(s.ctx, selectAIJobCols+` WHERE id=$1`, existingID))
		if scanErr != nil {
			return nil, scanErr
		}
		return &projectResponse{status: http.StatusAccepted, body: job}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	return nil, nil
}

func (s *projectSession) insertCrossEntityJob(p coreapi.Project, projectID, jobType, targetKind, targetID string, input map[string]any) (*projectResponse, error) {
	inputJSON, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	jobID := newEntityID("aij")
	job, err := scanAIJob(s.tx.QueryRow(s.ctx, `
		INSERT INTO ai_jobs (
			id, organization_id, project_id, created_by_user_id,
			job_type, status, target_kind, target_id,
			input_payload, progress_current, progress_total,
			attempts, max_attempts, available_at, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4,
			$5, 'queued', $6, $7,
			$8::jsonb, 0, 1,
			0, 3, clock_timestamp(), clock_timestamp(), clock_timestamp()
		)
		RETURNING id, organization_id, project_id, created_by_user_id,
		          job_type, status, target_kind, target_id,
		          progress_current, progress_total, attempts, max_attempts,
		          input_payload, result_payload, error_code, error_message,
		          applied_at, created_at, updated_at`,
		jobID, p.OrganizationId, projectID, s.principal, jobType, targetKind, targetID, string(inputJSON),
	))
	if err != nil {
		return nil, err
	}
	outboxPayload, err := json.Marshal(map[string]any{
		"jobId":          jobID,
		"jobType":        jobType,
		"organizationId": p.OrganizationId,
		"projectId":      projectID,
		"targetKind":     targetKind,
		"targetId":       targetID,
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
	return &projectResponse{status: http.StatusAccepted, body: job}, nil
}

// ---- commit: FAQ drafts ----

type commitFaqItem struct {
	draftKey      string
	question      string
	answer        map[string]any
	categoryIDs   []string
	audience      string
	sourceDocIDs  []string
	workingCopyID string
}

type crossEntityCommitReplay struct {
	IdempotencyKey     string          `json:"idempotencyKey"`
	RequestFingerprint string          `json:"requestFingerprint"`
	Response           json.RawMessage `json:"response"`
}

func (s *projectSession) commitAiFaqDraftsJob(jobID string) (*projectResponse, error) {
	if !idPattern.MatchString(jobID) {
		return invalid("/jobId"), nil
	}
	scopedProjectID, _, err := s.lockOrganizationThrough(`SELECT organization_id, project_id FROM ai_jobs WHERE id=$1 AND project_id IS NOT NULL`, jobID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	p, _, reject, err := s.loadProject(scopedProjectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	var orgID string
	var projectID *string
	var jobType, status, targetKind, targetID string
	var inputRaw, resultRaw []byte
	var appliedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `
		SELECT organization_id, project_id, job_type, status, target_kind, target_id,
		       input_payload, result_payload, applied_at
		FROM ai_jobs WHERE id=$1 FOR UPDATE`, jobID,
	).Scan(&orgID, &projectID, &jobType, &status, &targetKind, &targetID, &inputRaw, &resultRaw, &appliedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if projectID == nil || *projectID != p.ProjectId {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject, err := s.crossEntityAIAvailable(orgID, *projectID); reject != nil || err != nil {
		return reject, err
	}
	if jobType != aiJobTypeGenerateFaqDrafts || targetKind != aiJobTargetProject || targetID != *projectID || status != "succeeded" || len(resultRaw) == 0 || string(resultRaw) == "null" {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	if appliedAt != nil {
		return s.replayCommittedCrossEntityJob(jobID, resultRaw, key, fingerprint)
	}

	body := s.wire.body
	for k := range body {
		if k != "items" && k != "linkSourceDocuments" {
			return invalid(""), nil
		}
	}
	itemRaws, reject := crossEntityRawArray(body["items"], "/items", 1, aiFaqDraftMaxItemsLimit)
	if reject != nil {
		return reject, nil
	}
	linkSources := true
	if raw, ok := body["linkSourceDocuments"]; ok && string(raw) != "null" {
		if json.Unmarshal(raw, &linkSources) != nil {
			return invalid("/linkSourceDocuments"), nil
		}
	}

	var input struct {
		SourceDocumentIDs  []string `json:"sourceDocumentIds"`
		Locale             string   `json:"locale"`
		Basis              string   `json:"basis"`
		DefaultCategoryIDs []string `json:"defaultCategoryIds"`
	}
	if err = json.Unmarshal(inputRaw, &input); err != nil {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	if len(input.SourceDocumentIDs) < 1 || len(input.SourceDocumentIDs) > aiFaqDraftMaxSources ||
		!localePattern.MatchString(input.Locale) || (input.Basis != "working_copy" && input.Basis != "approved_revision") {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	var staged struct {
		Items []struct {
			DraftKey                   string   `json:"draftKey"`
			SuggestedSourceDocumentIDs []string `json:"suggestedSourceDocumentIds"`
		} `json:"items"`
	}
	if err = json.Unmarshal(resultRaw, &staged); err != nil || len(staged.Items) == 0 {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	stagedSources := map[string][]string{}
	for _, item := range staged.Items {
		stagedSources[item.DraftKey] = item.SuggestedSourceDocumentIDs
	}

	// Revalidate the enqueue-time scope: live read access, live locale variant
	// and the approved revision when that basis was requested.
	if reject, err = s.validateFaqSourceDocuments(*projectID, input.SourceDocumentIDs, input.Locale, input.Basis); reject != nil || err != nil {
		return reject, err
	}
	if reject, err = s.validateActiveFaqCategories(*projectID, input.DefaultCategoryIDs, "/items"); reject != nil || err != nil {
		return reject, err
	}

	sourceSet := map[string]bool{}
	for _, id := range input.SourceDocumentIDs {
		sourceSet[id] = true
	}
	items := make([]commitFaqItem, 0, len(itemRaws))
	seenDraftKeys := map[string]bool{}
	for idx, raw := range itemRaws {
		item, reject := crossEntityParseCommitFaqItem(raw, idx, stagedSources, sourceSet, input.SourceDocumentIDs)
		if reject != nil {
			return reject, nil
		}
		if seenDraftKeys[item.draftKey] {
			return invalid(fmt.Sprintf("/items/%d/draftKey", idx)), nil
		}
		seenDraftKeys[item.draftKey] = true
		items = append(items, item)
	}

	result := coreapi.CommitAiFaqDraftsResult{
		JobId: coreapi.Id(jobID),
		Items: []coreapi.CommitAiFaqDraftResultItem{},
	}
	for itemIdx, item := range items {
		faqID := newEntityID("faq")
		answer := item.answer
		if linkSources && len(item.sourceDocIDs) > 0 {
			linked := make([]ai.FaqLinkedDocument, 0, len(item.sourceDocIDs))
			for _, docID := range item.sourceDocIDs {
				title, titleErr := s.crossEntitySourceTitle(docID, input.Locale)
				if titleErr != nil {
					return nil, titleErr
				}
				linked = append(linked, ai.FaqLinkedDocument{DocumentID: docID, Title: title})
			}
			answer, err = ai.AppendDocumentLinksToFaqKdoc(answer, linked)
			if err != nil {
				return nil, err
			}
		}
		if !s.validKDocForWrite(answer) {
			return invalid(fmt.Sprintf("/items/%d/answerKdoc", itemIdx)), nil
		}
		if reject, err = s.validateFaqAnswerRefs(*projectID, input.Locale, answer); reject != nil || err != nil {
			return reject, err
		}
		answerJSON, err := json.Marshal(answer)
		if err != nil {
			return nil, err
		}
		version := randomSecretToken()
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO faqs(id,project_id,metadata_version) VALUES($1,$2,$3)`,
			faqID, *projectID, randomSecretToken()); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_variants(faq_id,locale) VALUES($1,$2)`, faqID, input.Locale); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `
			INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
			VALUES($1,$2,$3,$4,$5,$6)`,
			faqID, input.Locale, version, item.question, item.audience, answerJSON); err != nil {
			return nil, err
		}
		for _, categoryID := range item.categoryIDs {
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_category_assignments(faq_id,category_id) VALUES($1,$2)`,
				faqID, categoryID); err != nil {
				return nil, err
			}
		}
		versionToken := coreapi.VersionToken(version)
		result.Items = append(result.Items, coreapi.CommitAiFaqDraftResultItem{
			FaqId:              coreapi.Id(faqID),
			Locale:             coreapi.Locale(input.Locale),
			Question:           item.question,
			Audience:           coreapi.Audience(item.audience),
			EditorialState:     coreapi.EditorialState("draft"),
			WorkingCopyVersion: &versionToken,
		})
	}

	responseJSON, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	if reject, err = s.rememberCrossEntityCommit(jobID, key, fingerprint, responseJSON); reject != nil || err != nil {
		return reject, err
	}
	response := &projectResponse{status: http.StatusCreated, body: result}
	return response, nil
}

func crossEntityParseCommitFaqItem(
	raw json.RawMessage,
	idx int,
	stagedSources map[string][]string,
	sourceSet map[string]bool,
	jobSources []string,
) (commitFaqItem, *projectResponse) {
	var item commitFaqItem
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return item, invalid(fmt.Sprintf("/items/%d", idx))
	}
	for k := range fields {
		switch k {
		case "draftKey", "question", "answerKdoc", "answerParagraphs", "categoryIds", "audience":
		default:
			return item, invalid(fmt.Sprintf("/items/%d", idx))
		}
	}
	rawKey, ok := fields["draftKey"]
	if !ok {
		return item, invalid(fmt.Sprintf("/items/%d/draftKey", idx))
	}
	if json.Unmarshal(rawKey, &item.draftKey) != nil {
		return item, invalid(fmt.Sprintf("/items/%d/draftKey", idx))
	}
	item.draftKey = strings.TrimSpace(item.draftKey)
	if item.draftKey == "" || utf8.RuneCountInString(item.draftKey) > 64 {
		return item, invalid(fmt.Sprintf("/items/%d/draftKey", idx))
	}
	suggested, staged := stagedSources[item.draftKey]
	if !staged {
		return item, invalid(fmt.Sprintf("/items/%d/draftKey", idx))
	}
	rawQuestion, ok := fields["question"]
	if !ok {
		return item, invalid(fmt.Sprintf("/items/%d/question", idx))
	}
	if json.Unmarshal(rawQuestion, &item.question) != nil {
		return item, invalid(fmt.Sprintf("/items/%d/question", idx))
	}
	item.question = strings.TrimSpace(item.question)
	if item.question == "" || utf8.RuneCountInString(item.question) > aiFaqQuestionMaxRunes {
		return item, invalid(fmt.Sprintf("/items/%d/question", idx))
	}

	rawKdoc, hasKdoc := fields["answerKdoc"]
	rawParagraphs, hasParagraphs := fields["answerParagraphs"]
	switch {
	case hasKdoc && string(rawKdoc) != "null":
		var body map[string]any
		if json.Unmarshal(rawKdoc, &body) != nil || len(body) == 0 {
			return item, invalid(fmt.Sprintf("/items/%d/answerKdoc", idx))
		}
		item.answer = body
	case hasParagraphs && string(rawParagraphs) != "null":
		var paragraphs []string
		if json.Unmarshal(rawParagraphs, &paragraphs) != nil || len(paragraphs) < 1 || len(paragraphs) > aiFaqParagraphMaxCount {
			return item, invalid(fmt.Sprintf("/items/%d/answerParagraphs", idx))
		}
		for _, paragraph := range paragraphs {
			if strings.TrimSpace(paragraph) == "" || utf8.RuneCountInString(paragraph) > aiFaqParagraphMaxRunes {
				return item, invalid(fmt.Sprintf("/items/%d/answerParagraphs", idx))
			}
		}
		item.answer = crossEntityParagraphKDoc(paragraphs)
	default:
		return item, invalid(fmt.Sprintf("/items/%d/answerKdoc", idx))
	}

	item.audience = "Public"
	if rawAudience, ok := fields["audience"]; ok && string(rawAudience) != "null" {
		if json.Unmarshal(rawAudience, &item.audience) != nil || !validCrossEntityAudience(item.audience) {
			return item, invalid(fmt.Sprintf("/items/%d/audience", idx))
		}
	}
	categoryIDs, reject := crossEntityOptionalIDList(fields["categoryIds"], fmt.Sprintf("/items/%d/categoryIds", idx), aiFaqDraftMaxCategories)
	if reject != nil {
		return item, reject
	}
	item.categoryIDs = categoryIDs

	// Link the staged per-candidate sources (filtered to the job's exact
	// source set), falling back to the job sources when the engine matched none.
	linked := make([]string, 0, len(suggested))
	added := map[string]bool{}
	for _, docID := range suggested {
		if sourceSet[docID] && !added[docID] {
			added[docID] = true
			linked = append(linked, docID)
		}
	}
	if len(linked) == 0 {
		linked = append(linked, jobSources...)
	}
	item.sourceDocIDs = linked
	return item, nil
}

func validCrossEntityAudience(value string) bool {
	return slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, value)
}

func crossEntityParagraphKDoc(paragraphs []string) map[string]any {
	content := make([]any, 0, len(paragraphs))
	for idx, paragraph := range paragraphs {
		content = append(content, map[string]any{
			"type": "paragraph",
			"id":   fmt.Sprintf("ai_faq_p%d", idx+1),
			"content": []any{
				map[string]any{"type": "text", "text": paragraph},
			},
		})
	}
	return map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": content,
	}
}

func (s *projectSession) crossEntitySourceTitle(docID, locale string) (string, error) {
	var title string
	err := s.tx.QueryRow(s.ctx, `
		SELECT w.title FROM document_variants v
		JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
		WHERE v.document_id=$1 AND v.locale=$2 AND v.deleted_at IS NULL`, docID, locale).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		err = s.tx.QueryRow(s.ctx, `
			SELECT w.title FROM document_variants v
			JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
			WHERE v.document_id=$1 AND v.deleted_at IS NULL
			ORDER BY v.locale COLLATE "C" LIMIT 1`, docID).Scan(&title)
	}
	return title, err
}

// ---- commit: API guide ----

func (s *projectSession) commitAiApiGuideJob(jobID string) (*projectResponse, error) {
	if !idPattern.MatchString(jobID) {
		return invalid("/jobId"), nil
	}
	scopedProjectID, _, err := s.lockOrganizationThrough(`SELECT organization_id, project_id FROM ai_jobs WHERE id=$1 AND project_id IS NOT NULL`, jobID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	p, _, reject, err := s.loadProject(scopedProjectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	var orgID string
	var projectID *string
	var jobType, status, targetKind, targetID string
	var inputRaw, resultRaw []byte
	var appliedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `
		SELECT organization_id, project_id, job_type, status, target_kind, target_id,
		       input_payload, result_payload, applied_at
		FROM ai_jobs WHERE id=$1 FOR UPDATE`, jobID,
	).Scan(&orgID, &projectID, &jobType, &status, &targetKind, &targetID, &inputRaw, &resultRaw, &appliedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if projectID == nil || *projectID != p.ProjectId {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject, err := s.crossEntityAIAvailable(orgID, *projectID); reject != nil || err != nil {
		return reject, err
	}
	if jobType != aiJobTypeGenerateApiGuide || targetKind != aiJobTargetApiDefinitionRevision || status != "succeeded" || len(resultRaw) == 0 || string(resultRaw) == "null" {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	if appliedAt != nil {
		return s.replayCommittedCrossEntityJob(jobID, resultRaw, key, fingerprint)
	}

	body := s.wire.body
	for k := range body {
		switch k {
		case "title", "slug", "audience", "targetSpaceId", "parentNodeId", "body":
		default:
			return invalid(""), nil
		}
	}
	rawTitle := body["title"]
	var title string
	if rawTitle == nil || string(rawTitle) == "null" || json.Unmarshal(rawTitle, &title) != nil {
		return invalid("/title"), nil
	}
	title = strings.TrimSpace(title)
	if title == "" || utf8.RuneCountInString(title) > aiGuideMaxTitleRunes {
		return invalid("/title"), nil
	}
	slug, reject := requestedContentSlug(body)
	if reject != nil {
		return reject, nil
	}
	audience := "Public"
	if rawAudience, ok := body["audience"]; ok && string(rawAudience) != "null" {
		if json.Unmarshal(rawAudience, &audience) != nil || !validCrossEntityAudience(audience) {
			return invalid("/audience"), nil
		}
	}
	var input struct {
		Revision      int     `json:"revision"`
		TargetSpaceID string  `json:"targetSpaceId"`
		ParentNodeID  *string `json:"parentNodeId"`
		Locale        string  `json:"locale"`
		GuideStyle    string  `json:"guideStyle"`
	}
	if err = json.Unmarshal(inputRaw, &input); err != nil {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	if input.Revision < 1 || !localePattern.MatchString(input.Locale) || !idPattern.MatchString(input.TargetSpaceID) {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	targetSpaceID := input.TargetSpaceID
	if raw, ok := body["targetSpaceId"]; ok && string(raw) != "null" {
		var override string
		if json.Unmarshal(raw, &override) != nil {
			return invalid("/targetSpaceId"), nil
		}
		targetSpaceID = override
	}
	if !idPattern.MatchString(targetSpaceID) {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	parentNodeID := input.ParentNodeID
	if raw, ok := body["parentNodeId"]; ok {
		parsed, reject := parseOptionalParentNodeID(raw)
		if reject != nil {
			return reject, nil
		}
		parentNodeID = parsed
	}

	// The API definition must still be a live, active identity, and the exact
	// revision still provides the apiRef whitelist.
	var apiLifecycle string
	var apiDeletedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT lifecycle::text, deleted_at FROM api_definitions WHERE id=$1`, targetID).
		Scan(&apiLifecycle, &apiDeletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	if err != nil {
		return nil, err
	}
	if apiDeletedAt != nil || apiLifecycle == "archived" {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	if reject, err = s.validateGuideTargetSpace(*projectID, targetSpaceID, parentNodeID); reject != nil || err != nil {
		return reject, err
	}
	contract, reject, err := s.loadExactApiContract(targetID, input.Revision)
	if reject != nil || err != nil {
		return reject, err
	}

	var staged struct {
		Body          map[string]any `json:"body"`
		SuggestedSlug string         `json:"suggestedSlug"`
	}
	if err = json.Unmarshal(resultRaw, &staged); err != nil {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	guideBody := staged.Body
	if raw, ok := body["body"]; ok && string(raw) != "null" {
		var override map[string]any
		if json.Unmarshal(raw, &override) != nil || len(override) == 0 {
			return invalid("/body"), nil
		}
		guideBody = override
	}
	if len(guideBody) == 0 {
		return problem("AI_JOB_NOT_APPLICABLE"), nil
	}
	sanitized, err := ai.SanitizeApiGuideKDoc(guideBody, ai.ApiGuideConvertOptions{
		ApiDefinitionID:     targetID,
		AllowedOperationIDs: crossEntityContractOperationIDs(contract),
	})
	if err != nil {
		return invalid("/body"), nil
	}
	if sanitized.DegradedCount > 0 {
		return problem("AI_SOURCE_SCOPE_INVALID"), nil
	}
	if !s.validKDocForWrite(sanitized.Document) {
		return invalid("/body"), nil
	}

	if slug == nil {
		if strings.TrimSpace(staged.SuggestedSlug) != "" && contentSlugPattern.MatchString(staged.SuggestedSlug) && len(staged.SuggestedSlug) <= maxContentSlug {
			suggested := staged.SuggestedSlug
			slug = &suggested
		}
	}
	allocatedSlug, err := s.allocateContentSlug(targetSpaceID, title, "document", slug)
	if err != nil {
		return nil, err
	}
	documentID := newEntityID("d")
	documentVersion := randomSecretToken()
	workingCopyVersion := randomSecretToken()
	bodyJSON, err := json.Marshal(sanitized.Document)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `
		INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
		VALUES($1,$2,$3,$4,$5)`,
		documentID, *projectID, targetSpaceID, documentVersion, allocatedSlug); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`,
		documentID, input.Locale); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `
		INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
		VALUES($1,$2,$3,$4,$5,$6)`,
		documentID, input.Locale, workingCopyVersion, title, audience, bodyJSON); err != nil {
		return nil, err
	}
	siblings, err := s.listSiblingNodes(targetSpaceID, parentNodeID, "")
	if err != nil {
		return nil, err
	}
	position := len(siblings) + 1
	if _, err = s.tx.Exec(s.ctx, `
		INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
		VALUES($1,$2,'document',$3,$4,$1,$5)`,
		documentID, targetSpaceID, parentNodeID, position, randomSecretToken()); err != nil {
		return nil, err
	}

	result := coreapi.CommitAiApiGuideResult{
		JobId:              coreapi.Id(jobID),
		DocumentId:         coreapi.Id(documentID),
		SpaceId:            coreapi.Id(targetSpaceID),
		Locale:             coreapi.Locale(input.Locale),
		Title:              coreapi.AiGeneratedDocumentTitle(title),
		Slug:               coreapi.ContentSlug(allocatedSlug),
		Audience:           coreapi.Audience(audience),
		ParentNodeId:       nullableIDOf(parentNodeID),
		NodeId:             coreapi.Id(documentID),
		Position:           position,
		WorkingCopyVersion: coreapi.VersionToken(workingCopyVersion),
	}
	responseJSON, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	if reject, err = s.rememberCrossEntityCommit(jobID, key, fingerprint, responseJSON); reject != nil || err != nil {
		return reject, err
	}
	return &projectResponse{
		status: http.StatusCreated,
		body:   result,
		etag:   strconv.Quote(workingCopyVersion),
	}, nil
}

// ---- commit replay ----

func (s *projectSession) rememberCrossEntityCommit(jobID, key, fingerprint string, response json.RawMessage) (*projectResponse, error) {
	commit, err := json.Marshal(crossEntityCommitReplay{
		IdempotencyKey:     key,
		RequestFingerprint: fingerprint,
		Response:           response,
	})
	if err != nil {
		return nil, err
	}
	tag, err := s.tx.Exec(s.ctx, `
		UPDATE ai_jobs
		SET result_payload = COALESCE(result_payload,'{}'::jsonb) || jsonb_build_object('_commit', $2::jsonb),
		    applied_at = clock_timestamp(),
		    updated_at = clock_timestamp()
		WHERE id=$1 AND applied_at IS NULL`, jobID, string(commit))
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return problem("AI_JOB_ALREADY_APPLIED"), nil
	}
	return nil, nil
}

func (s *projectSession) replayCommittedCrossEntityJob(jobID string, resultRaw []byte, key, fingerprint string) (*projectResponse, error) {
	var store struct {
		Commit *crossEntityCommitReplay `json:"_commit"`
	}
	if err := json.Unmarshal(resultRaw, &store); err != nil || store.Commit == nil {
		return problem("AI_JOB_ALREADY_APPLIED"), nil
	}
	if store.Commit.IdempotencyKey != key || store.Commit.RequestFingerprint != fingerprint {
		return problem("AI_JOB_ALREADY_APPLIED"), nil
	}
	var response struct {
		JobId              string `json:"jobId"`
		WorkingCopyVersion string `json:"workingCopyVersion"`
	}
	if err := json.Unmarshal(store.Commit.Response, &response); err != nil || response.JobId != jobID {
		return problem("AI_JOB_ALREADY_APPLIED"), nil
	}
	replay := &projectResponse{status: http.StatusCreated, body: json.RawMessage(store.Commit.Response)}
	if response.WorkingCopyVersion != "" {
		// The 201 contract declares ETag; a replay answers the same strong tag.
		replay.etag = strconv.Quote(response.WorkingCopyVersion)
	}
	return replay, nil
}

// ---- request parsing helpers ----

func crossEntityRequiredID(raw json.RawMessage, pointer string) (string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "", invalid(pointer)
	}
	var id string
	if json.Unmarshal(raw, &id) != nil || !idPattern.MatchString(id) {
		return "", invalid(pointer)
	}
	return id, nil
}

func crossEntityIDList(raw json.RawMessage, pointer string, minItems, maxItems int) ([]string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return nil, invalid(pointer)
	}
	var values []string
	if json.Unmarshal(raw, &values) != nil || len(values) < minItems || len(values) > maxItems {
		return nil, invalid(pointer)
	}
	seen := map[string]bool{}
	for _, value := range values {
		if !idPattern.MatchString(value) || seen[value] {
			return nil, invalid(pointer)
		}
		seen[value] = true
	}
	return values, nil
}

func crossEntityOptionalIDList(raw json.RawMessage, pointer string, maxItems int) ([]string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return []string{}, nil
	}
	var values []string
	if json.Unmarshal(raw, &values) != nil || len(values) > maxItems {
		return nil, invalid(pointer)
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if !idPattern.MatchString(value) || seen[value] {
			return nil, invalid(pointer)
		}
		seen[value] = true
		out = append(out, value)
	}
	return out, nil
}

func crossEntityRawArray(raw json.RawMessage, pointer string, minItems, maxItems int) ([]json.RawMessage, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return nil, invalid(pointer)
	}
	var values []json.RawMessage
	if json.Unmarshal(raw, &values) != nil || len(values) < minItems || len(values) > maxItems {
		return nil, invalid(pointer)
	}
	return values, nil
}

func crossEntityBasis(raw json.RawMessage) (string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "working_copy", nil
	}
	var basis string
	if json.Unmarshal(raw, &basis) != nil || (basis != "working_copy" && basis != "approved_revision") {
		return "", invalid("/basis")
	}
	return basis, nil
}

func crossEntityFaqMaxItems(raw json.RawMessage) (int, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return aiFaqDraftMaxItemsDefault, nil
	}
	var maxItems int
	if json.Unmarshal(raw, &maxItems) != nil || maxItems < 1 || maxItems > aiFaqDraftMaxItemsLimit {
		return 0, invalid("/maxItems")
	}
	return maxItems, nil
}

func crossEntityGuidance(raw json.RawMessage) (string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "", nil
	}
	var guidance string
	if json.Unmarshal(raw, &guidance) != nil || strings.TrimSpace(guidance) == "" || utf8.RuneCountInString(guidance) > aiGuidanceMaxRunes {
		return "", invalid("/guidance")
	}
	return guidance, nil
}

func crossEntityGuideStyle(raw json.RawMessage) (string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "quickstart", nil
	}
	var style string
	if json.Unmarshal(raw, &style) != nil ||
		(style != "quickstart" && style != "integration" && style != "reference_overview") {
		return "", invalid("/guideStyle")
	}
	return style, nil
}

func crossEntityOperationIDs(raw json.RawMessage) ([]string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return []string{}, nil
	}
	var values []string
	if json.Unmarshal(raw, &values) != nil || len(values) < 1 || len(values) > aiGuideMaxOperations {
		return nil, invalid("/operationIds")
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" || utf8.RuneCountInString(value) > 200 || seen[value] {
			return nil, invalid("/operationIds")
		}
		seen[value] = true
		out = append(out, value)
	}
	return out, nil
}

func (s *projectSession) validateActiveFaqCategories(projectID string, categoryIDs []string, pointer string) (*projectResponse, error) {
	if len(categoryIDs) == 0 {
		return nil, nil
	}
	var valid int
	if err := s.tx.QueryRow(s.ctx, `
		SELECT count(*) FROM faq_categories
		WHERE id=ANY($1) AND project_id=$2 AND lifecycle='active'`, categoryIDs, projectID).Scan(&valid); err != nil {
		return nil, err
	}
	if valid != len(categoryIDs) {
		return invalid(pointer), nil
	}
	return nil, nil
}
