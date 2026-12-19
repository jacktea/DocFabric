package worker

// P2-T106 (ADR-061 D2/D3): real-database export pipeline tests. They run with
// DOCFABRIC_WORKER_DB_TEST=1 against the fully migrated disposable database, so
// the permission trimming, content modes and retention sweep are exercised on
// the same SQL role functions Core uses.

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
)

// transferFixture is one seeded Space with a readable and a restricted Document
// plus one approved revision.
type transferFixture struct {
	org, project, space     string
	operator, outsider      string
	doc, restricted, folder string
	approved                int64
}

func kdocBody(text string) string {
	body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "heading",
				"id":    "h1",
				"attrs": map[string]any{"level": 1},
				"content": []any{
					map[string]any{"type": "text", "text": text},
				},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p1",
				"content": []any{map[string]any{"type": "text", "text": "Body of " + text}},
			},
		},
	}
	raw, _ := json.Marshal(body)
	return string(raw)
}

// seedTransferFixture creates Organization/Project/Space, two Documents (one
// inside a restricted Space without an operator grant), one approved revision and
// one folder, with distinct ids per prefix.
func seedTransferFixture(t *testing.T, pool *pgxpool.Pool, prefix string) transferFixture {
	t.Helper()
	ctx := context.Background()
	f := transferFixture{
		org:        prefix + "-org",
		project:    prefix + "-proj",
		space:      prefix + "-space",
		operator:   prefix + "-editor",
		outsider:   prefix + "-outsider",
		doc:        prefix + "-doc",
		restricted: prefix + "-hidden",
		folder:     prefix + "-folder",
		approved:   1,
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed %s: %v", prefix, err)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, f.org, prefix)
	exec(`INSERT INTO users(id,display_name) VALUES($1,'Export Editor'),($2,'Outsider')`, f.operator, f.outsider)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator'),($1,$3,'viewer')`,
		f.org, f.operator, f.outsider)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','p1')`,
		f.project, f.org, prefix)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'editor'),($1,$3,'viewer')`,
		f.project, f.operator, f.outsider)
	exec(`INSERT INTO spaces(id,project_id,name,permission_mode) VALUES($1,$2,'Docs','inherit'),($3,$2,'Hidden','restricted')`,
		f.space, f.project, f.space+"-hidden")
	exec(`INSERT INTO space_role_grants(space_id,user_id,role) VALUES($1,$2,'editor')`, f.space, f.operator)
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version)
 VALUES($1,$2,'folder',NULL,1,'Guide','guide','n1')`, f.folder, f.space)
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES($1,$3,$2,'d1','visible'),($4,$3,$5,'d2','hidden')`,
		f.doc, f.space, f.project, f.restricted, f.space+"-hidden")
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,1,$1,'n2'),($4,$5,'document',NULL,1,$4,'n3')`,
		f.doc, f.space, f.folder, f.restricted, f.space+"-hidden")
	// The variant's approved_revision foreign key needs the Revision row first,
	// so the variant is created, the Revision inserted, then approved_revision
	// points at that exact immutable Revision.
	exec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en'),($2,'en')`, f.doc, f.restricted)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,'en','wc1','Visible Guide','Customer',$2::jsonb),($3,'en','wc2','Hidden Guide','Internal',$4::jsonb)`,
		f.doc, kdocBody("Visible Guide"), f.restricted, kdocBody("Hidden Guide"))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,'en',1,'wc0','Visible Guide','Customer',$2::jsonb),($3,'en',1,'wc0','Hidden Guide','Internal',$4::jsonb)`,
		f.doc, kdocBody("Visible Guide"), f.restricted, kdocBody("Hidden Guide"))
	exec(`UPDATE document_variants SET approved_revision=1 WHERE document_id IN ($1,$2)`, f.doc, f.restricted)
	t.Cleanup(func() {
		cleanup := []string{
			`DELETE FROM document_transfer_jobs WHERE project_id=$1`,
			`DELETE FROM outbox_events WHERE project_id=$1`,
			`DELETE FROM document_revisions WHERE document_id IN ($2,$3)`,
			`DELETE FROM document_working_copies WHERE document_id IN ($2,$3)`,
			`DELETE FROM document_variants WHERE document_id IN ($2,$3)`,
			`DELETE FROM space_nodes WHERE space_id IN ($4,$5)`,
			`DELETE FROM documents WHERE project_id=$1`,
			`DELETE FROM spaces WHERE project_id=$1`,
			`DELETE FROM project_memberships WHERE project_id=$1`,
			`DELETE FROM projects WHERE id=$1`,
			`DELETE FROM organization_memberships WHERE organization_id=$4`,
			`DELETE FROM users WHERE id IN ($2,$3)`,
			`DELETE FROM organizations WHERE id=$4`,
		}
		args := [][]any{
			{f.project}, {f.project}, {f.project, f.doc, f.restricted},
			{f.project, f.doc, f.restricted}, {f.project, f.doc, f.restricted},
			{f.space, f.space + "-hidden"}, {f.project}, {f.project}, {f.project},
			{f.project}, {f.project}, {f.org, f.operator, f.outsider}, {f.org},
		}
		for i, statement := range cleanup {
			_, _ = pool.Exec(context.Background(), statement, args[i]...)
		}
	})
	return f
}

// insertTransferJob writes one queued export job with its dispatch event.
func insertTransferJob(t *testing.T, pool *pgxpool.Pool, f transferFixture, id, jobType string, payload map[string]any, expires time.Time) {
	t.Helper()
	raw, _ := json.Marshal(payload)
	if _, err := pool.Exec(context.Background(), `INSERT INTO document_transfer_jobs(
 id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,input_payload,expires_at,progress_total)
 VALUES($1,$2,$3,$4,$5,'export',$6,'queued',$7::jsonb,$8,$9)`,
		id, f.org, f.project, f.space, f.operator, jobType, string(raw), expires, 1); err != nil {
		t.Fatalf("insert transfer job: %v", err)
	}
	if _, err := pool.Exec(context.Background(), `INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload)
 VALUES($1,$2,'transfer.job.v1',$3,$4::jsonb)`, id+"-evt", f.project, id, `{"jobId":"`+id+`"}`); err != nil {
		t.Fatalf("insert dispatch event: %v", err)
	}
}

type testTransferStore struct {
	storage.ObjectStore
	mem     *storage.MemoryStore
	mu      sync.Mutex
	deleted []string
}

func newTestTransferStore(seed map[string][]byte) *testTransferStore {
	mem := storage.NewMemoryStore()
	for k, v := range seed {
		mem.Set(k, v, "application/octet-stream")
	}
	s := &testTransferStore{mem: mem}
	s.ObjectStore = storage.WrapHooks(mem, storage.StoreHooks{
		AfterDelete: func(_ context.Context, key string) {
			s.mu.Lock()
			s.deleted = append(s.deleted, key)
			s.mu.Unlock()
		},
	})
	return s
}

func (s *testTransferStore) deletedKeys() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.deleted...)
}

func transferJobStatus(t *testing.T, pool *pgxpool.Pool, id string) (status, code, key, media, filename, digest string, size int64, warnings []byte) {
	t.Helper()
	err := pool.QueryRow(context.Background(), `SELECT status,COALESCE(error_code,''),
 COALESCE(artifact_storage_key,''),COALESCE(artifact_media_type,''),COALESCE(artifact_filename,''),
 COALESCE(artifact_sha256,''),COALESCE(artifact_size_bytes,0),COALESCE(result_payload,'{}'::jsonb)::text
 FROM document_transfer_jobs WHERE id=$1`, id).
		Scan(&status, &code, &key, &media, &filename, &digest, &size, &warnings)
	if err != nil {
		t.Fatalf("read job %s: %v", id, err)
	}
	return
}

// TestTransferJobMarkdownZipTrimsRestrictedDocuments proves the Worker's scope
// collection: the restricted Document is silently excluded, never warned about
// and never counted, and the produced ZIP answers the documented media type.
func TestTransferJobMarkdownZipTrimsRestrictedDocuments(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjmz")
	store := newTestTransferStore(nil)
	jobID := "trjmz-job"
	insertTransferJob(t, pool, f, jobID, "export_space_markdown_zip", map[string]any{
		"format": "markdown_zip", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))

	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	claimed, err := scheduler.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	status, code, key, media, filename, digest, size, result := transferJobStatus(t, pool, jobID)
	if status != "succeeded" {
		t.Fatalf("status=%s code=%s", status, code)
	}
	if media != "application/zip" || filename == "" || size <= 0 {
		t.Fatalf("artifact metadata media=%s filename=%s size=%d", media, filename, size)
	}
	if key != "transfer/exports/"+f.org+"/"+jobID+"/"+filename {
		t.Fatalf("unexpected storage key %s", key)
	}
	body, ok := store.mem.Snapshot(key)
	if !ok {
		t.Fatalf("missing uploaded artifact %q", key)
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != digest {
		t.Fatalf("artifact digest does not match stored bytes")
	}
	reader, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatalf("artifact is not a ZIP: %v", err)
	}
	var names []string
	for _, entry := range reader.File {
		names = append(names, entry.Name)
	}
	if len(names) != 1 || names[0] != "Guide/Visible Guide.md" {
		t.Fatalf("ZIP entries = %v, want only the readable container document", names)
	}
	// Zero leak: the restricted Document appears in no warning and in no count.
	var payload struct {
		Warnings      []map[string]any `json:"warnings"`
		DocumentCount int              `json:"documentCount"`
	}
	if err := json.Unmarshal(result, &payload); err != nil {
		t.Fatalf("decode result payload: %v", err)
	}
	if payload.DocumentCount != 1 {
		t.Fatalf("documentCount = %d, want 1", payload.DocumentCount)
	}
	for _, warning := range payload.Warnings {
		ids, _ := warning["documentIds"].([]any)
		for _, id := range ids {
			if id == f.restricted {
				t.Fatalf("restricted document leaked into warnings: %v", warning)
			}
		}
	}
}

// TestTransferJobApprovedModeWarnsWithoutApproval proves the approved content
// mode skips a readable Document without an approved revision and reports the
// structured warning instead of silently mixing in the draft.
func TestTransferJobApprovedModeWarnsWithoutApproval(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjaw")
	// A readable third document with a draft but no approved revision.
	draftOnly := f.project + "-draftonly"
	if _, err := pool.Exec(context.Background(), `INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
 VALUES($1,$2,$3,'d3','draft-only')`, draftOnly, f.project, f.space); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `DELETE FROM document_working_copies WHERE document_id=$1`, draftOnly)
		_, _ = pool.Exec(ctx, `DELETE FROM document_variants WHERE document_id=$1`, draftOnly)
		_, _ = pool.Exec(ctx, `DELETE FROM space_nodes WHERE document_id=$1`, draftOnly)
		_, _ = pool.Exec(ctx, `DELETE FROM documents WHERE id=$1`, draftOnly)
	})
	if _, err := pool.Exec(context.Background(), `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',NULL,2,$1,'n4')`, draftOnly, f.space); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `INSERT INTO document_variants(document_id,locale) VALUES($1,'en')`, draftOnly); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,'en','wcd','Draft Only','Customer',$2::jsonb)`, draftOnly, kdocBody("Draft Only")); err != nil {
		t.Fatal(err)
	}

	store := newTestTransferStore(nil)
	jobID := "trjaw-job"
	insertTransferJob(t, pool, f, jobID, "export_space_markdown_zip", map[string]any{
		"format": "markdown_zip", "locale": "en", "contentMode": "approved",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, result := transferJobStatus(t, pool, jobID)
	if status != "succeeded" {
		t.Fatalf("status=%s code=%s", status, code)
	}
	var payload struct {
		Warnings []struct {
			Code        string   `json:"code"`
			DocumentIds []string `json:"documentIds"`
		} `json:"warnings"`
	}
	if err := json.Unmarshal(result, &payload); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, warning := range payload.Warnings {
		if warning.Code != "no_approved_revision" {
			continue
		}
		for _, id := range warning.DocumentIds {
			if id == draftOnly {
				found = true
			}
			if id == f.restricted {
				t.Fatalf("restricted document leaked into warnings")
			}
		}
	}
	if !found {
		t.Fatalf("missing no_approved_revision warning for the draft-only document: %s", result)
	}
}

// TestTransferJobEmptyScopeFails proves a scope whose documents are all
// unreadable fails with EXPORT_EMPTY_SCOPE instead of building an empty archive.
func TestTransferJobEmptyScopeFails(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjem")
	// Only the restricted Space: the operator has no grant there.
	jobID := "trjem-job"
	insertTransferJob(t, pool, f, jobID, "export_space_markdown_zip", map[string]any{
		"format": "markdown_zip", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space + "-hidden", "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	// The inserting helper pins the readable Space; repoint the row at the
	// restricted one so the operator really sees nothing.
	if _, err := pool.Exec(context.Background(), `UPDATE document_transfer_jobs SET space_id=$2 WHERE id=$1`,
		jobID, f.space+"-hidden"); err != nil {
		t.Fatal(err)
	}
	store := newTestTransferStore(nil)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "failed" || code != ErrorCodeEmptyScope {
		t.Fatalf("status=%s code=%s, want failed/%s", status, code, ErrorCodeEmptyScope)
	}
}

// TestTransferJobPDFWithoutRendererFails proves a missing offline Typst
// toolchain is reported as EXPORT_RENDERER_UNAVAILABLE rather than a fake PDF.
func TestTransferJobPDFWithoutRendererFails(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjpdf")
	jobID := "trjpdf-job"
	insertTransferJob(t, pool, f, jobID, "export_document_pdf", map[string]any{
		"locale": "en", "source": "working_copy", "documentId": f.doc, "spaceId": f.space,
		"pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	store := newTestTransferStore(nil)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "failed" || code != ErrorCodeRendererUnavailable {
		t.Fatalf("status=%s code=%s, want failed/%s", status, code, ErrorCodeRendererUnavailable)
	}
	if store.mem.Count() != 0 {
		t.Fatalf("a failed PDF job must not upload bytes")
	}
}

// TestTransferJobPDFWithRealTypst proves the end-to-end Typst path when the
// offline binary is available; without it the case is skipped (not "passed").
func TestTransferJobPDFWithRealTypst(t *testing.T) {
	bin := os.Getenv("DOCFABRIC_TYPST_BIN")
	if bin == "" {
		t.Skip("DOCFABRIC_TYPST_BIN is unset: no offline Typst binary in this environment")
	}
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjreal")
	jobID := "trjreal-job"
	insertTransferJob(t, pool, f, jobID, "export_document_pdf", map[string]any{
		"locale": "en", "source": "working_copy", "documentId": f.doc, "spaceId": f.space,
		"pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	store := newTestTransferStore(nil)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{
		Store: store, Logger: NewLogger("error"),
		Compiler: NewTransferCompiler(bin, os.Getenv("DOCFABRIC_TYPST_FONT_DIR"), os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"), 2*time.Minute),
	})
	if claimed, err := scheduler.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	status, code, key, media, _, digest, size, _ := transferJobStatus(t, pool, jobID)
	if status != "succeeded" || media != "application/pdf" || size <= 0 {
		t.Fatalf("status=%s code=%s media=%s size=%d", status, code, media, size)
	}
	body, _ := store.mem.Snapshot(key)
	if !bytes.HasPrefix(body, []byte("%PDF-")) {
		t.Fatalf("artifact does not start with a PDF header")
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != digest {
		t.Fatalf("artifact digest mismatch")
	}
}

// TestTransferJobSchedulerRespectsCancelAndExpiredLease proves a cancelled job
// is never claimed again and an expired lease is reclaimable.
func TestTransferJobSchedulerRespectsCancelAndExpiredLease(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjcnl")
	ctx := context.Background()
	jobID := "trjcnl-job"
	insertTransferJob(t, pool, f, jobID, "export_space_markdown_zip", map[string]any{
		"format": "markdown_zip", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs SET status='cancelled' WHERE id=$1`, jobID); err != nil {
		t.Fatal(err)
	}
	store := newTestTransferStore(nil)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || claimed {
		t.Fatalf("a cancelled job must not be claimed: claimed=%v err=%v", claimed, err)
	}

	// An expired lease on a running job becomes claimable again.
	leaseID := "trjcnl-lease"
	insertTransferJob(t, pool, f, leaseID, "export_space_markdown_zip", map[string]any{
		"format": "markdown_zip", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs
 SET status='running',attempts=1,available_at=clock_timestamp()-interval '1 minute' WHERE id=$1`, leaseID); err != nil {
		t.Fatal(err)
	}
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("expired lease must be reclaimable: claimed=%v err=%v", claimed, err)
	}
	status, _, _, _, _, _, _, _ := transferJobStatus(t, pool, leaseID)
	if status != "succeeded" {
		t.Fatalf("reclaimed job status=%s", status)
	}
}

// TestTransferJobCleanupExpiresArtifacts proves the retention sweep deletes the
// stored object and moves the job to expired, leaving the metadata history.
func TestTransferJobCleanupExpiresArtifacts(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjexp")
	ctx := context.Background()
	jobID := "trjexp-job"
	digest := hex.EncodeToString(make([]byte, 32))
	// created_at must precede expires_at (0066 check), so the row is created with
	// the normal defaults and then aged for the sweep.
	if _, err := pool.Exec(ctx, `INSERT INTO document_transfer_jobs(
 id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,input_payload,
 artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,
 progress_current,progress_total,expires_at)
 VALUES($1,$2,$3,$4,$5,'export','export_space_markdown_zip','succeeded','{}'::jsonb,
 $6,'application/zip','handbook.zip',16,$7,1,1,clock_timestamp()+interval '1 hour')`,
		jobID, f.org, f.project, f.space, f.operator, "transfer/exports/"+f.org+"/"+jobID+"/handbook.zip", digest); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs
 SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour'
 WHERE id=$1`, jobID); err != nil {
		t.Fatal(err)
	}
	store := newTestTransferStore(map[string][]byte{
		"transfer/exports/" + f.org + "/" + jobID + "/handbook.zip": []byte("PK-placeholder"),
	})
	worked, err := ProcessTransferCleanup(ctx, pool, store, NewLogger("error"))
	if err != nil || !worked {
		t.Fatalf("cleanup step: worked=%v err=%v", worked, err)
	}
	if deleted := store.deletedKeys(); len(deleted) != 1 {
		t.Fatalf("deleted objects = %v, want the expired artifact", deleted)
	}
	status, _, key, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "expired" {
		t.Fatalf("status=%s, want expired", status)
	}
	if key == "" {
		t.Fatalf("expired job must keep its storage key (0066 constraint)")
	}
	// A second sweep has nothing left to do.
	if worked, err := ProcessTransferCleanup(ctx, pool, store, NewLogger("error")); err != nil || worked {
		t.Fatalf("second sweep: worked=%v err=%v", worked, err)
	}
}

// TestTransferJobDeadLettersAfterMaxAttempts proves a retryable failure stops at
// max_attempts with a terminal failed row.
func TestTransferJobDeadLettersAfterMaxAttempts(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjdl")
	ctx := context.Background()
	jobID := "trjdl-job"
	insertTransferJob(t, pool, f, jobID, "export_space_markdown_zip", map[string]any{
		"format": "markdown_zip", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	// A broken store makes the upload fail retryably. The row's max_attempts is
	// the authoritative retry bound (migration 0066 default 3), so this case
	// pins it to 2 for a two-attempt dead letter.
	broken := storage.WrapHooks(storage.NewMemoryStore(), storage.StoreHooks{
		BeforeWrite: func(context.Context, string, string) error { return io.ErrClosedPipe },
		BeforeRead:  func(context.Context, string, string) error { return io.ErrClosedPipe },
	})
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs SET max_attempts=2 WHERE id=$1`, jobID); err != nil {
		t.Fatal(err)
	}
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: broken, Logger: NewLogger("error"), RetryBackoff: time.Millisecond})
	for attempt := 1; attempt <= 2; attempt++ {
		if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
			t.Fatalf("attempt %d: claimed=%v err=%v", attempt, claimed, err)
		}
		if attempt == 1 {
			var status string
			if err := pool.QueryRow(ctx, `SELECT status FROM document_transfer_jobs WHERE id=$1`, jobID).Scan(&status); err != nil {
				t.Fatal(err)
			}
			if status != "queued" {
				t.Fatalf("first retryable failure must requeue, got %s", status)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "failed" || code != ErrorCodeStorageUnavailable {
		t.Fatalf("status=%s code=%s, want failed/%s", status, code, ErrorCodeStorageUnavailable)
	}
}

// TestTransferJobEpubProducesValidPackageAndTrimsRestricted verifies the Worker
// builds a valid EPUB 3 package (mimetype stored first, OPF/nav/NCX/XHTML) and
// silently excludes restricted Documents.
func TestTransferJobEpubProducesValidPackageAndTrimsRestricted(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjep")
	store := newTestTransferStore(nil)
	jobID := "trjep-job"
	insertTransferJob(t, pool, f, jobID, "export_space_epub", map[string]any{
		"format": "epub", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))

	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	claimed, err := scheduler.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	status, code, key, media, filename, digest, size, result := transferJobStatus(t, pool, jobID)
	if status != "succeeded" {
		t.Fatalf("status=%s code=%s", status, code)
	}
	if media != "application/epub+zip" || filename == "" || size <= 0 {
		t.Fatalf("artifact metadata media=%s filename=%s size=%d", media, filename, size)
	}
	body, ok := store.mem.Snapshot(key)
	if !ok {
		t.Fatalf("missing uploaded epub artifact %q", key)
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != digest {
		t.Fatalf("artifact digest does not match stored bytes")
	}
	reader, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatalf("artifact is not an epub zip: %v", err)
	}
	if len(reader.File) < 5 || reader.File[0].Name != "mimetype" || reader.File[0].Method != zip.Store {
		t.Fatalf("first epub zip entry must be stored mimetype")
	}
	entrySet := make(map[string]bool, len(reader.File))
	for _, entry := range reader.File {
		entrySet[entry.Name] = true
	}
	for _, req := range []string{"META-INF/container.xml", "OEBPS/content.opf", "OEBPS/nav.xhtml", "OEBPS/toc.ncx"} {
		if !entrySet[req] {
			t.Fatalf("missing required epub entry %s", req)
		}
	}
	var payload struct {
		DocumentCount int `json:"documentCount"`
	}
	if err := json.Unmarshal(result, &payload); err != nil {
		t.Fatalf("decode result payload: %v", err)
	}
	if payload.DocumentCount != 1 {
		t.Fatalf("documentCount = %d, want 1", payload.DocumentCount)
	}
}

// TestTransferJobSingleDocxProducesValidPackageAndTrimsRestricted verifies
// that export_space_docx produces one valid OOXML .docx with word/settings.xml
// and TOC while silently excluding restricted Documents.
func TestTransferJobSingleDocxProducesValidPackageAndTrimsRestricted(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjdx")
	store := newTestTransferStore(nil)
	jobID := "trjdx-job"
	insertTransferJob(t, pool, f, jobID, "export_space_docx", map[string]any{
		"format": "docx", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))

	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	claimed, err := scheduler.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("claim failed: claimed=%v err=%v", claimed, err)
	}
	status, code, key, media, filename, digest, size, result := transferJobStatus(t, pool, jobID)
	if status != "succeeded" {
		t.Fatalf("status=%s code=%s", status, code)
	}
	const wantMedia = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	if media != wantMedia || !strings.HasSuffix(filename, ".docx") || size <= 0 {
		t.Fatalf("artifact metadata media=%s filename=%s size=%d", media, filename, size)
	}
	body, ok := store.mem.Snapshot(key)
	if !ok {
		t.Fatalf("missing uploaded docx artifact %q", key)
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != digest {
		t.Fatalf("artifact digest does not match stored bytes")
	}
	reader, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatalf("artifact is not a docx zip: %v", err)
	}
	entrySet := make(map[string]bool, len(reader.File))
	for _, entry := range reader.File {
		entrySet[entry.Name] = true
		if entry.Name == "word/document.xml" {
			rc, err := entry.Open()
			if err != nil {
				t.Fatal(err)
			}
			docBytes, err := io.ReadAll(rc)
			_ = rc.Close()
			if err != nil {
				t.Fatal(err)
			}
			docXML := string(docBytes)
			if !strings.Contains(docXML, "Visible Guide") {
				t.Fatalf("expected visible document content in word/document.xml")
			}
			if strings.Contains(docXML, "Hidden Guide") {
				t.Fatalf("restricted document leaked into word/document.xml")
			}
			if !strings.Contains(docXML, `TOC \o "1-3" \h \z \u`) {
				t.Fatalf("missing Word TOC field in word/document.xml")
			}
		}
	}
	for _, req := range []string{"[Content_Types].xml", "word/document.xml", "word/styles.xml", "word/numbering.xml", "word/settings.xml"} {
		if !entrySet[req] {
			t.Fatalf("missing required docx entry %s", req)
		}
	}
	var payload struct {
		DocumentCount int `json:"documentCount"`
	}
	if err := json.Unmarshal(result, &payload); err != nil {
		t.Fatalf("decode result payload: %v", err)
	}
	if payload.DocumentCount != 1 {
		t.Fatalf("documentCount = %d, want 1", payload.DocumentCount)
	}
}

// TestTransferJobFencedCommitAfterTakeover proves the fencing token on the
// commit path: after a second instance reclaims the expired lease (attempts
// advances), the old instance's success commit changes exactly zero rows and
// reports errTransferFenced, and only the new owner's commit is durable.
func TestTransferJobFencedCommitAfterTakeover(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjfence")
	ctx := context.Background()
	jobID := "trjfence-job"
	insertTransferJob(t, pool, f, jobID, "export_space_markdown_zip", map[string]any{
		"format": "markdown_zip", "locale": "en", "contentMode": "latest_draft",
		"spaceId": f.space, "rootNodeId": nil, "pdfOptions": nil,
	}, time.Now().Add(time.Hour))
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: newTestTransferStore(nil), Logger: NewLogger("error")})
	// Attempt 1 owns the lease, then the lease expires and a second instance
	// reclaims it as attempt 2.
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs SET status='running',attempts=1,available_at=clock_timestamp() WHERE id=$1`, jobID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs SET attempts=2,available_at=clock_timestamp() WHERE id=$1`, jobID); err != nil {
		t.Fatal(err)
	}
	input := transferJobInput{Format: "markdown_zip", Locale: "en", ContentMode: "latest_draft"}
	digestOf := func(body []byte) string {
		sum := sha256.Sum256(body)
		return hex.EncodeToString(sum[:])
	}
	artifact := transferArtifact{data: []byte("# old owner\n"), mediaType: "text/markdown", filename: "export.md"}
	oldOwner := transferJobRecord{id: jobID, jobType: "export_space_markdown_zip", direction: "export", attempts: 1, maxAttempts: 3}
	if err := scheduler.finishSucceeded(ctx, oldOwner, input, artifact, "transfer/exports/old/"+jobID+"/export.md", int64(len(artifact.data)), digestOf(artifact.data), nil, 1); !errors.Is(err, errTransferFenced) {
		t.Fatalf("old attempt commit after takeover: err=%v, want errTransferFenced", err)
	}
	status, _, key, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "running" || key != "" {
		t.Fatalf("old attempt must not change the row: status=%s artifact=%q", status, key)
	}
	// The new owner commits with its attempt: the artifact and result are its own.
	newOwner := oldOwner
	newOwner.attempts = 2
	artifact = transferArtifact{data: []byte("# new owner\n"), mediaType: "text/markdown", filename: "export.md"}
	if err := scheduler.finishSucceeded(ctx, newOwner, input, artifact, "transfer/exports/new/"+jobID+"/export.md", int64(len(artifact.data)), digestOf(artifact.data), nil, 1); err != nil {
		t.Fatalf("new owner commit: %v", err)
	}
	status, _, key, _, _, digest, size, _ := transferJobStatus(t, pool, jobID)
	if status != "succeeded" || key != "transfer/exports/new/"+jobID+"/export.md" || digest != digestOf(artifact.data) || size != int64(len(artifact.data)) {
		t.Fatalf("new owner commit not durable: status=%s key=%s digest=%s size=%d", status, key, digest, size)
	}
}

// TestTransferCleanupReclaimsFailedImportAndTombstoneRetries verifies failed
// import staging ZIPs are reclaimed, S3 delete failures stage durable tombstones,
// and subsequent sweeps finish the deletion and remove the tombstone.
func TestTransferCleanupReclaimsFailedImportAndTombstoneRetries(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjft")
	ctx := context.Background()
	jobID := "trjft-failed-imp"
	stagingKey := "transfer/imports/" + f.org + "/" + jobID + "/upload.zip"
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM object_cleanup_tombstones WHERE object_key=$1`, stagingKey)
		_, _ = pool.Exec(ctx, `DELETE FROM document_transfer_jobs WHERE id=$1`, jobID)
	})
	if _, err := pool.Exec(ctx, `INSERT INTO document_transfer_jobs(
 id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,
 input_payload,preview_payload,error_code,error_message,expires_at)
 VALUES($1,$2,$3,$4,$5,'import','import_markdown_zip','failed',
 jsonb_build_object('storageKey',$6::text),jsonb_build_object('storageKey',$6::text),
 'IMPORT_ARCHIVE_UNSAFE','bad zip',clock_timestamp()+interval '12 hours')`,
		jobID, f.org, f.project, f.space, f.operator, stagingKey); err != nil {
		t.Fatal(err)
	}

	mem := storage.NewMemoryStore()
	mem.Set(stagingKey, []byte("zip-bytes"), "application/zip")
	failDelete := true
	store := storage.WrapHooks(mem, storage.StoreHooks{
		BeforeDelete: func(context.Context, string) error {
			if failDelete {
				return errors.New("simulated s3 503")
			}
			return nil
		},
	})
	worked, err := ProcessTransferCleanup(ctx, pool, store, NewLogger("error"))
	if err != nil || !worked {
		t.Fatalf("first cleanup step: worked=%v err=%v", worked, err)
	}
	var hasPreviewKey bool
	_ = pool.QueryRow(ctx, `SELECT COALESCE(preview_payload ? 'storageKey', false) FROM document_transfer_jobs WHERE id=$1`, jobID).Scan(&hasPreviewKey)
	if hasPreviewKey {
		t.Fatalf("expected preview_payload.storageKey cleared")
	}
	var tombCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM object_cleanup_tombstones WHERE object_key=$1`, stagingKey).Scan(&tombCount)
	if tombCount != 1 {
		t.Fatalf("expected 1 tombstone after failed S3 delete, got %d", tombCount)
	}
	if !mem.Has(stagingKey) {
		t.Fatalf("object should still exist after simulated failure")
	}

	_, _ = pool.Exec(ctx, `UPDATE object_cleanup_tombstones SET available_at=clock_timestamp() - interval '1 second' WHERE object_key=$1`, stagingKey)
	failDelete = false
	worked, err = ProcessTransferCleanup(ctx, pool, store, NewLogger("error"))
	if err != nil || !worked {
		t.Fatalf("retry cleanup step: worked=%v err=%v", worked, err)
	}
	if mem.Has(stagingKey) {
		t.Fatalf("staging object still exists after tombstone retry")
	}
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM object_cleanup_tombstones WHERE object_key=$1`, stagingKey).Scan(&tombCount)
	if tombCount != 0 {
		t.Fatalf("expected tombstone removed after successful retry, got %d", tombCount)
	}
}

func TestWriteExportToTempFileAndUploadStream(t *testing.T) {
	payload := []byte("zip-archive-stream-bytes")
	sum := sha256.Sum256(payload)
	wantSHA := hex.EncodeToString(sum[:])

	artifact, err := writeExportToTempFile(func(w io.Writer) (string, string, error) {
		if _, err := w.Write(payload); err != nil {
			return "", "", err
		}
		return "application/zip", "space-markdown.zip", nil
	})
	if err != nil {
		t.Fatalf("writeExportToTempFile: %v", err)
	}
	if artifact.filePath == "" || artifact.size != int64(len(payload)) || artifact.sha256 != wantSHA {
		t.Fatalf("unexpected temp artifact metadata: %+v", artifact)
	}
	tmpPath := artifact.filePath

	store := storage.NewMemoryStore()
	scheduler := NewTransferScheduler(nil, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	key, size, digest, err := scheduler.upload(context.Background(), transferJobRecord{
		id:           "trj_stream",
		organization: "org_1",
	}, artifact)
	artifact.cleanup()

	if err != nil {
		t.Fatalf("scheduler.upload: %v", err)
	}
	stats := store.Stats()
	if stats.PutStreams != 1 || stats.Puts != 0 {
		t.Fatalf("expected PutStream upload with zero buffered Put, got putStreams=%d puts=%d", stats.PutStreams, stats.Puts)
	}
	etag, statSize, err := store.StatMeta(context.Background(), key)
	if err != nil || etag != `"`+wantSHA+`"` || statSize != int64(len(payload)) {
		t.Fatalf("unexpected uploaded artifact metadata: etag=%q size=%d err=%v", etag, statSize, err)
	}
	storedBody, ok := store.Snapshot(key)
	if size != int64(len(payload)) || digest != wantSHA || !ok || !bytes.Equal(storedBody, payload) {
		t.Fatalf("uploaded payload mismatch")
	}
	if _, statErr := os.Stat(tmpPath); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected cleanup to remove temp file %s, stat=%v", tmpPath, statErr)
	}
}

func TestClassifyTransferError(t *testing.T) {
	t.Parallel()

	tmpBinDir := t.TempDir()
	failBin := filepath.Join(tmpBinDir, "fail-typst")
	if err := os.WriteFile(failBin, []byte("#!/bin/sh\necho 'error: unclosed delimiter' >&2\nexit 1\n"), 0o755); err != nil {
		t.Fatalf("write fail-typst: %v", err)
	}
	failCompiler := typst.NewCompiler(typst.CompilerConfig{BinPath: failBin, Timeout: 5 * time.Second})
	_, compiledRenderErr := failCompiler.Compile(context.Background(), &typst.SourcePackage{MainTypst: "broken"})
	if !errors.Is(compiledRenderErr, typst.ErrRenderFailed) {
		t.Fatalf("expected Compiler.Compile exit 1 to return ErrRenderFailed, got %v", compiledRenderErr)
	}

	slowBin := filepath.Join(tmpBinDir, "slow-typst")
	if err := os.WriteFile(slowBin, []byte("#!/bin/sh\nsleep 2\n"), 0o755); err != nil {
		t.Fatalf("write slow-typst: %v", err)
	}
	slowCompiler := typst.NewCompiler(typst.CompilerConfig{BinPath: slowBin, Timeout: 60 * time.Millisecond})
	_, compiledTimeoutErr := slowCompiler.Compile(context.Background(), &typst.SourcePackage{MainTypst: "slow"})
	if !errors.Is(compiledTimeoutErr, typst.ErrCompileTimeout) {
		t.Fatalf("expected slow Compiler.Compile to return ErrCompileTimeout, got %v", compiledTimeoutErr)
	}

	cases := []struct {
		name          string
		err           error
		wantCode      string
		wantRetryable bool
	}{
		{name: "direct ErrRenderFailed", err: typst.ErrRenderFailed, wantCode: ErrorCodeRenderFailed, wantRetryable: false},
		{name: "wrapped ErrRenderFailed", err: fmt.Errorf("wrap: %w", typst.ErrRenderFailed), wantCode: ErrorCodeRenderFailed, wantRetryable: false},
		{name: "compiler exit 1 ErrRenderFailed", err: compiledRenderErr, wantCode: ErrorCodeRenderFailed, wantRetryable: false},
		{name: "direct ErrCompileTimeout", err: typst.ErrCompileTimeout, wantCode: ErrorCodeRenderFailed, wantRetryable: true},
		{name: "compiler timeout ErrCompileTimeout", err: compiledTimeoutErr, wantCode: ErrorCodeRenderFailed, wantRetryable: true},
		{name: "ErrRendererUnavailable", err: typst.ErrRendererUnavailable, wantCode: ErrorCodeRendererUnavailable, wantRetryable: false},
		{name: "ErrEmptyScope", err: transfer.ErrEmptyScope, wantCode: ErrorCodeEmptyScope, wantRetryable: false},
		{name: "ErrInvalidKDoc", err: transfer.ErrInvalidKDoc, wantCode: ErrorCodeRenderFailed, wantRetryable: false},
		{name: "context.DeadlineExceeded", err: context.DeadlineExceeded, wantCode: ErrorCodeRenderFailed, wantRetryable: true},
		{name: "generic transient error", err: errors.New("temporary io error"), wantCode: ErrorCodeRenderFailed, wantRetryable: true},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gotCode, gotMsg, gotRetryable := classifyTransferError(tc.err)
			if gotCode != tc.wantCode || gotRetryable != tc.wantRetryable {
				t.Fatalf("classifyTransferError(%v) = (code=%q, retryable=%v), want (code=%q, retryable=%v)",
					tc.err, gotCode, gotRetryable, tc.wantCode, tc.wantRetryable)
			}
			if errors.Is(tc.err, typst.ErrRenderFailed) {
				lower := strings.ToLower(gotMsg)
				for _, leak := range []string{"/tmp", "typst", "unclosed delimiter", "while calling"} {
					if strings.Contains(lower, leak) {
						t.Fatalf("ErrRenderFailed author message leaked internal detail %q: %q", leak, gotMsg)
					}
				}
			}
		})
	}
}

func resolveTypstPackageCacheForWorkerTest() string {
	if env := strings.TrimSpace(os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE")); env != "" {
		return env
	}
	if cacheDir, err := os.UserCacheDir(); err == nil && cacheDir != "" {
		candidate := filepath.Join(cacheDir, "typst", "packages")
		if info, statErr := os.Stat(candidate); statErr == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}

func TestTransferJobPDFUnrecoverableRenderFailedTerminatesWithoutRetry(t *testing.T) {
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjnoret")
	jobID := "trjnoret-job"
	insertTransferJob(t, pool, f, jobID, "export_document_pdf", map[string]any{
		"locale": "en", "source": "working_copy", "documentId": f.doc, "spaceId": f.space,
		"pdfOptions": nil,
	}, time.Now().Add(time.Hour))

	failBin := filepath.Join(t.TempDir(), "fail-typst")
	if err := os.WriteFile(failBin, []byte("#!/bin/sh\necho 'error: layout panic at /tmp/secret/main.typ:12:4' >&2\nexit 1\n"), 0o755); err != nil {
		t.Fatalf("write fail-typst: %v", err)
	}
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelWarn}))
	store := newTestTransferStore(nil)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{
		Store:    store,
		Logger:   logger,
		Compiler: NewTransferCompiler(failBin, "", "", 10*time.Second),
	})
	claimed, err := scheduler.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}

	var status, errCode, errMsg string
	var attempts int
	if err := pool.QueryRow(context.Background(),
		`SELECT status, attempts, COALESCE(error_code,''), COALESCE(error_message,'') FROM document_transfer_jobs WHERE id=$1`, jobID).
		Scan(&status, &attempts, &errCode, &errMsg); err != nil {
		t.Fatalf("query job: %v", err)
	}
	if status != "failed" || attempts != 1 || errCode != ErrorCodeRenderFailed {
		t.Fatalf("expected immediate terminal failure on attempt 1: status=%s attempts=%d code=%s msg=%q", status, attempts, errCode, errMsg)
	}
	lowerMsg := strings.ToLower(errMsg)
	for _, leak := range []string{"/tmp/secret", "typst", "layout panic"} {
		if strings.Contains(lowerMsg, leak) {
			t.Fatalf("persisted error_message leaked internal detail %q: %q", leak, errMsg)
		}
	}
	logOut := logBuf.String()
	if !strings.Contains(logOut, "pdf export render failed") || !strings.Contains(logOut, jobID) {
		t.Fatalf("expected detailed slog.Warn diagnostic for failed PDF render, got:\n%s", logOut)
	}
	if store.mem.Count() != 0 {
		t.Fatalf("failed job must not upload artifact bytes")
	}
}

func TestTransferJobPDFDegradationLogsDiagnosticsAndAntiLeakWarnings(t *testing.T) {
	bin := strings.TrimSpace(os.Getenv("DOCFABRIC_TYPST_BIN"))
	if bin == "" {
		var err error
		bin, err = exec.LookPath("typst")
		if err != nil || bin == "" {
			t.Skip("typst binary not installed; skipping real PDF degradation worker test")
		}
	}
	pool := requireDatabase(t)
	f := seedTransferFixture(t, pool, "trjdeg")

	badBody, _ := json.Marshal(map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p-ok",
				"content": []any{map[string]any{"type": "text", "text": "Healthy paragraph"}},
			},
			map[string]any{
				"type":  "mathBlock",
				"id":    "m-runtime-bad",
				"attrs": map[string]any{"latex": `\frac{1}`, "align": "center"},
			},
		},
	})
	if _, err := pool.Exec(context.Background(),
		`UPDATE document_working_copies SET body=$2::jsonb WHERE document_id=$1 AND locale='en'`,
		f.doc, string(badBody)); err != nil {
		t.Fatalf("update working copy body: %v", err)
	}

	jobID := "trjdeg-job"
	insertTransferJob(t, pool, f, jobID, "export_document_pdf", map[string]any{
		"locale": "en", "source": "working_copy", "documentId": f.doc, "spaceId": f.space,
		"pdfOptions": nil,
	}, time.Now().Add(time.Hour))

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelInfo}))
	store := newTestTransferStore(nil)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{
		Store:    store,
		Logger:   logger,
		Compiler: NewTransferCompiler(bin, os.Getenv("DOCFABRIC_TYPST_FONT_DIR"), resolveTypstPackageCacheForWorkerTest(), 90*time.Second),
	})
	claimed, err := scheduler.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}

	status, code, key, media, _, _, size, resultJSON := transferJobStatus(t, pool, jobID)
	if status != "succeeded" || media != "application/pdf" || size <= 0 {
		t.Fatalf("expected succeeded PDF export after bounded degradation, got status=%s code=%s media=%s size=%d", status, code, media, size)
	}
	pdfBytes, ok := store.mem.Snapshot(key)
	if !ok || !bytes.HasPrefix(pdfBytes, []byte("%PDF-")) {
		t.Fatalf("uploaded artifact is not valid %%PDF-")
	}

	var payload struct {
		Warnings []struct {
			Code        string   `json:"code"`
			Message     string   `json:"message"`
			DocumentIds []string `json:"documentIds"`
		} `json:"warnings"`
	}
	if err := json.Unmarshal(resultJSON, &payload); err != nil {
		t.Fatalf("unmarshal result_payload: %v", err)
	}
	foundBlockDegraded := false
	for _, w := range payload.Warnings {
		lower := strings.ToLower(w.Message)
		for _, forbidden := range []string{"typst", "ast", "schema", "s3", "/tmp", "mitex", "error:"} {
			if strings.Contains(lower, forbidden) {
				t.Fatalf("warning message leaked internal detail %q: %+v", forbidden, w)
			}
		}
		if w.Code == "render_block_degraded" {
			for _, id := range w.DocumentIds {
				if id == f.doc {
					foundBlockDegraded = true
				}
			}
		}
	}
	if !foundBlockDegraded {
		t.Fatalf("expected render_block_degraded warning for %s, got %s", f.doc, string(resultJSON))
	}

	logOut := logBuf.String()
	for _, wantLog := range []string{
		`"msg":"pdf export fallback degradation applied"`,
		`"document_id":"` + f.doc + `"`,
		`"block_idx":1`,
		`"block_id":"m-runtime-bad"`,
		`"code":"render_block_degraded"`,
	} {
		if !strings.Contains(logOut, wantLog) {
			t.Fatalf("expected slog.Warn structured diagnostic %s in logs:\n%s", wantLog, logOut)
		}
	}
}
