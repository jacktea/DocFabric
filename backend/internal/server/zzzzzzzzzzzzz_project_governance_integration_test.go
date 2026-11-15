package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

// TestProjectGovernanceIntegration is the P8-T003 real-stack proof. It seeds
// Documents with different governance markers and current-content health, then
// proves the project dashboard's complete summary, filters, masking, cursor and
// immutability: the read never changes editorial state, Revisions or Core
// events, and a hidden Space never leaks into items or counts.
func TestProjectGovernanceIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS and Worker")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	cfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(cfg)
	if err = store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}
	body := func(id, text string) map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{
				"type": "paragraph", "id": id,
				"content": []any{map[string]any{"type": "text", "text": text}},
			}},
		}
	}
	broken := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "gvl-local", "content": []any{
				map[string]any{"type": "text", "text": "missing target", "marks": []any{
					map[string]any{"type": "link", "attrs": map[string]any{"href": "https://example.com/not-checked"}},
				}},
			}},
			map[string]any{"type": "documentRef", "id": "gvl-ref", "attrs": map[string]any{"documentId": "gvlmissing"}},
		},
	}
	healthy := body("gvl-healthy", "healthy body")
	archived := body("gvl-archived", "archived body")
	brokenJSON, _ := json.Marshal(broken)
	healthyJSON, _ := json.Marshal(healthy)
	archivedJSON, _ := json.Marshal(archived)
	yesterday := time.Now().UTC().AddDate(0, 0, -1).Format(time.DateOnly)
	tomorrow := time.Now().UTC().AddDate(0, 0, 1).Format(time.DateOnly)

	exec(`INSERT INTO organizations(id,name) VALUES('gvlo','Governance'),('gvlfo','Governance Foreign');
 INSERT INTO users(id,display_name) VALUES('gvladmin','Admin'),('gvleditor','Editor'),('gvlviewer','Viewer'),('gvlowner','Owner'),('gvloutsider','Outsider'),('gvlforeign','Foreign');
 INSERT INTO organization_memberships VALUES('gvlo','gvladmin','administrator'),('gvlo','gvleditor','editor'),('gvlo','gvlviewer','viewer'),('gvlo','gvlowner','editor'),('gvlo','gvloutsider','viewer'),('gvlfo','gvlforeign','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('gvlp','gvlo','Governance','en','gvlm0'),('gvlfp','gvlfo','Foreign','en','gvlm0');
 INSERT INTO project_memberships VALUES('gvlp','gvladmin','administrator'),('gvlp','gvleditor','editor'),('gvlp','gvlviewer','viewer'),('gvlp','gvlowner','editor'),('gvlfp','gvlforeign','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('gvlspace','gvlp','Guides','inherit'),('gvlrestricted','gvlp','Restricted','restricted'),('gvlforeignspace','gvlfp','Foreign','inherit');`)
	// A restricted Space with no direct grant is invisible to the viewer even
	// though the viewer is a Project member.
	exec(`INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,permission_mode,review_date,expiration_date) VALUES
  ('gvlneeds','gvlp','gvlspace','gvlowner','gvlm1','inherit',$1,NULL),
  ('gvlexpired','gvlp','gvlspace',NULL,'gvlm1','inherit',NULL,$2),
  ('gvlhealthy','gvlp','gvlspace','gvlowner','gvlm1','inherit',$3,$3),
  ('gvlhidden','gvlp','gvlrestricted',NULL,'gvlm1','inherit',NULL,NULL),
  ('gvlforeign','gvlfp','gvlforeignspace',NULL,'gvlm1','inherit',NULL,NULL),
  ('gvlarchived','gvlp','gvlspace',NULL,'gvlm1','inherit',NULL,NULL)`, yesterday, yesterday, tomorrow)
	exec(`INSERT INTO document_variants(document_id,locale) VALUES
  ('gvlneeds','en'),('gvlexpired','en'),('gvlhealthy','en'),
  ('gvlhidden','en'),('gvlforeign','en'),('gvlarchived','en')`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
  ('gvlneeds','en','gvlwc1','Needs review','Internal','[]',$1),
  ('gvlexpired','en','gvlwc2','Expired','Internal','[]',$2),
  ('gvlhealthy','en','gvlwc3','Healthy','Internal','[]',$2),
  ('gvlhidden','en','gvlwc4','Hidden','Internal','[]',$2),
  ('gvlforeign','en','gvlwc5','Foreign','Internal','[]',$2),
  ('gvlarchived','en','gvlwc6','Archived','Internal','[]',$3)`, brokenJSON, healthyJSON, archivedJSON)
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
  ('gvlneeds','en',1,'gvlwc1','Needs review','Internal','[]',$1),
  ('gvlhealthy','en',1,'gvlwc3','Healthy','Internal','[]',$1)`, healthyJSON)
	exec(`UPDATE document_variants v SET editorial_state=u.state::core_editorial_state,approved_revision=u.approved
 FROM (VALUES ('gvlneeds','approved',1),('gvlexpired','draft',NULL::integer),
              ('gvlhealthy','approved',1),('gvlhidden','draft',NULL::integer),
              ('gvlforeign','draft',NULL::integer),('gvlarchived','archived',NULL::integer)) AS u(document_id,state,approved)
 WHERE v.document_id=u.document_id AND v.locale='en'`)

	tokens := map[string]string{}
	for _, user := range []string{"gvladmin", "gvleditor", "gvlviewer", "gvlowner", "gvloutsider", "gvlforeign"} {
		token := "governance-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(hash[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer server.Close()
	request := func(method, path, user string, body any) liveProjectResult {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		response, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		data, _ := io.ReadAll(response.Body)
		decoded := map[string]any{}
		if response.StatusCode != 204 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("%d: %s", response.StatusCode, data)
			}
		}
		operation := ""
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasPrefix(route, "/projects/") && strings.HasSuffix(route, "/governance"):
			operation = "listProjectGovernance"
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/health"):
			operation = "getDocumentHealth"
		case strings.HasPrefix(route, "/projects/") && strings.HasSuffix(route, "/documents"):
			operation = "listProjectDocuments"
		case strings.HasPrefix(route, "/documents/") && strings.Contains(route, "/editorial"):
			operation = "getEditorial"
			if method == "POST" {
				operation = "applyEditorialAction"
			}
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/revisions"):
			operation = "listRevisions"
			if method == "POST" {
				operation = "createRevision"
			}
		}
		if operation != "" && response.StatusCode < 500 {
			headers := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if value := response.Header.Get("ETag"); value != "" {
				headers["etag"] = value
			}
			if value := response.Header.Get("WWW-Authenticate"); value != "" {
				headers["www-authenticate"] = value
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": headers, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: response.StatusCode, body: decoded, raw: data}
	}
	want := func(result liveProjectResult, status int, code string) {
		t.Helper()
		if result.status != status {
			t.Fatalf("want %d got %d: %s", status, result.status, result.raw)
		}
		if code != "" {
			if got := result.body["code"]; got != code {
				t.Fatalf("want code %s got %v: %s", code, got, result.raw)
			}
		}
	}
	summary := func(result liveProjectResult) map[string]any {
		t.Helper()
		value, ok := result.body["summary"].(map[string]any)
		if !ok {
			t.Fatalf("missing summary: %s", result.raw)
		}
		return value
	}
	items := func(result liveProjectResult) []any {
		t.Helper()
		value, _ := result.body["items"].([]any)
		return value
	}
	itemIDs := func(result liveProjectResult) []string {
		t.Helper()
		ids := []string{}
		for _, raw := range items(result) {
			item, _ := raw.(map[string]any)
			ids = append(ids, item["documentId"].(string))
		}
		return ids
	}
	assertIDs := func(result liveProjectResult, expected ...string) {
		t.Helper()
		got := itemIDs(result)
		if strings.Join(got, ",") != strings.Join(expected, ",") {
			t.Fatalf("want ids %v got %v: %s", expected, got, result.raw)
		}
	}
	number := func(value any) int {
		converted, _ := value.(float64)
		return int(converted)
	}

	// Complete summary and visible denominator: the restricted Space is hidden
	// from the viewer, so its Document never enters items, summary or total.
	beforeAudit := count(`SELECT count(*) FROM core_change_audit`)
	beforeRevisions := count(`SELECT count(*) FROM document_revisions`)
	beforeEvents := count(`SELECT count(*) FROM outbox_events`)
	// The seeding UPDATE rotated metadata_version through the existing
	// editorial-context trigger; freeze the post-seed value as the baseline.
	baselineVersion := scalar(`SELECT metadata_version FROM documents WHERE id='gvlneeds'`)
	viewer := request("GET", "/projects/gvlp/governance", "gvlviewer", nil)
	want(viewer, 200, "")
	viewerSummary := summary(viewer)
	if number(viewerSummary["documents"]) != 4 ||
		number(viewerSummary["affectedDocuments"]) != 3 ||
		number(viewerSummary["issues"]) != 5 ||
		number(viewerSummary["needsReview"]) != 1 ||
		number(viewerSummary["expired"]) != 1 ||
		number(viewerSummary["broken"]) != 1 ||
		number(viewerSummary["unassignedOwner"]) != 2 ||
		number(viewerSummary["brokenReferences"]) != 1 ||
		number(viewerSummary["unverifiedReferences"]) != 1 {
		t.Fatalf("viewer summary mismatch: %s", viewer.raw)
	}
	if number(viewer.body["total"]) != 3 {
		t.Fatalf("viewer total mismatch: %s", viewer.raw)
	}
	// urgency: expired, broken, needs_review, unassigned; gvlexpired outranks
	// gvlneeds (broken), which outranks the unassigned gvlarchived.
	assertIDs(viewer, "gvlexpired", "gvlneeds", "gvlarchived")

	admin := request("GET", "/projects/gvlp/governance", "gvladmin", nil)
	want(admin, 200, "")
	adminSummary := summary(admin)
	if number(adminSummary["documents"]) != 5 ||
		number(adminSummary["affectedDocuments"]) != 4 ||
		number(adminSummary["issues"]) != 6 ||
		number(adminSummary["unassignedOwner"]) != 3 ||
		number(admin.body["total"]) != 4 {
		t.Fatalf("admin summary mismatch: %s", admin.raw)
	}
	if !strings.Contains(string(admin.raw), `"gvlhidden"`) {
		t.Fatalf("admin should see the restricted document: %s", admin.raw)
	}
	if strings.Contains(string(viewer.raw), "gvlhidden") || strings.Contains(string(viewer.raw), "Restricted") {
		t.Fatalf("viewer response leaked a hidden document or Space: %s", viewer.raw)
	}

	// Metadata and health fields keep the P8-T001/P8-T002 meanings.
	for _, raw := range items(viewer) {
		item, _ := raw.(map[string]any)
		if item["documentId"] == "gvlneeds" {
			if item["needsReview"] != true || item["expired"] != false ||
				item["brokenReferences"] != float64(1) || item["unverifiedReferences"] != float64(1) {
				t.Fatalf("gvlneeds markers mismatch: %v", item)
			}
			variants, _ := item["variants"].([]any)
			if len(variants) != 1 {
				t.Fatalf("gvlneeds variants mismatch: %v", item)
			}
			health := request("GET", "/documents/gvlneeds/health", "gvlviewer", nil)
			want(health, 200, "")
			if !strings.Contains(string(health.raw), `"reason":"target_unavailable"`) ||
				!strings.Contains(string(health.raw), `"reason":"external_not_checked"`) {
				t.Fatalf("health detail mismatch: %s", health.raw)
			}
		}
		if item["documentId"] == "gvlexpired" && (item["expired"] != true || item["unassigned"] != true) {
			t.Fatalf("gvlexpired markers mismatch: %v", item)
		}
	}

	// Filters and deterministic sorts.
	assertIDs(request("GET", "/projects/gvlp/governance?issueType=broken", "gvlviewer", nil), "gvlneeds")
	assertIDs(request("GET", "/projects/gvlp/governance?issueType=expired", "gvlviewer", nil), "gvlexpired")
	assertIDs(request("GET", "/projects/gvlp/governance?issueType=unassigned", "gvlviewer", nil), "gvlexpired", "gvlarchived")
	assertIDs(request("GET", "/projects/gvlp/governance?issueType=needs_review,expired", "gvlviewer", nil), "gvlexpired", "gvlneeds")
	assertIDs(request("GET", "/projects/gvlp/governance?ownerUserId=unassigned", "gvlviewer", nil), "gvlexpired", "gvlarchived")
	assertIDs(request("GET", "/projects/gvlp/governance?ownerUserId=gvlowner", "gvlviewer", nil), "gvlneeds")
	assertIDs(request("GET", "/projects/gvlp/governance?spaceId=gvlspace", "gvlviewer", nil), "gvlexpired", "gvlneeds", "gvlarchived")
	assertIDs(request("GET", "/projects/gvlp/governance?editorialState=archived", "gvlviewer", nil), "gvlarchived")
	assertIDs(request("GET", "/projects/gvlp/governance?sort=review_date", "gvlviewer", nil), "gvlneeds", "gvlarchived", "gvlexpired")
	assertIDs(request("GET", "/projects/gvlp/governance?sort=expiration_date", "gvlviewer", nil), "gvlexpired", "gvlarchived", "gvlneeds")
	// Filters do not change the complete summary.
	filtered := request("GET", "/projects/gvlp/governance?issueType=expired", "gvlviewer", nil)
	want(filtered, 200, "")
	if number(summary(filtered)["documents"]) != 4 || number(summary(filtered)["issues"]) != 5 {
		t.Fatalf("filtered summary drifted: %s", filtered.raw)
	}

	// Cursor pages preserve the snapshot, summary and total; a changed filter or
	// another principal cannot reuse it.
	first := request("GET", "/projects/gvlp/governance?limit=1", "gvlviewer", nil)
	want(first, 200, "")
	cursor, _ := first.body["nextCursor"].(string)
	if cursor == "" || len(items(first)) != 1 || number(first.body["total"]) != 3 {
		t.Fatalf("first page mismatch: %s", first.raw)
	}
	second := request("GET", "/projects/gvlp/governance?limit=1&cursor="+cursor, "gvlviewer", nil)
	want(second, 200, "")
	if len(items(second)) != 1 || number(second.body["total"]) != 3 || number(summary(second)["documents"]) != 4 {
		t.Fatalf("second page mismatch: %s", second.raw)
	}
	third := request("GET", "/projects/gvlp/governance?limit=1&cursor="+cursor+"&issueType=expired", "gvlviewer", nil)
	want(third, 400, "INVALID_CURSOR")
	otherUser := request("GET", "/projects/gvlp/governance?limit=1&cursor="+cursor, "gvleditor", nil)
	want(otherUser, 400, "INVALID_CURSOR")
	expiredCursor := request("GET", "/projects/gvlp/governance?cursor=does-not-exist", "gvlviewer", nil)
	want(expiredCursor, 400, "INVALID_CURSOR")

	// Masked and invalid surfaces.
	want(request("GET", "/projects/gvlp/governance", "", nil), 401, "UNAUTHENTICATED")
	want(request("GET", "/projects/gvlp/governance", "gvloutsider", nil), 404, "NOT_FOUND")
	want(request("GET", "/projects/gvlp/governance", "gvlforeign", nil), 404, "NOT_FOUND")
	want(request("GET", "/projects/gvlp/governance?spaceId=gvlrestricted", "gvlviewer", nil), 404, "NOT_FOUND")
	want(request("GET", "/projects/gvlp/governance?spaceId=gvlrestricted", "gvladmin", nil), 200, "")
	want(request("GET", "/projects/gvlp/governance?spaceId=gvlforeignspace", "gvladmin", nil), 404, "NOT_FOUND")
	want(request("GET", "/projects/gvlp/governance?issueType=unknown", "gvlviewer", nil), 422, "VALIDATION_FAILED")
	want(request("GET", "/projects/gvlp/governance?sort=bad-order", "gvlviewer", nil), 422, "VALIDATION_FAILED")
	want(request("GET", "/projects/gvlp/governance?ownerUserId=bad%20id", "gvlviewer", nil), 422, "VALIDATION_FAILED")
	want(request("GET", "/projects/gvlp/governance?limit=0", "gvlviewer", nil), 422, "VALIDATION_FAILED")
	want(request("GET", "/projects/gvlp/governance?limit=101", "gvlviewer", nil), 422, "VALIDATION_FAILED")
	want(request("GET", "/projects/gvlp/governance?unknown=1", "gvlviewer", nil), 400, "MALFORMED_REQUEST")
	want(request("GET", "/projects/gvlp/governance?issueType=expired&issueType=broken", "gvlviewer", nil), 400, "MALFORMED_REQUEST")

	// The read is immutable: no values, editorial rows, Revisions or Core events
	// changed. Only the short-lived cursor snapshot may have been written.
	if count(`SELECT count(*) FROM core_change_audit`) != beforeAudit ||
		count(`SELECT count(*) FROM document_revisions`) != beforeRevisions ||
		count(`SELECT count(*) FROM outbox_events`) != beforeEvents {
		t.Fatal("governance read wrote audit, Revision or event state")
	}
	state := scalar(`SELECT editorial_state FROM document_variants WHERE document_id='gvlneeds' AND locale='en'`)
	approvedRevision := scalar(`SELECT approved_revision::text FROM document_variants WHERE document_id='gvlneeds' AND locale='en'`)
	metadataVersion := scalar(`SELECT metadata_version FROM documents WHERE id='gvlneeds'`)
	if state != "approved" || approvedRevision != "1" || metadataVersion != baselineVersion {
		t.Fatalf("governance read changed editorial metadata: state=%s approved=%s version=%s", state, approvedRevision, metadataVersion)
	}

	// Archived Project/Space stays readable. The read does not freeze or hide
	// current governance, and the visible summary still excludes hidden data.
	exec(`UPDATE spaces SET lifecycle='archived' WHERE id='gvlspace'`)
	want(request("GET", "/projects/gvlp/governance", "gvlviewer", nil), 200, "")
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='gvlp'`)
	want(request("GET", "/projects/gvlp/governance", "gvlviewer", nil), 200, "")
}
