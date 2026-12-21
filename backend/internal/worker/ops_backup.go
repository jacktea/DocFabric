package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/migrate"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

const (
	backupManifestFormatVersion  = 1
	objectsManifestFormatVersion = 1
	defaultOpsConcurrency        = 4
	maxOpsConcurrency            = 32
)

// ObjectManifestEntry describes one backed-up object in objects-manifest.json.
// It stores only non-secret content metadata (never endpoint URLs or credentials).
type ObjectManifestEntry struct {
	Key       string `json:"key"`
	Path      string `json:"path"`
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256"`
	MediaType string `json:"mediaType"`
}

// ObjectsManifest is the canonical <dir>/objects-manifest.json schema.
type ObjectsManifest struct {
	FormatVersion int                   `json:"formatVersion"`
	CreatedAt     string                `json:"createdAt"`
	Bucket        string                `json:"bucket,omitempty"`
	Prefix        string                `json:"prefix,omitempty"`
	ObjectCount   int                   `json:"objectCount"`
	TotalBytes    int64                 `json:"totalBytes"`
	Objects       []ObjectManifestEntry `json:"objects"`
}

// BackupManifestFile describes one top-level artifact tracked by backup-manifest.json.
type BackupManifestFile struct {
	Path      string `json:"path"`
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256"`
}

// BackupPostgresMeta records non-secret PostgreSQL metadata in backup-manifest.json.
type BackupPostgresMeta struct {
	Version                string           `json:"version,omitempty"`
	Database               string           `json:"database,omitempty"`
	LatestMigrationVersion int              `json:"latestMigrationVersion,omitempty"`
	LatestMigrationName    string           `json:"latestMigrationName,omitempty"`
	MigrationCount         int              `json:"migrationCount,omitempty"`
	TableRowCounts         map[string]int64 `json:"tableRowCounts,omitempty"`
}

// BackupMeilisearchMeta records non-secret Meilisearch rebuild metadata.
type BackupMeilisearchMeta struct {
	Version         string   `json:"version,omitempty"`
	RebuildRequired bool     `json:"rebuildRequired"`
	Indexes         []string `json:"indexes,omitempty"`
}

// BackupManifest is the canonical <dir>/backup-manifest.json schema written by
// deploy/scripts/docfabric-backup.sh and verified by backup-verify.
type BackupManifest struct {
	FormatVersion   int                   `json:"formatVersion"`
	CreatedAt       string                `json:"createdAt"`
	Mode            string                `json:"mode,omitempty"`
	Postgres        BackupPostgresMeta    `json:"postgres"`
	Meilisearch     BackupMeilisearchMeta `json:"meilisearch"`
	Files           []BackupManifestFile  `json:"files"`
	OverallChecksum string                `json:"overallChecksum"`
}

// ObjectBackupOptions configures RunObjectBackup.
type ObjectBackupOptions struct {
	OutDir      string
	Bucket      string
	Prefix      string
	Concurrency int
}

// ObjectBackupResult summarizes a completed object-backup run.
type ObjectBackupResult struct {
	OK           bool   `json:"ok"`
	Command      string `json:"command"`
	OutDir       string `json:"outDir"`
	ManifestPath string `json:"manifestPath"`
	Bucket       string `json:"bucket,omitempty"`
	Prefix       string `json:"prefix,omitempty"`
	ObjectCount  int    `json:"objectCount"`
	TotalBytes   int64  `json:"totalBytes"`
}

// ObjectRestoreOptions configures RunObjectRestore.
type ObjectRestoreOptions struct {
	InDir       string
	Concurrency int
}

// ObjectRestoreResult summarizes a completed object-restore run.
type ObjectRestoreResult struct {
	OK            bool   `json:"ok"`
	Command       string `json:"command"`
	InDir         string `json:"inDir"`
	VerifiedCount int    `json:"verifiedCount"`
	RestoredCount int    `json:"restoredCount"`
	TotalBytes    int64  `json:"totalBytes"`
}

// BackupVerifyOptions configures RunBackupVerify.
type BackupVerifyOptions struct {
	Dir    string
	Online bool
}

// BackupTableStats reports verified reference counts for one PostgreSQL table.
type BackupTableStats struct {
	Table      string `json:"table"`
	References int    `json:"references"`
	Verified   int    `json:"verified"`
}

// BackupVerifyFailure identifies one missing or mismatched backup item.
type BackupVerifyFailure struct {
	Category string `json:"category"`
	Table    string `json:"table,omitempty"`
	RowID    string `json:"rowId,omitempty"`
	Key      string `json:"key,omitempty"`
	Reason   string `json:"reason"`
}

// BackupVerifyResult summarizes a backup-verify execution.
type BackupVerifyResult struct {
	OK                   bool                  `json:"ok"`
	Command              string                `json:"command"`
	Dir                  string                `json:"dir"`
	BackupManifestFound  bool                  `json:"backupManifestFound"`
	ObjectsManifestFound bool                  `json:"objectsManifestFound"`
	OnlineDBChecked      bool                  `json:"onlineDbChecked"`
	SchemaVerified       bool                  `json:"schemaVerified"`
	LatestMigration      int                   `json:"latestMigration,omitempty"`
	ObjectCount          int                   `json:"objectCount"`
	VerifiedObjects      int                   `json:"verifiedObjects"`
	Tables               []BackupTableStats    `json:"tables,omitempty"`
	Failures             []BackupVerifyFailure `json:"failures,omitempty"`
}

// RunObjectBackup streams every object under opts.Prefix from store into
// <OutDir>/objects/ and atomically writes <OutDir>/objects-manifest.json.
func RunObjectBackup(ctx context.Context, store storage.ObjectStore, opts ObjectBackupOptions) (ObjectBackupResult, error) {
	result := ObjectBackupResult{Command: "object-backup", OutDir: opts.OutDir, Bucket: opts.Bucket, Prefix: opts.Prefix}
	if store == nil {
		return result, errors.New("object storage is not configured")
	}
	outDir := strings.TrimSpace(opts.OutDir)
	if outDir == "" {
		return result, errors.New("--out directory is required")
	}
	concurrency := normalizeOpsConcurrency(opts.Concurrency)
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return result, fmt.Errorf("create output directory %s: %w", outDir, err)
	}
	objectsRoot := filepath.Join(outDir, "objects")
	if err := os.RemoveAll(objectsRoot); err != nil {
		return result, fmt.Errorf("reset objects directory %s: %w", objectsRoot, err)
	}
	if err := os.MkdirAll(objectsRoot, 0o755); err != nil {
		return result, fmt.Errorf("create objects directory %s: %w", objectsRoot, err)
	}

	listed, err := storage.ListAllObjects(ctx, store, opts.Prefix)
	if err != nil {
		return result, fmt.Errorf("list objects: %w", err)
	}
	sort.Slice(listed, func(i, j int) bool { return listed[i].Key < listed[j].Key })

	entries := make([]ObjectManifestEntry, len(listed))
	for i, obj := range listed {
		relPath, pathErr := SafeObjectRelPath(obj.Key)
		if pathErr != nil {
			return result, fmt.Errorf("map key %q: %w", obj.Key, pathErr)
		}
		entries[i] = ObjectManifestEntry{
			Key:  obj.Key,
			Path: relPath,
		}
	}

	if err := runIndexedConcurrent(ctx, len(listed), concurrency, func(idx int) error {
		obj := listed[idx]
		entry := &entries[idx]
		targetPath, resolveErr := resolveSafeBackupPath(outDir, entry.Path)
		if resolveErr != nil {
			return fmt.Errorf("key %q: %w", obj.Key, resolveErr)
		}
		if mkErr := os.MkdirAll(filepath.Dir(targetPath), 0o755); mkErr != nil {
			return fmt.Errorf("key %q create parent dir: %w", obj.Key, mkErr)
		}
		size, sha, mediaType, dlErr := streamObjectToFile(ctx, store, obj, targetPath)
		if dlErr != nil {
			return dlErr
		}
		entry.SizeBytes = size
		entry.SHA256 = sha
		entry.MediaType = mediaType
		return nil
	}); err != nil {
		return result, err
	}

	var totalBytes int64
	for _, entry := range entries {
		totalBytes += entry.SizeBytes
	}

	manifest := ObjectsManifest{
		FormatVersion: objectsManifestFormatVersion,
		CreatedAt:     time.Now().UTC().Format(time.RFC3339),
		Bucket:        opts.Bucket,
		Prefix:        opts.Prefix,
		ObjectCount:   len(entries),
		TotalBytes:    totalBytes,
		Objects:       entries,
	}
	manifestPath := filepath.Join(outDir, "objects-manifest.json")
	if err := writeJSONAtomic(manifestPath, manifest); err != nil {
		return result, fmt.Errorf("write objects-manifest.json: %w", err)
	}

	result.OK = true
	result.OutDir = outDir
	result.ManifestPath = manifestPath
	result.ObjectCount = len(entries)
	result.TotalBytes = totalBytes
	return result, nil
}

// RunObjectRestore validates every local file referenced by objects-manifest.json
// (existence, byte length, SHA-256) before performing idempotent streaming uploads
// into store.
func RunObjectRestore(ctx context.Context, store storage.ObjectStore, opts ObjectRestoreOptions) (ObjectRestoreResult, error) {
	result := ObjectRestoreResult{Command: "object-restore", InDir: opts.InDir}
	if store == nil {
		return result, errors.New("object storage is not configured")
	}
	inDir := strings.TrimSpace(opts.InDir)
	if inDir == "" {
		return result, errors.New("--in directory is required")
	}
	concurrency := normalizeOpsConcurrency(opts.Concurrency)

	manifest, failures, err := loadAndValidateObjectsManifest(inDir)
	if err != nil {
		return result, err
	}
	if len(failures) > 0 {
		return result, formatVerifyFailuresError("objects-manifest validation failed", failures)
	}

	verifyFailures := verifyManifestObjectFiles(ctx, inDir, manifest.Objects, concurrency)
	if len(verifyFailures) > 0 {
		return result, formatVerifyFailuresError("local backup integrity check failed before restore", verifyFailures)
	}
	result.VerifiedCount = len(manifest.Objects)

	if err := runIndexedConcurrent(ctx, len(manifest.Objects), concurrency, func(idx int) error {
		entry := manifest.Objects[idx]
		filePath, resolveErr := resolveSafeBackupPath(inDir, entry.Path)
		if resolveErr != nil {
			return fmt.Errorf("key %q: %w", entry.Key, resolveErr)
		}
		mediaType := strings.TrimSpace(entry.MediaType)
		if mediaType == "" {
			mediaType = "application/octet-stream"
		}
		if putErr := storage.PutFile(ctx, store, entry.Key, filePath, entry.SizeBytes, entry.SHA256, mediaType); putErr != nil {
			return fmt.Errorf("restore object key %q: %w", entry.Key, putErr)
		}
		return nil
	}); err != nil {
		return result, err
	}

	var totalBytes int64
	for _, entry := range manifest.Objects {
		totalBytes += entry.SizeBytes
	}
	result.OK = true
	result.InDir = inDir
	result.RestoredCount = len(manifest.Objects)
	result.TotalBytes = totalBytes
	return result, nil
}

// RunBackupVerify performs offline manifest and object SHA-256 verification and,
// when pool is non-nil, verifies schema_migrations consistency and 100% coverage
// across all 5 PostgreSQL strong-reference object tables.
func RunBackupVerify(ctx context.Context, pool *pgxpool.Pool, opts BackupVerifyOptions) (BackupVerifyResult, error) {
	result := BackupVerifyResult{Command: "backup-verify", Dir: opts.Dir}
	dir := strings.TrimSpace(opts.Dir)
	if dir == "" {
		return result, errors.New("--dir is required")
	}

	var failures []BackupVerifyFailure

	// 1. Verify objects-manifest.json and every archived object file.
	objManifest, manifestFailures, err := loadAndValidateObjectsManifest(dir)
	if err != nil {
		failures = append(failures, BackupVerifyFailure{
			Category: "objects_manifest",
			Reason:   err.Error(),
		})
	} else {
		result.ObjectsManifestFound = true
		result.ObjectCount = len(objManifest.Objects)
		if len(manifestFailures) > 0 {
			failures = append(failures, manifestFailures...)
		} else {
			fileFailures := verifyManifestObjectFiles(ctx, dir, objManifest.Objects, defaultOpsConcurrency)
			failures = append(failures, fileFailures...)
			result.VerifiedObjects = len(objManifest.Objects) - len(fileFailures)
			if result.VerifiedObjects < 0 {
				result.VerifiedObjects = 0
			}
		}
	}

	// 2. Verify backup-manifest.json (if present, or fail if postgres.dump exists without it).
	backupManifestPath := filepath.Join(dir, "backup-manifest.json")
	dumpPath := filepath.Join(dir, "postgres.dump")
	var backupManifest *BackupManifest
	if _, statErr := os.Stat(backupManifestPath); statErr == nil {
		result.BackupManifestFound = true
		loaded, bmFailures, bmErr := loadAndVerifyBackupManifest(dir, backupManifestPath)
		if bmErr != nil {
			failures = append(failures, BackupVerifyFailure{
				Category: "backup_manifest",
				Reason:   bmErr.Error(),
			})
		} else {
			backupManifest = &loaded
			failures = append(failures, bmFailures...)
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		failures = append(failures, BackupVerifyFailure{
			Category: "backup_manifest",
			Reason:   fmt.Sprintf("stat backup-manifest.json: %v", statErr),
		})
	} else if _, dumpStatErr := os.Stat(dumpPath); dumpStatErr == nil {
		failures = append(failures, BackupVerifyFailure{
			Category: "backup_manifest",
			Reason:   "postgres.dump exists but backup-manifest.json is missing",
		})
	}

	// 3. Online PostgreSQL schema_migrations + 5 strong-reference object tables.
	if pool != nil {
		result.OnlineDBChecked = true
		var expectedPG *BackupPostgresMeta
		if backupManifest != nil {
			expectedPG = &backupManifest.Postgres
		}
		latestVer, schemaErr := verifyBackupSchemaMigrations(ctx, pool, expectedPG)
		if schemaErr != nil {
			failures = append(failures, BackupVerifyFailure{
				Category: "schema_migrations",
				Reason:   schemaErr.Error(),
			})
		} else {
			result.SchemaVerified = true
			result.LatestMigration = latestVer
		}

		if result.ObjectsManifestFound {
			manifestByKey := make(map[string]ObjectManifestEntry, len(objManifest.Objects))
			for _, entry := range objManifest.Objects {
				manifestByKey[entry.Key] = entry
			}
			tableStats, dbFailures, dbErr := VerifyBackupObjectsWithQueryer(ctx, pool, manifestByKey)
			result.Tables = tableStats
			failures = append(failures, dbFailures...)
			if dbErr != nil {
				failures = append(failures, BackupVerifyFailure{
					Category: "database_query",
					Reason:   dbErr.Error(),
				})
			}
		}
	} else if opts.Online {
		failures = append(failures, BackupVerifyFailure{
			Category: "database",
			Reason:   "online database verification requested but database pool is unavailable",
		})
	}

	result.Failures = failures
	if len(failures) > 0 {
		return result, formatVerifyFailuresError("backup verification failed", failures)
	}
	result.OK = true
	return result, nil
}

// VerifyBackupObjectsWithQueryer verifies 100% coverage and exact byte-size +
// SHA-256 agreement across all 5 PostgreSQL strong-reference object tables:
// asset_versions, drawing_revisions (including nullable png_object_key),
// publication_build_artifacts, mermaid_render_cache, and unexpired exports in
// document_transfer_jobs.
func VerifyBackupObjectsWithQueryer(ctx context.Context, q search.Queryer, manifestByKey map[string]ObjectManifestEntry) ([]BackupTableStats, []BackupVerifyFailure, error) {
	if q == nil {
		return nil, nil, errors.New("database queryer is nil")
	}
	var stats []BackupTableStats
	var failures []BackupVerifyFailure

	checkRef := func(table, rowID, key string, wantSize int64, wantSHA string, stat *BackupTableStats) {
		stat.References++
		entry, ok := manifestByKey[key]
		if !ok {
			failures = append(failures, BackupVerifyFailure{
				Category: "missing_object",
				Table:    table,
				RowID:    rowID,
				Key:      key,
				Reason:   fmt.Sprintf("table %s row %s references missing object key %q", table, rowID, key),
			})
			return
		}
		if entry.SizeBytes != wantSize {
			failures = append(failures, BackupVerifyFailure{
				Category: "size_mismatch",
				Table:    table,
				RowID:    rowID,
				Key:      key,
				Reason:   fmt.Sprintf("table %s row %s key %q size %d differs from manifest size %d", table, rowID, key, wantSize, entry.SizeBytes),
			})
			return
		}
		if entry.SHA256 != wantSHA {
			failures = append(failures, BackupVerifyFailure{
				Category: "sha256_mismatch",
				Table:    table,
				RowID:    rowID,
				Key:      key,
				Reason:   fmt.Sprintf("table %s row %s key %q sha256 %s differs from manifest sha256 %s", table, rowID, key, wantSHA, entry.SHA256),
			})
			return
		}
		stat.Verified++
	}

	// 1. asset_versions
	{
		st := BackupTableStats{Table: "asset_versions"}
		rows, err := q.Query(ctx, `SELECT asset_id, version, object_key, byte_size, sha256 FROM public.asset_versions ORDER BY asset_id, version`)
		if err != nil {
			return stats, failures, fmt.Errorf("query asset_versions: %w", err)
		}
		for rows.Next() {
			var assetID, objectKey, sha string
			var version int
			var size int64
			if err := rows.Scan(&assetID, &version, &objectKey, &size, &sha); err != nil {
				rows.Close()
				return stats, failures, fmt.Errorf("scan asset_versions: %w", err)
			}
			checkRef("asset_versions", fmt.Sprintf("%s:v%d", assetID, version), objectKey, size, sha, &st)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return stats, failures, fmt.Errorf("iterate asset_versions: %w", err)
		}
		rows.Close()
		stats = append(stats, st)
	}

	// 2. drawing_revisions (schema, svg, nullable png)
	{
		st := BackupTableStats{Table: "drawing_revisions"}
		rows, err := q.Query(ctx, `SELECT drawing_id, version,
 schema_object_key, schema_sha256, schema_byte_size,
 svg_object_key, svg_sha256, svg_byte_size,
 png_object_key, png_sha256, png_byte_size
 FROM public.drawing_revisions ORDER BY drawing_id, version`)
		if err != nil {
			return stats, failures, fmt.Errorf("query drawing_revisions: %w", err)
		}
		for rows.Next() {
			var drawingID, schemaKey, schemaSHA, svgKey, svgSHA string
			var version int
			var schemaSize, svgSize int64
			var pngKey, pngSHA *string
			var pngSize *int64
			if err := rows.Scan(&drawingID, &version,
				&schemaKey, &schemaSHA, &schemaSize,
				&svgKey, &svgSHA, &svgSize,
				&pngKey, &pngSHA, &pngSize); err != nil {
				rows.Close()
				return stats, failures, fmt.Errorf("scan drawing_revisions: %w", err)
			}
			rowID := fmt.Sprintf("%s:v%d", drawingID, version)
			checkRef("drawing_revisions", rowID+":schema", schemaKey, schemaSize, schemaSHA, &st)
			checkRef("drawing_revisions", rowID+":svg", svgKey, svgSize, svgSHA, &st)
			if pngKey != nil {
				wantSize := int64(-1)
				if pngSize != nil {
					wantSize = *pngSize
				}
				wantSHA := ""
				if pngSHA != nil {
					wantSHA = *pngSHA
				}
				checkRef("drawing_revisions", rowID+":png", *pngKey, wantSize, wantSHA, &st)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return stats, failures, fmt.Errorf("iterate drawing_revisions: %w", err)
		}
		rows.Close()
		stats = append(stats, st)
	}

	// 3. publication_build_artifacts
	{
		st := BackupTableStats{Table: "publication_build_artifacts"}
		rows, err := q.Query(ctx, `SELECT build_id, object_key, byte_size, sha256 FROM public.publication_build_artifacts ORDER BY build_id`)
		if err != nil {
			return stats, failures, fmt.Errorf("query publication_build_artifacts: %w", err)
		}
		for rows.Next() {
			var buildID, objectKey, sha string
			var size int64
			if err := rows.Scan(&buildID, &objectKey, &size, &sha); err != nil {
				rows.Close()
				return stats, failures, fmt.Errorf("scan publication_build_artifacts: %w", err)
			}
			checkRef("publication_build_artifacts", buildID, objectKey, size, sha, &st)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return stats, failures, fmt.Errorf("iterate publication_build_artifacts: %w", err)
		}
		rows.Close()
		stats = append(stats, st)
	}

	// 4. mermaid_render_cache
	{
		st := BackupTableStats{Table: "mermaid_render_cache"}
		rows, err := q.Query(ctx, `SELECT project_id, code_sha256, renderer_version, object_key, byte_size, image_sha256 FROM public.mermaid_render_cache ORDER BY project_id, code_sha256, renderer_version`)
		if err != nil {
			return stats, failures, fmt.Errorf("query mermaid_render_cache: %w", err)
		}
		for rows.Next() {
			var projectID, codeSHA, objectKey, imageSHA string
			var rendererVersion int
			var size int64
			if err := rows.Scan(&projectID, &codeSHA, &rendererVersion, &objectKey, &size, &imageSHA); err != nil {
				rows.Close()
				return stats, failures, fmt.Errorf("scan mermaid_render_cache: %w", err)
			}
			rowID := fmt.Sprintf("%s:%s:r%d", projectID, codeSHA, rendererVersion)
			checkRef("mermaid_render_cache", rowID, objectKey, size, imageSHA, &st)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return stats, failures, fmt.Errorf("iterate mermaid_render_cache: %w", err)
		}
		rows.Close()
		stats = append(stats, st)
	}

	// 5. document_transfer_jobs (unexpired succeeded exports only)
	{
		st := BackupTableStats{Table: "document_transfer_jobs"}
		rows, err := q.Query(ctx, `SELECT id, artifact_storage_key, artifact_size_bytes, artifact_sha256
 FROM public.document_transfer_jobs
 WHERE direction = 'export'
   AND status = 'succeeded'
   AND artifact_storage_key IS NOT NULL
   AND expires_at > clock_timestamp()
 ORDER BY id`)
		if err != nil {
			return stats, failures, fmt.Errorf("query document_transfer_jobs: %w", err)
		}
		for rows.Next() {
			var jobID, objectKey, sha string
			var size int64
			if err := rows.Scan(&jobID, &objectKey, &size, &sha); err != nil {
				rows.Close()
				return stats, failures, fmt.Errorf("scan document_transfer_jobs: %w", err)
			}
			checkRef("document_transfer_jobs", jobID, objectKey, size, sha, &st)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return stats, failures, fmt.Errorf("iterate document_transfer_jobs: %w", err)
		}
		rows.Close()
		stats = append(stats, st)
	}

	return stats, failures, nil
}

func verifyBackupSchemaMigrations(ctx context.Context, pool *pgxpool.Pool, expected *BackupPostgresMeta) (int, error) {
	migrations, err := migrate.LoadEmbedded()
	if err != nil {
		return 0, fmt.Errorf("load embedded migrations: %w", err)
	}
	if err := migrate.Verify(ctx, pool, migrations); err != nil {
		return 0, err
	}
	var maxVer, count int
	var latestName string
	if err := pool.QueryRow(ctx, `
		SELECT COALESCE(MAX(version), 0),
		       COUNT(*)::int,
		       COALESCE((SELECT name FROM public.schema_migrations ORDER BY version DESC LIMIT 1), '')
		FROM public.schema_migrations`).Scan(&maxVer, &count, &latestName); err != nil {
		return 0, fmt.Errorf("inspect schema_migrations: %w", err)
	}
	if expected != nil {
		if expected.LatestMigrationVersion > 0 && maxVer != expected.LatestMigrationVersion {
			return maxVer, fmt.Errorf("schema_migrations latest version %d != backup manifest version %d", maxVer, expected.LatestMigrationVersion)
		}
		if expected.MigrationCount > 0 && count != expected.MigrationCount {
			return maxVer, fmt.Errorf("schema_migrations count %d != backup manifest count %d", count, expected.MigrationCount)
		}
		if expected.LatestMigrationName != "" && latestName != expected.LatestMigrationName {
			return maxVer, fmt.Errorf("schema_migrations latest name %q != backup manifest name %q", latestName, expected.LatestMigrationName)
		}
	}
	return maxVer, nil
}

// SafeObjectRelPath maps an arbitrary S3 object key to a deterministic,
// traversal-proof relative file path beneath objects/.
func SafeObjectRelPath(key string) (string, error) {
	if key == "" {
		return "", errors.New("object key must not be empty")
	}
	parts := strings.Split(key, "/")
	encoded := make([]string, len(parts))
	for i, seg := range parts {
		encoded[i] = encodeObjectSegment(seg)
	}
	encoded[len(encoded)-1] += ".obj"
	rel := path.Join(append([]string{"objects"}, encoded...)...)
	if !filepath.IsLocal(filepath.FromSlash(rel)) || !strings.HasPrefix(rel, "objects/") {
		return "", fmt.Errorf("derived unsafe relative path %q for key %q", rel, key)
	}
	return rel, nil
}

func encodeObjectSegment(seg string) string {
	if seg == "" {
		return "%00"
	}
	if seg == "." {
		return "%2E"
	}
	if seg == ".." {
		return "%2E%2E"
	}
	var b strings.Builder
	for i := 0; i < len(seg); i++ {
		ch := seg[i]
		isSafe := (ch >= 'A' && ch <= 'Z') ||
			(ch >= 'a' && ch <= 'z') ||
			(ch >= '0' && ch <= '9') ||
			ch == '.' || ch == '_' || ch == '-'
		if isSafe {
			b.WriteByte(ch)
		} else {
			fmt.Fprintf(&b, "%%%02X", ch)
		}
	}
	out := b.String()
	if len(out) > 180 {
		sum := sha256.Sum256([]byte(seg))
		out = out[:120] + "~" + hex.EncodeToString(sum[:8])
	}
	return out
}

func resolveSafeBackupPath(baseDir, relSlash string) (string, error) {
	cleanSlash := path.Clean(strings.TrimSpace(relSlash))
	native := filepath.FromSlash(cleanSlash)
	if cleanSlash == "" || cleanSlash == "." || !filepath.IsLocal(native) {
		return "", fmt.Errorf("unsafe backup path %q", relSlash)
	}
	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return "", err
	}
	joined := filepath.Join(absBase, native)
	relCheck, err := filepath.Rel(absBase, joined)
	if err != nil || relCheck == "." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) || relCheck == ".." {
		return "", fmt.Errorf("path %q escapes backup directory", relSlash)
	}
	return joined, nil
}

func streamObjectToFile(ctx context.Context, store storage.ObjectStore, obj storage.ListedObject, targetPath string) (int64, string, string, error) {
	rc, err := store.GetStream(ctx, obj.Key, 0)
	if err != nil {
		return 0, "", "", fmt.Errorf("download object key %q: %w", obj.Key, err)
	}
	defer rc.Close()

	dir := filepath.Dir(targetPath)
	tmp, err := os.CreateTemp(dir, ".tmp-obj-*")
	if err != nil {
		return 0, "", "", fmt.Errorf("create temp file for key %q: %w", obj.Key, err)
	}
	tmpName := tmp.Name()
	keep := false
	defer func() {
		if !keep {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()

	hasher := sha256.New()
	var headBuf [512]byte
	var headLen int
	buf := make([]byte, 64<<10)
	var written int64
	for {
		n, readErr := rc.Read(buf)
		if n > 0 {
			if headLen < len(headBuf) {
				copied := copy(headBuf[headLen:], buf[:n])
				headLen += copied
			}
			if _, wErr := tmp.Write(buf[:n]); wErr != nil {
				return 0, "", "", fmt.Errorf("write object key %q: %w", obj.Key, wErr)
			}
			_, _ = hasher.Write(buf[:n])
			written += int64(n)
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return 0, "", "", fmt.Errorf("stream object key %q: %w", obj.Key, readErr)
		}
	}
	if obj.Size >= 0 && written != obj.Size {
		return 0, "", "", fmt.Errorf("object key %q streamed %d bytes, listing reported %d", obj.Key, written, obj.Size)
	}
	if err := tmp.Close(); err != nil {
		return 0, "", "", fmt.Errorf("close temp file for key %q: %w", obj.Key, err)
	}
	if err := os.Rename(tmpName, targetPath); err != nil {
		return 0, "", "", fmt.Errorf("commit file for key %q: %w", obj.Key, err)
	}
	keep = true
	return written, hex.EncodeToString(hasher.Sum(nil)), detectBackupMediaType(obj.Key, headBuf[:headLen]), nil
}

func detectBackupMediaType(key string, head []byte) string {
	ext := strings.ToLower(path.Ext(key))
	switch ext {
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".avif":
		return "image/avif"
	case ".gif":
		return "image/gif"
	case ".pdf":
		return "application/pdf"
	case ".zip", ".dfpkg":
		return "application/zip"
	case ".json":
		return "application/json"
	case ".md":
		return "text/markdown"
	}
	if ext != "" {
		if mt := mime.TypeByExtension(ext); mt != "" {
			return cleanMediaType(mt)
		}
	}
	if len(head) > 0 {
		detected := cleanMediaType(http.DetectContentType(head))
		trimmed := strings.TrimSpace(string(head))
		if detected == "text/plain" || detected == "text/xml" {
			if strings.HasPrefix(trimmed, "<svg") || strings.Contains(trimmed, "<svg ") {
				return "image/svg+xml"
			}
			if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
				return "application/json"
			}
		}
		if detected != "" {
			return detected
		}
	}
	return "application/octet-stream"
}

func cleanMediaType(raw string) string {
	base := strings.TrimSpace(strings.Split(raw, ";")[0])
	if base == "" {
		return "application/octet-stream"
	}
	return strings.ToLower(base)
}

func loadAndValidateObjectsManifest(dir string) (ObjectsManifest, []BackupVerifyFailure, error) {
	var manifest ObjectsManifest
	manifestPath := filepath.Join(dir, "objects-manifest.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return manifest, nil, fmt.Errorf("read objects-manifest.json: %w", err)
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return manifest, nil, fmt.Errorf("parse objects-manifest.json: %w", err)
	}
	if manifest.FormatVersion != objectsManifestFormatVersion {
		return manifest, nil, fmt.Errorf("unsupported objects-manifest.json formatVersion %d", manifest.FormatVersion)
	}
	var failures []BackupVerifyFailure
	seenKeys := make(map[string]bool, len(manifest.Objects))
	seenPaths := make(map[string]bool, len(manifest.Objects))
	for _, entry := range manifest.Objects {
		if entry.Key == "" {
			failures = append(failures, BackupVerifyFailure{Category: "objects_manifest", Reason: "entry has empty key"})
			continue
		}
		if seenKeys[entry.Key] {
			failures = append(failures, BackupVerifyFailure{Category: "objects_manifest", Key: entry.Key, Reason: fmt.Sprintf("duplicate key %q in objects-manifest.json", entry.Key)})
			continue
		}
		seenKeys[entry.Key] = true
		if entry.SizeBytes < 0 {
			failures = append(failures, BackupVerifyFailure{Category: "objects_manifest", Key: entry.Key, Reason: fmt.Sprintf("key %q has negative sizeBytes %d", entry.Key, entry.SizeBytes)})
			continue
		}
		if !isLowerSHA256(entry.SHA256) {
			failures = append(failures, BackupVerifyFailure{Category: "objects_manifest", Key: entry.Key, Reason: fmt.Sprintf("key %q has invalid sha256 %q", entry.Key, entry.SHA256)})
			continue
		}
		if !strings.HasPrefix(entry.Path, "objects/") {
			failures = append(failures, BackupVerifyFailure{Category: "objects_manifest", Key: entry.Key, Reason: fmt.Sprintf("key %q path %q must reside under objects/", entry.Key, entry.Path)})
			continue
		}
		if _, pathErr := resolveSafeBackupPath(dir, entry.Path); pathErr != nil {
			failures = append(failures, BackupVerifyFailure{Category: "objects_manifest", Key: entry.Key, Reason: fmt.Sprintf("key %q invalid path: %v", entry.Key, pathErr)})
			continue
		}
		if seenPaths[entry.Path] {
			failures = append(failures, BackupVerifyFailure{Category: "objects_manifest", Key: entry.Key, Reason: fmt.Sprintf("key %q shares duplicate path %q", entry.Key, entry.Path)})
			continue
		}
		seenPaths[entry.Path] = true
	}
	return manifest, failures, nil
}

func verifyManifestObjectFiles(ctx context.Context, dir string, entries []ObjectManifestEntry, concurrency int) []BackupVerifyFailure {
	if len(entries) == 0 {
		return nil
	}
	concurrency = normalizeOpsConcurrency(concurrency)
	results := make([]*BackupVerifyFailure, len(entries))
	_ = runIndexedConcurrent(ctx, len(entries), concurrency, func(idx int) error {
		entry := entries[idx]
		filePath, err := resolveSafeBackupPath(dir, entry.Path)
		if err != nil {
			results[idx] = &BackupVerifyFailure{
				Category: "unsafe_path",
				Key:      entry.Key,
				Reason:   fmt.Sprintf("key %q: %v", entry.Key, err),
			}
			return nil
		}
		actualSize, actualSHA, err := hashFileSHA256(filePath)
		if err != nil {
			cat := "missing_object_file"
			if !errors.Is(err, os.ErrNotExist) {
				cat = "read_object_file"
			}
			results[idx] = &BackupVerifyFailure{
				Category: cat,
				Key:      entry.Key,
				Reason:   fmt.Sprintf("key %q (%s): %v", entry.Key, entry.Path, err),
			}
			return nil
		}
		if actualSize != entry.SizeBytes {
			results[idx] = &BackupVerifyFailure{
				Category: "size_mismatch",
				Key:      entry.Key,
				Reason:   fmt.Sprintf("key %q size mismatch: got %d, want %d", entry.Key, actualSize, entry.SizeBytes),
			}
			return nil
		}
		if actualSHA != entry.SHA256 {
			results[idx] = &BackupVerifyFailure{
				Category: "sha256_mismatch",
				Key:      entry.Key,
				Reason:   fmt.Sprintf("key %q sha256 mismatch: got %s, want %s", entry.Key, actualSHA, entry.SHA256),
			}
			return nil
		}
		return nil
	})
	var failures []BackupVerifyFailure
	for _, r := range results {
		if r != nil {
			failures = append(failures, *r)
		}
	}
	return failures
}

// ComputeBackupOverallChecksum computes the canonical overall SHA-256 over a
// backup manifest's file entries (sorted by path as "<path>:<size>:<sha256>\n").
func ComputeBackupOverallChecksum(files []BackupManifestFile) string {
	sorted := append([]BackupManifestFile(nil), files...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Path < sorted[j].Path })
	h := sha256.New()
	for _, f := range sorted {
		_, _ = fmt.Fprintf(h, "%s:%d:%s\n", f.Path, f.SizeBytes, f.SHA256)
	}
	return hex.EncodeToString(h.Sum(nil))
}

func loadAndVerifyBackupManifest(dir, manifestPath string) (BackupManifest, []BackupVerifyFailure, error) {
	var manifest BackupManifest
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return manifest, nil, fmt.Errorf("read backup-manifest.json: %w", err)
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return manifest, nil, fmt.Errorf("parse backup-manifest.json: %w", err)
	}
	if manifest.FormatVersion != backupManifestFormatVersion {
		return manifest, nil, fmt.Errorf("unsupported backup-manifest.json formatVersion %d", manifest.FormatVersion)
	}
	var failures []BackupVerifyFailure
	wantOverall := ComputeBackupOverallChecksum(manifest.Files)
	if !isLowerSHA256(manifest.OverallChecksum) || manifest.OverallChecksum != wantOverall {
		failures = append(failures, BackupVerifyFailure{
			Category: "overall_checksum_mismatch",
			Key:      "backup-manifest.json",
			Reason:   fmt.Sprintf("backup-manifest.json overallChecksum %q differs from computed %s", manifest.OverallChecksum, wantOverall),
		})
	}
	seenFiles := map[string]bool{}
	for _, f := range manifest.Files {
		seenFiles[f.Path] = true
		fullPath, pathErr := resolveSafeBackupPath(dir, f.Path)
		if pathErr != nil {
			failures = append(failures, BackupVerifyFailure{
				Category: "unsafe_path",
				Key:      f.Path,
				Reason:   fmt.Sprintf("manifest file %q: %v", f.Path, pathErr),
			})
			continue
		}
		actualSize, actualSHA, hashErr := hashFileSHA256(fullPath)
		if hashErr != nil {
			failures = append(failures, BackupVerifyFailure{
				Category: "missing_backup_file",
				Key:      f.Path,
				Reason:   fmt.Sprintf("manifest file %q: %v", f.Path, hashErr),
			})
			continue
		}
		if actualSize != f.SizeBytes {
			failures = append(failures, BackupVerifyFailure{
				Category: "size_mismatch",
				Key:      f.Path,
				Reason:   fmt.Sprintf("manifest file %q size mismatch: got %d, want %d", f.Path, actualSize, f.SizeBytes),
			})
		}
		if actualSHA != f.SHA256 {
			failures = append(failures, BackupVerifyFailure{
				Category: "sha256_mismatch",
				Key:      f.Path,
				Reason:   fmt.Sprintf("manifest file %q sha256 mismatch: got %s, want %s", f.Path, actualSHA, f.SHA256),
			})
		}
	}
	for _, required := range []string{"postgres.dump", "objects-manifest.json"} {
		if !seenFiles[required] {
			failures = append(failures, BackupVerifyFailure{
				Category: "backup_manifest",
				Key:      required,
				Reason:   fmt.Sprintf("backup-manifest.json missing required file entry %q", required),
			})
		}
	}
	return manifest, failures, nil
}

func hashFileSHA256(filePath string) (int64, string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	h := sha256.New()
	buf := make([]byte, 64<<10)
	n, err := io.CopyBuffer(h, f, buf)
	if err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

func writeJSONAtomic(targetPath string, value any) error {
	encoded, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	encoded = append(encoded, '\n')
	tmp, err := os.CreateTemp(filepath.Dir(targetPath), ".tmp-manifest-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	keep := false
	defer func() {
		if !keep {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(encoded); err != nil {
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, targetPath); err != nil {
		return err
	}
	keep = true
	return nil
}

func isLowerSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f')) {
			return false
		}
	}
	return true
}

func normalizeOpsConcurrency(n int) int {
	if n <= 0 {
		return defaultOpsConcurrency
	}
	if n > maxOpsConcurrency {
		return maxOpsConcurrency
	}
	return n
}

func runIndexedConcurrent(ctx context.Context, count, concurrency int, fn func(idx int) error) error {
	if count == 0 {
		return nil
	}
	concurrency = min(normalizeOpsConcurrency(concurrency), count)
	workCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	jobs := make(chan int)
	var (
		mu       sync.Mutex
		firstErr error
		wg       sync.WaitGroup
	)
	recordErr := func(err error) {
		if err == nil {
			return
		}
		mu.Lock()
		if firstErr == nil {
			firstErr = err
			cancel()
		}
		mu.Unlock()
	}

	for w := 0; w < concurrency; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if workCtx.Err() != nil {
					return
				}
				if err := fn(idx); err != nil {
					recordErr(err)
					return
				}
			}
		}()
	}

	for i := 0; i < count; i++ {
		select {
		case <-workCtx.Done():
			i = count
		case jobs <- i:
		}
	}
	close(jobs)
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	return ctx.Err()
}

func formatVerifyFailuresError(prefix string, failures []BackupVerifyFailure) error {
	if len(failures) == 0 {
		return nil
	}
	limit := min(len(failures), 5)
	parts := make([]string, 0, limit)
	for i := 0; i < limit; i++ {
		parts = append(parts, failures[i].Reason)
	}
	if len(failures) > limit {
		parts = append(parts, fmt.Sprintf("(+%d more)", len(failures)-limit))
	}
	return fmt.Errorf("%s (%d issue(s)): %s", prefix, len(failures), strings.Join(parts, "; "))
}

func parseConcurrencyFlag(n int) (int, error) {
	if n < 1 || n > maxOpsConcurrency {
		return 0, fmt.Errorf("--concurrency %d must be between 1 and %d", n, maxOpsConcurrency)
	}
	return n, nil
}
