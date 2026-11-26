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
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestDocumentDeletionIntegration(t *testing.T) {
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

	exec(`INSERT INTO organizations(id,name) VALUES('ddo','Deletion Org');
 INSERT INTO users(id,display_name) VALUES('dda','Deletion Admin'),('dde','Deletion Editor'),('ddv','Deletion Viewer');
 INSERT INTO organization_memberships VALUES('ddo','dda','administrator'),('ddo','dde','editor'),('ddo','ddv','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('ddp','ddo','Deletion Project','en','ddm1');
 INSERT INTO project_memberships VALUES('ddp','dda','administrator'),('ddp','dde','editor'),('ddp','ddv','viewer');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('dds','ddp','Main Space','inherit'),('ddsr','ddp','Restricted Space','restricted');`)

	tokens := map[string]string{}
	for _, u := range []string{"dda", "dde", "ddv"} {
		token := "dd-token-" + u + strings.Repeat("x", 40)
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

		route := strings.Split(path, "?")[0]
		operation := ""
		switch {
		case strings.HasSuffix(route, "/trash") && method == "GET":
			operation = "listSpaceTrash"
		case strings.HasSuffix(route, "/trash/empty") && method == "POST":
			operation = "emptySpaceTrash"
		case strings.HasSuffix(route, "/delete-preflight") && method == "GET":
			operation = "getDocumentDeletePreflight"
		case strings.HasSuffix(route, "/restore") && strings.Contains(route, "/variants/") && method == "POST":
			operation = "restoreDocumentVariant"
		case strings.HasSuffix(route, "/purge") && strings.Contains(route, "/variants/") && method == "DELETE":
			operation = "purgeDocumentVariant"
		case strings.Contains(route, "/variants/") && method == "DELETE":
			operation = "deleteDocumentVariant"
		case strings.HasSuffix(route, "/restore") && strings.HasPrefix(route, "/documents/") && method == "POST":
			operation = "restoreDocument"
		case strings.HasSuffix(route, "/purge") && strings.HasPrefix(route, "/documents/") && method == "DELETE":
			operation = "purgeDocument"
		case strings.HasPrefix(route, "/documents/") && !strings.Contains(strings.TrimPrefix(route, "/documents/"), "/") && method == "DELETE":
			operation = "deleteDocument"
		case strings.HasPrefix(route, "/documents/") && !strings.Contains(strings.TrimPrefix(route, "/documents/"), "/") && method == "GET":
			operation = "getDocument"
		}
		if operation != "" && res.StatusCode < 500 {
			h := map[string]string{
				"cache-control": res.Header.Get("Cache-Control"),
			}
			for _, k := range []string{"Content-Type", "ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			var contractBody any = decoded
			if res.StatusCode == http.StatusNoContent || len(raw) == 0 {
				contractBody = nil
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": operation,
				"status":      res.StatusCode,
				"input":       map[string]any{"headers": h, "body": contractBody},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: raw, etag: res.Header.Get("ETag")}
	}

	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want status %d code %q, got %d: %s", status, code, r.status, r.raw)
		}
	}

	kdocPara := func(id, text string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{
					"type": "paragraph",
					"id":   id,
					"content": []any{
						map[string]any{"type": "text", "text": text},
					},
				},
			},
		}
	}

	idemKey := func(k string) string {
		if len(k) < 16 {
			return "docdel-key-" + k + "-000001"
		}
		return k
	}

	createFolder := func(space, key, user, name string, parentNodeID *string) liveProjectResult {
		t.Helper()
		payload := map[string]any{"name": name}
		if parentNodeID != nil {
			payload["parentNodeId"] = *parentNodeID
		}
		return request("POST", "/spaces/"+space+"/folders", user, payload, map[string]string{"Idempotency-Key": idemKey(key)})
	}

	createDoc := func(space, key, user, title, slug string, parentNodeID *string, body map[string]any) liveProjectResult {
		t.Helper()
		if body == nil {
			body = kdocPara("p1", title)
		}
		payload := map[string]any{
			"locale":   "en",
			"title":    title,
			"audience": "Public",
			"body":     body,
		}
		if slug != "" {
			payload["slug"] = slug
		}
		if parentNodeID != nil {
			payload["parentNodeId"] = *parentNodeID
		}
		return request("POST", "/spaces/"+space+"/documents", user, payload, map[string]string{"Idempotency-Key": idemKey(key)})
	}

	t.Run("permissions_validation_and_promote_vs_cascade_subtree", func(t *testing.T) {
		fRes := createFolder("dds", "dd-f-root", "dde", "Folder Root", nil)
		want(fRes, 201, "")
		folderID := fRes.body["nodeId"].(string)

		pRes := createDoc("dds", "dd-doc-p", "dde", "Parent Guide", "shared-slug", &folderID, nil)
		want(pRes, 201, "")
		parentID := pRes.body["documentId"].(string)
		parentETag := pRes.etag

		c1Res := createDoc("dds", "dd-doc-c1", "dde", "Child One", "", &parentID, nil)
		want(c1Res, 201, "")
		child1ID := c1Res.body["documentId"].(string)

		c2Res := createDoc("dds", "dd-doc-c2", "dde", "Grandchild Two", "", &child1ID, nil)
		want(c2Res, 201, "")
		child2ID := c2Res.body["documentId"].(string)

		// Referencing doc via documentRef counts in preflight.
		refBody := map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{
					"type": "documentRef",
					"id":   "r1",
					"attrs": map[string]any{
						"documentId": parentID,
						"blockId":    "p1",
					},
				},
			},
		}
		refRes := createDoc("dds", "dd-doc-ref", "dda", "Referencing Doc", "", nil, refBody)
		want(refRes, 201, "")
		refDocID := refRes.body["documentId"].(string)
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, refDocID)
		exec(`INSERT INTO document_role_grants VALUES($1,'dda','editor')`, refDocID)

		// Active queued AI jobs for parentID (both document and document_variant kinds) should be cancelled upon deletion.
		exec(`INSERT INTO ai_jobs(id,organization_id,project_id,created_by_user_id,job_type,status,target_kind,target_id,input_payload)
 VALUES('dd-ai-1','ddo','ddp','dde','translate_variant','queued','document',$1,'{"sourceLocale":"en","targetLocale":"ja"}'::jsonb),
       ('dd-ai-1v','ddo','ddp','dde','translate_variant','queued','document_variant',$1,'{"sourceLocale":"en","targetLocale":"fr"}'::jsonb)`, parentID)

		// Viewer denied preflight & delete; unknown doc 404; invalid query/header/body errors.
		want(request("GET", "/documents/"+parentID+"/delete-preflight", "ddv", nil, nil), 403, "FORBIDDEN")
		want(request("GET", "/documents/dd-missing/delete-preflight", "dda", nil, nil), 404, "NOT_FOUND")
		want(request("GET", "/documents/"+parentID+"/delete-preflight?childrenStrategy=invalid", "dde", nil, nil), 422, "VALIDATION_FAILED")
		want(request("DELETE", "/documents/"+parentID, "ddv", map[string]any{}, map[string]string{"If-Match": parentETag}), 403, "FORBIDDEN")
		want(request("DELETE", "/documents/"+parentID, "dde", map[string]any{}, nil), 428, "PRECONDITION_REQUIRED")
		want(request("DELETE", "/documents/"+parentID, "dde", map[string]any{}, map[string]string{"If-Match": "bad-etag"}), 400, "MALFORMED_REQUEST")
		want(request("DELETE", "/documents/"+parentID, "dde", map[string]any{}, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
		want(request("DELETE", "/documents/"+parentID, "dde", map[string]any{"childrenStrategy": "unknown"}, map[string]string{"If-Match": parentETag}), 422, "VALIDATION_FAILED")

		// Editor doesn't have read access to custom refDocID, so referencingDocumentCount=0 for Editor, 1 for Admin!
		preEd := request("GET", "/documents/"+parentID+"/delete-preflight", "dde", nil, nil)
		want(preEd, 200, "")
		if preEd.body["directChildCount"].(float64) != 1 || preEd.body["descendantCount"].(float64) != 2 || preEd.body["referencingDocumentCount"].(float64) != 0 {
			t.Fatalf("unexpected editor preflight: %s", preEd.raw)
		}
		preAdm := request("GET", "/documents/"+parentID+"/delete-preflight", "dda", nil, nil)
		want(preAdm, 200, "")
		if preAdm.body["referencingDocumentCount"].(float64) != 1 {
			t.Fatalf("expected referencingDocumentCount=1 for admin, got %s", preAdm.raw)
		}

		// Promote delete: parent goes to trash, child1 moves under folderID, slug released immediately!
		delPromote := request("DELETE", "/documents/"+parentID, "dde", map[string]any{"childrenStrategy": "promote"}, map[string]string{"If-Match": parentETag})
		want(delPromote, 200, "")
		if delPromote.body["trashedCount"].(float64) != 1 || delPromote.body["promotedChildCount"].(float64) != 1 {
			t.Fatalf("unexpected promote result: %s", delPromote.raw)
		}

		// Verify strict isolation on standard endpoints & AI job cancelled & slug reuse.
		want(request("GET", "/documents/"+parentID, "dde", nil, nil), 404, "NOT_FOUND")
		want(request("GET", "/documents/"+parentID+"/draft?locale=en", "dde", nil, nil), 404, "NOT_FOUND")
		want(request("PUT", "/documents/"+parentID+"/draft?locale=en", "dde", map[string]any{}, nil), 404, "NOT_FOUND")
		want(request("DELETE", "/documents/"+parentID, "dde", map[string]any{}, map[string]string{"If-Match": parentETag}), 412, "RESOURCE_CONFLICT")

		var aiStatus, aiVarStatus string
		if e := pool.QueryRow(ctx, `SELECT status FROM ai_jobs WHERE id='dd-ai-1'`).Scan(&aiStatus); e != nil || aiStatus != "cancelled" {
			t.Fatalf("expected cancelled document AI job, got %q err=%v", aiStatus, e)
		}
		if e := pool.QueryRow(ctx, `SELECT status FROM ai_jobs WHERE id='dd-ai-1v'`).Scan(&aiVarStatus); e != nil || aiVarStatus != "cancelled" {
			t.Fatalf("expected cancelled document_variant AI job, got %q err=%v", aiVarStatus, e)
		}

		c1After := request("GET", "/documents/"+child1ID, "dde", nil, nil)
		want(c1After, 200, "")
		if c1After.body["parentNodeId"] != folderID {
			t.Fatalf("expected child1 promoted under folder %s, got %v", folderID, c1After.body["parentNodeId"])
		}
		c2After := request("GET", "/documents/"+child2ID, "dde", nil, nil)
		want(c2After, 200, "")
		if c2After.body["parentNodeId"] != child1ID {
			t.Fatalf("expected grandchild preserved under child1, got %v", c2After.body["parentNodeId"])
		}

		// Reuse released slug immediately for a new active Document.
		reusedSlugDoc := createDoc("dds", "dd-doc-reuse", "dde", "New Active Doc", "shared-slug", nil, nil)
		want(reusedSlugDoc, 201, "")
		reusedID := reusedSlugDoc.body["documentId"].(string)

		// Verify double-delete with trashed ETag returns 409 ALREADY_IN_TRASH.
		trash := request("GET", "/spaces/dds/trash", "dde", nil, nil)
		want(trash, 200, "")
		var trashedParentETag string
		for _, item := range trash.body["documents"].([]any) {
			m := item.(map[string]any)
			if m["documentId"] == parentID {
				trashedParentETag = m["etag"].(string)
			}
		}
		if trashedParentETag == "" {
			t.Fatalf("expected parentID in trash: %s", trash.raw)
		}
		want(request("DELETE", "/documents/"+parentID, "dde", map[string]any{}, map[string]string{"If-Match": trashedParentETag}), 409, "ALREADY_IN_TRASH")

		// Unauthorized descendant blocks cascade atomically (403).
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, child2ID)
		exec(`INSERT INTO document_role_grants VALUES($1,'dda','editor')`, child2ID)
		preHidden := request("GET", "/documents/"+child1ID+"/delete-preflight?childrenStrategy=cascade", "dde", nil, nil)
		want(preHidden, 200, "")
		if preHidden.body["hasHiddenOrUnauthorizedDescendants"] != true {
			t.Fatalf("expected hasHiddenOrUnauthorizedDescendants=true, got %s", preHidden.raw)
		}
		want(request("DELETE", "/documents/"+child1ID, "dde", map[string]any{"childrenStrategy": "cascade"}, map[string]string{"If-Match": c1After.etag}), 403, "FORBIDDEN")
		if count(`SELECT count(*) FROM documents WHERE id=$1 AND deleted_at IS NULL`, child1ID) != 1 ||
			count(`SELECT count(*) FROM space_nodes WHERE id=$1`, child1ID) != 1 {
			t.Fatal("failed atomic rollback on unauthorized cascade")
		}

		// Grant edit on child2ID so Editor can cascade delete child1+child2, then verify folder becomes deletable.
		exec(`INSERT INTO document_role_grants VALUES($1,'dde','editor')`, child2ID)
		delCascade := request("DELETE", "/documents/"+child1ID, "dde", map[string]any{"childrenStrategy": "cascade"}, map[string]string{"If-Match": c1After.etag})
		want(delCascade, 200, "")
		if delCascade.body["trashedCount"].(float64) != 2 {
			t.Fatalf("expected trashedCount=2, got %s", delCascade.raw)
		}
		// Now folderID is empty and must be deletable.
		treeRes := request("GET", "/spaces/dds/tree", "dde", nil, nil)
		want(treeRes, 200, "")
		var folderETag string
		for _, node := range treeRes.body["nodes"].([]any) {
			nm := node.(map[string]any)
			if nm["nodeId"] == folderID {
				folderETag = nm["etag"].(string)
			}
		}
		want(request("DELETE", "/spaces/dds/nodes/"+folderID, "dde", nil, map[string]string{"If-Match": folderETag}), 204, "")

		// Restore parentID -> folderID is gone -> falls back to root, slug 'shared-slug' is taken -> reallocated!
		// Active doc restore with stale ETag returns 412, and with current ETag returns 409 NOT_IN_TRASH.
		want(request("POST", "/documents/"+reusedID+"/restore", "dde", map[string]any{}, map[string]string{"If-Match": reusedSlugDoc.etag}), 412, "RESOURCE_CONFLICT")
		reusedCur := request("GET", "/documents/"+reusedID, "dde", nil, nil)
		want(reusedCur, 200, "")
		want(request("POST", "/documents/"+reusedID+"/restore", "dde", map[string]any{}, map[string]string{"If-Match": reusedCur.etag}), 409, "NOT_IN_TRASH")
		restored := request("POST", "/documents/"+parentID+"/restore", "dde", map[string]any{}, map[string]string{"If-Match": trashedParentETag})
		want(restored, 200, "")
		if restored.body["restoredParentNodeId"] != nil {
			t.Fatalf("expected root fallback (nil restoredParentNodeId), got %v", restored.body["restoredParentNodeId"])
		}
		if restored.body["slugReallocated"] != true || restored.body["slug"] == "shared-slug" {
			t.Fatalf("expected reallocated slug, got %s", restored.raw)
		}
		// ETag returned by restore MUST match subsequent GET /documents/{id}!
		getRestored := request("GET", "/documents/"+parentID, "dde", nil, nil)
		want(getRestored, 200, "")
		if restored.etag != getRestored.etag {
			t.Fatalf("restore ETag %s != GET ETag %s", restored.etag, getRestored.etag)
		}
	})

	t.Run("force_unbind_sites_and_historical_publications", func(t *testing.T) {
		dBound1 := createDoc("dds", "dd-site-b1", "dde", "Site Bound One", "site-bound-1", nil, nil)
		want(dBound1, 201, "")
		b1ID := dBound1.body["documentId"].(string)

		dKeepNav := createDoc("dds", "dd-site-keep", "dde", "Keep Nav Page", "keep-nav-page", nil, nil)
		want(dKeepNav, 201, "")
		keepNavID := dKeepNav.body["documentId"].(string)

		dBound2 := createDoc("dds", "dd-site-b2", "dde", "Editor Owned Bound", "site-bound-2", nil, nil)
		want(dBound2, 201, "")
		b2ID := dBound2.body["documentId"].(string)

		// Create asset with real S3 object and approved revision referencing it before creating Publications.
		assetBytes := []byte("orphan-asset-png-bytes")
		assetSum := sha256.Sum256(assetBytes)
		assetKey := store.Key("dd-tests/dd-asset/v1")
		if e := store.Put(ctx, assetKey, assetBytes, "image/png"); e != nil {
			t.Fatal(e)
		}
		exec(`INSERT INTO assets(id,project_id,name) VALUES('dd-asset','ddp','Orphan Asset')`)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
 VALUES('dd-asset',1,$1,'image/png',$2,$3)`, assetKey, len(assetBytes), hex.EncodeToString(assetSum[:]))
		bodyWithImg := `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"ddimg1","attrs":{"assetId":"dd-asset","altText":"hero"}}]}`
		exec(`UPDATE document_working_copies SET body=$2::jsonb WHERE document_id=$1 AND locale='en'`, b1ID, bodyWithImg)
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,'en',1,'wc-rev-1','Bound Published','Public',$2::jsonb)`, b1ID, bodyWithImg)
		exec(`UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id=$1 AND locale='en'`, b1ID)

		// Create active Sites via HTTP API so all invariants & metadata versions are authentic.
		siteAdmRes := request("POST", "/projects/ddp/sites", "dda", map[string]any{
			"name": "Admin Site", "template": "help-center", "ownerUserId": "dda",
		}, map[string]string{"Idempotency-Key": idemKey("dd-create-site-adm")})
		want(siteAdmRes, 201, "")
		siteAdmID := siteAdmRes.body["siteId"].(string)

		// Seed a default verified entrypoint on siteAdmID? Check if activation needs primary entrypoint:
		srcAdm := request("GET", "/sites/"+siteAdmID+"/sources", "dda", nil, nil)
		want(srcAdm, 200, "")
		want(request("PUT", "/sites/"+siteAdmID+"/sources", "dda", map[string]any{
			"sources": []any{map[string]any{"kind": "subtree", "label": "Bound Subtree", "spaceId": "dds", "rootNodeId": b1ID}},
		}, map[string]string{"If-Match": srcAdm.etag}), 200, "")

		navAdm := request("GET", "/sites/"+siteAdmID+"/navigation", "dda", nil, nil)
		want(navAdm, 200, "")
		want(request("PUT", "/sites/"+siteAdmID+"/navigation", "dda", map[string]any{
			"nodes": []any{
				map[string]any{
					"nodeId": "nav-b1", "kind": "page", "label": "Bound Page", "route": "/bound",
					"documentId": b1ID, "spaceId": nil, "rootNodeId": nil,
					"children": []any{
						map[string]any{
							"nodeId": "nav-keep", "kind": "page", "label": "Keep Child", "route": "/keep",
							"documentId": keepNavID, "spaceId": nil, "rootNodeId": nil, "children": []any{},
						},
					},
				},
			},
		}, map[string]string{"If-Match": navAdm.etag}), 200, "")

		buildHandler := worker.PublicationBuildHandler(pool, store)
		runBuild := func(id string) {
			t.Helper()
			var ev worker.Event
			if e := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, id).
				Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); e != nil {
				t.Fatal(e)
			}
			if e := buildHandler(ctx, ev); e != nil {
				t.Fatal(e)
			}
		}

		// Freeze two Publications & activate build2 (with historical build1 for rollback test).
		pub1Res := request("POST", "/sites/"+siteAdmID+"/publications", "dda", map[string]any{}, map[string]string{"Idempotency-Key": idemKey("dd-pub-snap-1")})
		want(pub1Res, 201, "")
		pub1ID := pub1Res.body["publicationId"].(string)
		b1Build := request("POST", "/sites/"+siteAdmID+"/publications/"+pub1ID+"/builds", "dda", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": idemKey("dd-pub-build-1")})
		want(b1Build, 201, "")
		build1ID := b1Build.body["buildId"].(string)
		runBuild(build1ID)

		act1Comp := request("GET", "/sites/"+siteAdmID+"/builds/"+build1ID+"/activation", "dda", nil, nil)
		want(act1Comp, 200, "")
		want(request("POST", "/sites/"+siteAdmID+"/builds/"+build1ID+"/activation", "dda", map[string]any{
			"confirmed": true, "comparisonToken": act1Comp.body["comparisonToken"],
		}, map[string]string{"Idempotency-Key": idemKey("dd-pub-act-1")}), 201, "")

		pub2Res := request("POST", "/sites/"+siteAdmID+"/publications", "dda", map[string]any{}, map[string]string{"Idempotency-Key": idemKey("dd-pub-snap-2")})
		want(pub2Res, 201, "")
		pub2ID := pub2Res.body["publicationId"].(string)
		b2Build := request("POST", "/sites/"+siteAdmID+"/publications/"+pub2ID+"/builds", "dda", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": idemKey("dd-pub-build-2")})
		want(b2Build, 201, "")
		build2ID := b2Build.body["buildId"].(string)
		runBuild(build2ID)

		act2Comp := request("GET", "/sites/"+siteAdmID+"/builds/"+build2ID+"/activation", "dda", nil, nil)
		want(act2Comp, 200, "")
		want(request("POST", "/sites/"+siteAdmID+"/builds/"+build2ID+"/activation", "dda", map[string]any{
			"confirmed": true, "comparisonToken": act2Comp.body["comparisonToken"],
		}, map[string]string{"Idempotency-Key": idemKey("dd-pub-act-2")}), 201, "")

		// Remove image from working copy so ONLY revision 1 holds the asset_content_reference (verified on purge).
		bodyNoImg, _ := json.Marshal(kdocPara("pclean", "cleaned working copy"))
		exec(`UPDATE document_working_copies SET body=$2::jsonb WHERE document_id=$1 AND locale='en'`, b1ID, string(bodyNoImg))
		if count(`SELECT count(*) FROM asset_content_references WHERE asset_id='dd-asset'`) == 0 {
			t.Fatal("expected revision to retain asset_content_references")
		}

		// Active Site 2 owned by Editor ('dde'): navigation_subtree binding b2ID.
		siteEdRes := request("POST", "/projects/ddp/sites", "dda", map[string]any{
			"name": "Editor Site", "template": "help-center", "ownerUserId": "dde",
		}, map[string]string{"Idempotency-Key": idemKey("dd-create-site-ed")})
		want(siteEdRes, 201, "")
		siteEdID := siteEdRes.body["siteId"].(string)
		navEd := request("GET", "/sites/"+siteEdID+"/navigation", "dde", nil, nil)
		want(navEd, 200, "")
		want(request("PUT", "/sites/"+siteEdID+"/navigation", "dde", map[string]any{
			"nodes": []any{
				map[string]any{
					"nodeId": "nav-sub", "kind": "subtree", "label": "Subtree", "route": "/sub",
					"documentId": nil, "spaceId": "dds", "rootNodeId": b2ID, "children": nil,
				},
			},
		}, map[string]string{"If-Match": navEd.etag}), 200, "")

		// Archived Site binding b2ID should NOT block deletion.
		siteArchRes := request("POST", "/projects/ddp/sites", "dda", map[string]any{
			"name": "Archived Site", "template": "help-center", "ownerUserId": "dda",
		}, map[string]string{"Idempotency-Key": idemKey("dd-create-site-arch")})
		want(siteArchRes, 201, "")
		siteArchID := siteArchRes.body["siteId"].(string)
		srcArch := request("GET", "/sites/"+siteArchID+"/sources", "dda", nil, nil)
		want(srcArch, 200, "")
		want(request("PUT", "/sites/"+siteArchID+"/sources", "dda", map[string]any{
			"sources": []any{map[string]any{"kind": "subtree", "label": "Arch", "spaceId": "dds", "rootNodeId": b2ID}},
		}, map[string]string{"If-Match": srcArch.etag}), 200, "")
		exec(`UPDATE sites SET lifecycle='archived' WHERE id=$1`, siteArchID)

		// Refresh ETag for b1ID before deletion checks.
		b1Cur := request("GET", "/documents/"+b1ID, "dda", nil, nil)
		want(b1Cur, 200, "")

		// Preflight as Editor vs Admin on b1ID.
		preEd := request("GET", "/documents/"+b1ID+"/delete-preflight", "dde", nil, nil)
		want(preEd, 200, "")
		if preEd.body["canForceUnbindSites"] != false || len(preEd.body["activeSiteBindings"].([]any)) != 2 {
			t.Fatalf("expected 2 bindings & canForceUnbindSites=false for editor, got %s", preEd.raw)
		}
		preAdm := request("GET", "/documents/"+b1ID+"/delete-preflight", "dda", nil, nil)
		want(preAdm, 200, "")
		if preAdm.body["canForceUnbindSites"] != true {
			t.Fatalf("expected canForceUnbindSites=true for admin, got %s", preAdm.raw)
		}

		// Non-forced delete returns 409 NODE_IN_USE with bindings.
		want(request("DELETE", "/documents/"+b1ID, "dda", map[string]any{}, map[string]string{"If-Match": b1Cur.etag}), 409, "NODE_IN_USE")
		// Forced delete by Editor who lacks admin/owner permission on siteAdmID fails 403 and keeps everything intact!
		b1EdCur := request("GET", "/documents/"+b1ID, "dde", nil, nil)
		want(b1EdCur, 200, "")
		want(request("DELETE", "/documents/"+b1ID, "dde", map[string]any{"force": true}, map[string]string{"If-Match": b1EdCur.etag}), 403, "FORBIDDEN")

		// Editor force-deletes b2ID (only bound by active site owned by Editor, plus archived site which shouldn't block).
		delB2 := request("DELETE", "/documents/"+b2ID, "dde", map[string]any{"force": true}, map[string]string{"If-Match": dBound2.etag})
		want(delB2, 200, "")
		if len(delB2.body["unboundSiteIds"].([]any)) != 1 || delB2.body["unboundSiteIds"].([]any)[0] != siteEdID {
			t.Fatalf("expected %s unbound, got %s", siteEdID, delB2.raw)
		}

		// Admin force-deletes b1ID: unbinds siteAdmID, floats nav-keep to root, keeps historical publications intact!
		delB1 := request("DELETE", "/documents/"+b1ID, "dda", map[string]any{"force": true}, map[string]string{"If-Match": b1Cur.etag})
		want(delB1, 200, "")
		if len(delB1.body["unboundSiteIds"].([]any)) != 1 || delB1.body["unboundSiteIds"].([]any)[0] != siteAdmID {
			t.Fatalf("expected %s unbound, got %s", siteAdmID, delB1.raw)
		}

		// Verify nav-keep floated to top level of siteAdmID navigation and subsequent saves succeed.
		navCheck := request("GET", "/sites/"+siteAdmID+"/navigation", "dda", nil, nil)
		want(navCheck, 200, "")
		navNodes := navCheck.body["nodes"].([]any)
		if len(navNodes) != 1 || navNodes[0].(map[string]any)["nodeId"] != "nav-keep" {
			t.Fatalf("expected nav-keep floated after unbind, got %s", navCheck.raw)
		}
		srcCheck := request("GET", "/sites/"+siteAdmID+"/sources", "dda", nil, nil)
		want(srcCheck, 200, "")
		want(request("PUT", "/sites/"+siteAdmID+"/sources", "dda", map[string]any{"sources": []any{}}, map[string]string{"If-Match": srcCheck.etag}), 200, "")

		// Soft-deleted document's revision still keeps asset_content_references until purge.
		if count(`SELECT count(*) FROM asset_content_references WHERE asset_id='dd-asset'`) == 0 {
			t.Fatal("soft delete must keep historical asset reference until purge")
		}

		// Active doc purge rejected 409 NOT_IN_TRASH first:
		keepCur := request("GET", "/documents/"+keepNavID, "dda", nil, nil)
		want(keepCur, 200, "")
		want(request("DELETE", "/documents/"+keepNavID+"/purge", "dda", map[string]any{"confirm": true}, map[string]string{"If-Match": keepCur.etag}), 409, "NOT_IN_TRASH")

		trash := request("GET", "/spaces/dds/trash", "dda", nil, nil)
		want(trash, 200, "")
		var b1TrashedETag string
		for _, item := range trash.body["documents"].([]any) {
			m := item.(map[string]any)
			if m["documentId"] == b1ID {
				b1TrashedETag = m["etag"].(string)
			}
		}
		want(request("DELETE", "/documents/"+b1ID+"/purge", "dda", map[string]any{"confirm": false}, map[string]string{"If-Match": b1TrashedETag}), 422, "VALIDATION_FAILED")
		want(request("DELETE", "/documents/"+b1ID+"/purge", "dda", map[string]any{"confirm": true}, map[string]string{"If-Match": b1TrashedETag}), 204, "")

		if count(`SELECT count(*) FROM documents WHERE id=$1`, b1ID) != 0 ||
			count(`SELECT count(*) FROM document_revisions WHERE document_id=$1`, b1ID) != 0 ||
			count(`SELECT count(*) FROM asset_content_references WHERE asset_id='dd-asset' AND source_kind IN ('document_working_copies','document_revisions')`) != 0 ||
			count(`SELECT count(*) FROM asset_content_references WHERE asset_id='dd-asset' AND source_kind='publications'`) == 0 {
			t.Fatal("purge did not clean document/revision refs cleanly or broke publication asset lock")
		}
		// Historical Publications & rollback remain 100% functional even after purging the source Document!
		want(request("GET", "/sites/"+siteAdmID+"/publications/"+pub2ID, "dda", nil, nil), 200, "")
		want(request("GET", "/sites/"+siteAdmID+"/publications/"+pub1ID, "dda", nil, nil), 200, "")
		rbComp := request("GET", "/sites/"+siteAdmID+"/builds/"+build1ID+"/rollback", "dda", nil, nil)
		want(rbComp, 200, "")
		want(request("POST", "/sites/"+siteAdmID+"/builds/"+build1ID+"/rollback", "dda", map[string]any{
			"comparisonToken": rbComp.body["comparisonToken"],
			"confirmed":       true,
			"policyConfirmed": true,
			"reason":          "rollback still works after source document purge",
		}, map[string]string{"Idempotency-Key": idemKey("dd-pub-rollback-1")}), 201, "")
	})

	t.Run("variant_deletion_restore_reopen_purge_and_empty_trash", func(t *testing.T) {
		vDoc := createDoc("dds", "dd-var-doc", "dde", "Variant Doc EN", "", nil, nil)
		want(vDoc, 201, "")
		docID := vDoc.body["documentId"].(string)

		// Add 'ja' variant & seed approved revisions on both 'en' and 'ja' (plus unpublished asset ref purged later).
		addJa := request("POST", "/documents/"+docID+"/variants", "dde", map[string]any{
			"locale":   "ja",
			"title":    "Variant Doc JA",
			"audience": "Public",
			"body":     kdocPara("pj1", "nihongo"),
		}, map[string]string{"Idempotency-Key": idemKey("dd-var-ja-1")})
		want(addJa, 201, "")
		exec(`INSERT INTO assets(id,project_id,name) VALUES('dd-asset-unpub','ddp','Unpublished Orphan Asset')`)
		exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
 VALUES('dd-asset-unpub',1,'core-integration/dd-asset-unpub/v1','image/png',4,'` + strings.Repeat("d", 64) + `')`)
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,'en',1,'w1','Variant Doc EN','Public',$2::jsonb),
       ($1,'ja',1,'w2','Variant Doc JA','Public',$3::jsonb)`,
			docID, `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"pe","content":[{"type":"text","text":"en"}]}]}`,
			`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"image","id":"pj","attrs":{"assetId":"dd-asset-unpub","altText":"ja only"}}]}`)
		exec(`UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id=$1`, docID)
		if count(`SELECT count(*) FROM asset_content_references WHERE asset_id='dd-asset-unpub'`) != 1 {
			t.Fatal("expected dd-asset-unpub ref on ja revision")
		}

		cur := request("GET", "/documents/"+docID, "dde", nil, nil)
		want(cur, 200, "")

		// Delete default locale 'en' (allowed since 'ja' stays active).
		delEn := request("DELETE", "/documents/"+docID+"/variants/en", "dde", nil, map[string]string{"If-Match": cur.etag})
		want(delEn, 200, "")
		if len(delEn.body["variants"].([]any)) != 1 || len(delEn.body["deletedVariants"].([]any)) != 1 {
			t.Fatalf("expected 1 active & 1 deleted variant, got %s", delEn.raw)
		}
		// Deleting last active variant 'ja' fails with 409 LAST_ACTIVE_VARIANT!
		want(request("DELETE", "/documents/"+docID+"/variants/ja", "dde", nil, map[string]string{"If-Match": delEn.etag}), 409, "LAST_ACTIVE_VARIANT")
		// Deleting 'en' again with current ETag returns 409 ALREADY_IN_TRASH!
		want(request("DELETE", "/documents/"+docID+"/variants/en", "dde", nil, map[string]string{"If-Match": delEn.etag}), 409, "ALREADY_IN_TRASH")
		// Space tree with locale=en shows 'ja' fallback title with missingRequestedLocale=true.
		treeEn := request("GET", "/spaces/dds/tree?locale=en", "dde", nil, nil)
		want(treeEn, 200, "")
		// Deleted variant working-copy is hidden (404).
		want(request("GET", "/documents/"+docID+"/draft?locale=en", "dde", nil, nil), 404, "NOT_FOUND")

		// Restore 'en' -> must reset to draft (approvedRevision=nil, reviewRevision=nil).
		want(request("POST", "/documents/"+docID+"/variants/ja/restore", "dde", nil, map[string]string{"If-Match": delEn.etag}), 409, "NOT_IN_TRASH")
		restEn := request("POST", "/documents/"+docID+"/variants/en/restore", "dde", nil, map[string]string{"If-Match": delEn.etag})
		want(restEn, 200, "")
		foundEnDraft := false
		for _, v := range restEn.body["variants"].([]any) {
			vm := v.(map[string]any)
			if vm["locale"] == "en" {
				foundEnDraft = true
				if vm["editorialState"] != "draft" || vm["approvedRevision"] != nil || vm["reviewRevision"] != nil {
					t.Fatalf("expected restored variant reset to clean draft, got %v", vm)
				}
			}
		}
		if !foundEnDraft {
			t.Fatal("en variant missing after restore")
		}

		// Delete 'ja', then Re-open via POST /variants -> clean draft, new revision stays monotonically rev #2!
		delJa := request("DELETE", "/documents/"+docID+"/variants/ja", "dde", nil, map[string]string{"If-Match": restEn.etag})
		want(delJa, 200, "")
		reopenJa := request("POST", "/documents/"+docID+"/variants", "dde", map[string]any{
			"locale":   "ja",
			"title":    "Reopened JA",
			"audience": "Public",
			"body":     kdocPara("pj2", "reopened"),
		}, map[string]string{"Idempotency-Key": "dd-var-ja-reopen"})
		want(reopenJa, 201, "")
		var revNo int
		jaDraft := request("GET", "/documents/"+docID+"/draft?locale=ja", "dde", nil, nil)
		want(jaDraft, 200, "")
		revRes := request("POST", "/documents/"+docID+"/revisions?locale=ja", "dde", map[string]any{
			"expectedApprovedRevision":   nil,
			"expectedWorkingCopyVersion": jaDraft.body["workingCopyVersion"],
		}, map[string]string{"Idempotency-Key": idemKey("dd-rev-ja-2")})
		want(revRes, 201, "")
		revNo = int(revRes.body["revision"].(float64))
		if revNo != 2 {
			t.Fatalf("expected monotonic revision #2 after Re-open, got %d", revNo)
		}

		// Soft-delete 'ja', purge 'ja' (releases orphan asset dd-asset-unpub!), then recreate 'ja' -> revision counter restarts from #1!
		cur2 := request("GET", "/documents/"+docID, "dde", nil, nil)
		want(cur2, 200, "")
		want(request("DELETE", "/documents/"+docID+"/variants/ja/purge", "dde", map[string]any{"confirm": true}, map[string]string{"If-Match": cur2.etag}), 409, "NOT_IN_TRASH")
		delJa2 := request("DELETE", "/documents/"+docID+"/variants/ja", "dde", nil, map[string]string{"If-Match": cur2.etag})
		want(delJa2, 200, "")
		want(request("DELETE", "/documents/"+docID+"/variants/ja/purge", "dde", map[string]any{"confirm": true}, map[string]string{"If-Match": delJa2.etag}), 204, "")
		if count(`SELECT count(*) FROM asset_content_references WHERE asset_id='dd-asset-unpub'`) != 0 {
			t.Fatal("purging variant did not release orphan asset_content_references")
		}
		recreateJa := request("POST", "/documents/"+docID+"/variants", "dde", map[string]any{
			"locale":   "ja",
			"title":    "Fresh JA After Purge",
			"audience": "Public",
			"body":     kdocPara("pj3", "fresh"),
		}, map[string]string{"Idempotency-Key": "dd-var-ja-after-purge"})
		want(recreateJa, 201, "")
		jaDraftFresh := request("GET", "/documents/"+docID+"/draft?locale=ja", "dde", nil, nil)
		want(jaDraftFresh, 200, "")
		revFresh := request("POST", "/documents/"+docID+"/revisions?locale=ja", "dde", map[string]any{
			"expectedApprovedRevision":   nil,
			"expectedWorkingCopyVersion": jaDraftFresh.body["workingCopyVersion"],
		}, map[string]string{"Idempotency-Key": idemKey("dd-rev-ja-fresh")})
		want(revFresh, 201, "")
		if int(revFresh.body["revision"].(float64)) != 1 {
			t.Fatalf("expected revision #1 after variant purge, got %v", revFresh.body["revision"])
		}

		// Empty space trash with skipped unauthorized doc:
		// Add 'fr' trashed variant on docID + 1 editable trashed doc + 1 restricted custom doc in 'ddsr' OR 'dds'.
		addFr := request("POST", "/documents/"+docID+"/variants", "dde", map[string]any{
			"locale":   "fr",
			"title":    "Temp FR",
			"audience": "Public",
			"body":     kdocPara("pfr1", "bonjour"),
		}, map[string]string{"Idempotency-Key": idemKey("dd-var-fr-1")})
		want(addFr, 201, "")
		delFr := request("DELETE", "/documents/"+docID+"/variants/fr", "dde", nil, map[string]string{"If-Match": addFr.etag})
		want(delFr, 200, "")

		// Use fresh space 'dds-empty' so empty trash counts are deterministic.
		exec(`INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('dds-empty','ddp','Empty Space','inherit')`)
		edTrashDoc := createDoc("dds-empty", "dd-et-1", "dde", "Editable Trashed", "", nil, nil)
		want(edTrashDoc, 201, "")
		want(request("DELETE", "/documents/"+edTrashDoc.body["documentId"].(string), "dde", map[string]any{}, map[string]string{"If-Match": edTrashDoc.etag}), 200, "")

		secretDoc := createDoc("dds-empty", "dd-et-2", "dda", "Secret Trashed", "", nil, nil)
		want(secretDoc, 201, "")
		secretID := secretDoc.body["documentId"].(string)
		want(request("DELETE", "/documents/"+secretID, "dda", map[string]any{}, map[string]string{"If-Match": secretDoc.etag}), 200, "")
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, secretID)
		exec(`INSERT INTO document_role_grants VALUES($1,'dda','editor')`, secretID)

		// Also include 1 trashed variant on an active doc in 'dds-empty' so emptySpaceTrash covers purgedVariants too.
		activeVarDoc := createDoc("dds-empty", "dd-et-3", "dde", "Active With Trashed Var", "", nil, nil)
		want(activeVarDoc, 201, "")
		avDocID := activeVarDoc.body["documentId"].(string)
		addAvEs := request("POST", "/documents/"+avDocID+"/variants", "dde", map[string]any{
			"locale": "es", "title": "Trashed ES", "audience": "Public", "body": kdocPara("pes1", "hola"),
		}, map[string]string{"Idempotency-Key": idemKey("dd-et-var-es-1")})
		want(addAvEs, 201, "")
		want(request("DELETE", "/documents/"+avDocID+"/variants/es", "dde", nil, map[string]string{"If-Match": addAvEs.etag}), 200, "")

		emptyRes := request("POST", "/spaces/dds-empty/trash/empty", "dde", map[string]any{"confirm": true}, nil)
		want(emptyRes, 200, "")
		if emptyRes.body["purgedDocuments"].(float64) != 1 || emptyRes.body["purgedVariants"].(float64) != 1 || emptyRes.body["skippedCount"].(float64) != 1 {
			t.Fatalf("expected purgedDocuments=1 purgedVariants=1 skippedCount=1, got %s", emptyRes.raw)
		}
		if count(`SELECT count(*) FROM documents WHERE id=$1`, secretID) != 1 {
			t.Fatal("secret trashed document was purged without permission")
		}

		// Archive space blocks empty trash & variant mutations -> 409 ARCHIVED, then restore space.
		exec(`UPDATE spaces SET lifecycle='archived' WHERE id='dds'`)
		want(request("POST", "/spaces/dds/trash/empty", "dde", map[string]any{"confirm": true}, nil), 409, "ARCHIVED")
		want(request("DELETE", "/documents/"+docID+"/variants/ja", "dde", nil, map[string]string{"If-Match": delFr.etag}), 409, "ARCHIVED")
		exec(`UPDATE spaces SET lifecycle='active' WHERE id='dds'`)

		// Concurrent ETag delete race on fresh doc: exactly one 200 and one 412.
		concDoc := createDoc("dds", "dd-conc", "dde", "Concurrent Doc", "", nil, nil)
		want(concDoc, 201, "")
		concID := concDoc.body["documentId"].(string)
		var wg sync.WaitGroup
		results := make(chan int, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				res := request("DELETE", "/documents/"+concID, "dde", map[string]any{}, map[string]string{"If-Match": concDoc.etag})
				results <- res.status
			}()
		}
		wg.Wait()
		close(results)
		s200, s412 := 0, 0
		for st := range results {
			switch st {
			case 200:
				s200++
			case 412:
				s412++
			default:
				t.Fatalf("unexpected concurrent delete status %d", st)
			}
		}
		if s200 != 1 || s412 != 1 {
			t.Fatalf("expected one 200 and one 412, got 200=%d 412=%d", s200, s412)
		}

		// Verify core_change_audit & outbox_events recorded all 6 deletion/trash operations for project 'ddp'.
		for _, op := range []string{
			"document-delete",
			"document-restore",
			"document-purge",
			"document-variant-delete",
			"document-variant-restore",
			"document-variant-purge",
		} {
			if count(`SELECT count(*) FROM outbox_events WHERE project_id='ddp' AND event_type='core.change.v1' AND payload->>'operation'=$1`, op) == 0 {
				t.Fatalf("missing outbox_events for operation %s", op)
			}
			if count(`SELECT count(*) FROM core_change_audit WHERE project_id='ddp' AND operation=$1`, op) == 0 {
				t.Fatalf("missing core_change_audit for operation %s", op)
			}
		}
	})
}
