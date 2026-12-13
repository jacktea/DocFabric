package worker

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const assetScanBatch = 200
const assetDeleteAttempts = 3

type AssetCleanupStorage interface {
	Delete(context.Context, string) error
}

// RunAssetCleanup uses its own claim loop, separate from build and search
// events. A step scans one page, retires one identity, or deletes one object.
func RunAssetCleanup(ctx context.Context, pool Pool, store AssetCleanupStorage, logger *slog.Logger, idle time.Duration) {
	for ctx.Err() == nil {
		step, cancel := context.WithTimeout(ctx, 8*time.Second)
		worked, err := ProcessAssetCleanup(step, pool, store, logger)
		cancel()
		recheck, stop := context.WithTimeout(ctx, 5*time.Second)
		if recheckErr := recheckRetiredAssetPreview(recheck, pool, store); recheckErr != nil && ctx.Err() == nil {
			logger.Warn("retired asset preview recheck failed", "error", recheckErr.Error())
		}
		stop()
		var pgerr *pgconn.PgError
		if err != nil && ctx.Err() == nil && !(errors.As(err, &pgerr) && pgerr.Code == "55P03") {
			logger.Error("asset cleanup step failed", "error", err.Error())
		}
		pause := idle
		if worked && err == nil {
			pause = 25 * time.Millisecond
		}
		timer := time.NewTimer(pause)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
	}
}

type assetCleanupClaim struct {
	id, project, state, scanAfter string
	started                       time.Time
	confirmer                     *string
}

func ProcessAssetCleanup(ctx context.Context, pool Pool, store AssetCleanupStorage, logger *slog.Logger) (bool, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	// The retirement check needs a fresh snapshot after a reference writer
	// releases its key-share lock, regardless of the pool's database default.
	if _, err = tx.Exec(ctx, `SET TRANSACTION ISOLATION LEVEL READ COMMITTED`); err != nil {
		return false, err
	}
	if _, err = tx.Exec(ctx, `SET LOCAL lock_timeout = '500ms'`); err != nil {
		return false, err
	}
	var job assetCleanupClaim
	err = tx.QueryRow(ctx, `SELECT j.id,j.project_id,j.state,j.scan_after,j.started_at,j.confirmed_by
 FROM asset_cleanup_jobs j
 WHERE j.state='scanning' OR (j.state='running' AND (
   NOT EXISTS (SELECT 1 FROM asset_cleanup_candidates c WHERE c.job_id=j.id AND c.state='reclaiming')
   OR EXISTS (SELECT 1 FROM asset_cleanup_objects o WHERE o.job_id=j.id AND o.deleted_at IS NULL
        AND o.attempts<3 AND o.available_at<=clock_timestamp())
 ))
 ORDER BY j.updated_at,j.id LIMIT 1 FOR NO KEY UPDATE OF j SKIP LOCKED`).Scan(
		&job.id, &job.project, &job.state, &job.scanAfter, &job.started, &job.confirmer)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	if job.state == "scanning" {
		if err = scanAssetCleanup(ctx, tx, job); err != nil {
			return true, fmt.Errorf("cleanup %s: %w", job.id, err)
		}
		if _, err = tx.Exec(ctx, `UPDATE asset_cleanup_jobs SET updated_at=clock_timestamp() WHERE id=$1`, job.id); err != nil {
			return true, err
		}
		return true, tx.Commit(ctx)
	}

	var asset, key string
	var version, attempts int
	err = tx.QueryRow(ctx, `SELECT asset_id,version,object_key,attempts FROM asset_cleanup_objects
 WHERE job_id=$1 AND deleted_at IS NULL AND attempts<3 AND available_at<=clock_timestamp()
 ORDER BY available_at,asset_id,version,variant,generation_attempt LIMIT 1 FOR UPDATE SKIP LOCKED`, job.id).Scan(&asset, &version, &key, &attempts)
	if err == nil {
		// Claim a short lease and commit BEFORE calling store.Delete so no DB
		// connection or row lock is held across external object storage I/O.
		if _, err = tx.Exec(ctx, `UPDATE asset_cleanup_objects SET available_at=clock_timestamp() + interval '30 seconds' WHERE object_key=$1`, key); err != nil {
			return true, fmt.Errorf("cleanup %s: %w", job.id, err)
		}
		if _, err = tx.Exec(ctx, `UPDATE asset_cleanup_jobs SET updated_at=clock_timestamp() WHERE id=$1`, job.id); err != nil {
			return true, err
		}
		if err = tx.Commit(ctx); err != nil {
			return true, err
		}
		if err = reclaimAssetObject(ctx, pool, job.id, asset, version, key, attempts, store, logger); err != nil {
			return true, fmt.Errorf("cleanup %s: %w", job.id, err)
		}
		return true, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return true, fmt.Errorf("cleanup %s: %w", job.id, err)
	}

	var basis string
	err = tx.QueryRow(ctx, `SELECT asset_id,metadata_version FROM asset_cleanup_candidates
 WHERE job_id=$1 AND state='pending' ORDER BY asset_id LIMIT 1`, job.id).Scan(&asset, &basis)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err = tx.Exec(ctx, `UPDATE asset_cleanup_jobs SET state='completed',updated_at=clock_timestamp() WHERE id=$1`, job.id); err != nil {
			return true, fmt.Errorf("cleanup %s: %w", job.id, err)
		}
		return true, tx.Commit(ctx)
	}
	if err != nil {
		return true, fmt.Errorf("cleanup %s: %w", job.id, err)
	}
	if err = retireAsset(ctx, tx, job, asset, basis); err != nil {
		return true, fmt.Errorf("cleanup %s: %w", job.id, err)
	}
	if _, err = tx.Exec(ctx, `UPDATE asset_cleanup_jobs SET updated_at=clock_timestamp() WHERE id=$1`, job.id); err != nil {
		return true, err
	}
	return true, tx.Commit(ctx)
}

func scanAssetCleanup(ctx context.Context, tx pgx.Tx, job assetCleanupClaim) error {
	var archived bool
	if err := tx.QueryRow(ctx, `SELECT lifecycle='archived' FROM projects WHERE id=$1`, job.project).Scan(&archived); err != nil {
		return err
	}
	if archived {
		_, err := tx.Exec(ctx, `UPDATE asset_cleanup_jobs SET state='cancelled' WHERE id=$1`, job.id)
		return err
	}
	var count int
	var lastID *string
	err := tx.QueryRow(ctx, `WITH batch AS MATERIALIZED (
   SELECT id,name,metadata_version FROM assets
   WHERE project_id=$1 AND id COLLATE "C">$2 ORDER BY id COLLATE "C" LIMIT $3
 ), staged AS (
   INSERT INTO asset_cleanup_candidates(job_id,asset_id,name,metadata_version)
   SELECT $4,b.id,b.name,b.metadata_version FROM batch b
   WHERE NOT EXISTS (SELECT 1 FROM asset_content_references r WHERE r.project_id=$1 AND r.asset_id=b.id)
     AND NOT EXISTS (SELECT 1 FROM asset_versions v WHERE v.asset_id=b.id
       AND v.created_at >= $5::timestamptz - interval '15 minutes')
 )
 SELECT count(*),max(id COLLATE "C") FROM batch`, job.project, job.scanAfter, assetScanBatch, job.id, job.started).Scan(&count, &lastID)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE asset_cleanup_jobs SET scanned_count=scanned_count+$2,scan_after=coalesce($3,scan_after),
 state=CASE WHEN $2<$4 THEN
   CASE WHEN EXISTS (SELECT 1 FROM asset_cleanup_candidates WHERE job_id=$1) THEN 'awaiting_confirmation'
   ELSE 'completed' END
 ELSE 'scanning' END WHERE id=$1`, job.id, count, lastID, assetScanBatch)
	return err
}

func retireAsset(ctx context.Context, tx pgx.Tx, job assetCleanupClaim, asset, basis string) error {
	// Use the same Organization → Project → Asset lock order as Core. The job
	// is already claimed, so NOWAIT avoids holding it while a command waits on it.
	var organization string
	if err := tx.QueryRow(ctx, `SELECT o.id FROM projects p JOIN organizations o ON o.id=p.organization_id
 WHERE p.id=$1 FOR SHARE OF o NOWAIT`, job.project).Scan(&organization); err != nil {
		return err
	}
	var allowed bool
	err := tx.QueryRow(ctx, `SELECT p.lifecycle<>'archived'
   AND coalesce(core_project_role(p.id,$2)='administrator',false)
   AND EXISTS (SELECT 1 FROM organization_memberships m JOIN users u ON u.id=m.user_id
     WHERE m.organization_id=$3 AND m.user_id=$2 AND u.status='active')
 FROM projects p WHERE p.id=$1 FOR SHARE OF p`, job.project, job.confirmer, organization).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		// No further retirement is authorized. Keep the original candidate set
		// and record each skipped result without disclosing reference sources.
		_, err = tx.Exec(ctx, `UPDATE asset_cleanup_candidates SET state='skipped',finished_at=clock_timestamp()
 WHERE job_id=$1 AND asset_id=$2`, job.id, asset)
		return err
	}

	var currentBasis string
	err = tx.QueryRow(ctx, `SELECT metadata_version FROM assets WHERE project_id=$1 AND id=$2 FOR UPDATE`, job.project, asset).Scan(&currentBasis)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	var referenced bool
	if currentBasis == basis {
		// Read after obtaining the row lock. A referencing writer that held
		// KEY SHARE has committed by this statement's Read Committed snapshot.
		err = tx.QueryRow(ctx, `SELECT EXISTS (
 SELECT 1 FROM asset_content_references WHERE project_id=$1 AND asset_id=$2)`, job.project, asset).Scan(&referenced)
		if err != nil {
			return err
		}
	}
	if currentBasis != basis || referenced {
		_, err = tx.Exec(ctx, `UPDATE asset_cleanup_candidates SET state='skipped',finished_at=clock_timestamp()
 WHERE job_id=$1 AND asset_id=$2`, job.id, asset)
		return err
	}

	mutation := sha256.Sum256([]byte(job.id + ":" + asset))
	if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation','asset-cleanup-retire',true),
 set_config('docfabric.mutation_id',$2,true)`, job.confirmer, base64.RawURLEncoding.EncodeToString(mutation[:])); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE asset_cleanup_candidates SET state='reclaiming',retired_at=clock_timestamp()
 WHERE job_id=$1 AND asset_id=$2`, job.id, asset); err != nil {
		return err
	}
	journal, err := tx.Exec(ctx, `INSERT INTO asset_cleanup_objects(job_id,asset_id,version,object_key)
 SELECT $1,asset_id,version,object_key FROM asset_versions WHERE asset_id=$2`, job.id, asset)
	if err != nil {
		return err
	}
	// Attempt reservations precede storage writes. Include partial or unknown
	// PUTs even when the version never reached ready.
	if _, err = tx.Exec(ctx, `INSERT INTO asset_cleanup_objects
 (job_id,asset_id,version,object_key,variant,generation_attempt,recheck_at)
 SELECT $1,p.asset_id,p.version,spec.object_key,spec.variant,p.attempt,
        CASE WHEN NOT p.settled THEN clock_timestamp()+interval '5 minutes' END
 FROM asset_preview_attempts p
 CROSS JOIN LATERAL (VALUES ('thumbnail',p.thumbnail_key),('large',p.large_key)) AS spec(variant,object_key)
 WHERE p.asset_id=$2 AND (NOT p.settled OR p.thumbnail IS NOT NULL)`, job.id, asset); err != nil {
		return err
	}
	for _, stmt := range []string{
		`DELETE FROM asset_version_create_requests WHERE asset_id=$1`,
		`DELETE FROM asset_versions WHERE asset_id=$1`,
		`DELETE FROM assets WHERE id=$1`,
	} {
		if _, err = tx.Exec(ctx, stmt, asset); err != nil {
			return err
		}
	}
	if journal.RowsAffected() == 0 {
		_, err = tx.Exec(ctx, `UPDATE asset_cleanup_candidates SET state='deleted',finished_at=clock_timestamp()
 WHERE job_id=$1 AND asset_id=$2`, job.id, asset)
	}
	return err
}

func reclaimAssetObject(ctx context.Context, pool Pool, job, asset string, version int, key string, attempts int, store AssetCleanupStorage, logger *slog.Logger) error {
	// Object deletion runs strictly outside any DB transaction. A crash or
	// failed commit before finalizing repeats the idempotent DELETE after lease expiry.
	request, cancel := context.WithTimeout(ctx, 3*time.Second)
	delErr := store.Delete(request, key)
	cancel()

	dbCtx, dbCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer dbCancel()
	tx, err := pool.Begin(dbCtx)
	if err != nil {
		return err
	}
	defer tx.Rollback(dbCtx)

	if delErr != nil {
		logger.Warn("asset object reclamation failed", "job_id", job, "asset_id", asset, "version", version, "attempt", attempts+1)
		if _, err = tx.Exec(dbCtx, `UPDATE asset_cleanup_objects SET attempts=attempts+1,failed_attempts=failed_attempts+1,
 available_at=clock_timestamp() + $2::integer * interval '1 second'
 WHERE object_key=$1 AND deleted_at IS NULL AND attempts=$3`, key, 1<<attempts, attempts); err != nil {
			return err
		}
	} else if _, err = tx.Exec(dbCtx, `UPDATE asset_cleanup_objects SET deleted_at=clock_timestamp()
 WHERE object_key=$1 AND deleted_at IS NULL AND attempts=$2`, key, attempts); err != nil {
		return err
	}
	var outstanding, failed bool
	err = tx.QueryRow(dbCtx, `SELECT coalesce(bool_or(deleted_at IS NULL AND attempts<$3),false),
 coalesce(bool_or(deleted_at IS NULL AND attempts=$3),false)
 FROM asset_cleanup_objects WHERE job_id=$1 AND asset_id=$2`, job, asset, assetDeleteAttempts).Scan(&outstanding, &failed)
	if err != nil {
		return err
	}
	if outstanding {
		return tx.Commit(dbCtx)
	}
	state := "deleted"
	if failed {
		state = "failed"
		if _, err = tx.Exec(dbCtx, `UPDATE asset_cleanup_jobs SET state='failed',updated_at=clock_timestamp() WHERE id=$1`, job); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(dbCtx, `UPDATE asset_cleanup_candidates SET state=$3,finished_at=clock_timestamp()
 WHERE job_id=$1 AND asset_id=$2`, job, asset, state); err != nil {
		return err
	}
	return tx.Commit(dbCtx)
}

// A request lost after sending its PUT can complete after the first DELETE,
// even if the Worker process is gone. The tombstone stays eligible for one
// idempotent recheck. Once that recheck confirms the object is gone the row is
// removed: keeping it forever would send the same DELETE to object storage on
// every cleanup cycle. A failed recheck keeps the tombstone and retries shortly.
func recheckRetiredAssetPreview(ctx context.Context, pool Pool, store AssetCleanupStorage) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var key string
	err = tx.QueryRow(ctx, `SELECT object_key FROM asset_cleanup_objects
 WHERE deleted_at IS NOT NULL AND recheck_at<=statement_timestamp()
 ORDER BY recheck_at,object_key LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(&key)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE asset_cleanup_objects
 SET recheck_at=clock_timestamp() + interval '1 minute' WHERE object_key=$1`, key); err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}

	request, cancel := context.WithTimeout(ctx, 3*time.Second)
	deleteErr := store.Delete(request, key)
	cancel()

	finCtx, finCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer finCancel()
	finTx, err := pool.Begin(finCtx)
	if err != nil {
		return err
	}
	defer finTx.Rollback(finCtx)
	if deleteErr != nil {
		if _, err = finTx.Exec(finCtx, `UPDATE asset_cleanup_objects
 SET recheck_at=clock_timestamp() + interval '5 minutes' WHERE object_key=$1`, key); err != nil {
			return err
		}
	} else if _, err = finTx.Exec(finCtx, `DELETE FROM asset_cleanup_objects
 WHERE object_key=$1 AND recheck_at IS NOT NULL`, key); err != nil {
		return err
	}
	if err = finTx.Commit(finCtx); err != nil {
		return err
	}
	return deleteErr
}
