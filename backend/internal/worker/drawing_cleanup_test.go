package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
)

func sha256HexBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// TestProcessDrawingCleanupReclaimsOnlyPastGraceZeroRef verifies:
//  1. zero-reference revisions newer than 24h remain protected;
//  2. referenced revisions older than 24h remain protected;
//  3. zero-reference revisions older than 24h are deleted along with RustFS schema/svg/png artifacts,
//     updating drawings.current_version if revisions remain or deleting drawings when 0 remain.
func TestProcessDrawingCleanupReclaimsOnlyPastGraceZeroRef(t *testing.T) {
	pool := requireDatabase(t)
	_, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "dcl")
	ctx := context.Background()

	docID := "dcl-doc-1"
	if _, err := pool.Exec(ctx, `
		INSERT INTO documents(id, project_id, space_id, metadata_version, slug)
		VALUES($1, $2, $3, 'd1', 'ref-doc')
	`, docID, fProject, fSpace); err != nil {
		t.Fatalf("insert document: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO document_variants(document_id, locale)
		VALUES($1, 'en')
	`, docID); err != nil {
		t.Fatalf("insert document_variant: %v", err)
	}

	drwPartial := "drw_dcl_partial"
	drwAllOrphan := "drw_dcl_all"

	if _, err := pool.Exec(ctx, `
		INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
		VALUES ($1, $2, 'Partial Drawing', 1, $3),
		       ($4, $2, 'Orphan Drawing', 1, $3)
	`, drwPartial, fProject, fOperator, drwAllOrphan); err != nil {
		t.Fatalf("insert drawings: %v", err)
	}

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM document_working_copies WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_variants WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM documents WHERE id = $1`, docID)
		_, _ = pool.Exec(ctx, `SELECT set_config('docfabric.drawing_cleanup', 'true', true)`)
		_, _ = pool.Exec(ctx, `DELETE FROM drawing_content_references WHERE project_id = $1`, fProject)
		_, _ = pool.Exec(ctx, `DELETE FROM drawing_revisions WHERE project_id = $1`, fProject)
		_, _ = pool.Exec(ctx, `DELETE FROM drawings WHERE project_id = $1`, fProject)
	})

	schemaBytes := []byte(`{"schema":"docfabric.drawing","version":1,"viewport":{"width":200,"height":100},"elements":[]}`)
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"></svg>`)
	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}

	insertRev := func(drawingID string, version int64, ageHours int, withPNG bool) (string, string, string) {
		schemaKey := fmt.Sprintf("drawings/%s/%s/v%d/schema.json", fProject, drawingID, version)
		svgKey := fmt.Sprintf("drawings/%s/%s/v%d/preview.svg", fProject, drawingID, version)
		var pngKeyPtr *string
		var pngHashPtr *string
		var pngLenPtr *int64
		pngKey := fmt.Sprintf("drawings/%s/%s/v%d/preview.png", fProject, drawingID, version)
		if withPNG {
			pngHash := sha256HexBytes(pngBytes)
			pngLen := int64(len(pngBytes))
			pngKeyPtr = &pngKey
			pngHashPtr = &pngHash
			pngLenPtr = &pngLen
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO drawing_revisions(
				drawing_id, version, project_id,
				schema_object_key, schema_sha256, schema_byte_size,
				svg_object_key, svg_sha256, svg_byte_size,
				png_object_key, png_sha256, png_byte_size,
				width_px, height_px, extracted_text, created_by_user_id, created_at
			) VALUES (
				$1, $2, $3,
				$4, $5, $6,
				$7, $8, $9,
				$10, $11, $12,
				200, 100, 'Architecture Text', $13, clock_timestamp() - ($14 * interval '1 hour')
			)
		`, drawingID, version, fProject,
			schemaKey, sha256HexBytes(schemaBytes), len(schemaBytes),
			svgKey, sha256HexBytes(svgBytes), len(svgBytes),
			pngKeyPtr, pngHashPtr, pngLenPtr,
			fOperator, ageHours,
		); err != nil {
			t.Fatalf("insert drawing_revision %s v%d: %v", drawingID, version, err)
		}
		if _, err := pool.Exec(ctx, `UPDATE drawings SET current_version = GREATEST(current_version, $2) WHERE id = $1`, drawingID, version); err != nil {
			t.Fatalf("bump current_version: %v", err)
		}
		return schemaKey, svgKey, pngKey
	}

	// drwPartial: v1 referenced (30h old -> KEEP), v2 orphan (30h old -> DELETE), v3 orphan (2h old -> KEEP within grace).
	s1, svg1, p1 := insertRev(drwPartial, 1, 30, true)
	s2, svg2, p2 := insertRev(drwPartial, 2, 30, true)
	// drwAllOrphan: v1 orphan (48h old -> DELETE + parent deleted).
	sa1, svga1, pa1 := insertRev(drwAllOrphan, 1, 48, true)

	// Reference drwPartial v1 via document working copy trigger.
	wcBody, _ := json.Marshal(map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_1",
				"attrs": map[string]any{
					"drawingId": drwPartial,
					"version":   1,
					"title":     "Partial Drawing",
				},
			},
		},
	})
	if _, err := pool.Exec(ctx, `
		INSERT INTO document_working_copies(document_id, locale, version, title, audience, body)
		VALUES($1, 'en', 'wc1', 'Ref Doc', 'Internal', $2::jsonb)
	`, docID, string(wcBody)); err != nil {
		t.Fatalf("insert working copy: %v", err)
	}

	// Add v3 within grace window (1 hour old, unreferenced).
	s3, svg3, _ := insertRev(drwPartial, 3, 1, false)

	store := newTestTransferStore(map[string][]byte{
		s1: schemaBytes, svg1: svgBytes, p1: pngBytes,
		s2: schemaBytes, svg2: svgBytes, p2: pngBytes,
		s3: schemaBytes, svg3: svgBytes,
		sa1: schemaBytes, svga1: svgBytes, pa1: pngBytes,
	})

	// First remove v3 manually? Wait: v3 is kept, so max remaining after v2 delete is 3!
	// Let's also create a second partial drawing whose *latest* version is the expired orphan,
	// so current_version rollback is exercised explicitly.
	drwLatestOrphan := "drw_dcl_latest"
	if _, err := pool.Exec(ctx, `
		INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
		VALUES ($1, $2, 'Latest Orphan', 1, $3)
	`, drwLatestOrphan, fProject, fOperator); err != nil {
		t.Fatalf("insert drwLatestOrphan: %v", err)
	}
	sl1, svgl1, _ := insertRev(drwLatestOrphan, 1, 48, false)
	sl2, svgl2, pl2 := insertRev(drwLatestOrphan, 2, 48, true)
	store.mem.Set(sl1, schemaBytes, "application/json")
	store.mem.Set(svgl1, svgBytes, "image/svg+xml")
	store.mem.Set(sl2, schemaBytes, "application/json")
	store.mem.Set(svgl2, svgBytes, "image/svg+xml")
	store.mem.Set(pl2, pngBytes, "image/png")
	// Reference drwLatestOrphan v1 directly via another working copy or update wcBody.
	wcBody2, _ := json.Marshal(map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{"type": "drawingBlock", "id": "b1", "attrs": map[string]any{"drawingId": drwPartial, "version": 1}},
			map[string]any{"type": "drawingBlock", "id": "b2", "attrs": map[string]any{"drawingId": drwLatestOrphan, "version": 1}},
		},
	})
	if _, err := pool.Exec(ctx, `UPDATE document_working_copies SET body=$2::jsonb WHERE document_id=$1 AND locale='en'`, docID, string(wcBody2)); err != nil {
		t.Fatalf("update working copy refs: %v", err)
	}

	worked, err := ProcessDrawingCleanup(ctx, pool, store, NewLogger("error"), 24*time.Hour)
	if err != nil || !worked {
		t.Fatalf("ProcessDrawingCleanup: worked=%v err=%v", worked, err)
	}

	// Verify drwPartial kept v1 (referenced) and v3 (within 24h), deleted v2.
	var partialVers []int64
	rows, err := pool.Query(ctx, `SELECT version FROM drawing_revisions WHERE drawing_id=$1 ORDER BY version`, drwPartial)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var v int64
		_ = rows.Scan(&v)
		partialVers = append(partialVers, v)
	}
	rows.Close()
	if len(partialVers) != 2 || partialVers[0] != 1 || partialVers[1] != 3 {
		t.Fatalf("drwPartial remaining versions = %v, want [1 3]", partialVers)
	}

	// Verify drwLatestOrphan deleted v2 and rolled current_version back to 1.
	var latestCur int64
	if err := pool.QueryRow(ctx, `SELECT current_version FROM drawings WHERE id=$1`, drwLatestOrphan).Scan(&latestCur); err != nil {
		t.Fatal(err)
	}
	if latestCur != 1 {
		t.Fatalf("drwLatestOrphan current_version = %d, want 1", latestCur)
	}

	// Verify drwAllOrphan was deleted completely (both revision & parent drawings row).
	var allCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM drawings WHERE id=$1`, drwAllOrphan).Scan(&allCount); err != nil {
		t.Fatal(err)
	}
	if allCount != 0 {
		t.Fatalf("expected drwAllOrphan parent row deleted, count=%d", allCount)
	}

	// Verify deleted storage keys include all 3 artifacts of expired orphans and none of protected revisions.
	deleted := store.deletedKeys()
	deletedSet := make(map[string]bool, len(deleted))
	for _, k := range deleted {
		deletedSet[k] = true
	}
	for _, mustDelete := range []string{s2, svg2, p2, sa1, svga1, pa1, sl2, svgl2, pl2} {
		if !deletedSet[mustDelete] {
			t.Fatalf("expected artifact %s deleted, deleted=%v", mustDelete, deleted)
		}
	}
	for _, mustKeep := range []string{s1, svg1, p1, s3, svg3, sl1, svgl1} {
		if deletedSet[mustKeep] {
			t.Fatalf("protected artifact %s was deleted", mustKeep)
		}
	}
}

// TestImportMarkdownZipRoundtripDrawingBlock proves a Space Markdown ZIP export
// containing paired .svg + .drawing.json reconstructs real drawings + drawing_revisions(v1)
// + drawingBlock references on asynchronous import.
func TestImportMarkdownZipRoundtripDrawingBlock(t *testing.T) {
	pool := requireDatabase(t)
	fOrg, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "impdrw")
	ctx := context.Background()

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `SELECT set_config('docfabric.drawing_cleanup', 'true', true)`)
		_, _ = pool.Exec(ctx, `DELETE FROM drawing_content_references WHERE project_id = $1`, fProject)
		_, _ = pool.Exec(ctx, `DELETE FROM drawing_revisions WHERE project_id = $1`, fProject)
		_, _ = pool.Exec(ctx, `DELETE FROM drawings WHERE project_id = $1`, fProject)
	})

	schemaJSON := []byte(`{"schemaVersion":1,"viewport":{"width":320,"height":180},"elements":[{"id":"el1","kind":"rectangle","text":"Order Worker"}],"edges":[{"id":"ed1","label":"ACK"}]}`)
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="120" height="60"/></svg>`)
	bodyBytes, _ := json.Marshal(map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h1",
				"attrs":   map[string]any{"level": 1},
				"content": []any{map[string]any{"type": "text", "text": "Architecture"}},
			},
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_drw_1",
				"attrs": map[string]any{
					"drawingId": "drw_origin",
					"version":   2,
					"title":     "Queue Topology",
				},
			},
		},
	})
	var docBody map[string]any
	if err := json.Unmarshal(bodyBytes, &docBody); err != nil {
		t.Fatalf("unmarshal docBody: %v", err)
	}
	sourceBundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     fSpace,
		SpaceName:   "Docs",
		ProjectName: "Roundtrip",
		Locale:      "en",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "n1",
				Kind:                transfer.NodeKindDocument,
				DocumentID:          "src_doc_1",
				Title:               "Architecture",
				Position:            1,
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content: &transfer.DocumentContent{
					DocumentID: "src_doc_1",
					Locale:     "en",
					Title:      "Architecture",
					Body:       docBody,
				},
			},
		},
	}, transfer.FuncResolver{
		Drawing: func(_ context.Context, drawingID string, version int64) (*transfer.ExportDrawing, error) {
			if drawingID == "drw_origin" && version == 2 {
				return &transfer.ExportDrawing{
					DrawingID:  drawingID,
					Version:    version,
					Title:      "Queue Topology",
					WidthPx:    320,
					HeightPx:   180,
					SvgData:    svgBytes,
					SchemaData: schemaJSON,
				}, nil
			}
			return nil, nil
		},
	})
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}
	exported, err := markdown.ExportSpaceZip(sourceBundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSpaceZip: %v", err)
	}

	stagingKey := "transfer/imports/" + fOrg + "/job-drw/upload.zip"
	store := newTestTransferStore(map[string][]byte{stagingKey: exported.Data})
	payload := map[string]any{
		"locale": "en", "audience": "Internal", "spaceId": fSpace, "organizationId": fOrg,
		"storageKey": stagingKey, "sourceSha256": transfer.SHA256Hex(exported.Data), "progressTotal": 1,
	}
	jobID := enqueueImportJob(t, pool, fOrg, fProject, fSpace, fOperator, payload, stagingKey)
	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}
	status, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
	if status != "succeeded" {
		t.Fatalf("import status=%s code=%s", status, code)
	}

	var drawingID, title, extracted, schemaKey, svgKey string
	var version int64
	if err := pool.QueryRow(ctx, `
		SELECT d.id, d.title, d.current_version, dr.extracted_text, dr.schema_object_key, dr.svg_object_key
		FROM drawings d
		JOIN drawing_revisions dr ON dr.drawing_id = d.id AND dr.version = d.current_version
		WHERE d.project_id = $1
	`, fProject).Scan(&drawingID, &title, &version, &extracted, &schemaKey, &svgKey); err != nil {
		t.Fatalf("imported drawing row missing: %v", err)
	}
	if drawingID == "drw_origin" || version != 1 || title != "Queue Topology" {
		t.Fatalf("unexpected imported drawing identity: id=%s title=%q v=%d", drawingID, title, version)
	}
	if !strings.Contains(extracted, "Order Worker") || !strings.Contains(extracted, "ACK") {
		t.Fatalf("imported drawing extracted_text = %q", extracted)
	}
	schemaBody, schemaOK := store.mem.Snapshot(schemaKey)
	svgBody, svgOK := store.mem.Snapshot(svgKey)
	if !schemaOK || len(schemaBody) == 0 || !svgOK || len(svgBody) == 0 {
		t.Fatalf("expected schema & svg stored in object store (%s, %s)", schemaKey, svgKey)
	}

	var wcBody string
	if err := pool.QueryRow(ctx, `
		SELECT w.body::text
		FROM document_working_copies w
		JOIN documents d ON d.id = w.document_id
		WHERE d.space_id = $1
	`, fSpace).Scan(&wcBody); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(wcBody, "imp_drw_") || !strings.Contains(wcBody, drawingID) {
		t.Fatalf("working copy did not resolve placeholder to new drawing ID %s: %s", drawingID, wcBody)
	}

	var refCount int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM drawing_content_references
		WHERE project_id = $1 AND drawing_id = $2 AND version = 1
	`, fProject, drawingID).Scan(&refCount); err != nil {
		t.Fatal(err)
	}
	if refCount == 0 {
		t.Fatalf("expected drawing_content_references row created for imported drawing %s", drawingID)
	}
}

type failingDrawingDeleteStore struct {
	fail bool
	keys []string
}

func (s *failingDrawingDeleteStore) Delete(_ context.Context, key string) error {
	s.keys = append(s.keys, key)
	if s.fail {
		return errors.New("simulated s3 503")
	}
	return nil
}

// TestDrawingCleanupTombstoneRetriesAfterStorageFailure proves a post-commit S3
// deletion failure leaves durable tombstones in object_cleanup_tombstones and
// succeeds on the subsequent sweep.
func TestDrawingCleanupTombstoneRetriesAfterStorageFailure(t *testing.T) {
	pool := requireDatabase(t)
	_, fProject, _, fOperator, _ := seedImportFixture(t, pool, "dclt")
	ctx := context.Background()
	drawingID := "drw_dclt_1"
	schemaKey := "drawings/" + fProject + "/" + drawingID + "/v1/schema.json"
	svgKey := "drawings/" + fProject + "/" + drawingID + "/v1/preview.svg"

	if _, err := pool.Exec(ctx, `
		INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
		VALUES ($1, $2, 'Tombstone Drawing', 1, $3)
	`, drawingID, fProject, fOperator); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO drawing_revisions(
			drawing_id, version, project_id,
			schema_object_key, schema_sha256, schema_byte_size,
			svg_object_key, svg_sha256, svg_byte_size,
			width_px, height_px, extracted_text, created_by_user_id, created_at
		) VALUES (
			$1, 1, $2,
			$3, $4, 10,
			$5, $6, 10,
			100, 100, '', $7, clock_timestamp() - interval '48 hours'
		)
	`, drawingID, fProject, schemaKey, strings.Repeat("a", 64), svgKey, strings.Repeat("b", 64), fOperator); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM object_cleanup_tombstones WHERE object_key IN ($1, $2)`, schemaKey, svgKey)
		_, _ = pool.Exec(ctx, `SELECT set_config('docfabric.drawing_cleanup', 'true', true)`)
		_, _ = pool.Exec(ctx, `DELETE FROM drawing_revisions WHERE project_id = $1`, fProject)
		_, _ = pool.Exec(ctx, `DELETE FROM drawings WHERE project_id = $1`, fProject)
	})

	store := &failingDrawingDeleteStore{fail: true}
	worked, err := ProcessDrawingCleanup(ctx, pool, store, NewLogger("error"), DefaultDrawingGracePeriod)
	if !worked || err == nil {
		t.Fatalf("expected worked=true with s3 failure error, got worked=%v err=%v", worked, err)
	}

	var remainingRevs int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM drawing_revisions WHERE drawing_id=$1`, drawingID).Scan(&remainingRevs)
	if remainingRevs != 0 {
		t.Fatalf("expected DB revision deleted, got %d", remainingRevs)
	}
	var tombCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM object_cleanup_tombstones WHERE object_key IN ($1, $2)`, schemaKey, svgKey).Scan(&tombCount)
	if tombCount != 2 {
		t.Fatalf("expected 2 tombstones staged after S3 delete failure, got %d", tombCount)
	}

	// Make tombstones immediately due and recover storage.
	_, _ = pool.Exec(ctx, `UPDATE object_cleanup_tombstones SET available_at = clock_timestamp() - interval '1 second' WHERE object_key IN ($1, $2)`, schemaKey, svgKey)
	store.fail = false
	store.keys = nil
	worked, err = ProcessDrawingCleanup(ctx, pool, store, NewLogger("error"), DefaultDrawingGracePeriod)
	if !worked || err != nil {
		t.Fatalf("expected retry sweep to succeed, got worked=%v err=%v", worked, err)
	}
	if len(store.keys) != 2 {
		t.Fatalf("expected 2 retried S3 deletions, got %v", store.keys)
	}
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM object_cleanup_tombstones WHERE object_key IN ($1, $2)`, schemaKey, svgKey).Scan(&tombCount)
	if tombCount != 0 {
		t.Fatalf("expected tombstones cleared after retry, got %d", tombCount)
	}
}

// TestProcessDrawingCleanupProtectsBoardVersionsAndDraftObjects verifies:
//  1. drawing revisions referenced by document_board_versions (via
//     drawing_content_references source_kind='document_board_versions') older
//     than 24h are never reclaimed;
//  2. standalone board mutable draft objects stored under boards/... are never
//     touched by orphan drawing cleanup;
//  3. once the referencing board document is purged, the trigger removes the
//     ledger row and the unreferenced revision past grace is cleanly reclaimed.
func TestProcessDrawingCleanupProtectsBoardVersionsAndDraftObjects(t *testing.T) {
	pool := requireDatabase(t)
	_, fProject, fSpace, fOperator, _ := seedImportFixture(t, pool, "bdc")
	ctx := context.Background()

	boardDocID := "bd_cleanup_1"
	drawingID := "drw_bdc_1"
	draftSchemaKey := fmt.Sprintf("boards/%s/%s/draft-aaa.schema.json", fProject, boardDocID)
	draftSvgKey := fmt.Sprintf("boards/%s/%s/draft-bbb.svg", fProject, boardDocID)
	revSchemaKey := fmt.Sprintf("drawings/%s/%s/v1-ccc.schema.json", fProject, drawingID)
	revSvgKey := fmt.Sprintf("drawings/%s/%s/v1-ddd.svg", fProject, drawingID)
	shaA := strings.Repeat("a", 64)
	shaB := strings.Repeat("b", 64)
	shaC := strings.Repeat("c", 64)
	shaD := strings.Repeat("d", 64)

	if _, err := pool.Exec(ctx, `INSERT INTO documents(id, project_id, space_id, metadata_version, slug, document_kind)
		VALUES($1, $2, $3, 'bdc1', 'board-cleanup-doc', 'board')`, boardDocID, fProject, fSpace); err != nil {
		t.Fatalf("insert board document: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO document_board_states(
		document_id, project_id, title,
		draft_schema_object_key, draft_schema_sha256, draft_schema_byte_size,
		draft_svg_object_key, draft_svg_sha256, draft_svg_byte_size,
		draft_width_px, draft_height_px, draft_updated_by_user_id
	) VALUES($1, $2, 'Cleanup Board', $3, $4, 32, $5, $6, 48, 800, 600, $7)`,
		boardDocID, fProject, draftSchemaKey, shaA, draftSvgKey, shaB, fOperator); err != nil {
		t.Fatalf("insert board state: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO drawings(id, project_id, title, current_version, created_by_user_id)
		VALUES($1, $2, 'Cleanup Board', 1, $3)`, drawingID, fProject, fOperator); err != nil {
		t.Fatalf("insert drawing: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO drawing_revisions(
		drawing_id, version, project_id,
		schema_object_key, schema_sha256, schema_byte_size,
		svg_object_key, svg_sha256, svg_byte_size,
		width_px, height_px, extracted_text, created_by_user_id, created_at
	) VALUES($1, 1, $2, $3, $4, 32, $5, $6, 48, 800, 600, '', $7, clock_timestamp() - interval '48 hours')`,
		drawingID, fProject, revSchemaKey, shaC, revSvgKey, shaD, fOperator); err != nil {
		t.Fatalf("insert drawing revision: %v", err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO document_board_versions(
		document_id, version, project_id, drawing_id, drawing_version, note, created_by_user_id
	) VALUES($1, 1, $2, $3, 1, 'milestone', $4)`, boardDocID, fProject, drawingID, fOperator); err != nil {
		t.Fatalf("insert board version: %v", err)
	}

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM object_cleanup_tombstones WHERE object_key IN ($1, $2, $3, $4)`, draftSchemaKey, draftSvgKey, revSchemaKey, revSvgKey)
		tx, err := pool.Begin(ctx)
		if err == nil {
			_, _ = tx.Exec(ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`)
			_, _ = tx.Exec(ctx, `SELECT set_config('docfabric.drawing_cleanup', 'true', true)`)
			_, _ = tx.Exec(ctx, `UPDATE document_board_states SET current_version=NULL, review_version=NULL, approved_version=NULL WHERE document_id=$1`, boardDocID)
			_, _ = tx.Exec(ctx, `UPDATE documents SET deleted_at=clock_timestamp(), deleted_by=$2 WHERE id=$1 AND deleted_at IS NULL`, boardDocID, fOperator)
			_, _ = tx.Exec(ctx, `DELETE FROM document_board_versions WHERE document_id=$1`, boardDocID)
			_, _ = tx.Exec(ctx, `DELETE FROM document_board_states WHERE document_id=$1`, boardDocID)
			_, _ = tx.Exec(ctx, `DELETE FROM documents WHERE id=$1`, boardDocID)
			_, _ = tx.Exec(ctx, `DELETE FROM drawing_content_references WHERE project_id=$1`, fProject)
			_, _ = tx.Exec(ctx, `DELETE FROM drawing_revisions WHERE project_id=$1`, fProject)
			_, _ = tx.Exec(ctx, `DELETE FROM drawings WHERE project_id=$1`, fProject)
			_ = tx.Commit(ctx)
		}
	})

	store := &failingDrawingDeleteStore{}
	_, err := ProcessDrawingCleanup(ctx, pool, store, NewLogger("error"), DefaultDrawingGracePeriod)
	if err != nil {
		t.Fatalf("cleanup while board version referenced failed: %v", err)
	}
	var count int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM drawing_revisions WHERE drawing_id=$1 AND version=1`, drawingID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("expected referenced board drawing revision to remain protected, got count=%d", count)
	}
	for _, k := range store.keys {
		if k == draftSchemaKey || k == draftSvgKey || k == revSchemaKey || k == revSvgKey {
			t.Fatalf("unexpected deletion of protected board object %s", k)
		}
	}

	// Simulate confirmed trash purge: trigger removes drawing_content_references.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `UPDATE document_board_states SET current_version=NULL, review_version=NULL, approved_version=NULL WHERE document_id=$1`, boardDocID); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `UPDATE documents SET deleted_at=clock_timestamp(), deleted_by=$2 WHERE id=$1`, boardDocID, fOperator); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `DELETE FROM document_board_versions WHERE document_id=$1`, boardDocID); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `DELETE FROM document_board_states WHERE document_id=$1`, boardDocID); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, `DELETE FROM documents WHERE id=$1`, boardDocID); err != nil {
		_ = tx.Rollback(ctx)
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	store.keys = nil
	worked, err := ProcessDrawingCleanup(ctx, pool, store, NewLogger("error"), DefaultDrawingGracePeriod)
	if err != nil || !worked {
		t.Fatalf("expected unreferenced revision past grace to be cleaned, got worked=%v err=%v", worked, err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM drawing_revisions WHERE drawing_id=$1 AND version=1`, drawingID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("expected drawing revision reclaimed after purge, got %d", count)
	}
	for _, k := range store.keys {
		if k == draftSchemaKey || k == draftSvgKey {
			t.Fatalf("draft object %s must never be deleted by drawing_cleanup", k)
		}
	}
}
