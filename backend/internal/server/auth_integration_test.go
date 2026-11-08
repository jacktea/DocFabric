package server

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

type fakeIdentityProvider struct {
	server    *httptest.Server
	key       *rsa.PrivateKey
	mu        sync.Mutex
	clientID  string
	secret    string
	subject   string
	nonce     string
	challenge string
	algorithm string
}

func newFakeIdentityProvider(t *testing.T) *fakeIdentityProvider {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	provider := &fakeIdentityProvider{key: key, algorithm: "RS256"}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{
			"issuer":                 provider.server.URL,
			"authorization_endpoint": provider.server.URL + "/authorize",
			"token_endpoint":         provider.server.URL + "/token",
			"jwks_uri":               provider.server.URL + "/jwks",
		})
	})
	mux.HandleFunc("/jwks", func(w http.ResponseWriter, r *http.Request) {
		exponent := big.NewInt(int64(key.PublicKey.E)).Bytes()
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kty": "RSA", "kid": "k1", "alg": "RS256",
			"n": base64.RawURLEncoding.EncodeToString(key.PublicKey.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(exponent),
		}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		clientID, secret, _ := r.BasicAuth()
		provider.mu.Lock()
		expectedID, expectedSecret := provider.clientID, provider.secret
		subject, nonce, challenge, algorithm := provider.subject, provider.nonce, provider.challenge, provider.algorithm
		provider.mu.Unlock()
		if clientID != expectedID || secret != expectedSecret {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.FormValue("code") == "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		verifier := r.FormValue("code_verifier")
		sum := sha256.Sum256([]byte(verifier))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		header, _ := json.Marshal(map[string]string{"alg": algorithm, "kid": "k1", "typ": "JWT"})
		claims, _ := json.Marshal(map[string]any{
			"iss": provider.server.URL, "aud": expectedID, "sub": subject,
			"exp": time.Now().Add(5 * time.Minute).Unix(), "iat": time.Now().Unix(),
			"nonce": nonce,
		})
		signing := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(claims)
		hashed := sha256.Sum256([]byte(signing))
		signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, hashed[:])
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{
			"id_token":   signing + "." + base64.RawURLEncoding.EncodeToString(signature),
			"token_type": "Bearer",
		})
	})
	provider.server = httptest.NewServer(mux)
	t.Cleanup(provider.server.Close)
	return provider
}

func TestIdentityIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES('io','Identity'),('ifo','Foreign Identity');
 INSERT INTO users(id,display_name) VALUES('ia','Admin'),('im','Member'),('iu','Second'),('if','Foreign');
 INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ('io','ia','administrator'),('io','im','viewer'),('io','iu','viewer'),('ifo','if','administrator');`)
	token := "identity-admin-" + strings.Repeat("y", 40)
	hash := sha256.Sum256([]byte(token))
	exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,'ia',clock_timestamp()+interval '1 day')",
		hex.EncodeToString(hash[:]))

	idp := newFakeIdentityProvider(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i)
	}
	api := NewRouter(pool, core.New(pool).WithIdentity(core.IdentityConfig{
		SecretKey: secretKey, SessionTTL: time.Hour, CookieSecure: true, HTTPTimeout: 5 * time.Second,
	}))
	web := httptest.NewServer(api)
	defer web.Close()
	client := &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	type result struct {
		status  int
		body    map[string]any
		raw     string
		headers http.Header
	}
	call := func(operation, method, path, body string, headers map[string]string) result {
		t.Helper()
		var reader *strings.Reader
		if body == "" {
			reader = strings.NewReader("")
		} else {
			reader = strings.NewReader(body)
		}
		request, err := http.NewRequest(method, web.URL+"/api/v1"+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		if body != "" {
			request.Header.Set("Content-Type", "application/json")
		}
		for key, value := range headers {
			request.Header.Set(key, value)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		data, err := io.ReadAll(response.Body)
		if err != nil {
			t.Fatal(err)
		}
		var decoded map[string]any
		_ = json.Unmarshal(data, &decoded)
		headersOut := map[string]string{
			"cache-control": response.Header.Get("Cache-Control"),
		}
		// 204/303 responses are content-free; only a body-bearing status
		// declares a content type.
		if response.StatusCode != http.StatusNoContent && response.StatusCode != http.StatusSeeOther {
			headersOut["content-type"] = response.Header.Get("Content-Type")
		}
		for _, name := range []string{"ETag", "WWW-Authenticate", "Location", "Set-Cookie"} {
			if value := response.Header.Get(name); value != "" {
				headersOut[strings.ToLower(name)] = value
			}
		}
		capture, _ := json.Marshal(map[string]any{
			"operationId": operation, "status": response.StatusCode,
			"input": map[string]any{"headers": headersOut, "body": decoded},
		})
		t.Logf("LIVE_CONTRACT %s", capture)
		return result{status: response.StatusCode, body: decoded, raw: string(data), headers: response.Header}
	}
	expect := func(r result, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d/%s got %d: %s", status, code, r.status, r.raw)
		}
	}
	auth := map[string]string{"Authorization": "Bearer " + token}
	providerBody := fmt.Sprintf(`{"issuer":%q,"clientId":"client-1","clientSecret":"super-secret",
 "callbackUrl":"https://core.example.com/api/v1/auth/oidc/callback",
 "allowedReturnUrls":["https://admin.example.com/app"],"enabled":true}`, idp.server.URL)
	idp.mu.Lock()
	idp.clientID, idp.secret = "client-1", "super-secret"
	idp.mu.Unlock()

	created := call("putOrganizationIdentityProvider", "PUT", "/organizations/io/identity-provider", providerBody,
		map[string]string{"Authorization": "Bearer " + token, "If-None-Match": "*"})
	expect(created, 201, "")
	etag := created.headers.Get("ETag")
	if etag == "" || strings.Contains(created.raw, "super-secret") || strings.Contains(created.raw, "clientSecret") {
		t.Fatalf("created provider leaked a secret or missed ETag: %s", created.raw)
	}
	read := call("getOrganizationIdentityProvider", "GET", "/organizations/io/identity-provider", "", auth)
	expect(read, 200, "")
	if strings.Contains(read.raw, "super-secret") || read.body["hasClientSecret"] != true {
		t.Fatalf("provider read leaked a secret: %s", read.raw)
	}
	duplicate := call("putOrganizationIdentityProvider", "PUT", "/organizations/io/identity-provider", providerBody,
		map[string]string{"Authorization": "Bearer " + token, "If-None-Match": "*"})
	expect(duplicate, 409, "IDENTITY_PROVIDER_EXISTS")
	missing := call("putOrganizationIdentityProvider", "PUT", "/organizations/io/identity-provider", providerBody, auth)
	expect(missing, 428, "PRECONDITION_REQUIRED")
	stale := call("putOrganizationIdentityProvider", "PUT", "/organizations/io/identity-provider", providerBody,
		map[string]string{"Authorization": "Bearer " + token, "If-Match": `"stale"`})
	expect(stale, 412, "RESOURCE_CONFLICT")
	updated := call("putOrganizationIdentityProvider", "PUT", "/organizations/io/identity-provider", providerBody,
		map[string]string{"Authorization": "Bearer " + token, "If-Match": etag})
	expect(updated, 200, "")
	etag = updated.headers.Get("ETag")
	unknownOrg := call("startOidcLogin", "GET",
		"/auth/oidc/unknown/authorize?returnTo="+url.QueryEscape("https://admin.example.com/app"), "", nil)
	expect(unknownOrg, 404, "NOT_FOUND")
	disabledBody := strings.Replace(providerBody, `"enabled":true`, `"enabled":false`, 1)
	disabled := call("putOrganizationIdentityProvider", "PUT", "/organizations/io/identity-provider", disabledBody,
		map[string]string{"Authorization": "Bearer " + token, "If-Match": etag})
	expect(disabled, 200, "")
	etag = disabled.headers.Get("ETag")
	disabledLogin := call("startOidcLogin", "GET",
		"/auth/oidc/io/authorize?returnTo="+url.QueryEscape("https://admin.example.com/app"), "", nil)
	expect(disabledLogin, 409, "IDENTITY_PROVIDER_DISABLED")
	enabled := call("putOrganizationIdentityProvider", "PUT", "/organizations/io/identity-provider", providerBody,
		map[string]string{"Authorization": "Bearer " + token, "If-Match": etag})
	expect(enabled, 200, "")
	etag = enabled.headers.Get("ETag")
	nonAdmin := call("getOrganizationIdentityProvider", "GET", "/organizations/io/identity-provider", "", nil)
	expect(nonAdmin, 401, "UNAUTHENTICATED")
	foreign := call("getOrganizationIdentityProvider", "GET", "/organizations/ifo/identity-provider", "", auth)
	expect(foreign, 404, "NOT_FOUND")

	accounts := call("listIdentityProviderAccounts", "GET", "/organizations/io/identity-provider/accounts", "", auth)
	expect(accounts, 200, "")
	bind := call("bindIdentityProviderAccount", "PUT", "/organizations/io/identity-provider/accounts/im",
		`{"subject":"sub-member"}`, auth)
	expect(bind, 200, "")
	if strings.Contains(bind.raw, "super-secret") {
		t.Fatal("binding leaked the secret")
	}
	notMember := call("bindIdentityProviderAccount", "PUT", "/organizations/io/identity-provider/accounts/if",
		`{"subject":"sub-foreign"}`, auth)
	expect(notMember, 422, "VALIDATION_FAILED")
	linked := call("bindIdentityProviderAccount", "PUT", "/organizations/io/identity-provider/accounts/iu",
		`{"subject":"sub-member"}`, auth)
	expect(linked, 409, "SUBJECT_ALREADY_LINKED")

	// Open redirect and exact allowlist failures.
	badReturn := call("startOidcLogin", "GET",
		"/auth/oidc/io/authorize?returnTo="+url.QueryEscape("https://evil.example/app"), "", nil)
	expect(badReturn, 400, "REDIRECT_URI_NOT_ALLOWED")
	prefixReturn := call("startOidcLogin", "GET",
		"/auth/oidc/io/authorize?returnTo="+url.QueryEscape("https://admin.example.com/app/extra"), "", nil)
	expect(prefixReturn, 400, "REDIRECT_URI_NOT_ALLOWED")

	authorize := func(subject string) (state, nonce string, response result) {
		response = call("startOidcLogin", "GET",
			"/auth/oidc/io/authorize?returnTo="+url.QueryEscape("https://admin.example.com/app"), "", nil)
		expect(response, 303, "")
		location, err := url.Parse(response.headers.Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		if location.Query().Get("redirect_uri") != "https://core.example.com/api/v1/auth/oidc/callback" {
			t.Fatalf("redirect_uri came from the wrong source: %s", location)
		}
		idp.mu.Lock()
		idp.subject = subject
		idp.nonce = location.Query().Get("nonce")
		idp.challenge = location.Query().Get("code_challenge")
		idp.algorithm = "RS256"
		idp.mu.Unlock()
		return location.Query().Get("state"), location.Query().Get("nonce"), response
	}

	state, _, _ := authorize("sub-member")
	idp.mu.Lock()
	idp.nonce = "wrong-nonce"
	idp.mu.Unlock()
	badNonce := call("completeOidcLogin", "GET", "/auth/oidc/callback?code=code-1&state="+url.QueryEscape(state), "", nil)
	expect(badNonce, 403, "OIDC_TOKEN_INVALID")

	state, _, _ = authorize("sub-member")
	idp.mu.Lock()
	idp.algorithm = "none"
	idp.mu.Unlock()
	badAlg := call("completeOidcLogin", "GET", "/auth/oidc/callback?code=code-2&state="+url.QueryEscape(state), "", nil)
	expect(badAlg, 403, "OIDC_TOKEN_INVALID")

	state, _, _ = authorize("sub-member")
	success := call("completeOidcLogin", "GET", "/auth/oidc/callback?code=code-3&state="+url.QueryEscape(state), "", nil)
	expect(success, 303, "")
	sessionCookie := ""
	for _, cookie := range success.headers.Values("Set-Cookie") {
		if strings.Contains(cookie, "docfabric_session=") {
			sessionCookie = cookie
		}
	}
	if sessionCookie == "" || !strings.Contains(sessionCookie, "HttpOnly") || !strings.Contains(sessionCookie, "SameSite=Lax") {
		t.Fatalf("missing hardened session cookie: %v", success.headers.Values("Set-Cookie"))
	}
	if !strings.Contains(sessionCookie, "Secure") {
		t.Fatalf("cookie must be Secure by default policy when enabled; got %s", sessionCookie)
	}
	cookieHeader := map[string]string{"Cookie": sessionCookie[:strings.Index(sessionCookie, ";")]}
	replay := call("completeOidcLogin", "GET", "/auth/oidc/callback?code=code-3&state="+url.QueryEscape(state), "", nil)
	expect(replay, 400, "OIDC_STATE_INVALID")

	session := call("getAuthSession", "GET", "/auth/session", "", cookieHeader)
	expect(session, 200, "")
	if session.body["principalId"] != "im" || session.body["organizationId"] != "io" {
		t.Fatalf("unexpected session: %s", session.raw)
	}
	projects := call("listProjects", "GET", "/projects?organizationId=io", "", cookieHeader)
	expect(projects, 200, "")
	if projects.body["items"] != nil {
		if items, ok := projects.body["items"].([]any); ok && len(items) != 0 {
			t.Fatalf("login amplified permissions: %s", projects.raw)
		}
	}
	// The session cookie authenticates the viewer; identity administration
	// still requires the Organization administrator role (403, not 401).
	cookieRead := call("getOrganizationIdentityProvider", "GET", "/organizations/io/identity-provider", "", cookieHeader)
	expect(cookieRead, 403, "FORBIDDEN")
	malformed := call("getOrganizationIdentityProvider", "GET", "/organizations/io/identity-provider", "",
		map[string]string{"Cookie": cookieHeader["Cookie"], "Authorization": "Bearer"})
	expect(malformed, 401, "UNAUTHENTICATED")
	missingSession := call("getAuthSession", "GET", "/auth/session", "", nil)
	expect(missingSession, 401, "UNAUTHENTICATED")

	exec("UPDATE auth_sessions SET created_at=clock_timestamp()-interval '2 hours', expires_at=clock_timestamp()-interval '1 hour' WHERE user_id='im'")
	expired := call("getAuthSession", "GET", "/auth/session", "", cookieHeader)
	expect(expired, 401, "UNAUTHENTICATED")

	// Fresh login for logout and membership removal semantics.
	state, _, _ = authorize("sub-member")
	success = call("completeOidcLogin", "GET", "/auth/oidc/callback?code=code-4&state="+url.QueryEscape(state), "", nil)
	expect(success, 303, "")
	for _, cookie := range success.headers.Values("Set-Cookie") {
		if strings.Contains(cookie, "docfabric_session=") {
			sessionCookie = cookie
		}
	}
	cookieHeader = map[string]string{"Cookie": sessionCookie[:strings.Index(sessionCookie, ";")]}
	logout := call("logoutAuthSession", "POST", "/auth/logout", "", cookieHeader)
	expect(logout, 204, "")
	if !strings.Contains(logout.headers.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("logout did not clear the cookie: %s", logout.headers.Get("Set-Cookie"))
	}
	afterLogout := call("getAuthSession", "GET", "/auth/session", "", cookieHeader)
	expect(afterLogout, 401, "UNAUTHENTICATED")

	unbind := call("unbindIdentityProviderAccount", "DELETE", "/organizations/io/identity-provider/accounts/im", "", auth)
	expect(unbind, 204, "")
	state, _, _ = authorize("sub-member")
	unlinked := call("completeOidcLogin", "GET", "/auth/oidc/callback?code=code-5&state="+url.QueryEscape(state), "", nil)
	expect(unlinked, 403, "ACCOUNT_NOT_LINKED")

	rebind := call("bindIdentityProviderAccount", "PUT", "/organizations/io/identity-provider/accounts/im",
		`{"subject":"sub-member"}`, auth)
	expect(rebind, 200, "")
	exec("DELETE FROM organization_memberships WHERE organization_id='io' AND user_id='im'")
	state, _, _ = authorize("sub-member")
	denied := call("completeOidcLogin", "GET", "/auth/oidc/callback?code=code-6&state="+url.QueryEscape(state), "", nil)
	expect(denied, 403, "ORGANIZATION_ACCESS_DENIED")

	blockedDelete := call("deleteOrganizationIdentityProvider", "DELETE", "/organizations/io/identity-provider", "",
		map[string]string{"Authorization": "Bearer " + token, "If-Match": etag})
	expect(blockedDelete, 409, "IDENTITY_PROVIDER_HAS_ACCOUNTS")
	call("unbindIdentityProviderAccount", "DELETE", "/organizations/io/identity-provider/accounts/im", "", auth)
	deleted := call("deleteOrganizationIdentityProvider", "DELETE", "/organizations/io/identity-provider", "",
		map[string]string{"Authorization": "Bearer " + token, "If-Match": etag})
	expect(deleted, 204, "")
	if !strings.Contains(deleted.headers.Get("Cache-Control"), "no-store") {
		t.Fatal("delete response must be no-store")
	}
	missingProvider := call("getOrganizationIdentityProvider", "GET", "/organizations/io/identity-provider", "", auth)
	expect(missingProvider, 404, "NOT_FOUND")
}
