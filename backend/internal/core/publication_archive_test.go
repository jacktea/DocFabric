package core

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"hash/crc32"
	"io"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/storage"
)

type streamRangeMemStore struct {
	data       map[string][]byte
	fullGets   atomic.Int32
	streamGets atomic.Int32
	rangeGets  atomic.Int32
}

func (s *streamRangeMemStore) Key(rel string) string { return rel }

func (s *streamRangeMemStore) Put(_ context.Context, key string, body []byte, _ string) error {
	cp := append([]byte(nil), body...)
	s.data[key] = cp
	return nil
}

func (s *streamRangeMemStore) Get(_ context.Context, key string) ([]byte, error) {
	s.fullGets.Add(1)
	b, ok := s.data[key]
	if !ok {
		return nil, storage.ErrNotFound
	}
	return append([]byte(nil), b...), nil
}

func (s *streamRangeMemStore) Delete(_ context.Context, key string) error {
	delete(s.data, key)
	return nil
}

func (s *streamRangeMemStore) GetStream(_ context.Context, key string, limit int64) (io.ReadCloser, error) {
	s.streamGets.Add(1)
	b, ok := s.data[key]
	if !ok {
		return nil, storage.ErrNotFound
	}
	if limit > 0 && int64(len(b)) > limit {
		return io.NopCloser(bytes.NewReader(b[:limit])), nil
	}
	return io.NopCloser(bytes.NewReader(b)), nil
}

func (s *streamRangeMemStore) PutStream(_ context.Context, key string, body io.Reader, size int64, sha256Hex, _ string) error {
	b, err := io.ReadAll(body)
	if err != nil {
		return err
	}
	if int64(len(b)) != size || digest(string(b)) != sha256Hex {
		return errObjectNotStored
	}
	s.data[key] = b
	return nil
}

func (s *streamRangeMemStore) GetRange(_ context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	s.rangeGets.Add(1)
	b, ok := s.data[key]
	if !ok {
		return nil, storage.ErrNotFound
	}
	if offset < 0 || offset+length > int64(len(b)) {
		return nil, io.ErrUnexpectedEOF
	}
	return io.NopCloser(bytes.NewReader(b[offset : offset+length])), nil
}

func buildTestZipArchive(t *testing.T, method uint16, manifest, theme []byte, resources map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	writeOne := func(name string, payload []byte) {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: method})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(payload); err != nil {
			t.Fatal(err)
		}
	}
	writeOne("manifest.json", manifest)
	writeOne("effective-theme.json", theme)
	for name, payload := range resources {
		writeOne(name, payload)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// buildRawStoreZipNoDD builds a minimal Store ZIP with flags=0 (no Data
// Descriptor) to verify both flag=0 and flag=8 archives verify cleanly.
func buildRawStoreZipNoDD(t *testing.T, entries [][2]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	type cdRec struct {
		name   string
		crc    uint32
		size   uint32
		offset uint32
	}
	var cds []cdRec
	for _, e := range entries {
		name, payload := e[0], []byte(e[1])
		off := uint32(buf.Len())
		crc := crc32.ChecksumIEEE(payload)
		sz := uint32(len(payload))
		var lfh [30]byte
		binary.LittleEndian.PutUint32(lfh[0:4], zipLocalFileHeaderSig)
		binary.LittleEndian.PutUint16(lfh[4:6], 20)
		binary.LittleEndian.PutUint16(lfh[6:8], 0)
		binary.LittleEndian.PutUint16(lfh[8:10], zip.Store)
		binary.LittleEndian.PutUint32(lfh[14:18], crc)
		binary.LittleEndian.PutUint32(lfh[18:22], sz)
		binary.LittleEndian.PutUint32(lfh[22:26], sz)
		binary.LittleEndian.PutUint16(lfh[26:28], uint16(len(name)))
		buf.Write(lfh[:])
		buf.WriteString(name)
		buf.Write(payload)
		cds = append(cds, cdRec{name: name, crc: crc, size: sz, offset: off})
	}
	cdOffset := uint32(buf.Len())
	for _, c := range cds {
		var hdr [46]byte
		binary.LittleEndian.PutUint32(hdr[0:4], zipCentralDirectorySig)
		binary.LittleEndian.PutUint16(hdr[4:6], 20)
		binary.LittleEndian.PutUint16(hdr[6:8], 20)
		binary.LittleEndian.PutUint16(hdr[10:12], zip.Store)
		binary.LittleEndian.PutUint32(hdr[16:20], c.crc)
		binary.LittleEndian.PutUint32(hdr[20:24], c.size)
		binary.LittleEndian.PutUint32(hdr[24:28], c.size)
		binary.LittleEndian.PutUint16(hdr[28:30], uint16(len(c.name)))
		binary.LittleEndian.PutUint32(hdr[42:46], c.offset)
		buf.Write(hdr[:])
		buf.WriteString(c.name)
	}
	cdSize := uint32(buf.Len()) - cdOffset
	var eocd [22]byte
	binary.LittleEndian.PutUint32(eocd[0:4], zipEndOfCentralDirSig)
	binary.LittleEndian.PutUint16(eocd[8:10], uint16(len(cds)))
	binary.LittleEndian.PutUint16(eocd[10:12], uint16(len(cds)))
	binary.LittleEndian.PutUint32(eocd[12:16], cdSize)
	binary.LittleEndian.PutUint32(eocd[16:20], cdOffset)
	buf.Write(eocd[:])
	return buf.Bytes()
}

func makeArchiveFixture(t *testing.T) ([]byte, []byte, map[string][]byte) {
	t.Helper()
	assetBytes := bytes.Repeat([]byte("img-bytes-"), 200)
	assetSHA := digest(string(assetBytes))
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>`)
	svgSHA := digest(string(svgBytes))

	manifestObj := map[string]any{
		"schema":        "publication",
		"version":       3,
		"publicationId": "pub_1",
		"assets": []any{
			map[string]any{
				"assetId": "ast_1",
				"version": 1,
				"resource": map[string]any{
					"path":      "assets/ast_1/v1.png",
					"sha256":    assetSHA,
					"mediaType": "image/png",
				},
			},
		},
		"drawings": []any{
			map[string]any{
				"drawingId": "drw_1",
				"version":   1,
				"resource": map[string]any{
					"path":      "assets/drawings/drw_1-v1.svg",
					"sha256":    svgSHA,
					"mediaType": "image/svg+xml",
				},
			},
		},
		"faqs": []any{},
		"apis": []any{},
	}
	manifest, err := json.Marshal(manifestObj)
	if err != nil {
		t.Fatal(err)
	}
	theme := []byte(`{"brandPrimary":"#2563eb"}`)
	return manifest, theme, map[string][]byte{
		"assets/ast_1/v1.png":          assetBytes,
		"assets/drawings/drw_1-v1.svg": svgBytes,
	}
}

func TestVerifyAndIndexPublicationArchiveStreamingAndRange(t *testing.T) {
	manifest, theme, resources := makeArchiveFixture(t)
	ctx := context.Background()

	for _, method := range []uint16{zip.Store, zip.Deflate} {
		zipBytes := buildTestZipArchive(t, method, manifest, theme, resources)
		key := "builds/test.zip"
		store := &streamRangeMemStore{data: map[string][]byte{key: zipBytes}}

		idx, err := verifyAndIndexPublicationArchive(ctx, store, key, digest(string(zipBytes)), int64(len(zipBytes)), 0, manifest, theme)
		if err != nil {
			t.Fatalf("method=%d verifyAndIndexPublicationArchive failed: %v", method, err)
		}
		if store.fullGets.Load() != 0 {
			t.Fatalf("method=%d unexpectedly called full Get %d times", method, store.fullGets.Load())
		}
		if store.streamGets.Load() != 1 || store.rangeGets.Load() == 0 {
			t.Fatalf("method=%d expected 1 stream get and >=1 range gets, got stream=%d range=%d", method, store.streamGets.Load(), store.rangeGets.Load())
		}

		// Single entry extraction must use Range GET only and never call Get or GetStream again.
		for path, want := range resources {
			rc, n, inline, err := idx.openVerifiedEntry(ctx, store, key, path, digest(string(want)))
			if err != nil {
				t.Fatalf("method=%d openVerifiedEntry(%s): %v", method, path, err)
			}
			_ = rc.Close()
			if n != int64(len(want)) || !bytes.Equal(inline, want) {
				t.Fatalf("method=%d extracted %s differs", method, path)
			}
		}
		if store.fullGets.Load() != 0 || store.streamGets.Load() != 1 {
			t.Fatalf("entry reads triggered unexpected full archive downloads: full=%d stream=%d", store.fullGets.Load(), store.streamGets.Load())
		}
	}

	// Test raw flags=0 ZIP (no Data Descriptor).
	rawZip := buildRawStoreZipNoDD(t, [][2]string{
		{"manifest.json", string(manifest)},
		{"effective-theme.json", string(theme)},
		{"assets/ast_1/v1.png", string(resources["assets/ast_1/v1.png"])},
		{"assets/drawings/drw_1-v1.svg", string(resources["assets/drawings/drw_1-v1.svg"])},
	})
	rawKey := "builds/raw.zip"
	rawStore := &streamRangeMemStore{data: map[string][]byte{rawKey: rawZip}}
	idx, err := verifyAndIndexPublicationArchive(ctx, rawStore, rawKey, digest(string(rawZip)), int64(len(rawZip)), 0, manifest, theme)
	if err != nil {
		t.Fatalf("raw flags=0 zip verify failed: %v", err)
	}
	rc, _, inline, err := idx.openVerifiedEntry(ctx, rawStore, rawKey, "assets/ast_1/v1.png", digest(string(resources["assets/ast_1/v1.png"])))
	if err != nil {
		t.Fatalf("raw zip openVerifiedEntry: %v", err)
	}
	_ = rc.Close()
	if !bytes.Equal(inline, resources["assets/ast_1/v1.png"]) {
		t.Fatal("raw zip extracted entry mismatch")
	}

	// Test temp-file spill path when entry exceeds inlineResourceVerifyLimit.
	prevLimit := inlineResourceVerifyLimit
	inlineResourceVerifyLimit = 100
	t.Cleanup(func() { inlineResourceVerifyLimit = prevLimit })
	rcSpill, nSpill, inlineSpill, err := idx.openVerifiedEntry(ctx, rawStore, rawKey, "assets/ast_1/v1.png", digest(string(resources["assets/ast_1/v1.png"])))
	if err != nil {
		t.Fatalf("spill openVerifiedEntry: %v", err)
	}
	if inlineSpill != nil {
		t.Fatal("expected nil inline bytes on temp-file spill path")
	}
	spillData, err := io.ReadAll(rcSpill)
	_ = rcSpill.Close()
	if err != nil || nSpill != int64(len(resources["assets/ast_1/v1.png"])) || !bytes.Equal(spillData, resources["assets/ast_1/v1.png"]) {
		t.Fatalf("spill read mismatch: len=%d err=%v", len(spillData), err)
	}
}

func TestVerifyAndIndexPublicationArchiveRejectsTamperingAndLimits(t *testing.T) {
	manifest, theme, resources := makeArchiveFixture(t)
	zipBytes := buildTestZipArchive(t, zip.Store, manifest, theme, resources)
	key := "builds/tamper.zip"
	ctx := context.Background()

	// Size cap enforced when configured > 0.
	store := &streamRangeMemStore{data: map[string][]byte{key: zipBytes}}
	if _, err := verifyAndIndexPublicationArchive(ctx, store, key, digest(string(zipBytes)), int64(len(zipBytes)), int64(len(zipBytes)-1), manifest, theme); err == nil {
		t.Fatal("expected size cap rejection")
	}

	// Whole-archive SHA mismatch rejected.
	if _, err := verifyAndIndexPublicationArchive(ctx, store, key, strings.Repeat("0", 64), int64(len(zipBytes)), 0, manifest, theme); err == nil {
		t.Fatal("expected archive sha mismatch rejection")
	}

	// Single corrupted resource inside archive rejected even if ZIP itself is valid.
	badRes := map[string][]byte{
		"assets/ast_1/v1.png":          []byte("tampered-png"),
		"assets/drawings/drw_1-v1.svg": resources["assets/drawings/drw_1-v1.svg"],
	}
	badZip := buildTestZipArchive(t, zip.Store, manifest, theme, badRes)
	badStore := &streamRangeMemStore{data: map[string][]byte{key: badZip}}
	if _, err := verifyAndIndexPublicationArchive(ctx, badStore, key, digest(string(badZip)), int64(len(badZip)), 0, manifest, theme); err == nil {
		t.Fatal("expected resource digest mismatch rejection")
	}

	// Extra entry inside ZIP rejected.
	extraRes := map[string][]byte{
		"assets/ast_1/v1.png":          resources["assets/ast_1/v1.png"],
		"assets/drawings/drw_1-v1.svg": resources["assets/drawings/drw_1-v1.svg"],
		"extra/unknown.txt":            []byte("sneaky"),
	}
	extraZip := buildTestZipArchive(t, zip.Store, manifest, theme, extraRes)
	extraStore := &streamRangeMemStore{data: map[string][]byte{key: extraZip}}
	if _, err := verifyAndIndexPublicationArchive(ctx, extraStore, key, digest(string(extraZip)), int64(len(extraZip)), 0, manifest, theme); err == nil {
		t.Fatal("expected unexpected entry rejection")
	}

	// Corrupted bytes detected during single entry Range read.
	idx, err := verifyAndIndexPublicationArchive(ctx, store, key, digest(string(zipBytes)), int64(len(zipBytes)), 0, manifest, theme)
	if err != nil {
		t.Fatal(err)
	}
	corruptCopy := append([]byte(nil), zipBytes...)
	pos := bytes.Index(corruptCopy, []byte("img-bytes-"))
	if pos < 0 {
		t.Fatal("missing test marker in archive")
	}
	corruptCopy[pos] = 'X'
	store.data[key] = corruptCopy
	if _, _, _, err := idx.openVerifiedEntry(ctx, store, key, "assets/ast_1/v1.png", digest(string(resources["assets/ast_1/v1.png"]))); err == nil {
		t.Fatal("expected corrupted range read to fail SHA-256 verification")
	}
}

func TestBinaryAcceptNegotiationHelpers(t *testing.T) {
	if !acceptHeaderPrefersBinary("application/octet-stream, application/json") {
		t.Fatal("expected application/octet-stream before application/json to prefer binary")
	}
	if !acceptHeaderPrefersBinary("application/octet-stream") {
		t.Fatal("expected bare application/octet-stream to prefer binary")
	}
	if acceptHeaderPrefersBinary("application/json, application/octet-stream") {
		t.Fatal("expected application/json first to prefer JSON")
	}
	if acceptHeaderPrefersBinary("") || acceptHeaderPrefersBinary("*/*") {
		t.Fatal("expected empty or */* Accept to preserve JSON default")
	}
	if !acceptHeaderPrefersZipOrBinary("application/zip, application/octet-stream") {
		t.Fatal("expected application/zip to prefer binary build download")
	}
	if acceptHeaderPrefersZipOrBinary("application/json") {
		t.Fatal("expected application/json not to prefer binary build download")
	}
	sum := sha256.Sum256([]byte("x"))
	_ = hex.EncodeToString(sum[:])
	_ = flate.BestCompression
}

func TestSHA256VerifyReadCloser(t *testing.T) {
	payload := []byte("transfer-artifact-streaming-payload")
	sum := sha256.Sum256(payload)
	wantSHA := hex.EncodeToString(sum[:])

	rc := newSHA256VerifyReadCloser(io.NopCloser(bytes.NewReader(payload)), int64(len(payload)), wantSHA)
	got, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("valid stream read failed: err=%v len=%d", err, len(got))
	}

	tampered := newSHA256VerifyReadCloser(io.NopCloser(bytes.NewReader([]byte("transfer-artifact-tampered-payload!"))), int64(len(payload)), wantSHA)
	if _, err := io.ReadAll(tampered); err == nil {
		t.Fatal("expected SHA-256 mismatch error on tampered artifact stream")
	}
	_ = tampered.Close()

	wrongLen := newSHA256VerifyReadCloser(io.NopCloser(bytes.NewReader(payload)), int64(len(payload)+5), wantSHA)
	if _, err := io.ReadAll(wrongLen); err == nil {
		t.Fatal("expected size mismatch error on truncated artifact stream")
	}
	_ = wrongLen.Close()
}
