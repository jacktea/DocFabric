package core

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// P7-T009 Organization-scoped API tokens for third-party Bearer integrations.
// The raw token is returned only once; identity_credentials stores the SHA-256
// hash, a short display prefix and the issuing Organization. Authentication
// already resolves the credential scope; every project/search/reader path
// enforces it.

func apiTokenView(org, id, userID, displayName, name, prefix, accessScope string, createdAt, expiresAt time.Time, revokedAt *time.Time) coreapi.OrganizationApiToken {
	if accessScope == "" {
		accessScope = apiTokenScopeReadWrite
	}
	token := coreapi.OrganizationApiToken{
		TokenId:         coreapi.Id(id),
		OrganizationId:  coreapi.Id(org),
		UserId:          coreapi.Id(userID),
		UserDisplayName: displayName,
		Name:            name,
		Prefix:          prefix,
		AccessScope:     coreapi.ApiTokenAccessScope(accessScope),
		CreatedAt:       createdAt,
		ExpiresAt:       expiresAt,
		RevokedAt:       nullable.NewNullNullable[time.Time](),
	}
	if revokedAt != nil {
		token.RevokedAt = nullable.NewNullableWithValue(*revokedAt)
	}
	return token
}

func (s *projectSession) listOrganizationApiTokens(org string, q map[string][]string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	query := make(map[string][]string, len(q))
	for key, value := range q {
		query[key] = value
	}
	limit, err := pageLimitValues(query)
	if err != nil {
		return invalid("/limit"), nil
	}
	cursor := ""
	if values := query["cursor"]; len(values) > 0 {
		cursor = values[0]
	}
	if cursor != "" && !idPattern.MatchString(cursor) {
		return invalid("/cursor"), nil
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM identity_credentials WHERE organization_id=$1`, org).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT c.id,c.user_id,u.display_name,c.name,c.token_prefix,c.access_scope,
  c.created_at,c.expires_at,c.revoked_at
  FROM identity_credentials c JOIN users u ON u.id=c.user_id
  WHERE c.organization_id=$1 AND ($2='' OR c.id COLLATE "C" > $2 COLLATE "C")
  ORDER BY c.id COLLATE "C" LIMIT $3`, org, cursor, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.OrganizationApiToken{}
	next := nullable.NewNullNullable[coreapi.CursorToken]()
	count := 0
	for rows.Next() {
		count++
		if count > limit {
			break
		}
		var id, userID, displayName, name, prefix, accessScope string
		var createdAt, expiresAt time.Time
		var revokedAt *time.Time
		if err := rows.Scan(&id, &userID, &displayName, &name, &prefix, &accessScope,
			&createdAt, &expiresAt, &revokedAt); err != nil {
			return nil, err
		}
		items = append(items, apiTokenView(org, id, userID, displayName, name, prefix, accessScope, createdAt, expiresAt, revokedAt))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if count > limit {
		next = nullable.NewNullableWithValue(coreapi.CursorToken(items[len(items)-1].TokenId))
	}
	return &projectResponse{status: 200, body: coreapi.OrganizationApiTokenList{Items: items, NextCursor: next, Total: &total}}, nil
}

func (s *projectSession) createOrganizationApiToken(org string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	role, reject, err := s.organization(org)
	if reject != nil || err != nil {
		return reject, err
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	body := s.wire.body
	for key := range body {
		switch key {
		case "name", "userId", "expiresInDays", "accessScope":
		default:
			return invalid(""), nil
		}
	}
	name := strings.TrimSpace(field(body, "name"))
	if name == "" || len(name) > 120 {
		return invalid("/name"), nil
	}
	userID := field(body, "userId")
	if !idPattern.MatchString(userID) {
		return invalid("/userId"), nil
	}
	days := 0
	if raw, ok := body["expiresInDays"]; ok {
		_ = json.Unmarshal(raw, &days)
	}
	if days < 1 || days > 365 {
		return invalid("/expiresInDays"), nil
	}
	accessScope := apiTokenScopeReadWrite
	if raw, present := body["accessScope"]; present {
		var parsed string
		if len(raw) == 0 || string(raw) == "null" || json.Unmarshal(raw, &parsed) != nil ||
			(parsed != apiTokenScopeReadOnly && parsed != apiTokenScopeReadWrite) {
			return invalid("/accessScope"), nil
		}
		accessScope = parsed
	}
	var displayName string
	err = s.tx.QueryRow(s.ctx, `SELECT u.display_name
  FROM organization_memberships m JOIN users u ON u.id=m.user_id
  WHERE m.organization_id=$1 AND m.user_id=$2`, org, userID).Scan(&displayName)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("OWNER_NOT_MEMBER"), nil
	}
	if err != nil {
		return nil, err
	}
	raw := randomSecretToken()
	prefix := raw[:8]
	tokenID := newEntityID("tok")
	var createdAt, expiresAt time.Time
	err = s.tx.QueryRow(s.ctx, `INSERT INTO identity_credentials
  (token_hash,id,user_id,organization_id,name,token_prefix,created_by,access_scope,expires_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+$9::interval)
  RETURNING created_at,expires_at`,
		digest(raw), tokenID, userID, org, name, prefix, s.principal, accessScope,
		strconv.Itoa(days*24)+" hours").Scan(&createdAt, &expiresAt)
	if err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23505" {
			return nil, err
		}
		return nil, err
	}
	return &projectResponse{
		status: 201,
		body: coreapi.OrganizationApiTokenSecret{
			Token: raw,
			ApiToken: apiTokenView(org, tokenID, userID, displayName, name, prefix, accessScope,
				createdAt, expiresAt, nil),
		},
	}, nil
}

func (s *projectSession) revokeOrganizationApiToken(org, tokenID string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	if !idPattern.MatchString(tokenID) {
		return invalid("/tokenId"), nil
	}
	orgScope, reject, err := s.openOrgScope(org, AccessACLWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	role := orgScope.Role
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	tag, err := s.tx.Exec(s.ctx, `UPDATE identity_credentials SET revoked_at=clock_timestamp()
  WHERE id=$1 AND organization_id=$2`, tokenID, org)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return problem("NOT_FOUND"), nil
	}
	return &projectResponse{status: 204}, nil
}

// purgeOrganizationApiToken permanently removes a revoked token record so the
// list stops showing it; the stored hash disappears, so a copied secret can
// never authenticate again. Active tokens must be revoked first.
func (s *projectSession) purgeOrganizationApiToken(org, tokenID string) (*projectResponse, error) {
	if !idPattern.MatchString(org) {
		return invalid("/organizationId"), nil
	}
	if !idPattern.MatchString(tokenID) {
		return invalid("/tokenId"), nil
	}
	orgScope, reject, err := s.openOrgScope(org, AccessACLWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	role := orgScope.Role
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	var revokedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT revoked_at FROM identity_credentials
  WHERE id=$1 AND organization_id=$2`, tokenID, org).Scan(&revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if revokedAt == nil {
		return problem("API_TOKEN_NOT_REVOKED"), nil
	}
	tag, err := s.tx.Exec(s.ctx, `DELETE FROM identity_credentials
  WHERE id=$1 AND organization_id=$2 AND revoked_at IS NOT NULL`, tokenID, org)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return problem("NOT_FOUND"), nil
	}
	return &projectResponse{status: 204}, nil
}

func (a *API) ListOrganizationApiTokens(ctx context.Context, r coreapi.ListOrganizationApiTokensRequestObject) (coreapi.ListOrganizationApiTokensResponseObject, error) {
	return a.projectOperation(ctx, "organization-api-tokens", r.OrganizationId, r)
}

func (a *API) CreateOrganizationApiToken(ctx context.Context, r coreapi.CreateOrganizationApiTokenRequestObject) (coreapi.CreateOrganizationApiTokenResponseObject, error) {
	return a.projectOperation(ctx, "organization-api-token-create", r.OrganizationId, r)
}

func (a *API) RevokeOrganizationApiToken(ctx context.Context, r coreapi.RevokeOrganizationApiTokenRequestObject) (coreapi.RevokeOrganizationApiTokenResponseObject, error) {
	return a.projectOperation(ctx, "organization-api-token-revoke", r.OrganizationId, string(r.TokenId))
}

func (a *API) PurgeOrganizationApiToken(ctx context.Context, r coreapi.PurgeOrganizationApiTokenRequestObject) (coreapi.PurgeOrganizationApiTokenResponseObject, error) {
	return a.projectOperation(ctx, "organization-api-token-purge", r.OrganizationId, string(r.TokenId))
}

// pageLimitValues mirrors pageLimit for the map form used by the token list.
func pageLimitValues(q map[string][]string) (int, error) {
	values := q["limit"]
	if len(values) == 0 {
		return 50, nil
	}
	if len(values) != 1 {
		return 0, errors.New("repeated limit")
	}
	limit, err := strconv.Atoi(values[0])
	if err != nil || limit < 1 || limit > 100 {
		return 0, errors.New("invalid limit")
	}
	return limit, nil
}
