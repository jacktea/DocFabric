package core

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// OrganizationSummary is the transport-free organization membership projection.
type OrganizationSummary struct {
	OrganizationID string    `json:"organizationId"`
	Name           string    `json:"name"`
	Description    string    `json:"description"`
	Role           string    `json:"role"`
	CreatedAt      time.Time `json:"createdAt"`
}

// CreateProjectInput carries validated/raw inputs to create a Project with
// optional explicit fingerprint override (used by REST to keep canonical body
// fingerprint compatibility on idempotency replay).
type CreateProjectInput struct {
	OrganizationID string
	Name           string
	DefaultLocale  string
	IdempotencyKey string
	Fingerprint    string
	Operation      string
	ValidateBody   func() *DomainError
}

// CreateProjectResult returns the created or replayed Project and its ETag.
type CreateProjectResult struct {
	Project coreapi.Project
	ETag    string
}

// ListOrganizations returns all active organizations where the caller is a member.
func (rt *DomainRuntime) ListOrganizations(ctx context.Context, auth CallerAuth, operation string) ([]OrganizationSummary, error) {
	if operation == "" {
		operation = "mcp.list_organizations"
	}
	return runDomainRead(ctx, rt, auth, TxSpec{Operation: operation}, func(d *DomainTx) ([]OrganizationSummary, error) {
		p := d.Principal()
		credID, sessID := p.CredentialID, p.SessionID
		var scopeOrg any
		if p.OrganizationScope != nil {
			scopeOrg = *p.OrganizationScope
		}
		rows, err := d.Tx().Query(d.Context(), `SELECT o.id, o.name, o.description, m.role::text, o.created_at
  FROM organization_memberships m
  JOIN organizations o ON o.id = m.organization_id
  JOIN users u ON u.id = m.user_id
  WHERE m.user_id = $1
    AND u.status = 'active'
    AND ($3 = '' OR EXISTS (SELECT 1 FROM identity_credentials c WHERE c.id = $3 AND c.revoked_at IS NULL AND c.expires_at > clock_timestamp()))
    AND ($4 = '' OR EXISTS (SELECT 1 FROM auth_sessions a WHERE a.id = $4 AND a.revoked_at IS NULL AND a.expires_at > clock_timestamp()))
    AND ($2::text IS NULL OR o.id = $2::text)
  ORDER BY o.name COLLATE "C", o.id COLLATE "C"
  FOR SHARE OF o`, p.UserID, scopeOrg, credID, sessID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		items := []OrganizationSummary{}
		for rows.Next() {
			var item OrganizationSummary
			if scanErr := rows.Scan(&item.OrganizationID, &item.Name, &item.Description, &item.Role, &item.CreatedAt); scanErr != nil {
				return nil, scanErr
			}
			item.CreatedAt = item.CreatedAt.UTC()
			items = append(items, item)
		}
		if err = rows.Err(); err != nil {
			return nil, err
		}
		return items, nil
	})
}

// CreateProject creates a Project inside an Organization with strict Org -> Project
// lock ordering, ACL mutation locking, and 24h idempotency replay.
func (rt *DomainRuntime) CreateProject(ctx context.Context, auth CallerAuth, in CreateProjectInput) (CreateProjectResult, error) {
	op := in.Operation
	if op == "" {
		op = "create"
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op, ACLMutation: true}, func(d *DomainTx) (CreateProjectResult, error) {
		var zero CreateProjectResult
		org, err := d.OpenOrg(in.OrganizationID)
		if err != nil {
			return zero, err
		}
		if err := org.RequireAdmin(); err != nil {
			return zero, err
		}
		if in.ValidateBody != nil {
			if dErr := in.ValidateBody(); dErr != nil {
				return zero, dErr
			}
		} else {
			if strings.TrimSpace(in.Name) == "" {
				return zero, domainInvalid("/name")
			}
			if !localePattern.MatchString(in.DefaultLocale) {
				return zero, domainInvalid("/defaultLocale")
			}
		}
		if !keyPattern.MatchString(in.IdempotencyKey) {
			return zero, domainProblem("MALFORMED_REQUEST")
		}
		var acquired bool
		if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", d.Principal().UserID+":"+in.IdempotencyKey).Scan(&acquired); err != nil {
			return zero, err
		}
		if !acquired {
			return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
		}

		fingerprint := in.Fingerprint
		if fingerprint == "" {
			canon, mErr := canonicalJSONBytes(map[string]any{
				"organizationId": in.OrganizationID,
				"name":           in.Name,
				"defaultLocale":  in.DefaultLocale,
			})
			if mErr != nil {
				fingerprint = digest("!unencodable")
			} else {
				fingerprint = digest(string(canon))
			}
		}

		var storedFingerprint, projectID, storedETag string
		var storedBody []byte
		err = d.Tx().QueryRow(d.Context(), `SELECT fingerprint,project_id,response_body,response_etag FROM project_create_requests
 WHERE principal_id=$1 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, d.Principal().UserID, in.IdempotencyKey).
			Scan(&storedFingerprint, &projectID, &storedBody, &storedETag)
		if err == nil {
			proj, openErr := org.OpenProject(projectID, false)
			if openErr != nil {
				return zero, openErr
			}
			if proj.Project.Lifecycle == "archived" {
				return zero, domainProblem("ARCHIVED")
			}
			if storedFingerprint != fingerprint {
				return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
			}
			var original coreapi.Project
			if uErr := json.Unmarshal(storedBody, &original); uErr != nil {
				return zero, uErr
			}
			if !reflect.DeepEqual(original.Authorization, proj.Project.Authorization) {
				original.Authorization = proj.Project.Authorization
				storedETag = etag(original, proj.Version)
			}
			return CreateProjectResult{Project: original, ETag: storedETag}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return zero, err
		}

		if _, err = d.Tx().Exec(d.Context(), "DELETE FROM project_create_requests WHERE principal_id=$1 AND request_key=$2", d.Principal().UserID, in.IdempotencyKey); err != nil {
			return zero, err
		}
		id := newEntityID("p")
		version := randomSecretToken()
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,$4,$5)`,
			id, in.OrganizationID, in.Name, normalizeLocale(in.DefaultLocale), version); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), "INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'administrator')", id, d.Principal().UserID); err != nil {
			return zero, err
		}
		proj, openErr := org.OpenProject(id, false)
		if openErr != nil {
			return zero, openErr
		}
		createdETag := etag(proj.Project, proj.Version)
		b, err := json.Marshal(proj.Project)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO project_create_requests(principal_id,request_key,fingerprint,project_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6)`,
			d.Principal().UserID, in.IdempotencyKey, fingerprint, id, b, createdETag); err != nil {
			return zero, err
		}
		return CreateProjectResult{Project: proj.Project, ETag: createdETag}, nil
	})
}
