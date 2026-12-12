package analytics

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// retentionLockKey serializes analytics aggregation/purge runs across Worker
// instances. The official scheduled path holds it as a session advisory lock
// on one connection for the whole run: individual day transactions stay short
// and are never wrapped in a long 90-day transaction.
const retentionLockKey int64 = 20261115

// PurgeBatchSize bounds one raw-detail DELETE transaction. A large expired
// backfill is drained by repeating short transactions instead of one unbounded
// DELETE that would hold locks and bloat WAL for minutes.
const PurgeBatchSize = 5000

// recentRecomputeDays keeps the current and previous UTC day fresh even when a
// writer's day marker was lost (for example a direct maintenance insert); every
// other day is driven by the durable dirty-day ledger.
const recentRecomputeDays = 2

// Beginner is the transaction seam (pgxpool.Pool, an acquired pgxpool.Conn and
// the Worker pool all satisfy it). Retention never needs a long-lived
// connection of its own.
type Beginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// connAcquirer is implemented by *pgxpool.Pool. Production runs hold the
// session advisory lock on one acquired connection so a second Worker skips
// instead of duplicating the whole run; a plain Beginner (tests, embedded
// callers) falls back to per-day transaction advisory locks.
type connAcquirer interface {
	Acquire(ctx context.Context) (*pgxpool.Conn, error)
}

// AggregateReport summarizes one incremental aggregation pass. Days counts the
// distinct UTC days actually recomputed; each per-table count is the number of
// days for which that aggregate table was rewritten.
type AggregateReport struct {
	Skipped      bool
	Days         int
	PageViewDays int
	VisitorDays  int
	FeedbackDays int
	SearchDays   int
	// LockedDays counts days skipped because another concurrent run held the
	// day lock (only reachable without the session run lock).
	LockedDays int
}

// RetentionReport adds the frozen cutoff, the deleted raw-row counts and the
// number of short purge transactions.
type RetentionReport struct {
	AggregateReport
	Cutoff               time.Time
	PageViewsDeleted     int64
	FeedbackVotesDeleted int64
	SearchMetricsDeleted int64
	PurgeBatches         int
}

type eventFlag uint8

const (
	flagPageViews eventFlag = 1 << iota
	flagFeedback
	flagSearches
)

type retentionFamily struct {
	flag      eventFlag
	rawTable  string
	rawColumn string
	aggTable  string
}

// retentionFamilies maps each raw detail table to its long-term aggregate.
// Page views also own the UV aggregate (analytics_daily_visitors).
var retentionFamilies = []retentionFamily{
	{flagPageViews, "analytics_page_views", "occurred_at", "analytics_daily_page_views"},
	{flagFeedback, "analytics_feedback_votes", "created_at", "analytics_daily_feedback"},
	{flagSearches, "search_query_metrics", "occurred_at", "analytics_daily_searches"},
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

func (d utcDay) next() time.Time         { return d.start.AddDate(0, 0, 1) }
func (d utcDay) after(other utcDay) bool { return d.start.After(other.start) }
func (d utcDay) add(days int) utcDay     { return dayOf(d.start.AddDate(0, 0, days)) }

type dayPlan struct {
	day      utcDay
	flags    eventFlag
	markedAt *time.Time
}

// Aggregate recomputes only changed raw days without deleting anything. Manual
// re-runs use it; the scheduled path uses Retention, which aggregates the same
// way and then drains expired raw detail in independent batched transactions.
func Aggregate(ctx context.Context, db Beginner, now time.Time) (AggregateReport, error) {
	if db == nil {
		return AggregateReport{}, errors.New("analytics aggregation has no database")
	}
	now = now.UTC()
	runner, serialized, skipped, release, err := holdRetentionLock(ctx, db)
	if err != nil {
		return AggregateReport{}, err
	}
	if skipped {
		return AggregateReport{Skipped: true}, nil
	}
	defer release()
	plan, err := loadRetentionPlan(ctx, runner, now)
	if err != nil {
		return AggregateReport{}, err
	}
	return applyRetentionPlan(ctx, runner, plan, serialized)
}

// Retention aggregates changed days first, then deletes raw detail older than
// the frozen 90-day boundary in independent LIMIT-bounded transactions. Each
// day's aggregate is one short transaction; the purge never shares a
// transaction with recomputation and never reads the whole 90-day raw table to
// discover days.
func Retention(ctx context.Context, db Beginner, now time.Time) (RetentionReport, error) {
	if db == nil {
		return RetentionReport{}, errors.New("analytics retention has no database")
	}
	now = now.UTC()
	cutoff := now.AddDate(0, 0, -RetentionDays)
	runner, serialized, skipped, release, err := holdRetentionLock(ctx, db)
	if err != nil {
		return RetentionReport{}, err
	}
	if skipped {
		return RetentionReport{AggregateReport: AggregateReport{Skipped: true}, Cutoff: cutoff}, nil
	}
	defer release()
	plan, err := loadRetentionPlan(ctx, runner, now)
	if err != nil {
		return RetentionReport{}, err
	}
	aggregate, err := applyRetentionPlan(ctx, runner, plan, serialized)
	if err != nil {
		return RetentionReport{AggregateReport: aggregate, Cutoff: cutoff}, err
	}
	result := RetentionReport{AggregateReport: aggregate, Cutoff: cutoff}
	var batches int
	if result.PageViewsDeleted, batches, err = purgeBefore(ctx, runner, "analytics_page_views", "occurred_at", cutoff); err != nil {
		return result, err
	}
	result.PurgeBatches += batches
	if result.FeedbackVotesDeleted, batches, err = purgeBefore(ctx, runner, "analytics_feedback_votes", "created_at", cutoff); err != nil {
		return result, err
	}
	result.PurgeBatches += batches
	if result.SearchMetricsDeleted, batches, err = purgeBefore(ctx, runner, "search_query_metrics", "occurred_at", cutoff); err != nil {
		return result, err
	}
	result.PurgeBatches += batches
	return result, nil
}

// holdRetentionLock acquires the cross-instance run lock when the caller is a
// real pool, and otherwise reports serialized=false so the caller takes a
// transaction advisory lock per day. release is always safe to call.
func holdRetentionLock(ctx context.Context, db Beginner) (runner Beginner, serialized bool, skipped bool, release func(), err error) {
	acquirer, ok := db.(connAcquirer)
	if !ok {
		return db, false, false, func() {}, nil
	}
	conn, err := acquirer.Acquire(ctx)
	if err != nil {
		return nil, false, false, nil, err
	}
	var locked bool
	if err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, retentionLockKey).Scan(&locked); err != nil {
		conn.Release()
		return nil, false, false, nil, err
	}
	if !locked {
		conn.Release()
		return nil, false, true, func() {}, nil
	}
	release = func() {
		unlockCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, unlockErr := conn.Exec(unlockCtx, `SELECT pg_advisory_unlock($1)`, retentionLockKey); unlockErr != nil {
			// Never return a session that may still hold the run lock to the pool.
			raw := conn.Hijack()
			_ = raw.Close(unlockCtx)
			return
		}
		conn.Release()
	}
	return conn, true, false, release, nil
}

// loadRetentionPlan discovers the UTC days that need a rewrite without scanning
// the full 90-day detail window:
//   - rows of analytics_event_days written atomically with each event;
//   - the current UTC day and the previous one (bounded freshness belt);
//   - a gap between each aggregate table's newest day and yesterday (Worker
//     downtime self-heal);
//   - a one-time bootstrap of raw days >= the cutoff when an aggregate table is
//     still empty;
//   - raw days strictly before the exact cutoff that have no aggregate yet;
//     purging them without aggregating would silently lose a long-term bucket.
//
// A day at or before the cutoff day is only rewritten when its aggregate is
// missing: the partially purged cutoff day is otherwise authoritative.
func loadRetentionPlan(ctx context.Context, db Beginner, now time.Time) ([]dayPlan, error) {
	tx, err := db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	cutoff := now.AddDate(0, 0, -RetentionDays)
	cutoffDay := dayOf(cutoff)
	today := dayOf(now)
	entries := map[string]*dayPlan{}

	rows, err := tx.Query(ctx, `SELECT day,page_views,feedback,searches,marked_at FROM `+EventDaysTable)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var day time.Time
		var pageViews, feedback, searches bool
		var markedAt time.Time
		if err = rows.Scan(&day, &pageViews, &feedback, &searches, &markedAt); err != nil {
			rows.Close()
			return nil, err
		}
		entry := ensurePlan(entries, dayOf(day))
		if pageViews {
			entry.flags |= flagPageViews
		}
		if feedback {
			entry.flags |= flagFeedback
		}
		if searches {
			entry.flags |= flagSearches
		}
		at := markedAt.UTC()
		entry.markedAt = &at
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}

	for i := 0; i < recentRecomputeDays; i++ {
		ensurePlan(entries, today.add(-i)).flags |= flagPageViews | flagFeedback | flagSearches
	}

	for _, family := range retentionFamilies {
		var newest *time.Time
		if err = tx.QueryRow(ctx, `SELECT max(day) FROM `+family.aggTable).Scan(&newest); err != nil {
			return nil, fmt.Errorf("analytics newest %s day: %w", family.aggTable, err)
		}
		if newest == nil {
			// First run for this aggregate: bootstrap from the retained window
			// once instead of rescanning raw days on every hourly run.
			days, queryErr := distinctRawDays(ctx, tx, family, `WHERE `+family.rawColumn+` >= $1`, cutoffDay.start)
			if queryErr != nil {
				return nil, queryErr
			}
			for _, day := range days {
				ensurePlan(entries, day).flags |= family.flag
			}
		} else if latest := dayOf(*newest); latest.start.Before(today.add(-(recentRecomputeDays - 1)).start) {
			for day := latest.add(1); !day.after(today); day = day.add(1) {
				ensurePlan(entries, day).flags |= family.flag
			}
		}
	}

	for _, family := range retentionFamilies {
		var oldRaw bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM `+family.rawTable+` WHERE `+family.rawColumn+` < $1)`, cutoff).Scan(&oldRaw); err != nil {
			return nil, err
		}
		if !oldRaw {
			continue
		}
		days, queryErr := missingAggregateDays(ctx, tx, family, cutoff)
		if queryErr != nil {
			return nil, queryErr
		}
		for _, day := range days {
			ensurePlan(entries, day).flags |= family.flag
		}
	}

	ordered := make([]*dayPlan, 0, len(entries))
	for _, entry := range entries {
		ordered = append(ordered, entry)
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].day.start.Before(ordered[j].day.start) })

	plan := make([]dayPlan, 0, len(ordered))
	for _, entry := range ordered {
		// Drop work that the cutoff rule or an absent raw day makes pointless,
		// but keep a marker-bearing entry so its marker is still cleared.
		for _, family := range retentionFamilies {
			if entry.flags&family.flag == 0 {
				continue
			}
			raw, aggregate, existsErr := dayState(ctx, tx, family, entry.day)
			if existsErr != nil {
				return nil, existsErr
			}
			if !raw || (!entry.day.after(cutoffDay) && aggregate) {
				entry.flags &^= family.flag
			}
		}
		if entry.flags != 0 || entry.markedAt != nil {
			plan = append(plan, *entry)
		}
	}
	return plan, nil
}

func ensurePlan(entries map[string]*dayPlan, day utcDay) *dayPlan {
	if entry, ok := entries[day.key]; ok {
		return entry
	}
	entry := &dayPlan{day: day}
	entries[day.key] = entry
	return entry
}

func distinctRawDays(ctx context.Context, q pgx.Tx, family retentionFamily, predicate string, args ...any) ([]utcDay, error) {
	rows, err := q.Query(ctx, `SELECT DISTINCT (`+family.rawColumn+` AT TIME ZONE 'UTC')::date AS day FROM `+family.rawTable+` `+predicate+` ORDER BY day`, args...)
	if err != nil {
		return nil, fmt.Errorf("analytics raw days %s: %w", family.rawTable, err)
	}
	defer rows.Close()
	var days []utcDay
	for rows.Next() {
		var day time.Time
		if err = rows.Scan(&day); err != nil {
			return nil, err
		}
		days = append(days, dayOf(day))
	}
	return days, rows.Err()
}

func missingAggregateDays(ctx context.Context, q pgx.Tx, family retentionFamily, cutoff time.Time) ([]utcDay, error) {
	rows, err := q.Query(ctx, `SELECT DISTINCT day FROM (
  SELECT (`+family.rawColumn+` AT TIME ZONE 'UTC')::date AS day
  FROM `+family.rawTable+` WHERE `+family.rawColumn+` < $1
) raw
WHERE NOT EXISTS (SELECT 1 FROM `+family.aggTable+` a WHERE a.day=raw.day)
ORDER BY day`, cutoff)
	if err != nil {
		return nil, fmt.Errorf("analytics missing %s aggregate days: %w", family.aggTable, err)
	}
	defer rows.Close()
	var days []utcDay
	for rows.Next() {
		var day time.Time
		if err = rows.Scan(&day); err != nil {
			return nil, err
		}
		days = append(days, dayOf(day))
	}
	return days, rows.Err()
}

func dayState(ctx context.Context, q pgx.Tx, family retentionFamily, day utcDay) (raw, aggregate bool, err error) {
	if err = q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM `+family.rawTable+`
 WHERE `+family.rawColumn+` >= $1 AND `+family.rawColumn+` < $2)`,
		day.start, day.next()).Scan(&raw); err != nil {
		return false, false, err
	}
	if err = q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM `+family.aggTable+` WHERE day=$1::date)`, day.key).Scan(&aggregate); err != nil {
		return false, false, err
	}
	return raw, aggregate, nil
}

// applyRetentionPlan rewrites one UTC day per transaction. The dirty-day
// marker is cleared in the same transaction that wrote the aggregate (and only
// when its marked_at is unchanged), so a crash or a concurrent writer leaves
// the day marked for the next run instead of losing an event.
func applyRetentionPlan(ctx context.Context, db Beginner, plan []dayPlan, serialized bool) (AggregateReport, error) {
	var report AggregateReport
	for _, entry := range plan {
		if entry.flags == 0 && entry.markedAt == nil {
			continue
		}
		tx, err := db.Begin(ctx)
		if err != nil {
			return report, err
		}
		if !serialized {
			var locked bool
			if err = tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended($1, $2))`,
				"analytics-day:"+entry.day.key, retentionLockKey).Scan(&locked); err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
			if !locked {
				_ = tx.Rollback(ctx)
				report.LockedDays++
				continue
			}
		}
		recomputed := false
		if entry.flags&flagPageViews != 0 {
			if err = recomputePageViews(ctx, tx, entry.day); err != nil {
				_ = tx.Rollback(ctx)
				return report, fmt.Errorf("aggregate page views %s: %w", entry.day.key, err)
			}
			report.PageViewDays++
			report.VisitorDays++
			recomputed = true
		}
		if entry.flags&flagFeedback != 0 {
			if err = recomputeFeedback(ctx, tx, entry.day); err != nil {
				_ = tx.Rollback(ctx)
				return report, fmt.Errorf("aggregate feedback %s: %w", entry.day.key, err)
			}
			report.FeedbackDays++
			recomputed = true
		}
		if entry.flags&flagSearches != 0 {
			if err = recomputeSearches(ctx, tx, entry.day); err != nil {
				_ = tx.Rollback(ctx)
				return report, fmt.Errorf("aggregate searches %s: %w", entry.day.key, err)
			}
			report.SearchDays++
			recomputed = true
		}
		if entry.markedAt != nil {
			if _, err = tx.Exec(ctx, `DELETE FROM `+EventDaysTable+` WHERE day=$1::date AND marked_at=$2`,
				entry.day.key, entry.markedAt.UTC()); err != nil {
				_ = tx.Rollback(ctx)
				return report, err
			}
		}
		if err = tx.Commit(ctx); err != nil {
			return report, err
		}
		if recomputed {
			report.Days++
		}
	}
	return report, nil
}

func recomputePageViews(ctx context.Context, tx pgx.Tx, day utcDay) error {
	for _, statement := range []string{
		`DELETE FROM analytics_daily_page_views WHERE day=$1::date`,
		`DELETE FROM analytics_daily_visitors WHERE day=$1::date`,
	} {
		if _, err := tx.Exec(ctx, statement, day.key); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO analytics_daily_page_views (day,site_id,route,page_views)
 SELECT $1::date, site_id, route, count(*)
 FROM analytics_page_views
 WHERE occurred_at >= $2 AND occurred_at < $3
 GROUP BY site_id, route`, day.key, day.start, day.next()); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO analytics_daily_visitors (day,site_id,unique_visitors)
 SELECT $1::date, site_id, count(DISTINCT visitor_day_key)
 FROM analytics_page_views
 WHERE occurred_at >= $2 AND occurred_at < $3
 GROUP BY site_id`, day.key, day.start, day.next())
	return err
}

func recomputeFeedback(ctx context.Context, tx pgx.Tx, day utcDay) error {
	if _, err := tx.Exec(ctx, `DELETE FROM analytics_daily_feedback WHERE day=$1::date`, day.key); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO analytics_daily_feedback (day,site_id,route,helpful_votes,total_votes)
 SELECT $1::date, site_id, route,
        count(*) FILTER (WHERE helpful),
        count(*)
 FROM analytics_feedback_votes
 WHERE created_at >= $2 AND created_at < $3
 GROUP BY site_id, route`, day.key, day.start, day.next())
	return err
}

func recomputeSearches(ctx context.Context, tx pgx.Tx, day utcDay) error {
	if _, err := tx.Exec(ctx, `DELETE FROM analytics_daily_searches WHERE day=$1::date`, day.key); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO analytics_daily_searches
  (day,surface,project_id,site_id,publication_id,searches,zero_results)
 SELECT $1::date, surface, project_id, site_id, publication_id,
        count(*), count(*) FILTER (WHERE result_total = 0)
 FROM search_query_metrics
 WHERE occurred_at >= $2 AND occurred_at < $3
 GROUP BY surface, project_id, site_id, publication_id`, day.key, day.start, day.next())
	return err
}

// purgeBefore drains one raw table with independent short DELETE transactions.
// It returns the deleted row count and the number of committed batches.
func purgeBefore(ctx context.Context, db Beginner, table, column string, cutoff time.Time) (int64, int, error) {
	var deleted int64
	var batches int
	for {
		tx, err := db.Begin(ctx)
		if err != nil {
			return deleted, batches, err
		}
		tag, err := tx.Exec(ctx, `WITH expired AS (
  SELECT ctid FROM `+table+` WHERE `+column+` < $1 LIMIT $2
)
DELETE FROM `+table+` t USING expired e WHERE t.ctid=e.ctid`, cutoff, PurgeBatchSize)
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
		if rows < PurgeBatchSize {
			return deleted, batches, nil
		}
	}
}

// DryRunRetention reports what Retention would aggregate and delete. It is
// read-only: no aggregate row is written and no raw row is removed.
func DryRunRetention(ctx context.Context, db Beginner, now time.Time) (RetentionReport, error) {
	if db == nil {
		return RetentionReport{}, errors.New("analytics retention has no database")
	}
	now = now.UTC()
	tx, err := db.Begin(ctx)
	if err != nil {
		return RetentionReport{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	cutoff := now.AddDate(0, 0, -RetentionDays)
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
	// The plan is computed in the same read transaction; its predicates do not
	// depend on the dry-run's counts.
	_ = tx.Rollback(ctx)
	plan, err := loadRetentionPlan(ctx, db, now)
	if err != nil {
		return RetentionReport{}, err
	}
	report.Days = 0
	for _, entry := range plan {
		if entry.flags != 0 {
			report.Days++
		}
	}
	return report, nil
}

func countBefore(ctx context.Context, tx pgx.Tx, table, column string, cutoff time.Time) (int64, error) {
	var count int64
	err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table+` WHERE `+column+` < $1`, cutoff).Scan(&count)
	return count, err
}

// RunRetention is the Worker scheduled path: one run at startup, then one per
// interval. A failed run is logged and retried on the next tick; concurrent
// workers skip because Retention holds the session advisory lock.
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
			"locked_days", report.LockedDays,
			"page_view_days", report.PageViewDays,
			"visitor_days", report.VisitorDays,
			"feedback_days", report.FeedbackDays,
			"search_days", report.SearchDays,
			"page_views_deleted", report.PageViewsDeleted,
			"feedback_votes_deleted", report.FeedbackVotesDeleted,
			"search_metrics_deleted", report.SearchMetricsDeleted,
			"purge_batches", report.PurgeBatches,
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
