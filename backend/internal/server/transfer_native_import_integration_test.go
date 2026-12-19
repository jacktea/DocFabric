package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func runNativePackageImportIntegration(t *testing.T, pool *pgxpool.Pool, store *storage.Client) {
	t.Helper()
	ctx := context.Background()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("sql failed (%s): %v", sql, err)
		}
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatalf("count failed (%s): %v", sql, err)
		}
		return n
	}

	exec(`INSERT INTO organizations(id,name) VALUES('npi_org','NPI Org'),('npi_for','NPI Foreign');
 INSERT INTO users(id,display_name) VALUES
  ('npi_admin','NPI Admin'),('npi_editor','NPI Editor'),('npi_reviewer','NPI Reviewer'),('npi_viewer','NPI Viewer'),('npi_outsider','NPI Outsider');
 INSERT INTO organization_memberships VALUES
  ('npi_org','npi_admin','administrator'),('npi_org','npi_editor','editor'),('npi_org','npi_reviewer','reviewer'),('npi_org','npi_viewer','viewer'),('npi_for','npi_outsider','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('npi_src','npi_org','NPI Source','en','m1'),
  ('npi_dst','npi_org','NPI Dest','en','m1'),
  ('npi_arch','npi_org','NPI Archived','en','m1'),
  ('npi_forp','npi_for','NPI Foreign Proj','en','m1');
 UPDATE projects SET lifecycle='archived' WHERE id='npi_arch';
 INSERT INTO project_memberships VALUES
  ('npi_src','npi_admin','administrator'),('npi_src','npi_editor','editor'),
  ('npi_dst','npi_admin','administrator'),('npi_dst','npi_editor','editor'),('npi_dst','npi_reviewer','reviewer'),('npi_dst','npi_viewer','viewer'),
  ('npi_arch','npi_admin','administrator'),('npi_arch','npi_editor','editor'),
  ('npi_forp','npi_outsider','administrator');`)

	t.Cleanup(func() {
		stmts := []string{
			`DELETE FROM document_transfer_jobs WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM document_create_requests WHERE space_id IN (SELECT id FROM spaces WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`UPDATE outbox_events SET processed_at=COALESCE(processed_at,clock_timestamp()) WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp') AND event_type='core.change.v1'`,
			`DELETE FROM outbox_events WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp') AND event_type<>'core.change.v1'`,
			`DELETE FROM core_change_audit WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM asset_content_references WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM snippet_working_copies WHERE snippet_id IN (SELECT id FROM snippets WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM snippet_revisions WHERE snippet_id IN (SELECT id FROM snippets WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM snippets WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM drawing_revisions WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM drawings WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM document_working_copies WHERE document_id IN (SELECT id FROM documents WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM document_variants WHERE document_id IN (SELECT id FROM documents WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM space_nodes WHERE space_id IN (SELECT id FROM spaces WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM documents WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM asset_versions WHERE asset_id IN (SELECT id FROM assets WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM asset_cleanup_candidates WHERE asset_id IN (SELECT id FROM assets WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp'))`,
			`DELETE FROM assets WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM asset_folders WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM spaces WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM project_memberships WHERE project_id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM projects WHERE id IN ('npi_src','npi_dst','npi_arch','npi_forp')`,
			`DELETE FROM organization_memberships WHERE organization_id IN ('npi_org','npi_for')`,
			`DELETE FROM identity_credentials WHERE user_id LIKE 'npi_%'`,
			`DELETE FROM users WHERE id LIKE 'npi_%'`,
			`DELETE FROM organizations WHERE id IN ('npi_org','npi_for')`,
		}
		for _, sql := range stmts {
			_, _ = pool.Exec(context.Background(), sql)
		}
	})

	tokens := map[string]string{}
	for _, uid := range []string{"npi_admin", "npi_editor", "npi_reviewer", "npi_viewer", "npi_outsider"} {
		tok := "npi-tok-" + uid + strings.Repeat("y", 36)
		tokens[uid] = tok
		sum := sha256.Sum256([]byte(tok))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`,
			hex.EncodeToString(sum[:]), uid)
	}

	pngBytes, err := base64.StdEncoding.DecodeString(importTestPNG)
	if err != nil {
		t.Fatal(err)
	}
	coverKey := store.Key("npi/assets/cover.png")
	if err := store.Put(ctx, coverKey, pngBytes, "image/png"); err != nil {
		t.Fatal(err)
	}
	drwSchema := []byte(`{"schemaVersion":1,"elements":[{"id":"box1","type":"rectangle","text":"Flow"}],"edges":[]}`)
	drwSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40"/></svg>`)
	sKey := store.Key("npi/drw/s.json")
	vKey := store.Key("npi/drw/v.svg")
	if err := store.Put(ctx, sKey, drwSchema, "application/json"); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, vKey, drwSVG, "image/svg+xml"); err != nil {
		t.Fatal(err)
	}

	exec(`INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES('npi_af1','npi_src','Icons','af1')`)
	exec(`INSERT INTO assets(id,project_id,name,default_alt_text,folder_id) VALUES('npi_a_cover','npi_src','cover.png','Cover alt','npi_af1')`)
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('npi_a_cover',1,$1,'image/png',$2,$3)`,
		coverKey, int64(len(pngBytes)), transfer.SHA256Hex(pngBytes))
	exec(`INSERT INTO drawings(id,project_id,title,current_version) VALUES('npi_drw1','npi_src','Diag',1)`)
	exec(`INSERT INTO drawing_revisions(drawing_id,version,project_id,schema_object_key,schema_sha256,schema_byte_size,svg_object_key,svg_sha256,svg_byte_size,width_px,height_px,extracted_text)
 VALUES('npi_drw1',1,'npi_src',$1,$2,$3,$4,$5,$6,80,40,'Flow')`,
		sKey, transfer.SHA256Hex(drwSchema), int64(len(drwSchema)),
		vKey, transfer.SHA256Hex(drwSVG), int64(len(drwSVG)))

	snipBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "sn_p1", "content": []any{map[string]any{"type": "text", "text": "Shared Disclaimer"}}},
		},
	})
	exec(`INSERT INTO snippets(id,project_id,name) VALUES('npi_snp1','npi_src','Disclaimer')`)
	exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
 ('npi_snp1',1,'en',$1::jsonb,now(),'npi_admin'),
 ('npi_snp1',1,'fr',$1::jsonb,now(),'npi_admin')`, string(snipBody))

	// Source Space & multi-locale Document (en + fr).
	exec(`INSERT INTO spaces(id,project_id,name,slug,description,default_audience,default_locale,cover_image_asset_id,permission_mode,lifecycle) VALUES
 ('npi_src_space','npi_src','Product Docs','product-docs','Source docs','Customer','en','npi_a_cover','inherit','active'),
 ('npi_dst_space','npi_dst','Product Docs','product-docs','Dest docs','Internal','en',NULL,'inherit','active'),
 ('npi_dst_restr','npi_dst','Restricted Rev Space','restricted-rev','Rev can edit here','Internal','en',NULL,'restricted','active'),
 ('npi_dst_arch','npi_dst','Archived Space','archived-space','','Internal','en',NULL,'inherit','archived')`)
	exec(`INSERT INTO space_role_grants(space_id,user_id,role) VALUES('npi_dst_restr','npi_reviewer','editor')`)
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,labels,slug,metadata_version) VALUES
 ('npi_src_fld','npi_src_space','folder',NULL,1,'Guides','{"en":"Guides","zh-CN":"指南"}'::jsonb,'guides','n1')`)
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
 ('npi_src_doc','npi_src','npi_src_space','d1','welcome'),
 ('npi_dst_doc','npi_dst','npi_dst_space','d2','existing-doc')`)
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
 ('npi_src_doc','npi_src_space','document','npi_src_fld',1,'npi_src_doc','nd1'),
 ('npi_dst_doc','npi_dst_space','document',NULL,1,'npi_dst_doc','nd2')`)

	srcEN, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Welcome EN"}}},
			map[string]any{"type": "image", "id": "img1", "attrs": map[string]any{"assetId": "npi_a_cover", "altText": "cover"}},
			map[string]any{"type": "drawingBlock", "id": "drw1", "attrs": map[string]any{"drawingId": "npi_drw1", "version": 1}},
			map[string]any{"type": "snippetRef", "id": "sr1", "attrs": map[string]any{"snippetId": "npi_snp1", "revision": 1}},
		},
	})
	srcFR, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Bienvenue FR"}}},
			map[string]any{"type": "snippetRef", "id": "sr1", "attrs": map[string]any{"snippetId": "npi_snp1", "revision": 1}},
		},
	})
	dstEN, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p0", "content": []any{map[string]any{"type": "text", "text": "Original Dest EN"}}},
		},
	})
	exec(`INSERT INTO document_variants(document_id,locale) VALUES('npi_src_doc','en'),('npi_src_doc','fr'),('npi_dst_doc','en')`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
 ('npi_src_doc','en','wc_src_en','Welcome EN','Customer',$1::jsonb),
 ('npi_src_doc','fr','wc_src_fr','Bienvenue FR','Customer',$2::jsonb),
 ('npi_dst_doc','en','wc_dst_en','Keep My Title','Internal',$3::jsonb)`, string(srcEN), string(srcFR), string(dstEN))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
 ('npi_dst_doc','en',1,'wc0','Keep My Title','Internal',$1::jsonb)`, string(dstEN))
	exec(`UPDATE document_variants SET approved_revision=1 WHERE document_id='npi_dst_doc' AND locale='en'`)

	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
	defer server.Close()
	client := &http.Client{Timeout: 60 * time.Second}
	sched := worker.NewTransferScheduler(pool, worker.TransferJobConfig{Store: store, Logger: worker.NewLogger("error")})

	type httpRes struct {
		status  int
		body    []byte
		headers http.Header
	}
	doJSON := func(method, path, user, key, body string) httpRes {
		t.Helper()
		var r io.Reader
		if body != "" {
			r = strings.NewReader(body)
		}
		req, err := http.NewRequest(method, server.URL+"/api/v1"+path, r)
		if err != nil {
			t.Fatal(err)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if tok := tokens[user]; tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return httpRes{status: resp.StatusCode, body: data, headers: resp.Header}
	}
	doUpload := func(path, user, key string, fields map[string]string, file []byte, fileName string, extraHeaders map[string]string) httpRes {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		if file != nil {
			p, err := mw.CreateFormFile("file", fileName)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := p.Write(file); err != nil {
				t.Fatal(err)
			}
		}
		for k, v := range fields {
			if err := mw.WriteField(k, v); err != nil {
				t.Fatal(err)
			}
		}
		if err := mw.Close(); err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, server.URL+"/api/v1"+path, &buf)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", mw.FormDataContentType())
		if tok := tokens[user]; tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		for k, v := range extraHeaders {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return httpRes{status: resp.StatusCode, body: data, headers: resp.Header}
	}
	problemCode := func(r httpRes) string {
		var p struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(r.body, &p)
		return p.Code
	}
	capture := func(op string, status int, r httpRes) {
		t.Helper()
		var decoded map[string]any
		if err := json.Unmarshal(r.body, &decoded); err != nil {
			t.Fatalf("capture %s bad json: %s", op, r.body)
		}
		headers := map[string]string{
			"content-type":  r.headers.Get("Content-Type"),
			"cache-control": r.headers.Get("Cache-Control"),
		}
		if et := r.headers.Get("ETag"); et != "" {
			headers["etag"] = et
		}
		encoded, _ := json.Marshal(map[string]any{
			"operationId": op,
			"status":      status,
			"input":       map[string]any{"headers": headers, "body": decoded},
		})
		t.Logf("LIVE_CONTRACT %s", encoded)
	}

	drainJob := func(jobID string) {
		t.Helper()
		for i := 0; i < 20; i++ {
			var status string
			if err := pool.QueryRow(ctx, `SELECT status FROM document_transfer_jobs WHERE id=$1`, jobID).Scan(&status); err != nil {
				t.Fatalf("query job %s status: %v", jobID, err)
			}
			if status == "succeeded" || status == "failed" {
				return
			}
			claimed, err := sched.ProcessOne(ctx)
			if err != nil {
				t.Fatalf("ProcessOne while draining %s: %v", jobID, err)
			}
			if !claimed {
				break
			}
		}
		var finalStatus, errCode, errMsg string
		_ = pool.QueryRow(ctx, `SELECT status, COALESCE(error_code,''), COALESCE(error_message,'') FROM document_transfer_jobs WHERE id=$1`, jobID).Scan(&finalStatus, &errCode, &errMsg)
		if finalStatus != "succeeded" && finalStatus != "failed" {
			t.Fatalf("job %s did not reach terminal status after drain: status=%s code=%s msg=%s", jobID, finalStatus, errCode, errMsg)
		}
	}

	// 1. Export real single-doc .dfpkg and Space .dfpkg from npi_src.
	docExp := doJSON(http.MethodPost, "/documents/npi_src_doc/export", "npi_admin", "", `{"format":"native_package","source":"working_copy","revision":null}`)
	if docExp.status != 200 || docExp.headers.Get("Content-Type") != nativepkg.MIMEType {
		t.Fatalf("export doc dfpkg failed: %d %s", docExp.status, docExp.body)
	}
	docPkgBytes := docExp.body
	docPkgSHA := transfer.SHA256Hex(docPkgBytes)

	spExp := doJSON(http.MethodPost, "/spaces/npi_src_space/export-jobs", "npi_admin", "npi-exp-space-0001",
		`{"format":"native_package","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`)
	if spExp.status != 202 {
		t.Fatalf("export space enqueue failed: %d %s", spExp.status, spExp.body)
	}
	var spExpJob struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(spExp.body, &spExpJob)
	drainJob(spExpJob.JobId)
	spDL := doJSON(http.MethodGet, "/transfer-jobs/"+spExpJob.JobId+"/artifact", "npi_admin", "", "")
	if spDL.status != 200 {
		t.Fatalf("download space dfpkg failed: %d %s", spDL.status, spDL.body)
	}
	spacePkgBytes := spDL.body
	spacePkgSHA := transfer.SHA256Hex(spacePkgBytes)

	// 2. Project-level new-Space import RBAC, archived 409, wrong kind 422, integrity 422, preview 200 + commit 202 + Worker success.
	for _, nonAdmin := range []string{"npi_editor", "npi_reviewer", "npi_viewer"} {
		r := doUpload("/projects/npi_dst/spaces/import/preview", nonAdmin, "npi-rbac-"+nonAdmin+"-01",
			map[string]string{"fileName": "space.dfpkg"}, spacePkgBytes, "space.dfpkg", nil)
		if r.status != 403 {
			t.Fatalf("non-admin %s project space preview = %d %s, want 403", nonAdmin, r.status, r.body)
		}
	}
	if r := doUpload("/projects/npi_dst/spaces/import/preview", "npi_outsider", "npi-outsider-0001",
		map[string]string{"fileName": "space.dfpkg"}, spacePkgBytes, "space.dfpkg", nil); r.status != 404 {
		t.Fatalf("outsider project space preview = %d, want 404", r.status)
	}
	if r := doUpload("/projects/npi_arch/spaces/import/preview", "npi_admin", "npi-arch-prev-0001",
		map[string]string{"fileName": "space.dfpkg"}, spacePkgBytes, "space.dfpkg", nil); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived project space preview = %d %s, want 409 ARCHIVED", r.status, r.body)
	}
	if r := doUpload("/projects/npi_dst/spaces/import/preview", "npi_admin", "npi-wrong-kind-0001",
		map[string]string{"fileName": "doc.dfpkg"}, docPkgBytes, "doc.dfpkg", nil); r.status != 422 || problemCode(r) != "INVALID_PACKAGE_KIND" {
		t.Fatalf("doc pkg on project space preview = %d %s, want 422 INVALID_PACKAGE_KIND", r.status, r.body)
	}
	tampered := append([]byte(nil), spacePkgBytes...)
	tampered[len(tampered)/2] ^= 0xff
	if r := doUpload("/projects/npi_dst/spaces/import/preview", "npi_admin", "npi-tamper-000001",
		map[string]string{"fileName": "bad.dfpkg"}, tampered, "bad.dfpkg", nil); r.status != 422 {
		t.Fatalf("tampered dfpkg = %d %s, want 422", r.status, r.body)
	}

	projPrev := doUpload("/projects/npi_dst/spaces/import/preview", "npi_admin", "npi-proj-prev-0001",
		map[string]string{"fileName": "space.dfpkg", "contentSha256": spacePkgSHA}, spacePkgBytes, "space.dfpkg", nil)
	if projPrev.status != 200 {
		t.Fatalf("project space preview = %d %s", projPrev.status, projPrev.body)
	}
	capture("previewProjectSpaceImport", 200, projPrev)
	var projPrevBody struct {
		PreviewJobId    string `json:"previewJobId"`
		SlugAdjustments []any  `json:"slugAdjustments"`
		MissingSnippets []any  `json:"missingSnippets"`
		SpaceSummary    struct {
			ResolvedSlug string `json:"resolvedSlug"`
		} `json:"spaceSummary"`
	}
	if err := json.Unmarshal(projPrev.body, &projPrevBody); err != nil {
		t.Fatal(err)
	}
	if projPrevBody.PreviewJobId == "" || projPrevBody.SpaceSummary.ResolvedSlug != "product-docs-2" || len(projPrevBody.MissingSnippets) != 1 {
		t.Fatalf("unexpected project space preview: %s", projPrev.body)
	}

	projCommit := doJSON(http.MethodPost, "/projects/npi_dst/spaces/import/commit", "npi_admin", "npi-proj-commit-0001",
		`{"previewJobId":"`+projPrevBody.PreviewJobId+`","name":"Imported Docs","slug":"product-docs"}`)
	if projCommit.status != 202 {
		t.Fatalf("project space commit = %d %s", projCommit.status, projCommit.body)
	}
	capture("commitProjectSpaceImport", 202, projCommit)
	drainJob(projPrevBody.PreviewJobId)
	jobCheck := doJSON(http.MethodGet, "/transfer-jobs/"+projPrevBody.PreviewJobId, "npi_admin", "", "")
	if jobCheck.status != 200 || !strings.Contains(string(jobCheck.body), `"status":"succeeded"`) || !strings.Contains(string(jobCheck.body), `"createdSpaceId"`) {
		t.Fatalf("new space job did not succeed cleanly: %d %s", jobCheck.status, jobCheck.body)
	}

	// 3. Existing Space import: Editor snippet 403 SNIPPET_APPROVAL_FORBIDDEN & inline_expand & single-doc sync 201.
	if r := doUpload("/spaces/npi_dst_arch/import/preview", "npi_admin", "npi-sp-arch-00001",
		map[string]string{"fileName": "doc.dfpkg"}, docPkgBytes, "doc.dfpkg", nil); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived space import preview = %d %s", r.status, r.body)
	}
	if r := doUpload("/spaces/npi_dst_space/import/preview", "npi_viewer", "npi-sp-view-00001",
		map[string]string{"fileName": "doc.dfpkg"}, docPkgBytes, "doc.dfpkg", nil); r.status != 403 {
		t.Fatalf("viewer space import preview = %d", r.status)
	}

	// Reset snippets in a fresh scenario? Use a standalone doc package with a brand-new snippet for Editor 403 check!
	snip2Body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "sn2p", "content": []any{map[string]any{"type": "text", "text": "Editor Restricted Snippet"}}},
		},
	}
	snip2SHA, err := nativepkg.CanonicalJSONSHA256(snip2Body)
	if err != nil {
		t.Fatal(err)
	}
	var snipDocBuf bytes.Buffer
	sw, err := nativepkg.NewStreamWriter(&snipDocBuf, nativepkg.WriterConfig{
		Kind: nativepkg.KindDocument, Scope: nativepkg.ScopeDocument, ContentMode: nativepkg.ContentModeWorkingCopy,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := sw.WriteDocument(nativepkg.DocumentMetadata{OriginalID: "orig_sn_doc"}); err != nil {
		t.Fatal(err)
	}
	if err := sw.WriteVariant("orig_sn_doc", nativepkg.Variant{
		Locale: "en", Title: "Snip Doc EN", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy,
		Body: map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "heading", "id": "sh1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Snip Doc EN"}}},
				map[string]any{"type": "snippetRef", "id": "sr2", "attrs": map[string]any{"snippetId": "orig_snp_new", "revision": 1}},
			},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := sw.WriteVariant("orig_sn_doc", nativepkg.Variant{
		Locale: "fr", Title: "Snip Doc FR", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy,
		Body: map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "heading", "id": "sh1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Snip Doc FR"}}},
				map[string]any{"type": "snippetRef", "id": "sr2", "attrs": map[string]any{"snippetId": "orig_snp_new", "revision": 1}},
			},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := sw.WriteSnippets([]nativepkg.SnippetEntry{{
		OriginalID: "orig_snp_new", Name: "New Restricted Banner", Revision: 1,
		Variants: []nativepkg.SnippetVariant{
			{Locale: "en", BodySHA256: snip2SHA, Body: snip2Body},
			{Locale: "fr", BodySHA256: snip2SHA, Body: snip2Body},
		},
	}}); err != nil {
		t.Fatal(err)
	}
	if _, err := sw.Close(); err != nil {
		t.Fatal(err)
	}
	snipDocBytes := snipDocBuf.Bytes()
	snipDocSHA := transfer.SHA256Hex(snipDocBytes)

	edSpPrev := doUpload("/spaces/npi_dst_space/import/preview", "npi_editor", "npi-sp-ed-prev-0001",
		map[string]string{"fileName": "snip.dfpkg"}, snipDocBytes, "snip.dfpkg", nil)
	if edSpPrev.status != 200 {
		t.Fatalf("editor space native preview = %d %s", edSpPrev.status, edSpPrev.body)
	}
	capture("previewSpaceImport", 200, edSpPrev)
	var edSpPrevBody struct {
		PreviewJobId                string `json:"previewJobId"`
		RequiresReviewerForSnippets bool   `json:"requiresReviewerForSnippets"`
	}
	_ = json.Unmarshal(edSpPrev.body, &edSpPrevBody)
	if !edSpPrevBody.RequiresReviewerForSnippets {
		t.Fatalf("expected requiresReviewerForSnippets=true for editor, got %s", edSpPrev.body)
	}

	// Editor strict commit -> 403 SNIPPET_APPROVAL_FORBIDDEN.
	if r := doUpload("/spaces/npi_dst_space/import/commit", "npi_editor", "npi-sp-ed-strict-01",
		map[string]string{"source": "native_package_preview", "previewJobId": edSpPrevBody.PreviewJobId}, nil, "", nil); r.status != 403 || problemCode(r) != "SNIPPET_APPROVAL_FORBIDDEN" {
		t.Fatalf("editor strict space commit = %d %s, want 403 SNIPPET_APPROVAL_FORBIDDEN", r.status, r.body)
	}
	// Editor inline_expand commit -> 201 ImportedDocument synchronously!
	edSync := doUpload("/spaces/npi_dst_space/import/commit", "npi_editor", "npi-sp-ed-expand-01",
		map[string]string{"source": "native_package_preview", "previewJobId": edSpPrevBody.PreviewJobId, "snippetFallbackMode": "inline_expand"}, nil, "", nil)
	if edSync.status != 201 {
		t.Fatalf("editor inline_expand sync commit = %d %s, want 201", edSync.status, edSync.body)
	}
	capture("commitSpaceImport", 201, edSync)
	// Replay returns exact 201.
	edSyncReplay := doUpload("/spaces/npi_dst_space/import/commit", "npi_editor", "npi-sp-ed-expand-01",
		map[string]string{"source": "native_package_preview", "previewJobId": edSpPrevBody.PreviewJobId, "snippetFallbackMode": "inline_expand"}, nil, "", nil)
	if edSyncReplay.status != 201 {
		t.Fatalf("editor sync commit replay = %d %s, want 201", edSyncReplay.status, edSyncReplay.body)
	}

	// 4. Document overwrite (/documents/{id}/import/preview & /apply):
	//    - Space .dfpkg rejected with 422 INVALID_PACKAGE_KIND
	//    - Missing If-Match 428, stale If-Match 412
	//    - Editor missing snippet -> 403 SNIPPET_APPROVAL_FORBIDDEN
	//    - Reviewer (who has space editor grant on npi_dst_restr -> wait, project reviewer on npi_dst_doc) test Admin multi-locale apply (en overwrite + fr create)!
	if r := doUpload("/documents/npi_dst_doc/import/preview?locale=en", "npi_admin", "npi-doc-spkind-0001",
		map[string]string{"fileName": "space.dfpkg"}, spacePkgBytes, "space.dfpkg", nil); r.status != 422 || problemCode(r) != "INVALID_PACKAGE_KIND" {
		t.Fatalf("space pkg on doc preview = %d %s, want 422 INVALID_PACKAGE_KIND", r.status, r.body)
	}
	docPrev := doUpload("/documents/npi_dst_doc/import/preview?locale=en", "npi_editor", "npi-doc-prev-00001",
		map[string]string{"fileName": "snip.dfpkg"}, snipDocBytes, "snip.dfpkg", nil)
	if docPrev.status != 200 {
		t.Fatalf("doc native preview = %d %s", docPrev.status, docPrev.body)
	}
	capture("previewDocumentImport", 200, docPrev)
	etagVal := docPrev.headers.Get("ETag")
	if etagVal == "" {
		t.Fatalf("doc native preview missing ETag")
	}
	if r := doUpload("/documents/npi_dst_doc/import/apply?locale=en", "npi_editor", "npi-doc-noetag-0001",
		map[string]string{"fileName": "snip.dfpkg", "sourceSha256": snipDocSHA}, snipDocBytes, "snip.dfpkg", nil); r.status != 428 {
		t.Fatalf("missing If-Match = %d, want 428", r.status)
	}
	if r := doUpload("/documents/npi_dst_doc/import/apply?locale=en", "npi_editor", "npi-doc-stale-00001",
		map[string]string{"fileName": "snip.dfpkg", "sourceSha256": snipDocSHA}, snipDocBytes, "snip.dfpkg",
		map[string]string{"If-Match": `"stale-version"`}); r.status != 412 {
		t.Fatalf("stale If-Match = %d %s, want 412", r.status, r.body)
	}
	if r := doUpload("/documents/npi_dst_doc/import/apply?locale=en", "npi_editor", "npi-doc-ed-403-0001",
		map[string]string{"fileName": "snip.dfpkg", "sourceSha256": snipDocSHA, "selectedLocales": "en,fr"}, snipDocBytes, "snip.dfpkg",
		map[string]string{"If-Match": etagVal}); r.status != 403 || problemCode(r) != "SNIPPET_APPROVAL_FORBIDDEN" {
		t.Fatalf("editor doc apply missing snippet = %d %s, want 403 SNIPPET_APPROVAL_FORBIDDEN", r.status, r.body)
	}

	// Admin multi-locale apply creates missing snippet rev 1, overwrites `en` body only (preserving title & approvedRevision=1), and creates `fr` draft!
	adminDocPrev := doUpload("/documents/npi_dst_doc/import/preview?locale=en", "npi_admin", "npi-doc-adm-prev-01",
		map[string]string{"fileName": "snip.dfpkg"}, snipDocBytes, "snip.dfpkg", nil)
	if adminDocPrev.status != 200 {
		t.Fatalf("admin doc native preview = %d %s", adminDocPrev.status, adminDocPrev.body)
	}
	adminETag := adminDocPrev.headers.Get("ETag")
	if adminETag == "" {
		t.Fatalf("admin doc native preview missing ETag")
	}
	adminApply := doUpload("/documents/npi_dst_doc/import/apply?locale=en", "npi_admin", "npi-doc-adm-app-01",
		map[string]string{"fileName": "snip.dfpkg", "sourceSha256": snipDocSHA, "selectedLocales": "en,fr"}, snipDocBytes, "snip.dfpkg",
		map[string]string{"If-Match": adminETag})
	if adminApply.status != 200 {
		t.Fatalf("admin multi-locale doc apply = %d %s", adminApply.status, adminApply.body)
	}
	capture("applyDocumentImport", 200, adminApply)
	if count(`SELECT count(*) FROM document_revisions WHERE document_id='npi_dst_doc'`) != 1 {
		t.Fatalf("doc apply must not create new document_revisions")
	}
	var enTitle string
	var enApproved int
	if err := pool.QueryRow(ctx, `SELECT w.title, v.approved_revision FROM document_working_copies w JOIN document_variants v ON v.document_id=w.document_id AND v.locale=w.locale WHERE w.document_id='npi_dst_doc' AND w.locale='en'`).Scan(&enTitle, &enApproved); err != nil {
		t.Fatal(err)
	}
	if enTitle != "Keep My Title" || enApproved != 1 {
		t.Fatalf("existing en metadata mutated: title=%q approved=%d", enTitle, enApproved)
	}
	if count(`SELECT count(*) FROM document_variants WHERE document_id='npi_dst_doc' AND locale='fr' AND editorial_state='draft'`) != 1 {
		t.Fatalf("expected missing fr variant created in draft state")
	}
	if count(`SELECT count(*) FROM snippets WHERE project_id='npi_dst' AND name='New Restricted Banner'`) != 1 {
		t.Fatalf("expected admin apply to auto-create and approve missing snippet")
	}
	if count(`SELECT count(*) FROM snippet_revisions r JOIN snippets s ON s.id=r.snippet_id WHERE s.project_id='npi_dst' AND s.name='New Restricted Banner' AND r.revision_no=1 AND r.approved_at IS NOT NULL`) != 2 {
		t.Fatalf("expected approved revision 1 for en & fr snippet variants")
	}

	// 5. Project Reviewer with restricted Space editor grant can import a single-doc
	//    package with a missing snippet and auto-create/approve snippet revision 1.
	revSnipBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "rvp", "content": []any{map[string]any{"type": "text", "text": "Reviewer Approved Snippet"}}},
		},
	}
	revSnipSHA, err := nativepkg.CanonicalJSONSHA256(revSnipBody)
	if err != nil {
		t.Fatal(err)
	}
	var revDocBuf bytes.Buffer
	rw, err := nativepkg.NewStreamWriter(&revDocBuf, nativepkg.WriterConfig{
		Kind: nativepkg.KindDocument, Scope: nativepkg.ScopeDocument, ContentMode: nativepkg.ContentModeWorkingCopy,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := rw.WriteDocument(nativepkg.DocumentMetadata{OriginalID: "orig_rv_doc"}); err != nil {
		t.Fatal(err)
	}
	if err := rw.WriteVariant("orig_rv_doc", nativepkg.Variant{
		Locale: "en", Title: "Reviewer Doc", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy,
		Body: map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "heading", "id": "rvh1", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Reviewer Doc"}}},
				map[string]any{"type": "snippetRef", "id": "rvsr1", "attrs": map[string]any{"snippetId": "orig_snp_rev", "revision": 1}},
			},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := rw.WriteSnippets([]nativepkg.SnippetEntry{{
		OriginalID: "orig_snp_rev", Name: "Reviewer Banner", Revision: 1,
		Variants: []nativepkg.SnippetVariant{{Locale: "en", BodySHA256: revSnipSHA, Body: revSnipBody}},
	}}); err != nil {
		t.Fatal(err)
	}
	if _, err := rw.Close(); err != nil {
		t.Fatal(err)
	}
	revDocBytes := revDocBuf.Bytes()
	revPrev := doUpload("/spaces/npi_dst_restr/import/preview", "npi_reviewer", "npi-rev-prev-00001",
		map[string]string{"fileName": "rev.dfpkg"}, revDocBytes, "rev.dfpkg", nil)
	if revPrev.status != 200 {
		t.Fatalf("reviewer restricted space preview = %d %s", revPrev.status, revPrev.body)
	}
	var revPrevBody struct {
		PreviewJobId                string `json:"previewJobId"`
		RequiresReviewerForSnippets bool   `json:"requiresReviewerForSnippets"`
	}
	if err := json.Unmarshal(revPrev.body, &revPrevBody); err != nil {
		t.Fatal(err)
	}
	if revPrevBody.RequiresReviewerForSnippets {
		t.Fatalf("expected requiresReviewerForSnippets=false for reviewer, got %s", revPrev.body)
	}
	revCommit := doUpload("/spaces/npi_dst_restr/import/commit", "npi_reviewer", "npi-rev-commit-0001",
		map[string]string{"source": "native_package_preview", "previewJobId": revPrevBody.PreviewJobId}, nil, "", nil)
	if revCommit.status != 201 {
		t.Fatalf("reviewer restricted space commit = %d %s, want 201", revCommit.status, revCommit.body)
	}
	if count(`SELECT count(*) FROM snippet_revisions r JOIN snippets s ON s.id=r.snippet_id WHERE s.project_id='npi_dst' AND s.name='Reviewer Banner' AND r.revision_no=1 AND r.approved_at IS NOT NULL AND r.approved_by='npi_reviewer'`) != 1 {
		t.Fatalf("expected reviewer commit to auto-create and approve Reviewer Banner rev 1")
	}

	_ = docPkgSHA
}
