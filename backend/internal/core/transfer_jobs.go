package core

// P2-T106 (ADR-061 D2/D3/D6): the asynchronous transfer job surface — enqueue,
// list, detail, cancel and live-authorized artifact download.
//
// Every read and write resolves the caller's live Project role in this
// transaction; a job row is never reachable across Projects, and warnings are
// only returned to the job's own initiator because a warning names Documents
// that other members may not be able to read (zero leak, D3).

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/typst"
	"github.com/oapi-codegen/nullable"
)

const (
	defaultTransferRetention      = 24 * time.Hour
	defaultMaxScopeDocuments      = 10000
	defaultMaxImportDocuments     = 10000
	defaultMinImportFiles         = 40000
	defaultSiteNavigationMaxNodes = 10000
	maxSiteNavigationNodesCeiling = 100000
	defaultExportTimeout          = 5 * time.Minute
)

// TransferConfig configures the export/import and site navigation limits the
// Core process owns: artifact retention, whole-scope document caps, archive
// import bounds, navigation node limit, and the optional Typst binary probe
// used to refuse a PDF job that could never run (ADR-061 D2).
type TransferConfig struct {
	Retention                         time.Duration
	MaxScopeDocuments                 int
	ImportMaxDocuments                int
	ImportMaxFiles                    int
	SiteNavigationMaxNodes            int
	TypstBin                          string
	TypstFontDir                      string
	TypstPackageCache                 string
	ExportTimeout                     time.Duration
	ImportArchiveMaxBytes             int64
	ImportArchiveMaxUncompressedBytes int64
}

func (c TransferConfig) normalized() TransferConfig {
	if c.Retention <= 0 {
		c.Retention = defaultTransferRetention
	}
	if c.MaxScopeDocuments <= 0 {
		c.MaxScopeDocuments = defaultMaxScopeDocuments
	}
	if c.ImportMaxDocuments <= 0 {
		c.ImportMaxDocuments = defaultMaxImportDocuments
	}
	if c.ImportMaxFiles <= 0 {
		c.ImportMaxFiles = max(defaultMinImportFiles, c.ImportMaxDocuments*8)
	}
	if c.SiteNavigationMaxNodes <= 0 {
		c.SiteNavigationMaxNodes = defaultSiteNavigationMaxNodes
	} else if c.SiteNavigationMaxNodes > maxSiteNavigationNodesCeiling {
		c.SiteNavigationMaxNodes = maxSiteNavigationNodesCeiling
	}
	if c.ExportTimeout <= 0 {
		c.ExportTimeout = defaultExportTimeout
	}
	return c
}

func (a *API) siteNavigationMaxNodes() int {
	return a.transferConfig().SiteNavigationMaxNodes
}

// WithTransfer attaches the export configuration before the API serves requests.
func (a *API) WithTransfer(cfg TransferConfig) *API {
	a.transfer = cfg.normalized()
	return a
}

func (a *API) transferConfig() TransferConfig {
	if a.transfer.Retention == 0 {
		return TransferConfig{}.normalized()
	}
	return a.transfer
}

// rendererUnavailable reports whether an explicitly configured Typst binary
// cannot be resolved. An unconfigured server makes no claim about the Worker's
// toolchain: the Worker owns the offline renderer (ADR-061 D1).
func (a *API) rendererUnavailable() bool {
	cfg := a.transferConfig()
	if strings.TrimSpace(cfg.TypstBin) == "" {
		return false
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         cfg.TypstBin,
		FontDir:         cfg.TypstFontDir,
		PackageCacheDir: cfg.TypstPackageCache,
		Timeout:         cfg.ExportTimeout,
	})
	_, err := compiler.ResolveBinary()
	return err != nil
}

// canBulkExport is the frozen ADR-061 D6 bulk boundary: Editor and
// Administrator only. Reviewer ranks above Editor for editorial actions but
// must not drag a whole knowledge base (Viewer and Reviewer are 403).
func canBulkExport(role string) bool { return role == "editor" || role == "administrator" }

// parseSpaceExport validates the whole-Space/subtree request and enforces the
// format/pdfOptions pairing the contract declares.
func parseSpaceExport(body map[string]json.RawMessage) (exportRequest, *projectResponse) {
	var request exportRequest
	for key := range body {
		switch key {
		case "format", "locale", "locales", "contentMode", "rootNodeId", "pdfOptions", "epubOptions":
		default:
			return request, invalid("/" + key)
		}
	}
	var format string
	if raw, ok := body["format"]; !ok || json.Unmarshal(raw, &format) != nil {
		return request, invalid("/format")
	}
	switch format {
	case "pdf", "docx", "docx_zip", "markdown_zip", "epub", "native_package":
		request.format = format
	default:
		return request, invalid("/format")
	}
	rawLocale, hasLocale := body["locale"]
	hasNonNullLocale := hasLocale && string(rawLocale) != "null"
	rawLocales, hasLocales := body["locales"]
	hasNonNullLocales := hasLocales && string(rawLocales) != "null"
	if request.format == "native_package" {
		if hasNonNullLocale && hasNonNullLocales {
			return request, invalid("/locales")
		}
		if hasNonNullLocale {
			locale, reject := parseRequiredLocale(rawLocale, "/locale")
			if reject != nil {
				return request, reject
			}
			request.locale = locale
			request.locales = []string{locale}
		} else if hasNonNullLocales {
			locales, reject := parseOptionalLocales(rawLocales, "/locales")
			if reject != nil {
				return request, reject
			}
			request.locales = locales
		}
	} else {
		if hasNonNullLocales {
			return request, invalid("/locales")
		}
		if !hasNonNullLocale {
			return request, invalid("/locale")
		}
		locale, reject := parseRequiredLocale(rawLocale, "/locale")
		if reject != nil {
			return request, reject
		}
		request.locale = locale
		request.locales = []string{locale}
	}
	var mode string
	if raw, ok := body["contentMode"]; !ok || json.Unmarshal(raw, &mode) != nil {
		return request, invalid("/contentMode")
	}
	switch mode {
	case string(transfer.ContentModeApproved), string(transfer.ContentModeLatestDraft):
		request.contentMode = transfer.ContentMode(mode)
	default:
		return request, invalid("/contentMode")
	}
	rootRaw, ok := body["rootNodeId"]
	if !ok {
		return request, invalid("/rootNodeId")
	}
	if string(rootRaw) != "null" {
		var root string
		if json.Unmarshal(rootRaw, &root) != nil || !idPattern.MatchString(root) {
			return request, invalid("/rootNodeId")
		}
		request.rootNodeID = root
	}
	pdfRaw, ok := body["pdfOptions"]
	if !ok {
		return request, invalid("/pdfOptions")
	}
	if string(pdfRaw) != "null" {
		if request.format != "pdf" {
			return request, invalid("/pdfOptions")
		}
		var options coreapi.PdfOptions
		if json.Unmarshal(pdfRaw, &options) != nil {
			return request, invalid("/pdfOptions")
		}
		if reject := validatePdfOptions(pdfRaw, options); reject != nil {
			return request, reject
		}
		request.pdfOptions = &options
		request.pdfOptionsRaw = append(json.RawMessage(nil), pdfRaw...)
	}
	if epubRaw, hasEpub := body["epubOptions"]; hasEpub && string(epubRaw) != "null" {
		if request.format != "epub" {
			return request, invalid("/epubOptions")
		}
		var options coreapi.EpubOptions
		if json.Unmarshal(epubRaw, &options) != nil {
			return request, invalid("/epubOptions")
		}
		if reject := validateEpubOptions(epubRaw, options); reject != nil {
			return request, reject
		}
		request.epubOptions = &options
		request.epubOptionsRaw = append(json.RawMessage(nil), epubRaw...)
	}
	return request, nil
}

// createDocumentExportJob implements POST /documents/{documentId}/export-jobs.
func (s *projectSession) createDocumentExportJob(documentID string) (*projectResponse, error) {
	request, reject := parseDocumentExport(s.wire.body, false, true)
	if reject != nil {
		return reject, nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	scope, reject, err := s.openProjectThrough(`SELECT p.organization_id, d.project_id
 FROM documents d JOIN projects p ON p.id=d.project_id
 WHERE d.id=$1 AND d.deleted_at IS NULL`, documentID, "/documentId", AccessRead)
	if reject != nil || err != nil {
		return reject, err
	}
	row, reject, err := scope.OpenDocument(documentID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if row.documentKind != "kdoc" {
		return unsupportedDocumentKindExportProblem("/documentId", row.documentKind), nil
	}
	// One Document stays readable for Viewer/Reviewer and archived scopes (D6),
	// so the admission probe uses read permission rather than the bulk rule.
	// Validate admission against committed DB metadata only so no object store
	// I/O runs inside the database transaction.
	refusal := source.New(s.tx, nil, row.project, s.principal, request.locale, transfer.ContentModeLatestDraft)
	meta := source.DocumentMeta{
		DocumentID: row.id, ProjectID: row.project, SpaceID: row.space,
		Slug: derefString(row.slug), DocumentKind: row.documentKind, Role: row.role(),
	}
	if err := refusal.Exportable(s.ctx, meta, request.source, request.revision); err != nil {
		return exportSourceFailure(err)
	}
	if reject := s.checkCoverAssets(row.project, request.pdfOptions); reject != nil {
		return reject, nil
	}
	if s.api.rendererUnavailable() {
		return problem("EXPORT_RENDERER_UNAVAILABLE"), nil
	}
	if replay, hit, err := s.findTransferJobReplay(row.project, documentID, key, fingerprint, "export_document_pdf"); err != nil || hit != nil {
		if replay != nil {
			return replay, nil
		}
		return hit, err
	}
	payload := map[string]any{
		"locale":              request.locale,
		"source":              request.source,
		"documentId":          documentID,
		"spaceId":             row.space,
		"pdfOptions":          rawOptions(request.pdfOptionsRaw),
		"_idempotencyKey":     key,
		"_requestFingerprint": fingerprint,
	}
	if request.hasRevision {
		payload["revision"] = request.revision
	}
	job, err := s.insertTransferJob(transferJobInsert{
		project: row.project, space: row.space, jobType: "export_document_pdf",
		locale: request.locale, payload: payload, progressTotal: 1,
	})
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 202, body: transferJobView(job, s.principal)}, nil
}

// createSpaceExportJob implements POST /spaces/{spaceId}/export-jobs.
func (s *projectSession) createSpaceExportJob(spaceID string) (*projectResponse, error) {
	request, reject := parseSpaceExport(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	loader := source.New(s.tx, s.storage, project, s.principal, request.locale, request.contentMode)
	// Bulk export is gated on the caller's effective Space role (Project
	// membership, Project administrator/inherit chain, direct and Team Space
	// grants): an Editor+ on the Space qualifies, a Viewer or Reviewer — even
	// with an otherwise sufficient Project role — is 403 (ADR-061 D6).
	spaceRole, err := loader.SpaceRole(s.ctx, spaceID)
	if err != nil {
		return exportSourceFailure(err)
	}
	if spaceRole == "" {
		return problem("NOT_FOUND"), nil
	}
	if !canBulkExport(spaceRole) {
		return problem("FORBIDDEN"), nil
	}
	var stats source.ScopeStats
	if request.format == "native_package" {
		stats, err = loader.NativeSpaceStats(s.ctx, spaceID, request.rootNodeID, request.locales)
	} else {
		stats, err = loader.Stats(s.ctx, spaceID, request.rootNodeID)
	}
	if err != nil {
		return exportSourceFailure(err)
	}
	if stats.Exportable == 0 {
		if request.format != "native_package" && stats.SkippedNonKdoc > 0 {
			resp := problem("EXPORT_EMPTY_SCOPE")
			body := resp.body.(map[string]any)
			body["skippedNonKdocCount"] = stats.SkippedNonKdoc
			body["detail"] = "所选范围内仅包含文件或独立画板，暂无可导出的在线文档；如需无损迁移请改用 DocFabric 原生包（.dfpkg）。"
			return resp, nil
		}
		return problem("EXPORT_EMPTY_SCOPE"), nil
	}
	if stats.Exportable > s.api.transferConfig().MaxScopeDocuments {
		// The contract's 422 answer for an oversized scope is InvalidProblem (the
		// scope is refused before any work is queued), not a per-field error.
		return invalid(""), nil
	}
	if reject := s.checkCoverAssets(project, request.pdfOptions); reject != nil {
		return reject, nil
	}
	if reject := s.checkEpubCoverAssets(project, request.epubOptions); reject != nil {
		return reject, nil
	}
	jobType := map[string]string{
		"pdf":            "export_space_pdf",
		"docx":           "export_space_docx",
		"docx_zip":       "export_space_docx_zip",
		"markdown_zip":   "export_space_markdown_zip",
		"epub":           "export_space_epub",
		"native_package": "export_space_native",
	}[request.format]
	if request.format == "pdf" && s.api.rendererUnavailable() {
		return problem("EXPORT_RENDERER_UNAVAILABLE"), nil
	}
	if replay, hit, err := s.findTransferJobReplay(project, spaceID, key, fingerprint, jobType); err != nil || hit != nil {
		if replay != nil {
			return replay, nil
		}
		return hit, err
	}
	payload := map[string]any{
		"format":              request.format,
		"locale":              request.locale,
		"locales":             request.locales,
		"contentMode":         string(request.contentMode),
		"spaceId":             spaceID,
		"rootNodeId":          nil,
		"pdfOptions":          rawOptions(request.pdfOptionsRaw),
		"epubOptions":         rawOptions(request.epubOptionsRaw),
		"_idempotencyKey":     key,
		"_requestFingerprint": fingerprint,
	}
	if request.format != "native_package" && stats.SkippedNonKdoc > 0 {
		payload["skippedNonKdocCount"] = stats.SkippedNonKdoc
	}
	if request.rootNodeID != "" {
		payload["rootNodeId"] = request.rootNodeID
	}
	job, err := s.insertTransferJob(transferJobInsert{
		project: project, space: spaceID, jobType: jobType,
		locale: request.locale, payload: payload, progressTotal: stats.Exportable,
	})
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 202, body: transferJobView(job, s.principal)}, nil
}

// checkCoverAssets confirms optional PDF cover logo/image assets belong to
// this Project and use a supported raster/SVG image media type.
func (s *projectSession) checkCoverAssets(project string, options *coreapi.PdfOptions) *projectResponse {
	if options == nil {
		return nil
	}
	if reject := s.checkCoverAsset(project, options.CoverLogoAssetId, "/pdfOptions/coverLogoAssetId"); reject != nil {
		return reject
	}
	return s.checkCoverAsset(project, options.CoverImageAssetId, "/pdfOptions/coverImageAssetId")
}

// checkEpubCoverAssets confirms optional EPUB cover logo/image assets belong to
// this Project and use a supported raster/SVG image media type.
func (s *projectSession) checkEpubCoverAssets(project string, options *coreapi.EpubOptions) *projectResponse {
	if options == nil {
		return nil
	}
	if reject := s.checkCoverAsset(project, options.CoverLogoAssetId, "/epubOptions/coverLogoAssetId"); reject != nil {
		return reject
	}
	return s.checkCoverAsset(project, options.CoverImageAssetId, "/epubOptions/coverImageAssetId")
}

func (s *projectSession) checkCoverAsset(project string, ref nullable.Nullable[coreapi.Id], pointer string) *projectResponse {
	if !ref.IsSpecified() || ref.IsNull() {
		return nil
	}
	assetID, err := ref.Get()
	if err != nil || !idPattern.MatchString(string(assetID)) {
		return invalid(pointer)
	}
	var mediaType string
	err = s.tx.QueryRow(s.ctx, `SELECT v.media_type FROM asset_versions v JOIN assets a ON a.id=v.asset_id
 WHERE v.asset_id=$1 AND a.project_id=$2
   AND v.version=(SELECT max(version) FROM asset_versions WHERE asset_id=$1)`, string(assetID), project).Scan(&mediaType)
	if errors.Is(err, pgx.ErrNoRows) {
		reject := invalid(pointer)
		reject.body.(map[string]any)["errors"] = []map[string]string{
			{"pointer": pointer, "code": "asset_unavailable"},
		}
		return reject
	}
	if err != nil {
		return problem("INTERNAL_ERROR")
	}
	switch mediaType {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml":
		return nil
	default:
		reject := invalid(pointer)
		reject.body.(map[string]any)["errors"] = []map[string]string{
			{"pointer": pointer, "code": "unsupported_media_type"},
		}
		return reject
	}
}

func rawOptions(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	return raw
}

// findTransferJobReplay returns the retained job for a repeated Idempotency-Key
// (the first result) or the conflict to answer (the second). A different
// fingerprint, scope or job type is IDEMPOTENCY_KEY_REUSED; an unknown or
// expired key reports neither and is treated as a fresh intent.
func (s *projectSession) findTransferJobReplay(project, scope, key, fingerprint, jobType string) (*projectResponse, *projectResponse, error) {
	var existingID, existingScope, existingFP, existingType string
	err := s.tx.QueryRow(s.ctx, `SELECT id,COALESCE(input_payload->>'documentId',input_payload->>'spaceId',''),
 COALESCE(input_payload->>'_requestFingerprint',''),job_type FROM document_transfer_jobs
 WHERE project_id=$1 AND created_by_user_id=$2 AND input_payload->>'_idempotencyKey'=$3
   AND created_at > clock_timestamp()-interval '24 hours'
 ORDER BY created_at DESC LIMIT 1`, project, s.principal, key).
		Scan(&existingID, &existingScope, &existingFP, &existingType)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if existingScope != scope || existingFP != fingerprint || existingType != jobType {
		return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	row, reject, err := s.loadTransferJob(existingID, project)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	return nil, &projectResponse{status: 202, body: transferJobView(row, s.principal)}, nil
}

// transferJobInsert is one validated enqueue intent.
type transferJobInsert struct {
	project, space, jobType, locale string
	payload                         map[string]any
	progressTotal                   int
}

// transferJobColumns lists the row projection every transfer query returns.
const transferJobColumns = `id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,
 input_payload,preview_payload,result_payload,artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,
 artifact_sha256,expires_at,progress_current,progress_total,attempts,max_attempts,error_code,error_message,
 created_at,updated_at`

const selectTransferJob = `SELECT ` + transferJobColumns + ` FROM document_transfer_jobs`

// insertTransferJob writes the job row and its transfer.job.v1 dispatch event in
// this same transaction. The dispatch row is the immutable audit record: the
// shared core_change_audit table is reserved for core.change.v1 envelopes (a
// CHECK on its operation enum and a trigger on that event type), and a transfer
// job is not a Core content change. See evidence for the recorded conflict.
func (s *projectSession) insertTransferJob(in transferJobInsert) (transferJobRow, error) {
	jobID := newEntityID("trj")
	payloadRaw, err := json.Marshal(in.payload)
	if err != nil {
		return transferJobRow{}, err
	}
	expiresAt := time.Now().Add(s.api.transferConfig().Retention)
	row, err := scanTransferJob(s.tx.QueryRow(s.ctx, `
 INSERT INTO document_transfer_jobs (id,organization_id,project_id,space_id,created_by_user_id,
   direction,job_type,status,input_payload,expires_at,progress_current,progress_total)
 SELECT $1,p.organization_id,p.id,$3,$4,'export',$5,'queued',$6::jsonb,$7,0,$8
 FROM projects p WHERE p.id=$2
 RETURNING `+transferJobColumns,
		jobID, in.project, optionalTransferID(in.space), s.principal, in.jobType, string(payloadRaw), expiresAt, in.progressTotal))
	if err != nil {
		return transferJobRow{}, err
	}
	payload, err := json.Marshal(map[string]any{
		"jobId":          jobID,
		"jobType":        in.jobType,
		"direction":      "export",
		"organizationId": row.organization,
		"projectId":      in.project,
		"spaceId":        in.space,
		"actorId":        s.principal,
		"operation":      "transfer-job-create",
	})
	if err != nil {
		return transferJobRow{}, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO outbox_events (id,project_id,event_type,aggregate_id,payload,occurred_at)
 VALUES ($1,$2,'transfer.job.v1',$3,$4::jsonb,clock_timestamp())`,
		newEntityID("evt"), in.project, jobID, string(payload)); err != nil {
		return transferJobRow{}, err
	}
	return row, nil
}

// transferJobRow is one document_transfer_jobs row with nullable columns.
type transferJobRow struct {
	id, organization, project, direction, jobType, status string
	space, createdBy                                      *string
	inputPayload, resultPayload                           []byte
	previewPayload                                        []byte
	artifactKey, artifactMedia, artifactFilename          *string
	artifactSize                                          *int64
	artifactSha                                           *string
	expiresAt                                             time.Time
	progressCurrent, progressTotal, attempts, maxAttempts int
	errorCode, errorMessage                               *string
	createdAt, updatedAt                                  time.Time
}

func scanTransferJob(row pgx.Row) (transferJobRow, error) {
	var r transferJobRow
	err := row.Scan(&r.id, &r.organization, &r.project, &r.space, &r.createdBy, &r.direction, &r.jobType, &r.status,
		&r.inputPayload, &r.previewPayload, &r.resultPayload, &r.artifactKey, &r.artifactMedia, &r.artifactFilename, &r.artifactSize,
		&r.artifactSha, &r.expiresAt, &r.progressCurrent, &r.progressTotal, &r.attempts, &r.maxAttempts,
		&r.errorCode, &r.errorMessage, &r.createdAt, &r.updatedAt)
	return r, err
}

// loadTransferJob resolves one job of the given Project (any Project when the
// project argument is empty) and masks an absent row as 404.
func (s *projectSession) loadTransferJob(jobID, project string) (transferJobRow, *projectResponse, error) {
	var zero transferJobRow
	if !idPattern.MatchString(jobID) {
		return zero, invalid("/jobId"), nil
	}
	query := selectTransferJob + ` WHERE id=$1`
	args := []any{jobID}
	if project != "" {
		query += ` AND project_id=$2`
		args = append(args, project)
	}
	row, err := scanTransferJob(s.tx.QueryRow(s.ctx, query, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	return row, nil, nil
}

// transferProject returns the caller's live effective Project role. A caller
// outside the Project (or no longer a member) is masked as 404, never 403, so a
// job id cannot be probed for existence.
func (s *projectSession) transferProject(project string) (string, *projectResponse, error) {
	if !idPattern.MatchString(project) {
		return "", invalid("/projectId"), nil
	}
	var org string
	err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", project).Scan(&org)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", nil, err
	}
	// Organization admission gates everything; the Project role is the live
	// effective role (direct or Team), which is NULL after a membership removal.
	if _, reject, err := s.organization(org); reject != nil || err != nil {
		return "", reject, err
	}
	var role *string
	if err := s.tx.QueryRow(s.ctx, `SELECT core_project_role($1,$2)`, project, s.principal).Scan(&role); err != nil {
		return "", nil, err
	}
	// No effective role means the caller is outside the Project: mask it as 404
	// (an initiator who lost membership must not keep the job or its artifact).
	if role == nil || *role == "" {
		return "", problem("NOT_FOUND"), nil
	}
	return *role, nil, nil
}

// importJobView maps a staged or running import job. It reuses the export view
// for every shared field and adds the ImportJobResult of a finished job; an
// unfinished or staged job keeps `importResult` null, exactly as the contract
// states.
func importJobView(row transferJobRow, principal string) coreapi.TransferJob {
	job := transferJobView(row, principal)
	// An import job never carries ExportWarning; its diagnostics live in
	// importResult.warnings, a disjoint closed enum.
	job.Warnings = []coreapi.ExportWarning{}
	initiator := row.createdBy != nil && *row.createdBy == principal
	job.ImportResult = nullable.NewNullNullable[coreapi.ImportJobResult]()
	if !initiator || len(row.resultPayload) == 0 {
		return job
	}
	if coreapi.TransferJobStatus(row.status) != coreapi.TransferJobStatusSucceeded {
		return job
	}
	var result struct {
		FoldersCreated   int                     `json:"foldersCreated"`
		DocumentsCreated int                     `json:"documentsCreated"`
		AssetsUploaded   int                     `json:"assetsUploaded"`
		AssetsReused     int                     `json:"assetsReused"`
		LinksResolved    int                     `json:"linksResolved"`
		LinksUnresolved  int                     `json:"linksUnresolved"`
		Warnings         []coreapi.ImportWarning `json:"warnings"`
		CreatedSpaceID   string                  `json:"createdSpaceId"`
		VariantsCreated  *int                    `json:"variantsCreated"`
		DrawingsCreated  *int                    `json:"drawingsCreated"`
		DrawingsReused   *int                    `json:"drawingsReused"`
		SnippetsCreated  *int                    `json:"snippetsCreated"`
		SnippetsReused   *int                    `json:"snippetsReused"`
		FilesCreated     *int                    `json:"filesCreated"`
		BoardsCreated    *int                    `json:"boardsCreated"`
	}
	if json.Unmarshal(row.resultPayload, &result) != nil {
		return job
	}
	resView := coreapi.ImportJobResult{
		FoldersCreated:   result.FoldersCreated,
		DocumentsCreated: result.DocumentsCreated,
		AssetsUploaded:   result.AssetsUploaded,
		AssetsReused:     result.AssetsReused,
		LinksResolved:    result.LinksResolved,
		LinksUnresolved:  result.LinksUnresolved,
		VariantsCreated:  result.VariantsCreated,
		DrawingsCreated:  result.DrawingsCreated,
		DrawingsReused:   result.DrawingsReused,
		SnippetsCreated:  result.SnippetsCreated,
		SnippetsReused:   result.SnippetsReused,
		FilesCreated:     result.FilesCreated,
		BoardsCreated:    result.BoardsCreated,
		Warnings:         ImportWarningsOrEmpty(result.Warnings),
	}
	if result.CreatedSpaceID != "" {
		resView.CreatedSpaceId = nullable.NewNullableWithValue(coreapi.Id(result.CreatedSpaceID))
	}
	job.ImportResult = nullable.NewNullableWithValue(resView)
	return job
}

// transferJobView maps a row to the contract representation.
func transferJobView(row transferJobRow, principal string) coreapi.TransferJob {
	initiator := row.createdBy != nil && *row.createdBy == principal
	job := coreapi.TransferJob{
		JobId:           row.id,
		OrganizationId:  row.organization,
		ProjectId:       row.project,
		SpaceId:         nullableTransferID(row.space),
		CreatedByUserId: nullableTransferID(row.createdBy),
		Direction:       coreapi.TransferJobDirection(row.direction),
		JobType:         coreapi.TransferJobType(row.jobType),
		Status:          coreapi.TransferJobStatus(row.status),
		ProgressCurrent: row.progressCurrent,
		ProgressTotal:   row.progressTotal,
		Attempts:        row.attempts,
		MaxAttempts:     row.maxAttempts,
		Warnings:        []coreapi.ExportWarning{},
		Artifact:        nullable.NewNullNullable[coreapi.TransferJobArtifact](),
		ErrorCode:       nullableTransferText(row.errorCode),
		ErrorMessage:    nullableTransferText(row.errorMessage),
		ExpiresAt:       row.expiresAt.UTC(),
		CreatedAt:       row.createdAt.UTC(),
		UpdatedAt:       row.updatedAt.UTC(),
	}
	var input struct {
		Locale string `json:"locale"`
	}
	if json.Unmarshal(row.inputPayload, &input) == nil && input.Locale != "" {
		job.Locale = nullable.NewNullableWithValue(coreapi.Locale(input.Locale))
	} else {
		job.Locale = nullable.NewNullNullable[coreapi.Locale]()
	}
	// Warnings name Documents; they are the producer's own diagnostics and are
	// only returned to the initiator (a Project administrator gets the job, not
	// another member's warning list). An import job carries the ImportWarning
	// vocabulary in importResult instead, because the two enums are disjoint.
	if initiator && row.direction == "export" && len(row.resultPayload) > 0 {
		var result struct {
			Warnings            []coreapi.ExportWarning `json:"warnings"`
			SkippedNonKdocCount *int                    `json:"skippedNonKdocCount"`
		}
		if json.Unmarshal(row.resultPayload, &result) == nil {
			if len(result.Warnings) > 0 {
				job.Warnings = result.Warnings
			}
			if result.SkippedNonKdocCount != nil && *result.SkippedNonKdocCount >= 0 {
				v := *result.SkippedNonKdocCount
				job.SkippedNonKdocCount = &v
			}
		}
	}
	if job.SkippedNonKdocCount == nil && initiator && row.direction == "export" && len(row.inputPayload) > 0 {
		var inSkipped struct {
			SkippedNonKdocCount *int `json:"skippedNonKdocCount"`
		}
		if json.Unmarshal(row.inputPayload, &inSkipped) == nil && inSkipped.SkippedNonKdocCount != nil && *inSkipped.SkippedNonKdocCount >= 0 {
			v := *inSkipped.SkippedNonKdocCount
			job.SkippedNonKdocCount = &v
		}
	}
	if row.artifactKey != nil && row.artifactMedia != nil && row.artifactFilename != nil &&
		row.artifactSize != nil && row.artifactSha != nil {
		job.Artifact = nullable.NewNullableWithValue(coreapi.TransferJobArtifact{
			MediaType:         coreapi.MediaType(*row.artifactMedia),
			Filename:          *row.artifactFilename,
			ByteSize:          int(*row.artifactSize),
			Sha256:            coreapi.Sha256(*row.artifactSha),
			ExpiresAt:         row.expiresAt.UTC(),
			DownloadAvailable: row.status != string(coreapi.TransferJobStatusExpired) && time.Now().Before(row.expiresAt),
		})
	}
	return job
}

// optionalTransferID passes an empty identity as SQL NULL.
func optionalTransferID(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func nullableTransferText(value *string) nullable.Nullable[string] {
	if value == nil || strings.TrimSpace(*value) == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(*value)
}

func nullableTransferID(value *string) nullable.Nullable[coreapi.Id] {
	if value == nil {
		return nullable.NewNullNullable[coreapi.Id]()
	}
	return nullable.NewNullableWithValue(coreapi.Id(*value))
}

// listProjectTransferJobs implements GET /projects/{projectId}/transfer-jobs.
func (s *projectSession) listProjectTransferJobs(project string, query map[string][]string) (*projectResponse, error) {
	if _, reject, err := s.transferProject(project); reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if len(query["limit"]) > 0 {
		value, err := strconv.Atoi(query["limit"][0])
		if err != nil || value < 1 || value > 100 || len(query["limit"]) != 1 {
			return invalid("/limit"), nil
		}
		limit = value
	}
	filters := map[string]string{}
	for _, name := range []string{"direction", "status", "jobType"} {
		values := query[name]
		if len(values) > 1 {
			return invalid("/" + name), nil
		}
		if len(values) == 0 {
			continue
		}
		value := values[0]
		switch name {
		case "direction":
			if !coreapi.TransferJobDirection(value).Valid() {
				return invalid("/direction"), nil
			}
		case "status":
			if !coreapi.TransferJobStatus(value).Valid() {
				return invalid("/status"), nil
			}
		case "jobType":
			if !coreapi.TransferJobType(value).Valid() {
				return invalid("/jobType"), nil
			}
		}
		filters[name] = value
	}
	filterKey := transferFilterKey(filters)
	var (
		beforeTime *time.Time
		beforeID   string
	)
	if values := query["cursor"]; len(values) > 1 {
		return invalid("/cursor"), nil
	} else if len(values) == 1 {
		token, ok := decodeTransferCursor(values[0])
		if !ok || token.ProjectID != project || token.Principal != s.principal ||
			token.Limit != limit || token.FilterKey != filterKey {
			return problem("INVALID_CURSOR"), nil
		}
		created := token.CreatedAt
		beforeTime, beforeID = &created, token.ID
	}
	var total int
	if err := s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM document_transfer_jobs
 WHERE project_id=$1
   AND ($2::text='' OR direction=$2)
   AND ($3::text='' OR status=$3)
   AND ($4::text='' OR job_type=$4)`,
		project, filters["direction"], filters["status"], filters["jobType"]).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, selectTransferJob+`
 WHERE project_id=$1
   AND ($2::text='' OR direction=$2)
   AND ($3::text='' OR status=$3)
   AND ($4::text='' OR job_type=$4)
   AND ($5::timestamptz IS NULL OR (created_at,id) < ($5::timestamptz,$6::text))
 ORDER BY created_at DESC,id DESC LIMIT $7`,
		project, filters["direction"], filters["status"], filters["jobType"],
		beforeTime, beforeID, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.TransferJob{}
	var cursorRow transferJobRow
	for rows.Next() {
		row, err := scanTransferJob(rows)
		if err != nil {
			return nil, err
		}
		if len(items) < limit {
			cursorRow = row
		}
		if row.direction == "import" {
			items = append(items, importJobView(row, s.principal))
		} else {
			items = append(items, transferJobView(row, s.principal))
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	next := nullable.NewNullNullable[coreapi.CursorToken]()
	if len(items) > limit {
		items = items[:limit]
		next = nullable.NewNullableWithValue(coreapi.CursorToken(encodeTransferCursor(transferJobCursor{
			CreatedAt: cursorRow.createdAt.UTC(),
			ID:        cursorRow.id,
			ProjectID: project,
			Limit:     limit,
			FilterKey: filterKey,
			Principal: s.principal,
		})))
	}
	return &projectResponse{status: 200, body: coreapi.TransferJobList{
		ProjectId: project, Items: items, NextCursor: next, Total: &total,
	}}, nil
}

// transferJobCursor is the opaque keyset continuation. It is bound to the
// principal, Project, limit and exact filter set that produced it.
type transferJobCursor struct {
	CreatedAt time.Time `json:"t"`
	ID        string    `json:"id"`
	ProjectID string    `json:"p"`
	Limit     int       `json:"l"`
	FilterKey string    `json:"f"`
	Principal string    `json:"u"`
}

func encodeTransferCursor(cursor transferJobCursor) string {
	return encodeJSONCursor(cursor)
}

func decodeTransferCursor(token string) (transferJobCursor, bool) {
	var cursor transferJobCursor
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil || json.Unmarshal(raw, &cursor) != nil || cursor.ID == "" || cursor.ProjectID == "" {
		return cursor, false
	}
	return cursor, true
}

// transferFilterKey binds a cursor to the exact filter set that produced it.
func transferFilterKey(filters map[string]string) string {
	return digest(filters["direction"] + "|" + filters["status"] + "|" + filters["jobType"])
}

// getTransferJob implements GET /transfer-jobs/{jobId}.
func (s *projectSession) getTransferJob(jobID string) (*projectResponse, error) {
	row, reject, err := s.loadTransferJob(jobID, "")
	if reject != nil || err != nil {
		return reject, err
	}
	if _, reject, err := s.transferProject(row.project); reject != nil || err != nil {
		return reject, err
	}
	if row.direction == "import" {
		return &projectResponse{status: 200, body: importJobView(row, s.principal)}, nil
	}
	return &projectResponse{status: 200, body: transferJobView(row, s.principal)}, nil
}

// cancelTransferJob implements POST /transfer-jobs/{jobId}/cancel.
func (s *projectSession) cancelTransferJob(jobID string) (*projectResponse, error) {
	row, reject, err := s.loadTransferJob(jobID, "")
	if reject != nil || err != nil {
		return reject, err
	}
	role, reject, err := s.transferProject(row.project)
	if reject != nil || err != nil {
		return reject, err
	}
	// Only the initiator or a Project administrator may cancel; every other
	// member sees the same masked 404 as a stranger.
	if row.createdBy == nil || (*row.createdBy != s.principal && role != "administrator") {
		return problem("NOT_FOUND"), nil
	}
	switch coreapi.TransferJobStatus(row.status) {
	case coreapi.TransferJobStatusQueued, coreapi.TransferJobStatusRunning, coreapi.TransferJobStatusPendingConfirm:
	default:
		return problem("TRANSFER_JOB_NOT_CANCELLABLE"), nil
	}
	// Cancelling is a queue mutation: an archived Project/Space freezes it while
	// an already produced artifact stays downloadable.
	var projectArchived, spaceArchived bool
	if err := s.tx.QueryRow(s.ctx, `SELECT p.lifecycle='archived',COALESCE(s.lifecycle='archived',false)
 FROM projects p LEFT JOIN spaces s ON s.id=$2 WHERE p.id=$1`, row.project, row.space).Scan(&projectArchived, &spaceArchived); err != nil {
		return nil, err
	}
	if projectArchived || spaceArchived {
		return problem("ARCHIVED"), nil
	}
	cancelled, err := scanTransferJob(s.tx.QueryRow(s.ctx, `UPDATE document_transfer_jobs
 SET status='cancelled',error_code=NULL,error_message=NULL,updated_at=clock_timestamp()
 WHERE id=$1 AND status IN ('pending_confirm','queued','running')
 RETURNING `+transferJobColumns, row.id))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("TRANSFER_JOB_NOT_CANCELLABLE"), nil
	}
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: transferJobView(cancelled, s.principal)}, nil
}

// deleteTransferJob implements DELETE /transfer-jobs/{jobId} (0.90.0): the
// initiator's or a Project administrator's early cleanup of one terminal
// record. It reclaims the stored artifact (or an import's staged package)
// before the retention sweep would and then deletes the drawer row; the
// transfer.job.v1 dispatch history is never rewritten. Deletion is record
// hygiene over an already-finished job, so an archived Project/Space does not
// freeze it — the same cleanup the sweep performs ignores lifecycle too.
func (s *projectSession) deleteTransferJob(jobID string) (*projectResponse, error) {
	row, reject, err := s.loadTransferJob(jobID, "")
	if reject != nil || err != nil {
		return reject, err
	}
	role, reject, err := s.transferProject(row.project)
	if reject != nil || err != nil {
		return reject, err
	}
	// Only the initiator or a Project administrator may delete; every other
	// member sees the same masked 404 as a stranger (and a revoked initiator
	// keeps nothing — including the right to purge the record).
	if row.createdBy == nil || (*row.createdBy != s.principal && role != "administrator") {
		return problem("NOT_FOUND"), nil
	}
	switch coreapi.TransferJobStatus(row.status) {
	case coreapi.TransferJobStatusSucceeded, coreapi.TransferJobStatusFailed,
		coreapi.TransferJobStatusCancelled, coreapi.TransferJobStatusExpired:
	default:
		// A record the Worker may still touch must never vanish under its
		// progress updates: cancel first, then delete the terminal state.
		return problem("TRANSFER_JOB_NOT_DELETABLE"), nil
	}
	// Collect the stored bytes: a succeeded/expired export's artifact tuple and
	// an import job's staged upload package (the sweep's two lifetimes).
	keys := make([]string, 0, 2)
	if row.artifactKey != nil && *row.artifactKey != "" {
		keys = append(keys, *row.artifactKey)
	}
	var preview struct {
		StorageKey string `json:"storageKey"`
	}
	if json.Unmarshal(row.previewPayload, &preview) == nil && preview.StorageKey != "" &&
		(row.artifactKey == nil || preview.StorageKey != *row.artifactKey) {
		keys = append(keys, preview.StorageKey)
	}
	// The status guard is re-evaluated in the DELETE itself so a job that turns
	// non-terminal between the reads above cannot be deleted by this caller.
	cmd, err := s.tx.Exec(s.ctx, `DELETE FROM document_transfer_jobs
 WHERE id=$1 AND status IN ('succeeded','failed','cancelled','expired')`, row.id)
	if err != nil {
		return nil, err
	}
	if cmd.RowsAffected() == 0 {
		return problem("TRANSFER_JOB_NOT_DELETABLE"), nil
	}
	// Reclaim stored objects only after the authoritative transaction commits,
	// preventing an unauthorized or failed-commit request from deleting live bytes.
	if s.storage != nil && len(keys) > 0 {
		store := s.storage
		deleteKeys := append([]string(nil), keys...)
		s.afterCommit = append(s.afterCommit, func() {
			for _, key := range deleteKeys {
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				if err := store.Delete(ctx, key); err != nil {
					slog.Default().Warn("transfer job object deletion failed after record removal", "key", key, "error", err.Error())
				}
				cancel()
			}
		})
	}
	return &projectResponse{status: 204}, nil
}

// getTransferJobArtifact implements GET /transfer-jobs/{jobId}/artifact: a
// live-authorized stream, never a signed URL or public link (ADR-061 D2).
func (s *projectSession) getTransferJobArtifact(jobID string) (*projectResponse, error) {
	row, reject, err := s.loadTransferJob(jobID, "")
	if reject != nil || err != nil {
		return reject, err
	}
	role, reject, err := s.transferProject(row.project)
	if reject != nil || err != nil {
		return reject, err
	}
	initiator := row.createdBy != nil && *row.createdBy == s.principal
	if !initiator && role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if coreapi.TransferJobStatus(row.status) == coreapi.TransferJobStatusExpired || !time.Now().Before(row.expiresAt) {
		return problem("TRANSFER_ARTIFACT_EXPIRED"), nil
	}
	if row.artifactKey == nil || row.artifactMedia == nil || row.artifactFilename == nil ||
		row.artifactSize == nil || row.artifactSha == nil {
		return problem("TRANSFER_ARTIFACT_UNAVAILABLE"), nil
	}
	// The artifact is read once the transaction has committed.
	return s.deferredRead(func(ctx context.Context, store ObjectStore) (*projectResponse, error) {
		if *row.artifactSize > inlineResourceVerifyLimit {
			_, length, statErr := store.StatMeta(ctx, *row.artifactKey)
			if statErr != nil {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			if length != *row.artifactSize {
				return nil, errors.New("transfer artifact bytes differ from committed metadata")
			}
			rc, streamErr := store.GetStream(ctx, *row.artifactKey, *row.artifactSize)
			if streamErr != nil {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			return &projectResponse{
				status:       200,
				stream:       storage.NewVerifiedReadCloser(rc, *row.artifactSize, *row.artifactSha, "transfer artifact"),
				streamLength: *row.artifactSize,
				contentType:  *row.artifactMedia,
				headers: map[string]string{
					"Content-Disposition": contentDisposition(*row.artifactFilename),
				},
			}, nil
		}
		data, err := store.Get(ctx, *row.artifactKey)
		if err != nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		if int64(len(data)) != *row.artifactSize || digest(string(data)) != *row.artifactSha {
			return nil, errors.New("transfer artifact bytes differ from committed metadata")
		}
		return &projectResponse{
			status:      200,
			raw:         data,
			contentType: *row.artifactMedia,
			headers: map[string]string{
				"Content-Disposition": contentDisposition(*row.artifactFilename),
			},
		}, nil
	})
}
