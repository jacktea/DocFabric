package core

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"
)

const (
	apiTokenScopeReadOnly  = "read_only"
	apiTokenScopeReadWrite = "read_write"
)

// authPrincipal is the single result of the shared bearer/cookie resolver.
// OrganizationScope is nil only for a trusted bootstrap bearer credential;
// browser sessions and console-issued API tokens always carry a scope.
type authPrincipal struct {
	UserID             string
	DisplayName        string
	Email              *string
	OrganizationScope  *string
	Method             string // bearer | oidc | password
	AccessScope        string // read_only | read_write
	SessionID          string
	CredentialID       string
	MustChangePassword bool
}

type rowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// authenticateRequest resolves one credential without taking credential row
// locks up front so callers acquire Organization / User locks first.
func authenticateRequest(ctx context.Context, q rowQuerier, request *http.Request) (*authPrincipal, *projectResponse, error) {
	return readRequestPrincipal(ctx, q, request, false)
}

func parseBearerToken(values []string) (string, bool) {
	if len(values) != 1 {
		return "", false
	}
	parts := strings.Fields(values[0])
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || len(parts[1]) < 32 {
		return "", false
	}
	return parts[1], true
}

func parseSessionCookieToken(request *http.Request) (string, bool) {
	if request == nil {
		return "", false
	}
	cookie, err := request.Cookie(sessionCookieName)
	if err != nil || len(cookie.Value) < 32 || len(cookie.Value) > 128 {
		return "", false
	}
	return cookie.Value, true
}

func hasPlausibleAuthCredentials(request *http.Request) bool {
	if request == nil {
		return false
	}
	if values := request.Header.Values("Authorization"); len(values) > 0 {
		_, ok := parseBearerToken(values)
		return ok
	}
	_, ok := parseSessionCookieToken(request)
	return ok
}

func readRequestPrincipal(ctx context.Context, q rowQuerier, request *http.Request, lockCredential bool) (*authPrincipal, *projectResponse, error) {
	credentialLock, sessionLock := "", ""
	if lockCredential {
		credentialLock, sessionLock = " FOR SHARE OF c", " FOR SHARE OF s"
	}
	if values := request.Header.Values("Authorization"); len(values) > 0 {
		token, ok := parseBearerToken(values)
		if !ok {
			return nil, problem("UNAUTHENTICATED"), nil
		}
		var p authPrincipal
		var status string
		var scope *string
		var accessScope string
		err := q.QueryRow(ctx, `SELECT u.id,u.display_name,u.email,u.status,c.id,c.organization_id,c.access_scope
  FROM identity_credentials c JOIN users u ON u.id=c.user_id
  WHERE c.token_hash=$1 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()`+credentialLock, digest(token)).Scan(
			&p.UserID, &p.DisplayName, &p.Email, &status, &p.CredentialID, &scope, &accessScope)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, problem("UNAUTHENTICATED"), nil
		}
		if err != nil {
			return nil, nil, err
		}
		if status != "active" {
			return nil, problem("UNAUTHENTICATED"), nil
		}
		if accessScope == "" {
			accessScope = apiTokenScopeReadWrite
		}
		p.Method = "bearer"
		p.AccessScope = accessScope
		p.OrganizationScope = scope
		return &p, nil, nil
	}
	cookieToken, ok := parseSessionCookieToken(request)
	if !ok {
		return nil, problem("UNAUTHENTICATED"), nil
	}
	var p authPrincipal
	var status, method string
	var mustChange bool
	var org string
	err := q.QueryRow(ctx, `SELECT u.id,u.display_name,u.email,u.status,u.must_change_password,
  s.id,s.organization_id,s.auth_method
  FROM auth_sessions s JOIN users u ON u.id=s.user_id
  WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`+sessionLock, digest(cookieToken)).Scan(
		&p.UserID, &p.DisplayName, &p.Email, &status, &mustChange, &p.SessionID, &org, &method)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, problem("UNAUTHENTICATED"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	if status != "active" {
		return nil, problem("UNAUTHENTICATED"), nil
	}
	p.Method = method
	p.OrganizationScope = &org
	p.MustChangePassword = mustChange && method == "password"
	return &p, nil, nil
}

// unsafeMethod is true for requests that can mutate state. Cookie
// authentication must additionally pass the CSRF origin check.
func unsafeMethod(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return false
	default:
		return true
	}
}

// readOnlyBearerWriteReject blocks any non-safe HTTP method authenticated by a
// read_only Bearer API token across /api/v1/* (ADR-069).
func readOnlyBearerWriteReject(auth *authPrincipal, method string) *projectResponse {
	if auth != nil && auth.Method == "bearer" && auth.AccessScope == apiTokenScopeReadOnly && unsafeMethod(method) {
		return problem("FORBIDDEN")
	}
	return nil
}

// csrfReject implements the cookie CSRF defense described in ADR-043:
// SameSite=Lax remains the first line, Sec-Fetch-Site is rejected when it
// says cross-site, and Origin must be same-host or on the configured console
// origin allowlist. Same-host is always accepted because the embedded /admin
// console (P3-T028) posts to the same origin it is served from; the allowlist
// covers externally hosted consoles such as the Vite dev server.
func (a *API) csrfReject(request *http.Request) *projectResponse {
	if !unsafeMethod(request.Method) {
		return nil
	}
	if strings.EqualFold(request.Header.Get("Sec-Fetch-Site"), "cross-site") {
		return problem("FORBIDDEN")
	}
	origin := strings.TrimSpace(request.Header.Get("Origin"))
	if origin == "" {
		return nil
	}
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return problem("FORBIDDEN")
	}
	normalizedOrigin := strings.TrimSuffix(origin, "/")
	for _, allowed := range a.identity.ConsoleOrigins {
		if strings.EqualFold(strings.TrimSuffix(allowed, "/"), normalizedOrigin) {
			return nil
		}
	}
	// A browser cannot forge a same-host Origin from a cross-site page, so
	// same-origin console writes stay valid even when the allowlist is set.
	if strings.EqualFold(parsed.Host, request.Host) {
		return nil
	}
	return problem("FORBIDDEN")
}

// passwordChangeExempt lists the operations a temporary-password session may
// still perform. Every other operation is gated until the password changes.
func passwordChangeExempt(operation string) bool {
	switch operation {
	case "get-auth-session", "logout", "auth-organizations",
		"auth-switch-organization", "auth-password-change":
		return true
	default:
		return false
	}
}
