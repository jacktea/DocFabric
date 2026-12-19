package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
)

func seedNativeImportDBFixture(t *testing.T, pool *pgxpool.Pool, prefix string) (org, project, space, admin, editor string) {
	t.Helper()
	ctx := context.Background()
	org, project, space = prefix+"-org", prefix+"-proj", prefix+"-space"
	admin, editor = prefix+"-admin", prefix+"-editor"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed %s: %v\n%s", prefix, err, sql)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES($1,$2)`, org, prefix)
	exec(`INSERT INTO users(id,display_name) VALUES($1,'Native Admin'),($2,'Native Editor')`, admin, editor)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'administrator'),($1,$3,'editor')`, org, admin, editor)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,$3,'en','np1')`, project, org, prefix)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'administrator'),($1,$3,'editor')`, project, admin, editor)
	exec(`INSERT INTO spaces(id,project_id,name,slug,permission_mode) VALUES($1,$2,'Existing Space','existing-space','inherit')`, space, project)
	exec(`INSERT INTO space_role_grants(space_id,user_id,role) VALUES($1,$2,'editor')`, space, editor)

	t.Cleanup(func() {
		cleanup := []string{
			`DELETE FROM document_transfer_jobs WHERE project_id=$1`,
			`UPDATE outbox_events SET processed_at=COALESCE(processed_at,clock_timestamp()) WHERE project_id=$1 AND event_type='core.change.v1'`,
			`DELETE FROM outbox_events WHERE project_id=$1 AND event_type<>'core.change.v1'`,
			`DELETE FROM core_change_audit WHERE project_id=$1`,
			`DELETE FROM asset_content_references WHERE project_id=$1`,
			`DELETE FROM drawing_revisions WHERE project_id=$1`,
			`DELETE FROM drawings WHERE project_id=$1`,
			`DELETE FROM snippet_working_copies WHERE snippet_id IN (SELECT id FROM snippets WHERE project_id=$1)`,
			`DELETE FROM snippet_revisions WHERE snippet_id IN (SELECT id FROM snippets WHERE project_id=$1)`,
			`DELETE FROM snippets WHERE project_id=$1`,
			`DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)`,
			`DELETE FROM document_working_copies WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)`,
			`DELETE FROM document_variants WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)`,
			`DELETE FROM space_nodes WHERE space_id IN (SELECT id FROM spaces WHERE project_id=$1)`,
			`DELETE FROM documents WHERE project_id=$1`,
			`DELETE FROM asset_versions WHERE asset_id IN (SELECT id FROM assets WHERE project_id=$1)`,
			`DELETE FROM asset_cleanup_candidates WHERE asset_id IN (SELECT id FROM assets WHERE project_id=$1)`,
			`DELETE FROM assets WHERE project_id=$1`,
			`DELETE FROM asset_folders WHERE project_id=$1`,
			`DELETE FROM spaces WHERE project_id=$1`,
			`DELETE FROM project_memberships WHERE project_id=$1`,
			`DELETE FROM projects WHERE id=$1`,
			`DELETE FROM organization_memberships WHERE organization_id=$2`,
			`DELETE FROM users WHERE id IN ($3,$4)`,
			`DELETE FROM organizations WHERE id=$2`,
		}
		for _, stmt := range cleanup {
			switch {
			case strings.Contains(stmt, "$4"):
				_, _ = pool.Exec(ctx, stmt, project, org, admin, editor)
			case strings.Contains(stmt, "$2"):
				_, _ = pool.Exec(ctx, stmt, project, org)
			default:
				_, _ = pool.Exec(ctx, stmt, project)
			}
		}
		_, _ = pool.Exec(ctx, `DELETE FROM snippet_revisions WHERE snippet_id IN (SELECT id FROM snippets WHERE project_id=$1)`, project)
	})
	return org, project, space, admin, editor
}

func buildTestNativeSpacePackage(t *testing.T, spaceSlug, docSlug string, includeMissingSnippet bool, extraExtDocID string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	w, err := nativepkg.NewStreamWriter(&buf, nativepkg.WriterConfig{
		Kind: nativepkg.KindSpace, Scope: nativepkg.ScopeFull, ContentMode: nativepkg.ContentModeWorkingCopy,
	})
	if err != nil {
		t.Fatal(err)
	}
	coverData := mustDecodeWorkerBase64(t, importWorkerPNG)
	coverRef, err := w.WriteBlobBytes(coverData, 0)
	if err != nil {
		t.Fatal(err)
	}
	schemaData := []byte(`{"schemaVersion":1,"elements":[{"id":"el1","type":"rectangle","text":"Arch"}],"edges":[]}`)
	svgData := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40"/></svg>`)
	schemaRef, err := w.WriteBlobBytes(schemaData, 0)
	if err != nil {
		t.Fatal(err)
	}
	svgRef, err := w.WriteBlobBytes(svgData, 0)
	if err != nil {
		t.Fatal(err)
	}
	pngRef, err := w.WriteBlobBytes(coverData, 0)
	if err != nil {
		t.Fatal(err)
	}

	strPtr := func(s string) *string { return &s }
	if err := w.WriteSpace(nativepkg.SpaceSnapshot{
		Space: nativepkg.SpaceMetadata{
			OriginalID:        "orig_space_1",
			Name:              "Imported Product Docs",
			Slug:              spaceSlug,
			Description:       "Full fidelity space",
			DefaultAudience:   "Internal",
			DefaultLocale:     strPtr("en"),
			OwnerUserID:       strPtr("missing_user_999"),
			OwnerTeamID:       strPtr("missing_team_999"),
			CoverImageAssetID: strPtr("orig_asset_cover"),
		},
		Nodes: []nativepkg.SpaceNode{
			{OriginalID: "orig_fld_1", Kind: nativepkg.NodeKindFolder, Position: 1, Name: strPtr("Guides"), Slug: strPtr("guides"), Labels: map[string]string{"en": "Guides", "zh-CN": "指南"}},
			{OriginalID: "orig_doc_1", Kind: nativepkg.NodeKindDocument, ParentOriginalID: strPtr("orig_fld_1"), Position: 1, DocumentID: strPtr("orig_doc_1")},
			{OriginalID: "orig_doc_2", Kind: nativepkg.NodeKindDocument, ParentOriginalID: strPtr("orig_fld_1"), Position: 2, DocumentID: strPtr("orig_doc_2")},
		},
	}); err != nil {
		t.Fatal(err)
	}

	if err := w.WriteAssets([]nativepkg.AssetEntry{
		{OriginalID: "orig_asset_cover", Name: "cover.png", MediaType: "image/png", ByteSize: coverRef.Bytes, SHA256: coverRef.SHA256, DefaultAltText: strPtr("cover alt"), FolderName: strPtr("迁移资源"), BlobPath: coverRef.Path},
	}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteDrawings([]nativepkg.DrawingEntry{
		{OriginalID: "orig_drw_1", Version: 2, Title: "Flow Diagram", WidthPx: 80, HeightPx: 40, SchemaSHA256: schemaRef.SHA256, SchemaBytes: schemaRef.Bytes, SchemaBlobPath: schemaRef.Path, SVGSHA256: svgRef.SHA256, SVGBytes: svgRef.Bytes, SVGBlobPath: svgRef.Path, PNGSHA256: &pngRef.SHA256, PNGBytes: &pngRef.Bytes, PNGBlobPath: &pngRef.Path},
	}); err != nil {
		t.Fatal(err)
	}

	doc1Content := []any{
		map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Intro"}}},
		map[string]any{"type": "image", "id": "img1", "attrs": map[string]any{"assetId": "orig_asset_cover", "altText": "cover"}},
		map[string]any{"type": "drawingBlock", "id": "drw1", "attrs": map[string]any{"drawingId": "orig_drw_1", "version": 2}},
		map[string]any{
			"type": "paragraph", "id": "p_links",
			"content": []any{
				map[string]any{"type": "text", "text": "Next doc", "marks": []any{
					map[string]any{"type": "documentLink", "attrs": map[string]any{"documentId": "orig_doc_2", "occurrenceId": "occ_1"}},
				}},
				map[string]any{"type": "text", "text": " and "},
				map[string]any{"type": "text", "text": "Gone doc", "marks": []any{
					map[string]any{"type": "documentLink", "attrs": map[string]any{"documentId": extraExtDocID, "occurrenceId": "occ_2"}},
				}},
			},
		},
	}
	if includeMissingSnippet {
		snipBody := map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": "sp1", "content": []any{map[string]any{"type": "text", "text": "Shared legal notice"}}},
			},
		}
		snipSHA, err := nativepkg.CanonicalJSONSHA256(snipBody)
		if err != nil {
			t.Fatal(err)
		}
		if err := w.WriteSnippets([]nativepkg.SnippetEntry{{
			OriginalID: "orig_snp_1", Name: "Legal Notice", Revision: 1,
			Variants: []nativepkg.SnippetVariant{
				{Locale: "en", BodySHA256: snipSHA, Body: snipBody},
				{Locale: "zh-CN", BodySHA256: snipSHA, Body: snipBody},
			},
		}}); err != nil {
			t.Fatal(err)
		}
		doc1Content = append(doc1Content, map[string]any{
			"type": "snippetRef", "id": "sr1", "attrs": map[string]any{"snippetId": "orig_snp_1", "revision": 1},
		})
	}

	if err := w.WriteDocument(nativepkg.DocumentMetadata{OriginalID: "orig_doc_1", Slug: strPtr(docSlug), OwnerUserID: strPtr("missing_user_999")}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteVariant("orig_doc_1", nativepkg.Variant{
		Locale: "en", Title: "Intro", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy,
		Body: map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": doc1Content},
	}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteVariant("orig_doc_1", nativepkg.Variant{
		Locale: "zh-CN", Title: "简介", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy,
		Body: map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": doc1Content},
	}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteDocument(nativepkg.DocumentMetadata{OriginalID: "orig_doc_2", Slug: strPtr("second-page")}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteVariant("orig_doc_2", nativepkg.Variant{
		Locale: "en", Title: "Second Page", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy,
		Body: map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{"type": "paragraph", "id": "p2", "content": []any{map[string]any{"type": "text", "text": "Second"}}}},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Close(); err != nil {
		t.Fatal(err)
	}
	data := buf.Bytes()
	return data, transfer.SHA256Hex(data)
}

func enqueueNativeJob(t *testing.T, pool *pgxpool.Pool, jobID, org, project string, space *string, actor, jobType string, payload map[string]any, stagingKey string) {
	t.Helper()
	raw, _ := json.Marshal(payload)
	if _, err := pool.Exec(context.Background(), `INSERT INTO document_transfer_jobs(
 id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,
 input_payload,preview_payload,expires_at,progress_current,progress_total)
 VALUES($1,$2,$3,$4,$5,'import',$6,'queued',$7::jsonb,$8::jsonb,clock_timestamp()+interval '1 hour',0,$9)`,
		jobID, org, project, space, actor, jobType, string(raw), `{"storageKey":"`+stagingKey+`"}`, payload["progressTotal"]); err != nil {
		t.Fatalf("insert native import job: %v", err)
	}
}

func TestTransferSchedulerNativeImportEndToEndAndFaultRollback(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()

	// Case 1: Admin import_new_space_native with slug collision, folder labels, asset/drawing/snippet creation & link remap.
	t.Run("new_space_admin_full_fidelity", func(t *testing.T) {
		org, proj, _, admin, _ := seedNativeImportDBFixture(t, pool, "nimp1")
		pkgBytes, pkgSHA := buildTestNativeSpacePackage(t, "existing-space", "intro-page", true, "ext_missing_doc")
		stagingKey := "transfer/imports/" + org + "/job1/upload.dfpkg"
		store := newTestTransferStore(map[string][]byte{stagingKey: pkgBytes})
		jobID := "trj_nimp_new_1"
		enqueueNativeJob(t, pool, jobID, org, proj, nil, admin, "import_new_space_native", map[string]any{
			"mode": "new_space", "organizationId": org, "projectId": proj,
			"fileName": "space.dfpkg", "sourceSha256": pkgSHA, "storageKey": stagingKey,
			"progressTotal": 2, "snippetFallbackMode": "strict",
		}, stagingKey)

		sched := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})
		if claimed, err := sched.ProcessOne(ctx); err != nil || !claimed {
			t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
		}
		status, code, _, _, _, _, _, resultRaw := transferJobStatus(t, pool, jobID)
		if status != "succeeded" || code != "" {
			var msg string
			_ = pool.QueryRow(ctx, `SELECT COALESCE(error_message,'') FROM document_transfer_jobs WHERE id=$1`, jobID).Scan(&msg)
			t.Fatalf("job failed: status=%s code=%s msg=%s result=%s", status, code, msg, resultRaw)
		}
		var out struct {
			CreatedSpaceID   string `json:"createdSpaceId"`
			FoldersCreated   int    `json:"foldersCreated"`
			DocumentsCreated int    `json:"documentsCreated"`
			VariantsCreated  int    `json:"variantsCreated"`
			AssetsUploaded   int    `json:"assetsUploaded"`
			DrawingsCreated  int    `json:"drawingsCreated"`
			SnippetsCreated  int    `json:"snippetsCreated"`
			LinksResolved    int    `json:"linksResolved"`
			LinksUnresolved  int    `json:"linksUnresolved"`
		}
		if err := json.Unmarshal(resultRaw, &out); err != nil {
			t.Fatal(err)
		}
		if out.CreatedSpaceID == "" || out.FoldersCreated != 1 || out.DocumentsCreated != 2 || out.VariantsCreated != 3 ||
			out.AssetsUploaded != 1 || out.DrawingsCreated != 1 || out.SnippetsCreated != 1 || out.LinksUnresolved < 1 {
			t.Fatalf("unexpected import result: %+v raw=%s", out, resultRaw)
		}
		var slug, coverAsset string
		var ownerUser, ownerTeam *string
		if err := pool.QueryRow(ctx, `SELECT slug, COALESCE(cover_image_asset_id,''), owner_user_id, owner_team_id FROM spaces WHERE id=$1`, out.CreatedSpaceID).
			Scan(&slug, &coverAsset, &ownerUser, &ownerTeam); err != nil {
			t.Fatal(err)
		}
		if slug != "existing-space-2" || coverAsset == "" || ownerUser != nil || ownerTeam != nil {
			t.Fatalf("unexpected created space metadata: slug=%q cover=%q ownerUser=%v ownerTeam=%v", slug, coverAsset, ownerUser, ownerTeam)
		}
		var revs int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE space_id=$1)`, out.CreatedSpaceID).Scan(&revs); err != nil {
			t.Fatal(err)
		}
		if revs != 0 {
			t.Fatalf("import must create 0 document_revisions, got %d", revs)
		}
		if deleted := store.deletedKeys(); len(deleted) != 1 || deleted[0] != stagingKey {
			t.Fatalf("staging object not deleted: %v", deleted)
		}

		// Case 2: Re-import into existing Space reuses Asset & Snippet.
		var folderID string
		if err := pool.QueryRow(ctx, `SELECT id FROM space_nodes WHERE space_id=$1 AND kind='folder' LIMIT 1`, out.CreatedSpaceID).Scan(&folderID); err != nil {
			t.Fatal(err)
		}
		stagingKey2 := "transfer/imports/" + org + "/job2/upload.dfpkg"
		store.mem.Set(stagingKey2, pkgBytes, nativepkg.MIMEType)
		jobID2 := "trj_nimp_exist_2"
		enqueueNativeJob(t, pool, jobID2, org, proj, &out.CreatedSpaceID, admin, "import_space_native", map[string]any{
			"mode": "existing_space", "organizationId": org, "projectId": proj, "spaceId": out.CreatedSpaceID,
			"parentNodeId": folderID, "fileName": "space.dfpkg", "sourceSha256": pkgSHA, "storageKey": stagingKey2,
			"progressTotal": 2, "snippetFallbackMode": "strict",
		}, stagingKey2)
		if claimed, err := sched.ProcessOne(ctx); err != nil || !claimed {
			t.Fatalf("ProcessOne #2: claimed=%v err=%v", claimed, err)
		}
		status2, code2, _, _, _, _, _, resRaw2 := transferJobStatus(t, pool, jobID2)
		if status2 != "succeeded" || code2 != "" {
			t.Fatalf("job2 failed: status=%s code=%s res=%s", status2, code2, resRaw2)
		}
		var out2 struct {
			AssetsUploaded  int `json:"assetsUploaded"`
			AssetsReused    int `json:"assetsReused"`
			SnippetsCreated int `json:"snippetsCreated"`
			SnippetsReused  int `json:"snippetsReused"`
		}
		if err := json.Unmarshal(resRaw2, &out2); err != nil {
			t.Fatal(err)
		}
		if out2.AssetsUploaded != 0 || out2.AssetsReused != 1 || out2.SnippetsCreated != 0 || out2.SnippetsReused != 1 {
			t.Fatalf("expected asset and snippet reuse on re-import, got %+v", out2)
		}
	})

	// Case 3: Editor missing snippet strict -> SNIPPET_APPROVAL_FORBIDDEN; inline_expand -> succeeds with 0 new snippets.
	t.Run("editor_snippet_rbac_strict_and_inline_expand", func(t *testing.T) {
		org, proj, space, _, editor := seedNativeImportDBFixture(t, pool, "nimp2")
		pkgBytes, pkgSHA := buildTestNativeSpacePackage(t, "ed-space", "ed-intro", true, "ext_gone")
		kStrict := "transfer/imports/" + org + "/strict/upload.dfpkg"
		kExpand := "transfer/imports/" + org + "/expand/upload.dfpkg"
		store := newTestTransferStore(map[string][]byte{kStrict: pkgBytes, kExpand: pkgBytes})
		sched := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})

		jStrict := "trj_nimp_strict"
		enqueueNativeJob(t, pool, jStrict, org, proj, &space, editor, "import_space_native", map[string]any{
			"mode": "existing_space", "organizationId": org, "projectId": proj, "spaceId": space,
			"fileName": "s.dfpkg", "sourceSha256": pkgSHA, "storageKey": kStrict,
			"progressTotal": 2, "snippetFallbackMode": "strict",
		}, kStrict)
		if _, err := sched.ProcessOne(ctx); err != nil {
			t.Fatal(err)
		}
		st, code, _, _, _, _, _, _ := transferJobStatus(t, pool, jStrict)
		if st != "failed" || code != "SNIPPET_APPROVAL_FORBIDDEN" {
			t.Fatalf("strict editor job = %s/%s, want failed/SNIPPET_APPROVAL_FORBIDDEN", st, code)
		}
		var docs, snips int
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE project_id=$1`, proj).Scan(&docs)
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM snippets WHERE project_id=$1`, proj).Scan(&snips)
		if docs != 0 || snips != 0 {
			t.Fatalf("strict failure left rows: docs=%d snips=%d", docs, snips)
		}

		jExpand := "trj_nimp_expand"
		enqueueNativeJob(t, pool, jExpand, org, proj, &space, editor, "import_space_native", map[string]any{
			"mode": "existing_space", "organizationId": org, "projectId": proj, "spaceId": space,
			"fileName": "s.dfpkg", "sourceSha256": pkgSHA, "storageKey": kExpand,
			"progressTotal": 2, "snippetFallbackMode": "inline_expand",
		}, kExpand)
		if _, err := sched.ProcessOne(ctx); err != nil {
			t.Fatal(err)
		}
		st2, code2, _, _, _, _, _, resRaw := transferJobStatus(t, pool, jExpand)
		if st2 != "succeeded" || code2 != "" {
			t.Fatalf("inline_expand job = %s/%s res=%s", st2, code2, resRaw)
		}
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM snippets WHERE project_id=$1`, proj).Scan(&snips)
		if snips != 0 {
			t.Fatalf("inline_expand must not create snippets, got %d", snips)
		}
		var bodyStr string
		if err := pool.QueryRow(ctx, `SELECT body::text FROM document_working_copies w JOIN documents d ON d.id=w.document_id WHERE d.space_id=$1 AND w.locale='en' ORDER BY d.slug LIMIT 1`, space).Scan(&bodyStr); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(bodyStr, "Shared legal notice") || strings.Contains(bodyStr, `"type":"snippetRef"`) {
			t.Fatalf("expected inline expanded snippet text without snippetRef, got %s", bodyStr)
		}
	})

	// Case 4: Fault injection at tail of DB tx -> zero DB residue & all uploaded objects rolled back.
	t.Run("fault_injection_zero_residue_and_object_cleanup", func(t *testing.T) {
		org, proj, _, admin, _ := seedNativeImportDBFixture(t, pool, "nimp3")
		pkgBytes, pkgSHA := buildTestNativeSpacePackage(t, "fault-space", "fault-doc", true, "ext_gone")
		stagingKey := "transfer/imports/" + org + "/fault/upload.dfpkg"
		store := newTestTransferStore(map[string][]byte{stagingKey: pkgBytes})
		jobID := "trj_nimp_fault"
		enqueueNativeJob(t, pool, jobID, org, proj, nil, admin, "import_new_space_native", map[string]any{
			"mode": "new_space", "organizationId": org, "projectId": proj,
			"fileName": "fault.dfpkg", "sourceSha256": pkgSHA, "storageKey": stagingKey,
			"progressTotal": 2, "snippetFallbackMode": "strict",
		}, stagingKey)

		injectedErr := errors.New("injected constraint failure before commit")
		sched := NewTransferScheduler(pool, TransferJobConfig{
			Store:  store,
			Logger: NewLogger("error"),
			BeforeNativeImportCommitTx: func(_ context.Context, _ pgx.Tx) error {
				return injectedErr
			},
		})
		if _, err := sched.ProcessOne(ctx); err != nil {
			t.Fatal(err)
		}
		st, _, _, _, _, _, _, _ := transferJobStatus(t, pool, jobID)
		if st != "failed" && st != "queued" {
			t.Fatalf("expected failed/queued (retry) after injected tx fault, got %s", st)
		}
		var spaces, docs, assets, drawings, snippets, folders int
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM spaces WHERE project_id=$1`, proj).Scan(&spaces)
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE project_id=$1`, proj).Scan(&docs)
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM assets WHERE project_id=$1`, proj).Scan(&assets)
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM drawings WHERE project_id=$1`, proj).Scan(&drawings)
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM snippets WHERE project_id=$1`, proj).Scan(&snippets)
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM asset_folders WHERE project_id=$1`, proj).Scan(&folders)
		if spaces != 1 || docs != 0 || assets != 0 || drawings != 0 || snippets != 0 || folders != 0 {
			t.Fatalf("DB residue after rollback: spaces=%d(want 1) docs=%d assets=%d drawings=%d snippets=%d folders=%d",
				spaces, docs, assets, drawings, snippets, folders)
		}
		remainingKeys := make([]string, 0)
		for _, k := range store.mem.Keys() {
			if k != stagingKey {
				remainingKeys = append(remainingKeys, k)
			}
		}
		if len(remainingKeys) != 0 {
			t.Fatalf("orphaned uploaded object keys left after rollback: %v", remainingKeys)
		}
	})
}
