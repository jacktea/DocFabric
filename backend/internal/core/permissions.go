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
	var role string
	err := s.tx.QueryRow(s.ctx, "SELECT role FROM project_memberships WHERE project_id=$1 AND user_id=$2", scope.project, s.principal).Scan(&role)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return v, "", err
	}
	add := func(kind, id, role string) {
		v.Sources = append(v.Sources, coreapi.PermissionSource{Scope: coreapi.PermissionSourceScope(kind), ScopeId: id, Role: coreapi.PermissionRole(role), Inherited: kind == "project" && scope.space != "" || kind == "space" && scope.document != ""})
		for _, a := range actionsFor(role) {
			if !slices.Contains(v.Actions, a) {
				v.Actions = append(v.Actions, a)
			}
		}
	}
	if role != "" {
		if role == "administrator" || (scope.spaceMode == "inherit" && scope.documentMode != "custom") {
			add("project", scope.project, role)
		}
		if role == "administrator" {
			v.Actions = append(v.Actions, "manage_project", "build", "activate", "rollback")
		}
		for _, input := range []struct {
			table, column, id, kind string
			enabled                 bool
		}{
			{"space_role_grants", "space_id", scope.space, "space", scope.documentMode != "custom"},
			{"document_role_grants", "document_id", scope.document, "document", true},
		} {
			if input.id == "" || !input.enabled {
				continue
			}
			var direct string
			err = s.tx.QueryRow(s.ctx, "SELECT role FROM "+input.table+" WHERE "+input.column+"=$1 AND user_id=$2", input.id, s.principal).Scan(&direct)
			if err == nil {
				add(input.kind, input.id, direct)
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
		if k != "userId" && k != "role" && k != "mode" {
			return invalid(""), nil
		}
	}
	user, role := field(body, "userId"), field(body, "role")
	raw, exists := body["role"]
	if !idPattern.MatchString(user) {
		return invalid("/userId"), nil
	}
	if !exists || (string(raw) != "null" && len(actionsFor(role)) == 0) {
		return invalid("/role"), nil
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
		query := "SELECT EXISTS(SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND user_id=$2)"
		if scope.space != "" {
			query = "SELECT EXISTS(SELECT 1 FROM organization_memberships o JOIN project_memberships p ON p.user_id=o.user_id WHERE o.organization_id=$1 AND o.user_id=$2 AND p.project_id=$3)"
		}
		args := []any{scope.organization, user}
		if scope.space != "" {
			args = append(args, scope.project)
		}
		err = s.tx.QueryRow(s.ctx, query, args...).Scan(&eligible)
		if err != nil {
			return nil, err
		}
		if !eligible {
			return invalid("/userId"), nil
		}
	}
	table, column, id := "project_memberships", "project_id", scope.project
	if scope.document != "" {
		table, column, id = "document_role_grants", "document_id", scope.document
	} else if scope.space != "" {
		table, column, id = "space_role_grants", "space_id", scope.space
	}
	if role == "" {
		_, err = s.tx.Exec(s.ctx, "DELETE FROM "+table+" WHERE "+column+"=$1 AND user_id=$2", id, user)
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
