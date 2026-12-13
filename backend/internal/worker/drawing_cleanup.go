package worker

// P2-T125 (ADR-064 §D1, drawing-board-block-spec §2):
// 24-hour grace-period garbage collection for zero-reference drawing revisions.
// Any drawing_revisions row older than the grace window with zero entries in
// drawing_content_references is removed atomically alongside its three RustFS
// artifacts (schema.json, .svg, and optional .png). When all revisions of a
// drawing are reclaimed, the parent drawings row is also removed; otherwise
// drawings.current_version is kept aligned with the highest remaining version
// so core_drawing_revision_next remains consistent for subsequent revisions.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	// DefaultDrawingCleanupInterval is how often the orphan drawing revision sweep runs.
	DefaultDrawingCleanupInterval = 15 * time.Minute
	// DefaultDrawingGracePeriod protects newly created unreferenced drawing revisions
	// for 24 hours before GC may reclaim them.
	DefaultDrawingGracePeriod = 24 * time.Hour

	drawingCleanupBatch          = 50
	drawingCleanupStorageTimeout = 5 * time.Second
)

// DrawingCleanupStorage deletes orphaned drawing artifacts from object storage.
// *storage.Client implements this directly; Delete treats a missing object (404)
// as already removed.
type DrawingCleanupStorage interface {
	Delete(context.Context, string) error
}

// RunDrawingCleanup runs periodic orphan drawing revision sweeps until ctx is cancelled.
func RunDrawingCleanup(ctx context.Context, pool Pool, store DrawingCleanupStorage, logger *slog.Logger, interval time.Duration) {
	if logger == nil {
		logger = slog.Default()
	}
	if interval <= 0 {
		interval = DefaultDrawingCleanupInterval
	}
	for ctx.Err() == nil {
		step, cancel := context.WithTimeout(ctx, 30*time.Second)
		worked, err := ProcessDrawingCleanup(step, pool, store, logger, DefaultDrawingGracePeriod)
		cancel()
		var pgerr *pgconn.PgError
		if err != nil && ctx.Err() == nil && !(errors.As(err, &pgerr) && pgerr.Code == "55P03") {
			logger.Error("drawing cleanup step failed", "error", err.Error())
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

type orphanDrawingCandidate struct {
	drawingID string
	version   int64
	schemaKey string
	svgKey    string
	pngKey    *string
}

// ProcessDrawingCleanup reclaims up to drawingCleanupBatch zero-reference
// drawing revisions created more than grace ago. It returns whether any
// candidate revisions were cleaned in this batch.
func ProcessDrawingCleanup(ctx context.Context, pool Pool, store DrawingCleanupStorage, logger *slog.Logger, grace time.Duration) (bool, error) {
	if logger == nil {
		logger = slog.Default()
	}
	if grace <= 0 {
		grace = DefaultDrawingGracePeriod
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// READ COMMITTED ensures fresh visibility of concurrent reference writes once
	// locks release, matching asset_cleanup.go.
	if _, err = tx.Exec(ctx, `SET TRANSACTION ISOLATION LEVEL READ COMMITTED`); err != nil {
		return false, err
	}
	if _, err = tx.Exec(ctx, `SET LOCAL lock_timeout = '500ms'`); err != nil {
		return false, err
	}
	// Authorize orphan deletion through core_drawing_archive_guard and
	// core_drawing_revision_immutable triggers for this transaction only.
	if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.drawing_cleanup', 'true', true)`); err != nil {
		return false, err
	}

	cutoff := time.Now().UTC().Add(-grace)
	rows, err := tx.Query(ctx, `
		SELECT dr.drawing_id, dr.version, dr.schema_object_key, dr.svg_object_key, dr.png_object_key
		FROM public.drawing_revisions dr
		WHERE dr.created_at <= $1
		  AND NOT EXISTS (
		    SELECT 1
		    FROM public.drawing_content_references r
		    WHERE r.drawing_id = dr.drawing_id
		      AND r.version = dr.version
		  )
		ORDER BY dr.created_at ASC, dr.drawing_id ASC, dr.version DESC
		LIMIT $2
		FOR UPDATE OF dr SKIP LOCKED
	`, cutoff, drawingCleanupBatch)
	if err != nil {
		return false, err
	}

	candidates := make([]orphanDrawingCandidate, 0, drawingCleanupBatch)
	for rows.Next() {
		var c orphanDrawingCandidate
		if err := rows.Scan(&c.drawingID, &c.version, &c.schemaKey, &c.svgKey, &c.pngKey); err != nil {
			rows.Close()
			return false, err
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return false, err
	}
	rows.Close()

	if len(candidates) == 0 {
		_ = tx.Rollback(ctx)
		return ProcessObjectTombstones(ctx, pool, store, logger, "drawing")
	}

	cleaned := 0
	var lastErr error
	var entries []objectTombstoneEntry
	for _, cand := range candidates {
		keys, ok, err := cleanSingleOrphanDrawingRevision(ctx, tx, cand)
		if err != nil {
			lastErr = err
			continue
		}
		if ok {
			cleaned++
			for _, k := range keys {
				if k != "" {
					entries = append(entries, objectTombstoneEntry{key: k, sourceID: cand.drawingID})
				}
			}
		}
	}

	if store != nil && len(entries) > 0 {
		if err := stageObjectTombstonesTx(ctx, tx, "drawing", entries); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	// Delete S3 artifacts strictly AFTER DB deletion commits so DB transactions
	// never hold locks across external storage I/O and failed DB commits never
	// leave live DB rows pointing at missing S3 objects. Staged tombstones ensure
	// transient S3 delete errors are retried on subsequent sweeps.
	if err := reclaimCommittedObjects(ctx, pool, store, logger, "drawing", entries); err != nil {
		lastErr = err
	}
	retried, retryErr := ProcessObjectTombstones(ctx, pool, store, logger, "drawing")
	if retryErr != nil && lastErr == nil {
		lastErr = retryErr
	}
	return cleaned > 0 || retried, lastErr
}

func cleanSingleOrphanDrawingRevision(
	ctx context.Context,
	tx pgx.Tx,
	cand orphanDrawingCandidate,
) ([]string, bool, error) {
	sp, err := tx.Begin(ctx)
	if err != nil {
		return nil, false, err
	}
	rollback := func() {
		_ = sp.Rollback(ctx)
	}

	// Lock the parent drawing row to serialize against CreateDrawingRevision and
	// cascade deletion cleanly; lock contention just skips this candidate until next sweep.
	var currentVersion int64
	if err := sp.QueryRow(ctx, `
		SELECT current_version
		FROM public.drawings
		WHERE id = $1
		FOR UPDATE NOWAIT
	`, cand.drawingID).Scan(&currentVersion); err != nil {
		rollback()
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, false, nil
		}
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "55P03" {
			return nil, false, nil
		}
		return nil, false, err
	}

	// Re-check reference ledger inside the locked snapshot so a just-committed
	// document save or publication cannot lose a referenced revision.
	var referenced bool
	if err := sp.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM public.drawing_content_references
			WHERE drawing_id = $1 AND version = $2
		)
	`, cand.drawingID, cand.version).Scan(&referenced); err != nil {
		rollback()
		return nil, false, err
	}
	if referenced {
		rollback()
		return nil, false, nil
	}

	tag, err := sp.Exec(ctx, `
		DELETE FROM public.drawing_revisions
		WHERE drawing_id = $1 AND version = $2
	`, cand.drawingID, cand.version)
	if err != nil {
		rollback()
		return nil, false, fmt.Errorf("delete drawing revision %s v%d: %w", cand.drawingID, cand.version, err)
	}
	if tag.RowsAffected() == 0 {
		rollback()
		return nil, false, nil
	}

	var maxRemaining *int64
	if err := sp.QueryRow(ctx, `
		SELECT max(version)
		FROM public.drawing_revisions
		WHERE drawing_id = $1
	`, cand.drawingID).Scan(&maxRemaining); err != nil {
		rollback()
		return nil, false, err
	}

	if maxRemaining == nil {
		if _, err := sp.Exec(ctx, `DELETE FROM public.drawings WHERE id = $1`, cand.drawingID); err != nil {
			rollback()
			return nil, false, fmt.Errorf("delete empty drawing %s: %w", cand.drawingID, err)
		}
	} else if *maxRemaining != currentVersion {
		if _, err := sp.Exec(ctx, `
			UPDATE public.drawings
			SET current_version = $2, updated_at = clock_timestamp()
			WHERE id = $1
		`, cand.drawingID, *maxRemaining); err != nil {
			rollback()
			return nil, false, fmt.Errorf("sync drawing %s current_version to %d: %w", cand.drawingID, *maxRemaining, err)
		}
	}

	if err := sp.Commit(ctx); err != nil {
		return nil, false, err
	}
	keys := []string{cand.schemaKey, cand.svgKey}
	if cand.pngKey != nil && *cand.pngKey != "" {
		keys = append(keys, *cand.pngKey)
	}
	return keys, true, nil
}
