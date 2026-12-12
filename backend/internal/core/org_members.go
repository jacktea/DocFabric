package core

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	usernames "github.com/jacktea/DocFabric/backend/internal/username"
	"github.com/oapi-codegen/nullable"
)

// P7-T002 Organization member administration. Organization roles are the
// enterprise back-office roles; they are deliberately not a Project role
// source. The roster and mutations reuse the existing admission and
// last-administrator invariants rather than adding a fifth role.
//
// P7-T009 extends the same resource with local-account lifecycle. Profile,
// status and password operations are limited to a target whose only
// Organization membership is the requesting Organization, so one
// Organization's administrator cannot take over an account that reaches
// another Organization (ADR-043).

type memberProfile struct {
	UserID      string
	DisplayName string
	Email       *string
	Username    *string
	Status      string
	HasPassword bool
	MustChange  bool
	Role        string
}

func organizationMemberETag(org string, profile memberProfile) string {
	payload := strings.Join([]string{
		"orgmember", org, profile.UserID, profile.DisplayName,
		derefString(profile.Email), derefString(profile.Username),
		profile.Status, profile.Role,
	}, "\x1f")
	return `"` + digest(payload) + `"`
}

func organizationMember(org string, profile memberProfile, administratorCount int64, includeProfile bool) coreapi.OrganizationMember {
	member := coreapi.OrganizationMember{
		UserId:            coreapi.Id(profile.UserID),
		DisplayName:       profile.DisplayName,
		Role:              coreapi.PermissionRole(profile.Role),
		LastAdministrator: profile.Role == "administrator" && administratorCount == 1,
		Etag:              organizationMemberETag(org, profile),
	}
	if includeProfile {
		member.Email = profile.Email
		member.Username = profile.Username
		member.Status = authPtr(coreapi.OrganizationMemberStatus(profile.Status))
		member.MustChangePassword = authPtr(profile.MustChange)
		member.HasPassword = authPtr(profile.HasPassword)
	}
	return member
}

func loadMemberProfile(ctx context.Context, q rowQuerier, org, user string, forUpdate bool) (*memberProfile, error) {
	query := `SELECT m.role::text,u.display_name,u.email,u.username,u.status,u.must_change_password,
  (u.password_hash IS NOT NULL)
  FROM organization_memberships m JOIN users u ON u.id=m.user_id
  WHERE m.organization_id=$1 AND m.user_id=$2`
	if forUpdate {
		query += " FOR UPDATE OF m,u"
	}
	var profile memberProfile
	err := q.QueryRow(ctx, query, org, user).Scan(
		&profile.Role, &profile.DisplayName, &profile.Email, &profile.Username,
		&profile.Status, &profile.MustChange, &profile.HasPassword)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	profile.UserID = user
	return &profile, nil
}

// organizationForMutation is organization() with the Organization row taken
// FOR UPDATE instead of FOR SHARE. Any organization_memberships write fires
// advance_organization_permissions(), which itself UPDATEs the organizations
// row; two concurrent writers that each hold FOR SHARE would both wait for the
// other's FOR SHARE before the trigger can take its exclusive lock (40P01).
// Membership mutations therefore serialize on the Organization row up front
// while read paths keep the cheaper FOR SHARE.
func (s *projectSession) organizationForMutation(id string) (string, *projectResponse, error) {
	if !idPattern.MatchString(id) {
		return "", invalid("/organizationId"), nil
	}
	if s.auth != nil && s.auth.OrganizationScope != nil && *s.auth.OrganizationScope != id {
		return "", problem("NOT_FOUND"), nil
	}
	var generation int64
	if err := s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1 FOR UPDATE", id).Scan(&generation); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", problem("NOT_FOUND"), nil
		}
		return "", nil, err
	}
	if s.orgGenerations == nil {
		s.orgGenerations = make(map[string]int64, 1)
	}
	s.orgGenerations[id] = generation
	var role string
	err := s.tx.QueryRow(s.ctx, `SELECT role FROM organization_memberships WHERE organization_id=$1 AND user_id=$2 `, id, s.principal).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	return role, nil, err
}

func (s *projectSession) organizationMemberCounts(org string) (int64, error) {
	var administrators int64
	err := s.tx.QueryRow(s.ctx, "SELECT count(*) FROM organization_memberships WHERE organization_id=$1 AND role='administrator'", org).Scan(&administrators)
	return administrators, err
}

func (s *projectSession) targetOrganizationCount(user string) (int64, error) {
	var count int64
	err := s.tx.QueryRow(s.ctx, "SELECT count(*) FROM organization_memberships WHERE user_id=$1", user).Scan(&count)
	return count, err
}

// allocateUsername returns an explicit username after a global uniqueness
// check, or the first free derived candidate. The unique index remains the
// final authority for concurrent inserts.
func (s *projectSession) allocateUsername(base string, explicit bool) (string, bool, error) {
	if explicit {
		var exists bool
		if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM users WHERE username=$1)", base).Scan(&exists); err != nil {
			return "", false, err
		}
		return base, !exists, nil
	}
	for suffix := 1; suffix <= 1000; suffix++ {
		candidate := usernames.Candidate(base, suffix)
		var exists bool
		if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM users WHERE username=$1)", candidate).Scan(&exists); err != nil {
			return "", false, err
		}
		if !exists {
			return candidate, true, nil
		}
	}
	return "", false, nil
}

func (s *projectSession) listOrganizationMembers(org string, q url.Values) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	requesterRole, reject, err := s.organization(org)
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
	administrators, err := s.organizationMemberCounts(org)
	if err != nil {
		return nil, err
	}
	whereSQL := ` WHERE o.organization_id=$1
  AND ($2='' OR strpos(lower(o.user_id),lower($2))>0 OR strpos(lower(u.display_name),lower($2))>0 OR strpos(lower(COALESCE(u.email,'')),lower($2))>0 OR strpos(lower(COALESCE(u.username,'')),lower($2))>0)
  AND ($3='' OR o.role::text=$3)`
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM organization_memberships o JOIN users u ON u.id=o.user_id`+whereSQL,
		org, keyword, roleFilter).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT o.user_id,u.display_name,u.email,u.username,u.status,u.must_change_password,
  (u.password_hash IS NOT NULL),o.role::text
  FROM organization_memberships o JOIN users u ON u.id=o.user_id`+whereSQL+`
  AND ($4='' OR o.user_id COLLATE "C" > $4 COLLATE "C")
  ORDER BY o.user_id COLLATE "C" LIMIT $5`, org, keyword, roleFilter, cursor, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.OrganizationMember{}
	var next nullable.Nullable[coreapi.CursorToken]
	next = nullable.NewNullNullable[coreapi.CursorToken]()
	includeProfile := requesterRole == "administrator"
	count := 0
	for rows.Next() {
		count++
		if count > limit {
			break
		}
		var profile memberProfile
		if err := rows.Scan(&profile.UserID, &profile.DisplayName, &profile.Email, &profile.Username,
			&profile.Status, &profile.MustChange, &profile.HasPassword, &profile.Role); err != nil {
			return nil, err
		}
		items = append(items, organizationMember(org, profile, administrators, includeProfile))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if count > limit {
		next = nullable.NewNullableWithValue(coreapi.CursorToken(items[len(items)-1].UserId))
	}
	return &projectResponse{status: 200, body: coreapi.OrganizationMemberList{Items: items, NextCursor: next, Total: &total}}, nil
}

func (s *projectSession) createOrganizationMember(org string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	role, reject, err := s.organizationForMutation(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	body := s.wire.body
	for k := range body {
		switch k {
		case "userId", "email", "displayName", "username", "initialPassword", "role":
		default:
			return invalid(""), nil
		}
	}
	memberRole := field(body, "role")
	if len(actionsFor(memberRole)) == 0 {
		return invalid("/role"), nil
	}
	userID := field(body, "userId")
	email := normalizeEmail(field(body, "email"))
	if (userID == "") == (email == "") {
		return invalid("/userId"), nil
	}

	var profile memberProfile
	if userID != "" {
		if !idPattern.MatchString(userID) {
			return invalid("/userId"), nil
		}
		if field(body, "displayName") != "" || field(body, "initialPassword") != "" || field(body, "username") != "" {
			return invalid("/userId"), nil
		}
		existing, err := loadMemberProfile(s.ctx, s.tx, org, userID, false)
		if err != nil {
			return nil, err
		}
		if existing != nil {
			return problem("MEMBERSHIP_EXISTS"), nil
		}
		var displayName, status string
		var existingEmail, existingUsername *string
		var mustChange, hasPassword bool
		err = s.tx.QueryRow(s.ctx, `SELECT display_name,email,username,status,must_change_password,
  (password_hash IS NOT NULL) FROM users WHERE id=$1`, userID).
			Scan(&displayName, &existingEmail, &existingUsername, &status, &mustChange, &hasPassword)
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("/userId"), nil
		}
		if err != nil {
			return nil, err
		}
		profile = memberProfile{
			UserID: userID, DisplayName: displayName, Email: existingEmail, Username: existingUsername,
			Status: status, HasPassword: hasPassword, MustChange: mustChange, Role: memberRole,
		}
	} else {
		if !validEmail(email) {
			return invalid("/email"), nil
		}
		displayName := strings.TrimSpace(field(body, "displayName"))
		if displayName == "" || len(displayName) > 200 {
			return invalid("/displayName"), nil
		}
		initialPassword := field(body, "initialPassword")
		requestedUsername := usernames.Normalize(field(body, "username"))
		if requestedUsername != "" && !usernames.Valid(requestedUsername) {
			return invalid("/username"), nil
		}
		base := requestedUsername
		explicit := base != ""
		if !explicit {
			base = usernames.DeriveFromEmail(email)
		}
		loginName, allocated, err := s.allocateUsername(base, explicit)
		if err != nil {
			return nil, err
		}
		if !allocated {
			return problem("USERNAME_EXISTS"), nil
		}
		if !validatePassword(initialPassword, email, displayName, loginName) {
			return invalid("/initialPassword"), nil
		}
		hash, err := hashPassword(initialPassword)
		if err != nil {
			return nil, err
		}
		userID = newEntityID("usr")
		_, err = s.tx.Exec(s.ctx, `INSERT INTO users(id,display_name,email,username,password_hash,must_change_password,status)
  VALUES($1,$2,$3,$4,$5,true,'active')`, userID, displayName, email, loginName, hash)
		if err != nil {
			if pgUniqueViolation(err) {
				var pgErr *pgconn.PgError
				if errors.As(err, &pgErr) && pgErr.ConstraintName == "users_username_unique" {
					return problem("USERNAME_EXISTS"), nil
				}
				return problem("EMAIL_EXISTS"), nil
			}
			return nil, err
		}
		profile = memberProfile{
			UserID: userID, DisplayName: displayName, Email: &email, Username: &loginName,
			Status: "active", HasPassword: true, MustChange: true, Role: memberRole,
		}
	}

	if _, err := s.tx.Exec(s.ctx, "INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,$3)", org, userID, memberRole); err != nil {
		if pgUniqueViolation(err) {
			return problem("MEMBERSHIP_EXISTS"), nil
		}
		return nil, err
	}
	administrators, err := s.organizationMemberCounts(org)
	if err != nil {
		return nil, err
	}
	member := organizationMember(org, profile, administrators, true)
	return &projectResponse{status: 201, body: member, etag: organizationMemberETag(org, profile)}, nil
}

func (s *projectSession) updateOrganizationMember(org, user string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	if !idPattern.MatchString(user) {
		return invalid("/userId"), nil
	}
	role, reject, err := s.organizationForMutation(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	body := s.wire.body
	for k := range body {
		switch k {
		case "role", "displayName", "email", "username", "status":
		default:
			return invalid(""), nil
		}
	}
	if len(body) == 0 {
		return invalid(""), nil
	}
	current, err := loadMemberProfile(s.ctx, s.tx, org, user, true)
	if err != nil {
		return nil, err
	}
	if current == nil {
		return problem("NOT_FOUND"), nil
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if conditions[0] != organizationMemberETag(org, *current) {
		return problem("RESOURCE_CONFLICT"), nil
	}

	nextRole := current.Role
	if _, ok := body["role"]; ok {
		nextRole = field(body, "role")
		if len(actionsFor(nextRole)) == 0 {
			return invalid("/role"), nil
		}
	}
	if current.Role == "administrator" && nextRole != "administrator" {
		administrators, err := s.lockOrganizationAdministrators(org)
		if err != nil {
			return nil, err
		}
		if len(administrators) == 1 && administrators[0] == user {
			return problem("LAST_ADMINISTRATOR"), nil
		}
	}

	nextDisplayName := current.DisplayName
	if _, ok := body["displayName"]; ok {
		nextDisplayName = strings.TrimSpace(field(body, "displayName"))
		if nextDisplayName == "" || len(nextDisplayName) > 200 {
			return invalid("/displayName"), nil
		}
	}
	nextEmail := current.Email
	if _, ok := body["email"]; ok {
		normalized := normalizeEmail(field(body, "email"))
		if !validEmail(normalized) {
			return invalid("/email"), nil
		}
		nextEmail = &normalized
	}
	nextUsername := current.Username
	if _, ok := body["username"]; ok {
		normalized := usernames.Normalize(field(body, "username"))
		if !usernames.Valid(normalized) {
			return invalid("/username"), nil
		}
		var exists bool
		if err := s.tx.QueryRow(s.ctx,
			"SELECT EXISTS(SELECT 1 FROM users WHERE username=$1 AND id<>$2)",
			normalized, user).Scan(&exists); err != nil {
			return nil, err
		}
		if exists {
			return problem("USERNAME_EXISTS"), nil
		}
		nextUsername = &normalized
	}
	nextStatus := current.Status
	if _, ok := body["status"]; ok {
		nextStatus = field(body, "status")
		if nextStatus != "active" && nextStatus != "disabled" {
			return invalid("/status"), nil
		}
		if nextStatus == "disabled" && user == s.principal {
			return problem("CANNOT_DISABLE_SELF"), nil
		}
	}

	profileChange := nextDisplayName != current.DisplayName || nextStatus != current.Status ||
		derefString(nextEmail) != derefString(current.Email) ||
		derefString(nextUsername) != derefString(current.Username)
	if profileChange {
		count, err := s.targetOrganizationCount(user)
		if err != nil {
			return nil, err
		}
		if count > 1 {
			return problem("USER_HAS_OTHER_ORGANIZATIONS"), nil
		}
	}

	if nextRole != current.Role {
		if _, err := s.tx.Exec(s.ctx, "UPDATE organization_memberships SET role=$3 WHERE organization_id=$1 AND user_id=$2", org, user, nextRole); err != nil {
			var pgerr *pgconn.PgError
			if errors.As(err, &pgerr) && pgerr.Code == "23514" && pgerr.Message == "LAST_ADMINISTRATOR" {
				return problem("LAST_ADMINISTRATOR"), nil
			}
			return nil, err
		}
	}
	if profileChange {
		var emailValue, usernameValue any
		if nextEmail != nil {
			emailValue = *nextEmail
		}
		if nextUsername != nil {
			usernameValue = *nextUsername
		}
		if _, err := s.tx.Exec(s.ctx, `UPDATE users SET display_name=$1,email=$2,username=$3,status=$4,updated_at=clock_timestamp()
  WHERE id=$5`, nextDisplayName, emailValue, usernameValue, nextStatus, user); err != nil {
			if pgUniqueViolation(err) {
				var pgErr *pgconn.PgError
				if errors.As(err, &pgErr) && pgErr.ConstraintName == "users_username_unique" {
					return problem("USERNAME_EXISTS"), nil
				}
				return problem("EMAIL_EXISTS"), nil
			}
			return nil, err
		}
		if nextStatus == "disabled" && current.Status != "disabled" {
			if _, err := s.tx.Exec(s.ctx, `UPDATE auth_sessions SET revoked_at=clock_timestamp()
  WHERE user_id=$1 AND revoked_at IS NULL`, user); err != nil {
				return nil, err
			}
			if _, err := s.tx.Exec(s.ctx, `UPDATE identity_credentials SET revoked_at=clock_timestamp()
  WHERE user_id=$1 AND revoked_at IS NULL`, user); err != nil {
				return nil, err
			}
		}
	}

	updated, err := loadMemberProfile(s.ctx, s.tx, org, user, false)
	if err != nil {
		return nil, err
	}
	administrators, err := s.organizationMemberCounts(org)
	if err != nil {
		return nil, err
	}
	member := organizationMember(org, *updated, administrators, true)
	return &projectResponse{status: 200, body: member, etag: organizationMemberETag(org, *updated)}, nil
}

func (s *projectSession) resetOrganizationMemberPassword(org, user string) (*projectResponse, error) {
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
	if user == s.principal {
		return problem("SELF_PASSWORD_RESET"), nil
	}
	profile, err := loadMemberProfile(s.ctx, s.tx, org, user, true)
	if err != nil {
		return nil, err
	}
	if profile == nil {
		return problem("NOT_FOUND"), nil
	}
	count, err := s.targetOrganizationCount(user)
	if err != nil {
		return nil, err
	}
	if count > 1 {
		return problem("USER_HAS_OTHER_ORGANIZATIONS"), nil
	}
	body := s.wire.body
	for k := range body {
		if k != "password" {
			return invalid(""), nil
		}
	}
	supplied := field(body, "password")
	generated := supplied == ""
	password := supplied
	if generated {
		password = randomSecretToken()
	}
	if !validatePassword(password, derefString(profile.Email), profile.DisplayName, derefString(profile.Username)) {
		return invalid("/password"), nil
	}
	hash, err := hashPassword(password)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE users SET password_hash=$1,must_change_password=true,updated_at=clock_timestamp()
  WHERE id=$2`, hash, user); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE auth_sessions SET revoked_at=clock_timestamp()
  WHERE user_id=$1 AND revoked_at IS NULL`, user); err != nil {
		return nil, err
	}
	result := coreapi.ResetOrganizationMemberPasswordResult{MustChangePassword: true}
	if generated {
		result.TemporaryPassword = &password
	}
	return &projectResponse{status: 200, body: result}, nil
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
	role, reject, err := s.organizationForMutation(org)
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

func (a *API) ResetOrganizationMemberPassword(ctx context.Context, r coreapi.ResetOrganizationMemberPasswordRequestObject) (coreapi.ResetOrganizationMemberPasswordResponseObject, error) {
	return a.projectOperation(ctx, "organization-member-password-reset", r.OrganizationId, string(r.UserId))
}
