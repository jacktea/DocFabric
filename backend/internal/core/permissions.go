package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// Only server-derived role sources enter the action matrix. Labels such as
// Audience, Collection, owner and Organization role never enter this function.
func actionsFor(role string) []coreapi.PermissionAction {
	switch role {
	case "administrator":
		return []coreapi.PermissionAction{"read", "edit", "submit_review", "approve", "manage_permissions"}
	case "reviewer":
		return []coreapi.PermissionAction{"read", "edit", "submit_review", "approve"}
	case "editor":
		return []coreapi.PermissionAction{"read", "edit", "submit_review"}
	case "viewer":
		return []coreapi.PermissionAction{"read"}
	}
	return nil
}

type permissionScope struct {
	project, organization, space, document string
	spaceMode, documentMode                string
	archived                               bool
}

func (s *projectSession) permissionScope(project string, q url.Values) (permissionScope, *projectResponse, error) {
	var scope permissionScope
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return scope, reject, err
	}
	scope = permissionScope{project: project, organization: p.OrganizationId, space: q.Get("spaceId"), document: q.Get("documentId"), spaceMode: "inherit", documentMode: "inherit", archived: p.Lifecycle == "archived"}
	for _, key := range []string{"spaceId", "documentId"} {
		if q.Has(key) && !idPattern.MatchString(q.Get(key)) {
			return scope, invalid("/" + key), nil
		}
	}
	if scope.document != "" {
		var parent string
		err = s.tx.QueryRow(s.ctx, "SELECT space_id,permission_mode FROM documents WHERE id=$1 AND project_id=$2 FOR SHARE", scope.document, project).Scan(&parent, &scope.documentMode)
		if errors.Is(err, pgx.ErrNoRows) {
			return scope, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return scope, nil, err
		}
		if scope.space != "" && scope.space != parent {
			return scope, problem("NOT_FOUND"), nil
		}
		scope.space = parent
	}
	if scope.space != "" {
		var lifecycle string
		err = s.tx.QueryRow(s.ctx, "SELECT permission_mode,lifecycle FROM spaces WHERE id=$1 AND project_id=$2 FOR SHARE", scope.space, project).Scan(&scope.spaceMode, &lifecycle)
		if errors.Is(err, pgx.ErrNoRows) {
			return scope, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return scope, nil, err
		}
		scope.archived = scope.archived || lifecycle == "archived"
	}
	return scope, nil, nil
}

func (s *projectSession) permissionView(scope permissionScope) (coreapi.PermissionView, string, error) {
	v := coreapi.PermissionView{PrincipalId: s.principal, OrganizationId: scope.organization, ProjectId: scope.project, SpaceId: nullable.NewNullNullable[string](), DocumentId: nullable.NewNullNullable[string](), Mode: "inherit", Actions: []coreapi.PermissionAction{}, Sources: []coreapi.PermissionSource{}}
	if scope.space != "" {
		v.SpaceId = nullable.NewNullableWithValue(scope.space)
		v.Mode = coreapi.PermissionViewMode(scope.spaceMode)
	}
	if scope.document != "" {
		v.DocumentId = nullable.NewNullableWithValue(scope.document)
		v.Mode = coreapi.PermissionViewMode(scope.documentMode)
	}
	var directRole, teamRole, teamID, teamName string
	err := s.tx.QueryRow(s.ctx, "SELECT role::text FROM project_memberships WHERE project_id=$1 AND user_id=$2", scope.project, s.principal).Scan(&directRole)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return v, "", err
	}
	err = s.tx.QueryRow(s.ctx, `SELECT g.role::text,g.team_id,t.name
  FROM project_team_role_grants g JOIN teams t ON t.id=g.team_id
  JOIN team_memberships tm ON tm.team_id=g.team_id
  WHERE g.project_id=$1 AND tm.user_id=$2
  ORDER BY core_role_rank(g.role::text) DESC,g.team_id LIMIT 1`, scope.project, s.principal).Scan(&teamRole, &teamID, &teamName)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return v, "", err
	}
	role := highestRole(directRole, teamRole)
	add := func(kind, id, role string, sourceTeamID, sourceTeamName *string) {
		source := coreapi.PermissionSource{Scope: coreapi.PermissionSourceScope(kind), ScopeId: id, Role: coreapi.PermissionRole(role), Inherited: kind == "project" && scope.space != "" || kind == "space" && scope.document != ""}
		if sourceTeamID != nil {
			source.TeamId = sourceTeamID
			source.TeamName = sourceTeamName
		}
		v.Sources = append(v.Sources, source)
		for _, a := range actionsFor(role) {
			if !slices.Contains(v.Actions, a) {
				v.Actions = append(v.Actions, a)
			}
		}
	}
	if role != "" {
		if role == "administrator" || (scope.spaceMode == "inherit" && scope.documentMode != "custom") {
			// Label the source that actually supplies the effective Project role.
			if roleRank[teamRole] > roleRank[directRole] {
				add("project", scope.project, role, &teamID, &teamName)
			} else {
				add("project", scope.project, role, nil, nil)
			}
		}
		if role == "administrator" {
			v.Actions = append(v.Actions, "manage_project", "build", "activate", "rollback")
		}
		// Direct and Team Space grants both supplement the Project result; the
		// highest one labels the Space source.
		if scope.space != "" && scope.documentMode != "custom" {
			var directGrant, teamGrant, teamKey, teamGrantName string
			err = s.tx.QueryRow(s.ctx, "SELECT role::text FROM space_role_grants WHERE space_id=$1 AND user_id=$2", scope.space, s.principal).Scan(&directGrant)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return v, "", err
			}
			err = s.tx.QueryRow(s.ctx, `SELECT g.role::text,g.team_id,t.name
  FROM space_team_role_grants g JOIN teams t ON t.id=g.team_id
  JOIN team_memberships tm ON tm.team_id=g.team_id
  WHERE g.space_id=$1 AND tm.user_id=$2
  ORDER BY core_role_rank(g.role::text) DESC,g.team_id LIMIT 1`, scope.space, s.principal).Scan(&teamGrant, &teamKey, &teamGrantName)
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
			err = s.tx.QueryRow(s.ctx, "SELECT role::text FROM document_role_grants WHERE document_id=$1 AND user_id=$2", scope.document, s.principal).Scan(&direct)
			if err == nil {
				add("document", scope.document, direct, nil, nil)
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return v, "", err
			}
		}
	}
	slices.Sort(v.Actions)
	var generation int64
	err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", scope.organization).Scan(&generation)
	b, _ := json.Marshal(v)
	return v, `"` + digest(strconv.FormatInt(generation, 10)+string(b)) + `"`, err
}

func (s *projectSession) permissions(project string, q url.Values, write bool) (*projectResponse, error) {
	scope, reject, err := s.permissionScope(project, q)
	if reject != nil || err != nil {
		return reject, err
	}
	v, tag, err := s.permissionView(scope)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(v.Actions, "read") {
		return problem("NOT_FOUND"), nil
	}
	if !write {
		if action := q.Get("action"); q.Has("action") {
			if !slices.Contains([]string{"read", "edit", "submit_review", "approve", "manage_permissions", "manage_project", "build", "activate", "rollback"}, action) {
				return invalid("/action"), nil
			}
			if !slices.Contains(v.Actions, coreapi.PermissionAction(action)) {
				return problem("FORBIDDEN"), nil
			}
		}
		return &projectResponse{status: 200, body: v, etag: tag}, nil
	}
	if !slices.Contains(v.Actions, "manage_permissions") {
		return problem("FORBIDDEN"), nil
	}
	if scope.archived {
		return problem("ARCHIVED"), nil
	}
	body := s.wire.body
	for k := range body {
		if k != "userId" && k != "teamId" && k != "role" && k != "mode" {
			return invalid(""), nil
		}
	}
	user, team := field(body, "userId"), field(body, "teamId")
	_, hasUser := body["userId"]
	_, hasTeam := body["teamId"]
	if hasUser == hasTeam {
		return invalid(""), nil
	}
	if hasUser && (string(body["userId"]) == "null" || !idPattern.MatchString(user)) {
		return invalid("/userId"), nil
	}
	if hasTeam && (string(body["teamId"]) == "null" || !idPattern.MatchString(team)) {
		return invalid("/teamId"), nil
	}
	role := field(body, "role")
	raw, exists := body["role"]
	if !exists || (string(raw) != "null" && len(actionsFor(role)) == 0) {
		return invalid("/role"), nil
	}
	if scope.document != "" && hasTeam {
		return invalid("/teamId"), nil
	}
	mode := field(body, "mode")
	if _, present := body["mode"]; present {
		if scope.space == "" || (scope.document == "" && mode != "inherit" && mode != "restricted") || (scope.document != "" && mode != "inherit" && mode != "custom") {
			return invalid("/mode"), nil
		}
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if conditions[0] != tag {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if role != "" {
		var eligible bool
		if hasTeam {
			err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM teams WHERE id=$1 AND organization_id=$2)", team, scope.organization).Scan(&eligible)
		} else if scope.space != "" {
			err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM organization_memberships o WHERE o.organization_id=$1 AND o.user_id=$2 AND core_project_role($3,$2) IS NOT NULL)", scope.organization, user, scope.project).Scan(&eligible)
		} else {
			err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND user_id=$2)", scope.organization, user).Scan(&eligible)
		}
		if err != nil {
			return nil, err
		}
		if !eligible {
			if hasTeam {
				return invalid("/teamId"), nil
			}
			return invalid("/userId"), nil
		}
	}
	subject := "user_id"
	table, column, id := "project_memberships", "project_id", scope.project
	if hasTeam {
		subject = "team_id"
		table = "project_team_role_grants"
	}
	if scope.document != "" {
		table, column, id = "document_role_grants", "document_id", scope.document
	} else if scope.space != "" {
		if hasTeam {
			table, column = "space_team_role_grants", "space_id"
		} else {
			table, column = "space_role_grants", "space_id"
		}
		id = scope.space
	}
	subjectID := user
	if hasTeam {
		subjectID = team
	}
	if role == "" {
		_, err = s.tx.Exec(s.ctx, "DELETE FROM "+table+" WHERE "+column+"=$1 AND "+subject+"=$2", id, subjectID)
	} else if hasTeam && scope.space != "" {
		_, err = s.tx.Exec(s.ctx, "INSERT INTO space_team_role_grants(space_id,organization_id,project_id,team_id,role) VALUES($1,$2,$3,$4,$5) ON CONFLICT (space_id,team_id) DO UPDATE SET role=excluded.role", id, scope.organization, scope.project, team, role)
	} else if hasTeam {
		_, err = s.tx.Exec(s.ctx, "INSERT INTO project_team_role_grants(project_id,organization_id,team_id,role) VALUES($1,$2,$3,$4) ON CONFLICT (project_id,team_id) DO UPDATE SET role=excluded.role", id, scope.organization, team, role)
	} else {
		_, err = s.tx.Exec(s.ctx, "INSERT INTO "+table+"("+column+",user_id,role) VALUES($1,$2,$3) ON CONFLICT ("+column+",user_id) DO UPDATE SET role=excluded.role", id, user, role)
	}
	if err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23514" && pgerr.Message == "LAST_ADMINISTRATOR" {
			return problem("LAST_ADMINISTRATOR"), nil
		}
		return nil, err
	}
	if mode != "" {
		if scope.document != "" {
			_, err = s.tx.Exec(s.ctx, "UPDATE documents SET permission_mode=$2 WHERE id=$1", scope.document, mode)
			scope.documentMode = mode
		} else {
			_, err = s.tx.Exec(s.ctx, "UPDATE spaces SET permission_mode=$2 WHERE id=$1", scope.space, mode)
			scope.spaceMode = mode
		}
		if err != nil {
			return nil, err
		}
	}
	v, tag, err = s.permissionView(scope)
	return &projectResponse{status: 200, body: v, etag: tag}, err
}

func (a *API) GetPermissions(ctx context.Context, r coreapi.GetPermissionsRequestObject) (coreapi.GetPermissionsResponseObject, error) {
	return a.projectOperation(ctx, "permissions", r.ProjectId, r)
}
func (a *API) UpdatePermissions(ctx context.Context, r coreapi.UpdatePermissionsRequestObject) (coreapi.UpdatePermissionsResponseObject, error) {
	return a.projectOperation(ctx, "permissions-update", r.ProjectId, r)
}
func (p *projectResponse) VisitGetPermissionsResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitUpdatePermissionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
