package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestApiDefinitionDeletionIntegration(t *testing.T) {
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
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var s string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&s); e != nil {
			t.Fatal(e)
		}
		return s
	}

	exec(`INSERT INTO organizations(id,name) VALUES('apdo','API Del Org');
 INSERT INTO users(id,display_name) VALUES('apda','API Del Admin'),('apde','API Del Editor');
 INSERT INTO organization_memberships VALUES('apdo','apda','administrator'),('apdo','apde','editor');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('apdp','apdo','API Del Project','en','apdm1');
 INSERT INTO project_memberships VALUES('apdp','apda','administrator'),('apdp','apde','editor');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('apdsp','apdp','API Docs Space','inherit');`)

	tokens := map[string]string{}
	for _, u := range []string{"apda", "apde"} {
		token := "apd-token-" + u + strings.Repeat("x", 40)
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
	meili, err := search.NewMeili(search.MeiliConfig{
		Endpoint: os.Getenv("DOCFABRIC_MEILISEARCH_URL"),
		APIKey:   os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY"),
	})
	if err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer srv.Close()
	client := &http.Client{Timeout: 30 * time.Second}

	request := func(op, method, path, user string, body any, headers map[string]string) liveProjectResult {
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
		var decoded map[string]any
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &decoded); e != nil {
				t.Fatalf("%d %s: %s", res.StatusCode, path, raw)
			}
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("missing no-store on %s %s", method, path)
		}
		if op != "" && res.StatusCode < 500 {
			h := map[string]string{"cache-control": res.Header.Get("Cache-Control")}
			for _, k := range []string{"Content-Type", "ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": op,
				"status":      res.StatusCode,
				"input":       map[string]any{"headers": h, "body": decoded},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: raw, etag: res.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("got %d %s, want %d %s", r.status, r.raw, status, code)
		}
	}
	keySeq := 0
	idem := func(prefix string) string {
		keySeq++
		return fmt.Sprintf("%s-key-%08d", prefix, keySeq)
	}

	specDoc := `openapi: 3.1.0
info: { title: Pets, version: 4.0.0 }
paths:
  /pets:
    get:
      operationId: listPets
      responses:
        "200": { description: ok }
`
	created := request("createApiDefinition", "POST", "/projects/apdp/api-definitions", "apde", map[string]any{
		"slug": "pets-api", "name": "Pets API", "description": "Searchable Pets API",
	}, map[string]string{"Idempotency-Key": idem("apd-create")})
	want(created, 201, "")
	apiID := created.body["apiDefinitionId"].(string)
	exec(`INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES
 ($1,1,'4.0.0','3.1.0','yaml',$2,length($2),repeat('e',64),'{"operations":1,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','apde')`, apiID, specDoc)

	// Document referencing apiID via apiRef.
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES('apddoc1','apdp','apdsp','dm1','api-ref-doc')`)
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES('apddoc1','apdsp','document',NULL,1,'apddoc1','snm1')`)
	exec(`INSERT INTO document_variants(document_id,locale) VALUES('apddoc1','en')`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES('apddoc1','en','dw1','Ref Doc','Public',$1::jsonb)`,
		fmt.Sprintf(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"apiRef","id":"ar1","attrs":{"apiDefinitionId":%q,"operationId":"listPets"}}]}`, apiID))

	// Active Site binding apiID via site_sources(api_definition).
	siteRes := request("createSite", "POST", "/projects/apdp/sites", "apda", map[string]any{
		"name": "API Portal", "template": "help-center", "ownerUserId": "apda",
	}, map[string]string{"Idempotency-Key": idem("apd-site")})
	want(siteRes, 201, "")
	siteID := siteRes.body["siteId"].(string)
	srcRes := request("getSiteSources", "GET", "/sites/"+siteID+"/sources", "apda", nil, nil)
	want(srcRes, 200, "")
	want(request("replaceSiteSources", "PUT", "/sites/"+siteID+"/sources", "apda", map[string]any{
		"sources": []any{map[string]any{"kind": "api_definition", "label": "Pets API", "spaceId": nil, "rootNodeId": nil, "apiDefinitionId": apiID}},
	}, map[string]string{"If-Match": srcRes.etag}), 200, "")

	buildHandler := worker.PublicationBuildHandler(pool, store)
	runBuild := func(buildID string) {
		t.Helper()
		var ev worker.Event
		if e := pool.QueryRow(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts FROM outbox_events WHERE aggregate_id=$1 AND payload->'target'->>'kind'='publication_build'`, buildID).
			Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); e != nil {
			t.Fatal(e)
		}
		if e := buildHandler(ctx, ev); e != nil {
			t.Fatal(e)
		}
	}
	pub1 := request("createSitePublication", "POST", "/sites/"+siteID+"/publications", "apda", map[string]any{}, map[string]string{"Idempotency-Key": idem("apd-pub1")})
	want(pub1, 201, "")
	pub1ID := pub1.body["publicationId"].(string)
	bld1 := request("createPublicationBuild", "POST", "/sites/"+siteID+"/publications/"+pub1ID+"/builds", "apda", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": idem("apd-bld1")})
	want(bld1, 201, "")
	build1ID := bld1.body["buildId"].(string)
	runBuild(build1ID)
	act1 := request("getSiteActivationComparison", "GET", "/sites/"+siteID+"/builds/"+build1ID+"/activation", "apda", nil, nil)
	want(act1, 200, "")
	want(request("activateSitePublication", "POST", "/sites/"+siteID+"/builds/"+build1ID+"/activation", "apda", map[string]any{
		"confirmed": true, "comparisonToken": act1.body["comparisonToken"],
	}, map[string]string{"Idempotency-Key": idem("apd-act1")}), 201, "")

	pub2 := request("createSitePublication", "POST", "/sites/"+siteID+"/publications", "apda", map[string]any{}, map[string]string{"Idempotency-Key": idem("apd-pub2")})
	want(pub2, 201, "")
	pub2ID := pub2.body["publicationId"].(string)
	bld2 := request("createPublicationBuild", "POST", "/sites/"+siteID+"/publications/"+pub2ID+"/builds", "apda", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": idem("apd-bld2")})
	want(bld2, 201, "")
	build2ID := bld2.body["buildId"].(string)
	runBuild(build2ID)
	act2 := request("getSiteActivationComparison", "GET", "/sites/"+siteID+"/builds/"+build2ID+"/activation", "apda", nil, nil)
	want(act2, 200, "")
	want(request("activateSitePublication", "POST", "/sites/"+siteID+"/builds/"+build2ID+"/activation", "apda", map[string]any{
		"confirmed": true, "comparisonToken": act2.body["comparisonToken"],
	}, map[string]string{"Idempotency-Key": idem("apd-act2")}), 201, "")

	// Meilisearch admin search projection helpers.
	adminHandler := worker.AdminSearchProjectionHandler(pool, meili, slog.Default())
	drainAdminOutbox := func(projectID string) {
		t.Helper()
		rows, e := pool.Query(ctx, `SELECT id,project_id,event_type,aggregate_id,payload FROM outbox_events
 WHERE project_id=$1 AND event_type='core.change.v1' AND id NOT IN (SELECT event_id FROM search_projection_inbox WHERE consumer=$2)
 ORDER BY occurred_at, id`, projectID, search.AdminSearchConsumer)
		if e != nil {
			t.Fatal(e)
		}
		var evs []worker.Event
		for rows.Next() {
			var ev worker.Event
			if e = rows.Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload); e != nil {
				rows.Close()
				t.Fatal(e)
			}
			evs = append(evs, ev)
		}
		rows.Close()
		for _, ev := range evs {
			if e = adminHandler(ctx, ev); e != nil {
				t.Fatalf("admin projection failed on %s: %v", ev.ID, e)
			}
		}
	}
	searchApiHit := func(projectID, targetID string) bool {
		t.Helper()
		res, e := meili.SearchAdmin(ctx, search.SearchQueryParams{
			Q:      "",
			Filter: fmt.Sprintf("projectId = %q AND apiDefinitionId = %q", projectID, targetID),
			Limit:  10,
		})
		if e != nil {
			t.Fatal(e)
		}
		return len(res.Hits) > 0
	}

	drainAdminOutbox("apdp")
	if !searchApiHit("apdp", apiID) {
		t.Fatal("expected active API definition in Meilisearch admin index")
	}

	// Preflight reports revisionCount=1, referencingDocumentCount=1, and site_source_api_definition binding.
	preEd := request("getApiDefinitionDeletePreflight", "GET", "/api-definitions/"+apiID+"/delete-preflight", "apde", nil, nil)
	want(preEd, 200, "")
	if preEd.body["revisionCount"].(float64) != 1 || preEd.body["referencingDocumentCount"].(float64) != 1 ||
		preEd.body["canForceUnbindSites"] != false || len(preEd.body["activeSiteBindings"].([]any)) != 1 {
		t.Fatalf("unexpected editor preflight: %s", preEd.raw)
	}
	preAdm := request("getApiDefinitionDeletePreflight", "GET", "/api-definitions/"+apiID+"/delete-preflight", "apda", nil, nil)
	want(preAdm, 200, "")
	if preAdm.body["canForceUnbindSites"] != true {
		t.Fatalf("expected canForceUnbindSites=true for admin: %s", preAdm.raw)
	}

	// Non-forced -> 409 NODE_IN_USE; Editor force:true -> 403 FORBIDDEN; Admin force:true -> 200 atomically unbinds site!
	admCur := request("getApiDefinition", "GET", "/api-definitions/"+apiID, "apda", nil, nil)
	want(admCur, 200, "")
	edCur := request("getApiDefinition", "GET", "/api-definitions/"+apiID, "apde", nil, nil)
	want(edCur, 200, "")
	want(request("deleteApiDefinition", "DELETE", "/api-definitions/"+apiID, "apda", nil, map[string]string{"If-Match": admCur.etag}), 409, "NODE_IN_USE")
	want(request("deleteApiDefinition", "DELETE", "/api-definitions/"+apiID, "apde", map[string]any{"force": true}, map[string]string{"If-Match": edCur.etag}), 403, "FORBIDDEN")
	forcedDel := request("deleteApiDefinition", "DELETE", "/api-definitions/"+apiID, "apda", map[string]any{"force": true}, map[string]string{"If-Match": admCur.etag})
	want(forcedDel, 200, "")
	if len(forcedDel.body["unboundSiteIds"].([]any)) != 1 || forcedDel.body["unboundSiteIds"].([]any)[0] != siteID {
		t.Fatalf("expected unboundSiteIds=[%s], got %s", siteID, forcedDel.raw)
	}
	srcAfter := request("getSiteSources", "GET", "/sites/"+siteID+"/sources", "apda", nil, nil)
	want(srcAfter, 200, "")
	if len(srcAfter.body["sources"].([]any)) != 0 {
		t.Fatalf("expected site sources cleared after force delete, got %s", srcAfter.raw)
	}

	// Meilisearch immediately removes trashed API definition; document_health reports target_unavailable.
	drainAdminOutbox("apdp")
	if searchApiHit("apdp", apiID) {
		t.Fatal("trashed API definition must be removed from Meilisearch")
	}
	healthRes := request("getDocumentHealth", "GET", "/documents/apddoc1/health", "apda", nil, nil)
	want(healthRes, 200, "")
	if healthRes.body["summary"].(map[string]any)["broken"].(float64) < 1 {
		t.Fatalf("expected health broken count >= 1 for trashed apiRef, got %s", healthRes.raw)
	}

	// Restore re-indexes into Meilisearch; then trash + purge preserves historical publication_api_payloads & rollback!
	trash1 := request("listProjectApiDefinitionTrash", "GET", "/projects/apdp/api-definitions/trash", "apda", nil, nil)
	want(trash1, 200, "")
	trashedETag1 := trash1.body["items"].([]any)[0].(map[string]any)["etag"].(string)
	restored := request("restoreApiDefinition", "POST", "/api-definitions/"+apiID+"/restore", "apda", nil, map[string]string{"If-Match": trashedETag1})
	want(restored, 200, "")
	drainAdminOutbox("apdp")
	if !searchApiHit("apdp", apiID) {
		t.Fatal("restored API definition must be re-indexed in Meilisearch")
	}

	want(request("deleteApiDefinition", "DELETE", "/api-definitions/"+apiID, "apda", nil, map[string]string{"If-Match": restored.etag}), 200, "")
	trash2 := request("listProjectApiDefinitionTrash", "GET", "/projects/apdp/api-definitions/trash", "apda", nil, nil)
	want(trash2, 200, "")
	trashedETag2 := trash2.body["items"].([]any)[0].(map[string]any)["etag"].(string)
	want(request("purgeApiDefinition", "DELETE", "/api-definitions/"+apiID+"/purge", "apda", map[string]any{"confirm": true}, map[string]string{"If-Match": trashedETag2}), 204, "")
	if scalar("SELECT count(*)::text FROM api_definitions WHERE id=$1", apiID) != "0" ||
		scalar("SELECT count(*)::text FROM api_definition_revisions WHERE api_definition_id=$1", apiID) != "0" {
		t.Fatal("purged API definition or revisions lingered")
	}
	if scalar("SELECT count(*)::text FROM publication_api_payloads WHERE api_definition_id=$1", apiID) == "0" {
		t.Fatal("purging API definition must NOT break historical publication_api_payloads")
	}
	drainAdminOutbox("apdp")
	if searchApiHit("apdp", apiID) {
		t.Fatal("purged API definition must not linger in Meilisearch")
	}
	if _, _, recErr := search.ReconcileProject(ctx, pool, meili, "apdp"); recErr != nil {
		t.Fatalf("ReconcileProject failed: %v", recErr)
	}
	rbComp := request("getSiteRollbackComparison", "GET", "/sites/"+siteID+"/builds/"+build1ID+"/rollback", "apda", nil, nil)
	want(rbComp, 200, "")
	want(request("rollbackSitePublication", "POST", "/sites/"+siteID+"/builds/"+build1ID+"/rollback", "apda", map[string]any{
		"comparisonToken": rbComp.body["comparisonToken"],
		"confirmed":       true,
		"policyConfirmed": true,
		"reason":          "rollback survives API purge",
	}, map[string]string{"Idempotency-Key": idem("apd-rb")}), 201, "")
}
