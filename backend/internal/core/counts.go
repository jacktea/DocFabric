package core

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	projectCountsOp      = "project-counts-get"
	organizationCountsOp = "organization-counts-get"
)

// readableDocumentPredicateSQL returns a SQL WHERE clause (over `documents d`
// joined with `spaces s`) enforcing the exact ADR-010/ADR-039 read admission
// rules of documentRow.role() when the caller already passed Project membership.
func readableDocumentPredicateSQL(isProjectAdmin bool, principalParam string) string {
	if isProjectAdmin {
		return principalParam + `::text IS NOT NULL`
	}
	return `((s.permission_mode = 'inherit' AND d.permission_mode <> 'custom')
		OR (d.permission_mode <> 'custom' AND (
			EXISTS (SELECT 1 FROM space_role_grants sg WHERE sg.space_id = d.space_id AND sg.user_id = ` + principalParam + `)
			OR EXISTS (SELECT 1 FROM space_team_role_grants stg JOIN team_memberships tm ON tm.team_id = stg.team_id WHERE stg.space_id = d.space_id AND tm.user_id = ` + principalParam + `)
		))
		OR EXISTS (SELECT 1 FROM document_role_grants dg WHERE dg.document_id = d.id AND dg.user_id = ` + principalParam + `))`
}

// principalProjectRoleCTE resolves the principal's role in one Project once
// ($1 binds the Project, $2 the principal) for every statement that applies
// readableByPrincipalSQL.
const principalProjectRoleCTE = `WITH viewer AS MATERIALIZED (SELECT core_project_role($1,$2) AS project_role) `

// readableByPrincipalSQL is the exact read admission of documentRow.role()
// for the principal inside the Project bound to $1 ($2 binds the principal),
// over `documents d` joined with `spaces s`: Project membership gates
// everything, the Project administrator role applies on inherit and custom
// chains alike, and the remaining sources are readableDocumentPredicateSQL.
// Unlike readableDocumentPredicateSQL it carries no Organization-administrator
// bypass, so it matches loadDocument and permissionViewFor. It requires
// principalProjectRoleCTE and spares loading every Document of the Project.
func readableByPrincipalSQL() string {
	return `d.project_id=$1 AND (SELECT project_role FROM viewer) IS NOT NULL
   AND ((SELECT project_role FROM viewer)='administrator' OR ` + readableDocumentPredicateSQL(false, "$2") + `)`
}

// spaceRoleSourcesSQL is the set-based UNION ALL body of core_space_role over
// `spaces s` rows selected by scopeSQL. The Project role arrives through
// `project_roles` (project_id, role) so core_project_role runs once per Project
// instead of once per row; principalParam binds the principal.
func spaceRoleSourcesSQL(scopeSQL, principalParam string) string {
	return `SELECT s.id AS space_id, pr.role AS role_name
    FROM spaces s JOIN project_roles pr ON pr.project_id = s.project_id
    WHERE ` + scopeSQL + ` AND pr.role IS NOT NULL
      AND (pr.role = 'administrator' OR s.permission_mode = 'inherit')
    UNION ALL
    SELECT g.space_id, g.role::text
    FROM space_role_grants g JOIN spaces s ON s.id = g.space_id
    WHERE ` + scopeSQL + ` AND g.user_id=` + principalParam + `
    UNION ALL
    SELECT g.space_id, g.role::text
    FROM space_team_role_grants g JOIN spaces s ON s.id = g.space_id
    JOIN team_memberships tm ON tm.team_id = g.team_id
    WHERE ` + scopeSQL + ` AND tm.user_id=` + principalParam + `
      AND core_project_role(g.project_id,` + principalParam + `) IS NOT NULL`
}

// spaceRolesCTEFrom builds the MATERIALIZED CTEs every set-based Space role
// lookup shares: `project_roles` (project_id, role) and `space_roles`
// (space_id, role), the latter being core_space_role resolved for each Space of
// scopeSQL. TestP8T014KeysetIntegration pins the list against both functions.
func spaceRolesCTEFrom(projectRolesSQL, scopeSQL, principalParam string) string {
	return `WITH project_roles AS MATERIALIZED (` + projectRolesSQL + `), space_roles AS MATERIALIZED (
  SELECT x.space_id, CASE max(core_role_rank(x.role_name))
    WHEN 4 THEN 'administrator'
    WHEN 3 THEN 'reviewer'
    WHEN 2 THEN 'editor'
    WHEN 1 THEN 'viewer'
  END AS role
  FROM (` + spaceRoleSourcesSQL(scopeSQL, principalParam) + `) x
  GROUP BY x.space_id
) `
}

// spaceRolesCTE resolves the roles of every Space inside the Project bound to
// projectParam, once per request instead of once per row and per predicate.
func spaceRolesCTE(projectParam, principalParam string) string {
	return spaceRolesCTEFrom(
		`SELECT pr.id AS project_id, core_project_role(pr.id,`+principalParam+`) AS role
    FROM projects pr WHERE pr.id=`+projectParam,
		`s.project_id=`+projectParam, principalParam)
}

// spaceRolesByIDsCTE is spaceRolesCTE for an explicit Space set bound to
// spaceIDsParam; core_project_role still runs once per distinct Project.
func spaceRolesByIDsCTE(spaceIDsParam, principalParam string) string {
	return spaceRolesCTEFrom(
		`SELECT sp.project_id, core_project_role(sp.project_id,`+principalParam+`) AS role
    FROM (SELECT DISTINCT project_id FROM spaces WHERE id = ANY(`+spaceIDsParam+`)) sp`,
		`s.id = ANY(`+spaceIDsParam+`)`, principalParam)
}

// visibleSpacesSQL is the FROM/WHERE body listing the Spaces the principal may
// see inside the Project bound to projectParam/principalParam: Project
// membership plus a resolved Space role, mirroring selectSpace plus its
// non-empty role filter. Requires spaceRolesCTE with the same bindings.
func visibleSpacesSQL(projectParam, principalParam string) string {
	return `FROM spaces s LEFT JOIN space_roles sr ON sr.space_id = s.id
 WHERE s.project_id=` + projectParam + `
  AND (SELECT role FROM project_roles) IS NOT NULL
  AND COALESCE(sr.role,'') <> ''`
}

func (s *projectSession) projectCounts(id string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	isAdmin := p.Authorization.Role == coreapi.AuthorizationContextRoleAdministrator
	docAccessSQL := readableDocumentPredicateSQL(isAdmin, "$2")

	var out coreapi.ProjectCounts
	out.ProjectId = p.ProjectId
	assignedToMe, ownedByMe := 0, 0

	if err := s.tx.QueryRow(s.ctx, spaceRolesCTE("$1", "$2")+`SELECT
		(SELECT COUNT(*)::int FROM space_roles),
		(SELECT COUNT(*)::int FROM documents d JOIN spaces s ON s.id = d.space_id WHERE d.project_id = $1 AND d.deleted_at IS NULL AND `+docAccessSQL+`),
		(SELECT COUNT(*)::int FROM documents d JOIN spaces s ON s.id = d.space_id WHERE d.project_id = $1 AND d.deleted_at IS NULL AND `+docAccessSQL+` AND EXISTS (SELECT 1 FROM document_variants dv WHERE dv.document_id = d.id AND dv.deleted_at IS NULL AND dv.editorial_state = 'in_review')),
		(SELECT COUNT(*)::int FROM faqs WHERE project_id = $1 AND deleted_at IS NULL),
		(SELECT COUNT(*)::int FROM snippets WHERE project_id = $1),
		(SELECT COUNT(*)::int FROM assets WHERE project_id = $1),
		(SELECT COUNT(*)::int FROM api_definitions WHERE project_id = $1 AND deleted_at IS NULL),
		(SELECT COUNT(*)::int FROM sites WHERE project_id = $1),
		(SELECT COUNT(DISTINCT m.user_id)::int FROM (
			SELECT pm.user_id FROM project_memberships pm JOIN organization_memberships om ON om.organization_id = $3 AND om.user_id = pm.user_id WHERE pm.project_id = $1
			UNION ALL
			SELECT tm.user_id FROM project_team_role_grants tg JOIN team_memberships tm ON tm.team_id = tg.team_id WHERE tg.project_id = $1
		) m),
		(SELECT COUNT(*)::int FROM documents d JOIN spaces s ON s.id = d.space_id
		  WHERE d.project_id = $1 AND d.deleted_at IS NULL AND `+docAccessSQL+`
		    AND EXISTS (SELECT 1 FROM document_variants dv WHERE dv.document_id=d.id AND dv.deleted_at IS NULL AND dv.assigned_reviewer_user_id=$2)),
		(SELECT COUNT(*)::int FROM documents d JOIN spaces s ON s.id = d.space_id
		  WHERE d.project_id = $1 AND d.deleted_at IS NULL AND `+docAccessSQL+`
		    AND d.owner_user_id=$2)`,
		p.ProjectId, s.principal, p.OrganizationId).Scan(
		&out.Spaces,
		&out.Documents,
		&out.PendingReviewDocuments,
		&out.Faqs,
		&out.Snippets,
		&out.Assets,
		&out.ApiDefinitions,
		&out.Sites,
		&out.Members,
		&assignedToMe,
		&ownedByMe,
	); err != nil {
		return nil, err
	}
	out.AssignedToMeDocuments = &assignedToMe
	out.OwnedByMeDocuments = &ownedByMe
	return &projectResponse{status: 200, body: out}, nil
}

func (s *projectSession) organizationCounts(id string) (*projectResponse, error) {
	_, reject, err := s.organization(id)
	if reject != nil || err != nil {
		return reject, err
	}
	auth, reject, err := s.authenticate(s.wire.request)
	if reject != nil || err != nil {
		return reject, err
	}
	if auth.UserID != s.principal || derefString(auth.OrganizationScope) != derefString(s.auth.OrganizationScope) {
		return problem("UNAUTHENTICATED"), nil
	}
	if auth.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}

	var out coreapi.OrganizationCounts
	out.OrganizationId = id
	if err := s.tx.QueryRow(s.ctx, `SELECT
		(SELECT COUNT(*)::int FROM projects p WHERE p.organization_id = $1 AND core_project_role(p.id, $2) IS NOT NULL),
		(SELECT COUNT(*)::int FROM teams WHERE organization_id = $1),
		(SELECT COUNT(*)::int FROM organization_memberships WHERE organization_id = $1)`,
		id, s.principal).Scan(&out.Projects, &out.Teams, &out.Members); err != nil {
		return nil, err
	}
	var oidcEnabled bool
	err = s.tx.QueryRow(s.ctx, `SELECT enabled FROM organization_identity_providers WHERE organization_id = $1`, id).Scan(&oidcEnabled)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		out.OidcConfigured = false
		out.OidcEnabled = false
	case err != nil:
		return nil, err
	default:
		out.OidcConfigured = true
		out.OidcEnabled = oidcEnabled
	}
	return &projectResponse{status: 200, body: out}, nil
}

func (a *API) GetProjectCounts(ctx context.Context, r coreapi.GetProjectCountsRequestObject) (coreapi.GetProjectCountsResponseObject, error) {
	return a.projectOperation(ctx, projectCountsOp, r.ProjectId, r)
}

func (a *API) GetOrganizationCounts(ctx context.Context, r coreapi.GetOrganizationCountsRequestObject) (coreapi.GetOrganizationCountsResponseObject, error) {
	return a.projectOperation(ctx, organizationCountsOp, r.OrganizationId, r)
}

func (p *projectResponse) VisitGetProjectCountsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetOrganizationCountsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func toRevisionListItem(r coreapi.Revision, includeBody bool) coreapi.RevisionListItem {
	item := coreapi.RevisionListItem{
		Audience:                 r.Audience,
		DocumentId:               r.DocumentId,
		Locale:                   r.Locale,
		Revision:                 r.Revision,
		SourceWorkingCopyVersion: r.SourceWorkingCopyVersion,
		Title:                    r.Title,
	}
	if includeBody {
		body := r.Body
		item.Body = &body
	}
	return item
}

func toFaqRevisionListItem(r coreapi.FaqRevision, includeBody bool) coreapi.FaqRevisionListItem {
	item := coreapi.FaqRevisionListItem{
		Audience:                 r.Audience,
		FaqId:                    r.FaqId,
		Locale:                   r.Locale,
		Question:                 r.Question,
		Revision:                 r.Revision,
		SourceWorkingCopyVersion: r.SourceWorkingCopyVersion,
	}
	if includeBody {
		answer := r.Answer
		item.Answer = &answer
	}
	return item
}

func toSnippetRevisionListItem(r coreapi.SnippetRevision, includeBody bool) coreapi.SnippetRevisionListItem {
	item := coreapi.SnippetRevisionListItem{
		ApprovedAt: r.ApprovedAt,
		ApprovedBy: r.ApprovedBy,
		CreatedAt:  r.CreatedAt,
		Locale:     r.Locale,
		Revision:   r.Revision,
		SnippetId:  r.SnippetId,
	}
	if includeBody {
		body := r.Body
		item.Body = &body
	}
	return item
}

func toSiteListItem(site coreapi.Site, includeDraft bool) coreapi.SiteListItem {
	item := coreapi.SiteListItem{
		Authorization:        site.Authorization,
		CurrentPublicationId: site.CurrentPublicationId,
		CurrentSnapshotNo:    site.CurrentSnapshotNo,
		DefaultEntrypoint:    site.DefaultEntrypoint,
		Lifecycle:            site.Lifecycle,
		OwnerDisplayName:     site.OwnerDisplayName,
		OwnerUserId:          site.OwnerUserId,
		PrimaryEntrypoint:    site.PrimaryEntrypoint,
		ProjectId:            site.ProjectId,
		ServingReady:         site.ServingReady,
		ServingState:         site.ServingState,
		SiteId:               site.SiteId,
		Slug:                 site.Slug,
	}
	if includeDraft {
		draft := site.Draft
		item.Draft = &draft
	}
	return item
}
