package core

import (
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// ---- Document identity read and Space tree position ----

type documentRow struct {
	slug                                            *string
	owner                                           *string
	reviewDate, expirationDate                      *time.Time
	id, project, space, version, docMode, spaceMode string
	projectArchived, spaceArchived                  bool
	memberRole, grantRole, docGrant                 string
}

// Document visibility per ADR-010: admission membership gates everything; the
// Project role applies for administrators or inherit-mode chains, Space grants
// supplement unless the Document is custom, Document direct grants always
// apply, and custom Documents keep Project administrators.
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

const selectDocument = `SELECT d.owner_user_id,d.review_date,d.expiration_date,d.id,d.project_id,d.space_id,d.metadata_version,d.permission_mode,
 s.permission_mode,(s.lifecycle='archived'),(p.lifecycle='archived'),
 COALESCE(m.role::text,''),COALESCE(g.role::text,''),COALESCE(dg.role::text,''),d.slug
 FROM documents d
 JOIN spaces s ON s.id=d.space_id JOIN projects p ON p.id=d.project_id
 LEFT JOIN project_memberships m ON m.project_id=d.project_id AND m.user_id=$2
 LEFT JOIN space_role_grants g ON g.space_id=d.space_id AND g.user_id=$2
 LEFT JOIN document_role_grants dg ON dg.document_id=d.id AND dg.user_id=$2`

func scanDocument(row pgx.Row) (documentRow, error) {
	var r documentRow
	err := row.Scan(&r.owner, &r.reviewDate, &r.expirationDate, &r.id, &r.project, &r.space, &r.version, &r.docMode,
		&r.spaceMode, &r.spaceArchived, &r.projectArchived, &r.memberRole, &r.grantRole, &r.docGrant, &r.slug)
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
	return coreapi.Document{
		OwnerUserId: owner,
		Slug:        r.slug,
		DocumentId:  r.id, ProjectId: r.project, SpaceId: r.space,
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
	b, _ := json.Marshal(d)
	return `"` + digest(version+string(b)) + `"`
}

// loadDocument resolves one Document with its full ADR-010 role inputs. The
// masked 404 covers absent, cross-Project and invisible targets; write locks
// the Document row for the membership replacement.
func (s *projectSession) loadDocument(id string, write bool) (documentRow, *projectResponse, error) {
	var zero documentRow
	if !idPattern.MatchString(id) {
		return zero, invalid("/documentId"), nil
	}
	lock := " FOR SHARE OF d"
	if write {
		lock = " FOR UPDATE OF d"
	}
	r, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+" WHERE d.id=$1"+lock, id, s.principal))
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

// documentRepresentation assembles the identity view with Space tree
// coordinates and Locale variants with their working-copy titles.
func (s *projectSession) documentRepresentation(r documentRow, organization string) (coreapi.Document, error) {
	parentNodeID := nullable.NewNullNullable[coreapi.NullableId]()
	position := 1
	var rawParent *string
	err := s.tx.QueryRow(s.ctx, "SELECT parent_node_id,position FROM space_nodes WHERE document_id=$1", r.id).Scan(&rawParent, &position)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return coreapi.Document{}, err
	}
	if rawParent != nil {
		parentNodeID = nullable.NewNullableWithValue(coreapi.NullableId(*rawParent))
	}
	ancestors := []coreapi.SpaceNodeAncestor{}
	if rawParent != nil {
		arows, err := s.tx.Query(s.ctx, `WITH RECURSIVE anc AS (
  SELECT id,parent_node_id,kind,name,slug,document_id,1 AS depth FROM space_nodes WHERE id=$1
  UNION ALL
  SELECT p.id,p.parent_node_id,p.kind,p.name,p.slug,p.document_id,anc.depth+1 FROM space_nodes p JOIN anc ON p.id=anc.parent_node_id
)
SELECT anc.id,anc.kind,COALESCE(anc.name,(SELECT w.title FROM document_working_copies w WHERE w.document_id=anc.document_id ORDER BY w.locale LIMIT 1),anc.id),COALESCE(anc.slug,(SELECT d.slug FROM documents d WHERE d.id=anc.document_id))
FROM anc ORDER BY anc.depth DESC`, *rawParent)
		if err != nil {
			return coreapi.Document{}, err
		}
		for arows.Next() {
			var a coreapi.SpaceNodeAncestor
			if err = arows.Scan(&a.NodeId, &a.Kind, &a.Title, &a.Slug); err != nil {
				arows.Close()
				return coreapi.Document{}, err
			}
			ancestors = append(ancestors, a)
		}
		err = arows.Err()
		arows.Close()
		if err != nil {
			return coreapi.Document{}, err
		}
	}
	variants := []coreapi.VariantSummary{}
	vrows, err := s.tx.Query(s.ctx, `SELECT v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.title,w.audience,w.applicable_product_version_ids
 FROM document_variants v JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE v.document_id=$1 ORDER BY v.locale`, r.id)
	if err != nil {
		return coreapi.Document{}, err
	}
	for vrows.Next() {
		var v coreapi.VariantSummary
		var approved, review *int
		var audience coreapi.Audience
		var versions []byte
		if err = vrows.Scan(&v.Locale, &v.EditorialState, &approved, &review, &v.Title, &audience, &versions); err != nil {
			vrows.Close()
			return coreapi.Document{}, err
		}
		v.Audience = &audience
		var ids coreapi.ProductVersionIds
		if err = json.Unmarshal(versions, &ids); err != nil {
			vrows.Close()
			return coreapi.Document{}, err
		}
		v.ApplicableProductVersionIds = &ids
		v.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if approved != nil {
			v.ApprovedRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*approved))
		}
		v.ReviewRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
		if review != nil {
			v.ReviewRevision = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*review))
		}
		variants = append(variants, v)
	}
	err = vrows.Err()
	vrows.Close()
	if err != nil {
		return coreapi.Document{}, err
	}
	return documentOf(r, organization, s.principal, parentNodeID, position, ancestors, variants), nil
}

// document serves getDocument (read). Owner Project/Space are resolved
// server-side; the identity itself never moves and no content is copied.
func (s *projectSession) document(id string, expectedProject string) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/documentId"), nil
	}
	var project string
	if err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1", id).Scan(&project); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	if expectedProject != "" && project != expectedProject {
		return problem("NOT_FOUND"), nil
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadDocument(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	representation, err := s.documentRepresentation(r, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: representation, etag: documentETag(representation, r.version)}, nil
}
