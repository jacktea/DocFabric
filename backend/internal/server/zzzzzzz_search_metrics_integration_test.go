package server

// P4-T006: real PostgreSQL coverage of the search metric recorders
// (ADR-031). The suite proves the honest 200-only write rule that holds
// without a search engine: an authorized search whose permission-trimmed
// scope is empty records one zero-result row, while a filter-only browse,
// a denial, a malformed request and an unavailable engine write nothing. It
// also proves the 90-day purge boundary and the generated zero_result flag.
// Reader 200 metrics (site+publication head) were proven by
// reader-search-query-core.mjs with a real Meilisearch (archived in tag
// archive/v1.1-legacy-docs).
import (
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

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

func TestSearchMetricsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL and HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	token := func(label string) string {
		value := strings.Repeat("s", 8) + "-" + label + "-token-value-0001"
		sum := sha256.Sum256([]byte(value))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at)
VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(sum[:]), label)
		return value
	}
	exec(`INSERT INTO organizations(id,name) VALUES('smo-metrics','SearchMetrics');
INSERT INTO users(id,display_name) VALUES('smu-admin','Admin'),('smu-viewer','Viewer'),('smu-outsider','Outsider');
INSERT INTO organization_memberships VALUES('smo-metrics','smu-admin','administrator'),('smo-metrics','smu-viewer','viewer'),('smo-metrics','smu-outsider','viewer');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('smp-metrics','smo-metrics','SearchMetrics','en','smm0');
INSERT INTO project_memberships VALUES('smp-metrics','smu-admin','administrator'),('smp-metrics','smu-viewer','viewer');
INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('sms-restricted','smp-metrics','Restricted','restricted');`)
	viewerToken := token("smu-viewer")
	adminToken := token("smu-admin")
	outsiderToken := token("smu-outsider")
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()

	type answer struct {
		status int
		body   map[string]any
	}
	call := func(token, path string) answer {
		t.Helper()
		request, e := http.NewRequest(http.MethodGet, server.URL+"/api/v1"+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		response, e := http.DefaultClient.Do(request)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, e := io.ReadAll(response.Body)
		if e != nil {
			t.Fatal(e)
		}
		body := map[string]any{}
		_ = json.Unmarshal(raw, &body)
		return answer{status: response.StatusCode, body: body}
	}
	count := func(where string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, "SELECT count(*) FROM search_query_metrics WHERE "+where, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}

	// A viewer with no accessible Space still gets an authorized 200 with an
	// empty result set: that is a real zero-result search, not a denial.
	got := call(viewerToken, "/projects/smp-metrics/search?q=needle")
	if got.status != 200 || got.body["total"] != float64(0) {
		t.Fatalf("empty-scope search = %d %v, want 200 total 0", got.status, got.body)
	}
	if n := count("surface='admin' AND project_id=$1 AND query_text='needle'", "smp-metrics"); n != 1 {
		t.Fatalf("empty-scope search metric rows = %d, want 1", n)
	}
	var resultTotal int
	var zero bool
	if e := pool.QueryRow(ctx, `SELECT result_total, zero_result FROM search_query_metrics
WHERE surface='admin' AND project_id='smp-metrics' AND query_text='needle'`).Scan(&resultTotal, &zero); e != nil {
		t.Fatal(e)
	}
	if resultTotal != 0 || !zero {
		t.Fatalf("recorded total/zero = %d/%v, want 0/true", resultTotal, zero)
	}

	// A filter-only browse has no search term: 200, but no new detail row.
	before := count("surface='admin' AND project_id=$1", "smp-metrics")
	if got := call(viewerToken, "/projects/smp-metrics/search?limit=5"); got.status != 200 {
		t.Fatalf("browse = %d %v", got.status, got.body)
	}
	if after := count("surface='admin' AND project_id=$1", "smp-metrics"); after != before {
		t.Fatalf("browse wrote %d metric rows, want 0", after-before)
	}

	// Invalid input and denial write nothing: refusal is not a search.
	if got := call(viewerToken, "/projects/smp-metrics/search?q=needle&limit=0"); got.status != 422 {
		t.Fatalf("invalid limit = %d %v", got.status, got.body)
	}
	if got := call(outsiderToken, "/projects/smp-metrics/search?q=needle"); got.status != 404 {
		t.Fatalf("outsider = %d %v", got.status, got.body)
	}
	if after := count("surface='admin' AND project_id=$1", "smp-metrics"); after != before {
		t.Fatalf("denied/invalid requests wrote %d metric rows, want 0", after-before)
	}

	// An administrator reaches the engine step; without a configured engine
	// the answer is an honest 503 and nothing is recorded.
	if got := call(adminToken, "/projects/smp-metrics/search?q=needle"); got.status != 503 {
		t.Fatalf("engine-absent search = %d %v, want 503", got.status, got.body)
	}
	if after := count("surface='admin' AND project_id=$1", "smp-metrics"); after != before {
		t.Fatalf("503 wrote %d metric rows, want 0", after-before)
	}

	// The anonymous reader unknown-Site denial writes no reader detail.
	if got := call("", "/public/sites/sm-unknown/search?q=needle"); got.status != 404 {
		t.Fatalf("unknown reader site = %d %v, want 404", got.status, got.body)
	}
	if n := count("surface='reader' AND site_id=$1", "sm-unknown"); n != 0 {
		t.Fatalf("reader denial wrote %d metric rows, want 0", n)
	}

	// The 90-day window is exclusive: 91 days goes, 89 days and one hour stay.
	exec(`INSERT INTO search_query_metrics(surface,project_id,query_text,result_total,occurred_at)
VALUES('admin','smp-purge','old-91',0,now()-interval '91 days'),
      ('admin','smp-purge','old-100',7,now()-interval '100 days'),
      ('admin','smp-purge','fresh-89',0,now()-interval '89 days'),
      ('admin','smp-purge','fresh-1h',7,now()-interval '1 hour')`)
	if n := count("project_id=$1", "smp-purge"); n != 4 {
		t.Fatalf("purge fixture rows = %d, want 4", n)
	}
	dryDeleted, cutoff, e := search.PurgeSearchMetrics(ctx, pool, time.Now(), true)
	if e != nil {
		t.Fatal(e)
	}
	if dryDeleted < 2 || count("project_id=$1", "smp-purge") != 4 {
		t.Fatalf("dry-run deleted=%d rows=%d, want >=2 untouched rows", dryDeleted, count("project_id=$1", "smp-purge"))
	}
	_ = cutoff
	deleted, _, e := search.PurgeSearchMetrics(ctx, pool, time.Now(), false)
	if e != nil {
		t.Fatal(e)
	}
	if deleted < 2 {
		t.Fatalf("purged %d rows, want at least the two 91+ day rows", deleted)
	}
	if n := count("project_id=$1", "smp-purge"); n != 2 {
		t.Fatalf("retained rows = %d, want 2 inside the window", n)
	}
	for _, query := range []string{"fresh-89", "fresh-1h"} {
		if n := count("project_id=$1 AND query_text=$2", "smp-purge", query); n != 1 {
			t.Fatalf("fresh row %q retained %d times, want 1", query, n)
		}
	}
	// The generated flag never disagrees with the recorded total.
	for _, query := range []string{"fresh-89", "fresh-1h"} {
		var zero bool
		if e := pool.QueryRow(ctx, `SELECT zero_result FROM search_query_metrics
WHERE project_id='smp-purge' AND query_text=$1`, query).Scan(&zero); e != nil {
			t.Fatal(e)
		}
		want := query == "fresh-89"
		if zero != want {
			t.Fatalf("zero_result(%q) = %v, want %v", query, zero, want)
		}
	}
}
