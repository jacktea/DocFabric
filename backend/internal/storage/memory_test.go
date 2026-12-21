package storage

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestMemoryStoreContractsAndStats(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore("tenant/")
	if got := store.Key("assets/a/v1.txt"); got != "tenant/assets/a/v1.txt" {
		t.Fatalf("Key = %q", got)
	}

	payload := []byte("hello-object-storage-world")
	mutable := append([]byte(nil), payload...)
	key := store.Key("doc.bin")
	if err := store.Put(ctx, key, mutable, "application/octet-stream"); err != nil {
		t.Fatal(err)
	}
	// Mutating caller slice after Put must not corrupt stored object.
	mutable[0] = 'X'

	got, err := store.Get(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("Get = %q, want %q", got, payload)
	}
	got[0] = 'Y'
	snap, ok := store.Snapshot(key)
	if !ok || !bytes.Equal(snap, payload) {
		t.Fatalf("caller slice mutation polluted store: %q", snap)
	}

	etag1, size1, err := store.StatMeta(ctx, key)
	if err != nil || etag1 == "" || size1 != int64(len(payload)) {
		t.Fatalf("StatMeta = (%q, %d, %v)", etag1, size1, err)
	}

	if _, err := store.GetLimited(ctx, key, len(payload)-1); !errors.Is(err, ErrBodyTooLarge) {
		t.Fatalf("GetLimited over budget err = %v, want ErrBodyTooLarge", err)
	}
	if _, err := store.GetLimited(ctx, key, -1); !errors.Is(err, ErrBodyTooLarge) {
		t.Fatalf("GetLimited negative limit err = %v, want ErrBodyTooLarge", err)
	}
	limited, err := store.GetLimited(ctx, key, len(payload))
	if err != nil || !bytes.Equal(limited, payload) {
		t.Fatalf("GetLimited exact err=%v", err)
	}

	rc, err := store.GetStream(ctx, key, int64(len(payload)-2))
	if err != nil {
		t.Fatal(err)
	}
	_, streamErr := io.ReadAll(rc)
	_ = rc.Close()
	if !errors.Is(streamErr, ErrBodyTooLarge) {
		t.Fatalf("GetStream over budget err = %v, want ErrBodyTooLarge", streamErr)
	}

	unbounded, err := store.GetStream(ctx, key, 0)
	if err != nil {
		t.Fatal(err)
	}
	streamedBytes, err := io.ReadAll(unbounded)
	_ = unbounded.Close()
	if err != nil || !bytes.Equal(streamedBytes, payload) {
		t.Fatalf("unbounded GetStream mismatch: %v", err)
	}

	if _, err := store.GetRange(ctx, key, -1, 4); err == nil {
		t.Fatal("expected negative GetRange offset error")
	}
	if _, err := store.GetRange(ctx, key, 0, int64(len(payload)+1)); err == nil {
		t.Fatal("expected out-of-bounds GetRange error")
	}
	rngRC, err := store.GetRange(ctx, key, 6, 6)
	if err != nil {
		t.Fatal(err)
	}
	rngBytes, err := io.ReadAll(rngRC)
	_ = rngRC.Close()
	if err != nil || string(rngBytes) != "object" {
		t.Fatalf("GetRange = %q, err=%v", string(rngBytes), err)
	}

	// Tamper updates bytes and ETag cleanly.
	tampered := []byte("tampered-object-storage-world!")
	store.Tamper(key, tampered)
	etag2, size2, err := store.StatMeta(ctx, key)
	if err != nil || etag2 == etag1 || size2 != int64(len(tampered)) {
		t.Fatalf("Tamper StatMeta = (%q, %d, %v)", etag2, size2, err)
	}

	// Missing keys return ErrNotFound; Delete is idempotent.
	if _, err := store.Get(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get missing err = %v", err)
	}
	if _, _, err := store.StatMeta(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("StatMeta missing err = %v", err)
	}
	if err := store.Delete(ctx, "missing"); err != nil {
		t.Fatalf("idempotent Delete failed: %v", err)
	}

	stats := store.Stats()
	if stats.Puts != 1 || stats.Gets != 2 || stats.GetLimiteds != 3 || stats.GetStreams != 2 || stats.GetRanges != 2 || stats.StatMetas != 3 || stats.Deletes != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestMemoryStoreListObjectsV2Pagination(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore("tenant/")
	for _, k := range []string{"p1/a", "p1/b", "p1/c", "p2/d"} {
		if err := store.Put(ctx, store.Key(k), []byte("payload-"+k), "text/plain"); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := store.ListObjectsV2(ctx, ListObjectsV2Input{MaxKeys: -1}); err == nil {
		t.Fatal("negative MaxKeys must fail")
	}
	if _, err := store.ListObjectsV2(ctx, ListObjectsV2Input{ContinuationToken: "bad-token"}); err == nil {
		t.Fatal("invalid ContinuationToken must fail")
	}

	page1, err := store.ListObjectsV2(ctx, ListObjectsV2Input{Prefix: store.Key("p1/"), MaxKeys: 2})
	if err != nil {
		t.Fatal(err)
	}
	if !page1.IsTruncated || page1.NextContinuationToken == "" || len(page1.Objects) != 2 {
		t.Fatalf("unexpected page1: %+v", page1)
	}
	if page1.Objects[0].Key != "tenant/p1/a" || page1.Objects[1].Key != "tenant/p1/b" {
		t.Fatalf("unexpected page1 order: %+v", page1.Objects)
	}

	page2, err := store.ListObjectsV2(ctx, ListObjectsV2Input{
		Prefix:            store.Key("p1/"),
		ContinuationToken: page1.NextContinuationToken,
		MaxKeys:           2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if page2.IsTruncated || page2.NextContinuationToken != "" || len(page2.Objects) != 1 || page2.Objects[0].Key != "tenant/p1/c" {
		t.Fatalf("unexpected page2: %+v", page2)
	}

	all, err := ListAllObjects(ctx, store, store.Key(""))
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 4 {
		t.Fatalf("ListAllObjects got %d, want 4", len(all))
	}
	if store.Stats().ListObjectsV2s != 3 {
		t.Fatalf("ListObjectsV2s = %d, want 3", store.Stats().ListObjectsV2s)
	}

	var hookedListCalls int
	wrapped := WrapHooks(store, StoreHooks{
		BeforeRead: func(_ context.Context, op, _ string) error {
			if op == "ListObjectsV2" {
				hookedListCalls++
			}
			return nil
		},
	})
	if _, err := wrapped.ListObjectsV2(ctx, ListObjectsV2Input{Prefix: store.Key("p2/")}); err != nil {
		t.Fatal(err)
	}
	if hookedListCalls != 1 {
		t.Fatalf("WrapHooks did not intercept ListObjectsV2 (calls=%d)", hookedListCalls)
	}
}

func TestMemoryStorePutStreamAndZipRangeReaderAt(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()

	// Build a ZIP and upload via PutStream.
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, name := range []string{"a.txt", "b.txt"} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("content-" + name)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	zipBytes := buf.Bytes()
	wantSHA := hexSHA256(zipBytes)

	if err := store.PutStream(ctx, "bad.zip", nil, 10, wantSHA, "application/zip"); err == nil {
		t.Fatal("expected nil body error")
	}
	if err := store.PutStream(ctx, "bad.zip", bytes.NewReader(zipBytes), -1, wantSHA, "application/zip"); err == nil {
		t.Fatal("expected negative size error")
	}
	if err := store.PutStream(ctx, "bad.zip", bytes.NewReader(zipBytes), int64(len(zipBytes)), strings.ToUpper(wantSHA), "application/zip"); err == nil {
		t.Fatal("expected uppercase sha rejection")
	}
	if err := store.PutStream(ctx, "bad.zip", bytes.NewReader(zipBytes), int64(len(zipBytes)-1), wantSHA, "application/zip"); err == nil {
		t.Fatal("expected declared size mismatch rejection")
	}
	if err := store.PutStream(ctx, "archive.zip", bytes.NewReader(zipBytes), int64(len(zipBytes)), wantSHA, "application/zip"); err != nil {
		t.Fatal(err)
	}

	rr := NewRangeReaderAt(ctx, store, "archive.zip", int64(len(zipBytes)))
	zr, err := zip.NewReader(rr, int64(len(zipBytes)))
	if err != nil || len(zr.File) != 2 {
		t.Fatalf("zip.NewReader via MemoryStore RangeReaderAt: len=%d err=%v", len(zr.File), err)
	}
}

func TestMemoryStoreConcurrentRace(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			key := store.Key("item")
			payload := []byte("concurrent-payload")
			_ = store.Put(ctx, key, payload, "text/plain")
			_, _ = store.Get(ctx, key)
			_, _, _ = store.StatMeta(ctx, key)
			if rc, err := store.GetStream(ctx, key, 0); err == nil {
				_, _ = io.ReadAll(rc)
				_ = rc.Close()
			}
			_ = store.Delete(ctx, key)
		}(i)
	}
	wg.Wait()
}

func TestWrapHooksPreservesNilAndInterceptsAllPaths(t *testing.T) {
	if WrapHooks(nil, StoreHooks{}) != nil {
		t.Fatal("WrapHooks(nil) must return nil")
	}
	var typedNil *Client
	if WrapHooks(typedNil, StoreHooks{}) != nil {
		t.Fatal("WrapHooks(typed nil *Client) must return nil")
	}

	ctx := context.Background()
	base := NewMemoryStore()
	var writeOps, readOps, afterWrites, deletedKeys []string
	var blockErr error

	wrapped := WrapHooks(base, StoreHooks{
		BeforeWrite: func(_ context.Context, op, _ string) error {
			writeOps = append(writeOps, op)
			return blockErr
		},
		AfterWrite: func(_ context.Context, op, key string) {
			afterWrites = append(afterWrites, op+":"+key)
		},
		BeforeRead: func(_ context.Context, op, _ string) error {
			readOps = append(readOps, op)
			return blockErr
		},
		BeforeDelete: func(_ context.Context, _ string) error {
			return blockErr
		},
		AfterDelete: func(_ context.Context, key string) {
			deletedKeys = append(deletedKeys, key)
		},
	})

	payload := []byte("hooked-bytes")
	if err := wrapped.Put(ctx, "k1", payload, "text/plain"); err != nil {
		t.Fatal(err)
	}
	if err := wrapped.PutStream(ctx, "k2", bytes.NewReader(payload), int64(len(payload)), hexSHA256(payload), "text/plain"); err != nil {
		t.Fatal(err)
	}
	_, _ = wrapped.Get(ctx, "k1")
	_, _ = wrapped.GetLimited(ctx, "k1", 100)
	if rc, err := wrapped.GetStream(ctx, "k1", 0); err == nil {
		_ = rc.Close()
	}
	if rc, err := wrapped.GetRange(ctx, "k1", 0, 4); err == nil {
		_ = rc.Close()
	}
	_, _, _ = wrapped.StatMeta(ctx, "k1")
	_ = wrapped.Delete(ctx, "k1")

	if got := strings.Join(writeOps, ","); got != "Put,PutStream" {
		t.Fatalf("writeOps = %q", got)
	}
	if got := strings.Join(readOps, ","); got != "Get,GetLimited,GetStream,GetRange,StatMeta" {
		t.Fatalf("readOps = %q", got)
	}
	if len(afterWrites) != 2 || len(deletedKeys) != 1 {
		t.Fatalf("afterWrites=%v deletedKeys=%v", afterWrites, deletedKeys)
	}

	// Returning an error aborts before touching base or running After* hooks.
	blockErr = errors.New("injected abort")
	if err := wrapped.PutStream(ctx, "k3", bytes.NewReader(payload), int64(len(payload)), hexSHA256(payload), "text/plain"); !errors.Is(err, blockErr) {
		t.Fatalf("expected injected BeforeWrite error, got %v", err)
	}
	if base.Has("k3") || len(afterWrites) != 2 {
		t.Fatalf("failed BeforeWrite must not reach base or AfterWrite")
	}
}

func TestPutFileAndNewVerifiedReadCloser(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	payload := []byte("on-disk-streaming-payload")
	sha := hexSHA256(payload)

	tmpDir := t.TempDir()
	path := filepath.Join(tmpDir, "upload.bin")
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		t.Fatal(err)
	}

	if err := PutFile(ctx, nil, "k", path, int64(len(payload)), sha, "application/octet-stream"); err == nil {
		t.Fatal("expected nil store error")
	}
	if err := PutFile(ctx, store, "dir/upload.bin", path, int64(len(payload)), sha, "application/octet-stream"); err != nil {
		t.Fatalf("PutFile: %v", err)
	}
	if store.Stats().PutStreams != 1 || store.Stats().Puts != 0 {
		t.Fatalf("PutFile must stream via PutStream: %+v", store.Stats())
	}
	got, ok := store.Snapshot("dir/upload.bin")
	if !ok || !bytes.Equal(got, payload) {
		t.Fatal("PutFile payload mismatch")
	}

	okRC := NewVerifiedReadCloser(io.NopCloser(bytes.NewReader(payload)), int64(len(payload)), sha, "artifact")
	gotStream, err := io.ReadAll(okRC)
	_ = okRC.Close()
	if err != nil || !bytes.Equal(gotStream, payload) {
		t.Fatalf("valid verified stream failed: %v", err)
	}

	overRC := NewVerifiedReadCloser(io.NopCloser(bytes.NewReader(append(payload, '!'))), int64(len(payload)), sha, "artifact")
	if _, err := io.ReadAll(overRC); err == nil || !strings.Contains(err.Error(), "bytes exceed committed size") {
		t.Fatalf("oversize stream err = %v", err)
	}
	_ = overRC.Close()

	shortRC := NewVerifiedReadCloser(io.NopCloser(bytes.NewReader(payload[:5])), int64(len(payload)), sha, "artifact")
	if _, err := io.ReadAll(shortRC); err == nil || !strings.Contains(err.Error(), "bytes differ from committed metadata") {
		t.Fatalf("truncated stream err = %v", err)
	}
	_ = shortRC.Close()

	tampered := append([]byte(nil), payload...)
	tampered[0] = 'X'
	tamperRC := NewVerifiedReadCloser(io.NopCloser(bytes.NewReader(tampered)), int64(len(payload)), sha, "artifact")
	if _, err := io.ReadAll(tamperRC); err == nil || !strings.Contains(err.Error(), "bytes differ from committed sha256") {
		t.Fatalf("tampered stream err = %v", err)
	}
	_ = tamperRC.Close()
}
