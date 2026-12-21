package storage

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"reflect"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// MemoryObject captures one stored payload and its metadata inside MemoryStore.
type MemoryObject struct {
	Body         []byte
	MediaType    string
	ETag         string
	LastModified time.Time
}

// MemoryStoreStats counts ObjectStore method invocations on a MemoryStore.
type MemoryStoreStats struct {
	Puts           int64
	PutStreams     int64
	Gets           int64
	GetLimiteds    int64
	GetStreams     int64
	GetRanges      int64
	StatMetas      int64
	ListObjectsV2s int64
	Deletes        int64
}

// MemoryStore is a concurrency-safe, full-capability in-memory ObjectStore
// matching Client's contracts (ErrNotFound, ErrBodyTooLarge, PutStream digest
// verification, GetRange bounds checking, and content-derived ETags).
type MemoryStore struct {
	prefix string

	mu      sync.RWMutex
	objects map[string]MemoryObject

	puts           atomic.Int64
	putStreams     atomic.Int64
	gets           atomic.Int64
	getLimiteds    atomic.Int64
	getStreams     atomic.Int64
	getRanges      atomic.Int64
	statMetas      atomic.Int64
	listObjectsV2s atomic.Int64
	deletes        atomic.Int64
}

// NewMemoryStore constructs an empty in-memory ObjectStore with an optional key prefix.
func NewMemoryStore(prefix ...string) *MemoryStore {
	p := ""
	if len(prefix) > 0 {
		p = prefix[0]
	}
	return &MemoryStore{
		prefix:  p,
		objects: map[string]MemoryObject{},
	}
}

func (m *MemoryStore) Key(relative string) string {
	return m.prefix + relative
}

func (m *MemoryStore) Put(ctx context.Context, key string, body []byte, mediaType string) error {
	if ctx != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	m.puts.Add(1)
	cp := append([]byte(nil), body...)
	etag := `"` + hexSHA256(cp) + `"`
	m.mu.Lock()
	if m.objects == nil {
		m.objects = map[string]MemoryObject{}
	}
	m.objects[key] = MemoryObject{Body: cp, MediaType: mediaType, ETag: etag, LastModified: time.Now().UTC()}
	m.mu.Unlock()
	return nil
}

func (m *MemoryStore) PutStream(ctx context.Context, key string, body io.Reader, size int64, sha256Hex, mediaType string) error {
	if ctx != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	if body == nil {
		return errors.New("object storage put: body is required")
	}
	if size < 0 {
		return errors.New("object storage put: size must be known and non-negative")
	}
	if len(sha256Hex) != 64 || !isHexDigest(sha256Hex) {
		return errors.New("object storage put: sha256 digest must be 64 lowercase hex characters")
	}
	m.putStreams.Add(1)
	raw, err := io.ReadAll(io.LimitReader(body, size+1))
	if err != nil {
		return err
	}
	gotSHA := hexSHA256(raw)
	if int64(len(raw)) != size || gotSHA != sha256Hex {
		return fmt.Errorf("object storage put-stream: uploaded payload %d/%s differs from declared %d/%s", len(raw), gotSHA, size, sha256Hex)
	}
	m.mu.Lock()
	if m.objects == nil {
		m.objects = map[string]MemoryObject{}
	}
	m.objects[key] = MemoryObject{
		Body:         raw,
		MediaType:    mediaType,
		ETag:         `"` + sha256Hex + `"`,
		LastModified: time.Now().UTC(),
	}
	m.mu.Unlock()
	return nil
}

func (m *MemoryStore) Get(ctx context.Context, key string) ([]byte, error) {
	if ctx != nil && ctx.Err() != nil {
		return nil, ctx.Err()
	}
	m.gets.Add(1)
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	return append([]byte(nil), obj.Body...), nil
}

func (m *MemoryStore) GetLimited(ctx context.Context, key string, limit int) ([]byte, error) {
	if ctx != nil && ctx.Err() != nil {
		return nil, ctx.Err()
	}
	m.getLimiteds.Add(1)
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	if limit < 0 || len(obj.Body) > limit {
		return nil, ErrBodyTooLarge
	}
	return append([]byte(nil), obj.Body...), nil
}

func (m *MemoryStore) GetStream(ctx context.Context, key string, limit int64) (io.ReadCloser, error) {
	if ctx != nil && ctx.Err() != nil {
		return nil, ctx.Err()
	}
	m.getStreams.Add(1)
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	cp := append([]byte(nil), obj.Body...)
	rc := io.NopCloser(bytes.NewReader(cp))
	if limit > 0 {
		return &limitReadCloser{body: rc, remaining: limit}, nil
	}
	return rc, nil
}

func (m *MemoryStore) GetRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	if ctx != nil && ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if offset < 0 || length <= 0 {
		return nil, fmt.Errorf("object storage get-range: invalid offset %d or length %d", offset, length)
	}
	m.getRanges.Add(1)
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrNotFound
	}
	size := int64(len(obj.Body))
	if offset > size || length > size-offset {
		avail := size - offset
		if avail < 0 {
			avail = 0
		}
		return nil, fmt.Errorf("object storage get-range: response length %d != expected %d", avail, length)
	}
	slice := append([]byte(nil), obj.Body[offset:offset+length]...)
	return io.NopCloser(bytes.NewReader(slice)), nil
}

func (m *MemoryStore) StatMeta(ctx context.Context, key string) (string, int64, error) {
	if ctx != nil && ctx.Err() != nil {
		return "", 0, ctx.Err()
	}
	m.statMetas.Add(1)
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return "", 0, ErrNotFound
	}
	return obj.ETag, int64(len(obj.Body)), nil
}

func (m *MemoryStore) ListObjectsV2(ctx context.Context, input ListObjectsV2Input) (ListObjectsV2Output, error) {
	if ctx != nil && ctx.Err() != nil {
		return ListObjectsV2Output{}, ctx.Err()
	}
	if input.MaxKeys < 0 {
		return ListObjectsV2Output{}, fmt.Errorf("object storage list-objects-v2: max-keys %d must be non-negative", input.MaxKeys)
	}
	var afterKey string
	hasAfter := false
	if input.ContinuationToken != "" {
		raw, err := base64.StdEncoding.DecodeString(input.ContinuationToken)
		if err != nil || !strings.HasPrefix(string(raw), "k:") {
			return ListObjectsV2Output{}, errors.New("object storage list-objects-v2: invalid continuation token")
		}
		afterKey = strings.TrimPrefix(string(raw), "k:")
		hasAfter = true
	}
	m.listObjectsV2s.Add(1)
	m.mu.RLock()
	keys := make([]string, 0, len(m.objects))
	for k := range m.objects {
		if input.Prefix != "" && !strings.HasPrefix(k, input.Prefix) {
			continue
		}
		if hasAfter && k <= afterKey {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	limit := input.MaxKeys
	if limit == 0 {
		limit = 1000
	}
	truncated := false
	if len(keys) > limit {
		keys = keys[:limit]
		truncated = true
	}
	objects := make([]ListedObject, 0, len(keys))
	for _, k := range keys {
		obj := m.objects[k]
		objects = append(objects, ListedObject{
			Key:          k,
			Size:         int64(len(obj.Body)),
			ETag:         obj.ETag,
			LastModified: obj.LastModified,
		})
	}
	m.mu.RUnlock()
	var nextToken string
	if truncated && len(objects) > 0 {
		nextToken = base64.StdEncoding.EncodeToString([]byte("k:" + objects[len(objects)-1].Key))
	}
	return ListObjectsV2Output{
		Objects:               objects,
		IsTruncated:           truncated,
		NextContinuationToken: nextToken,
	}, nil
}

func (m *MemoryStore) Delete(ctx context.Context, key string) error {
	if ctx != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	m.deletes.Add(1)
	m.mu.Lock()
	delete(m.objects, key)
	m.mu.Unlock()
	return nil
}

// Stats returns exact invocation counts per ObjectStore method.
func (m *MemoryStore) Stats() MemoryStoreStats {
	return MemoryStoreStats{
		Puts:           m.puts.Load(),
		PutStreams:     m.putStreams.Load(),
		Gets:           m.gets.Load(),
		GetLimiteds:    m.getLimiteds.Load(),
		GetStreams:     m.getStreams.Load(),
		GetRanges:      m.getRanges.Load(),
		StatMetas:      m.statMetas.Load(),
		ListObjectsV2s: m.listObjectsV2s.Load(),
		Deletes:        m.deletes.Load(),
	}
}

// ResetStats clears recorded invocation counters without altering stored objects.
func (m *MemoryStore) ResetStats() {
	m.puts.Store(0)
	m.putStreams.Store(0)
	m.gets.Store(0)
	m.getLimiteds.Store(0)
	m.getStreams.Store(0)
	m.getRanges.Store(0)
	m.statMetas.Store(0)
	m.listObjectsV2s.Store(0)
	m.deletes.Store(0)
}

// Set seeds an object directly without incrementing Put/PutStream stats.
func (m *MemoryStore) Set(key string, body []byte, mediaType string) {
	cp := append([]byte(nil), body...)
	etag := `"` + hexSHA256(cp) + `"`
	m.mu.Lock()
	if m.objects == nil {
		m.objects = map[string]MemoryObject{}
	}
	m.objects[key] = MemoryObject{Body: cp, MediaType: mediaType, ETag: etag, LastModified: time.Now().UTC()}
	m.mu.Unlock()
}

// Tamper replaces stored bytes and updates ETag (for cache/tamper tests).
func (m *MemoryStore) Tamper(key string, body []byte) {
	cp := append([]byte(nil), body...)
	m.mu.Lock()
	obj := m.objects[key]
	obj.Body = cp
	obj.ETag = `"` + hexSHA256(cp) + `"`
	if m.objects == nil {
		m.objects = map[string]MemoryObject{}
	}
	m.objects[key] = obj
	m.mu.Unlock()
}

// Snapshot returns a defensive copy of key without incrementing Gets stats.
func (m *MemoryStore) Snapshot(key string) ([]byte, bool) {
	m.mu.RLock()
	obj, ok := m.objects[key]
	m.mu.RUnlock()
	if !ok {
		return nil, false
	}
	return append([]byte(nil), obj.Body...), true
}

// Has reports whether key is currently stored without incrementing read stats.
func (m *MemoryStore) Has(key string) bool {
	m.mu.RLock()
	_, ok := m.objects[key]
	m.mu.RUnlock()
	return ok
}

// Keys returns sorted stored keys for deterministic test assertions.
func (m *MemoryStore) Keys() []string {
	m.mu.RLock()
	out := make([]string, 0, len(m.objects))
	for k := range m.objects {
		out = append(out, k)
	}
	m.mu.RUnlock()
	sort.Strings(out)
	return out
}

// Count returns the number of stored keys.
func (m *MemoryStore) Count() int {
	m.mu.RLock()
	n := len(m.objects)
	m.mu.RUnlock()
	return n
}

// StoreHooks intercepts ObjectStore operations across both buffered and
// streaming/range/stat paths so test fault injection and transaction assertions
// cannot be bypassed.
type StoreHooks struct {
	KeyFn        func(base ObjectStore, relative string) string
	BeforeWrite  func(ctx context.Context, op, key string) error
	AfterWrite   func(ctx context.Context, op, key string)
	BeforeRead   func(ctx context.Context, op, key string) error
	BeforeDelete func(ctx context.Context, key string) error
	AfterDelete  func(ctx context.Context, key string)
}

type hookedObjectStore struct {
	base  ObjectStore
	hooks StoreHooks
}

// WrapHooks wraps base with hooks while preserving nil/typed-nil stores as nil.
func WrapHooks(base ObjectStore, hooks StoreHooks) ObjectStore {
	if base == nil {
		return nil
	}
	if v := reflect.ValueOf(base); v.Kind() == reflect.Ptr && v.IsNil() {
		return nil
	}
	return &hookedObjectStore{base: base, hooks: hooks}
}

func (h *hookedObjectStore) Key(relative string) string {
	if h.hooks.KeyFn != nil {
		return h.hooks.KeyFn(h.base, relative)
	}
	return h.base.Key(relative)
}

func (h *hookedObjectStore) Put(ctx context.Context, key string, body []byte, mediaType string) error {
	if h.hooks.BeforeWrite != nil {
		if err := h.hooks.BeforeWrite(ctx, "Put", key); err != nil {
			return err
		}
	}
	if err := h.base.Put(ctx, key, body, mediaType); err != nil {
		return err
	}
	if h.hooks.AfterWrite != nil {
		h.hooks.AfterWrite(ctx, "Put", key)
	}
	return nil
}

func (h *hookedObjectStore) PutStream(ctx context.Context, key string, body io.Reader, size int64, sha256Hex, mediaType string) error {
	if h.hooks.BeforeWrite != nil {
		if err := h.hooks.BeforeWrite(ctx, "PutStream", key); err != nil {
			return err
		}
	}
	if err := h.base.PutStream(ctx, key, body, size, sha256Hex, mediaType); err != nil {
		return err
	}
	if h.hooks.AfterWrite != nil {
		h.hooks.AfterWrite(ctx, "PutStream", key)
	}
	return nil
}

func (h *hookedObjectStore) Get(ctx context.Context, key string) ([]byte, error) {
	if h.hooks.BeforeRead != nil {
		if err := h.hooks.BeforeRead(ctx, "Get", key); err != nil {
			return nil, err
		}
	}
	return h.base.Get(ctx, key)
}

func (h *hookedObjectStore) GetLimited(ctx context.Context, key string, limit int) ([]byte, error) {
	if h.hooks.BeforeRead != nil {
		if err := h.hooks.BeforeRead(ctx, "GetLimited", key); err != nil {
			return nil, err
		}
	}
	return h.base.GetLimited(ctx, key, limit)
}

func (h *hookedObjectStore) GetStream(ctx context.Context, key string, limit int64) (io.ReadCloser, error) {
	if h.hooks.BeforeRead != nil {
		if err := h.hooks.BeforeRead(ctx, "GetStream", key); err != nil {
			return nil, err
		}
	}
	return h.base.GetStream(ctx, key, limit)
}

func (h *hookedObjectStore) GetRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	if h.hooks.BeforeRead != nil {
		if err := h.hooks.BeforeRead(ctx, "GetRange", key); err != nil {
			return nil, err
		}
	}
	return h.base.GetRange(ctx, key, offset, length)
}

func (h *hookedObjectStore) StatMeta(ctx context.Context, key string) (string, int64, error) {
	if h.hooks.BeforeRead != nil {
		if err := h.hooks.BeforeRead(ctx, "StatMeta", key); err != nil {
			return "", 0, err
		}
	}
	return h.base.StatMeta(ctx, key)
}

func (h *hookedObjectStore) ListObjectsV2(ctx context.Context, input ListObjectsV2Input) (ListObjectsV2Output, error) {
	if h.hooks.BeforeRead != nil {
		if err := h.hooks.BeforeRead(ctx, "ListObjectsV2", input.Prefix); err != nil {
			return ListObjectsV2Output{}, err
		}
	}
	return h.base.ListObjectsV2(ctx, input)
}

func (h *hookedObjectStore) Delete(ctx context.Context, key string) error {
	if h.hooks.BeforeDelete != nil {
		if err := h.hooks.BeforeDelete(ctx, key); err != nil {
			return err
		}
	}
	if err := h.base.Delete(ctx, key); err != nil {
		return err
	}
	if h.hooks.AfterDelete != nil {
		h.hooks.AfterDelete(ctx, key)
	}
	return nil
}

var (
	_ ObjectStore   = (*MemoryStore)(nil)
	_ ObjectDeleter = (*MemoryStore)(nil)
	_ ObjectStore   = (*hookedObjectStore)(nil)
	_ ObjectDeleter = (*hookedObjectStore)(nil)
)
