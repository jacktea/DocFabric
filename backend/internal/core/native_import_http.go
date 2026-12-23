package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
	"github.com/oapi-codegen/nullable"
)

// nativeStageSummary is the durable summary persisted in
// document_transfer_jobs.preview_payload for staged .dfpkg imports.
// storageKey MUST stay named "storageKey" so worker/transfer_cleanup.go and
// core/transfer_jobs.go:deleteTransferJob reclaim expired/cancelled uploads.
type nativeStageSummary struct {
	RequestKind        string                             `json:"requestKind"`
	IdempotencyKey     string                             `json:"idempotencyKey"`
	RequestFingerprint string                             `json:"requestFingerprint"`
	StorageKey         string                             `json:"storageKey"`
	FileName           string                             `json:"fileName"`
	MaxTreeDepth       int                                `json:"maxTreeDepth"`
	HasTopLevelFolder  bool                               `json:"hasTopLevelFolder"`
	Preview            coreapi.NativePackageImportPreview `json:"preview"`
}

func (s *projectSession) openNativeUploadArchive(upload importMultipart) (*nativepkg.Archive, io.Closer, *projectResponse) {
	cfg := s.api.transferConfig()
	opts := &nativepkg.ReadOptions{
		MaxDocuments: cfg.ImportMaxDocuments,
		MaxFiles:     cfg.ImportMaxFiles,
	}
	var (
		arch   *nativepkg.Archive
		closer io.Closer
		err    error
	)
	if upload.filePath != "" {
		arch, closer, err = nativepkg.OpenArchiveFile(upload.filePath, opts)
	} else {
		arch, err = nativepkg.OpenArchiveBytes(upload.file, opts)
	}
	if err != nil {
		return nil, nil, nativePkgErrorProblem(err)
	}
	return arch, closer, nil
}

func (s *projectSession) findStagedNativePreview(project, requestKind, key, fingerprint string) (*projectResponse, *projectResponse, error) {
	var existingID, existingFP string
	err := s.tx.QueryRow(s.ctx, `SELECT id,COALESCE(preview_payload->>'requestFingerprint','')
 FROM document_transfer_jobs
 WHERE project_id=$1 AND created_by_user_id=$2
   AND COALESCE(preview_payload->>'requestKind','')=$3
   AND COALESCE(preview_payload->>'idempotencyKey','')=$4
   AND created_at > clock_timestamp()-interval '24 hours'
 ORDER BY created_at DESC, id DESC LIMIT 1`, project, s.principal, requestKind, key).
		Scan(&existingID, &existingFP)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if existingFP != fingerprint {
		return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	row, reject, err := s.loadTransferJob(existingID, project)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	preview, err := stagedNativePreview(row)
	if err != nil {
		return nil, nil, err
	}
	return nil, &projectResponse{status: http.StatusOK, body: preview}, nil
}

func stagedNativePreview(row transferJobRow) (coreapi.NativePackageImportPreview, error) {
	var stored nativeStageSummary
	if len(row.previewPayload) == 0 || json.Unmarshal(row.previewPayload, &stored) != nil ||
		stored.StorageKey == "" || stored.Preview.SourceSha256 == "" {
		return coreapi.NativePackageImportPreview{}, errors.New("staged native package preview is unreadable")
	}
	p := stored.Preview
	p.Warnings = ImportWarningsOrEmpty(p.Warnings)
	if p.BlockingErrors == nil {
		p.BlockingErrors = []coreapi.ImportBlockingError{}
	}
	if p.MissingSnippets == nil {
		p.MissingSnippets = []coreapi.NativePackageMissingSnippet{}
	}
	if p.SlugAdjustments == nil {
		p.SlugAdjustments = []coreapi.NativePackageSlugAdjustment{}
	}
	p.PreviewJobId = nullable.NewNullableWithValue(coreapi.Id(row.id))
	p.ExpiresAt = nullable.NewNullableWithValue(row.expiresAt.UTC())
	return p, nil
}

func (s *projectSession) previewProjectSpaceImport(projectID string, reader *multipart.Reader) (*projectResponse, error) {
	if !idPattern.MatchString(projectID) {
		return invalid("/projectId"), nil
	}
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	cfg := s.api.transferConfig()
	upload, reject, err := s.readImportMultipart(reader, map[string]bool{
		"file": true, "fileName": true, "contentSha256": true,
	}, cfg.ImportArchiveMaxBytes, "archive_upload")
	if reject != nil || err != nil {
		return reject, err
	}
	if upload.fileName == "" {
		return invalid("/fileName"), nil
	}
	if importFormatOfUpload(upload.fileName, upload) != "native_package" {
		return importUnsupportedFormatFor("native_package"), nil
	}
	if digestVal := upload.value("contentSha256"); digestVal != "" {
		if !sha256Pattern.MatchString(digestVal) || digestVal != upload.digest() {
			return invalid("/contentSha256"), nil
		}
	}
	fingerprint := digest("native-project-space-preview|" + upload.fileName + "|" + upload.digest())
	if replay, hit, err := s.findStagedNativePreview(projectID, importNativeProjectSpacePreviewRequest, key, fingerprint); err != nil || hit != nil || replay != nil {
		if hit != nil {
			return hit, nil
		}
		if replay != nil {
			return replay, nil
		}
		return nil, err
	}
	arch, closer, pkgReject := s.openNativeUploadArchive(upload)
	if pkgReject != nil {
		return pkgReject, nil
	}
	if closer != nil {
		defer func() { _ = closer.Close() }()
	}
	if arch.Manifest.Kind != nativepkg.KindSpace || arch.Space == nil {
		return problem("INVALID_PACKAGE_KIND"), nil
	}
	var orgID string
	if err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", projectID).Scan(&orgID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	analysis, aReject, err := analyzeNativePackagePreview(
		s.ctx, s.tx, orgID, projectID, "", "", "", s.principal, string(p.Authorization.Role),
		arch, nativePreviewNewSpace, upload.digest(), int(upload.size()),
	)
	if aReject != nil || err != nil {
		return aReject, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	jobID := s.plannedID("project-space-import-preview", "trj")
	expiresAt := time.Now().Add(ImportPreviewTTL)
	storageKey := s.storage.Key("transfer/imports/" + orgID + "/" + jobID + "/upload.dfpkg")
	var putErr error
	if upload.filePath != "" {
		putErr = s.putFile(storageKey, upload.filePath, upload.fileSize, upload.sha256, nativepkg.MIMEType)
	} else {
		putErr = s.put(storageKey, upload.file, nativepkg.MIMEType)
	}
	if putErr != nil {
		if errors.Is(putErr, errStagedObjectsChanged) {
			return nil, putErr
		}
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	s.stageObjectCleanup(storageKey)
	preview := buildNativePreviewResponse(arch, analysis, jobID, expiresAt)
	summary := nativeStageSummary{
		RequestKind:        importNativeProjectSpacePreviewRequest,
		IdempotencyKey:     key,
		RequestFingerprint: fingerprint,
		StorageKey:         storageKey,
		FileName:           upload.fileName,
		MaxTreeDepth:       analysis.MaxTreeDepth,
		HasTopLevelFolder:  analysis.HasTopLevelFolder,
		Preview:            preview,
	}
	summaryRaw, err := json.Marshal(summary)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `
 INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,created_by_user_id,
  direction,job_type,status,input_payload,preview_payload,expires_at,progress_current,progress_total)
 VALUES($1,$2,$3,NULL,$4,'import','import_new_space_native','pending_confirm','{}'::jsonb,$5::jsonb,$6,0,$7)`,
		jobID, orgID, projectID, s.principal, string(summaryRaw), expiresAt, arch.Manifest.Stats.DocumentCount); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: preview}, nil
}

func parseProjectSpaceImportCommitBody(body map[string]json.RawMessage) (previewJobID string, nameOverride, slugOverride *string, fallbackMode string, reject *projectResponse) {
	allowed := map[string]bool{
		"previewJobId":        true,
		"name":                true,
		"slug":                true,
		"snippetFallbackMode": true,
	}
	for k := range body {
		if !allowed[k] {
			return "", nil, nil, "", invalid("/" + k)
		}
	}
	rawPreview, ok := body["previewJobId"]
	if !ok || json.Unmarshal(rawPreview, &previewJobID) != nil || !idPattern.MatchString(previewJobID) {
		return "", nil, nil, "", invalid("/previewJobId")
	}
	if rawName, hasName := body["name"]; hasName && string(rawName) != "null" {
		var nameVal string
		if json.Unmarshal(rawName, &nameVal) != nil {
			return "", nil, nil, "", invalid("/name")
		}
		trimmed := strings.TrimSpace(nameVal)
		if runes := len([]rune(trimmed)); runes < 1 || runes > 200 {
			return "", nil, nil, "", invalid("/name")
		}
		nameOverride = &trimmed
	}
	if rawSlug, hasSlug := body["slug"]; hasSlug && string(rawSlug) != "null" {
		var slugVal string
		if json.Unmarshal(rawSlug, &slugVal) != nil {
			return "", nil, nil, "", invalid("/slug")
		}
		trimmed := strings.TrimSpace(slugVal)
		if len(trimmed) < 3 || len(trimmed) > 64 || !spaceSlugPattern.MatchString(trimmed) {
			return "", nil, nil, "", invalid("/slug")
		}
		slugOverride = &trimmed
	}
	fallbackMode = "strict"
	if rawMode, hasMode := body["snippetFallbackMode"]; hasMode && string(rawMode) != "null" {
		var modeVal string
		if json.Unmarshal(rawMode, &modeVal) != nil || (modeVal != "strict" && modeVal != "inline_expand") {
			return "", nil, nil, "", invalid("/snippetFallbackMode")
		}
		fallbackMode = modeVal
	}
	return previewJobID, nameOverride, slugOverride, fallbackMode, nil
}

func (s *projectSession) commitProjectSpaceImport(projectID string) (*projectResponse, error) {
	if !idPattern.MatchString(projectID) {
		return invalid("/projectId"), nil
	}
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	previewJobID, nameOverride, slugOverride, fallbackMode, bReject := parseProjectSpaceImportCommitBody(s.wire.body)
	if bReject != nil {
		return bReject, nil
	}
	nameFP, slugFP := "", ""
	if nameOverride != nil {
		nameFP = *nameOverride
	}
	if slugOverride != nil {
		slugFP = *slugOverride
	}
	fingerprint := digest("native-project-space-commit|" + previewJobID + "|" + nameFP + "|" + slugFP + "|" + fallbackMode)
	row, reject, err := s.loadTransferJob(previewJobID, projectID)
	if reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusNotFound {
			return importPreviewExpiredProblem(), nil
		}
		return reject, err
	}
	if row.direction != "import" || row.jobType != "import_new_space_native" ||
		row.space != nil || row.createdBy == nil || *row.createdBy != s.principal {
		return importPreviewExpiredProblem(), nil
	}
	switch coreapi.TransferJobStatus(row.status) {
	case coreapi.TransferJobStatusPendingConfirm:
		if !time.Now().Before(row.expiresAt) {
			return importPreviewExpiredProblem(), nil
		}
	case coreapi.TransferJobStatusQueued, coreapi.TransferJobStatusRunning,
		coreapi.TransferJobStatusSucceeded, coreapi.TransferJobStatusFailed:
		if replay, hit, err := replayCommittedArchive(row, s.principal, key, fingerprint); err != nil || hit != nil || replay != nil {
			if hit != nil {
				return hit, nil
			}
			if replay != nil {
				return replay, nil
			}
			return nil, err
		}
		return importPreviewExpiredProblem(), nil
	default:
		return importPreviewExpiredProblem(), nil
	}
	var stored nativeStageSummary
	if len(row.previewPayload) == 0 || json.Unmarshal(row.previewPayload, &stored) != nil || stored.StorageKey == "" {
		return importPreviewExpiredProblem(), nil
	}
	if !canApproveSnippets(string(p.Authorization.Role)) && len(stored.Preview.MissingSnippets) > 0 && fallbackMode != "inline_expand" {
		return snippetApprovalForbiddenProblem(stored.Preview.MissingSnippets), nil
	}
	payload := map[string]any{
		"mode":                string(NativeImportModeNewSpace),
		"organizationId":      row.organization,
		"projectId":           projectID,
		"fileName":            stored.FileName,
		"sourceSha256":        string(stored.Preview.SourceSha256),
		"storageKey":          stored.StorageKey,
		"progressTotal":       stored.Preview.DocumentCount,
		"spaceNameOverride":   nameOverride,
		"spaceSlugOverride":   slugOverride,
		"snippetFallbackMode": fallbackMode,
		"previewWarnings":     ImportWarningsOrEmpty(stored.Preview.Warnings),
		"_idempotencyKey":     key,
		"_requestFingerprint": fingerprint,
	}
	payloadRaw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	updated, err := scanTransferJob(s.tx.QueryRow(s.ctx, `UPDATE document_transfer_jobs
 SET status='queued',input_payload=$2::jsonb,progress_current=0,progress_total=$3,
     available_at=clock_timestamp(),updated_at=clock_timestamp()
 WHERE id=$1 AND status='pending_confirm'
 RETURNING `+transferJobColumns, previewJobID, string(payloadRaw), stored.Preview.DocumentCount))
	if errors.Is(err, pgx.ErrNoRows) {
		return importPreviewExpiredProblem(), nil
	}
	if err != nil {
		return nil, err
	}
	event := map[string]any{
		"jobId":          updated.id,
		"jobType":        updated.jobType,
		"direction":      "import",
		"organizationId": updated.organization,
		"projectId":      updated.project,
		"spaceId":        nil,
		"actorId":        s.principal,
		"operation":      "transfer-job-create",
	}
	eventRaw, err := json.Marshal(event)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO outbox_events (id,project_id,event_type,aggregate_id,payload,occurred_at)
 VALUES ($1,$2,'transfer.job.v1',$3,$4::jsonb,clock_timestamp())`,
		newEntityID("evt"), projectID, updated.id, string(eventRaw)); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusAccepted, body: importJobView(updated, s.principal)}, nil
}

func (s *projectSession) stageNativeSpaceImport(scope spaceImportScope, key string, upload importMultipart) (*projectResponse, error) {
	fingerprint := digest("native-space-preview|" + scope.space + "|" + upload.fileName + "|" + upload.digest())
	if replay, hit, err := s.findStagedNativePreview(scope.project, importNativeSpacePreviewRequest, key, fingerprint); err != nil || hit != nil || replay != nil {
		if hit != nil {
			return hit, nil
		}
		if replay != nil {
			return replay, nil
		}
		return nil, err
	}
	arch, closer, pkgReject := s.openNativeUploadArchive(upload)
	if pkgReject != nil {
		return pkgReject, nil
	}
	if closer != nil {
		defer func() { _ = closer.Close() }()
	}
	var orgID string
	if err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", scope.project).Scan(&orgID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	projectRole, err := projectRoleFor(s.ctx, s.tx, scope.project, s.principal)
	if err != nil {
		return nil, err
	}
	analysis, aReject, err := analyzeNativePackagePreview(
		s.ctx, s.tx, orgID, scope.project, scope.space, "", "", s.principal, projectRole,
		arch, nativePreviewExistingSpace, upload.digest(), int(upload.size()),
	)
	if aReject != nil || err != nil {
		return aReject, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	jobID := s.plannedID("space-native-import-preview", "trj")
	expiresAt := time.Now().Add(ImportPreviewTTL)
	storageKey := s.storage.Key("transfer/imports/" + orgID + "/" + jobID + "/upload.dfpkg")
	var putErr error
	if upload.filePath != "" {
		putErr = s.putFile(storageKey, upload.filePath, upload.fileSize, upload.sha256, nativepkg.MIMEType)
	} else {
		putErr = s.put(storageKey, upload.file, nativepkg.MIMEType)
	}
	if putErr != nil {
		if errors.Is(putErr, errStagedObjectsChanged) {
			return nil, putErr
		}
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	s.stageObjectCleanup(storageKey)
	preview := buildNativePreviewResponse(arch, analysis, jobID, expiresAt)
	summary := nativeStageSummary{
		RequestKind:        importNativeSpacePreviewRequest,
		IdempotencyKey:     key,
		RequestFingerprint: fingerprint,
		StorageKey:         storageKey,
		FileName:           upload.fileName,
		MaxTreeDepth:       analysis.MaxTreeDepth,
		HasTopLevelFolder:  analysis.HasTopLevelFolder,
		Preview:            preview,
	}
	summaryRaw, err := json.Marshal(summary)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `
 INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,created_by_user_id,
  direction,job_type,status,input_payload,preview_payload,expires_at,progress_current,progress_total)
 VALUES($1,$2,$3,$4,$5,'import','import_space_native','pending_confirm','{}'::jsonb,$6::jsonb,$7,0,$8)`,
		jobID, orgID, scope.project, scope.space, s.principal, string(summaryRaw), expiresAt, arch.Manifest.Stats.DocumentCount); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: preview}, nil
}

func (s *projectSession) commitNativeSpacePreview(scope spaceImportScope, key string, upload importMultipart) (*projectResponse, error) {
	if upload.hasFile() || upload.value("fileName") != "" || upload.value("title") != "" ||
		upload.value("slug") != "" || upload.value("sourceSha256") != "" || upload.value("position") != "" ||
		upload.value("locale") != "" || upload.value("audience") != "" {
		return invalid("/source"), nil
	}
	previewJobID := upload.value("previewJobId")
	if previewJobID == "" || !idPattern.MatchString(previewJobID) {
		return invalid("/previewJobId"), nil
	}
	parentNodeID := upload.value("parentNodeId")
	if parentNodeID != "" && !idPattern.MatchString(parentNodeID) {
		return invalid("/parentNodeId"), nil
	}
	assetFolderID := upload.value("assetFolderId")
	if assetFolderID != "" && !idPattern.MatchString(assetFolderID) {
		return invalid("/assetFolderId"), nil
	}
	fallbackMode := upload.value("snippetFallbackMode")
	if fallbackMode == "" {
		fallbackMode = "strict"
	} else if fallbackMode != "strict" && fallbackMode != "inline_expand" {
		return invalid("/snippetFallbackMode"), nil
	}
	fingerprint := digest("native-space-commit|" + scope.space + "|" + previewJobID + "|" + parentNodeID + "|" + assetFolderID + "|" + fallbackMode)
	row, reject, err := s.loadTransferJob(previewJobID, scope.project)
	if reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusNotFound {
			return importPreviewExpiredProblem(), nil
		}
		return reject, err
	}
	if row.direction != "import" || row.jobType != "import_space_native" ||
		row.space == nil || *row.space != scope.space || row.createdBy == nil || *row.createdBy != s.principal {
		return importPreviewExpiredProblem(), nil
	}
	var stored nativeStageSummary
	if len(row.previewPayload) == 0 || json.Unmarshal(row.previewPayload, &stored) != nil || stored.StorageKey == "" {
		return importPreviewExpiredProblem(), nil
	}
	if stored.Preview.Kind == coreapi.NativePackageImportPreviewKindDocument {
		if replay, hit, err := s.findImportDocumentCreateReplay(scope.space, key, fingerprint); err != nil || hit != nil || replay != nil {
			if hit != nil {
				return hit, nil
			}
			if replay != nil {
				return replay, nil
			}
			return nil, err
		}
	}
	switch coreapi.TransferJobStatus(row.status) {
	case coreapi.TransferJobStatusPendingConfirm:
		if !time.Now().Before(row.expiresAt) {
			return importPreviewExpiredProblem(), nil
		}
	case coreapi.TransferJobStatusQueued, coreapi.TransferJobStatusRunning,
		coreapi.TransferJobStatusSucceeded, coreapi.TransferJobStatusFailed:
		if replay, hit, err := replayCommittedArchive(row, s.principal, key, fingerprint); err != nil || hit != nil || replay != nil {
			if hit != nil {
				return hit, nil
			}
			if replay != nil {
				return replay, nil
			}
			return nil, err
		}
		return importPreviewExpiredProblem(), nil
	default:
		return importPreviewExpiredProblem(), nil
	}

	if parentNodeID != "" {
		var parentKind string
		pErr := s.tx.QueryRow(s.ctx, `SELECT kind FROM space_nodes WHERE space_id=$1 AND id=$2`, scope.space, parentNodeID).Scan(&parentKind)
		if errors.Is(pErr, pgx.ErrNoRows) {
			return invalid("/parentNodeId"), nil
		}
		if pErr != nil {
			return nil, pErr
		}
		if stored.HasTopLevelFolder && parentKind != "folder" {
			return invalid("/parentNodeId"), nil
		}
		depth, dErr := spaceNodeDepthTx(s.ctx, s.tx, scope.space, parentNodeID)
		if dErr != nil {
			return nil, dErr
		}
		subtreeDepth := stored.MaxTreeDepth
		if subtreeDepth < 1 {
			subtreeDepth = 1
		}
		if depth == 0 {
			return invalid("/parentNodeId"), nil
		}
		if depth+subtreeDepth > maxSpaceTreeDepth {
			return importTreeDepthExceededProblem(depth + subtreeDepth), nil
		}
	}
	if assetFolderID != "" {
		if _, reject, err := resolveImportAssetFolder(s.ctx, s.tx, scope.project, assetFolderID); reject != nil || err != nil {
			return reject, err
		}
	}
	projectRole, err := projectRoleFor(s.ctx, s.tx, scope.project, s.principal)
	if err != nil {
		return nil, err
	}
	if !canApproveSnippets(projectRole) && len(stored.Preview.MissingSnippets) > 0 && fallbackMode != "inline_expand" {
		return snippetApprovalForbiddenProblem(stored.Preview.MissingSnippets), nil
	}

	if stored.Preview.Kind == coreapi.NativePackageImportPreviewKindSpace {
		payload := map[string]any{
			"mode":                string(NativeImportModeExistingSpace),
			"organizationId":      row.organization,
			"projectId":           scope.project,
			"spaceId":             scope.space,
			"parentNodeId":        parentNodeID,
			"assetFolderId":       assetFolderID,
			"fileName":            stored.FileName,
			"sourceSha256":        string(stored.Preview.SourceSha256),
			"storageKey":          stored.StorageKey,
			"progressTotal":       stored.Preview.DocumentCount,
			"snippetFallbackMode": fallbackMode,
			"previewWarnings":     ImportWarningsOrEmpty(stored.Preview.Warnings),
			"_idempotencyKey":     key,
			"_requestFingerprint": fingerprint,
		}
		payloadRaw, err := json.Marshal(payload)
		if err != nil {
			return nil, err
		}
		updated, err := scanTransferJob(s.tx.QueryRow(s.ctx, `UPDATE document_transfer_jobs
 SET status='queued',input_payload=$2::jsonb,progress_current=0,progress_total=$3,
     available_at=clock_timestamp(),updated_at=clock_timestamp()
 WHERE id=$1 AND status='pending_confirm'
 RETURNING `+transferJobColumns, previewJobID, string(payloadRaw), stored.Preview.DocumentCount))
		if errors.Is(err, pgx.ErrNoRows) {
			return importPreviewExpiredProblem(), nil
		}
		if err != nil {
			return nil, err
		}
		event := map[string]any{
			"jobId":          updated.id,
			"jobType":        updated.jobType,
			"direction":      "import",
			"organizationId": updated.organization,
			"projectId":      updated.project,
			"spaceId":        scope.space,
			"actorId":        s.principal,
			"operation":      "transfer-job-create",
		}
		eventRaw, err := json.Marshal(event)
		if err != nil {
			return nil, err
		}
		if _, err := s.tx.Exec(s.ctx, `INSERT INTO outbox_events (id,project_id,event_type,aggregate_id,payload,occurred_at)
 VALUES ($1,$2,'transfer.job.v1',$3,$4::jsonb,clock_timestamp())`,
			newEntityID("evt"), scope.project, updated.id, string(eventRaw)); err != nil {
			return nil, err
		}
		return &projectResponse{status: http.StatusAccepted, body: importJobView(updated, s.principal)}, nil
	}

	// Single-document native package: commit synchronously OUTSIDE the read-only
	// admission transaction (ADR-074) via response.deferred.
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	principal := s.principal
	pool := s.api.db
	store := s.storage
	storageKey := stored.StorageKey
	expectedSHA := string(stored.Preview.SourceSha256)
	previewWarnings := ImportWarningsOrEmpty(stored.Preview.Warnings)
	orgID := row.organization
	var parentPtr *string
	if parentNodeID != "" {
		p := parentNodeID
		parentPtr = &p
	}
	return &projectResponse{
		status: http.StatusOK,
		deferred: func(ctx context.Context) (*projectResponse, error) {
			tmpFile, err := os.CreateTemp("", "docfabric-native-sync-*.dfpkg")
			if err != nil {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			tmpPath := tmpFile.Name()
			defer func() { _ = os.Remove(tmpPath) }()
			rc, getErr := store.GetStream(ctx, storageKey, 0)
			if getErr != nil {
				_ = tmpFile.Close()
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			hasher := sha256.New()
			_, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), rc)
			closeRC := rc.Close()
			closeTmp := tmpFile.Close()
			if copyErr != nil || closeRC != nil || closeTmp != nil {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			if hex.EncodeToString(hasher.Sum(nil)) != expectedSHA {
				return problem("PACKAGE_INTEGRITY_FAILED"), nil
			}
			cfg := s.api.transferConfig()
			arch, closer, err := nativepkg.OpenArchiveFile(tmpPath, &nativepkg.ReadOptions{
				MaxDocuments: cfg.ImportMaxDocuments,
				MaxFiles:     cfg.ImportMaxFiles,
			})
			if err != nil {
				return nativePkgErrorProblem(err), nil
			}
			if closer != nil {
				defer func() { _ = closer.Close() }()
			}
			var createdResp *projectResponse
			res, err := CommitNativePackageImport(ctx, pool, store, NativeImportCommitInput{
				Mode:                NativeImportModeExistingSpace,
				OrganizationID:      orgID,
				ProjectID:           scope.project,
				SpaceID:             scope.space,
				ActorID:             principal,
				ParentNodeID:        parentNodeID,
				AssetFolderID:       assetFolderID,
				SnippetFallbackMode: fallbackMode,
				Archive:             arch,
				PreviewWarnings:     previewWarnings,
				VerifyFence: func(vCtx context.Context, tx pgx.Tx) error {
					var status string
					var expiresAt time.Time
					qErr := tx.QueryRow(vCtx, `SELECT status, expires_at FROM document_transfer_jobs WHERE id=$1 FOR UPDATE`, previewJobID).Scan(&status, &expiresAt)
					if errors.Is(qErr, pgx.ErrNoRows) {
						return ErrImportPreviewExpired
					}
					if qErr != nil {
						return qErr
					}
					if status != "pending_confirm" || !time.Now().Before(expiresAt) {
						return ErrImportPreviewExpired
					}
					return nil
				},
				OnCommitTx: func(cCtx context.Context, tx pgx.Tx, commitRes NativeImportCommitResult) error {
					docLocale := commitRes.CreatedDocLocale
					if docLocale == "" {
						var defLoc *string
						_ = tx.QueryRow(cCtx, `SELECT NULLIF(default_locale,'') FROM spaces WHERE id=$1`, scope.space).Scan(&defLoc)
						if defLoc != nil && localePattern.MatchString(*defLoc) {
							docLocale = *defLoc
						} else {
							docLocale = "zh-CN"
						}
					}
					var docKindPtr *coreapi.DocumentKind
					if commitRes.CreatedDocKind != "" {
						dk := coreapi.DocumentKind(commitRes.CreatedDocKind)
						docKindPtr = &dk
					}
					imported := coreapi.ImportedDocument{
						DocumentId:         coreapi.Id(commitRes.CreatedDocumentID),
						DocumentKind:       docKindPtr,
						ProjectId:          scope.project,
						SpaceId:            scope.space,
						Locale:             coreapi.Locale(docLocale),
						Title:              coreapi.Name(commitRes.CreatedDocTitle),
						Slug:               coreapi.ContentSlug(commitRes.CreatedDocSlug),
						ParentNodeId:       importParentNodeID(parentPtr),
						Position:           commitRes.CreatedDocPosition,
						WorkingCopyVersion: commitRes.CreatedDocVersion,
						Warnings:           ImportWarningsOrEmpty(commitRes.Warnings),
					}
					etagVal := strconv.Quote(commitRes.CreatedDocVersion)
					createdRaw, mErr := json.Marshal(imported)
					if mErr != nil {
						return mErr
					}
					if _, dErr := tx.Exec(cCtx, `DELETE FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3`,
						principal, scope.space, key); dErr != nil {
						return dErr
					}
					if _, iErr := tx.Exec(cCtx, `INSERT INTO document_create_requests(principal_id,space_id,request_key,fingerprint,document_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
						principal, scope.space, key, fingerprint, commitRes.CreatedDocumentID, createdRaw, etagVal); iErr != nil {
						return iErr
					}
					inPayload, _ := json.Marshal(map[string]any{
						"mode":                string(NativeImportModeExistingSpace),
						"spaceId":             scope.space,
						"parentNodeId":        parentNodeID,
						"assetFolderId":       assetFolderID,
						"snippetFallbackMode": fallbackMode,
						"_idempotencyKey":     key,
						"_requestFingerprint": fingerprint,
					})
					outPayload, _ := json.Marshal(map[string]any{
						"foldersCreated":   commitRes.FoldersCreated,
						"documentsCreated": commitRes.DocumentsCreated,
						"variantsCreated":  commitRes.VariantsCreated,
						"filesCreated":     commitRes.FilesCreated,
						"boardsCreated":    commitRes.BoardsCreated,
						"assetsUploaded":   commitRes.AssetsUploaded,
						"assetsReused":     commitRes.AssetsReused,
						"drawingsCreated":  commitRes.DrawingsCreated,
						"drawingsReused":   commitRes.DrawingsReused,
						"snippetsCreated":  commitRes.SnippetsCreated,
						"snippetsReused":   commitRes.SnippetsReused,
						"linksResolved":    commitRes.LinksResolved,
						"linksUnresolved":  commitRes.LinksUnresolved,
						"warnings":         ImportWarningsOrEmpty(commitRes.Warnings),
					})
					if _, uErr := tx.Exec(cCtx, `UPDATE document_transfer_jobs
 SET status='succeeded',input_payload=$2::jsonb,result_payload=$3::jsonb,
     progress_current=1,progress_total=1,error_code=NULL,error_message=NULL,updated_at=clock_timestamp()
 WHERE id=$1 AND status='pending_confirm'`, previewJobID, string(inPayload), string(outPayload)); uErr != nil {
						return uErr
					}
					createdResp = &projectResponse{status: http.StatusCreated, body: imported, etag: etagVal}
					return nil
				},
			})
			if err != nil {
				return mapNativeSyncCommitError(err, parentNodeID, scope.space, pool, ctx), nil
			}
			_ = res
			delCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			if delErr := store.Delete(delCtx, storageKey); delErr != nil {
				slog.Default().Warn("consumed native single-doc staging object could not be deleted", "key", storageKey, "error", delErr.Error())
			}
			cancel()
			return createdResp, nil
		},
	}, nil
}

func mapNativeSyncCommitError(err error, parentNodeID, spaceID string, pool interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, ctx context.Context) *projectResponse {
	var snipErr *SnippetApprovalError
	if errors.As(err, &snipErr) {
		return snippetApprovalForbiddenProblem(snipErr.Missing)
	}
	switch {
	case errors.Is(err, ErrImportPreviewExpired):
		return importPreviewExpiredProblem()
	case errors.Is(err, ErrImportArchived):
		return problem("ARCHIVED")
	case errors.Is(err, ErrImportForbidden):
		return problem("FORBIDDEN")
	case errors.Is(err, ErrImportInvalidPackageKind):
		return problem("INVALID_PACKAGE_KIND")
	case errors.Is(err, ErrImportTreeDepthExceeded):
		depth := maxSpaceTreeDepth + 1
		if parentNodeID != "" && pool != nil {
			var pd int
			_ = pool.QueryRow(ctx, `WITH RECURSIVE anc AS (
				SELECT id, parent_node_id, 1 AS d FROM space_nodes WHERE space_id=$1 AND id=$2
				UNION ALL
				SELECT n.id, n.parent_node_id, anc.d + 1 FROM space_nodes n JOIN anc ON n.id = anc.parent_node_id WHERE n.space_id=$1
			) SELECT COALESCE(MAX(d),0) FROM anc`, spaceID, parentNodeID).Scan(&pd)
			if pd+1 > depth {
				depth = pd + 1
			}
		}
		return importTreeDepthExceededProblem(depth)
	case errors.Is(err, ErrImportParentInvalid):
		return invalid("/parentNodeId")
	case errors.Is(err, ErrImportScopeGone):
		return problem("NOT_FOUND")
	case errors.Is(err, ErrImportImageStorage):
		return problem("STORAGE_UNAVAILABLE")
	case errors.Is(err, ErrImportBodyInvalid):
		return invalid("/file")
	default:
		slog.Default().Error("native single-document sync commit failed", "error", err.Error())
		return problem("INTERNAL_ERROR")
	}
}

func crossKindOverwriteProblem(incomingKind, targetKind string) *projectResponse {
	resp := problem("INVALID_PACKAGE_KIND")
	body := resp.body.(map[string]any)
	body["detail"] = fmt.Sprintf("跨类型覆盖被拦截：无法将 %s 内容导入覆盖到 %s 文档", incomingKind, targetKind)
	return resp
}

func emptyKDocPlaceholder() coreapi.EditorialKDoc {
	doc, _ := source.ToCoreAPIKDoc(map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{},
	})
	return doc
}

func (s *projectSession) previewNativeDocumentImport(scope documentImportScope, upload importMultipart) (*projectResponse, error) {
	arch, closer, pkgReject := s.openNativeUploadArchive(upload)
	if pkgReject != nil {
		return pkgReject, nil
	}
	if closer != nil {
		defer func() { _ = closer.Close() }()
	}
	if arch.Manifest.Kind != nativepkg.KindDocument || len(arch.Documents) != 1 {
		return problem("INVALID_PACKAGE_KIND"), nil
	}
	targetKind := scope.documentKind
	if targetKind == "" {
		targetKind = "kdoc"
	}
	incomingKind := string(arch.Documents[0].Document.EffectiveKind())
	if incomingKind != targetKind {
		return crossKindOverwriteProblem(incomingKind, targetKind), nil
	}
	if targetKind == "file" {
		fe, ok := arch.FileForDocument(arch.Documents[0].Document.OriginalID)
		if !ok {
			return problem("INVALID_PACKAGE_STRUCTURE"), nil
		}
		policy := s.api.activeFileUploadPolicy()
		if policy.isBlockedExtension(fe.OriginalFilename) {
			return fileExtensionBlockedProblem(), nil
		}
		if fe.ByteSize > policy.maxBytes {
			return filePayloadTooLargeProblem(policy.maxBytes), nil
		}
		r, reject, err := s.loadDocument(scope.document, false)
		if reject != nil || err != nil {
			return reject, err
		}
		var orgID string
		if err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", scope.project).Scan(&orgID); err != nil {
			return nil, err
		}
		currentRep, err := s.documentRepresentation(r, orgID)
		if err != nil {
			return nil, err
		}
		etagVal := documentETag(currentRep, r.version)
		dk := coreapi.File
		fv := coreapi.DocumentImportPreviewFormatVersion(arch.Manifest.FormatVersion)
		origName := fe.OriginalFilename
		preview := coreapi.DocumentImportPreview{
			DocumentId:         scope.document,
			Locale:             coreapi.Locale(scope.locale),
			Format:             coreapi.DocumentImportPreviewFormatNativePackage,
			DocumentKind:       &dk,
			FormatVersion:      &fv,
			OriginalFilename:   &origName,
			SuggestedTitle:     normalizeNativeTitle(fe.Title),
			Body:               emptyKDocPlaceholder(),
			Images:             []coreapi.ImportImageRef{},
			Warnings:           []coreapi.ImportWarning{},
			SourceSha256:       upload.digest(),
			ByteSize:           int(fe.ByteSize),
			WorkingCopyVersion: strings.Trim(etagVal, `"`),
		}
		return &projectResponse{status: http.StatusOK, body: preview, etag: etagVal}, nil
	}
	if targetKind == "board" {
		be, ok := arch.BoardForDocument(arch.Documents[0].Document.OriginalID)
		if !ok {
			return problem("INVALID_PACKAGE_STRUCTURE"), nil
		}
		draft, reject, err := s.loadBoardDraftRow(scope.document, false)
		if reject != nil || err != nil {
			return reject, err
		}
		etagVal := boardDraftETag(draft)
		dk := coreapi.Board
		fv := coreapi.DocumentImportPreviewFormatVersion(arch.Manifest.FormatVersion)
		preview := coreapi.DocumentImportPreview{
			DocumentId:         scope.document,
			Locale:             coreapi.Locale(scope.locale),
			Format:             coreapi.DocumentImportPreviewFormatNativePackage,
			DocumentKind:       &dk,
			FormatVersion:      &fv,
			SuggestedTitle:     normalizeNativeTitle(be.Title),
			Body:               emptyKDocPlaceholder(),
			Images:             []coreapi.ImportImageRef{},
			Warnings:           []coreapi.ImportWarning{},
			SourceSha256:       upload.digest(),
			ByteSize:           int(upload.size()),
			WorkingCopyVersion: strings.Trim(etagVal, `"`),
		}
		return &projectResponse{status: http.StatusOK, body: preview, etag: etagVal}, nil
	}
	var orgID string
	if err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", scope.project).Scan(&orgID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	projectRole, err := projectRoleFor(s.ctx, s.tx, scope.project, s.principal)
	if err != nil {
		return nil, err
	}
	analysis, aReject, err := analyzeNativePackagePreview(
		s.ctx, s.tx, orgID, scope.project, "", scope.document, scope.locale, s.principal, projectRole,
		arch, nativePreviewDocumentApply, upload.digest(), int(upload.size()),
	)
	if aReject != nil || err != nil {
		return aReject, err
	}
	current, err := s.draftRepresentation(scope.document, scope.locale, scope.role)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	resSummary := analysis.Resources
	requiresReviewer := analysis.RequiresReviewer
	preview := coreapi.DocumentImportPreview{
		DocumentId:                  scope.document,
		Locale:                      coreapi.Locale(scope.locale),
		Format:                      coreapi.DocumentImportPreviewFormatNativePackage,
		SuggestedTitle:              analysis.PrimaryTitle,
		Body:                        analysis.PrimaryBody,
		Images:                      []coreapi.ImportImageRef{},
		Warnings:                    ImportWarningsOrEmpty(analysis.Warnings),
		SourceSha256:                analysis.SourceSHA256,
		ByteSize:                    analysis.ByteSize,
		WorkingCopyVersion:          current.WorkingCopyVersion,
		NativeVariants:              nullable.NewNullableWithValue(analysis.VariantPreviews),
		NativeResources:             nullable.NewNullableWithValue(resSummary),
		RequiresReviewerForSnippets: &requiresReviewer,
	}
	return &projectResponse{status: http.StatusOK, body: preview, etag: strconv.Quote(current.WorkingCopyVersion)}, nil
}

// parseSelectedLocales parses optional selectedLocales multipart values
// (repeated fields, JSON array string, or comma-separated list).
func parseSelectedLocales(upload importMultipart) ([]string, bool, *projectResponse) {
	rawVals := upload.multiFields["selectedLocales"]
	if len(rawVals) == 0 {
		if single, ok := upload.fields["selectedLocales"]; ok {
			rawVals = []string{single}
		}
	}
	if len(rawVals) == 0 {
		return nil, false, nil
	}
	var out []string
	seen := make(map[string]bool)
	addOne := func(raw string) *projectResponse {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || !localePattern.MatchString(trimmed) {
			return invalid("/selectedLocales")
		}
		norm := normalizeLocale(trimmed)
		key := strings.ToLower(norm)
		if seen[key] {
			return invalid("/selectedLocales")
		}
		seen[key] = true
		out = append(out, norm)
		return nil
	}
	for _, entry := range rawVals {
		trimmed := strings.TrimSpace(entry)
		if trimmed == "" {
			return nil, true, invalid("/selectedLocales")
		}
		if strings.HasPrefix(trimmed, "[") {
			var arr []string
			if json.Unmarshal([]byte(trimmed), &arr) != nil || len(arr) == 0 {
				return nil, true, invalid("/selectedLocales")
			}
			for _, item := range arr {
				if r := addOne(item); r != nil {
					return nil, true, r
				}
			}
			continue
		}
		if strings.Contains(trimmed, ",") {
			for _, part := range strings.Split(trimmed, ",") {
				if r := addOne(part); r != nil {
					return nil, true, r
				}
			}
			continue
		}
		if r := addOne(trimmed); r != nil {
			return nil, true, r
		}
	}
	if len(out) == 0 || len(out) > 100 {
		return nil, true, invalid("/selectedLocales")
	}
	return out, true, nil
}

// filterNativeResourcesForVariants collects the transitive closure of Assets,
// Drawings and Snippets referenced by the selected variants.
func filterNativeResourcesForVariants(
	arch *nativepkg.Archive,
	selected []nativepkg.Variant,
) ([]nativepkg.AssetEntry, []nativepkg.DrawingEntry, []nativepkg.SnippetEntry) {
	assetSet := make(map[string]bool)
	drawingSet := make(map[nativepkg.DrawingRef]bool)
	snippetSet := make(map[nativepkg.SnippetRef]bool)

	snippetByRef := make(map[nativepkg.SnippetRef]nativepkg.SnippetEntry, len(arch.Snippets))
	for _, sn := range arch.Snippets {
		snippetByRef[nativepkg.SnippetRef{SnippetID: sn.OriginalID, Revision: sn.Revision}] = sn
	}

	var queue []nativepkg.SnippetRef
	scanBody := func(body map[string]any) {
		refs := nativepkg.InspectReferences(body)
		for _, aid := range refs.AssetIDs {
			assetSet[aid] = true
		}
		for _, dr := range refs.Drawings {
			drawingSet[dr] = true
		}
		for _, sr := range refs.Snippets {
			if !snippetSet[sr] {
				snippetSet[sr] = true
				queue = append(queue, sr)
			}
		}
	}
	for _, v := range selected {
		scanBody(v.Body)
	}
	for len(queue) > 0 {
		ref := queue[0]
		queue = queue[1:]
		if sn, ok := snippetByRef[ref]; ok {
			for _, sv := range sn.Variants {
				scanBody(sv.Body)
			}
		}
	}

	assets := make([]nativepkg.AssetEntry, 0, len(assetSet))
	for _, a := range arch.Assets {
		if assetSet[a.OriginalID] {
			assets = append(assets, a)
		}
	}
	drawings := make([]nativepkg.DrawingEntry, 0, len(drawingSet))
	for _, d := range arch.Drawings {
		if drawingSet[nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}] {
			drawings = append(drawings, d)
		}
	}
	snippets := make([]nativepkg.SnippetEntry, 0, len(snippetSet))
	for _, sn := range arch.Snippets {
		if snippetSet[nativepkg.SnippetRef{SnippetID: sn.OriginalID, Revision: sn.Revision}] {
			snippets = append(snippets, sn)
		}
	}
	return assets, drawings, snippets
}

func (s *projectSession) applyNativeDocumentImport(scope documentImportScope, expectedETag string, upload importMultipart) (*projectResponse, error) {
	assetFolderID := upload.value("assetFolderId")
	if assetFolderID != "" && !idPattern.MatchString(assetFolderID) {
		return invalid("/assetFolderId"), nil
	}
	fallbackMode := upload.value("snippetFallbackMode")
	if fallbackMode == "" {
		fallbackMode = "strict"
	} else if fallbackMode != "strict" && fallbackMode != "inline_expand" {
		return invalid("/snippetFallbackMode"), nil
	}
	reqLocales, hasSelected, locReject := parseSelectedLocales(upload)
	if locReject != nil {
		return locReject, nil
	}
	arch, closer, pkgReject := s.openNativeUploadArchive(upload)
	if pkgReject != nil {
		return pkgReject, nil
	}
	closerClosed := false
	if closer != nil {
		defer func() {
			if !closerClosed {
				_ = closer.Close()
			}
		}()
	}
	if arch.Manifest.Kind != nativepkg.KindDocument || len(arch.Documents) != 1 {
		return problem("INVALID_PACKAGE_KIND"), nil
	}
	targetKind := scope.documentKind
	if targetKind == "" {
		targetKind = "kdoc"
	}
	incomingKind := string(arch.Documents[0].Document.EffectiveKind())
	if incomingKind != targetKind {
		return crossKindOverwriteProblem(incomingKind, targetKind), nil
	}
	if targetKind == "file" {
		if closer != nil {
			closerClosed = true
			_ = closer.Close()
		}
		return s.applyNativeFileOverwrite(scope, expectedETag, upload)
	}
	if targetKind == "board" {
		if closer != nil {
			closerClosed = true
			_ = closer.Close()
		}
		return s.applyNativeBoardOverwrite(scope, expectedETag, upload)
	}

	current, err := s.draftRepresentation(scope.document, scope.locale, scope.role)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if expectedETag != strconv.Quote(current.WorkingCopyVersion) {
		return s.draftConflict(current, current.ApprovedRevision, true, http.StatusPreconditionFailed)
	}

	bundle := arch.Documents[0]
	varByLower := make(map[string]nativepkg.Variant, len(bundle.Variants))
	for _, v := range bundle.Variants {
		normLoc := normalizeLocale(v.Locale)
		key := strings.ToLower(normLoc)
		if _, dup := varByLower[key]; dup {
			return invalid("/file"), nil
		}
		varByLower[key] = v
	}

	type applyTarget struct {
		targetLocale string
		variant      nativepkg.Variant
	}
	var targets []applyTarget
	if hasSelected {
		for _, loc := range reqLocales {
			v, ok := varByLower[strings.ToLower(loc)]
			if !ok {
				return invalid("/selectedLocales"), nil
			}
			targets = append(targets, applyTarget{targetLocale: normalizeLocale(loc), variant: v})
		}
	} else if v, ok := varByLower[strings.ToLower(scope.locale)]; ok {
		targets = append(targets, applyTarget{targetLocale: scope.locale, variant: v})
	} else if len(bundle.Variants) == 1 {
		targets = append(targets, applyTarget{targetLocale: scope.locale, variant: bundle.Variants[0]})
	} else {
		return invalid("/selectedLocales"), nil
	}

	folder, reject, err := resolveImportAssetFolder(s.ctx, s.tx, scope.project, assetFolderID)
	if reject != nil || err != nil {
		return reject, err
	}

	// Pre-check existing variant states: any archived target locale blocks with 409 ARCHIVED.
	type existingVariantInfo struct {
		locale    string
		state     string
		deletedAt *time.Time
	}
	existingByLower := make(map[string]existingVariantInfo, len(targets))
	for i := range targets {
		var info existingVariantInfo
		qErr := s.tx.QueryRow(s.ctx, `SELECT locale, editorial_state, deleted_at
 FROM document_variants
 WHERE document_id=$1 AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1 FOR UPDATE`, scope.document, targets[i].targetLocale).
			Scan(&info.locale, &info.state, &info.deletedAt)
		if qErr == nil {
			if info.deletedAt == nil && info.state == "archived" {
				return problem("ARCHIVED"), nil
			}
			existingByLower[strings.ToLower(targets[i].targetLocale)] = info
			targets[i].targetLocale = info.locale
		} else if !errors.Is(qErr, pgx.ErrNoRows) {
			return nil, qErr
		}
	}

	selectedVariants := make([]nativepkg.Variant, 0, len(targets))
	for _, t := range targets {
		selectedVariants = append(selectedVariants, t.variant)
	}
	pkgAssets, pkgDrawings, pkgSnippets := filterNativeResourcesForVariants(arch, selectedVariants)

	// Validate assets and drawings (dedup first so reused drawings do not require blob reads).
	assetDedup, err := findNativeAssetDedups(s.ctx, s.tx, scope.project, pkgAssets)
	if err != nil {
		return nil, err
	}
	drawingDedup, err := findNativeDrawingDedups(s.ctx, s.tx, scope.project, pkgDrawings)
	if err != nil {
		return nil, err
	}
	filteredArch := *arch
	filteredArch.Assets = pkgAssets
	filteredArch.Drawings = pkgDrawings
	validatedDrawings, valErr := validateNativePackageAssetsAndDrawings(&filteredArch, false, drawingDedup.DrawingMap)
	if valErr != nil {
		return invalid("/file"), nil
	}

	projectRole, err := projectRoleFor(s.ctx, s.tx, scope.project, s.principal)
	if err != nil {
		return nil, err
	}

	// Build staged descriptors reusing s.plannedID so validation & authoritative passes match keys.
	var stagedAssets []stagedNativeAsset
	seenNewAssetSHA := make(map[string]bool)
	assetBytesByKey := make(map[string][]byte)
	for _, a := range pkgAssets {
		if _, hit := assetDedup.ExistingBySHA[a.SHA256]; hit || seenNewAssetSHA[a.SHA256] {
			continue
		}
		seenNewAssetSHA[a.SHA256] = true
		if s.storage == nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		data, readErr := arch.ReadBlobBytes(a.SHA256)
		if readErr != nil {
			return nativePkgErrorProblem(readErr), nil
		}
		if int64(len(data)) > MaxImportImageBytes {
			return invalid("/file"), nil
		}
		assetID := s.plannedID("native-apply-asset-"+a.SHA256, "a")
		mediaType := normalizeTransferMediaType(a.MediaType)
		key := importAssetObjectKey(s.storage, scope.project, assetID, 1, a.SHA256)
		assetBytesByKey[key] = data
		stagedAssets = append(stagedAssets, stagedNativeAsset{
			Entry:      a,
			AssetID:    assetID,
			MediaType:  mediaType,
			ByteSize:   int64(len(data)),
			ObjectKey:  key,
			FolderName: a.FolderName,
		})
	}

	var stagedDrawings []stagedNativeDrawing
	seenDrawing := make(map[nativepkg.DrawingRef]bool)
	for _, d := range pkgDrawings {
		ref := nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}
		if _, hit := drawingDedup.DrawingMap[ref]; hit || seenDrawing[ref] {
			continue
		}
		seenDrawing[ref] = true
		vd, ok := validatedDrawings[ref]
		if !ok {
			continue
		}
		if s.storage == nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		drawingID := s.plannedID("native-apply-drawing-"+d.OriginalID+":"+strconv.Itoa(d.Version), "drw")
		pngSHA := ""
		if d.PNGSHA256 != nil {
			pngSHA = *d.PNGSHA256
		}
		relSchema, relSVG, relPNG := drawingObjectKeys(scope.project, drawingID, 1, d.SchemaSHA256, d.SVGSHA256, pngSHA, vd.HasPNG)
		stagedDrawings = append(stagedDrawings, stagedNativeDrawing{
			Ref:       ref,
			Validated: vd,
			DrawingID: drawingID,
			SchemaKey: s.storage.Key(relSchema),
			SVGKey:    s.storage.Key(relSVG),
			PNGKey:    condStoreKey(s.storage, relPNG, vd.HasPNG),
		})
	}

	// Check snippet RBAC BEFORE staging any object uploads so unauthorized Editors
	// never trigger object writes on a 403 SNIPPET_APPROVAL_FORBIDDEN rejection.
	snippetDedup, err := resolveNativeSnippets(s.ctx, s.tx, scope.project, pkgSnippets)
	if err != nil {
		return nil, err
	}
	if len(snippetDedup.Missing) > 0 && !canApproveSnippets(projectRole) && fallbackMode != "inline_expand" {
		return snippetApprovalForbiddenProblem(toMissingSnippetsAPI(snippetDedup.Missing)), nil
	}

	assetUploadFn := func(_ context.Context, sa stagedNativeAsset) error {
		if err := s.put(sa.ObjectKey, assetBytesByKey[sa.ObjectKey], sa.MediaType); err != nil {
			return err
		}
		s.stageObjectCleanup(sa.ObjectKey)
		return nil
	}
	drawingUploadFn := func(_ context.Context, sd stagedNativeDrawing) error {
		if err := s.put(sd.SchemaKey, sd.Validated.SchemaBytes, "application/json"); err != nil {
			return err
		}
		s.stageObjectCleanup(sd.SchemaKey)
		if err := s.put(sd.SVGKey, sd.Validated.SVGBytes, "image/svg+xml"); err != nil {
			return err
		}
		s.stageObjectCleanup(sd.SVGKey)
		if sd.Validated.HasPNG {
			if err := s.put(sd.PNGKey, sd.Validated.PNGBytes, "image/png"); err != nil {
				return err
			}
			s.stageObjectCleanup(sd.PNGKey)
		}
		return nil
	}

	pkgDocIDs := map[string]bool{bundle.Document.OriginalID: true}
	docIDMap := map[string]string{bundle.Document.OriginalID: scope.document}

	resPersist, err := persistNativeResourcesAndSnippetsTx(
		s.ctx, s.tx, scope.project, s.principal, projectRole, folder, fallbackMode,
		arch, pkgAssets, pkgDrawings, pkgSnippets,
		stagedAssets, stagedDrawings, pkgDocIDs, docIDMap,
		assetUploadFn, drawingUploadFn,
	)
	if err != nil {
		var snipErr *SnippetApprovalError
		if errors.As(err, &snipErr) {
			return snippetApprovalForbiddenProblem(snipErr.Missing), nil
		}
		if errors.Is(err, errStagedObjectsChanged) || errors.Is(err, errObjectsStaged) {
			return nil, err
		}
		if errors.Is(err, ErrImportBodyInvalid) {
			return invalid("/file"), nil
		}
		if errors.Is(err, ErrImportImageStorage) {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		return nil, err
	}

	warnings := ImportWarningsOrEmpty(resPersist.Warnings)
	inlineExpand := fallbackMode == "inline_expand" && !canApproveSnippets(projectRole)
	appliedLocales := make([]coreapi.Locale, 0, len(targets))

	for _, t := range targets {
		var snippetBodies map[nativepkg.SnippetRef]map[string]any
		if inlineExpand {
			snippetBodies = buildSnippetExpansionMapForLocale(resPersist.MissingSnippets, t.targetLocale)
		}
		remappedBody, remapRes, rErr := nativepkg.RemapKDocBody(t.variant.Body, nativepkg.RemapOptions{
			DocumentIDMap:          docIDMap,
			AssetIDMap:             resPersist.AssetIDMap,
			DrawingMap:             resPersist.DrawingMap,
			SnippetMap:             resPersist.SnippetMap,
			ExpandSnippets:         inlineExpand,
			SnippetBodies:          snippetBodies,
			ReadableExternalDocIDs: resPersist.ExternalRefCache.ReadableDocIDs,
			KnownAPIDefinitionIDs:  resPersist.ExternalRefCache.KnownAPIs,
			KnownUserIDs:           resPersist.ExternalRefCache.KnownUsers,
		})
		if rErr != nil {
			return invalid("/file"), nil
		}
		for _, rw := range remapRes.Warnings {
			appendNativeWarning(&warnings, source.ToCoreAPIImportWarningCode(rw.Code), rw.Message, "documents/"+bundle.Document.OriginalID+"/variants/"+t.variant.Locale+".json")
		}
		if !s.validKDocForWrite(remappedBody) {
			return invalid("/body"), nil
		}
		if reject, err := s.validateInlineDocumentTargets(scope.project, remappedBody, "/body"); reject != nil || err != nil {
			return reject, err
		}
		if reject, err := s.validateSnippetRefs(scope.project, t.targetLocale, remappedBody); reject != nil || err != nil {
			return reject, err
		}
		bodyRaw, err := json.Marshal(remappedBody)
		if err != nil {
			return nil, err
		}

		info, exists := existingByLower[strings.ToLower(t.targetLocale)]
		switch {
		case exists && info.deletedAt == nil:
			if err := s.setAuditOperation("draft-save"); err != nil {
				return nil, err
			}
			if _, err := s.tx.Exec(s.ctx, `UPDATE document_working_copies
 SET version=$3,body=$4,updated_at=clock_timestamp()
 WHERE document_id=$1 AND locale=$2`, scope.document, t.targetLocale, randomSecretToken(), bodyRaw); err != nil {
				return nil, err
			}
		case exists && info.deletedAt != nil:
			if err := s.setAuditOperation("document-variant-create"); err != nil {
				return nil, err
			}
			title := normalizeNativeTitle(t.variant.Title)
			audience := t.variant.Audience
			if !audienceAllowed(audience) {
				audience = "Customer"
			}
			if _, err := s.tx.Exec(s.ctx, `UPDATE document_variants
 SET deleted_at=NULL,deleted_by=NULL,editorial_state='draft',review_revision=NULL,approved_revision=NULL
 WHERE document_id=$1 AND locale=$2`, scope.document, t.targetLocale); err != nil {
				return nil, err
			}
			if _, err := s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT (document_id,locale) DO UPDATE
 SET version=EXCLUDED.version,title=EXCLUDED.title,audience=EXCLUDED.audience,body=EXCLUDED.body,updated_at=clock_timestamp()`,
				scope.document, t.targetLocale, randomSecretToken(), title, audience, bodyRaw); err != nil {
				return nil, err
			}
		default:
			if err := s.setAuditOperation("document-variant-create"); err != nil {
				return nil, err
			}
			title := normalizeNativeTitle(t.variant.Title)
			audience := t.variant.Audience
			if !audienceAllowed(audience) {
				audience = "Customer"
			}
			if _, err := s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, scope.document, t.targetLocale); err != nil {
				return nil, err
			}
			if _, err := s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)`, scope.document, t.targetLocale, randomSecretToken(), title, audience, bodyRaw); err != nil {
				return nil, err
			}
		}
		appliedLocales = append(appliedLocales, coreapi.Locale(t.targetLocale))
	}

	if err := s.setAuditOperation("draft-save"); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`,
		scope.document, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := s.draftRepresentation(scope.document, scope.locale, scope.role)
	if err != nil {
		return nil, err
	}
	result := coreapi.DocumentImportApplyResult{
		WorkingCopy:     updated,
		Warnings:        ImportWarningsOrEmpty(warnings),
		RevisionCreated: false,
		AppliedLocales:  nullable.NewNullableWithValue(appliedLocales),
	}
	return &projectResponse{status: http.StatusOK, body: result, etag: strconv.Quote(updated.WorkingCopyVersion)}, nil
}

func condStoreKey(store ObjectStore, rel string, enabled bool) string {
	if !enabled || rel == "" {
		return ""
	}
	return store.Key(rel)
}

func cloneUploadToTempFile(upload importMultipart) (string, error) {
	tmp, err := os.CreateTemp("", "docfabric-native-overwrite-*.dfpkg")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	var copyErr error
	if upload.filePath != "" {
		src, openErr := os.Open(upload.filePath)
		if openErr != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			return "", openErr
		}
		_, copyErr = io.Copy(tmp, src)
		_ = src.Close()
	} else {
		_, copyErr = tmp.Write(upload.file)
	}
	closeErr := tmp.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		if copyErr != nil {
			return "", copyErr
		}
		return "", closeErr
	}
	return tmpPath, nil
}

func (s *projectSession) applyNativeFileOverwrite(scope documentImportScope, expectedETag string, upload importMultipart) (*projectResponse, error) {
	r, reject, err := s.loadDocument(scope.document, true)
	if reject != nil || err != nil {
		return reject, err
	}
	var orgID string
	if err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", scope.project).Scan(&orgID); err != nil {
		return nil, err
	}
	currentRep, err := s.documentRepresentation(r, orgID)
	if err != nil {
		return nil, err
	}
	currentETag := documentETag(currentRep, r.version)
	if expectedETag != currentETag {
		resp := problem("DOCUMENT_CONFLICT")
		return resp, nil
	}
	var currentVer int
	if err := s.tx.QueryRow(s.ctx, `SELECT current_version FROM document_file_states WHERE document_id=$1 FOR UPDATE`, scope.document).Scan(&currentVer); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	tmpPkgPath, err := cloneUploadToTempFile(upload)
	if err != nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	cfg := s.api.transferConfig()
	policy := s.api.activeFileUploadPolicy()
	pool := s.api.db
	store := s.storage
	principal := s.principal
	nextVersion := currentVer + 1
	return &projectResponse{
		status: http.StatusOK,
		deferred: func(ctx context.Context) (*projectResponse, error) {
			defer func() { _ = os.Remove(tmpPkgPath) }()
			arch, closer, err := nativepkg.OpenArchiveFile(tmpPkgPath, &nativepkg.ReadOptions{
				MaxDocuments: cfg.ImportMaxDocuments,
				MaxFiles:     cfg.ImportMaxFiles,
			})
			if err != nil {
				return nativePkgErrorProblem(err), nil
			}
			defer func() { _ = closer.Close() }()
			if arch.Manifest.Kind != nativepkg.KindDocument || len(arch.Documents) != 1 || arch.Documents[0].Document.EffectiveKind() != nativepkg.DocumentKindFile {
				return crossKindOverwriteProblem("non-file", "file"), nil
			}
			fe, ok := arch.FileForDocument(arch.Documents[0].Document.OriginalID)
			if !ok {
				return problem("INVALID_PACKAGE_STRUCTURE"), nil
			}
			if policy.isBlockedExtension(fe.OriginalFilename) || policy.isBlockedExtension(sanitizeOriginalFilename(fe.OriginalFilename)) || (strings.TrimSpace(fe.Extension) != "" && policy.isBlockedExtension("file"+strings.TrimSpace(fe.Extension))) {
				return fileExtensionBlockedProblem(), nil
			}
			if fe.ByteSize > policy.maxBytes {
				return filePayloadTooLargeProblem(policy.maxBytes), nil
			}
			tmpBin, err := os.CreateTemp("", "docfabric-native-file-ver-*.bin")
			if err != nil {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			tmpBinPath := tmpBin.Name()
			defer func() { _ = os.Remove(tmpBinPath) }()
			written, copyErr := arch.CopyBlob(tmpBin, fe.SHA256)
			closeErr := tmpBin.Close()
			if copyErr != nil || closeErr != nil || written != fe.ByteSize {
				if copyErr != nil {
					return nativePkgErrorProblem(copyErr), nil
				}
				return problem("PACKAGE_INTEGRITY_FAILED"), nil
			}
			safeName, safeExt, inspection, blocked := prepareImportedFileBlob(tmpBinPath, fe.OriginalFilename, fe.Extension, written, policy)
			if blocked {
				return fileExtensionBlockedProblem(), nil
			}
			objKey := store.Key(fileStorageObjectKey(scope.project, scope.document, nextVersion))
			mediaType := inspection.mediaType
			if putErr := storage.PutFile(ctx, store, objKey, tmpBinPath, written, fe.SHA256, mediaType); putErr != nil {
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			cleanupObj := func() {
				delCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				_ = store.Delete(delCtx, objKey)
				cancel()
			}
			tx, err := pool.Begin(ctx)
			if err != nil {
				cleanupObj()
				return nil, err
			}
			committed := false
			defer func() {
				_ = tx.Rollback(ctx)
				if !committed {
					cleanupObj()
				}
			}()
			var dbCurVer int
			var dbState, dbMetaVer, dbTitle string
			if err := tx.QueryRow(ctx, `SELECT fs.current_version, fs.editorial_state::text, d.metadata_version, fs.title
 FROM document_file_states fs
 JOIN documents d ON d.id=fs.document_id
 WHERE fs.document_id=$1 AND d.deleted_at IS NULL FOR UPDATE OF fs, d`, scope.document).
				Scan(&dbCurVer, &dbState, &dbMetaVer, &dbTitle); err != nil {
				return problem("NOT_FOUND"), nil
			}
			if dbState == "archived" {
				return problem("ARCHIVED"), nil
			}
			if dbCurVer != currentVer {
				return problem("DOCUMENT_CONFLICT"), nil
			}
			note := ""
			if fe.Note != nil {
				note = strings.TrimSpace(*fe.Note)
				if utf8.RuneCountInString(note) > maxFileVersionNote {
					note = string([]rune(note)[:maxFileVersionNote])
				}
			}
			declaredMedia := normalizeTransferMediaType(fe.DeclaredMediaType)
			if declaredMedia == "" {
				declaredMedia = normalizeTransferMediaType(fe.MediaType)
			}
			if declaredMedia == "" {
				declaredMedia = mediaType
			}
			var actorPtr *string
			if principal != "" {
				actorPtr = &principal
			}
			if _, err := tx.Exec(ctx, `INSERT INTO document_file_versions(
 document_id, version, project_id, object_key, original_filename, extension,
 declared_media_type, media_type, byte_size, sha256, note, restored_from_version, created_by_user_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12)`,
				scope.document, nextVersion, scope.project, objKey, safeName,
				safeExt, declaredMedia, mediaType, written, fe.SHA256, note, actorPtr); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `UPDATE document_file_states SET current_version=$2 WHERE document_id=$1`, scope.document, nextVersion); err != nil {
				return nil, err
			}
			newMetaVer := randomSecretToken()
			if _, err := tx.Exec(ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, scope.document, newMetaVer); err != nil {
				return nil, err
			}
			if err := tx.Commit(ctx); err != nil {
				return nil, err
			}
			committed = true
			dk := coreapi.File
			fv := nextVersion
			result := coreapi.DocumentImportApplyResult{
				WorkingCopy: coreapi.WorkingCopy{
					DocumentId:         scope.document,
					Locale:             coreapi.Locale(scope.locale),
					WorkingCopyVersion: newMetaVer,
					Title:              normalizeNativeTitle(dbTitle),
					Audience:           coreapi.AudienceInternal,
					Body:               emptyKDocPlaceholder(),
				},
				Warnings:        []coreapi.ImportWarning{},
				RevisionCreated: false,
				DocumentKind:    &dk,
				FileVersion:     &fv,
			}
			return &projectResponse{status: http.StatusOK, body: result, etag: strconv.Quote(newMetaVer)}, nil
		},
	}, nil
}

func (s *projectSession) applyNativeBoardOverwrite(scope documentImportScope, expectedETag string, upload importMultipart) (*projectResponse, error) {
	draft, reject, err := s.loadBoardDraftRow(scope.document, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if expectedETag != boardDraftETag(draft) {
		return problem("DOCUMENT_CONFLICT"), nil
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	tmpPkgPath, err := cloneUploadToTempFile(upload)
	if err != nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	cfg := s.api.transferConfig()
	pool := s.api.db
	store := s.storage
	principal := s.principal
	prevDraftVersion := draft.draftVersion
	return &projectResponse{
		status: http.StatusOK,
		deferred: func(ctx context.Context) (*projectResponse, error) {
			defer func() { _ = os.Remove(tmpPkgPath) }()
			arch, closer, err := nativepkg.OpenArchiveFile(tmpPkgPath, &nativepkg.ReadOptions{
				MaxDocuments: cfg.ImportMaxDocuments,
				MaxFiles:     cfg.ImportMaxFiles,
			})
			if err != nil {
				return nativePkgErrorProblem(err), nil
			}
			defer func() { _ = closer.Close() }()
			if arch.Manifest.Kind != nativepkg.KindDocument || len(arch.Documents) != 1 || arch.Documents[0].Document.EffectiveKind() != nativepkg.DocumentKindBoard {
				return crossKindOverwriteProblem("non-board", "board"), nil
			}
			be, ok := arch.BoardForDocument(arch.Documents[0].Document.OriginalID)
			if !ok {
				return problem("INVALID_PACKAGE_STRUCTURE"), nil
			}
			schemaBytes, sErr := arch.ReadBlobBytes(be.SchemaSHA256)
			if sErr != nil || int64(len(schemaBytes)) > maxDrawingSchemaBytes {
				return invalid("/file"), nil
			}
			schemaObj, vErr := transfer.ValidateDrawingSchema(string(schemaBytes))
			if vErr != nil {
				return invalid("/file"), nil
			}
			svgBytes, svErr := arch.ReadBlobBytes(be.SVGSHA256)
			if svErr != nil || int64(len(svgBytes)) > maxDrawingSvgBytes {
				return invalid("/file"), nil
			}
			if err := transfer.ValidateDrawingSVG(svgBytes); err != nil {
				return invalid("/file"), nil
			}
			var (
				pngBytes []byte
				hasPNG   bool
				pngSHA   string
			)
			if be.PNGSHA256 != nil && *be.PNGSHA256 != "" {
				pngBytes, err = arch.ReadBlobBytes(*be.PNGSHA256)
				if err != nil || int64(len(pngBytes)) > maxDrawingPngBytes || !bytes.HasPrefix(pngBytes, pngMagicHeader) {
					return invalid("/file"), nil
				}
				if pCfg, pErr := png.DecodeConfig(bytes.NewReader(pngBytes)); pErr != nil || pCfg.Width < 1 || pCfg.Height < 1 {
					return invalid("/file"), nil
				}
				hasPNG = true
				pngSHA = *be.PNGSHA256
			}
			extracted := transfer.ExtractDrawingText(schemaObj)
			if be.ExtractedText != nil && strings.TrimSpace(*be.ExtractedText) != "" && utf8.RuneCountInString(*be.ExtractedText) <= 32768 {
				extracted = *be.ExtractedText
			}
			drawingID := newEntityID("drw")
			relDraftSchema, relDraftSVG := boardDraftObjectKeys(scope.project, scope.document, be.SchemaSHA256, be.SVGSHA256)
			draftSchemaKey := store.Key(relDraftSchema)
			draftSVGKey := store.Key(relDraftSVG)
			relSchema, relSVG, relPNG := drawingObjectKeys(scope.project, drawingID, 1, be.SchemaSHA256, be.SVGSHA256, pngSHA, hasPNG)
			schemaKey := store.Key(relSchema)
			svgKey := store.Key(relSVG)
			pngKey := condStoreKey(store, relPNG, hasPNG)
			uploaded := make([]string, 0, 5)
			cleanupUploaded := func() {
				for _, k := range uploaded {
					delCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
					var ref bool
					_ = pool.QueryRow(delCtx, `SELECT EXISTS(SELECT 1 FROM drawing_revisions WHERE schema_object_key=$1 OR svg_object_key=$1 OR png_object_key=$1)
 OR EXISTS(SELECT 1 FROM document_board_states WHERE draft_schema_object_key=$1 OR draft_svg_object_key=$1)`, k).Scan(&ref)
					if !ref {
						_ = store.Delete(delCtx, k)
					}
					cancel()
				}
			}
			putObj := func(key string, data []byte, mt string) error {
				if err := store.Put(ctx, key, data, mt); err != nil {
					return err
				}
				uploaded = append(uploaded, key)
				return nil
			}
			if err := putObj(draftSchemaKey, schemaBytes, "application/json"); err != nil {
				cleanupUploaded()
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			if err := putObj(draftSVGKey, svgBytes, "image/svg+xml"); err != nil {
				cleanupUploaded()
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			if err := putObj(schemaKey, schemaBytes, "application/json"); err != nil {
				cleanupUploaded()
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			if err := putObj(svgKey, svgBytes, "image/svg+xml"); err != nil {
				cleanupUploaded()
				return problem("STORAGE_UNAVAILABLE"), nil
			}
			if hasPNG {
				if err := putObj(pngKey, pngBytes, "image/png"); err != nil {
					cleanupUploaded()
					return problem("STORAGE_UNAVAILABLE"), nil
				}
			}
			tx, err := pool.Begin(ctx)
			if err != nil {
				cleanupUploaded()
				return nil, err
			}
			committed := false
			defer func() {
				_ = tx.Rollback(ctx)
				if !committed {
					cleanupUploaded()
				}
			}()
			var dbDraftVer, dbState, dbTitle string
			var dbCurVer *int
			if err := tx.QueryRow(ctx, `SELECT draft_version, editorial_state::text, current_version, title
 FROM document_board_states WHERE document_id=$1 FOR UPDATE`, scope.document).
				Scan(&dbDraftVer, &dbState, &dbCurVer, &dbTitle); err != nil {
				return problem("NOT_FOUND"), nil
			}
			if dbState == "archived" {
				return problem("ARCHIVED"), nil
			}
			if dbDraftVer != prevDraftVersion {
				return problem("DOCUMENT_CONFLICT"), nil
			}
			nextVersion := 1
			if dbCurVer != nil {
				nextVersion = *dbCurVer + 1
			}
			var maxVer int
			if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(version),0) FROM document_board_versions WHERE document_id=$1`, scope.document).Scan(&maxVer); err != nil {
				return nil, err
			}
			if maxVer+1 > nextVersion {
				nextVersion = maxVer + 1
			}
			var actorPtr *string
			if principal != "" {
				actorPtr = &principal
			}
			note := ""
			if be.Note != nil {
				note = strings.TrimSpace(*be.Note)
				if utf8.RuneCountInString(note) > maxBoardNoteRunes {
					note = string([]rune(note)[:maxBoardNoteRunes])
				}
			}
			if _, err := tx.Exec(ctx, `INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
 VALUES($1,$2,$3,1,$4)`, drawingID, scope.project, normalizeNativeTitle(dbTitle), actorPtr); err != nil {
				return nil, err
			}
			var pngKeyPtr, pngSHAPtr *string
			var pngBytesPtr *int64
			if hasPNG {
				pngKeyPtr = &pngKey
				pngSHAPtr = be.PNGSHA256
				sz := int64(len(pngBytes))
				pngBytesPtr = &sz
			}
			if _, err := tx.Exec(ctx, `INSERT INTO drawing_revisions(
 drawing_id, version, project_id,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 png_object_key, png_sha256, png_byte_size,
 width_px, height_px, extracted_text, created_by_user_id)
 VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
				drawingID, scope.project,
				schemaKey, be.SchemaSHA256, int64(len(schemaBytes)),
				svgKey, be.SVGSHA256, int64(len(svgBytes)),
				pngKeyPtr, pngSHAPtr, pngBytesPtr,
				be.WidthPx, be.HeightPx, extracted, actorPtr); err != nil {
				return nil, err
			}
			newDraftVer := randomSecretToken()
			if _, err := tx.Exec(ctx, `UPDATE document_board_states
 SET draft_version=$2, draft_schema_object_key=$3, draft_schema_sha256=$4, draft_schema_byte_size=$5,
     draft_svg_object_key=$6, draft_svg_sha256=$7, draft_svg_byte_size=$8,
     draft_width_px=$9, draft_height_px=$10, draft_extracted_text=$11,
     draft_updated_by_user_id=$12, has_unapproved_changes=true, current_version=$13
 WHERE document_id=$1`,
				scope.document, newDraftVer, draftSchemaKey, be.SchemaSHA256, int64(len(schemaBytes)),
				draftSVGKey, be.SVGSHA256, int64(len(svgBytes)),
				be.WidthPx, be.HeightPx, extracted, actorPtr, nextVersion); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO document_board_versions(
 document_id, version, project_id, drawing_id, drawing_version, note, restored_from_version, created_by_user_id)
 VALUES($1,$2,$3,$4,1,$5,NULL,$6)`,
				scope.document, nextVersion, scope.project, drawingID, note, actorPtr); err != nil {
				return nil, err
			}
			if err := tx.Commit(ctx); err != nil {
				return nil, err
			}
			committed = true
			dk := coreapi.Board
			bv := nextVersion
			result := coreapi.DocumentImportApplyResult{
				WorkingCopy: coreapi.WorkingCopy{
					DocumentId:         scope.document,
					Locale:             coreapi.Locale(scope.locale),
					WorkingCopyVersion: newDraftVer,
					Title:              normalizeNativeTitle(dbTitle),
					Audience:           coreapi.AudienceInternal,
					Body:               emptyKDocPlaceholder(),
				},
				Warnings:        []coreapi.ImportWarning{},
				RevisionCreated: false,
				DocumentKind:    &dk,
				BoardVersion:    &bv,
			}
			return &projectResponse{status: http.StatusOK, body: result, etag: strconv.Quote(newDraftVer)}, nil
		},
	}, nil
}

var _ = slices.Contains[[]string, string]
var _ = fmt.Sprintf
