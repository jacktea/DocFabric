package worker

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
)

func TestClassifyTransferErrorNativePkg(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		err  error
	}{
		{"ErrLimitExceeded", fmt.Errorf("wrap: %w", nativepkg.ErrLimitExceeded)},
		{"ErrAssetTooLarge", fmt.Errorf("wrap: %w", nativepkg.ErrAssetTooLarge)},
		{"ErrValidationFailed", fmt.Errorf("wrap: %w", nativepkg.ErrValidationFailed)},
		{"ErrIntegrityFailed", fmt.Errorf("wrap: %w", nativepkg.ErrIntegrityFailed)},
		{"ErrInvalidStructure", fmt.Errorf("wrap: %w", nativepkg.ErrInvalidStructure)},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			code, _, retryable := classifyTransferError(tc.err)
			if code != ErrorCodeRenderFailed || retryable {
				t.Fatalf("classifyTransferError(%v) = (%q, retryable=%v), want (%q, false)", tc.err, code, retryable, ErrorCodeRenderFailed)
			}
		})
	}
}

func TestTransferSchedulerNativeSpaceExport(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()

	const pfx = "trjnat"
	orgID := pfx + "-org"
	projID := pfx + "-proj"
	spaceID := pfx + "-space"
	archSpaceID := pfx + "-arch-space"
	editorID := pfx + "-editor"
	adminID := pfx + "-admin"

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("sql failed (%s): %v", sql, err)
		}
	}

	t.Cleanup(func() {
		cleanup := []string{
			`DELETE FROM object_cleanup_tombstones WHERE source_id LIKE $1`,
			`DELETE FROM document_transfer_jobs WHERE project_id=$2`,
			`DELETE FROM outbox_events WHERE project_id=$2`,
			`DELETE FROM snippet_revisions WHERE snippet_id LIKE $1`,
			`DELETE FROM snippet_working_copies WHERE snippet_id LIKE $1`,
			`DELETE FROM snippets WHERE project_id=$2`,
			`DELETE FROM drawing_revisions WHERE project_id=$2`,
			`DELETE FROM drawings WHERE project_id=$2`,
			`DELETE FROM asset_versions WHERE asset_id LIKE $1`,
			`DELETE FROM assets WHERE project_id=$2`,
			`DELETE FROM asset_folders WHERE project_id=$2`,
			`DELETE FROM document_revisions WHERE document_id LIKE $1`,
			`DELETE FROM document_working_copies WHERE document_id LIKE $1`,
			`DELETE FROM document_variants WHERE document_id LIKE $1`,
			`DELETE FROM document_role_grants WHERE document_id LIKE $1`,
			`DELETE FROM space_nodes WHERE space_id IN ($3,$4)`,
			`DELETE FROM documents WHERE project_id=$2`,
			`DELETE FROM space_role_grants WHERE space_id IN ($3,$4)`,
			`DELETE FROM spaces WHERE project_id=$2`,
			`DELETE FROM project_memberships WHERE project_id=$2`,
			`DELETE FROM projects WHERE id=$2`,
			`DELETE FROM organization_memberships WHERE organization_id=$5`,
			`DELETE FROM users WHERE id IN ($6,$7)`,
			`DELETE FROM organizations WHERE id=$5`,
		}
		args := [][]any{
			{pfx + "%"}, {projID}, {pfx + "%"}, {spaceID, archSpaceID}, {orgID}, {editorID, adminID},
		}
		// Match parameter counts explicitly per statement.
		_, _ = pool.Exec(ctx, cleanup[0], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[1], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[2], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[3], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[4], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[5], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[6], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[7], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[8], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[9], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[10], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[11], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[12], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[13], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[14], args[0]...)
		_, _ = pool.Exec(ctx, cleanup[15], spaceID, archSpaceID)
		_, _ = pool.Exec(ctx, cleanup[16], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[17], spaceID, archSpaceID)
		_, _ = pool.Exec(ctx, cleanup[18], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[19], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[20], args[1]...)
		_, _ = pool.Exec(ctx, cleanup[21], args[4]...)
		_, _ = pool.Exec(ctx, cleanup[22], editorID, adminID)
		_, _ = pool.Exec(ctx, cleanup[23], args[4]...)
	})

	// Seed users, org, project.
	exec(`INSERT INTO organizations(id,name) VALUES($1,'Native Worker Org')`, orgID)
	exec(`INSERT INTO users(id,display_name) VALUES($1,'Native Editor'),($2,'Native Admin')`, editorID, adminID)
	exec(`INSERT INTO organization_memberships(organization_id,user_id,role) VALUES($1,$2,'editor'),($1,$3,'administrator')`, orgID, editorID, adminID)
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES($1,$2,'Native Proj','en','pm1')`, projID, orgID)
	exec(`INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'editor'),($1,$3,'administrator')`, projID, editorID, adminID)

	// Prepare assets (including a 6 MiB attachment with incompressible PRNG bytes, cover image, snippet nested image, and secret asset).
	coverBytes := []byte("fake-png-cover-data")
	largeBytes := make([]byte, 6<<20) // 6 MiB
	{
		var x uint64 = 0x9e3779b97f4a7c15
		for i := 0; i < len(largeBytes); i += 8 {
			x ^= x >> 12
			x ^= x << 25
			x ^= x >> 27
			v := x * 0x2545f4914f6cdd1d
			largeBytes[i] = byte(v)
			largeBytes[i+1] = byte(v >> 8)
			largeBytes[i+2] = byte(v >> 16)
			largeBytes[i+3] = byte(v >> 24)
			largeBytes[i+4] = byte(v >> 32)
			largeBytes[i+5] = byte(v >> 40)
			largeBytes[i+6] = byte(v >> 48)
			largeBytes[i+7] = byte(v >> 56)
		}
	}
	snipImgBytes := []byte("snippet-nested-image")
	secretAssetBytes := []byte("top-secret-asset-bytes")

	shaHex := func(b []byte) string {
		sum := sha256.Sum256(b)
		return hex.EncodeToString(sum[:])
	}

	mem := storage.NewMemoryStore()
	seedObj := func(key string, b []byte, mt string) {
		mem.Set(key, b, mt)
	}

	coverKey := pfx + "/assets/cover.png"
	largeKey := pfx + "/assets/large.bin"
	snipImgKey := pfx + "/assets/snip.png"
	secretAssetKey := pfx + "/assets/secret.bin"
	seedObj(coverKey, coverBytes, "image/png")
	seedObj(largeKey, largeBytes, "application/octet-stream")
	seedObj(snipImgKey, snipImgBytes, "image/png")
	seedObj(secretAssetKey, secretAssetBytes, "application/octet-stream")

	drwSchema := []byte(`{"version":1,"elements":[]}`)
	drwSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"></svg>`)
	drwPNG := []byte("fake-drawing-png")
	secSchema := []byte(`{"version":1,"elements":[{"id":"secret"}]}`)
	secSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>`)

	seedObj(pfx+"/drw/v1.schema.json", drwSchema, "application/json")
	seedObj(pfx+"/drw/v1.svg", drwSVG, "image/svg+xml")
	seedObj(pfx+"/drw/v1.png", drwPNG, "image/png")
	seedObj(pfx+"/drw/sec.schema.json", secSchema, "application/json")
	seedObj(pfx+"/drw/sec.svg", secSVG, "image/svg+xml")

	// Track Get vs GetStream calls via hooks.
	var mu sync.Mutex
	getCalls := 0
	getStreamCalls := 0
	store := storage.WrapHooks(mem, storage.StoreHooks{
		BeforeRead: func(_ context.Context, op, _ string) error {
			mu.Lock()
			defer mu.Unlock()
			switch op {
			case "Get":
				getCalls++
			case "GetStream":
				getStreamCalls++
			}
			return nil
		},
	})

	assetFolderID := pfx + "-af"
	exec(`INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES($1,$2,'Attachments','af1')`, assetFolderID, projID)
	coverAssetID := pfx + "-ast-cover"
	largeAssetID := pfx + "-ast-large"
	snipImgAssetID := pfx + "-ast-snip"
	secretAssetID := pfx + "-ast-secret"

	exec(`INSERT INTO assets(id,project_id,name,default_alt_text,folder_id) VALUES
 ($1,$5,'cover.png','Space cover',NULL),
 ($2,$5,'archive.bin','', $6),
 ($3,$5,'snip.png','Snippet img',NULL),
 ($4,$5,'secret.bin','Secret only',NULL)`,
		coverAssetID, largeAssetID, snipImgAssetID, secretAssetID, projID, assetFolderID)
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
 ($1,1,$5,'image/png',$6,$7),
 ($2,1,$8,'application/octet-stream',$9,$10),
 ($3,1,$11,'image/png',$12,$13),
 ($4,1,$14,'application/octet-stream',$15,$16)`,
		coverAssetID, largeAssetID, snipImgAssetID, secretAssetID,
		coverKey, int64(len(coverBytes)), shaHex(coverBytes),
		largeKey, int64(len(largeBytes)), shaHex(largeBytes),
		snipImgKey, int64(len(snipImgBytes)), shaHex(snipImgBytes),
		secretAssetKey, int64(len(secretAssetBytes)), shaHex(secretAssetBytes),
	)

	// Drawings
	visDrawingID := pfx + "-drw-vis"
	secDrawingID := pfx + "-drw-sec"
	exec(`INSERT INTO drawings(id,project_id,title,current_version) VALUES($1,$3,'Public Diagram',1),($2,$3,'Secret Diagram',1)`,
		visDrawingID, secDrawingID, projID)
	exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,png_object_key,png_sha256,png_byte_size,width_px,height_px,extracted_text) VALUES
 ($1,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,100,50,'diagram'),
 ($2,1,$3,$13,$14,$15,$16,$17,$18,NULL,NULL,NULL,20,20,'secret')`,
		visDrawingID, secDrawingID, projID,
		pfx+"/drw/v1.schema.json", shaHex(drwSchema), int64(len(drwSchema)),
		pfx+"/drw/v1.svg", shaHex(drwSVG), int64(len(drwSVG)),
		pfx+"/drw/v1.png", shaHex(drwPNG), int64(len(drwPNG)),
		pfx+"/drw/sec.schema.json", shaHex(secSchema), int64(len(secSchema)),
		pfx+"/drw/sec.svg", shaHex(secSVG), int64(len(secSVG)),
	)

	// Snippets (approved)
	visSnipID := pfx + "-snp-vis"
	secSnipID := pfx + "-snp-sec"
	visSnipBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "image", "id": "sn_img", "attrs": map[string]any{"assetId": snipImgAssetID, "altText": "s"}},
		},
	})
	secSnipBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "sn_p", "content": []any{map[string]any{"type": "text", "text": "Secret snippet"}}},
		},
	})
	exec(`INSERT INTO snippets(id,project_id,name) VALUES($1,$3,'Reusable Vis'),($2,$3,'Secret Snip')`, visSnipID, secSnipID, projID)
	exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
 ($1,1,'en',$3::jsonb,now(),$5),
 ($2,1,'en',$4::jsonb,now(),$5)`,
		visSnipID, secSnipID, string(visSnipBody), string(secSnipBody), adminID)

	// Spaces (active + archived)
	exec(`INSERT INTO spaces(id,project_id,name,slug,description,default_audience,default_locale,cover_image_asset_id,permission_mode,lifecycle) VALUES
 ($1,$3,'Native Space','native-space','Desc','Customer','en',$4,'inherit','active'),
 ($2,$3,'Archived Space','archived-space','Old','Internal','en',NULL,'inherit','archived')`,
		spaceID, archSpaceID, projID, coverAssetID)

	// Nodes & Documents:
	// - fld_approved_empty (will become empty when contentMode='approved' filters doc_unappr)
	// - doc_unappr (under fld_approved_empty, draft only)
	// - fld_sub (contains doc_vis and doc_secret[custom])
	// - doc_arch (in archived space)
	fldEmptyID := pfx + "-fld-empty"
	fldSubID := pfx + "-fld-sub"
	docUnapprID := pfx + "-doc-unappr"
	docVisID := pfx + "-doc-vis"
	docSecID := pfx + "-doc-sec"
	docArchID := pfx + "-doc-arch"

	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,labels,slug,metadata_version) VALUES
 ($1,$3,'folder',NULL,1,'Draft Only Folder','{"en":"Draft Only","zh-CN":"仅草稿目录"}'::jsonb,'draft-only','n1'),
 ($2,$3,'folder',NULL,2,'Subtree Root','{"en":"Subtree","zh-CN":"子树"}'::jsonb,'subtree','n2')`,
		fldEmptyID, fldSubID, spaceID)

	exec(`INSERT INTO documents(id,project_id,space_id,permission_mode,metadata_version,slug) VALUES
 ($1,$5,$6,'inherit','d1','unapproved-doc'),
 ($2,$5,$6,'inherit','d2','visible-doc'),
 ($3,$5,$6,'custom','d3','secret-doc'),
 ($4,$5,$7,'inherit','d4','archived-doc')`,
		docUnapprID, docVisID, docSecID, docArchID, projID, spaceID, archSpaceID)

	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
 ($1,$5,'document',$6,1,$1,'nd1'),
 ($2,$5,'document',$7,1,$2,'nd2'),
 ($3,$5,'document',$7,2,$3,'nd3'),
 ($4,$8,'document',NULL,1,$4,'nd4')`,
		docUnapprID, docVisID, docSecID, docArchID, spaceID, fldEmptyID, fldSubID, archSpaceID)

	visBodyEN, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p_vis", "content": []any{map[string]any{"type": "text", "text": "Visible EN"}}},
			map[string]any{"type": "attachment", "id": "att_big", "attrs": map[string]any{"assetId": largeAssetID}},
			map[string]any{"type": "drawingBlock", "id": "drw_vis", "attrs": map[string]any{"drawingId": visDrawingID, "version": 1}},
			map[string]any{"type": "snippetRef", "id": "snp_vis", "attrs": map[string]any{"snippetId": visSnipID, "revision": 1}},
		},
	})
	visBodyZH, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p_zh", "content": []any{map[string]any{"type": "text", "text": "中文正文"}}},
		},
	})
	secBodyEN, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "attachment", "id": "att_sec", "attrs": map[string]any{"assetId": secretAssetID}},
			map[string]any{"type": "drawingBlock", "id": "drw_sec", "attrs": map[string]any{"drawingId": secDrawingID, "version": 1}},
			map[string]any{"type": "snippetRef", "id": "snp_sec", "attrs": map[string]any{"snippetId": secSnipID, "revision": 1}},
		},
	})
	draftBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p_d", "content": []any{map[string]any{"type": "text", "text": "Draft only"}}},
		},
	})

	exec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en'),($2,'en'),($2,'zh-CN'),($3,'en'),($4,'en')`,
		docUnapprID, docVisID, docSecID, docArchID)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
 ($1,'en','w1','Draft Doc','Internal',$5::jsonb),
 ($2,'en','w2','Visible Doc','Customer',$6::jsonb),
 ($2,'zh-CN','w3','可见文档','Customer',$7::jsonb),
 ($3,'en','w4','Secret Doc','Private',$8::jsonb),
 ($4,'en','w5','Archived Doc','Internal',$9::jsonb)`,
		docUnapprID, docVisID, docSecID, docArchID,
		string(draftBody), string(visBodyEN), string(visBodyZH), string(secBodyEN), string(draftBody))

	// Approve doc_vis (en only; zh-CN unapproved), doc_sec (en), doc_arch (en).
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
 ($1,'en',1,'w2','Visible Doc Approved','Customer',$4::jsonb),
 ($2,'en',1,'w4','Secret Doc Approved','Private',$5::jsonb),
 ($3,'en',1,'w5','Archived Doc Approved','Internal',$6::jsonb)`,
		docVisID, docSecID, docArchID, string(visBodyEN), string(secBodyEN), string(draftBody))
	exec(`UPDATE document_variants SET approved_revision=1 WHERE (document_id=$1 AND locale='en') OR document_id IN ($2,$3)`,
		docVisID, docSecID, docArchID)

	enqueue := func(jobID, spID string, payload map[string]any) {
		raw, _ := json.Marshal(payload)
		exec(`INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,input_payload,expires_at,progress_total)
 VALUES($1,$2,$3,$4,$5,'export','export_space_native','queued',$6::jsonb,$7,1)`,
			jobID, orgID, projID, spID, editorID, string(raw), time.Now().Add(time.Hour))
	}

	scheduler := NewTransferScheduler(pool, TransferJobConfig{Store: store, Logger: NewLogger("error")})

	// 1. Full space export in approved mode by Editor:
	//    - zero-leak removes doc_sec and its secret asset/drawing/snippet;
	//    - approved filtering skips doc_unappr and doc_vis zh-CN, keeping empty fld_empty with labels;
	//    - 6 MiB attachment streams via GetStream (Get must NOT be called).
	jobApproved := pfx + "-job-appr"
	enqueue(jobApproved, spaceID, map[string]any{
		"format": "native_package", "locale": nil, "locales": nil,
		"contentMode": "approved", "spaceId": spaceID, "rootNodeId": nil,
	})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("approved ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	status, code, keyApproved, media, _, digest, size, resultRaw := transferJobStatus(t, pool, jobApproved)
	if status != "succeeded" || media != nativepkg.MIMEType || size <= 0 {
		t.Fatalf("approved job failed: status=%s code=%s media=%s size=%d", status, code, media, size)
	}
	_ = digest
	mu.Lock()
	gotGet := getCalls
	gotGetStream := getStreamCalls
	mu.Unlock()
	if gotGet != 0 || gotGetStream == 0 {
		t.Fatalf("expected streaming GetStream only (Get=0, GetStream>0), got Get=%d GetStream=%d", gotGet, gotGetStream)
	}

	pkgBytes, ok := mem.Snapshot(keyApproved)
	if !ok {
		t.Fatalf("missing uploaded artifact %s", keyApproved)
	}
	arch, err := nativepkg.OpenArchiveBytes(pkgBytes, nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes failed: %v", err)
	}
	if arch.Manifest.Kind != nativepkg.KindSpace || arch.Manifest.Scope != nativepkg.ScopeFull || arch.Manifest.ContentMode != nativepkg.ContentModeApproved {
		t.Fatalf("unexpected manifest metadata: %+v", arch.Manifest)
	}
	// Skipped: doc_unappr (en) + doc_vis (zh-CN) = 2; doc_sec MUST NOT be counted.
	if arch.Manifest.Stats.DocumentCount != 1 || arch.Manifest.Stats.FolderCount != 2 || arch.Manifest.Stats.SkippedUnapprovedCount != 2 {
		t.Fatalf("unexpected stats (zero-leak/skeleton check): %+v", arch.Manifest.Stats)
	}
	if _, exists := arch.DocumentByID(docSecID); exists {
		t.Fatalf("zero-leak violation: secret document present in archive")
	}
	if arch.Space.Nodes[0].OriginalID != fldEmptyID || arch.Space.Nodes[0].Labels["zh-CN"] != "仅草稿目录" {
		t.Fatalf("empty folder skeleton or labels missing: %+v", arch.Space.Nodes[0])
	}
	// Verify secret asset/drawing/snippet are absent, while visible ones + cover + snippet img are present.
	if len(arch.Assets) != 3 || len(arch.Drawings) != 1 || len(arch.Snippets) != 1 {
		t.Fatalf("unexpected resources counts: assets=%d drawings=%d snippets=%d", len(arch.Assets), len(arch.Drawings), len(arch.Snippets))
	}
	for _, a := range arch.Assets {
		if a.OriginalID == secretAssetID {
			t.Fatalf("zero-leak violation: secret asset leaked")
		}
		if a.OriginalID == largeAssetID && (a.ByteSize != int64(len(largeBytes)) || a.FolderName == nil || *a.FolderName != "Attachments") {
			t.Fatalf("large asset metadata mismatch: %+v", a)
		}
	}
	if bytes.Contains(resultRaw, []byte(docSecID)) {
		t.Fatalf("zero-leak violation: secret document ID in result_payload: %s", string(resultRaw))
	}

	// 2. Subtree export (rootNodeId = fldSubID, latest_draft) includes both en & zh-CN of doc_vis.
	jobSub := pfx + "-job-sub"
	enqueue(jobSub, spaceID, map[string]any{
		"format": "native_package", "locale": nil, "locales": nil,
		"contentMode": "latest_draft", "spaceId": spaceID, "rootNodeId": fldSubID,
	})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("subtree ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	status, code, keySub, _, _, _, _, _ := transferJobStatus(t, pool, jobSub)
	if status != "succeeded" {
		t.Fatalf("subtree job failed: status=%s code=%s", status, code)
	}
	subBytes, _ := mem.Snapshot(keySub)
	subArch, err := nativepkg.OpenArchiveBytes(subBytes, nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes subtree failed: %v", err)
	}
	if subArch.Manifest.Scope != nativepkg.ScopeSubtree || subArch.Manifest.Source.RootNodeID == nil || *subArch.Manifest.Source.RootNodeID != fldSubID {
		t.Fatalf("unexpected subtree source: %+v", subArch.Manifest.Source)
	}
	if subArch.Manifest.Stats.DocumentCount != 1 || subArch.Manifest.Stats.VariantCount != 2 || subArch.Manifest.Stats.FolderCount != 1 {
		t.Fatalf("unexpected subtree stats: %+v", subArch.Manifest.Stats)
	}
	if subArch.Space.Nodes[0].OriginalID != fldSubID || subArch.Space.Nodes[0].ParentOriginalID != nil {
		t.Fatalf("subtree root not re-rooted: %+v", subArch.Space.Nodes[0])
	}

	// 3. Archived Space export succeeds.
	jobArch := pfx + "-job-arch"
	enqueue(jobArch, archSpaceID, map[string]any{
		"format": "native_package", "locale": nil, "locales": nil,
		"contentMode": "approved", "spaceId": archSpaceID, "rootNodeId": nil,
	})
	if claimed, err := scheduler.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("archived ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	status, code, keyArch, _, _, _, _, _ := transferJobStatus(t, pool, jobArch)
	if status != "succeeded" {
		t.Fatalf("archived space export failed: status=%s code=%s", status, code)
	}
	archBytes, _ := mem.Snapshot(keyArch)
	if _, err := nativepkg.OpenArchiveBytes(archBytes, nil); err != nil {
		t.Fatalf("archived archive invalid: %v", err)
	}

	// 4. Retention sweep reclaims expired native artifact from object storage.
	exec(`UPDATE document_transfer_jobs SET created_at=clock_timestamp()-interval '25 hours', expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1`, jobArch)
	worked, err := ProcessTransferCleanup(ctx, pool, store, NewLogger("error"))
	if err != nil || !worked {
		t.Fatalf("ProcessTransferCleanup = (%v, %v), want (true, nil)", worked, err)
	}
	var cleanedStatus string
	if err := pool.QueryRow(ctx, `SELECT status FROM document_transfer_jobs WHERE id=$1`, jobArch).Scan(&cleanedStatus); err != nil {
		t.Fatal(err)
	}
	if cleanedStatus != "expired" {
		t.Fatalf("expected status=expired after cleanup, got %q", cleanedStatus)
	}
	if _, stillThere := mem.Snapshot(keyArch); stillThere {
		t.Fatalf("expected expired artifact %s deleted from storage", keyArch)
	}
}
