package core

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"log/slog"
	"net/http"
	"net/url"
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
	opCreateSpaceBoard       = "document-board-create"
	opGetBoardDraft          = "document-board-get"
	opSaveBoardDraft         = "document-board-save"
	opGetBoardDraftSvg       = "document-board-draft-svg"
	opListBoardVersions      = "document-board-versions-list"
	opCreateBoardVersion     = "document-board-version-create"
	opRestoreBoardVersion    = "document-board-version-restore"
	opGetBoardVersionContent = "document-board-version-content"
	opGetBoardEditorial      = "document-board-editorial-get"
	opActOnBoardEditorial    = "document-board-editorial-action"

	boardVersionEventType = "board.version.v1"

	defaultBoardWidthPx  = 800
	defaultBoardHeightPx = 600
	defaultBoardSchema   = `{"schemaVersion":1,"settings":{"background":"#ffffff","grid":{"visible":true,"size":10,"color":"#e5e7eb","snap":false}},"elements":[],"edges":[]}`
	defaultBoardSvg      = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"></svg>`

	maxBoardNoteRunes   = 500
	maxBoardReasonRunes = 2000
)

type boardSnapshotPrefetch struct {
	schemaBytes []byte
	svgBytes    []byte
	widthPx     int
	heightPx    int
	title       string
}

type boardDraftRow struct {
	documentID           string
	projectID            string
	spaceID              string
	title                string
	description          string
	slug                 *string
	draftVersion         string
	draftSchemaKey       string
	draftSchemaSha256    string
	draftSchemaByteSize  int64
	draftSvgKey          string
	draftSvgSha256       string
	draftSvgByteSize     int64
	draftWidthPx         int
	draftHeightPx        int
	draftExtractedText   string
	draftUpdatedByUserID *string
	draftUpdatedAt       time.Time
	hasUnapprovedChanges bool
	currentVersion       *int
	editorialState       string
	reviewVersion        *int
	approvedVersion      *int
	editorialVersion     string
	assignedReviewerID   *string
	assignedAt           *time.Time
}

func boardDraftObjectKeys(projectID, docID, schemaSha, svgSha string) (schemaKey, svgKey string) {
	prefix := "boards/" + projectID + "/" + docID + "/draft-"
	return prefix + schemaSha + ".schema.json", prefix + svgSha + ".svg"
}

func nullableRev(v *int) nullable.Nullable[coreapi.NullableRevisionNumber] {
	if v == nil {
		return nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	}
	return nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*v))
}

func nullableCoreID(v *string) nullable.Nullable[coreapi.NullableId] {
	if v == nil {
		return nullable.NewNullNullable[coreapi.NullableId]()
	}
	return nullable.NewNullableWithValue(coreapi.NullableId(*v))
}

func nullableStrPtr(v *string) nullable.Nullable[string] {
	if v == nil {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(*v)
}

func boardDraftETag(row boardDraftRow) string {
	return `"` + digest(strings.Join([]string{
		row.documentID,
		row.draftVersion,
		row.title,
		row.description,
		stringOrEmpty(row.slug),
		row.editorialVersion,
		strconv.FormatBool(row.hasUnapprovedChanges),
		strconv.Itoa(row.draftWidthPx),
		strconv.Itoa(row.draftHeightPx),
		func() string {
			if row.currentVersion == nil {
				return ""
			}
			return strconv.Itoa(*row.currentVersion)
		}(),
	}, "\x00")) + `"`
}

func boardEditorialETag(docID, editorialVersion, editorialState string, currentVersion, reviewVersion, approvedVersion *int, assignedID *string, decisionCount int) string {
	intText := func(v *int) string {
		if v == nil {
			return ""
		}
		return strconv.Itoa(*v)
	}
	return `"` + digest(strings.Join([]string{
		docID,
		editorialVersion,
		editorialState,
		intText(currentVersion),
		intText(reviewVersion),
		intText(approvedVersion),
		stringOrEmpty(assignedID),
		strconv.Itoa(decisionCount),
	}, "\x00")) + `"`
}

func boardSvgSecurityHeaders(etag, filename string, download bool) map[string]string {
	h := map[string]string{
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "sandbox",
		"Cache-Control":           "no-store",
		"ETag":                    etag,
	}
	if download && filename != "" {
		h["Content-Disposition"] = fileAttachmentDisposition(filename)
	}
	return h
}

func boardDraftDetailOf(row boardDraftRow, schemaJSON string, spaceArchived bool) coreapi.BoardDraftDetail {
	lifecycle := coreapi.Lifecycle("active")
	if spaceArchived {
		lifecycle = coreapi.Lifecycle("archived")
	}
	slugNull := nullable.NewNullNullable[coreapi.ContentSlug]()
	if row.slug != nil {
		slugNull = nullable.NewNullableWithValue(coreapi.ContentSlug(*row.slug))
	}
	return coreapi.BoardDraftDetail{
		DocumentId:           row.documentID,
		ProjectId:            row.projectID,
		SpaceId:              row.spaceID,
		Title:                row.title,
		Description:          row.description,
		Slug:                 slugNull,
		DraftVersion:         row.draftVersion,
		SchemaJson:           schemaJSON,
		SchemaSha256:         row.draftSchemaSha256,
		SvgSha256:            row.draftSvgSha256,
		WidthPx:              row.draftWidthPx,
		HeightPx:             row.draftHeightPx,
		ExtractedText:        row.draftExtractedText,
		HasUnapprovedChanges: row.hasUnapprovedChanges,
		CurrentVersion:       nullableRev(row.currentVersion),
		EditorialState:       coreapi.EditorialState(row.editorialState),
		ReviewVersion:        nullableRev(row.reviewVersion),
		ApprovedVersion:      nullableRev(row.approvedVersion),
		EditorialVersion:     row.editorialVersion,
		UpdatedAt:            row.draftUpdatedAt.UTC(),
		UpdatedByUserId:      nullableCoreID(row.draftUpdatedByUserID),
		SpaceLifecycle:       lifecycle,
	}
}

func loadBoardSummariesQueryTx(ctx context.Context, tx pgx.Tx, boardIDs []string, organization string) (map[string]*coreapi.DocumentBoardSummary, error) {
	out := make(map[string]*coreapi.DocumentBoardSummary, len(boardIDs))
	if len(boardIDs) == 0 {
		return out, nil
	}
	rows, err := tx.Query(ctx, `SELECT bs.document_id, bs.title, bs.draft_version,
  bs.draft_width_px, bs.draft_height_px, bs.draft_updated_at, bs.draft_updated_by_user_id,
  bs.has_unapproved_changes, bs.current_version, bs.editorial_state::text,
  bs.review_version, bs.approved_version, bs.editorial_version,
  bs.assigned_reviewer_user_id, bs.assigned_at,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=bs.assigned_reviewer_user_id) AS reviewer_display_name
FROM document_board_states bs
WHERE bs.document_id = ANY($1)`, boardIDs, organization)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var docID, title, draftVer, state, edVer string
		var widthPx, heightPx int
		var updatedAt time.Time
		var updatedBy, assignedID, assignedName *string
		var assignedAt *time.Time
		var hasUnapproved bool
		var curVer, revVer, appVer *int
		if err = rows.Scan(&docID, &title, &draftVer, &widthPx, &heightPx, &updatedAt, &updatedBy,
			&hasUnapproved, &curVer, &state, &revVer, &appVer, &edVer,
			&assignedID, &assignedAt, &assignedName); err != nil {
			return nil, err
		}
		var assignedNamePtr *string
		if assignedID != nil {
			if assignedName != nil {
				v := *assignedName
				assignedNamePtr = &v
			} else {
				fallback := "已移除成员"
				assignedNamePtr = &fallback
			}
		}
		assignedAtNull := nullable.NewNullNullable[time.Time]()
		if assignedAt != nil {
			assignedAtNull = nullable.NewNullableWithValue(assignedAt.UTC())
		}
		out[docID] = &coreapi.DocumentBoardSummary{
			Title:                       title,
			DraftVersion:                draftVer,
			DraftWidthPx:                widthPx,
			DraftHeightPx:               heightPx,
			DraftUpdatedAt:              updatedAt.UTC(),
			DraftUpdatedByUserId:        nullableCoreID(updatedBy),
			HasUnapprovedChanges:        hasUnapproved,
			CurrentVersion:              nullableRev(curVer),
			EditorialState:              coreapi.EditorialState(state),
			ReviewVersion:               nullableRev(revVer),
			ApprovedVersion:             nullableRev(appVer),
			EditorialVersion:            edVer,
			AssignedReviewerUserId:      nullableCoreID(assignedID),
			AssignedReviewerDisplayName: nullableStrPtr(assignedNamePtr),
			AssignedAt:                  assignedAtNull,
		}
	}
	return out, rows.Err()
}

func (s *projectSession) loadBoardSummariesTx(boardIDs []string, organization string) (map[string]*coreapi.DocumentBoardSummary, error) {
	return loadBoardSummariesQueryTx(s.ctx, s.tx, boardIDs, organization)
}

func (s *projectSession) loadBoardDraftRow(docID string, write bool) (boardDraftRow, *projectResponse, error) {
	var row boardDraftRow
	lock := ""
	if write {
		lock = " FOR UPDATE OF bs"
	}
	err := s.tx.QueryRow(s.ctx, `SELECT bs.document_id, bs.project_id, d.space_id, bs.title, d.description, d.slug,
  bs.draft_version, bs.draft_schema_object_key, bs.draft_schema_sha256, bs.draft_schema_byte_size,
  bs.draft_svg_object_key, bs.draft_svg_sha256, bs.draft_svg_byte_size,
  bs.draft_width_px, bs.draft_height_px, bs.draft_extracted_text,
  bs.draft_updated_by_user_id, bs.draft_updated_at, bs.has_unapproved_changes,
  bs.current_version, bs.editorial_state::text, bs.review_version, bs.approved_version,
  bs.editorial_version, bs.assigned_reviewer_user_id, bs.assigned_at
FROM document_board_states bs
JOIN documents d ON d.id=bs.document_id
WHERE bs.document_id=$1 AND d.deleted_at IS NULL`+lock, docID).
		Scan(&row.documentID, &row.projectID, &row.spaceID, &row.title, &row.description, &row.slug,
			&row.draftVersion, &row.draftSchemaKey, &row.draftSchemaSha256, &row.draftSchemaByteSize,
			&row.draftSvgKey, &row.draftSvgSha256, &row.draftSvgByteSize,
			&row.draftWidthPx, &row.draftHeightPx, &row.draftExtractedText,
			&row.draftUpdatedByUserID, &row.draftUpdatedAt, &row.hasUnapprovedChanges,
			&row.currentVersion, &row.editorialState, &row.reviewVersion, &row.approvedVersion,
			&row.editorialVersion, &row.assignedReviewerID, &row.assignedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, nil, err
	}
	return row, nil, nil
}

func parseBoardContentPayload(body map[string]json.RawMessage, allowDefault bool) (schemaBytes []byte, schemaSha string, svgBytes []byte, svgSha string, widthPx int, heightPx int, extractedText string, hasContent bool, reject *projectResponse) {
	rawSchema, hasSchema := body["schemaJson"]
	rawSvg, hasSvg := body["svgContent"]
	rawWidth, hasWidth := body["widthPx"]
	rawHeight, hasHeight := body["heightPx"]

	if !hasSchema && !hasSvg && !hasWidth && !hasHeight {
		if !allowDefault {
			return nil, "", nil, "", 0, 0, "", false, nil
		}
		schemaBytes = []byte(defaultBoardSchema)
		svgBytes = []byte(defaultBoardSvg)
		schemaObj, r := validateDrawingSchema(defaultBoardSchema)
		if r != nil {
			return nil, "", nil, "", 0, 0, "", false, r
		}
		extractedText = extractDrawingText(schemaObj)
		return schemaBytes, sha256HexBytes(schemaBytes), svgBytes, sha256HexBytes(svgBytes), defaultBoardWidthPx, defaultBoardHeightPx, extractedText, true, nil
	}

	if !hasSchema || !hasSvg {
		if hasSchema {
			return nil, "", nil, "", 0, 0, "", false, invalid("/svgContent")
		}
		return nil, "", nil, "", 0, 0, "", false, invalid("/schemaJson")
	}

	var schemaJSON string
	if string(rawSchema) == "null" || json.Unmarshal(rawSchema, &schemaJSON) != nil || len(schemaJSON) == 0 {
		return nil, "", nil, "", 0, 0, "", false, invalid("/schemaJson")
	}
	if len(schemaJSON) > maxDrawingSchemaBytes {
		return nil, "", nil, "", 0, 0, "", false, drawingPayloadTooLargeProblem("schema_json", maxDrawingSchemaBytes)
	}
	schemaObj, r := validateDrawingSchema(schemaJSON)
	if r != nil {
		return nil, "", nil, "", 0, 0, "", false, r
	}
	schemaBytes = []byte(schemaJSON)
	schemaSha = sha256HexBytes(schemaBytes)
	extractedText = extractDrawingText(schemaObj)

	var svgContent string
	if string(rawSvg) == "null" || json.Unmarshal(rawSvg, &svgContent) != nil || len(svgContent) == 0 {
		return nil, "", nil, "", 0, 0, "", false, invalid("/svgContent")
	}
	if len(svgContent) > maxDrawingSvgBytes {
		return nil, "", nil, "", 0, 0, "", false, drawingPayloadTooLargeProblem("svg_content", maxDrawingSvgBytes)
	}
	svgBytes = []byte(svgContent)
	if r := validateDrawingSVG(svgBytes); r != nil {
		return nil, "", nil, "", 0, 0, "", false, r
	}
	svgSha = sha256HexBytes(svgBytes)

	widthPx = defaultBoardWidthPx
	if hasWidth {
		var ok bool
		widthPx, ok = parseStrictJSONInt(rawWidth, 1, maxDrawingDimensionPx)
		if !ok {
			return nil, "", nil, "", 0, 0, "", false, invalid("/widthPx")
		}
	}
	heightPx = defaultBoardHeightPx
	if hasHeight {
		var ok bool
		heightPx, ok = parseStrictJSONInt(rawHeight, 1, maxDrawingDimensionPx)
		if !ok {
			return nil, "", nil, "", 0, 0, "", false, invalid("/heightPx")
		}
	}
	return schemaBytes, schemaSha, svgBytes, svgSha, widthPx, heightPx, extractedText, true, nil
}

func (s *projectSession) findBoardVersionIdempotencyReplay(projectID, operation, docID, idempotencyKey, fingerprint string) (*projectResponse, error) {
	var storedFingerprint string
	var storedBody []byte
	var storedETag string
	err := s.tx.QueryRow(s.ctx, `SELECT payload->>'requestFingerprint', payload->'responseBody', COALESCE(payload->>'responseETag','')
 FROM outbox_events
 WHERE project_id=$1
   AND event_type=$2
   AND aggregate_id=$3
   AND payload->>'actorId'=$4
   AND payload->>'operation'=$5
   AND payload->>'idempotencyKey'=$6
   AND occurred_at > clock_timestamp() - interval '24 hours'
 ORDER BY occurred_at DESC
 LIMIT 1`, projectID, boardVersionEventType, docID, s.principal, operation, idempotencyKey).
		Scan(&storedFingerprint, &storedBody, &storedETag)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if storedFingerprint != fingerprint {
		return problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	var item coreapi.BoardVersionItem
	if err = json.Unmarshal(storedBody, &item); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: item, etag: storedETag}, nil
}

func (s *projectSession) recordBoardVersionAuditEvent(projectID, docID, operation, idempotencyKey, fingerprint, etag string, item coreapi.BoardVersionItem) error {
	eventID := newEntityID("evt")
	payload, err := json.Marshal(map[string]any{
		"id":                 eventID,
		"eventType":          boardVersionEventType,
		"projectId":          projectID,
		"documentId":         docID,
		"version":            item.Version,
		"drawingId":          item.DrawingId,
		"drawingVersion":     item.DrawingVersion,
		"actorId":            s.principal,
		"operation":          operation,
		"idempotencyKey":     idempotencyKey,
		"requestFingerprint": fingerprint,
		"responseETag":       etag,
		"responseBody":       item,
	})
	if err != nil {
		return err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at, processed_at)
 VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
		eventID, projectID, boardVersionEventType, docID, string(payload), item.CreatedAt)
	return err
}

func (s *projectSession) createSpaceBoard(spaceID string) (*projectResponse, error) {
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
	body := s.wire.body
	allowed := map[string]bool{
		"title": true, "description": true, "parentNodeId": true,
		"position": true, "slug": true,
		"schemaJson": true, "svgContent": true, "widthPx": true, "heightPx": true,
	}
	for k := range body {
		if !allowed[k] {
			return invalid("/" + k), nil
		}
	}
	var title string
	if rawTitle, ok := body["title"]; !ok || string(rawTitle) == "null" || json.Unmarshal(rawTitle, &title) != nil {
		return invalid("/title"), nil
	}
	title = strings.TrimSpace(title)
	if utf8.RuneCountInString(title) < 1 || utf8.RuneCountInString(title) > maxDrawingTitleRunes || strings.ContainsRune(title, 0) {
		return invalid("/title"), nil
	}
	description := ""
	if rawDesc, ok := body["description"]; ok {
		if string(rawDesc) == "null" || json.Unmarshal(rawDesc, &description) != nil || utf8.RuneCountInString(description) > maxFileDescription || strings.ContainsRune(description, 0) {
			return invalid("/description"), nil
		}
		description = strings.TrimSpace(description)
	}
	var parentID *string
	if rawParent, ok := body["parentNodeId"]; ok {
		parentID, reject = parseOptionalParentNodeID(rawParent)
		if reject != nil {
			return reject, nil
		}
	}
	var explicitPos *int
	if rawPos, ok := body["position"]; ok {
		pos, posReject := parseSpacePosition(rawPos)
		if posReject != nil {
			return posReject, nil
		}
		explicitPos = &pos
	}
	var explicitSlug *string
	if _, ok := body["slug"]; ok {
		parsedSlug, slugReject := requestedContentSlug(body)
		if slugReject != nil {
			return slugReject, nil
		}
		explicitSlug = parsedSlug
	}
	schemaBytes, schemaSha, svgBytes, svgSha, widthPx, heightPx, extractedText, _, reject := parseBoardContentPayload(body, true)
	if reject != nil {
		return reject, nil
	}

	fingerprint := canonicalFingerprint(body)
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
	docID := s.plannedID("board_doc", "bd")
	relSchema, relSvg := boardDraftObjectKeys(project, docID, schemaSha, svgSha)
	schemaKey := s.storage.Key(relSchema)
	svgKey := s.storage.Key(relSvg)
	if reject, err = s.storeDrawingArtifact(schemaKey, schemaBytes, "application/json"); reject != nil || err != nil {
		return reject, err
	}
	if reject, err = s.storeDrawingArtifact(svgKey, svgBytes, "image/svg+xml"); reject != nil || err != nil {
		return reject, err
	}
	// Validation pass stops before mutating metadata; authoritative pass continues.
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
 VALUES($1,$2,$3,NULL,$4,$5,'board',$6)`, docID, project, spaceID, version, slug, description); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_states(
  document_id, project_id, title, draft_version,
  draft_schema_object_key, draft_schema_sha256, draft_schema_byte_size,
  draft_svg_object_key, draft_svg_sha256, draft_svg_byte_size,
  draft_width_px, draft_height_px, draft_extracted_text,
  draft_updated_by_user_id, has_unapproved_changes, editorial_state
) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true,'draft')`,
		docID, project, title, randomSecretToken(),
		schemaKey, schemaSha, len(schemaBytes),
		svgKey, svgSha, len(svgBytes),
		widthPx, heightPx, extractedText, s.principal); err != nil {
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

func (s *projectSession) getBoardDraft(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" || !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	row, reject, err := s.loadBoardDraftRow(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	etag := boardDraftETag(row)
	if s.notModified(etag) {
		return notModifiedResponse(etag, ""), nil
	}
	spaceArchived := docRow.projectArchived || docRow.spaceArchived
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		schemaBytes, err := storage.Get(ctx, row.draftSchemaKey)
		if err != nil {
			slog.Default().Warn("board draft schema read failed", "documentId", docID, "error", err.Error())
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		if int64(len(schemaBytes)) != row.draftSchemaByteSize || sha256HexBytes(schemaBytes) != row.draftSchemaSha256 {
			return nil, fmt.Errorf("board %s draft schema bytes differ from committed metadata", docID)
		}
		return &projectResponse{
			status: http.StatusOK,
			etag:   etag,
			body:   boardDraftDetailOf(row, string(schemaBytes), spaceArchived),
		}, nil
	})
}

func (s *projectSession) getBoardDraftSvg(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" || !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	row, reject, err := s.loadBoardDraftRow(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	etag := objectETag(row.draftSvgSha256)
	if s.notModified(etag) {
		return notModifiedResponse(etag, ""), nil
	}
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		svgBytes, err := storage.Get(ctx, row.draftSvgKey)
		if err != nil {
			slog.Default().Warn("board draft svg read failed", "documentId", docID, "error", err.Error())
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		if int64(len(svgBytes)) != row.draftSvgByteSize || sha256HexBytes(svgBytes) != row.draftSvgSha256 {
			return nil, fmt.Errorf("board %s draft svg bytes differ from committed metadata", docID)
		}
		return &projectResponse{
			status:      http.StatusOK,
			etag:        etag,
			raw:         svgBytes,
			contentType: "image/svg+xml",
			headers:     boardSvgSecurityHeaders(etag, "", false),
		}, nil
	})
}

func (s *projectSession) saveBoardDraft(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	row, reject, err := s.loadBoardDraftRow(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.projectArchived || docRow.spaceArchived || row.editorialState == "archived" {
		return problem("ARCHIVED"), nil
	}
	currentETag := boardDraftETag(row)
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	allowed := map[string]bool{
		"title": true, "description": true, "slug": true,
		"schemaJson": true, "svgContent": true, "widthPx": true, "heightPx": true,
	}
	for k := range body {
		if !allowed[k] {
			return invalid("/" + k), nil
		}
	}
	finalTitle := row.title
	if rawTitle, has := body["title"]; has {
		var t string
		if string(rawTitle) == "null" || json.Unmarshal(rawTitle, &t) != nil {
			return invalid("/title"), nil
		}
		t = strings.TrimSpace(t)
		if utf8.RuneCountInString(t) < 1 || utf8.RuneCountInString(t) > maxDrawingTitleRunes || strings.ContainsRune(t, 0) {
			return invalid("/title"), nil
		}
		finalTitle = t
	}
	finalDesc := row.description
	descChanged := false
	if rawDesc, has := body["description"]; has {
		var d string
		if string(rawDesc) == "null" || json.Unmarshal(rawDesc, &d) != nil || utf8.RuneCountInString(d) > maxFileDescription || strings.ContainsRune(d, 0) {
			return invalid("/description"), nil
		}
		d = strings.TrimSpace(d)
		finalDesc = d
		descChanged = d != row.description
	}
	finalSlug := row.slug
	slugChanged := false
	if _, has := body["slug"]; has {
		parsedSlug, slugReject := requestedContentSlug(body)
		if slugReject != nil {
			return slugReject, nil
		}
		finalSlug = parsedSlug
		slugChanged = stringOrEmpty(finalSlug) != stringOrEmpty(row.slug)
	}

	schemaBytes, schemaSha, svgBytes, svgSha, widthPx, heightPx, extractedText, hasContent, reject := parseBoardContentPayload(body, false)
	if reject != nil {
		return reject, nil
	}

	schemaKey := row.draftSchemaKey
	svgKey := row.draftSvgKey
	schemaSize := row.draftSchemaByteSize
	svgSize := row.draftSvgByteSize
	finalSchemaSha := row.draftSchemaSha256
	finalSvgSha := row.draftSvgSha256
	finalWidth := row.draftWidthPx
	finalHeight := row.draftHeightPx
	finalText := row.draftExtractedText
	hasUnapproved := row.hasUnapprovedChanges

	if hasContent {
		if s.storage == nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		relSchema, relSvg := boardDraftObjectKeys(row.projectID, docID, schemaSha, svgSha)
		schemaKey = s.storage.Key(relSchema)
		svgKey = s.storage.Key(relSvg)
		if reject, err = s.storeDrawingArtifact(schemaKey, schemaBytes, "application/json"); reject != nil || err != nil {
			return reject, err
		}
		if reject, err = s.storeDrawingArtifact(svgKey, svgBytes, "image/svg+xml"); reject != nil || err != nil {
			return reject, err
		}
		// Validation pass exits here before mutating metadata.
		if s.objects != nil && s.objects.uploaded == nil {
			return &projectResponse{status: http.StatusOK}, nil
		}
		schemaSize = int64(len(schemaBytes))
		svgSize = int64(len(svgBytes))
		finalSchemaSha = schemaSha
		finalSvgSha = svgSha
		finalWidth = widthPx
		finalHeight = heightPx
		finalText = extractedText

		if row.approvedVersion != nil {
			var appSchemaSha, appSvgSha string
			err = s.tx.QueryRow(s.ctx, `SELECT dr.schema_sha256, dr.svg_sha256
 FROM document_board_versions bv
 JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version
 WHERE bv.document_id=$1 AND bv.version=$2`, docID, *row.approvedVersion).Scan(&appSchemaSha, &appSvgSha)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return nil, err
			}
			hasUnapproved = err != nil || appSchemaSha != finalSchemaSha || appSvgSha != finalSvgSha
		} else {
			hasUnapproved = true
		}
	}

	if descChanged || slugChanged {
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET description=$2,slug=$3,metadata_version=$4 WHERE id=$1`,
			docID, finalDesc, finalSlug, randomSecretToken()); err != nil {
			return contentSlugWriteError(err)
		}
	} else {
		// Emit core.change.v1 via documents.z_core_change without mutating
		// documents.metadata_version so board optimistic ETags stay clean.
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, docID); err != nil {
			return nil, err
		}
	}

	newDraftVersion := randomSecretToken()
	var updatedAt time.Time
	// Strictly mutates only draft columns: never bumps current_version, never touches PNG,
	// never triggers review, and never alters approved_version.
	if err = s.tx.QueryRow(s.ctx, `UPDATE document_board_states
 SET title=$2,
     draft_version=$3,
     draft_schema_object_key=$4,
     draft_schema_sha256=$5,
     draft_schema_byte_size=$6,
     draft_svg_object_key=$7,
     draft_svg_sha256=$8,
     draft_svg_byte_size=$9,
     draft_width_px=$10,
     draft_height_px=$11,
     draft_extracted_text=$12,
     draft_updated_by_user_id=$13,
     has_unapproved_changes=$14
 WHERE document_id=$1
 RETURNING draft_updated_at`,
		docID, finalTitle, newDraftVersion,
		schemaKey, finalSchemaSha, schemaSize,
		svgKey, finalSvgSha, svgSize,
		finalWidth, finalHeight, finalText,
		s.principal, hasUnapproved).Scan(&updatedAt); err != nil {
		return nil, err
	}

	updatedRow := row
	updatedRow.title = finalTitle
	updatedRow.description = finalDesc
	updatedRow.slug = finalSlug
	updatedRow.draftVersion = newDraftVersion
	updatedRow.draftSchemaKey = schemaKey
	updatedRow.draftSchemaSha256 = finalSchemaSha
	updatedRow.draftSchemaByteSize = schemaSize
	updatedRow.draftSvgKey = svgKey
	updatedRow.draftSvgSha256 = finalSvgSha
	updatedRow.draftSvgByteSize = svgSize
	updatedRow.draftWidthPx = finalWidth
	updatedRow.draftHeightPx = finalHeight
	updatedRow.draftExtractedText = finalText
	updatedRow.draftUpdatedAt = updatedAt
	principal := s.principal
	updatedRow.draftUpdatedByUserID = &principal
	updatedRow.hasUnapprovedChanges = hasUnapproved
	etag := boardDraftETag(updatedRow)

	if hasContent {
		return &projectResponse{
			status: http.StatusOK,
			etag:   etag,
			body:   boardDraftDetailOf(updatedRow, string(schemaBytes), false),
		}, nil
	}
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		bytesOut, err := storage.Get(ctx, updatedRow.draftSchemaKey)
		if err != nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		return &projectResponse{
			status: http.StatusOK,
			etag:   etag,
			body:   boardDraftDetailOf(updatedRow, string(bytesOut), false),
		}, nil
	})
}

func (s *projectSession) listBoardVersions(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" || !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	var currentVer, approvedVer, reviewVer *int
	err = s.tx.QueryRow(s.ctx, `SELECT current_version, approved_version, review_version FROM document_board_states WHERE document_id=$1`, docID).
		Scan(&currentVer, &approvedVer, &reviewVer)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT bv.document_id, bv.version, bv.drawing_id, bv.drawing_version,
  d.title, dr.width_px, dr.height_px, dr.svg_sha256, (dr.png_object_key IS NOT NULL) AS has_png,
  bv.note, bv.restored_from_version, bv.created_by_user_id,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=bv.created_by_user_id) AS creator_name,
  bv.created_at
FROM document_board_versions bv
JOIN drawings d ON d.id=bv.drawing_id AND d.project_id=bv.project_id
JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version
WHERE bv.document_id=$1
ORDER BY bv.version DESC`, docID, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.BoardVersionItem{}
	for rows.Next() {
		var item coreapi.BoardVersionItem
		var restoredFrom *int
		var createdBy, creatorName *string
		var createdAt time.Time
		if err = rows.Scan(&item.DocumentId, &item.Version, &item.DrawingId, &item.DrawingVersion,
			&item.Title, &item.WidthPx, &item.HeightPx, &item.SvgSha256, &item.HasPng,
			&item.Note, &restoredFrom, &createdBy, &creatorName, &createdAt); err != nil {
			return nil, err
		}
		item.RestoredFromVersion = nullableRev(restoredFrom)
		item.CreatedByUserId = nullableCoreID(createdBy)
		if createdBy != nil {
			if creatorName != nil {
				item.CreatedByDisplayName = nullable.NewNullableWithValue(*creatorName)
			} else {
				item.CreatedByDisplayName = nullable.NewNullableWithValue("已移除成员")
			}
		} else {
			item.CreatedByDisplayName = nullable.NewNullNullable[string]()
		}
		item.CreatedAt = createdAt.UTC()
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.BoardVersionList{
			DocumentId:      docID,
			CurrentVersion:  nullableRev(currentVer),
			ApprovedVersion: nullableRev(approvedVer),
			ReviewVersion:   nullableRev(reviewVer),
			Items:           items,
		},
	}, nil
}

// prefetchBoardDraftForSnapshot reads the committed draft bytes strictly outside
// any database transaction when createBoardVersion omits inline schemaJson/svgContent.
func (a *API) prefetchBoardDraftForSnapshot(ctx context.Context, r *http.Request, docID string) (*boardSnapshotPrefetch, *projectResponse, error) {
	if a.db == nil {
		return nil, nil, ErrNotImplemented
	}
	tx, err := a.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return nil, nil, err
	}
	wire := &projectWire{request: r}
	s := &projectSession{ctx: ctx, tx: tx, wire: wire, api: a, storage: a.storage}
	auth, reject, err := a.httpKernel().authenticateTx(ctx, tx, r, httpAuthOptions{
		operation: opCreateBoardVersion, requireCSRF: true, setSessionConfig: true,
	})
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return nil, reject, err
	}
	s.auth, s.principal = auth, auth.UserID
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return nil, reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return nil, reject, err
	}
	if docRow.documentKind != "board" {
		_ = tx.Rollback(ctx)
		return nil, problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
		_ = tx.Rollback(ctx)
		return nil, problem("FORBIDDEN"), nil
	}
	row, reject, err := s.loadBoardDraftRow(docID, false)
	_ = tx.Rollback(ctx)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	if docRow.projectArchived || docRow.spaceArchived || row.editorialState == "archived" {
		return nil, problem("ARCHIVED"), nil
	}
	if a.storage == nil {
		return nil, problem("STORAGE_UNAVAILABLE"), nil
	}
	schemaBytes, err := a.storage.Get(ctx, row.draftSchemaKey)
	if err != nil {
		return nil, problem("STORAGE_UNAVAILABLE"), nil
	}
	svgBytes, err := a.storage.Get(ctx, row.draftSvgKey)
	if err != nil {
		return nil, problem("STORAGE_UNAVAILABLE"), nil
	}
	return &boardSnapshotPrefetch{
		schemaBytes: schemaBytes,
		svgBytes:    svgBytes,
		widthPx:     row.draftWidthPx,
		heightPx:    row.draftHeightPx,
		title:       row.title,
	}, nil, nil
}

func (s *projectSession) createBoardVersion(docID string, prefetch *boardSnapshotPrefetch) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	row, reject, err := s.loadBoardDraftRow(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.projectArchived || docRow.spaceArchived || row.editorialState == "archived" {
		return problem("ARCHIVED"), nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	body := s.wire.body
	allowed := map[string]bool{
		"note": true, "title": true, "schemaJson": true,
		"svgContent": true, "pngBase64": true, "widthPx": true, "heightPx": true,
	}
	for k := range body {
		if !allowed[k] {
			return invalid("/" + k), nil
		}
	}
	note := ""
	if rawNote, ok := body["note"]; ok {
		if string(rawNote) == "null" || json.Unmarshal(rawNote, &note) != nil || utf8.RuneCountInString(note) > maxBoardNoteRunes || strings.ContainsRune(note, 0) {
			return invalid("/note"), nil
		}
		note = strings.TrimSpace(note)
	}
	title := row.title
	if rawTitle, ok := body["title"]; ok {
		var t string
		if string(rawTitle) == "null" || json.Unmarshal(rawTitle, &t) != nil {
			return invalid("/title"), nil
		}
		t = strings.TrimSpace(t)
		if utf8.RuneCountInString(t) < 1 || utf8.RuneCountInString(t) > maxDrawingTitleRunes || strings.ContainsRune(t, 0) {
			return invalid("/title"), nil
		}
		title = t
	}

	fingerprint := canonicalFingerprint(body)
	if replay, err := s.findBoardVersionIdempotencyReplay(row.projectID, opCreateBoardVersion, docID, idempotency, fingerprint); replay != nil || err != nil {
		return replay, err
	}

	var in drawingUploadInput
	in.title = title
	_, hasInlineSchema := body["schemaJson"]
	_, hasInlineSvg := body["svgContent"]
	if hasInlineSchema || hasInlineSvg {
		schemaBytes, schemaSha, svgBytes, svgSha, w, h, extracted, _, r := parseBoardContentPayload(body, false)
		if r != nil {
			return r, nil
		}
		if len(schemaBytes) == 0 || len(svgBytes) == 0 {
			return invalid("/schemaJson"), nil
		}
		in.schemaBytes = schemaBytes
		in.schemaSha256 = schemaSha
		in.svgBytes = svgBytes
		in.svgSha256 = svgSha
		in.widthPx = w
		in.heightPx = h
		in.extractedText = extracted
	} else {
		if prefetch == nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		schemaObj, r := validateDrawingSchema(string(prefetch.schemaBytes))
		if r != nil {
			return r, nil
		}
		if r = validateDrawingSVG(prefetch.svgBytes); r != nil {
			return r, nil
		}
		in.schemaBytes = prefetch.schemaBytes
		in.schemaSha256 = sha256HexBytes(prefetch.schemaBytes)
		in.svgBytes = prefetch.svgBytes
		in.svgSha256 = sha256HexBytes(prefetch.svgBytes)
		in.widthPx = prefetch.widthPx
		in.heightPx = prefetch.heightPx
		in.extractedText = extractDrawingText(schemaObj)
	}

	if rawPng, ok := body["pngBase64"]; ok && string(rawPng) != "null" {
		var encoded string
		if json.Unmarshal(rawPng, &encoded) != nil || len(encoded) == 0 {
			return invalid("/pngBase64"), nil
		}
		decoded, decErr := base64.StdEncoding.Strict().DecodeString(encoded)
		if decErr != nil || len(decoded) == 0 {
			return invalid("/pngBase64"), nil
		}
		if len(decoded) > maxDrawingPngBytes {
			return drawingPayloadTooLargeProblem("png_base64", maxDrawingPngBytes), nil
		}
		if !bytes.HasPrefix(decoded, pngMagicHeader) {
			return invalid("/pngBase64"), nil
		}
		cfg, pngErr := png.DecodeConfig(bytes.NewReader(decoded))
		if pngErr != nil || cfg.Width < 1 || cfg.Height < 1 {
			return invalid("/pngBase64"), nil
		}
		in.hasPng = true
		in.pngBytes = decoded
		in.pngSha256 = sha256HexBytes(decoded)
	}

	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}

	// Reuse a single drawing_id per board document across snapshots when one already exists.
	var existingDrawingID *string
	err = s.tx.QueryRow(s.ctx, `SELECT drawing_id FROM document_board_versions WHERE document_id=$1 ORDER BY version DESC LIMIT 1`, docID).Scan(&existingDrawingID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	isNewDrawing := existingDrawingID == nil || *existingDrawingID == ""
	var drawingID string
	var drawingVersion int
	if isNewDrawing {
		drawingID = s.plannedID("board_drawing", "drw")
		drawingVersion = 1
	} else {
		drawingID = *existingDrawingID
		var curDrwVer int
		if err = s.tx.QueryRow(s.ctx, `SELECT current_version FROM drawings WHERE id=$1 AND project_id=$2 FOR UPDATE`, drawingID, row.projectID).Scan(&curDrwVer); err != nil {
			return nil, err
		}
		drawingVersion = curDrwVer + 1
	}

	schemaKey, svgKey, pngKey, reject, err := s.storeDrawingArtifacts(row.projectID, drawingID, drawingVersion, in)
	if reject != nil || err != nil {
		return reject, err
	}
	// If inline content was supplied, also store content-addressed draft keys if distinct.
	draftSchemaKey, draftSvgKey := row.draftSchemaKey, row.draftSvgKey
	if hasInlineSchema || hasInlineSvg {
		relS, relV := boardDraftObjectKeys(row.projectID, docID, in.schemaSha256, in.svgSha256)
		draftSchemaKey = s.storage.Key(relS)
		draftSvgKey = s.storage.Key(relV)
		if reject, err = s.storeDrawingArtifact(draftSchemaKey, in.schemaBytes, "application/json"); reject != nil || err != nil {
			return reject, err
		}
		if reject, err = s.storeDrawingArtifact(draftSvgKey, in.svgBytes, "image/svg+xml"); reject != nil || err != nil {
			return reject, err
		}
	}
	if s.objects != nil && s.objects.uploaded == nil {
		return &projectResponse{status: http.StatusCreated}, nil
	}

	if isNewDrawing {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
 VALUES($1,$2,$3,1,$4)`, drawingID, row.projectID, title, s.principal); err != nil {
			return nil, err
		}
	}
	var pngSha *string
	var pngSize *int
	if in.hasPng {
		pngSha = &in.pngSha256
		sz := len(in.pngBytes)
		pngSize = &sz
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO drawing_revisions(
 drawing_id, version, project_id,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 png_object_key, png_sha256, png_byte_size,
 width_px, height_px, extracted_text, created_by_user_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
		drawingID, drawingVersion, row.projectID,
		schemaKey, in.schemaSha256, len(in.schemaBytes),
		svgKey, in.svgSha256, len(in.svgBytes),
		pngKey, pngSha, pngSize,
		in.widthPx, in.heightPx, in.extractedText, s.principal); err != nil {
		return nil, err
	}
	if !isNewDrawing {
		if _, err = s.tx.Exec(s.ctx, `UPDATE drawings SET current_version=$2, title=$3, updated_at=clock_timestamp() WHERE id=$1`,
			drawingID, drawingVersion, title); err != nil {
			return nil, err
		}
	}

	nextBoardVersion := 1
	if row.currentVersion != nil {
		nextBoardVersion = *row.currentVersion + 1
	}
	var createdAt time.Time
	// Inserting into document_board_versions fires core_track_board_version_drawing_references,
	// protecting the drawing_revision from orphan cleanup.
	if err = s.tx.QueryRow(s.ctx, `INSERT INTO document_board_versions(
 document_id, version, project_id, drawing_id, drawing_version, note, restored_from_version, created_by_user_id)
 VALUES($1,$2,$3,$4,$5,$6,NULL,$7)
 RETURNING created_at`, docID, nextBoardVersion, row.projectID, drawingID, drawingVersion, note, s.principal).Scan(&createdAt); err != nil {
		return nil, err
	}

	if hasInlineSchema || hasInlineSvg {
		hasUnapproved := true
		if row.approvedVersion != nil {
			var appSchemaSha, appSvgSha string
			qErr := s.tx.QueryRow(s.ctx, `SELECT dr.schema_sha256, dr.svg_sha256
 FROM document_board_versions bv
 JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version
 WHERE bv.document_id=$1 AND bv.version=$2`, docID, *row.approvedVersion).Scan(&appSchemaSha, &appSvgSha)
			if qErr != nil && !errors.Is(qErr, pgx.ErrNoRows) {
				return nil, qErr
			}
			hasUnapproved = qErr != nil || appSchemaSha != in.schemaSha256 || appSvgSha != in.svgSha256
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET title=$2, current_version=$3, draft_version=$4,
     draft_schema_object_key=$5, draft_schema_sha256=$6, draft_schema_byte_size=$7,
     draft_svg_object_key=$8, draft_svg_sha256=$9, draft_svg_byte_size=$10,
     draft_width_px=$11, draft_height_px=$12, draft_extracted_text=$13,
     draft_updated_by_user_id=$14, has_unapproved_changes=$15
 WHERE document_id=$1`,
			docID, title, nextBoardVersion, randomSecretToken(),
			draftSchemaKey, in.schemaSha256, len(in.schemaBytes),
			draftSvgKey, in.svgSha256, len(in.svgBytes),
			in.widthPx, in.heightPx, in.extractedText, s.principal, hasUnapproved); err != nil {
			return nil, err
		}
	} else {
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states SET title=$2, current_version=$3 WHERE document_id=$1`,
			docID, title, nextBoardVersion); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, docID); err != nil {
		return nil, err
	}

	var creatorName *string
	_ = s.tx.QueryRow(s.ctx, `SELECT NULLIF(btrim(u.display_name),'')
 FROM organization_memberships om JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND om.user_id=$2`, scope.Project.OrganizationId, s.principal).Scan(&creatorName)

	item := coreapi.BoardVersionItem{
		DocumentId:           docID,
		Version:              nextBoardVersion,
		DrawingId:            drawingID,
		DrawingVersion:       drawingVersion,
		Title:                title,
		WidthPx:              in.widthPx,
		HeightPx:             in.heightPx,
		SvgSha256:            in.svgSha256,
		HasPng:               in.hasPng,
		Note:                 note,
		RestoredFromVersion:  nullable.NewNullNullable[coreapi.NullableRevisionNumber](),
		CreatedByUserId:      nullable.NewNullableWithValue(coreapi.NullableId(s.principal)),
		CreatedByDisplayName: nullableStrPtr(creatorName),
		CreatedAt:            createdAt.UTC(),
	}
	etag := objectETag(in.svgSha256)
	if err = s.recordBoardVersionAuditEvent(row.projectID, docID, opCreateBoardVersion, idempotency, fingerprint, etag, item); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: item, etag: etag}, nil
}

func (s *projectSession) restoreBoardVersion(docID string, targetVersion int) (*projectResponse, error) {
	if targetVersion < 1 {
		return invalid("/version"), nil
	}
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	row, reject, err := s.loadBoardDraftRow(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.projectArchived || docRow.spaceArchived || row.editorialState == "archived" {
		return problem("ARCHIVED"), nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	body := s.wire.body
	for k := range body {
		if k != "note" {
			return invalid("/" + k), nil
		}
	}
	note := ""
	if rawNote, ok := body["note"]; ok {
		if string(rawNote) == "null" || json.Unmarshal(rawNote, &note) != nil || utf8.RuneCountInString(note) > maxBoardNoteRunes || strings.ContainsRune(note, 0) {
			return invalid("/note"), nil
		}
		note = strings.TrimSpace(note)
	}
	fpRaw, _ := json.Marshal(map[string]any{"version": targetVersion, "note": note})
	fingerprint := digest(string(fpRaw))
	if replay, err := s.findBoardVersionIdempotencyReplay(row.projectID, opRestoreBoardVersion, docID, idempotency, fingerprint); replay != nil || err != nil {
		return replay, err
	}

	var drawingID, drwTitle, schemaKey, schemaSha, svgKey, svgSha, extractedText string
	var drawingVersion, widthPx, heightPx int
	var schemaSize, svgSize int64
	var pngKey *string
	err = s.tx.QueryRow(s.ctx, `SELECT bv.drawing_id, bv.drawing_version, d.title,
  dr.schema_object_key, dr.schema_sha256, dr.schema_byte_size,
  dr.svg_object_key, dr.svg_sha256, dr.svg_byte_size,
  dr.png_object_key, dr.width_px, dr.height_px, dr.extracted_text
FROM document_board_versions bv
JOIN drawings d ON d.id=bv.drawing_id AND d.project_id=bv.project_id
JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version
WHERE bv.document_id=$1 AND bv.version=$2`, docID, targetVersion).
		Scan(&drawingID, &drawingVersion, &drwTitle,
			&schemaKey, &schemaSha, &schemaSize,
			&svgKey, &svgSha, &svgSize,
			&pngKey, &widthPx, &heightPx, &extractedText)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}

	nextBoardVersion := 1
	if row.currentVersion != nil {
		nextBoardVersion = *row.currentVersion + 1
	}
	if note == "" {
		note = fmt.Sprintf("恢复自 v%d", targetVersion)
	}
	var createdAt time.Time
	if err = s.tx.QueryRow(s.ctx, `INSERT INTO document_board_versions(
 document_id, version, project_id, drawing_id, drawing_version, note, restored_from_version, created_by_user_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)
 RETURNING created_at`,
		docID, nextBoardVersion, row.projectID, drawingID, drawingVersion, note, targetVersion, s.principal).Scan(&createdAt); err != nil {
		return nil, err
	}

	hasUnapproved := true
	if row.approvedVersion != nil {
		var appSchemaSha, appSvgSha string
		qErr := s.tx.QueryRow(s.ctx, `SELECT dr.schema_sha256, dr.svg_sha256
 FROM document_board_versions bv
 JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version
 WHERE bv.document_id=$1 AND bv.version=$2`, docID, *row.approvedVersion).Scan(&appSchemaSha, &appSvgSha)
		if qErr == nil {
			hasUnapproved = appSchemaSha != schemaSha || appSvgSha != svgSha
		}
	}

	// Point mutable draft pointers directly to the immutable drawing revision objects
	// (protected by drawing_revisions and document_board_versions references).
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET current_version=$2,
     draft_version=$3,
     draft_schema_object_key=$4,
     draft_schema_sha256=$5,
     draft_schema_byte_size=$6,
     draft_svg_object_key=$7,
     draft_svg_sha256=$8,
     draft_svg_byte_size=$9,
     draft_width_px=$10,
     draft_height_px=$11,
     draft_extracted_text=$12,
     draft_updated_by_user_id=$13,
     has_unapproved_changes=$14
 WHERE document_id=$1`,
		docID, nextBoardVersion, randomSecretToken(),
		schemaKey, schemaSha, schemaSize,
		svgKey, svgSha, svgSize,
		widthPx, heightPx, extractedText,
		s.principal, hasUnapproved); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, docID); err != nil {
		return nil, err
	}

	var creatorName *string
	_ = s.tx.QueryRow(s.ctx, `SELECT NULLIF(btrim(u.display_name),'')
 FROM organization_memberships om JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND om.user_id=$2`, scope.Project.OrganizationId, s.principal).Scan(&creatorName)

	item := coreapi.BoardVersionItem{
		DocumentId:           docID,
		Version:              nextBoardVersion,
		DrawingId:            drawingID,
		DrawingVersion:       drawingVersion,
		Title:                drwTitle,
		WidthPx:              widthPx,
		HeightPx:             heightPx,
		SvgSha256:            svgSha,
		HasPng:               pngKey != nil,
		Note:                 note,
		RestoredFromVersion:  nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(targetVersion)),
		CreatedByUserId:      nullable.NewNullableWithValue(coreapi.NullableId(s.principal)),
		CreatedByDisplayName: nullableStrPtr(creatorName),
		CreatedAt:            createdAt.UTC(),
	}
	etag := objectETag(svgSha)
	if err = s.recordBoardVersionAuditEvent(row.projectID, docID, opRestoreBoardVersion, idempotency, fingerprint, etag, item); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: item, etag: etag}, nil
}

func (s *projectSession) getBoardVersionContent(docID string, version int, q url.Values) (*projectResponse, error) {
	if version < 1 {
		return invalid("/version"), nil
	}
	format := "svg"
	if q.Has("format") {
		format = q.Get("format")
		if format != "svg" && format != "png" {
			return invalid("/format"), nil
		}
	}
	download := false
	if q.Has("download") {
		switch q.Get("download") {
		case "true", "1":
			download = true
		case "false", "0":
			download = false
		default:
			return invalid("/download"), nil
		}
	}
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" || !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	var title, svgKey, svgSha string
	var svgSize int64
	var pngKey, pngSha *string
	var pngSize *int64
	err = s.tx.QueryRow(s.ctx, `SELECT bs.title, dr.svg_object_key, dr.svg_sha256, dr.svg_byte_size,
  dr.png_object_key, dr.png_sha256, dr.png_byte_size
FROM document_board_versions bv
JOIN document_board_states bs ON bs.document_id=bv.document_id
JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version
WHERE bv.document_id=$1 AND bv.version=$2`, docID, version).
		Scan(&title, &svgKey, &svgSha, &svgSize, &pngKey, &pngSha, &pngSize)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	objKey, objSha, objSize, contentType, ext := svgKey, svgSha, svgSize, "image/svg+xml", ".svg"
	if format == "png" {
		if pngKey == nil || pngSha == nil || pngSize == nil {
			return problem("NOT_FOUND"), nil
		}
		objKey, objSha, objSize, contentType, ext = *pngKey, *pngSha, *pngSize, "image/png", ".png"
	}
	etag := objectETag(objSha)
	if s.notModified(etag) {
		return notModifiedResponse(etag, ""), nil
	}
	safeBase := strings.TrimSpace(title)
	if safeBase == "" {
		safeBase = docID
	}
	filename := fmt.Sprintf("%s-v%d%s", safeBase, version, ext)
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		data, err := storage.Get(ctx, objKey)
		if err != nil {
			slog.Default().Warn("board version object read failed", "documentId", docID, "version", version, "format", format, "error", err.Error())
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		if int64(len(data)) != objSize || sha256HexBytes(data) != objSha {
			return nil, fmt.Errorf("board %s version %d %s bytes differ from committed metadata", docID, version, format)
		}
		return &projectResponse{
			status:      http.StatusOK,
			etag:        etag,
			raw:         data,
			contentType: contentType,
			headers:     boardSvgSecurityHeaders(etag, filename, download),
		}, nil
	})
}

func (s *projectSession) loadBoardEditorialDetailTx(docID, organization string) (coreapi.BoardEditorialDetail, string, error) {
	var state, edVer string
	var curVer, revVer, appVer *int
	var assignedID, assignedName *string
	var assignedAt *time.Time
	var hasUnapproved bool
	err := s.tx.QueryRow(s.ctx, `SELECT bs.editorial_state::text, bs.editorial_version,
  bs.current_version, bs.review_version, bs.approved_version,
  bs.assigned_reviewer_user_id, bs.assigned_at, bs.has_unapproved_changes,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=bs.assigned_reviewer_user_id) AS reviewer_display_name
FROM document_board_states bs
WHERE bs.document_id=$1`, docID, organization).
		Scan(&state, &edVer, &curVer, &revVer, &appVer, &assignedID, &assignedAt, &hasUnapproved, &assignedName)
	if err != nil {
		return coreapi.BoardEditorialDetail{}, "", err
	}
	drows, err := s.tx.Query(s.ctx, `SELECT d.id, d.sequence_no, d.action, d.version,
  d.actor_id,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=d.actor_id) AS actor_name,
  d.reviewer_user_id,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=d.reviewer_user_id) AS reviewer_name,
  d.reason, d.created_at
FROM document_board_editorial_decisions d
WHERE d.document_id=$1
ORDER BY d.sequence_no ASC`, docID, organization)
	if err != nil {
		return coreapi.BoardEditorialDetail{}, "", err
	}
	defer drows.Close()
	decisions := []coreapi.BoardEditorialDecisionItem{}
	for drows.Next() {
		var item coreapi.BoardEditorialDecisionItem
		var action string
		var ver *int
		var reviewerID *string
		var createdAt time.Time
		var actorName, reviewerName, reason *string
		if err = drows.Scan(&item.Id, &item.SequenceNo, &action, &ver,
			&item.ActorId, &actorName,
			&reviewerID, &reviewerName,
			&reason, &createdAt); err != nil {
			return coreapi.BoardEditorialDetail{}, "", err
		}
		item.Action = coreapi.BoardEditorialDecisionItemAction(action)
		item.Version = nullableRev(ver)
		item.ActorDisplayName = nullableStrPtr(actorName)
		item.ReviewerUserId = nullableCoreID(reviewerID)
		item.ReviewerDisplayName = nullableStrPtr(reviewerName)
		item.Reason = nullableStrPtr(reason)
		item.CreatedAt = createdAt.UTC()
		decisions = append(decisions, item)
	}
	if err = drows.Err(); err != nil {
		return coreapi.BoardEditorialDetail{}, "", err
	}
	var assignedNamePtr *string
	if assignedID != nil {
		if assignedName != nil {
			v := *assignedName
			assignedNamePtr = &v
		} else {
			v := "已移除成员"
			assignedNamePtr = &v
		}
	}
	assignedAtNull := nullable.NewNullNullable[time.Time]()
	if assignedAt != nil {
		assignedAtNull = nullable.NewNullableWithValue(assignedAt.UTC())
	}
	detail := coreapi.BoardEditorialDetail{
		DocumentId:                  docID,
		EditorialState:              coreapi.EditorialState(state),
		EditorialVersion:            edVer,
		CurrentVersion:              nullableRev(curVer),
		ReviewVersion:               nullableRev(revVer),
		ApprovedVersion:             nullableRev(appVer),
		AssignedReviewerUserId:      nullableCoreID(assignedID),
		AssignedReviewerDisplayName: nullableStrPtr(assignedNamePtr),
		AssignedAt:                  assignedAtNull,
		HasUnapprovedChanges:        hasUnapproved,
		Decisions:                   decisions,
	}
	etag := boardEditorialETag(docID, edVer, state, curVer, revVer, appVer, assignedID, len(decisions))
	return detail, etag, nil
}

func (s *projectSession) getBoardEditorial(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" || !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	detail, etag, err := s.loadBoardEditorialDetailTx(docID, scope.Project.OrganizationId)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if s.notModified(etag) {
		return notModifiedResponse(etag, ""), nil
	}
	return &projectResponse{status: http.StatusOK, body: detail, etag: etag}, nil
}

func (s *projectSession) actOnBoardEditorial(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.documentKind != "board" {
		return problem("NOT_FOUND"), nil
	}
	row, reject, err := s.loadBoardDraftRow(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if docRow.projectArchived || docRow.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	var decisionCount int
	if err = s.tx.QueryRow(s.ctx, `SELECT count(*)::int FROM document_board_editorial_decisions WHERE document_id=$1`, docID).Scan(&decisionCount); err != nil {
		return nil, err
	}
	currentETag := boardEditorialETag(docID, row.editorialVersion, row.editorialState, row.currentVersion, row.reviewVersion, row.approvedVersion, row.assignedReviewerID, decisionCount)
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	for k := range body {
		if k != "action" && k != "version" && k != "reviewerUserId" && k != "reason" {
			return invalid("/" + k), nil
		}
	}
	var action string
	if rawAction, ok := body["action"]; !ok || string(rawAction) == "null" || json.Unmarshal(rawAction, &action) != nil {
		return invalid("/action"), nil
	}
	var reqVersion *int
	if rawVer, ok := body["version"]; ok && string(rawVer) != "null" {
		v, okInt := parseStrictJSONInt(rawVer, 1, 9007199254740991)
		if !okInt {
			return invalid("/version"), nil
		}
		reqVersion = &v
	}
	var reqReviewer *string
	hasReviewer := false
	if rawRev, ok := body["reviewerUserId"]; ok {
		hasReviewer = true
		if string(rawRev) != "null" {
			var uid string
			if json.Unmarshal(rawRev, &uid) != nil || !idPattern.MatchString(uid) {
				return invalid("/reviewerUserId"), nil
			}
			reqReviewer = &uid
		}
	}
	var reqReason *string
	if rawReason, ok := body["reason"]; ok && string(rawReason) != "null" {
		var r string
		if json.Unmarshal(rawReason, &r) != nil || utf8.RuneCountInString(r) > maxBoardReasonRunes || strings.ContainsRune(r, 0) {
			return invalid("/reason"), nil
		}
		r = strings.TrimSpace(r)
		if r == "" {
			return invalid("/reason"), nil
		}
		reqReason = &r
	}

	roleActions := actionsFor(docRow.role())
	nextSeq := decisionCount + 1

	switch action {
	case "submit":
		if !slices.Contains(roleActions, coreapi.PermissionAction("submit_review")) {
			return problem("FORBIDDEN"), nil
		}
		if row.editorialState == "archived" {
			return problem("ARCHIVED"), nil
		}
		if row.editorialState != "draft" && row.editorialState != "approved" {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		targetVer := row.currentVersion
		if reqVersion != nil {
			targetVer = reqVersion
		}
		if targetVer == nil {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		var exists bool
		if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM document_board_versions WHERE document_id=$1 AND version=$2)`, docID, *targetVer).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return problem("NOT_FOUND"), nil
		}
		if reqReviewer != nil {
			eligible, eligErr := s.reviewerEligibleForDocument(docRow, *reqReviewer)
			if eligErr != nil {
				return nil, eligErr
			}
			if !eligible {
				return invalid("/reviewerUserId"), nil
			}
		}
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','editorial-action',true)`); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_editorial_decisions(id, document_id, sequence_no, action, version, actor_id, reviewer_user_id, reason)
 VALUES($1,$2,$3,'submit',$4,$5,$6,NULL)`,
			newEntityID("bed"), docID, nextSeq, *targetVer, s.principal, reqReviewer); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET editorial_state='in_review', review_version=$2,
     assigned_reviewer_user_id=$3,
     assigned_at=CASE WHEN $3::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1`, docID, *targetVer, reqReviewer); err != nil {
			return nil, err
		}
	case "assign_reviewer":
		if !slices.Contains(roleActions, coreapi.PermissionAction("submit_review")) {
			return problem("FORBIDDEN"), nil
		}
		if row.editorialState == "archived" {
			return problem("ARCHIVED"), nil
		}
		if row.editorialState != "in_review" || row.reviewVersion == nil {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		if !hasReviewer {
			return invalid("/reviewerUserId"), nil
		}
		if reqReviewer != nil {
			eligible, eligErr := s.reviewerEligibleForDocument(docRow, *reqReviewer)
			if eligErr != nil {
				return nil, eligErr
			}
			if !eligible {
				return invalid("/reviewerUserId"), nil
			}
		}
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','document-assign-reviewer',true)`); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_editorial_decisions(id, document_id, sequence_no, action, version, actor_id, reviewer_user_id, reason)
 VALUES($1,$2,$3,'assign_reviewer',$4,$5,$6,NULL)`,
			newEntityID("bed"), docID, nextSeq, *row.reviewVersion, s.principal, reqReviewer); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET assigned_reviewer_user_id=$2,
     assigned_at=CASE WHEN $2::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1`, docID, reqReviewer); err != nil {
			return nil, err
		}
	case "approve":
		if !slices.Contains(roleActions, coreapi.PermissionAction("approve")) {
			return problem("FORBIDDEN"), nil
		}
		if row.editorialState == "archived" {
			return problem("ARCHIVED"), nil
		}
		if row.editorialState != "in_review" || row.reviewVersion == nil {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		if reqVersion != nil && *reqVersion != *row.reviewVersion {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		approvedVer := *row.reviewVersion
		var appSchemaSha, appSvgSha string
		if err = s.tx.QueryRow(s.ctx, `SELECT dr.schema_sha256, dr.svg_sha256
 FROM document_board_versions bv
 JOIN drawing_revisions dr ON dr.drawing_id=bv.drawing_id AND dr.version=bv.drawing_version
 WHERE bv.document_id=$1 AND bv.version=$2`, docID, approvedVer).Scan(&appSchemaSha, &appSvgSha); err != nil {
			return nil, err
		}
		hasUnapproved := appSchemaSha != row.draftSchemaSha256 || appSvgSha != row.draftSvgSha256
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','editorial-action',true)`); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_editorial_decisions(id, document_id, sequence_no, action, version, actor_id, reviewer_user_id, reason)
 VALUES($1,$2,$3,'approve',$4,$5,NULL,NULL)`,
			newEntityID("bed"), docID, nextSeq, approvedVer, s.principal); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET editorial_state='approved', approved_version=$2, review_version=NULL,
     assigned_reviewer_user_id=NULL, has_unapproved_changes=$3
 WHERE document_id=$1`, docID, approvedVer, hasUnapproved); err != nil {
			return nil, err
		}
	case "return":
		if !slices.Contains(roleActions, coreapi.PermissionAction("approve")) {
			return problem("FORBIDDEN"), nil
		}
		if row.editorialState == "archived" {
			return problem("ARCHIVED"), nil
		}
		if row.editorialState != "in_review" || row.reviewVersion == nil {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		if reqVersion != nil && *reqVersion != *row.reviewVersion {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		if reqReason == nil {
			return invalid("/reason"), nil
		}
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','editorial-action',true)`); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_editorial_decisions(id, document_id, sequence_no, action, version, actor_id, reviewer_user_id, reason)
 VALUES($1,$2,$3,'return',$4,$5,NULL,$6)`,
			newEntityID("bed"), docID, nextSeq, *row.reviewVersion, s.principal, *reqReason); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET editorial_state='draft', review_version=NULL, assigned_reviewer_user_id=NULL
 WHERE document_id=$1`, docID); err != nil {
			return nil, err
		}
	case "archive":
		if !slices.Contains(roleActions, coreapi.PermissionAction("approve")) {
			return problem("FORBIDDEN"), nil
		}
		if row.editorialState == "archived" {
			return problem("ARCHIVED"), nil
		}
		if reqVersion != nil {
			return invalid("/version"), nil
		}
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','editorial-action',true)`); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_editorial_decisions(id, document_id, sequence_no, action, version, actor_id, reviewer_user_id, reason)
 VALUES($1,$2,$3,'archive',NULL,$4,NULL,NULL)`,
			newEntityID("bed"), docID, nextSeq, s.principal); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET editorial_state='archived', review_version=NULL, assigned_reviewer_user_id=NULL
 WHERE document_id=$1`, docID); err != nil {
			return nil, err
		}
	default:
		return invalid("/action"), nil
	}
	// Preserve the editorial operation context set above and emit a document
	// change event for admin search without disturbing metadata_version.
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, docID); err != nil {
		return nil, err
	}

	detail, etag, err := s.loadBoardEditorialDetailTx(docID, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: detail, etag: etag}, nil
}

// StrictServerInterface implementations for standalone board operations.

func (a *API) CreateSpaceBoard(ctx context.Context, r coreapi.CreateSpaceBoardRequestObject) (coreapi.CreateSpaceBoardResponseObject, error) {
	return a.projectOperation(ctx, opCreateSpaceBoard, r.SpaceId, nil)
}

func (a *API) GetBoardDraft(ctx context.Context, r coreapi.GetBoardDraftRequestObject) (coreapi.GetBoardDraftResponseObject, error) {
	return a.projectOperation(ctx, opGetBoardDraft, r.DocumentId, nil)
}

func (a *API) SaveBoardDraft(ctx context.Context, r coreapi.SaveBoardDraftRequestObject) (coreapi.SaveBoardDraftResponseObject, error) {
	return a.projectOperation(ctx, opSaveBoardDraft, r.DocumentId, nil)
}

func (a *API) GetBoardDraftSvg(ctx context.Context, r coreapi.GetBoardDraftSvgRequestObject) (coreapi.GetBoardDraftSvgResponseObject, error) {
	return a.projectOperation(ctx, opGetBoardDraftSvg, r.DocumentId, nil)
}

func (a *API) ListBoardVersions(ctx context.Context, r coreapi.ListBoardVersionsRequestObject) (coreapi.ListBoardVersionsResponseObject, error) {
	return a.projectOperation(ctx, opListBoardVersions, r.DocumentId, nil)
}

func (a *API) CreateBoardVersion(ctx context.Context, r coreapi.CreateBoardVersionRequestObject) (coreapi.CreateBoardVersionResponseObject, error) {
	var prefetch *boardSnapshotPrefetch
	if wire, ok := ctx.Value(projectWireKey{}).(*projectWire); ok && wire != nil && wire.request != nil {
		_, hasSchema := wire.body["schemaJson"]
		_, hasSvg := wire.body["svgContent"]
		if !hasSchema && !hasSvg {
			var reject *projectResponse
			var err error
			prefetch, reject, err = a.prefetchBoardDraftForSnapshot(ctx, wire.request, r.DocumentId)
			if err != nil {
				return nil, err
			}
			if reject != nil {
				return reject, nil
			}
		}
	}
	return a.projectOperation(ctx, opCreateBoardVersion, r.DocumentId, prefetch)
}

func (a *API) RestoreBoardVersion(ctx context.Context, r coreapi.RestoreBoardVersionRequestObject) (coreapi.RestoreBoardVersionResponseObject, error) {
	return a.projectOperation(ctx, opRestoreBoardVersion, r.DocumentId, r.Version)
}

func (a *API) GetBoardVersionContent(ctx context.Context, r coreapi.GetBoardVersionContentRequestObject) (coreapi.GetBoardVersionContentResponseObject, error) {
	return a.projectOperation(ctx, opGetBoardVersionContent, r.DocumentId, r.Version)
}

func (a *API) GetBoardEditorial(ctx context.Context, r coreapi.GetBoardEditorialRequestObject) (coreapi.GetBoardEditorialResponseObject, error) {
	return a.projectOperation(ctx, opGetBoardEditorial, r.DocumentId, nil)
}

func (a *API) ActOnBoardEditorial(ctx context.Context, r coreapi.ActOnBoardEditorialRequestObject) (coreapi.ActOnBoardEditorialResponseObject, error) {
	return a.projectOperation(ctx, opActOnBoardEditorial, r.DocumentId, nil)
}

// Response visitors for standalone board operations.

func (p *projectResponse) VisitCreateSpaceBoardResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetBoardDraftResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitSaveBoardDraftResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetBoardDraftSvgResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListBoardVersionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateBoardVersionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRestoreBoardVersionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetBoardVersionContentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetBoardEditorialResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitActOnBoardEditorialResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (s *projectSession) duplicateBoardDocument(
	docID, projectID, srcSpaceID string,
	scope *sessionProjectScope,
	p coreapi.Project,
	probeDoc documentRow,
) (*projectResponse, error) {
	body := s.wire.body
	for k := range body {
		if !slices.Contains([]string{"targetSpaceId", "parentNodeId", "position", "title", "copyGovernanceOwner"}, k) {
			return invalid("/" + k), nil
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
	srcBoard, reject, err := s.loadBoardDraftRow(docID, false)
	if reject != nil || err != nil {
		return reject, err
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
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(storedData, &original); err != nil {
			return nil, err
		}
		return &projectResponse{status: http.StatusCreated, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	newTitle := srcBoard.title + "（副本）"
	if rawTitle, hasTitle := body["title"]; hasTitle {
		parsedTitle, titleReject := parseRequiredText(rawTitle, "/title")
		if titleReject != nil {
			return titleReject, nil
		}
		newTitle = parsedTitle
	}
	var parentID *string
	if rawParent, hasParent := body["parentNodeId"]; hasParent {
		parentID, reject = parseOptionalParentNodeID(rawParent)
		if reject != nil {
			return reject, nil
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
	copyGovernanceOwner := false
	if rawCopyOwner, hasCopyOwner := body["copyGovernanceOwner"]; hasCopyOwner {
		parsedCopyOwner, ownerReject := parseStrictBool(rawCopyOwner, "/copyGovernanceOwner")
		if ownerReject != nil {
			return ownerReject, nil
		}
		copyGovernanceOwner = parsedCopyOwner
	}
	if reject, err = s.validateTargetParent(targetSpaceID, "", "document", parentID, 1); reject != nil || err != nil {
		return reject, err
	}
	siblings, err := s.listSiblingNodes(targetSpaceID, parentID, "")
	if err != nil {
		return nil, err
	}
	targetPos := len(siblings) + 1
	if reqPos != nil {
		if *reqPos > len(siblings)+1 {
			return invalid("/position"), nil
		}
		targetPos = *reqPos
	}
	var ownerUserID *string
	if copyGovernanceOwner && probeDoc.owner != nil {
		exists, memberErr := s.projectMemberExists(projectID, *probeDoc.owner)
		if memberErr != nil {
			return nil, memberErr
		}
		if exists {
			o := *probeDoc.owner
			ownerUserID = &o
		}
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM document_duplicate_requests WHERE principal_id=$1 AND document_id=$2 AND request_key=$3",
		s.principal, docID, key); err != nil {
		return nil, err
	}
	newDocID := newEntityID("bd")
	docVersion := randomSecretToken()
	slugSeed := newTitle
	if probeDoc.slug != nil && *probeDoc.slug != "" {
		slugSeed = *probeDoc.slug
	}
	slug, err := s.allocateContentSlug(targetSpaceID, slugSeed, "document", nil)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','document-create',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug,document_kind,description)
 VALUES($1,$2,$3,$4,$5,$6,'board',$7)`, newDocID, projectID, targetSpaceID, ownerUserID, docVersion, slug, srcBoard.description); err != nil {
		return contentSlugWriteError(err)
	}
	// Duplicate reuses the committed content-addressed draft objects safely
	// (protected by objectReferenced across document_board_states) and resets
	// lifecycle/versions to clean draft state.
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_states(
  document_id, project_id, title, draft_version,
  draft_schema_object_key, draft_schema_sha256, draft_schema_byte_size,
  draft_svg_object_key, draft_svg_sha256, draft_svg_byte_size,
  draft_width_px, draft_height_px, draft_extracted_text,
  draft_updated_by_user_id, has_unapproved_changes, editorial_state
) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true,'draft')`,
		newDocID, projectID, newTitle, randomSecretToken(),
		srcBoard.draftSchemaKey, srcBoard.draftSchemaSha256, srcBoard.draftSchemaByteSize,
		srcBoard.draftSvgKey, srcBoard.draftSvgSha256, srcBoard.draftSvgByteSize,
		srcBoard.draftWidthPx, srcBoard.draftHeightPx, srcBoard.draftExtractedText, s.principal); err != nil {
		return nil, err
	}
	if targetPos <= len(siblings) {
		if err = s.insertAndRenumberSiblings(targetSpaceID, parentID, targetPos); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, newDocID, targetSpaceID, parentID, targetPos, randomSecretToken()); err != nil {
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

func (s *projectSession) bulkSubmitBoardReview(doc documentRow, req bulkDocumentRequest) (*projectResponse, string, error) {
	row, reject, err := s.loadBoardDraftRow(doc.id, true)
	if reject != nil || err != nil {
		return reject, "", err
	}
	if row.editorialState == "archived" {
		return problem("ARCHIVED"), "", nil
	}
	if row.editorialState != "draft" && row.editorialState != "approved" {
		return problem("EDITORIAL_CONFLICT"), "", nil
	}
	if row.currentVersion == nil {
		return problem("EDITORIAL_CONFLICT"), "", nil
	}
	if req.reviewer != nil {
		eligible, eligErr := s.reviewerEligibleForDocument(doc, *req.reviewer)
		if eligErr != nil {
			return nil, "", eligErr
		}
		if !eligible {
			return invalid("/reviewerUserId"), "", nil
		}
	}
	var seq int
	if err = s.tx.QueryRow(s.ctx, `SELECT COALESCE(MAX(sequence_no),0)+1 FROM document_board_editorial_decisions WHERE document_id=$1`, doc.id).Scan(&seq); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_board_editorial_decisions(id, document_id, sequence_no, action, version, actor_id, reviewer_user_id, reason)
 VALUES($1,$2,$3,'submit',$4,$5,$6,NULL)`,
		newEntityID("bed"), doc.id, seq, *row.currentVersion, s.principal, req.reviewer); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_board_states
 SET editorial_state='in_review', review_version=$2,
     assigned_reviewer_user_id=$3,
     assigned_at=CASE WHEN $3::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1`, doc.id, *row.currentVersion, req.reviewer); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','document-bulk-submit-review',true)`); err != nil {
		return nil, "", err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, doc.id); err != nil {
		return nil, "", err
	}
	resp, err := bulkOK("")
	return resp, "", err
}
