// Command search-metrics-purge enforces the frozen rule-10 raw search detail
// window (P4-T006/ADR-031): it deletes search_query_metrics rows older than 90
// days. P8-T004 adds long-term daily aggregates, so this legacy search-only
// command now aggregates search metrics before deleting; the official
// scheduled path is analytics-retention (which also purges PV/vote detail).
// The command is repeatable.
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

	"github.com/jacktea/DocFabric/backend/internal/analytics"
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
	now := time.Now()
	if !*dryRun {
		// Never delete a day's raw rows before its aggregate exists. Aggregate
		// first and fail closed if another retention run holds the lock.
		report, aerr := analytics.Aggregate(ctx, pool, now)
		if aerr != nil {
			fmt.Fprintf(os.Stderr, "search-metrics-purge aggregation failed: %v\n", aerr)
			os.Exit(1)
		}
		if report.Skipped {
			fmt.Fprintln(os.Stderr, "search-metrics-purge skipped: another analytics retention run holds the lock; retry")
			os.Exit(1)
		}
	}
	deleted, cutoff, err := search.PurgeSearchMetrics(ctx, pool, now, *dryRun)
	if err != nil {
		fmt.Fprintf(os.Stderr, "search-metrics-purge failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("search-metrics-purge: cutoff=%s deleted=%d dry_run=%t retention_days=%d\n",
		cutoff.Format(time.RFC3339), deleted, *dryRun, search.MetricRetentionDays)
}
