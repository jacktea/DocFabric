package core

import (
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// sessionOrgScope represents a locked, verified Organization membership capability
// inside a projectSession transaction.
type sessionOrgScope struct {
	session        *projectSession
	OrganizationID string
	Role           string
}

func (o *sessionOrgScope) RequireAdmin() *projectResponse {
	if o == nil || o.Role != "administrator" {
		return problem("FORBIDDEN")
	}
	return nil
}

func (o *sessionOrgScope) OpenProject(projectID string, write bool) (*sessionProjectScope, *projectResponse, error) {
	if !idPattern.MatchString(projectID) {
		return nil, invalid("/projectId"), nil
	}
	mode := AccessRead
	if write {
		mode = AccessWrite
	}
	return o.session.openProjectOfOrganization(projectID, o.OrganizationID, mode)
}

// sessionProjectScope represents a locked, verified Project capability inside a
// projectSession transaction.
type sessionProjectScope struct {
	session *projectSession
	Project coreapi.Project
	Version string
}

func (p *sessionProjectScope) RequireAdmin() *projectResponse {
	return projectAdminGovernance(p.Project)
}

func (p *sessionProjectScope) RequireActive() *projectResponse {
	if p.Project.Lifecycle == "archived" {
		return problem("ARCHIVED")
	}
	return nil
}

func (p *sessionProjectScope) OpenSpace(spaceID string, write bool) (spaceRow, *projectResponse, error) {
	return p.session.loadSpace(spaceID, p.Project.ProjectId, write)
}

func (p *sessionProjectScope) OpenDocument(docID string, write bool) (documentRow, *projectResponse, error) {
	return p.session.loadDocument(docID, write)
}

func (p *sessionProjectScope) OpenDocumentIncludingTrashed(docID string, write bool) (documentRow, *projectResponse, error) {
	return p.session.loadDocumentIncludingTrashed(docID, write)
}

func (s *projectSession) lockOrgScope(orgID string, mode AccessMode) (*projectResponse, error) {
	found, err := s.locks.lockOrganization(s.ctx, s.tx, orgID, mode)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	return nil, nil
}

func (s *projectSession) openOrgScope(orgID string, mode AccessMode) (*sessionOrgScope, *projectResponse, error) {
	if !idPattern.MatchString(orgID) {
		return nil, invalid("/organizationId"), nil
	}
	// A session or console-issued token only reaches its own Organization.
	// Bootstrap credentials have no scope and retain global operator reach.
	if s.auth != nil && s.auth.OrganizationScope != nil && *s.auth.OrganizationScope != orgID {
		return nil, problem("NOT_FOUND"), nil
	}
	if reject, err := s.lockOrgScope(orgID, mode); reject != nil || err != nil {
		return nil, reject, err
	}
	// The membership and live credential/user check run in one statement after
	// the Organization lock above has been granted, so a concurrent ACL or
	// credential/member mutation is committed and visible without inverting lock order.
	credID, sessID := "", ""
	checkAuth := s.auth != nil
	if s.auth != nil {
		credID = s.auth.CredentialID
		sessID = s.auth.SessionID
	}
	var role string
	var active bool
	err := s.tx.QueryRow(s.ctx, `SELECT m.role,
  (NOT $3::boolean OR (
    u.status='active'
    AND ($4='' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id=$4 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()))
    AND ($5='' OR EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id=$5 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()))
  ))
 FROM organization_memberships m JOIN users u ON u.id=m.user_id
 WHERE m.organization_id=$1 AND m.user_id=$2`, orgID, s.principal, checkAuth, credID, sessID).Scan(&role, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	if !active {
		return nil, problem("UNAUTHENTICATED"), nil
	}
	return &sessionOrgScope{session: s, OrganizationID: orgID, Role: role}, nil, nil
}

func (s *projectSession) openProjectScope(projectID string, mode AccessMode) (*sessionProjectScope, *projectResponse, error) {
	if !idPattern.MatchString(projectID) {
		return nil, invalid("/projectId"), nil
	}
	var org string
	err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", projectID).Scan(&org)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	return s.openProjectOfOrganization(projectID, org, mode)
}

func (s *projectSession) openProjectOfOrganization(projectID, orgID string, mode AccessMode) (*sessionProjectScope, *projectResponse, error) {
	// A session or console-issued token only reaches its own Organization. The
	// check is in Go on purpose: core_project_role and the membership join below
	// know project memberships only, so a caller of another Organization who
	// also holds a Project role here must still be masked.
	if s.auth != nil && s.auth.OrganizationScope != nil && *s.auth.OrganizationScope != orgID {
		return nil, problem("NOT_FOUND"), nil
	}
	if reject, err := s.lockOrgScope(orgID, mode); reject != nil || err != nil {
		return nil, reject, err
	}
	if err := s.locks.advance(lockLevelProject); err != nil {
		return nil, nil, err
	}
	lock := " FOR SHARE OF p"
	if mode.projectWrite() {
		lock = " FOR UPDATE OF p"
	}
	credID, sessID := "", ""
	checkAuth := s.auth != nil
	if s.auth != nil {
		credID = s.auth.CredentialID
		sessID = s.auth.SessionID
	}
	result, version, active, err := scanProjectWithActive(s.tx.QueryRow(s.ctx, `SELECT p.id,p.organization_id,p.name,p.lifecycle,p.default_locale,p.metadata_version,core_project_role(p.id,$2),
  (NOT $3::boolean OR (
    u.status='active'
    AND ($4='' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id=$4 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()))
    AND ($5='' OR EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id=$5 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp()))
  ))
 FROM projects p
 JOIN organization_memberships o ON o.organization_id=p.organization_id AND o.user_id=$2
 JOIN users u ON u.id=o.user_id
 WHERE p.id=$1 AND core_project_role(p.id,$2) IS NOT NULL`+lock, projectID, s.principal, checkAuth, credID, sessID), s.principal)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	if !active {
		return nil, problem("UNAUTHENTICATED"), nil
	}
	return &sessionProjectScope{session: s, Project: result, Version: version}, nil, nil
}

func (s *projectSession) openProjectThrough(ownerSQL, resourceID, invalidPointer string, mode AccessMode) (*sessionProjectScope, *projectResponse, error) {
	return s.openProjectThroughScoped(ownerSQL, resourceID, invalidPointer, "", mode)
}

func (s *projectSession) openProjectThroughScoped(ownerSQL, resourceID, invalidPointer, expectedProject string, mode AccessMode) (*sessionProjectScope, *projectResponse, error) {
	if invalidPointer != "" && !idPattern.MatchString(resourceID) {
		return nil, invalid(invalidPointer), nil
	}
	scope := ""
	if s.auth != nil && s.auth.OrganizationScope != nil {
		scope = *s.auth.OrganizationScope
	}
	projectID, orgID, found, err := s.locks.lockOrganizationThrough(s.ctx, s.tx, ownerSQL, resourceID, scope, mode)
	if err != nil {
		return nil, nil, err
	}
	if !found {
		return nil, problem("NOT_FOUND"), nil
	}
	if expectedProject != "" && projectID != expectedProject {
		return nil, problem("NOT_FOUND"), nil
	}
	return s.openProjectOfOrganization(projectID, orgID, mode)
}
