package core

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const sessionCookieName = "docfabric_session"

type oidcMetadata struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	JwksURI               string `json:"jwks_uri"`
}

type oidcTokenResponse struct {
	IDToken string `json:"id_token"`
}

// authTx owns the identity transaction boundary without a bearer principal.
// Committing a 4xx response is deliberate: a consumed login state must stay
// consumed so a failed code exchange cannot be replayed.
func (a *API) authTx(ctx context.Context, fn func(pgx.Tx) (*projectResponse, error)) (*projectResponse, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	response, err := fn(tx)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return response, nil
}

func (a *API) oidcMetadata(ctx context.Context, issuer string) (oidcMetadata, error) {
	var meta oidcMetadata
	endpoint := strings.TrimSuffix(issuer, "/") + "/.well-known/openid-configuration"
	if err := a.fetchJSON(ctx, endpoint, &meta); err != nil {
		return meta, err
	}
	if meta.Issuer != issuer {
		return meta, errors.New("issuer mismatch")
	}
	if !absoluteURL(meta.AuthorizationEndpoint) || !absoluteURL(meta.TokenEndpoint) || !absoluteURL(meta.JwksURI) {
		return meta, errors.New("invalid provider endpoints")
	}
	return meta, nil
}

func (a *API) httpClient() *http.Client {
	timeout := a.identity.HTTPTimeout
	if timeout <= 0 {
		timeout = defaultOIDCTimeout
	}
	return &http.Client{Timeout: timeout}
}

func (a *API) fetchJSON(ctx context.Context, target string, targetValue any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	response, err := a.httpClient().Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("provider status %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(body, targetValue)
}

func (a *API) exchangeCode(ctx context.Context, row identityProviderRow, code, verifier string) (string, error) {
	secret, err := a.openSecret(row.secretEncrypted)
	if err != nil {
		return "", err
	}
	meta, err := a.oidcMetadata(ctx, row.issuer)
	if err != nil {
		return "", err
	}
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {row.callbackURL},
		"code_verifier": {verifier},
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, meta.TokenEndpoint,
		strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.SetBasicAuth(row.clientID, secret)
	response, err := a.httpClient().Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("token endpoint status %d", response.StatusCode)
	}
	var token oidcTokenResponse
	if err := json.Unmarshal(body, &token); err != nil {
		return "", err
	}
	if token.IDToken == "" {
		return "", errors.New("missing id_token")
	}
	return token.IDToken, nil
}

func (a *API) verifyIDToken(ctx context.Context, row identityProviderRow, idToken, nonceHash string) (string, error) {
	parts := strings.Split(idToken, ".")
	if len(parts) != 3 {
		return "", errors.New("malformed id_token")
	}
	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", err
	}
	var header struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := json.Unmarshal(headerBytes, &header); err != nil {
		return "", err
	}
	if header.Alg != "RS256" {
		return "", errors.New("unsupported algorithm")
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", err
	}
	var claims struct {
		Subject  string          `json:"sub"`
		Issuer   string          `json:"iss"`
		Audience json.RawMessage `json:"aud"`
		Expiry   int64           `json:"exp"`
		Issued   int64           `json:"iat"`
		Nonce    string          `json:"nonce"`
	}
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return "", err
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return "", err
	}
	key, err := a.providerKey(ctx, row.issuer, header.Kid)
	if err != nil {
		return "", err
	}
	hashed := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(key, crypto.SHA256, hashed[:], signature); err != nil {
		return "", err
	}
	if claims.Issuer != row.issuer {
		return "", errors.New("issuer mismatch")
	}
	if !audienceContains(claims.Audience, row.clientID) {
		return "", errors.New("audience mismatch")
	}
	now := time.Now().Add(-60 * time.Second).Unix()
	if claims.Expiry <= now {
		return "", errors.New("token expired")
	}
	if claims.Issued > time.Now().Add(60*time.Second).Unix() {
		return "", errors.New("token issued in the future")
	}
	if claims.Nonce == "" || digest(claims.Nonce) != nonceHash {
		return "", errors.New("nonce mismatch")
	}
	if claims.Subject == "" || len(claims.Subject) > 255 {
		return "", errors.New("invalid subject")
	}
	return claims.Subject, nil
}

func audienceContains(raw json.RawMessage, clientID string) bool {
	var single string
	if json.Unmarshal(raw, &single) == nil {
		return single == clientID
	}
	var many []string
	if json.Unmarshal(raw, &many) == nil {
		for _, value := range many {
			if value == clientID {
				return true
			}
		}
	}
	return false
}

func (a *API) providerKey(ctx context.Context, issuer, kid string) (*rsa.PublicKey, error) {
	meta, err := a.oidcMetadata(ctx, issuer)
	if err != nil {
		return nil, err
	}
	var set struct {
		Keys []struct {
			Kid string `json:"kid"`
			Kty string `json:"kty"`
			N   string `json:"n"`
			E   string `json:"e"`
		} `json:"keys"`
	}
	if err := a.fetchJSON(ctx, meta.JwksURI, &set); err != nil {
		return nil, err
	}
	for _, candidate := range set.Keys {
		if candidate.Kty != "RSA" || (kid != "" && candidate.Kid != kid) {
			continue
		}
		modulus, err := base64.RawURLEncoding.DecodeString(candidate.N)
		if err != nil {
			return nil, err
		}
		exponent, err := base64.RawURLEncoding.DecodeString(candidate.E)
		if err != nil {
			return nil, err
		}
		value := 0
		for _, byteValue := range exponent {
			value = value<<8 | int(byteValue)
		}
		if value == 0 {
			return nil, errors.New("invalid key exponent")
		}
		return &rsa.PublicKey{N: new(big.Int).SetBytes(modulus), E: value}, nil
	}
	return nil, errors.New("no matching signing key")
}

func (a *API) sessionTTL() time.Duration {
	if a.identity.SessionTTL <= 0 {
		return defaultSessionTTL
	}
	return a.identity.SessionTTL
}

func (a *API) sessionCookie(value string, maxAge int) string {
	secure := ""
	if a.identity.CookieSecure {
		secure = "; Secure"
	}
	return fmt.Sprintf("%s=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d%s",
		sessionCookieName, value, maxAge, secure)
}

func (a *API) sessionToken(request *http.Request) string {
	cookie, err := request.Cookie(sessionCookieName)
	if err != nil || len(cookie.Value) < 32 || len(cookie.Value) > 128 {
		return ""
	}
	return cookie.Value
}

func (a *API) startOidcLogin(ctx context.Context, org, returnTo string) (*projectResponse, error) {
	return a.authTx(ctx, func(tx pgx.Tx) (*projectResponse, error) {
		var row identityProviderRow
		err := tx.QueryRow(ctx, `SELECT id,organization_id,issuer,client_id,
  client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version
  FROM organization_identity_providers WHERE organization_id=$1`, org).Scan(
			&row.id, &row.organization, &row.issuer, &row.clientID, &row.secretEncrypted,
			&row.callbackURL, &row.allowedReturnURLs, &row.enabled, &row.version)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if !row.enabled {
			return problem("IDENTITY_PROVIDER_DISABLED"), nil
		}
		// The login page does not know the Organization's allowlist. An omitted
		// returnTo uses the first explicitly configured entry; a supplied value
		// still has to match one entry exactly.
		if returnTo == "" && len(row.allowedReturnURLs) > 0 {
			returnTo = row.allowedReturnURLs[0]
		}
		allowed := false
		for _, candidate := range row.allowedReturnURLs {
			if candidate == returnTo {
				allowed = true
				break
			}
		}
		if !allowed || !absoluteURL(returnTo) {
			return problem("REDIRECT_URI_NOT_ALLOWED"), nil
		}
		meta, err := a.oidcMetadata(ctx, row.issuer)
		if err != nil {
			return problem("OIDC_TOKEN_INVALID"), nil
		}
		state, nonce, verifier := randomSecretToken(), randomSecretToken(), randomSecretToken()
		challenge := sha256.Sum256([]byte(verifier))
		sealed, err := a.sealSecret(verifier)
		if err != nil {
			return problem("INTERNAL_ERROR"), nil
		}
		if _, err := tx.Exec(ctx, `INSERT INTO oidc_login_states
  (state_hash,organization_id,provider_id,nonce_hash,pkce_verifier_encrypted,return_to,expires_at)
  VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '10 minutes')`,
			digest(state), org, row.id, digest(nonce), sealed, returnTo); err != nil {
			return nil, err
		}
		target, err := url.Parse(meta.AuthorizationEndpoint)
		if err != nil {
			return problem("OIDC_TOKEN_INVALID"), nil
		}
		query := target.Query()
		query.Set("response_type", "code")
		query.Set("client_id", row.clientID)
		query.Set("redirect_uri", row.callbackURL)
		query.Set("scope", "openid profile email")
		query.Set("state", state)
		query.Set("nonce", nonce)
		query.Set("code_challenge", base64.RawURLEncoding.EncodeToString(challenge[:]))
		query.Set("code_challenge_method", "S256")
		target.RawQuery = query.Encode()
		return &projectResponse{status: http.StatusSeeOther, location: target.String()}, nil
	})
}

func (a *API) completeOidcLogin(ctx context.Context, code, state string) (*projectResponse, error) {
	return a.authTx(ctx, func(tx pgx.Tx) (*projectResponse, error) {
		if code == "" || state == "" {
			return problem("OIDC_STATE_INVALID"), nil
		}
		var organization, providerID, nonceHash, verifierEncrypted, returnTo string
		err := tx.QueryRow(ctx, `UPDATE oidc_login_states SET consumed_at=clock_timestamp()
  WHERE state_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()
  RETURNING organization_id,provider_id,nonce_hash,pkce_verifier_encrypted,return_to`,
			digest(state)).Scan(&organization, &providerID, &nonceHash, &verifierEncrypted, &returnTo)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("OIDC_STATE_INVALID"), nil
		}
		if err != nil {
			return nil, err
		}
		var row identityProviderRow
		if err := tx.QueryRow(ctx, `SELECT id,organization_id,issuer,client_id,
  client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version
  FROM organization_identity_providers WHERE id=$1 AND organization_id=$2`,
			providerID, organization).Scan(&row.id, &row.organization, &row.issuer, &row.clientID,
			&row.secretEncrypted, &row.callbackURL, &row.allowedReturnURLs, &row.enabled, &row.version); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return problem("OIDC_STATE_INVALID"), nil
			}
			return nil, err
		}
		if !row.enabled {
			return problem("IDENTITY_PROVIDER_DISABLED"), nil
		}
		verifier, err := a.openSecret(verifierEncrypted)
		if err != nil {
			return problem("OIDC_TOKEN_INVALID"), nil
		}
		idToken, err := a.exchangeCode(ctx, row, code, verifier)
		if err != nil {
			return problem("OIDC_TOKEN_INVALID"), nil
		}
		subject, err := a.verifyIDToken(ctx, row, idToken, nonceHash)
		if err != nil {
			return problem("OIDC_TOKEN_INVALID"), nil
		}
		var userID string
		err = tx.QueryRow(ctx, `SELECT user_id FROM identity_provider_accounts
  WHERE provider_id=$1 AND organization_id=$2 AND subject=$3`,
			row.id, organization, subject).Scan(&userID)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("ACCOUNT_NOT_LINKED"), nil
		}
		if err != nil {
			return nil, err
		}
		var displayName string
		var member bool
		err = tx.QueryRow(ctx, `SELECT u.display_name, EXISTS(SELECT 1 FROM organization_memberships
  WHERE organization_id=$1 AND user_id=$2)
  FROM users u WHERE u.id=$2`, organization, userID).Scan(&displayName, &member)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !member) {
			return problem("ORGANIZATION_ACCESS_DENIED"), nil
		}
		if err != nil {
			return nil, err
		}
		token := randomSecretToken()
		sessionID := newEntityID("sess")
		if _, err := tx.Exec(ctx, `INSERT INTO auth_sessions
  (id,organization_id,user_id,provider_id,token_hash,expires_at)
  VALUES ($1,$2,$3,$4,$5,clock_timestamp()+$6::interval)`,
			sessionID, organization, userID, row.id, digest(token),
			fmt.Sprintf("%d seconds", int(a.sessionTTL().Seconds()))); err != nil {
			return nil, err
		}
		return &projectResponse{
			status:    http.StatusSeeOther,
			location:  returnTo,
			setCookie: []string{a.sessionCookie(token, int(a.sessionTTL().Seconds()))},
		}, nil
	})
}

func (a *API) authSession(request *http.Request) (*projectResponse, error) {
	return a.authTx(request.Context(), func(tx pgx.Tx) (*projectResponse, error) {
		token := a.sessionToken(request)
		if token == "" {
			return problem("UNAUTHENTICATED"), nil
		}
		var body coreapi.AuthSession
		var method string
		var role string
		var email, loginName *string
		var organizationName string
		var mustChange bool
		var status string
		err := tx.QueryRow(request.Context(), `SELECT s.user_id,u.display_name,u.email,u.username,u.status,
  s.organization_id,o.name,m.role::text,s.auth_method,s.expires_at,u.must_change_password
  FROM auth_sessions s
  JOIN users u ON u.id=s.user_id
  JOIN organizations o ON o.id=s.organization_id
  JOIN organization_memberships m ON m.organization_id=s.organization_id AND m.user_id=s.user_id
  WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,
			digest(token)).Scan(&body.PrincipalId, &body.DisplayName, &email, &loginName, &status,
			&body.OrganizationId, &organizationName, &role, &method, &body.ExpiresAt, &mustChange)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("UNAUTHENTICATED"), nil
		}
		if err != nil {
			return nil, err
		}
		if status != "active" {
			return problem("UNAUTHENTICATED"), nil
		}
		body.Email = email
		body.Username = loginName
		body.OrganizationName = authPtr(organizationName)
		body.Role = authPtr(coreapi.PermissionRole(role))
		body.AuthMethod = authPtr(coreapi.AuthSessionAuthMethod(method))
		body.MustChangePassword = authPtr(mustChange && method == "password")
		return &projectResponse{status: 200, body: body}, nil
	})
}

func (a *API) logoutSession(request *http.Request) (*projectResponse, error) {
	return a.authTx(request.Context(), func(tx pgx.Tx) (*projectResponse, error) {
		token := a.sessionToken(request)
		if token == "" {
			return problem("UNAUTHENTICATED"), nil
		}
		tag, err := tx.Exec(request.Context(), `UPDATE auth_sessions SET revoked_at=clock_timestamp()
  WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()`, digest(token))
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return problem("UNAUTHENTICATED"), nil
		}
		return &projectResponse{status: 204, setCookie: []string{a.sessionCookie("", 0)}}, nil
	})
}

// authHTTP is mounted before bearer routing; these endpoints are anonymous or
// cookie-only by contract (ADR-040).
func (a *API) authHTTP(w http.ResponseWriter, r *http.Request) {
	var response *projectResponse
	var err error
	segments := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1"), "/"), "/")
	query := r.URL.Query()
	isRead := r.Method == http.MethodGet || r.Method == http.MethodHead
	switch {
	case isRead && len(segments) == 4 && segments[0] == "auth" &&
		segments[1] == "oidc" && segments[3] == "authorize":
		response, err = a.startOidcLogin(r.Context(), segments[2], query.Get("returnTo"))
	case isRead && len(segments) == 3 && segments[0] == "auth" &&
		segments[1] == "oidc" && segments[2] == "callback":
		response, err = a.completeOidcLogin(r.Context(), query.Get("code"), query.Get("state"))
	case isRead && len(segments) == 2 && segments[0] == "auth" && segments[1] == "session":
		response, err = a.authSession(r)
	case r.Method == http.MethodPost && len(segments) == 2 && segments[0] == "auth" && segments[1] == "logout":
		response, err = a.logoutSession(r)
	case r.Method == http.MethodPost && len(segments) == 2 && segments[0] == "auth" && segments[1] == "login":
		body, status := readJSONObject(w, r, 64<<10)
		if status != readBodyOK {
			writeReadBodyProblem(w, status, false)
			return
		}
		response, err = a.passwordLogin(r.Context(), body, r)
	case r.Method == http.MethodPost && len(segments) == 3 && segments[0] == "auth" &&
		segments[1] == "login" && segments[2] == "organization":
		body, status := readJSONObject(w, r, 64<<10)
		if status != readBodyOK {
			writeReadBodyProblem(w, status, false)
			return
		}
		response, err = a.selectLoginOrganization(r.Context(), body, r)
	default:
		_ = problem("NOT_FOUND").write(w)
		return
	}
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	_ = response.write(w)
}

// Strict-interface methods. Auth routes are intercepted by ProjectHandler, but
// the generated interface still requires one handler per operation.
func (a *API) GetOrganizationIdentityProvider(ctx context.Context, r coreapi.GetOrganizationIdentityProviderRequestObject) (coreapi.GetOrganizationIdentityProviderResponseObject, error) {
	return a.projectOperation(ctx, "identity-provider-get", r.OrganizationId, r)
}

func (a *API) PutOrganizationIdentityProvider(ctx context.Context, r coreapi.PutOrganizationIdentityProviderRequestObject) (coreapi.PutOrganizationIdentityProviderResponseObject, error) {
	return a.projectOperation(ctx, "identity-provider-put", r.OrganizationId, r)
}

func (a *API) DeleteOrganizationIdentityProvider(ctx context.Context, r coreapi.DeleteOrganizationIdentityProviderRequestObject) (coreapi.DeleteOrganizationIdentityProviderResponseObject, error) {
	return a.projectOperation(ctx, "identity-provider-delete", r.OrganizationId, r)
}

func (a *API) ListIdentityProviderAccounts(ctx context.Context, r coreapi.ListIdentityProviderAccountsRequestObject) (coreapi.ListIdentityProviderAccountsResponseObject, error) {
	return a.projectOperation(ctx, "identity-accounts", r.OrganizationId, r)
}

func (a *API) BindIdentityProviderAccount(ctx context.Context, r coreapi.BindIdentityProviderAccountRequestObject) (coreapi.BindIdentityProviderAccountResponseObject, error) {
	return a.projectOperation(ctx, "identity-account-bind", r.OrganizationId, r.UserId)
}

func (a *API) UnbindIdentityProviderAccount(ctx context.Context, r coreapi.UnbindIdentityProviderAccountRequestObject) (coreapi.UnbindIdentityProviderAccountResponseObject, error) {
	return a.projectOperation(ctx, "identity-account-unbind", r.OrganizationId, r.UserId)
}

func (a *API) StartOidcLogin(ctx context.Context, r coreapi.StartOidcLoginRequestObject) (coreapi.StartOidcLoginResponseObject, error) {
	returnTo := ""
	if r.Params.ReturnTo != nil {
		returnTo = string(*r.Params.ReturnTo)
	}
	return a.startOidcLogin(ctx, string(r.OrganizationId), returnTo)
}

func (a *API) CompleteOidcLogin(ctx context.Context, r coreapi.CompleteOidcLoginRequestObject) (coreapi.CompleteOidcLoginResponseObject, error) {
	return a.completeOidcLogin(ctx, r.Params.Code, r.Params.State)
}

func (a *API) GetAuthSession(ctx context.Context, r coreapi.GetAuthSessionRequestObject) (coreapi.GetAuthSessionResponseObject, error) {
	if wire, ok := ctx.Value(projectWireKey{}).(*projectWire); ok {
		return a.authSession(wire.request)
	}
	return problem("UNAUTHENTICATED"), nil
}

func (a *API) LogoutAuthSession(ctx context.Context, r coreapi.LogoutAuthSessionRequestObject) (coreapi.LogoutAuthSessionResponseObject, error) {
	if wire, ok := ctx.Value(projectWireKey{}).(*projectWire); ok {
		return a.logoutSession(wire.request)
	}
	return problem("UNAUTHENTICATED"), nil
}
