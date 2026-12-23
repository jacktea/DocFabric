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
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type publicReaderPrincipalKey struct{}
type publicReaderIfNoneMatchKey struct{}
type publicReaderAuthStateKey struct{}
type publicResourceAcceptKey struct{}
type publicResourceFormatKey struct{}
type publicResourceRangeKey struct{}
type publicResourceDownloadKey struct{}
type publicResourceMethodKey struct{}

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

// WithPublicResourceAccept records the request Accept header for binary vs
// base64 JSON content negotiation on public publication resource fetches.
func WithPublicResourceAccept(ctx context.Context, value string) context.Context {
	value = strings.TrimSpace(value)
	if value == "" {
		return ctx
	}
	return context.WithValue(ctx, publicResourceAcceptKey{}, value)
}

func publicResourceAcceptFrom(ctx context.Context) string {
	v, _ := ctx.Value(publicResourceAcceptKey{}).(string)
	return v
}

// WithPublicResourceFormat records an explicit format query parameter ("raw")
// for binary streaming responses.
func WithPublicResourceFormat(ctx context.Context, value string) context.Context {
	value = strings.TrimSpace(value)
	if value == "" {
		return ctx
	}
	return context.WithValue(ctx, publicResourceFormatKey{}, value)
}

func publicResourceFormatFrom(ctx context.Context) string {
	v, _ := ctx.Value(publicResourceFormatKey{}).(string)
	return v
}

// WithPublicResourceRange captures the incoming HTTP Range header for direct
// byte-range serving of zip.Store publication entries.
func WithPublicResourceRange(ctx context.Context, value string) context.Context {
	value = strings.TrimSpace(value)
	if value == "" {
		return ctx
	}
	return context.WithValue(ctx, publicResourceRangeKey{}, value)
}

func publicResourceRangeFrom(ctx context.Context) string {
	v, _ := ctx.Value(publicResourceRangeKey{}).(string)
	return v
}

// WithPublicResourceDownload records ?download=1/true so responses force
// Content-Disposition: attachment plus sandbox security headers.
func WithPublicResourceDownload(ctx context.Context, value bool) context.Context {
	if !value {
		return ctx
	}
	return context.WithValue(ctx, publicResourceDownloadKey{}, true)
}

func publicResourceDownloadFrom(ctx context.Context) bool {
	v, _ := ctx.Value(publicResourceDownloadKey{}).(bool)
	return v
}

// WithPublicResourceMethod records the HTTP method string (without retaining
// the full *http.Request in context) for byte-range HEAD/GET handling.
func WithPublicResourceMethod(ctx context.Context, method string) context.Context {
	method = strings.TrimSpace(method)
	if method == "" {
		return ctx
	}
	return context.WithValue(ctx, publicResourceMethodKey{}, method)
}

func publicResourceMethodFrom(ctx context.Context) string {
	v, _ := ctx.Value(publicResourceMethodKey{}).(string)
	return v
}

type publicReaderPrincipal struct {
	auth *authPrincipal
}

// publicReaderAuthState resolves reader credentials lazily. The site's access
// mode only becomes known after the serving head is loaded, so a public-mode
// GET carrying an unrelated admin console cookie must not trigger a
// credential/session query with FOR SHARE. Restricted-mode reads and every
// reader write still authenticate exactly once, at the point the mode gate runs.
type publicReaderAuthState struct {
	api     *API
	request *http.Request
	once    sync.Once
	auth    *authPrincipal
}

func (s *publicReaderAuthState) principal() *authPrincipal {
	s.once.Do(func() {
		if auth, ok := s.api.httpKernel().authenticatePublicPrincipal(s.request.Context(), s.request); ok {
			s.auth = auth
		}
	})
	return s.auth
}

var (
	errPublicUnauthenticated = errors.New("public reader credential missing or invalid")
	errPublicForbidden       = errors.New("public reader project access denied")
)

func publicReaderPrincipalFrom(ctx context.Context) (*authPrincipal, bool) {
	if principal, ok := ctx.Value(publicReaderPrincipalKey{}).(publicReaderPrincipal); ok && principal.auth != nil && principal.auth.UserID != "" {
		return principal.auth, true
	}
	if state, ok := ctx.Value(publicReaderAuthStateKey{}).(*publicReaderAuthState); ok && state != nil {
		if auth := state.principal(); auth != nil && auth.UserID != "" {
			return auth, true
		}
	}
	return nil, false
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
		readerRead := r.Method == http.MethodGet || r.Method == http.MethodHead
		if a.db == nil || (!readerPost && !readerRead) || !strings.HasPrefix(r.URL.Path, "/api/v1/public/sites/") {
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
		if accept := strings.TrimSpace(r.Header.Get("Accept")); accept != "" {
			r = r.WithContext(WithPublicResourceAccept(r.Context(), accept))
		}
		if format := strings.TrimSpace(r.URL.Query().Get("format")); format != "" {
			r = r.WithContext(WithPublicResourceFormat(r.Context(), format))
		}
		if rng := strings.TrimSpace(r.Header.Get("Range")); rng != "" {
			r = r.WithContext(WithPublicResourceRange(r.Context(), rng))
		}
		switch strings.ToLower(strings.TrimSpace(r.URL.Query().Get("download"))) {
		case "1", "true":
			r = r.WithContext(WithPublicResourceDownload(r.Context(), true))
		}
		r = r.WithContext(WithPublicResourceMethod(r.Context(), r.Method))
		if readerPost {
			// Reader writes (analytics/ask POSTs) need the principal before the
			// write-scope guard: a read_only Bearer token must stay blocked even
			// on a public site.
			if auth, ok := a.httpKernel().authenticatePublicPrincipal(r.Context(), r); ok {
				if forbidden := readOnlyBearerWriteReject(auth, r.Method); forbidden != nil {
					_ = forbidden.write(w)
					return
				}
				r = r.WithContext(context.WithValue(r.Context(), publicReaderPrincipalKey{}, publicReaderPrincipal{auth: auth}))
			}
		} else {
			// GET/HEAD: defer credential resolution until the serving head's
			// access mode is known. Public sites then ignore browser cookies
			// entirely, while restricted sites resolve once inside the gate.
			r = r.WithContext(context.WithValue(r.Context(), publicReaderAuthStateKey{}, &publicReaderAuthState{api: a, request: r}))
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
