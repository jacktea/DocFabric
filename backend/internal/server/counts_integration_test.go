package server

import (
	"bytes"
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

func TestCountsIntegration(t *testing.T) {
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

	exec(`INSERT INTO organizations(id,name) VALUES ('cntorg1','Count Org 1'),('cntorg2','Count Org 2');
INSERT INTO users(id,display_name) VALUES
  ('cntadm','Admin'),('cntusr','Viewer'),('cntdoc','DocOnly'),('cntout','Outsider');
INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
  ('cntorg1','cntadm','administrator'),
  ('cntorg1','cntusr','viewer'),
  ('cntorg1','cntdoc','viewer'),
  ('cntorg2','cntout','administrator');
INSERT INTO teams(id,organization_id,name,metadata_version) VALUES ('cntteam1','cntorg1','Core Team','tm1');
INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES ('cntteam1','cntorg1','cntusr');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('cntproj1','cntorg1','Visible Project','en-US','pm1'),
  ('cntproj2','cntorg1','Hidden Project','en-US','pm2'),
  ('cntproj3','cntorg2','Foreign Project','en-US','pm3');
INSERT INTO project_memberships(project_id,user_id,role) VALUES
  ('cntproj1','cntadm','administrator'),
  ('cntproj1','cntusr','viewer'),
  ('cntproj1','cntdoc','viewer'),
  ('cntproj2','cntadm','administrator'),
  ('cntproj3','cntout','administrator');
INSERT INTO spaces(id,project_id,name,permission_mode,lifecycle) VALUES
  ('cntsp_pub','cntproj1','Open Space','inherit','active'),
  ('cntsp_rst','cntproj1','Restricted Space','restricted','active'),
  ('cntsp_arc','cntproj1','Archived Space','inherit','archived');
INSERT INTO documents(id,project_id,space_id,metadata_version,permission_mode) VALUES
  ('cntdoc_1','cntproj1','cntsp_pub','dm1','inherit'),
  ('cntdoc_2','cntproj1','cntsp_pub','dm2','custom'),
  ('cntdoc_3','cntproj1','cntsp_rst','dm3','inherit'),
  ('cntdoc_4','cntproj1','cntsp_arc','dm4','inherit');
INSERT INTO documents(id,project_id,space_id,metadata_version,permission_mode,deleted_at,deleted_by) VALUES
  ('cntdoc_del','cntproj1','cntsp_pub','dm5','inherit',now(),'cntadm');
INSERT INTO document_role_grants(document_id,user_id,role) VALUES ('cntdoc_2','cntdoc','viewer');
INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
  ('cntdoc_1','en-US','draft'),
  ('cntdoc_2','en-US','draft'),
  ('cntdoc_3','en-US','draft'),
  ('cntdoc_4','en-US','draft'),
  ('cntdoc_del','en-US','draft');
INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
  ('cntdoc_1','en-US',1,'rv1','Doc 1','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'),
  ('cntdoc_2','en-US',1,'rv2','Doc 2','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'),
  ('cntdoc_3','en-US',1,'rv3','Doc 3','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'),
  ('cntdoc_del','en-US',1,'rv4','Doc Del','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}');
UPDATE document_variants SET review_revision=1, editorial_state='in_review'
  WHERE document_id IN ('cntdoc_1','cntdoc_2','cntdoc_3','cntdoc_del') AND locale='en-US';
INSERT INTO faqs(id,project_id,metadata_version) VALUES ('cntfaq1','cntproj1','fm1'),('cntfaq2','cntproj1','fm2');
INSERT INTO faqs(id,project_id,metadata_version,deleted_at,deleted_by) VALUES ('cntfaq_del','cntproj1','fm3',now(),'cntadm');
INSERT INTO snippets(id,project_id,name) VALUES ('cntsnp1','cntproj1','Notice');
INSERT INTO assets(id,project_id,name) VALUES ('cntast1','cntproj1','Logo'),('cntast2','cntproj1','Banner');
INSERT INTO api_definitions(id,project_id,slug,name,metadata_version) VALUES ('cntapi1','cntproj1','orders','Orders','am1');
INSERT INTO api_definitions(id,project_id,slug,name,metadata_version,deleted_at,deleted_by) VALUES ('cntapi_del','cntproj1','old','Old','am2',now(),'cntadm');
INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version) VALUES
  ('cntsite1','cntproj1','cntorg1','cnt-docs','cntadm','{"name":"Cnt Docs","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en-US","enabledLocales":["en-US"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,'sm1');
INSERT INTO organization_identity_providers(id,organization_id,issuer,client_id,client_secret_encrypted,callback_url,allowed_return_urls,enabled,metadata_version)
  VALUES ('cntidp1','cntorg1','https://idp.example.test','cid','v1.nonce.ct','https://app.example.test/cb',ARRAY['https://app.example.test'],'f','im1');`)

	tokens := map[string]string{}
	for i, u := range []string{"cntadm", "cntusr", "cntdoc", "cntout"} {
		tok := fmt.Sprintf("cnttok-%d-%s", i, strings.Repeat("x", 34))
		tokens[u] = tok
		sum := sha256.Sum256([]byte(tok))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES ($1,$2,clock_timestamp()+interval '1 day')`,
			hex.EncodeToString(sum[:]), u)
	}

	srv := httptest.NewServer(NewRouter(pool, core.New(pool)))
	t.Cleanup(srv.Close)
	client := &http.Client{Timeout: 10 * time.Second}

	call := func(op, path, user string) (int, map[string]any) {
		t.Helper()
		req, e := http.NewRequest("GET", srv.URL+"/api/v1"+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		if tok := tokens[user]; tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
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
		var body map[string]any
		if e = json.Unmarshal(raw, &body); e != nil {
			t.Fatalf("%s %s (%d): %s", op, path, res.StatusCode, raw)
		}
		if res.StatusCode < 500 {
			headers := map[string]string{
				"content-type":  res.Header.Get("Content-Type"),
				"cache-control": res.Header.Get("Cache-Control"),
			}
			if v := res.Header.Get("WWW-Authenticate"); v != "" {
				headers["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": op,
				"status":      res.StatusCode,
				"input":       map[string]any{"headers": headers, "body": body},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return res.StatusCode, body
	}

	assertInt := func(m map[string]any, key string, want int) {
		t.Helper()
		v, ok := m[key].(float64)
		if !ok || int(v) != want {
			t.Fatalf("field %s = %v, want %d (body=%v)", key, m[key], want, m)
		}
	}

	t.Run("project_counts_permission_isolation", func(t *testing.T) {
		st, adm := call("getProjectCounts", "/projects/cntproj1/counts", "cntadm")
		if st != 200 {
			t.Fatalf("admin status=%d body=%v", st, adm)
		}
		assertInt(adm, "spaces", 3)
		assertInt(adm, "documents", 4)
		assertInt(adm, "pendingReviewDocuments", 3)
		assertInt(adm, "faqs", 2)
		assertInt(adm, "snippets", 1)
		assertInt(adm, "assets", 2)
		assertInt(adm, "apiDefinitions", 1)
		assertInt(adm, "sites", 1)
		assertInt(adm, "members", 3)

		// Ordinary viewer sees only inherit non-custom documents in non-restricted spaces.
		st, usr := call("getProjectCounts", "/projects/cntproj1/counts", "cntusr")
		if st != 200 {
			t.Fatalf("viewer status=%d body=%v", st, usr)
		}
		assertInt(usr, "spaces", 2)
		assertInt(usr, "documents", 2)
		assertInt(usr, "pendingReviewDocuments", 1)

		// Direct document grant adds cntdoc_2 to visible documents and pendingReviewDocuments.
		st, docUsr := call("getProjectCounts", "/projects/cntproj1/counts", "cntdoc")
		if st != 200 {
			t.Fatalf("docUsr status=%d body=%v", st, docUsr)
		}
		assertInt(docUsr, "spaces", 2)
		assertInt(docUsr, "documents", 3)
		assertInt(docUsr, "pendingReviewDocuments", 2)

		// Error & isolation paths.
		st, _ = call("getProjectCounts", "/projects/cntproj1/counts", "")
		if st != 401 {
			t.Fatalf("unauthenticated=%d want 401", st)
		}
		st, _ = call("getProjectCounts", "/projects/cntproj1/counts", "cntout")
		if st != 404 {
			t.Fatalf("outsider=%d want 404", st)
		}
		st, _ = call("getProjectCounts", "/projects/cntproj2/counts", "cntusr")
		if st != 404 {
			t.Fatalf("hidden project=%d want 404", st)
		}
		st, _ = call("getProjectCounts", "/projects/bad!id/counts", "cntadm")
		if st != 422 {
			t.Fatalf("invalid id=%d want 422", st)
		}
		st, _ = call("getProjectCounts", "/projects/cntproj1/counts?extra=1", "cntadm")
		if st != 400 {
			t.Fatalf("extra param=%d want 400", st)
		}
	})

	t.Run("organization_counts_permission_isolation", func(t *testing.T) {
		st, adm := call("getOrganizationCounts", "/organizations/cntorg1/counts", "cntadm")
		if st != 200 {
			t.Fatalf("org admin status=%d body=%v", st, adm)
		}
		assertInt(adm, "projects", 2)
		assertInt(adm, "teams", 1)
		assertInt(adm, "members", 3)
		if adm["oidcConfigured"] != true || adm["oidcEnabled"] != false {
			t.Fatalf("unexpected oidc flags: %v", adm)
		}

		st, usr := call("getOrganizationCounts", "/organizations/cntorg1/counts", "cntusr")
		if st != 200 {
			t.Fatalf("org viewer status=%d body=%v", st, usr)
		}
		assertInt(usr, "projects", 1)
		assertInt(usr, "teams", 1)
		assertInt(usr, "members", 3)

		exec(`UPDATE organization_identity_providers SET enabled=true WHERE organization_id='cntorg1'`)
		st, adm2 := call("getOrganizationCounts", "/organizations/cntorg1/counts", "cntadm")
		if st != 200 || adm2["oidcEnabled"] != true {
			t.Fatalf("oidcEnabled after update: st=%d body=%v", st, adm2)
		}

		st, _ = call("getOrganizationCounts", "/organizations/cntorg1/counts", "")
		if st != 401 {
			t.Fatalf("unauthenticated=%d want 401", st)
		}
		st, _ = call("getOrganizationCounts", "/organizations/cntorg1/counts", "cntout")
		if st != 404 {
			t.Fatalf("outsider=%d want 404", st)
		}
		st, _ = call("getOrganizationCounts", "/organizations/bad!id/counts", "cntadm")
		if st != 422 {
			t.Fatalf("invalid id=%d want 422", st)
		}
		st, _ = call("getOrganizationCounts", "/organizations/cntorg1/counts?extra=1", "cntadm")
		if st != 400 {
			t.Fatalf("extra param=%d want 400", st)
		}
	})

	t.Run("explain_analyze_0007_indexes_used", func(t *testing.T) {
		// Seed enough rows and force seqscan off in a rolled-back tx to verify
		// PostgreSQL planner can bind every key 0007 index cleanly.
		tx, e := pool.Begin(ctx)
		if e != nil {
			t.Fatal(e)
		}
		defer tx.Rollback(ctx)
		if _, e = tx.Exec(ctx, `SET LOCAL enable_seqscan = off`); e != nil {
			t.Fatal(e)
		}
		queries := []struct {
			name string
			sql  string
			args []any
		}{
			{"documents_project_active", `EXPLAIN ANALYZE SELECT id FROM documents WHERE project_id=$1 AND deleted_at IS NULL ORDER BY id COLLATE "C" LIMIT 50`, []any{"cntproj1"}},
			{"faqs_project_active", `EXPLAIN ANALYZE SELECT id FROM faqs WHERE project_id=$1 AND deleted_at IS NULL ORDER BY id COLLATE "C" LIMIT 50`, []any{"cntproj1"}},
			{"snippets_project", `EXPLAIN ANALYZE SELECT id FROM snippets WHERE project_id=$1 ORDER BY id COLLATE "C" LIMIT 50`, []any{"cntproj1"}},
			{"projects_org", `EXPLAIN ANALYZE SELECT id FROM projects WHERE organization_id=$1 ORDER BY id COLLATE "C" LIMIT 50`, []any{"cntorg1"}},
			{"outbox_drawing", `EXPLAIN ANALYZE SELECT id FROM outbox_events WHERE project_id=$1 AND event_type='core.change.v1' ORDER BY occurred_at DESC LIMIT 1`, []any{"cntproj1"}},
			{"asset_versions_sha", `EXPLAIN ANALYZE SELECT asset_id, version FROM asset_versions WHERE sha256=$1`, []any{strings.Repeat("a", 64)}},
		}
		for _, q := range queries {
			rows, qe := tx.Query(ctx, q.sql, q.args...)
			if qe != nil {
				t.Fatalf("%s: %v", q.name, qe)
			}
			var plan strings.Builder
			for rows.Next() {
				var line string
				if se := rows.Scan(&line); se != nil {
					rows.Close()
					t.Fatal(se)
				}
				plan.WriteString(line)
				plan.WriteByte('\n')
			}
			rows.Close()
			text := plan.String()
			if !strings.Contains(text, "Index Scan") && !strings.Contains(text, "Index Only Scan") && !strings.Contains(text, "Bitmap Index Scan") {
				t.Fatalf("%s did not use an index scan:\n%s", q.name, text)
			}
		}
	})

	_ = bytes.Equal
}
