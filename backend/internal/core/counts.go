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
		return "TRUE"
	}
	return `((s.permission_mode = 'inherit' AND d.permission_mode <> 'custom')
		OR (d.permission_mode <> 'custom' AND (
			EXISTS (SELECT 1 FROM space_role_grants sg WHERE sg.space_id = d.space_id AND sg.user_id = ` + principalParam + `)
			OR EXISTS (SELECT 1 FROM space_team_role_grants stg JOIN team_memberships tm ON tm.team_id = stg.team_id WHERE stg.space_id = d.space_id AND tm.user_id = ` + principalParam + `)
		))
		OR EXISTS (SELECT 1 FROM document_role_grants dg WHERE dg.document_id = d.id AND dg.user_id = ` + principalParam + `))`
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

	if err := s.tx.QueryRow(s.ctx, `SELECT
		(SELECT COUNT(*)::int FROM spaces s WHERE s.project_id = $1 AND COALESCE(core_space_role(s.id, $2), '') <> ''),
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
		) m)`,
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
	); err != nil {
		return nil, err
	}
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
