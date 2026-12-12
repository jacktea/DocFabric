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
type publicReaderIfNoneMatchKey struct{}

// WithIfNoneMatch stores the incoming If-None-Match header value on ctx so
// strict server handlers can return 304 Not Modified without changing signatures.
func WithIfNoneMatch(ctx context.Context, value string) context.Context {
	value = strings.TrimSpace(value)
	if value == "" {
		return ctx
	}
	return context.WithValue(ctx, publicReaderIfNoneMatchKey{}, value)
}

func ifNoneMatchFrom(ctx context.Context) string {
	v, _ := ctx.Value(publicReaderIfNoneMatchKey{}).(string)
	return v
}

type publicReaderPrincipal struct {
	auth *authPrincipal
}

var (
	errPublicUnauthenticated = errors.New("public reader credential missing or invalid")
	errPublicForbidden       = errors.New("public reader project access denied")
)

func publicReaderPrincipalFrom(ctx context.Context) (*authPrincipal, bool) {
	principal, ok := ctx.Value(publicReaderPrincipalKey{}).(publicReaderPrincipal)
	if !ok || principal.auth == nil || principal.auth.UserID == "" {
		return nil, false
	}
	return principal.auth, true
}

func publicUnauthenticatedProblem() coreapi.UnauthenticatedProblem {
	return coreapi.UnauthenticatedProblem{Code: "UNAUTHENTICATED", Status: 401, Title: "Authentication required", TraceId: newTraceID(), Type: coreapi.UrnDocfabricProblemUnauthenticated}
}

func publicForbiddenProblem() coreapi.ForbiddenProblem {
	return coreapi.ForbiddenProblem{Code: "FORBIDDEN", Status: 403, Title: "Action denied", TraceId: newTraceID(), Type: "urn:docfabric:problem:forbidden"}
}

func isPublicAskPath(path string) bool {
	return strings.HasSuffix(path, "/ai/ask")
}

// PublicReaderHandler resolves optional reader credentials before the generated
// public reader handlers run. It never rejects a request: public-mode Sites
// keep ignoring invalid credentials, while a restricted-mode publication
// treats "no principal" as the contract's 401. A present but malformed
// Authorization header fails closed instead of falling back to the cookie.
func (a *API) PublicReaderHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// P8-T004/P9-T008: reader analytics POSTs and reader RAG ask POSTs are
		// reader-scoped too, so a restricted Site can authorize them with the
		// same live credential.
		readerPost := r.Method == http.MethodPost && (isAnalyticsPath(r.URL.Path) || isPublicAskPath(r.URL.Path))
		if a.db == nil || (!readerPost && r.Method != http.MethodGet) || !strings.HasPrefix(r.URL.Path, "/api/v1/public/sites/") {
			next.ServeHTTP(w, r)
			return
		}
		// Identity-dependent responses must never be reused by a shared cache;
		// the generated handlers already emit Cache-Control: no-store and this
		// keeps the variation explicit for credentialed requests.
		if len(r.Header.Values("Authorization")) > 0 || hasSessionCookie(r) {
			w.Header().Add("Vary", "Cookie, Authorization")
		}
		if inm := strings.TrimSpace(r.Header.Get("If-None-Match")); inm != "" {
			r = r.WithContext(WithIfNoneMatch(r.Context(), inm))
		}
		if auth, reject, err := authenticateRequest(r.Context(), a.db, r); err == nil && reject == nil && auth != nil {
			if forbidden := readOnlyBearerWriteReject(auth, r.Method); forbidden != nil {
				_ = forbidden.write(w)
				return
			}
			r = r.WithContext(context.WithValue(r.Context(), publicReaderPrincipalKey{}, publicReaderPrincipal{auth: auth}))
		}
		next.ServeHTTP(w, r)
	})
}

func hasSessionCookie(r *http.Request) bool {
	_, err := r.Cookie(sessionCookieName)
	return err == nil
}

// authorizePublicReader applies the restricted-mode gate after the head has
// been resolved. Public mode returns nil immediately, so its behavior and
// error set are unchanged. (\"\", false) from a missing/invalid credential maps
// to 401; a live credential without current Organization membership or an
// effective Project role maps to a generic 403 with no Site or content detail.
func (a *API) authorizePublicReader(ctx context.Context, project string) error {
	auth, ok := publicReaderPrincipalFrom(ctx)
	if !ok {
		return errPublicUnauthenticated
	}
	var organization string
	var member bool
	var role string
	err := a.db.QueryRow(ctx, `SELECT p.organization_id,
  EXISTS(SELECT 1 FROM organization_memberships m
    WHERE m.organization_id=p.organization_id AND m.user_id=$2),
  COALESCE(core_project_role($1,$2),'')
  FROM projects p WHERE p.id=$1`,
		project, auth.UserID).Scan(&organization, &member, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		return errPublicForbidden
	}
	if err != nil {
		return err
	}
	// A session or console-issued token is scoped to one Organization; a
	// restricted Site in another Organization stays invisible even when the
	// user happens to be a member there.
	if auth.OrganizationScope != nil && *auth.OrganizationScope != organization {
		return errPublicForbidden
	}
	if !member || role == "" {
		return errPublicForbidden
	}
	return nil
}
