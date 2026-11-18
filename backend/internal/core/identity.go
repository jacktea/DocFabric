package core

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// identityProviderRow is the server-side representation; the encrypted secret
// never leaves this struct except as plaintext inside one token exchange.
type identityProviderRow struct {
	id, organization, issuer, clientID, secretEncrypted, callbackURL, version string
	allowedReturnURLs                                                         []string
	enabled                                                                   bool
}

func (a *API) sealSecret(plain string) (string, error) {
	if len(a.identity.SecretKey) != 32 {
		return "", errors.New("identity secret key is not configured")
	}
	block, err := aes.NewCipher(a.identity.SecretKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, nonce, []byte(plain), []byte("docfabric-oidc-v1"))
	return "v1." + base64.RawURLEncoding.EncodeToString(nonce) + "." +
		base64.RawURLEncoding.EncodeToString(sealed), nil
}

func (a *API) openSecret(envelope string) (string, error) {
	if len(a.identity.SecretKey) != 32 {
		return "", errors.New("identity secret key is not configured")
	}
	parts := strings.Split(envelope, ".")
	if len(parts) != 3 || parts[0] != "v1" {
		return "", errors.New("unsupported secret envelope")
	}
	nonce, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", err
	}
	ciphertext, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(a.identity.SecretKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(nonce) != gcm.NonceSize() {
		return "", errors.New("invalid secret nonce")
	}
	plain, err := gcm.Open(nil, nonce, ciphertext, []byte("docfabric-oidc-v1"))
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

// absoluteURL accepts HTTPS everywhere and plain HTTP only for loopback
// development, matching the database constraint in 0036.
func absoluteURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return false
	}
	switch parsed.Scheme {
	case "https":
		return true
	case "http":
		host := parsed.Hostname()
		return host == "127.0.0.1" || host == "localhost"
	default:
		return false
	}
}

func identityProviderBody(row identityProviderRow) coreapi.OrganizationIdentityProvider {
	urls := make([]coreapi.AbsoluteUrl, 0, len(row.allowedReturnURLs))
	for _, value := range row.allowedReturnURLs {
		urls = append(urls, coreapi.AbsoluteUrl(value))
	}
	return coreapi.OrganizationIdentityProvider{
		OrganizationId:    coreapi.Id(row.organization),
		Issuer:            row.issuer,
		ClientId:          row.clientID,
		HasClientSecret:   row.secretEncrypted != "",
		CallbackUrl:       coreapi.AbsoluteUrl(row.callbackURL),
		AllowedReturnUrls: urls,
		Enabled:           row.enabled,
	}
}

func identityProviderETag(row identityProviderRow) string {
	b, _ := json.Marshal(identityProviderBody(row))
	return `"` + digest(row.version+string(b)) + `"`
}

func singleHeader(header http.Header, name string) (string, bool, bool) {
	values := header.Values(name)
	if len(values) > 1 {
		return "", true, true
	}
	if len(values) == 0 {
		return "", false, false
	}
	return values[0], true, false
}

// loadIdentityProvider resolves the Organization administrator boundary and
// returns the configured provider. Non-members are masked as 404, members
// without the administrator role get 403 for every read and write.
func (s *projectSession) loadIdentityProvider(org string, write bool) (identityProviderRow, *projectResponse, error) {
	var row identityProviderRow
	if !idPattern.MatchString(org) {
		return row, invalid("/organizationId"), nil
	}
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return row, reject, err
	}
	if role != "administrator" {
		return row, problem("FORBIDDEN"), nil
	}
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	err = s.tx.QueryRow(s.ctx, `SELECT id,organization_id,issuer,client_id,
  client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version
  FROM organization_identity_providers WHERE organization_id=$1`+lock, org).Scan(
		&row.id, &row.organization, &row.issuer, &row.clientID, &row.secretEncrypted,
		&row.callbackURL, &row.allowedReturnURLs, &row.enabled, &row.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, nil, err
	}
	return row, nil, nil
}

func (s *projectSession) getIdentityProvider(org string) (*projectResponse, error) {
	row, reject, err := s.loadIdentityProvider(org, false)
	if reject != nil || err != nil {
		return reject, err
	}
	return &projectResponse{status: 200, body: identityProviderBody(row), etag: identityProviderETag(row)}, nil
}

func (s *projectSession) putIdentityProvider(org string) (*projectResponse, error) {
	row, reject, err := s.loadIdentityProviderForWrite(org)
	if reject != nil || err != nil {
		return reject, err
	}
	body := s.wire.body
	allowed := map[string]bool{
		"issuer": true, "clientId": true, "clientSecret": true,
		"callbackUrl": true, "allowedReturnUrls": true, "enabled": true,
	}
	for key := range body {
		if !allowed[key] {
			return invalid(""), nil
		}
	}
	issuer, clientID, callbackURL := field(body, "issuer"), field(body, "clientId"), field(body, "callbackUrl")
	if issuer == "" || clientID == "" || callbackURL == "" {
		return invalid("/issuer"), nil
	}
	if len(issuer) > 2048 || !absoluteURL(issuer) {
		return invalid("/issuer"), nil
	}
	if len(clientID) > 255 {
		return invalid("/clientId"), nil
	}
	if len(callbackURL) > 2048 || !absoluteURL(callbackURL) {
		return invalid("/callbackUrl"), nil
	}
	var urls []string
	if raw, ok := body["allowedReturnUrls"]; !ok || json.Unmarshal(raw, &urls) != nil ||
		len(urls) < 1 || len(urls) > 20 {
		return invalid("/allowedReturnUrls"), nil
	}
	seen := map[string]bool{}
	for _, value := range urls {
		if len(value) > 2048 || !absoluteURL(value) || seen[value] {
			return invalid("/allowedReturnUrls"), nil
		}
		seen[value] = true
	}
	var enabled bool
	if raw, ok := body["enabled"]; !ok || json.Unmarshal(raw, &enabled) != nil {
		return invalid("/enabled"), nil
	}
	var secret string
	secretPresent := false
	if raw, ok := body["clientSecret"]; ok {
		if json.Unmarshal(raw, &secret) != nil {
			return invalid("/clientSecret"), nil
		}
		secret = strings.TrimSpace(secret)
		if secret == "" || len(secret) > 4096 {
			return invalid("/clientSecret"), nil
		}
		secretPresent = true
	}

	ifMatch, hasIfMatch, badIfMatch := singleHeader(s.wire.request.Header, "If-Match")
	ifNoneMatch, hasIfNoneMatch, badIfNoneMatch := singleHeader(s.wire.request.Header, "If-None-Match")
	if badIfMatch || badIfNoneMatch {
		return problem("MALFORMED_REQUEST"), nil
	}
	if hasIfMatch && hasIfNoneMatch {
		return problem("MALFORMED_REQUEST"), nil
	}

	if row.id == "" {
		if hasIfMatch || !hasIfNoneMatch || ifNoneMatch != "*" {
			if hasIfNoneMatch && ifNoneMatch != "*" {
				return problem("MALFORMED_REQUEST"), nil
			}
			return problem("PRECONDITION_REQUIRED"), nil
		}
		if !secretPresent {
			return invalid("/clientSecret"), nil
		}
		sealed, err := s.api.sealSecret(secret)
		if err != nil {
			return problem("INTERNAL_ERROR"), nil
		}
		var id string
		for {
			id = newEntityID("idp")
			_, err = s.tx.Exec(s.ctx, `INSERT INTO organization_identity_providers
  (id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,
   allowed_return_urls,enabled,metadata_version)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
				id, org, issuer, clientID, sealed, callbackURL, urls, enabled, randomSecretToken())
			if err == nil {
				break
			}
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				if strings.Contains(pgErr.ConstraintName, "organization_id") {
					return problem("IDENTITY_PROVIDER_EXISTS"), nil
				}
				continue
			}
			return nil, err
		}
		created, reject, err := s.loadIdentityProvider(org, false)
		if reject != nil || err != nil {
			return reject, err
		}
		return &projectResponse{status: 201, body: identityProviderBody(created), etag: identityProviderETag(created)}, nil
	}

	if hasIfNoneMatch {
		return problem("IDENTITY_PROVIDER_EXISTS"), nil
	}
	if !hasIfMatch {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if !etagPattern.MatchString(ifMatch) || ifMatch != identityProviderETag(row) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if secretPresent {
		sealed, err := s.api.sealSecret(secret)
		if err != nil {
			return problem("INTERNAL_ERROR"), nil
		}
		row.secretEncrypted = sealed
	}
	row.issuer, row.clientID, row.callbackURL = issuer, clientID, callbackURL
	row.allowedReturnURLs, row.enabled = urls, enabled
	row.version = randomSecretToken()
	if _, err := s.tx.Exec(s.ctx, `UPDATE organization_identity_providers
  SET issuer=$2,client_id=$3,client_secret_encrypted=$4,callback_url=$5,
      allowed_return_urls=$6,enabled=$7,metadata_version=$8,updated_at=now()
  WHERE id=$1`, row.id, row.issuer, row.clientID, row.secretEncrypted, row.callbackURL,
		row.allowedReturnURLs, row.enabled, row.version); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: identityProviderBody(row), etag: identityProviderETag(row)}, nil
}

// loadIdentityProviderForWrite applies the administrator boundary without
// requiring an existing row: creation is a valid outcome.
func (s *projectSession) loadIdentityProviderForWrite(org string) (identityProviderRow, *projectResponse, error) {
	var row identityProviderRow
	if !idPattern.MatchString(org) {
		return row, invalid("/organizationId"), nil
	}
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return row, reject, err
	}
	if role != "administrator" {
		return row, problem("FORBIDDEN"), nil
	}
	err = s.tx.QueryRow(s.ctx, `SELECT id,organization_id,issuer,client_id,
  client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version
  FROM organization_identity_providers WHERE organization_id=$1 FOR UPDATE`, org).Scan(
		&row.id, &row.organization, &row.issuer, &row.clientID, &row.secretEncrypted,
		&row.callbackURL, &row.allowedReturnURLs, &row.enabled, &row.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return identityProviderRow{}, nil, nil
	}
	if err != nil {
		return row, nil, err
	}
	return row, nil, nil
}

func (s *projectSession) deleteIdentityProvider(org string) (*projectResponse, error) {
	row, reject, err := s.loadIdentityProvider(org, true)
	if reject != nil || err != nil {
		return reject, err
	}
	ifMatch, has, bad := singleHeader(s.wire.request.Header, "If-Match")
	if bad {
		return problem("MALFORMED_REQUEST"), nil
	}
	if !has {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if !etagPattern.MatchString(ifMatch) || ifMatch != identityProviderETag(row) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	var accounts int64
	if err := s.tx.QueryRow(s.ctx, `SELECT count(*) FROM identity_provider_accounts WHERE provider_id=$1`, row.id).Scan(&accounts); err != nil {
		return nil, err
	}
	if accounts > 0 {
		return problem("IDENTITY_PROVIDER_HAS_ACCOUNTS"), nil
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM organization_identity_providers WHERE id=$1`, row.id); err != nil {
		return nil, err
	}
	return &projectResponse{status: 204}, nil
}

func (s *projectSession) listIdentityAccounts(org string, q url.Values) (*projectResponse, error) {
	row, reject, err := s.loadIdentityProvider(org, false)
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
	rows, err := s.tx.Query(s.ctx, `SELECT a.user_id,u.display_name,a.subject,a.linked_at
  FROM identity_provider_accounts a JOIN users u ON u.id=a.user_id
  WHERE a.provider_id=$1 AND ($2='' OR a.user_id COLLATE "C" > $2 COLLATE "C")
  ORDER BY a.user_id COLLATE "C" LIMIT $3`, row.id, cursor, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.IdentityProviderAccount{}
	var next nullable.Nullable[coreapi.CursorToken]
	next = nullable.NewNullNullable[coreapi.CursorToken]()
	count := 0
	for rows.Next() {
		count++
		if count > limit {
			break
		}
		var item coreapi.IdentityProviderAccount
		if err := rows.Scan(&item.UserId, &item.DisplayName, &item.Subject, &item.LinkedAt); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if count > limit {
		next = nullable.NewNullableWithValue(coreapi.CursorToken(items[len(items)-1].UserId))
	}
	return &projectResponse{status: 200, body: coreapi.IdentityProviderAccountList{Items: items, NextCursor: next}}, nil
}

func validSubject(subject string) bool {
	if len(subject) < 1 || len(subject) > 255 {
		return false
	}
	for _, r := range subject {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func (s *projectSession) bindIdentityAccount(org, userID string) (*projectResponse, error) {
	row, reject, err := s.loadIdentityProvider(org, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(userID) {
		return invalid("/userId"), nil
	}
	for key := range s.wire.body {
		if key != "subject" {
			return invalid(""), nil
		}
	}
	subject := strings.TrimSpace(field(s.wire.body, "subject"))
	if !validSubject(subject) {
		return invalid("/subject"), nil
	}
	var member bool
	if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM organization_memberships
  WHERE organization_id=$1 AND user_id=$2)`, org, userID).Scan(&member); err != nil {
		return nil, err
	}
	if !member {
		return invalid("/userId"), nil
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO identity_provider_accounts
  (provider_id,organization_id,user_id,subject) VALUES ($1,$2,$3,$4)
  ON CONFLICT (provider_id,user_id) DO UPDATE SET subject=EXCLUDED.subject,linked_at=now()`,
		row.id, org, userID, subject); err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return problem("SUBJECT_ALREADY_LINKED"), nil
		}
		return nil, err
	}
	var account coreapi.IdentityProviderAccount
	if err := s.tx.QueryRow(s.ctx, `SELECT a.user_id,u.display_name,a.subject,a.linked_at
  FROM identity_provider_accounts a JOIN users u ON u.id=a.user_id
  WHERE a.provider_id=$1 AND a.user_id=$2`, row.id, userID).Scan(
		&account.UserId, &account.DisplayName, &account.Subject, &account.LinkedAt); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: account}, nil
}

func (s *projectSession) unbindIdentityAccount(org, userID string) (*projectResponse, error) {
	row, reject, err := s.loadIdentityProvider(org, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(userID) {
		return invalid("/userId"), nil
	}
	tag, err := s.tx.Exec(s.ctx, `DELETE FROM identity_provider_accounts
  WHERE provider_id=$1 AND organization_id=$2 AND user_id=$3`, row.id, org, userID)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return problem("NOT_FOUND"), nil
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE auth_sessions SET revoked_at=now()
  WHERE provider_id=$1 AND organization_id=$2 AND user_id=$3 AND revoked_at IS NULL`,
		row.id, org, userID); err != nil {
		return nil, err
	}
	return &projectResponse{status: 204}, nil
}
