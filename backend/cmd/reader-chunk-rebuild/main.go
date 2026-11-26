// Command reader-chunk-rebuild idempotently rebuilds one Site's
// docfabric_reader_chunks_v1 semantic vector slice from its exact serving
// Publication (P9-T007). When Embedding is unconfigured or the Site is not
// serving, stale chunks are removed cleanly and the command exits 0.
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
		fmt.Fprintln(os.Stderr, "usage: reader-chunk-rebuild --site <siteId>")
		os.Exit(1)
	}
	site := os.Args[2]
	cfg, err := worker.LoadConfig(os.LookupEnv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "reader-chunk-rebuild configuration error: %v\n", err)
		os.Exit(1)
	}
	logger := worker.NewLogger("error")
	pool, err := worker.NewPool(context.Background(), cfg)
	if err != nil {
		logger.Error("reader-chunk-rebuild exited with error", "error", err.Error())
		os.Exit(1)
	}
	defer pool.Close()
	engine, err := search.NewMeili(search.MeiliConfig{
		Endpoint: cfg.MeiliEndpoint,
		APIKey:   cfg.MeiliAPIKey,
	})
	if err != nil {
		logger.Error("reader-chunk-rebuild search engine configuration error", "error", err.Error())
		os.Exit(1)
	}
	chunkCfg := worker.ChunkProjectionConfig{
		EnvAI:        cfg.AI,
		SecretKey:    cfg.OIDCSecretKey,
		RetryBackoff: cfg.RetryBackoff,
		MaxAttempts:  cfg.MaxAttempts,
		PollInterval: cfg.PollInterval,
		Logger:       logger,
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	publication, written, deleted, skipped, err := worker.ReconcileReaderSiteChunks(ctx, pool, engine, chunkCfg, site)
	if err != nil {
		logger.Error("reader-chunk-rebuild failed", "site", site, "error", err.Error())
		os.Exit(1)
	}
	fmt.Printf("reader-chunk-rebuild %s: publication=%s written=%d deleted=%d skipped=%t\n",
		site, publication, len(written), len(deleted), skipped)
}
