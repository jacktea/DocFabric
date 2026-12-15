package core

import (
	"archive/zip"
	"bufio"
	"bytes"
	"compress/flate"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"sync"

	"github.com/jacktea/DocFabric/backend/internal/storage"
)

const (
	zipLocalFileHeaderSig   uint32 = 0x04034b50
	zipDataDescriptorSig    uint32 = 0x08074b50
	zipCentralDirectorySig  uint32 = 0x02014b50
	zipEndOfCentralDirSig   uint32 = 0x06054b50
	zip64EndOfCentralDirSig uint32 = 0x06064b50
	zipStreamBufferSize            = 64 << 10
	maxManifestEntryBytes   int64  = 32 << 20
	zip64ExtraFieldHeaderID uint16 = 0x0001
	zip64SizeSentinel       uint32 = 0xffffffff
)

var inlineResourceVerifyLimit int64 = 32 << 20

type publicationArchiveEntry struct {
	dataOffset       int64
	compressedSize   int64
	uncompressedSize int64
	method           uint16
	sha256           string
}

type publicationArchiveIndex struct {
	entries map[string]publicationArchiveEntry
}

func (idx *publicationArchiveIndex) has(path string) bool {
	if idx == nil {
		return false
	}
	_, ok := idx.entries[path]
	return ok
}

type archiveCountingReader struct {
	r io.Reader
	n int64
}

func (c *archiveCountingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

type zipStreamReader struct {
	br     *bufio.Reader
	offset int64
}

func (z *zipStreamReader) readExact(n int) ([]byte, error) {
	if n == 0 {
		return nil, nil
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(z.br, buf); err != nil {
		return nil, err
	}
	z.offset += int64(n)
	return buf, nil
}

func hasZip64ExtraField(extra []byte) bool {
	for i := 0; i+4 <= len(extra); {
		id := binary.LittleEndian.Uint16(extra[i : i+2])
		sz := int(binary.LittleEndian.Uint16(extra[i+2 : i+4]))
		if i+4+sz > len(extra) {
			return false
		}
		if id == zip64ExtraFieldHeaderID {
			return true
		}
		i += 4 + sz
	}
	return false
}

func expectedArchiveResources(manifest json.RawMessage) (map[string]string, error) {
	var m frozenPublicationResources
	if json.Unmarshal(manifest, &m) != nil {
		return nil, errors.New("publication manifest is not valid JSON")
	}
	expected := make(map[string]string, len(m.Assets)+len(m.Drawings)+len(m.Faqs)+len(m.Apis))
	add := func(p, sha string) error {
		if p == "" || p == "manifest.json" || p == "effective-theme.json" {
			return fmt.Errorf("invalid manifest resource path %q", p)
		}
		if _, dup := expected[p]; dup {
			return fmt.Errorf("duplicate manifest resource path %q", p)
		}
		expected[p] = sha
		return nil
	}
	for _, a := range m.Assets {
		if err := add(a.Resource.Path, a.Resource.SHA); err != nil {
			return nil, err
		}
	}
	for _, d := range m.Drawings {
		if d.Resource.MediaType != "image/svg+xml" || d.Version < 1 ||
			d.Resource.Path != PublicationDrawingPath(d.DrawingID, int64(d.Version)) ||
			!sha256Pattern.MatchString(d.Resource.SHA) {
			return nil, fmt.Errorf("invalid manifest drawing entry %q", d.DrawingID)
		}
		if err := add(d.Resource.Path, d.Resource.SHA); err != nil {
			return nil, err
		}
	}
	for _, f := range m.Faqs {
		if err := add(f.Payload.Path, f.Payload.SHA); err != nil {
			return nil, err
		}
	}
	for _, a := range m.Apis {
		if err := add(a.Payload.Path, a.Payload.SHA); err != nil {
			return nil, err
		}
	}
	return expected, nil
}

// verifyAndIndexPublicationArchive proves the entire frozen publication ZIP in
// O(1) memory: Central Directory via HTTP Range, then a single sequential pass
// over the ZIP stream computing whole-archive SHA-256, per-entry CRC-32 /
// uncompressed length / SHA-256, and manifest + effective-theme JSON equality.
func verifyAndIndexPublicationArchive(
	ctx context.Context,
	store ObjectStore,
	key, wantSHA string,
	wantSize, maxBytes int64,
	manifest, theme json.RawMessage,
) (*publicationArchiveIndex, error) {
	if store == nil || key == "" || wantSize < 1 {
		return nil, errors.New("publication archive metadata invalid")
	}
	if maxBytes > 0 && wantSize > maxBytes {
		return nil, fmt.Errorf("publication archive %d exceeds limit %d bytes", wantSize, maxBytes)
	}
	expectedPaths, err := expectedArchiveResources(manifest)
	if err != nil {
		return nil, err
	}

	var zr *zip.Reader
	var streamRC io.ReadCloser

	rangeStore, hasRange := store.(ObjectRangeStore)
	streamStore, hasStream := store.(ObjectStreamStore)
	if hasRange && hasStream {
		rr := storage.NewRangeReaderAt(ctx, rangeStore, key, wantSize)
		zr, err = zip.NewReader(rr, wantSize)
		if err != nil {
			return nil, fmt.Errorf("open publication archive central directory: %w", err)
		}
		streamRC, err = streamStore.GetStream(ctx, key, wantSize)
		if err != nil {
			return nil, fmt.Errorf("open publication archive stream: %w", err)
		}
	} else {
		body, getErr := store.Get(ctx, key)
		if getErr != nil {
			return nil, getErr
		}
		if int64(len(body)) != wantSize {
			return nil, fmt.Errorf("publication archive length %d != expected %d", len(body), wantSize)
		}
		if digest(string(body)) != wantSHA {
			return nil, errors.New("publication archive sha256 mismatch")
		}
		zr, err = zip.NewReader(bytes.NewReader(body), wantSize)
		if err != nil {
			return nil, fmt.Errorf("open publication archive: %w", err)
		}
		streamRC = io.NopCloser(bytes.NewReader(body))
	}
	defer func() { _ = streamRC.Close() }()

	if len(zr.File) != len(expectedPaths)+2 {
		return nil, fmt.Errorf("publication archive entry count %d != %d", len(zr.File), len(expectedPaths)+2)
	}
	cdMap := make(map[string]*zip.File, len(zr.File))
	var totalUncompressed uint64
	for _, f := range zr.File {
		if _, dup := cdMap[f.Name]; dup {
			return nil, fmt.Errorf("duplicate archive entry %q", f.Name)
		}
		if f.Name != "manifest.json" && f.Name != "effective-theme.json" {
			if _, expected := expectedPaths[f.Name]; !expected {
				return nil, fmt.Errorf("unexpected archive entry %q", f.Name)
			}
		}
		if f.UncompressedSize64 > ^uint64(0)-totalUncompressed {
			return nil, errors.New("archive uncompressed size overflow")
		}
		totalUncompressed += f.UncompressedSize64
		if maxBytes > 0 && totalUncompressed > uint64(maxBytes) {
			return nil, fmt.Errorf("archive uncompressed size %d exceeds limit %d", totalUncompressed, maxBytes)
		}
		cdMap[f.Name] = f
	}
	if cdMap["manifest.json"] == nil || cdMap["effective-theme.json"] == nil {
		return nil, errors.New("archive missing manifest.json or effective-theme.json")
	}
	for p := range expectedPaths {
		if cdMap[p] == nil {
			return nil, fmt.Errorf("archive missing pinned resource %q", p)
		}
	}

	wholeHasher := sha256.New()
	counted := &archiveCountingReader{r: io.TeeReader(streamRC, wholeHasher)}
	zrStream := &zipStreamReader{br: bufio.NewReaderSize(counted, zipStreamBufferSize)}

	entries := make(map[string]publicationArchiveEntry, len(cdMap))
	var manifestBytes, themeBytes []byte

scanLoop:
	for {
		sigRaw, sigErr := zrStream.readExact(4)
		if sigErr != nil {
			return nil, fmt.Errorf("read zip signature: %w", sigErr)
		}
		sig := binary.LittleEndian.Uint32(sigRaw)
		switch sig {
		case zipLocalFileHeaderSig:
			hdr, hdrErr := zrStream.readExact(26)
			if hdrErr != nil {
				return nil, fmt.Errorf("read local header: %w", hdrErr)
			}
			flags := binary.LittleEndian.Uint16(hdr[2:4])
			method := binary.LittleEndian.Uint16(hdr[4:6])
			nameLen := int(binary.LittleEndian.Uint16(hdr[22:24]))
			extraLen := int(binary.LittleEndian.Uint16(hdr[24:26]))
			if flags&0x0001 != 0 {
				return nil, errors.New("encrypted zip entries are unsupported")
			}
			nameRaw, nameErr := zrStream.readExact(nameLen)
			if nameErr != nil {
				return nil, fmt.Errorf("read local entry name: %w", nameErr)
			}
			name := string(nameRaw)
			extraRaw, extraErr := zrStream.readExact(extraLen)
			if extraErr != nil {
				return nil, fmt.Errorf("read local entry extra: %w", extraErr)
			}
			cdEntry, ok := cdMap[name]
			if !ok {
				return nil, fmt.Errorf("stream contains unexpected entry %q", name)
			}
			if _, seen := entries[name]; seen {
				return nil, fmt.Errorf("stream contains duplicate entry %q", name)
			}
			if method != cdEntry.Method || (method != zip.Store && method != zip.Deflate) {
				return nil, fmt.Errorf("unsupported compression method %d for %q", method, name)
			}

			dataOffset := zrStream.offset
			compSize := int64(cdEntry.CompressedSize64)
			compReader := &archiveCountingReader{r: io.LimitReader(zrStream.br, compSize)}
			var entryReader io.Reader = compReader
			var flateCloser io.ReadCloser
			if method == zip.Deflate {
				flateCloser = flate.NewReader(compReader)
				entryReader = flateCloser
			}

			crcHasher := crc32.NewIEEE()
			shaHasher := sha256.New()
			var uncompLen int64
			var payloadBytes []byte

			if name == "manifest.json" || name == "effective-theme.json" {
				rawEntry, readErr := io.ReadAll(io.LimitReader(entryReader, maxManifestEntryBytes+1))
				if readErr != nil {
					if flateCloser != nil {
						_ = flateCloser.Close()
					}
					return nil, fmt.Errorf("read %q: %w", name, readErr)
				}
				if int64(len(rawEntry)) > maxManifestEntryBytes {
					if flateCloser != nil {
						_ = flateCloser.Close()
					}
					return nil, fmt.Errorf("%q exceeds metadata size cap", name)
				}
				_, _ = crcHasher.Write(rawEntry)
				_, _ = shaHasher.Write(rawEntry)
				uncompLen = int64(len(rawEntry))
				payloadBytes = rawEntry
			} else {
				written, copyErr := io.Copy(io.MultiWriter(crcHasher, shaHasher), entryReader)
				if copyErr != nil {
					if flateCloser != nil {
						_ = flateCloser.Close()
					}
					return nil, fmt.Errorf("stream verify %q: %w", name, copyErr)
				}
				uncompLen = written
			}

			if flateCloser != nil {
				if closeErr := flateCloser.Close(); closeErr != nil {
					return nil, fmt.Errorf("close deflate stream for %q: %w", name, closeErr)
				}
			}
			if _, drainErr := io.Copy(io.Discard, compReader); drainErr != nil {
				return nil, fmt.Errorf("drain entry %q: %w", name, drainErr)
			}
			if compReader.n != compSize {
				return nil, fmt.Errorf("truncated compressed payload for %q: got %d want %d", name, compReader.n, compSize)
			}
			zrStream.offset += compReader.n

			if uncompLen != int64(cdEntry.UncompressedSize64) {
				return nil, fmt.Errorf("uncompressed length mismatch for %q: got %d want %d", name, uncompLen, cdEntry.UncompressedSize64)
			}
			if crcHasher.Sum32() != cdEntry.CRC32 {
				return nil, fmt.Errorf("crc32 mismatch for %q", name)
			}

			if flags&0x0008 != 0 {
				ddFirst, ddErr := zrStream.readExact(4)
				if ddErr != nil {
					return nil, fmt.Errorf("read data descriptor for %q: %w", name, ddErr)
				}
				crcBytes := ddFirst
				if binary.LittleEndian.Uint32(ddFirst) == zipDataDescriptorSig {
					crcBytes, ddErr = zrStream.readExact(4)
					if ddErr != nil {
						return nil, fmt.Errorf("read data descriptor crc for %q: %w", name, ddErr)
					}
				}
				if binary.LittleEndian.Uint32(crcBytes) != cdEntry.CRC32 {
					return nil, fmt.Errorf("data descriptor crc32 mismatch for %q", name)
				}
				isZip64DD := cdEntry.CompressedSize64 >= uint64(zip64SizeSentinel) ||
					cdEntry.UncompressedSize64 >= uint64(zip64SizeSentinel) ||
					hasZip64ExtraField(cdEntry.Extra) ||
					hasZip64ExtraField(extraRaw)
				if !isZip64DD {
					// Handle producers that emit a 16-byte ZIP64 descriptor without
					// marking ZIP64 extra when a stream exceeds bounds unexpectedly.
					sz32, szErr := zrStream.readExact(8)
					if szErr != nil {
						return nil, fmt.Errorf("read data descriptor sizes for %q: %w", name, szErr)
					}
					c32 := binary.LittleEndian.Uint32(sz32[0:4])
					u32 := binary.LittleEndian.Uint32(sz32[4:8])
					if uint64(c32) != cdEntry.CompressedSize64 || uint64(u32) != cdEntry.UncompressedSize64 {
						return nil, fmt.Errorf("data descriptor size mismatch for %q", name)
					}
				} else {
					sz64, szErr := zrStream.readExact(16)
					if szErr != nil {
						return nil, fmt.Errorf("read zip64 data descriptor sizes for %q: %w", name, szErr)
					}
					c64 := binary.LittleEndian.Uint64(sz64[0:8])
					u64 := binary.LittleEndian.Uint64(sz64[8:16])
					if c64 != cdEntry.CompressedSize64 || u64 != cdEntry.UncompressedSize64 {
						return nil, fmt.Errorf("zip64 data descriptor size mismatch for %q", name)
					}
				}
			}

			entrySHA := hex.EncodeToString(shaHasher.Sum(nil))
			switch name {
			case "manifest.json":
				manifestBytes = payloadBytes
			case "effective-theme.json":
				themeBytes = payloadBytes
			default:
				if entrySHA != expectedPaths[name] {
					return nil, fmt.Errorf("resource digest mismatch for %q", name)
				}
			}
			entries[name] = publicationArchiveEntry{
				dataOffset:       dataOffset,
				compressedSize:   int64(cdEntry.CompressedSize64),
				uncompressedSize: int64(cdEntry.UncompressedSize64),
				method:           method,
				sha256:           entrySHA,
			}
		case zipCentralDirectorySig, zipEndOfCentralDirSig, zip64EndOfCentralDirSig:
			break scanLoop
		default:
			return nil, fmt.Errorf("unexpected zip record signature 0x%08x", sig)
		}
	}

	if _, drainErr := io.Copy(io.Discard, zrStream.br); drainErr != nil {
		return nil, fmt.Errorf("drain archive trailer: %w", drainErr)
	}
	if len(entries) != len(cdMap) {
		return nil, fmt.Errorf("verified %d entries, want %d", len(entries), len(cdMap))
	}
	if counted.n != wantSize {
		return nil, fmt.Errorf("archive byte size %d != expected %d", counted.n, wantSize)
	}
	if hex.EncodeToString(wholeHasher.Sum(nil)) != wantSHA {
		return nil, errors.New("publication archive full sha256 mismatch")
	}
	if !jsonEqual(manifestBytes, manifest) || !jsonEqual(themeBytes, theme) {
		return nil, errors.New("publication archive manifest or theme mismatch")
	}
	return &publicationArchiveIndex{entries: entries}, nil
}

type deflateStreamReadCloser struct {
	raw   io.ReadCloser
	flate io.ReadCloser
}

func (d *deflateStreamReadCloser) Read(p []byte) (int, error) { return d.flate.Read(p) }
func (d *deflateStreamReadCloser) Close() error {
	e1 := d.flate.Close()
	e2 := d.raw.Close()
	if e1 != nil {
		return e1
	}
	return e2
}

type tempFileReadCloser struct {
	file *os.File
	path string
	once sync.Once
}

func (t *tempFileReadCloser) Read(p []byte) (int, error) { return t.file.Read(p) }
func (t *tempFileReadCloser) Close() error {
	var err error
	t.once.Do(func() {
		err = t.file.Close()
		_ = os.Remove(t.path)
	})
	return err
}

func (idx *publicationArchiveIndex) openRawEntry(ctx context.Context, store ObjectStore, key, path string) (io.ReadCloser, publicationArchiveEntry, error) {
	if idx == nil || store == nil {
		return nil, publicationArchiveEntry{}, errors.New("archive index unavailable")
	}
	entry, ok := idx.entries[path]
	if !ok {
		return nil, publicationArchiveEntry{}, fmt.Errorf("archive entry %q not indexed", path)
	}
	if rangeStore, hasRange := store.(ObjectRangeStore); hasRange {
		if entry.compressedSize == 0 && entry.method == zip.Store {
			return io.NopCloser(bytes.NewReader(nil)), entry, nil
		}
		rawRC, err := rangeStore.GetRange(ctx, key, entry.dataOffset, entry.compressedSize)
		if err != nil {
			return nil, publicationArchiveEntry{}, err
		}
		switch entry.method {
		case zip.Store:
			return rawRC, entry, nil
		case zip.Deflate:
			return &deflateStreamReadCloser{raw: rawRC, flate: flate.NewReader(rawRC)}, entry, nil
		default:
			_ = rawRC.Close()
			return nil, publicationArchiveEntry{}, fmt.Errorf("unsupported compression method %d", entry.method)
		}
	}
	archiveBytes, err := store.Get(ctx, key)
	if err != nil {
		return nil, publicationArchiveEntry{}, err
	}
	zr, err := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
	if err != nil {
		return nil, publicationArchiveEntry{}, err
	}
	for _, f := range zr.File {
		if f.Name == path {
			rc, openErr := f.Open()
			return rc, entry, openErr
		}
	}
	return nil, publicationArchiveEntry{}, fmt.Errorf("archive missing %q", path)
}

// openVerifiedEntry reads the named resource, proves its exact length and
// SHA-256 before handing any bytes back to callers, and returns either in-memory
// bytes (for normal <= 32 MiB resources) or a self-deleting temp file stream.
func (idx *publicationArchiveIndex) openVerifiedEntry(ctx context.Context, store ObjectStore, key, path, wantSHA string) (io.ReadCloser, int64, []byte, error) {
	rc, entry, err := idx.openRawEntry(ctx, store, key, path)
	if err != nil {
		return nil, 0, nil, err
	}
	if entry.sha256 != wantSHA {
		_ = rc.Close()
		return nil, 0, nil, fmt.Errorf("indexed digest mismatch for %q", path)
	}
	if entry.uncompressedSize <= inlineResourceVerifyLimit {
		data, readErr := io.ReadAll(io.LimitReader(rc, entry.uncompressedSize+1))
		closeErr := rc.Close()
		if readErr != nil || closeErr != nil {
			return nil, 0, nil, errors.New("failed to read pinned resource")
		}
		if int64(len(data)) != entry.uncompressedSize || digest(string(data)) != wantSHA {
			return nil, 0, nil, errors.New("pinned resource integrity check failed")
		}
		return io.NopCloser(bytes.NewReader(data)), int64(len(data)), data, nil
	}

	tmp, err := os.CreateTemp("", "docfabric-pub-resource-*")
	if err != nil {
		_ = rc.Close()
		return nil, 0, nil, err
	}
	tmpPath := tmp.Name()
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(tmp, hasher), io.LimitReader(rc, entry.uncompressedSize+1))
	closeErr := rc.Close()
	if copyErr != nil || closeErr != nil || written != entry.uncompressedSize || hex.EncodeToString(hasher.Sum(nil)) != wantSHA {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return nil, 0, nil, errors.New("large pinned resource integrity check failed")
	}
	if _, seekErr := tmp.Seek(0, io.SeekStart); seekErr != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return nil, 0, nil, seekErr
	}
	return &tempFileReadCloser{file: tmp, path: tmpPath}, written, nil, nil
}
