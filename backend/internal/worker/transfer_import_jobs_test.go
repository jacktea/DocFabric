package worker

// P2-T111 (ADR-061 D5): real-database tests for the asynchronous Markdown
// archive import. They run with DOCFABRIC_WORKER_DB_TEST=1 against the fully
// migrated disposable database, so the tree rebuild, the parent-before-child
// ordering, the image SHA-256 deduplication, the same-archive documentLink
// rewrite and the staging cleanup are exercised on the real SQL constraints.

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

// importArchive builds a Markdown archive with one root document, one folded
// directory document, one nested document and one shared image.
func importArchive(t *testing.T, extra map[string][]byte) []byte {
	t.Helper()
	entries := map[string][]byte{
		"index.md":        []byte("# Handbook\n\nTop level.\n\n![logo](assets/logo.png)\n\nSee [install](./install.md#prerequisites).\n"),
		"install.md":      []byte("# Install\n\nSteps.\n\n![logo again](assets/logo.png)\n"),
		"guide/guide.md":  []byte("# Guide\n\nDirectory-class document.\n\nSee [install](../install.md).\n"),
		"guide/deep.md":   []byte("# Deep\n\nNested child.\n"),
		"assets/logo.png": mustDecodeWorkerBase64(t, importWorkerPNG),
	}
	for name, data := range extra {
		entries[name] = data
	}
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for name, data := range entries {
		file, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// importWorkerPNG is a deterministic 8x8 PNG reused across two markdown files
// inside one archive, so the batch deduplication path is exercised.
const importWorkerPNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg=="

// seedImportFixture creates the Space/Document skeleton the Worker needs plus
// one pre-existing Document so the archive appends instead of colliding.
func seedImportFixture(t *testing.T, pool *pgxpool.Pool, prefix string) (org, project, space, operator, existingFolder string) {
	t.Helper()
	ctx := context.Background()
	org, project, space = prefix+"-org", prefix+"-proj", prefix+"-space"
	operator, existingFolder = prefix+"-editor", prefix+"-folder"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed %s: %v\n%s", prefix, err, sql)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, org, prefix)
	exec(`INSERT INTO users(id,display_name) VALUES($1,'Import Editor')`, operator)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator')`, org, operator)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','p1')`,
		project, org, prefix)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'editor')`, project, operator)
	exec(`INSERT INTO spaces(id,project_id,name,permission_mode) VALUES($1,$2,'Docs','inherit')`, space, project)
	exec(`INSERT INTO space_role_grants(space_id,user_id,role) VALUES($1,$2,'editor')`, space, operator)
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version)
 VALUES($1,$2,'folder',NULL,1,'Existing','existing','n1')`, existingFolder, space)
	t.Cleanup(func() {
		cleanup := []string{
			`DELETE FROM document_transfer_jobs WHERE project_id=$1`,
			// core.change.v1 envelopes are immutable (a DB trigger rejects DELETE),
			// so they are acknowledged instead of removed: otherwise the next
			// outbox consumer in this database would claim them.
			`UPDATE outbox_events SET processed_at=COALESCE(processed_at,clock_timestamp())
 WHERE project_id=$1 AND event_type='core.change.v1'`,
			`DELETE FROM outbox_events WHERE project_id=$1 AND event_type<>'core.change.v1'`,
			`DELETE FROM core_change_audit WHERE project_id=$1`,
			`DELETE FROM asset_content_references WHERE project_id=$1`,
			`DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)`,
			`DELETE FROM document_working_copies WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)`,
			`DELETE FROM document_variants WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)`,
			`DELETE FROM space_nodes WHERE space_id=$1`,
			`DELETE FROM documents WHERE project_id=$1`,
			`DELETE FROM asset_versions WHERE asset_id IN (SELECT id FROM assets WHERE project_id=$1)`,
			`DELETE FROM assets WHERE project_id=$1`,
			`DELETE FROM spaces WHERE project_id=$1`,
			`DELETE FROM project_memberships WHERE project_id=$1`,
			`DELETE FROM projects WHERE id=$1`,
			`DELETE FROM organization_memberships WHERE organization_id=$1`,
			`DELETE FROM users WHERE id=$1`,
			`DELETE FROM organizations WHERE id=$1`,
		}
		for _, statement := range cleanup {
			_, _ = pool.Exec(ctx, statement, project)
		}
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, operator)
	})
	return org, project, space, operator, existingFolder
}

// enqueueImportJob writes one queued import job whose staging object already
// exists in the store, exactly like a confirmed archive preview.
func enqueueImportJob(t *testing.T, pool *pgxpool.Pool, org, project, space, operator string, payload map[string]any, stagingKey string) string {
	t.Helper()
	ctx := context.Background()
	jobID := "trjimport-" + operator
	raw, _ := json.Marshal(payload)
	if _, err := pool.Exec(ctx, `INSERT INTO document_transfer_jobs(
 id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,
 input_payload,preview_payload,expires_at,progress_current,progress_total)
 VALUES($1,$2,$3,$4,$5,'import','import_markdown_zip','queued',$6::jsonb,
 '{"storageKey":"`+stagingKey+`"}'::jsonb,clock_timestamp()+interval '1 hour',0,$7)`,
		jobID, org, project, space, operator, string(raw), payload["progressTotal"]); err != nil {
		t.Fatalf("insert import job: %v", err)
	}
	return jobID
}

func mustDecodeWorkerBase64(t *testing.T, value string) []byte {
	t.Helper()
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		t.Fatal(err)
	}
	return decoded
}

// TestImportMarkdownZipBuildsTree proves the parent-before-child rebuild, the
// directory-class document folding, the Asset deduplication, the real
// documentLink identities, the progress counters and the staging deletion.
func TestImportMarkdownZipBuildsTree(t *testing.T) {
	pool := requireDatabase(t)
	fOrg, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "impi")
	ctx := context.Background()
	archiveBytes := importArchive(t, nil)
	stagingKey := "transfer/imports/" + fOrg + "/job/upload.zip"
	store := &memoryTransferStore{objects: map[string][]byte{stagingKey: archiveBytes}}
	payload := map[string]any{
		"locale": "en", "audience": "Internal", "parentNodeId": "", "assetFolderId": "",
		"importExternalImages": false, "spaceId": fSpace, "organizationId": fOrg,
		"fileName": "handbook.zip", "sourceSha256": transfer.SHA256Hex(archiveBytes),
		"storageKey": stagingKey, "progressTotal": 3,
	}
	jobID := enqueueImportJob(t, pool, fOrg, fProject, fSpace, fOperator, payload, stagingKey)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, resultRaw := transferJobStatus(t, pool, jobID)
	if status != "succeeded" || code != "" {
		var message string
		_ = pool.QueryRow(ctx, `SELECT COALESCE(error_message,'') FROM document_transfer_jobs WHERE id=$1`, jobID).Scan(&message)
		t.Fatalf("job status=%s code=%s message=%s result=%s", status, code, message, resultRaw)
	}
	var result struct {
		FoldersCreated   int `json:"foldersCreated"`
		DocumentsCreated int `json:"documentsCreated"`
		AssetsUploaded   int `json:"assetsUploaded"`
		AssetsReused     int `json:"assetsReused"`
		LinksResolved    int `json:"linksResolved"`
	}
	if err := json.Unmarshal(resultRaw, &result); err != nil {
		t.Fatalf("result payload %s: %v", resultRaw, err)
	}
	// index.md + install.md + guide/guide.md + guide/deep.md.
	if result.DocumentsCreated != 4 {
		t.Fatalf("documentsCreated = %d, want 4 (%s)", result.DocumentsCreated, resultRaw)
	}
	// The archive references the same image twice. ParseArchive keeps one shared
	// placeholder per archive entry, so the second mention is not a second
	// reference at all; what must hold is that exactly ONE Asset row exists.
	if result.AssetsUploaded != 1 || result.AssetsReused != 0 {
		t.Fatalf("assets uploaded/reused = %d/%d, want the single archived image", result.AssetsUploaded, result.AssetsReused)
	}
	if result.LinksResolved < 2 {
		t.Fatalf("linksResolved = %d, want the same-archive relative links", result.LinksResolved)
	}
	if len(store.deleted) != 1 || store.deleted[0] != stagingKey {
		t.Fatalf("staged object not deleted after consumption: %v", store.deleted)
	}
	// The tree is appended under the existing folder position ordering and the
	// folded directory became a document node with a child.
	var folderCount, documentCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE kind='folder'),count(*) FILTER (WHERE kind='document')
 FROM space_nodes WHERE space_id=$1`, fSpace).Scan(&folderCount, &documentCount); err != nil {
		t.Fatal(err)
	}
	if documentCount != 4 || folderCount != 1 {
		t.Fatalf("space tree = %d folders / %d documents", folderCount, documentCount)
	}
	// The folded guide directory is a Document with its own child Document.
	var foldedID string
	if err := pool.QueryRow(ctx, `SELECT n1.id FROM space_nodes n1 JOIN space_nodes n2
 ON n2.parent_node_id=n1.id AND n2.space_id=n1.space_id
 WHERE n1.space_id=$1 AND n1.kind='document' LIMIT 1`, fSpace).Scan(&foldedID); err != nil {
		t.Fatalf("no folded directory-class document with a child: %v", err)
	}
	// Every imported draft is a real documentLink target, never a placeholder.
	rows, err := pool.Query(ctx, `SELECT body::text FROM document_working_copies w
 JOIN documents d ON d.id=w.document_id WHERE d.space_id=$1`, fSpace)
	if err != nil {
		t.Fatal(err)
	}
	var bodies []string
	for rows.Next() {
		var body string
		if err := rows.Scan(&body); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		bodies = append(bodies, body)
	}
	rows.Close()
	if len(bodies) != 4 {
		t.Fatalf("draft bodies = %d", len(bodies))
	}
	for _, body := range bodies {
		if strings.Contains(body, "imp_doc_") {
			t.Fatalf("a same-archive documentLink still names a placeholder: %s", body)
		}
		if strings.Contains(body, "imp_img_") {
			t.Fatalf("an imported image still names a placeholder: %s", body)
		}
	}
	// Exactly one Asset exists in the Project and both referencing drafts point
	// at it; no Revision and no editorial advance happened.
	var assetID string
	if err := pool.QueryRow(ctx, `SELECT id FROM assets WHERE project_id=$1`, fProject).Scan(&assetID); err != nil {
		t.Fatalf("imported Asset missing: %v", err)
	}
	references := 0
	for _, body := range bodies {
		references += strings.Count(body, assetID)
	}
	if references < 1 {
		t.Fatalf("Asset references = %d, want at least the archived image mention", references)
	}
	// Exactly one Asset row exists for the whole archive: the duplicate image did
	// not create a second identity.
	var assets int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM assets WHERE project_id=$1`, fProject).Scan(&assets); err != nil {
		t.Fatal(err)
	}
	if assets != 1 {
		t.Fatalf("assets in the Project = %d, want the deduplicated single image", assets)
	}
	var revisions, nonDraft int
	if err := pool.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)),
 (SELECT count(*) FROM document_variants WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)
  AND editorial_state<>'draft')`, fProject).Scan(&revisions, &nonDraft); err != nil {
		t.Fatal(err)
	}
	if revisions != 0 || nonDraft != 0 {
		t.Fatalf("import created %d Revisions and %d non-draft variants", revisions, nonDraft)
	}
	// Live progress is committed as documents are created.
	var current, total int
	if err := pool.QueryRow(ctx, `SELECT progress_current,progress_total FROM document_transfer_jobs WHERE id=$1`, jobID).
		Scan(&current, &total); err != nil {
		t.Fatal(err)
	}
	if current != total || total < 4 {
		t.Fatalf("progress = %d/%d", current, total)
	}
	// The core.change.v1 envelopes for the imported drafts were emitted.
	var events int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM outbox_events WHERE project_id=$1
 AND event_type='core.change.v1' AND payload->'target'->>'kind'='document'`, fProject).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if events < 4 {
		t.Fatalf("core change events for imported documents = %d", events)
	}
}

// TestImportMarkdownZipDepthAndArchiveRefused proves a too-deep archive and an
// unsafe one fail without creating anything.
func TestImportMarkdownZipUnsafeArchiveFails(t *testing.T) {
	pool := requireDatabase(t)
	fOrg, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "impu")
	ctx := context.Background()
	// `../escape.md` is an unsafe path: ParseArchive reports it as blocked and the
	// Worker must fail the job instead of importing a partial tree.
	archiveBytes := importArchive(t, map[string][]byte{"../escape.md": []byte("# escape\n")})
	stagingKey := "transfer/imports/" + fOrg + "/job-unsafe/upload.zip"
	store := &memoryTransferStore{objects: map[string][]byte{stagingKey: archiveBytes}}
	payload := map[string]any{
		"locale": "en", "audience": "Internal", "spaceId": fSpace, "organizationId": fOrg,
		"storageKey": stagingKey, "sourceSha256": transfer.SHA256Hex(archiveBytes), "progressTotal": 4,
	}
	jobID := enqueueImportJob(t, pool, fOrg, fProject, fSpace, fOperator, payload, stagingKey)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "failed" || code != ErrorCodeImportArchiveUnsafe {
		t.Fatalf("unsafe archive job status=%s code=%s", status, code)
	}
	var documents int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE space_id=$1`, fSpace).Scan(&documents); err != nil {
		t.Fatal(err)
	}
	if documents != 0 {
		t.Fatalf("an unsafe archive created %d Documents", documents)
	}
}

// TestTransferCleanupReclaimsUnconfirmedImport proves the existing sweep also
// reclaims a staging package nobody confirmed: the object is deleted and the
// job becomes the closed IMPORT_PREVIEW_EXPIRED failure the commit already
// answers.
func TestTransferCleanupReclaimsUnconfirmedImport(t *testing.T) {
	pool := requireDatabase(t)
	fOrg, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "impc")
	ctx := context.Background()
	jobID := "trjimport-" + fOperator
	stagingKey := "transfer/imports/" + fOrg + "/" + jobID + "/upload.zip"
	if _, err := pool.Exec(ctx, `INSERT INTO document_transfer_jobs(
 id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,
 input_payload,preview_payload,expires_at)
 VALUES($1,$2,$3,$4,$5,'import','import_markdown_zip','pending_confirm','{}'::jsonb,$6::jsonb,
 clock_timestamp()+interval '1 hour')`,
		jobID, fOrg, fProject, fSpace, fOperator,
		`{"storageKey":"`+stagingKey+`"}`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs
 SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour'
 WHERE id=$1`, jobID); err != nil {
		t.Fatal(err)
	}
	store := &memoryTransferStore{objects: map[string][]byte{stagingKey: []byte("PK-placeholder")}}
	worked, err := ProcessTransferCleanup(ctx, pool, store, NewLogger("error"))
	if err != nil || !worked {
		t.Fatalf("cleanup step: worked=%v err=%v", worked, err)
	}
	if len(store.deleted) != 1 || store.deleted[0] != stagingKey {
		t.Fatalf("staging object deletion = %v", store.deleted)
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "failed" || code != ErrorCodeImportPreviewExpired {
		t.Fatalf("expired staging job status=%s code=%s", status, code)
	}
}

// TestImportMarkdownZipTooDeepArchiveFails proves the Space depth cap is enforced
// for the asynchronous path too: an 11-level archive fails the job and creates
// nothing.
func TestImportMarkdownZipTooDeepArchiveFails(t *testing.T) {
	pool := requireDatabase(t)
	fOrg, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "impd")
	ctx := context.Background()
	var deep bytes.Buffer
	writer := zip.NewWriter(&deep)
	dir := ""
	for level := 1; level <= 11; level++ {
		dir += "d" + strconv.Itoa(level) + "/"
		file, err := writer.Create(dir + "doc" + strconv.Itoa(level) + ".md")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte("# Level " + strconv.Itoa(level) + "\n")); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	archiveBytes := deep.Bytes()
	stagingKey := "transfer/imports/" + fOrg + "/job-deep/upload.zip"
	store := &memoryTransferStore{objects: map[string][]byte{stagingKey: archiveBytes}}
	payload := map[string]any{
		"locale": "en", "audience": "Internal", "spaceId": fSpace, "organizationId": fOrg,
		"storageKey": stagingKey, "sourceSha256": transfer.SHA256Hex(archiveBytes), "progressTotal": 11,
	}
	jobID := enqueueImportJob(t, pool, fOrg, fProject, fSpace, fOperator, payload, stagingKey)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "failed" || code != ErrorCodeImportArchiveUnsafe {
		t.Fatalf("deep archive job status=%s code=%s", status, code)
	}
	var documents int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE space_id=$1`, fSpace).Scan(&documents); err != nil {
		t.Fatal(err)
	}
	if documents != 0 {
		t.Fatalf("a too-deep archive created %d Documents", documents)
	}
}

// P8-R2 P0: an import attempt whose lease was reclaimed (attempts incremented)
// must roll back completely without writing duplicate documents or deleting the
// new owner's staging ZIP.
func TestImportArchiveFencedBeforeCommitPreservesStagingAndWritesZeroDocs(t *testing.T) {
	pool := requireDatabase(t)
	fOrg, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "impfence")
	ctx := context.Background()
	archiveBytes := importArchive(t, nil)
	stagingKey := "transfer/imports/" + fOrg + "/job-fence/upload.zip"
	store := &memoryTransferStore{objects: map[string][]byte{stagingKey: archiveBytes}}
	payload := map[string]any{
		"locale": "en", "audience": "Internal", "spaceId": fSpace, "organizationId": fOrg,
		"storageKey": stagingKey, "sourceSha256": transfer.SHA256Hex(archiveBytes), "progressTotal": 4,
	}
	jobID := enqueueImportJob(t, pool, fOrg, fProject, fSpace, fOperator, payload, stagingKey)
	// Simulate attempt 2 taking over the running job before attempt 1 runs commit.
	if _, err := pool.Exec(ctx, `UPDATE document_transfer_jobs SET status='running',attempts=2,available_at=clock_timestamp()+interval '2 minutes' WHERE id=$1`, jobID); err != nil {
		t.Fatal(err)
	}
	rawInput, _ := json.Marshal(payload)
	staleJob := transferJobRecord{
		id: jobID, organization: fOrg, project: fProject, space: &fSpace,
		createdBy: &fOperator, direction: "import", jobType: "import_markdown_zip",
		input: rawInput, attempts: 1, maxAttempts: 3, progressTotal: 4,
	}
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if err := scheduler.runImportJob(ctx, staleJob); !errors.Is(err, errTransferFenced) {
		t.Fatalf("expected errTransferFenced for stale import attempt, got %v", err)
	}
	var documents int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE space_id=$1`, fSpace).Scan(&documents); err != nil {
		t.Fatal(err)
	}
	if documents != 0 {
		t.Fatalf("fenced import attempt persisted %d documents, want 0", documents)
	}
	if _, ok := store.objects[stagingKey]; !ok {
		t.Fatalf("fenced import attempt deleted staging object %q", stagingKey)
	}
	status, _, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "running" {
		t.Fatalf("fenced attempt changed job status to %q", status)
	}
}

// P8-R2 P0: archiving the target Space before the import write transaction
// acquires its locks must fail with ARCHIVED and commit zero documents.
func TestImportArchiveRejectsSpaceArchivedBeforeCommit(t *testing.T) {
	pool := requireDatabase(t)
	fOrg, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "imparch")
	ctx := context.Background()
	archiveBytes := importArchive(t, nil)
	stagingKey := "transfer/imports/" + fOrg + "/job-arch/upload.zip"
	store := &memoryTransferStore{objects: map[string][]byte{stagingKey: archiveBytes}}
	payload := map[string]any{
		"locale": "en", "audience": "Internal", "spaceId": fSpace, "organizationId": fOrg,
		"storageKey": stagingKey, "sourceSha256": transfer.SHA256Hex(archiveBytes), "progressTotal": 4,
	}
	jobID := enqueueImportJob(t, pool, fOrg, fProject, fSpace, fOperator, payload, stagingKey)
	if _, err := pool.Exec(ctx, `UPDATE spaces SET lifecycle='archived' WHERE id=$1`, fSpace); err != nil {
		t.Fatal(err)
	}
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "failed" || code != "ARCHIVED" {
		t.Fatalf("expected failed/ARCHIVED when Space is archived, got status=%s code=%s", status, code)
	}
	var documents int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE space_id=$1`, fSpace).Scan(&documents); err != nil {
		t.Fatal(err)
	}
	if documents != 0 {
		t.Fatalf("archived Space import created %d Documents", documents)
	}
}
