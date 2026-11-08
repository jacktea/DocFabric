package core

import (
	"context"
	"errors"
	"net/http"
	"net/url"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// P7-T002 Organization member administration. Organization roles are the
// enterprise back-office roles; they are deliberately not a Project role
// source. The roster and mutations reuse the existing admission and
// last-administrator invariants rather than adding a fifth role.

func organizationMemberETag(org, user, role string) string {
	return `"` + digest("orgmember\x1f"+org+"\x1f"+user+"\x1f"+role) + `"`
}

func organizationMember(org, user, displayName, role string, administratorCount int64) coreapi.OrganizationMember {
	return coreapi.OrganizationMember{
		UserId:            user,
		DisplayName:       displayName,
		Role:              coreapi.PermissionRole(role),
		LastAdministrator: role == "administrator" && administratorCount == 1,
		Etag:              organizationMemberETag(org, user, role),
	}
}

func (s *projectSession) organizationMemberCounts(org string) (int64, error) {
	var administrators int64
	err := s.tx.QueryRow(s.ctx, "SELECT count(*) FROM organization_memberships WHERE organization_id=$1 AND role='administrator'", org).Scan(&administrators)
	return administrators, err
}

func (s *projectSession) listOrganizationMembers(org string, q url.Values) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	if _, reject, err := s.organization(org); reject != nil || err != nil {
		return reject, err
	}
	limit, err := pageLimit(q)
	if err != nil {
		return invalid("/limit"), nil
	}
	cursor := q.Get("cursor")
	if cursor != "" && !idPattern.MatchString(cursor) {
		return invalid("/cursor"), nil
	}
	administrators, err := s.organizationMemberCounts(org)
	if err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT o.user_id,u.display_name,o.role::text
  FROM organization_memberships o JOIN users u ON u.id=o.user_id
  WHERE o.organization_id=$1 AND ($2='' OR o.user_id COLLATE "C" > $2 COLLATE "C")
  ORDER BY o.user_id COLLATE "C" LIMIT $3`, org, cursor, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.OrganizationMember{}
	var next nullable.Nullable[coreapi.CursorToken]
	next = nullable.NewNullNullable[coreapi.CursorToken]()
	count := 0
	for rows.Next() {
		count++
		if count > limit {
			break
		}
		var user, displayName, role string
		if err := rows.Scan(&user, &displayName, &role); err != nil {
			return nil, err
		}
		items = append(items, organizationMember(org, user, displayName, role, administrators))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if count > limit {
		next = nullable.NewNullableWithValue(coreapi.CursorToken(items[len(items)-1].UserId))
	}
	return &projectResponse{status: 200, body: coreapi.OrganizationMemberList{Items: items, NextCursor: next}}, nil
}

func (s *projectSession) createOrganizationMember(org string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	body := s.wire.body
	for k := range body {
		if k != "userId" && k != "role" {
			return invalid(""), nil
		}
	}
	user := field(body, "userId")
	if !idPattern.MatchString(user) {
		return invalid("/userId"), nil
	}
	memberRole := field(body, "role")
	if len(actionsFor(memberRole)) == 0 {
		return invalid("/role"), nil
	}
	var displayName string
	err = s.tx.QueryRow(s.ctx, "SELECT display_name FROM users WHERE id=$1", user).Scan(&displayName)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("/userId"), nil
	}
	if err != nil {
		return nil, err
	}
	var exists bool
	if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND user_id=$2)", org, user).Scan(&exists); err != nil {
		return nil, err
	}
	if exists {
		return problem("MEMBERSHIP_EXISTS"), nil
	}
	if _, err := s.tx.Exec(s.ctx, "INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,$3)", org, user, memberRole); err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23505" {
			return problem("MEMBERSHIP_EXISTS"), nil
		}
		return nil, err
	}
	administrators, err := s.organizationMemberCounts(org)
	if err != nil {
		return nil, err
	}
	member := organizationMember(org, user, displayName, memberRole, administrators)
	return &projectResponse{status: 201, body: member, etag: organizationMemberETag(org, user, memberRole)}, nil
}

func (s *projectSession) updateOrganizationMember(org, user string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	if !idPattern.MatchString(user) {
		return invalid("/userId"), nil
	}
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	body := s.wire.body
	for k := range body {
		if k != "role" {
			return invalid(""), nil
		}
	}
	var current string
	err = s.tx.QueryRow(s.ctx, "SELECT role::text FROM organization_memberships WHERE organization_id=$1 AND user_id=$2 FOR UPDATE", org, user).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	memberRole := field(body, "role")
	if len(actionsFor(memberRole)) == 0 {
		return invalid("/role"), nil
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if conditions[0] != organizationMemberETag(org, user, current) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if current == "administrator" && memberRole != "administrator" {
		administrators, err := s.lockOrganizationAdministrators(org)
		if err != nil {
			return nil, err
		}
		if len(administrators) == 1 && administrators[0] == user {
			return problem("LAST_ADMINISTRATOR"), nil
		}
	}
	if _, err := s.tx.Exec(s.ctx, "UPDATE organization_memberships SET role=$3 WHERE organization_id=$1 AND user_id=$2", org, user, memberRole); err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23514" && pgerr.Message == "LAST_ADMINISTRATOR" {
			return problem("LAST_ADMINISTRATOR"), nil
		}
		return nil, err
	}
	var displayName string
	if err := s.tx.QueryRow(s.ctx, "SELECT display_name FROM users WHERE id=$1", user).Scan(&displayName); err != nil {
		return nil, err
	}
	administrators, err := s.organizationMemberCounts(org)
	if err != nil {
		return nil, err
	}
	member := organizationMember(org, user, displayName, memberRole, administrators)
	return &projectResponse{status: 200, body: member, etag: organizationMemberETag(org, user, memberRole)}, nil
}

func (s *projectSession) lockOrganizationAdministrators(org string) ([]string, error) {
	rows, err := s.tx.Query(s.ctx, "SELECT user_id FROM organization_memberships WHERE organization_id=$1 AND role='administrator' ORDER BY user_id COLLATE \"C\" FOR UPDATE", org)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	users := []string{}
	for rows.Next() {
		var user string
		if err := rows.Scan(&user); err != nil {
			return nil, err
		}
		users = append(users, user)
	}
	return users, rows.Err()
}

func (s *projectSession) removeOrganizationMember(org, user string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	if !idPattern.MatchString(user) {
		return invalid("/userId"), nil
	}
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	var current string
	err = s.tx.QueryRow(s.ctx, "SELECT role::text FROM organization_memberships WHERE organization_id=$1 AND user_id=$2 FOR UPDATE", org, user).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if current == "administrator" {
		administrators, err := s.lockOrganizationAdministrators(org)
		if err != nil {
			return nil, err
		}
		if len(administrators) == 1 && administrators[0] == user {
			return problem("LAST_ADMINISTRATOR"), nil
		}
	}
	// Admission removal revokes every authorization source inside the
	// Organization. Removing only the membership would let stale direct grants
	// revive silently after a later readmission; Team memberships cascade, but
	// the direct Project, Space and Document rows are deleted explicitly. The
	// cascade is one permission update for change/event semantics.
	if _, err := s.tx.Exec(s.ctx, "SELECT set_config('docfabric.operation','permissions-update',true)"); err != nil {
		return nil, err
	}
	statements := []string{
		`DELETE FROM document_role_grants d USING documents doc, projects p
   WHERE d.document_id=doc.id AND doc.project_id=p.id AND p.organization_id=$1 AND d.user_id=$2`,
		`DELETE FROM space_role_grants g USING spaces sp, projects p
   WHERE g.space_id=sp.id AND sp.project_id=p.id AND p.organization_id=$1 AND g.user_id=$2`,
		`DELETE FROM project_memberships m USING projects p
   WHERE m.project_id=p.id AND p.organization_id=$1 AND m.user_id=$2`,
		`DELETE FROM team_memberships tm USING teams t
   WHERE tm.team_id=t.id AND t.organization_id=$1 AND tm.user_id=$2`,
	}
	for _, statement := range statements {
		if _, err := s.tx.Exec(s.ctx, statement, org, user); err != nil {
			var pgerr *pgconn.PgError
			if errors.As(err, &pgerr) && pgerr.Code == "23514" && pgerr.Message == "LAST_ADMINISTRATOR" {
				return problem("LAST_ADMINISTRATOR"), nil
			}
			return nil, err
		}
	}
	if _, err := s.tx.Exec(s.ctx, "DELETE FROM organization_memberships WHERE organization_id=$1 AND user_id=$2", org, user); err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23514" && pgerr.Message == "LAST_ADMINISTRATOR" {
			return problem("LAST_ADMINISTRATOR"), nil
		}
		return nil, err
	}
	return &projectResponse{status: 204}, nil
}

func (a *API) ListOrganizationMembers(ctx context.Context, r coreapi.ListOrganizationMembersRequestObject) (coreapi.ListOrganizationMembersResponseObject, error) {
	return a.projectOperation(ctx, "organization-member-list", r.OrganizationId, r)
}
func (a *API) CreateOrganizationMember(ctx context.Context, r coreapi.CreateOrganizationMemberRequestObject) (coreapi.CreateOrganizationMemberResponseObject, error) {
	return a.projectOperation(ctx, "organization-member-create", r.OrganizationId, r)
}
func (a *API) UpdateOrganizationMember(ctx context.Context, r coreapi.UpdateOrganizationMemberRequestObject) (coreapi.UpdateOrganizationMemberResponseObject, error) {
	return a.projectOperation(ctx, "organization-member-update", r.OrganizationId, string(r.UserId))
}
func (a *API) RemoveOrganizationMember(ctx context.Context, r coreapi.RemoveOrganizationMemberRequestObject) (coreapi.RemoveOrganizationMemberResponseObject, error) {
	return a.projectOperation(ctx, "organization-member-remove", r.OrganizationId, string(r.UserId))
}

func (p *projectResponse) VisitListOrganizationMembersResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateOrganizationMemberResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateOrganizationMemberResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRemoveOrganizationMemberResponse(w http.ResponseWriter) error {
	return p.write(w)
}
