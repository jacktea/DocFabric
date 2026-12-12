package server

// P8-T004 real-stack analytics events (ADR-047). The suite uses the official
// site/publication/build/activation path, then exercises the anonymous reader
// page-view and feedback operations, the 90-day aggregate+purge transaction
// and the restricted reader gate. Analytics rows are observational: the test
// also re-asserts that editorial state, Revisions, Site Draft, the Active
// Publication, the public reader bytes and Core events are unchanged.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	osExec "os/exec"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

type analyticsAnswer struct {
	status int
	body   map[string]any
	raw    []byte
	header http.Header
}

func TestAnalyticsEventsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS and Worker")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	cfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(cfg)
	if err = store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	// Direct raw-detail fixtures bypass the production writer, so they must
	// also write the durable dirty-day ledger that P8-T022's incremental
	// retention uses instead of rescanning all raw days.
	markAnalyticsDay := func(at time.Time) {
		t.Helper()
		exec(`INSERT INTO analytics_event_days(day,page_views,feedback,searches)
 VALUES ($1::date, true, true, true)
 ON CONFLICT (day) DO UPDATE SET page_views=true, feedback=true, searches=true, marked_at=clock_timestamp()`,
			at.UTC().Format(time.DateOnly))
	}

	// Identity/content seeds are the same shape predecessor suites use; site,
	// source, publication, build and activation go through the official API.
	exec(`INSERT INTO organizations(id,name) VALUES('aeo','Analytics');
 INSERT INTO users(id,display_name) VALUES('aeadmin','Admin'),('aeeditor','Editor'),('aeviewer','Viewer'),('aeoutsider','Outsider'),('aecross','Cross');
 INSERT INTO organization_memberships VALUES('aeo','aeadmin','administrator'),('aeo','aeeditor','editor'),('aeo','aeviewer','viewer'),('aeo','aeoutsider','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('aep','aeo','Analytics','en','aem0');
 INSERT INTO project_memberships VALUES('aep','aeadmin','administrator'),('aep','aeeditor','editor'),('aep','aeviewer','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('aespace','aep','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('aedoc','aep','aespace','aem1');
 INSERT INTO document_variants(document_id,locale) VALUES('aedoc','en');
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
  ('aedoc','en',1,'aew1','Analytics guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"aep1","content":[{"type":"text","text":"analytics body"}]}]}');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('aedoc','en','aewc1','Analytics guide','Public','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"aep1","content":[{"type":"text","text":"analytics body"}]}]}');
 UPDATE document_variants SET editorial_state='approved', approved_revision=1 WHERE document_id='aedoc' AND locale='en';`)
	tokens := map[string]string{}
	for _, user := range []string{"aeadmin", "aeeditor", "aeviewer", "aeoutsider", "aecross"} {
		token := "analytics-" + user + strings.Repeat("y", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(hash[:]), user)
	}
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: os.Getenv("DOCFABRIC_MEILISEARCH_URL"), APIKey: os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY")})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorageAndSearch(pool, store, engine)))
	defer server.Close()
	request := func(method, path, user string, body any, headers map[string]string) analyticsAnswer {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			r.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		data, _ := io.ReadAll(response.Body)
		decoded := map[string]any{}
		if len(data) > 0 {
			_ = json.Unmarshal(data, &decoded)
		}
		route := strings.Split(path, "?")[0]
		operation := ""
		switch {
		case strings.HasPrefix(route, "/projects/") && strings.HasSuffix(route, "/analytics") && method == "GET":
			operation = "getProjectAnalytics"
		case strings.HasSuffix(route, "/analytics/page-views") && method == "POST":
			operation = "recordSitePageView"
		case strings.HasSuffix(route, "/analytics/feedback") && method == "GET":
			operation = "getSiteFeedback"
		case strings.HasSuffix(route, "/analytics/feedback") && method == "POST":
			operation = "submitSiteFeedback"
		}
		if operation != "" {
			h := map[string]string{}
			for _, name := range []string{"Cache-Control", "Content-Type", "WWW-Authenticate"} {
				if v := response.Header.Get(name); v != "" {
					h[strings.ToLower(name)] = v
				}
			}
			var responseBody any = decoded
			if len(data) == 0 {
				responseBody = nil
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": operation,
				"status":      response.StatusCode,
				"input":       map[string]any{"headers": h, "body": responseBody},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return analyticsAnswer{status: response.StatusCode, body: decoded, raw: data, header: response.Header}
	}
	want := func(got analyticsAnswer, status int, code string) {
		t.Helper()
		if got.status != status {
			t.Fatalf("status = %d, want %d: %s", got.status, status, got.raw)
		}
		if code != "" {
			if got.body["code"] != code {
				t.Fatalf("code = %v, want %s: %s", got.body["code"], code, got.raw)
			}
		}
	}
	runBuild := func(build string) {
		t.Helper()
		var event worker.Event
		if e := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, build).Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload, &event.OccurredAt, &event.AvailableAt, &event.Attempts); e != nil {
			t.Fatal(e)
		}
		if e := worker.PublicationBuildHandler(pool, store)(ctx, event); e != nil {
			t.Fatal(e)
		}
	}
	// publish creates the snapshot, queues and runs the real Worker handler,
	// then activates the succeeded build. It returns site, publication and build.
	publish := func(site string, keySuffix string) (string, string) {
		t.Helper()
		source := request("GET", "/sites/"+site+"/sources", "aeadmin", nil, nil)
		want(source, 200, "")
		updated := request("PUT", "/sites/"+site+"/sources", "aeadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "aespace", "rootNodeId": nil}}}, map[string]string{"If-Match": source.header.Get("ETag")})
		want(updated, 200, "")
		snapshot := request("POST", "/sites/"+site+"/publications", "aeadmin", map[string]any{}, map[string]string{"Idempotency-Key": "ae-snapshot-" + keySuffix})
		want(snapshot, 201, "")
		publication := snapshot.body["publicationId"].(string)
		queued := request("POST", "/sites/"+site+"/publications/"+publication+"/builds", "aeadmin", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": "ae-build-create-" + keySuffix})
		want(queued, 201, "")
		build := queued.body["buildId"].(string)
		runBuild(build)
		built := request("GET", "/sites/"+site+"/builds/"+build, "aeadmin", nil, nil)
		want(built, 200, "")
		if built.body["state"] != "succeeded" {
			t.Fatalf("build %s: %s", build, built.raw)
		}
		comparison := request("GET", "/sites/"+site+"/builds/"+build+"/activation", "aeadmin", nil, nil)
		want(comparison, 200, "")
		activated := request("POST", "/sites/"+site+"/builds/"+build+"/activation", "aeadmin", map[string]any{"confirmed": true, "comparisonToken": comparison.body["comparisonToken"]}, map[string]string{"Idempotency-Key": "ae-activate-" + keySuffix})
		want(activated, 201, "")
		return publication, build
	}

	publicSite := request("POST", "/projects/aep/sites", "aeadmin", map[string]any{"name": "Analytics Center", "template": "help-center", "ownerUserId": "aeadmin"}, map[string]string{"Idempotency-Key": "ae-site-public-0001"})
	want(publicSite, 201, "")
	site := publicSite.body["siteId"].(string)
	publication, build := publish(site, "public")
	if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != build {
		t.Fatal("public activation head mismatch")
	}
	readerBefore := request("GET", "/public/sites/"+site+"/publication", "", nil, nil)
	want(readerBefore, 200, "")
	revisionBefore := scalar(`SELECT to_jsonb(r)::text FROM document_revisions r WHERE document_id='aedoc' AND locale='en' AND revision_no=1`)
	approvedBefore := scalar(`SELECT approved_revision::text FROM document_variants WHERE document_id='aedoc' AND locale='en'`)
	buildsBefore := count(`SELECT count(*) FROM publication_builds WHERE site_id=$1`, site)
	headsBefore := count(`SELECT count(*) FROM site_activation_heads WHERE site_id=$1`, site)
	sessionA := "session-a-0123456789abcdef"
	sessionB := "session-b-0123456789abcdef"
	route := "/en/v1/analytics-guide"

	t.Run("page_views_and_uv", func(t *testing.T) {
		view := func(session string) analyticsAnswer {
			return request("POST", "/public/sites/"+site+"/analytics/page-views", "", map[string]any{"route": route, "anonymousSessionId": session}, nil)
		}
		want(view(sessionA), 204, "")
		if n := count(`SELECT count(*) FROM analytics_page_views WHERE site_id=$1 AND route=$2`, site, route); n != 1 {
			t.Fatalf("page view rows = %d, want 1", n)
		}
		if got := scalar(`SELECT publication_id FROM analytics_page_views WHERE site_id=$1`, site); got != publication {
			t.Fatalf("page view publication = %s, want %s", got, publication)
		}
		want(view(sessionA), 204, "")
		want(view(sessionA), 204, "")
		want(view(sessionB), 204, "")
		if n := count(`SELECT count(*) FROM analytics_page_views WHERE site_id=$1`, site); n != 4 {
			t.Fatalf("page view rows = %d, want 4", n)
		}
		if n := count(`SELECT count(DISTINCT visitor_day_key) FROM analytics_page_views WHERE site_id=$1`, site); n != 2 {
			t.Fatalf("today UV = %d, want 2", n)
		}
		want(request("POST", "/public/sites/"+site+"/analytics/page-views", "", map[string]any{"route": "docs/a", "anonymousSessionId": sessionA}, nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/public/sites/"+site+"/analytics/page-views", "", map[string]any{"route": route, "anonymousSessionId": "short"}, nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/public/sites/unknown-site/analytics/page-views", "", map[string]any{"route": route, "anonymousSessionId": sessionA}, nil), 404, "NOT_FOUND")

		// A visitor from the previous UTC day is a separate UV bucket even when
		// the raw page-view rows are inserted outside the endpoint.
		yesterday := time.Now().UTC().AddDate(0, 0, -1)
		exec(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at)
VALUES($1,$2,$3,$4,$5)`, site, publication, route, analytics.VisitorDayKey(site, yesterday, sessionA), yesterday)
		markAnalyticsDay(yesterday)
		if _, e := analytics.Aggregate(ctx, pool, time.Now().UTC()); e != nil {
			t.Fatal(e)
		}
		if got := scalar(`SELECT page_views::text FROM analytics_daily_page_views WHERE site_id=$1 AND route=$2 AND day=current_date`, site, route); got != "4" {
			t.Fatalf("today PV aggregate = %s, want 4", got)
		}
		if got := scalar(`SELECT unique_visitors::text FROM analytics_daily_visitors WHERE site_id=$1 AND day=current_date`, site); got != "2" {
			t.Fatalf("today UV aggregate = %s, want 2", got)
		}
		if got := scalar(`SELECT unique_visitors::text FROM analytics_daily_visitors WHERE site_id=$1 AND day=current_date-1`, site); got != "1" {
			t.Fatalf("yesterday UV aggregate = %s, want 1", got)
		}
	})

	t.Run("feedback_dedup_and_zero_denominator", func(t *testing.T) {
		tally := func() map[string]any {
			t.Helper()
			got := request("GET", "/public/sites/"+site+"/analytics/feedback?route="+route, "", nil, nil)
			want(got, 200, "")
			if got.header.Get("Cache-Control") != "no-store" {
				t.Fatal("tally must be no-store")
			}
			return got.body
		}
		submit := func(session string, helpful bool) analyticsAnswer {
			vote := "not_helpful"
			if helpful {
				vote = "helpful"
			}
			return request("POST", "/public/sites/"+site+"/analytics/feedback", "", map[string]any{"route": route, "vote": vote, "anonymousSessionId": session}, nil)
		}
		zero := tally()
		if zero["helpfulVotes"] != float64(0) || zero["totalVotes"] != float64(0) || zero["helpfulRate"] != nil {
			t.Fatalf("initial tally = %v, want 0/0/null", zero)
		}
		first := submit(sessionA, true)
		want(first, 200, "")
		if first.body["helpfulVotes"] != float64(1) || first.body["totalVotes"] != float64(1) || first.body["helpfulRate"] != float64(1) {
			t.Fatalf("first vote = %v", first.body)
		}
		repeat := submit(sessionA, true)
		want(repeat, 200, "")
		if repeat.body["helpfulVotes"] != float64(1) || repeat.body["totalVotes"] != float64(1) {
			t.Fatalf("repeated vote must be idempotent: %v", repeat.body)
		}
		flipped := submit(sessionA, false)
		want(flipped, 200, "")
		if flipped.body["helpfulVotes"] != float64(0) || flipped.body["totalVotes"] != float64(1) || flipped.body["helpfulRate"] != float64(0) {
			t.Fatalf("flipped vote = %v, want 0/1/0", flipped.body)
		}
		second := submit(sessionB, true)
		want(second, 200, "")
		if second.body["helpfulVotes"] != float64(1) || second.body["totalVotes"] != float64(2) || second.body["helpfulRate"] != float64(0.5) {
			t.Fatalf("second session vote = %v, want 1/2/0.5", second.body)
		}
		other := request("GET", "/public/sites/"+site+"/analytics/feedback?route=/en/v1/other", "", nil, nil)
		want(other, 200, "")
		if other.body["totalVotes"] != float64(0) || other.body["helpfulRate"] != nil {
			t.Fatalf("other route tally = %v, want 0/null", other.body)
		}
		want(request("POST", "/public/sites/"+site+"/analytics/feedback", "", map[string]any{"route": route, "anonymousSessionId": sessionA}, nil), 400, "MALFORMED_REQUEST")
		want(request("GET", "/public/sites/"+site+"/analytics/feedback?route=bad", "", nil, nil), 400, "MALFORMED_REQUEST")
	})

	t.Run("search_aggregation_and_retention_boundary", func(t *testing.T) {
		utcToday := time.Now().UTC()
		now := time.Date(utcToday.Year(), utcToday.Month(), utcToday.Day(), 12, 0, 0, 0, time.UTC)
		cutoff := now.AddDate(0, 0, -analytics.RetentionDays)
		cutoffDay := cutoff.Format(time.DateOnly)
		// Search raw detail: admin and reader surfaces stay separate.
		exec(`INSERT INTO search_query_metrics(surface,project_id,query_text,result_total,occurred_at) VALUES
 ('admin','aep','ae-zero',0,$1),('admin','aep','ae-hit',5,$1)`, now)
		exec(`INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,result_total,occurred_at) VALUES
 ('reader',$1,$2,'ae-reader-zero',0,$3)`, site, publication, now)
		markAnalyticsDay(now)
		// Raw detail at the frozen 90-day boundary: 91/100 days go, 89 days and
		// one hour inside stay. The cutoff day deliberately straddles the exact
		// boundary so a second run must not recompute a partially purged day.
		insertView := func(at time.Time, label string) {
			exec(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at)
VALUES($1,$2,$3,$4,$5)`, site, publication, "/en/v1/retention", analytics.VisitorDayKey(site, at, "retention-"+label+strings.Repeat("z", 20)), at)
			markAnalyticsDay(at)
		}
		insertView(now.AddDate(0, 0, -91), "91")
		insertView(now.AddDate(0, 0, -100), "100")
		insertView(now.AddDate(0, 0, -89), "89")
		insertView(cutoff.Add(-time.Hour), "cutoff-before")
		insertView(cutoff.Add(time.Hour), "cutoff-after")
		insertVote := func(at time.Time) {
			exec(`INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful,created_at,updated_at)
VALUES($1,$2,$3,$4,true,$5,$5)`, site, publication, "/en/v1/retention", analytics.VisitorDayKey(site, at, "vote-retention"+strings.Repeat("z", 20)), at)
			markAnalyticsDay(at)
		}
		insertVote(now.AddDate(0, 0, -91))
		insertVote(now.AddDate(0, 0, -89).Add(-23 * time.Hour))

		dry, err := analytics.DryRunRetention(ctx, pool, now)
		if err != nil {
			t.Fatal(err)
		}
		if dry.PageViewsDeleted != 3 || dry.FeedbackVotesDeleted != 1 {
			t.Fatalf("dry-run deletes = %d/%d, want 3/1", dry.PageViewsDeleted, dry.FeedbackVotesDeleted)
		}
		if n := count(`SELECT count(*) FROM analytics_page_views WHERE route='/en/v1/retention'`); n != 5 {
			t.Fatalf("dry-run removed rows: %d", n)
		}
		report, err := analytics.Retention(ctx, pool, now)
		if err != nil {
			t.Fatal(err)
		}
		if report.Skipped || report.PageViewsDeleted != 3 || report.FeedbackVotesDeleted != 1 {
			t.Fatalf("retention report = %+v", report)
		}
		if n := count(`SELECT count(*) FROM analytics_page_views WHERE route='/en/v1/retention'`); n != 2 {
			t.Fatalf("retained raw views = %d, want 2", n)
		}
		if n := count(`SELECT count(*) FROM analytics_feedback_votes WHERE route='/en/v1/retention'`); n != 1 {
			t.Fatalf("retained raw votes = %d, want 1", n)
		}
		// The aggregates for the deleted days survived and the cutoff day kept
		// its complete count (2) instead of shrinking to the one retained row.
		for day, want := range map[string]string{
			now.AddDate(0, 0, -91).Format(time.DateOnly):  "1",
			now.AddDate(0, 0, -100).Format(time.DateOnly): "1",
			now.AddDate(0, 0, -89).Format(time.DateOnly):  "1",
			cutoffDay: "2",
		} {
			if got := scalar(`SELECT page_views::text FROM analytics_daily_page_views WHERE site_id=$1 AND route='/en/v1/retention' AND day=$2`, site, day); got != want {
				t.Fatalf("aggregate %s = %s, want %s", day, got, want)
			}
		}
		if got := scalar(`SELECT count(*)::text FROM analytics_daily_feedback WHERE site_id=$1 AND day=$2`, site, now.AddDate(0, 0, -91).Format(time.DateOnly)); got != "1" {
			t.Fatalf("feedback aggregate for the deleted day = %s, want 1", got)
		}
		second, err := analytics.Retention(ctx, pool, now)
		if err != nil {
			t.Fatal(err)
		}
		if second.PageViewsDeleted != 0 || second.FeedbackVotesDeleted != 0 {
			t.Fatalf("second retention was not idempotent: %+v", second)
		}
		if got := scalar(`SELECT page_views::text FROM analytics_daily_page_views WHERE site_id=$1 AND route='/en/v1/retention' AND day=$2`, site, cutoffDay); got != "2" {
			t.Fatalf("cutoff aggregate was recomputed from partial raw: %s", got)
		}
		todayStr := now.Format(time.DateOnly)
		if got := scalar(`SELECT searches::text||'/'||zero_results::text FROM analytics_daily_searches WHERE surface='admin' AND project_id='aep' AND day=$1`, todayStr); got != "2/1" {
			t.Fatalf("admin search aggregate = %s, want 2/1", got)
		}
		if got := scalar(`SELECT searches::text||'/'||zero_results::text FROM analytics_daily_searches WHERE surface='reader' AND site_id=$1 AND publication_id=$2 AND day=$3`, site, publication, todayStr); got != "1/1" {
			t.Fatalf("reader search aggregate = %s, want 1/1", got)
		}
	})

	t.Run("restricted_reader_gate", func(t *testing.T) {
		created := request("POST", "/projects/aep/sites", "aeadmin", map[string]any{"name": "Analytics Internal", "template": "help-center", "ownerUserId": "aeadmin"}, map[string]string{"Idempotency-Key": "ae-site-restricted-0001"})
		want(created, 201, "")
		restrictedSite := created.body["siteId"].(string)
		detail := request("GET", "/sites/"+restrictedSite, "aeadmin", nil, nil)
		want(detail, 200, "")
		draft, _ := json.Marshal(detail.body["draft"])
		var draftBody map[string]any
		if err := json.Unmarshal(draft, &draftBody); err != nil {
			t.Fatal(err)
		}
		draftBody["accessMode"] = "restricted"
		put := request("PUT", "/sites/"+restrictedSite+"/draft", "aeadmin", draftBody, map[string]string{"If-Match": detail.header.Get("ETag")})
		want(put, 200, "")
		restrictedPublication, _ := publish(restrictedSite, "restricted")
		view := map[string]any{"route": route, "anonymousSessionId": sessionA}
		want(request("POST", "/public/sites/"+restrictedSite+"/analytics/page-views", "", view, nil), 401, "UNAUTHENTICATED")
		outsider := request("POST", "/public/sites/"+restrictedSite+"/analytics/page-views", "aeoutsider", view, nil)
		want(outsider, 403, "FORBIDDEN")
		for _, secret := range []string{restrictedSite, "Analytics guide", route, "analytics body"} {
			if strings.Contains(string(outsider.raw), secret) {
				t.Fatalf("denial leaks %q: %s", secret, outsider.raw)
			}
		}
		want(request("POST", "/public/sites/"+restrictedSite+"/analytics/page-views", "aeeditor", view, nil), 204, "")
		if got := scalar(`SELECT publication_id FROM analytics_page_views WHERE site_id=$1`, restrictedSite); got != restrictedPublication {
			t.Fatalf("restricted page view publication = %s, want %s", got, restrictedPublication)
		}
		want(request("GET", "/public/sites/"+restrictedSite+"/analytics/feedback?route="+route, "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", "/public/sites/"+restrictedSite+"/analytics/feedback?route="+route, "aeoutsider", nil, nil), 403, "FORBIDDEN")
		allowed := request("GET", "/public/sites/"+restrictedSite+"/analytics/feedback?route="+route, "aeeditor", nil, nil)
		want(allowed, 200, "")
		if allowed.body["totalVotes"] != float64(0) {
			t.Fatalf("restricted tally = %v", allowed.body)
		}
		want(request("POST", "/public/sites/"+restrictedSite+"/analytics/feedback", "aeeditor", map[string]any{"route": route, "vote": "helpful", "anonymousSessionId": sessionB}, nil), 200, "")
	})

	t.Run("cors_anonymous_only", func(t *testing.T) {
		preflight := request("OPTIONS", "/public/sites/"+site+"/analytics/feedback", "", nil, map[string]string{"Origin": "https://reader.example", "Access-Control-Request-Method": "POST"})
		if preflight.status != 204 || preflight.header.Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("anonymous preflight = %d %v", preflight.status, preflight.header)
		}
		if methods := preflight.header.Get("Access-Control-Allow-Methods"); !strings.Contains(methods, "POST") {
			t.Fatalf("preflight methods = %q", methods)
		}
		credentialed := request("OPTIONS", "/public/sites/"+site+"/analytics/feedback", "aeviewer", nil, map[string]string{"Origin": "https://reader.example"})
		if credentialed.header.Get("Access-Control-Allow-Origin") == "*" {
			t.Fatal("credentialed preflight must not get a wildcard origin")
		}
		posted := request("POST", "/public/sites/"+site+"/analytics/page-views", "", map[string]any{"route": route, "anonymousSessionId": sessionA}, map[string]string{"Origin": "https://reader.example"})
		if posted.status != 204 || posted.header.Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("anonymous cross-origin POST = %d %v", posted.status, posted.header)
		}
	})

	t.Run("analytics_do_not_change_content_or_publication", func(t *testing.T) {
		// Baseline after every setup step (including the restricted Site) and
		// immediately before the final analytics calls.
		eventsBefore := count(`SELECT count(*) FROM outbox_events`)
		auditBefore := count(`SELECT count(*) FROM core_change_audit`)
		want(request("POST", "/public/sites/"+site+"/analytics/page-views", "", map[string]any{"route": route, "anonymousSessionId": sessionA}, nil), 204, "")
		want(request("POST", "/public/sites/"+site+"/analytics/feedback", "", map[string]any{"route": route, "vote": "helpful", "anonymousSessionId": sessionA}, nil), 200, "")
		if scalar(`SELECT to_jsonb(r)::text FROM document_revisions r WHERE document_id='aedoc' AND locale='en' AND revision_no=1`) != revisionBefore {
			t.Fatal("analytics changed a Revision")
		}
		if scalar(`SELECT approved_revision::text FROM document_variants WHERE document_id='aedoc' AND locale='en'`) != approvedBefore {
			t.Fatal("analytics changed the approved pointer")
		}
		if count(`SELECT count(*) FROM outbox_events`) != eventsBefore {
			t.Fatal("analytics wrote Core events")
		}
		if count(`SELECT count(*) FROM core_change_audit`) != auditBefore {
			t.Fatal("analytics wrote Core audit rows")
		}
		if count(`SELECT count(*) FROM publication_builds WHERE site_id=$1`, site) != buildsBefore ||
			count(`SELECT count(*) FROM site_activation_heads WHERE site_id=$1`, site) != headsBefore {
			t.Fatal("analytics changed publication/build/head counts")
		}
		if scalar(`SELECT build_id FROM site_activation_heads WHERE site_id=$1`, site) != build {
			t.Fatal("analytics moved the activation head")
		}
		readerAfter := request("GET", "/public/sites/"+site+"/publication", "", nil, nil)
		want(readerAfter, 200, "")
		if !bytes.Equal(readerBefore.raw, readerAfter.raw) {
			t.Fatal("analytics changed the public reader manifest")
		}
	})
	t.Run("project_analytics_read_contract", func(t *testing.T) {
		const root = "/projects/aep/analytics"
		exec(`INSERT INTO organizations(id,name) VALUES ('aa-other-org','Foreign Analytics');
 INSERT INTO organization_memberships VALUES ('aa-other-org','aecross','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
 VALUES ('aa-empty','aeo','Empty Analytics','en','aa-version'),
        ('aa-foreign','aa-other-org','Foreign','en','aa-version');
 INSERT INTO project_memberships VALUES ('aa-empty','aeadmin','administrator'),('aa-foreign','aecross','administrator');
 INSERT INTO teams (id,organization_id,name,metadata_version) VALUES ('aa-admin-team','aeo','Analytics permission check','aa-team-version');
 INSERT INTO team_memberships (team_id,organization_id,user_id) VALUES ('aa-admin-team','aeo','aeeditor');
 INSERT INTO project_team_role_grants (project_id,organization_id,team_id,role) VALUES ('aep','aeo','aa-admin-team','administrator');
 UPDATE documents SET permission_mode='custom' WHERE id='aedoc'`)
		newSite := func(project, user, name, key string) string {
			created := request("POST", "/projects/"+project+"/sites", user, map[string]any{
				"name": name, "template": "help-center", "ownerUserId": user,
			}, map[string]string{"Idempotency-Key": "analytics-create-" + key})
			want(created, 201, "")
			return created.body["siteId"].(string)
		}
		foreign := newSite("aa-foreign", "aecross", "Other organization", "t005-foreign-site")
		id := newSite("aep", "aeadmin", "A Report Site", "t005-report-site")
		blank := newSite("aep", "aeadmin", "B Empty Site", "t005-empty-site")
		pub, _ := publish(id, "analytics-report")
		if err := engine.EnsureReaderIndex(ctx); err != nil {
			t.Fatal(err)
		}
		if err := engine.EnsureAdminIndex(ctx); err != nil {
			t.Fatal(err)
		}
		head, err := search.LoadServingPublication(ctx, pool, id)
		if err != nil || head == nil {
			t.Fatalf("serving publication: %v %v", head, err)
		}
		var activeManifest search.PublicationManifest
		if err := json.Unmarshal(head.Manifest, &activeManifest); err != nil || len(activeManifest.Documents) != 1 {
			t.Fatalf("expected a single manifest document: %v", err)
		}
		route := activeManifest.Documents[0].Route
		if _, err := search.ApplyServingPublication(ctx, pool, engine, id, head); err != nil {
			t.Fatal(err)
		}
		for _, viewRoute := range []string{route, route, route, "/unknown-previous-route"} {
			session := sessionA
			if viewRoute != route {
				session = sessionB
			}
			want(request("POST", "/public/sites/"+id+"/analytics/page-views", "", map[string]any{
				"route": viewRoute, "anonymousSessionId": session,
			}, nil), 204, "")
		}
		for _, vote := range []struct{ value, session string }{{"helpful", sessionA}, {"not_helpful", sessionB}} {
			want(request("POST", "/public/sites/"+id+"/analytics/feedback", "", map[string]any{
				"route": route, "vote": vote.value, "anonymousSessionId": vote.session,
			}, nil), 200, "")
		}
		searchPath := "/public/sites/" + id + "/search?q="
		hit := request("GET", searchPath+"analytics", "", nil, nil)
		miss := request("GET", searchPath+"zzqvxrplmnt005", "", nil, nil)
		want(hit, 200, "")
		want(miss, 200, "")
		if hit.body["total"].(float64) < 1 || miss.body["total"] != float64(0) {
			t.Fatalf("real Meili hit/miss mismatch: %s %s", hit.raw, miss.raw)
		}
		want(request("GET", "/projects/aep/search?q=admin-only-private-term", "aeadmin", nil, nil), 200, "")

		now := time.Now().UTC()
		today := now.Truncate(24 * time.Hour)
		yesterday := today.AddDate(0, 0, -1)
		old := today.AddDate(0, 0, -95)
		viewAt := func(at time.Time) {
			exec(`INSERT INTO analytics_page_views (site_id,publication_id,route,visitor_day_key,occurred_at)
 VALUES ($1,$2,$3,$4,$5)`, id, pub, route, analytics.VisitorDayKey(id, at, sessionA), at)
			markAnalyticsDay(at)
		}
		queryAt := func(term string, result int, at time.Time) {
			exec(`INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,result_total,occurred_at)
 VALUES ('reader',$1,$2,$3,$4,$5)`, id, pub, term, result, at)
			markAnalyticsDay(at)
		}
		viewAt(yesterday)
		viewAt(today.Add(-time.Microsecond))
		viewAt(old)
		exec(`INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful,created_at,updated_at)
 VALUES ($1,$2,$3,$4,true,$5,$5)`, id, pub, route, analytics.VisitorDayKey(id, yesterday, sessionA), yesterday)
		markAnalyticsDay(yesterday)
		queryAt("zzqvxrplmnt005", 1, today.Add(-time.Microsecond))
		queryAt("old-private-term", 0, old)
		if _, err := analytics.Retention(ctx, pool, now); err != nil {
			t.Fatal(err)
		}
		// Perturb raw history and today's materialized buckets independently.
		// The completed-day totals must ignore the added raw rows, and the live
		// day must ignore today's aggregate values.
		viewAt(today.Add(-time.Microsecond))
		queryAt("too-old-private-detail", 0, now.AddDate(0, 0, -90).Add(-time.Minute))
		exec(`UPDATE analytics_daily_page_views SET page_views=999 WHERE site_id=$1 AND day=$2::date`, id, today.Format(time.DateOnly))
		exec(`UPDATE analytics_daily_visitors SET unique_visitors=999 WHERE site_id=$1 AND day=$2::date`, id, today.Format(time.DateOnly))
		exec(`UPDATE analytics_daily_feedback SET helpful_votes=777, total_votes=999 WHERE site_id=$1 AND day=$2::date`, id, today.Format(time.DateOnly))
		exec(`UPDATE analytics_daily_searches SET searches=999, zero_results=777 WHERE site_id=$1 AND day=$2::date`, id, today.Format(time.DateOnly))

		filter := func(siteID string, start, end time.Time) string {
			q := url.Values{"siteId": {siteID}, "startDate": {start.Format(time.DateOnly)}, "endDate": {end.Format(time.DateOnly)}}
			return root + "?" + q.Encode()
		}
		reportAt := func(path string) map[string]any {
			t.Helper()
			answer := request("GET", path, "aeadmin", nil, nil)
			want(answer, 200, "")
			if answer.header.Get("Cache-Control") != "no-store" {
				t.Fatal("analytics response was cacheable")
			}
			return answer.body["report"].(map[string]any)
		}
		expectedCounts := func(value map[string]any, expected map[string]any) {
			t.Helper()
			for key, want := range expected {
				if got := value[key]; got != want {
					t.Errorf("%s = %v, want %v (%v)", key, got, want, value)
				}
			}
		}
		// Snapshot real records before the report reads. No telemetry or Core
		// business object should change when reading reports.
		state := func() string {
			return scalar(`SELECT md5(concat(
 (SELECT to_jsonb(s)::text FROM sites s WHERE id=$1),
 (SELECT to_jsonb(p)::text FROM publications p WHERE id=$2),
 (SELECT to_jsonb(h)::text FROM site_activation_heads h WHERE site_id=$1),
 (SELECT to_jsonb(d)::text FROM documents d WHERE id='aedoc'),
 (SELECT to_jsonb(v)::text FROM document_variants v WHERE document_id='aedoc'),
 (SELECT to_jsonb(w)::text FROM document_working_copies w WHERE document_id='aedoc'),
 (SELECT to_jsonb(r)::text FROM document_revisions r WHERE document_id='aedoc'),
 (SELECT count(*) FROM outbox_events), (SELECT count(*) FROM core_change_audit),
 (SELECT count(*) FROM analytics_page_views), (SELECT count(*) FROM analytics_feedback_votes),
 (SELECT count(*) FROM search_query_metrics)))`, id, pub)
		}
		before := state()
		report := reportAt(filter(id, yesterday, today))
		expectedCounts(report, map[string]any{"siteId": id, "startDate": yesterday.Format(time.DateOnly), "endDate": today.Format(time.DateOnly), "timeZone": "UTC"})
		expectedCounts(report["totals"].(map[string]any), map[string]any{
			"pageViews": float64(6), "visitorDays": float64(3), "searches": float64(3),
			"zeroResults": float64(1), "zeroResultRate": float64(1.0 / 3),
			"helpfulVotes": float64(2), "totalVotes": float64(3), "helpfulRate": float64(2.0 / 3),
		})
		days := report["daily"].([]any)
		if len(days) != 2 {
			t.Fatalf("expected two UTC dates: %v", days)
		}
		expectedCounts(days[0].(map[string]any), map[string]any{"date": yesterday.Format(time.DateOnly), "pageViews": float64(2), "uniqueVisitors": float64(1), "searches": float64(1), "helpfulVotes": float64(1), "totalVotes": float64(1)})
		expectedCounts(days[1].(map[string]any), map[string]any{"date": today.Format(time.DateOnly), "pageViews": float64(4), "uniqueVisitors": float64(2), "searches": float64(2), "zeroResults": float64(1), "totalVotes": float64(2)})
		top := report["topContent"].([]any)
		if len(top) != 1 {
			t.Fatalf("unknown route contributed rank: %v", top)
		}
		expectedCounts(top[0].(map[string]any), map[string]any{"route": route, "title": "Analytics guide", "kind": "document", "pageViews": float64(5), "helpfulRate": float64(2.0 / 3)})
		terms := report["failedQueries"].([]any)
		if len(terms) != 1 {
			t.Fatalf("cross-surface or unexpected term: %v", terms)
		}
		expectedCounts(terms[0].(map[string]any), map[string]any{"query": "zzqvxrplmnt005", "searches": float64(2), "zeroResults": float64(1), "zeroResultRate": float64(0.5)})

		longRange := reportAt(filter(id, old, today))
		expectedCounts(longRange["totals"].(map[string]any), map[string]any{"pageViews": float64(7), "searches": float64(4), "zeroResults": float64(2)})
		if len(longRange["failedQueries"].([]any)) != 1 || len(longRange["daily"].([]any)) != 96 {
			t.Fatalf("historical totals or retention drilldown is inconsistent")
		}
		defaultReport := reportAt(root)
		if defaultReport["siteId"] != id || len(defaultReport["daily"].([]any)) != 30 {
			t.Fatal("default site / UTC window differs from the contract")
		}
		empty := reportAt(filter(blank, today, today))
		expectedCounts(empty["totals"].(map[string]any), map[string]any{
			"pageViews": float64(0), "searches": float64(0), "zeroResultRate": nil, "totalVotes": float64(0), "helpfulRate": nil,
		})
		noSites := request("GET", "/projects/aa-empty/analytics", "aeadmin", nil, nil)
		want(noSites, 200, "")
		if len(noSites.body["sites"].([]any)) != 0 || noSites.body["report"] != nil {
			t.Fatal("project without sites did not return a null report")
		}
		for _, r := range []string{
			root + "?startDate=2026-02-30&endDate=2026-03-02",
			root + "?startDate=" + yesterday.Format(time.DateOnly),
			filter(id, today.AddDate(0, 0, -366), today),
			filter(id, today, today.AddDate(0, 0, 1)),
			root + "?surface=admin", root + "?siteId=" + id + "&siteId=" + blank,
		} {
			want(request("GET", r, "aeadmin", nil, nil), 400, "MALFORMED_REQUEST")
		}
		reportAt(filter(id, today.AddDate(0, 0, -365), today))
		want(request("GET", root, "", nil, nil), 401, "UNAUTHENTICATED")
		teamAdmin := request("GET", "/projects/aep", "aeeditor", nil, nil)
		want(teamAdmin, 200, "")
		if teamAdmin.body["authorization"].(map[string]any)["role"] != "administrator" {
			t.Fatal("team administrator control did not establish the effective role")
		}
		want(request("GET", "/documents/aedoc", "aeeditor", nil, nil), 200, "")
		masked := request("GET", root+"?siteId=missing", "aeadmin", nil, nil)
		want(masked, 404, "NOT_FOUND")
		delete(masked.body, "traceId")
		for _, refused := range []analyticsAnswer{
			request("GET", root, "aeviewer", nil, nil),
			request("GET", root, "aeeditor", nil, nil),
			request("GET", root, "aeoutsider", nil, nil),
			request("GET", root, "aecross", nil, nil),
			request("GET", root+"?siteId="+foreign, "aeadmin", nil, nil),
		} {
			want(refused, 404, "NOT_FOUND")
			delete(refused.body, "traceId")
			if !reflect.DeepEqual(masked.body, refused.body) || len(refused.body) != 4 {
				t.Fatalf("mask differs for inaccessible data: %s", refused.raw)
			}
		}
		t.Run("storage_failure", func(t *testing.T) {
			exec("ALTER TABLE analytics_daily_visitors RENAME TO t005_hidden_visitors")
			defer exec("ALTER TABLE t005_hidden_visitors RENAME TO analytics_daily_visitors")
			failed := request("GET", root, "aeadmin", nil, nil)
			want(failed, 503, "ANALYTICS_UNAVAILABLE")
			if len(failed.body) != 5 {
				t.Fatalf("analytics problem exposed data: %s", failed.raw)
			}
		})
		if after := state(); before != after {
			t.Fatal("read changed editorial, publication, governance or event records")
		}
		t.Log("PASS: official UTC sources, site scope, search/vote denominators, private terms, active manifest ranking, masks and read-only invariants")

		if os.Getenv("DOCFABRIC_ANALYTICS_BROWSER") == "1" {
			// Introduce current-content drift after the real Worker has built and
			// activated the guide. Both consoles now read the same project's data.
			healthPath := "/sites/" + id + "/publications/" + pub + "/health"
			frozenHealth := request("GET", healthPath, "aeadmin", nil, nil)
			want(frozenHealth, 200, "")
			if frozenHealth.body["status"] != "healthy" {
				t.Fatalf("expected healthy active artifact: %s", frozenHealth.raw)
			}
			publicPath := "/public/sites/" + id + "/publication"
			frozenManifest := request("GET", publicPath, "", nil, nil)
			want(frozenManifest, 200, "")
			governancePath := "/documents/aedoc/governance"
			governance := request("GET", governancePath, "aeadmin", nil, nil)
			want(governance, 200, "")
			want(request("PUT", governancePath, "aeadmin", map[string]any{
				"ownerUserId": nil, "reviewDate": yesterday.Format(time.DateOnly),
				"expirationDate": yesterday.Format(time.DateOnly),
			}, map[string]string{"If-Match": governance.header.Get("ETag")}), 200, "")
			draftPath := "/documents/aedoc/draft?locale=en"
			draft := request("GET", draftPath, "aeadmin", nil, nil)
			want(draft, 200, "")
			body := draft.body["body"].(map[string]any)
			body["content"] = append(body["content"].([]any), map[string]any{
				"type": "documentRef", "id": "p8t006-reference",
				"attrs": map[string]any{"documentId": "p8t006-missing"},
			})
			want(request("PUT", draftPath, "aeadmin", map[string]any{
				"title": "Current draft guide", "audience": draft.body["audience"],
				"body": body, "expectedApprovedRevision": draft.body["approvedRevision"],
			}, map[string]string{"If-Match": draft.header.Get("ETag")}), 200, "")
			browserBaseline := state()
			for _, user := range []string{"aeadmin", "aeviewer"} {
				hash := sha256.Sum256([]byte(tokens[user]))
				exec(`INSERT INTO auth_sessions(id, organization_id, user_id, auth_method, token_hash, expires_at)
 VALUES ($1,'aeo',$2,'password',$3,clock_timestamp()+interval '1 hour')`,
					"analytics-"+user, user, hex.EncodeToString(hash[:]))
			}
			browserCtx, cancel := context.WithTimeout(ctx, time.Minute)
			defer cancel()
			cmd := osExec.CommandContext(browserCtx, "node", "docs/issues/evidence/P8-T005-ui-check.mjs")
			cmd.Dir = "../../.."
			cmd.Env = append(os.Environ(),
				"DOCFABRIC_GOVERNANCE_BROWSER=1",
				"DOCFABRIC_ANALYTICS_CORE="+server.URL,
				"DOCFABRIC_ANALYTICS_ADMIN_SESSION="+tokens["aeadmin"],
				"DOCFABRIC_ANALYTICS_VIEWER_SESSION="+tokens["aeviewer"],
				"DOCFABRIC_ANALYTICS_SITE="+id,
				"DOCFABRIC_ANALYTICS_EMPTY_SITE="+blank,
				"DOCFABRIC_ANALYTICS_START="+yesterday.Format(time.DateOnly),
				"DOCFABRIC_ANALYTICS_END="+today.Format(time.DateOnly),
			)
			output, err := cmd.CombinedOutput()
			t.Log(string(output))
			if err != nil {
				t.Fatalf("real Core browser check: %v", err)
			}
			gotHealth := request("GET", healthPath, "aeadmin", nil, nil)
			want(gotHealth, 200, "")
			gotManifest := request("GET", publicPath, "", nil, nil)
			want(gotManifest, 200, "")
			if !bytes.Equal(gotHealth.raw, frozenHealth.raw) || !bytes.Equal(gotManifest.raw, frozenManifest.raw) || browserBaseline != state() {
				t.Fatal("governance or analytics changed the frozen artifact, editorial or event state")
			}
			t.Log("PASS: current draft drift and governance markers leave the active artifact health, manifest bytes and published Analytics attribution intact; browser reads and canceled review made no business writes")
		}
	})

}
