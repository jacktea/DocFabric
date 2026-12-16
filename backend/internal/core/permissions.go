package core

import (
	"context"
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

func (s *projectSession) permissionScope(project string, q url.Values, accessMode AccessMode) (permissionScope, *projectResponse, error) {
	var scope permissionScope
	projScope, reject, err := s.openProjectScope(project, accessMode)
	if reject != nil || err != nil {
		return scope, reject, err
	}
	p := projScope.Project
	scope = permissionScope{project: project, organization: p.OrganizationId, space: q.Get("spaceId"), document: q.Get("documentId"), spaceMode: "inherit", documentMode: "inherit", archived: p.Lifecycle == "archived"}
	for _, key := range []string{"spaceId", "documentId"} {
		if q.Has(key) && !idPattern.MatchString(q.Get(key)) {
			return scope, invalid("/" + key), nil
		}
	}
	// Resolve the owning Space lock-free first so Space is always locked before
	// Document (Org -> Project -> Space -> Document).
	if scope.document != "" {
		var parent string
		err = s.tx.QueryRow(s.ctx, "SELECT space_id FROM documents WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL", scope.document, project).Scan(&parent)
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
		if err := s.locks.advance(lockLevelSpace); err != nil {
			return scope, nil, err
		}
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
	if scope.document != "" {
		if err := s.locks.advance(lockLevelResource); err != nil {
			return scope, nil, err
		}
		var parent string
		err = s.tx.QueryRow(s.ctx, "SELECT space_id,permission_mode FROM documents WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL FOR SHARE", scope.document, project).Scan(&parent, &scope.documentMode)
		if errors.Is(err, pgx.ErrNoRows) {
			return scope, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return scope, nil, err
		}
		if parent != scope.space {
			return scope, problem("NOT_FOUND"), nil
		}
	}
	return scope, nil, nil
}

func (s *projectSession) permissionView(scope permissionScope) (coreapi.PermissionView, string, error) {
	return s.permissionViewFor(scope, s.principal)
}

func (s *projectSession) permissionViewFor(scope permissionScope, user string) (coreapi.PermissionView, string, error) {
	v := coreapi.PermissionView{PrincipalId: user, OrganizationId: scope.organization, ProjectId: scope.project, SpaceId: nullable.NewNullNullable[string](), DocumentId: nullable.NewNullNullable[string](), Mode: "inherit", Actions: []coreapi.PermissionAction{}, Sources: []coreapi.PermissionSource{}}
	if scope.space != "" {
		v.SpaceId = nullable.NewNullableWithValue(scope.space)
		v.Mode = coreapi.PermissionViewMode(scope.spaceMode)
	}
	if scope.document != "" {
		v.DocumentId = nullable.NewNullableWithValue(scope.document)
		v.Mode = coreapi.PermissionViewMode(scope.documentMode)
	}
	var directRole, teamRole, teamID, teamName string
	err := s.tx.QueryRow(s.ctx, "SELECT role::text FROM project_memberships WHERE project_id=$1 AND user_id=$2", scope.project, user).Scan(&directRole)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return v, "", err
	}
	err = s.tx.QueryRow(s.ctx, `SELECT g.role::text,g.team_id,t.name
  FROM project_team_role_grants g JOIN teams t ON t.id=g.team_id
  JOIN team_memberships tm ON tm.team_id=g.team_id
  WHERE g.project_id=$1 AND tm.user_id=$2
  ORDER BY core_role_rank(g.role::text) DESC,g.team_id LIMIT 1`, scope.project, user).Scan(&teamRole, &teamID, &teamName)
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
			err = s.tx.QueryRow(s.ctx, "SELECT role::text FROM space_role_grants WHERE space_id=$1 AND user_id=$2", scope.space, user).Scan(&directGrant)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return v, "", err
			}
			err = s.tx.QueryRow(s.ctx, `SELECT g.role::text,g.team_id,t.name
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
			err = s.tx.QueryRow(s.ctx, "SELECT role::text FROM document_role_grants WHERE document_id=$1 AND user_id=$2", scope.document, user).Scan(&direct)
			if err == nil {
				add("document", scope.document, direct, nil, nil)
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return v, "", err
			}
		}
	}
	slices.Sort(v.Actions)
	generation, err := s.permissionGeneration(scope.organization)
	return v, `"` + etagFromJSON(strconv.FormatInt(generation, 10), v) + `"`, err
}

func (s *projectSession) permissions(project string, q url.Values, write bool) (*projectResponse, error) {
	accessMode := AccessRead
	if write {
		// Grants and permission_mode changes fire the generation triggers, so
		// the Organization row must be locked FOR UPDATE upfront.
		accessMode = AccessACLWrite
	}
	scope, reject, err := s.permissionScope(project, q, accessMode)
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
	_, hasRole := body["role"]
	_, hasMode := body["mode"]
	hasTarget := hasUser || hasTeam
	if hasUser && hasTeam {
		return invalid(""), nil
	}
	if !hasTarget {
		if hasRole || !hasMode {
			return invalid(""), nil
		}
	}
	if hasUser && (string(body["userId"]) == "null" || !idPattern.MatchString(user)) {
		return invalid("/userId"), nil
	}
	if hasTeam && (string(body["teamId"]) == "null" || !idPattern.MatchString(team)) {
		return invalid("/teamId"), nil
	}
	role := field(body, "role")
	if hasTarget {
		raw := body["role"]
		if !hasRole || (string(raw) != "null" && len(actionsFor(role)) == 0) {
			return invalid("/role"), nil
		}
	}
	if scope.document != "" && hasTeam {
		return invalid("/teamId"), nil
	}
	mode := field(body, "mode")
	if hasMode {
		if string(body["mode"]) == "null" || scope.space == "" || (scope.document == "" && mode != "inherit" && mode != "restricted") || (scope.document != "" && mode != "inherit" && mode != "custom") {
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
	if hasTarget {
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
	s.invalidatePermissionGeneration(scope.organization)
	v, tag, err = s.permissionView(scope)
	return &projectResponse{status: 200, body: v, etag: tag}, err
}

func (s *projectSession) explainPermissions(project string, q url.Values) (*projectResponse, error) {
	target := q.Get("userId")
	if !q.Has("userId") || !idPattern.MatchString(target) {
		return invalid("/userId"), nil
	}
	scope, reject, err := s.permissionScope(project, q, AccessRead)
	if reject != nil || err != nil {
		return reject, err
	}
	actor, _, err := s.permissionView(scope)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(actor.Actions, "read") {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actor.Actions, "manage_permissions") {
		return problem("FORBIDDEN"), nil
	}
	// Only admitted identities are explainable; a non-member is masked exactly
	// like a nonexistent Project or scope.
	var organizationRole, displayName string
	err = s.tx.QueryRow(s.ctx, `SELECT o.role::text,u.display_name
  FROM organization_memberships o JOIN users u ON u.id=o.user_id
  WHERE o.organization_id=$1 AND o.user_id=$2`, scope.organization, target).Scan(&organizationRole, &displayName)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	view, _, err := s.permissionViewFor(scope, target)
	if err != nil {
		return nil, err
	}
	var effectiveRole string
	if err := s.tx.QueryRow(s.ctx, "SELECT coalesce(core_project_role($1,$2),'')", project, target).Scan(&effectiveRole); err != nil {
		return nil, err
	}
	var administrators int64
	if err := s.tx.QueryRow(s.ctx, `SELECT count(*) FROM organization_memberships o
  WHERE o.organization_id=$1 AND core_project_role($2,o.user_id)='administrator'`, scope.organization, project).Scan(&administrators); err != nil {
		return nil, err
	}
	directRole, err := s.directRoleAt(scope, target)
	if err != nil {
		return nil, err
	}
	blocked := ""
	if !slices.Contains(view.Actions, "read") {
		switch {
		case scope.document != "" && scope.documentMode == "custom":
			blocked = "DOCUMENT_CUSTOM"
		case scope.space != "" && scope.spaceMode == "restricted":
			blocked = "SPACE_RESTRICTED"
		default:
			blocked = "NO_PROJECT_ACCESS"
		}
	}
	mode := "inherit"
	if scope.document != "" {
		mode = scope.documentMode
	} else if scope.space != "" {
		mode = scope.spaceMode
	}
	sources := []coreapi.EffectivePermissionSource{{
		Kind:      coreapi.EffectivePermissionSourceKind("organization"),
		Scope:     coreapi.EffectivePermissionSourceScope("organization"),
		ScopeId:   scope.organization,
		Role:      coreapi.PermissionRole(organizationRole),
		Inherited: false,
	}}
	for _, source := range view.Sources {
		kind := "direct"
		if source.TeamId != nil {
			kind = "team"
		}
		item := coreapi.EffectivePermissionSource{
			Kind:      coreapi.EffectivePermissionSourceKind(kind),
			Scope:     coreapi.EffectivePermissionSourceScope(source.Scope),
			ScopeId:   source.ScopeId,
			Role:      source.Role,
			Inherited: source.Inherited,
		}
		if source.TeamId != nil {
			item.TeamId = nullable.NewNullableWithValue(*source.TeamId)
			if source.TeamName != nil {
				item.TeamName = nullable.NewNullableWithValue(*source.TeamName)
			}
		}
		sources = append(sources, item)
	}
	body := coreapi.EffectivePermissionExplanation{
		UserId:               target,
		DisplayName:          displayName,
		OrganizationId:       scope.organization,
		ProjectId:            project,
		SpaceId:              nullable.NewNullNullable[string](),
		DocumentId:           nullable.NewNullNullable[string](),
		Mode:                 coreapi.EffectivePermissionExplanationMode(mode),
		OrganizationRole:     coreapi.PermissionRole(organizationRole),
		EffectiveProjectRole: nullable.NewNullNullable[coreapi.PermissionRole](),
		EffectiveActions:     view.Actions,
		Sources:              sources,
		DirectRole:           nullable.NewNullNullable[coreapi.PermissionRole](),
		BlockedReason:        nullable.NewNullNullable[coreapi.EffectivePermissionExplanationBlockedReason](),
		LastAdministrator:    effectiveRole == "administrator" && administrators == 1,
	}
	if scope.space != "" {
		body.SpaceId = nullable.NewNullableWithValue(scope.space)
	}
	if scope.document != "" {
		body.DocumentId = nullable.NewNullableWithValue(scope.document)
	}
	if effectiveRole != "" {
		body.EffectiveProjectRole = nullable.NewNullableWithValue(coreapi.PermissionRole(effectiveRole))
	}
	if directRole != "" {
		body.DirectRole = nullable.NewNullableWithValue(coreapi.PermissionRole(directRole))
	}
	if blocked != "" {
		body.BlockedReason = nullable.NewNullableWithValue(coreapi.EffectivePermissionExplanationBlockedReason(blocked))
	}
	return &projectResponse{status: 200, body: body}, nil
}

// directRoleAt reports the stored direct grant at exactly the requested scope.
// Inherited Project/Team sources intentionally remain visible when this is
// removed, which is why the explainer returns the direct row separately.
func (s *projectSession) directRoleAt(scope permissionScope, user string) (string, error) {
	table, column, id := "project_memberships", "project_id", scope.project
	if scope.document != "" {
		table, column, id = "document_role_grants", "document_id", scope.document
	} else if scope.space != "" {
		table, column, id = "space_role_grants", "space_id", scope.space
	}
	var role string
	err := s.tx.QueryRow(s.ctx, "SELECT role::text FROM "+table+" WHERE "+column+"=$1 AND user_id=$2", id, user).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return role, err
}

func (a *API) ExplainEffectivePermissions(ctx context.Context, r coreapi.ExplainEffectivePermissionsRequestObject) (coreapi.ExplainEffectivePermissionsResponseObject, error) {
	return a.projectOperation(ctx, "permissions-explain", r.ProjectId, r)
}
func (p *projectResponse) VisitExplainEffectivePermissionsResponse(w http.ResponseWriter) error {
	return p.write(w)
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
