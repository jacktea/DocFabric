package worker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/png"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/assetpreview"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	assetPreviewBatch          = 100
	assetPreviewAttempts       = 3
	assetPreviewLease          = 30 * time.Second
	assetPreviewStep           = 20 * time.Second
	assetPreviewStorageTimeout = 3 * time.Second
)

type AssetPreviewStorage interface {
	GetLimited(context.Context, string, int) ([]byte, error)
	Put(context.Context, string, []byte, string) error
}

func RunAssetPreviews(ctx context.Context, pool Pool, store AssetPreviewStorage, render assetpreview.Renderer, logger *slog.Logger, idle time.Duration) {
	backfillDone := false
	for ctx.Err() == nil {
		step, cancel := context.WithTimeout(ctx, assetPreviewStep)
		var err error
		if !backfillDone {
			backfillDone, err = backfillAssetPreviews(step, pool)
			if err != nil && ctx.Err() == nil {
				logger.Error("asset preview backfill failed", "error", err.Error())
			}
		}
		worked, err := processAssetPreview(step, pool, store, render)
		cancel()
		if err != nil && ctx.Err() == nil {
			logger.Error("asset preview step failed", "error", err.Error())
		}
		if worked && err == nil {
			continue
		}
		timer := time.NewTimer(idle)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
	}
}

func backfillAssetPreviews(ctx context.Context, pool Pool) (bool, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SET LOCAL lock_timeout = '500ms'`); err != nil {
		return false, err
	}
	var asset string
	var version int
	var done bool
	if err = tx.QueryRow(ctx, `SELECT after_asset_id,after_version,completed FROM asset_preview_backfill
 WHERE singleton FOR UPDATE`).Scan(&asset, &version, &done); err != nil || done {
		return done, err
	}

	// The cursor advances with the enqueue transaction. A concurrent delete
	// either removes the row before this batch locks it or cascades the job.
	err = tx.QueryRow(ctx, `WITH batch AS MATERIALIZED (
   SELECT v.asset_id COLLATE "C" AS asset_id,v.version FROM asset_versions v
   WHERE (v.asset_id COLLATE "C",v.version)>($1,$2)
     AND NOT EXISTS (SELECT 1 FROM asset_preview_jobs j WHERE j.asset_id=v.asset_id AND j.version=v.version)
   ORDER BY v.asset_id COLLATE "C",v.version LIMIT $3 FOR KEY SHARE OF v
 ), enqueued AS (
   INSERT INTO asset_preview_jobs(asset_id,version)
   SELECT asset_id,version FROM batch ON CONFLICT DO NOTHING
 ), boundary AS (
   SELECT asset_id,version FROM batch ORDER BY asset_id DESC,version DESC LIMIT 1
 )
 UPDATE asset_preview_backfill SET
   after_asset_id=coalesce((SELECT asset_id FROM boundary),after_asset_id),
   after_version=coalesce((SELECT version FROM boundary),after_version),
   completed=(SELECT count(*) FROM batch)<$3 WHERE singleton RETURNING completed`,
		asset, version, assetPreviewBatch).Scan(&done)
	if err != nil {
		return false, err
	}
	if err = tx.Commit(ctx); err != nil {
		return false, err
	}
	return done, nil
}

type previewClaim struct {
	asset                  string
	version, attempt       int
	thumbnailKey, largeKey string
}

func reserveAssetPreview(ctx context.Context, pool Pool) (previewClaim, error) {
	var claim previewClaim
	tx, err := pool.Begin(ctx)
	if err != nil {
		return claim, err
	}
	defer tx.Rollback(ctx)
	var sourceKey string
	err = tx.QueryRow(ctx, `SELECT j.asset_id,j.version,j.attempts,v.object_key
 FROM asset_preview_jobs j JOIN asset_versions v USING(asset_id,version)
 WHERE j.state IN ('pending','retrying') AND j.available_at<=statement_timestamp()
 ORDER BY j.available_at,j.asset_id,j.version LIMIT 1 FOR UPDATE OF j SKIP LOCKED`).Scan(&claim.asset, &claim.version, &claim.attempt, &sourceKey)
	if err != nil {
		return claim, err
	}
	if claim.attempt == assetPreviewAttempts {
		// The final lease expired without a result, for example after SIGKILL.
		_, err = tx.Exec(ctx, `UPDATE asset_preview_jobs SET state='failed',issue='interrupted'
 WHERE asset_id=$1 AND version=$2`, claim.asset, claim.version)
		claim.attempt = 0
	} else {
		claim.attempt++
		claim.thumbnailKey = assetpreview.ObjectKey(sourceKey, claim.attempt, "thumbnail")
		claim.largeKey = assetpreview.ObjectKey(sourceKey, claim.attempt, "large")
		_, err = tx.Exec(ctx, `UPDATE asset_preview_jobs SET attempts=$3,
 available_at=clock_timestamp()+$4::interval WHERE asset_id=$1 AND version=$2`,
			claim.asset, claim.version, claim.attempt, assetPreviewLease)
		if err == nil {
			_, err = tx.Exec(ctx, `INSERT INTO asset_preview_attempts(asset_id,version,attempt,thumbnail_key,large_key)
 VALUES($1,$2,$3,$4,$5)`, claim.asset, claim.version, claim.attempt, claim.thumbnailKey, claim.largeKey)
		}
	}
	if err != nil {
		return claim, err
	}
	return claim, tx.Commit(ctx)
}

func processAssetPreview(ctx context.Context, pool Pool, store AssetPreviewStorage, render assetpreview.Renderer) (bool, error) {
	claim, err := reserveAssetPreview(ctx, pool)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil || claim.attempt == 0 {
		return true, err
	}
	return true, generateAssetPreview(ctx, pool, store, render, claim)
}

func generateAssetPreview(ctx context.Context, pool Pool, store AssetPreviewStorage, render assetpreview.Renderer, claim previewClaim) error {
	// P8-T023: read the source metadata and render the preview outside any
	// database transaction. Subprocess rasterization and object-store I/O must
	// never pin a row lock or a pooled connection.
	key, declared, size, digest, ok, err := loadPreviewSource(ctx, pool, claim)
	if err != nil || !ok {
		return err
	}
	outcome := buildAssetPreview(ctx, store, render, claim, key, declared, size, digest)
	if outcome.state == "retrying" && claim.attempt == assetPreviewAttempts {
		outcome.state = "failed"
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	// Take the identity lock before the job lock, as retirement does.
	// KEY SHARE allows authorized reads but serializes against retirement.
	var asset string
	err = tx.QueryRow(ctx, `SELECT id FROM assets WHERE id=$1 FOR KEY SHARE`, claim.asset).Scan(&asset)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	// Fence the write on the exact attempt and live lease: a reclaiming worker
	// (or a retirement) wins instead of being overwritten by stale renders.
	var present bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM asset_preview_jobs j
 WHERE j.asset_id=$1 AND j.version=$2 AND j.attempts=$3
   AND j.state IN ('pending','retrying') AND j.available_at>statement_timestamp())`,
		claim.asset, claim.version, claim.attempt).Scan(&present)
	if err != nil {
		return err
	}
	if !present {
		return nil
	}
	if _, err = tx.Exec(ctx, `UPDATE asset_preview_attempts SET settled=$4,thumbnail=$5,large=$6
 WHERE asset_id=$1 AND version=$2 AND attempt=$3`, claim.asset, claim.version, claim.attempt,
		outcome.settled, outcome.thumbnail, outcome.large); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE asset_preview_jobs SET state=$3,issue=nullif($4,''),
 inspection=coalesce($5,inspection),available_at=clock_timestamp()+$6::integer*interval '1 second'
 WHERE asset_id=$1 AND version=$2 AND attempts=$7`, claim.asset, claim.version,
		outcome.state, outcome.issue, outcome.inspection, 1<<(claim.attempt-1), claim.attempt); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// loadPreviewSource reads the immutable source descriptor without opening a
// transaction. The later write pass rechecks the lease under FOR UPDATE.
func loadPreviewSource(ctx context.Context, pool Pool, claim previewClaim) (key, declared string, size int, digest string, ok bool, err error) {
	readTx, txErr := pool.Begin(ctx)
	if txErr != nil {
		return "", "", 0, "", false, txErr
	}
	defer readTx.Rollback(ctx)
	err = readTx.QueryRow(ctx, `SELECT v.object_key,v.media_type,v.byte_size,v.sha256
 FROM asset_preview_jobs j
 JOIN asset_versions v USING(asset_id,version)
 JOIN assets a ON a.id=j.asset_id
 WHERE j.asset_id=$1 AND j.version=$2 AND j.attempts=$3
   AND j.state IN ('pending','retrying') AND j.available_at>statement_timestamp()`,
		claim.asset, claim.version, claim.attempt).Scan(&key, &declared, &size, &digest)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", 0, "", false, nil
	}
	if err != nil {
		return "", "", 0, "", false, err
	}
	if err = readTx.Commit(ctx); err != nil {
		return "", "", 0, "", false, err
	}
	return key, declared, size, digest, true, nil
}

type previewOutcome struct {
	state            coreapi.AssetPreviewState
	issue            coreapi.AssetPreviewIssue
	inspection       *coreapi.AssetImageInspection
	settled          bool
	thumbnail, large *assetpreview.Receipt
}

func buildAssetPreview(ctx context.Context, store AssetPreviewStorage, render assetpreview.Renderer, claim previewClaim, key, declared string, size int, digest string) previewOutcome {
	outcome := previewOutcome{state: "retrying", settled: true}
	request, cancel := context.WithTimeout(ctx, assetPreviewStorageTimeout)
	data, err := store.GetLimited(request, key, assetpreview.MaxSourceBytes)
	cancel()
	if err != nil {
		outcome.issue = "storageUnavailable"
		return outcome
	}
	if len(data) != size || assetpreview.Digest(data) != digest {
		outcome.issue = "sourceIntegrity"
		return outcome
	}
	result, err := render(ctx, data, declared)
	if err != nil {
		outcome.issue = "generationFailed"
		return outcome
	}
	outcome.inspection = &result.Inspection
	if len(result.Thumbnail) == 0 && len(result.Large) == 0 {
		outcome.state, outcome.issue = "unavailable", result.Issue
		return outcome
	}
	thumbnail, err := previewReceipt("thumbnail", result.Thumbnail)
	if err != nil {
		outcome.issue = "generationFailed"
		return outcome
	}
	large, err := previewReceipt("large", result.Large)
	if err != nil {
		outcome.issue = "generationFailed"
		return outcome
	}
	for _, output := range []struct {
		key  string
		data []byte
	}{{claim.thumbnailKey, result.Thumbnail}, {claim.largeKey, result.Large}} {
		request, cancel := context.WithTimeout(ctx, assetPreviewStorageTimeout)
		err = store.Put(request, output.key, output.data, "image/png")
		cancel()
		if err != nil {
			// Even a timed-out PUT can finish at the remote endpoint.
			outcome.settled, outcome.issue = false, "storageUnavailable"
			return outcome
		}
	}
	outcome.state, outcome.thumbnail, outcome.large = "ready", thumbnail, large
	return outcome
}

func previewReceipt(variant coreapi.AssetPreviewVariant, data []byte) (*assetpreview.Receipt, error) {
	spec, _ := assetpreview.Spec(variant)
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > spec.Side || cfg.Height > spec.Side || len(data) > spec.Bytes {
		return nil, fmt.Errorf("invalid %s PNG from preview renderer", variant)
	}
	return &assetpreview.Receipt{
		Width: cfg.Width, Height: cfg.Height, ByteSize: len(data), SHA256: assetpreview.Digest(data),
	}, nil
}
