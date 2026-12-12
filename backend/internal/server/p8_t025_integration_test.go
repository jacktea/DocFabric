package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
)

type p8t025SQLRecorder struct {
	mu   sync.Mutex
	sqls []string
}

func (r *p8t025SQLRecorder) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	r.mu.Lock()
	r.sqls = append(r.sqls, data.SQL)
	r.mu.Unlock()
	return ctx
}

func (r *p8t025SQLRecorder) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func (r *p8t025SQLRecorder) reset() {
	r.mu.Lock()
	r.sqls = nil
	r.mu.Unlock()
}

func (r *p8t025SQLRecorder) contains(fragment string) (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, sql := range r.sqls {
		if strings.Contains(sql, fragment) {
			return sql, true
		}
	}
	return "", false
}

func (r *p8t025SQLRecorder) all() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.sqls...)
}

func p8t025Fixture(t *testing.T, pool *pgxpool.Pool) (org, project, site string) {
	t.Helper()
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		t.Fatal(err)
	}
	suffix := hex.EncodeToString(raw)
	org, user, project, site := "p8t025org"+suffix, "p8t025usr"+suffix, "p8t025prj"+suffix, "p8t025site"+suffix
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES($1,'P8 T025 Org')`, org)
	exec(`INSERT INTO users(id,display_name) VALUES($1,'P8 T025 User')`, user)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator')`, org, user)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,'P8 T025','en-US','v0')`, project, org)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'administrator')`, project, user)
	exec(`INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version) VALUES($1,$2,$3,'p8-t025',$4,'{"name":"P8 T025"}','s0')`, site, project, org, user)
	// The shared integration database is also used by suites that count global
	// publication/event rows, so this fixture owns and removes every row it
	// creates before the next test starts.
	t.Cleanup(func() {
		ctx := context.Background()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Logf("cleanup begin: %v", err)
			return
		}
		defer func() { _ = tx.Rollback(ctx) }()
		// Retention and last-administrator triggers are invariants for product
		// writes, not for removing a test fixture; bypass them only inside this
		// cleanup transaction.
		if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
			t.Logf("cleanup replica mode: %v", err)
			return
		}
		for _, cleanup := range []struct {
			sql string
			arg string
		}{
			{`DELETE FROM outbox_events WHERE project_id=$1`, project},
			{`DELETE FROM core_change_audit WHERE project_id=$1`, project},
			{`DELETE FROM site_activation_heads WHERE site_id=$1`, site},
			{`UPDATE sites SET current_publication_id=NULL WHERE id=$1`, site},
			{`DELETE FROM publication_build_artifacts WHERE build_id IN (SELECT id FROM publication_builds WHERE site_id=$1)`, site},
			{`DELETE FROM publication_builds WHERE site_id=$1`, site},
			{`DELETE FROM publications WHERE site_id=$1`, site},
			{`DELETE FROM site_entrypoints WHERE site_id=$1`, site},
			{`DELETE FROM sites WHERE id=$1`, site},
			{`DELETE FROM project_memberships WHERE project_id=$1`, project},
			{`DELETE FROM projects WHERE id=$1`, project},
			{`DELETE FROM organization_memberships WHERE organization_id=$1`, org},
			{`DELETE FROM organizations WHERE id=$1`, org},
			{`DELETE FROM users WHERE id=$1`, user},
		} {
			if _, err := tx.Exec(ctx, cleanup.sql, cleanup.arg); err != nil {
				t.Logf("cleanup %s: %v", cleanup.sql, err)
			}
		}
		if err := tx.Commit(ctx); err != nil {
			t.Logf("cleanup commit: %v", err)
		}
	})
	return org, project, site
}

// TestP8T025PublicReaderCookieSkipsAuthLookupIntegration pins the fix for
// publication_private.go: a public-mode reader request that merely carries an
// admin console cookie must not run a credential/session query with FOR SHARE.
func TestP8T025PublicReaderCookieSkipsAuthLookupIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for disposable PostgreSQL and HTTP")
	}
	ctx := context.Background()
	recorder := &p8t025SQLRecorder{}
	cfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.Tracer = recorder
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	_, _, site := p8t025Fixture(t, pool)
	srv := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer srv.Close()

	recorder.reset()
	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/public/sites/"+site+"/publication", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: "docfabric_session", Value: strings.Repeat("a", 43)})
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	if sql, found := recorder.contains("FOR SHARE"); found {
		t.Fatalf("public reader GET issued a locking credential query: %s", sql)
	}
	for _, fragment := range []string{"auth_sessions", "identity_credentials"} {
		if sql, found := recorder.contains(fragment); found {
			t.Fatalf("public reader GET queried %s: %s", fragment, sql)
		}
	}
	// The fixture Site has no activation head, so the anonymous answer is 404.
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("status = %d, want 404; queries=%v", resp.StatusCode, recorder.all())
	}
}

// TestP8T025CorruptedActivationManifestReturns503Integration proves an unreadable
// stored manifest is an integrity 503, never an anonymous 404.
func TestP8T025CorruptedActivationManifestReturns503Integration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for disposable PostgreSQL and HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	_, project, site := p8t025Fixture(t, pool)
	publication, build := "p8t025pub"+site[len(site)-8:], "p8t025bld"+site[len(site)-8:]
	var owner string
	if err := pool.QueryRow(ctx, `SELECT owner_user_id FROM sites WHERE id=$1`, site).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	// Raw fixture rows bypass the state-machine triggers (the build must otherwise
	// start queued and cannot jump to succeeded); the row shapes still satisfy
	// every CHECK constraint. The fixture cleanup removes them afterwards.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,snapshot_no,metadata_version)
 VALUES($1,$2,$3,'{"site":{"access":{"mode":5}}}','{}','{}',$4,1,'p0')`, publication, site, project, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,build_no,state,metadata_version)
 VALUES($1,$2,$3,$4,$5,1,'succeeded','b0')`, build, publication, site, project, owner); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES($1,$2,'h0')`, site, build); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `UPDATE sites SET current_publication_id=$2 WHERE id=$1`, site, publication); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer srv.Close()
	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/public/sites/"+site+"/publication", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503 for a corrupted manifest", resp.StatusCode)
	}
}
