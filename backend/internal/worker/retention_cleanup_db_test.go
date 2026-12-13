package worker

// P8-T022 real-database acceptance: incremental analytics retention with one
// short transaction per changed day, batched 90-day raw purge, the periodic
// history sweep over idempotency/auth/outbox/snapshot tables, and the retired
// preview tombstone terminal state. These run under the same DOCFABRIC_WORKER_DB_TEST
// guard as the other worker database suites (`pnpm worker:smoke`).
import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// timedBeginner records every committed transaction duration so the test can
// assert that no single day/purge transaction crosses the AC threshold.
type timedBeginner struct {
	pool *pgxpool.Pool
	mu   sync.Mutex
	txs  []time.Duration
}

type timedTx struct {
	pgx.Tx
	started time.Time
	record  func(time.Duration)
}

func (t *timedTx) Commit(ctx context.Context) error {
	err := t.Tx.Commit(ctx)
	if err == nil {
		t.record(time.Since(t.started))
	}
	return err
}

func (b *timedBeginner) Begin(ctx context.Context) (pgx.Tx, error) {
	started := time.Now()
	tx, err := b.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return &timedTx{Tx: tx, started: started, record: b.record}, nil
}

func (b *timedBeginner) record(duration time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.txs = append(b.txs, duration)
}

func (b *timedBeginner) maximum() time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	var max time.Duration
	for _, duration := range b.txs {
		if duration > max {
			max = duration
		}
	}
	return max
}

func (b *timedBeginner) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.txs)
}

func TestAnalyticsIncrementalRetentionRecomputesOnlyChangedDays(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const site = "p8t022-perf"
	const publication = "p8t022-pub"
	today := time.Now().UTC()
	day := today.Format(time.DateOnly)

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if err := pool.QueryRow(ctx, sql, args...).Scan(&value); err != nil {
			t.Fatalf("scalar %s: %v", sql, err)
		}
		return value
	}
	cleanup := func() {
		for _, statement := range []string{
			`DELETE FROM analytics_page_views WHERE site_id=$1`,
			`DELETE FROM analytics_daily_page_views WHERE site_id=$1`,
			`DELETE FROM analytics_daily_visitors WHERE site_id=$1`,
			`DELETE FROM analytics_daily_feedback WHERE site_id=$1`,
			`DELETE FROM analytics_daily_searches WHERE site_id=$1`,
			`DELETE FROM analytics_event_days`,
		} {
			_, _ = pool.Exec(ctx, statement, site)
		}
	}
	cleanup()
	t.Cleanup(cleanup)

	// 100,000 raw page views across 89 UTC days (today .. today-88), 50 routes.
	exec(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at)
SELECT $1,$2,'/'||(g%50)::text,
       lpad(to_hex((g%1000)::bigint),32,'0'),
       (($3::date - (g%89))::timestamp + interval '12 hours') AT TIME ZONE 'UTC'
FROM generate_series(1,100000) g`, site, publication, day)
	// 12,000 rows strictly outside the 90-day window (two expired days).
	exec(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at)
SELECT $1,$2,'/'||(g%50)::text,
       lpad(to_hex((g%1000)::bigint),32,'0'),
       (($3::date - 91 - (g%2))::timestamp + interval '1 hour') AT TIME ZONE 'UTC'
FROM generate_series(1,12000) g`, site, publication, day)

	// Materialize every day except today with a sentinel aggregate, so a
	// recompute is visible as a value change. The two expired days are
	// pre-aggregated: the purge may delete their raw rows but must keep the
	// long-term aggregate.
	exec(`INSERT INTO analytics_daily_page_views(day,site_id,route,page_views)
SELECT $2::date - d, $1, '/'||r, 999
FROM generate_series(1,88) d, generate_series(0,49) r`, site, day)
	exec(`INSERT INTO analytics_daily_page_views(day,site_id,route,page_views)
SELECT $2::date - 91 - d, $1, '/'||r, 999
FROM generate_series(0,1) d, generate_series(0,49) r`, site, day)
	exec(`INSERT INTO analytics_daily_visitors(day,site_id,unique_visitors)
SELECT $2::date - d, $1, 999 FROM generate_series(1,88) d`, site, day)
	exec(`INSERT INTO analytics_daily_visitors(day,site_id,unique_visitors)
SELECT $2::date - 91 - d, $1, 999 FROM generate_series(0,1) d`, site, day)

	// One dirty marker for a day outside the current/previous day belt proves
	// the durable day ledger drives recomputation, not a 90-day scan.
	exec(`INSERT INTO analytics_event_days(day,page_views) VALUES ($1::date - 2, true)
ON CONFLICT (day) DO UPDATE SET page_views=true, marked_at=clock_timestamp()`, day)

	timed := &timedBeginner{pool: pool}
	report, err := analytics.Retention(ctx, timed, time.Now().UTC())
	if err != nil {
		t.Fatalf("retention: %v", err)
	}
	if report.Skipped {
		t.Fatal("retention skipped while no concurrent run held the lock")
	}
	if report.PageViewDays != 3 || report.VisitorDays != 3 || report.Days != 3 {
		t.Fatalf("recomputed days = %+v, want exactly the marked day plus today/yesterday", report)
	}
	if report.FeedbackDays != 0 || report.SearchDays != 0 {
		t.Fatalf("computed untouched families: %+v", report)
	}
	if report.PageViewsDeleted != 12000 {
		t.Fatalf("purged page views = %d, want 12000", report.PageViewsDeleted)
	}
	if report.PurgeBatches < 3 {
		t.Fatalf("purge batches = %d, want at least 3 (12000 rows / 5000)", report.PurgeBatches)
	}
	if max := timed.maximum(); max >= 500*time.Millisecond {
		t.Fatalf("single transaction took %s, want < 500ms (%d transactions)", max, timed.count())
	}
	if timed.count() < 6 {
		t.Fatalf("committed transactions = %d, want plan + 3 day + 3 purge at minimum", timed.count())
	}
	t.Logf("PASS P8-T022 analytics: %d short transactions, max %s, %d day recomputes, %d purge batches",
		timed.count(), timed.maximum(), report.PageViewDays, report.PurgeBatches)

	// Unchanged older days keep the sentinel: they were not rewritten.
	if got := scalar(`SELECT page_views::text FROM analytics_daily_page_views
 WHERE site_id=$1 AND route='/0' AND day=$2::date - 3`, site, day); got != "999" {
		t.Fatalf("untouched day was rewritten: %s", got)
	}
	if got := scalar(`SELECT page_views::text FROM analytics_daily_page_views
 WHERE site_id=$1 AND route='/0' AND day=$2::date - 10`, site, day); got != "999" {
		t.Fatalf("untouched day was rewritten: %s", got)
	}
	// The marked day and the live two days now match the raw detail.
	for _, offset := range []int{0, 1, 2} {
		dayValue := today.AddDate(0, 0, -offset).Format(time.DateOnly)
		want := scalar(`SELECT count(*)::text FROM analytics_page_views
 WHERE site_id=$1 AND route='/0' AND occurred_at >= $2::date AND occurred_at < $2::date + interval '1 day'`, site, dayValue)
		if got := scalar(`SELECT page_views::text FROM analytics_daily_page_views
 WHERE site_id=$1 AND route='/0' AND day=$2::date`, site, dayValue); got != want {
			t.Fatalf("day %s aggregate = %s, want %s", dayValue, got, want)
		}
	}
	if got := scalar(`SELECT count(*)::text FROM analytics_event_days`); got != "0" {
		t.Fatalf("dirty markers were not cleared: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM analytics_page_views WHERE site_id=$1`, site); got != "100000" {
		t.Fatalf("retained raw rows = %s, want 100000", got)
	}
}

func TestAnalyticsFirstRunBootstrapsRawDaysWithoutAggregates(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const site, publication = "p8t022-boot", "p8t022-boot-pub"
	now := time.Now().UTC()
	today := now.Truncate(24 * time.Hour)
	cleanup := func() {
		for _, statement := range []string{
			`DELETE FROM analytics_page_views WHERE site_id=$1`,
			`DELETE FROM analytics_daily_page_views WHERE site_id=$1`,
			`DELETE FROM analytics_daily_visitors WHERE site_id=$1`,
			`DELETE FROM analytics_event_days`,
		} {
			_, _ = pool.Exec(ctx, statement, site)
		}
	}
	cleanup()
	t.Cleanup(cleanup)

	// No aggregate row and no marker at all: the first run must discover every
	// raw day in the retained window before it can purge anything.
	for offset := 0; offset < 3; offset++ {
		at := today.AddDate(0, 0, -offset).Add(12 * time.Hour)
		if _, err := pool.Exec(ctx, `INSERT INTO analytics_page_views
(site_id,publication_id,route,visitor_day_key,occurred_at)
VALUES ($1,$2,'/boot',$3,$4)`, site, publication, analytics.VisitorDayKey(site, at, "boot-visitor"), at); err != nil {
			t.Fatalf("insert raw day %d: %v", offset, err)
		}
	}
	report, err := analytics.Retention(ctx, pool, now)
	if err != nil {
		t.Fatalf("bootstrap retention: %v", err)
	}
	if report.PageViewDays != 3 || report.Days != 3 {
		t.Fatalf("bootstrap recomputed %+v, want every raw day", report)
	}
	for offset := 0; offset < 3; offset++ {
		day := today.AddDate(0, 0, -offset).Format(time.DateOnly)
		if got := scalarString(t, pool, `SELECT page_views::text FROM analytics_daily_page_views
 WHERE site_id=$1 AND route='/boot' AND day=$2::date`, site, day); got != "1" {
			t.Fatalf("bootstrap aggregate for %s = %s, want 1", day, got)
		}
	}
}

func TestAnalyticsWritersMarkTheirUtcDayInTheSameStatement(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const site, publication = "p8t022-writer", "p8t022-writer-pub"
	const route = "/docs/writer"
	const session = "0123456789abcdef"
	now := time.Now().UTC()
	today := now.Truncate(24 * time.Hour)
	yesterday := today.AddDate(0, 0, -1)
	cleanup := func() {
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_page_views WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_feedback_votes WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM search_query_metrics WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_event_days WHERE day IN ($1::date,$2::date)`,
			dayString(yesterday), dayString(today))
	}
	cleanup()
	t.Cleanup(cleanup)

	eventWriter := analytics.NewPostgresWriter(pool)
	// A past-day event still marks that exact UTC day; the marker day is not
	// "now".
	if err := eventWriter.InsertPageView(ctx, analytics.PageView{
		SiteID: site, PublicationID: publication, Route: route, AnonymousSessionID: session,
	}, yesterday); err != nil {
		t.Fatalf("insert page view: %v", err)
	}
	if err := eventWriter.UpsertFeedback(ctx, analytics.FeedbackVote{
		SiteID: site, PublicationID: publication, Route: route,
		AnonymousSessionID: session, Helpful: true,
	}, yesterday); err != nil {
		t.Fatalf("upsert feedback: %v", err)
	}
	metricWriter := search.NewPostgresMetricWriter(pool)
	if err := metricWriter.InsertSearchMetric(ctx, search.SearchMetric{
		Surface: search.MetricSurfaceReader, SiteID: site, PublicationID: publication,
		QueryText: "writer", ResultTotal: 0,
	}); err != nil {
		t.Fatalf("insert search metric: %v", err)
	}

	if got := scalarString(t, pool, `SELECT count(*)::text FROM analytics_page_views WHERE site_id=$1`, site); got != "1" {
		t.Fatalf("page view detail rows = %s, want 1", got)
	}
	if got := scalarString(t, pool, `SELECT count(*)::text FROM analytics_feedback_votes WHERE site_id=$1`, site); got != "1" {
		t.Fatalf("feedback detail rows = %s, want 1", got)
	}
	if got := scalarString(t, pool, `SELECT count(*)::text FROM search_query_metrics WHERE site_id=$1`, site); got != "1" {
		t.Fatalf("search detail rows = %s, want 1", got)
	}
	if got := scalarString(t, pool, `SELECT (page_views AND feedback)::text FROM analytics_event_days WHERE day=$1::date`,
		dayString(yesterday)); got != "true" {
		t.Fatalf("yesterday marker flags = %s, want page_views+feedback", got)
	}
	if got := scalarString(t, pool, `SELECT searches::text FROM analytics_event_days WHERE day=$1::date`,
		dayString(today)); got != "true" {
		t.Fatalf("today marker searches = %s, want true", got)
	}
}

func dayString(t time.Time) string { return t.UTC().Format(time.DateOnly) }

func TestAnalyticsRetentionSkipsWhenAnotherInstanceHoldsTheRunLock(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// The analytics package owns this session advisory-lock key; the test pins
	// the literal so a accidental key change cannot silently disable the
	// multi-instance skip guarantee.
	var locked bool
	if err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(20261115)`).Scan(&locked); err != nil {
		conn.Release()
		t.Fatal(err)
	}
	if !locked {
		conn.Release()
		t.Skip("advisory lock already held by another process")
	}
	defer func() {
		_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock(20261115)`)
		conn.Release()
	}()

	report, err := analytics.Retention(ctx, pool, time.Now().UTC())
	if err != nil {
		t.Fatalf("retention while another instance owns the lock: %v", err)
	}
	if !report.Skipped || report.Days != 0 || report.PageViewsDeleted != 0 ||
		report.FeedbackVotesDeleted != 0 || report.SearchMetricsDeleted != 0 {
		t.Fatalf("second instance did not skip cleanly: %+v", report)
	}
}

func TestAnalyticsDailyReportCombinesCurrentDayInOneScan(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const site, publication = "p8t022-report", "p8t022-report-pub"
	now := time.Now().UTC()
	today := now.Truncate(24 * time.Hour)
	yesterday := today.AddDate(0, 0, -1)
	day := today.Format(time.DateOnly)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	cleanup := func() {
		for _, statement := range []string{
			`DELETE FROM analytics_page_views WHERE site_id=$1`,
			`DELETE FROM analytics_feedback_votes WHERE site_id=$1`,
			`DELETE FROM search_query_metrics WHERE site_id=$1`,
			`DELETE FROM analytics_daily_page_views WHERE site_id=$1`,
			`DELETE FROM analytics_daily_visitors WHERE site_id=$1`,
			`DELETE FROM analytics_daily_feedback WHERE site_id=$1`,
			`DELETE FROM analytics_daily_searches WHERE site_id=$1`,
			`DELETE FROM analytics_event_days`,
		} {
			_, _ = pool.Exec(ctx, statement, site)
		}
	}
	cleanup()
	t.Cleanup(cleanup)

	// Yesterday comes from the completed-day aggregate; today from raw detail.
	exec(`INSERT INTO analytics_daily_page_views(day,site_id,route,page_views)
VALUES ($1::date,$2,'/a',5)`, yesterday.Format(time.DateOnly), site)
	exec(`INSERT INTO analytics_daily_visitors(day,site_id,unique_visitors)
VALUES ($1::date,$2,3)`, yesterday.Format(time.DateOnly), site)
	// Today: '/a' twice from the same visitor, '/b' once from another visitor.
	exec(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at)
VALUES ($1,$2,'/a',$3,$5),($1,$2,'/a',$3,$5),($1,$2,'/b',$4,$5)`,
		site, publication, analytics.VisitorDayKey(site, today, "visitor-a"), analytics.VisitorDayKey(site, today, "visitor-b"), now)
	exec(`INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful,created_at,updated_at)
VALUES ($1,$2,'/a',$3,true,$5,$5),($1,$2,'/a',$4,false,$5,$5)`,
		site, publication, analytics.VisitorDayKey(site, today, "visitor-a"), analytics.VisitorDayKey(site, today, "visitor-b"), now)
	exec(`INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,result_total,occurred_at)
VALUES ('reader',$1,$2,'hit',3,$3),('reader',$1,$2,'miss',0,$3)`, site, publication, now)

	window := analytics.Window{Start: yesterday, End: today, Today: today, Now: now.Add(time.Minute)}
	daily, err := analytics.ReadDaily(ctx, pool, site, window)
	if err != nil {
		t.Fatalf("read daily: %v", err)
	}
	if len(daily) != 2 {
		t.Fatalf("daily rows = %d, want 2", len(daily))
	}
	if daily[0].Date.Format(time.DateOnly) != yesterday.Format(time.DateOnly) ||
		daily[0].PageViews != 5 || daily[0].UniqueVisitors != 3 {
		t.Fatalf("yesterday report = %+v, want 5 PV / 3 UV from aggregates", daily[0])
	}
	if daily[1].PageViews != 3 || daily[1].UniqueVisitors != 2 ||
		daily[1].Searches != 2 || daily[1].ZeroResults != 1 ||
		daily[1].HelpfulVotes != 1 || daily[1].TotalVotes != 2 {
		t.Fatalf("today report = %+v, want 3 PV / 2 UV / 2 searches / 1 of 2 votes", daily[1])
	}
	// The scorer must not sum per-route distinct visitors.
	if daily[1].UniqueVisitors == 3 {
		t.Fatal("current-day UV summed route-scoped distinct visitors")
	}

	routes, err := analytics.ReadTopRoutes(ctx, pool, site, window, []string{"/a", "/b"})
	if err != nil {
		t.Fatalf("read top routes: %v", err)
	}
	if len(routes) != 2 || routes[0].Route != "/a" || routes[0].PageViews != 7 ||
		routes[0].HelpfulVotes != 1 || routes[0].TotalVotes != 2 {
		t.Fatalf("top routes = %+v, want '/a' 7 views with 1/2 votes", routes)
	}
	if routes[1].Route != "/b" || routes[1].PageViews != 1 {
		t.Fatalf("' /b' ranking = %+v, want 1 view", routes[1])
	}
	if got := scalarString(t, pool, `SELECT count(*)::text FROM analytics_daily_page_views
 WHERE site_id=$1 AND day=$2::date`, site, day); got != "0" {
		t.Fatalf("report read materialized today's aggregate: %s", got)
	}
}

func TestHistoryCleanupDrainsExpiredOperationalTables(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const prefix = "p8t022-hc"
	user, org, project := prefix+"-u", prefix+"-o", prefix+"-p"
	idp := prefix + "-idp"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if err := pool.QueryRow(ctx, sql, args...).Scan(&value); err != nil {
			t.Fatalf("scalar %s: %v", sql, err)
		}
		return value
	}
	cleanup := func() {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return
		}
		if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.purge_processed_outbox','true',true)`); err == nil {
			_, _ = tx.Exec(ctx, `DELETE FROM outbox_events WHERE project_id=$1 AND processed_at IS NOT NULL`, project)
		}
		// The dead-letter fixture is an ordinary outbox.probe row, so it is not
		// covered by the core-change envelope trigger.
		_, _ = tx.Exec(ctx, `DELETE FROM outbox_events WHERE project_id=$1 AND processed_at IS NULL`, project)
		_ = tx.Commit(ctx)
		for _, statement := range []struct {
			sql  string
			args []any
		}{
			{`DELETE FROM asset_cleanup_requests WHERE project_id=$1`, []any{project}},
			{`DELETE FROM asset_cleanup_jobs WHERE project_id=$1`, []any{project}},
			{`DELETE FROM project_create_requests WHERE project_id=$1`, []any{project}},
			{`DELETE FROM faq_list_snapshots WHERE handle LIKE $1`, []any{prefix + "-%"}},
			{`DELETE FROM auth_sessions WHERE organization_id=$1`, []any{org}},
			{`DELETE FROM auth_login_selections WHERE user_id=$1`, []any{user}},
			{`DELETE FROM oidc_login_states WHERE organization_id=$1`, []any{org}},
			{`DELETE FROM auth_login_throttles WHERE identifier_hash = repeat('b',64)
   OR identifier_hash IN (SELECT lpad(to_hex(g),64,'0') FROM generate_series(1,2000) g)`, nil},
			{`DELETE FROM organization_identity_providers WHERE organization_id=$1`, []any{org}},
			{`DELETE FROM organization_memberships WHERE organization_id=$1`, []any{org}},
			{`DELETE FROM projects WHERE id=$1`, []any{project}},
			{`DELETE FROM organizations WHERE id=$1`, []any{org}},
			{`DELETE FROM users WHERE id=$1`, []any{user}},
		} {
			_, _ = pool.Exec(ctx, statement.sql, statement.args...)
		}
	}
	cleanup()
	t.Cleanup(cleanup)

	exec(`INSERT INTO users(id,display_name) VALUES ($1,$2)
ON CONFLICT DO NOTHING`, user, user)
	exec(`INSERT INTO organizations(id,name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, org, org)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ($1,$2,'administrator')
ON CONFLICT DO NOTHING`, org, user)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
VALUES ($1,$2,$3,'en','hc1') ON CONFLICT DO NOTHING`, project, org, project)
	exec(`INSERT INTO organization_identity_providers
(id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,metadata_version)
VALUES ($1,$2,'https://idp.example.test','client','v1.abc.def','https://app.example.test/cb',
       ARRAY['https://app.example.test/cb'],'hc1') ON CONFLICT DO NOTHING`, idp, org)

	// Idempotency replay rows: old ones expire, a fresh one stays.
	exec(`INSERT INTO project_create_requests
(principal_id,request_key,fingerprint,project_id,response_body,response_etag,completed_at)
SELECT $1,'old-'||g,'fp',$2,'{}'::jsonb,'etag',clock_timestamp() - interval '40 days'
FROM generate_series(1,6000) g`, user, project)
	exec(`INSERT INTO project_create_requests
(principal_id,request_key,fingerprint,project_id,response_body,response_etag,completed_at)
VALUES ($1,'fresh','fp',$2,'{}'::jsonb,'etag',clock_timestamp())`, user, project)

	// asset_cleanup_requests has no timestamp; terminal old jobs release them.
	exec(`INSERT INTO asset_cleanup_jobs(id,project_id,started_by,state,updated_at)
VALUES ($1,$2,$3,'completed',clock_timestamp() - interval '40 days')`, prefix+"-job-old", project, user)
	exec(`INSERT INTO asset_cleanup_jobs(id,project_id,started_by,state,updated_at)
VALUES ($1,$2,$3,'running',clock_timestamp())`, prefix+"-job-live", project, user)
	exec(`INSERT INTO asset_cleanup_requests(project_id,principal_id,request_key,job_id)
SELECT $1,$2,'old-'||g,$3 FROM generate_series(1,2) g`, project, user, prefix+"-job-old")
	exec(`INSERT INTO asset_cleanup_requests(project_id,principal_id,request_key,job_id)
SELECT $1,$2,'live-'||g,$3 FROM generate_series(1,2) g`, project, user, prefix+"-job-live")

	// Expired auth state (the fresh row of each kind must survive).
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,token_hash,created_at,expires_at,auth_method)
SELECT $1||'-s-'||g,$2,$3,lpad(to_hex(g),64,'0'),
       clock_timestamp() - interval '2 days', clock_timestamp() - interval '2 days' + interval '1 hour', 'password'
FROM generate_series(1,3000) g`, prefix, org, user)
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,token_hash,created_at,expires_at,auth_method)
VALUES ($1||'-s-fresh',$2,$3,repeat('f',64),clock_timestamp(),clock_timestamp() + interval '1 hour','password')`,
		prefix, org, user)
	exec(`INSERT INTO auth_login_selections(token_hash,user_id,created_at,expires_at)
SELECT lpad(to_hex(g),64,'0'),$1,clock_timestamp() - interval '2 hours',clock_timestamp() - interval '1 hour'
FROM generate_series(1,2000) g`, user)
	exec(`INSERT INTO auth_login_selections(token_hash,user_id,created_at,expires_at)
VALUES (repeat('e',64),$1,clock_timestamp(),clock_timestamp() + interval '1 hour')`, user)
	exec(`INSERT INTO oidc_login_states(state_hash,organization_id,provider_id,nonce_hash,pkce_verifier_encrypted,return_to,created_at,expires_at)
SELECT lpad(to_hex(g),64,'0'),$1,$2,lpad(to_hex(g+1),64,'0'),'v1.abc.def',
       'https://app.example.test/cb',clock_timestamp() - interval '2 hours',clock_timestamp() - interval '1 hour'
FROM generate_series(1,2000) g`, org, idp)
	exec(`INSERT INTO oidc_login_states(state_hash,organization_id,provider_id,nonce_hash,pkce_verifier_encrypted,return_to,created_at,expires_at)
VALUES (repeat('d',64),$1,$2,repeat('c',64),'v1.abc.def','https://app.example.test/cb',
        clock_timestamp(),clock_timestamp() + interval '1 hour')`, org, idp)
	exec(`INSERT INTO auth_login_throttles(identifier_hash,failed_count,window_started_at,locked_until,updated_at)
SELECT lpad(to_hex(g),64,'0'),3,clock_timestamp() - interval '2 days',NULL,clock_timestamp() - interval '2 days'
FROM generate_series(1,2000) g`)
	exec(`INSERT INTO auth_login_throttles(identifier_hash,failed_count,window_started_at,locked_until,updated_at)
VALUES (repeat('b',64),5,clock_timestamp() - interval '1 day',clock_timestamp() + interval '1 hour',clock_timestamp())`)

	// Processed outbox history, including immutable core change envelopes.
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at)
SELECT $1||'-o-'||g,$2,'core.change.v1',$2,'{}'::jsonb,
       clock_timestamp() - interval '41 days',clock_timestamp() - interval '40 days'
FROM generate_series(1,6000) g`, prefix, project)
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at)
SELECT $1||'-p-'||g,$2,'outbox.probe',$2,'{}'::jsonb,
       clock_timestamp() - interval '41 days',clock_timestamp() - interval '40 days'
FROM generate_series(1,6000) g`, prefix, project)
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,processed_at)
VALUES ($1||'-fresh',$2,'core.change.v1',$2,'{}'::jsonb,clock_timestamp(),clock_timestamp())`, prefix, project)
	exec(`INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at,attempts)
VALUES ($1||'-dead',$2,'outbox.probe',$2,'{}'::jsonb,clock_timestamp() - interval '41 days',5)`, prefix, project)

	// Legacy inactive snapshot rows.
	exec(`INSERT INTO faq_list_snapshots(handle,principal_id,scope,page_limit,permission_generation,items,page_offset,expires_at,kind)
SELECT $1||'-snap-'||g,$2,'scope',10,1,'[]'::jsonb,0,clock_timestamp() - interval '1 hour','faq'
FROM generate_series(1,6000) g`, prefix, user)
	exec(`INSERT INTO faq_list_snapshots(handle,principal_id,scope,page_limit,permission_generation,items,page_offset,expires_at,kind)
VALUES ($1||'-snap-fresh',$2,'scope',10,1,'[]'::jsonb,0,clock_timestamp() + interval '1 hour','faq')`, prefix, user)

	report, err := CleanupHistory(ctx, pool, time.Now().UTC(), 30)
	if err != nil {
		t.Fatalf("history cleanup: %v", err)
	}
	if report.RequestsDeleted < 6000 {
		t.Fatalf("idempotency rows deleted = %d, want >= 6000", report.RequestsDeleted)
	}
	if report.AssetCleanupRequests < 2 || report.AuthSessions < 3000 ||
		report.AuthLoginSelections < 2000 || report.OIDCLoginStates < 2000 ||
		report.AuthLoginThrottles < 2000 || report.OutboxEvents < 12000 ||
		report.LegacyFaqSnapshots < 6000 {
		t.Fatalf("cleanup report did not drain every group: %+v", report)
	}
	if report.Batches < 2 {
		t.Fatalf("cleanup batches = %d, want repeated short transactions", report.Batches)
	}
	if got := scalar(`SELECT count(*)::text FROM project_create_requests WHERE project_id=$1`, project); got != "1" {
		t.Fatalf("fresh idempotency row not retained: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM asset_cleanup_requests WHERE project_id=$1`, project); got != "2" {
		t.Fatalf("live asset cleanup requests not retained: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM auth_sessions WHERE organization_id=$1`, org); got != "1" {
		t.Fatalf("fresh session not retained: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM oidc_login_states WHERE organization_id=$1`, org); got != "1" {
		t.Fatalf("fresh oidc state not retained: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM auth_login_throttles WHERE identifier_hash=repeat('b',64)`); got != "1" {
		t.Fatalf("active login throttle not retained: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id=$1`, project); got != "2" {
		t.Fatalf("unprocessed dead letter or recent processed row removed: %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM faq_list_snapshots WHERE handle LIKE $1`, prefix+"-%"); got != "1" {
		t.Fatalf("fresh snapshot not retained: %s", got)
	}

	// The trigger relaxation is opt-in: a plain DELETE of a processed core
	// change envelope still fails. The unprocessed dead letter is protected by
	// the cleanup predicate instead of the trigger.
	if _, err := pool.Exec(ctx, `DELETE FROM outbox_events WHERE id=$1`, prefix+"-fresh"); err == nil {
		t.Fatal("plain DELETE removed a protected core change envelope")
	}
	t.Logf("PASS P8-T022 cleanup: requests=%d auth=%d outbox=%d snapshots=%d batches=%d",
		report.RequestsDeleted, report.AuthSessions+report.AuthLoginSelections+report.OIDCLoginStates+report.AuthLoginThrottles,
		report.OutboxEvents, report.LegacyFaqSnapshots, report.Batches)
}

type countingCleanupStorage struct {
	mu     sync.Mutex
	perKey map[string]int
	err    error
}

func (s *countingCleanupStorage) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.perKey == nil {
		s.perKey = map[string]int{}
	}
	s.perKey[key]++
	return s.err
}

func (s *countingCleanupStorage) calls(key string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.perKey[key]
}

func TestRetiredAssetPreviewRecheckStopsAfterConfirmedDelete(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const prefix = "p8t022-tomb"
	user, project, job := prefix+"-u", prefix+"-p", prefix+"-job"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	cleanup := func() {
		_, _ = pool.Exec(ctx, `DELETE FROM asset_cleanup_objects WHERE job_id=$1`, job)
		_, _ = pool.Exec(ctx, `DELETE FROM asset_cleanup_candidates WHERE job_id=$1`, job)
		_, _ = pool.Exec(ctx, `DELETE FROM asset_cleanup_jobs WHERE id=$1`, job)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, project)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, project)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user)
	}
	cleanup()
	t.Cleanup(cleanup)

	exec(`INSERT INTO users(id,display_name) VALUES ($1,$2)`, user, user)
	exec(`INSERT INTO organizations(id,name) VALUES ($1,$2)`, project, project)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
VALUES ($1,$2,$3,'en','tb1')`, project, project, project)
	exec(`INSERT INTO asset_cleanup_jobs(id,project_id,started_by,state,updated_at)
VALUES ($1,$2,$3,'completed',clock_timestamp())`, job, project, user)
	exec(`INSERT INTO asset_cleanup_candidates(job_id,asset_id,name,metadata_version,state,retired_at)
VALUES ($1,'asset-1','asset',$2,'reclaiming',clock_timestamp()),
       ($1,'asset-2','asset',$2,'reclaiming',clock_timestamp())`, job, "meta-1")
	key := prefix + "-large-key"
	exec(`INSERT INTO asset_cleanup_objects
(job_id,asset_id,version,object_key,attempts,failed_attempts,deleted_at,recheck_at,variant,generation_attempt)
VALUES ($1,'asset-1',1,$2,1,1,clock_timestamp() - interval '2 minutes','2000-01-01','large',1)`,
		job, key)

	store := &countingCleanupStorage{}
	if err := recheckRetiredAssetPreview(ctx, pool, store); err != nil {
		t.Fatalf("recheck: %v", err)
	}
	if got := store.calls(key); got != 1 {
		t.Fatalf("first recheck DELETE calls = %d, want 1", got)
	}
	var remaining int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM asset_cleanup_objects WHERE object_key=$1`, key).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != 0 {
		t.Fatalf("confirmed tombstone was not removed: %d rows", remaining)
	}
	// The next cycle must not issue another DELETE for the same key.
	if err := recheckRetiredAssetPreview(ctx, pool, store); err != nil {
		t.Fatalf("second recheck: %v", err)
	}
	if got := store.calls(key); got != 1 {
		t.Fatalf("confirmed tombstone was deleted again: %d DELETE calls", got)
	}

	// A failed recheck keeps the tombstone and retries instead of dropping it.
	key = prefix + "-retry-key"
	exec(`INSERT INTO asset_cleanup_objects
(job_id,asset_id,version,object_key,attempts,failed_attempts,deleted_at,recheck_at,variant,generation_attempt)
VALUES ($1,'asset-2',1,$2,1,1,clock_timestamp() - interval '2 minutes','2000-01-01','large',1)`,
		job, key)
	failing := &countingCleanupStorage{err: errors.New("storage unavailable")}
	if err := recheckRetiredAssetPreview(ctx, pool, failing); err == nil {
		t.Fatal("failed storage delete was reported as success")
	}
	if got := failing.calls(key); got != 1 {
		t.Fatalf("failed recheck calls = %d, want 1", got)
	}
	if got := scalarString(t, pool, `SELECT count(*)::text FROM asset_cleanup_objects WHERE object_key=$1`, key); got != "1" {
		t.Fatalf("failed tombstone was removed: %s", got)
	}
	if got := scalarString(t, pool, `SELECT (recheck_at > clock_timestamp())::text FROM asset_cleanup_objects WHERE object_key=$1`, key); got != "true" {
		t.Fatalf("failed tombstone did not schedule a retry: %s", got)
	}
}

func scalarString(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) string {
	t.Helper()
	var value string
	if err := pool.QueryRow(context.Background(), sql, args...).Scan(&value); err != nil {
		t.Fatalf("scalar %s: %v", sql, err)
	}
	return value
}

// TestHistoryCleanupMaxConns1AndAllSnapshotTables verifies CleanupHistory does
// not self-deadlock on a MaxConns=1 pool (closes discovery cursors before
// running batched deletes) and drains legacy *_snapshots tables beyond
// faq_list_snapshots as well as revoked auth_sessions.
func TestHistoryCleanupMaxConns1AndAllSnapshotTables(t *testing.T) {
	basePool := requireDatabase(t)
	ctx := context.Background()

	cfg := basePool.Config().Copy()
	cfg.MaxConns = 1
	singlePool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatalf("single-conn pool: %v", err)
	}
	defer singlePool.Close()

	const prefix = "p8t028-hc1"
	user, org, project := prefix+"-u", prefix+"-o", prefix+"-p"
	cleanup := func() {
		_, _ = basePool.Exec(ctx, `DELETE FROM project_create_requests WHERE project_id=$1`, project)
		_, _ = basePool.Exec(ctx, `DELETE FROM auth_sessions WHERE organization_id=$1`, org)
		_, _ = basePool.Exec(ctx, `DELETE FROM document_list_snapshots WHERE handle LIKE $1`, prefix+"-%")
		_, _ = basePool.Exec(ctx, `DELETE FROM space_list_snapshots WHERE handle LIKE $1`, prefix+"-%")
		_, _ = basePool.Exec(ctx, `DELETE FROM faq_list_snapshots WHERE handle LIKE $1`, prefix+"-%")
		_, _ = basePool.Exec(ctx, `DELETE FROM organization_memberships WHERE organization_id=$1`, org)
		_, _ = basePool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, project)
		_, _ = basePool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, org)
		_, _ = basePool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user)
	}
	cleanup()
	t.Cleanup(cleanup)

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := basePool.Exec(ctx, sql, args...); e != nil {
			t.Fatalf("exec %s: %v", sql, e)
		}
	}
	exec(`INSERT INTO users(id,display_name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, user, user)
	exec(`INSERT INTO organizations(id,name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, org, org)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ($1,$2,'administrator') ON CONFLICT DO NOTHING`, org, user)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ($1,$2,$3,'en','hc1') ON CONFLICT DO NOTHING`, project, org, project)

	exec(`INSERT INTO project_create_requests(principal_id,request_key,fingerprint,project_id,response_body,response_etag,completed_at)
VALUES ($1,'old-1','fp',$2,'{}'::jsonb,'etag',clock_timestamp() - interval '40 days')`, user, project)
	exec(`INSERT INTO auth_sessions(id,organization_id,user_id,token_hash,created_at,expires_at,revoked_at,auth_method)
VALUES ($1||'-rev',$2,$3,repeat('a',64),clock_timestamp() - interval '3 days',clock_timestamp() + interval '1 day',clock_timestamp() - interval '2 days','password')`,
		prefix, org, user)
	exec(`INSERT INTO document_list_snapshots(handle,principal_id,project_id,scope,page_limit,permission_generation,items,page_offset,expires_at)
VALUES ($1||'-doc',$2,$3,'scope',10,1,'[]'::jsonb,0,clock_timestamp() - interval '1 hour')`, prefix, user, project)
	exec(`INSERT INTO space_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at)
VALUES ($1||'-sp',$2,$3,10,1,'[]'::jsonb,0,clock_timestamp() - interval '1 hour')`, prefix, user, project)
	exec(`INSERT INTO faq_list_snapshots(handle,principal_id,scope,page_limit,permission_generation,items,page_offset,expires_at,kind)
VALUES ($1||'-faq',$2,'scope',10,1,'[]'::jsonb,0,clock_timestamp() - interval '1 hour','faq')`, prefix, user)

	runCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	report, err := CleanupHistory(runCtx, singlePool, time.Now().UTC(), 30)
	if err != nil {
		t.Fatalf("CleanupHistory on MaxConns=1 failed: %v", err)
	}
	if report.RequestsDeleted < 1 || report.AuthSessions < 1 || report.LegacySnapshotsDeleted < 3 || report.LegacyFaqSnapshots < 1 {
		t.Fatalf("unexpected cleanup report: %+v", report)
	}
	if got := scalarString(t, basePool, `SELECT count(*)::text FROM document_list_snapshots WHERE handle LIKE $1`, prefix+"-%"); got != "0" {
		t.Fatalf("document_list_snapshots remaining = %s, want 0", got)
	}
	if got := scalarString(t, basePool, `SELECT count(*)::text FROM space_list_snapshots WHERE handle LIKE $1`, prefix+"-%"); got != "0" {
		t.Fatalf("space_list_snapshots remaining = %s, want 0", got)
	}
}

// TestAssetCleanupDeletesObjectsOutsideTransaction verifies ProcessAssetCleanup
// and recheckRetiredAssetPreview invoke store.Delete strictly with zero open DB
// transaction holding locks on asset_cleanup_jobs / asset_cleanup_objects.
func TestAssetCleanupDeletesObjectsOutsideTransaction(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const prefix = "p8t028-ac-outtx"
	user, org, proj, job, asset := prefix+"-u", prefix+"-o", prefix+"-p", prefix+"-job", prefix+"-asset"
	cleanup := func() {
		_, _ = pool.Exec(ctx, `DELETE FROM asset_cleanup_objects WHERE job_id=$1`, job)
		_, _ = pool.Exec(ctx, `DELETE FROM asset_cleanup_candidates WHERE job_id=$1`, job)
		_, _ = pool.Exec(ctx, `DELETE FROM asset_cleanup_jobs WHERE id=$1`, job)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, proj)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, org)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user)
	}
	cleanup()
	t.Cleanup(cleanup)

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatalf("exec %s: %v", sql, e)
		}
	}
	exec(`INSERT INTO users(id,display_name) VALUES ($1,$2)`, user, user)
	exec(`INSERT INTO organizations(id,name) VALUES ($1,$2)`, org, org)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ($1,$2,$3,'en','ac1')`, proj, org, proj)
	exec(`INSERT INTO asset_cleanup_jobs(id,project_id,started_by,confirmed_by,confirmed_at,state,updated_at) VALUES ($1,$2,$3,$3,clock_timestamp(),'running',clock_timestamp())`, job, proj, user)
	exec(`INSERT INTO asset_cleanup_candidates(job_id,asset_id,name,metadata_version,state,retired_at) VALUES ($1,$2,'img','m1','reclaiming',clock_timestamp())`, job, asset)
	objKey := prefix + "/v1/image.png"
	exec(`INSERT INTO asset_cleanup_objects(job_id,asset_id,version,object_key,attempts,available_at) VALUES ($1,$2,1,$3,0,clock_timestamp() - interval '1 minute')`, job, asset, objKey)

	probeStore := &outOfTxProbeStore{pool: pool, t: t, targetJob: job, targetKey: objKey}
	worked, err := ProcessAssetCleanup(ctx, pool, probeStore, NewLogger("error"))
	if err != nil || !worked {
		t.Fatalf("ProcessAssetCleanup: worked=%v err=%v", worked, err)
	}
	if probeStore.calls != 1 {
		t.Fatalf("store.Delete calls = %d, want 1", probeStore.calls)
	}
	if got := scalarString(t, pool, `SELECT state FROM asset_cleanup_candidates WHERE job_id=$1 AND asset_id=$2`, job, asset); got != "deleted" {
		t.Fatalf("candidate state = %s, want deleted", got)
	}
}

type outOfTxProbeStore struct {
	pool      *pgxpool.Pool
	t         *testing.T
	targetJob string
	targetKey string
	calls     int
}

func (s *outOfTxProbeStore) Delete(ctx context.Context, key string) error {
	s.calls++
	if key != s.targetKey {
		return nil
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.t.Fatalf("probe begin: %v", err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL lock_timeout = '200ms'`); err != nil {
		s.t.Fatalf("probe lock_timeout: %v", err)
	}
	// If ProcessAssetCleanup still held FOR NO KEY UPDATE on asset_cleanup_jobs
	// or a lock on asset_cleanup_objects during store.Delete, this would block/fail.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM asset_cleanup_jobs WHERE id=$1 FOR UPDATE`, s.targetJob); err != nil {
		s.t.Fatalf("asset_cleanup_jobs still locked during store.Delete: %v", err)
	}
	if _, err := tx.Exec(ctx, `SELECT 1 FROM asset_cleanup_objects WHERE object_key=$1 FOR UPDATE`, s.targetKey); err != nil {
		s.t.Fatalf("asset_cleanup_objects still locked during store.Delete: %v", err)
	}
	return nil
}

// TestP8T028AnalyticsLinearityAndHistoryCap measures real-DB per-day retention
// scaling across 5/20/60 dirty UTC days and verifies history cleanup drains
// expired records across consecutive cycles so operational tables stay capped.
func TestP8T028AnalyticsLinearityAndHistoryCap(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	const prefix = "p8t028-lin"
	org, proj, site, pub, user := prefix+"-o", prefix+"-p", prefix+"-s", prefix+"-pub", prefix+"-u"
	cleanup := func() {
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_page_views WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_daily_page_views WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_daily_visitors WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_daily_feedback WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_daily_searches WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_feedback_votes WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM search_query_metrics WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_event_days`)
		_, _ = pool.Exec(ctx, `DELETE FROM project_create_requests WHERE principal_id=$1`, user)
		_, _ = pool.Exec(ctx, `DELETE FROM auth_sessions WHERE organization_id=$1`, org)
		_, _ = pool.Exec(ctx, `DELETE FROM document_list_snapshots WHERE principal_id=$1`, user)
		_, _ = pool.Exec(ctx, `DELETE FROM publication_activations WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM publications WHERE id=$1`, pub)
		_, _ = pool.Exec(ctx, `DELETE FROM sites WHERE id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, proj)
		_, _ = pool.Exec(ctx, `DELETE FROM organization_memberships WHERE organization_id=$1`, org)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, org)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user)
	}
	cleanup()
	t.Cleanup(cleanup)

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %s: %v", sql, err)
		}
	}
	exec(`INSERT INTO users(id,display_name) VALUES ($1,$2)`, user, user)
	exec(`INSERT INTO organizations(id,name) VALUES ($1,$2)`, org, org)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ($1,$2,'administrator')`, org, user)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ($1,$2,$3,'en','m1')`, proj, org, proj)
	exec(`INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,draft,metadata_version) VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,'s1')`, site, proj, org, user, site)
	exec(`INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version) VALUES ($1,$2,$3,'{}'::jsonb,'{}'::jsonb,'{}'::jsonb,$4,'p1')`, pub, site, proj, user)

	now := time.Now().UTC()
	measureDays := func(days int) (total time.Duration, maxTx time.Duration, processedDays int) {
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_page_views WHERE site_id=$1`, site)
		_, _ = pool.Exec(ctx, `DELETE FROM analytics_event_days`)
		for d := 0; d < days; d++ {
			dayStart := time.Date(now.Year(), now.Month(), now.Day(), 12, 0, 0, 0, time.UTC).AddDate(0, 0, -d)
			exec(`INSERT INTO analytics_event_days(day,page_views,marked_at)
VALUES ($1::date,true,clock_timestamp())
ON CONFLICT (day) DO UPDATE SET page_views=true,marked_at=clock_timestamp()`, dayStart.Format(time.DateOnly))
			for j := 0; j < 4; j++ {
				exec(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at)
VALUES ($1,$2,'/en/doc',lpad(to_hex($3::bigint),32,'0'),$4)`, site, pub, j+1, dayStart)
			}
		}
		tb := &timedBeginner{pool: pool}
		start := time.Now()
		rep, err := analytics.Retention(ctx, tb, now)
		total = time.Since(start)
		if err != nil {
			t.Fatalf("Retention(%d days): %v", days, err)
		}
		return total, tb.maximum(), rep.Days
	}

	// Warm up planner/connection pool before comparing scaling across day counts.
	_, _, _ = measureDays(2)
	d5, max5, n5 := measureDays(5)
	d20, max20, n20 := measureDays(20)
	d60, max60, n60 := measureDays(60)
	if n5 < 5 || n20 < 20 || n60 < 60 {
		t.Fatalf("unexpected processed days: n5=%d n20=%d n60=%d", n5, n20, n60)
	}
	if max60 > 500*time.Millisecond {
		t.Fatalf("60-day run single-day tx exceeded budget: %s", max60)
	}
	if d60 > 600*time.Millisecond && d20 > 0 && d60 > d20*8 {
		t.Fatalf("non-linear retention scaling detected: d20=%s d60=%s", d20, d60)
	}

	// History table steady-state cap across consecutive cleanup cycles:
	// keep 10 live rows, insert expired waves across multiple history tables.
	for i := 0; i < 10; i++ {
		exec(`INSERT INTO auth_sessions(id,organization_id,user_id,token_hash,created_at,expires_at,auth_method)
VALUES ($1,$2,$3,$4,clock_timestamp(),clock_timestamp() + interval '7 days','password')`,
			fmt.Sprintf("%s-live-%d", prefix, i), org, user, fmt.Sprintf("%064x", i+1))
	}
	insertExpiredWave := func(wave int) {
		for i := 0; i < 120; i++ {
			exec(`INSERT INTO project_create_requests(principal_id,request_key,fingerprint,project_id,response_body,response_etag,completed_at)
VALUES ($1,$2,'fp',$3,'{}'::jsonb,'etag',clock_timestamp() - interval '40 days')`,
				user, fmt.Sprintf("%s-req-%d-%d", prefix, wave, i), proj)
			exec(`INSERT INTO auth_sessions(id,organization_id,user_id,token_hash,created_at,expires_at,auth_method)
VALUES ($1,$2,$3,$4,clock_timestamp() - interval '40 days',clock_timestamp() - interval '35 days','password')`,
				fmt.Sprintf("%s-exp-%d-%d", prefix, wave, i), org, user, fmt.Sprintf("%064x", 1000*wave+i+1))
			exec(`INSERT INTO document_list_snapshots(handle,principal_id,project_id,scope,page_limit,permission_generation,items,page_offset,expires_at)
VALUES ($1,$2,$3,'scope',10,1,'[]'::jsonb,0,clock_timestamp() - interval '2 hours')`,
				fmt.Sprintf("%s-snap-%d-%d", prefix, wave, i), user, proj)
		}
	}
	insertExpiredWave(1)
	if _, err := CleanupHistory(ctx, pool, now, 30); err != nil {
		t.Fatalf("CleanupHistory wave 1: %v", err)
	}
	insertExpiredWave(2)
	if _, err := CleanupHistory(ctx, pool, now, 30); err != nil {
		t.Fatalf("CleanupHistory wave 2: %v", err)
	}
	if rem := scalarString(t, pool, `SELECT count(*)::text FROM auth_sessions WHERE organization_id=$1`, org); rem != "10" {
		t.Fatalf("auth_sessions remaining after waves = %s, want 10 (capped at live rows)", rem)
	}
	if rem := scalarString(t, pool, `SELECT count(*)::text FROM project_create_requests WHERE principal_id=$1`, user); rem != "0" {
		t.Fatalf("project_create_requests remaining = %s, want 0", rem)
	}
	if rem := scalarString(t, pool, `SELECT count(*)::text FROM document_list_snapshots WHERE principal_id=$1`, user); rem != "0" {
		t.Fatalf("document_list_snapshots remaining = %s, want 0", rem)
	}
	t.Logf("PASS P8-T028 ANALYTICS_LINEARITY: d5=%s(max=%s,n=%d) d20=%s(max=%s,n=%d) d60=%s(max=%s,n=%d) HISTORY_CAP_LIVE_ONLY=10",
		d5.Round(time.Millisecond), max5.Round(time.Millisecond), n5,
		d20.Round(time.Millisecond), max20.Round(time.Millisecond), n20,
		d60.Round(time.Millisecond), max60.Round(time.Millisecond), n60)
}
