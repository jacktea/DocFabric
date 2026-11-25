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
	// usageRetentionLockKey serializes concurrent AI usage purge workers.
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

// PurgeExpiredUsageEvents deletes ai_usage_events rows older than 90 days under
// a transaction-scoped PostgreSQL advisory lock.
func PurgeExpiredUsageEvents(ctx context.Context, db Beginner, now time.Time) (UsageRetentionReport, error) {
	if db == nil {
		return UsageRetentionReport{}, errors.New("ai usage retention has no database")
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return UsageRetentionReport{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var locked bool
	if err := tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock($1)`, usageRetentionLockKey).Scan(&locked); err != nil {
		return UsageRetentionReport{}, err
	}
	cutoff := now.UTC().AddDate(0, 0, -UsageRetentionDays)
	if !locked {
		return UsageRetentionReport{Skipped: true, Cutoff: cutoff}, nil
	}

	tag, err := tx.Exec(ctx, `DELETE FROM ai_usage_events WHERE created_at < $1`, cutoff)
	if err != nil {
		return UsageRetentionReport{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return UsageRetentionReport{}, err
	}
	return UsageRetentionReport{
		Cutoff:        cutoff,
		EventsDeleted: tag.RowsAffected(),
	}, nil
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
				"events_deleted", report.EventsDeleted)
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
