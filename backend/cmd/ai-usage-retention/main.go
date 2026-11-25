// Command ai-usage-retention enforces the frozen 90-day retention window on
// ai_usage_events (ADR-059 D2). The Worker runs the same cleanup periodically;
// this command provides a repeatable manual entry point. --dry-run reports only
// and deletes nothing.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
)

func main() {
	dryRun := flag.Bool("dry-run", false, "report how many expired ai_usage_events rows would be deleted without deleting")
	flag.Parse()
	if flag.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "usage: ai-usage-retention [--dry-run]")
		os.Exit(1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		fmt.Fprintf(os.Stderr, "ai-usage-retention configuration error: %v\n", err)
		os.Exit(1)
	}
	defer pool.Close()

	now := time.Now().UTC()
	if *dryRun {
		report, err := ai.DryRunUsageRetention(ctx, pool, now)
		if err != nil {
			fmt.Fprintf(os.Stderr, "ai-usage-retention dry-run failed: %v\n", err)
			os.Exit(1)
		}
		printReport("dry-run", report)
		return
	}
	report, err := ai.PurgeExpiredUsageEvents(ctx, pool, now)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ai-usage-retention failed: %v\n", err)
		os.Exit(1)
	}
	printReport("retention", report)
}

func printReport(mode string, report ai.UsageRetentionReport) {
	fmt.Printf("ai-usage-retention: mode=%s skipped=%t cutoff=%s events_deleted=%d\n",
		mode,
		report.Skipped,
		report.Cutoff.Format(time.RFC3339),
		report.EventsDeleted,
	)
}
