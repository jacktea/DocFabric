package analytics

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
)

// retentionLockKey serializes the aggregate+purge transaction across Worker
// instances. It is a constant transaction advisory-lock key, not a table row.
const retentionLockKey int64 = 20261115

// Beginner is the transaction seam (pgxpool.Pool and worker Pool both satisfy
// it). Retention never needs a long-lived connection of its own.
type Beginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// AggregateReport summarizes one aggregation pass. Days counts the distinct
// UTC days seen in raw detail; each per-table count is the number of days
// actually (re)computed.
type AggregateReport struct {
	Skipped      bool
	Days         int
	PageViewDays int
	VisitorDays  int
	FeedbackDays int
	SearchDays   int
}

// RetentionReport adds the frozen cutoff and the deleted raw-row counts.
type RetentionReport struct {
	AggregateReport
	Cutoff               time.Time
	PageViewsDeleted     int64
	FeedbackVotesDeleted int64
	SearchMetricsDeleted int64
}

type utcDay struct {
	key   string
	start time.Time
}

func dayOf(t time.Time) utcDay {
	utc := t.UTC()
	start := time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
	return utcDay{key: start.Format(time.DateOnly), start: start}
}

// Aggregate recomputes all raw detail days without deleting anything. Manual
// re-runs use it; the scheduled path uses Retention so aggregation and purge
// are one transaction.
func Aggregate(ctx context.Context, db Beginner, now time.Time) (AggregateReport, error) {
	if db == nil {
		return AggregateReport{}, errors.New("analytics aggregation has no database")
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return AggregateReport{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	report, err := aggregateTx(ctx, tx, now.UTC())
	if err != nil {
		return AggregateReport{}, err
	}
	if report.Skipped {
		return report, nil
	}
	if err = tx.Commit(ctx); err != nil {
		return AggregateReport{}, err
	}
	return report, nil
}

// Retention aggregates every raw day and then deletes raw detail older than
// the frozen 90-day boundary in one transaction. Aggregation happens first, so
// a crash can never leave the long-term metric without the rows it replaced.
func Retention(ctx context.Context, db Beginner, now time.Time) (RetentionReport, error) {
	if db == nil {
		return RetentionReport{}, errors.New("analytics retention has no database")
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return RetentionReport{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	report, err := aggregateTx(ctx, tx, now.UTC())
	if err != nil {
		return RetentionReport{}, err
	}
	if report.Skipped {
		return RetentionReport{AggregateReport: report}, nil
	}
	cutoff := now.UTC().AddDate(0, 0, -RetentionDays)
	result := RetentionReport{AggregateReport: report, Cutoff: cutoff}
	if result.PageViewsDeleted, err = deleteBefore(ctx, tx, "analytics_page_views", "occurred_at", cutoff); err != nil {
		return RetentionReport{}, err
	}
	if result.FeedbackVotesDeleted, err = deleteBefore(ctx, tx, "analytics_feedback_votes", "created_at", cutoff); err != nil {
		return RetentionReport{}, err
	}
	if result.SearchMetricsDeleted, err = deleteBefore(ctx, tx, "search_query_metrics", "occurred_at", cutoff); err != nil {
		return RetentionReport{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return RetentionReport{}, err
	}
	return result, nil
}

// DryRunRetention reports what Retention would aggregate and delete. It is
// read-only: no aggregate row is written and no raw row is removed.
func DryRunRetention(ctx context.Context, db Beginner, now time.Time) (RetentionReport, error) {
	if db == nil {
		return RetentionReport{}, errors.New("analytics retention has no database")
	}
	tx, err := db.Begin(ctx)
	if err != nil {
		return RetentionReport{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	cutoff := now.UTC().AddDate(0, 0, -RetentionDays)
	report := RetentionReport{Cutoff: cutoff}
	if report.PageViewsDeleted, err = countBefore(ctx, tx, "analytics_page_views", "occurred_at", cutoff); err != nil {
		return RetentionReport{}, err
	}
	if report.FeedbackVotesDeleted, err = countBefore(ctx, tx, "analytics_feedback_votes", "created_at", cutoff); err != nil {
		return RetentionReport{}, err
	}
	if report.SearchMetricsDeleted, err = countBefore(ctx, tx, "search_query_metrics", "occurred_at", cutoff); err != nil {
		return RetentionReport{}, err
	}
	days := map[string]bool{}
	for _, query := range []string{
		`SELECT DISTINCT to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD') FROM analytics_page_views`,
		`SELECT DISTINCT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD') FROM analytics_feedback_votes`,
		`SELECT DISTINCT to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD') FROM search_query_metrics`,
	} {
		rows, e := tx.Query(ctx, query)
		if e != nil {
			return RetentionReport{}, e
		}
		for rows.Next() {
			var key string
			if e = rows.Scan(&key); e != nil {
				rows.Close()
				return RetentionReport{}, e
			}
			days[key] = true
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return RetentionReport{}, e
		}
	}
	report.Days = len(days)
	return report, nil
}

func countBefore(ctx context.Context, tx pgx.Tx, table, column string, cutoff time.Time) (int64, error) {
	var count int64
	err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table+` WHERE `+column+` < $1`, cutoff).Scan(&count)
	return count, err
}

// RunRetention is the Worker scheduled path: one run at startup, then one per
// interval. A failed run is logged and retried on the next tick; concurrent
// workers skip because Retention holds the transaction advisory lock.
func RunRetention(ctx context.Context, db Beginner, logger *slog.Logger, interval time.Duration) {
	if interval <= 0 {
		interval = DefaultRetentionInterval
	}
	run := func() {
		runCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		report, err := Retention(runCtx, db, time.Now().UTC())
		if err != nil {
			logger.Warn("analytics retention failed", "error", err.Error())
			return
		}
		if report.Skipped {
			return
		}
		logger.Info("analytics retention complete",
			"days", report.Days,
			"page_view_days", report.PageViewDays,
			"visitor_days", report.VisitorDays,
			"feedback_days", report.FeedbackDays,
			"search_days", report.SearchDays,
			"page_views_deleted", report.PageViewsDeleted,
			"feedback_votes_deleted", report.FeedbackVotesDeleted,
			"search_metrics_deleted", report.SearchMetricsDeleted,
			"cutoff", report.Cutoff.Format(time.RFC3339))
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

func aggregateTx(ctx context.Context, tx pgx.Tx, now time.Time) (AggregateReport, error) {
	var report AggregateReport
	var locked bool
	if err := tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock($1)`, retentionLockKey).Scan(&locked); err != nil {
		return report, err
	}
	if !locked {
		report.Skipped = true
		return report, nil
	}
	cutoffDay := dayOf(now.AddDate(0, 0, -RetentionDays))
	seen := map[string]bool{}

	pageDays, err := rawDays(ctx, tx, `SELECT DISTINCT to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD')
 FROM analytics_page_views ORDER BY 1`)
	if err != nil {
		return report, fmt.Errorf("analytics page-view days: %w", err)
	}
	for _, day := range pageDays {
		seen[day.key] = true
		if report.PageViewDays, err = maybeRecompute(ctx, tx, "analytics_daily_page_views", day, cutoffDay, report.PageViewDays, func() error {
			if _, e := tx.Exec(ctx, `DELETE FROM analytics_daily_page_views WHERE day=$1::date`, day.key); e != nil {
				return e
			}
			_, e := tx.Exec(ctx, `INSERT INTO analytics_daily_page_views (day,site_id,route,page_views)
 SELECT $1::date, site_id, route, count(*)
 FROM analytics_page_views
 WHERE occurred_at >= $2 AND occurred_at < $3
 GROUP BY site_id, route`, day.key, day.start, day.start.AddDate(0, 0, 1))
			return e
		}); err != nil {
			return report, fmt.Errorf("aggregate page views %s: %w", day.key, err)
		}
		if report.VisitorDays, err = maybeRecompute(ctx, tx, "analytics_daily_visitors", day, cutoffDay, report.VisitorDays, func() error {
			if _, e := tx.Exec(ctx, `DELETE FROM analytics_daily_visitors WHERE day=$1::date`, day.key); e != nil {
				return e
			}
			_, e := tx.Exec(ctx, `INSERT INTO analytics_daily_visitors (day,site_id,unique_visitors)
 SELECT $1::date, site_id, count(DISTINCT visitor_day_key)
 FROM analytics_page_views
 WHERE occurred_at >= $2 AND occurred_at < $3
 GROUP BY site_id`, day.key, day.start, day.start.AddDate(0, 0, 1))
			return e
		}); err != nil {
			return report, fmt.Errorf("aggregate visitors %s: %w", day.key, err)
		}
	}

	feedbackDays, err := rawDays(ctx, tx, `SELECT DISTINCT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD')
 FROM analytics_feedback_votes ORDER BY 1`)
	if err != nil {
		return report, fmt.Errorf("analytics feedback days: %w", err)
	}
	for _, day := range feedbackDays {
		seen[day.key] = true
		if report.FeedbackDays, err = maybeRecompute(ctx, tx, "analytics_daily_feedback", day, cutoffDay, report.FeedbackDays, func() error {
			if _, e := tx.Exec(ctx, `DELETE FROM analytics_daily_feedback WHERE day=$1::date`, day.key); e != nil {
				return e
			}
			_, e := tx.Exec(ctx, `INSERT INTO analytics_daily_feedback (day,site_id,route,helpful_votes,total_votes)
 SELECT $1::date, site_id, route,
        count(*) FILTER (WHERE helpful),
        count(*)
 FROM analytics_feedback_votes
 WHERE created_at >= $2 AND created_at < $3
 GROUP BY site_id, route`, day.key, day.start, day.start.AddDate(0, 0, 1))
			return e
		}); err != nil {
			return report, fmt.Errorf("aggregate feedback %s: %w", day.key, err)
		}
	}

	searchDays, err := rawDays(ctx, tx, `SELECT DISTINCT to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD')
 FROM search_query_metrics ORDER BY 1`)
	if err != nil {
		return report, fmt.Errorf("analytics search days: %w", err)
	}
	for _, day := range searchDays {
		seen[day.key] = true
		if report.SearchDays, err = maybeRecompute(ctx, tx, "analytics_daily_searches", day, cutoffDay, report.SearchDays, func() error {
			if _, e := tx.Exec(ctx, `DELETE FROM analytics_daily_searches WHERE day=$1::date`, day.key); e != nil {
				return e
			}
			_, e := tx.Exec(ctx, `INSERT INTO analytics_daily_searches
  (day,surface,project_id,site_id,publication_id,searches,zero_results)
 SELECT $1::date, surface, project_id, site_id, publication_id,
        count(*), count(*) FILTER (WHERE result_total = 0)
 FROM search_query_metrics
 WHERE occurred_at >= $2 AND occurred_at < $3
 GROUP BY surface, project_id, site_id, publication_id`, day.key, day.start, day.start.AddDate(0, 0, 1))
			return e
		}); err != nil {
			return report, fmt.Errorf("aggregate searches %s: %w", day.key, err)
		}
	}
	report.Days = len(seen)
	return report, nil
}

// maybeRecompute enforces the cutoff rule: a day at or before the cutoff day
// may already have lost part of its raw detail, so the existing aggregate is
// authoritative; only a missing aggregate is created. Days after the cutoff
// are always recomputed (the current day grows until midnight).
func maybeRecompute(ctx context.Context, tx pgx.Tx, table string, day utcDay, cutoffDay utcDay, current int, write func() error) (int, error) {
	if !day.start.After(cutoffDay.start) {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM `+table+` WHERE day=$1::date)`, day.key).Scan(&exists); err != nil {
			return current, err
		}
		if exists {
			return current, nil
		}
	}
	if err := write(); err != nil {
		return current, err
	}
	return current + 1, nil
}

func rawDays(ctx context.Context, tx pgx.Tx, sql string) ([]utcDay, error) {
	rows, err := tx.Query(ctx, sql)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var days []utcDay
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		start, err := time.Parse(time.DateOnly, key)
		if err != nil {
			return nil, fmt.Errorf("analytics raw day %q: %w", key, err)
		}
		days = append(days, utcDay{key: key, start: start})
	}
	return days, rows.Err()
}

func deleteBefore(ctx context.Context, tx pgx.Tx, table, column string, cutoff time.Time) (int64, error) {
	var deleted int64
	err := tx.QueryRow(ctx, `WITH deleted AS (
  DELETE FROM `+table+` WHERE `+column+` < $1 RETURNING 1
) SELECT count(*) FROM deleted`, cutoff).Scan(&deleted)
	return deleted, err
}
