package core

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// CreateSpaceInput configures Space creation across REST and MCP adapters.
type CreateSpaceInput struct {
	ProjectID      string
	Name           string
	Slug           string
	Description    string
	Audience       string
	Locale         *string
	TeamID         *string
	UserID         *string
	CoverAssetID   *string
	IdempotencyKey string
	Fingerprint    string
	Operation      string
	ParseBody      func() (spaceMetadata, string, *DomainError)
}

// CreateSpaceResult holds the created or replayed Space and its ETag.
type CreateSpaceResult struct {
	Space coreapi.Space
	ETag  string
}

// CreateSpace creates a Space inside a Project (or replays a 24h idempotent
// creation), enforcing admin permissions, unarchived lifecycle, cover asset
// validation, and slug uniqueness.
func (rt *DomainRuntime) CreateSpace(ctx context.Context, auth CallerAuth, in CreateSpaceInput) (CreateSpaceResult, error) {
	op := in.Operation
	if op == "" {
		op = "space-create"
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (CreateSpaceResult, error) {
		var zero CreateSpaceResult
		proj, err := d.OpenProject(in.ProjectID, true)
		if err != nil {
			return zero, err
		}
		if err := proj.RequireAdmin(); err != nil {
			return zero, err
		}
		if !keyPattern.MatchString(in.IdempotencyKey) {
			return zero, domainProblem("MALFORMED_REQUEST")
		}
		var acquired bool
		if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+in.IdempotencyKey).Scan(&acquired); err != nil {
			return zero, err
		}
		if !acquired {
			return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
		}

		fingerprint := in.Fingerprint
		if fingerprint == "" {
			canon, mErr := canonicalJSONBytes(map[string]any{
				"projectId":         in.ProjectID,
				"name":              in.Name,
				"slug":              in.Slug,
				"description":       in.Description,
				"defaultAudience":   in.Audience,
				"defaultLocale":     in.Locale,
				"ownerTeamId":       in.TeamID,
				"ownerUserId":       in.UserID,
				"coverImageAssetId": in.CoverAssetID,
			})
			if mErr != nil {
				fingerprint = digest("!unencodable")
			} else {
				fingerprint = digest(string(canon))
			}
		}

		var storedFingerprint, spaceID, storedETag string
		var storedBody []byte
		var storedVersion *string
		err = d.Tx().QueryRow(d.Context(), `SELECT fingerprint,space_id,response_body,response_etag,response_metadata_version FROM space_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, d.Principal().UserID, in.IdempotencyKey, in.ProjectID).
			Scan(&storedFingerprint, &spaceID, &storedBody, &storedETag, &storedVersion)
		if err == nil {
			current, openErr := proj.OpenSpace(spaceID, false)
			if openErr != nil {
				return zero, openErr
			}
			if storedFingerprint != fingerprint {
				return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
			}
			var original coreapi.Space
			if uErr := json.Unmarshal(storedBody, &original); uErr != nil {
				return zero, uErr
			}
			now := spaceOf(current.Space, proj.Project.OrganizationId, d.Principal().UserID)
			if storedVersion == nil {
				original.Slug = current.Space.slug
				original.DefaultAudience = "Customer"
				original.DefaultLocale = spaceNullable(nil)
				original.OwnerTeamId = spaceNullable(nil)
				original.OwnerUserId = spaceNullable(nil)
				original.CoverImageAssetId = spaceNullable(nil)
				original.Authorization = now.Authorization
				storedETag = spaceETag(original, "legacy-space-replay:"+storedETag)
			} else if !reflect.DeepEqual(original.Authorization, now.Authorization) {
				original.Authorization = now.Authorization
				storedETag = spaceETag(original, *storedVersion)
			}
			return CreateSpaceResult{Space: original, ETag: storedETag}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return zero, err
		}

		var meta spaceMetadata
		var slug string
		if in.ParseBody != nil {
			var parseErr *DomainError
			meta, slug, parseErr = in.ParseBody()
			if parseErr != nil {
				return zero, parseErr
			}
		} else {
			trimmedName := strings.TrimSpace(in.Name)
			if trimmedName == "" || !utf8.ValidString(trimmedName) || strings.ContainsRune(trimmedName, 0) {
				return zero, domainInvalid("/name")
			}
			aud := in.Audience
			if aud == "" {
				aud = "Customer"
			}
			if !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, aud) {
				return zero, domainInvalid("/defaultAudience")
			}
			var normLoc *string
			if in.Locale != nil {
				if !localePattern.MatchString(*in.Locale) {
					return zero, domainInvalid("/defaultLocale")
				}
				v := normalizeLocale(*in.Locale)
				normLoc = &v
			}
			if in.TeamID != nil && !idPattern.MatchString(*in.TeamID) {
				return zero, domainInvalid("/ownerTeamId")
			}
			if in.UserID != nil && !idPattern.MatchString(*in.UserID) {
				return zero, domainInvalid("/ownerUserId")
			}
			if in.CoverAssetID != nil && !idPattern.MatchString(*in.CoverAssetID) {
				return zero, domainInvalid("/coverImageAssetId")
			}
			if in.Slug != "" && (len(in.Slug) < 3 || len(in.Slug) > 64 || !spaceSlugPattern.MatchString(in.Slug)) {
				return zero, domainInvalid("/slug")
			}
			desc := in.Description
			if !utf8.ValidString(desc) || strings.ContainsRune(desc, 0) || utf8.RuneCountInString(desc) > 2000 {
				return zero, domainInvalid("/description")
			}
			if strings.TrimSpace(desc) == "" {
				desc = ""
			}
			slug = in.Slug
			if slug == "" {
				slug = digest(trimmedName + ":" + in.ProjectID)[:12]
			}
			meta = spaceMetadata{
				name:        trimmedName,
				description: desc,
				audience:    aud,
				locale:      normLoc,
				team:        in.TeamID,
				user:        in.UserID,
				coverImage:  in.CoverAssetID,
			}
		}

		if err := validateSpaceCoverAssetTx(d.Context(), d.Tx(), in.ProjectID, meta.coverImage); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), "DELETE FROM space_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", d.Principal().UserID, in.IdempotencyKey, in.ProjectID); err != nil {
			return zero, err
		}
		id := newEntityID("s")
		version := randomSecretToken()
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO spaces(id,project_id,name,metadata_version,slug,description,
 default_audience,default_locale,owner_team_id,owner_user_id,cover_image_asset_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
			id, in.ProjectID, meta.name, version, slug, meta.description, meta.audience, meta.locale, meta.team, meta.user, meta.coverImage); err != nil {
			return zero, mapSpaceMetadataError(err)
		}
		createdScope, err := proj.OpenSpace(id, false)
		if err != nil {
			return zero, err
		}
		created := spaceOf(createdScope.Space, proj.Project.OrganizationId, d.Principal().UserID)
		tag := spaceETag(created, version)
		b, err := json.Marshal(created)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO space_create_requests(principal_id,project_id,request_key,fingerprint,space_id,response_body,response_etag,response_metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, d.Principal().UserID, in.ProjectID, in.IdempotencyKey, fingerprint, id, b, tag, version); err != nil {
			return zero, err
		}
		return CreateSpaceResult{Space: created, ETag: tag}, nil
	})
}

// CreateSpaceFolderInput configures Space folder node creation.
type CreateSpaceFolderInput struct {
	SpaceID        string
	Name           string
	Labels         map[string]string
	ParentNodeID   *string
	Slug           *string
	Position       *int
	IdempotencyKey string
	Fingerprint    string
	Operation      string
	ParseBody      func() (parsedFolderBody, *DomainError)
}

type parsedFolderBody struct {
	name     string
	labels   map[string]string
	slug     *string
	parentID *string
	position *int
}

// CreateSpaceFolderResult holds the created or replayed folder SpaceNode and ETag.
type CreateSpaceFolderResult struct {
	Node coreapi.SpaceNode
	ETag string
}

// CreateSpaceFolder creates a folder node in a Space tree enforcing parent kind,
// max depth, sibling positioning, slug allocation, and 24h idempotency replay.
func (rt *DomainRuntime) CreateSpaceFolder(ctx context.Context, auth CallerAuth, in CreateSpaceFolderInput) (CreateSpaceFolderResult, error) {
	op := in.Operation
	if op == "" {
		op = "space-folder-create"
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (CreateSpaceFolderResult, error) {
		var zero CreateSpaceFolderResult
		sp, err := d.OpenSpace(in.SpaceID, "", true)
		if err != nil {
			return zero, err
		}
		if err := sp.RequireEdit(); err != nil {
			return zero, err
		}
		if !keyPattern.MatchString(in.IdempotencyKey) {
			return zero, domainProblem("MALFORMED_REQUEST")
		}
		var acquired bool
		if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+in.IdempotencyKey).Scan(&acquired); err != nil {
			return zero, err
		}
		if !acquired {
			return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
		}

		fingerprint := in.Fingerprint
		if fingerprint == "" {
			canon, mErr := canonicalJSONBytes(map[string]any{
				"spaceId":      in.SpaceID,
				"name":         in.Name,
				"labels":       in.Labels,
				"parentNodeId": in.ParentNodeID,
				"slug":         in.Slug,
				"position":     in.Position,
			})
			if mErr != nil {
				fingerprint = digest("!unencodable")
			} else {
				fingerprint = digest(string(canon))
			}
		}

		var storedFingerprint, storedNodeID, storedETag string
		var storedBody []byte
		err = d.Tx().QueryRow(d.Context(), `SELECT fingerprint,node_id,response_body,response_etag FROM space_folder_create_requests
 WHERE principal_id=$1 AND space_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
			d.Principal().UserID, in.SpaceID, in.IdempotencyKey).
			Scan(&storedFingerprint, &storedNodeID, &storedBody, &storedETag)
		if err == nil {
			if storedFingerprint != fingerprint {
				return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
			}
			var original coreapi.SpaceNode
			if uErr := json.Unmarshal(storedBody, &original); uErr != nil {
				return zero, uErr
			}
			currentAuth := spaceNodeAuth(sp.Project.OrganizationId, d.Principal().UserID, sp.Project.ProjectId, in.SpaceID, sp.Space.role)
			if original.Authorization.Role != currentAuth.Role {
				original.Authorization = currentAuth
				if row, rowErr := scanSpaceNode(d.Tx().QueryRow(d.Context(), selectSpaceNode+" WHERE n.id=$1 AND n.space_id=$2", storedNodeID, in.SpaceID)); rowErr == nil {
					storedETag = spaceNodeETag(row, currentAuth)
				}
			}
			return CreateSpaceFolderResult{Node: original, ETag: storedETag}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return zero, err
		}

		var parsed parsedFolderBody
		if in.ParseBody != nil {
			var pErr *DomainError
			parsed, pErr = in.ParseBody()
			if pErr != nil {
				return zero, pErr
			}
		} else {
			trimmedName := strings.TrimSpace(in.Name)
			runes := utf8.RuneCountInString(trimmedName)
			if runes < 1 || runes > maxSpaceFolderName || !utf8.ValidString(trimmedName) || strings.ContainsRune(trimmedName, 0) {
				return zero, domainInvalid("/name")
			}
			parsed.name = trimmedName
			if in.Labels != nil {
				if len(in.Labels) > 50 {
					return zero, domainInvalid("/labels")
				}
				normLabels := make(map[string]string, len(in.Labels))
				for loc, val := range in.Labels {
					if !localePattern.MatchString(loc) {
						return zero, domainInvalid("/labels")
					}
					nl := normalizeLocale(loc)
					if _, dup := normLabels[nl]; dup {
						return zero, domainInvalid("/labels")
					}
					tv := strings.TrimSpace(val)
					vr := utf8.RuneCountInString(tv)
					if vr < 1 || vr > maxSpaceFolderName || !utf8.ValidString(tv) || strings.ContainsRune(tv, 0) {
						return zero, domainInvalid("/labels")
					}
					normLabels[nl] = tv
				}
				parsed.labels = normLabels
			}
			if in.Slug != nil && (len(*in.Slug) > maxContentSlug || !contentSlugPattern.MatchString(*in.Slug)) {
				return zero, domainInvalid("/slug")
			}
			parsed.slug = in.Slug
			if in.ParentNodeID != nil && !idPattern.MatchString(*in.ParentNodeID) {
				return zero, domainInvalid("/parentNodeId")
			}
			parsed.parentID = in.ParentNodeID
			if in.Position != nil && *in.Position < 1 {
				return zero, domainInvalid("/position")
			}
			parsed.position = in.Position
		}

		if err := validateTargetParentTx(d, in.SpaceID, "", "folder", parsed.parentID, 1); err != nil {
			return zero, err
		}
		siblings, err := listSiblingNodesTx(d.Context(), d.Tx(), in.SpaceID, parsed.parentID, "")
		if err != nil {
			return zero, err
		}
		pos := len(siblings) + 1
		if parsed.position != nil {
			if *parsed.position > len(siblings)+1 {
				return zero, domainInvalid("/position")
			}
			pos = *parsed.position
		}

		if _, err = d.Tx().Exec(d.Context(), "DELETE FROM space_folder_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3",
			d.Principal().UserID, in.SpaceID, in.IdempotencyKey); err != nil {
			return zero, err
		}
		slug, err := allocateContentSlugTx(d.Context(), d.Tx(), in.SpaceID, parsed.name, "folder", parsed.slug)
		if err != nil {
			return zero, err
		}
		if pos <= len(siblings) {
			if err = insertAndRenumberSiblingsTx(d.Context(), d.Tx(), in.SpaceID, parsed.parentID, pos); err != nil {
				return zero, err
			}
		}
		labelsJSON, err := encodeFolderLabels(parsed.labels)
		if err != nil {
			return zero, err
		}
		id := newEntityID("f")
		version := randomSecretToken()
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,labels,slug,document_id,metadata_version)
 VALUES($1,$2,'folder',$3,$4,$5,$6::jsonb,$7,NULL,$8)`, id, in.SpaceID, parsed.parentID, pos, parsed.name, string(labelsJSON), slug, version); err != nil {
			return zero, mapContentSlugWriteError(err)
		}
		row, err := scanSpaceNode(d.Tx().QueryRow(d.Context(), selectSpaceNode+" WHERE n.id=$1 AND n.space_id=$2", id, in.SpaceID))
		if err != nil {
			return zero, err
		}
		nAuth := spaceNodeAuth(sp.Project.OrganizationId, d.Principal().UserID, sp.Project.ProjectId, in.SpaceID, sp.Space.role)
		created := spaceNodeOf(row, row.parent, row.position, nAuth)
		tag := spaceNodeETag(row, nAuth)
		data, err := json.Marshal(created)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO space_folder_create_requests(principal_id,space_id,request_key,fingerprint,node_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, d.Principal().UserID, in.SpaceID, in.IdempotencyKey, fingerprint, id, data, tag); err != nil {
			return zero, err
		}
		return CreateSpaceFolderResult{Node: created, ETag: tag}, nil
	})
}

func validateSpaceCoverAssetTx(ctx context.Context, tx pgx.Tx, project string, assetID *string) error {
	if assetID == nil {
		return nil
	}
	var mediaType string
	err := tx.QueryRow(ctx, `SELECT v.media_type
		FROM assets a
		JOIN asset_versions v ON v.asset_id=a.id
		WHERE a.id=$1 AND a.project_id=$2
		  AND NOT EXISTS (
		    SELECT 1 FROM asset_cleanup_candidates c
		    WHERE c.asset_id=a.id AND c.retired_at IS NOT NULL
		  )
		ORDER BY v.version DESC LIMIT 1`, *assetID, project).Scan(&mediaType)
	if errors.Is(err, pgx.ErrNoRows) {
		return domainValidation("/coverImageAssetId", "asset_unavailable", "Referenced asset is unavailable")
	}
	if err != nil {
		return err
	}
	switch mediaType {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml":
		return nil
	default:
		return domainValidation("/coverImageAssetId", "unsupported_media_type", "Unsupported cover asset media type")
	}
}

func mapSpaceMetadataError(err error) error {
	var pgerr *pgconn.PgError
	if errors.As(err, &pgerr) {
		switch pgerr.ConstraintName {
		case "spaces_project_slug_key":
			return domainValidation("/slug", "slug_taken", "")
		case "spaces_owner_team_eligible":
			return domainInvalid("/ownerTeamId")
		case "spaces_owner_user_eligible":
			return domainInvalid("/ownerUserId")
		}
	}
	return err
}

func mapContentSlugWriteError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" &&
		slices.Contains([]string{"documents_space_slug_key", "documents_space_slug_active_key", "space_nodes_space_slug_key"}, pgErr.ConstraintName) {
		return domainValidation("/slug", "slug_taken", "")
	}
	return err
}

func validateTargetParentTx(d *DomainTx, spaceID, movingID, movingKind string, newParent *string, subtreeHeight int) error {
	if newParent == nil {
		return nil
	}
	if movingID != "" && *newParent == movingID {
		return domainInvalid("/parentNodeId")
	}
	var parentKind string
	var parentDocID *string
	err := d.Tx().QueryRow(d.Context(), "SELECT kind,document_id FROM space_nodes WHERE space_id=$1 AND id=$2", spaceID, *newParent).Scan(&parentKind, &parentDocID)
	if errors.Is(err, pgx.ErrNoRows) {
		return domainInvalid("/parentNodeId")
	}
	if err != nil {
		return err
	}
	if movingKind == "folder" && parentKind != "folder" {
		return domainInvalid("/parentNodeId")
	}
	if parentKind == "document" && parentDocID != nil {
		if err := d.advanceLock(lockLevelResource); err != nil {
			return err
		}
		doc, scanErr := scanDocument(d.Tx().QueryRow(d.Context(), selectDocument+" WHERE d.id=$1 AND d.deleted_at IS NULL FOR SHARE OF d", *parentDocID, d.Principal().UserID))
		if errors.Is(scanErr, pgx.ErrNoRows) {
			return domainInvalid("/parentNodeId")
		}
		if scanErr != nil {
			return scanErr
		}
		if doc.role() == "" || !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("read")) {
			return domainInvalid("/parentNodeId")
		}
	}
	if movingID != "" {
		cyclic, e := spaceNodeInSubtreeTx(d.Context(), d.Tx(), spaceID, movingID, *newParent)
		if e != nil {
			return e
		}
		if cyclic {
			return domainInvalid("/parentNodeId")
		}
	}
	depth, e := spaceNodeDepthTx(d.Context(), d.Tx(), spaceID, *newParent)
	if e != nil {
		return e
	}
	if depth == 0 || depth+subtreeHeight > maxSpaceTreeDepth {
		return domainInvalid("/parentNodeId")
	}
	return nil
}

func spaceNodeInSubtreeTx(ctx context.Context, tx pgx.Tx, spaceID, ancestorID, targetID string) (bool, error) {
	var found bool
	err := tx.QueryRow(ctx, `WITH RECURSIVE tree AS (
 SELECT id, parent_node_id FROM space_nodes WHERE space_id=$1 AND id=$2
 UNION ALL
 SELECT n.id, n.parent_node_id FROM space_nodes n JOIN tree t ON n.space_id=$1 AND n.id=t.parent_node_id
) SELECT EXISTS(SELECT 1 FROM tree WHERE id=$3)`, spaceID, targetID, ancestorID).Scan(&found)
	return found, err
}

func spaceNodeDepthTx(ctx context.Context, tx pgx.Tx, spaceID, nodeID string) (int, error) {
	var depth int
	err := tx.QueryRow(ctx, `WITH RECURSIVE anc AS (
 SELECT id, parent_node_id, 1 AS d FROM space_nodes WHERE space_id=$1 AND id=$2
 UNION ALL
 SELECT p.id, p.parent_node_id, anc.d+1 FROM space_nodes p JOIN anc ON p.space_id=$1 AND p.id=anc.parent_node_id
) SELECT COALESCE(MAX(d),0) FROM anc`, spaceID, nodeID).Scan(&depth)
	return depth, err
}

func listSiblingNodesTx(ctx context.Context, tx pgx.Tx, spaceID string, parentID *string, excludeID string) ([]treeSibling, error) {
	rows, err := tx.Query(ctx, `SELECT id,position FROM space_nodes
 WHERE space_id=$1 AND parent_node_id IS NOT DISTINCT FROM $2 AND ($3='' OR id<>$3)
 ORDER BY position ASC,id COLLATE "C" ASC`, spaceID, parentID, excludeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []treeSibling
	for rows.Next() {
		var sib treeSibling
		if err = rows.Scan(&sib.id, &sib.pos); err != nil {
			return nil, err
		}
		list = append(list, sib)
	}
	return list, rows.Err()
}

func insertAndRenumberSiblingsTx(ctx context.Context, tx pgx.Tx, spaceID string, parentID *string, insertPos int) error {
	siblings, err := listSiblingNodesTx(ctx, tx, spaceID, parentID, "")
	if err != nil {
		return err
	}
	moves := make([]spaceNodeMove, 0, max(0, len(siblings)-insertPos+1))
	for idx := insertPos - 1; idx < len(siblings); idx++ {
		moves = append(moves, spaceNodeMove{id: siblings[idx].id, position: idx + 2, version: randomSecretToken()})
	}
	if len(moves) == 0 {
		return nil
	}
	ids, positions, versions := make([]string, len(moves)), make([]int, len(moves)), make([]string, len(moves))
	for i, m := range moves {
		ids[i], positions[i], versions[i] = m.id, m.position, m.version
	}
	_, err = tx.Exec(ctx, `UPDATE space_nodes AS n SET position=k.position,metadata_version=k.version
 FROM unnest($1::text[],$2::int[],$3::text[]) AS k(id,position,version)
 WHERE n.space_id=$4 AND n.id=k.id`, ids, positions, versions, spaceID)
	return err
}

func allocateContentSlugTx(ctx context.Context, tx pgx.Tx, space, title, kind string, explicit *string) (string, error) {
	if explicit != nil {
		return *explicit, nil
	}
	query := "SELECT slug FROM documents WHERE space_id=$1 AND slug IS NOT NULL AND deleted_at IS NULL"
	fallback := "page"
	if kind == "folder" {
		query = "SELECT slug FROM space_nodes WHERE space_id=$1 AND kind='folder' AND slug IS NOT NULL"
		fallback = "folder"
	}
	rows, err := tx.Query(ctx, query, space)
	if err != nil {
		return "", err
	}
	values, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	return nextAvailableSlug(slugFromTitle(title, fallback), values), nil
}

func nextAvailableSlug(base string, values []string) string {
	used := make(map[string]bool, len(values))
	for _, slug := range values {
		used[slug] = true
	}
	slug := base
	for suffix := 2; used[slug]; suffix++ {
		tail := "-" + strconv.Itoa(suffix)
		slug = truncateSlug(base, maxContentSlug-len(tail)) + tail
	}
	return slug
}
