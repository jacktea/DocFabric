package core

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
)

type httpAuthOptions struct {
	operation          string
	lockCredential     bool
	requireCSRF        bool
	allowReadOnlyWrite bool
	passwordExempt     bool
	setSessionConfig   bool
}

type httpOpKernel struct {
	api *API
}

func (a *API) httpKernel() httpOpKernel {
	return httpOpKernel{api: a}
}

func (k httpOpKernel) newSession(ctx context.Context, tx pgx.Tx, wire *projectWire, auth *authPrincipal) *projectSession {
	principal := ""
	if auth != nil {
		principal = auth.UserID
	}
	return &projectSession{
		ctx:       ctx,
		tx:        tx,
		wire:      wire,
		api:       k.api,
		storage:   k.api.storage,
		auth:      auth,
		principal: principal,
	}
}

func (k httpOpKernel) authorizePrincipal(auth *authPrincipal, req *http.Request, opts httpAuthOptions) *projectResponse {
	if opts.requireCSRF && k.api != nil && req != nil && auth.Method != "bearer" {
		if rej := k.api.csrfReject(req); rej != nil {
			return rej
		}
	}
	if !opts.passwordExempt && auth.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED")
	}
	if !opts.allowReadOnlyWrite && req != nil {
		if rej := readOnlyBearerWriteReject(auth, req.Method); rej != nil {
			return rej
		}
	}
	return nil
}

func (k httpOpKernel) authenticateQuery(ctx context.Context, q rowQuerier, req *http.Request, opts httpAuthOptions) (*authPrincipal, *projectResponse, error) {
	auth, reject, err := readRequestPrincipal(ctx, q, req, opts.lockCredential)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	if rej := k.authorizePrincipal(auth, req, opts); rej != nil {
		return nil, rej, nil
	}
	return auth, nil, nil
}

func (k httpOpKernel) authenticateTx(ctx context.Context, tx pgx.Tx, req *http.Request, opts httpAuthOptions) (*authPrincipal, *projectResponse, error) {
	auth, reject, err := k.authenticateQuery(ctx, tx, req, opts)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	if opts.setSessionConfig {
		if strings.TrimSpace(opts.operation) == "" {
			return nil, nil, errors.New("audit operation required for write transaction")
		}
		if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation',$2,true),set_config('docfabric.mutation_id',$3,true)`,
			auth.UserID, opts.operation, randomSecretToken()); err != nil {
			return nil, nil, err
		}
	}
	return auth, nil, nil
}

// recheckPrincipalTx re-reads credential state inside an existing transaction
// after acquiring an Organization lock, matching prior s.authenticate semantics.
func (k httpOpKernel) recheckPrincipalTx(ctx context.Context, tx pgx.Tx, req *http.Request) (*authPrincipal, *projectResponse, error) {
	return k.authenticateTx(ctx, tx, req, httpAuthOptions{
		requireCSRF:        false,
		passwordExempt:     true,
		allowReadOnlyWrite: true,
	})
}

func (k httpOpKernel) runAuthRead(ctx context.Context, opts httpAuthOptions) (*authPrincipal, *projectResponse, error) {
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok || wire == nil || wire.request == nil {
		return nil, problem("NOT_FOUND"), nil
	}
	tx, err := k.api.db.Begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	opts.requireCSRF = true
	return k.authenticateTx(ctx, tx, wire.request, opts)
}

func (k httpOpKernel) runMultiPhaseRead(
	ctx context.Context,
	wire *projectWire,
	opts httpAuthOptions,
	fn func(tx pgx.Tx, auth *authPrincipal, s *projectSession) (*projectResponse, error),
) (*projectResponse, error) {
	tx, err := k.api.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	opts.requireCSRF = true
	auth, reject, err := k.authenticateTx(ctx, tx, wire.request, opts)
	if reject != nil || err != nil {
		return reject, err
	}
	s := k.newSession(ctx, tx, wire, auth)
	return fn(tx, auth, s)
}

func (k httpOpKernel) runMultiPhaseWrite(
	ctx context.Context,
	wire *projectWire,
	opts httpAuthOptions,
	fn func(tx pgx.Tx, auth *authPrincipal, s *projectSession) (*projectResponse, error),
) (*projectResponse, error) {
	tx, err := k.api.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	opts.requireCSRF = true
	opts.setSessionConfig = true
	auth, reject, err := k.authenticateTx(ctx, tx, wire.request, opts)
	if reject != nil || err != nil {
		return reject, err
	}
	s := k.newSession(ctx, tx, wire, auth)
	runAbortCleanup := func() {
		_ = tx.Rollback(ctx)
		for _, hook := range s.afterAbort {
			hook()
		}
		for _, undo := range s.cleanup {
			undo()
		}
	}
	resp, err := fn(tx, auth, s)
	if err != nil || resp == nil || resp.status >= 400 {
		runAbortCleanup()
		return resp, err
	}
	if err := tx.Commit(ctx); err != nil {
		runAbortCleanup()
		return nil, err
	}
	for _, hook := range s.afterCommit {
		hook()
	}
	return resp, nil
}

func (k httpOpKernel) runStream(
	ctx context.Context,
	w http.ResponseWriter,
	wire *projectWire,
	opts httpAuthOptions,
	prepare func(tx pgx.Tx, auth *authPrincipal, s *projectSession) (reject *projectResponse, postRollback func(), err error),
) bool {
	tx, err := k.api.db.Begin(ctx)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return false
	}
	rollback := func() {
		if tx != nil {
			_ = tx.Rollback(ctx)
			tx = nil
		}
	}
	defer rollback()

	opts.requireCSRF = true
	auth, reject, err := k.authenticateTx(ctx, tx, wire.request, opts)
	if err != nil {
		rollback()
		_ = problem("INTERNAL_ERROR").write(w)
		return false
	}
	if reject != nil {
		rollback()
		_ = reject.write(w)
		return false
	}
	s := k.newSession(ctx, tx, wire, auth)
	reject, postRollback, err := prepare(tx, auth, s)
	rollback()
	if postRollback != nil {
		postRollback()
	}
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return false
	}
	if reject != nil {
		_ = reject.write(w)
		return false
	}
	return true
}

func (k httpOpKernel) authenticatePublicPrincipal(ctx context.Context, req *http.Request) (*authPrincipal, bool) {
	auth, reject, err := authenticateRequest(ctx, k.api.db, req)
	if err != nil || reject != nil || auth == nil {
		return nil, false
	}
	return auth, true
}
