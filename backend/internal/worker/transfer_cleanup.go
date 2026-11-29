package worker

// P2-T106 (ADR-061 D2): 24-hour artifact retention. Core records expires_at
// when it queues a job; this sweep deletes the RustFS object of every
// succeeded/expired job whose deadline passed and marks the row expired.
//
// The pattern follows asset_cleanup.go: separate claim/step transactions, an
// advisory-free FOR UPDATE SKIP LOCKED selection, a bounded per-step batch and
// idempotent object deletion (a missing object is not an error).

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

const (
	// DefaultTransferCleanupInterval is how often the retention sweep runs. The
	// first run happens immediately at startup.
	DefaultTransferCleanupInterval = 15 * time.Minute
	// transferCleanupBatch bounds one step so a large backlog cannot hold a
	// long transaction or a long storage call window.
	transferCleanupBatch = 50
	// transferCleanupStorageTimeout bounds one object deletion.
	transferCleanupStorageTimeout = 5 * time.Second
)

// RunTransferCleanup sweeps expired export artifacts until ctx ends.
func RunTransferCleanup(ctx context.Context, pool Pool, store TransferStorage, logger *slog.Logger, interval time.Duration) {
	if interval <= 0 {
		interval = DefaultTransferCleanupInterval
	}
	for {
		step, cancel := context.WithTimeout(ctx, 30*time.Second)
		worked, err := ProcessTransferCleanup(step, pool, store, logger)
		cancel()
		var pgerr *pgconn.PgError
		if err != nil && ctx.Err() == nil && !(errors.As(err, &pgerr) && pgerr.Code == "55P03") {
			logger.Error("transfer cleanup step failed", "error", err.Error())
		}
		pause := interval
		if worked && err == nil {
			pause = 100 * time.Millisecond
		}
		timer := time.NewTimer(pause)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

// ProcessTransferCleanup deletes the stored objects of at most
// transferCleanupBatch expired jobs and marks them expired. It reports whether
// it did any work.
func ProcessTransferCleanup(ctx context.Context, pool Pool, store TransferStorage, logger *slog.Logger) (bool, error) {
	if logger == nil {
		logger = slog.Default()
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Only a succeeded job still owns its object: the sweep is the one place
	// that transitions it to expired, so a second pass over an already expired
	// row would issue a pointless idempotent DELETE every interval.
	rows, err := tx.Query(ctx, `SELECT id,artifact_storage_key
 FROM document_transfer_jobs
 WHERE artifact_storage_key IS NOT NULL
   AND status='succeeded'
   AND expires_at <= clock_timestamp()
 ORDER BY expires_at,id
 LIMIT $1
 FOR UPDATE SKIP LOCKED`, transferCleanupBatch)
	if err != nil {
		return false, err
	}
	type expiredJob struct{ id, key string }
	var jobs []expiredJob
	for rows.Next() {
		var job expiredJob
		if err := rows.Scan(&job.id, &job.key); err != nil {
			rows.Close()
			return false, err
		}
		jobs = append(jobs, job)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return false, err
	}
	if len(jobs) == 0 {
		return false, nil
	}
	for _, job := range jobs {
		if store != nil && job.key != "" {
			request, cancel := context.WithTimeout(ctx, transferCleanupStorageTimeout)
			deleteErr := store.Delete(request, job.key)
			cancel()
			if deleteErr != nil {
				// Leave the row untouched so the next sweep retries the object.
				logger.Warn("transfer artifact deletion failed", "job_id", job.id, "error", deleteErr.Error())
				continue
			}
		}
		// `expired` must still reference the object (0066 constraint), so the key
		// stays recorded after the object itself is gone: the metadata is the
		// historical record, the download answers 410.
		if _, err := tx.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='expired',updated_at=clock_timestamp()
 WHERE id=$1 AND status='succeeded'`, job.id); err != nil {
			return true, err
		}
		logger.Info("transfer artifact expired", "job_id", job.id)
	}
	return true, tx.Commit(ctx)
}
