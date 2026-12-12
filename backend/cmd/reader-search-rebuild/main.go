// Command reader-search-rebuild reprojects one Site's reader search index
// slice from the exact serving Publication (P4-T004). The isolation contract
// fixes the rebuild unit (siteId+publicationId) and its sources: the current
// head is re-read from the activation gate, then every indexed key of the Site
// without truth is deleted, so the index converges to the manifest exactly.
// Permissions are not consulted — the reader index carries no ACL.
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
	if len(os.Args) != 3 || os.Args[1] != "--site" || os.Args[2] == "" {
		fmt.Fprintln(os.Stderr, "usage: reader-search-rebuild --site <siteId>")
		os.Exit(1)
	}
	site := os.Args[2]
	cfg, err := worker.LoadConfig(os.LookupEnv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "reader-search-rebuild configuration error: %v\n", err)
		os.Exit(1)
	}
	logger := worker.NewLogger("error")
	pool, err := worker.NewPoolWithMaxConns(context.Background(), cfg, 4)
	if err != nil {
		logger.Error("reader-search-rebuild exited with error", "error", err.Error())
		os.Exit(1)
	}
	defer pool.Close()
	engine, err := search.NewMeili(search.MeiliConfig{
		Endpoint: cfg.MeiliEndpoint,
		APIKey:   cfg.MeiliAPIKey,
	})
	if err != nil {
		logger.Error("reader-search-rebuild search engine configuration error", "error", err.Error())
		os.Exit(1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	// Reconcile through short pool reads instead of holding one transaction
	// open across every Meilisearch batch.
	publication, written, deleted, err := search.ReconcileSite(ctx, pool, engine, site)
	if err != nil {
		logger.Error("reader-search-rebuild failed", "site", site, "error", err.Error())
		os.Exit(1)
	}
	fmt.Printf("reader-search-rebuild %s: publication=%s written=%d deleted=%d\n",
		site, publication, len(written), len(deleted))
}
