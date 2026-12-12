package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// TestP8T025PrimaryEntrypointTransactionIntegration proves a failed insert
// rolls back the earlier "clear previous primary" statement, so an operator
// never leaves the Site without a primary entrypoint.
func TestP8T025PrimaryEntrypointTransactionIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 against a disposable PostgreSQL")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		t.Fatal(err)
	}
	suffix := hex.EncodeToString(raw)
	org, user, project, site := "p8t025org"+suffix, "p8t025usr"+suffix, "p8t025prj"+suffix, "p8t025site"+suffix
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES($1,'P8 T025 Org')`, org)
	exec(`INSERT INTO users(id,display_name) VALUES($1,'P8 T025 Operator')`, user)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator')`, org, user)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,'P8 T025','en-US','v0')`, project, org)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'administrator')`, project, user)
	exec(`INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version) VALUES($1,$2,$3,'p8-t025',$4,'{"name":"P8 T025"}','s0')`, site, project, org, user)

	primaryOf := func() string {
		t.Helper()
		var host string
		err := pool.QueryRow(ctx, `SELECT host FROM site_entrypoints WHERE site_id=$1 AND state='active' AND is_primary=true`, site).Scan(&host)
		if err != nil {
			return ""
		}
		return host
	}

	if _, err := registerEntrypoint(ctx, pool, registerOptions{
		SiteID: site, Host: "old.example", Kind: "custom_domain", Scheme: "https",
		RendererURL: "https://renderer.example", Primary: true, Verify: true,
	}); err != nil {
		t.Fatal(err)
	}
	if got := primaryOf(); got != "old.example" {
		t.Fatalf("primary = %q, want old.example", got)
	}

	// An invalid kind violates site_entrypoints_kind_check after the old primary
	// was cleared in the same transaction; the rollback must restore it.
	if _, err := registerEntrypoint(ctx, pool, registerOptions{
		SiteID: site, Host: "new.invalid", Kind: "bogus", Scheme: "https",
		RendererURL: "https://renderer.example", Primary: true, Verify: true,
	}); err == nil {
		t.Fatal("expected the invalid kind insert to fail")
	}
	if got := primaryOf(); got != "old.example" {
		t.Fatalf("after failed insert primary = %q, want old.example preserved", got)
	}
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM site_entrypoints WHERE site_id=$1 AND state='active'`, site).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("active entrypoints after rollback = %d, want 1", count)
	}

	// A successful replacement clears the previous primary and records the new one.
	if _, err := registerEntrypoint(ctx, pool, registerOptions{
		SiteID: site, Host: "new.example", Kind: "custom_domain", Scheme: "https",
		RendererURL: "https://renderer.example", Primary: true, Verify: true,
	}); err != nil {
		t.Fatal(err)
	}
	if got := primaryOf(); got != "new.example" {
		t.Fatalf("primary = %q, want new.example", got)
	}
}
