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
	"github.com/jacktea/DocFabric/backend/internal/storage"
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
func RunTransferCleanup(ctx context.Context, pool Pool, store storage.ObjectDeleter, logger *slog.Logger, interval time.Duration) {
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
// transferCleanupBatch expired jobs and marks them expired. It covers both
// produced export artifacts and unaffected import staging packages: a
// `pending_confirm` import preview nobody confirmed leaves its upload.zip under
// transfer/imports/ until this sweep reclaims it. It reports whether it did any
// work.
func ProcessTransferCleanup(ctx context.Context, pool Pool, store storage.ObjectDeleter, logger *slog.Logger) (bool, error) {
	if logger == nil {
		logger = slog.Default()
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Two distinct lifetimes converge here. A succeeded export still owns its
	// artifact tuple in artifact_storage_key; an unconfirmed/expired or failed
	// import holds its staging key in preview_payload->>'storageKey' or
	// input_payload->>'storageKey'.
	rows, err := tx.Query(ctx, `SELECT id,
 COALESCE(artifact_storage_key, NULLIF(preview_payload->>'storageKey',''), NULLIF(input_payload->>'storageKey','')),
 direction,
 status
 FROM document_transfer_jobs
 WHERE (
   (expires_at <= clock_timestamp() AND (
     (status='succeeded' AND artifact_storage_key IS NOT NULL)
     OR (direction='import' AND status IN ('pending_confirm','queued'))
   ))
   OR (direction='import' AND status IN ('failed','cancelled'))
 )
   AND COALESCE(artifact_storage_key, NULLIF(preview_payload->>'storageKey',''), NULLIF(input_payload->>'storageKey','')) IS NOT NULL
 ORDER BY expires_at,id
 LIMIT $1
 FOR UPDATE SKIP LOCKED`, transferCleanupBatch)
	if err != nil {
		return false, err
	}
	type expiredJob struct{ id, key, direction, status string }
	var jobs []expiredJob
	for rows.Next() {
		var job expiredJob
		if err := rows.Scan(&job.id, &job.key, &job.direction, &job.status); err != nil {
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
		_ = tx.Rollback(ctx)
		return ProcessObjectTombstones(ctx, pool, store, logger, "transfer")
	}
	committed := make([]expiredJob, 0, len(jobs))
	var tombstones []objectTombstoneEntry
	for _, job := range jobs {
		if job.direction == "import" {
			// 0066 forbids `expired` without an artifact tuple (that tuple is
			// reserved for produced export bytes), so an unconfirmed staging
			// package is finalized as `failed` and all staging storageKey pointers
			// are cleared once staged as object cleanup tombstones.
			if job.status == "pending_confirm" || job.status == "queued" {
				tag, err := tx.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='failed',error_code='IMPORT_PREVIEW_EXPIRED',
     error_message='the staged import preview expired before it was confirmed',
     preview_payload=CASE WHEN preview_payload IS NULL THEN NULL ELSE preview_payload - 'storageKey' END,
     input_payload=input_payload - 'storageKey',
     updated_at=clock_timestamp()
 WHERE id=$1 AND status IN ('pending_confirm','queued')`, job.id)
				if err != nil {
					return false, err
				}
				if tag.RowsAffected() > 0 {
					committed = append(committed, job)
					if job.key != "" {
						tombstones = append(tombstones, objectTombstoneEntry{key: job.key, sourceID: job.id})
					}
				}
			} else {
				tag, err := tx.Exec(ctx, `UPDATE document_transfer_jobs
 SET preview_payload=CASE WHEN preview_payload IS NULL THEN NULL ELSE preview_payload - 'storageKey' END,
     input_payload=input_payload - 'storageKey',
     updated_at=clock_timestamp()
 WHERE id=$1 AND status IN ('failed','cancelled')`, job.id)
				if err != nil {
					return false, err
				}
				if tag.RowsAffected() > 0 {
					committed = append(committed, job)
					if job.key != "" {
						tombstones = append(tombstones, objectTombstoneEntry{key: job.key, sourceID: job.id})
					}
				}
			}
		} else {
			tag, err := tx.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='expired',updated_at=clock_timestamp()
 WHERE id=$1 AND status='succeeded'`, job.id)
			if err != nil {
				return false, err
			}
			if tag.RowsAffected() > 0 {
				committed = append(committed, job)
				if job.key != "" {
					tombstones = append(tombstones, objectTombstoneEntry{key: job.key, sourceID: job.id})
				}
			}
		}
	}
	if len(committed) == 0 {
		_ = tx.Rollback(ctx)
		return ProcessObjectTombstones(ctx, pool, store, logger, "transfer")
	}
	if store != nil && len(tombstones) > 0 {
		if err := stageObjectTombstonesTx(ctx, tx, "transfer", tombstones); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	// Delete S3 artifacts strictly AFTER DB commit so S3 failures never roll back
	// DB updates or leave DB locks pinned across object storage calls. Staged
	// tombstones ensure transient S3 delete failures retry on future sweeps.
	if err := reclaimCommittedObjects(ctx, pool, store, logger, "transfer", tombstones); err != nil {
		logger.Warn("transfer object deletion failed after db commit", "error", err.Error())
	} else {
		for _, job := range committed {
			logger.Info("transfer object reclaimed", "job_id", job.id, "direction", job.direction)
		}
	}
	_, _ = ProcessObjectTombstones(ctx, pool, store, logger, "transfer")
	return true, nil
}
