package ai

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	// UsageRetentionDays is the frozen 90-day retention window for ai_usage_events (ADR-059 D2).
	UsageRetentionDays = 90
	// UsageRetentionBatchSize bounds one DELETE transaction. Expired rows are
	// drained by repeated short transactions; a large backfill never runs as a
	// single long delete.
	UsageRetentionBatchSize = 5000
	// usageRetentionLockKey serializes concurrent AI usage purge batches.
	usageRetentionLockKey int64 = 20261125
)

// Beginner opens a transaction for retention cleanup.
type Beginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// UsageRetentionReport summarizes one 90-day cleanup pass over ai_usage_events.
type UsageRetentionReport struct {
	Skipped       bool
	Cutoff        time.Time
	EventsDeleted int64
	Batches       int
}

// DryRunUsageRetention counts ai_usage_events rows older than 90 days without deleting.
func DryRunUsageRetention(ctx context.Context, db Beginner, now time.Time) (UsageRetentionReport, error) {
	if db == nil {
		return UsageRetentionReport{}, errors.New("ai usage retention has no database")
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return UsageRetentionReport{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	cutoff := now.UTC().AddDate(0, 0, -UsageRetentionDays)
	var count int64
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM ai_usage_events WHERE created_at < $1`, cutoff).Scan(&count); err != nil {
		return UsageRetentionReport{}, err
	}
	return UsageRetentionReport{
		Cutoff:        cutoff,
		EventsDeleted: count,
	}, nil
}

// PurgeExpiredUsageEvents deletes ai_usage_events rows older than 90 days.
// Every LIMIT-bounded batch is its own short transaction, each guarded by a
// transaction advisory lock; concurrent workers interleave batches instead of
// one of them holding a long transaction for the whole backfill.
func PurgeExpiredUsageEvents(ctx context.Context, db Beginner, now time.Time) (UsageRetentionReport, error) {
	if db == nil {
		return UsageRetentionReport{}, errors.New("ai usage retention has no database")
	}
	cutoff := now.UTC().AddDate(0, 0, -UsageRetentionDays)
	result := UsageRetentionReport{Cutoff: cutoff}
	for {
		tx, err := db.Begin(ctx)
		if err != nil {
			return result, err
		}
		var locked bool
		if err = tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock($1)`, usageRetentionLockKey).Scan(&locked); err != nil {
			_ = tx.Rollback(ctx)
			return result, err
		}
		if !locked {
			_ = tx.Rollback(ctx)
			result.Skipped = result.Batches == 0
			return result, nil
		}
		tag, err := tx.Exec(ctx, `WITH expired AS (
  SELECT ctid FROM ai_usage_events WHERE created_at < $1 LIMIT $2
)
DELETE FROM ai_usage_events e USING expired x WHERE e.ctid=x.ctid`, cutoff, UsageRetentionBatchSize)
		if err != nil {
			_ = tx.Rollback(ctx)
			return result, err
		}
		if err = tx.Commit(ctx); err != nil {
			return result, err
		}
		rows := tag.RowsAffected()
		result.EventsDeleted += rows
		result.Batches++
		if rows < UsageRetentionBatchSize {
			return result, nil
		}
	}
}

// RunUsageRetention executes PurgeExpiredUsageEvents immediately and then on interval until ctx ends.
func RunUsageRetention(ctx context.Context, db Beginner, logger *slog.Logger, interval time.Duration) {
	if interval <= 0 {
		interval = time.Hour
	}
	run := func() {
		report, err := PurgeExpiredUsageEvents(ctx, db, time.Now().UTC())
		if err != nil {
			if ctx.Err() == nil && logger != nil {
				logger.Warn("ai usage retention failed", "error", err.Error())
			}
			return
		}
		if !report.Skipped && report.EventsDeleted > 0 && logger != nil {
			logger.Info("ai usage retention purged expired rows",
				"cutoff", report.Cutoff.Format(time.RFC3339),
				"events_deleted", report.EventsDeleted,
				"batches", report.Batches)
		}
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
