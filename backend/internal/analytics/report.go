package analytics

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// Window contains the UTC bounds used by each dashboard read. Historical
// date comparisons and current-day timestamp comparisons use explicit UTC
// bounds, independently of the PostgreSQL session time zone.
type Window struct {
	Start, End, Today, Now time.Time
}

func (w Window) args(site string) []any {
	return []any{site, w.Start.Format(time.DateOnly), w.End.Format(time.DateOnly), w.Today, w.Now}
}

type Day struct {
	Date                                                                       time.Time
	PageViews, UniqueVisitors, Searches, ZeroResults, HelpfulVotes, TotalVotes int64
}

type RouteActivity struct {
	Route                               string
	PageViews, HelpfulVotes, TotalVotes int64
}

type FailedQuery struct {
	Query                 string
	Searches, ZeroResults int64
}

type ReportQueryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// These buckets also feed the per-route ranking, so it uses exactly the
// same observation window and sources as the cards and trend.
//
// today_views computes the current day's per-route views and the site-wide
// distinct visitors in one raw-detail scan (GROUPING SETS) instead of the two
// separate scans the trend and the UV card used to issue. The empty grouping
// set has route IS NULL; "/" is a real route, so NULL is unambiguous.
const routeBuckets = `
  today_views AS (
    SELECT route, count(*) AS views, count(DISTINCT visitor_day_key) AS visitors
    FROM analytics_page_views
    WHERE site_id=$1 AND $3::date=($4 AT TIME ZONE 'UTC')::date
      AND occurred_at >= $4 AND occurred_at < $5
    GROUP BY GROUPING SETS ((route), ())
  ),
  pv AS (
    SELECT day, route, page_views AS n
    FROM analytics_daily_page_views
    WHERE site_id=$1 AND day BETWEEN $2::date AND $3::date
      AND day < ($4::timestamptz AT TIME ZONE 'UTC')::date
    UNION ALL
    SELECT ($4 AT TIME ZONE 'UTC')::date, route, views
    FROM today_views WHERE route IS NOT NULL
  ),
  votes AS (
    SELECT day, route, helpful_votes AS helpful, total_votes AS n
    FROM analytics_daily_feedback
    WHERE site_id=$1 AND day BETWEEN $2::date AND $3::date
      AND day < ($4 AT TIME ZONE 'UTC')::date
    UNION ALL
    SELECT ($4 AT TIME ZONE 'UTC')::date, route,
           count(*) FILTER (WHERE helpful), count(*)
    FROM analytics_feedback_votes
    WHERE site_id=$1 AND $3::date=($4 AT TIME ZONE 'UTC')::date
      AND created_at >= $4 AND created_at < $5
    GROUP BY route
  )`

func ReadDaily(ctx context.Context, q ReportQueryer, site string, w Window) ([]Day, error) {
	rows, err := q.Query(ctx, "WITH "+routeBuckets+`,
  uv AS (
    SELECT day, unique_visitors AS n FROM analytics_daily_visitors
    WHERE site_id=$1 AND day BETWEEN $2::date AND $3::date
      AND day < ($4 AT TIME ZONE 'UTC')::date
    UNION ALL
    SELECT ($4 AT TIME ZONE 'UTC')::date, visitors
    FROM today_views WHERE route IS NULL
  ),
  searches AS (
    SELECT day, sum(searches)::bigint AS n, sum(zero_results)::bigint AS zero_count
    FROM analytics_daily_searches
    WHERE surface='reader' AND site_id=$1 AND day BETWEEN $2::date AND $3::date
      AND day < ($4 AT TIME ZONE 'UTC')::date
    GROUP BY day
    UNION ALL
    SELECT ($4 AT TIME ZONE 'UTC')::date, count(*), count(*) FILTER (WHERE zero_result)
    FROM search_query_metrics
    WHERE surface='reader' AND site_id=$1 AND $3::date=($4 AT TIME ZONE 'UTC')::date
      AND occurred_at >= $4 AND occurred_at < $5
  ),
  days AS (SELECT $2::date + offset_day AS day FROM generate_series(0, $3::date-$2::date) AS offset_day)
  SELECT days.day, COALESCE(p.n,0), COALESCE(uv.n,0),
         COALESCE(searches.n,0), COALESCE(searches.zero_count,0),
         COALESCE(v.helpful,0), COALESCE(v.n,0)
  FROM days
  LEFT JOIN (SELECT day, sum(n)::bigint AS n FROM pv GROUP BY day) p USING(day)
  LEFT JOIN uv ON uv.day=days.day
  LEFT JOIN searches ON searches.day=days.day
  LEFT JOIN (SELECT day, sum(helpful)::bigint AS helpful, sum(n)::bigint AS n FROM votes GROUP BY day) v ON v.day=days.day
  ORDER BY days.day`, w.args(site)...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Day, error) {
		var day Day
		err := row.Scan(&day.Date, &day.PageViews, &day.UniqueVisitors, &day.Searches, &day.ZeroResults, &day.HelpfulVotes, &day.TotalVotes)
		return day, err
	})
}

func ReadTopRoutes(ctx context.Context, q ReportQueryer, site string, w Window, routes []string) ([]RouteActivity, error) {
	rows, err := q.Query(ctx, "WITH "+routeBuckets+`,
  ranked AS (
    SELECT route, sum(n)::bigint AS views FROM pv
    WHERE route=ANY($6::text[])
    GROUP BY route HAVING sum(n)>0
    ORDER BY views DESC, route COLLATE "C"
    LIMIT 5
  )
  SELECT r.route, r.views, COALESCE(v.helpful,0), COALESCE(v.n,0)
  FROM ranked r
  LEFT JOIN (
    SELECT route, sum(helpful)::bigint AS helpful, sum(n)::bigint AS n
    FROM votes WHERE route IN (SELECT route FROM ranked) GROUP BY route
  ) v USING(route)
  ORDER BY r.views DESC, r.route COLLATE "C"`, append(w.args(site), routes)...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (RouteActivity, error) {
		var item RouteActivity
		err := row.Scan(&item.Route, &item.PageViews, &item.HelpfulVotes, &item.TotalVotes)
		return item, err
	})
}

// ReadFailedQueries drills into the retained text only. It does not supply
// the historical counters, which have no text dimension.
func ReadFailedQueries(ctx context.Context, q ReportQueryer, site string, w Window, cutoff time.Time) ([]FailedQuery, error) {
	start := w.Start
	if start.Before(cutoff) {
		start = cutoff
	}
	end := w.End.AddDate(0, 0, 1)
	if end.After(w.Now) {
		end = w.Now
	}
	rows, err := q.Query(ctx, `
  SELECT query_text COLLATE "C", count(*), count(*) FILTER (WHERE zero_result) AS misses
  FROM search_query_metrics
  WHERE surface='reader' AND site_id=$1 AND occurred_at >= $2 AND occurred_at < $3
  GROUP BY query_text COLLATE "C"
  HAVING count(*) FILTER (WHERE zero_result)>0
  ORDER BY misses DESC, query_text COLLATE "C"
  LIMIT 10`, site, start, end)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (FailedQuery, error) {
		var item FailedQuery
		err := row.Scan(&item.Query, &item.Searches, &item.ZeroResults)
		return item, err
	})
}
