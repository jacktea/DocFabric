package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

type teamRow struct {
	id, organization, name, description, version string
}

func teamETag(team coreapi.Team, version string) string {
	return `"` + etagFromJSON(version, team) + `"`
}

// loadTeam locks in the order every grant writer does: Organization, then the
// Project rows, then the Team. Grant writers reach the teams row last, through
// the foreign key of project_team_role_grants / space_team_role_grants, so a
// transaction that held the Team before the Organization waited on a writer
// that held the Organization FOR UPDATE and wanted the Team.
func (s *projectSession) loadTeam(id string, mode AccessMode) (teamRow, string, *projectResponse, error) {
	var row teamRow
	if !idPattern.MatchString(id) {
		return row, "", invalid("/teamId"), nil
	}
	// The owning Organization is resolved by identity only, as openProjectScope
	// does, so that the teams row is never locked before the Organization row.
	err := s.tx.QueryRow(s.ctx, `SELECT organization_id FROM teams WHERE id=$1`, id).Scan(&row.organization)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, "", nil, err
	}
	orgScope, reject, err := s.openOrgScope(row.organization, mode)
	if reject != nil || err != nil {
		return row, "", reject, err
	}
	write := mode == AccessWrite || mode.isACLWrite()
	if write && orgScope.Role != "administrator" {
		return row, "", problem("FORBIDDEN"), nil
	}
	lock := " FOR SHARE"
	if write {
		// core_last_project_administrator locks, in this order, every Project
		// the Team holds an administrator grant in whenever the teams row or a
		// team_memberships row of the Team changes. Take them first: a writer
		// that already holds a Project row and then reaches the Team through a
		// foreign key must not wait on this transaction.
		if err := s.locks.advance(lockLevelProject); err != nil {
			return row, "", nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `SELECT 1 FROM projects WHERE id IN (
  SELECT project_id FROM project_team_role_grants WHERE team_id=$1 AND role='administrator')
  ORDER BY id FOR UPDATE`, id); err != nil {
			return row, "", nil, err
		}
		lock = " FOR UPDATE"
	}
	if err := s.locks.advance(lockLevelResource); err != nil {
		return row, "", nil, err
	}
	err = s.tx.QueryRow(s.ctx, `SELECT id,organization_id,name,description,metadata_version
  FROM teams WHERE id=$1`+lock, id).Scan(&row.id, &row.organization, &row.name, &row.description, &row.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, "", nil, err
	}
	return row, row.organization, nil, nil
}

func (s *projectSession) teamOf(row teamRow) (coreapi.Team, error) {
	team := coreapi.Team{
		TeamId: row.id, OrganizationId: row.organization, Name: row.name,
		Description: row.description, Members: []coreapi.TeamMember{},
	}
	rows, err := s.tx.Query(s.ctx, `SELECT tm.user_id,u.display_name FROM team_memberships tm
  JOIN users u ON u.id=tm.user_id WHERE tm.team_id=$1 ORDER BY u.display_name,tm.user_id COLLATE "C"`, row.id)
	if err != nil {
		return team, err
	}
	defer rows.Close()
	for rows.Next() {
		var member coreapi.TeamMember
		if err := rows.Scan(&member.UserId, &member.DisplayName); err != nil {
			return team, err
		}
		team.Members = append(team.Members, member)
	}
	return team, rows.Err()
}

func (s *projectSession) listTeams(org string, q url.Values) (*projectResponse, error) {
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
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM teams WHERE organization_id=$1`, org).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT t.id,t.organization_id,t.name,t.description,
   (SELECT count(*) FROM team_memberships tm WHERE tm.team_id=t.id)
  FROM teams t WHERE t.organization_id=$1 AND ($2='' OR t.id COLLATE "C" > $2 COLLATE "C")
  ORDER BY t.id COLLATE "C" LIMIT $3`, org, cursor, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.TeamSummary{}
	var next nullable.Nullable[coreapi.CursorToken]
	next = nullable.NewNullNullable[coreapi.CursorToken]()
	count := 0
	for rows.Next() {
		count++
		if count > limit {
			break
		}
		var item coreapi.TeamSummary
		var memberCount int64
		if err := rows.Scan(&item.TeamId, &item.OrganizationId, &item.Name, &item.Description, &memberCount); err != nil {
			return nil, err
		}
		item.MemberCount = int(memberCount)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if count > limit {
		next = nullable.NewNullableWithValue(coreapi.CursorToken(items[len(items)-1].TeamId))
	}
	return &projectResponse{status: 200, body: coreapi.TeamList{Items: items, NextCursor: next, Total: &total}}, nil
}

func pageLimit(q url.Values) (int, error) {
	limit := 50
	if raw, ok := q["limit"]; ok {
		value, err := strconv.Atoi(raw[0])
		if err != nil || value < 1 || value > 100 {
			return 0, errors.New("invalid limit")
		}
		limit = value
	}
	return limit, nil
}

func (s *projectSession) createTeam(org string) (*projectResponse, error) {
	// Creating a Team inserts its initial team_memberships rows.
	orgScope, reject, err := s.openOrgScope(org, AccessACLWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = orgScope.RequireAdmin(); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	for k := range body {
		if k != "name" && k != "description" && k != "memberIds" {
			return invalid(""), nil
		}
	}
	name, description := strings.TrimSpace(field(body, "name")), field(body, "description")
	if name == "" || len(name) > 120 {
		return invalid("/name"), nil
	}
	if len(description) > 4096 {
		return invalid("/description"), nil
	}
	members, reject, err := s.teamMemberIDs(body, org)
	if reject != nil || err != nil {
		return reject, err
	}
	id, version := newEntityID("tm"), randomSecretToken()
	_, err = s.tx.Exec(s.ctx, `INSERT INTO teams(id,organization_id,name,description,metadata_version)
  VALUES($1,$2,$3,$4,$5)`, id, org, name, description, version)
	if err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23505" {
			return invalid("/name"), nil
		}
		return nil, err
	}
	for _, member := range members {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO team_memberships(team_id,organization_id,user_id)
  VALUES($1,$2,$3)`, id, org, member); err != nil {
			return nil, err
		}
	}
	row := teamRow{id: id, organization: org, name: name, description: description, version: version}
	team, err := s.teamOf(row)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 201, body: team, etag: teamETag(team, version)}, nil
}

func (s *projectSession) team(id string, write bool) (*projectResponse, error) {
	mode := AccessRead
	if write {
		mode = AccessWrite
	}
	row, _, reject, err := s.loadTeam(id, mode)
	if reject != nil || err != nil {
		return reject, err
	}
	if write {
		for k := range s.wire.body {
			if k != "name" && k != "description" {
				return invalid(""), nil
			}
		}
		conditions := s.wire.request.Header.Values("If-Match")
		if len(conditions) == 0 {
			return problem("PRECONDITION_REQUIRED"), nil
		}
		if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
			return problem("MALFORMED_REQUEST"), nil
		}
		current, err := s.teamOf(row)
		if err != nil {
			return nil, err
		}
		if conditions[0] != teamETag(current, row.version) {
			return problem("RESOURCE_CONFLICT"), nil
		}
		body := s.wire.body
		name := row.name
		if _, ok := body["name"]; ok {
			name = strings.TrimSpace(field(body, "name"))
			if name == "" || len(name) > 120 {
				return invalid("/name"), nil
			}
		}
		description := row.description
		if _, ok := body["description"]; ok {
			description = field(body, "description")
			if len(description) > 4096 {
				return invalid("/description"), nil
			}
		}
		version := randomSecretToken()
		_, err = s.tx.Exec(s.ctx, `UPDATE teams SET name=$2,description=$3,metadata_version=$4,updated_at=now() WHERE id=$1`, row.id, name, description, version)
		if err != nil {
			var pgerr *pgconn.PgError
			if errors.As(err, &pgerr) && pgerr.Code == "23505" {
				return invalid("/name"), nil
			}
			return nil, err
		}
		row.name, row.description, row.version = name, description, version
	}
	team, err := s.teamOf(row)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: team, etag: teamETag(team, row.version)}, nil
}

func (s *projectSession) teamMemberIDs(body map[string]json.RawMessage, org string) ([]string, *projectResponse, error) {
	raw, ok := body["memberIds"]
	if !ok || string(raw) == "null" {
		return []string{}, nil, nil
	}
	var ids []string
	if json.Unmarshal(raw, &ids) != nil || ids == nil || len(ids) > 500 {
		return nil, invalid("/memberIds"), nil
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if !idPattern.MatchString(id) || seen[id] {
			return nil, invalid("/memberIds"), nil
		}
		seen[id] = true
	}
	if reject, err := s.requireOrganizationMembers(org, ids, "/memberIds"); reject != nil || err != nil {
		return nil, reject, err
	}
	return ids, nil, nil
}

func (s *projectSession) requireOrganizationMembers(org string, ids []string, path string) (*projectResponse, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var count int
	if err := s.tx.QueryRow(s.ctx, `SELECT count(*) FROM organization_memberships
  WHERE organization_id=$1 AND user_id=ANY($2)`, org, ids).Scan(&count); err != nil {
		return nil, err
	}
	if count != len(ids) {
		return invalid(path), nil
	}
	return nil, nil
}

func (s *projectSession) replaceTeamMembers(id string) (*projectResponse, error) {
	// Replacing the member list inserts and deletes team_memberships rows.
	row, _, reject, err := s.loadTeam(id, AccessACLWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	for k := range s.wire.body {
		if k != "userIds" {
			return invalid(""), nil
		}
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	current, err := s.teamOf(row)
	if err != nil {
		return nil, err
	}
	if conditions[0] != teamETag(current, row.version) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	var ids []string
	raw, ok := s.wire.body["userIds"]
	if !ok || json.Unmarshal(raw, &ids) != nil || ids == nil || len(ids) > 500 {
		return invalid("/userIds"), nil
	}
	seen := map[string]bool{}
	for _, member := range ids {
		if !idPattern.MatchString(member) || seen[member] {
			return invalid("/userIds"), nil
		}
		seen[member] = true
	}
	if reject, err := s.requireOrganizationMembers(row.organization, ids, "/userIds"); reject != nil || err != nil {
		return reject, err
	}
	existing := map[string]bool{}
	for _, member := range current.Members {
		existing[member.UserId] = true
	}
	// Insert additions first, then delete removals, so replacing one
	// administrator with another cannot trip a transient last-admin guard.
	for _, member := range ids {
		if !existing[member] {
			if _, err = s.tx.Exec(s.ctx, `INSERT INTO team_memberships(team_id,organization_id,user_id)
  VALUES($1,$2,$3)`, row.id, row.organization, member); err != nil {
				return nil, err
			}
		}
	}
	for _, member := range current.Members {
		if !seen[member.UserId] {
			if _, err = s.tx.Exec(s.ctx, `DELETE FROM team_memberships WHERE team_id=$1 AND user_id=$2`, row.id, member.UserId); err != nil {
				var pgerr *pgconn.PgError
				if errors.As(err, &pgerr) && pgerr.Code == "23514" && pgerr.Message == "LAST_ADMINISTRATOR" {
					return problem("LAST_ADMINISTRATOR"), nil
				}
				return nil, err
			}
		}
	}
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE teams SET metadata_version=$2,updated_at=now() WHERE id=$1`, row.id, version); err != nil {
		return nil, err
	}
	row.version = version
	team, err := s.teamOf(row)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: team, etag: teamETag(team, version)}, nil
}

func (s *projectSession) listProjectMembers(project string, q url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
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
	rawQ := q.Get("q")
	if !utf8.ValidString(rawQ) || utf8.RuneCountInString(rawQ) > 160 || strings.ContainsRune(rawQ, 0) {
		return invalid("/q"), nil
	}
	keyword := strings.TrimSpace(rawQ)
	roleFilter := q.Get("role")
	if q.Has("role") && roleFilter != "viewer" && roleFilter != "editor" && roleFilter != "reviewer" && roleFilter != "administrator" {
		return invalid("/role"), nil
	}
	memberCTE := `WITH raw_sources AS (
    SELECT m.user_id,m.role::text AS role,'direct' AS kind,NULL::text AS team_id,NULL::text AS team_name
      FROM project_memberships m JOIN organization_memberships o
        ON o.organization_id=$2 AND o.user_id=m.user_id
      WHERE m.project_id=$1
    UNION ALL
    SELECT tm.user_id,g.role::text,'team' AS kind,g.team_id,t.name
      FROM project_team_role_grants g JOIN teams t ON t.id=g.team_id
      JOIN team_memberships tm ON tm.team_id=g.team_id
      WHERE g.project_id=$1
  ), effective_members AS (
    SELECT rs.user_id, u.display_name,
      CASE MAX(core_role_rank(rs.role))
        WHEN 4 THEN 'administrator'
        WHEN 3 THEN 'reviewer'
        WHEN 2 THEN 'editor'
        WHEN 1 THEN 'viewer'
      END AS effective_role
    FROM raw_sources rs JOIN users u ON u.id=rs.user_id
    GROUP BY rs.user_id, u.display_name
  ), filtered_members AS (
    SELECT user_id, display_name, effective_role
    FROM effective_members
    WHERE ($3='' OR strpos(lower(user_id),lower($3))>0 OR strpos(lower(display_name),lower($3))>0)
      AND ($4='' OR effective_role=$4)
  )`
	var total int
	if err = s.tx.QueryRow(s.ctx, memberCTE+` SELECT COUNT(*)::int FROM filtered_members`,
		project, p.OrganizationId, keyword, roleFilter).Scan(&total); err != nil {
		return nil, err
	}
	mrows, err := s.tx.Query(s.ctx, memberCTE+` SELECT user_id, display_name, effective_role FROM filtered_members WHERE ($5='' OR user_id COLLATE "C" > $5 COLLATE "C") ORDER BY user_id COLLATE "C" LIMIT $6`,
		project, p.OrganizationId, keyword, roleFilter, cursor, limit+1)
	if err != nil {
		return nil, err
	}
	items := []coreapi.ProjectMember{}
	userIDs := []string{}
	byUser := map[string]*coreapi.ProjectMember{}
	hasMore := false
	for mrows.Next() {
		if len(items) == limit {
			hasMore = true
			break
		}
		var userID, display, effRole string
		if e := mrows.Scan(&userID, &display, &effRole); e != nil {
			mrows.Close()
			return nil, e
		}
		items = append(items, coreapi.ProjectMember{UserId: userID, DisplayName: display, Role: coreapi.PermissionRole(effRole), Sources: []coreapi.ProjectMemberSource{}})
		userIDs = append(userIDs, userID)
	}
	err = mrows.Err()
	mrows.Close()
	if err != nil {
		return nil, err
	}
	for i := range items {
		byUser[items[i].UserId] = &items[i]
	}
	if len(userIDs) > 0 {
		srows, serr := s.tx.Query(s.ctx, `SELECT s.user_id,s.role,s.kind,s.team_id,s.team_name
  FROM (
    SELECT m.user_id,m.role::text AS role,'direct' AS kind,NULL::text AS team_id,NULL::text AS team_name
      FROM project_memberships m JOIN organization_memberships o
        ON o.organization_id=$2 AND o.user_id=m.user_id
      WHERE m.project_id=$1
    UNION ALL
    SELECT tm.user_id,g.role::text,'team' AS kind,g.team_id,t.name
      FROM project_team_role_grants g JOIN teams t ON t.id=g.team_id
      JOIN team_memberships tm ON tm.team_id=g.team_id
      WHERE g.project_id=$1
  ) s WHERE s.user_id = ANY($3)
  ORDER BY s.user_id COLLATE "C",s.kind,s.team_id COLLATE "C"`, project, p.OrganizationId, userIDs)
		if serr != nil {
			return nil, serr
		}
		for srows.Next() {
			var userID, role, kind string
			var teamID, teamName *string
			if se := srows.Scan(&userID, &role, &kind, &teamID, &teamName); se != nil {
				srows.Close()
				return nil, se
			}
			member := byUser[userID]
			if member == nil {
				continue
			}
			source := coreapi.ProjectMemberSource{Kind: coreapi.ProjectMemberSourceKind(kind), Role: coreapi.PermissionRole(role), TeamId: nullable.NewNullNullable[coreapi.NullableId](), TeamName: nullable.NewNullNullable[string]()}
			if teamID != nil {
				source.TeamId = nullable.NewNullableWithValue(coreapi.NullableId(*teamID))
			}
			if teamName != nil {
				source.TeamName = nullable.NewNullableWithValue(*teamName)
			}
			member.Sources = append(member.Sources, source)
		}
		serr = srows.Err()
		srows.Close()
		if serr != nil {
			return nil, serr
		}
	}
	next := nullable.NewNullNullable[coreapi.CursorToken]()
	if hasMore && len(items) > 0 {
		next = nullable.NewNullableWithValue(coreapi.CursorToken(items[len(items)-1].UserId))
	}
	return &projectResponse{status: 200, body: coreapi.ProjectMemberList{Items: items, NextCursor: next, Total: &total}}, nil
}

func (a *API) ListTeams(ctx context.Context, r coreapi.ListTeamsRequestObject) (coreapi.ListTeamsResponseObject, error) {
	return a.projectOperation(ctx, "team-list", r.OrganizationId, r)
}
func (a *API) CreateTeam(ctx context.Context, r coreapi.CreateTeamRequestObject) (coreapi.CreateTeamResponseObject, error) {
	return a.projectOperation(ctx, "team-create", r.OrganizationId, r)
}
func (a *API) GetTeam(ctx context.Context, r coreapi.GetTeamRequestObject) (coreapi.GetTeamResponseObject, error) {
	return a.projectOperation(ctx, "team-get", r.TeamId, r)
}
func (a *API) UpdateTeam(ctx context.Context, r coreapi.UpdateTeamRequestObject) (coreapi.UpdateTeamResponseObject, error) {
	return a.projectOperation(ctx, "team-update", r.TeamId, r)
}
func (a *API) ReplaceTeamMembers(ctx context.Context, r coreapi.ReplaceTeamMembersRequestObject) (coreapi.ReplaceTeamMembersResponseObject, error) {
	return a.projectOperation(ctx, "team-members-replace", r.TeamId, r)
}
func (a *API) ListProjectMembers(ctx context.Context, r coreapi.ListProjectMembersRequestObject) (coreapi.ListProjectMembersResponseObject, error) {
	return a.projectOperation(ctx, "project-member-list", r.ProjectId, r)
}

func (p *projectResponse) VisitListTeamsResponse(w http.ResponseWriter) error  { return p.write(w) }
func (p *projectResponse) VisitCreateTeamResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitGetTeamResponse(w http.ResponseWriter) error    { return p.write(w) }
func (p *projectResponse) VisitUpdateTeamResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitReplaceTeamMembersResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectMembersResponse(w http.ResponseWriter) error {
	return p.write(w)
}
