package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/oapi-codegen/nullable"
)

// ---- Document identity read, Space tree coordinates, creation and list ----

type documentRow struct {
	slug                                            *string
	owner                                           *string
	reviewDate, expirationDate                      *time.Time
	deletedAt                                       *time.Time
	createdAt, updatedAt                            time.Time
	deletedBy, deletedFromParent                    *string
	id, project, space, version, docMode, spaceMode string
	documentKind, description                       string
	organization                                    string
	projectArchived, spaceArchived                  bool
	memberRole, grantRole, docGrant                 string
}

// Document visibility per ADR-010/ADR-039: admission membership gates
// everything; the Project role applies for administrators or inherit-mode
// chains, direct and Team Space grants supplement unless the Document is
// custom, Document direct grants always apply, and custom Documents keep
// Project administrators.
func (r documentRow) role() string {
	if r.memberRole == "" {
		return ""
	}
	applicable := ""
	if r.memberRole == "administrator" || (r.spaceMode == "inherit" && r.docMode != "custom") {
		applicable = r.memberRole
	}
	spaceGrant := ""
	if r.docMode != "custom" {
		spaceGrant = r.grantRole
	}
	return highestRole(applicable, spaceGrant, r.docGrant)
}

// documentRoleColumnsSQL is the three ADR-010/ADR-039 role inputs of
// documentRow — the Project role, the best Space grant and the Document grant —
// over `documents d` joined with `spaces s` and `document_role_grants dg`; $2
// binds the principal.
const documentRoleColumnsSQL = `COALESCE(core_project_role(d.project_id,$2),''),
 COALESCE((SELECT CASE max(core_role_rank(role_name))
   WHEN 4 THEN 'administrator'
   WHEN 3 THEN 'reviewer'
   WHEN 2 THEN 'editor'
   WHEN 1 THEN 'viewer'
 END FROM (
   SELECT g.role::text AS role_name FROM space_role_grants g WHERE g.space_id=d.space_id AND g.user_id=$2
   UNION ALL
   SELECT tg.role::text AS role_name FROM space_team_role_grants tg
     JOIN team_memberships tm ON tm.team_id=tg.team_id
    WHERE tg.space_id=d.space_id AND tm.user_id=$2
 ) sg),''),
 COALESCE(dg.role::text,'')`

const selectDocument = `SELECT d.owner_user_id,d.review_date,d.expiration_date,d.id,d.project_id,d.space_id,d.metadata_version,d.permission_mode,
 s.permission_mode,(s.lifecycle='archived'),(p.lifecycle='archived'),
 ` + documentRoleColumnsSQL + `,d.slug,d.deleted_at,d.deleted_by,d.deleted_from_parent_node_id,d.created_at,d.updated_at,p.organization_id,d.document_kind,d.description
 FROM documents d
 JOIN spaces s ON s.id=d.space_id JOIN projects p ON p.id=d.project_id
 LEFT JOIN document_role_grants dg ON dg.document_id=d.id AND dg.user_id=$2`

func scanDocument(row pgx.Row) (documentRow, error) {
	var r documentRow
	err := row.Scan(&r.owner, &r.reviewDate, &r.expirationDate, &r.id, &r.project, &r.space, &r.version, &r.docMode,
		&r.spaceMode, &r.spaceArchived, &r.projectArchived, &r.memberRole, &r.grantRole, &r.docGrant, &r.slug,
		&r.deletedAt, &r.deletedBy, &r.deletedFromParent, &r.createdAt, &r.updatedAt, &r.organization, &r.documentKind, &r.description)
	if r.documentKind == "" {
		r.documentKind = "kdoc"
	}
	return r, err
}

func documentOf(r documentRow, organization, principal string, parentNodeID nullable.Nullable[coreapi.NullableId], position int, ancestorPath []coreapi.SpaceNodeAncestor, variants []coreapi.VariantSummary) coreapi.Document {
	owner := nullable.NewNullNullable[coreapi.NullableId]()
	if r.owner != nil {
		owner = nullable.NewNullableWithValue(coreapi.NullableId(*r.owner))
	}
	spaceLifecycle := coreapi.Lifecycle("active")
	if r.spaceArchived {
		spaceLifecycle = coreapi.Lifecycle("archived")
	}
	if ancestorPath == nil {
		ancestorPath = []coreapi.SpaceNodeAncestor{}
	}
	createdAt := r.createdAt.UTC()
	updatedAt := r.updatedAt.UTC()
	totalUnresolved := 0
	for _, variant := range variants {
		if variant.UnresolvedAnnotationCount != nil {
			totalUnresolved += *variant.UnresolvedAnnotationCount
		}
	}
	docKind := coreapi.DocumentKind(r.documentKind)
	if docKind == "" {
		docKind = coreapi.Kdoc
	}
	desc := r.description
	return coreapi.Document{
		TotalUnresolvedAnnotationCount: &totalUnresolved,
		OwnerUserId:                    owner,
		Slug:                           r.slug,
		DocumentKind:                   &docKind,
		Description:                    &desc,
		CreatedAt:                      &createdAt,
		UpdatedAt:                      &updatedAt,
		DocumentId:                     r.id, ProjectId: r.project, SpaceId: r.space,
		SpaceLifecycle: &spaceLifecycle,
		ParentNodeId:   parentNodeID,
		Position:       position,
		AncestorPath:   ancestorPath,
		Variants:       variants,
		Authorization: coreapi.AuthorizationContext{
			PrincipalId: principal, OrganizationId: organization, ProjectId: r.project,
			SpaceId: nullable.NewNullableWithValue(r.space),
			Role:    coreapi.AuthorizationContextRole(r.role()),
		},
	}
}

func documentETag(d coreapi.Document, version string) string {
	stable := d
	stable.TotalUnresolvedAnnotationCount = nil
	if d.Variants != nil {
		variants := make([]coreapi.VariantSummary, len(d.Variants))
		copy(variants, d.Variants)
		for i := range variants {
			variants[i].AssignedReviewerDisplayName = nil
			variants[i].UnresolvedAnnotationCount = nil
		}
		stable.Variants = variants
	}
	if d.File != nil {
		fileCopy := *d.File
		fileCopy.AssignedReviewerDisplayName = nil
		stable.File = &fileCopy
	}
	if d.Board != nil {
		board := *d.Board
		board.AssignedReviewerDisplayName = nullable.NewNullNullable[string]()
		stable.Board = &board
	}
	return `"` + etagFromJSON(version, stable) + `"`
}

// loadDocument resolves one active Document with its full ADR-010/ADR-039 role
// inputs. The masked 404 covers absent, trashed, cross-Project and invisible targets.
func (s *projectSession) loadDocument(id string, write bool) (documentRow, *projectResponse, error) {
	return s.loadDocumentFiltered(id, write, true)
}

// loadDocumentIncludingTrashed resolves one Document regardless of trash status.
func (s *projectSession) loadDocumentIncludingTrashed(id string, write bool) (documentRow, *projectResponse, error) {
	return s.loadDocumentFiltered(id, write, false)
}

func (s *projectSession) loadDocumentFiltered(id string, write, activeOnly bool) (documentRow, *projectResponse, error) {
	var zero documentRow
	if !idPattern.MatchString(id) {
		return zero, invalid("/documentId"), nil
	}
	if err := s.locks.advance(lockLevelResource); err != nil {
		return zero, nil, err
	}
	lock := " FOR SHARE OF d"
	if write {
		lock = " FOR UPDATE OF d"
	}
	where := " WHERE d.id=$1"
	if activeOnly {
		where += " AND d.deleted_at IS NULL"
	}
	r, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+where+lock, id, s.principal))
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	if r.role() == "" {
		return zero, problem("NOT_FOUND"), nil
	}
	return r, nil, nil
}

// documentRepresentation assembles the identity view with permission-masked
// Space tree coordinates and Locale variants with their working-copy titles.
// It is the single-Document form and issues two statements whatever the Space
// holds: one placement lookup and one variant lookup. Lists use
// documentRepresentationsWithPlacements instead.
func (s *projectSession) documentRepresentation(r documentRow, organization string) (coreapi.Document, error) {
	input, err := s.documentPlacementInput(r)
	if err != nil {
		return coreapi.Document{}, err
	}
	var trailDocs []string
	if input != nil {
		trailDocs = input.trailDocs
	}
	variants, variantsByDoc, deleted, err := s.documentDetailVariants(r.id, trailDocs, organization)
	if err != nil {
		return coreapi.Document{}, err
	}
	if variants == nil {
		variants = []coreapi.VariantSummary{}
	}
	parentNodeID := nullable.NewNullNullable[coreapi.NullableId]()
	position := 1
	ancestors := []coreapi.SpaceNodeAncestor{}
	if input != nil {
		for docID, trailVariants := range variantsByDoc {
			if meta, ok := input.visibleDocs[docID]; ok {
				meta.variants = trailVariants
				input.visibleDocs[docID] = meta
			}
		}
		_, placements := projectVisibleSpaceTree(input.nodes, input.visibleDocs, "", s.principal, input.spaceRole, normalizeLocale(input.defaultLocale), nil)
		if placement, found := placements[r.id]; found {
			parentNodeID = nullableIDOf(placement.visibleParent)
			position = placement.position
			if placement.ancestors != nil {
				ancestors = placement.ancestors
			}
		}
	}
	doc := documentOf(r, organization, s.principal, parentNodeID, position, ancestors, variants)
	if err = applyNonKdocMetaTx(s.ctx, s.tx, []documentRow{r}, []*coreapi.Document{&doc}); err != nil {
		return coreapi.Document{}, err
	}
	if r.documentKind == "board" {
		summaries, bErr := s.loadBoardSummariesTx([]string{r.id}, organization)
		if bErr != nil {
			return coreapi.Document{}, bErr
		}
		if summary, ok := summaries[r.id]; ok {
			doc.Board = summary
		}
	}
	if len(deleted) > 0 {
		deletedCopy := append([]coreapi.DeletedDocumentVariantSummary(nil), deleted...)
		doc.DeletedVariants = &deletedCopy
	}
	return doc, nil
}

func applyVariantReviewSummary(v *coreapi.VariantSummary, assignedID *string, assignedAt *time.Time, display *string, unresolved int) {
	v.AssignedReviewerUserId = nullable.NewNullNullable[coreapi.NullableId]()
	if assignedID != nil {
		v.AssignedReviewerUserId = nullable.NewNullableWithValue(coreapi.NullableId(*assignedID))
	}
	v.AssignedReviewerDisplayName = nullable.NewNullNullable[string]()
	if assignedID != nil {
		if display != nil {
			v.AssignedReviewerDisplayName = nullable.NewNullableWithValue(*display)
		} else {
			v.AssignedReviewerDisplayName = nullable.NewNullableWithValue("已移除成员")
		}
	}
	v.AssignedAt = nullable.NewNullNullable[time.Time]()
	if assignedAt != nil {
		v.AssignedAt = nullable.NewNullableWithValue(assignedAt.UTC())
	}
	count := unresolved
	v.UnresolvedAnnotationCount = &count
}

// documentDetailVariants returns the active Locale variants of every Document
// that takes part in one Document's representation (the Document itself and the
// readable ancestors naming its path), keyed by Document, together with the
// Document's own deleted variants, in one statement. It matches
// loadDocumentVariantMaps row for row.
func (s *projectSession) documentDetailVariants(id string, trailDocs []string, organization string) ([]coreapi.VariantSummary, map[string][]coreapi.VariantSummary, []coreapi.DeletedDocumentVariantSummary, error) {
	ids := make([]string, 0, len(trailDocs)+1)
	ids = append(ids, trailDocs...)
	if !slices.Contains(ids, id) {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	rows, err := s.tx.Query(s.ctx, `SELECT kind,document_id,locale,editorial_state,approved_revision,review_revision,title,audience,has_unapproved_changes,deleted_at,deleted_by,deleted_by_name,
 assigned_reviewer_user_id,assigned_at,reviewer_display_name,unresolved_annotation_count
 FROM (
  SELECT 'active' AS kind, v.document_id, v.locale, v.editorial_state::text, v.approved_revision, v.review_revision, w.title, w.audience::text, w.has_unapproved_changes,
   NULL::timestamptz AS deleted_at, NULL::public.core_id AS deleted_by, NULL::text AS deleted_by_name,
   v.assigned_reviewer_user_id, v.assigned_at,
   (SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=v.assigned_reviewer_user_id) AS reviewer_display_name,
   (SELECT count(*)::int FROM document_annotation_threads t
    WHERE t.document_id=v.document_id AND t.locale=v.locale AND t.status='open' AND t.deleted_at IS NULL) AS unresolved_annotation_count
  FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
  WHERE v.document_id = ANY($1) AND v.deleted_at IS NULL
  UNION ALL
  SELECT 'deleted', v.document_id, v.locale, NULL, NULL, NULL, w.title, NULL, NULL, v.deleted_at, v.deleted_by,
   (SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=v.deleted_by),
   NULL::text, NULL::timestamptz, NULL::text, 0::int
  FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
  WHERE v.document_id = $3 AND v.deleted_at IS NOT NULL
 ) u ORDER BY kind, document_id COLLATE "C", deleted_at DESC NULLS LAST, locale`, ids, organization, id)
	if err != nil {
		return nil, nil, nil, err
	}
	defer rows.Close()
	variantsByDoc := make(map[string][]coreapi.VariantSummary, len(ids))
	var deleted []coreapi.DeletedDocumentVariantSummary
	for rows.Next() {
		var kind, docID string
		var v coreapi.VariantSummary
		var state, audience, deletedByName *string
		var approved, review *int
		var hasUnapproved *bool
		var deletedAt *time.Time
		var deletedBy *string
		var assignedID *string
		var assignedAt *time.Time
		var reviewerDisplay *string
		var unresolved int
		if err = rows.Scan(&kind, &docID, &v.Locale, &state, &approved, &review, &v.Title, &audience, &hasUnapproved, &deletedAt, &deletedBy, &deletedByName,
			&assignedID, &assignedAt, &reviewerDisplay, &unresolved); err != nil {
			return nil, nil, nil, err
		}
		if kind == "deleted" {
			var dv coreapi.DeletedDocumentVariantSummary
			dv.Locale = v.Locale
			dv.Title = v.Title
			if deletedAt != nil && deletedBy != nil {
				dv.DeletedAt = *deletedAt
				dv.DeletedBy = coreapi.Id(*deletedBy)
			}
			if deletedByName != nil {
				dv.DeletedByName = nullable.NewNullableWithValue(*deletedByName)
			} else {
				dv.DeletedByName = nullable.NewNullNullable[string]()
			}
			deleted = append(deleted, dv)
			continue
		}
		v.EditorialState = coreapi.VariantSummaryEditorialState(*state)
		v.Audience = (*coreapi.Audience)(audience)
		v.HasUnapprovedChanges = hasUnapproved
		v.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if approved != nil {
			v.ApprovedRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approved))
		}
		v.ReviewRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if review != nil {
			v.ReviewRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*review))
		}
		applyVariantReviewSummary(&v, assignedID, assignedAt, reviewerDisplay, unresolved)
		variantsByDoc[docID] = append(variantsByDoc[docID], v)
	}
	if err = rows.Err(); err != nil {
		return nil, nil, nil, err
	}
	return variantsByDoc[id], variantsByDoc, deleted, nil
}

func (s *projectSession) loadDocumentVariantMaps(docIDs []string, organization string) (map[string][]coreapi.VariantSummary, map[string][]coreapi.DeletedDocumentVariantSummary, error) {
	variantsByDoc := make(map[string][]coreapi.VariantSummary, len(docIDs))
	deletedByDoc := make(map[string][]coreapi.DeletedDocumentVariantSummary)
	if len(docIDs) == 0 {
		return variantsByDoc, deletedByDoc, nil
	}

	// has_unapproved_changes is the 0007 projection of the WorkingCopy against
	// its approved Revision; reading it avoids detoasting both bodies per row.
	vrows, err := s.tx.Query(s.ctx, `SELECT v.document_id,v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.title,w.audience,w.has_unapproved_changes,
 v.assigned_reviewer_user_id,v.assigned_at,
 (SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN users u ON u.id=om.user_id
  WHERE om.organization_id=$2 AND om.user_id=v.assigned_reviewer_user_id),
 (SELECT count(*)::int FROM document_annotation_threads t
  WHERE t.document_id=v.document_id AND t.locale=v.locale AND t.status='open' AND t.deleted_at IS NULL)
 FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id = ANY($1) AND v.deleted_at IS NULL ORDER BY v.document_id COLLATE "C", v.locale`, docIDs, organization)
	if err != nil {
		return nil, nil, err
	}
	for vrows.Next() {
		var docID string
		var v coreapi.VariantSummary
		var approved, review *int
		var audience coreapi.Audience
		var hasUnapproved bool
		var assignedID *string
		var assignedAt *time.Time
		var reviewerDisplay *string
		var unresolved int
		if err = vrows.Scan(&docID, &v.Locale, &v.EditorialState, &approved, &review, &v.Title, &audience, &hasUnapproved,
			&assignedID, &assignedAt, &reviewerDisplay, &unresolved); err != nil {
			vrows.Close()
			return nil, nil, err
		}
		v.Audience = &audience
		v.HasUnapprovedChanges = &hasUnapproved
		v.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if approved != nil {
			v.ApprovedRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approved))
		}
		v.ReviewRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if review != nil {
			v.ReviewRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*review))
		}
		applyVariantReviewSummary(&v, assignedID, assignedAt, reviewerDisplay, unresolved)
		variantsByDoc[docID] = append(variantsByDoc[docID], v)
	}
	err = vrows.Err()
	vrows.Close()
	if err != nil {
		return nil, nil, err
	}

	drows, err := s.tx.Query(s.ctx, `SELECT v.document_id,v.locale,w.title,v.deleted_at,v.deleted_by,
 (SELECT NULLIF(btrim(u.display_name),'')
    FROM organization_memberships om
    JOIN users u ON u.id=om.user_id
   WHERE om.organization_id=$2 AND om.user_id=v.deleted_by)
 FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id = ANY($1) AND v.deleted_at IS NOT NULL
 ORDER BY v.document_id COLLATE "C", v.deleted_at DESC, v.locale COLLATE "C" ASC`, docIDs, organization)
	if err != nil {
		return nil, nil, err
	}
	for drows.Next() {
		var docID string
		var dv coreapi.DeletedDocumentVariantSummary
		var deletedByName *string
		if err = drows.Scan(&docID, &dv.Locale, &dv.Title, &dv.DeletedAt, &dv.DeletedBy, &deletedByName); err != nil {
			drows.Close()
			return nil, nil, err
		}
		if deletedByName != nil {
			dv.DeletedByName = nullable.NewNullableWithValue(*deletedByName)
		} else {
			dv.DeletedByName = nullable.NewNullNullable[string]()
		}
		deletedByDoc[docID] = append(deletedByDoc[docID], dv)
	}
	err = drows.Err()
	drows.Close()
	if err != nil {
		return nil, nil, err
	}
	return variantsByDoc, deletedByDoc, nil
}

func (s *projectSession) documentRepresentations(rows []documentRow, organization string) ([]coreapi.Document, error) {
	return s.documentRepresentationsWithPlacements(rows, organization, nil)
}

func (s *projectSession) documentRepresentationsWithPlacements(rows []documentRow, organization string, placementCache map[string]map[string]projectedTreePlacement) ([]coreapi.Document, error) {
	if len(rows) == 0 {
		return []coreapi.Document{}, nil
	}
	docIDs := make([]string, len(rows))
	for i, r := range rows {
		docIDs[i] = r.id
	}
	variantsByDoc, deletedByDoc, err := s.loadDocumentVariantMaps(docIDs, organization)
	if err != nil {
		return nil, err
	}
	if placementCache == nil {
		placementCache = make(map[string]map[string]projectedTreePlacement)
	}
	// One batched lookup for every Space not resolved yet keeps a list page at a
	// constant number of statements regardless of how many Spaces it spans.
	var unresolved []string
	for _, r := range rows {
		if _, resolved := placementCache[r.space]; !resolved {
			placementCache[r.space] = nil
			unresolved = append(unresolved, r.space)
		}
	}
	if len(unresolved) > 0 {
		placements, err := s.loadSpaceTreePlacementsForSpaces(unresolved, organization)
		if err != nil {
			return nil, err
		}
		for space, byDocument := range placements {
			placementCache[space] = byDocument
		}
	}
	items := make([]coreapi.Document, 0, len(rows))
	for _, r := range rows {
		placements := placementCache[r.space]
		parentNodeID := nullable.NewNullNullable[coreapi.NullableId]()
		position := 1
		ancestors := []coreapi.SpaceNodeAncestor{}
		if placement, ok := placements[r.id]; ok {
			parentNodeID = nullableIDOf(placement.visibleParent)
			position = placement.position
			if placement.ancestors != nil {
				ancestors = placement.ancestors
			}
		}
		variants := variantsByDoc[r.id]
		if variants == nil {
			variants = []coreapi.VariantSummary{}
		}
		doc := documentOf(r, organization, s.principal, parentNodeID, position, ancestors, variants)
		if deleted := deletedByDoc[r.id]; len(deleted) > 0 {
			deletedCopy := append([]coreapi.DeletedDocumentVariantSummary(nil), deleted...)
			doc.DeletedVariants = &deletedCopy
		}
		items = append(items, doc)
	}
	ptrs := make([]*coreapi.Document, len(items))
	for i := range items {
		ptrs[i] = &items[i]
	}
	if err = applyNonKdocMetaTx(s.ctx, s.tx, rows, ptrs); err != nil {
		return nil, err
	}
	var boardIDs []string
	for _, r := range rows {
		if r.documentKind == "board" {
			boardIDs = append(boardIDs, r.id)
		}
	}
	if len(boardIDs) > 0 {
		summaries, bErr := s.loadBoardSummariesTx(boardIDs, organization)
		if bErr != nil {
			return nil, bErr
		}
		for i, r := range rows {
			if summary, ok := summaries[r.id]; ok {
				items[i].Board = summary
			}
		}
	}
	return items, nil
}

// document serves getDocument (read). Owner Project/Space are resolved
// server-side; the identity itself never moves and no content is copied.
// The handler issues five statements whatever the Space holds: the Organization
// row together with the Project and Organization the Document belongs to, the
// Project scope, the Document row, the tree placement and the Locale variants.
func (s *projectSession) document(id string, expectedProject string) (*projectResponse, error) {
	// Organization, Project, then the Document row.
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		id,
		"",
		expectedProject,
		AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := scope.OpenDocument(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	representation, err := s.documentRepresentation(r, scope.Project.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: representation, etag: documentETag(representation, r.version)}, nil
}

// Compiled into the binary from the formal schema by the checked generator;
// no runtime cwd dependency or privately maintained body format.
var documentValidator = kdoc.NewFormal()

type documentInput struct {
	locale, title, audience string
	owner, parentNodeID     *string
	position                *int
	body                    any
}

func (s *projectSession) documentInput(project, space string) (documentInput, *projectResponse, error) {
	var in documentInput
	body := s.wire.body
	for k := range body {
		if !slices.Contains([]string{"locale", "title", "audience", "ownerUserId", "body", "parentNodeId", "position", "slug"}, k) {
			return in, invalid(""), nil
		}
	}
	in.locale, in.title, in.audience = field(body, "locale"), field(body, "title"), field(body, "audience")
	if !localePattern.MatchString(in.locale) {
		return in, invalid("/locale"), nil
	}
	if in.title == "" {
		return in, invalid("/title"), nil
	}
	if !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, in.audience) {
		return in, invalid("/audience"), nil
	}
	if raw, ok := body["ownerUserId"]; ok && string(raw) != "null" {
		owner := field(body, "ownerUserId")
		if !idPattern.MatchString(owner) {
			return in, invalid("/ownerUserId"), nil
		}
		exists, err := s.projectMemberExists(project, owner)
		if err != nil {
			return in, nil, err
		}
		if !exists {
			return in, invalid("/ownerUserId"), nil
		}
		in.owner = &owner
	}
	parentID, reject := parseOptionalParentNodeID(body["parentNodeId"])
	if reject != nil {
		return in, reject, nil
	}
	if reject, err := s.validateTargetParent(space, "", "document", parentID, 1); reject != nil || err != nil {
		return in, reject, err
	}
	in.parentNodeID = parentID
	if rawPos, hasPos := body["position"]; hasPos {
		pos, posReject := parseSpacePosition(rawPos)
		if posReject != nil {
			return in, posReject, nil
		}
		in.position = &pos
	}
	if json.Unmarshal(body["body"], &in.body) != nil {
		return in, invalid("/body"), nil
	}
	if !s.validKDocForWrite(in.body) {
		return in, invalid("/body"), nil
	}
	if reject, err := s.validateInlineDocumentTargets(project, in.body, "/body"); reject != nil || err != nil {
		return in, reject, err
	}
	if reject, err := s.validateSnippetRefs(project, in.locale, in.body); reject != nil || err != nil {
		return in, reject, err
	}
	return in, nil, nil
}

func (s *projectSession) createDocument(space string) (*projectResponse, error) {
	project, reject, err := s.spaceProject(space)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	owner, reject, err := s.loadSpace(space, project, true)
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
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint, id, storedETag string
	var data []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,document_id,response_body,response_etag FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, space, key).Scan(&storedFingerprint, &id, &data, &storedETag)
	if err == nil {
		// Replays preserve the original selection, even if the Project default or
		// referenced metadata changed. Reauthorize the created identity as well.
		r, reject, e := s.loadDocument(id, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(data, &original); err != nil {
			return nil, err
		}
		now := documentOf(r, p.OrganizationId, s.principal, original.ParentNodeId, original.Position, original.AncestorPath, original.Variants)
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = documentETag(original, r.version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	in, reject, err := s.documentInput(project, space)
	if reject != nil || err != nil {
		return reject, err
	}
	explicit, reject := requestedContentSlug(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	siblings, err := s.listSiblingNodes(space, in.parentNodeID, "")
	if err != nil {
		return nil, err
	}
	pos := len(siblings) + 1
	if in.position != nil {
		if *in.position > len(siblings)+1 {
			return invalid("/position"), nil
		}
		pos = *in.position
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3", s.principal, space, key); err != nil {
		return nil, err
	}
	slug, err := s.allocateContentSlug(space, in.title, "document", explicit)
	if err != nil {
		return nil, err
	}
	id = newEntityID("d")
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug) VALUES($1,$2,$3,$4,$5,$6)`, id, project, space, in.owner, version, slug); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, id, in.locale); err != nil {
		return nil, err
	}
	body, err := json.Marshal(in.body)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,$2,$3,$4,$5,$6)`, id, in.locale, randomSecretToken(), in.title, in.audience, body); err != nil {
		return nil, err
	}
	if pos <= len(siblings) {
		if err = s.insertAndRenumberSiblings(space, in.parentNodeID, pos); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES($1,$2,'document',$3,$4,$1,$5)`, id, space, in.parentNodeID, pos, randomSecretToken()); err != nil {
		return nil, err
	}
	r, reject, err := s.loadDocument(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created, err := s.documentRepresentation(r, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	response := &projectResponse{status: 201, body: created, etag: documentETag(created, version)}
	data, err = json.Marshal(created)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO document_create_requests(principal_id,space_id,request_key,fingerprint,document_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, space, key, fingerprint, id, data, response.etag)
	return response, err
}

func (s *projectSession) listDocuments(id string, q url.Values, spaceRoute bool) (*projectResponse, error) {
	project, space := id, q.Get("spaceId")
	if spaceRoute {
		space = id
		var reject *projectResponse
		var err error
		project, reject, err = s.spaceProject(space)
		if reject != nil || err != nil {
			return reject, err
		}
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, present := q["spaceId"]; present && !idPattern.MatchString(space) {
		return invalid("/spaceId"), nil
	}
	if space != "" {
		if _, reject, err = s.loadSpace(space, project, false); reject != nil || err != nil {
			return reject, err
		}
	}
	subtreeRoot := q.Get("subtreeRootNodeId")
	rawKeyword := q.Get("q")
	if !utf8.ValidString(rawKeyword) || utf8.RuneCountInString(rawKeyword) > 160 || strings.ContainsRune(rawKeyword, 0) {
		return invalid("/q"), nil
	}
	keyword := strings.TrimSpace(rawKeyword)
	_, hasCursor := q["cursor"]
	// On a continuation, the saved scope decides validity. A changed filter
	// must give the same INVALID_CURSOR even if the subtree root does not exist
	// or points to an unreadable restricted document.
	if _, present := q["subtreeRootNodeId"]; present && !hasCursor {
		if space == "" || !idPattern.MatchString(subtreeRoot) {
			return invalid("/subtreeRootNodeId"), nil
		}
		var nodeKind string
		var nodeDocID *string
		err = s.tx.QueryRow(s.ctx, "SELECT kind,document_id FROM space_nodes WHERE id=$1 AND space_id=$2", subtreeRoot, space).Scan(&nodeKind, &nodeDocID)
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("/subtreeRootNodeId"), nil
		}
		if err != nil {
			return nil, err
		}
		if nodeKind == "document" && nodeDocID != nil {
			doc, docReject, e := s.loadDocument(*nodeDocID, false)
			if e != nil {
				return nil, e
			}
			if docReject != nil || !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("read")) {
				return invalid("/subtreeRootNodeId"), nil
			}
		}
	}
	limit := 50
	if raw, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	// loadProject holds the Organization generation lock through commit. ACL
	// and mode changes cannot race a page or a new snapshot in this transaction.
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	editorialState := q.Get("editorialState")
	if q.Has("editorialState") && editorialState != "draft" && editorialState != "in_review" && editorialState != "approved" {
		return invalid("/editorialState"), nil
	}
	audience := q.Get("audience")
	if q.Has("audience") {
		switch audience {
		case "Customer", "Partner", "Internal", "Public", "Private":
		default:
			return invalid("/audience"), nil
		}
	}
	locale := ""
	if q.Has("locale") {
		rawLoc := q.Get("locale")
		if !localePattern.MatchString(rawLoc) {
			return invalid("/locale"), nil
		}
		locale = normalizeLocale(rawLoc)
	}
	ownerUserID := q.Get("ownerUserId")
	if q.Has("ownerUserId") && ownerUserID != "unassigned" && !idPattern.MatchString(ownerUserID) {
		return invalid("/ownerUserId"), nil
	}
	assignedReviewerFilter := ""
	assignedReviewerDigest := ""
	if q.Has("assignedReviewerUserId") {
		rawAssigned := q.Get("assignedReviewerUserId")
		switch {
		case rawAssigned == "unassigned":
			assignedReviewerFilter = "unassigned"
			assignedReviewerDigest = "unassigned"
		case rawAssigned == "me":
			assignedReviewerFilter = s.principal
			assignedReviewerDigest = "user:" + s.principal
		case idPattern.MatchString(rawAssigned):
			assignedReviewerFilter = rawAssigned
			assignedReviewerDigest = "user:" + rawAssigned
		default:
			return invalid("/assignedReviewerUserId"), nil
		}
	}
	hasOpenAnnotationsPresent := q.Has("hasOpenAnnotations")
	hasOpenAnnotations := false
	if hasOpenAnnotationsPresent {
		switch q.Get("hasOpenAnnotations") {
		case "true":
			hasOpenAnnotations = true
		case "false":
			hasOpenAnnotations = false
		default:
			return invalid("/hasOpenAnnotations"), nil
		}
	}
	sortBy := "id"
	if q.Has("sort") {
		switch q.Get("sort") {
		case "id", "updated_at", "created_at":
			sortBy = q.Get("sort")
		default:
			return invalid("/sort"), nil
		}
	}
	orderDir := "asc"
	if q.Has("order") {
		switch q.Get("order") {
		case "asc", "desc":
			orderDir = q.Get("order")
		default:
			return invalid("/order"), nil
		}
	}

	filterDigest := keysetFilterDigest("doc-list",
		strconv.FormatBool(spaceRoute), project, space,
		strconv.FormatBool(q.Has("spaceId")), q.Get("spaceId"),
		strconv.FormatBool(q.Has("subtreeRootNodeId")), subtreeRoot,
		strconv.FormatBool(q.Has("q")), keyword,
		strconv.FormatBool(q.Has("editorialState")), editorialState,
		strconv.FormatBool(q.Has("audience")), audience,
		strconv.FormatBool(q.Has("locale")), locale,
		strconv.FormatBool(q.Has("ownerUserId")), ownerUserID,
		strconv.FormatBool(q.Has("assignedReviewerUserId")), assignedReviewerDigest,
		strconv.FormatBool(hasOpenAnnotationsPresent), strconv.FormatBool(hasOpenAnnotations),
		sortBy, orderDir,
	)

	expectedKeys := 1
	if sortBy != "id" {
		expectedKeys = 2
	}
	var cursorKeys []string
	var cursorTS time.Time
	if cursor, ok := q["cursor"]; ok {
		keys, cursorReject := s.decodeKeysetCursor(cursor[0], "document-list", project, generation, limit, filterDigest, expectedKeys)
		if cursorReject != nil {
			return cursorReject, nil
		}
		if expectedKeys == 2 {
			parsed, parseErr := time.Parse(time.RFC3339Nano, keys[0])
			if parseErr != nil {
				return problem("INVALID_CURSOR"), nil
			}
			cursorTS = parsed
		}
		cursorKeys = keys
	}

	isAdmin := p.Authorization.Role == coreapi.AuthorizationContextRoleAdministrator
	accessPred := readableDocumentPredicateSQL(isAdmin, "$2")
	cteSQL := `WITH RECURSIVE sub AS (
	  SELECT id,document_id FROM space_nodes WHERE $4<>'' AND space_id=$3 AND id=$4
	  UNION ALL
	  SELECT n.id,n.document_id FROM space_nodes n JOIN sub ON n.parent_node_id=sub.id WHERE n.space_id=$3
	) `
	whereSQL := ` WHERE d.project_id=$1 AND d.deleted_at IS NULL AND ` + accessPred + `
	  AND ($3='' OR d.space_id=$3)
	  AND ($4='' OR d.id IN (SELECT document_id FROM sub WHERE document_id IS NOT NULL))
	  AND ($5='' OR strpos(lower(d.id),lower($5))>0
	    OR strpos(lower(d.description),lower($5))>0
	    OR EXISTS(
	      SELECT 1 FROM document_working_copies w
	      JOIN document_variants v ON v.document_id=w.document_id AND v.locale=w.locale
	      WHERE w.document_id=d.id AND v.deleted_at IS NULL
	      AND strpos(lower(w.title),lower($5))>0)
	    OR EXISTS(
	      SELECT 1 FROM document_file_states fs
	      LEFT JOIN document_file_versions fv ON fv.document_id=fs.document_id AND fv.version=fs.current_version
	      WHERE fs.document_id=d.id
	      AND (strpos(lower(fs.title),lower($5))>0 OR strpos(lower(coalesce(fv.original_filename,'')),lower($5))>0))
	    OR EXISTS(
	      SELECT 1 FROM document_board_states bs
	      WHERE bs.document_id=d.id AND strpos(lower(bs.title),lower($5))>0))
	  AND ($6='' OR EXISTS(SELECT 1 FROM document_variants v WHERE v.document_id=d.id AND v.deleted_at IS NULL AND v.editorial_state::text=$6)
	    OR EXISTS(SELECT 1 FROM document_file_states fs WHERE fs.document_id=d.id AND fs.editorial_state::text=$6)
	    OR EXISTS(SELECT 1 FROM document_board_states bs WHERE bs.document_id=d.id AND bs.editorial_state::text=$6))
	  AND ($7='' OR EXISTS(SELECT 1 FROM document_working_copies w JOIN document_variants v ON v.document_id=w.document_id AND v.locale=w.locale WHERE w.document_id=d.id AND v.deleted_at IS NULL AND w.audience::text=$7))
	  AND ($9='' OR ($9='unassigned' AND d.owner_user_id IS NULL) OR ($9<>'unassigned' AND d.owner_user_id=$9))
	  AND (($8='' AND $10='' AND NOT $11) OR EXISTS(
	    SELECT 1 FROM document_variants v
	    WHERE v.document_id=d.id AND v.deleted_at IS NULL
	      AND ($8='' OR lower(v.locale)=lower($8))
	      AND ($10='' OR (
	        ($10='unassigned' AND v.editorial_state='in_review' AND v.assigned_reviewer_user_id IS NULL)
	        OR ($10<>'unassigned' AND v.assigned_reviewer_user_id=$10::public.core_id)
	      ))
	      AND (NOT $11 OR (
	        ($12 AND EXISTS(SELECT 1 FROM document_annotation_threads t WHERE t.document_id=v.document_id AND t.locale=v.locale AND t.status='open' AND t.deleted_at IS NULL))
	        OR (NOT $12 AND NOT EXISTS(SELECT 1 FROM document_annotation_threads t WHERE t.document_id=v.document_id AND t.locale=v.locale AND t.status='open' AND t.deleted_at IS NULL))
	      ))
	  )`
	if assignedReviewerFilter != "" && locale == "" && !hasOpenAnnotationsPresent {
		whereSQL += ` OR EXISTS(
	    SELECT 1 FROM document_file_states fs
	    WHERE fs.document_id=d.id
	      AND (
	        ($10='unassigned' AND fs.editorial_state='in_review' AND fs.assigned_reviewer_user_id IS NULL)
	        OR ($10<>'unassigned' AND fs.assigned_reviewer_user_id=$10::public.core_id)
	      )
	  ) OR EXISTS(
	    SELECT 1 FROM document_board_states bs
	    WHERE bs.document_id=d.id
	      AND (
	        ($10='unassigned' AND bs.editorial_state='in_review' AND bs.assigned_reviewer_user_id IS NULL)
	        OR ($10<>'unassigned' AND bs.assigned_reviewer_user_id=$10::public.core_id)
	      )
	  )`
	}
	whereSQL += `)`

	baseArgs := []any{project, s.principal, space, subtreeRoot, keyword, editorialState, audience, locale, ownerUserID, assignedReviewerFilter, hasOpenAnnotationsPresent, hasOpenAnnotations}
	var total int
	if err = s.tx.QueryRow(s.ctx, cteSQL+`SELECT COUNT(*)::int FROM documents d JOIN spaces s ON s.id=d.space_id`+whereSQL, baseArgs...).Scan(&total); err != nil {
		return nil, err
	}

	args := append([]any(nil), baseArgs...)
	cursorClause := ""
	if hasCursor {
		keyPos := len(args) + 1
		if sortBy == "id" {
			args = append(args, cursorKeys[0])
			if orderDir == "desc" {
				cursorClause = ` AND d.id COLLATE "C" < $` + strconv.Itoa(keyPos) + ` COLLATE "C"`
			} else {
				cursorClause = ` AND d.id COLLATE "C" > $` + strconv.Itoa(keyPos) + ` COLLATE "C"`
			}
		} else {
			col := "d.updated_at"
			if sortBy == "created_at" {
				col = "d.created_at"
			}
			args = append(args, cursorTS, cursorKeys[1])
			nextPos := strconv.Itoa(keyPos + 1)
			if orderDir == "desc" {
				cursorClause = ` AND (` + col + `, d.id COLLATE "C") < ($` + strconv.Itoa(keyPos) + `, $` + nextPos + ` COLLATE "C")`
			} else {
				cursorClause = ` AND (` + col + `, d.id COLLATE "C") > ($` + strconv.Itoa(keyPos) + `, $` + nextPos + ` COLLATE "C")`
			}
		}
	}
	orderSQL := ` ORDER BY d.id COLLATE "C" ASC`
	switch {
	case sortBy == "id" && orderDir == "desc":
		orderSQL = ` ORDER BY d.id COLLATE "C" DESC`
	case sortBy == "updated_at" && orderDir == "desc":
		orderSQL = ` ORDER BY d.updated_at DESC, d.id COLLATE "C" DESC`
	case sortBy == "updated_at":
		orderSQL = ` ORDER BY d.updated_at ASC, d.id COLLATE "C" ASC`
	case sortBy == "created_at" && orderDir == "desc":
		orderSQL = ` ORDER BY d.created_at DESC, d.id COLLATE "C" DESC`
	case sortBy == "created_at":
		orderSQL = ` ORDER BY d.created_at ASC, d.id COLLATE "C" ASC`
	}
	limitParam := "$" + strconv.Itoa(len(args)+1)
	args = append(args, limit+1)

	rows, e := s.tx.Query(s.ctx, cteSQL+selectDocument+whereSQL+cursorClause+orderSQL+` LIMIT `+limitParam+` FOR SHARE OF d,s`, args...)
	if e != nil {
		return nil, e
	}
	visible := []documentRow{}
	for rows.Next() {
		r, se := scanDocument(rows)
		if se != nil {
			rows.Close()
			return nil, se
		}
		if slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
			visible = append(visible, r)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(visible) > limit
	if hasMore {
		visible = visible[:limit]
	}
	items, err := s.documentRepresentations(visible, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	result := coreapi.DocumentList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(visible) > 0 {
		lastRow := visible[len(visible)-1]
		if sortBy == "updated_at" {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("document-list", project, generation, limit, filterDigest, lastRow.updatedAt.UTC().Format(time.RFC3339Nano), lastRow.id))
		} else if sortBy == "created_at" {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("document-list", project, generation, limit, filterDigest, lastRow.createdAt.UTC().Format(time.RFC3339Nano), lastRow.id))
		} else {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("document-list", project, generation, limit, filterDigest, lastRow.id))
		}
	}
	return &projectResponse{status: 200, body: result}, nil
}
