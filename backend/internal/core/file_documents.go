package core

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
	"mime"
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
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/oapi-codegen/nullable"
)

const (
	opUploadSpaceFile        = "document-file-upload"
	opUpdateFileDocument     = "document-file-update"
	opGetDocumentFileContent = "document-file-content"
	fileUploadMaxParts       = 16
	fileUploadMaxFieldBytes  = 16 * 1024
)

type fileUploadMultipart struct {
	filePath          string
	fileSize          int64
	sha256Hex         string
	originalFilename  string
	extension         string
	declaredMediaType string
	fields            map[string]string
}

type nonKdocMeta struct {
	title          string
	editorialState coreapi.EditorialState
	file           *coreapi.DocumentFileSummary
}

func filePayloadTooLargeProblem(limitBytes int64) *projectResponse {
	return &projectResponse{
		status: http.StatusRequestEntityTooLarge,
		body: map[string]any{
			"type":       "urn:docfabric:problem:file-payload-too-large",
			"title":      "File payload too large",
			"status":     http.StatusRequestEntityTooLarge,
			"code":       "FILE_PAYLOAD_TOO_LARGE",
			"traceId":    newEntityID("tr"),
			"limitBytes": limitBytes,
		},
	}
}

func fileExtensionBlockedProblem() *projectResponse {
	reject := invalid("/file")
	reject.body.(map[string]any)["errors"] = []map[string]string{
		{"pointer": "/file", "code": "file_extension_blocked"},
	}
	return reject
}

// loadNonKdocMetaMapTx fetches language-independent metadata and current file
// version summaries for any file/board documents in a single batched round trip
// per kind. KDoc documents are skipped untouched.
func loadNonKdocMetaMapTx(ctx context.Context, tx pgx.Tx, fileIDs, boardIDs []string) (map[string]nonKdocMeta, error) {
	out := make(map[string]nonKdocMeta, len(fileIDs)+len(boardIDs))
	if len(fileIDs) > 0 {
		rows, err := tx.Query(ctx, `SELECT fs.document_id, fs.title, fs.current_version, fs.editorial_state::text,
  fs.review_version, fs.approved_version,
  fs.assigned_reviewer_user_id, fs.assigned_at,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om
     JOIN projects p ON p.organization_id=om.organization_id
     JOIN users u ON u.id=om.user_id
    WHERE p.id=fs.project_id AND om.user_id=fs.assigned_reviewer_user_id),
  fv.original_filename, fv.extension, fv.declared_media_type, fv.media_type,
  fv.byte_size, fv.sha256, fv.note, fv.created_at, fv.created_by_user_id
FROM document_file_states fs
JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.current_version
WHERE fs.document_id = ANY($1)`, fileIDs)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var docID, title, state, origName, ext, declaredMedia, mediaType, sha, note string
			var curVer int
			var reviewVer, approvedVer *int
			var assignedID, assignedDisplay *string
			var assignedAt *time.Time
			var byteSize int64
			var createdAt time.Time
			var createdBy *string
			if err = rows.Scan(&docID, &title, &curVer, &state, &reviewVer, &approvedVer,
				&assignedID, &assignedAt, &assignedDisplay,
				&origName, &ext, &declaredMedia, &mediaType, &byteSize, &sha, &note, &createdAt, &createdBy); err != nil {
				rows.Close()
				return nil, err
			}
			reviewNull := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if reviewVer != nil {
				reviewNull = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*reviewVer))
			}
			approvedNull := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
			if approvedVer != nil {
				approvedNull = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approvedVer))
			}
			createdByNull := nullable.NewNullNullable[coreapi.NullableId]()
			if createdBy != nil {
				createdByNull = nullable.NewNullableWithValue(coreapi.NullableId(*createdBy))
			}
			assignedNull := nullable.NewNullNullable[coreapi.NullableId]()
			assignedName := nullable.NewNullNullable[string]()
			if assignedID != nil {
				assignedNull = nullable.NewNullableWithValue(coreapi.NullableId(*assignedID))
				if assignedDisplay != nil {
					assignedName = nullable.NewNullableWithValue(*assignedDisplay)
				} else {
					assignedName = nullable.NewNullableWithValue("已移除成员")
				}
			}
			assignedAtUTC := nullable.NewNullNullable[time.Time]()
			if assignedAt != nil {
				assignedAtUTC = nullable.NewNullableWithValue(assignedAt.UTC())
			}
			previewKind, previewDowngraded := deriveFilePreview(ext, mediaType)
			summary := &coreapi.DocumentFileSummary{
				CurrentVersion:              curVer,
				EditorialState:              coreapi.EditorialState(state),
				ReviewVersion:               reviewNull,
				ApprovedVersion:             approvedNull,
				OriginalFilename:            origName,
				Extension:                   ext,
				DeclaredMediaType:           declaredMedia,
				MediaType:                   mediaType,
				ByteSize:                    int(byteSize),
				Sha256:                      sha,
				Note:                        note,
				CreatedAt:                   createdAt.UTC(),
				CreatedByUserId:             createdByNull,
				CanConvertToKdoc:            isConvertibleToKdoc(ext),
				PreviewKind:                 coreapi.DocumentFilePreviewKind(previewKind),
				PreviewDowngraded:           previewDowngraded,
				AssignedReviewerUserId:      assignedNull,
				AssignedReviewerDisplayName: assignedName,
				AssignedAt:                  assignedAtUTC,
			}
			out[docID] = nonKdocMeta{
				title:          title,
				editorialState: coreapi.EditorialState(state),
				file:           summary,
			}
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	if len(boardIDs) > 0 {
		rows, err := tx.Query(ctx, `SELECT document_id, title, editorial_state::text FROM document_board_states WHERE document_id = ANY($1)`, boardIDs)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var docID, title, state string
			if err = rows.Scan(&docID, &title, &state); err != nil {
				rows.Close()
				return nil, err
			}
			out[docID] = nonKdocMeta{
				title:          title,
				editorialState: coreapi.EditorialState(state),
			}
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return out, nil
}

func applyNonKdocMetaTx(ctx context.Context, tx pgx.Tx, rows []documentRow, docs []*coreapi.Document) error {
	var fileIDs, boardIDs []string
	for _, r := range rows {
		switch r.documentKind {
		case "file":
			fileIDs = append(fileIDs, r.id)
		case "board":
			boardIDs = append(boardIDs, r.id)
		}
	}
	if len(fileIDs) == 0 && len(boardIDs) == 0 {
		return nil
	}
	metaMap, err := loadNonKdocMetaMapTx(ctx, tx, fileIDs, boardIDs)
	if err != nil {
		return err
	}
	for i, r := range rows {
		meta, ok := metaMap[r.id]
		if !ok {
			continue
		}
		t := meta.title
		docs[i].Title = &t
		if r.documentKind == "file" {
			docs[i].File = meta.file
		}
	}
	return nil
}

func loadNonKdocTreeMetaTx(ctx context.Context, tx pgx.Tx, visibleDocs map[string]rawTreeDocumentMeta) error {
	var fileIDs, boardIDs []string
	for docID, meta := range visibleDocs {
		switch meta.documentKind {
		case "file":
			fileIDs = append(fileIDs, docID)
		case "board":
			boardIDs = append(boardIDs, docID)
		}
	}
	if len(fileIDs) == 0 && len(boardIDs) == 0 {
		return nil
	}
	metaMap, err := loadNonKdocMetaMapTx(ctx, tx, fileIDs, boardIDs)
	if err != nil {
		return err
	}
	for docID, nk := range metaMap {
		meta := visibleDocs[docID]
		meta.title = nk.title
		meta.editorialState = nk.editorialState
		meta.file = nk.file
		visibleDocs[docID] = meta
	}
	return nil
}

func (s *projectSession) readFileUploadMultipart(reader *multipart.Reader, policy fileUploadPolicy) (*fileUploadMultipart, *projectResponse, error) {
	if s.objects != nil && s.wire.fileUpload != nil {
		return s.wire.fileUpload, nil, nil
	}
	if reader == nil {
		return nil, problem("MALFORMED_REQUEST"), nil
	}
	media, _, err := mime.ParseMediaType(s.wire.request.Header.Get("Content-Type"))
	if err != nil || media != "multipart/form-data" {
		return nil, problem("MALFORMED_REQUEST"), nil
	}
	allowed := map[string]bool{
		"file": true, "title": true, "description": true,
		"parentNodeId": true, "position": true, "note": true, "slug": true,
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
		part, nextErr := reader.NextPart()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			cleanup()
			return nil, problem("MALFORMED_REQUEST"), nil
		}
		parts++
		if parts > fileUploadMaxParts {
			_ = part.Close()
			cleanup()
			return nil, problem("MALFORMED_REQUEST"), nil
		}
		name := part.FormName()
		if !allowed[name] {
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
			tmpFile, createErr := os.CreateTemp("", "docfabric-file-*.upload")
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
		if _, dup := out.fields[name]; dup {
			_ = part.Close()
			cleanup()
			return nil, invalid("/" + name), nil
		}
		valBytes, readErr := io.ReadAll(io.LimitReader(part, fileUploadMaxFieldBytes+1))
		_ = part.Close()
		if readErr != nil || len(valBytes) > fileUploadMaxFieldBytes {
			cleanup()
			return nil, invalid("/" + name), nil
		}
		val := string(valBytes)
		if !utf8.ValidString(val) || strings.ContainsRune(val, 0) {
			cleanup()
			return nil, invalid("/" + name), nil
		}
		out.fields[name] = val
	}
	if out.filePath == "" {
		cleanup()
		return nil, invalid("/file"), nil
	}
	s.wire.fileUpload = out
	return out, nil, nil
}

func (a *API) fileUploadHTTP(w http.ResponseWriter, r *http.Request) {
	wire := &projectWire{request: r}
	defer wire.cleanup()
	ctx := context.WithValue(r.Context(), projectWireKey{}, wire)
	reader, err := r.MultipartReader()
	if err != nil {
		_ = problem("MALFORMED_REQUEST").write(w)
		return
	}
	resp, callErr := a.projectOperation(ctx, opUploadSpaceFile, r.PathValue("spaceId"), reader)
	if callErr != nil {
		slog.Default().Error("file upload failed", "error", callErr.Error())
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if resp == nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	_ = resp.write(w)
}

func (s *projectSession) uploadSpaceFile(spaceID string, reader *multipart.Reader) (*projectResponse, error) {
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	owner, reject, err := s.loadSpace(spaceID, project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(owner.role), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || owner.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	policy := s.api.activeFileUploadPolicy()
	upload, reject, err := s.readFileUploadMultipart(reader, policy)
	if reject != nil || err != nil {
		return reject, err
	}

	title := defaultTitleFromFilename(upload.originalFilename)
	if rawTitle, has := upload.fields["title"]; has && strings.TrimSpace(rawTitle) != "" {
		t := strings.TrimSpace(rawTitle)
		if utf8.RuneCountInString(t) > maxFileTitleRunes {
			return invalid("/title"), nil
		}
		title = t
	}
	description := ""
	if rawDesc, has := upload.fields["description"]; has {
		d := strings.TrimSpace(rawDesc)
		if utf8.RuneCountInString(d) > maxFileDescription {
			return invalid("/description"), nil
		}
		description = d
	}
	note := ""
	if rawNote, has := upload.fields["note"]; has {
		n := strings.TrimSpace(rawNote)
		if utf8.RuneCountInString(n) > maxFileVersionNote {
			return invalid("/note"), nil
		}
		note = n
	}
	var parentID *string
	if rawParent, has := upload.fields["parentNodeId"]; has {
		trimmed := strings.TrimSpace(rawParent)
		if trimmed != "" && trimmed != "null" {
			if !idPattern.MatchString(trimmed) {
				return invalid("/parentNodeId"), nil
			}
			parentID = &trimmed
		}
	}
	var explicitPos *int
	if rawPos, has := upload.fields["position"]; has && strings.TrimSpace(rawPos) != "" {
		pos, convErr := strconv.Atoi(strings.TrimSpace(rawPos))
		if convErr != nil || pos < 1 {
			return invalid("/position"), nil
		}
		explicitPos = &pos
	}
	var explicitSlug *string
	if rawSlug, has := upload.fields["slug"]; has && strings.TrimSpace(rawSlug) != "" {
		sl := strings.TrimSpace(rawSlug)
		if len(sl) > maxContentSlug || !contentSlugPattern.MatchString(sl) {
			return invalid("/slug"), nil
		}
		explicitSlug = &sl
	}

	fingerprintInput := map[string]any{
		"op":               opUploadSpaceFile,
		"fileSha256":       upload.sha256Hex,
		"fileSize":         upload.fileSize,
		"originalFilename": upload.originalFilename,
		"title":            title,
		"description":      description,
		"note":             note,
		"parentNodeId":     parentKey(parentID),
		"position":         explicitPos,
		"slug":             stringOrEmpty(explicitSlug),
	}
	fpBytes, _ := json.Marshal(fingerprintInput)
	fingerprint := digest(string(fpBytes))

	var storedFingerprint, storedDocID, storedETag string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,document_id,response_body,response_etag FROM document_create_requests
 WHERE principal_id=$1 AND space_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, spaceID, key).Scan(&storedFingerprint, &storedDocID, &storedBody, &storedETag)
	if err == nil {
		r, docReject, e := s.loadDocument(storedDocID, false)
		if docReject != nil || e != nil {
			return docReject, e
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		return &projectResponse{status: http.StatusCreated, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	if reject, err = s.validateTargetParent(spaceID, "", "document", parentID, 1); reject != nil || err != nil {
		return reject, err
	}
	siblings, err := s.listSiblingNodes(spaceID, parentID, "")
	if err != nil {
		return nil, err
	}
	pos := len(siblings) + 1
	if explicitPos != nil {
		if *explicitPos > len(siblings)+1 {
			return invalid("/position"), nil
		}
		pos = *explicitPos
	}

	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	docID := s.plannedID("file_doc", "df")
	objectKey := s.storage.Key(fileStorageObjectKey(project, docID, 1))
	if err = s.putFile(objectKey, upload.filePath, upload.fileSize, upload.sha256Hex, "application/octet-stream"); err != nil {
		return nil, err
	}
	// Validation pass stops here before committing metadata; authoritative pass continues.
	if s.objects != nil && s.objects.uploaded == nil {
		return &projectResponse{status: http.StatusCreated}, nil
	}

	if _, err = s.tx.Exec(s.ctx, "DELETE FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3",
		s.principal, spaceID, key); err != nil {
		return nil, err
	}
	slug, err := s.allocateContentSlug(spaceID, title, "document", explicitSlug)
	if err != nil {
		return nil, err
	}
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','document-create',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug,document_kind,description)
 VALUES($1,$2,$3,NULL,$4,$5,'file',$6)`, docID, project, spaceID, version, slug, description); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_states(document_id,project_id,title,current_version,editorial_state)
 VALUES($1,$2,$3,1,'draft')`, docID, project, title); err != nil {
		return nil, err
	}
	inspection := inspectUploadedFilePreview(upload.filePath, upload.extension, upload.fileSize)
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,created_by_user_id)
 VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		docID, project, objectKey, upload.originalFilename, upload.extension, upload.declaredMediaType, inspection.mediaType, upload.fileSize, upload.sha256Hex, note, s.principal); err != nil {
		return nil, err
	}
	if pos <= len(siblings) {
		if err = s.insertAndRenumberSiblings(spaceID, parentID, pos); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, docID, spaceID, parentID, pos, randomSecretToken()); err != nil {
		return nil, err
	}
	r, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created, err := s.documentRepresentation(r, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	etag := documentETag(created, version)
	resp := &projectResponse{status: http.StatusCreated, body: created, etag: etag}
	data, err := json.Marshal(created)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_create_requests(principal_id,space_id,request_key,fingerprint,document_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, spaceID, key, fingerprint, docID, data, etag); err != nil {
		return nil, err
	}
	return resp, nil
}

func (s *projectSession) updateFileDocument(docID string) (*projectResponse, error) {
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
	if r.projectArchived || r.spaceArchived {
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
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	for k := range body {
		if k != "title" && k != "description" && k != "slug" {
			return invalid("/" + k), nil
		}
	}
	var newTitle *string
	if rawTitle, has := body["title"]; has {
		var t string
		if json.Unmarshal(rawTitle, &t) != nil {
			return invalid("/title"), nil
		}
		t = strings.TrimSpace(t)
		runes := utf8.RuneCountInString(t)
		if runes < 1 || runes > maxFileTitleRunes || strings.ContainsRune(t, 0) {
			return invalid("/title"), nil
		}
		newTitle = &t
	}
	var newDesc *string
	if rawDesc, has := body["description"]; has {
		var d string
		if json.Unmarshal(rawDesc, &d) != nil {
			return invalid("/description"), nil
		}
		if utf8.RuneCountInString(d) > maxFileDescription || strings.ContainsRune(d, 0) {
			return invalid("/description"), nil
		}
		newDesc = &d
	}
	var newSlug *string
	if _, has := body["slug"]; has {
		parsedSlug, slugReject := requestedContentSlug(body)
		if slugReject != nil {
			return slugReject, nil
		}
		newSlug = parsedSlug
	}
	nextVersion := randomSecretToken()
	finalDesc := r.description
	if newDesc != nil {
		finalDesc = *newDesc
	}
	finalSlug := r.slug
	if newSlug != nil {
		finalSlug = newSlug
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET description=$2,slug=$3,metadata_version=$4 WHERE id=$1`,
		docID, finalDesc, finalSlug, nextVersion); err != nil {
		return contentSlugWriteError(err)
	}
	if newTitle != nil {
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_file_states SET title=$2 WHERE document_id=$1`, docID, *newTitle); err != nil {
			return nil, err
		}
	}
	updatedRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	updated, err := s.documentRepresentation(updatedRow, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: updated, etag: documentETag(updated, updatedRow.version)}, nil
}

type fileDownloadMeta struct {
	objectKey        string
	originalFilename string
	extension        string
	mediaType        string
	byteSize         int64
	sha256Hex        string
}

type prefixReadCloser struct {
	io.Reader
	closer io.Closer
}

func (p *prefixReadCloser) Close() error {
	return p.closer.Close()
}

func (a *API) readFullFileBounded(ctx context.Context, meta fileDownloadMeta, maxBytes int64) ([]byte, error) {
	if meta.byteSize > maxBytes {
		return nil, errors.New("file exceeds bounded preview inspection size")
	}
	rc, err := a.storage.GetRange(ctx, meta.objectKey, 0, meta.byteSize)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errors.New("file exceeds bounded preview inspection size")
	}
	return data, nil
}

func (a *API) fileContentHTTP(w http.ResponseWriter, r *http.Request) {
	if a.db == nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	docID := r.PathValue("documentId")
	if !idPattern.MatchString(docID) {
		_ = invalid("/documentId").write(w)
		return
	}
	if r.URL.RawQuery != "" {
		query := r.URL.Query()
		for k, v := range query {
			if (k != "version" && k != "download" && k != "disposition") || len(v) != 1 {
				_ = problem("MALFORMED_REQUEST").write(w)
				return
			}
		}
	}
	requestedVersion := 0
	if rawVer := r.URL.Query().Get("version"); rawVer != "" {
		v, convErr := strconv.Atoi(rawVer)
		if convErr != nil || v < 1 {
			_ = invalid("/version").write(w)
			return
		}
		requestedVersion = v
	}
	rawDL := r.URL.Query().Get("download")
	if rawDL != "" && rawDL != "true" && rawDL != "false" && rawDL != "1" && rawDL != "0" {
		_ = invalid("/download").write(w)
		return
	}
	rawDisp := r.URL.Query().Get("disposition")
	if rawDisp != "" && rawDisp != "inline" && rawDisp != "attachment" {
		_ = invalid("/disposition").write(w)
		return
	}
	requestInline := rawDisp == "inline" && rawDL != "true" && rawDL != "1"

	wire := &projectWire{request: r}
	defer wire.cleanup()
	ctx := context.WithValue(r.Context(), projectWireKey{}, wire)

	// Phase 1: short read transaction strictly for authentication, authorization,
	// and loading the committed version metadata. Release DB connection before I/O.
	tx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	s := &projectSession{ctx: ctx, tx: tx, wire: wire, api: a, storage: a.storage}
	auth, reject, err := a.httpKernel().authenticateTx(ctx, tx, r, httpAuthOptions{
		operation:        opGetDocumentFileContent,
		requireCSRF:      false,
		setSessionConfig: true,
	})
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		if reject != nil {
			_ = reject.write(w)
		} else {
			_ = problem("INTERNAL_ERROR").write(w)
		}
		return
	}
	s.auth = auth
	s.principal = auth.UserID

	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		if reject != nil {
			_ = reject.write(w)
		} else {
			_ = problem("INTERNAL_ERROR").write(w)
		}
		return
	}
	docRow, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		if reject != nil {
			_ = reject.write(w)
		} else {
			_ = problem("INTERNAL_ERROR").write(w)
		}
		return
	}
	if docRow.documentKind != "file" || !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
		_ = tx.Rollback(ctx)
		_ = problem("NOT_FOUND").write(w)
		return
	}
	targetVersion := requestedVersion
	if targetVersion == 0 {
		if err = tx.QueryRow(ctx, `SELECT current_version FROM document_file_states WHERE document_id=$1`, docID).Scan(&targetVersion); err != nil {
			_ = tx.Rollback(ctx)
			if errors.Is(err, pgx.ErrNoRows) {
				_ = problem("NOT_FOUND").write(w)
				return
			}
			_ = problem("INTERNAL_ERROR").write(w)
			return
		}
	}
	var meta fileDownloadMeta
	err = tx.QueryRow(ctx, `SELECT object_key, original_filename, extension, media_type, byte_size, sha256 FROM document_file_versions WHERE document_id=$1 AND version=$2`,
		docID, targetVersion).Scan(&meta.objectKey, &meta.originalFilename, &meta.extension, &meta.mediaType, &meta.byteSize, &meta.sha256Hex)
	_ = tx.Rollback(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = problem("NOT_FOUND").write(w)
		return
	}
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}

	etag := objectETag(meta.sha256Hex)
	if r.Header.Get("Range") == "" && r.Header.Get("If-None-Match") == etag {
		_ = notModifiedResponse(etag, "").write(w)
		return
	}
	if a.storage == nil {
		_ = problem("STORAGE_UNAVAILABLE").write(w)
		return
	}

	previewKind, _ := deriveFilePreview(meta.extension, meta.mediaType)
	headers := fileSecurityHeaders(meta.originalFilename, etag)
	openStream := func(rCtx context.Context, offset, length int64) (io.ReadCloser, error) {
		return a.storage.GetRange(rCtx, meta.objectKey, offset, length)
	}

	if requestInline && previewKind != filePreviewNone {
		mt := strings.ToLower(strings.TrimSpace(meta.mediaType))
		// Defense-in-depth re-verification for inline previews before emitting a
		// preview Content-Type or inline disposition.
		if mt == "image/svg+xml" || mt == "text/plain; charset=utf-8" {
			limit := int64(maxTextPreviewBytes)
			if mt == "image/svg+xml" {
				limit = int64(transfer.MaxDrawingSvgBytes)
			}
			if data, readErr := a.readFullFileBounded(r.Context(), meta, limit); readErr == nil && validateInlinePreviewBytes(meta.extension, meta.mediaType, data, false) {
				headers = filePreviewResponseHeaders(meta.originalFilename, meta.extension, meta.mediaType, etag, true)
				openStream = func(_ context.Context, offset, length int64) (io.ReadCloser, error) {
					return io.NopCloser(bytes.NewReader(data[offset : offset+length])), nil
				}
			}
		} else if previewKind == filePreviewImage && r.Header.Get("Range") == "" && meta.byteSize <= maxImagePreviewBytes {
			if data, readErr := a.readFullFileBounded(r.Context(), meta, maxImagePreviewBytes); readErr == nil && validateInlinePreviewBytes(meta.extension, meta.mediaType, data, false) {
				headers = filePreviewResponseHeaders(meta.originalFilename, meta.extension, meta.mediaType, etag, true)
				openStream = func(_ context.Context, offset, length int64) (io.ReadCloser, error) {
					return io.NopCloser(bytes.NewReader(data[offset : offset+length])), nil
				}
			}
		} else {
			// Streaming PDF and ranged raster images: verify leading magic bytes
			// without buffering the full file in memory, including offset > 0 requests.
			rng, hasRange, rngErr := parseSingleByteRange(r.Header.Get("Range"), meta.byteSize)
			if rngErr == nil {
				offset := int64(0)
				length := meta.byteSize
				if hasRange {
					offset = rng.start
					length = rng.end - rng.start + 1
				}
				if offset > 0 {
					probeLen := min(meta.byteSize, 64)
					probeRC, getErr := a.storage.GetRange(r.Context(), meta.objectKey, 0, probeLen)
					if getErr != nil {
						slog.Default().Warn("file object stream failed", "documentId", docID, "version", targetVersion, "error", fmt.Sprint(getErr))
						_ = problem("STORAGE_UNAVAILABLE").write(w)
						return
					}
					probe := make([]byte, probeLen)
					n, _ := io.ReadFull(probeRC, probe)
					_ = probeRC.Close()
					probe = probe[:n]
					if validateInlinePreviewBytes(meta.extension, meta.mediaType, probe, true) {
						headers = filePreviewResponseHeaders(meta.originalFilename, meta.extension, meta.mediaType, etag, true)
					}
				} else {
					rc, getErr := a.storage.GetRange(r.Context(), meta.objectKey, 0, length)
					if getErr != nil {
						slog.Default().Warn("file object stream failed", "documentId", docID, "version", targetVersion, "error", fmt.Sprint(getErr))
						_ = problem("STORAGE_UNAVAILABLE").write(w)
						return
					}
					probeLen := min(length, 64)
					probe := make([]byte, probeLen)
					n, _ := io.ReadFull(rc, probe)
					probe = probe[:n]
					if validateInlinePreviewBytes(meta.extension, meta.mediaType, probe, true) {
						headers = filePreviewResponseHeaders(meta.originalFilename, meta.extension, meta.mediaType, etag, true)
					}
					openStream = func(_ context.Context, _, _ int64) (io.ReadCloser, error) {
						return &prefixReadCloser{
							Reader: io.MultiReader(bytes.NewReader(probe), rc),
							closer: rc,
						}, nil
					}
				}
			}
		}
	}

	if err = writeByteRangeResponse(w, r, meta.byteSize, headers, openStream); err != nil {
		slog.Default().Warn("file object stream failed", "documentId", docID, "version", targetVersion, "error", fmt.Sprint(err))
		// Headers may already be written; only write problem+json if Range read failed before WriteHeader.
		if w.Header().Get("Accept-Ranges") == "" {
			_ = problem("STORAGE_UNAVAILABLE").write(w)
		}
	}
}

func (a *API) UploadSpaceFile(ctx context.Context, request coreapi.UploadSpaceFileRequestObject) (coreapi.UploadSpaceFileResponseObject, error) {
	resp, err := a.projectOperation(ctx, opUploadSpaceFile, request.SpaceId, request.Body)
	if err != nil {
		return nil, err
	}
	return resp, nil
}

func (a *API) UpdateFileDocument(ctx context.Context, request coreapi.UpdateFileDocumentRequestObject) (coreapi.UpdateFileDocumentResponseObject, error) {
	resp, err := a.projectOperation(ctx, opUpdateFileDocument, request.DocumentId, nil)
	if err != nil {
		return nil, err
	}
	return resp, nil
}

func (a *API) GetDocumentFileContent(_ context.Context, _ coreapi.GetDocumentFileContentRequestObject) (coreapi.GetDocumentFileContentResponseObject, error) {
	return nil, ErrNotImplemented
}
