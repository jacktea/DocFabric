// Command admin-chunk-rebuild idempotently rebuilds one Project's
// docfabric_admin_chunks_v1 semantic vector slice (P9-T007). When Embedding is
// not configured for the owning organization, any stale chunks for the project
// are cleaned up and the command exits 0 cleanly.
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
		fmt.Fprintln(os.Stderr, "usage: admin-chunk-rebuild --project <projectId>")
		os.Exit(1)
	}
	project := os.Args[2]
	cfg, err := worker.LoadConfig(os.LookupEnv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "admin-chunk-rebuild configuration error: %v\n", err)
		os.Exit(1)
	}
	logger := worker.NewLogger("error")
	pool, err := worker.NewPool(context.Background(), cfg)
	if err != nil {
		logger.Error("admin-chunk-rebuild exited with error", "error", err.Error())
		os.Exit(1)
	}
	defer pool.Close()
	engine, err := search.NewMeili(search.MeiliConfig{
		Endpoint: cfg.MeiliEndpoint,
		APIKey:   cfg.MeiliAPIKey,
	})
	if err != nil {
		logger.Error("admin-chunk-rebuild search engine configuration error", "error", err.Error())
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
	written, deleted, skipped, err := worker.ReconcileAdminProjectChunks(ctx, pool, engine, chunkCfg, project)
	if err != nil {
		logger.Error("admin-chunk-rebuild failed", "project", project, "error", err.Error())
		os.Exit(1)
	}
	fmt.Printf("admin-chunk-rebuild %s: written=%d deleted=%d skipped=%t\n", project, len(written), len(deleted), skipped)
}
