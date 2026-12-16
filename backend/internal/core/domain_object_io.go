package core

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// objectWriteExecutor owns all ObjectStore interactions for two-phase domain
// writes. Keeping ObjectStore isolated here guarantees that open DomainTx
// transactions cannot issue object storage I/O while holding database locks.
type objectWriteExecutor struct {
	storage ObjectStore
	db      *pgxpool.Pool
	refFn   func(ctx context.Context, key string) (bool, error)
}

func newObjectWriteExecutor(storage ObjectStore, db *pgxpool.Pool) *objectWriteExecutor {
	return &objectWriteExecutor{storage: storage, db: db}
}

func (e *objectWriteExecutor) available() bool {
	return e != nil && e.storage != nil
}

func (e *objectWriteExecutor) key(rel string) string {
	if e == nil || e.storage == nil {
		return ""
	}
	return e.storage.Key(rel)
}

func (e *objectWriteExecutor) writeObjects(
	ctx context.Context,
	objects []objectWrite,
	removals []string,
	verifications []objectVerification,
) (reject *DomainError, unstored []string, err error) {
	if e == nil || e.storage == nil {
		return nil, nil, errors.New("object storage unavailable")
	}
	// Verification reads come first: nothing is stored for an operation whose
	// verification fails.
	for _, pending := range verifications {
		if pending.verify == nil {
			continue
		}
		if dErr := pending.verify(ctx, e.storage); dErr != nil {
			return dErr, nil, nil
		}
	}
	for i, object := range objects {
		var putErr error
		if object.filePath != "" {
			if streamer, ok := e.storage.(ObjectStreamStore); ok {
				f, openErr := os.Open(object.filePath)
				if openErr != nil {
					putErr = openErr
				} else {
					putErr = streamer.PutStream(ctx, object.key, io.NopCloser(f), object.size, object.sha256, object.mediaType)
					if closeErr := f.Close(); closeErr != nil && putErr == nil {
						putErr = closeErr
					}
				}
			} else {
				data, readErr := os.ReadFile(object.filePath)
				if readErr != nil {
					putErr = readErr
				} else {
					putErr = e.storage.Put(ctx, object.key, data, object.mediaType)
				}
			}
		} else {
			putErr = e.storage.Put(ctx, object.key, object.body, object.mediaType)
		}
		if putErr != nil {
			if object.bestEffort {
				slog.Default().Warn("object write failed; the operation continues without it", "operation", "put", "key", object.key, "error", putErr.Error())
				unstored = append(unstored, object.key)
				continue
			}
			slog.Default().Warn("object write failed; nothing was committed", "operation", "put", "key", object.key, "error", putErr.Error())
			failedKeys := make(map[string]bool, len(unstored))
			for _, u := range unstored {
				failedKeys[u] = true
			}
			succeeded := make([]objectWrite, 0, i)
			for _, written := range objects[:i] {
				if !failedKeys[written.key] {
					succeeded = append(succeeded, written)
				}
			}
			e.discardObjects(ctx, succeeded, true)
			return nil, nil, putErr
		}
	}
	for _, key := range removals {
		if delErr := e.storage.Delete(ctx, key); delErr != nil {
			return nil, nil, delErr
		}
	}
	return nil, unstored, nil
}

// discardObjects deletes objects an operation wrote but never committed.
// With checkReferences set, an object that committed metadata names is kept:
// a concurrent request may have stored the very same key and adopted it.
func (e *objectWriteExecutor) discardObjects(ctx context.Context, objects []objectWrite, checkReferences bool) {
	if e == nil || e.storage == nil {
		return
	}
	for _, object := range objects {
		if checkReferences && e.objectReferenced(ctx, object.key) {
			continue
		}
		delCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		if err := e.storage.Delete(delCtx, object.key); err != nil {
			slog.Default().Error("orphaned object after an uncommitted write; unreferenced and never served", "key", object.key, "error", err.Error())
		}
		cancel()
	}
}

func (e *objectWriteExecutor) objectReferenced(_ context.Context, key string) bool {
	if e == nil || (e.db == nil && e.refFn == nil) {
		return false
	}
	checkCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var (
		referenced bool
		err        error
	)
	if e.refFn != nil {
		referenced, err = e.refFn(checkCtx, key)
	} else {
		err = e.db.QueryRow(checkCtx, `SELECT
 EXISTS(SELECT 1 FROM asset_versions WHERE object_key=$1)
 OR EXISTS(SELECT 1 FROM drawing_revisions WHERE svg_object_key=$1 OR png_object_key=$1 OR schema_object_key=$1)
 OR EXISTS(SELECT 1 FROM mermaid_render_cache WHERE object_key=$1)
 OR EXISTS(SELECT 1 FROM asset_preview_attempts WHERE thumbnail_key=$1 OR large_key=$1)
 OR EXISTS(SELECT 1 FROM document_transfer_jobs WHERE artifact_storage_key=$1 OR preview_payload->>'storageKey'=$1)
 OR EXISTS(SELECT 1 FROM publication_build_artifacts WHERE object_key=$1)`, key).Scan(&referenced)
	}
	if err != nil {
		slog.Default().Warn("failed to verify object references during abort cleanup; preserving object", "key", key, "error", err.Error())
		return true
	}
	return referenced
}

// runTwoPhaseObjectTx executes an operation using the validation-pass ->
// off-transaction object storage I/O -> authoritative-pass state machine,
// retrying when concurrent writers alter planned object keys or verifications.
func runTwoPhaseObjectTx[T any](
	ctx context.Context,
	exec *objectWriteExecutor,
	shouldCleanup func(res T, err error) bool,
	conflictRes func() (T, error),
	storageUnavailableRes func() (T, error),
	rejectToResult func(reject *DomainError) (T, error),
	attemptFn func(state *objectWriteState) (T, error),
) (T, error) {
	state := &objectWriteState{planned: map[string]string{}}
	for attempt := 1; ; attempt++ {
		res, err := attemptFn(state)
		switch {
		case errors.Is(err, errObjectsStaged):
			// Validation pass has rolled back; perform object I/O outside any DB lock.
			reject, unstored, writeErr := exec.writeObjects(ctx, state.staged, state.removals, state.verifications)
			if writeErr != nil {
				return storageUnavailableRes()
			}
			if reject != nil {
				return rejectToResult(reject)
			}
			state.uploaded, state.used = map[string]bool{}, map[string]bool{}
			state.verified = map[string]bool{}
			state.failed = map[string]bool{}
			for _, key := range unstored {
				state.failed[key] = true
			}
			for _, pending := range state.verifications {
				state.verified[pending.identity] = true
			}
			state.verifications = nil
			for _, object := range state.staged {
				if !state.failed[object.key] {
					state.uploaded[object.key] = true
				}
			}
			state.removed = map[string]bool{}
			for _, key := range state.removals {
				state.removed[key] = true
			}
			state.staged, state.removals = nil, nil
		case errors.Is(err, errStagedObjectsChanged):
			exec.discardObjects(ctx, unconfirmedObjects(state), true)
			if attempt >= maxObjectWriteAttempts {
				return conflictRes()
			}
			settleBackoff()
			state = &objectWriteState{planned: map[string]string{}}
		default:
			if state.uploaded != nil && (shouldCleanup(res, err) || len(unconfirmedObjects(state)) > 0) {
				exec.discardObjects(ctx, unconfirmedObjects(state), true)
			}
			return res, err
		}
	}
}
