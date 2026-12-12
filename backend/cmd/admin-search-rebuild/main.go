// Command admin-search-rebuild reprojects one project's admin search index
// slice from the frozen Core truth tables (P4-T002). The isolation contract
// fixes the rebuild unit (projectId) and its sources; permissions are not
// consulted because they are query-time state, never projection content.
// Written keys come from current truth; indexed keys without truth are
// deleted, so the index converges to the truth tables exactly.
//
// Exit codes: 0 on success; 1 on configuration, database or engine failure.
package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func main() {
	if len(os.Args) != 3 || os.Args[1] != "--project" || os.Args[2] == "" {
		fmt.Fprintln(os.Stderr, "usage: admin-search-rebuild --project <projectId>")
		os.Exit(1)
	}
	project := os.Args[2]
	cfg, err := worker.LoadConfig(os.LookupEnv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "admin-search-rebuild configuration error: %v\n", err)
		os.Exit(1)
	}
	logger := worker.NewLogger("error")
	pool, err := worker.NewPoolWithMaxConns(context.Background(), cfg, 4)
	if err != nil {
		logger.Error("admin-search-rebuild exited with error", "error", err.Error())
		os.Exit(1)
	}
	defer pool.Close()
	engine, err := search.NewMeili(search.MeiliConfig{
		Endpoint: cfg.MeiliEndpoint,
		APIKey:   cfg.MeiliAPIKey,
	})
	if err != nil {
		logger.Error("admin-search-rebuild search engine configuration error", "error", err.Error())
		os.Exit(1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	// No long-lived transaction: truth reads use short pool queries while the
	// (possibly slow) Meilisearch writes run between them. The rebuild is
	// idempotent, so a concurrent mutation converges on the next run.
	written, deleted, err := search.ReconcileProject(ctx, pool, engine, project)
	if err != nil {
		logger.Error("admin-search-rebuild failed", "project", project, "error", err.Error())
		os.Exit(1)
	}
	fmt.Printf("admin-search-rebuild %s: written=%d deleted=%d\n", project, len(written), len(deleted))
}
