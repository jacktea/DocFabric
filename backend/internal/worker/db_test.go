package worker

// Real-database outbox tests. They run only when DOCFABRIC_WORKER_DB_TEST=1
// is set together with the standard libpq environment (PGHOST/PGPORT/
// PGUSER/PGDATABASE/...) and the database has the full migration set
// applied; `pnpm worker:smoke` does exactly that against a disposable
// container. Without the flag they skip: a skipped run proves nothing and
// plain `pnpm test` must not need Docker.

import (
	"context"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func requireDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	if os.Getenv("DOCFABRIC_WORKER_DB_TEST") != "1" {
		t.Skip("set DOCFABRIC_WORKER_DB_TEST=1 with libpq env and applied migrations to run real-database outbox tests")
	}
	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatalf("parse libpq environment: %v", err)
	}
	poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-worker-test"
	poolConfig.MaxConns = 4
	pool, err := pgxpool.NewWithConfig(context.Background(), poolConfig)
	if err != nil {
		t.Fatalf("create pool: %v", err)
	}
	t.Cleanup(pool.Close)
	var lastError int
	err = pool.QueryRow(context.Background(), `
SELECT count(*) FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'outbox_events' AND column_name = 'last_error'`).
		Scan(&lastError)
	if err != nil {
		t.Fatalf("inspect schema (are all migrations applied?): %v", err)
	}
	if lastError != 1 {
		t.Fatalf("outbox_events.last_error missing — apply the full migration set first")
	}
	return pool
}

// seed inserts one organization/project pair and events into outbox_events,
// returning nothing; distinct prefixes keep tests isolated in one database.
func seed(t *testing.T, pool *pgxpool.Pool, prefix string, eventTypes ...string) {
	t.Helper()
	ctx := context.Background()
	if _, err := pool.Exec(ctx,
		`INSERT INTO organizations (id, name) VALUES ($1, $2)`, prefix, prefix); err != nil {
		t.Fatalf("seed organization: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version)
VALUES ($1, $2, $3, 'en', 'seed')`, prefix, prefix, prefix); err != nil {
		t.Fatalf("seed project: %v", err)
	}
	t.Cleanup(func() {
		pool.Exec(ctx, `DELETE FROM outbox_events WHERE project_id = $1`, prefix)
		pool.Exec(ctx, `DELETE FROM projects WHERE id = $1`, prefix)
		pool.Exec(ctx, `DELETE FROM organizations WHERE id = $1`, prefix)
	})
	for i, eventType := range eventTypes {
		id := fmt.Sprintf("%s-evt-%02d", prefix, i+1)
		payload := fmt.Sprintf(`{"seed":%q,"seq":%d}`, prefix, i+1)
		if _, err := pool.Exec(ctx,
			`INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload)
VALUES ($1, $2, $3, $2, $4::jsonb)`, id, prefix, eventType, payload); err != nil {
			t.Fatalf("seed event %s: %v", id, err)
		}
	}
}

// row reads one outbox_events row's scheduling state.
func row(t *testing.T, pool *pgxpool.Pool, id string) (processed bool, attempts int, lastError *string) {
	t.Helper()
	err := pool.QueryRow(context.Background(),
		`SELECT processed_at IS NOT NULL, attempts, last_error FROM outbox_events WHERE id = $1`, id).
		Scan(&processed, &attempts, &lastError)
	if err != nil {
		t.Fatalf("read event %s: %v", id, err)
	}
	return processed, attempts, lastError
}

func testConfig() Config {
	return Config{
		PollInterval: 5 * time.Millisecond,
		MaxAttempts:  3,
		RetryBackoff: 20 * time.Millisecond,
		ShutdownWait: time.Second,
		LogLevel:     "error",
		DatabaseHost: "test",
		DatabasePort: "5432",
		DatabaseUser: "test",
		DatabaseName: "test",
	}
}

func TestProcessOneClaimsAndRecordsSuccess(t *testing.T) {
	pool := requireDatabase(t)
	seed(t, pool, "t15ok", "test.succeed")
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		"test.succeed": func(_ context.Context, _ Event) error { return nil },
	})
	claimed, err := w.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	processed, attempts, lastError := row(t, pool, "t15ok-evt-01")
	if !processed || attempts != 0 || lastError != nil {
		t.Fatalf("success not recorded: processed=%v attempts=%d lastError=%v", processed, attempts, lastError)
	}
	// The queue is empty now: the next iteration reports no work.
	if claimed, err := w.ProcessOne(context.Background()); claimed || err != nil {
		t.Fatalf("empty queue must claim nothing: claimed=%v err=%v", claimed, err)
	}
}

func TestProcessOneRetriesWithBackoffThenSucceeds(t *testing.T) {
	pool := requireDatabase(t)
	seed(t, pool, "t15rty", "test.flaky")
	calls := 0
	cfg := testConfig()
	// Give the retry deadline enough headroom that the "not claimable yet"
	// assertion is not a scheduler-speed race on a loaded CI host.
	cfg.RetryBackoff = 200 * time.Millisecond
	w := New(pool, cfg, NewLogger("error"), map[string]Handler{
		"test.flaky": func(_ context.Context, _ Event) error {
			calls++
			if calls == 1 {
				return fmt.Errorf("transient index failure")
			}
			return nil
		},
	})
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("first attempt failed: claimed=%v err=%v", claimed, err)
	}
	processed, attempts, lastError := row(t, pool, "t15rty-evt-01")
	if processed || attempts != 1 || lastError == nil || *lastError != "transient index failure" {
		t.Fatalf("failure not recorded: processed=%v attempts=%d lastError=%v", processed, attempts, lastError)
	}
	// The retry deadline is in the future: nothing is claimable yet.
	if claimed, _ := w.ProcessOne(context.Background()); claimed {
		t.Fatalf("event claimed before its retry deadline")
	}
	time.Sleep(250 * time.Millisecond)
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("retry attempt failed: claimed=%v err=%v", claimed, err)
	}
	processed, attempts, lastError = row(t, pool, "t15rty-evt-01")
	if !processed || attempts != 1 || lastError != nil {
		t.Fatalf("retry success not recorded: processed=%v attempts=%d lastError=%v", processed, attempts, lastError)
	}
}

func TestProcessOneDeadLettersAfterMaxAttempts(t *testing.T) {
	pool := requireDatabase(t)
	seed(t, pool, "t15ded", "test.broken")
	cfg := testConfig()
	cfg.MaxAttempts = 2
	w := New(pool, cfg, NewLogger("error"), map[string]Handler{
		"test.broken": func(_ context.Context, _ Event) error { return fmt.Errorf("always fails") },
	})
	for attempt := 1; attempt <= cfg.MaxAttempts; attempt++ {
		if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
			t.Fatalf("attempt %d failed: claimed=%v err=%v", attempt, claimed, err)
		}
		time.Sleep(25 * time.Millisecond) // pass the retry deadline
	}
	processed, attempts, lastError := row(t, pool, "t15ded-evt-01")
	if processed || attempts != cfg.MaxAttempts || lastError == nil {
		t.Fatalf("dead letter state wrong: processed=%v attempts=%d lastError=%v", processed, attempts, lastError)
	}
	// Attempts reached the cap: the event is no longer claimable, so the
	// dead letter stays in place instead of looping forever.
	if claimed, _ := w.ProcessOne(context.Background()); claimed {
		t.Fatalf("dead-lettered event claimed again")
	}
}

func TestConcurrentWorkersClaimEachEventExactlyOnce(t *testing.T) {
	pool := requireDatabase(t)
	const events = 12
	types := make([]string, events)
	for i := range types {
		types[i] = "test.shared"
	}
	seed(t, pool, "t15cc", types...)

	var mu sync.Mutex
	processed := map[string]int{}
	handler := func(_ context.Context, event Event) error {
		mu.Lock()
		defer mu.Unlock()
		processed[event.ID]++
		return nil
	}
	// Two independent pools mirror two worker processes racing on one queue.
	workers := make([]*Worker, 2)
	for i := range workers {
		poolConfig, err := pgxpool.ParseConfig("")
		if err != nil {
			t.Fatalf("parse libpq environment: %v", err)
		}
		poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-worker-test"
		poolConfig.MaxConns = 2
		second, err := pgxpool.NewWithConfig(context.Background(), poolConfig)
		if err != nil {
			t.Fatalf("create competing pool: %v", err)
		}
		t.Cleanup(second.Close)
		workers[i] = New(second, testConfig(), NewLogger("error"),
			map[string]Handler{"test.shared": handler})
	}

	var wg sync.WaitGroup
	for _, w := range workers {
		wg.Add(1)
		go func(w *Worker) {
			defer wg.Done()
			for {
				claimed, err := w.ProcessOne(context.Background())
				if err != nil {
					t.Errorf("concurrent claim failed: %v", err)
					return
				}
				if !claimed {
					return
				}
			}
		}(w)
	}
	wg.Wait()

	if len(processed) != events {
		t.Fatalf("processed %d distinct events, want %d", len(processed), events)
	}
	for i := 1; i <= events; i++ {
		id := fmt.Sprintf("t15cc-evt-%02d", i)
		if processed[id] != 1 {
			t.Fatalf("event %s processed %d times, want exactly 1 (FOR UPDATE SKIP LOCKED boundary)",
				id, processed[id])
		}
		processedFlag, attempts, _ := row(t, pool, id)
		if !processedFlag || attempts != 0 {
			t.Fatalf("event %s final state wrong: processed=%v attempts=%d", id, processedFlag, attempts)
		}
	}
}
