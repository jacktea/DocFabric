// Command analytics-retention runs the P8-T004 retention transaction
// (ADR-047): aggregate every raw analytics day into the long-term daily tables
// and then delete raw detail older than the frozen 90-day boundary. The
// Worker schedules the same function; this command is the repeatable manual
// entry point. --dry-run reports only and writes/deletes nothing.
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
)

func main() {
	dryRun := flag.Bool("dry-run", false, "report what would be aggregated/deleted without writing or deleting")
	flag.Parse()
	if flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "usage: analytics-retention [--dry-run]")
		os.Exit(1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	// The pool reads the standard libpq environment, like the server and
	// worker; no secret is duplicated here.
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		fmt.Fprintf(os.Stderr, "analytics-retention configuration error: %v\n", err)
		os.Exit(1)
	}
	defer pool.Close()
	now := time.Now().UTC()
	if *dryRun {
		report, err := analytics.DryRunRetention(ctx, pool, now)
		if err != nil {
			fmt.Fprintf(os.Stderr, "analytics-retention dry-run failed: %v\n", err)
			os.Exit(1)
		}
		printReport("dry-run", report)
		return
	}
	report, err := analytics.Retention(ctx, pool, now)
	if err != nil {
		fmt.Fprintf(os.Stderr, "analytics-retention failed: %v\n", err)
		os.Exit(1)
	}
	printReport("retention", report)
}

func printReport(mode string, report analytics.RetentionReport) {
	fmt.Printf("analytics-retention: mode=%s skipped=%t cutoff=%s days=%d page_view_days=%d visitor_days=%d feedback_days=%d search_days=%d page_views_deleted=%d feedback_votes_deleted=%d search_metrics_deleted=%d\n",
		mode,
		report.Skipped,
		report.Cutoff.Format(time.RFC3339),
		report.Days,
		report.PageViewDays,
		report.VisitorDays,
		report.FeedbackDays,
		report.SearchDays,
		report.PageViewsDeleted,
		report.FeedbackVotesDeleted,
		report.SearchMetricsDeleted,
	)
}
