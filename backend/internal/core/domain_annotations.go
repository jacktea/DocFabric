package core

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// CreateAnnotationThreadInput creates a new inline annotation thread on an active,
// readable, unarchived Document (via REST or MCP).
type CreateAnnotationThreadInput struct {
	DocumentID       string
	Locale           string
	OptionalLocale   *string // MCP: resolve space/project default or active variant when Locale is empty
	AnchorKind       string
	AnchorPayload    []byte
	AnchorContext    []byte
	BlockID          *string // MCP: build block anchor from blockId + quote
	Quote            *string
	Body             string
	MentionedUserIDs []string
	IdempotencyKey   string
	HasIdempotency   bool
	Fingerprint      string
	Operation        string
	ParseRESTBody    func() (parsedAnnotationThreadREST, *DomainError)
}

type parsedAnnotationThreadREST struct {
	locale        string
	anchorKind    string
	anchorPayload []byte
	anchorContext []byte
	body          string
	mentionedIDs  []string
}

// CreateAnnotationThreadResult returns the created or replayed annotation thread.
type CreateAnnotationThreadResult struct {
	Thread coreapi.DocumentAnnotationThread
	ETag   string
	Locale string
}

// ReplyAnnotationCommentInput appends a reply comment to an existing annotation thread.
type ReplyAnnotationCommentInput struct {
	DocumentID       string
	ThreadID         string
	RequiredLocale   *string // MCP: optional guard requiring thread locale match
	Body             string
	MentionedUserIDs []string
	IdempotencyKey   string
	HasIdempotency   bool
	Fingerprint      string
	Operation        string
	ParseRESTBody    func() (string, []string, *DomainError)
}

// ReplyAnnotationCommentResult returns the created or replayed annotation comment
// alongside thread metadata.
type ReplyAnnotationCommentResult struct {
	ThreadID string
	Locale   string
	Status   string
	Comment  coreapi.DocumentAnnotationComment
	ETag     string
}

func permissionViewForTx(ctx context.Context, d *DomainTx, scope permissionScope, user string) (coreapi.PermissionView, string, error) {
	v := coreapi.PermissionView{
		PrincipalId:    user,
		OrganizationId: scope.organization,
		ProjectId:      scope.project,
		SpaceId:        nullable.NewNullNullable[string](),
		DocumentId:     nullable.NewNullNullable[string](),
		Mode:           "inherit",
		Actions:        []coreapi.PermissionAction{},
		Sources:        []coreapi.PermissionSource{},
	}
	if scope.space != "" {
		v.SpaceId = nullable.NewNullableWithValue(scope.space)
		v.Mode = coreapi.PermissionViewMode(scope.spaceMode)
	}
	if scope.document != "" {
		v.DocumentId = nullable.NewNullableWithValue(scope.document)
		v.Mode = coreapi.PermissionViewMode(scope.documentMode)
	}
	var directRole, teamRole, teamID, teamName string
	err := d.Tx().QueryRow(ctx, "SELECT role::text FROM project_memberships WHERE project_id=$1 AND user_id=$2", scope.project, user).Scan(&directRole)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return v, "", err
	}
	err = d.Tx().QueryRow(ctx, `SELECT g.role::text,g.team_id,t.name
  FROM project_team_role_grants g JOIN teams t ON t.id=g.team_id
  JOIN team_memberships tm ON tm.team_id=g.team_id
  WHERE g.project_id=$1 AND tm.user_id=$2
  ORDER BY core_role_rank(g.role::text) DESC,g.team_id LIMIT 1`, scope.project, user).Scan(&teamRole, &teamID, &teamName)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return v, "", err
	}
	role := highestRole(directRole, teamRole)
	add := func(kind, id, r string, sourceTeamID, sourceTeamName *string) {
		source := coreapi.PermissionSource{
			Scope:     coreapi.PermissionSourceScope(kind),
			ScopeId:   id,
			Role:      coreapi.PermissionRole(r),
			Inherited: kind == "project" && scope.space != "" || kind == "space" && scope.document != "",
		}
		if sourceTeamID != nil {
			source.TeamId = sourceTeamID
			source.TeamName = sourceTeamName
		}
		v.Sources = append(v.Sources, source)
		for _, a := range actionsFor(r) {
			if !slices.Contains(v.Actions, a) {
				v.Actions = append(v.Actions, a)
			}
		}
	}
	if role != "" {
		if role == "administrator" || (scope.spaceMode == "inherit" && scope.documentMode != "custom") {
			if roleRank[teamRole] > roleRank[directRole] {
				add("project", scope.project, role, &teamID, &teamName)
			} else {
				add("project", scope.project, role, nil, nil)
			}
		}
		if role == "administrator" {
			v.Actions = append(v.Actions, "manage_project", "build", "activate", "rollback")
		}
		if scope.space != "" && scope.documentMode != "custom" {
			var directGrant, teamGrant, teamKey, teamGrantName string
			err = d.Tx().QueryRow(ctx, "SELECT role::text FROM space_role_grants WHERE space_id=$1 AND user_id=$2", scope.space, user).Scan(&directGrant)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return v, "", err
			}
			err = d.Tx().QueryRow(ctx, `SELECT g.role::text,g.team_id,t.name
  FROM space_team_role_grants g JOIN teams t ON t.id=g.team_id
  JOIN team_memberships tm ON tm.team_id=g.team_id
  WHERE g.space_id=$1 AND tm.user_id=$2
  ORDER BY core_role_rank(g.role::text) DESC,g.team_id LIMIT 1`, scope.space, user).Scan(&teamGrant, &teamKey, &teamGrantName)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return v, "", err
			}
			if roleRank[teamGrant] > roleRank[directGrant] {
				add("space", scope.space, teamGrant, &teamKey, &teamGrantName)
			} else if directGrant != "" {
				add("space", scope.space, directGrant, nil, nil)
			}
		}
		if scope.document != "" {
			var direct string
			err = d.Tx().QueryRow(ctx, "SELECT role::text FROM document_role_grants WHERE document_id=$1 AND user_id=$2", scope.document, user).Scan(&direct)
			if err == nil {
				add("document", scope.document, direct, nil, nil)
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return v, "", err
			}
		}
	}
	slices.Sort(v.Actions)
	generation, err := d.permissionGeneration(scope.organization)
	if err != nil {
		return v, "", err
	}
	return v, `"` + etagFromJSON(strconv.FormatInt(generation, 10), v) + `"`, nil
}

func validateMentionedUsersTx(ctx context.Context, d *DomainTx, orgID string, doc documentRow, archived bool, userIDs []string) ([]string, error) {
	if len(userIDs) == 0 {
		return nil, nil
	}
	rows, err := d.Tx().Query(ctx, `SELECT om.user_id
 FROM organization_memberships om
 JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND u.status='active' AND om.user_id = ANY($2)`, orgID, userIDs)
	if err != nil {
		return nil, err
	}
	activeMembers := map[string]bool{}
	for rows.Next() {
		var uid string
		if err = rows.Scan(&uid); err != nil {
			rows.Close()
			return nil, err
		}
		activeMembers[uid] = true
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	scope := permissionScope{
		project:      doc.project,
		organization: orgID,
		space:        doc.space,
		document:     doc.id,
		spaceMode:    doc.spaceMode,
		documentMode: doc.docMode,
		archived:     archived,
	}
	var forbidden []string
	for _, uid := range userIDs {
		if !activeMembers[uid] {
			forbidden = append(forbidden, uid)
			continue
		}
		view, _, err := permissionViewForTx(ctx, d, scope, uid)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(view.Actions, coreapi.PermissionAction("read")) {
			forbidden = append(forbidden, uid)
		}
	}
	return forbidden, nil
}

func loadUserSummariesTx(ctx context.Context, tx pgx.Tx, userIDs []string) (map[string]coreapi.DocumentAnnotationUserSummary, error) {
	result := make(map[string]coreapi.DocumentAnnotationUserSummary, len(userIDs))
	unique := make([]string, 0, len(userIDs))
	seen := make(map[string]bool, len(userIDs))
	for _, id := range userIDs {
		if id != "" && !seen[id] {
			seen[id] = true
			unique = append(unique, id)
		}
	}
	if len(unique) == 0 {
		return result, nil
	}
	rows, err := tx.Query(ctx, `SELECT id, display_name, username FROM users WHERE id = ANY($1)`, unique)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, displayName string
		var username *string
		if err = rows.Scan(&id, &displayName, &username); err != nil {
			return nil, err
		}
		uName := nullable.NewNullNullable[coreapi.Username]()
		if username != nil && *username != "" {
			uName = nullable.NewNullableWithValue(coreapi.Username(*username))
		}
		result[id] = coreapi.DocumentAnnotationUserSummary{
			UserId:      id,
			DisplayName: displayName,
			Username:    uName,
		}
	}
	return result, rows.Err()
}

func loadAnnotationThreadRowTx(ctx context.Context, tx pgx.Tx, docID, threadID string, lock bool) (annotationThreadRow, bool, error) {
	var r annotationThreadRow
	clause := ""
	if lock {
		clause = " FOR UPDATE OF t"
	}
	err := tx.QueryRow(ctx, `SELECT t.id, t.organization_id, t.project_id, t.document_id, t.locale, t.status,
 t.created_by_user_id, t.resolved_by_user_id, t.resolved_at, t.anchor_kind, t.anchor_payload, t.anchor_context,
 t.comment_count, t.last_activity_at, t.metadata_version, t.created_at, t.updated_at
 FROM document_annotation_threads t
 JOIN document_variants dv ON dv.document_id=t.document_id AND dv.locale=t.locale
 WHERE t.id=$1 AND t.document_id=$2 AND t.deleted_at IS NULL AND dv.deleted_at IS NULL`+clause, threadID, docID).
		Scan(&r.id, &r.organizationID, &r.projectID, &r.documentID, &r.locale, &r.status,
			&r.createdByUserID, &r.resolvedByID, &r.resolvedAt, &r.anchorKind, &r.anchorPayload, &r.anchorContext,
			&r.commentCount, &r.lastActivityAt, &r.metadataVersion, &r.createdAt, &r.updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, false, nil
	}
	if err != nil {
		return r, false, err
	}
	return r, true, nil
}

func hydrateAnnotationThreadsTx(ctx context.Context, tx pgx.Tx, principal string, doc documentRow, archived bool, threads []annotationThreadRow) ([]coreapi.DocumentAnnotationThread, error) {
	if len(threads) == 0 {
		return []coreapi.DocumentAnnotationThread{}, nil
	}
	threadIDs := make([]string, len(threads))
	userIDs := make([]string, 0, len(threads)*2)
	for i, th := range threads {
		threadIDs[i] = th.id
		if th.createdByUserID != nil {
			userIDs = append(userIDs, *th.createdByUserID)
		}
		if th.resolvedByID != nil {
			userIDs = append(userIDs, *th.resolvedByID)
		}
	}

	crows, err := tx.Query(ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments
 WHERE thread_id = ANY($1) AND deleted_at IS NULL
 ORDER BY created_at ASC, id ASC`, threadIDs)
	if err != nil {
		return nil, err
	}
	commentsByThread := make(map[string][]annotationCommentRow, len(threads))
	commentIDs := make([]string, 0, len(threads)*2)
	for crows.Next() {
		var c annotationCommentRow
		if err = crows.Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
			crows.Close()
			return nil, err
		}
		commentsByThread[c.threadID] = append(commentsByThread[c.threadID], c)
		commentIDs = append(commentIDs, c.id)
		if c.authorUserID != nil {
			userIDs = append(userIDs, *c.authorUserID)
		}
	}
	if err = crows.Err(); err != nil {
		crows.Close()
		return nil, err
	}
	crows.Close()

	type mentionRow struct {
		commentID string
		userID    string
		readAt    *time.Time
	}
	mentionsByComment := make(map[string][]mentionRow, len(commentIDs))
	if len(commentIDs) > 0 {
		mrows, err := tx.Query(ctx, `SELECT comment_id, mentioned_user_id, read_at
 FROM document_annotation_mentions
 WHERE comment_id = ANY($1)
 ORDER BY created_at ASC, mentioned_user_id COLLATE "C" ASC`, commentIDs)
		if err != nil {
			return nil, err
		}
		for mrows.Next() {
			var m mentionRow
			if err = mrows.Scan(&m.commentID, &m.userID, &m.readAt); err != nil {
				mrows.Close()
				return nil, err
			}
			mentionsByComment[m.commentID] = append(mentionsByComment[m.commentID], m)
			userIDs = append(userIDs, m.userID)
		}
		if err = mrows.Err(); err != nil {
			mrows.Close()
			return nil, err
		}
		mrows.Close()
	}

	users, err := loadUserSummariesTx(ctx, tx, userIDs)
	if err != nil {
		return nil, err
	}

	hasEdit := slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit"))
	isAdmin := doc.role() == "administrator"
	out := make([]coreapi.DocumentAnnotationThread, 0, len(threads))
	for _, th := range threads {
		anchor, err := decodeAnnotationAnchor(th.anchorPayload)
		if err != nil {
			return nil, err
		}
		anchorCtx, err := decodeAnnotationAnchorContext(th.anchorContext)
		if err != nil {
			return nil, err
		}
		resolvedAt := nullable.NewNullNullable[time.Time]()
		if th.resolvedAt != nil {
			resolvedAt = nullable.NewNullableWithValue(th.resolvedAt.UTC())
		}
		cRows := commentsByThread[th.id]
		commentDTOs := make([]coreapi.DocumentAnnotationComment, 0, len(cRows))
		for _, c := range cRows {
			mRows := mentionsByComment[c.id]
			mentionDTOs := make([]coreapi.DocumentAnnotationMentionSummary, 0, len(mRows))
			for _, m := range mRows {
				u := users[m.userID]
				readAt := nullable.NewNullNullable[time.Time]()
				if m.readAt != nil {
					readAt = nullable.NewNullableWithValue(m.readAt.UTC())
				}
				mentionDTOs = append(mentionDTOs, coreapi.DocumentAnnotationMentionSummary{
					UserId:      m.userID,
					DisplayName: u.DisplayName,
					Username:    u.Username,
					ReadAt:      readAt,
				})
			}
			editedAt := nullable.NewNullNullable[time.Time]()
			if c.editedAt != nil {
				editedAt = nullable.NewNullableWithValue(c.editedAt.UTC())
			}
			deletedAt := nullable.NewNullNullable[time.Time]()
			if c.deletedAt != nil {
				deletedAt = nullable.NewNullableWithValue(c.deletedAt.UTC())
			}
			canManageComment := !archived && (isAdmin || (c.authorUserID != nil && *c.authorUserID == principal))
			commentDTOs = append(commentDTOs, coreapi.DocumentAnnotationComment{
				CommentId: c.id,
				ThreadId:  c.threadID,
				IsRoot:    c.isRoot,
				Body:      c.body,
				Author:    nullableUserSummary(c.authorUserID, users),
				Mentions:  mentionDTOs,
				EditedAt:  editedAt,
				DeletedAt: deletedAt,
				CreatedAt: c.createdAt.UTC(),
				UpdatedAt: c.updatedAt.UTC(),
				Etag:      annotationCommentETag(c.id, c.metadataVersion),
				CanEdit:   canManageComment,
				CanDelete: canManageComment && !c.isRoot,
			})
		}
		canManageThread := !archived && (hasEdit || (th.createdByUserID != nil && *th.createdByUserID == principal))
		out = append(out, coreapi.DocumentAnnotationThread{
			ThreadId:       th.id,
			OrganizationId: th.organizationID,
			ProjectId:      th.projectID,
			DocumentId:     th.documentID,
			Locale:         th.locale,
			Status:         coreapi.DocumentAnnotationThreadStatus(th.status),
			Anchor:         anchor,
			AnchorContext:  anchorCtx,
			CreatedBy:      nullableUserSummary(th.createdByUserID, users),
			ResolvedBy:     nullableUserSummary(th.resolvedByID, users),
			ResolvedAt:     resolvedAt,
			CommentCount:   th.commentCount,
			LastActivityAt: th.lastActivityAt.UTC(),
			CreatedAt:      th.createdAt.UTC(),
			UpdatedAt:      th.updatedAt.UTC(),
			Comments:       commentDTOs,
			Etag:           annotationThreadETag(th.id, th.metadataVersion),
			CanResolve:     canManageThread && th.status == "open",
			CanReopen:      canManageThread && th.status == "resolved",
			CanDelete:      canManageThread,
		})
	}
	return out, nil
}

func hydrateAnnotationCommentTx(ctx context.Context, tx pgx.Tx, principal string, doc documentRow, archived bool, c annotationCommentRow) (coreapi.DocumentAnnotationComment, error) {
	userIDs := make([]string, 0, 8)
	if c.authorUserID != nil {
		userIDs = append(userIDs, *c.authorUserID)
	}
	type mentionRow struct {
		userID string
		readAt *time.Time
	}
	mrows, err := tx.Query(ctx, `SELECT mentioned_user_id, read_at
 FROM document_annotation_mentions
 WHERE comment_id=$1
 ORDER BY created_at ASC, mentioned_user_id COLLATE "C" ASC`, c.id)
	if err != nil {
		return coreapi.DocumentAnnotationComment{}, err
	}
	var mRows []mentionRow
	for mrows.Next() {
		var m mentionRow
		if err = mrows.Scan(&m.userID, &m.readAt); err != nil {
			mrows.Close()
			return coreapi.DocumentAnnotationComment{}, err
		}
		mRows = append(mRows, m)
		userIDs = append(userIDs, m.userID)
	}
	if err = mrows.Err(); err != nil {
		mrows.Close()
		return coreapi.DocumentAnnotationComment{}, err
	}
	mrows.Close()

	users, err := loadUserSummariesTx(ctx, tx, userIDs)
	if err != nil {
		return coreapi.DocumentAnnotationComment{}, err
	}
	mentionDTOs := make([]coreapi.DocumentAnnotationMentionSummary, 0, len(mRows))
	for _, m := range mRows {
		u := users[m.userID]
		readAt := nullable.NewNullNullable[time.Time]()
		if m.readAt != nil {
			readAt = nullable.NewNullableWithValue(m.readAt.UTC())
		}
		mentionDTOs = append(mentionDTOs, coreapi.DocumentAnnotationMentionSummary{
			UserId:      m.userID,
			DisplayName: u.DisplayName,
			Username:    u.Username,
			ReadAt:      readAt,
		})
	}
	editedAt := nullable.NewNullNullable[time.Time]()
	if c.editedAt != nil {
		editedAt = nullable.NewNullableWithValue(c.editedAt.UTC())
	}
	deletedAt := nullable.NewNullNullable[time.Time]()
	if c.deletedAt != nil {
		deletedAt = nullable.NewNullableWithValue(c.deletedAt.UTC())
	}
	isAdmin := doc.role() == "administrator"
	canManageComment := !archived && (isAdmin || (c.authorUserID != nil && *c.authorUserID == principal))
	return coreapi.DocumentAnnotationComment{
		CommentId: c.id,
		ThreadId:  c.threadID,
		IsRoot:    c.isRoot,
		Body:      c.body,
		Author:    nullableUserSummary(c.authorUserID, users),
		Mentions:  mentionDTOs,
		EditedAt:  editedAt,
		DeletedAt: deletedAt,
		CreatedAt: c.createdAt.UTC(),
		UpdatedAt: c.updatedAt.UTC(),
		Etag:      annotationCommentETag(c.id, c.metadataVersion),
		CanEdit:   canManageComment,
		CanDelete: canManageComment && !c.isRoot,
	}, nil
}

// CreateAnnotationThread creates a new inline annotation thread + root comment
// (or replays a 24h idempotent REST thread creation).
func (rt *DomainRuntime) CreateAnnotationThread(ctx context.Context, auth CallerAuth, in CreateAnnotationThreadInput) (CreateAnnotationThreadResult, error) {
	op := in.Operation
	if op == "" {
		op = opAnnotationThreadCreate
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (CreateAnnotationThreadResult, error) {
		var zero CreateAnnotationThreadResult
		doc, err := d.OpenDocument(in.DocumentID, "", false)
		if err != nil {
			return zero, err
		}
		if err := doc.RequireRead(); err != nil {
			return zero, err
		}
		if doc.Document.documentKind != "kdoc" {
			if doc.Document.documentKind == "file" {
				return zero, domainValidation("/documentId", "document_kind_not_supported", "")
			}
			return zero, domainProblem("NOT_FOUND")
		}
		archived := doc.Project.Lifecycle == "archived" || doc.Document.projectArchived || doc.Document.spaceArchived
		if archived {
			return zero, domainProblem("ARCHIVED")
		}

		var keyPtr, fpPtr any
		if in.HasIdempotency {
			if !keyPattern.MatchString(in.IdempotencyKey) {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			var locked bool
			if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+in.IdempotencyKey).Scan(&locked); err != nil {
				return zero, err
			}
			if !locked {
				return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
			}
			keyPtr = in.IdempotencyKey
			fpPtr = in.Fingerprint
			var existingID, existingFP string
			var existingCreatedAt time.Time
			var existingDeletedAt *time.Time
			err = d.Tx().QueryRow(d.Context(), `SELECT id, idempotency_fingerprint, created_at, deleted_at
 FROM document_annotation_threads
 WHERE document_id=$1 AND idempotency_principal_id=$2 AND idempotency_key=$3`, in.DocumentID, d.Principal().UserID, in.IdempotencyKey).
				Scan(&existingID, &existingFP, &existingCreatedAt, &existingDeletedAt)
			if err == nil {
				if time.Since(existingCreatedAt) < 24*time.Hour {
					if existingFP != in.Fingerprint {
						return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
					}
					if existingDeletedAt != nil {
						return zero, domainProblem("NOT_FOUND")
					}
					th, found, loadErr := loadAnnotationThreadRowTx(d.Context(), d.Tx(), in.DocumentID, existingID, false)
					if loadErr != nil {
						return zero, loadErr
					}
					if !found {
						return zero, domainProblem("NOT_FOUND")
					}
					items, hydErr := hydrateAnnotationThreadsTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Document, archived, []annotationThreadRow{th})
					if hydErr != nil {
						return zero, hydErr
					}
					return CreateAnnotationThreadResult{Thread: items[0], ETag: items[0].Etag, Locale: items[0].Locale}, nil
				}
				if _, err = d.Tx().Exec(d.Context(), `UPDATE document_annotation_threads
 SET idempotency_principal_id=NULL, idempotency_key=NULL, idempotency_fingerprint=NULL
 WHERE id=$1`, existingID); err != nil {
					return zero, err
				}
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return zero, err
			}
		}

		if in.ParseRESTBody != nil {
			parsed, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			in.Locale = parsed.locale
			in.AnchorKind = parsed.anchorKind
			in.AnchorPayload = parsed.anchorPayload
			in.AnchorContext = parsed.anchorContext
			in.Body = parsed.body
			in.MentionedUserIDs = parsed.mentionedIDs
		}

		canonicalLocale := ""
		var found bool
		if in.Locale != "" {
			canonicalLocale, found, err = resolveActiveDocumentVariantLocaleTx(d.Context(), d.Tx(), in.DocumentID, in.Locale, true, false)
		} else {
			canonicalLocale, found, err = resolveMCPDocumentLocaleTx(d.Context(), d.Tx(), in.DocumentID, doc.Document.space, doc.Project.DefaultLocale, in.OptionalLocale, false)
		}
		if err != nil {
			return zero, err
		}
		if !found {
			return zero, domainProblem("NOT_FOUND")
		}

		forbiddenIDs, err := validateMentionedUsersTx(d.Context(), d, doc.Project.OrganizationId, doc.Document, archived, in.MentionedUserIDs)
		if err != nil {
			return zero, err
		}
		if len(forbiddenIDs) > 0 {
			return zero, domainMentionForbidden(forbiddenIDs)
		}

		anchorKind, anchorPayload, anchorContext := in.AnchorKind, in.AnchorPayload, in.AnchorContext
		if len(anchorPayload) == 0 {
			if anchorKind == "" {
				anchorKind = "block"
			}
			anchorBlockID := "document"
			anchorBlockType := "document"
			if in.BlockID != nil {
				anchorBlockID = *in.BlockID
				anchorBlockType = "block"
				var rawBody []byte
				if bErr := d.Tx().QueryRow(d.Context(), `SELECT body FROM document_working_copies WHERE document_id=$1 AND locale=$2`, in.DocumentID, canonicalLocale).Scan(&rawBody); bErr == nil {
					var docBody any
					if json.Unmarshal(rawBody, &docBody) == nil {
						if detected := findBlockTypeInKDoc(docBody, anchorBlockID); detected != "" {
							anchorBlockType = truncateRunes(detected, 64)
						}
					}
				}
			}
			excerpt := ""
			if in.Quote != nil {
				excerpt = truncateRunes(strings.TrimSpace(*in.Quote), 200)
			}
			var mErr error
			anchorPayload, mErr = json.Marshal(coreapi.DocumentAnnotationBlockAnchor{
				Kind:      coreapi.Block,
				BlockId:   anchorBlockID,
				BlockType: anchorBlockType,
				Excerpt:   excerpt,
			})
			if mErr != nil {
				return zero, mErr
			}
			anchorContext = []byte(`{"source":"working_copy"}`)
		}

		threadID := newEntityID("at")
		commentID := newEntityID("ac")
		var now time.Time
		if err = d.Tx().QueryRow(d.Context(), `SELECT clock_timestamp()`).Scan(&now); err != nil {
			return zero, err
		}
		var idempPrincipal any
		if in.HasIdempotency {
			idempPrincipal = d.Principal().UserID
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_annotation_threads
 (id, organization_id, project_id, document_id, locale, status, created_by_user_id,
  anchor_kind, anchor_payload, anchor_context, comment_count, last_activity_at,
  metadata_version, idempotency_principal_id, idempotency_key, idempotency_fingerprint,
  created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,'open',$6,$7,$8::jsonb,$9::jsonb,1,$10,$11,$12,$13,$14,$10,$10)`,
			threadID, doc.Project.OrganizationId, doc.Document.project, in.DocumentID, canonicalLocale, d.Principal().UserID,
			anchorKind, string(anchorPayload), string(anchorContext), now,
			randomSecretToken(), idempPrincipal, keyPtr, fpPtr); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_annotation_comments
 (id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body, metadata_version, created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$9,$9)`,
			commentID, threadID, doc.Project.OrganizationId, doc.Document.project, in.DocumentID, d.Principal().UserID, in.Body, randomSecretToken(), now); err != nil {
			return zero, err
		}
		for _, uid := range in.MentionedUserIDs {
			if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_annotation_mentions
 (comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id, read_at, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)`,
				commentID, threadID, doc.Project.OrganizationId, doc.Document.project, in.DocumentID, uid, now); err != nil {
				return zero, err
			}
		}

		th, found, err := loadAnnotationThreadRowTx(d.Context(), d.Tx(), in.DocumentID, threadID, false)
		if err != nil {
			return zero, err
		}
		if !found {
			return zero, errors.New("inserted annotation thread not found")
		}
		items, err := hydrateAnnotationThreadsTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Document, archived, []annotationThreadRow{th})
		if err != nil {
			return zero, err
		}
		return CreateAnnotationThreadResult{Thread: items[0], ETag: items[0].Etag, Locale: canonicalLocale}, nil
	})
}

// ReplyAnnotationComment appends a reply to an existing inline annotation thread
// (or replays a 24h idempotent REST comment creation).
func (rt *DomainRuntime) ReplyAnnotationComment(ctx context.Context, auth CallerAuth, in ReplyAnnotationCommentInput) (ReplyAnnotationCommentResult, error) {
	op := in.Operation
	if op == "" {
		op = opAnnotationCommentCreate
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (ReplyAnnotationCommentResult, error) {
		var zero ReplyAnnotationCommentResult
		if in.ParseRESTBody == nil && !idPattern.MatchString(in.ThreadID) {
			return zero, domainProblem("MALFORMED_REQUEST")
		}
		doc, err := d.OpenDocument(in.DocumentID, "", false)
		if err != nil {
			return zero, err
		}
		if err := doc.RequireRead(); err != nil {
			return zero, err
		}
		if doc.Document.documentKind != "kdoc" {
			if doc.Document.documentKind == "file" {
				return zero, domainValidation("/documentId", "document_kind_not_supported", "")
			}
			return zero, domainProblem("NOT_FOUND")
		}
		if in.ParseRESTBody != nil && !idPattern.MatchString(in.ThreadID) {
			return zero, domainInvalid("/threadId")
		}
		archived := doc.Project.Lifecycle == "archived" || doc.Document.projectArchived || doc.Document.spaceArchived
		if in.ParseRESTBody == nil && archived {
			return zero, domainProblem("ARCHIVED")
		}
		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		th, found, err := loadAnnotationThreadRowTx(d.Context(), d.Tx(), in.DocumentID, in.ThreadID, true)
		if err != nil {
			return zero, err
		}
		if !found {
			return zero, domainProblem("NOT_FOUND")
		}
		if in.ParseRESTBody != nil && archived {
			return zero, domainProblem("ARCHIVED")
		}
		if in.RequiredLocale != nil && !strings.EqualFold(*in.RequiredLocale, th.locale) {
			return zero, domainProblem("NOT_FOUND")
		}

		var keyPtr, fpPtr, idempPrincipal any
		if in.HasIdempotency {
			if !keyPattern.MatchString(in.IdempotencyKey) {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			var locked bool
			if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+in.IdempotencyKey).Scan(&locked); err != nil {
				return zero, err
			}
			if !locked {
				return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
			}
			keyPtr = in.IdempotencyKey
			fpPtr = in.Fingerprint
			idempPrincipal = d.Principal().UserID
			var existingID, existingFP string
			var existingCreatedAt time.Time
			var existingDeletedAt *time.Time
			err = d.Tx().QueryRow(d.Context(), `SELECT id, idempotency_fingerprint, created_at, deleted_at
 FROM document_annotation_comments
 WHERE thread_id=$1 AND idempotency_principal_id=$2 AND idempotency_key=$3`, th.id, d.Principal().UserID, in.IdempotencyKey).
				Scan(&existingID, &existingFP, &existingCreatedAt, &existingDeletedAt)
			if err == nil {
				if time.Since(existingCreatedAt) < 24*time.Hour {
					if existingFP != in.Fingerprint {
						return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
					}
					if existingDeletedAt != nil {
						return zero, domainProblem("NOT_FOUND")
					}
					var c annotationCommentRow
					if err = d.Tx().QueryRow(d.Context(), `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments WHERE id=$1`, existingID).
						Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
						return zero, err
					}
					dto, hydErr := hydrateAnnotationCommentTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Document, archived, c)
					if hydErr != nil {
						return zero, hydErr
					}
					return ReplyAnnotationCommentResult{
						ThreadID: th.id, Locale: th.locale, Status: th.status, Comment: dto, ETag: dto.Etag,
					}, nil
				}
				if _, err = d.Tx().Exec(d.Context(), `UPDATE document_annotation_comments
 SET idempotency_principal_id=NULL, idempotency_key=NULL, idempotency_fingerprint=NULL
 WHERE id=$1`, existingID); err != nil {
					return zero, err
				}
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return zero, err
			}
		}
		if in.ParseRESTBody != nil {
			bodyText, mentioned, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			in.Body = bodyText
			in.MentionedUserIDs = mentioned
		}

		forbiddenIDs, err := validateMentionedUsersTx(d.Context(), d, doc.Project.OrganizationId, doc.Document, archived, in.MentionedUserIDs)
		if err != nil {
			return zero, err
		}
		if len(forbiddenIDs) > 0 {
			return zero, domainMentionForbidden(forbiddenIDs)
		}

		commentID := newEntityID("ac")
		var now time.Time
		if err = d.Tx().QueryRow(d.Context(), `SELECT clock_timestamp()`).Scan(&now); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_annotation_comments
 (id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body,
  metadata_version, idempotency_principal_id, idempotency_key, idempotency_fingerprint, created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,$6,false,$7,$8,$9,$10,$11,$12,$12)`,
			commentID, th.id, doc.Project.OrganizationId, doc.Document.project, in.DocumentID, d.Principal().UserID, in.Body, randomSecretToken(),
			idempPrincipal, keyPtr, fpPtr, now); err != nil {
			return zero, err
		}
		for _, uid := range in.MentionedUserIDs {
			if _, err = d.Tx().Exec(d.Context(), `INSERT INTO document_annotation_mentions
 (comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id, read_at, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)`,
				commentID, th.id, doc.Project.OrganizationId, doc.Document.project, in.DocumentID, uid, now); err != nil {
				return zero, err
			}
		}
		if _, err = d.Tx().Exec(d.Context(), `UPDATE document_annotation_threads
 SET comment_count=comment_count+1, last_activity_at=$2, updated_at=$2, metadata_version=$3
 WHERE id=$1`, th.id, now, randomSecretToken()); err != nil {
			return zero, err
		}

		var c annotationCommentRow
		if err = d.Tx().QueryRow(d.Context(), `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments WHERE id=$1`, commentID).
			Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
			return zero, err
		}
		dto, err := hydrateAnnotationCommentTx(d.Context(), d.Tx(), d.Principal().UserID, doc.Document, archived, c)
		if err != nil {
			return zero, err
		}
		return ReplyAnnotationCommentResult{
			ThreadID: th.id, Locale: th.locale, Status: th.status, Comment: dto, ETag: dto.Etag,
		}, nil
	})
}
