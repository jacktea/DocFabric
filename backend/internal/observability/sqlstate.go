package observability

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	SQLStateLockNotAvailable = "55P03"
	SQLStateDeadlockDetected = "40P01"
	SQLStateQueryCanceled    = "57014"
	SQLStateConnectionClass  = "08xxx"
	SQLStateOther            = "other"
)

// NormalizeSQLState collapses arbitrary PostgreSQL SQLSTATE codes into the
// closed low-cardinality enum required by db_errors_total.
func NormalizeSQLState(code string) string {
	code = strings.ToUpper(strings.TrimSpace(code))
	switch {
	case code == SQLStateLockNotAvailable,
		code == SQLStateDeadlockDetected,
		code == SQLStateQueryCanceled:
		return code
	case strings.HasPrefix(code, "08"):
		return SQLStateConnectionClass
	default:
		return SQLStateOther
	}
}

// SQLStateFromError extracts a PostgreSQL SQLSTATE from err and normalizes it.
// Non-PostgreSQL errors map to "other" so db_errors_total stays a closed enum.
func SQLStateFromError(err error) string {
	if err == nil {
		return ""
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && strings.TrimSpace(pgErr.Code) != "" {
		return NormalizeSQLState(pgErr.Code)
	}
	var coder interface{ SQLState() string }
	if errors.As(err, &coder) {
		if code := strings.TrimSpace(coder.SQLState()); code != "" {
			return NormalizeSQLState(code)
		}
	}
	return SQLStateOther
}

// SQLStateTracer implements pgx.QueryTracer and pgx.BatchTracer to report
// database errors to the server's db_errors_total{sqlstate} counter.
type SQLStateTracer struct {
	record func(sqlstate string)
}

// NewSQLStateTracer builds a tracer that invokes record with the normalized
// SQLSTATE for every failed query or batch query.
func NewSQLStateTracer(record func(sqlstate string)) *SQLStateTracer {
	return &SQLStateTracer{record: record}
}

func (t *SQLStateTracer) report(err error) {
	if t == nil || t.record == nil || err == nil {
		return
	}
	code := SQLStateFromError(err)
	if code == "" {
		return
	}
	t.record(code)
}

func (t *SQLStateTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return ctx
}

func (t *SQLStateTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	t.report(data.Err)
}

func (t *SQLStateTracer) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	return ctx
}

func (t *SQLStateTracer) TraceBatchQuery(_ context.Context, _ *pgx.Conn, data pgx.TraceBatchQueryData) {
	t.report(data.Err)
}

func (t *SQLStateTracer) TraceBatchEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceBatchEndData) {}
