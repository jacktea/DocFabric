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

func TestSpaceDeletionIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for real PostgreSQL + HTTP integration")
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
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}

	exec(`INSERT INTO organizations(id,name) VALUES('sdo','Space Deletion Org');
 INSERT INTO users(id,display_name) VALUES('sda','Space Del Admin'),('sde','Space Del Editor'),('sdo2','Space Del Outsider');
 INSERT INTO organization_memberships VALUES('sdo','sda','administrator'),('sdo','sde','editor'),('sdo','sdo2','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('sdp','sdo','Space Del Project','en','sdp-m1'),('sdp_arch','sdo','Archived Project','en','sdpa-m1');
 INSERT INTO project_memberships VALUES('sdp','sda','administrator'),('sdp','sde','editor'),('sdp_arch','sda','administrator');
 INSERT INTO teams(id,organization_id,name,metadata_version) VALUES('sdt','sdo','Del Team','sdt-m1');`)

	tokens := map[string]string{}
	for _, u := range []string{"sda", "sde", "sdo2"} {
		token := "sd-token-" + u + strings.Repeat("x", 40)
		tokens[u] = token
		sum := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(sum[:]), u)
	}

	cfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(cfg)
	if err = store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer srv.Close()
	client := &http.Client{Timeout: 15 * time.Second}

	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var payloadBytes []byte
		if body != nil {
			switch v := body.(type) {
			case string:
				payloadBytes = []byte(v)
			default:
				payloadBytes, _ = json.Marshal(v)
			}
		}
		req, e := http.NewRequest(method, srv.URL+"/api/v1"+path, bytes.NewReader(payloadBytes))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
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
		decoded := map[string]any{}
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &decoded); e != nil {
				t.Fatalf("%d %s: %s", res.StatusCode, path, raw)
			}
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("missing no-store on %s %s", method, path)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: raw, etag: res.Header.Get("ETag"), headers: res.Header}
	}

	code := func(r liveProjectResult) string {
		v, _ := r.body["code"].(string)
		return v
	}

	// capture emits one LIVE_CONTRACT response for the Node contract runner.
	capture := func(operation string, status int, r liveProjectResult) {
		t.Helper()
		headers := map[string]string{
			"content-type":  r.headers.Get("Content-Type"),
			"cache-control": r.headers.Get("Cache-Control"),
		}
		if r.etag != "" {
			headers["etag"] = r.etag
		}
		encoded, _ := json.Marshal(map[string]any{
			"operationId": operation, "status": status,
			"input": map[string]any{"headers": headers, "body": r.body},
		})
		t.Logf("LIVE_CONTRACT %s", encoded)
	}

	// Create main target space, another space for cross-space reference.
	targetSpRes := request("POST", "/projects/sdp/spaces", "sda", map[string]any{
		"name":            "Target Space",
		"slug":            "target-space",
		"description":     "to be deleted",
		"defaultAudience": "Internal",
	}, map[string]string{"Idempotency-Key": "sd-sp-create-0001"})
	if targetSpRes.status != 201 {
		t.Fatalf("create target space = %d %s", targetSpRes.status, targetSpRes.raw)
	}
	targetSpID := targetSpRes.body["spaceId"].(string)
	targetSpETag := targetSpRes.etag

	otherSpRes := request("POST", "/projects/sdp/spaces", "sda", map[string]any{
		"name":            "Other Space",
		"slug":            "other-space",
		"defaultAudience": "Internal",
	}, map[string]string{"Idempotency-Key": "sd-sp-create-0002"})
	if otherSpRes.status != 201 {
		t.Fatalf("create other space = %d %s", otherSpRes.status, otherSpRes.raw)
	}
	otherSpID := otherSpRes.body["spaceId"].(string)

	// Give project editor direct space administrator grant to prove space-only admin gets 403.
	exec(`INSERT INTO space_role_grants(space_id,user_id,role) VALUES($1,'sde','administrator')`, targetSpID)
	exec(`INSERT INTO space_team_role_grants(space_id,organization_id,project_id,team_id,role) VALUES($1,'sdo','sdp','sdt','viewer')`, targetSpID)

	// Create nested folders inside target space.
	rootFolder := request("POST", "/spaces/"+targetSpID+"/folders", "sda", map[string]any{
		"name": "Root Folder",
		"slug": "root-folder",
	}, map[string]string{"Idempotency-Key": "sd-fld-create-0001"})
	if rootFolder.status != 201 {
		t.Fatalf("create root folder = %d %s", rootFolder.status, rootFolder.raw)
	}
	rootFolderID := rootFolder.body["nodeId"].(string)

	childFolder := request("POST", "/spaces/"+targetSpID+"/folders", "sda", map[string]any{
		"name":         "Child Folder",
		"slug":         "child-folder",
		"parentNodeId": rootFolderID,
	}, map[string]string{"Idempotency-Key": "sd-fld-create-0002"})
	if childFolder.status != 201 {
		t.Fatalf("create child folder = %d %s", childFolder.status, childFolder.raw)
	}

	emptyBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p1",
				"content": []any{map[string]any{"type": "text", "text": "hello"}},
			},
		},
	}

	// Create active doc (with revision + working copy + role grant) and trashed doc.
	doc1Res := request("POST", "/spaces/"+targetSpID+"/documents", "sda", map[string]any{
		"title":        "Doc One",
		"slug":         "doc-one",
		"locale":       "en",
		"parentNodeId": rootFolderID,
		"audience":     "Internal",
		"body":         emptyBody,
	}, map[string]string{"Idempotency-Key": "sd-doc-create-0001"})
	if doc1Res.status != 201 {
		t.Fatalf("create doc1 = %d %s", doc1Res.status, doc1Res.raw)
	}
	doc1ID := doc1Res.body["documentId"].(string)

	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,'en',1,'wc-0','Doc One','Internal','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"hello"}]}]}'::jsonb)`, doc1ID)
	exec(`UPDATE document_variants SET approved_revision=1, editorial_state='approved' WHERE document_id=$1 AND locale='en'`, doc1ID)
	exec(`INSERT INTO document_role_grants(document_id,user_id,role) VALUES($1,'sde','editor')`, doc1ID)

	doc2Res := request("POST", "/spaces/"+targetSpID+"/documents", "sda", map[string]any{
		"title":    "Doc Two",
		"slug":     "doc-two",
		"locale":   "en",
		"audience": "Internal",
		"body":     emptyBody,
	}, map[string]string{"Idempotency-Key": "sd-doc-create-0002"})
	if doc2Res.status != 201 {
		t.Fatalf("create doc2 = %d %s", doc2Res.status, doc2Res.raw)
	}
	doc2ID := doc2Res.body["documentId"].(string)
	doc2Trash := request("DELETE", "/documents/"+doc2ID, "sda", map[string]any{
		"childrenStrategy": "promote",
		"force":            false,
	}, map[string]string{"If-Match": doc2Res.etag})
	if doc2Trash.status != 200 {
		t.Fatalf("trash doc2 = %d %s", doc2Trash.status, doc2Trash.raw)
	}

	// Create an AI job and transfer jobs (one with artifact key, one queued).
	exec(`INSERT INTO ai_jobs(id,organization_id,project_id,created_by_user_id,job_type,status,target_kind,target_id)
 VALUES('sd_ai_1','sdo','sdp','sda','translate_variant','queued','document',$1)`, doc1ID)
	exec(`INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,expires_at)
 VALUES('sd_tr_1','sdo','sdp',$1,'sda','export','export_space_docx','succeeded','transfer/exports/sdo/sd_tr_1/target.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document','target.docx',123,repeat('a',64),clock_timestamp()+interval '1 day'),
       ('sd_tr_2','sdo','sdp',$1,'sda','export','export_space_docx','queued',NULL,NULL,NULL,NULL,NULL,clock_timestamp()+interval '1 day')`, targetSpID)

	// Add a cross-space document referencing doc1.
	refDocRes := request("POST", "/spaces/"+otherSpID+"/documents", "sda", map[string]any{
		"title":    "Ref Doc",
		"slug":     "ref-doc",
		"locale":   "en",
		"audience": "Internal",
		"body":     emptyBody,
	}, map[string]string{"Idempotency-Key": "sd-doc-ref-000001"})
	if refDocRes.status != 201 {
		t.Fatalf("create ref doc = %d %s", refDocRes.status, refDocRes.raw)
	}
	refDocID := refDocRes.body["documentId"].(string)
	exec(`UPDATE document_working_copies SET body=jsonb_build_object('schema','kdoc','version',1,'type','document','content',jsonb_build_array(jsonb_build_object('type','documentRef','id','ref-1','attrs',jsonb_build_object('documentId',$2::text)))) WHERE document_id=$1 AND locale='en'`, refDocID, doc1ID)

	// Add an active site binding this space + a page in navigation.
	exec(`INSERT INTO sites(id,organization_id,project_id,owner_user_id,slug,lifecycle,draft,metadata_version) VALUES('sd_site','sdo','sdp','sda','sd-site','active','{"name":"SD Site"}'::jsonb,'sdsm1')`)
	exec(`INSERT INTO site_sources(site_id,sources,metadata_version) VALUES('sd_site',jsonb_build_array(jsonb_build_object('kind','space','spaceId',$1::text)),'sdss1')`, targetSpID)
	exec(`INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES('sd_site',jsonb_build_array(jsonb_build_object('nodeId','nav1','kind','page','label','Doc One','route','/doc-one','documentId',$1::text,'children',NULL)),'sdsn1')`, doc1ID)

	// Permission matrix: outsider -> 404, space-only admin -> 403.
	if r := request("GET", "/spaces/"+targetSpID+"/delete-preflight", "sdo2", nil, nil); r.status != 404 {
		t.Fatalf("outsider preflight = %d %s", r.status, r.raw)
	}
	if r := request("GET", "/spaces/"+targetSpID+"/delete-preflight", "sde", nil, nil); r.status != 403 {
		t.Fatalf("space-only admin preflight = %d %s", r.status, r.raw)
	}
	if r := request("DELETE", "/spaces/"+targetSpID, "sde", map[string]any{"confirm": true}, map[string]string{"If-Match": targetSpETag}); r.status != 403 {
		t.Fatalf("space-only admin delete = %d %s", r.status, r.raw)
	}

	// Preflight counts & bindings.
	pf := request("GET", "/spaces/"+targetSpID+"/delete-preflight", "sda", nil, nil)
	if pf.status != 200 {
		t.Fatalf("admin preflight = %d %s", pf.status, pf.raw)
	}
	if int(pf.body["documentCount"].(float64)) != 1 ||
		int(pf.body["trashedDocumentCount"].(float64)) != 1 ||
		int(pf.body["folderCount"].(float64)) != 2 ||
		int(pf.body["referencingDocumentCount"].(float64)) != 1 {
		t.Fatalf("unexpected preflight counts: %s", pf.raw)
	}
	bindings := pf.body["activeSiteBindings"].([]any)
	if len(bindings) != 2 {
		t.Fatalf("expected 2 site bindings (space source + page nav), got %d: %s", len(bindings), pf.raw)
	}
	capture("getSpaceDeletePreflight", pf.status, pf)

	// Precondition & validation checks.
	if r := request("DELETE", "/spaces/"+targetSpID, "sda", map[string]any{"confirm": true}, nil); r.status != 428 {
		t.Fatalf("missing If-Match = %d %s", r.status, r.raw)
	}
	if r := request("DELETE", "/spaces/"+targetSpID, "sda", map[string]any{"confirm": true}, map[string]string{"If-Match": `"stale"`}); r.status != 412 {
		t.Fatalf("stale If-Match = %d %s", r.status, r.raw)
	}
	if r := request("DELETE", "/spaces/"+targetSpID, "sda", map[string]any{"confirm": false}, map[string]string{"If-Match": targetSpETag}); r.status != 422 {
		t.Fatalf("confirm=false = %d %s", r.status, r.raw)
	}

	// Non-forced delete blocked by active site binding.
	inUseRes := request("DELETE", "/spaces/"+targetSpID, "sda", map[string]any{"confirm": true, "force": false}, map[string]string{"If-Match": targetSpETag})
	if inUseRes.status != 409 || code(inUseRes) != "NODE_IN_USE" {
		t.Fatalf("non-forced bound delete = %d %s", inUseRes.status, inUseRes.raw)
	}
	capture("deleteSpace", inUseRes.status, inUseRes)

	// Archive the space first to confirm archived spaces can still be deleted.
	archRes := request("POST", "/spaces/"+targetSpID+"/archive", "sda", nil, map[string]string{"Idempotency-Key": "sd-sp-archive-0001"})
	if archRes.status != 200 {
		t.Fatalf("archive target space = %d %s", archRes.status, archRes.raw)
	}
	targetSpETag = archRes.etag

	// Forced delete succeeds and cleans everything.
	delRes := request("DELETE", "/spaces/"+targetSpID, "sda", map[string]any{"confirm": true, "force": true}, map[string]string{"If-Match": targetSpETag})
	if delRes.status != 200 {
		t.Fatalf("force delete archived space = %d %s", delRes.status, delRes.raw)
	}
	if int(delRes.body["deletedDocumentCount"].(float64)) != 2 ||
		int(delRes.body["deletedFolderCount"].(float64)) != 2 ||
		int(delRes.body["cancelledTransferJobCount"].(float64)) != 1 ||
		int(delRes.body["cancelledAiJobCount"].(float64)) != 1 {
		t.Fatalf("unexpected delete result: %s", delRes.raw)
	}
	capture("deleteSpace", delRes.status, delRes)

	// Verify DB is completely cleaned up.
	checks := map[string]int{
		"spaces":                       count(`SELECT count(*) FROM spaces WHERE id=$1`, targetSpID),
		"space_nodes":                  count(`SELECT count(*) FROM space_nodes WHERE space_id=$1`, targetSpID),
		"documents":                    count(`SELECT count(*) FROM documents WHERE space_id=$1`, targetSpID),
		"document_variants":            count(`SELECT count(*) FROM document_variants WHERE document_id IN ($1,$2)`, doc1ID, doc2ID),
		"document_working_copies":      count(`SELECT count(*) FROM document_working_copies WHERE document_id IN ($1,$2)`, doc1ID, doc2ID),
		"document_revisions":           count(`SELECT count(*) FROM document_revisions WHERE document_id IN ($1,$2)`, doc1ID, doc2ID),
		"document_role_grants":         count(`SELECT count(*) FROM document_role_grants WHERE document_id IN ($1,$2)`, doc1ID, doc2ID),
		"space_role_grants":            count(`SELECT count(*) FROM space_role_grants WHERE space_id=$1`, targetSpID),
		"space_team_role_grants":       count(`SELECT count(*) FROM space_team_role_grants WHERE space_id=$1`, targetSpID),
		"document_create_requests":     count(`SELECT count(*) FROM document_create_requests WHERE space_id=$1`, targetSpID),
		"space_folder_create_requests": count(`SELECT count(*) FROM space_folder_create_requests WHERE space_id=$1`, targetSpID),
		"space_create_requests":        count(`SELECT count(*) FROM space_create_requests WHERE space_id=$1`, targetSpID),
		"document_transfer_jobs":       count(`SELECT count(*) FROM document_transfer_jobs WHERE space_id=$1`, targetSpID),
	}
	for table, got := range checks {
		if got != 0 {
			t.Fatalf("expected 0 rows in %s after space delete, got %d", table, got)
		}
	}
	if count(`SELECT count(*) FROM object_cleanup_tombstones WHERE object_key='transfer/exports/sdo/sd_tr_1/target.docx'`) != 1 {
		t.Fatalf("expected tombstone staged for transfer artifact")
	}
	if count(`SELECT count(*) FROM ai_jobs WHERE id='sd_ai_1' AND status='cancelled'`) != 1 {
		t.Fatalf("expected AI job cancelled")
	}

	// Verify space slug is immediately reusable.
	recreateRes := request("POST", "/projects/sdp/spaces", "sda", map[string]any{
		"name":            "Recreated Target Space",
		"slug":            "target-space",
		"defaultAudience": "Internal",
	}, map[string]string{"Idempotency-Key": "sd-sp-recreate-001"})
	if recreateRes.status != 201 {
		t.Fatalf("recreate space with reused slug = %d %s", recreateRes.status, recreateRes.raw)
	}

	// Verify archived parent Project rejects deleteSpace with 409 ARCHIVED.
	archProjSpRes := request("POST", "/projects/sdp_arch/spaces", "sda", map[string]any{
		"name":            "In Arch Project",
		"slug":            "in-arch-proj",
		"defaultAudience": "Internal",
	}, map[string]string{"Idempotency-Key": "sd-sp-arch-proj-01"})
	if archProjSpRes.status != 201 {
		t.Fatalf("create space in project to archive = %d %s", archProjSpRes.status, archProjSpRes.raw)
	}
	archProjSpID := archProjSpRes.body["spaceId"].(string)
	archProjSpETag := archProjSpRes.etag
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='sdp_arch'`)
	if r := request("DELETE", "/spaces/"+archProjSpID, "sda", map[string]any{"confirm": true}, map[string]string{"If-Match": archProjSpETag}); r.status != 409 || code(r) != "ARCHIVED" {
		t.Fatalf("delete space in archived project = %d %s", r.status, r.raw)
	}
}
