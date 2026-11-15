package analytics

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Writer is the persist seam for the two reader event kinds. The running Core
// API uses the PostgreSQL writer; an error is surfaced as 503 by the handler
// and the reader's fire-and-forget client simply retries on the next page.
type Writer interface {
	InsertPageView(ctx context.Context, event PageView, occurredAt time.Time) error
	UpsertFeedback(ctx context.Context, vote FeedbackVote, occurredAt time.Time) error
}

// PostgresWriter appends PV detail and upserts the one current vote per
// Site+route+visitor-day.
type PostgresWriter struct {
	pool *pgxpool.Pool
}

// NewPostgresWriter returns the production writer. A nil pool is a
// configuration bug; each call reports it instead of panicking.
func NewPostgresWriter(pool *pgxpool.Pool) *PostgresWriter {
	return &PostgresWriter{pool: pool}
}

func (w *PostgresWriter) InsertPageView(ctx context.Context, event PageView, occurredAt time.Time) error {
	if w == nil || w.pool == nil {
		return errors.New("analytics writer has no database pool")
	}
	if err := event.Validate(); err != nil {
		return err
	}
	_, err := w.pool.Exec(ctx, `INSERT INTO analytics_page_views
  (site_id, publication_id, route, visitor_day_key, occurred_at)
  VALUES ($1,$2,$3,$4,$5)`,
		event.SiteID,
		event.PublicationID,
		event.Route,
		VisitorDayKey(event.SiteID, occurredAt, event.AnonymousSessionID),
		occurredAt.UTC(),
	)
	return err
}

func (w *PostgresWriter) UpsertFeedback(ctx context.Context, vote FeedbackVote, occurredAt time.Time) error {
	if w == nil || w.pool == nil {
		return errors.New("analytics writer has no database pool")
	}
	if err := vote.Validate(); err != nil {
		return err
	}
	at := occurredAt.UTC()
	_, err := w.pool.Exec(ctx, `INSERT INTO analytics_feedback_votes
  (site_id, publication_id, route, visitor_day_key, helpful, created_at, updated_at)
  VALUES ($1,$2,$3,$4,$5,$6,$6)
  ON CONFLICT (site_id, route, visitor_day_key) DO UPDATE
  SET publication_id=EXCLUDED.publication_id,
      helpful=EXCLUDED.helpful,
      updated_at=EXCLUDED.updated_at`,
		vote.SiteID,
		vote.PublicationID,
		vote.Route,
		VisitorDayKey(vote.SiteID, at, vote.AnonymousSessionID),
		vote.Helpful,
		at,
	)
	return err
}

// Queryer is the read seam for the feedback tally (pool or transaction).
type Queryer interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// FeedbackTally reads completed UTC days from the long-term aggregate and the
// current UTC day from raw detail. This is the single source the reader widget
// and P8-T005's display must reuse; neither may compute a second definition.
// A vote made earlier today is visible immediately.
func FeedbackTally(ctx context.Context, q Queryer, siteID, route string, now time.Time) (Tally, error) {
	if q == nil {
		return Tally{}, errors.New("analytics tally has no database")
	}
	utc := now.UTC()
	today := time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
	tomorrow := today.AddDate(0, 0, 1)
	var tally Tally
	err := q.QueryRow(ctx, `WITH prior AS (
  SELECT COALESCE(sum(helpful_votes),0)::bigint AS helpful,
         COALESCE(sum(total_votes),0)::bigint AS total
  FROM analytics_daily_feedback
  WHERE site_id=$1 AND route=$2 AND day < $3::date
), today AS (
  SELECT count(*) FILTER (WHERE helpful)::bigint AS helpful,
         count(*)::bigint AS total
  FROM analytics_feedback_votes
  WHERE site_id=$1 AND route=$2 AND created_at >= $4 AND created_at < $5
)
SELECT prior.helpful + today.helpful, prior.total + today.total FROM prior, today`,
		siteID, route, today.Format(time.DateOnly), today, tomorrow).Scan(&tally.Helpful, &tally.Total)
	return tally, err
}
