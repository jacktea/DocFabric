package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/password"
	usernames "github.com/jacktea/DocFabric/backend/internal/username"
)

// ADR-043 login throttling and multi-Organization selection policy. Password
// hashing and the password policy live in internal/password so the trusted
// bootstrap command uses exactly the same Argon2id format.
const (
	loginWindow       = 15 * time.Minute
	loginLockDuration = 15 * time.Minute
	loginMaxFailures  = 5
	loginSelectionTTL = 5 * time.Minute
)

var (
	emailPattern = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	// A valid hash used only to equalize account-existence timing.
	dummyPasswordHash = func() string {
		hash, _ := password.Hash("docfabric timing equalization value")
		return hash
	}()
)

func authPtr[T any](value T) *T { return &value }

func normalizeEmail(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func validEmail(value string) bool {
	return len(value) >= 3 && len(value) <= 320 && emailPattern.MatchString(value)
}

func validatePassword(value, email, displayName, username string) bool {
	return password.Validate(value, email, displayName, username)
}

func hashPassword(value string) (string, error) {
	return password.Hash(value)
}

func verifyPassword(encoded, value string) bool {
	return password.Verify(encoded, value)
}

func (a *API) tooManyAttempts(retry time.Duration) *projectResponse {
	response := problem("TOO_MANY_ATTEMPTS")
	seconds := int(math.Ceil(retry.Seconds()))
	if seconds < 1 {
		seconds = 1
	}
	response.retryAfter = seconds
	return response
}

// createPasswordSession inserts one Organization-scoped password session and
// returns the raw cookie token plus the response representation.
func (a *API) createPasswordSession(ctx context.Context, tx pgx.Tx, userID, displayName string, email, username *string, organizationID, organizationName, role string, mustChange bool) (string, coreapi.AuthSession, error) {
	token := randomSecretToken()
	sessionID := newEntityID("sess")
	var expires time.Time
	err := tx.QueryRow(ctx, `INSERT INTO auth_sessions
  (id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at)
  VALUES ($1,$2,$3,NULL,'password',$4,clock_timestamp()+$5::interval)
  RETURNING expires_at`,
		sessionID, organizationID, userID, digest(token),
		fmt.Sprintf("%d seconds", int(a.sessionTTL().Seconds()))).Scan(&expires)
	if err != nil {
		return "", coreapi.AuthSession{}, err
	}
	body := coreapi.AuthSession{
		PrincipalId:        coreapi.Id(userID),
		DisplayName:        displayName,
		Email:              email,
		Username:           username,
		OrganizationId:     coreapi.Id(organizationID),
		OrganizationName:   authPtr(organizationName),
		Role:               authPtr(coreapi.PermissionRole(role)),
		AuthMethod:         authPtr(coreapi.AuthSessionAuthMethod("password")),
		MustChangePassword: authPtr(mustChange),
		ExpiresAt:          expires,
	}
	return token, body, nil
}

type localAccount struct {
	ID           string
	DisplayName  string
	Email        *string
	Username     *string
	PasswordHash *string
	Status       string
	MustChange   bool
}

type loginIdentifierKind int

const (
	loginByEmail loginIdentifierKind = iota
	loginByUsername
)

func loadLocalAccount(ctx context.Context, q rowQuerier, kind loginIdentifierKind, value string, forUpdate bool) (*localAccount, error) {
	column := "email"
	if kind == loginByUsername {
		column = "username"
	}
	query := `SELECT id,display_name,email,username,password_hash,status,must_change_password
  FROM users WHERE ` + column + `=$1`
	if forUpdate {
		query += " FOR UPDATE"
	}
	var account localAccount
	err := q.QueryRow(ctx, query, value).Scan(
		&account.ID, &account.DisplayName, &account.Email, &account.Username,
		&account.PasswordHash, &account.Status, &account.MustChange)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &account, nil
}

type membershipRow struct {
	OrganizationID   string
	OrganizationName string
	Role             string
}

func loadMemberships(ctx context.Context, q rowQuerier, userID string) ([]membershipRow, error) {
	rows, err := q.Query(ctx, `SELECT m.organization_id,o.name,m.role::text
  FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
  WHERE m.user_id=$1 ORDER BY o.name COLLATE "C", m.organization_id COLLATE "C"`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []membershipRow
	for rows.Next() {
		var row membershipRow
		if err := rows.Scan(&row.OrganizationID, &row.OrganizationName, &row.Role); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

// passwordLogin is the anonymous username-or-email/password entry point. A
// failed login commits its throttle row through authTx; a successful one
// clears it. The throttle bucket is keyed by the resolved account identity so
// alternating between username and email cannot bypass the lockout.
func (a *API) passwordLogin(ctx context.Context, body map[string]json.RawMessage, request *http.Request) (*projectResponse, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	if reject := a.csrfReject(request); reject != nil {
		return reject, nil
	}
	for key := range body {
		switch key {
		case "email", "username", "password", "organizationId":
		default:
			return invalid(""), nil
		}
	}
	email := normalizeEmail(field(body, "email"))
	loginName := usernames.Normalize(field(body, "username"))
	plain := field(body, "password")
	requestedOrganization := field(body, "organizationId")
	if (email == "") == (loginName == "") {
		return invalid("/email"), nil
	}
	kind := loginByEmail
	if email != "" {
		if !validEmail(email) {
			return invalid("/email"), nil
		}
	} else {
		if !usernames.Valid(loginName) {
			return invalid("/username"), nil
		}
		kind = loginByUsername
	}
	identifier := email
	if kind == loginByUsername {
		identifier = loginName
	}
	if plain == "" || len(plain) > password.Max {
		return invalid("/email"), nil
	}
	if requestedOrganization != "" && !idPattern.MatchString(requestedOrganization) {
		return invalid("/organizationId"), nil
	}
	return a.authTx(ctx, func(tx pgx.Tx) (*projectResponse, error) {
		account, err := loadLocalAccount(ctx, tx, kind, identifier, true)
		if err != nil {
			return nil, err
		}
		if account == nil || account.PasswordHash == nil || account.Status != "active" {
			_ = verifyPassword(dummyPasswordHash, plain)
			return problem("UNAUTHENTICATED"), nil
		}

		throttleKey := digest("login\x1fuser\x1f" + account.ID)
		var failedCount int
		var windowStarted time.Time
		var lockedUntil *time.Time
		var now time.Time
		if err := tx.QueryRow(ctx, "SELECT clock_timestamp()").Scan(&now); err != nil {
			return nil, err
		}
		err = tx.QueryRow(ctx, `SELECT failed_count,window_started_at,locked_until
  FROM auth_login_throttles WHERE identifier_hash=$1 FOR UPDATE`, throttleKey).
			Scan(&failedCount, &windowStarted, &lockedUntil)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		if lockedUntil != nil && lockedUntil.After(now) {
			return a.tooManyAttempts(lockedUntil.Sub(now)), nil
		}

		ok := verifyPassword(*account.PasswordHash, plain)
		if !ok {
			count := 1
			window := now
			if failedCount > 0 && now.Sub(windowStarted) < loginWindow {
				count = failedCount + 1
				window = windowStarted
			}
			var lock *time.Time
			if count >= loginMaxFailures {
				value := now.Add(loginLockDuration)
				lock = &value
			}
			if _, err := tx.Exec(ctx, `INSERT INTO auth_login_throttles
  (identifier_hash,failed_count,window_started_at,locked_until,updated_at)
  VALUES ($1,$2,$3,$4,clock_timestamp())
  ON CONFLICT (identifier_hash) DO UPDATE SET
    failed_count=EXCLUDED.failed_count,
    window_started_at=EXCLUDED.window_started_at,
    locked_until=EXCLUDED.locked_until,
    updated_at=clock_timestamp()`, throttleKey, count, window, lock); err != nil {
				return nil, err
			}
			if lock != nil {
				return a.tooManyAttempts(loginLockDuration), nil
			}
			return problem("UNAUTHENTICATED"), nil
		}
		if _, err := tx.Exec(ctx, "DELETE FROM auth_login_throttles WHERE identifier_hash=$1", throttleKey); err != nil {
			return nil, err
		}

		memberships, err := loadMemberships(ctx, tx, account.ID)
		if err != nil {
			return nil, err
		}
		if len(memberships) == 0 {
			return problem("ORGANIZATION_ACCESS_DENIED"), nil
		}
		if requestedOrganization != "" {
			for _, membership := range memberships {
				if membership.OrganizationID == requestedOrganization {
					token, session, err := a.createPasswordSession(ctx, tx,
						account.ID, account.DisplayName, account.Email, account.Username,
						membership.OrganizationID, membership.OrganizationName,
						membership.Role, account.MustChange)
					if err != nil {
						return nil, err
					}
					return &projectResponse{
						status:    http.StatusOK,
						body:      coreapi.PasswordLoginResult{Status: "authenticated", Session: &session},
						setCookie: []string{a.sessionCookie(token, int(a.sessionTTL().Seconds()))},
					}, nil
				}
			}
			return problem("ORGANIZATION_ACCESS_DENIED"), nil
		}
		if len(memberships) == 1 {
			membership := memberships[0]
			token, session, err := a.createPasswordSession(ctx, tx,
				account.ID, account.DisplayName, account.Email, account.Username,
				membership.OrganizationID, membership.OrganizationName,
				membership.Role, account.MustChange)
			if err != nil {
				return nil, err
			}
			return &projectResponse{
				status:    http.StatusOK,
				body:      coreapi.PasswordLoginResult{Status: "authenticated", Session: &session},
				setCookie: []string{a.sessionCookie(token, int(a.sessionTTL().Seconds()))},
			}, nil
		}

		selection := randomSecretToken()
		if _, err := tx.Exec(ctx, `INSERT INTO auth_login_selections
  (token_hash,user_id,expires_at) VALUES ($1,$2,clock_timestamp()+$3::interval)`,
			digest(selection), account.ID, fmt.Sprintf("%d seconds", int(loginSelectionTTL.Seconds()))); err != nil {
			return nil, err
		}
		organizations := make([]coreapi.AuthOrganization, 0, len(memberships))
		for _, membership := range memberships {
			organizations = append(organizations, coreapi.AuthOrganization{
				OrganizationId: coreapi.Id(membership.OrganizationID),
				Name:           membership.OrganizationName,
				Role:           coreapi.PermissionRole(membership.Role),
				Current:        false,
			})
		}
		return &projectResponse{
			status: http.StatusOK,
			body: coreapi.PasswordLoginResult{
				Status:         "organization_selection_required",
				SelectionToken: &selection,
				Organizations:  &organizations,
			},
		}, nil
	})
}

func (a *API) selectLoginOrganization(ctx context.Context, body map[string]json.RawMessage, request *http.Request) (*projectResponse, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	if reject := a.csrfReject(request); reject != nil {
		return reject, nil
	}
	for key := range body {
		switch key {
		case "selectionToken", "organizationId":
		default:
			return invalid(""), nil
		}
	}
	selection := field(body, "selectionToken")
	organizationID := field(body, "organizationId")
	if len(selection) < 16 || len(selection) > 512 {
		return invalid("/selectionToken"), nil
	}
	if !idPattern.MatchString(organizationID) {
		return invalid("/organizationId"), nil
	}
	return a.authTx(ctx, func(tx pgx.Tx) (*projectResponse, error) {
		var userID string
		err := tx.QueryRow(ctx, `UPDATE auth_login_selections SET consumed_at=clock_timestamp()
  WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()
  RETURNING user_id`, digest(selection)).Scan(&userID)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("LOGIN_SELECTION_INVALID"), nil
		}
		if err != nil {
			return nil, err
		}
		var displayName, status string
		var email, loginName *string
		var mustChange bool
		err = tx.QueryRow(ctx, `SELECT display_name,email,username,status,must_change_password
  FROM users WHERE id=$1 FOR UPDATE`, userID).Scan(&displayName, &email, &loginName, &status, &mustChange)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && status != "active") {
			return problem("LOGIN_SELECTION_INVALID"), nil
		}
		if err != nil {
			return nil, err
		}
		var organizationName, role string
		err = tx.QueryRow(ctx, `SELECT o.name,m.role::text
  FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
  WHERE m.organization_id=$1 AND m.user_id=$2`, organizationID, userID).Scan(&organizationName, &role)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("ORGANIZATION_ACCESS_DENIED"), nil
		}
		if err != nil {
			return nil, err
		}
		token, session, err := a.createPasswordSession(ctx, tx,
			userID, displayName, email, loginName, organizationID, organizationName, role, mustChange)
		if err != nil {
			return nil, err
		}
		return &projectResponse{
			status:    http.StatusOK,
			body:      session,
			setCookie: []string{a.sessionCookie(token, int(a.sessionTTL().Seconds()))},
		}, nil
	})
}

func (s *projectSession) listAuthOrganizations() (*projectResponse, error) {
	query := `SELECT m.organization_id,o.name,m.role::text
  FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
  WHERE m.user_id=$1`
	args := []any{s.principal}
	// A console-issued token is scoped to one Organization. A browser session
	// still lists all of the user's memberships so the Hub can offer switching;
	// listing never grants access to another scope.
	if s.auth.Method == "bearer" && s.auth.OrganizationScope != nil {
		query += " AND m.organization_id=$2"
		args = append(args, *s.auth.OrganizationScope)
	}
	query += ` ORDER BY o.name COLLATE "C", m.organization_id COLLATE "C"`
	rows, err := s.tx.Query(s.ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.AuthOrganization{}
	for rows.Next() {
		var organizationID, name, role string
		if err := rows.Scan(&organizationID, &name, &role); err != nil {
			return nil, err
		}
		current := s.auth.OrganizationScope != nil && *s.auth.OrganizationScope == organizationID
		items = append(items, coreapi.AuthOrganization{
			OrganizationId: coreapi.Id(organizationID),
			Name:           name,
			Role:           coreapi.PermissionRole(role),
			Current:        current,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: coreapi.AuthOrganizationList{Items: items}}, nil
}

func (s *projectSession) switchAuthOrganization() (*projectResponse, error) {
	if s.auth.Method == "bearer" {
		return problem("UNAUTHENTICATED"), nil
	}
	if s.auth.Method == "oidc" {
		return problem("ORGANIZATION_SWITCH_REQUIRES_LOGIN"), nil
	}
	body := s.wire.body
	for key := range body {
		if key != "organizationId" {
			return invalid(""), nil
		}
	}
	organizationID := field(body, "organizationId")
	if !idPattern.MatchString(organizationID) {
		return invalid("/organizationId"), nil
	}
	// Lock the target Organization and membership before updating auth_sessions
	// so concurrent membership removal follows org -> membership -> auth_sessions.
	if reject, err := s.lockOrgScope(organizationID, AccessRead); reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusNotFound {
			return problem("ORGANIZATION_ACCESS_DENIED"), nil
		}
		return reject, err
	}
	var organizationName, role, status string
	var email, loginName *string
	var displayName string
	var sessionActive bool
	err := s.tx.QueryRow(s.ctx, `SELECT o.name,m.role::text,u.display_name,u.email,u.username,u.status,
  EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id=$3 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp())
  FROM organization_memberships m
  JOIN organizations o ON o.id=m.organization_id
  JOIN users u ON u.id=m.user_id
  WHERE m.organization_id=$1 AND m.user_id=$2
  FOR SHARE OF m`, organizationID, s.principal, s.auth.SessionID).
		Scan(&organizationName, &role, &displayName, &email, &loginName, &status, &sessionActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("ORGANIZATION_ACCESS_DENIED"), nil
	}
	if err != nil {
		return nil, err
	}
	if status != "active" || !sessionActive {
		return problem("UNAUTHENTICATED"), nil
	}
	tag, err := s.tx.Exec(s.ctx, `UPDATE auth_sessions SET revoked_at=clock_timestamp()
  WHERE id=$1 AND revoked_at IS NULL`, s.auth.SessionID)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return problem("UNAUTHENTICATED"), nil
	}
	token, session, err := s.api.createPasswordSession(s.ctx, s.tx,
		s.principal, displayName, email, loginName, organizationID, organizationName, role, false)
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status:    http.StatusOK,
		body:      session,
		setCookie: []string{s.api.sessionCookie(token, int(s.api.sessionTTL().Seconds()))},
	}, nil
}

func (s *projectSession) changeAuthPassword() (*projectResponse, error) {
	if s.auth.Method == "bearer" {
		return problem("UNAUTHENTICATED"), nil
	}
	body := s.wire.body
	for key := range body {
		switch key {
		case "currentPassword", "newPassword":
		default:
			return invalid(""), nil
		}
	}
	currentPassword := field(body, "currentPassword")
	newPassword := field(body, "newPassword")
	if currentPassword == "" || len(currentPassword) > password.Max {
		return invalid("/currentPassword"), nil
	}
	var hash *string
	var displayName, status string
	var email, loginName *string
	err := s.tx.QueryRow(s.ctx, `SELECT password_hash,display_name,email,username,status FROM users
  WHERE id=$1 FOR UPDATE`, s.principal).Scan(&hash, &displayName, &email, &loginName, &status)
	if err != nil {
		return nil, err
	}
	if status != "active" {
		return problem("UNAUTHENTICATED"), nil
	}
	var sessionActive bool
	err = s.tx.QueryRow(s.ctx, `SELECT true FROM auth_sessions
  WHERE id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`, s.auth.SessionID).Scan(&sessionActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("UNAUTHENTICATED"), nil
	}
	if err != nil {
		return nil, err
	}
	if hash == nil {
		return problem("PASSWORD_NOT_SET"), nil
	}
	if !verifyPassword(*hash, currentPassword) {
		return problem("UNAUTHENTICATED"), nil
	}
	if !validatePassword(newPassword, derefString(email), displayName, derefString(loginName)) {
		return invalid("/newPassword"), nil
	}
	if newPassword == currentPassword {
		return invalid("/newPassword"), nil
	}
	newHash, err := hashPassword(newPassword)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE users SET password_hash=$1,must_change_password=false,updated_at=clock_timestamp()
  WHERE id=$2`, newHash, s.principal); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE auth_sessions SET revoked_at=clock_timestamp()
  WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL`, s.principal, s.auth.SessionID); err != nil {
		return nil, err
	}
	token := randomSecretToken()
	var expires time.Time
	err = s.tx.QueryRow(s.ctx, `UPDATE auth_sessions SET token_hash=$1,expires_at=clock_timestamp()+$2::interval
  WHERE id=$3 AND revoked_at IS NULL RETURNING expires_at`,
		digest(token), fmt.Sprintf("%d seconds", int(s.api.sessionTTL().Seconds())), s.auth.SessionID).
		Scan(&expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("UNAUTHENTICATED"), nil
	}
	if err != nil {
		return nil, err
	}
	var organizationName, role string
	if err := s.tx.QueryRow(s.ctx, `SELECT o.name,m.role::text
  FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
  WHERE m.organization_id=$1 AND m.user_id=$2`, *s.auth.OrganizationScope, s.principal).
		Scan(&organizationName, &role); err != nil {
		return nil, err
	}
	bodyOut := coreapi.AuthSession{
		PrincipalId:        coreapi.Id(s.principal),
		DisplayName:        displayName,
		Email:              email,
		Username:           loginName,
		OrganizationId:     coreapi.Id(*s.auth.OrganizationScope),
		OrganizationName:   authPtr(organizationName),
		Role:               authPtr(coreapi.PermissionRole(role)),
		AuthMethod:         authPtr(coreapi.AuthSessionAuthMethod(s.auth.Method)),
		MustChangePassword: authPtr(false),
		ExpiresAt:          expires,
	}
	return &projectResponse{
		status:    http.StatusOK,
		body:      bodyOut,
		setCookie: []string{s.api.sessionCookie(token, int(s.api.sessionTTL().Seconds()))},
	}, nil
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// pgUniqueViolation reports whether err is a unique-constraint violation.
func pgUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// Strict-interface methods for the password/session operations. ProjectHandler
// intercepts them and supplies the raw request/body; the typed fallback keeps
// the generated interface complete and usable for direct handler tests.
func strictBody(body any) map[string]json.RawMessage {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil
	}
	var result map[string]json.RawMessage
	if json.Unmarshal(encoded, &result) != nil {
		return nil
	}
	return result
}

func (a *API) LoginWithPassword(ctx context.Context, r coreapi.LoginWithPasswordRequestObject) (coreapi.LoginWithPasswordResponseObject, error) {
	if wire, ok := ctx.Value(projectWireKey{}).(*projectWire); ok {
		return a.passwordLogin(ctx, wire.body, wire.request)
	}
	if r.Body == nil {
		return invalid(""), nil
	}
	return a.passwordLogin(ctx, strictBody(r.Body), &http.Request{Method: http.MethodPost, Header: http.Header{}})
}

func (a *API) SelectLoginOrganization(ctx context.Context, r coreapi.SelectLoginOrganizationRequestObject) (coreapi.SelectLoginOrganizationResponseObject, error) {
	if wire, ok := ctx.Value(projectWireKey{}).(*projectWire); ok {
		return a.selectLoginOrganization(ctx, wire.body, wire.request)
	}
	if r.Body == nil {
		return invalid(""), nil
	}
	return a.selectLoginOrganization(ctx, strictBody(r.Body), &http.Request{Method: http.MethodPost, Header: http.Header{}})
}

func (a *API) ListAuthOrganizations(ctx context.Context, r coreapi.ListAuthOrganizationsRequestObject) (coreapi.ListAuthOrganizationsResponseObject, error) {
	return a.projectOperation(ctx, "auth-organizations", "", r)
}

func (a *API) SwitchAuthOrganization(ctx context.Context, r coreapi.SwitchAuthOrganizationRequestObject) (coreapi.SwitchAuthOrganizationResponseObject, error) {
	return a.projectOperation(ctx, "auth-switch-organization", "", r)
}

func (a *API) ChangeAuthPassword(ctx context.Context, r coreapi.ChangeAuthPasswordRequestObject) (coreapi.ChangeAuthPasswordResponseObject, error) {
	return a.projectOperation(ctx, "auth-password-change", "", r)
}
