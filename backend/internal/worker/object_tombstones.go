package worker

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	objectTombstoneBatchSize     = 50
	objectTombstoneMaxAttempts   = 10
	objectTombstoneLease         = 1 * time.Minute
	objectTombstoneDeleteTimeout = 5 * time.Second
)

type objectTombstoneEntry struct {
	key      string
	sourceID string
}

type ObjectDeleteStorage interface {
	Delete(context.Context, string) error
}

// stageObjectTombstonesTx records deleted-entity object keys inside the owning
// DB transaction before S3 deletion runs post-commit. If S3 deletion fails or
// the Worker crashes after commit, ProcessObjectTombstones retries the delete.
func stageObjectTombstonesTx(ctx context.Context, tx pgx.Tx, sourceKind string, entries []objectTombstoneEntry) error {
	for _, entry := range entries {
		if entry.key == "" {
			continue
		}
		var sid any
		if entry.sourceID != "" {
			sid = entry.sourceID
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO public.object_cleanup_tombstones (object_key, source_kind, source_id, available_at)
			VALUES ($1, $2, $3, clock_timestamp() + interval '5 minutes')
			ON CONFLICT (object_key) DO NOTHING`,
			entry.key, sourceKind, sid,
		); err != nil {
			return err
		}
	}
	return nil
}

// recordObjectTombstone persists a post-commit object deletion failure so
// background cleanup retries it later.
func recordObjectTombstone(ctx context.Context, pool Pool, sourceKind, sourceID, key string, delErr error) {
	if pool == nil || key == "" {
		return
	}
	recCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	tx, err := pool.Begin(recCtx)
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback(recCtx) }()
	var sid any
	if sourceID != "" {
		sid = sourceID
	}
	errMsg := ""
	if delErr != nil {
		errMsg = truncateErrorMessage(delErr.Error(), 1000)
	}
	if _, err := tx.Exec(recCtx, `
		INSERT INTO public.object_cleanup_tombstones (object_key, source_kind, source_id, attempts, last_error, available_at)
		VALUES ($1, $2, $3, 1, NULLIF($4, ''), clock_timestamp() + interval '30 seconds')
		ON CONFLICT (object_key) DO UPDATE
		SET attempts = object_cleanup_tombstones.attempts + 1,
		    last_error = COALESCE(NULLIF($4, ''), object_cleanup_tombstones.last_error),
		    available_at = clock_timestamp() + interval '30 seconds'`,
		key, sourceKind, sid, errMsg,
	); err != nil {
		return
	}
	_ = tx.Commit(recCtx)
}

type objectDeleteFailure struct {
	key string
	err error
}

// reclaimCommittedObjects deletes committed keys outside any DB transaction,
// clearing their staged tombstones on success and scheduling exponential backoff
// retries on failure.
func reclaimCommittedObjects(
	ctx context.Context,
	pool Pool,
	store ObjectDeleteStorage,
	logger *slog.Logger,
	sourceKind string,
	entries []objectTombstoneEntry,
) error {
	if store == nil || len(entries) == 0 {
		return nil
	}
	if logger == nil {
		logger = slog.Default()
	}
	var deletedKeys []string
	var failures []objectDeleteFailure
	var lastErr error
	for _, entry := range entries {
		if entry.key == "" {
			continue
		}
		delCtx, cancel := context.WithTimeout(ctx, objectTombstoneDeleteTimeout)
		delErr := store.Delete(delCtx, entry.key)
		cancel()
		if delErr != nil {
			logger.Warn("object delete failed after db commit; tombstone retained for retry",
				"source_kind", sourceKind, "source_id", entry.sourceID, "key", entry.key, "error", delErr.Error())
			failures = append(failures, objectDeleteFailure{key: entry.key, err: delErr})
			lastErr = fmt.Errorf("delete %s artifact %s: %w", sourceKind, entry.key, delErr)
			continue
		}
		deletedKeys = append(deletedKeys, entry.key)
	}
	if err := finalizeObjectTombstones(ctx, pool, deletedKeys, failures); err != nil && lastErr == nil {
		return err
	}
	return lastErr
}

// ProcessObjectTombstones retries due object deletions for sourceKind strictly
// outside any open DB transaction.
func ProcessObjectTombstones(
	ctx context.Context,
	pool Pool,
	store ObjectDeleteStorage,
	logger *slog.Logger,
	sourceKind string,
) (bool, error) {
	if pool == nil || store == nil {
		return false, nil
	}
	if logger == nil {
		logger = slog.Default()
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx, `
		SELECT object_key, COALESCE(source_id, '')
		FROM public.object_cleanup_tombstones
		WHERE source_kind = $1
		  AND available_at <= clock_timestamp()
		  AND attempts < $2
		ORDER BY available_at ASC, object_key ASC
		LIMIT $3
		FOR UPDATE SKIP LOCKED`,
		sourceKind, objectTombstoneMaxAttempts, objectTombstoneBatchSize,
	)
	if err != nil {
		return false, err
	}
	var entries []objectTombstoneEntry
	for rows.Next() {
		var e objectTombstoneEntry
		if scanErr := rows.Scan(&e.key, &e.sourceID); scanErr != nil {
			rows.Close()
			return false, scanErr
		}
		entries = append(entries, e)
	}
	rowsErr := rows.Err()
	rows.Close()
	if rowsErr != nil {
		return false, rowsErr
	}
	if len(entries) == 0 {
		return false, nil
	}

	keys := make([]string, len(entries))
	for i, e := range entries {
		keys[i] = e.key
	}
	if _, err := tx.Exec(ctx, `
		UPDATE public.object_cleanup_tombstones
		SET available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond')
		WHERE object_key = ANY($1)`,
		keys, objectTombstoneLease.Microseconds(),
	); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}

	err = reclaimCommittedObjects(ctx, pool, store, logger, sourceKind, entries)
	return true, err
}

func finalizeObjectTombstones(
	ctx context.Context,
	pool Pool,
	deletedKeys []string,
	failures []objectDeleteFailure,
) error {
	if pool == nil || (len(deletedKeys) == 0 && len(failures) == 0) {
		return nil
	}
	dbCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	tx, err := pool.Begin(dbCtx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(dbCtx) }()

	if len(deletedKeys) > 0 {
		if _, err := tx.Exec(dbCtx, `
			DELETE FROM public.object_cleanup_tombstones
			WHERE object_key = ANY($1)`, deletedKeys,
		); err != nil {
			return err
		}
	}
	for _, f := range failures {
		if _, err := tx.Exec(dbCtx, `
			UPDATE public.object_cleanup_tombstones
			SET attempts = attempts + 1,
			    last_error = $2,
			    available_at = clock_timestamp() + (LEAST(3600, 15 * (1 << LEAST(attempts, 8))) * interval '1 second')
			WHERE object_key = $1`,
			f.key, truncateErrorMessage(f.err.Error(), 1000),
		); err != nil {
			return err
		}
	}
	return tx.Commit(dbCtx)
}
