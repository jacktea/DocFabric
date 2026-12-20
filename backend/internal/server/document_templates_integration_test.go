package server

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
)

type templateHTTPResult struct {
	status  int
	raw     []byte
	body    map[string]any
	headers http.Header
}

func TestDocumentTemplatesIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + RustFS + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	storeConfig, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatalf("object storage environment: %v", err)
	}
	store := storage.New(storeConfig)
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatalf("object storage bucket: %v", err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var v string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&v); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return v
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return n
	}

	// Seed a Project with active/restricted/archived Spaces and a foreign
	// Project. The image Asset bytes live in the real disposable object store
	// so template export/import carries a real blob.
	assetBytes := []byte("template-asset-bytes")
	assetSHA := transfer.SHA256Hex(assetBytes)
	assetObjectKey := store.Key("template-integration/asset-1")
	if err := store.Put(ctx, assetObjectKey, assetBytes, "image/png"); err != nil {
		t.Fatalf("store asset: %v", err)
	}
	exec(`INSERT INTO organizations(id,name) VALUES('tplo','Template Org'),('tplfo','Foreign Template Org');
 INSERT INTO users(id,display_name) VALUES
  ('tpla','Template Admin'),('tple','Template Editor'),('tplr','Template Reviewer'),('tplv','Template Viewer'),('tplf','Foreign Admin');
 INSERT INTO organization_memberships VALUES
  ('tplo','tpla','administrator'),('tplo','tple','editor'),('tplo','tplr','reviewer'),('tplo','tplv','viewer'),('tplfo','tplf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('tplp','tplo','Template Project','en','tplm1'),('tplarch','tplo','Archived Template Project','en','tplm2'),('tplfp','tplfo','Foreign Template Project','en','tplm3');
 INSERT INTO project_memberships VALUES
  ('tplp','tpla','administrator'),('tplp','tple','editor'),('tplp','tplr','reviewer'),('tplp','tplv','viewer'),
  ('tplarch','tpla','administrator'),('tplfp','tplf','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
  ('tpls','tplp','Main','inherit'),('tpls2','tplp','Second','inherit'),('tplsr','tplp','Restricted','restricted');
 INSERT INTO spaces(id,project_id,name,lifecycle) VALUES
  ('tplsa','tplp','Archived Space','archived'),('tplarchs','tplarch','Archived Project Space','active'),('tplfs','tplfp','Foreign Space','active');
 INSERT INTO assets(id,project_id,name,metadata_version) VALUES('tplasset','tplp','Template Asset','am1');
 UPDATE projects SET lifecycle='archived' WHERE id='tplarch';`)
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES('tplasset',1,$1,'image/png',$2,$3)`,
		assetObjectKey, len(assetBytes), assetSHA)

	tokens := map[string]string{}
	for _, u := range []string{"tpla", "tple", "tplr", "tplv", "tplf"} {
		token := "template-" + u + strings.Repeat("x", 32)
		tokens[u] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), u)
	}
	simpleBody := func(text string) map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{
				"type": "paragraph", "id": "p1",
				"content": []any{map[string]any{"type": "text", "text": text}},
			}},
		}
	}
	bodyJSON := func(body map[string]any) string {
		raw, _ := json.Marshal(body)
		return string(raw)
	}
	sourceBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{
				"type": "heading", "id": "src_h1", "attrs": map[string]any{"level": 1, "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "Source Document"}},
			},
			map[string]any{
				"type": "paragraph", "id": "src_p1",
				"content": []any{
					map[string]any{"type": "text", "text": "See "},
					map[string]any{"type": "text", "text": "readable target", "marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{
							"occurrenceId": "occ_src_readable", "documentId": "tpldoc2", "blockId": "p1",
						}},
					}},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{"type": "text", "text": "hidden target", "marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{
							"occurrenceId": "occ_src_hidden", "documentId": "tplhidden", "blockId": "p1",
						}},
					}},
				},
			},
			map[string]any{
				"type": "table", "id": "src_table",
				"attrs": map[string]any{"borderStyle": "solid", "borderWidth": 2, "borderColor": "#112233", "borderOpacity": 80},
				"content": []any{
					map[string]any{"type": "tableRow", "id": "src_row1", "content": []any{
						map[string]any{"type": "tableHeader", "id": "src_head1", "attrs": map[string]any{"colwidth": []any{120, 240}, "backgroundColor": "#fafafa"}, "content": []any{
							map[string]any{"type": "paragraph", "id": "src_hp1", "content": []any{map[string]any{"type": "text", "text": "Col"}}},
						}},
						map[string]any{"type": "tableCell", "id": "src_cell1", "content": []any{
							map[string]any{"type": "paragraph", "id": "src_cp1", "content": []any{map[string]any{"type": "text", "text": "Val"}}},
						}},
					}},
					map[string]any{"type": "tableRow", "id": "src_row2", "content": []any{
						map[string]any{"type": "tableCell", "id": "src_cell2", "content": []any{
							map[string]any{"type": "paragraph", "id": "src_cp2", "content": []any{map[string]any{"type": "text", "text": "A"}}},
						}},
						map[string]any{"type": "tableCell", "id": "src_cell3", "content": []any{
							map[string]any{"type": "paragraph", "id": "src_cp3", "content": []any{map[string]any{"type": "text", "text": "B"}}},
						}},
					}},
				},
			},
			map[string]any{"type": "image", "id": "src_img", "attrs": map[string]any{"assetId": "tplasset", "altText": "Asset"}},
			map[string]any{"type": "drawingBlock", "id": "src_draw", "attrs": map[string]any{"drawingId": "tpldrw", "version": 1}},
		},
	}
	var templateBody map[string]any
	rawTemplateBody, _ := json.Marshal(sourceBody)
	_ = json.Unmarshal(rawTemplateBody, &templateBody)
	// Templates used for CRUD/create-doc keep only the readable documentLink;
	// the seeded source document retains the hidden link for save-as warnings.
	templateParagraph := templateBody["content"].([]any)[1].(map[string]any)
	hiddenText := templateParagraph["content"].([]any)[3].(map[string]any)
	hiddenText["text"] = "hidden target"
	delete(hiddenText, "marks")
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
  ('tpldoc','tplp','tpls','dv1','source-doc'),('tpldoc2','tplp','tpls','dv2','target-doc'),('tplhidden','tplp','tplsr','dv3','hidden-doc');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
  ('tpldoc','tpls','document',NULL,1,'tpldoc','n1'),
  ('tpldoc2','tpls','document',NULL,2,'tpldoc2','n2'),
  ('tplhidden','tplsr','document',NULL,1,'tplhidden','n3');
 INSERT INTO document_variants(document_id,locale) VALUES('tpldoc','en-US'),('tpldoc2','en-US'),('tplhidden','en-US');`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('tpldoc','en-US','wc-src','Source Document','Internal',$1::jsonb)`, bodyJSON(sourceBody))
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('tpldoc2','en-US','wc-target','Target Document','Internal',$1::jsonb),
  ('tplhidden','en-US','wc-hidden','Hidden Document','Internal',$1::jsonb)`, bodyJSON(simpleBody("Target")))
	t.Cleanup(func() {
		for _, sql := range []string{
			`DELETE FROM outbox_events WHERE project_id IN ('tplp','tplarch')`,
			`DELETE FROM core_change_audit WHERE project_id IN ('tplp','tplarch')`,
			`DELETE FROM asset_content_references WHERE project_id='tplp'`,
			`DELETE FROM drawing_content_references WHERE project_id='tplp'`,
			`DELETE FROM document_templates WHERE project_id IN ('tplp','tplarch')`,
			`DELETE FROM project_editorial_settings WHERE project_id IN ('tplp','tplarch')`,
			`DELETE FROM document_working_copies WHERE document_id IN ('tpldoc','tpldoc2','tplhidden')`,
			`DELETE FROM document_variants WHERE document_id IN ('tpldoc','tpldoc2','tplhidden')`,
			`DELETE FROM space_nodes WHERE space_id IN ('tpls','tpls2','tplsr','tplsa')`,
			`DELETE FROM documents WHERE project_id='tplp'`,
			`DELETE FROM asset_versions WHERE asset_id='tplasset'`,
			`DELETE FROM assets WHERE project_id='tplp'`,
			`DELETE FROM spaces WHERE project_id IN ('tplp','tplarch','tplfp')`,
			`DELETE FROM project_memberships WHERE project_id IN ('tplp','tplarch','tplfp')`,
			`DELETE FROM projects WHERE id IN ('tplp','tplarch','tplfp')`,
			`DELETE FROM identity_credentials WHERE user_id IN ('tpla','tple','tplr','tplv','tplf')`,
			`DELETE FROM organization_memberships WHERE organization_id IN ('tplo','tplfo')`,
			`DELETE FROM users WHERE id IN ('tpla','tple','tplr','tplv','tplf')`,
			`DELETE FROM organizations WHERE id IN ('tplo','tplfo')`,
		} {
			_, _ = pool.Exec(ctx, sql)
		}
	})

	active := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store).WithInlineDocumentLinks(true), store))
	defer active.Close()
	client := &http.Client{Timeout: 30 * time.Second}
	do := func(method, path, user, body string, headers map[string]string) templateHTTPResult {
		t.Helper()
		req, e := http.NewRequest(method, active.URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		out := templateHTTPResult{status: res.StatusCode, raw: raw, headers: res.Header}
		if len(raw) > 0 && (res.StatusCode == 200 || res.StatusCode == 201 || res.StatusCode >= 400) {
			_ = json.Unmarshal(raw, &out.body)
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s missing Cache-Control no-store (%s)", method, path, res.Header.Get("Cache-Control"))
		}
		return out
	}
	want := func(r templateHTTPResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d/%s, got %d: %s", status, code, r.status, r.raw)
		}
	}
	capture := func(operation string, r templateHTTPResult) {
		t.Helper()
		headers := map[string]string{}
		if r.status != 204 {
			headers["content-type"] = r.headers.Get("Content-Type")
		}
		headers["cache-control"] = r.headers.Get("Cache-Control")
		if etag := r.headers.Get("ETag"); etag != "" {
			headers["etag"] = etag
		}
		if disposition := r.headers.Get("Content-Disposition"); disposition != "" {
			headers["content-disposition"] = disposition
		}
		var body any
		if r.status == 204 {
			body = nil
		} else if strings.Contains(r.headers.Get("Content-Type"), "application/json") {
			body = r.body
		} else {
			body = string(r.raw)
		}
		encoded, _ := json.Marshal(map[string]any{
			"operationId": operation, "status": r.status,
			"input": map[string]any{"headers": headers, "body": body},
		})
		t.Logf("LIVE_CONTRACT %s", encoded)
	}
	upload := func(path, user, fileName string, data []byte, fields map[string]string) templateHTTPResult {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		if fileName != "" {
			part, e := mw.CreateFormFile("file", fileName)
			if e != nil {
				t.Fatal(e)
			}
			_, _ = part.Write(data)
			_ = mw.WriteField("fileName", fileName)
		}
		for k, v := range fields {
			_ = mw.WriteField(k, v)
		}
		if e := mw.Close(); e != nil {
			t.Fatal(e)
		}
		req, e := http.NewRequest(http.MethodPost, active.URL+"/api/v1"+path, &buf)
		if e != nil {
			t.Fatal(e)
		}
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+tokens[user])
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		out := templateHTTPResult{status: res.StatusCode, raw: raw, headers: res.Header}
		_ = json.Unmarshal(raw, &out.body)
		return out
	}

	// 1) Built-ins: list/get available to Viewer; PUT/DELETE always read-only.
	listRes := do("GET", "/projects/tplp/document-templates?includeBuiltins=true&scope=all", "tplv", "", nil)
	want(listRes, 200, "")
	if len(listRes.body["items"].([]any)) != 4 {
		t.Fatalf("expected 4 builtin templates, got %s", listRes.raw)
	}
	capture("listDocumentTemplates", listRes)
	getBuiltin := do("GET", "/projects/tplp/document-templates/builtin_prd", "tplv", "", nil)
	want(getBuiltin, 200, "")
	if getBuiltin.headers.Get("ETag") == "" || getBuiltin.body["source"] != "builtin" || getBuiltin.body["body"] == nil {
		t.Fatalf("builtin get missing fields: %s", getBuiltin.raw)
	}
	capture("getDocumentTemplate", getBuiltin)
	for _, spec := range []struct{ method, body string }{
		{"PUT", `{"name":"x","description":"","category":"custom","locale":"en","defaultAudience":"Internal","titlePattern":"","body":{"schema":"kdoc","version":1,"type":"document","content":[]}}`},
		{"DELETE", ""},
	} {
		r := do(spec.method, "/projects/tplp/document-templates/builtin_prd", "tpla", spec.body, nil)
		want(r, 409, "BUILTIN_TEMPLATE_READ_ONLY")
	}

	// 2) Create custom template: Viewer denied, archived scope denied,
	//    duplicate case-insensitive name conflicts; Editor writes.
	createBody := func(name string, spaceID any) string {
		payload := map[string]any{
			"name": name, "description": "Release readiness checklist", "category": "release_notes",
			"locale": "en-US", "defaultAudience": "Internal", "titlePattern": "Release — {title}",
			"body": templateBody,
		}
		if spaceID != nil {
			payload["spaceId"] = spaceID
		}
		raw, _ := json.Marshal(payload)
		return string(raw)
	}
	want(do("POST", "/projects/tplp/document-templates", "tplv", createBody("Viewer Template", nil), nil), 403, "FORBIDDEN")
	want(do("POST", "/projects/tplarch/document-templates", "tpla", createBody("Archived Project Template", nil), nil), 409, "ARCHIVED")
	want(do("POST", "/projects/tplp/document-templates", "tpla", createBody("Archived Space Template", "tplsa"), nil), 409, "ARCHIVED")
	created := do("POST", "/projects/tplp/document-templates", "tple", createBody("Release Checklist", nil), nil)
	want(created, 201, "")
	templateID := created.body["templateId"].(string)
	if !strings.HasPrefix(templateID, "tpl_") || created.headers.Get("ETag") == "" {
		t.Fatalf("bad created template: %s", created.raw)
	}
	capture("createDocumentTemplate", created)
	want(do("POST", "/projects/tplp/document-templates", "tple", createBody("release checklist", nil), nil), 409, "TEMPLATE_NAME_CONFLICT")
	// Template reference triggers track asset and drawing references.
	if got := count(`SELECT count(*) FROM asset_content_references WHERE project_id='tplp' AND asset_id='tplasset' AND source_kind='document_templates' AND source_id LIKE '%` + templateID + `%'`); got != 1 {
		t.Fatalf("template asset reference count = %d, want 1", got)
	}
	if got := count(`SELECT count(*) FROM drawing_content_references WHERE project_id='tplp' AND drawing_id='tpldrw' AND source_kind='document_templates' AND source_id LIKE '%` + templateID + `%'`); got != 1 {
		t.Fatalf("template drawing reference count = %d, want 1", got)
	}
	// Space template in restricted Space is visible to admin but masked for viewer.
	restricted := do("POST", "/projects/tplp/document-templates", "tpla", createBody("Restricted Space Template", "tplsr"), nil)
	want(restricted, 201, "")
	restrictedID := restricted.body["templateId"].(string)
	if restricted.body["source"] != "space" {
		t.Fatalf("space template source = %v", restricted.body["source"])
	}
	want(do("GET", "/projects/tplp/document-templates/"+restrictedID, "tplv", "", nil), 404, "NOT_FOUND")
	want(do("GET", "/projects/tplp/document-templates/"+restrictedID+"/export", "tplv", "", nil), 404, "NOT_FOUND")
	visibleList := do("GET", "/projects/tplp/document-templates?scope=all", "tplv", "", nil)
	want(visibleList, 200, "")
	for _, raw := range visibleList.body["items"].([]any) {
		if raw.(map[string]any)["templateId"] == restrictedID {
			t.Fatalf("unauthorized space template leaked in list")
		}
	}
	// Keyset pagination and filter digest protection.
	page1 := do("GET", "/projects/tplp/document-templates?includeBuiltins=true&limit=2", "tplv", "", nil)
	want(page1, 200, "")
	cursor, _ := page1.body["nextCursor"].(string)
	if cursor == "" {
		t.Fatalf("expected nextCursor: %s", page1.raw)
	}
	page2 := do("GET", "/projects/tplp/document-templates?includeBuiltins=true&limit=2&cursor="+cursor, "tplv", "", nil)
	want(page2, 200, "")
	if len(page2.body["items"].([]any)) != 2 {
		t.Fatalf("page2 items = %s", page2.raw)
	}
	want(do("GET", "/projects/tplp/document-templates?includeBuiltins=true&limit=2&cursor="+cursor+"x", "tplv", "", nil), 400, "INVALID_CURSOR")
	want(do("GET", "/projects/tplp/document-templates?includeBuiltins=true&limit=3&cursor="+cursor, "tplv", "", nil), 400, "INVALID_CURSOR")

	// 3) Conditional GET 304 (ADR-074) for both custom and built-in templates.
	builtinDetail := do("GET", "/projects/tplp/document-templates/builtin_prd", "tplv", "", nil)
	want(builtinDetail, 200, "")
	builtinETag := builtinDetail.headers.Get("ETag")
	builtin304 := do("GET", "/projects/tplp/document-templates/builtin_prd", "tplv", "", map[string]string{"If-None-Match": builtinETag})
	if builtin304.status != 304 || len(builtin304.raw) != 0 || builtin304.headers.Get("ETag") != builtinETag {
		t.Fatalf("builtin conditional GET wrong: %d etag=%q body=%q", builtin304.status, builtin304.headers.Get("ETag"), builtin304.raw)
	}
	customDetail := do("GET", "/projects/tplp/document-templates/"+templateID, "tplv", "", nil)
	want(customDetail, 200, "")
	customETag := customDetail.headers.Get("ETag")
	custom304 := do("GET", "/projects/tplp/document-templates/"+templateID, "tplv", "", map[string]string{"If-None-Match": customETag})
	if custom304.status != 304 || len(custom304.raw) != 0 || custom304.headers.Get("ETag") != customETag {
		t.Fatalf("custom conditional GET wrong: %d etag=%q body=%q", custom304.status, custom304.headers.Get("ETag"), custom304.raw)
	}
	want(do("GET", "/projects/tplp/document-templates/"+templateID, "tplv", "", map[string]string{"If-None-Match": "W/" + customETag}), 200, "")
	want(do("GET", "/projects/tplp/document-templates/"+templateID, "tplv", "", map[string]string{"If-None-Match": `"other"`}), 200, "")
	restrictedAdmin := do("GET", "/projects/tplp/document-templates/"+restrictedID, "tpla", "", nil)
	want(restrictedAdmin, 200, "")
	want(do("GET", "/projects/tplp/document-templates/"+restrictedID, "tplv", "", map[string]string{"If-None-Match": restrictedAdmin.headers.Get("ETag")}), 404, "NOT_FOUND")

	// Multi-page Keyset pagination with distinct updated_at timestamps (DESC order).
	// Use a dedicated temporary oldest template so templateID's original ETag stays intact.
	pg1 := do("POST", "/projects/tplp/document-templates", "tple", createBody("Page Order A", nil), nil)
	want(pg1, 201, "")
	pg2 := do("POST", "/projects/tplp/document-templates", "tple", createBody("Page Order B", nil), nil)
	want(pg2, 201, "")
	pg3 := do("POST", "/projects/tplp/document-templates", "tple", createBody("Page Order C", nil), nil)
	want(pg3, 201, "")
	pg4 := do("POST", "/projects/tplp/document-templates", "tple", createBody("Page Order D", nil), nil)
	want(pg4, 201, "")
	pg1ID := pg1.body["templateId"].(string)
	pg2ID := pg2.body["templateId"].(string)
	pg3ID := pg3.body["templateId"].(string)
	pg4ID := pg4.body["templateId"].(string)
	exec(`UPDATE document_templates SET updated_at='2099-01-01T00:00:03Z' WHERE id=$1`, pg1ID)
	exec(`UPDATE document_templates SET updated_at='2099-01-01T00:00:02Z' WHERE id=$1`, pg2ID)
	exec(`UPDATE document_templates SET updated_at='2099-01-01T00:00:01Z' WHERE id=$1`, pg3ID)
	exec(`UPDATE document_templates SET updated_at='2020-01-01T00:00:00Z' WHERE id=$1`, pg4ID)
	collectAllPages := func(includeBuiltins bool, limit int) ([]string, int) {
		t.Helper()
		seen := map[string]bool{}
		var out []string
		cursor := ""
		total := -1
		for pages := 0; pages < 20; pages++ {
			path := fmt.Sprintf("/projects/tplp/document-templates?includeBuiltins=%t&limit=%d", includeBuiltins, limit)
			if cursor != "" {
				path += "&cursor=" + url.QueryEscape(cursor)
			}
			resp := do("GET", path, "tplv", "", nil)
			want(resp, 200, "")
			if total == -1 && resp.body["total"] != nil {
				total = int(resp.body["total"].(float64))
			}
			for _, raw := range resp.body["items"].([]any) {
				id := raw.(map[string]any)["templateId"].(string)
				if seen[id] {
					t.Fatalf("duplicate templateId %s across pages (includeBuiltins=%t limit=%d)", id, includeBuiltins, limit)
				}
				seen[id] = true
				out = append(out, id)
			}
			next, _ := resp.body["nextCursor"].(string)
			if next == "" {
				return out, total
			}
			cursor = next
		}
		t.Fatalf("pagination did not terminate (includeBuiltins=%t limit=%d)", includeBuiltins, limit)
		return nil, total
	}
	for _, includeBuiltins := range []bool{false, true} {
		for _, limit := range []int{1, 2} {
			gotIDs, total := collectAllPages(includeBuiltins, limit)
			if len(gotIDs) != total {
				t.Fatalf("paginated count=%d != total=%d (includeBuiltins=%t limit=%d): %v", len(gotIDs), total, includeBuiltins, limit, gotIDs)
			}
			wantCount := 5 // pg1, pg2, pg3, pg4, templateID
			if includeBuiltins {
				wantCount += 4
			}
			if len(gotIDs) != wantCount {
				t.Fatalf("got %d templates, want %d (includeBuiltins=%t limit=%d): %v", len(gotIDs), wantCount, includeBuiltins, limit, gotIDs)
			}
			if gotIDs[0] != pg1ID || gotIDs[1] != pg2ID || gotIDs[2] != pg3ID {
				t.Fatalf("DESC timestamp ordering broken (includeBuiltins=%t limit=%d): %v", includeBuiltins, limit, gotIDs)
			}
			if gotIDs[len(gotIDs)-1] != pg4ID {
				t.Fatalf("oldest custom template not last (includeBuiltins=%t limit=%d): %v", includeBuiltins, limit, gotIDs)
			}
			if !slices.Contains(gotIDs, templateID) {
				t.Fatalf("original custom template %s missing from pagination (includeBuiltins=%t limit=%d): %v", templateID, includeBuiltins, limit, gotIDs)
			}
		}
	}
	// Clean up temporary pagination templates so later assertions stay isolated.
	for _, extraID := range []string{pg1ID, pg2ID, pg3ID, pg4ID} {
		exec(`DELETE FROM document_templates WHERE id=$1`, extraID)
	}

	// 4) Update with strong If-Match, conflict and archive rules.
	replaceBody := map[string]any{
		"name": "Release Checklist v2", "description": "Updated", "category": "release_notes",
		"locale": "en-US", "defaultAudience": "Internal", "titlePattern": "Release — {title}", "body": templateBody,
	}
	replaceRaw, _ := json.Marshal(replaceBody)
	want(do("PUT", "/projects/tplp/document-templates/"+templateID, "tplv", string(replaceRaw), map[string]string{"If-Match": created.headers.Get("ETag")}), 403, "FORBIDDEN")
	want(do("PUT", "/projects/tplp/document-templates/"+templateID, "tple", string(replaceRaw), nil), 428, "PRECONDITION_REQUIRED")
	want(do("PUT", "/projects/tplp/document-templates/"+templateID, "tple", string(replaceRaw), map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
	updated := do("PUT", "/projects/tplp/document-templates/"+templateID, "tple", string(replaceRaw), map[string]string{"If-Match": created.headers.Get("ETag")})
	want(updated, 200, "")
	if updated.headers.Get("ETag") == created.headers.Get("ETag") || updated.body["name"] != "Release Checklist v2" {
		t.Fatalf("update response wrong: %s", updated.raw)
	}
	capture("updateDocumentTemplate", updated)
	// Rename to an existing name conflicts.
	conflictBody := map[string]any{
		"name": "Restricted Space Template", "description": "x", "category": "custom",
		"locale": "en-US", "defaultAudience": "Internal", "titlePattern": "", "body": simpleBody("x"),
	}
	conflictRaw, _ := json.Marshal(conflictBody)
	secondSpace := do("POST", "/projects/tplp/document-templates", "tple", createBody("Project Second Template", nil), nil)
	want(secondSpace, 201, "")
	secondID := secondSpace.body["templateId"].(string)
	conflictBody["name"] = "Project Second Template"
	conflictRaw, _ = json.Marshal(conflictBody)
	want(do("PUT", "/projects/tplp/document-templates/"+templateID, "tple", string(conflictRaw), map[string]string{"If-Match": updated.headers.Get("ETag")}), 409, "TEMPLATE_NAME_CONFLICT")

	// 4) Create draft Documents from template: regenerated IDs, idempotent replay,
	//    only draft WorkingCopy, no Revision.
	createDocBody := map[string]any{"targetSpaceId": "tpls2", "title": "Generated Doc", "audience": "Internal"}
	createDocRaw, _ := json.Marshal(createDocBody)
	idemHeaders := map[string]string{"Idempotency-Key": "template-create-key-0001"}
	createdDoc := do("POST", "/projects/tplp/document-templates/"+templateID+"/create-document", "tple", string(createDocRaw), idemHeaders)
	want(createdDoc, 201, "")
	docID := createdDoc.body["documentId"].(string)
	capture("createDocumentFromTemplate", createdDoc)
	replayDoc := do("POST", "/projects/tplp/document-templates/"+templateID+"/create-document", "tple", string(createDocRaw), idemHeaders)
	want(replayDoc, 201, "")
	if replayDoc.body["documentId"] != docID {
		t.Fatalf("replay created a second document: %s", replayDoc.raw)
	}
	want(do("POST", "/projects/tplp/document-templates/"+templateID+"/create-document", "tple", string(createDocRaw), map[string]string{"Idempotency-Key": "template-create-key-0002"}), 201, "")
	// Different template with the same key reuses the key -> 409.
	reused := do("POST", "/projects/tplp/document-templates/"+secondID+"/create-document", "tple", string(createDocRaw), idemHeaders)
	want(reused, 409, "IDEMPOTENCY_KEY_REUSED")
	draft := do("GET", "/documents/"+docID+"/draft?locale=en-US", "tple", "", nil)
	want(draft, 200, "")
	draftBody := draft.body["body"].(map[string]any)
	firstBlock := draftBody["content"].([]any)[0].(map[string]any)
	if firstBlock["id"] == "src_h1" {
		t.Fatalf("create-from-template did not regenerate blockId: %s", draft.raw)
	}
	if count("SELECT count(*) FROM document_revisions WHERE document_id=$1", docID) != 0 {
		t.Fatalf("create-from-template must not create a Revision")
	}

	// 5) Save as template: degrades unreadable documentLink to plain text with
	//    warnings, regenerates block/occurrence IDs, preserves references after
	//    source document removal.
	saveAsRaw, _ := json.Marshal(map[string]any{
		"name": "Saved Source Template", "description": "Saved from document", "category": "custom",
		"locale": "en-US", "defaultAudience": "Internal", "titlePattern": "Saved — {title}",
	})
	saved := do("POST", "/documents/tpldoc/save-as-template", "tple", string(saveAsRaw), nil)
	want(saved, 201, "")
	savedID := saved.body["templateId"].(string)
	warnings, _ := saved.body["warnings"].([]any)
	if len(warnings) != 1 || warnings[0].(map[string]any)["code"] != "document_link_unavailable" {
		t.Fatalf("save-as warnings = %s", saved.raw)
	}
	savedBody := saved.body["body"].(map[string]any)
	first := savedBody["content"].([]any)[0].(map[string]any)
	if first["id"] == "src_h1" {
		t.Fatalf("save-as did not regenerate blockId")
	}
	if !strings.Contains(string(saved.raw), "readable target") || strings.Contains(string(saved.raw), "occ_src_readable") {
		t.Fatalf("save-as did not strip/regenerate documentLink occurrence: %s", saved.raw)
	}
	if count(`SELECT count(*) FROM asset_content_references WHERE project_id='tplp' AND asset_id='tplasset' AND source_kind='document_templates' AND source_id LIKE '%`+savedID+`%'`) != 1 {
		t.Fatalf("saved template asset reference missing")
	}
	if count(`SELECT count(*) FROM drawing_content_references WHERE project_id='tplp' AND drawing_id='tpldrw' AND source_kind='document_templates' AND source_id LIKE '%`+savedID+`%'`) != 1 {
		t.Fatalf("saved template drawing reference missing")
	}
	exec(`UPDATE documents SET deleted_at=clock_timestamp(), deleted_by='tpla' WHERE id='tpldoc'`)
	if count(`SELECT count(*) FROM asset_content_references WHERE project_id='tplp' AND asset_id='tplasset' AND source_kind='document_templates' AND source_id LIKE '%`+savedID+`%'`) != 1 ||
		count(`SELECT count(*) FROM drawing_content_references WHERE project_id='tplp' AND drawing_id='tpldrw' AND source_kind='document_templates' AND source_id LIKE '%`+savedID+`%'`) != 1 {
		t.Fatalf("template references lost after source document deletion")
	}
	capture("saveDocumentAsTemplate", saved)

	// 6) Export .dfpkg with templateMeta and import into the same Project under
	//    a new name; verify metadata, nested table attrs and blob round-trip.
	exported := do("GET", "/projects/tplp/document-templates/"+savedID+"/export", "tplv", "", nil)
	if exported.status != 200 || exported.headers.Get("Content-Type") != nativepkg.MIMEType ||
		exported.headers.Get("Content-Disposition") == "" {
		t.Fatalf("export failed: %d %s", exported.status, exported.raw)
	}
	capture("exportDocumentTemplatePackage", exported)
	arch, err := nativepkg.OpenArchiveBytes(exported.raw, nil)
	if err != nil {
		t.Fatalf("exported package invalid: %v", err)
	}
	if arch.Manifest.TemplateMeta == nil || arch.Manifest.TemplateMeta.Name != "Saved Source Template" ||
		arch.Manifest.TemplateMeta.TitlePattern != "Saved — {title}" || arch.Manifest.FormatVersion != 1 {
		t.Fatalf("exported templateMeta = %+v", arch.Manifest.TemplateMeta)
	}
	imported := upload("/projects/tplp/document-templates/import", "tple", "template.dfpkg", exported.raw, map[string]string{
		"name": "Imported Source Template", "description": "Imported desc",
	})
	want(imported, 201, "")
	importedID := imported.body["templateId"].(string)
	if imported.body["category"] != "custom" || imported.body["description"] != "Imported desc" || imported.body["titlePattern"] != "Saved — {title}" {
		t.Fatalf("import metadata mismatch: %s", imported.raw)
	}
	importedBody := imported.body["body"].(map[string]any)
	// Table attrs/colwidth must survive the .dfpkg round-trip.
	foundTable := false
	for _, raw := range importedBody["content"].([]any) {
		block := raw.(map[string]any)
		if block["type"] == "table" {
			attrs := block["attrs"].(map[string]any)
			if attrs["borderColor"] != "#112233" || attrs["borderWidth"].(float64) != 2 {
				t.Fatalf("table attrs lost: %v", attrs)
			}
			foundTable = true
		}
	}
	if !foundTable {
		t.Fatalf("imported body missing table")
	}
	if count(`SELECT count(*) FROM asset_content_references WHERE project_id='tplp' AND asset_id='tplasset' AND source_kind='document_templates' AND source_id LIKE '%`+importedID+`%'`) != 1 {
		t.Fatalf("imported template asset reference missing")
	}
	capture("importDocumentTemplatePackage", imported)

	// 7) Multi-locale package requires explicit locale; missing snippet is
	//    rejected for Editor unless inlineMissingSnippets=true expands it.
	multiInput := nativepkg.PackageInput{
		Config: nativepkg.WriterConfig{Kind: nativepkg.KindDocument, Scope: nativepkg.ScopeDocument, ContentMode: nativepkg.ContentModeWorkingCopy},
		Documents: []nativepkg.DocumentBundle{{
			Document: nativepkg.DocumentMetadata{OriginalID: "tpl_multi"},
			Variants: []nativepkg.Variant{
				{Locale: "en-US", Title: "Multi EN", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: simpleBody("EN")},
				{Locale: "zh-CN", Title: "Multi ZH", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: simpleBody("ZH")},
			},
		}},
	}
	var multiBuf bytes.Buffer
	if _, err := nativepkg.WritePackage(&multiBuf, multiInput); err != nil {
		t.Fatal(err)
	}
	want(upload("/projects/tplp/document-templates/import", "tple", "multi.dfpkg", multiBuf.Bytes(), map[string]string{"name": "Multi Missing Locale"}), 422, "VALIDATION_FAILED")
	multiImported := upload("/projects/tplp/document-templates/import", "tple", "multi.dfpkg", multiBuf.Bytes(), map[string]string{"name": "Multi With Locale", "locale": "zh-cn"})
	want(multiImported, 201, "")
	if multiImported.body["locale"] != "zh-CN" {
		t.Fatalf("multi-locale import locale = %v", multiImported.body["locale"])
	}
	snippetBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{
			"type": "snippetRef", "id": "snip_block",
			"attrs": map[string]any{"snippetId": "snp_missing", "revision": 1},
		}},
	}
	snippetSHA, _ := nativepkg.CanonicalJSONSHA256(simpleBody("Snippet body"))
	snippetInput := nativepkg.PackageInput{
		Config: nativepkg.WriterConfig{Kind: nativepkg.KindDocument, Scope: nativepkg.ScopeDocument, ContentMode: nativepkg.ContentModeWorkingCopy},
		Documents: []nativepkg.DocumentBundle{{
			Document: nativepkg.DocumentMetadata{OriginalID: "tpl_snippet"},
			Variants: []nativepkg.Variant{{Locale: "en-US", Title: "Snippet Template", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: snippetBody}},
		}},
		Snippets: []nativepkg.SnippetEntry{{
			OriginalID: "snp_missing", Name: "Missing Snippet", Revision: 1,
			Variants: []nativepkg.SnippetVariant{{Locale: "en-US", BodySHA256: snippetSHA, Body: simpleBody("Snippet body")}},
		}},
	}
	var snippetBuf bytes.Buffer
	if _, err := nativepkg.WritePackage(&snippetBuf, snippetInput); err != nil {
		t.Fatal(err)
	}
	want(upload("/projects/tplp/document-templates/import", "tple", "snippet.dfpkg", snippetBuf.Bytes(), map[string]string{"name": "Editor Snippet Rejected"}), 422, "VALIDATION_FAILED")
	inlined := upload("/projects/tplp/document-templates/import", "tple", "snippet.dfpkg", snippetBuf.Bytes(), map[string]string{
		"name": "Editor Snippet Inlined", "inlineMissingSnippets": "true",
	})
	want(inlined, 201, "")
	inlinedWarnings, _ := inlined.body["warnings"].([]any)
	if len(inlinedWarnings) == 0 || inlinedWarnings[0].(map[string]any)["code"] != "missing_snippet_inlined" {
		t.Fatalf("inline warning missing: %s", inlined.raw)
	}
	// Reviewer can auto-approve the missing Snippet instead of inlining.
	reviewerImport := upload("/projects/tplp/document-templates/import", "tplr", "snippet.dfpkg", snippetBuf.Bytes(), map[string]string{"name": "Reviewer Snippet Approved"})
	want(reviewerImport, 201, "")

	// 8) Tampered package SHA-256 is rejected as a whole (no template row).
	tampered := tamperZipEntry(t, exported.raw, "documents/"+savedID+"/variants/en-US.json")
	tamperRes := upload("/projects/tplp/document-templates/import", "tple", "tampered.dfpkg", tampered, map[string]string{"name": "Tampered Import"})
	want(tamperRes, 422, "PACKAGE_INTEGRITY_FAILED")
	if count("SELECT count(*) FROM document_templates WHERE project_id='tplp' AND name='Tampered Import'") != 0 {
		t.Fatalf("tampered import created a template")
	}

	// 9) Delete custom template: Viewer forbidden, archive denied, strong If-Match
	//    (428/412), creator/Administrator succeeds with 204; built-in stays read-only.
	want(do("DELETE", "/projects/tplp/document-templates/"+secondID, "tplv", "", map[string]string{"If-Match": secondSpace.headers.Get("ETag")}), 403, "FORBIDDEN")
	want(do("DELETE", "/projects/tplp/document-templates/"+secondID, "tple", "", nil), 428, "PRECONDITION_REQUIRED")
	want(do("DELETE", "/projects/tplp/document-templates/"+secondID, "tple", "", map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
	deleted := do("DELETE", "/projects/tplp/document-templates/"+secondID, "tple", "", map[string]string{"If-Match": secondSpace.headers.Get("ETag")})
	want(deleted, 204, "")
	capture("deleteDocumentTemplate", deleted)
	want(do("GET", "/projects/tplp/document-templates/"+secondID, "tple", "", nil), 404, "NOT_FOUND")
	// Archived project/space writes return 409 ARCHIVED even with valid tags.
	archivedCustom := do("POST", "/projects/tplarch/document-templates", "tpla", createBody("Archived Project Existing", nil), nil)
	want(archivedCustom, 409, "ARCHIVED")
	spaceArchivedTemplate := do("POST", "/projects/tplp/document-templates", "tpla", createBody("Archived Space Existing", "tplsa"), nil)
	want(spaceArchivedTemplate, 409, "ARCHIVED")
	// Archive enforcement on saved template scope.
	exec(`UPDATE spaces SET lifecycle='archived' WHERE id='tpls2'`)
	want(do("POST", "/projects/tplp/document-templates/"+templateID+"/create-document", "tple", `{"targetSpaceId":"tpls2","title":"Denied"}`, map[string]string{"Idempotency-Key": "template-create-key-0003"}), 409, "ARCHIVED")
	exec(`UPDATE spaces SET lifecycle='active' WHERE id='tpls2'`)

	// 10) Event and audit invariants for template mutations.
	if got := scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='tplp' AND operation IN ('document-template-create','document-template-update','document-template-delete')`); got == "0" {
		t.Fatalf("template audit events were not emitted")
	}
	if got := scalar(`SELECT count(*)::text FROM asset_content_references WHERE project_id='tplp' AND source_kind='document_templates' AND source_id LIKE '%` + templateID + `%'`); got != "1" {
		t.Fatalf("asset reference tracking count = %s", got)
	}

	// 11) Project-level custom document template categories CRUD, conflict,
	// conditional GET, built-in read-only, delete reset and .dfpkg round-trip.
	catList := do("GET", "/projects/tplp/document-template-categories", "tplv", "", nil)
	want(catList, 200, "")
	capture("listDocumentTemplateCategories", catList)
	catItems := catList.body["items"].([]any)
	firstCat := catItems[0].(map[string]any)
	if len(catItems) < 5 || firstCat["categoryId"] != "prd" || firstCat["source"] != "builtin" {
		t.Fatalf("unexpected initial category list: %s", catList.raw)
	}
	// Viewer cannot create category.
	want(do("POST", "/projects/tplp/document-template-categories", "tplv", `{"name":"Viewer Cat"}`, nil), 403, "FORBIDDEN")
	// Archived project cannot create category.
	want(do("POST", "/projects/tplarch/document-template-categories", "tpla", `{"name":"Arch Cat"}`, nil), 409, "ARCHIVED")
	// Reserved built-in name conflict.
	want(do("POST", "/projects/tplp/document-template-categories", "tple", `{"name":"prd"}`, nil), 409, "TEMPLATE_CATEGORY_NAME_CONFLICT")
	want(do("POST", "/projects/tplp/document-template-categories", "tple", `{"name":"故障复盘"}`, nil), 409, "TEMPLATE_CATEGORY_NAME_CONFLICT")
	// Built-in category is read-only.
	want(do("PUT", "/projects/tplp/document-template-categories/prd", "tple", `{"name":"PRD2"}`, map[string]string{"If-Match": `"stale"`}), 409, "BUILTIN_TEMPLATE_CATEGORY_READ_ONLY")
	want(do("DELETE", "/projects/tplp/document-template-categories/prd", "tple", "", map[string]string{"If-Match": `"stale"`}), 409, "BUILTIN_TEMPLATE_CATEGORY_READ_ONLY")
	// Create custom category and check duplicate conflict.
	createdCat := do("POST", "/projects/tplp/document-template-categories", "tple", `{"name":"设计评审","sortOrder":20}`, nil)
	want(createdCat, 201, "")
	capture("createDocumentTemplateCategory", createdCat)
	catID := createdCat.body["categoryId"].(string)
	catETag := createdCat.headers.Get("ETag")
	if !strings.HasPrefix(catID, "tcat_") || createdCat.body["source"] != "project" || catETag == "" {
		t.Fatalf("unexpected created category: %s etag=%q", createdCat.raw, catETag)
	}
	want(do("POST", "/projects/tplp/document-template-categories", "tple", `{"name":"设计评审"}`, nil), 409, "TEMPLATE_CATEGORY_NAME_CONFLICT")
	// Conditional GET 304.
	catGet304 := do("GET", "/projects/tplp/document-template-categories/"+catID, "tplv", "", map[string]string{"If-None-Match": catETag})
	if catGet304.status != 304 {
		t.Fatalf("expected 304 for matching category ETag, got %d", catGet304.status)
	}
	capture("getDocumentTemplateCategory", do("GET", "/projects/tplp/document-template-categories/"+catID, "tplv", "", nil))
	// Update requires strong If-Match.
	want(do("PUT", "/projects/tplp/document-template-categories/"+catID, "tple", `{"name":"架构评审"}`, nil), 428, "PRECONDITION_REQUIRED")
	want(do("PUT", "/projects/tplp/document-template-categories/"+catID, "tple", `{"name":"架构评审"}`, map[string]string{"If-Match": `"badetag"`}), 412, "RESOURCE_CONFLICT")
	updatedCat := do("PUT", "/projects/tplp/document-template-categories/"+catID, "tple", `{"name":"架构评审","sortOrder":25}`, map[string]string{"If-Match": catETag})
	want(updatedCat, 200, "")
	capture("updateDocumentTemplateCategory", updatedCat)
	catETag2 := updatedCat.headers.Get("ETag")
	// Create template with custom category, reject unknown category.
	badCatBody := strings.Replace(createBody("Bad Cat Tpl", nil), `"category":"release_notes"`, `"category":"tcat_missing"`, 1)
	want(do("POST", "/projects/tplp/document-templates", "tple", badCatBody, nil), 422, "VALIDATION_FAILED")
	customCatTplBody := strings.Replace(createBody("Custom Cat Tpl", nil), `"category":"release_notes"`, `"category":"`+catID+`"`, 1)
	createdCatTpl := do("POST", "/projects/tplp/document-templates", "tple", customCatTplBody, nil)
	want(createdCatTpl, 201, "")
	catTplID := createdCatTpl.body["templateId"].(string)
	if createdCatTpl.body["category"] != catID || createdCatTpl.body["categoryName"] != "架构评审" {
		t.Fatalf("unexpected custom category template DTO: %s", createdCatTpl.raw)
	}
	// Filter list by custom category.
	filteredByCat := do("GET", "/projects/tplp/document-templates?category="+catID+"&includeBuiltins=false", "tplv", "", nil)
	want(filteredByCat, 200, "")
	if !strings.Contains(string(filteredByCat.raw), catTplID) || !strings.Contains(string(filteredByCat.raw), "架构评审") {
		t.Fatalf("expected template filtered by custom category: %s", filteredByCat.raw)
	}
	// Export & import preserves custom category matched by name.
	exportedCustomCat := do("GET", "/projects/tplp/document-templates/"+catTplID+"/export", "tplv", "", nil)
	want(exportedCustomCat, 200, "")
	importedCustomCat := upload("/projects/tplp/document-templates/import", "tple", "custom-cat.dfpkg", exportedCustomCat.raw, map[string]string{
		"name": "Imported Custom Cat Tpl",
	})
	want(importedCustomCat, 201, "")
	if importedCustomCat.body["category"] != catID {
		t.Fatalf("expected imported template to match custom category %s by name, got %s", catID, importedCustomCat.raw)
	}
	// Delete custom category resets templates back to 'custom' (ETag must remain stable despite template additions).
	deleteCat := do("DELETE", "/projects/tplp/document-template-categories/"+catID, "tple", "", map[string]string{"If-Match": catETag2})
	want(deleteCat, 204, "")
	capture("deleteDocumentTemplateCategory", deleteCat)
	afterDelTpl := do("GET", "/projects/tplp/document-templates/"+catTplID, "tplv", "", nil)
	want(afterDelTpl, 200, "")
	if afterDelTpl.body["category"] != "custom" || afterDelTpl.body["categoryName"] != "自定义" {
		t.Fatalf("expected template reset to custom after category delete, got %s", afterDelTpl.raw)
	}
}

func tamperZipEntry(t *testing.T, raw []byte, entryName string) []byte {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatalf("open zip for tamper: %v", err)
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	found := false
	for _, f := range zr.File {
		w, err := zw.Create(f.Name)
		if err != nil {
			t.Fatal(err)
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		if f.Name == entryName {
			found = true
			data = append(data, ' ')
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if !found {
		t.Fatalf("tamper target entry %s not found", entryName)
	}
	return buf.Bytes()
}
