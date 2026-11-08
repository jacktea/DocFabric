package core

// P7-T004 restricted reader runtime (ADR-041). A restricted-mode publication
// reuses the exact immutable activation-head artifact served to public readers,
// but every request must present a valid bearer credential or session cookie
// and hold a live effective Project role. Nothing is cached across identities:
// membership and the credential state are queried on each request, and the
// contract responses stay no-store. Audience is classification only and never
// participates in this decision.

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type publicReaderPrincipalKey struct{}

type publicReaderPrincipal struct {
	user string
}

var (
	errPublicUnauthenticated = errors.New("public reader credential missing or invalid")
	errPublicForbidden       = errors.New("public reader project access denied")
)

func publicReaderPrincipalFrom(ctx context.Context) (string, bool) {
	principal, ok := ctx.Value(publicReaderPrincipalKey{}).(publicReaderPrincipal)
	if !ok || principal.user == "" {
		return "", false
	}
	return principal.user, true
}

func publicUnauthenticatedProblem() coreapi.UnauthenticatedProblem {
	return coreapi.UnauthenticatedProblem{Code: "UNAUTHENTICATED", Status: 401, Title: "Authentication required", TraceId: "t_" + randomToken(), Type: coreapi.UrnDocfabricProblemUnauthenticated}
}

func publicForbiddenProblem() coreapi.ForbiddenProblem {
	return coreapi.ForbiddenProblem{Code: "FORBIDDEN", Status: 403, Title: "Action denied", TraceId: "t_" + randomToken(), Type: coreapi.UrnDocfabricProblemForbidden}
}

// PublicReaderHandler resolves optional reader credentials before the generated
// public reader handlers run. It never rejects a request: public-mode Sites
// keep ignoring invalid credentials, while a restricted-mode publication
// treats "no principal" as the contract's 401. A present but malformed
// Authorization header fails closed instead of falling back to the cookie.
func (a *API) PublicReaderHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.db == nil || r.Method != http.MethodGet || !strings.HasPrefix(r.URL.Path, "/api/v1/public/sites/") {
			next.ServeHTTP(w, r)
			return
		}
		// Identity-dependent responses must never be reused by a shared cache;
		// the generated handlers already emit Cache-Control: no-store and this
		// keeps the variation explicit for credentialed requests.
		if len(r.Header.Values("Authorization")) > 0 || hasSessionCookie(r) {
			w.Header().Add("Vary", "Cookie, Authorization")
		}
		user, ok := a.publicReaderUser(r)
		if ok {
			r = r.WithContext(context.WithValue(r.Context(), publicReaderPrincipalKey{}, publicReaderPrincipal{user: user}))
		}
		next.ServeHTTP(w, r)
	})
}

func hasSessionCookie(r *http.Request) bool {
	_, err := r.Cookie(sessionCookieName)
	return err == nil
}

// publicReaderUser returns the authenticated User behind a bearer credential or
// session cookie. Missing or invalid credentials yield (\"\", false) so the
// restricted gate can answer its generic 401 and public Sites stay anonymous.
func (a *API) publicReaderUser(r *http.Request) (string, bool) {
	if values := r.Header.Values("Authorization"); len(values) > 0 {
		if len(values) != 1 {
			return "", false
		}
		parts := strings.Fields(values[0])
		if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || len(parts[1]) < 32 {
			return "", false
		}
		var user string
		err := a.db.QueryRow(r.Context(), `SELECT user_id FROM identity_credentials WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()`, digest(parts[1])).Scan(&user)
		if errors.Is(err, pgx.ErrNoRows) || err != nil {
			return "", false
		}
		return user, true
	}
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil || len(cookie.Value) < 32 || len(cookie.Value) > 128 {
		return "", false
	}
	var user string
	err = a.db.QueryRow(r.Context(), `SELECT user_id FROM auth_sessions WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()`, digest(cookie.Value)).Scan(&user)
	if errors.Is(err, pgx.ErrNoRows) || err != nil {
		return "", false
	}
	return user, true
}

// authorizePublicReader applies the restricted-mode gate after the head has
// been resolved. Public mode returns nil immediately, so its behavior and
// error set are unchanged. (\"\", false) from a missing/invalid credential maps
// to 401; a live credential without current Organization membership or an
// effective Project role maps to a generic 403 with no Site or content detail.
func (a *API) authorizePublicReader(ctx context.Context, project string) error {
	user, ok := publicReaderPrincipalFrom(ctx)
	if !ok {
		return errPublicUnauthenticated
	}
	var member bool
	var role string
	err := a.db.QueryRow(ctx, `SELECT
  EXISTS(SELECT 1 FROM projects p JOIN organization_memberships m
    ON m.organization_id=p.organization_id AND m.user_id=$2 WHERE p.id=$1),
  COALESCE(core_project_role($1,$2),'')`,
		project, user).Scan(&member, &role)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (!member || role == "")) {
		return errPublicForbidden
	}
	if err != nil {
		return err
	}
	return nil
}
