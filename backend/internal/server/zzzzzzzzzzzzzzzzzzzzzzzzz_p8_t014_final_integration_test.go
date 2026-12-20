package server

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// TestP8T014FinalIntegration runs last by file name over the shared
// integration database: after every other suite exercised lists, writes and
// deletions, none of the 17 retired snapshot tables may hold a row.
func TestP8T014FinalIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if len(retiredSnapshotTables) != 17 {
		t.Fatalf("expected the 17 retired snapshot tables, got %d", len(retiredSnapshotTables))
	}
	for _, table := range retiredSnapshotTables {
		var dropped bool
		if err := pool.QueryRow(ctx, "SELECT to_regclass('public."+table+"') IS NULL").Scan(&dropped); err != nil {
			t.Fatalf("check %s: %v", table, err)
		}
		if !dropped {
			t.Fatalf("retired snapshot table %s still exists after migration 0017", table)
		}
	}
}
