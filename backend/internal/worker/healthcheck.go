// Container health probe for the outbox worker (P3-T029 / ADR-054).
//
// The worker exposes no HTTP port by design, and the published image is
// distroless (no shell, no pg_isready). `docfabric-worker healthcheck` opens
// the same pool the worker uses and pings PostgreSQL, which is the worker's
// only hard dependency for claiming events; Meilisearch and object-storage
// failures surface as retried events instead of a startup failure.
package worker

import (
	"context"
	"fmt"
	"os"
	"time"
)

const healthcheckTimeout = 5 * time.Second

// HealthcheckCommand validates configuration and database connectivity and
// returns the process exit code. Diagnostics go to stderr only.
func HealthcheckCommand(getenv func(string) (string, bool)) int {
	cfg, err := LoadConfig(getenv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "worker healthcheck: %v\n", err)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), healthcheckTimeout)
	defer cancel()
	pool, err := NewPoolWithMaxConns(ctx, cfg, 1)
	if err != nil {
		fmt.Fprintf(os.Stderr, "worker healthcheck: %v\n", err)
		return 1
	}
	pool.Close()
	return 0
}
