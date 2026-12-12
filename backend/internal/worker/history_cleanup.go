package worker

// Periodic cleanup of append-only operational history that previously grew
// forever: the 26 idempotency replay tables (`*_requests`), the auth session /
// login-selection / OIDC-state / login-throttle tables, processed outbox
// events, and the deactivated legacy faq_list_snapshots table.
//
// Every table group is drained by repeated LIMIT-bounded DELETE transactions.
// A batch never wraps an unbounded backlog in one long transaction, and each
// batch takes a transaction-scoped advisory lock keyed by the table so two
// Worker instances interleave batches instead of duplicating an unbounded
// delete. A table is allowed to finish on a later tick when the process is
// cancelled or another worker owns a batch.
import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// HistoryCleanupBatchSize bounds one DELETE transaction of the periodic
	// history sweep.
	HistoryCleanupBatchSize = 5000
	// DefaultHistoryRetentionDays is the operational history window for
	// idempotency replay rows and processed outbox events.
	DefaultHistoryRetentionDays = 30
	// DefaultHistoryCleanupInterval is the daily sweep cadence (startup run
	// included).
	DefaultHistoryCleanupInterval = 24 * time.Hour
	// historyCleanupLockKey domain-separates the history sweep advisory locks.
	historyCleanupLockKey int64 = 20261212
	// authHistoryGrace keeps a just-expired session/selection row long enough
	// for an in-flight request that read it before expiry to finish; every
	// authentication query still requires expires_at > now.
	authHistoryGrace = 24 * time.Hour
)

// HistoryCleanupReport summarizes one history sweep.
type HistoryCleanupReport struct {
	RetentionDays int
	// RequestsDeleted covers every discovered *_requests table with a
	// completed_at column.
	RequestsDeleted      int64
	AssetCleanupRequests int64
	AuthSessions         int64
	AuthLoginSelections  int64
	OIDCLoginStates      int64
	AuthLoginThrottles   int64
	OutboxEvents         int64
	LegacyFaqSnapshots   int64
	Batches              int
}

// CleanupHistory runs one history sweep. Tables are independent: a failure in
// one group is reported without preventing the others from being cleaned.
func CleanupHistory(ctx context.Context, pool *pgxpool.Pool, now time.Time, retentionDays int) (HistoryCleanupReport, error) {
	report := HistoryCleanupReport{RetentionDays: retentionDays}
	if pool == nil {
		return report, errors.New("history cleanup pool is not configured")
	}
	if retentionDays < 1 {
		retentionDays = DefaultHistoryRetentionDays
		report.RetentionDays = retentionDays
	}
	now = now.UTC()
	cutoff := now.AddDate(0, 0, -retentionDays)
	var failures []error

	// 26 idempotency replay tables. Discovery by catalog avoids a hardcoded
	// list drifting behind new operations; only tables ending in _requests with
	// a completed_at timestamp participate.
	rows, err := pool.Query(ctx, `SELECT table_name FROM information_schema.columns
WHERE table_schema='public' AND table_name ~ '^[a-z0-9_]+_requests$'
  AND column_name='completed_at' ORDER BY table_name`)
	if err != nil {
		failures = append(failures, fmt.Errorf("discover idempotency request tables: %w", err))
	} else {
		for rows.Next() {
			var table string
			if scanErr := rows.Scan(&table); scanErr != nil {
				failures = append(failures, fmt.Errorf("discover idempotency request tables: %w", scanErr))
				break
			}
			quoted := pgx.Identifier{table}.Sanitize()
			deleted, batches, deleteErr := runBatchedDelete(ctx, pool, "requests:"+table,
				fmt.Sprintf(`WITH expired AS (
  SELECT ctid FROM %s WHERE completed_at < $1 LIMIT $2
)
DELETE FROM %s t USING expired e WHERE t.ctid=e.ctid`, quoted, quoted),
				[]any{cutoff, HistoryCleanupBatchSize})
			report.RequestsDeleted += deleted
			report.Batches += batches
			if deleteErr != nil {
				failures = append(failures, fmt.Errorf("cleanup %s: %w", table, deleteErr))
			}
		}
		if err = rows.Err(); err != nil {
			failures = append(failures, fmt.Errorf("discover idempotency request tables: %w", err))
		}
		rows.Close()
	}

	// asset_cleanup_requests has no timestamp; it becomes reclaimable once the
	// referenced job reached a terminal state and then aged out.
	deleted, batches, err := runBatchedDelete(ctx, pool, "requests:asset_cleanup",
		`WITH expired AS (
  SELECT r.ctid FROM asset_cleanup_requests r
  JOIN asset_cleanup_jobs j ON j.id=r.job_id
  WHERE j.state IN ('completed','failed','cancelled') AND j.updated_at < $1
  LIMIT $2
)
DELETE FROM asset_cleanup_requests r USING expired e WHERE r.ctid=e.ctid`,
		[]any{cutoff, HistoryCleanupBatchSize})
	report.AssetCleanupRequests += deleted
	report.Batches += batches
	if err != nil {
		failures = append(failures, fmt.Errorf("cleanup asset_cleanup_requests: %w", err))
	}

	// Authentication state can go as soon as it cannot authenticate: expired
	// sessions (and revoked ones past the grace), expired one-time selections
	// and OIDC states, and login-throttle windows that are old and unlocked.
	for _, group := range []struct {
		label     string
		statement string
		args      []any
		count     *int64
	}{
		{
			label: "auth_sessions",
			statement: `WITH expired AS (
  SELECT ctid FROM auth_sessions WHERE expires_at < $1 OR revoked_at < $1 LIMIT $2
)
DELETE FROM auth_sessions s USING expired e WHERE s.ctid=e.ctid`,
			args:  []any{now.Add(-authHistoryGrace), HistoryCleanupBatchSize},
			count: &report.AuthSessions,
		},
		{
			label: "auth_login_selections",
			statement: `WITH expired AS (
  SELECT ctid FROM auth_login_selections WHERE expires_at < $1 LIMIT $2
)
DELETE FROM auth_login_selections s USING expired e WHERE s.ctid=e.ctid`,
			args:  []any{now, HistoryCleanupBatchSize},
			count: &report.AuthLoginSelections,
		},
		{
			label: "oidc_login_states",
			statement: `WITH expired AS (
  SELECT ctid FROM oidc_login_states WHERE expires_at < $1 LIMIT $2
)
DELETE FROM oidc_login_states s USING expired e WHERE s.ctid=e.ctid`,
			args:  []any{now, HistoryCleanupBatchSize},
			count: &report.OIDCLoginStates,
		},
		{
			label: "auth_login_throttles",
			statement: `WITH expired AS (
  SELECT ctid FROM auth_login_throttles
  WHERE window_started_at < $1 AND (locked_until IS NULL OR locked_until < $2)
  LIMIT $3
)
DELETE FROM auth_login_throttles t USING expired e WHERE t.ctid=e.ctid`,
			args:  []any{now.Add(-authHistoryGrace), now, HistoryCleanupBatchSize},
			count: &report.AuthLoginThrottles,
		},
	} {
		deleted, batches, err := runBatchedDelete(ctx, pool, "auth:"+group.label, group.statement, group.args)
		*group.count += deleted
		report.Batches += batches
		if err != nil {
			failures = append(failures, fmt.Errorf("cleanup %s: %w", group.label, err))
		}
	}

	// Processed outbox events are dispatch history, not the immutable
	// core_change_audit ledger. The migration-0008 trigger relaxation allows a
	// DELETE only for processed rows and only inside a transaction that opts in
	// through this transaction-local GUC. Unprocessed dead letters stay put as
	// runtime evidence (ADR-030).
	deleted, batches, err = runBatchedDelete(ctx, pool, "outbox:processed",
		`WITH expired AS (
  SELECT ctid FROM outbox_events
  WHERE processed_at IS NOT NULL AND processed_at < $1
  LIMIT $2
)
DELETE FROM outbox_events o USING expired e WHERE o.ctid=e.ctid`,
		[]any{cutoff, HistoryCleanupBatchSize},
		`SELECT set_config('docfabric.purge_processed_outbox','true',true)`)
	report.OutboxEvents += deleted
	report.Batches += batches
	if err != nil {
		failures = append(failures, fmt.Errorf("cleanup outbox_events: %w", err))
	}

	// P8-T014 stopped all writers to faq_list_snapshots and the other 16
	// snapshot tables, so the leak cannot grow. Existing pre-refactor rows are
	// still expired detail and are removed here instead of requiring another
	// migration on live data.
	deleted, batches, err = runBatchedDelete(ctx, pool, "snapshots:faq_list",
		`WITH expired AS (
  SELECT ctid FROM faq_list_snapshots WHERE expires_at < $1 LIMIT $2
)
DELETE FROM faq_list_snapshots s USING expired e WHERE s.ctid=e.ctid`,
		[]any{now, HistoryCleanupBatchSize})
	report.LegacyFaqSnapshots += deleted
	report.Batches += batches
	if err != nil {
		failures = append(failures, fmt.Errorf("cleanup faq_list_snapshots: %w", err))
	}

	return report, errors.Join(failures...)
}

// runBatchedDelete commits one LIMIT-bounded DELETE per transaction until the
// expired set is drained. prepare statements (a transaction-local GUC opt-in,
// for example) run in every batch. When another Worker owns the batch lock the
// function returns without error: the other process is doing the work.
func runBatchedDelete(ctx context.Context, pool *pgxpool.Pool, lockLabel, statement string, args []any, prepare ...string) (int64, int, error) {
	var deleted int64
	var batches int
	for {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return deleted, batches, err
		}
		var locked bool
		if err = tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended($1, $2))`,
			lockLabel, historyCleanupLockKey).Scan(&locked); err != nil {
			_ = tx.Rollback(ctx)
			return deleted, batches, err
		}
		if !locked {
			_ = tx.Rollback(ctx)
			return deleted, batches, nil
		}
		for _, prepareSQL := range prepare {
			if _, err = tx.Exec(ctx, prepareSQL); err != nil {
				_ = tx.Rollback(ctx)
				return deleted, batches, err
			}
		}
		tag, err := tx.Exec(ctx, statement, args...)
		if err != nil {
			_ = tx.Rollback(ctx)
			return deleted, batches, err
		}
		if err = tx.Commit(ctx); err != nil {
			return deleted, batches, err
		}
		rows := tag.RowsAffected()
		deleted += rows
		batches++
		if rows < HistoryCleanupBatchSize {
			return deleted, batches, nil
		}
	}
}

// RunHistoryCleanup runs one sweep at startup and then per interval until ctx
// ends. SIGTERM cancels the run context: at most the current batch transaction
// rolls back and the next Worker run continues from the same expired set.
func RunHistoryCleanup(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger, retentionDays int, interval time.Duration) {
	if interval <= 0 {
		interval = DefaultHistoryCleanupInterval
	}
	if retentionDays < 1 {
		retentionDays = DefaultHistoryRetentionDays
	}
	run := func() {
		runCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		report, err := CleanupHistory(runCtx, pool, time.Now().UTC(), retentionDays)
		if err != nil && ctx.Err() == nil {
			logger.Warn("history cleanup completed with errors", "error", err.Error())
		}
		logger.Info("history cleanup complete",
			"retention_days", report.RetentionDays,
			"request_rows_deleted", report.RequestsDeleted,
			"asset_cleanup_requests_deleted", report.AssetCleanupRequests,
			"auth_sessions_deleted", report.AuthSessions,
			"auth_login_selections_deleted", report.AuthLoginSelections,
			"oidc_login_states_deleted", report.OIDCLoginStates,
			"auth_login_throttles_deleted", report.AuthLoginThrottles,
			"outbox_events_deleted", report.OutboxEvents,
			"faq_list_snapshots_deleted", report.LegacyFaqSnapshots,
			"batches", report.Batches)
	}
	run()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}
