package worker

// P8-T023: disk-backed staging for publication builds. Assets, drawings and
// FAQ/API payloads are streamed into per-build temporary files instead of a
// single in-memory map, and the candidate ZIP is written forwards to a temp
// file while its SHA-256 is computed. Peak heap therefore stays bounded by the
// largest single payload instead of 3-4x the 128 MiB archive ceiling.

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

// errBuildIntegrity marks bytes whose size or digest did not match the frozen
// manifest metadata. It is a permanent build failure, not a storage retry.
var errBuildIntegrity = errors.New("publication build: staged resource integrity mismatch")

type buildStagedFile struct {
	media  string
	size   int64
	sha    string
	path   string // temp file holding the payload; empty when inline is set
	inline []byte
}

type buildStaging struct {
	dir   string
	files map[string]*buildStagedFile
	order []string
	total int64
}

func newBuildStaging() (*buildStaging, error) {
	dir, err := os.MkdirTemp("", "docfabric-publication-build-*")
	if err != nil {
		return nil, fmt.Errorf("create publication build staging directory: %w", err)
	}
	return &buildStaging{dir: dir, files: make(map[string]*buildStagedFile)}, nil
}

func (s *buildStaging) cleanup() {
	if s == nil || s.dir == "" {
		return
	}
	_ = os.RemoveAll(s.dir)
	s.dir = ""
}

// addInline stages bytes already in memory (manifest, theme, FAQ/API payload).
func (s *buildStaging) addInline(path, media, sha string, content []byte, limit int64) error {
	if _, exists := s.files[path]; exists {
		return fmt.Errorf("%w: duplicate archive entry %q", errBuildIntegrity, path)
	}
	size := int64(len(content))
	if size < 1 {
		return fmt.Errorf("%w: empty resource %q", errBuildIntegrity, path)
	}
	if limit > 0 && s.total+size > limit {
		return fmt.Errorf("%w: archive exceeds %d bytes", errBuildIntegrity, limit)
	}
	s.files[path] = &buildStagedFile{media: media, size: size, sha: sha, inline: content}
	s.order = append(s.order, path)
	s.total += size
	return nil
}

// addStreamed stages a reader with a known expected size and SHA-256. Bytes
// are copied into a temp file and hashed as they arrive, so a mismatch is
// detected without holding the payload. limit guards the object stream (the
// caller passes expectedSize so an oversized object aborts).
func (s *buildStaging) addStreamed(path, media, sha string, expectedSize int64, body io.Reader, limit int64) (int64, error) {
	if _, exists := s.files[path]; exists {
		return 0, fmt.Errorf("%w: duplicate archive entry %q", errBuildIntegrity, path)
	}
	if expectedSize < 1 {
		return 0, fmt.Errorf("%w: empty resource %q", errBuildIntegrity, path)
	}
	if limit > 0 && s.total+expectedSize > limit {
		return 0, fmt.Errorf("%w: archive exceeds %d bytes", errBuildIntegrity, limit)
	}
	dest := filepath.Join(s.dir, fmt.Sprintf("entry-%d.bin", len(s.order)))
	out, err := os.Create(dest)
	if err != nil {
		return 0, fmt.Errorf("create build staging file: %w", err)
	}
	hasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(out, hasher), io.LimitReader(body, expectedSize+1))
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(dest)
		return 0, fmt.Errorf("stage %q: %w", path, copyErr)
	}
	if closeErr != nil {
		_ = os.Remove(dest)
		return 0, fmt.Errorf("close staged %q: %w", path, closeErr)
	}
	if written != expectedSize {
		_ = os.Remove(dest)
		return 0, fmt.Errorf("%w: %q is %d bytes, manifest declares %d", errBuildIntegrity, path, written, expectedSize)
	}
	if hex.EncodeToString(hasher.Sum(nil)) != sha {
		_ = os.Remove(dest)
		return 0, fmt.Errorf("%w: %q sha256 mismatch", errBuildIntegrity, path)
	}
	s.files[path] = &buildStagedFile{media: media, size: expectedSize, sha: sha, path: dest}
	s.order = append(s.order, path)
	s.total += written
	return written, nil
}

// addVerifiedStream is the object-store variant: the caller supplies the HEAD
// metadata, and the store stream is bounded to the declared size so an
// oversized object fails before its tail is buffered.
func (s *buildStaging) addVerifiedStream(path, media, sha string, expectedSize int64, open func() (io.ReadCloser, error), limit int64) error {
	if expectedSize < 1 {
		return fmt.Errorf("%w: empty resource %q", errBuildIntegrity, path)
	}
	reader, err := open()
	if err != nil {
		return err
	}
	_, stageErr := s.addStreamed(path, media, sha, expectedSize, reader, limit)
	closeErr := reader.Close()
	if stageErr != nil {
		return stageErr
	}
	if closeErr != nil {
		return fmt.Errorf("close staged object %q: %w", path, closeErr)
	}
	return nil
}

func (s *buildStaging) media(path string) string {
	if file, ok := s.files[path]; ok {
		return file.media
	}
	return ""
}

func (s *buildStaging) has(path string) bool {
	_, ok := s.files[path]
	return ok
}

// writeArchive writes the deterministic (sorted-name) stored ZIP forwards to
// dest and returns its size and SHA-256. Memory stays bounded by one copied
// entry at a time.
func (s *buildStaging) writeArchive(dest string) (int64, string, error) {
	out, err := os.Create(dest)
	if err != nil {
		return 0, "", fmt.Errorf("create candidate archive: %w", err)
	}
	hasher := sha256.New()
	counted := &countingWriter{w: io.MultiWriter(out, hasher)}
	zw := zip.NewWriter(counted)
	names := make([]string, 0, len(s.files))
	for name := range s.files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		file := s.files[name]
		entry, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			_ = out.Close()
			return 0, "", fmt.Errorf("create archive entry %q: %w", name, err)
		}
		if file.path == "" {
			if _, err = entry.Write(file.inline); err != nil {
				_ = out.Close()
				return 0, "", fmt.Errorf("write archive entry %q: %w", name, err)
			}
			continue
		}
		in, err := os.Open(file.path)
		if err != nil {
			_ = out.Close()
			return 0, "", fmt.Errorf("open staged entry %q: %w", name, err)
		}
		_, copyErr := io.Copy(entry, in)
		_ = in.Close()
		if copyErr != nil {
			_ = out.Close()
			return 0, "", fmt.Errorf("write archive entry %q: %w", name, copyErr)
		}
	}
	if err := zw.Close(); err != nil {
		_ = out.Close()
		return 0, "", fmt.Errorf("close candidate archive: %w", err)
	}
	if err := out.Close(); err != nil {
		return 0, "", fmt.Errorf("close candidate archive file: %w", err)
	}
	return counted.n, hex.EncodeToString(hasher.Sum(nil)), nil
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

// streamingZipWriter writes deterministic (sorted, stored) publication archive
// entries directly into a single temporary ZIP file while computing its full
// SHA-256 and verifying each streamed entry's length and digest in one pass.
type streamingZipWriter struct {
	file    *os.File
	hasher  hash.Hash
	counted *countingWriter
	zw      *zip.Writer
}

func newStreamingZipWriter(dest string) (*streamingZipWriter, error) {
	out, err := os.Create(dest)
	if err != nil {
		return nil, fmt.Errorf("create candidate archive: %w", err)
	}
	hasher := sha256.New()
	counted := &countingWriter{w: io.MultiWriter(out, hasher)}
	return &streamingZipWriter{
		file:    out,
		hasher:  hasher,
		counted: counted,
		zw:      zip.NewWriter(counted),
	}, nil
}

func (w *streamingZipWriter) abort() {
	if w == nil || w.file == nil {
		return
	}
	_ = w.file.Close()
	w.file = nil
}

func (w *streamingZipWriter) writeInline(path string, content []byte) error {
	if int64(len(content)) < 1 {
		return fmt.Errorf("%w: empty resource %q", errBuildIntegrity, path)
	}
	entry, err := w.zw.CreateHeader(&zip.FileHeader{Name: path, Method: zip.Store})
	if err != nil {
		return fmt.Errorf("create archive entry %q: %w", path, err)
	}
	if _, err = entry.Write(content); err != nil {
		return fmt.Errorf("write archive entry %q: %w", path, err)
	}
	return nil
}

func (w *streamingZipWriter) writeStreamed(path, expectedSHA string, expectedSize int64, open func() (io.ReadCloser, error)) error {
	if expectedSize < 1 {
		return fmt.Errorf("%w: empty resource %q", errBuildIntegrity, path)
	}
	rc, err := open()
	if err != nil {
		return err
	}
	entry, err := w.zw.CreateHeader(&zip.FileHeader{Name: path, Method: zip.Store})
	if err != nil {
		_ = rc.Close()
		return fmt.Errorf("create archive entry %q: %w", path, err)
	}
	entryHasher := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(entry, entryHasher), io.LimitReader(rc, expectedSize+1))
	closeErr := rc.Close()
	if copyErr != nil {
		if errors.Is(copyErr, storage.ErrBodyTooLarge) {
			return fmt.Errorf("%w: %q exceeds manifest %d bytes", errBuildIntegrity, path, expectedSize)
		}
		return fmt.Errorf("stage %q: %w", path, copyErr)
	}
	if closeErr != nil {
		return fmt.Errorf("close staged object %q: %w", path, closeErr)
	}
	if written != expectedSize {
		return fmt.Errorf("%w: %q is %d bytes, manifest declares %d", errBuildIntegrity, path, written, expectedSize)
	}
	if hex.EncodeToString(entryHasher.Sum(nil)) != expectedSHA {
		return fmt.Errorf("%w: %q sha256 mismatch", errBuildIntegrity, path)
	}
	return nil
}

func (w *streamingZipWriter) close() (int64, string, error) {
	if w == nil || w.file == nil {
		return 0, "", errors.New("candidate archive writer already closed")
	}
	if err := w.zw.Close(); err != nil {
		_ = w.file.Close()
		w.file = nil
		return 0, "", fmt.Errorf("close candidate archive: %w", err)
	}
	if err := w.file.Close(); err != nil {
		w.file = nil
		return 0, "", fmt.Errorf("close candidate archive file: %w", err)
	}
	w.file = nil
	return w.counted.n, hex.EncodeToString(w.hasher.Sum(nil)), nil
}

// readArchiveEntry opens one staged entry for a streaming upload. The caller
// owns Close.
func (s *buildStaging) readArchiveEntry(path string) (io.ReadCloser, error) {
	return os.Open(path)
}

// The batch metadata loaders below replace the per-entry point queries: one
// round trip per resource family regardless of how many assets/drawings/
// FAQs/APIs the manifest pins.

type buildQuerier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

type buildWant struct {
	id      string
	version int
}

type stagedAssetMeta struct {
	objectKey string
	sha       string
	media     string
	size      int64
}

func loadAssetVersionMetas(ctx context.Context, q buildQuerier, project string, wants []buildWant) (map[string]stagedAssetMeta, error) {
	out := make(map[string]stagedAssetMeta, len(wants))
	if len(wants) == 0 {
		return out, nil
	}
	ids := make([]string, len(wants))
	versions := make([]int, len(wants))
	for i, want := range wants {
		ids[i], versions[i] = want.id, want.version
	}
	rows, err := q.Query(ctx, `
SELECT v.asset_id,v.version,v.object_key,v.sha256,v.media_type,v.byte_size
FROM asset_versions v
JOIN assets a ON a.id=v.asset_id
JOIN unnest($1::text[], $2::int[]) AS want(asset_id,version)
  ON want.asset_id=v.asset_id AND want.version=v.version
WHERE a.project_id=$3`, ids, versions, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var version int
		var meta stagedAssetMeta
		if err = rows.Scan(&id, &version, &meta.objectKey, &meta.sha, &meta.media, &meta.size); err != nil {
			return nil, err
		}
		out[fmt.Sprintf("%s\x00%d", id, version)] = meta
	}
	return out, rows.Err()
}

func loadDrawingVersionMetas(ctx context.Context, q buildQuerier, project string, wants []buildWant) (map[string]stagedAssetMeta, error) {
	out := make(map[string]stagedAssetMeta, len(wants))
	if len(wants) == 0 {
		return out, nil
	}
	ids := make([]string, len(wants))
	versions := make([]int, len(wants))
	for i, want := range wants {
		ids[i], versions[i] = want.id, want.version
	}
	rows, err := q.Query(ctx, `
SELECT dr.drawing_id,dr.version,dr.svg_object_key,dr.svg_sha256,dr.svg_byte_size
FROM drawing_revisions dr
JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id
JOIN unnest($1::text[], $2::int[]) AS want(drawing_id,version)
  ON want.drawing_id=dr.drawing_id AND want.version=dr.version
WHERE dr.project_id=$3`, ids, versions, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var version int
		var meta stagedAssetMeta
		if err = rows.Scan(&id, &version, &meta.objectKey, &meta.sha, &meta.size); err != nil {
			return nil, err
		}
		meta.media = "image/svg+xml"
		out[fmt.Sprintf("%s\x00%d", id, version)] = meta
	}
	return out, rows.Err()
}

func loadDrawingPNGMetas(ctx context.Context, q buildQuerier, project string, wants []buildWant) (map[string]stagedAssetMeta, error) {
	out := make(map[string]stagedAssetMeta, len(wants))
	if len(wants) == 0 {
		return out, nil
	}
	ids := make([]string, len(wants))
	versions := make([]int, len(wants))
	for i, want := range wants {
		ids[i], versions[i] = want.id, want.version
	}
	rows, err := q.Query(ctx, `
SELECT dr.drawing_id,dr.version,dr.png_object_key,dr.png_sha256,dr.png_byte_size
FROM drawing_revisions dr
JOIN drawings d ON d.id=dr.drawing_id AND d.project_id=dr.project_id
JOIN unnest($1::text[], $2::int[]) AS want(drawing_id,version)
  ON want.drawing_id=dr.drawing_id AND want.version=dr.version
WHERE dr.project_id=$3 AND dr.png_object_key IS NOT NULL AND dr.png_sha256 IS NOT NULL AND dr.png_byte_size IS NOT NULL`, ids, versions, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var version int
		var meta stagedAssetMeta
		if err = rows.Scan(&id, &version, &meta.objectKey, &meta.sha, &meta.size); err != nil {
			return nil, err
		}
		meta.media = "image/png"
		out[fmt.Sprintf("%s\x00%d", id, version)] = meta
	}
	return out, rows.Err()
}

func loadFileVersionMetas(ctx context.Context, q buildQuerier, project string, wants []buildWant) (map[string]stagedAssetMeta, error) {
	out := make(map[string]stagedAssetMeta, len(wants))
	if len(wants) == 0 {
		return out, nil
	}
	ids := make([]string, len(wants))
	versions := make([]int, len(wants))
	for i, want := range wants {
		ids[i], versions[i] = want.id, want.version
	}
	rows, err := q.Query(ctx, `
SELECT fv.document_id,fv.version,fv.object_key,fv.sha256,fv.media_type,fv.byte_size
FROM document_file_versions fv
JOIN unnest($1::text[], $2::int[]) AS want(document_id,version)
  ON want.document_id=fv.document_id AND want.version=fv.version
WHERE fv.project_id=$3`, ids, versions, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var version int
		var meta stagedAssetMeta
		if err = rows.Scan(&id, &version, &meta.objectKey, &meta.sha, &meta.media, &meta.size); err != nil {
			return nil, err
		}
		out[fmt.Sprintf("%s\x00%d", id, version)] = meta
	}
	return out, rows.Err()
}

type buildFaqWant struct {
	id, locale, resourcePath string
}

type stagedPayloadMeta struct {
	sha   string
	media string
	body  []byte
}

func loadFAQPayloadMetas(ctx context.Context, q buildQuerier, publication string, wants []buildFaqWant) (map[string]stagedPayloadMeta, error) {
	out := make(map[string]stagedPayloadMeta, len(wants))
	if len(wants) == 0 {
		return out, nil
	}
	ids := make([]string, len(wants))
	locales := make([]string, len(wants))
	paths := make([]string, len(wants))
	for i, want := range wants {
		ids[i], locales[i], paths[i] = want.id, want.locale, want.resourcePath
	}
	rows, err := q.Query(ctx, `
SELECT pf.faq_id,pf.locale,pf.path,pf.sha256,pf.media_type,pf.content
FROM publication_faq_payloads pf
JOIN unnest($1::text[], $2::text[], $3::text[]) AS want(faq_id,locale,path)
  ON want.faq_id=pf.faq_id
 AND want.locale=pf.locale
 AND want.path=pf.path
WHERE pf.publication_id=$4`, ids, locales, paths, publication)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, locale, path string
		var meta stagedPayloadMeta
		if err = rows.Scan(&id, &locale, &path, &meta.sha, &meta.media, &meta.body); err != nil {
			return nil, err
		}
		out[id+"\x00"+locale+"\x00"+path] = meta
	}
	return out, rows.Err()
}

type buildAPIWant struct {
	id            string
	definitionRev int64
	locale        string
	resourcePath  string
}

func loadAPIPayloadMetas(ctx context.Context, q buildQuerier, publication string, wants []buildAPIWant) (map[string]stagedPayloadMeta, error) {
	out := make(map[string]stagedPayloadMeta, len(wants))
	if len(wants) == 0 {
		return out, nil
	}
	ids := make([]string, len(wants))
	revisions := make([]int64, len(wants))
	locales := make([]string, len(wants))
	paths := make([]string, len(wants))
	for i, want := range wants {
		ids[i], revisions[i], locales[i], paths[i] = want.id, want.definitionRev, want.locale, want.resourcePath
	}
	rows, err := q.Query(ctx, `
SELECT pa.api_definition_id,pa.definition_revision,pa.locale,pa.path,pa.sha256,pa.media_type,pa.content
FROM publication_api_payloads pa
JOIN unnest($1::text[], $2::bigint[], $3::text[], $4::text[]) AS want(api_definition_id,definition_revision,locale,path)
  ON want.api_definition_id=pa.api_definition_id
 AND want.definition_revision=pa.definition_revision
 AND want.locale=pa.locale
 AND want.path=pa.path
WHERE pa.publication_id=$5`, ids, revisions, locales, paths, publication)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, locale, path string
		var revision int64
		var meta stagedPayloadMeta
		if err = rows.Scan(&id, &revision, &locale, &path, &meta.sha, &meta.media, &meta.body); err != nil {
			return nil, err
		}
		out[fmt.Sprintf("%s\x00%d\x00%s\x00%s", id, revision, locale, path)] = meta
	}
	return out, rows.Err()
}
