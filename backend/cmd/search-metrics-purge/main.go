// Command search-metrics-purge enforces the frozen rule-10 raw detail
// retention window (P4-T006/ADR-031): it deletes search_query_metrics rows
// older than 90 days. Aggregation and scheduling belong to Phase 8; this
// command is the executable retention primitive, safe to rerun.
//
// Exit codes: 0 on success; 1 on configuration, database or argument failure.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/search"
)

func main() {
	dryRun := flag.Bool("dry-run", false, "report rows outside the window without deleting them")
	flag.Parse()
	if flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "usage: search-metrics-purge [--dry-run]")
		os.Exit(1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	// The pool reads the standard libpq environment, like the server and
	// worker; no secret is duplicated here.
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		fmt.Fprintf(os.Stderr, "search-metrics-purge configuration error: %v\n", err)
		os.Exit(1)
	}
	defer pool.Close()
	deleted, cutoff, err := search.PurgeSearchMetrics(ctx, pool, time.Now(), *dryRun)
	if err != nil {
		fmt.Fprintf(os.Stderr, "search-metrics-purge failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("search-metrics-purge: cutoff=%s deleted=%d dry_run=%t retention_days=%d\n",
		cutoff.Format(time.RFC3339), deleted, *dryRun, search.MetricRetentionDays)
}
