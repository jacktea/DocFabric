package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func runNativePackageExportIntegration(
	t *testing.T,
	pool *pgxpool.Pool,
	store storage.ObjectStore,
	baseURL string,
	client *http.Client,
) {
	t.Helper()
	ctx := context.Background()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("sql failed (%s): %v", sql, err)
		}
	}

	t.Cleanup(func() {
		stmts := []struct {
			sql  string
			args []any
		}{
			{`DELETE FROM document_transfer_jobs WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM outbox_events WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM snippet_revisions WHERE snippet_id LIKE 'np_%'`, nil},
			{`DELETE FROM snippets WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM drawing_revisions WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM drawings WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM asset_versions WHERE asset_id LIKE 'np_%'`, nil},
			{`DELETE FROM assets WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM asset_folders WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM document_revisions WHERE document_id LIKE 'np_%'`, nil},
			{`DELETE FROM document_working_copies WHERE document_id LIKE 'np_%'`, nil},
			{`DELETE FROM document_variants WHERE document_id LIKE 'np_%'`, nil},
			{`DELETE FROM space_nodes WHERE space_id IN ('np_space','np_empty_space','np_arch_space')`, nil},
			{`DELETE FROM documents WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM spaces WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM project_memberships WHERE project_id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM projects WHERE id IN ('np_proj','np_arch_proj','np_for_proj')`, nil},
			{`DELETE FROM organization_memberships WHERE organization_id IN ('np_org','np_for')`, nil},
			{`DELETE FROM identity_credentials WHERE user_id LIKE 'np_%'`, nil},
			{`DELETE FROM users WHERE id LIKE 'np_%'`, nil},
			{`DELETE FROM organizations WHERE id IN ('np_org','np_for')`, nil},
		}
		for _, s := range stmts {
			_, _ = pool.Exec(context.Background(), s.sql, s.args...)
		}
	})

	// Seed isolated organizations, users, projects, spaces, and permissions.
	exec(`INSERT INTO organizations(id,name) VALUES('np_org','Native Pkg Org'),('np_for','Native Foreign Org');
 INSERT INTO users(id,display_name) VALUES
  ('np_admin','NP Admin'),('np_editor','NP Editor'),('np_reviewer','NP Reviewer'),('np_viewer','NP Viewer'),('np_outsider','NP Outsider');
 INSERT INTO organization_memberships VALUES
  ('np_org','np_admin','administrator'),('np_org','np_editor','editor'),('np_org','np_reviewer','reviewer'),('np_org','np_viewer','viewer'),('np_for','np_outsider','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('np_proj','np_org','NP Project','en','m1'),
  ('np_arch_proj','np_org','NP Archived Project','en','m1'),
  ('np_for_proj','np_for','NP Foreign Project','en','m1');
 INSERT INTO project_memberships VALUES
  ('np_proj','np_admin','administrator'),('np_proj','np_editor','editor'),('np_proj','np_reviewer','reviewer'),('np_proj','np_viewer','viewer'),
  ('np_arch_proj','np_admin','administrator'),('np_arch_proj','np_editor','editor'),('np_arch_proj','np_viewer','viewer'),
  ('np_for_proj','np_outsider','administrator');`)

	tokens := map[string]string{}
	for _, uid := range []string{"np_admin", "np_editor", "np_reviewer", "np_viewer", "np_outsider"} {
		tok := "np-tok-" + uid + strings.Repeat("z", 36)
		tokens[uid] = tok
		sum := sha256.Sum256([]byte(tok))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`,
			hex.EncodeToString(sum[:]), uid)
	}

	shaHex := func(b []byte) string {
		sum := sha256.Sum256(b)
		return hex.EncodeToString(sum[:])
	}
	putObj := func(rel, mediaType string, data []byte) string {
		key := store.Key(rel)
		if err := store.PutStream(ctx, key, bytes.NewReader(data), int64(len(data)), shaHex(data), mediaType); err != nil {
			t.Fatalf("PutStream(%s): %v", key, err)
		}
		return key
	}

	// Real RustFS objects: cover image, 6 MiB large attachment (incompressible PRNG bytes so it stays well below 20:1 ZIP bomb ratio), snippet image, secret asset, drawings.
	coverBytes := []byte("cover-image-bytes")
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
	snipImgBytes := []byte("snippet-nested-image-bytes")
	secretAssetBytes := []byte("restricted-secret-asset-bytes")

	coverKey := putObj("np/assets/cover.png", "image/png", coverBytes)
	largeKey := putObj("np/assets/large.pdf", "application/pdf", largeBytes)
	snipImgKey := putObj("np/assets/snip.png", "image/png", snipImgBytes)
	secretAssetKey := putObj("np/assets/secret.bin", "application/octet-stream", secretAssetBytes)

	drwSchema := []byte(`{"version":1,"elements":[{"id":"box1"}]}`)
	drwSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"></svg>`)
	drwPNG := []byte("drawing-png-bytes")
	secSchema := []byte(`{"version":1,"elements":[{"id":"sec1"}]}`)
	secSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"></svg>`)

	drwSchemaKey := putObj("np/drw/v2.schema.json", "application/json", drwSchema)
	drwSVGKey := putObj("np/drw/v2.svg", "image/svg+xml", drwSVG)
	drwPNGKey := putObj("np/drw/v2.png", "image/png", drwPNG)
	secSchemaKey := putObj("np/drw/sec.schema.json", "application/json", secSchema)
	secSVGKey := putObj("np/drw/sec.svg", "image/svg+xml", secSVG)

	exec(`INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES('np_af_docs','np_proj','Release Bundles','af1')`)
	exec(`INSERT INTO assets(id,project_id,name,default_alt_text,folder_id) VALUES
 ('np_ast_cover','np_proj','cover.png','Space cover alt',NULL),
 ('np_ast_large','np_proj','bundle-6m.pdf','Large attachment','np_af_docs'),
 ('np_ast_snip','np_proj','snip.png','Snippet nested alt',NULL),
 ('np_ast_secret','np_proj','secret.bin','Secret only',NULL)`)
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
 ('np_ast_cover',1,$1,'image/png',$2,$3),
 ('np_ast_large',1,$4,'application/pdf',$5,$6),
 ('np_ast_snip',1,$7,'image/png',$8,$9),
 ('np_ast_secret',1,$10,'application/octet-stream',$11,$12)`,
		coverKey, int64(len(coverBytes)), shaHex(coverBytes),
		largeKey, int64(len(largeBytes)), shaHex(largeBytes),
		snipImgKey, int64(len(snipImgBytes)), shaHex(snipImgBytes),
		secretAssetKey, int64(len(secretAssetBytes)), shaHex(secretAssetBytes),
	)

	exec(`INSERT INTO drawings(id,project_id,title,current_version) VALUES
 ('np_drw_vis','np_proj','Architecture Diagram',1),
 ('np_drw_sec','np_proj','Secret Diagram',1)`)
	exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,png_object_key,png_sha256,png_byte_size,width_px,height_px,extracted_text) VALUES
 ('np_drw_vis',1,'np_proj',$1,$2,$3,$4,$5,$6,NULL,NULL,NULL,100,50,'arch-v1'),
 ('np_drw_vis',2,'np_proj',$7,$8,$9,$10,$11,$12,$13,$14,$15,120,60,'arch'),
 ('np_drw_sec',1,'np_proj',$16,$17,$18,$19,$20,$21,NULL,NULL,NULL,40,40,'sec')`,
		putObj("np/drw/v1.schema.json", "application/json", drwSchema), shaHex(drwSchema), int64(len(drwSchema)),
		putObj("np/drw/v1.svg", "image/svg+xml", drwSVG), shaHex(drwSVG), int64(len(drwSVG)),
		drwSchemaKey, shaHex(drwSchema), int64(len(drwSchema)),
		drwSVGKey, shaHex(drwSVG), int64(len(drwSVG)),
		drwPNGKey, shaHex(drwPNG), int64(len(drwPNG)),
		secSchemaKey, shaHex(secSchema), int64(len(secSchema)),
		secSVGKey, shaHex(secSVG), int64(len(secSVG)),
	)
	exec(`UPDATE drawings SET current_version=2 WHERE id='np_drw_vis'`)

	visSnipBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "image", "id": "sn_img1", "attrs": map[string]any{"assetId": "np_ast_snip", "altText": "snip"}},
		},
	})
	secSnipBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "sn_secp", "content": []any{map[string]any{"type": "text", "text": "Secret snippet"}}},
		},
	})
	exec(`INSERT INTO snippets(id,project_id,name) VALUES('np_snp_vis','np_proj','Shared Banner'),('np_snp_sec','np_proj','Secret Banner')`)
	exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
 ('np_snp_vis',1,'en',$1::jsonb,now(),'np_admin'),
 ('np_snp_sec',1,'en',$2::jsonb,now(),'np_admin')`, string(visSnipBody), string(secSnipBody))

	// Spaces: active Space (with cover), empty Space, archived Space.
	exec(`INSERT INTO spaces(id,project_id,name,slug,description,default_audience,default_locale,cover_image_asset_id,permission_mode,lifecycle) VALUES
 ('np_space','np_proj','Product Docs','product-docs','All docs','Customer','en','np_ast_cover','inherit','active'),
 ('np_empty_space','np_proj','Empty Space','empty-space','','Internal','en',NULL,'inherit','active'),
 ('np_arch_space','np_arch_proj','Archived Space','archived-space','Frozen','Internal','en',NULL,'inherit','archived')`)

	// Tree:
	// - np_fld_empty (folder with labels, contains np_doc_draft_only which is unapproved)
	// - np_fld_sub (folder with labels, contains np_doc_main and np_doc_secret [custom])
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,labels,slug,metadata_version) VALUES
 ('np_fld_empty','np_space','folder',NULL,1,'Drafts Folder','{"en":"Drafts","zh-CN":"草稿目录"}'::jsonb,'drafts-folder','n1'),
 ('np_fld_sub','np_space','folder',NULL,2,'Guide Section','{"en":"Guides","zh-CN":"指南"}'::jsonb,'guide-section','n2')`)

	exec(`INSERT INTO documents(id,project_id,space_id,permission_mode,metadata_version,slug,review_date) VALUES
 ('np_doc_draft','np_proj','np_space','inherit','d1','draft-only',NULL),
 ('np_doc_main','np_proj','np_space','inherit','d2','main-guide','2027-01-15'),
 ('np_doc_secret','np_proj','np_space','custom','d3','secret-doc',NULL),
 ('np_doc_arch','np_arch_proj','np_arch_space','inherit','d4','arch-doc',NULL)`)

	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
 ('np_doc_draft','np_space','document','np_fld_empty',1,'np_doc_draft','nd1'),
 ('np_doc_main','np_space','document','np_fld_sub',1,'np_doc_main','nd2'),
 ('np_doc_secret','np_space','document','np_fld_sub',2,'np_doc_secret','nd3'),
 ('np_doc_arch','np_arch_space','document',NULL,1,'np_doc_arch','nd4')`)

	mainENBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Main Guide"}}},
			map[string]any{"type": "image", "id": "img1", "attrs": map[string]any{"assetId": "np_ast_cover", "altText": "cover"}},
			map[string]any{"type": "attachment", "id": "att1", "attrs": map[string]any{"assetId": "np_ast_large"}},
			map[string]any{"type": "drawingBlock", "id": "drw1", "attrs": map[string]any{"drawingId": "np_drw_vis", "version": 2}},
			map[string]any{"type": "snippetRef", "id": "snp1", "attrs": map[string]any{"snippetId": "np_snp_vis", "revision": 1}},
		},
	})
	mainZHBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p_zh", "content": []any{map[string]any{"type": "text", "text": "主指南中文草稿"}}},
		},
	})
	mainJABody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p_ja", "content": []any{map[string]any{"type": "text", "text": "Deleted Japanese"}}},
		},
	})
	secENBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "attachment", "id": "att_s", "attrs": map[string]any{"assetId": "np_ast_secret"}},
			map[string]any{"type": "drawingBlock", "id": "drw_s", "attrs": map[string]any{"drawingId": "np_drw_sec", "version": 1}},
			map[string]any{"type": "snippetRef", "id": "snp_s", "attrs": map[string]any{"snippetId": "np_snp_sec", "revision": 1}},
		},
	})
	simpleBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p_simp", "content": []any{map[string]any{"type": "text", "text": "Simple body"}}},
		},
	})

	exec(`INSERT INTO document_variants(document_id,locale) VALUES
 ('np_doc_draft','en'),('np_doc_main','en'),('np_doc_main','zh-CN'),('np_doc_secret','en'),('np_doc_arch','en')`)
	exec(`INSERT INTO document_variants(document_id,locale,deleted_at,deleted_by) VALUES('np_doc_main','ja',now(),'np_admin')`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
 ('np_doc_draft','en','w1','Draft Only','Internal',$1::jsonb),
 ('np_doc_main','en','w2','Main Guide Draft','Customer',$2::jsonb),
 ('np_doc_main','zh-CN','w3','主指南','Customer',$3::jsonb),
 ('np_doc_main','ja','w4','Deleted JA','Customer',$4::jsonb),
 ('np_doc_secret','en','w5','Secret Doc','Private',$5::jsonb),
 ('np_doc_arch','en','w6','Archived Doc','Internal',$1::jsonb)`,
		string(simpleBody), string(mainENBody), string(mainZHBody), string(mainJABody), string(secENBody))

	// Revisions: np_doc_main en has rev 1 and rev 2 (approved=2); np_doc_secret en rev 1; np_doc_arch en rev 1.
	rev1Body, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p_r1", "content": []any{map[string]any{"type": "text", "text": "Immutable Revision 1"}}},
		},
	})
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
 ('np_doc_main','en',1,'w0','Main Guide R1','Customer',$1::jsonb),
 ('np_doc_main','en',2,'w2','Main Guide R2','Customer',$2::jsonb),
 ('np_doc_secret','en',1,'w5','Secret R1','Private',$3::jsonb),
 ('np_doc_arch','en',1,'w6','Archived R1','Internal',$4::jsonb)`,
		string(rev1Body), string(mainENBody), string(secENBody), string(simpleBody))
	exec(`UPDATE document_variants SET approved_revision=2 WHERE document_id='np_doc_main' AND locale='en'`)
	exec(`UPDATE document_variants SET approved_revision=1 WHERE document_id IN ('np_doc_secret','np_doc_arch') AND locale='en'`)

	// Freeze project archive state AFTER seeding archived doc/space.
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='np_arch_proj'`)

	type respResult struct {
		status  int
		body    []byte
		headers http.Header
	}
	doReq := func(method, path, user, payload string, extra map[string]string) respResult {
		t.Helper()
		var bodyReader io.Reader
		if payload != "" {
			bodyReader = bytes.NewBufferString(payload)
		}
		req, err := http.NewRequest(method, baseURL+"/api/v1"+path, bodyReader)
		if err != nil {
			t.Fatal(err)
		}
		if tok := tokens[user]; tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		if payload != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range extra {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		return respResult{status: resp.StatusCode, body: b, headers: resp.Header}
	}

	// =========================================================================
	// Part A: Synchronous Single-Document Export (POST /documents/{id}/export)
	// =========================================================================

	// 1. Permission matrix: Viewer, Reviewer, Editor, Admin -> 200; Outsider & ungranted custom doc -> 404.
	for _, user := range []string{"np_viewer", "np_reviewer", "np_editor", "np_admin"} {
		r := doReq("POST", "/documents/np_doc_main/export", user,
			`{"format":"native_package","source":"working_copy","revision":null}`, nil)
		if r.status != 200 {
			t.Fatalf("sync export as %s = %d %s", user, r.status, r.body)
		}
		if ct := r.headers.Get("Content-Type"); ct != nativepkg.MIMEType {
			t.Fatalf("content-type = %q, want %q", ct, nativepkg.MIMEType)
		}
		arch, err := nativepkg.OpenArchiveBytes(r.body, nil)
		if err != nil {
			t.Fatalf("OpenArchiveBytes for %s failed: %v", user, err)
		}
		// Default all non-deleted locales: en + zh-CN (ja is soft-deleted and excluded).
		if arch.Manifest.Kind != nativepkg.KindDocument || arch.Manifest.Scope != nativepkg.ScopeDocument {
			t.Fatalf("unexpected manifest kind/scope: %+v", arch.Manifest)
		}
		doc, ok := arch.DocumentByID("np_doc_main")
		if !ok || len(doc.Variants) != 2 {
			t.Fatalf("expected 2 non-deleted variants (en, zh-CN), got ok=%v vars=%d", ok, len(doc.Variants))
		}
		if len(arch.Assets) != 3 || len(arch.Drawings) != 1 || len(arch.Snippets) != 1 {
			t.Fatalf("expected 3 assets (cover, 6M attachment, snippet img), 1 drawing, 1 snippet; got a=%d d=%d s=%d",
				len(arch.Assets), len(arch.Drawings), len(arch.Snippets))
		}
	}

	// Outsider and ungranted custom document must be masked 404.
	if r := doReq("POST", "/documents/np_doc_main/export", "np_outsider",
		`{"format":"native_package","source":"working_copy","revision":null}`, nil); r.status != 404 {
		t.Fatalf("outsider sync export = %d, want 404", r.status)
	}
	if r := doReq("POST", "/documents/np_doc_secret/export", "np_editor",
		`{"format":"native_package","source":"working_copy","revision":null}`, nil); r.status != 404 {
		t.Fatalf("editor ungranted custom doc sync export = %d, want 404", r.status)
	}
	if r := doReq("POST", "/documents/np_doc_secret/export", "np_admin",
		`{"format":"native_package","source":"working_copy","revision":null}`, nil); r.status != 200 {
		t.Fatalf("admin custom doc sync export = %d, want 200", r.status)
	}

	// Archived project/space document export allowed for Viewer & Editor.
	for _, user := range []string{"np_viewer", "np_editor"} {
		r := doReq("POST", "/documents/np_doc_arch/export", user,
			`{"format":"native_package","source":"approved","revision":null}`, nil)
		if r.status != 200 {
			t.Fatalf("archived doc export by %s = %d %s", user, r.status, r.body)
		}
	}

	// Approved source skips unapproved zh-CN variant and reports warning + skippedUnapprovedCount=1.
	rAppr := doReq("POST", "/documents/np_doc_main/export", "np_editor",
		`{"format":"native_package","locales":["en","zh-CN"],"source":"approved","revision":null}`, nil)
	if rAppr.status != 200 {
		t.Fatalf("approved doc export = %d %s", rAppr.status, rAppr.body)
	}
	if warnHdr := rAppr.headers.Get("X-DocFabric-Export-Warnings"); !strings.Contains(warnHdr, "no_approved_revision") {
		t.Fatalf("expected no_approved_revision warning header, got %q", warnHdr)
	}
	apprArch, err := nativepkg.OpenArchiveBytes(rAppr.body, nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes approved doc failed: %v", err)
	}
	if apprArch.Manifest.ContentMode != nativepkg.ContentModeApproved || apprArch.Manifest.Stats.SkippedUnapprovedCount != 1 {
		t.Fatalf("unexpected approved doc stats: %+v", apprArch.Manifest.Stats)
	}

	// Exact revision export + validation guard on revision + multi-locales.
	rRev := doReq("POST", "/documents/np_doc_main/export", "np_viewer",
		`{"format":"native_package","locale":"en","locales":null,"source":"revision","revision":1}`, nil)
	if rRev.status != 200 {
		t.Fatalf("revision=1 doc export = %d %s", rRev.status, rRev.body)
	}
	revArch, err := nativepkg.OpenArchiveBytes(rRev.body, nil)
	if err != nil {
		t.Fatalf("OpenArchiveBytes rev=1 failed: %v", err)
	}
	revDoc, _ := revArch.DocumentByID("np_doc_main")
	if revDoc.Variants[0].Title != "Main Guide R1" || *revDoc.Variants[0].SourceRevisionNo != 1 {
		t.Fatalf("unexpected rev=1 variant: %+v", revDoc.Variants[0])
	}
	if rBad := doReq("POST", "/documents/np_doc_main/export", "np_viewer",
		`{"format":"native_package","locale":null,"locales":["en","zh-CN"],"source":"revision","revision":1}`, nil); rBad.status != 422 {
		t.Fatalf("revision with multi-locales = %d, want 422", rBad.status)
	}

	// =========================================================================
	// Part B: Async Space / Subtree Export (POST /spaces/{id}/export-jobs)
	// =========================================================================

	// 1. Permission matrix: Viewer & Reviewer -> 403; Outsider -> 404; Empty scope -> 422.
	for _, user := range []string{"np_viewer", "np_reviewer"} {
		r := doReq("POST", "/spaces/np_space/export-jobs", user,
			`{"format":"native_package","locale":null,"locales":null,"contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
			map[string]string{"Idempotency-Key": "np-space-deny-" + user})
		if r.status != 403 {
			t.Fatalf("space native export as %s = %d %s, want 403", user, r.status, r.body)
		}
	}
	if r := doReq("POST", "/spaces/np_space/export-jobs", "np_outsider",
		`{"format":"native_package","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "np-space-outsider-export-01"}); r.status != 404 {
		t.Fatalf("outsider space export = %d, want 404", r.status)
	}
	if r := doReq("POST", "/spaces/np_empty_space/export-jobs", "np_editor",
		`{"format":"native_package","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "np-space-empty-export-01"}); r.status != 422 {
		t.Fatalf("empty space export = %d %s, want 422", r.status, r.body)
	}

	enqueueAndRun := func(user, spaceID, bodyJSON, idem string) (map[string]any, *nativepkg.Archive) {
		t.Helper()
		r := doReq("POST", "/spaces/"+spaceID+"/export-jobs", user, bodyJSON, map[string]string{"Idempotency-Key": idem})
		if r.status != 202 {
			t.Fatalf("enqueue space export (%s) = %d %s", idem, r.status, r.body)
		}
		var job map[string]any
		if err := json.Unmarshal(r.body, &job); err != nil {
			t.Fatal(err)
		}
		if job["jobType"] != "export_space_native" {
			t.Fatalf("jobType = %v, want export_space_native", job["jobType"])
		}
		jobID := job["jobId"].(string)

		sched := worker.NewTransferScheduler(pool, worker.TransferJobConfig{
			Store:  store,
			Logger: worker.NewLogger("error"),
		})
		// Drain until our job is processed.
		for i := 0; i < 5; i++ {
			claimed, err := sched.ProcessOne(ctx)
			if err != nil {
				t.Fatalf("ProcessOne failed: %v", err)
			}
			if !claimed {
				break
			}
		}

		poll := doReq("GET", "/transfer-jobs/"+jobID, user, "", nil)
		if poll.status != 200 {
			t.Fatalf("GET transfer job = %d %s", poll.status, poll.body)
		}
		var finished map[string]any
		if err := json.Unmarshal(poll.body, &finished); err != nil {
			t.Fatal(err)
		}
		if finished["status"] != "succeeded" {
			t.Fatalf("expected job succeeded, got %+v", finished)
		}

		dl := doReq("GET", "/transfer-jobs/"+jobID+"/artifact", user, "", nil)
		if dl.status != 200 {
			t.Fatalf("download artifact = %d %s", dl.status, dl.body)
		}
		if dl.headers.Get("Content-Type") != nativepkg.MIMEType {
			t.Fatalf("artifact content-type = %q", dl.headers.Get("Content-Type"))
		}
		arch, err := nativepkg.OpenArchiveBytes(dl.body, nil)
		if err != nil {
			t.Fatalf("OpenArchiveBytes downloaded artifact failed: %v", err)
		}
		return finished, arch
	}

	// 2. Editor whole-space approved export:
	//    - zero-leak trims np_doc_secret + np_ast_secret + np_drw_sec + np_snp_sec
	//    - approved skips np_doc_draft & np_doc_main(zh-CN), keeping np_fld_empty with labels
	//    - 6 MiB attachment streamed end-to-end through RustFS
	editorJob, editorArch := enqueueAndRun("np_editor", "np_space",
		`{"format":"native_package","locale":null,"locales":null,"contentMode":"approved","rootNodeId":null,"pdfOptions":null}`,
		"np-space-editor-approved-01")
	if _, leaked := editorArch.DocumentByID("np_doc_secret"); leaked {
		t.Fatalf("zero-leak failure: np_doc_secret leaked into editor package")
	}
	for _, a := range editorArch.Assets {
		if a.OriginalID == "np_ast_secret" {
			t.Fatalf("zero-leak failure: np_ast_secret leaked into editor package")
		}
		if a.OriginalID == "np_ast_large" {
			var got bytes.Buffer
			if _, copyErr := editorArch.CopyBlob(&got, a.SHA256); copyErr != nil || !bytes.Equal(got.Bytes(), largeBytes) {
				t.Fatalf("6 MiB large asset mismatch after RustFS roundtrip: err=%v len=%d", copyErr, got.Len())
			}
			if a.FolderName == nil || *a.FolderName != "Release Bundles" {
				t.Fatalf("expected folderName 'Release Bundles', got %+v", a.FolderName)
			}
		}
	}
	for _, d := range editorArch.Drawings {
		if d.OriginalID == "np_drw_sec" {
			t.Fatalf("zero-leak failure: np_drw_sec leaked")
		}
	}
	for _, s := range editorArch.Snippets {
		if s.OriginalID == "np_snp_sec" {
			t.Fatalf("zero-leak failure: np_snp_sec leaked")
		}
	}
	if editorArch.Manifest.Stats.DocumentCount != 1 || editorArch.Manifest.Stats.FolderCount != 2 || editorArch.Manifest.Stats.SkippedUnapprovedCount != 2 {
		t.Fatalf("unexpected editor stats: %+v", editorArch.Manifest.Stats)
	}
	if editorArch.Space.Nodes[0].OriginalID != "np_fld_empty" || editorArch.Space.Nodes[0].Labels["zh-CN"] != "草稿目录" {
		t.Fatalf("empty folder skeleton or labels missing: %+v", editorArch.Space.Nodes[0])
	}
	jobBytes, _ := json.Marshal(editorJob)
	if bytes.Contains(jobBytes, []byte("np_doc_secret")) {
		t.Fatalf("zero-leak failure: np_doc_secret present in job warnings/response: %s", string(jobBytes))
	}

	// 3. Admin exports the exact same Space in working_copy mode: includes np_doc_secret + all its resources.
	_, adminArch := enqueueAndRun("np_admin", "np_space",
		`{"format":"native_package","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		"np-space-admin-wc-01")
	if adminArch.Manifest.Stats.DocumentCount != 3 {
		t.Fatalf("admin should see all 3 docs, got %+v", adminArch.Manifest.Stats)
	}
	if _, ok := adminArch.DocumentByID("np_doc_secret"); !ok {
		t.Fatalf("admin package missing np_doc_secret")
	}

	// 4. Subtree export (rootNodeId=np_fld_sub, locales=["zh-CN"]).
	_, subArch := enqueueAndRun("np_editor", "np_space",
		`{"format":"native_package","locales":["zh-CN"],"contentMode":"latest_draft","rootNodeId":"np_fld_sub","pdfOptions":null}`,
		"np-space-subtree-zh-01")
	if subArch.Manifest.Scope != nativepkg.ScopeSubtree || subArch.Manifest.Source.RootNodeID == nil || *subArch.Manifest.Source.RootNodeID != "np_fld_sub" {
		t.Fatalf("unexpected subtree manifest: %+v", subArch.Manifest)
	}
	if subArch.Space.Nodes[0].OriginalID != "np_fld_sub" || subArch.Space.Nodes[0].ParentOriginalID != nil {
		t.Fatalf("subtree root not re-rooted: %+v", subArch.Space.Nodes[0])
	}
	if len(subArch.Manifest.Locales) != 1 || subArch.Manifest.Locales[0] != "zh-CN" {
		t.Fatalf("expected only zh-CN locale in subtree package, got %+v", subArch.Manifest.Locales)
	}

	// 5. Archived Project & Space export allowed for Editor.
	_, archSpaceArch := enqueueAndRun("np_editor", "np_arch_space",
		`{"format":"native_package","contentMode":"approved","rootNodeId":null,"pdfOptions":null}`,
		"np-space-archived-01")
	if archSpaceArch.Manifest.Stats.DocumentCount != 1 {
		t.Fatalf("archived space export doc count = %d, want 1", archSpaceArch.Manifest.Stats.DocumentCount)
	}
}
