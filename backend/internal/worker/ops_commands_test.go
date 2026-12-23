package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

func TestSafeObjectRelPathPreventsTraversalAndCollisions(t *testing.T) {
	keys := []string{
		"projects/p1/assets/a1/1-abc.png",
		"projects/p1/assets/a1",
		"projects/p1/assets/a1/sub",
		"../etc/passwd",
		"a//b/./c",
		"a%2Fb",
		"a/b",
	}
	seen := map[string]string{}
	for _, key := range keys {
		rel, err := SafeObjectRelPath(key)
		if err != nil {
			t.Fatalf("SafeObjectRelPath(%q) error: %v", key, err)
		}
		if !strings.HasPrefix(rel, "objects/") || !filepath.IsLocal(filepath.FromSlash(rel)) {
			t.Fatalf("unsafe relative path %q for key %q", rel, key)
		}
		if prev, dup := seen[rel]; dup {
			t.Fatalf("path collision %q for keys %q and %q", rel, prev, key)
		}
		seen[rel] = key
	}
	if _, err := SafeObjectRelPath(""); err == nil {
		t.Fatal("empty key must fail")
	}
}

func TestObjectBackupRestoreAndVerifyLifecycle(t *testing.T) {
	ctx := context.Background()
	src := storage.NewMemoryStore("core/")
	objects := map[string]struct {
		body      []byte
		mediaType string
	}{
		"projects/p1/assets/a1/1-img.png":       {body: []byte("\x89PNG\r\n\x1a\npayload-png"), mediaType: "image/png"},
		"projects/p1/drawings/d1/v1.svg":        {body: []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`), mediaType: "image/svg+xml"},
		"projects/p1/builds/b1/site.zip":        {body: []byte("PK\x03\x04zip-bytes"), mediaType: "application/zip"},
		"projects/p1/mermaid/m1/diagram.png":    {body: []byte("\x89PNG\r\n\x1a\nmermaid"), mediaType: "image/png"},
		"transfer/exports/org1/j1/export.dfpkg": {body: []byte("PK\x03\x04dfpkg-bytes"), mediaType: "application/zip"},
	}
	for rel, obj := range objects {
		if err := src.Put(ctx, src.Key(rel), obj.body, obj.mediaType); err != nil {
			t.Fatal(err)
		}
	}
	// Seed an object outside the configured prefix to prove prefix isolation.
	if err := src.Put(ctx, "other-prefix/ignore.bin", []byte("ignored"), "application/octet-stream"); err != nil {
		t.Fatal(err)
	}

	backupDir := filepath.Join(t.TempDir(), "backup")
	backupRes, err := RunObjectBackup(ctx, src, ObjectBackupOptions{
		OutDir:      backupDir,
		Bucket:      "docfabric",
		Prefix:      "core/",
		Concurrency: 2,
	})
	if err != nil {
		t.Fatalf("RunObjectBackup: %v", err)
	}
	if !backupRes.OK || backupRes.ObjectCount != len(objects) {
		t.Fatalf("unexpected backup result: %+v", backupRes)
	}

	rawManifest, err := os.ReadFile(backupRes.ManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"AWS_SECRET_ACCESS_KEY", "PGPASSWORD", "MEILISEARCH", "http://", "https://"} {
		if strings.Contains(string(rawManifest), forbidden) {
			t.Fatalf("objects-manifest.json contains forbidden secret/endpoint marker %q", forbidden)
		}
	}
	var manifest ObjectsManifest
	if err := json.Unmarshal(rawManifest, &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest.ObjectCount != len(objects) || len(manifest.Objects) != len(objects) {
		t.Fatalf("manifest counts mismatch: %+v", manifest)
	}
	for _, entry := range manifest.Objects {
		if entry.MediaType == "" || len(entry.SHA256) != 64 {
			t.Fatalf("incomplete manifest entry: %+v", entry)
		}
	}

	// Verify offline succeeds.
	verifyRes, err := RunBackupVerify(ctx, nil, BackupVerifyOptions{Dir: backupDir})
	if err != nil || !verifyRes.OK || verifyRes.VerifiedObjects != len(objects) {
		t.Fatalf("RunBackupVerify offline failed: res=%+v err=%v", verifyRes, err)
	}

	// Restore to empty MemoryStore succeeds and is idempotent.
	dst := storage.NewMemoryStore("core/")
	restoreRes, err := RunObjectRestore(ctx, dst, ObjectRestoreOptions{InDir: backupDir, Concurrency: 2})
	if err != nil || !restoreRes.OK || restoreRes.RestoredCount != len(objects) {
		t.Fatalf("RunObjectRestore failed: res=%+v err=%v", restoreRes, err)
	}
	restoreRes2, err := RunObjectRestore(ctx, dst, ObjectRestoreOptions{InDir: backupDir, Concurrency: 2})
	if err != nil || restoreRes2.RestoredCount != len(objects) {
		t.Fatalf("idempotent second RunObjectRestore failed: res=%+v err=%v", restoreRes2, err)
	}
	for rel, obj := range objects {
		got, ok := dst.Snapshot(dst.Key(rel))
		if !ok || !bytes.Equal(got, obj.body) {
			t.Fatalf("restored object %q mismatch (present=%v)", rel, ok)
		}
	}

	// Tampering an object file causes BOTH object-restore (with zero uploads!) and backup-verify to fail naming the exact key.
	tamperEntry := manifest.Objects[0]
	tamperPath := filepath.Join(backupDir, filepath.FromSlash(tamperEntry.Path))
	if err := os.WriteFile(tamperPath, []byte("tampered-bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	freshDst := storage.NewMemoryStore("core/")
	if _, err := RunObjectRestore(ctx, freshDst, ObjectRestoreOptions{InDir: backupDir}); err == nil || !strings.Contains(err.Error(), tamperEntry.Key) {
		t.Fatalf("tampered restore must fail naming key %q, got err=%v", tamperEntry.Key, err)
	}
	if freshDst.Count() != 0 {
		t.Fatalf("tampered pre-check must abort before uploading any object (uploaded=%d)", freshDst.Count())
	}
	if verifyErrRes, err := RunBackupVerify(ctx, nil, BackupVerifyOptions{Dir: backupDir}); err == nil || !strings.Contains(err.Error(), tamperEntry.Key) {
		t.Fatalf("tampered verify must fail naming key %q, got res=%+v err=%v", tamperEntry.Key, verifyErrRes, err)
	}

	// Deleting the file triggers missing_object_file naming the exact key.
	if err := os.Remove(tamperPath); err != nil {
		t.Fatal(err)
	}
	if _, err := RunBackupVerify(ctx, nil, BackupVerifyOptions{Dir: backupDir}); err == nil || !strings.Contains(err.Error(), tamperEntry.Key) {
		t.Fatalf("missing object verify must fail naming key %q, got err=%v", tamperEntry.Key, err)
	}
}

func TestBackupVerifyChecksBackupManifestAndOverallChecksum(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	store := storage.NewMemoryStore()
	if err := store.Put(ctx, "assets/a1/1-ok", []byte("hello"), "text/plain"); err != nil {
		t.Fatal(err)
	}
	if _, err := RunObjectBackup(ctx, store, ObjectBackupOptions{OutDir: dir, Bucket: "docfabric"}); err != nil {
		t.Fatal(err)
	}

	dumpBytes := []byte("PGDMP-fake-dump-payload")
	if err := os.WriteFile(filepath.Join(dir, "postgres.dump"), dumpBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	objManifestBytes, err := os.ReadFile(filepath.Join(dir, "objects-manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	files := []BackupManifestFile{
		{Path: "postgres.dump", SizeBytes: int64(len(dumpBytes)), SHA256: sha256HexBytes(dumpBytes)},
		{Path: "objects-manifest.json", SizeBytes: int64(len(objManifestBytes)), SHA256: sha256HexBytes(objManifestBytes)},
	}
	bm := BackupManifest{
		FormatVersion: 1,
		CreatedAt:     time.Now().UTC().Format(time.RFC3339),
		Mode:          "direct",
		Postgres: BackupPostgresMeta{
			Version:                "PostgreSQL 17.2",
			Database:               "docfabric",
			LatestMigrationVersion: 19,
			LatestMigrationName:    "0019_observability_audit_dlq.sql",
			MigrationCount:         19,
		},
		Meilisearch: BackupMeilisearchMeta{
			Version:         "1.55.0",
			RebuildRequired: true,
			Indexes:         []string{search.AdminIndexUID, search.ReaderIndexUID},
		},
		Files:           files,
		OverallChecksum: ComputeBackupOverallChecksum(files),
	}
	if err := writeJSONAtomic(filepath.Join(dir, "backup-manifest.json"), bm); err != nil {
		t.Fatal(err)
	}

	res, err := RunBackupVerify(ctx, nil, BackupVerifyOptions{Dir: dir})
	if err != nil || !res.OK || !res.BackupManifestFound || !res.ObjectsManifestFound {
		t.Fatalf("valid full backup verify failed: res=%+v err=%v", res, err)
	}

	// Tampering postgres.dump must fail and name postgres.dump.
	if err := os.WriteFile(filepath.Join(dir, "postgres.dump"), []byte("corrupted-dump"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := RunBackupVerify(ctx, nil, BackupVerifyOptions{Dir: dir}); err == nil || !strings.Contains(err.Error(), "postgres.dump") {
		t.Fatalf("tampered postgres.dump must fail naming postgres.dump, got err=%v", err)
	}

	// Restore postgres.dump and tamper overallChecksum.
	if err := os.WriteFile(filepath.Join(dir, "postgres.dump"), dumpBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	bm.OverallChecksum = strings.Repeat("0", 64)
	if err := writeJSONAtomic(filepath.Join(dir, "backup-manifest.json"), bm); err != nil {
		t.Fatal(err)
	}
	if _, err := RunBackupVerify(ctx, nil, BackupVerifyOptions{Dir: dir}); err == nil || !strings.Contains(err.Error(), "overallChecksum") {
		t.Fatalf("tampered overallChecksum must fail, got err=%v", err)
	}
}

type mockRows struct {
	pgx.Rows
	data [][]any
	idx  int
}

func (r *mockRows) Close()                                       {}
func (r *mockRows) Err() error                                   { return nil }
func (r *mockRows) CommandTag() pgconn.CommandTag                { return pgconn.CommandTag{} }
func (r *mockRows) FieldDescriptions() []pgconn.FieldDescription { return nil }
func (r *mockRows) RawValues() [][]byte                          { return nil }
func (r *mockRows) Conn() *pgx.Conn                              { return nil }
func (r *mockRows) Values() ([]any, error)                       { return nil, nil }
func (r *mockRows) Next() bool {
	if r.idx >= len(r.data) {
		return false
	}
	r.idx++
	return true
}
func (r *mockRows) Scan(dest ...any) error {
	row := r.data[r.idx-1]
	if len(dest) != len(row) {
		return fmt.Errorf("scan column count %d != %d", len(dest), len(row))
	}
	for i, val := range row {
		switch d := dest[i].(type) {
		case *string:
			*d = val.(string)
		case *int:
			*d = val.(int)
		case *int64:
			*d = val.(int64)
		case *[]byte:
			*d = val.([]byte)
		case *time.Time:
			*d = val.(time.Time)
		case **string:
			if val == nil {
				*d = nil
			} else {
				s := val.(string)
				*d = &s
			}
		case **int64:
			if val == nil {
				*d = nil
			} else {
				n := val.(int64)
				*d = &n
			}
		default:
			return fmt.Errorf("unsupported mock scan type %T", dest[i])
		}
	}
	return nil
}

type mockBackupVerifyQueryer struct {
	assetRows    [][]any
	drawingRows  [][]any
	buildRows    [][]any
	mermaidRows  [][]any
	transferRows [][]any
}

func (q *mockBackupVerifyQueryer) Query(_ context.Context, sql string, _ ...any) (pgx.Rows, error) {
	switch {
	case strings.Contains(sql, "FROM public.asset_versions"):
		return &mockRows{data: q.assetRows}, nil
	case strings.Contains(sql, "FROM public.drawing_revisions"):
		return &mockRows{data: q.drawingRows}, nil
	case strings.Contains(sql, "FROM public.publication_build_artifacts"):
		return &mockRows{data: q.buildRows}, nil
	case strings.Contains(sql, "FROM public.mermaid_render_cache"):
		return &mockRows{data: q.mermaidRows}, nil
	case strings.Contains(sql, "FROM public.document_transfer_jobs"):
		return &mockRows{data: q.transferRows}, nil
	default:
		return nil, fmt.Errorf("unexpected query: %s", sql)
	}
}

func (q *mockBackupVerifyQueryer) QueryRow(_ context.Context, _ string, _ ...any) pgx.Row {
	return fakeWorkerRow{scanFn: func(...any) error { return pgx.ErrNoRows }}
}

func TestVerifyBackupObjectsWithQueryerCoversFiveTablesAndNullablePNG(t *testing.T) {
	ctx := context.Background()
	shaA := strings.Repeat("a", 64)
	shaB := strings.Repeat("b", 64)
	shaC := strings.Repeat("c", 64)
	shaD := strings.Repeat("d", 64)
	shaE := strings.Repeat("e", 64)
	shaF := strings.Repeat("f", 64)
	shaG := strings.Repeat("1", 64)

	manifest := map[string]ObjectManifestEntry{
		"assets/a1/v1":          {Key: "assets/a1/v1", SizeBytes: 10, SHA256: shaA},
		"drawings/d1/v1.json":   {Key: "drawings/d1/v1.json", SizeBytes: 20, SHA256: shaB},
		"drawings/d1/v1.svg":    {Key: "drawings/d1/v1.svg", SizeBytes: 30, SHA256: shaC},
		"drawings/d2/v1.json":   {Key: "drawings/d2/v1.json", SizeBytes: 21, SHA256: shaB},
		"drawings/d2/v1.svg":    {Key: "drawings/d2/v1.svg", SizeBytes: 31, SHA256: shaC},
		"drawings/d2/v1.png":    {Key: "drawings/d2/v1.png", SizeBytes: 40, SHA256: shaD},
		"builds/b1/site.zip":    {Key: "builds/b1/site.zip", SizeBytes: 50, SHA256: shaE},
		"mermaid/m1/img.png":    {Key: "mermaid/m1/img.png", SizeBytes: 60, SHA256: shaF},
		"transfer/exp1/out.zip": {Key: "transfer/exp1/out.zip", SizeBytes: 70, SHA256: shaG},
	}

	q := &mockBackupVerifyQueryer{
		assetRows: [][]any{{"a1", 1, "assets/a1/v1", int64(10), shaA}},
		drawingRows: [][]any{
			{"d1", 1, "drawings/d1/v1.json", shaB, int64(20), "drawings/d1/v1.svg", shaC, int64(30), nil, nil, nil},
			{"d2", 1, "drawings/d2/v1.json", shaB, int64(21), "drawings/d2/v1.svg", shaC, int64(31), "drawings/d2/v1.png", shaD, int64(40)},
		},
		buildRows:    [][]any{{"b1", "builds/b1/site.zip", int64(50), shaE}},
		mermaidRows:  [][]any{{"p1", shaA, 1, "mermaid/m1/img.png", int64(60), shaF}},
		transferRows: [][]any{{"j1", "transfer/exp1/out.zip", int64(70), shaG}},
	}

	stats, failures, err := VerifyBackupObjectsWithQueryer(ctx, q, manifest)
	if err != nil || len(failures) != 0 || len(stats) != 5 {
		t.Fatalf("expected 5/5 tables verified cleanly, got stats=%+v failures=%+v err=%v", stats, failures, err)
	}
	if stats[1].References != 5 || stats[1].Verified != 5 {
		t.Fatalf("drawing_revisions expected 5 references (2 without png + 3 with png), got %+v", stats[1])
	}

	// Missing png_object_key when non-null must fail naming exact key.
	delete(manifest, "drawings/d2/v1.png")
	_, failures, err = VerifyBackupObjectsWithQueryer(ctx, q, manifest)
	if err != nil || len(failures) != 1 || failures[0].Key != "drawings/d2/v1.png" || failures[0].Table != "drawing_revisions" {
		t.Fatalf("expected failure on drawing_revisions png key, got failures=%+v err=%v", failures, err)
	}
	manifest["drawings/d2/v1.png"] = ObjectManifestEntry{Key: "drawings/d2/v1.png", SizeBytes: 40, SHA256: shaD}

	// SHA-256 mismatch on unexpired export job must fail naming exact key.
	manifest["transfer/exp1/out.zip"] = ObjectManifestEntry{Key: "transfer/exp1/out.zip", SizeBytes: 70, SHA256: strings.Repeat("9", 64)}
	_, failures, err = VerifyBackupObjectsWithQueryer(ctx, q, manifest)
	if err != nil || len(failures) != 1 || failures[0].Key != "transfer/exp1/out.zip" || failures[0].Table != "document_transfer_jobs" {
		t.Fatalf("expected failure on document_transfer_jobs key, got failures=%+v err=%v", failures, err)
	}
}

type rebuildMockQueryer struct {
	projects []string
	sites    []string
	// project -> truth docs
	docRows map[string][][]any
	// site -> serving
	servingSites map[string]struct {
		projectID string
		pubID     string
		buildID   string
		manifest  []byte
	}
}

func (q *rebuildMockQueryer) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	switch {
	case strings.Contains(sql, "SELECT id FROM public.projects"):
		rows := make([][]any, len(q.projects))
		for i, id := range q.projects {
			rows[i] = []any{id}
		}
		return &mockRows{data: rows}, nil
	case strings.Contains(sql, "SELECT id FROM public.sites"):
		rows := make([][]any, len(q.sites))
		for i, id := range q.sites {
			rows[i] = []any{id}
		}
		return &mockRows{data: rows}, nil
	case strings.Contains(sql, "FROM documents d") && strings.Contains(sql, "document_kind = 'kdoc'"):
		pid := args[0].(string)
		return &mockRows{data: q.docRows[pid]}, nil
	case strings.Contains(sql, "FROM documents d"):
		return &mockRows{}, nil
	default:
		return &mockRows{}, nil
	}
}

type rebuildMockRow struct {
	scan func(dest ...any) error
}

func (r rebuildMockRow) Scan(dest ...any) error { return r.scan(dest...) }

func (q *rebuildMockQueryer) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	switch {
	case strings.Contains(sql, "SELECT EXISTS(SELECT 1 FROM public.projects"):
		id := args[0].(string)
		found := false
		for _, p := range q.projects {
			if p == id {
				found = true
			}
		}
		return rebuildMockRow{scan: func(dest ...any) error { *(dest[0].(*bool)) = found; return nil }}
	case strings.Contains(sql, "SELECT EXISTS(SELECT 1 FROM public.sites"):
		id := args[0].(string)
		found := false
		for _, s := range q.sites {
			if s == id {
				found = true
			}
		}
		return rebuildMockRow{scan: func(dest ...any) error { *(dest[0].(*bool)) = found; return nil }}
	case strings.Contains(sql, "SELECT project_id,current_publication_id,serving_state FROM sites"):
		sid := args[0].(string)
		sv, ok := q.servingSites[sid]
		if !ok {
			return rebuildMockRow{scan: func(...any) error { return pgx.ErrNoRows }}
		}
		return rebuildMockRow{scan: func(dest ...any) error {
			*(dest[0].(*string)) = sv.projectID
			pub := sv.pubID
			*(dest[1].(**string)) = &pub
			*(dest[2].(*string)) = "serving"
			return nil
		}}
	case strings.Contains(sql, "SELECT build_id FROM site_activation_heads"):
		sid := args[0].(string)
		sv, ok := q.servingSites[sid]
		if !ok {
			return rebuildMockRow{scan: func(...any) error { return pgx.ErrNoRows }}
		}
		return rebuildMockRow{scan: func(dest ...any) error {
			b := sv.buildID
			*(dest[0].(**string)) = &b
			return nil
		}}
	case strings.Contains(sql, "FROM publications p"):
		pubID := args[2].(string)
		for _, sv := range q.servingSites {
			if sv.pubID == pubID {
				return rebuildMockRow{scan: func(dest ...any) error {
					*(dest[0].(*string)) = sv.projectID
					*(dest[1].(*[]byte)) = sv.manifest
					return nil
				}}
			}
		}
		return rebuildMockRow{scan: func(...any) error { return pgx.ErrNoRows }}
	default:
		return rebuildMockRow{scan: func(...any) error { return pgx.ErrNoRows }}
	}
}

func TestRebuildSearchDualIndexIsolation(t *testing.T) {
	var mu sync.Mutex
	indexes := map[string]map[string]map[string]any{
		search.AdminIndexUID:  {"stale-admin": {"indexId": "stale-admin", "projectId": "prj_deleted", "documentKey": "prj_deleted/doc/1"}},
		search.ReaderIndexUID: {"stale-reader": {"indexId": "stale-reader", "siteId": "site_deleted", "documentKey": "site_deleted/pub/doc/1"}},
	}
	var taskSeq int64

	meiliServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		writeTask := func() {
			taskSeq++
			_ = json.NewEncoder(w).Encode(map[string]any{"taskUid": taskSeq})
		}
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/tasks/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"status": "succeeded"})
		case r.Method == http.MethodPost && r.URL.Path == "/indexes":
			var body struct {
				UID string `json:"uid"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, ok := indexes[body.UID]; !ok {
				indexes[body.UID] = map[string]map[string]any{}
			}
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"uid": body.UID})
		case r.Method == http.MethodPut && strings.Contains(r.URL.Path, "/settings/"):
			writeTask()
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/documents"):
			uid := strings.Split(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/")[0]
			var docs []map[string]any
			_ = json.NewDecoder(r.Body).Decode(&docs)
			if indexes[uid] == nil {
				indexes[uid] = map[string]map[string]any{}
			}
			for _, d := range docs {
				if id, ok := d["indexId"].(string); ok {
					indexes[uid][id] = d
				}
			}
			writeTask()
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/documents/delete"):
			uid := strings.Split(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/")[0]
			var body struct {
				Filter string `json:"filter"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			for k, doc := range indexes[uid] {
				if strings.Contains(body.Filter, fmt.Sprintf("%q", doc["projectId"])) ||
					strings.Contains(body.Filter, fmt.Sprintf("%q", doc["siteId"])) {
					delete(indexes[uid], k)
				}
			}
			writeTask()
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/documents/delete-batch"):
			uid := strings.Split(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/")[0]
			var ids []string
			_ = json.NewDecoder(r.Body).Decode(&ids)
			for _, id := range ids {
				delete(indexes[uid], id)
			}
			writeTask()
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/documents"):
			uid := strings.Split(strings.TrimPrefix(r.URL.Path, "/indexes/"), "/")[0]
			filter := r.URL.Query().Get("filter")
			var results []map[string]any
			for _, doc := range indexes[uid] {
				if filter != "" && !strings.Contains(filter, fmt.Sprintf("%q", doc["projectId"])) && !strings.Contains(filter, fmt.Sprintf("%q", doc["siteId"])) {
					continue
				}
				results = append(results, doc)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"results": results, "total": len(results)})
		default:
			http.Error(w, "unhandled", http.StatusNotFound)
		}
	}))
	defer meiliServer.Close()

	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: meiliServer.URL, APIKey: "secret-key"})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	manifestBytes, _ := json.Marshal(map[string]any{
		"schema":        "publication",
		"version":       3,
		"publicationId": "pub_1",
		"site": map[string]any{
			"siteId":    "site_1",
			"projectId": "prj_1",
		},
		"documents": []map[string]any{
			{
				"documentId": "doc_pub",
				"spaceId":    "spc_1",
				"revision":   1,
				"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience":   "Public",
				"route":      "/docs/public",
				"title":      "Public Guide",
				"body":       map[string]any{"type": "doc", "version": 1, "blocks": []any{map[string]any{"id": "b1", "type": "paragraph", "content": []any{map[string]any{"type": "text", "text": "Public body text"}}}}},
				"updatedAt":  now.Format(time.RFC3339),
			},
		},
		"faqs": []any{},
		"apis": []any{},
	})

	q := &rebuildMockQueryer{
		projects: []string{"prj_1"},
		sites:    []string{"site_1"},
		docRows: map[string][][]any{
			"prj_1": {
				{"doc_draft", "prj_1", "spc_1", "usr_1", "en", "draft", nil, nil, "wc-1", "Admin Draft Only", "Internal", []byte(`{"type":"doc","version":1,"blocks":[{"id":"b1","type":"paragraph","content":[{"type":"text","text":"Secret admin draft"}]}]}`), now},
			},
		},
		servingSites: map[string]struct {
			projectID string
			pubID     string
			buildID   string
			manifest  []byte
		}{
			"site_1": {projectID: "prj_1", pubID: "pub_1", buildID: "bld_1", manifest: manifestBytes},
		},
	}

	res, err := RunRebuildSearch(context.Background(), q, nil, engine, ChunkProjectionConfig{}, RebuildSearchOptions{All: true})
	if err != nil {
		t.Fatalf("RunRebuildSearch(--all) failed: %v", err)
	}
	if !res.OK || res.TotalAdminWritten != 1 || res.TotalReaderWritten != 1 {
		t.Fatalf("unexpected rebuild result: %+v", res)
	}
	if len(res.PurgedAdminProjects) != 1 || res.PurgedAdminProjects[0] != "prj_deleted" {
		t.Fatalf("expected stale admin project purge, got %+v", res.PurgedAdminProjects)
	}
	if len(res.PurgedReaderSites) != 1 || res.PurgedReaderSites[0] != "site_deleted" {
		t.Fatalf("expected stale reader site purge, got %+v", res.PurgedReaderSites)
	}

	// Verify strict physical isolation: admin draft never enters reader index,
	// reader publication never enters admin index.
	mu.Lock()
	defer mu.Unlock()
	for _, doc := range indexes[search.ReaderIndexUID] {
		if doc["documentId"] == "doc_draft" || doc["title"] == "Admin Draft Only" {
			t.Fatalf("admin draft leaked into reader index: %+v", doc)
		}
	}
	for _, doc := range indexes[search.AdminIndexUID] {
		if doc["title"] == "Public Guide" || doc["siteId"] != nil {
			t.Fatalf("reader doc leaked into admin index: %+v", doc)
		}
	}
}

func TestWorkerOpsCommandsFlagValidationAndJSONOutput(t *testing.T) {
	env := func(m map[string]string) func(string) (string, bool) {
		return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
	}
	var out, errBuf bytes.Buffer
	if code := RebuildSearchCommand([]string{"--json"}, env(nil), &out, &errBuf); code != 2 {
		t.Fatalf("rebuild-search without scope exit=%d, want 2", code)
	}
	var payload map[string]any
	if err := json.Unmarshal(out.Bytes(), &payload); err != nil || payload["ok"] != false {
		t.Fatalf("expected JSON error output on stdout, got %q (err=%v)", out.String(), err)
	}

	out.Reset()
	errBuf.Reset()
	if code := RebuildSearchCommand([]string{"--all", "--project", "p1"}, env(nil), &out, &errBuf); code != 2 {
		t.Fatalf("rebuild-search conflicting flags exit=%d, want 2", code)
	}

	out.Reset()
	errBuf.Reset()
	if code := ObjectBackupCommand([]string{"--json"}, env(nil), &out, &errBuf); code != 2 {
		t.Fatalf("object-backup without --out exit=%d, want 2", code)
	}

	out.Reset()
	errBuf.Reset()
	if code := ObjectRestoreCommand([]string{"--json"}, env(nil), &out, &errBuf); code != 2 {
		t.Fatalf("object-restore without --in exit=%d, want 2", code)
	}

	out.Reset()
	errBuf.Reset()
	if code := BackupVerifyCommand([]string{"--offline", "--online-db", "--dir", "/tmp"}, env(nil), &out, &errBuf); code != 2 {
		t.Fatalf("backup-verify conflicting flags exit=%d, want 2", code)
	}

	// Offline backup-verify command end-to-end via BackupVerifyCommand with --json.
	dir := t.TempDir()
	store := storage.NewMemoryStore()
	_ = store.Put(context.Background(), "a/b.txt", []byte("verify-me"), "text/plain")
	if _, err := RunObjectBackup(context.Background(), store, ObjectBackupOptions{OutDir: dir, Bucket: "b"}); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	errBuf.Reset()
	code := BackupVerifyCommand([]string{"--dir", dir, "--offline", "--json"}, env(map[string]string{
		"PGHOST": "should-be-ignored-in-offline-mode",
	}), &out, &errBuf)
	if code != 0 {
		t.Fatalf("offline BackupVerifyCommand exit=%d stderr=%s stdout=%s", code, errBuf.String(), out.String())
	}
	var verifyRes BackupVerifyResult
	if err := json.Unmarshal(out.Bytes(), &verifyRes); err != nil || !verifyRes.OK || verifyRes.OnlineDBChecked {
		t.Fatalf("unexpected verify json: %+v err=%v", verifyRes, err)
	}
}

func TestBackupVerifyRealDatabaseFiveTablesAndMigrations(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	prefix := "p8t039bv"

	cleanup := func() {
		_, _ = pool.Exec(ctx, `DELETE FROM document_transfer_jobs WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM mermaid_render_cache WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM publication_build_artifacts WHERE build_id IN (SELECT id FROM publication_builds WHERE project_id=$1)`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM publication_builds WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM publications WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM sites WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM drawing_revisions WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM drawings WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM asset_versions WHERE asset_id IN (SELECT id FROM assets WHERE project_id=$1)`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM assets WHERE project_id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, prefix)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, prefix+"-u")
	}
	cleanup()
	t.Cleanup(cleanup)

	if _, err := pool.Exec(ctx, `INSERT INTO users(id, email, display_name) VALUES($1, $2, 'Backup Tester')`, prefix+"-u", prefix+"@example.test"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO organizations(id, name) VALUES($1, $2)`, prefix, prefix); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES($1, $2, $3, 'en', 'm1')`, prefix, prefix, prefix); err != nil {
		t.Fatal(err)
	}

	store := storage.NewMemoryStore()
	seedObj := func(key string, data []byte, media string) (int64, string) {
		if err := store.Put(ctx, key, data, media); err != nil {
			t.Fatal(err)
		}
		return int64(len(data)), sha256HexBytes(data)
	}

	// 1. asset_versions
	aSize, aSHA := seedObj("projects/"+prefix+"/assets/a1/1", []byte("asset-v1"), "image/png")
	if _, err := pool.Exec(ctx, `INSERT INTO assets(id, project_id, name) VALUES($1, $2, 'logo')`, prefix+"-a1", prefix); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO asset_versions(asset_id, version, object_key, media_type, byte_size, sha256) VALUES($1, 1, $2, 'image/png', $3, $4)`,
		prefix+"-a1", "projects/"+prefix+"/assets/a1/1", aSize, aSHA); err != nil {
		t.Fatal(err)
	}

	// 2. drawing_revisions (one with NULL png_object_key, one with non-NULL png_object_key)
	ds1Size, ds1SHA := seedObj("projects/"+prefix+"/drawings/d1/1.json", []byte(`{"v":1}`), "application/json")
	dv1Size, dv1SHA := seedObj("projects/"+prefix+"/drawings/d1/1.svg", []byte(`<svg/>`), "image/svg+xml")
	ds2Size, ds2SHA := seedObj("projects/"+prefix+"/drawings/d2/1.json", []byte(`{"v":2}`), "application/json")
	dv2Size, dv2SHA := seedObj("projects/"+prefix+"/drawings/d2/1.svg", []byte(`<svg>2</svg>`), "image/svg+xml")
	dp2Size, dp2SHA := seedObj("projects/"+prefix+"/drawings/d2/1.png", []byte("png-2"), "image/png")
	for _, did := range []string{prefix + "-d1", prefix + "-d2"} {
		if _, err := pool.Exec(ctx, `INSERT INTO drawings(id, project_id, title, current_version) VALUES($1, $2, $3, 1)`, did, prefix, did); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, width_px, height_px)
		VALUES($1, 1, $2, $3, $4, $5, $6, $7, $8, 100, 100)`,
		prefix+"-d1", prefix, "projects/"+prefix+"/drawings/d1/1.json", ds1SHA, ds1Size, "projects/"+prefix+"/drawings/d1/1.svg", dv1SHA, dv1Size); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO drawing_revisions(drawing_id, version, project_id, schema_object_key, schema_sha256, schema_byte_size, svg_object_key, svg_sha256, svg_byte_size, png_object_key, png_sha256, png_byte_size, width_px, height_px)
		VALUES($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 100, 100)`,
		prefix+"-d2", prefix, "projects/"+prefix+"/drawings/d2/1.json", ds2SHA, ds2Size, "projects/"+prefix+"/drawings/d2/1.svg", dv2SHA, dv2Size, "projects/"+prefix+"/drawings/d2/1.png", dp2SHA, dp2Size); err != nil {
		t.Fatal(err)
	}

	// 3. publication_build_artifacts
	bSize, bSHA := seedObj("projects/"+prefix+"/builds/b1/site.zip", []byte("zip-artifact"), "application/zip")
	if _, err := pool.Exec(ctx, `INSERT INTO sites(id, project_id, organization_id, owner_user_id, slug, draft, metadata_version) VALUES($1, $2, $3, $4, $5, '{}'::jsonb, 'm1')`,
		prefix+"-s1", prefix, prefix, prefix+"-u", prefix); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO publications(id, project_id, site_id, manifest, effective_theme, summary, created_by, metadata_version, snapshot_no) VALUES($1, $2, $3, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, $4, 'm1', 1)`,
		prefix+"-pub1", prefix, prefix+"-s1", prefix+"-u"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO publication_builds(id, project_id, site_id, publication_id, created_by, metadata_version, state, build_no) VALUES($1, $2, $3, $4, $5, 'm1', 'queued', 1)`,
		prefix+"-bld1", prefix, prefix+"-s1", prefix+"-pub1", prefix+"-u"); err != nil {
		t.Fatal(err)
	}
	for _, st := range []string{"resolving", "validating", "building"} {
		if _, err := pool.Exec(ctx, `UPDATE publication_builds SET state=$2 WHERE id=$1`, prefix+"-bld1", st); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO publication_build_artifacts(build_id, object_key, sha256, byte_size, media_type) VALUES($1, $2, $3, $4, 'application/zip')`,
		prefix+"-bld1", "projects/"+prefix+"/builds/b1/site.zip", bSHA, bSize); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE publication_builds SET state='succeeded' WHERE id=$1`, prefix+"-bld1"); err != nil {
		t.Fatal(err)
	}

	// 4. mermaid_render_cache
	mSize, mSHA := seedObj("projects/"+prefix+"/mermaid/m1.png", []byte("mermaid-png"), "image/png")
	if _, err := pool.Exec(ctx, `INSERT INTO mermaid_render_cache(project_id, code_sha256, renderer_version, object_key, media_type, byte_size, width_px, height_px, image_sha256)
		VALUES($1, $2, 1, $3, 'image/png', $4, 200, 100, $5)`,
		prefix, sha256HexBytes([]byte("graph TD;A-->B")), "projects/"+prefix+"/mermaid/m1.png", mSize, mSHA); err != nil {
		t.Fatal(err)
	}

	// 5. document_transfer_jobs (1 unexpired succeeded export + 1 expired export not in store)
	tSize, tSHA := seedObj("transfer/exports/"+prefix+"/j1/out.zip", []byte("export-zip"), "application/zip")
	if _, err := pool.Exec(ctx, `INSERT INTO document_transfer_jobs(id, organization_id, project_id, direction, job_type, status, artifact_storage_key, artifact_media_type, artifact_filename, artifact_size_bytes, artifact_sha256, created_at, expires_at)
		VALUES($1, $2, $3, 'export', 'export_space_markdown_zip', 'succeeded', $4, 'application/zip', 'out.zip', $5, $6, clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 hour')`,
		prefix+"-j1", prefix, prefix, "transfer/exports/"+prefix+"/j1/out.zip", tSize, tSHA); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO document_transfer_jobs(id, organization_id, project_id, direction, job_type, status, artifact_storage_key, artifact_media_type, artifact_filename, artifact_size_bytes, artifact_sha256, created_at, expires_at)
		VALUES($1, $2, $3, 'export', 'export_space_markdown_zip', 'expired', $4, 'application/zip', 'old.zip', 5, $5, clock_timestamp() - interval '48 hours', clock_timestamp() - interval '1 hour')`,
		prefix+"-j2", prefix, prefix, "transfer/exports/"+prefix+"/j2/old.zip", sha256HexBytes([]byte("old"))); err != nil {
		t.Fatal(err)
	}

	dir := filepath.Join(t.TempDir(), "full")
	if _, err := RunObjectBackup(ctx, store, ObjectBackupOptions{OutDir: dir, Bucket: "docfabric"}); err != nil {
		t.Fatal(err)
	}
	res, err := RunBackupVerify(ctx, pool, BackupVerifyOptions{Dir: dir, Online: true})
	if err != nil {
		t.Fatalf("RunBackupVerify online failed: res=%+v err=%v", res, err)
	}
	if !res.OK || !res.OnlineDBChecked || !res.SchemaVerified || res.LatestMigration < 19 || len(res.Tables) != 5 {
		t.Fatalf("unexpected online verify result: %+v", res)
	}
	var unused error = errors.New("ok")
	_ = unused
}
