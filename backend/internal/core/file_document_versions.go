package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const (
	opListDocumentFileVersions   = "document-file-version-list"
	opUploadDocumentFileVersion  = "document-file-version-upload"
	opRestoreDocumentFileVersion = "document-file-version-restore"
)

type fileVersionUploadInput struct {
	reader *multipart.Reader
	rawReq *http.Request
}

func loadFileVersionItemsTx(
	ctx context.Context,
	tx pgx.Tx,
	docID, organizationID string,
	currentVersion int,
	reviewVersion, approvedVersion *int,
) ([]coreapi.DocumentFileVersion, error) {
	rows, err := tx.Query(ctx, `SELECT fv.version, fv.original_filename, fv.extension,
  fv.declared_media_type, fv.media_type, fv.byte_size, fv.sha256, fv.note,
  fv.restored_from_version, fv.created_by_user_id,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om
     JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=fv.created_by_user_id),
  fv.created_at
FROM document_file_versions fv
WHERE fv.document_id=$1
ORDER BY fv.version DESC`, docID, organizationID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]coreapi.DocumentFileVersion, 0)
	for rows.Next() {
		var version int
		var origName, ext, declaredMedia, mediaType, sha, note string
		var byteSize int64
		var restoredFrom *int
		var createdBy, createdByDisplay *string
		var createdAt time.Time
		if err = rows.Scan(
			&version, &origName, &ext, &declaredMedia, &mediaType,
			&byteSize, &sha, &note, &restoredFrom, &createdBy, &createdByDisplay, &createdAt,
		); err != nil {
			return nil, err
		}
		restoredNull := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if restoredFrom != nil {
			restoredNull = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*restoredFrom))
		}
		createdByNull := nullable.NewNullNullable[coreapi.NullableId]()
		createdByName := nullable.NewNullNullable[string]()
		if createdBy != nil {
			createdByNull = nullable.NewNullableWithValue(coreapi.NullableId(*createdBy))
			if createdByDisplay != nil {
				createdByName = nullable.NewNullableWithValue(*createdByDisplay)
			} else {
				createdByName = nullable.NewNullableWithValue("已移除成员")
			}
		}
		previewKind, previewDowngraded := deriveFilePreview(ext, mediaType)
		items = append(items, coreapi.DocumentFileVersion{
			Version:              version,
			OriginalFilename:     origName,
			Extension:            ext,
			DeclaredMediaType:    declaredMedia,
			MediaType:            mediaType,
			ByteSize:             int(byteSize),
			Sha256:               sha,
			Note:                 note,
			RestoredFromVersion:  restoredNull,
			CreatedByUserId:      createdByNull,
			CreatedByDisplayName: createdByName,
			CreatedAt:            createdAt.UTC(),
			PreviewKind:          coreapi.DocumentFilePreviewKind(previewKind),
			PreviewDowngraded:    previewDowngraded,
			IsCurrent:            version == currentVersion,
			IsInReview:           reviewVersion != nil && version == *reviewVersion,
			IsApproved:           approvedVersion != nil && version == *approvedVersion,
		})
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

func (s *projectSession) listDocumentFileVersions(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if r.documentKind != "file" || !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	var currentVersion int
	var editorialState string
	var reviewVer, approvedVer *int
	err = s.tx.QueryRow(s.ctx, `SELECT current_version, editorial_state::text, review_version, approved_version
FROM document_file_states WHERE document_id=$1`, docID).Scan(&currentVersion, &editorialState, &reviewVer, &approvedVer)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	items, err := loadFileVersionItemsTx(s.ctx, s.tx, docID, scope.Project.OrganizationId, currentVersion, reviewVer, approvedVer)
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DocumentFileVersionList{
			DocumentId:      docID,
			CurrentVersion:  currentVersion,
			EditorialState:  coreapi.EditorialState(editorialState),
			ReviewVersion:   revisionNullable(reviewVer),
			ApprovedVersion: revisionNullable(approvedVer),
			Items:           items,
		},
	}, nil
}

func (s *projectSession) readFileVersionUpload(input *fileVersionUploadInput, policy fileUploadPolicy, fallbackFilename string) (*fileUploadMultipart, *projectResponse, error) {
	if s.objects != nil && s.wire.fileUpload != nil {
		return s.wire.fileUpload, nil, nil
	}
	if input == nil || input.rawReq == nil {
		return nil, problem("MALFORMED_REQUEST"), nil
	}
	media, _, err := mime.ParseMediaType(input.rawReq.Header.Get("Content-Type"))
	if err != nil {
		return nil, problem("MALFORMED_REQUEST"), nil
	}
	if media == "multipart/form-data" {
		if input.reader == nil {
			return nil, problem("MALFORMED_REQUEST"), nil
		}
		out := &fileUploadMultipart{fields: map[string]string{}}
		cleanup := func() {
			if out.filePath != "" {
				_ = os.Remove(out.filePath)
				out.filePath = ""
			}
		}
		parts := 0
		for {
			part, nextErr := input.reader.NextPart()
			if errors.Is(nextErr, io.EOF) {
				break
			}
			if nextErr != nil {
				cleanup()
				return nil, problem("MALFORMED_REQUEST"), nil
			}
			parts++
			if parts > 8 {
				_ = part.Close()
				cleanup()
				return nil, problem("MALFORMED_REQUEST"), nil
			}
			name := part.FormName()
			if name != "file" && name != "note" {
				_ = part.Close()
				cleanup()
				return nil, invalid("/" + name), nil
			}
			if name == "file" {
				if out.filePath != "" {
					_ = part.Close()
					cleanup()
					return nil, invalid("/file"), nil
				}
				rawFilename := strings.TrimSpace(part.FileName())
				if rawFilename == "" {
					rawFilename = "file"
				}
				safeName := sanitizeOriginalFilename(rawFilename)
				if policy.isBlockedExtension(safeName) {
					_ = part.Close()
					cleanup()
					return nil, fileExtensionBlockedProblem(), nil
				}
				declaredMedia := strings.TrimSpace(part.Header.Get("Content-Type"))
				if parsedMedia, _, pErr := mime.ParseMediaType(declaredMedia); pErr == nil && parsedMedia != "" {
					declaredMedia = strings.ToLower(parsedMedia)
				} else {
					declaredMedia = "application/octet-stream"
				}
				if len(declaredMedia) > 255 {
					declaredMedia = "application/octet-stream"
				}
				tmpFile, createErr := os.CreateTemp("", "docfabric-file-ver-*.upload")
				if createErr != nil {
					_ = part.Close()
					cleanup()
					return nil, nil, createErr
				}
				tmpPath := tmpFile.Name()
				hasher := sha256.New()
				written, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), io.LimitReader(part, policy.maxBytes+1))
				closeErr := tmpFile.Close()
				_ = part.Close()
				if written > policy.maxBytes {
					_ = os.Remove(tmpPath)
					cleanup()
					return nil, filePayloadTooLargeProblem(policy.maxBytes), nil
				}
				if copyErr != nil || closeErr != nil {
					_ = os.Remove(tmpPath)
					cleanup()
					return nil, problem("MALFORMED_REQUEST"), nil
				}
				if written == 0 {
					_ = os.Remove(tmpPath)
					cleanup()
					return nil, invalid("/file"), nil
				}
				out.filePath = tmpPath
				out.fileSize = written
				out.sha256Hex = hex.EncodeToString(hasher.Sum(nil))
				out.originalFilename = safeName
				out.extension = normalizedFileExtension(safeName)
				out.declaredMediaType = declaredMedia
				continue
			}
			if _, dup := out.fields["note"]; dup {
				_ = part.Close()
				cleanup()
				return nil, invalid("/note"), nil
			}
			valBytes, readErr := io.ReadAll(io.LimitReader(part, fileUploadMaxFieldBytes+1))
			_ = part.Close()
			if readErr != nil || len(valBytes) > fileUploadMaxFieldBytes {
				cleanup()
				return nil, invalid("/note"), nil
			}
			val := string(valBytes)
			if !utf8.ValidString(val) || strings.ContainsRune(val, 0) {
				cleanup()
				return nil, invalid("/note"), nil
			}
			out.fields["note"] = val
		}
		if out.filePath == "" {
			cleanup()
			return nil, invalid("/file"), nil
		}
		s.wire.fileUpload = out
		return out, nil, nil
	}
	if media != "application/octet-stream" {
		return nil, problem("MALFORMED_REQUEST"), nil
	}
	rawName := strings.TrimSpace(input.rawReq.Header.Get("X-File-Name"))
	if rawName != "" {
		if decoded, decErr := url.QueryUnescape(rawName); decErr == nil && utf8.ValidString(decoded) {
			rawName = decoded
		}
	} else if disp := input.rawReq.Header.Get("Content-Disposition"); disp != "" {
		if _, params, dErr := mime.ParseMediaType(disp); dErr == nil {
			if fn := strings.TrimSpace(params["filename"]); fn != "" {
				rawName = fn
			}
		}
	}
	if rawName == "" {
		rawName = fallbackFilename
	}
	if rawName == "" {
		rawName = "file"
	}
	safeName := sanitizeOriginalFilename(rawName)
	if policy.isBlockedExtension(safeName) {
		return nil, fileExtensionBlockedProblem(), nil
	}
	rawNote := input.rawReq.Header.Get("X-Change-Note")
	if rawNote != "" {
		if decoded, decErr := url.QueryUnescape(rawNote); decErr == nil && utf8.ValidString(decoded) {
			rawNote = decoded
		} else if !utf8.ValidString(rawNote) {
			return nil, invalid("/note"), nil
		}
	}
	if strings.ContainsRune(rawNote, 0) {
		return nil, invalid("/note"), nil
	}
	tmpFile, createErr := os.CreateTemp("", "docfabric-file-ver-*.upload")
	if createErr != nil {
		return nil, nil, createErr
	}
	tmpPath := tmpFile.Name()
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), io.LimitReader(input.rawReq.Body, policy.maxBytes+1))
	closeErr := tmpFile.Close()
	if written > policy.maxBytes {
		_ = os.Remove(tmpPath)
		return nil, filePayloadTooLargeProblem(policy.maxBytes), nil
	}
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		return nil, problem("MALFORMED_REQUEST"), nil
	}
	if written == 0 {
		_ = os.Remove(tmpPath)
		return nil, invalid("/file"), nil
	}
	fields := map[string]string{}
	if rawNote != "" {
		fields["note"] = rawNote
	}
	out := &fileUploadMultipart{
		filePath:          tmpPath,
		fileSize:          written,
		sha256Hex:         hex.EncodeToString(hasher.Sum(nil)),
		originalFilename:  safeName,
		extension:         normalizedFileExtension(safeName),
		declaredMediaType: "application/octet-stream",
		fields:            fields,
	}
	s.wire.fileUpload = out
	return out, nil, nil
}

func (a *API) fileVersionUploadHTTP(w http.ResponseWriter, r *http.Request) {
	wire := &projectWire{request: r}
	defer wire.cleanup()
	ctx := context.WithValue(r.Context(), projectWireKey{}, wire)
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || (media != "multipart/form-data" && media != "application/octet-stream") {
		_ = problem("MALFORMED_REQUEST").write(w)
		return
	}
	input := &fileVersionUploadInput{rawReq: r}
	if media == "multipart/form-data" {
		reader, mpErr := r.MultipartReader()
		if mpErr != nil {
			_ = problem("MALFORMED_REQUEST").write(w)
			return
		}
		input.reader = reader
	}
	resp, callErr := a.projectOperation(ctx, opUploadDocumentFileVersion, r.PathValue("documentId"), input)
	if callErr != nil {
		slog.Default().Error("file version upload failed", "error", callErr.Error())
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if resp == nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	_ = resp.write(w)
}

func (s *projectSession) uploadDocumentFileVersion(docID string, input *fileVersionUploadInput) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if r.documentKind != "file" {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	var currentVersion int
	var editorialState, currentFilename string
	err = s.tx.QueryRow(s.ctx, `SELECT fs.current_version, fs.editorial_state::text, fv.original_filename
FROM document_file_states fs
JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.current_version
WHERE fs.document_id=$1
FOR UPDATE OF fs`, docID).Scan(&currentVersion, &editorialState, &currentFilename)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if r.projectArchived || r.spaceArchived || editorialState == "archived" {
		return problem("ARCHIVED"), nil
	}
	currentRep, err := s.documentRepresentation(r, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	currentETag := documentETag(currentRep, r.version)
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	policy := s.api.activeFileUploadPolicy()
	upload, reject, err := s.readFileVersionUpload(input, policy, currentFilename)
	if reject != nil || err != nil {
		return reject, err
	}
	note := ""
	if rawNote, has := upload.fields["note"]; has {
		n := strings.TrimSpace(rawNote)
		if utf8.RuneCountInString(n) > maxFileVersionNote {
			return invalid("/note"), nil
		}
		note = n
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	nextVersion := currentVersion + 1
	objectKey := s.storage.Key(fileStorageObjectKey(r.project, docID, nextVersion))
	if err = s.putFile(objectKey, upload.filePath, upload.fileSize, upload.sha256Hex, "application/octet-stream"); err != nil {
		return nil, err
	}
	// Validation pass stops after staging the off-transaction object write.
	if s.objects != nil && s.objects.uploaded == nil {
		return &projectResponse{status: http.StatusCreated}, nil
	}
	inspection := inspectUploadedFilePreview(upload.filePath, upload.extension, upload.fileSize)
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,created_by_user_id)
VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
		docID, nextVersion, r.project, objectKey, upload.originalFilename, upload.extension, upload.declaredMediaType, inspection.mediaType, upload.fileSize, upload.sha256Hex, note, s.principal); err != nil {
		return nil, err
	}
	// Continuous uploads intentionally leave editorial_state, review_version,
	// approved_version, and assigned_reviewer_user_id untouched.
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_file_states SET current_version=$2 WHERE document_id=$1`, docID, nextVersion); err != nil {
		return nil, err
	}
	nextMetaVersion := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, docID, nextMetaVersion); err != nil {
		return nil, err
	}
	updatedRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	updated, err := s.documentRepresentation(updatedRow, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: updated, etag: documentETag(updated, updatedRow.version)}, nil
}

func (s *projectSession) restoreDocumentFileVersion(docID string, rawVersion string) (*projectResponse, error) {
	sourceVersion, convErr := strconv.Atoi(rawVersion)
	if convErr != nil || sourceVersion < 1 {
		return invalid("/version"), nil
	}
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if r.documentKind != "file" {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	var currentVersion int
	var editorialState string
	err = s.tx.QueryRow(s.ctx, `SELECT current_version, editorial_state::text FROM document_file_states WHERE document_id=$1 FOR UPDATE`, docID).
		Scan(&currentVersion, &editorialState)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if r.projectArchived || r.spaceArchived || editorialState == "archived" {
		return problem("ARCHIVED"), nil
	}
	currentRep, err := s.documentRepresentation(r, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(documentETag(currentRep, r.version)); reject != nil {
		return reject, nil
	}
	note := "恢复自 v" + strconv.Itoa(sourceVersion)
	for k := range s.wire.body {
		if k != "note" {
			return invalid("/" + k), nil
		}
	}
	if rawNote, has := s.wire.body["note"]; has {
		var parsed string
		if json.Unmarshal(rawNote, &parsed) != nil || strings.ContainsRune(parsed, 0) || utf8.RuneCountInString(strings.TrimSpace(parsed)) > maxFileVersionNote {
			return invalid("/note"), nil
		}
		if trimmed := strings.TrimSpace(parsed); trimmed != "" {
			note = trimmed
		}
	}
	var objectKey, origName, ext, declaredMedia, mediaType, sha string
	var byteSize int64
	err = s.tx.QueryRow(s.ctx, `SELECT object_key, original_filename, extension, declared_media_type, media_type, byte_size, sha256
FROM document_file_versions WHERE document_id=$1 AND version=$2`, docID, sourceVersion).
		Scan(&objectKey, &origName, &ext, &declaredMedia, &mediaType, &byteSize, &sha)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	nextVersion := currentVersion + 1
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
		return nil, err
	}
	// Restore appends a new version referencing the existing immutable object
	// (document_file_versions.object_key is non-unique by design in 0020) and
	// preserves editorial_state / review_version / approved_version untouched.
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,restored_from_version,created_by_user_id)
VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
		docID, nextVersion, r.project, objectKey, origName, ext, declaredMedia, mediaType, byteSize, sha, note, sourceVersion, s.principal); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_file_states SET current_version=$2 WHERE document_id=$1`, docID, nextVersion); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`, docID, randomSecretToken()); err != nil {
		return nil, err
	}
	updatedRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	updated, err := s.documentRepresentation(updatedRow, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: updated, etag: documentETag(updated, updatedRow.version)}, nil
}

func (a *API) ListDocumentFileVersions(ctx context.Context, request coreapi.ListDocumentFileVersionsRequestObject) (coreapi.ListDocumentFileVersionsResponseObject, error) {
	return a.projectOperation(ctx, opListDocumentFileVersions, request.DocumentId, nil)
}

func (a *API) UploadDocumentFileVersion(ctx context.Context, request coreapi.UploadDocumentFileVersionRequestObject) (coreapi.UploadDocumentFileVersionResponseObject, error) {
	return a.projectOperation(ctx, opUploadDocumentFileVersion, request.DocumentId, &fileVersionUploadInput{reader: request.MultipartBody})
}

func (a *API) RestoreDocumentFileVersion(ctx context.Context, request coreapi.RestoreDocumentFileVersionRequestObject) (coreapi.RestoreDocumentFileVersionResponseObject, error) {
	return a.projectOperation(ctx, opRestoreDocumentFileVersion, request.DocumentId, strconv.Itoa(request.Version))
}

func (p *projectResponse) VisitListDocumentFileVersionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitUploadDocumentFileVersionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitRestoreDocumentFileVersionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (s *projectSession) duplicateFileDocument(scope *sessionProjectScope, probeDoc documentRow, docID, srcSpaceID string) (*projectResponse, error) {
	p := scope.Project
	body := s.wire.body
	for k := range body {
		if !slices.Contains([]string{"targetSpaceId", "parentNodeId", "position", "title", "localeMode", "sourceLocale", "copyGovernanceOwner"}, k) {
			return invalid(""), nil
		}
	}

	targetSpaceID := srcSpaceID
	explicitTargetSpace := false
	if rawTarget, hasTarget := body["targetSpaceId"]; hasTarget && string(rawTarget) != "null" {
		var parsed string
		if json.Unmarshal(rawTarget, &parsed) != nil || !idPattern.MatchString(parsed) {
			return invalid("/targetSpaceId"), nil
		}
		targetSpaceID = parsed
		explicitTargetSpace = true
	}

	targetSpace, spaceReject, err := scope.OpenSpace(targetSpaceID, true)
	if err != nil {
		return nil, err
	}
	if spaceReject != nil {
		if explicitTargetSpace {
			return invalid("/targetSpaceId"), nil
		}
		return problem("FORBIDDEN"), nil
	}
	if !slices.Contains(actionsFor(targetSpace.role), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || targetSpace.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	srcDoc, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(srcDoc.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(body)
	var storedFingerprint, createdDocID, storedETag string
	var storedData []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,created_document_id,response_body,response_etag FROM document_duplicate_requests
 WHERE principal_id=$1 AND document_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, docID, key).Scan(&storedFingerprint, &createdDocID, &storedData, &storedETag)
	if err == nil {
		createdRow, rowReject, rowErr := s.loadDocument(createdDocID, false)
		if rowReject != nil || rowErr != nil {
			return rowReject, rowErr
		}
		if !slices.Contains(actionsFor(createdRow.role()), coreapi.PermissionAction("read")) {
			return problem("NOT_FOUND"), nil
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(storedData, &original); err != nil {
			return nil, err
		}
		now := documentOf(createdRow, p.OrganizationId, s.principal, original.ParentNodeId, original.Position, original.AncestorPath, original.Variants)
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = documentETag(original, createdRow.version)
		}
		return &projectResponse{status: http.StatusCreated, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	var explicitTitle *string
	if rawTitle, hasTitle := body["title"]; hasTitle {
		parsedTitle, titleReject := parseRequiredText(rawTitle, "/title")
		if titleReject != nil {
			return titleReject, nil
		}
		explicitTitle = &parsedTitle
	}
	if rawMode, hasMode := body["localeMode"]; hasMode {
		var parsedMode string
		if rawMode == nil || string(rawMode) == "null" || json.Unmarshal(rawMode, &parsedMode) != nil || (parsedMode != "all" && parsedMode != "single") {
			return invalid("/localeMode"), nil
		}
	}
	copyGovernanceOwner := false
	if rawCopyOwner, hasCopyOwner := body["copyGovernanceOwner"]; hasCopyOwner {
		parsedCopyOwner, ownerReject := parseStrictBool(rawCopyOwner, "/copyGovernanceOwner")
		if ownerReject != nil {
			return ownerReject, nil
		}
		copyGovernanceOwner = parsedCopyOwner
	}
	_, hasParentNodeID := body["parentNodeId"]
	var parsedParent *string
	if hasParentNodeID {
		var parentReject *projectResponse
		parsedParent, parentReject = parseOptionalParentNodeID(body["parentNodeId"])
		if parentReject != nil {
			return parentReject, nil
		}
	}
	var reqPos *int
	if rawPos, hasPos := body["position"]; hasPos {
		parsedPos, posReject := parseSpacePosition(rawPos)
		if posReject != nil {
			return posReject, nil
		}
		reqPos = &parsedPos
	}

	var srcTitle, srcObjectKey, srcOrigName, srcExt, srcDeclaredMedia, srcMediaType, srcSha string
	var srcByteSize int64
	err = s.tx.QueryRow(s.ctx, `SELECT fs.title, fv.object_key, fv.original_filename, fv.extension, fv.declared_media_type, fv.media_type, fv.byte_size, fv.sha256
FROM document_file_states fs
JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.current_version
WHERE fs.document_id=$1`, docID).Scan(&srcTitle, &srcObjectKey, &srcOrigName, &srcExt, &srcDeclaredMedia, &srcMediaType, &srcByteSize, &srcSha)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}

	var targetParent *string
	var siblings []treeSibling
	var targetPos int
	switch {
	case hasParentNodeID:
		targetParent = parsedParent
		if reject, err = s.validateTargetParent(targetSpaceID, "", "document", targetParent, 1); reject != nil || err != nil {
			return reject, err
		}
		siblings, err = s.listSiblingNodes(targetSpaceID, targetParent, "")
		if err != nil {
			return nil, err
		}
		targetPos = len(siblings) + 1
		if reqPos != nil {
			if *reqPos > len(siblings)+1 {
				return invalid("/position"), nil
			}
			targetPos = *reqPos
		}
	case targetSpaceID != srcDoc.space:
		targetParent = nil
		siblings, err = s.listSiblingNodes(targetSpaceID, nil, "")
		if err != nil {
			return nil, err
		}
		targetPos = len(siblings) + 1
		if reqPos != nil {
			if *reqPos > len(siblings)+1 {
				return invalid("/position"), nil
			}
			targetPos = *reqPos
		}
	default:
		var rawParent *string
		if err = s.tx.QueryRow(s.ctx, "SELECT parent_node_id FROM space_nodes WHERE space_id=$1 AND id=$2", srcDoc.space, srcDoc.id).Scan(&rawParent); err != nil {
			return nil, err
		}
		defaultLocale, localeErr := s.spaceDefaultLocale(srcDoc.space)
		if localeErr != nil {
			return nil, localeErr
		}
		placements, placeErr := s.loadSpaceTreePlacements(srcDoc.space, p.OrganizationId, defaultLocale)
		if placeErr != nil {
			return nil, placeErr
		}
		if placement, ok := placements[srcDoc.id]; ok {
			targetParent = placement.visibleParent
		}
		if reject, err = s.validateTargetParent(targetSpaceID, "", "document", targetParent, 1); reject != nil || err != nil {
			return reject, err
		}
		siblings, err = s.listSiblingNodes(targetSpaceID, targetParent, "")
		if err != nil {
			return nil, err
		}
		if reqPos != nil {
			if *reqPos > len(siblings)+1 {
				return invalid("/position"), nil
			}
			targetPos = *reqPos
		} else if parentKey(targetParent) == parentKey(rawParent) {
			targetPos = len(siblings) + 1
			for idx, sib := range siblings {
				if sib.id == srcDoc.id {
					targetPos = idx + 2
					break
				}
			}
		} else {
			targetPos = len(siblings) + 1
		}
	}

	var ownerUserID *string
	if copyGovernanceOwner && srcDoc.owner != nil {
		exists, memberErr := s.projectMemberExists(p.ProjectId, *srcDoc.owner)
		if memberErr != nil {
			return nil, memberErr
		}
		if exists {
			ownerCopy := *srcDoc.owner
			ownerUserID = &ownerCopy
		}
	}

	newTitle := srcTitle + "（副本）"
	if utf8.RuneCountInString(newTitle) > maxFileTitleRunes {
		runes := []rune(srcTitle)
		limit := maxFileTitleRunes - len([]rune("（副本）"))
		if limit < 1 {
			limit = 1
		}
		newTitle = string(runes[:limit]) + "（副本）"
	}
	if explicitTitle != nil {
		trimmed := strings.TrimSpace(*explicitTitle)
		if utf8.RuneCountInString(trimmed) > maxFileTitleRunes {
			return invalid("/title"), nil
		}
		newTitle = trimmed
	}

	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	newDocID := s.plannedID("file_dup", "df")
	newObjectKey := s.storage.Key(fileStorageObjectKey(p.ProjectId, newDocID, 1))

	// Copy the current source bytes outside every DB transaction: verifyObject
	// streams srcObjectKey into a temp file before putFile stages it in the
	// same off-transaction writeObjects pass.
	if s.objects != nil && s.objects.uploaded == nil {
		tmpFile, createErr := os.CreateTemp("", "docfabric-file-dup-*.upload")
		if createErr != nil {
			return nil, createErr
		}
		tmpPath := tmpFile.Name()
		_ = tmpFile.Close()
		s.wire.fileUpload = &fileUploadMultipart{filePath: tmpPath}
		copyIdentity := "file-dup-copy:" + srcObjectKey + ":" + srcSha
		if _, err = s.verifyObject(copyIdentity, func(ctx context.Context, st ObjectStore) *projectResponse {
			rc, getErr := st.GetRange(ctx, srcObjectKey, 0, srcByteSize)
			if getErr != nil {
				return problem("STORAGE_UNAVAILABLE")
			}
			defer rc.Close()
			f, openErr := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
			if openErr != nil {
				return problem("INTERNAL_ERROR")
			}
			hasher := sha256.New()
			written, copyErr := io.Copy(io.MultiWriter(f, hasher), rc)
			closeErr := f.Close()
			if copyErr != nil || closeErr != nil || written != srcByteSize || hex.EncodeToString(hasher.Sum(nil)) != srcSha {
				return problem("STORAGE_UNAVAILABLE")
			}
			return nil
		}); err != nil {
			return nil, err
		}
		if err = s.putFile(newObjectKey, tmpPath, srcByteSize, srcSha, "application/octet-stream"); err != nil {
			return nil, err
		}
		return &projectResponse{status: http.StatusCreated}, nil
	}
	copyIdentity := "file-dup-copy:" + srcObjectKey + ":" + srcSha
	if s.objects != nil && !s.objects.verified[copyIdentity] {
		return nil, errStagedObjectsChanged
	}
	if err = s.putFile(newObjectKey, "", srcByteSize, srcSha, "application/octet-stream"); err != nil {
		return nil, err
	}

	if _, err = s.tx.Exec(s.ctx, "DELETE FROM document_duplicate_requests WHERE principal_id=$1 AND document_id=$2 AND request_key=$3",
		s.principal, docID, key); err != nil {
		return nil, err
	}
	slugSeed := newTitle
	if explicitTitle == nil && probeDoc.slug != nil && *probeDoc.slug != "" {
		slugSeed = *probeDoc.slug
	}
	slug, err := s.allocateContentSlug(targetSpaceID, slugSeed, "document", nil)
	if err != nil {
		return nil, err
	}
	docVersion := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','document-create',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug,document_kind,description)
 VALUES($1,$2,$3,$4,$5,$6,'file',$7)`, newDocID, p.ProjectId, targetSpaceID, ownerUserID, docVersion, slug, srcDoc.description); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_states(document_id,project_id,title,current_version,editorial_state)
 VALUES($1,$2,$3,1,'draft')`, newDocID, p.ProjectId, newTitle); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,created_by_user_id)
 VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,'',$10)`,
		newDocID, p.ProjectId, newObjectKey, srcOrigName, srcExt, srcDeclaredMedia, srcMediaType, srcByteSize, srcSha, s.principal); err != nil {
		return nil, err
	}
	if targetPos <= len(siblings) {
		if err = s.insertAndRenumberSiblings(targetSpaceID, targetParent, targetPos); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, newDocID, targetSpaceID, targetParent, targetPos, randomSecretToken()); err != nil {
		return nil, err
	}
	newRow, reject, err := s.loadDocument(newDocID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created, err := s.documentRepresentation(newRow, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	tag := documentETag(created, docVersion)
	respData, err := json.Marshal(created)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_duplicate_requests(principal_id,document_id,request_key,fingerprint,created_document_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, docID, key, fingerprint, newDocID, respData, tag); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: created, etag: tag}, nil
}
