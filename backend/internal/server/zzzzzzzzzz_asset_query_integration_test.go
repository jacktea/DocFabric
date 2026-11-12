package server

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

func TestAssetQueryIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable PostgreSQL and HTTP")
	}
	ctx := context.Background()
	cfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	// Keep the Core's prepared statements on a single connection so the
	// plans below can explain the same SQL used by the HTTP route.
	cfg.MaxConns = 1
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES('aq-org','Asset Query');
 INSERT INTO users(id,display_name) VALUES ('aq-admin','Admin'),('aq-viewer','Viewer'),('aq-outsider','Outsider');
 INSERT INTO organization_memberships VALUES ('aq-org','aq-admin','administrator'),('aq-org','aq-viewer','viewer'),('aq-org','aq-outsider','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
 ('aq-project','aq-org','Asset Query','en','aq-meta'),('aq-other','aq-org','Other','en','aq-meta');
 INSERT INTO project_memberships VALUES ('aq-project','aq-admin','administrator'),('aq-project','aq-viewer','viewer'),
 ('aq-other','aq-admin','administrator');
 INSERT INTO assets(id,project_id,name,default_alt_text)
 SELECT 'aq-'||lpad(n::text,4,'0'),'aq-project',
  CASE n%3 WHEN 0 THEN '中文图示' WHEN 1 THEN 'Mixed %_ File' ELSE 'plain' END,
  CASE WHEN n%3=2 THEN '中文图示替代文字' ELSE '' END
 FROM generate_series(1,2400) n;
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
 SELECT 'aq-'||lpad(n::text,4,'0'),1,'aq/v1/'||n,
  CASE WHEN n%2=0 THEN 'image/png' ELSE 'application/pdf' END,
  100+n%4,repeat('a',64),'2026-11-01T00:00:00Z'::timestamptz+(n%5)*interval '1 second'
 FROM generate_series(1,2400) n;
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
 SELECT 'aq-'||lpad(n::text,4,'0'),2,'aq/v2/'||n,'application/pdf',200+n%3,repeat('b',64),
  '2026-11-02T00:00:00Z'::timestamptz+(n%5)*interval '1 second'
 FROM generate_series(5,2400,5) n;
 INSERT INTO assets(id,project_id,name) VALUES ('aq-foreign','aq-other','中文图示');
 INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
 VALUES ('aq-foreign',1,'aq/v1/foreign','image/png',10,repeat('a',64));
 ANALYZE assets;
 ANALYZE asset_versions;`)
	tokens := map[string]string{}
	for _, user := range []string{"aq-admin", "aq-viewer", "aq-outsider"} {
		token := "asset-query-test-" + user + strings.Repeat("a", 40)
		tokens[user] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')",
			hex.EncodeToString(sum[:]), user)
	}

	// The real Core has no object client in this suite. If the route tried
	// to fetch even one object, these deliberately metadata-only rows could
	// not be served.
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	client := server.Client()
	client.Timeout = 15 * time.Second
	request := func(project, user, query string, status int, problem string) (coreapi.AssetQueryPage, int, time.Duration) {
		t.Helper()
		req, err := http.NewRequest("GET", server.URL+"/api/v1/projects/"+project+"/assets/query?"+query, nil)
		if err != nil {
			t.Fatal(err)
		}
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		start := time.Now()
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		elapsed := time.Since(start)
		if err != nil {
			t.Fatal(err)
		}
		var body map[string]any
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != status || (problem != "" && body["code"] != problem) {
			t.Fatalf("query %q (%s): expected %d %s, got %d %s", query, user, status, problem, res.StatusCode, raw)
		}
		headers := map[string]string{}
		for _, name := range []string{"Content-Type", "Cache-Control", "WWW-Authenticate"} {
			if value := res.Header.Get(name); value != "" {
				headers[strings.ToLower(name)] = value
			}
		}
		capture, err := json.Marshal(map[string]any{"operationId": "queryAssets", "status": status,
			"input": map[string]any{"headers": headers, "body": body}})
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("LIVE_CONTRACT %s", capture)
		var page coreapi.AssetQueryPage
		if status == 200 {
			if err := json.Unmarshal(raw, &page); err != nil {
				t.Fatal(err)
			}
		}
		return page, len(raw), elapsed
	}
	const project, admin, viewer = "aq-project", "aq-admin", "aq-viewer"
	wantItem := func(n int) coreapi.AssetQueryItem {
		added := time.Date(2026, 11, 1, 0, 0, n%5, 0, time.UTC)
		item := coreapi.AssetQueryItem{
			AssetId: fmt.Sprintf("aq-%04d", n), Name: []string{"中文图示", "Mixed %_ File", "plain"}[n%3], AddedAt: added,
			CurrentVersion: coreapi.AssetCurrentVersionSummary{Version: 1, ByteSize: 100 + n%4, MediaType: "application/pdf", CreatedAt: added},
		}
		if n%3 == 2 {
			item.DefaultAltText = "中文图示替代文字"
		}
		if n%2 == 0 {
			item.CurrentVersion.MediaType = "image/png"
		}
		if n%5 == 0 {
			item.CurrentVersion = coreapi.AssetCurrentVersionSummary{Version: 2, ByteSize: 200 + n%3, MediaType: "application/pdf", CreatedAt: added.Add(24 * time.Hour)}
		}
		item.CurrentVersion.Image = coreapi.AssetImageInfo{
			Inspection:   coreapi.AssetImageInspection{Kind: "pending", ContentStatus: "pending"},
			PreviewState: "pending",
		}
		// This suite seeds no folders: every row reports the explicit null
		// location, never an unspecified zero value.
		item.FolderId = nullable.NewNullNullable[string]()
		item.FolderName = nullable.NewNullNullable[string]()
		return item
	}
	for _, tc := range []struct {
		name, sort, direction, keyword, mediaType string
		limit                                     int
		matches                                   func(int) bool
	}{
		{"recent-default", "updatedAt", "desc", "", "", 100, func(int) bool { return true }},
		{"name-asc", "name", "asc", " 中文图示 ", "", 79, func(n int) bool { return n%3 != 1 }},
		{"name-desc-literal", "name", "desc", " mIXED %_ ", "image/png", 41, func(n int) bool { return n%3 == 1 && n%2 == 0 && n%5 != 0 }},
		{"size-desc", "byteSize", "desc", "", "application/pdf", 93, func(n int) bool { return n%2 == 1 || n%5 == 0 }},
		{"size-asc", "byteSize", "asc", "", "image/png", 100, func(n int) bool { return n%2 == 0 && n%5 != 0 }},
		{"added-asc", "addedAt", "asc", "", "", 100, func(int) bool { return true }},
		{"added-desc", "addedAt", "desc", "", "", 100, func(int) bool { return true }},
		{"recent-asc", "updatedAt", "asc", "", "", 100, func(int) bool { return true }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var expected []coreapi.AssetQueryItem
			for n := 1; n <= 2400; n++ {
				if tc.matches(n) {
					expected = append(expected, wantItem(n))
				}
			}
			slices.SortFunc(expected, func(a, b coreapi.AssetQueryItem) int {
				var primary int
				switch tc.sort {
				case "name":
					primary = cmp.Compare(a.Name, b.Name)
				case "byteSize":
					primary = cmp.Compare(a.CurrentVersion.ByteSize, b.CurrentVersion.ByteSize)
				case "addedAt":
					primary = a.AddedAt.Compare(b.AddedAt)
				case "updatedAt":
					primary = a.CurrentVersion.CreatedAt.Compare(b.CurrentVersion.CreatedAt)
				}
				if primary == 0 {
					return cmp.Compare(a.AssetId, b.AssetId)
				}
				if tc.direction == "desc" {
					return -primary
				}
				return primary
			})
			params := url.Values{"limit": {fmt.Sprint(tc.limit)}}
			if tc.name != "recent-default" {
				params.Set("sort", tc.sort)
				params.Set("direction", tc.direction)
			}
			if tc.keyword != "" {
				params.Set("q", tc.keyword)
			}
			if tc.mediaType != "" {
				params.Set("mediaType", tc.mediaType)
			}
			var offset, pages, firstBytes, maxBytes int
			var firstTime, maxTime time.Duration
			for offset < len(expected) {
				page, size, elapsed := request(project, viewer, params.Encode(), 200, "")
				if pages == 0 {
					firstBytes, firstTime = size, elapsed
				}
				pages++
				maxBytes, maxTime = max(maxBytes, size), max(maxTime, elapsed)
				end := min(offset+tc.limit, len(expected))
				if len(page.Items) != end-offset {
					t.Fatalf("at %d got %d items, expected %d", offset, len(page.Items), end-offset)
				}
				for i, got := range page.Items {
					want := expected[offset+i]
					got.AddedAt = got.AddedAt.UTC()
					got.CurrentVersion.CreatedAt = got.CurrentVersion.CreatedAt.UTC()
					if got.MetadataVersion == "" {
						t.Fatalf("row %d: empty library metadata basis", offset+i)
					}
					// The basis is a per-row rotation token, not fixture data;
					// compare every other field through its wire shape.
					got.MetadataVersion, want.MetadataVersion = "", ""
					gotJSON, _ := json.Marshal(got)
					wantJSON, _ := json.Marshal(want)
					if string(gotJSON) != string(wantJSON) {
						t.Fatalf("row %d: got %s, want %s", offset+i, gotJSON, wantJSON)
					}
				}
				offset = end
				if next, err := page.NextCursor.Get(); offset < len(expected) {
					if err != nil || next == "" || next == params.Get("cursor") {
						t.Fatalf("missing or repeated continuation at %d: %v", offset, err)
					}
					params.Set("cursor", next)
				} else if !page.NextCursor.IsNull() {
					t.Fatal("final page must return a null cursor")
				}
			}
			t.Logf("P2-T036 %s: %d matches, %d pages at limit %d, first %d bytes in %s, max %d bytes / %s",
				tc.name, offset, pages, tc.limit, firstBytes, firstTime, maxBytes, maxTime)
		})
	}

	explain := func(label, orderPattern, literals string, params int32) {
		t.Helper()
		var name string
		// Both the first page and its continuation carry the $5 capability
		// filter; the continuation is distinguished by its two cursor binds.
		if err := pool.QueryRow(ctx, `SELECT name FROM pg_prepared_statements
 WHERE statement LIKE 'SELECT a.id,a.name,a.default_alt_text,%' AND statement LIKE $1
   AND cardinality(parameter_types)=$2`, orderPattern, params).Scan(&name); err != nil {
			t.Fatal(err)
		}
		rows, err := pool.Query(ctx, "EXPLAIN (ANALYZE, BUFFERS) EXECUTE "+pgx.Identifier{name}.Sanitize()+"("+literals+")")
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		lines, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("P2-T036 EXPLAIN %s:\n%s", label, strings.Join(lines, "\n"))
	}
	explain("latest first page", "%AND ($5::boolean IS NULL%ORDER BY v.created_at desc,%", "'aq-project','','',101,NULL,NULL,false", 7)
	explain("name and PNG continuation", `%$8::text::text%ORDER BY a.name COLLATE "C" desc,%`, "'aq-project','mixed %_','image/png',42,NULL,NULL,false,'Mixed %_ File','aq-0310'", 9)

	t.Run("summary uses committed version", func(t *testing.T) {
		conn, err := pgx.ConnectConfig(ctx, cfg.ConnConfig.Copy())
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close(ctx)
		writer, err := conn.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer writer.Rollback(ctx)
		_, err = writer.Exec(ctx, `INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
 VALUES ('aq-foreign',2,'aq/v2/foreign','application/pdf',20,repeat('b',64))`)
		if err != nil {
			t.Fatal(err)
		}
		old, _, _ := request("aq-other", admin, "mediaType=image%2Fpng", 200, "")
		pending, _, _ := request("aq-other", admin, "mediaType=application%2Fpdf", 200, "")
		if len(old.Items) != 1 || old.Items[0].CurrentVersion.Version != 1 || len(pending.Items) != 0 {
			t.Fatalf("query exposed an uncommitted replacement: %v, %v", old.Items, pending.Items)
		}
		if err := writer.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		updated, _, _ := request("aq-other", admin, "mediaType=application%2Fpdf", 200, "")
		if len(updated.Items) != 1 || updated.Items[0].CurrentVersion.Version != 2 ||
			updated.Items[0].CurrentVersion.ByteSize != 20 || !updated.Items[0].AddedAt.Equal(old.Items[0].AddedAt) {
			t.Fatalf("query did not pick up the committed version: %v", updated.Items)
		}
	})

	t.Run("cursor scope, permission and expiry", func(t *testing.T) {
		params := url.Values{"limit": {"2"}, "q": {"  MIXED  "}, "sort": {"name"}, "mediaType": {"image/png"}}
		first, _, _ := request(project, viewer, params.Encode(), 200, "")
		cursor, err := first.NextCursor.Get()
		if err != nil {
			t.Fatal(err)
		}
		params.Set("cursor", cursor)
		params.Set("q", "mixed")
		params.Set("direction", "asc")
		next, _, _ := request(project, viewer, params.Encode(), 200, "")
		child, err := next.NextCursor.Get()
		if err != nil {
			t.Fatal(err)
		}
		var sameExpiry bool
		if err := pool.QueryRow(ctx, `SELECT p.expires_at=c.expires_at FROM asset_query_cursors p
 JOIN asset_query_cursors c ON c.handle=$2 WHERE p.handle=$1`, cursor, child).Scan(&sameExpiry); err != nil || !sameExpiry {
			t.Fatalf("continuation changed fixed expiry: %v", err)
		}
		request(project, "", params.Encode(), 401, "UNAUTHENTICATED")
		request(project, "aq-outsider", params.Encode(), 404, "NOT_FOUND")
		request("aq-other", viewer, params.Encode(), 404, "NOT_FOUND")
		request(project, admin, params.Encode(), 400, "INVALID_CURSOR")
		adminFirst, _, _ := request(project, admin, "limit=1", 200, "")
		adminCursor, err := adminFirst.NextCursor.Get()
		if err != nil {
			t.Fatal(err)
		}
		request("aq-other", admin, "limit=1&cursor="+adminCursor, 400, "INVALID_CURSOR")
		for key, value := range map[string]string{"limit": "3", "q": "other", "mediaType": "application/pdf", "sort": "byteSize", "direction": "desc"} {
			wrong := maps.Clone(params)
			wrong.Set(key, value)
			request(project, viewer, wrong.Encode(), 400, "INVALID_CURSOR")
		}
		request(project, viewer, "cursor=invalid", 400, "INVALID_CURSOR")
		request(project, viewer, "limit=101", 422, "VALIDATION_FAILED")
		request(project, viewer, "q=%00", 422, "VALIDATION_FAILED")
		request(project, viewer, "q=a&q=b", 400, "MALFORMED_REQUEST")
		empty, _, _ := request(project, viewer, "q=no-match", 200, "")
		if empty.Items == nil || len(empty.Items) != 0 || !empty.NextCursor.IsNull() {
			t.Fatal("invalid empty page")
		}
		exec("UPDATE asset_query_cursors SET expires_at=clock_timestamp()-interval '1 second' WHERE handle=$1", cursor)
		request(project, viewer, params.Encode(), 400, "INVALID_CURSOR")
		params.Set("cursor", child)
		exec("UPDATE project_memberships SET role='editor' WHERE project_id='aq-project' AND user_id='aq-viewer'")
		request(project, viewer, params.Encode(), 400, "INVALID_CURSOR")
		fresh, _, _ := request(project, viewer, "limit=1", 200, "")
		freshCursor, err := fresh.NextCursor.Get()
		if err != nil {
			t.Fatal(err)
		}
		exec("DELETE FROM project_memberships WHERE project_id='aq-project' AND user_id='aq-viewer'")
		request(project, viewer, "limit=1&cursor="+freshCursor, 404, "NOT_FOUND")
		request(project, viewer, "", 404, "NOT_FOUND")
		exec("UPDATE projects SET lifecycle='archived' WHERE id='aq-project'")
		request(project, admin, "limit=1", 200, "")
	})
}
