package core

import (
	"context"
	"errors"
	"sync/atomic"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// CallerPrincipal is the transport-free authenticated principal resolved
// inside a transaction.
type CallerPrincipal struct {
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

// CallerAuth carries transport-free authentication credentials/hooks into a
// DomainRuntime transaction.
type CallerAuth struct {
	// Principal injects an already-resolved identity (primarily for unit tests).
	Principal *CallerPrincipal

	// BearerToken resolves a Bearer credential inside the opened transaction
	// without taking credential row locks up front.
	BearerToken    string
	ExpectedUserID string

	// MissingTokenError overrides the default UNAUTHENTICATED rejection when
	// neither Principal, Resolve, nor BearerToken is present.
	MissingTokenError *DomainError

	// AllowPasswordChange bypasses the default PASSWORD_CHANGE_REQUIRED block.
	AllowPasswordChange bool

	// AfterAuth runs optional transport-owned query allowlist checks inside the
	// opened transaction immediately after authentication succeeds.
	AfterAuth func() *DomainError

	// Resolve resolves HTTP session/bearer + CSRF inside the opened transaction.
	Resolve func(ctx context.Context, q rowQuerier, isWrite bool) (*CallerPrincipal, *DomainError, error)
}

// TxSpec declares transaction properties before any lock is acquired.
type TxSpec struct {
	Operation   string
	ACLMutation bool
	Write       bool
}

// FetchedExternalImage is the transport-free payload returned by an external
// image fetcher after SSRF validation, download, size/dimension verification,
// and normalization.
type FetchedExternalImage struct {
	Name      string
	MediaType string
	Data      []byte
	SHA256    string
}

// ExternalImageFetcher abstracts HTTP URL validation and SSRF-hardened fetching
// so domain_assets.go never imports net/http.
type ExternalImageFetcher interface {
	ValidateAndFetch(ctx context.Context, rawURL string, overrideName *string) (FetchedExternalImage, *DomainError, error)
}

// DomainRuntime owns Core infrastructure dependencies and runs transport-free
// unit-of-work transactions across REST and MCP adapters.
type DomainRuntime struct {
	db                  *pgxpool.Pool
	objects             *objectWriteExecutor
	search              SearchClient
	metrics             search.MetricWriter
	cursorSecret        []byte
	cursorTTL           *atomic.Int64
	identitySecret      []byte
	rendererSecret      string
	imageFetcher        ExternalImageFetcher
	inlineDocumentLinks bool
	resolveOrgEmbedding func(row orgAISettingsRow) (resolvedOrgEmbedding, bool)
	embedQuery          func(ctx context.Context, orgID string, projectID, siteID, actorUserID, sessionHash *string, feature string, emb resolvedOrgEmbedding, queryText string) ([]float32, bool)
}

// runDomainRead executes a read-only unit of work inside a single database
// transaction without two-phase object storage staging.
func runDomainRead[T any](
	ctx context.Context,
	rt *DomainRuntime,
	auth CallerAuth,
	spec TxSpec,
	fn func(d *DomainTx) (T, error),
) (T, error) {
	spec.Write = false
	var zero T
	if rt == nil || rt.db == nil {
		return zero, ErrNotImplemented
	}
	return runTxPass(ctx, rt, auth, spec, nil, fn)
}

// runDomainWrite executes a mutating unit of work with two-phase out-of-tx
// object storage staging/cleanup and audit session settings.
func runDomainWrite[T any](
	ctx context.Context,
	rt *DomainRuntime,
	auth CallerAuth,
	spec TxSpec,
	fn func(d *DomainTx) (T, error),
) (T, error) {
	spec.Write = true
	var zero T
	if rt == nil || rt.db == nil {
		return zero, ErrNotImplemented
	}
	return runTwoPhaseObjectTx(
		ctx,
		rt.objects,
		func(_ T, err error) bool { return err != nil },
		func() (T, error) { return zero, domainProblem("RESOURCE_CONFLICT") },
		func() (T, error) { return zero, domainProblem("STORAGE_UNAVAILABLE") },
		func(reject *DomainError) (T, error) { return zero, reject },
		func(state *objectWriteState) (T, error) {
			return runTxPass(ctx, rt, auth, spec, state, fn)
		},
	)
}

// runTxPass runs a typed single transaction pass (or validation pass returning
// errObjectsStaged) on DomainRuntime.
func runTxPass[T any](
	ctx context.Context,
	rt *DomainRuntime,
	auth CallerAuth,
	spec TxSpec,
	state *objectWriteState,
	fn func(d *DomainTx) (T, error),
) (T, error) {
	var zero T
	var tx pgx.Tx
	committed := false
	var staged error
	var stagedCleanups []string

	defer func() {
		if committed || errors.Is(staged, errObjectsStaged) {
			return
		}
		if tx != nil {
			_ = tx.Rollback(ctx)
		}
		if rt.objects != nil {
			for _, key := range stagedCleanups {
				rt.objects.discardObjects(context.Background(), []objectWrite{{key: key}}, true)
			}
		}
	}()

	var err error
	tx, err = rt.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return zero, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	d := &DomainTx{
		ctx:              ctx,
		tx:               tx,
		rt:               rt,
		operation:        spec.Operation,
		objects:          state,
		locks:            newTxLockLedger(spec.ACLMutation),
		storageAvailable: rt.objects != nil && rt.objects.available(),
		storageKeyFn: func(rel string) string {
			if rt.objects == nil {
				return ""
			}
			return rt.objects.key(rel)
		},
		addObjectCleanup: func(key string) {
			if key != "" {
				stagedCleanups = append(stagedCleanups, key)
			}
		},
	}

	principal, dErr, err := rt.resolveCaller(ctx, tx, auth, spec.Write)
	if err != nil {
		return zero, err
	}
	if dErr != nil {
		return zero, dErr
	}
	if auth.AfterAuth != nil {
		if qErr := auth.AfterAuth(); qErr != nil {
			return zero, qErr
		}
	}
	d.principal = principal

	if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation',$2,true),set_config('docfabric.mutation_id',$3,true)`,
		principal.UserID, spec.Operation, randomSecretToken()); err != nil {
		return zero, err
	}

	res, fnErr := fn(d)
	var pgerr *pgconn.PgError
	if errors.As(fnErr, &pgerr) && pgerr.ConstraintName == "asset_reference_available" {
		fnErr = domainValidation("", "asset_unavailable", "Referenced asset is unavailable")
	}

	if fnErr == nil && state != nil && state.uploaded == nil && len(state.staged)+len(state.removals)+len(state.verifications) > 0 {
		staged = errObjectsStaged
		return zero, staged
	}
	if fnErr != nil {
		if len(d.afterAbort) > 0 {
			_ = tx.Rollback(ctx)
			for _, hook := range d.afterAbort {
				hook()
			}
		}
		return zero, fnErr
	}
	if err = tx.Commit(ctx); err != nil {
		if len(d.afterAbort) > 0 {
			_ = tx.Rollback(ctx)
			for _, hook := range d.afterAbort {
				hook()
			}
		}
		return zero, err
	}
	committed = true
	for _, hook := range d.afterCommit {
		hook()
	}
	return res, nil
}

func (rt *DomainRuntime) resolveCaller(ctx context.Context, q rowQuerier, auth CallerAuth, isWrite bool) (*CallerPrincipal, *DomainError, error) {
	var principal *CallerPrincipal
	switch {
	case auth.Principal != nil:
		copyP := *auth.Principal
		principal = &copyP
	case auth.Resolve != nil:
		var dErr *DomainError
		var err error
		principal, dErr, err = auth.Resolve(ctx, q, isWrite)
		if err != nil || dErr != nil {
			return nil, dErr, err
		}
	case auth.BearerToken != "":
		var dErr *DomainError
		var err error
		principal, dErr, err = resolveBearerPrincipal(ctx, q, auth.BearerToken, false)
		if err != nil || dErr != nil {
			return nil, dErr, err
		}
	default:
		if auth.MissingTokenError != nil {
			return nil, auth.MissingTokenError, nil
		}
		return nil, domainProblem("UNAUTHENTICATED"), nil
	}

	if principal == nil {
		return nil, domainProblem("UNAUTHENTICATED"), nil
	}
	if auth.ExpectedUserID != "" && principal.UserID != auth.ExpectedUserID {
		return nil, domainProblem("NOT_FOUND"), nil
	}
	if principal.MustChangePassword && !auth.AllowPasswordChange {
		return nil, domainProblem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if isWrite && principal.Method == "bearer" && principal.AccessScope == apiTokenScopeReadOnly {
		return nil, domainReadOnlyToken(), nil
	}
	return principal, nil, nil
}

// resolveBearerPrincipal verifies an API bearer token against identity_credentials
// without taking credential locks up front.
func resolveBearerPrincipal(ctx context.Context, q rowQuerier, rawToken string, lockCredential bool) (*CallerPrincipal, *DomainError, error) {
	lockClause := ""
	if lockCredential {
		lockClause = " FOR SHARE OF c"
	}
	var (
		userID             string
		displayName        string
		status             string
		mustChangePassword bool
		credID             string
		orgScope           *string
		accessScope        string
	)
	err := q.QueryRow(ctx, `SELECT u.id,u.display_name,u.status,u.must_change_password,c.id,c.organization_id,c.access_scope
  FROM identity_credentials c JOIN users u ON u.id=c.user_id
  WHERE c.token_hash=$1 AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()`+lockClause, digest(rawToken)).
		Scan(&userID, &displayName, &status, &mustChangePassword, &credID, &orgScope, &accessScope)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domainProblem("UNAUTHENTICATED"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	if status != "active" {
		return nil, domainProblem("UNAUTHENTICATED"), nil
	}
	if mustChangePassword {
		return nil, domainProblem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if accessScope == "" {
		accessScope = apiTokenScopeReadWrite
	}
	return &CallerPrincipal{
		UserID:            userID,
		DisplayName:       displayName,
		OrganizationScope: orgScope,
		Method:            "bearer",
		AccessScope:       accessScope,
		CredentialID:      credID,
	}, nil, nil
}
