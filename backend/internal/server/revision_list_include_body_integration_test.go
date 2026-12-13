package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P8-T027：三个修订列表（文档、FAQ、Snippet）的 includeBody 缺省为 true，传 false
// 才省略正文。OpenAPI 0.101.0 把这个缺省写进了契约；这里用真实路由钉住服务端
// 行为与契约一致，并钉住非法取值是 422。
func TestRevisionListIncludeBodyIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	kdoc := func(id, text string) string {
		raw, _ := json.Marshal(map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": id, "content": []any{
				map[string]any{"type": "text", "text": text},
			}},
		}})
		return string(raw)
	}
	exec(`INSERT INTO organizations(id,name) VALUES('ibo','IncludeBody Org');
INSERT INTO users(id,display_name) VALUES('iboadmin','IncludeBody Admin');
INSERT INTO organization_memberships VALUES('ibo','iboadmin','administrator');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('ibop','ibo','IncludeBody Project','en','ibom1');
INSERT INTO project_memberships VALUES('ibop','iboadmin','administrator');
INSERT INTO spaces(id,project_id,name) VALUES('ibos','ibop','IncludeBody Space');
INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('ibod','ibop','ibos','ibodm1');
INSERT INTO document_variants(document_id,locale) VALUES('ibod','en');
INSERT INTO faqs(id,project_id,metadata_version) VALUES('ibof','ibop','ibofm1');
INSERT INTO faq_variants(faq_id,locale) VALUES('ibof','en');
INSERT INTO snippets(id,project_id,name) VALUES('ibosn','ibop','IncludeBody Snippet');`)
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
VALUES('ibod','en',1,'ibodw1','IncludeBody Doc Revision','Public',$1::jsonb)`, kdoc("ibo-doc", "doc-revision-body-marker"))
	exec(`INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
VALUES('ibof','en',1,'ibofw1','IncludeBody question','Public',$1::jsonb)`, kdoc("ibo-faq", "faq-revision-body-marker"))
	exec(`INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES('ibosn',1,'en',$1::jsonb)`, kdoc("ibo-snippet", "snippet-revision-body-marker"))

	adminToken := strings.Repeat("iboadmin", 24)
	sum := sha256.Sum256([]byte(adminToken))
	exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), "iboadmin")
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()

	get := func(path string) (int, map[string]any) {
		t.Helper()
		req, e := http.NewRequest("GET", server.URL+"/api/v1"+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		req.Header.Set("Authorization", "Bearer "+adminToken)
		res, e := (&http.Client{Timeout: 30 * time.Second}).Do(req)
		if e != nil {
			t.Fatal(e)
		}
		raw, _ := io.ReadAll(res.Body)
		res.Body.Close()
		var body map[string]any
		if e = json.Unmarshal(raw, &body); e != nil {
			t.Fatalf("%s -> %d: not JSON: %s", path, res.StatusCode, raw)
		}
		return res.StatusCode, body
	}
	lists := []struct{ path, content string }{
		{"/documents/ibod/revisions?locale=en", "body"},
		{"/faqs/ibof/revisions?locale=en", "answer"},
		{"/snippets/ibosn/revisions?locale=en", "body"},
	}
	for _, list := range lists {
		for _, tc := range []struct {
			query      string
			wantStatus int
			wantBody   bool
		}{
			{"", 200, true}, {"&includeBody=true", 200, true}, {"&includeBody=false", 200, false}, {"&includeBody=1", 422, false},
		} {
			status, body := get(list.path + tc.query)
			if status != tc.wantStatus {
				t.Fatalf("%s%s: want %d, got %d: %v", list.path, tc.query, tc.wantStatus, status, body)
			}
			label := fmt.Sprintf("%s%s", list.path, tc.query)
			if tc.wantStatus != 200 {
				continue
			}
			items, _ := body["items"].([]any)
			if len(items) != 1 {
				t.Fatalf("%s: want one item, got %d: %v", label, len(items), body)
			}
			item, _ := items[0].(map[string]any)
			content, present := item[list.content]
			if present != tc.wantBody {
				t.Fatalf("%s: %s present=%v, want %v: %v", label, list.content, present, tc.wantBody, item)
			}
			if !tc.wantBody {
				continue
			}
			encoded, _ := json.Marshal(content)
			if !strings.Contains(string(encoded), "-revision-body-marker") {
				t.Fatalf("%s: %s does not carry the revision content: %s", label, list.content, encoded)
			}
			t.Logf("INCLUDE BODY %s -> %d with %s", label, status, list.content)
		}
	}
}
