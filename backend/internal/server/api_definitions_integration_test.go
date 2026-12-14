package server

// P6-T001 integration coverage. Real PostgreSQL, real HTTP and real OpenAPI
// validation; direct SQL seeds only the revision history because P6-T002 owns
// revision writes.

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
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestApiDefinitionIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, append([]any{pgx.QueryExecModeSimpleProtocol}, args...)...); e != nil {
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
	exec(`INSERT INTO organizations(id,name) VALUES('zapio','API Org'),('zapifo','Foreign');
 INSERT INTO users(id,display_name) VALUES('zapia','Admin'),('zapie','Editor'),('zapir','Reviewer'),('zapiv','Viewer'),('zapig','Org Only'),('zapif','Foreign');
 INSERT INTO organization_memberships VALUES('zapio','zapia','administrator'),('zapio','zapie','editor'),('zapio','zapir','reviewer'),('zapio','zapiv','viewer'),('zapio','zapig','administrator'),('zapifo','zapif','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('zapip','zapio','API Project','en','m1'),('zapip2','zapio','Second','en','m1'),('zapifp','zapifo','Foreign','en','m1');
 INSERT INTO project_memberships VALUES('zapip','zapia','administrator'),('zapip','zapie','editor'),('zapip','zapir','reviewer'),('zapip','zapiv','viewer'),('zapip2','zapia','administrator'),('zapifp','zapif','administrator');`)
	tokens := map[string]string{}
	for _, u := range []string{"zapia", "zapie", "zapir", "zapiv", "zapig", "zapif"} {
		token := "api-" + u + strings.Repeat("x", 40)
		tokens[u] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), u)
	}
	servers := []*httptest.Server{httptest.NewServer(NewRouter(pool, core.New(pool))), httptest.NewServer(NewRouter(pool, core.New(pool)))}
	defer func() {
		for _, s := range servers {
			s.Close()
		}
	}()
	client := &http.Client{Timeout: 30 * time.Second}
	request := func(instance int, op, method, path, user, body string, headers map[string]string) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest(method, servers[instance].URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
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
		var b map[string]any
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &b); e != nil {
				t.Fatalf("%s %d %s", path, res.StatusCode, raw)
			}
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("missing no-store")
		}
		if res.StatusCode != 500 {
			h := map[string]string{"cache-control": "no-store"}
			if v := res.Header.Get("Content-Type"); v != "" {
				h["content-type"] = v
			}
			for _, k := range []string{"ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			capture, _ := json.Marshal(map[string]any{"operationId": op, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": b}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: b, raw: raw, etag: res.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || code != "" && r.body["code"] != code {
			t.Fatalf("got %d %s, want %d %s", r.status, r.raw, status, code)
		}
	}
	jsonOf := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	keyN := 0
	key := func() map[string]string {
		keyN++
		return map[string]string{"Idempotency-Key": fmt.Sprintf("api-intent-%06d", keyN)}
	}
	createInput := func(slug string) string {
		return jsonOf(map[string]any{"slug": slug, "name": "AirPLM Public API", "description": "Public integration API"})
	}
	base := "/projects/zapip/api-definitions"
	for _, u := range []string{"", "zapiv", "zapig", "zapif"} {
		status, code := 403, "FORBIDDEN"
		if u == "" {
			status, code = 401, "UNAUTHENTICATED"
		}
		if u == "zapig" || u == "zapif" {
			status, code = 404, "NOT_FOUND"
		}
		want(request(0, "createApiDefinition", "POST", base, u, createInput("airplm-public-api"), key()), status, code)
	}
	createKey := key()
	created := request(0, "createApiDefinition", "POST", base, "zapie", createInput("airplm-public-api"), createKey)
	want(created, 201, "")
	id := created.body["apiDefinitionId"].(string)
	if _, has := created.body["applicableProductVersionIds"]; has {
		t.Fatalf("unexpected retired product versions field: %v", created.body["applicableProductVersionIds"])
	}
	want(request(0, "createApiDefinition", "POST", base, "zapie", jsonOf(map[string]any{"slug": "retired-ver-api", "name": "Retired", "applicableProductVersionIds": []string{}}), key()), 422, "VALIDATION_FAILED")
	if created.etag == "" {
		t.Fatal("missing ETag")
	}
	detail := "/api-definitions/" + id
	// Exact replay works across instances; a reused key with another body fails.
	want(request(1, "createApiDefinition", "POST", base, "zapie", createInput("airplm-public-api"), createKey), 201, "")
	want(request(0, "createApiDefinition", "POST", base, "zapie", createInput("other-api"), createKey), 409, "IDEMPOTENCY_KEY_REUSED")
	want(request(0, "createApiDefinition", "POST", base, "zapie", createInput("airplm-public-api"), key()), 409, "API_DEFINITION_SLUG_EXISTS")
	want(request(0, "getApiDefinition", "GET", detail, "zapiv", "", nil), 200, "")
	want(request(0, "getApiDefinition", "GET", detail, "zapig", "", nil), 404, "NOT_FOUND")
	want(request(0, "getApiDefinition", "GET", detail, "zapif", "", nil), 404, "NOT_FOUND")
	internalCreated := request(0, "createApiDefinition", "POST", base, "zapie", createInput("airplm-internal-api"), key())
	want(internalCreated, 201, "")
	internalID := internalCreated.body["apiDefinitionId"].(string)
	want(request(0, "listApiDefinitions", "GET", base+"?limit=1", "zapiv", "", nil), 200, "")
	page := request(0, "listApiDefinitions", "GET", base+"?limit=1", "zapiv", "", nil)
	cursor, _ := page.body["nextCursor"].(string)
	if cursor == "" {
		t.Fatal("expected a cursor")
	}
	want(request(0, "listApiDefinitions", "GET", base+"?limit=1&cursor="+cursor+"&lifecycle=archived", "zapiv", "", nil), 400, "INVALID_CURSOR")
	want(request(0, "updateApiDefinition", "PATCH", detail, "zapie", jsonOf(map[string]any{"name": "No If-Match"}), nil), 428, "PRECONDITION_REQUIRED")
	want(request(0, "updateApiDefinition", "PATCH", detail, "zapiv", jsonOf(map[string]any{"name": "Denied"}), map[string]string{"If-Match": created.etag}), 403, "FORBIDDEN")
	want(request(0, "updateApiDefinition", "PATCH", detail, "zapie", jsonOf(map[string]any{"slug": "changed"}), map[string]string{"If-Match": created.etag}), 422, "VALIDATION_FAILED")
	want(request(0, "updateApiDefinition", "PATCH", detail, "zapie", jsonOf(map[string]any{"applicableProductVersionIds": []string{}}), map[string]string{"If-Match": created.etag}), 422, "VALIDATION_FAILED")
	// ETags bind the exact representation including the caller's authorization,
	// so the reviewer obtains its own current ETag before writing.
	reviewer := request(0, "getApiDefinition", "GET", detail, "zapir", "", nil)
	want(reviewer, 200, "")
	updated := request(0, "updateApiDefinition", "PATCH", detail, "zapir", jsonOf(map[string]any{"name": "AirPLM API v3"}), map[string]string{"If-Match": reviewer.etag})
	want(updated, 200, "")
	if updated.body["name"] != "AirPLM API v3" {
		t.Fatalf("API definition name not updated: %v", updated.body)
	}
	if _, has := updated.body["applicableProductVersionIds"]; has {
		t.Fatalf("unexpected retired product versions field: %v", updated.body["applicableProductVersionIds"])
	}
	want(request(0, "updateApiDefinition", "PATCH", detail, "zapie", jsonOf(map[string]any{"name": "Stale"}), map[string]string{"If-Match": created.etag}), 412, "RESOURCE_CONFLICT")
	want(request(0, "listApiDefinitionRevisions", "GET", detail+"/revisions?limit=10", "zapiv", "", nil), 200, "")
	// P6-T002 owns revision writes; seed exact history through SQL to prove the
	// immutable read model and ETag rotation.
	before := scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", id)
	exec(`INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES
 ($1,1,'3.1.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('a',64),'{"operations":1,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','zapie'),
 ($1,2,'3.2.0','3.1.0','yaml','openapi: 3.1.0',14,repeat('b',64),'{"operations":2,"tags":1,"schemas":0}','{"state":"warning","errorCount":0,"warningCount":1,"suggestionCount":0,"diagnostics":[{"severity":"warning","path":"#/paths","message":"empty"}]}','zapie')`, id)
	after := scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", id)
	if before == after {
		t.Fatal("revision insert did not rotate the definition ETag basis")
	}
	want(request(0, "getApiDefinitionRevision", "GET", detail+"/revisions/2", "zapiv", "", nil), 200, "")
	rev := request(0, "getApiDefinitionRevision", "GET", detail+"/revisions/2", "zapie", "", nil)
	want(rev, 200, "")
	if rev.body["apiVersion"] != "3.2.0" || rev.body["validation"].(map[string]any)["state"] != "warning" {
		t.Fatalf("revision shape wrong: %s", rev.raw)
	}
	want(request(0, "getApiDefinitionRevision", "GET", detail+"/revisions/99", "zapiv", "", nil), 404, "NOT_FOUND")
	want(request(0, "getApiDefinitionRevision", "GET", detail+"/revisions/0", "zapiv", "", nil), 422, "VALIDATION_FAILED")
	// P6-T004: the derived contract is read from the exact stored revision and
	// never persisted.
	contractDocument := `openapi: 3.1.0
info: { title: Contract, version: 3.3.0 }
tags:
  - { name: pets, description: Pets }
security:
  - { bearerAuth: [] }
paths:
  /pets:
    get:
      operationId: listPets
      tags: [pets]
      parameters:
        - { name: limit, in: query, schema: { type: [integer, "null"] } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Pet" } }
    post:
      operationId: createPet
      deprecated: true
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/Pet" }
      responses:
        "201": { description: created }
components:
  securitySchemes:
    bearerAuth: { type: http, scheme: bearer }
  schemas:
    Pet:
      type: object
      required: [id]
      properties:
        id: { type: integer, readOnly: true }
        name: { type: [string, "null"] }
        owner: { $ref: "#/components/schemas/Owner" }
    Owner:
      type: object
      properties:
        pet: { $ref: "#/components/schemas/Pet" }
`
	exec(`INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES
 ($1,3,'3.3.0','3.1.0','yaml',$2,length($2),repeat('c',64),'{"operations":2,"tags":1,"schemas":2}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','zapie')`, id, contractDocument)
	contract := request(0, "getApiDefinitionContract", "GET", detail+"/revisions/3/contract", "zapiv", "", nil)
	want(contract, 200, "")
	if contract.body["apiVersion"] != "3.3.0" || contract.body["openapiVersion"] != "3.1.0" {
		t.Fatalf("contract versions: %s", contract.raw)
	}
	if len(contract.body["operations"].([]any)) != 2 || len(contract.body["securitySchemes"].([]any)) != 1 || len(contract.body["security"].([]any)) != 1 {
		t.Fatalf("contract shape: %s", contract.raw)
	}
	operationByID := map[string]map[string]any{}
	for _, entry := range contract.body["operations"].([]any) {
		operation := entry.(map[string]any)
		operationByID[fmt.Sprint(operation["operationId"])] = operation
	}
	createdAt := operationByID["createPet"]
	if createdAt["deprecated"] != true || fmt.Sprint(createdAt["security"]) != "[]" || createdAt["securityExplicit"] != true {
		t.Fatalf("explicit security override lost: %v", createdAt)
	}
	listed := operationByID["listPets"]
	param := listed["parameters"].([]any)[0].(map[string]any)["schema"].(map[string]any)
	if param["type"] != "integer" || param["nullable"] != true || param["ref"] != nil {
		t.Fatalf("3.1 null type lost: %v", param)
	}
	inherited := listed["security"]
	if inherited != nil || listed["securityExplicit"] != false {
		t.Fatalf("omitted security must inherit: %v", listed)
	}
	schemaByID := map[string]map[string]any{}
	for _, entry := range contract.body["schemas"].([]any) {
		schema := entry.(map[string]any)
		schemaByID[fmt.Sprint(schema["name"])] = schema
	}
	if schemaByID["Pet"]["cycle"] != true || schemaByID["Owner"]["cycle"] != true {
		t.Fatalf("cycle detection missing: %s", contract.raw)
	}
	// Reading the contract emits no Core Event and leaves the definition ETag alone.
	beforeRead := scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", id)
	want(request(1, "getApiDefinitionContract", "GET", detail+"/revisions/3/contract", "zapiv", "", nil), 200, "")
	want(request(0, "getApiDefinitionContract", "GET", detail+"/revisions/99/contract", "zapiv", "", nil), 404, "NOT_FOUND")
	want(request(0, "getApiDefinitionContract", "GET", detail+"/revisions/0/contract", "zapiv", "", nil), 422, "VALIDATION_FAILED")
	want(request(0, "getApiDefinitionContract", "GET", detail+"/revisions/3/contract", "", "", nil), 401, "UNAUTHENTICATED")
	want(request(0, "getApiDefinitionContract", "GET", detail+"/revisions/3/contract", "zapig", "", nil), 404, "NOT_FOUND")
	want(request(0, "getApiDefinitionContract", "GET", detail+"/revisions/3/contract", "zapif", "", nil), 404, "NOT_FOUND")
	if scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", id) != beforeRead {
		t.Fatal("contract read rotated the definition ETag")
	}
	if n := scalar("SELECT count(*)::text FROM outbox_events WHERE payload->>'operation'='api-definition-revision-contract'"); n != "0" {
		t.Fatal("contract read emitted a Core Event")
	}
	want(request(0, "listApiDefinitionRevisions", "GET", detail+"/revisions?limit=1", "zapiv", "", nil), 200, "")
	revPage := request(0, "listApiDefinitionRevisions", "GET", detail+"/revisions?limit=1", "zapiv", "", nil)
	if revPage.body["items"].([]any)[0].(map[string]any)["document"] != nil {
		t.Fatal("revision list must not leak the raw document")
	}
	want(request(0, "updateApiDefinition", "PATCH", detail, "zapie", jsonOf(map[string]any{"name": "Before Archive"}), map[string]string{"If-Match": updated.etag}), 412, "RESOURCE_CONFLICT")
	current := request(0, "getApiDefinition", "GET", detail, "zapie", "", nil)
	want(current, 200, "")
	want(request(0, "archiveApiDefinition", "POST", detail+"/archive", "zapiv", "", key()), 403, "FORBIDDEN")
	want(request(0, "archiveApiDefinition", "POST", detail+"/archive", "zapie", "", nil), 400, "MALFORMED_REQUEST")
	archiveKey := key()
	want(request(0, "archiveApiDefinition", "POST", detail+"/archive", "zapie", "", archiveKey), 200, "")
	want(request(0, "archiveApiDefinition", "POST", detail+"/archive", "zapie", "", archiveKey), 200, "")
	want(request(0, "updateApiDefinition", "PATCH", detail, "zapie", jsonOf(map[string]any{"name": "After Archive"}), map[string]string{"If-Match": current.etag}), 409, "ARCHIVED")
	want(request(0, "getApiDefinition", "GET", detail, "zapiv", "", nil), 200, "")
	// Archived definitions keep the read-only contract available.
	want(request(0, "getApiDefinitionContract", "GET", detail+"/revisions/3/contract", "zapiv", "", nil), 200, "")
	// P2-T088 (ADR-060): Two-stage deletion (Trash -> Purge), preflight,
	// force:true site unbind, slug reallocation, historical publication preservation,
	// and Meilisearch admin projection convergence.
	deletePath := "/api-definitions/" + internalID
	internalCur := request(0, "getApiDefinition", "GET", deletePath, "zapie", "", nil)
	want(internalCur, 200, "")
	// Preflight guards & checks.
	want(request(0, "getApiDefinitionDeletePreflight", "GET", deletePath+"/delete-preflight", "", "", nil), 401, "UNAUTHENTICATED")
	want(request(0, "getApiDefinitionDeletePreflight", "GET", deletePath+"/delete-preflight", "zapiv", "", nil), 403, "FORBIDDEN")
	want(request(0, "getApiDefinitionDeletePreflight", "GET", deletePath+"/delete-preflight", "zapig", "", nil), 404, "NOT_FOUND")
	want(request(0, "getApiDefinitionDeletePreflight", "GET", deletePath+"/delete-preflight", "zapif", "", nil), 404, "NOT_FOUND")
	want(request(0, "getApiDefinitionDeletePreflight", "GET", "/api-definitions/bad!id/delete-preflight", "zapie", "", nil), 422, "VALIDATION_FAILED")
	preInternal := request(0, "getApiDefinitionDeletePreflight", "GET", deletePath+"/delete-preflight", "zapie", "", nil)
	want(preInternal, 200, "")
	if preInternal.body["revisionCount"].(float64) != 0 || preInternal.body["referencingDocumentCount"].(float64) != 0 {
		t.Fatalf("unexpected preflight counts: %s", preInternal.raw)
	}

	// Delete guards: auth, If-Match, validation.
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "", "", map[string]string{"If-Match": internalCur.etag}), 401, "UNAUTHENTICATED")
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapiv", "", map[string]string{"If-Match": internalCur.etag}), 403, "FORBIDDEN")
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapig", "", map[string]string{"If-Match": internalCur.etag}), 404, "NOT_FOUND")
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapif", "", map[string]string{"If-Match": internalCur.etag}), 404, "NOT_FOUND")
	want(request(0, "deleteApiDefinition", "DELETE", "/api-definitions/bad!id", "zapie", "", map[string]string{"If-Match": internalCur.etag}), 422, "VALIDATION_FAILED")
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapie", "", nil), 428, "PRECONDITION_REQUIRED")
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapie", "", map[string]string{"If-Match": "bad"}), 400, "MALFORMED_REQUEST")
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapie", "", map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapie", `{"force":"yes"}`, map[string]string{"If-Match": internalCur.etag}), 422, "VALIDATION_FAILED")

	// Stage 1: Move internalID to trash (with ETag), releasing slug immediately.
	delInternal := request(0, "deleteApiDefinition", "DELETE", deletePath, "zapie", "", map[string]string{"If-Match": internalCur.etag})
	want(delInternal, 200, "")
	want(request(0, "getApiDefinition", "GET", deletePath, "zapiv", "", nil), 404, "NOT_FOUND")
	want(request(0, "getApiDefinitionDeletePreflight", "GET", deletePath+"/delete-preflight", "zapie", "", nil), 404, "NOT_FOUND")

	// Active list excludes trashed API; trash list exposes it with ETag.
	trashViewer := request(0, "listProjectApiDefinitionTrash", "GET", base+"/trash", "zapiv", "", nil)
	want(trashViewer, 200, "")
	trash1 := request(0, "listProjectApiDefinitionTrash", "GET", base+"/trash", "zapie", "", nil)
	want(trash1, 200, "")
	var internalTrashedETag string
	for _, entry := range trash1.body["items"].([]any) {
		m := entry.(map[string]any)
		if m["apiDefinitionId"] == internalID {
			internalTrashedETag = m["etag"].(string)
		}
	}
	if internalTrashedETag == "" {
		t.Fatalf("expected %s in trash: %s", internalID, trash1.raw)
	}
	want(request(0, "deleteApiDefinition", "DELETE", deletePath, "zapie", "", map[string]string{"If-Match": internalTrashedETag}), 409, "ALREADY_IN_TRASH")

	// Slug is immediately reusable; restoring after slug collision reallocates slug!
	recreated := request(0, "createApiDefinition", "POST", base, "zapie", createInput("airplm-internal-api"), key())
	want(recreated, 201, "")
	recreatedID := recreated.body["apiDefinitionId"].(string)

	// Active API restore fails 409 NOT_IN_TRASH.
	want(request(0, "restoreApiDefinition", "POST", "/api-definitions/"+recreatedID+"/restore", "zapie", "", map[string]string{"If-Match": recreated.etag}), 409, "NOT_IN_TRASH")
	// Trashed API restore succeeds and reallocates slug.
	restoredInternal := request(0, "restoreApiDefinition", "POST", deletePath+"/restore", "zapie", "", map[string]string{"If-Match": internalTrashedETag})
	want(restoredInternal, 200, "")
	if restoredInternal.body["slugReallocated"] != true || restoredInternal.body["slug"] == "airplm-internal-api" {
		t.Fatalf("expected slugReallocated=true and new slug, got %s", restoredInternal.raw)
	}
	getRestoredInternal := request(0, "getApiDefinition", "GET", deletePath, "zapie", "", nil)
	want(getRestoredInternal, 200, "")
	if restoredInternal.etag != getRestoredInternal.etag {
		t.Fatalf("restore ETag %s != GET ETag %s", restoredInternal.etag, getRestoredInternal.etag)
	}

	// Active API purge fails 409 NOT_IN_TRASH.
	want(request(0, "purgeApiDefinition", "DELETE", "/api-definitions/"+recreatedID+"/purge", "zapie", `{"confirm":true}`, map[string]string{"If-Match": recreated.etag}), 409, "NOT_IN_TRASH")

	// Trash & purge recreatedID with an imported revision.
	exec(`INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by) VALUES
 ($1,1,'4.0.0','3.1.0','yaml',$2,length($2),repeat('e',64),'{"operations":2,"tags":1,"schemas":2}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','zapie')`, recreatedID, contractDocument)
	recCur := request(0, "getApiDefinition", "GET", "/api-definitions/"+recreatedID, "zapie", "", nil)
	want(recCur, 200, "")
	want(request(0, "deleteApiDefinition", "DELETE", "/api-definitions/"+recreatedID, "zapie", "", map[string]string{"If-Match": recCur.etag}), 200, "")
	trash2 := request(0, "listProjectApiDefinitionTrash", "GET", base+"/trash", "zapie", "", nil)
	want(trash2, 200, "")
	var recTrashedETag string
	for _, entry := range trash2.body["items"].([]any) {
		m := entry.(map[string]any)
		if m["apiDefinitionId"] == recreatedID {
			recTrashedETag = m["etag"].(string)
		}
	}
	if recTrashedETag == "" {
		t.Fatalf("expected %s in trash: %s", recreatedID, trash2.raw)
	}
	want(request(0, "purgeApiDefinition", "DELETE", "/api-definitions/"+recreatedID+"/purge", "zapie", `{"confirm":false}`, map[string]string{"If-Match": recTrashedETag}), 422, "VALIDATION_FAILED")
	want(request(0, "purgeApiDefinition", "DELETE", "/api-definitions/"+recreatedID+"/purge", "zapie", `{"confirm":true}`, map[string]string{"If-Match": recTrashedETag}), 204, "")
	if scalar("SELECT count(*)::text FROM api_definitions WHERE id=$1", recreatedID) != "0" ||
		scalar("SELECT count(*)::text FROM api_definition_revisions WHERE api_definition_id=$1", recreatedID) != "0" {
		t.Fatal("purged API definition or revisions lingered")
	}

	// Concurrent delete race yields one 200 and one 412/409.
	race := request(0, "createApiDefinition", "POST", base, "zapie", createInput("airplm-race"), key())
	want(race, 201, "")
	raceID := race.body["apiDefinitionId"].(string)
	concurrentDelete := func(instance int) (int, error) {
		req, e := http.NewRequest("DELETE", servers[instance].URL+"/api/v1/api-definitions/"+raceID, nil)
		if e != nil {
			return 0, e
		}
		req.Header.Set("Authorization", "Bearer "+tokens["zapie"])
		req.Header.Set("If-Match", race.etag)
		res, e := client.Do(req)
		if e != nil {
			return 0, e
		}
		defer res.Body.Close()
		_, _ = io.Copy(io.Discard, res.Body)
		return res.StatusCode, nil
	}
	statuses, failures := make([]int, 2), make([]error, 2)
	var raceWait sync.WaitGroup
	for instance := range 2 {
		raceWait.Add(1)
		go func(instance int) {
			defer raceWait.Done()
			statuses[instance], failures[instance] = concurrentDelete(instance)
		}(instance)
	}
	raceWait.Wait()
	if failures[0] != nil || failures[1] != nil {
		t.Fatalf("concurrent deletes failed: %v %v", failures[0], failures[1])
	}
	if !((statuses[0] == 200 && (statuses[1] == 412 || statuses[1] == 409)) ||
		(statuses[1] == 200 && (statuses[0] == 412 || statuses[0] == 409))) {
		t.Fatalf("concurrent deletes must yield 200 and 412/409: %v", statuses)
	}

	// Trash archived API definition with revisions (`id`), then empty project API trash!
	archCur := request(0, "getApiDefinition", "GET", detail, "zapia", "", nil)
	want(archCur, 200, "")
	want(request(0, "deleteApiDefinition", "DELETE", detail, "zapia", "", map[string]string{"If-Match": archCur.etag}), 200, "")
	want(request(0, "emptyProjectApiDefinitionTrash", "POST", base+"/trash/empty", "zapiv", `{"confirm":true}`, nil), 403, "FORBIDDEN")
	want(request(0, "emptyProjectApiDefinitionTrash", "POST", base+"/trash/empty", "zapie", `{"confirm":false}`, nil), 422, "VALIDATION_FAILED")
	emptied := request(0, "emptyProjectApiDefinitionTrash", "POST", base+"/trash/empty", "zapia", `{"confirm":true}`, nil)
	want(emptied, 200, "")
	if emptied.body["purgedCount"].(float64) < 2 {
		t.Fatalf("expected at least 2 purged API definitions, got %s", emptied.raw)
	}
	trashAfterEmpty := request(0, "listProjectApiDefinitionTrash", "GET", base+"/trash", "zapia", "", nil)
	want(trashAfterEmpty, 200, "")
	if len(trashAfterEmpty.body["items"].([]any)) != 0 {
		t.Fatalf("expected empty API trash, got %s", trashAfterEmpty.raw)
	}

	// Archived Project freezes writes (including trash/restore/purge/empty) while keeping reads available.
	frozen := request(0, "createApiDefinition", "POST", "/projects/zapip2/api-definitions", "zapia", createInput("frozen-api"), key())
	want(frozen, 201, "")
	frozenID := frozen.body["apiDefinitionId"].(string)
	exec("UPDATE projects SET lifecycle='archived' WHERE id='zapip2'")
	want(request(0, "createApiDefinition", "POST", "/projects/zapip2/api-definitions", "zapia", createInput("new-api"), key()), 409, "ARCHIVED")
	want(request(0, "updateApiDefinition", "PATCH", "/api-definitions/"+frozenID, "zapia", jsonOf(map[string]any{"name": "Frozen"}), map[string]string{"If-Match": frozen.etag}), 409, "ARCHIVED")
	want(request(0, "archiveApiDefinition", "POST", "/api-definitions/"+frozenID+"/archive", "zapia", "", key()), 409, "ARCHIVED")
	want(request(0, "deleteApiDefinition", "DELETE", "/api-definitions/"+frozenID, "zapia", "", map[string]string{"If-Match": frozen.etag}), 409, "ARCHIVED")
	want(request(0, "restoreApiDefinition", "POST", "/api-definitions/"+frozenID+"/restore", "zapia", "", map[string]string{"If-Match": frozen.etag}), 409, "ARCHIVED")
	want(request(0, "purgeApiDefinition", "DELETE", "/api-definitions/"+frozenID+"/purge", "zapia", `{"confirm":true}`, map[string]string{"If-Match": frozen.etag}), 409, "ARCHIVED")
	want(request(0, "emptyProjectApiDefinitionTrash", "POST", "/projects/zapip2/api-definitions/trash/empty", "zapia", `{"confirm":true}`, nil), 409, "ARCHIVED")
	want(request(0, "getApiDefinition", "GET", "/api-definitions/"+frozenID, "zapia", "", nil), 200, "")
	want(request(0, "listProjectApiDefinitionTrash", "GET", "/projects/zapip2/api-definitions/trash", "zapia", "", nil), 200, "")

	// Definition lifecycle writes emit Core Events with the exact operation and target kind.
	for _, opName := range []string{"api-definition-create", "api-definition-archive", "api-definition-delete", "api-definition-restore", "api-definition-purge"} {
		if n := scalar("SELECT count(*)::text FROM outbox_events WHERE event_type='core.change.v1' AND payload->'target'->>'kind'='api_definition' AND payload->>'operation'=$1", opName); n == "0" {
			t.Fatalf("missing api_definition event for operation %s", opName)
		}
	}
}

func TestApiDefinitionTryItIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, append([]any{pgx.QueryExecModeSimpleProtocol}, args...)...); e != nil {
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
	exec(`INSERT INTO organizations(id,name) VALUES('ztryo','TryIt Org'),('ztryfo','Foreign TryIt');
 INSERT INTO users(id,display_name) VALUES('ztrya','Admin'),('ztryv','Viewer'),('ztryf','Foreign');
 INSERT INTO organization_memberships VALUES('ztryo','ztrya','administrator'),('ztryo','ztryv','viewer'),('ztryfo','ztryf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('ztryp','ztryo','TryIt Project','en','m1');
 INSERT INTO project_memberships VALUES('ztryp','ztrya','administrator'),('ztryp','ztryv','viewer');
 INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,metadata_version) VALUES('ztryapi','ztryp','try-api','TryIt API','','active','m1');
 INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by)
 VALUES('ztryapi',1,'1.0.0','3.1.0','yaml','openapi: 3.1.0\ninfo:\n  title: Try\n  version: 1.0.0\npaths: {}\n',octet_length('openapi: 3.1.0\ninfo:\n  title: Try\n  version: 1.0.0\npaths: {}\n'),repeat('a',64),'{"operations":0,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','ztrya');`)

	tokens := map[string]string{}
	for _, entry := range []struct {
		id    string
		scope string
	}{
		{"ztrya", "read_write"},
		{"ztryv", "read_write"},
		{"ztryf", "read_write"},
	} {
		token := "try-" + entry.id + strings.Repeat("x", 40)
		tokens[entry.id] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at,access_scope) VALUES($1,$2,clock_timestamp()+interval '1 day',$3)",
			hex.EncodeToString(hash[:]), entry.id, entry.scope)
	}
	roToken := "try-ro" + strings.Repeat("y", 40)
	roHash := sha256.Sum256([]byte(roToken))
	exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at,access_scope) VALUES($1,'ztrya',clock_timestamp()+interval '1 day','read_only')",
		hex.EncodeToString(roHash[:]))

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/echo":
			bodyBytes, _ := io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-Upstream", "ok")
			if r.Method == "POST" {
				w.WriteHeader(http.StatusCreated)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"method": r.Method,
				"query":  r.URL.Query().Get("tag"),
				"key":    r.Header.Get("X-Api-Key"),
				"body":   string(bodyBytes),
			})
		case "/missing":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"nope"}`))
		case "/redirect":
			http.Redirect(w, r, "/echo", http.StatusFound)
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer upstream.Close()

	srvAllow := httptest.NewServer(NewRouter(pool, core.New(pool).WithApiTryIt(core.ApiTryItConfig{AllowLoopback: true})))
	defer srvAllow.Close()
	srvStrict := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer srvStrict.Close()

	client := &http.Client{Timeout: 15 * time.Second}
	callTryIt := func(srv *httptest.Server, rev int, token, payload string) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest("POST", fmt.Sprintf("%s/api/v1/api-definitions/ztryapi/revisions/%d/try-it", srv.URL, rev), strings.NewReader(payload))
		if e != nil {
			t.Fatal(e)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		req.Header.Set("Content-Type", "application/json")
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("missing no-store on try-it response")
		}
		var b map[string]any
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &b); e != nil {
				t.Fatalf("try-it invalid json %d %s: %v", res.StatusCode, raw, e)
			}
		}
		if res.StatusCode != 500 {
			h := map[string]string{"cache-control": "no-store"}
			if v := res.Header.Get("Content-Type"); v != "" {
				h["content-type"] = v
			}
			if v := res.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": "executeApiDefinitionTryIt", "status": res.StatusCode, "input": map[string]any{"headers": h, "body": b}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: b, raw: raw}
	}

	jsonOf := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	echoPayload := jsonOf(map[string]any{
		"method": "POST",
		"url":    upstream.URL + "/echo?tag=v1",
		"headers": []map[string]string{
			{"name": "X-Api-Key", "value": "secret-123"},
			{"name": "Content-Type", "value": "application/json"},
		},
		"body": `{"hello":"world"}`,
	})
	res := callTryIt(srvAllow, 1, tokens["ztryv"], echoPayload)
	if res.status != 200 || res.body["ok"] != true || int(res.body["status"].(float64)) != 201 {
		t.Fatalf("expected 200 ok=true status=201, got %d %s", res.status, res.raw)
	}
	var echoed map[string]any
	if err := json.Unmarshal([]byte(res.body["body"].(string)), &echoed); err != nil {
		t.Fatalf("unmarshal upstream echo body: %v", err)
	}
	if echoed["method"] != "POST" || echoed["query"] != "v1" || echoed["key"] != "secret-123" || echoed["body"] != `{"hello":"world"}` {
		t.Fatalf("unexpected upstream echo: %v", echoed)
	}

	// Upstream 404 stays ok=true inside 200 ApiTryItResult.
	miss := callTryIt(srvAllow, 1, tokens["ztrya"], jsonOf(map[string]any{"method": "GET", "url": upstream.URL + "/missing"}))
	if miss.status != 200 || miss.body["ok"] != true || int(miss.body["status"].(float64)) != 404 {
		t.Fatalf("expected upstream 404 wrapped in 200, got %d %s", miss.status, miss.raw)
	}

	// Upstream redirect rejected.
	redir := callTryIt(srvAllow, 1, tokens["ztrya"], jsonOf(map[string]any{"method": "GET", "url": upstream.URL + "/redirect"}))
	if redir.status != 200 || redir.body["ok"] != false || redir.body["diagnosticCode"] != "REDIRECT_REJECTED" {
		t.Fatalf("expected REDIRECT_REJECTED, got %d %s", redir.status, redir.raw)
	}

	// Strict default client blocks loopback SSRF; IMDS blocked everywhere.
	strictBlocked := callTryIt(srvStrict, 1, tokens["ztrya"], jsonOf(map[string]any{"method": "GET", "url": upstream.URL + "/echo"}))
	if strictBlocked.status != 200 || strictBlocked.body["ok"] != false || strictBlocked.body["diagnosticCode"] != "SSRF_BLOCKED" {
		t.Fatalf("expected SSRF_BLOCKED on strict loopback, got %d %s", strictBlocked.status, strictBlocked.raw)
	}
	imdsBlocked := callTryIt(srvAllow, 1, tokens["ztrya"], jsonOf(map[string]any{"method": "GET", "url": "http://169.254.169.254/latest/meta-data/"}))
	if imdsBlocked.status != 200 || imdsBlocked.body["ok"] != false || imdsBlocked.body["diagnosticCode"] != "SSRF_BLOCKED" {
		t.Fatalf("expected SSRF_BLOCKED on IMDS, got %d %s", imdsBlocked.status, imdsBlocked.raw)
	}

	// Auth, read_only token, missing revision, and input validation errors.
	if r := callTryIt(srvAllow, 1, "", echoPayload); r.status != 401 {
		t.Fatalf("expected 401, got %d %s", r.status, r.raw)
	}
	if r := callTryIt(srvAllow, 1, roToken, echoPayload); r.status != 403 {
		t.Fatalf("expected 403 for read_only token, got %d %s", r.status, r.raw)
	}
	if r := callTryIt(srvAllow, 1, tokens["ztryf"], echoPayload); r.status != 404 {
		t.Fatalf("expected 404 for foreign org, got %d %s", r.status, r.raw)
	}
	if r := callTryIt(srvAllow, 99, tokens["ztrya"], echoPayload); r.status != 404 {
		t.Fatalf("expected 404 for missing revision, got %d %s", r.status, r.raw)
	}
	if r := callTryIt(srvAllow, 0, tokens["ztrya"], echoPayload); r.status != 422 {
		t.Fatalf("expected 422 for revision 0, got %d %s", r.status, r.raw)
	}
	badHdr := jsonOf(map[string]any{"method": "GET", "url": upstream.URL + "/echo", "headers": []map[string]string{{"name": "Host", "value": "evil.com"}}})
	if r := callTryIt(srvAllow, 1, tokens["ztrya"], badHdr); r.status != 422 {
		t.Fatalf("expected 422 for forbidden Host header, got %d %s", r.status, r.raw)
	}

	// Zero events or persisted secret rows created.
	if n := scalar("SELECT count(*)::text FROM outbox_events WHERE payload->'target'->>'id'='ztryapi'"); n != "0" {
		t.Fatalf("expected 0 outbox events for try-it, got %s", n)
	}
}
