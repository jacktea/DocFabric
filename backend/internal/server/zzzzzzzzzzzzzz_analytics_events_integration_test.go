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
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/core"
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
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
  ('aedoc','en',1,'aew1','Analytics guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"aep1","content":[{"type":"text","text":"analytics body"}]}]}');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
  ('aedoc','en','aewc1','Analytics guide','Public','[]','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"aep1","content":[{"type":"text","text":"analytics body"}]}]}');
 UPDATE document_variants SET editorial_state='approved', approved_revision=1 WHERE document_id='aedoc' AND locale='en';`)
	tokens := map[string]string{}
	for _, user := range []string{"aeadmin", "aeeditor", "aeviewer", "aeoutsider", "aecross"} {
		token := "analytics-" + user + strings.Repeat("y", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(hash[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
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
		updated := request("PUT", "/sites/"+site+"/sources", "aeadmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "aespace", "collectionId": nil}}}, map[string]string{"If-Match": source.header.Get("ETag")})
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
		now := time.Now().UTC()
		cutoff := now.AddDate(0, 0, -analytics.RetentionDays)
		cutoffDay := cutoff.Format(time.DateOnly)
		// Search raw detail: admin and reader surfaces stay separate.
		exec(`INSERT INTO search_query_metrics(surface,project_id,query_text,result_total,occurred_at) VALUES
 ('admin','aep','ae-zero',0,$1),('admin','aep','ae-hit',5,$1)`, now)
		exec(`INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,result_total,occurred_at) VALUES
 ('reader',$1,$2,'ae-reader-zero',0,$3)`, site, publication, now)
		// Raw detail at the frozen 90-day boundary: 91/100 days go, 89 days and
		// one hour inside stay. The cutoff day deliberately straddles the exact
		// boundary so a second run must not recompute a partially purged day.
		insertView := func(at time.Time, label string) {
			exec(`INSERT INTO analytics_page_views(site_id,publication_id,route,visitor_day_key,occurred_at)
VALUES($1,$2,$3,$4,$5)`, site, publication, "/en/v1/retention", analytics.VisitorDayKey(site, at, "retention-"+label+strings.Repeat("z", 20)), at)
		}
		insertView(now.AddDate(0, 0, -91), "91")
		insertView(now.AddDate(0, 0, -100), "100")
		insertView(now.AddDate(0, 0, -89), "89")
		insertView(cutoff.Add(-time.Hour), "cutoff-before")
		insertView(cutoff.Add(time.Hour), "cutoff-after")
		insertVote := func(at time.Time) {
			exec(`INSERT INTO analytics_feedback_votes(site_id,publication_id,route,visitor_day_key,helpful,created_at,updated_at)
VALUES($1,$2,$3,$4,true,$5,$5)`, site, publication, "/en/v1/retention", analytics.VisitorDayKey(site, at, "vote-retention"+strings.Repeat("z", 20)), at)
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
		if got := scalar(`SELECT searches::text||'/'||zero_results::text FROM analytics_daily_searches WHERE surface='admin' AND project_id='aep' AND day=current_date`); got != "2/1" {
			t.Fatalf("admin search aggregate = %s, want 2/1", got)
		}
		if got := scalar(`SELECT searches::text||'/'||zero_results::text FROM analytics_daily_searches WHERE surface='reader' AND site_id=$1 AND publication_id=$2 AND day=current_date`, site, publication); got != "1/1" {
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
}
