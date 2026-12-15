package core

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"os"
	"time"
)

// objectWrite is one object an operation decided to write on its validation
// pass. Objects are never written while a transaction is open: they are
// stored between the validation transaction and the authoritative one, and
// the authoritative transaction commits their metadata under the usual locks.
type objectWrite struct {
	key       string
	body      []byte
	filePath  string
	size      int64
	sha256    string
	mediaType string
	// bestEffort marks an object whose caller degrades to a warning when it
	// cannot be stored, instead of failing the whole operation.
	bestEffort bool
}

// objectWriteState is shared by the validation and the authoritative pass of
// one operation. uploaded is nil on the validation pass; planned keeps the
// identities the validation pass generated so both passes build the same
// object keys; used lists the objects the authoritative pass adopted.
type objectWriteState struct {
	planned  map[string]string
	staged   []objectWrite
	uploaded map[string]bool
	used     map[string]bool
	// removals are the objects the validation pass decided to delete, and
	// removed the ones deleted before the authoritative pass opened.
	removals []string
	removed  map[string]bool
	// verifications are the object reads the validation pass needs before it
	// commits, and verified the ones done before the authoritative pass
	// opened, keyed by the identity of what was read.
	verifications []objectVerification
	verified      map[string]bool
	// failed lists the best-effort objects that could not be written.
	failed map[string]bool
}

// objectVerification is one read that must succeed before the metadata of an
// operation is committed. identity names what is read, by its committed
// values, so the authoritative pass can tell it is verifying the same thing.
type objectVerification struct {
	identity string
	read     func(ctx context.Context, storage ObjectStore) *projectResponse
}

var (
	// errObjectsStaged ends the validation pass once its handler decided the
	// objects to write.
	errObjectsStaged = errors.New("object writes staged")
	// errStagedObjectsChanged ends an authoritative pass whose handler built
	// an object key the validation pass did not.
	errStagedObjectsChanged = errors.New("staged object writes changed")
	// errObjectNotStored reports a best-effort object that could not be
	// written; its caller degrades to a warning.
	errObjectNotStored = errors.New("object could not be stored")
)

// maxObjectWriteAttempts bounds how often an operation starts over after a
// concurrent write moved what its validation pass planned around. Concurrent
// Revisions of one drawing or Asset each need a turn, so the bound is well
// above the usual handful of parallel writers.
const maxObjectWriteAttempts = 16

// settleBackoff spreads out operations that start over at the same time, so
// concurrent writers do not collide again on their next validation pass.
func settleBackoff() {
	time.Sleep(time.Duration(rand.IntN(20)) * time.Millisecond)
}

// put stages one object write. On the validation pass it only records the
// object; the transaction is rolled back right after. On the authoritative
// pass it confirms that the key is one of the objects written before that
// transaction opened. A session outside projectOperation, such as an MCP
// tool running its own transaction, writes inside the caller's transaction
// like before.
func (s *projectSession) put(key string, body []byte, mediaType string) error {
	if s.objects == nil {
		return s.storage.Put(s.ctx, key, body, mediaType)
	}
	return s.putObject(objectWrite{key: key, body: body, mediaType: mediaType})
}

// putFile stages one object write backed by an on-disk file so large uploads
// stream via PutStream / multipart without keeping a full byte slice on heap.
func (s *projectSession) putFile(key, filePath string, size int64, sha256Hex, mediaType string) error {
	if s.objects == nil {
		if streamer, ok := s.storage.(ObjectStreamStore); ok {
			f, err := os.Open(filePath)
			if err != nil {
				return err
			}
			putErr := streamer.PutStream(s.ctx, key, io.NopCloser(f), size, sha256Hex, mediaType)
			closeErr := f.Close()
			if putErr != nil {
				return putErr
			}
			return closeErr
		}
		data, err := os.ReadFile(filePath)
		if err != nil {
			return err
		}
		return s.storage.Put(s.ctx, key, data, mediaType)
	}
	return s.putObject(objectWrite{
		key:       key,
		filePath:  filePath,
		size:      size,
		sha256:    sha256Hex,
		mediaType: mediaType,
	})
}

// putBestEffort is put for an object whose absence the caller turns into a
// warning: the operation still runs when the object cannot be stored, and the
// caller then sees errObjectNotStored.
func (s *projectSession) putBestEffort(key string, body []byte, mediaType string) error {
	return s.putObject(objectWrite{key: key, body: body, mediaType: mediaType, bestEffort: true})
}

func (s *projectSession) putObject(object objectWrite) error {
	if s.objects == nil {
		return s.storage.Put(s.ctx, object.key, object.body, object.mediaType)
	}
	if s.objects.uploaded == nil {
		s.objects.staged = append(s.objects.staged, object)
		return nil
	}
	if s.objects.failed[object.key] {
		return errObjectNotStored
	}
	if !s.objects.uploaded[object.key] {
		if object.bestEffort {
			return errObjectNotStored
		}
		return errStagedObjectsChanged
	}
	s.objects.used[object.key] = true
	return nil
}

// removeObject deletes one object outside every transaction. On the
// validation pass it only records the key, and the object is deleted before
// the authoritative pass opens: when that pass fails, the object is gone and
// the row stays, exactly like the in-transaction delete it replaces.
func (s *projectSession) removeObject(key string) error {
	if s.objects == nil {
		return s.storage.Delete(s.ctx, key)
	}
	if s.objects.uploaded == nil {
		s.objects.removals = append(s.objects.removals, key)
		return nil
	}
	if !s.objects.removed[key] {
		return errStagedObjectsChanged
	}
	return nil
}

// verifyObject reads an object and checks it before the caller commits. On
// the validation pass it only records the read; the object is read with no
// transaction open, and the authoritative pass confirms that the committed
// identity it re-read is the one that was verified. A nil result means the
// object is verified; a problem is returned unchanged to the caller.
func (s *projectSession) verifyObject(identity string, read func(ctx context.Context, storage ObjectStore) *projectResponse) (*projectResponse, error) {
	if s.objects == nil {
		return read(s.ctx, s.storage), nil
	}
	if s.objects.uploaded == nil {
		for _, pending := range s.objects.verifications {
			if pending.identity == identity {
				return nil, nil
			}
		}
		s.objects.verifications = append(s.objects.verifications, objectVerification{identity: identity, read: read})
		return nil, nil
	}
	if !s.objects.verified[identity] {
		return nil, errStagedObjectsChanged
	}
	return nil, nil
}

// plannedID returns the entity id both passes share for name, so an object
// key built from it is the same in the validation and the authoritative
// transaction.
func (s *projectSession) plannedID(name, prefix string) string {
	if s.objects == nil {
		return newEntityID(prefix)
	}
	if value, ok := s.objects.planned[name]; ok {
		return value
	}
	value := newEntityID(prefix)
	s.objects.planned[name] = value
	return value
}

// writeObjects verifies the staged reads, stores the staged objects and
// deletes the staged removals, in that order and with no transaction open. A
// failed write removes the objects it already wrote: none of them has
// metadata. unstated lists the best-effort objects the store declined.
func (a *API) writeObjects(ctx context.Context, objects []objectWrite, removals []string, verifications []objectVerification) (reject *projectResponse, unstored []string, err error) {
	if a.storage == nil {
		return nil, nil, errors.New("object storage unavailable")
	}
	// The reads come first: nothing is stored for an operation whose
	// verification then fails.
	for _, pending := range verifications {
		if problem := pending.read(ctx, a.storage); problem != nil {
			return problem, nil, nil
		}
	}
	for i, object := range objects {
		var err error
		if object.filePath != "" {
			if streamer, ok := a.storage.(ObjectStreamStore); ok {
				f, openErr := os.Open(object.filePath)
				if openErr != nil {
					err = openErr
				} else {
					err = streamer.PutStream(ctx, object.key, io.NopCloser(f), object.size, object.sha256, object.mediaType)
					if closeErr := f.Close(); closeErr != nil && err == nil {
						err = closeErr
					}
				}
			} else {
				data, readErr := os.ReadFile(object.filePath)
				if readErr != nil {
					err = readErr
				} else {
					err = a.storage.Put(ctx, object.key, data, object.mediaType)
				}
			}
		} else {
			err = a.storage.Put(ctx, object.key, object.body, object.mediaType)
		}
		if err != nil {
			if object.bestEffort {
				slog.Default().Warn("object write failed; the operation continues without it", "operation", "put", "key", object.key, "error", err.Error())
				unstored = append(unstored, object.key)
				continue
			}
			slog.Default().Warn("object write failed; nothing was committed", "operation", "put", "key", object.key, "error", err.Error())
			a.discardObjects(ctx, objects[:i], false)
			return nil, nil, err
		}
	}
	for _, key := range removals {
		if err := a.storage.Delete(ctx, key); err != nil {
			return nil, nil, err
		}
	}
	return nil, unstored, nil
}

// discardObjects deletes objects an operation wrote but never committed.
// With checkReferences set, an object that committed metadata names is kept:
// a concurrent request may have stored the very same key and adopted it.
func (a *API) discardObjects(ctx context.Context, objects []objectWrite, checkReferences bool) {
	if a.storage == nil {
		return
	}
	for _, object := range objects {
		if checkReferences && a.objectReferenced(ctx, object.key) {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		if err := a.storage.Delete(ctx, object.key); err != nil {
			slog.Default().Error("orphaned object after an uncommitted write; unreferenced and never served", "key", object.key, "error", err.Error())
		}
		cancel()
	}
}

// objectReferenced reports whether committed metadata names the object key.
func (a *API) objectReferenced(ctx context.Context, key string) bool {
	if a.db == nil {
		return false
	}
	var referenced bool
	err := a.db.QueryRow(ctx, `SELECT
 EXISTS(SELECT 1 FROM asset_versions WHERE object_key=$1)
 OR EXISTS(SELECT 1 FROM drawing_revisions WHERE svg_object_key=$1 OR png_object_key=$1 OR schema_object_key=$1)
 OR EXISTS(SELECT 1 FROM mermaid_render_cache WHERE object_key=$1)
 OR EXISTS(SELECT 1 FROM asset_preview_attempts WHERE thumbnail_key=$1 OR large_key=$1)
 OR EXISTS(SELECT 1 FROM document_transfer_jobs WHERE artifact_storage_key=$1 OR preview_payload->>'storageKey'=$1)
 OR EXISTS(SELECT 1 FROM publication_build_artifacts WHERE object_key=$1)`, key).Scan(&referenced)
	return err == nil && referenced
}

// stageObjectCleanup registers a reference-checked abort compensation for an
// object key uploaded by the operation, so a failed commit never deletes a key
// that a concurrent transaction adopted.
func (s *projectSession) stageObjectCleanup(key string) {
	if s == nil || key == "" {
		return
	}
	if s.api != nil {
		api := s.api
		s.cleanup = append(s.cleanup, func() {
			api.discardObjects(context.Background(), []objectWrite{{key: key}}, true)
		})
		return
	}
	if s.storage != nil {
		store := s.storage
		s.cleanup = append(s.cleanup, func() {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			_ = store.Delete(ctx, key)
		})
	}
}

// deferredRead answers with a body produced after the transaction commits:
// read calls object storage once no transaction or pooled connection is
// held. It returns the finished response, a problem response, or an error.
func (s *projectSession) deferredRead(read func(ctx context.Context, storage ObjectStore) (*projectResponse, error)) (*projectResponse, error) {
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	response := &projectResponse{status: http.StatusOK}
	storage := s.storage
	response.deferred = func(ctx context.Context) (*projectResponse, error) {
		return read(ctx, storage)
	}
	return response, nil
}
