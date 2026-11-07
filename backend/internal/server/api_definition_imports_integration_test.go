package server

// P6-T002 integration coverage: real PostgreSQL, real HTTP and the real
// OpenAPI parser. It proves preflight is write-free, import is append-only,
// blocking failures leave no revision, non-blocking invalid revisions are
// retained but unusable, idempotency/concurrency hold and lifecycle/permission
// paths do not leak.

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
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

const importValid30 = `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.2.0
servers:
  - url: https://example.com
tags:
  - name: pets
    description: Pets
paths:
  /pets/{petId}:
    parameters:
      - name: petId
        in: path
        required: true
        schema: { type: string }
    get:
      operationId: getPet
      tags: [pets]
      summary: Get pet
      description: Returns one pet
      responses:
        "200":
          description: OK
components:
  schemas:
    Pet: { type: object }
`

const importWarning30 = `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.3.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      responses:
        "200":
          description: OK
`

const importInvalid30 = `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.4.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      operationId: listPets
      tags: [pets]
      summary: List
      description: Lists
`

const importBlocked30 = `openapi: 3.0.3
info:
  title: Pets
  description: Pet API
  version: 1.5.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      operationId: listPets
      tags: [pets]
      summary: List
      description: Lists
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/MissingUser'
`

func TestApiDefinitionImportIntegration(t *testing.T) {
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
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}
	exec(`INSERT INTO organizations(id,name) VALUES('zapimo','Import Org'),('zapimfo','Foreign');
 INSERT INTO users(id,display_name) VALUES('zapima','Admin'),('zapime','Editor'),('zapimv','Viewer'),('zapimg','Org Only'),('zapimf','Foreign');
 INSERT INTO organization_memberships VALUES('zapimo','zapima','administrator'),('zapimo','zapime','editor'),('zapimo','zapimv','viewer'),('zapimo','zapimg','administrator'),('zapimfo','zapimf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('zapimp','zapimo','Import Project','en','m1'),('zapimp2','zapimo','Second Import','en','m1'),('zapimfp','zapimfo','Foreign','en','m1');
 INSERT INTO project_memberships VALUES('zapimp','zapima','administrator'),('zapimp','zapime','editor'),('zapimp','zapimv','viewer'),('zapimp2','zapima','administrator'),('zapimfp','zapimf','administrator');
 INSERT INTO project_versions(id,project_id,key,name) VALUES('zapimv1','zapimp','v1','V1');`)
	tokens := map[string]string{}
	for _, user := range []string{"zapima", "zapime", "zapimv", "zapimg", "zapimf"} {
		token := "import-" + user + strings.Repeat("x", 30)
		tokens[user] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), user)
	}
	servers := []*httptest.Server{httptest.NewServer(NewRouter(pool, core.New(pool))), httptest.NewServer(NewRouter(pool, core.New(pool)))}
	defer func() {
		for _, instance := range servers {
			instance.Close()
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
		for key, value := range headers {
			req.Header.Set(key, value)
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
		var parsed map[string]any
		if e = json.Unmarshal(raw, &parsed); e != nil {
			t.Fatalf("%s %d %s", path, res.StatusCode, raw)
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("missing no-store")
		}
		if res.StatusCode != 500 {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": "no-store"}
			for _, key := range []string{"ETag", "WWW-Authenticate"} {
				if value := res.Header.Get(key); value != "" {
					h[strings.ToLower(key)] = value
				}
			}
			capture, _ := json.Marshal(map[string]any{"operationId": op, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": parsed}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: parsed, raw: raw, etag: res.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || code != "" && r.body["code"] != code {
			t.Fatalf("got %d %s, want %d %s", r.status, r.raw, status, code)
		}
	}
	jsonOf := func(value any) string { raw, _ := json.Marshal(value); return string(raw) }
	keyN := 0
	key := func() map[string]string {
		keyN++
		return map[string]string{"Idempotency-Key": fmt.Sprintf("import-intent-%06d", keyN)}
	}
	document := func(content string) string { return jsonOf(map[string]any{"document": content}) }

	created := request(0, "createApiDefinition", "POST", "/projects/zapimp/api-definitions", "zapime",
		jsonOf(map[string]any{"slug": "import-api", "name": "Import API", "description": "Import integration"}), key())
	want(created, 201, "")
	definition := created.body["apiDefinitionId"].(string)
	detail := "/api-definitions/" + definition
	revisions := detail + "/revisions"
	preflight := revisions + "/preflight"

	// Permission and tenancy boundaries: import and preflight require edit.
	for user, expectedStatus := range map[string]int{"": 401, "zapimv": 403, "zapimg": 404, "zapimf": 404} {
		code := "FORBIDDEN"
		if expectedStatus == 401 {
			code = "UNAUTHENTICATED"
		}
		if expectedStatus == 404 {
			code = "NOT_FOUND"
		}
		want(request(0, "preflightApiDefinitionRevision", "POST", preflight, user, document(importValid30), nil), expectedStatus, code)
		want(request(0, "importApiDefinitionRevision", "POST", revisions, user, document(importValid30), key()), expectedStatus, code)
	}

	// Preflight is read-only: it returns the assessment without touching history.
	metadataBefore := scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", definition)
	auditsBefore := scalar("SELECT count(*)::text FROM core_change_audit")
	assessed := request(0, "preflightApiDefinitionRevision", "POST", preflight, "zapime", document(importValid30), nil)
	want(assessed, 200, "")
	if assessed.body["canImport"] != true || assessed.body["sourceFormat"] != "yaml" || assessed.body["openapiVersion"] != "3.0.3" {
		t.Fatalf("unexpected preflight assessment: %s", assessed.raw)
	}
	validation := assessed.body["validation"].(map[string]any)
	if validation["state"] != "valid" || validation["errorCount"].(float64) != 0 {
		t.Fatalf("unexpected validation: %s", assessed.raw)
	}
	stats := assessed.body["stats"].(map[string]any)
	if stats["operations"].(float64) != 1 || stats["tags"].(float64) != 1 || stats["schemas"].(float64) != 1 {
		t.Fatalf("unexpected stats: %s", assessed.raw)
	}
	if assessed.body["nextRevision"].(float64) != 1 {
		t.Fatalf("unexpected next revision: %s", assessed.raw)
	}
	comparison := assessed.body["comparison"].(map[string]any)
	if comparison["baseRevision"] != nil || comparison["statsDelta"] != nil {
		t.Fatalf("empty history must produce null comparison: %s", assessed.raw)
	}
	if scalar("SELECT count(*)::text FROM api_definition_revisions WHERE api_definition_id=$1", definition) != "0" {
		t.Fatal("preflight wrote a revision")
	}
	if scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", definition) != metadataBefore ||
		scalar("SELECT count(*)::text FROM core_change_audit") != auditsBefore {
		t.Fatal("preflight mutated metadata or audit")
	}

	// Import requires an idempotency key and appends exactly one revision.
	want(request(0, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importValid30), nil), 400, "MALFORMED_REQUEST")
	firstKey := key()
	first := request(0, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importValid30), firstKey)
	want(first, 201, "")
	if first.body["revision"].(float64) != 1 || first.body["apiVersion"] != "1.2.0" || first.body["sourceFormat"] != "yaml" {
		t.Fatalf("unexpected imported revision: %s", first.raw)
	}
	if first.body["document"] != importValid30 || first.body["validation"].(map[string]any)["state"] != "valid" {
		t.Fatalf("import did not preserve the exact document: %s", first.raw)
	}
	replayed := request(1, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importValid30), firstKey)
	want(replayed, 201, "")
	if !reflect.DeepEqual(replayed.body, first.body) {
		t.Fatalf("idempotent replay differs: %s vs %s", replayed.raw, first.raw)
	}
	want(request(0, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importWarning30), firstKey), 409, "IDEMPOTENCY_KEY_REUSED")
	list := request(0, "listApiDefinitionRevisions", "GET", revisions+"?limit=10", "zapimv", "", nil)
	want(list, 200, "")
	if len(list.body["items"].([]any)) != 1 || list.body["items"].([]any)[0].(map[string]any)["document"] != nil {
		t.Fatalf("revision list leaked or miscounted: %s", list.raw)
	}

	// Delta is computed against the latest stored revision.
	compared := request(0, "preflightApiDefinitionRevision", "POST", preflight, "zapime", document(importWarning30), nil)
	want(compared, 200, "")
	if compared.body["nextRevision"].(float64) != 2 {
		t.Fatalf("unexpected next revision: %s", compared.raw)
	}
	delta := compared.body["comparison"].(map[string]any)
	if delta["baseRevision"].(float64) != 1 || delta["baseApiVersion"] != "1.2.0" {
		t.Fatalf("unexpected comparison base: %s", compared.raw)
	}
	statsDelta := delta["statsDelta"].(map[string]any)
	if statsDelta["operations"].(float64) != 0 || statsDelta["tags"].(float64) != -1 || statsDelta["schemas"].(float64) != -1 {
		t.Fatalf("unexpected stats delta: %s", compared.raw)
	}

	// Warnings stay importable.
	warned := request(0, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importWarning30), key())
	want(warned, 201, "")
	if warned.body["validation"].(map[string]any)["state"] != "warning" {
		t.Fatalf("expected warning revision: %s", warned.raw)
	}

	// Non-blocking semantic errors are retained as an unusable invalid revision.
	invalid := request(0, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importInvalid30), key())
	want(invalid, 201, "")
	if invalid.body["validation"].(map[string]any)["state"] != "invalid" {
		t.Fatalf("expected invalid revision: %s", invalid.raw)
	}
	diagnostics := invalid.body["validation"].(map[string]any)["diagnostics"].([]any)
	if len(diagnostics) == 0 || diagnostics[0].(map[string]any)["blocking"] == true {
		t.Fatalf("expected non-blocking diagnostics: %s", invalid.raw)
	}
	if diagnostics[0].(map[string]any)["line"].(float64) < 1 {
		t.Fatalf("expected a real document line: %s", invalid.raw)
	}

	// Blocking references fail without creating a revision or a number gap.
	revisionsBefore := scalar("SELECT count(*)::text FROM api_definition_revisions WHERE api_definition_id=$1", definition)
	blocked := request(0, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importBlocked30), key())
	want(blocked, 422, "API_DEFINITION_IMPORT_BLOCKED")
	blockedValidation := blocked.body["validation"].(map[string]any)
	if blockedValidation["state"] != "invalid" {
		t.Fatalf("expected blocking invalid validation: %s", blocked.raw)
	}
	foundBlocking := false
	for _, entry := range blockedValidation["diagnostics"].([]any) {
		diagnostic := entry.(map[string]any)
		if diagnostic["blocking"] == true && diagnostic["line"].(float64) == 21 {
			foundBlocking = true
		}
	}
	if !foundBlocking {
		t.Fatalf("expected a blocking diagnostic with its document line: %s", blocked.raw)
	}
	if scalar("SELECT count(*)::text FROM api_definition_revisions WHERE api_definition_id=$1", definition) != revisionsBefore {
		t.Fatal("blocked import created a revision")
	}
	if scalar("SELECT max(revision_no)::text FROM api_definition_revisions WHERE api_definition_id=$1", definition) != "3" {
		t.Fatal("blocked import left a revision-number gap")
	}

	// Cancelling after preflight writes nothing.
	cancelledMetadata := scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", definition)
	cancelledAudits := scalar("SELECT count(*)::text FROM core_change_audit")
	want(request(0, "preflightApiDefinitionRevision", "POST", preflight, "zapime", document(importValid30), nil), 200, "")
	if scalar("SELECT metadata_version FROM api_definitions WHERE id=$1", definition) != cancelledMetadata ||
		scalar("SELECT count(*)::text FROM core_change_audit") != cancelledAudits {
		t.Fatal("cancelled import changed metadata or audit")
	}

	// Concurrent imports with distinct keys serialize and never reuse a number.
	type importOutcome struct {
		status int
		body   map[string]any
		raw    string
		err    error
	}
	importBody := document(importValid30)
	outcomes := make([]importOutcome, 2)
	var wg sync.WaitGroup
	for index := 0; index < 2; index++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			head := fmt.Sprintf("import-concurrent-%06d", index)
			req, buildErr := http.NewRequest("POST", servers[index].URL+"/api/v1"+revisions, strings.NewReader(importBody))
			if buildErr != nil {
				outcomes[index].err = buildErr
				return
			}
			req.Header.Set("Authorization", "Bearer "+tokens["zapime"])
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Idempotency-Key", head)
			res, doErr := client.Do(req)
			if doErr != nil {
				outcomes[index].err = doErr
				return
			}
			defer res.Body.Close()
			raw, readErr := io.ReadAll(res.Body)
			if readErr != nil {
				outcomes[index].err = readErr
				return
			}
			outcomes[index].status = res.StatusCode
			outcomes[index].raw = string(raw)
			if unmarshalErr := json.Unmarshal(raw, &outcomes[index].body); unmarshalErr != nil {
				outcomes[index].err = unmarshalErr
			}
		}(index)
	}
	wg.Wait()
	seen := map[float64]bool{}
	for index, outcome := range outcomes {
		if outcome.err != nil {
			t.Fatal(outcome.err)
		}
		if outcome.status != 201 {
			t.Fatalf("concurrent import %d failed: %s", index, outcome.raw)
		}
		revision := outcome.body["revision"].(float64)
		if seen[revision] {
			t.Fatalf("duplicate revision number %v", revision)
		}
		seen[revision] = true
	}

	// Revision-level Core Events and definition metadata rotation both fire.
	if scalar("SELECT count(*)::text FROM outbox_events WHERE payload->'target'->>'kind'='api_definition_revision' AND payload->>'operation'='api-definition-revision-import'") == "0" {
		t.Fatal("import emitted no revision event")
	}
	if scalar("SELECT count(*)::text FROM outbox_events WHERE payload->'target'->>'kind'='api_definition_revision' AND payload->'versions'->>'revision'='1'") == "0" {
		t.Fatal("revision event did not carry the revision number")
	}
	if scalar("SELECT count(*)::text FROM outbox_events WHERE payload->'target'->>'kind'='api_definition' AND payload->>'operation'='api-definition-revision-import'") == "0" {
		t.Fatal("import did not rotate the definition metadata event")
	}

	// Archived definition and project freeze both operations.
	want(request(0, "archiveApiDefinition", "POST", detail+"/archive", "zapime", "", key()), 200, "")
	want(request(0, "preflightApiDefinitionRevision", "POST", preflight, "zapime", document(importValid30), nil), 409, "ARCHIVED")
	want(request(0, "importApiDefinitionRevision", "POST", revisions, "zapime", document(importValid30), key()), 409, "ARCHIVED")
	second := request(0, "createApiDefinition", "POST", "/projects/zapimp2/api-definitions", "zapima",
		jsonOf(map[string]any{"slug": "frozen-import", "name": "Frozen Import"}), key())
	want(second, 201, "")
	exec("UPDATE projects SET lifecycle='archived' WHERE id='zapimp2'")
	frozenDetail := "/api-definitions/" + second.body["apiDefinitionId"].(string)
	want(request(0, "preflightApiDefinitionRevision", "POST", frozenDetail+"/revisions/preflight", "zapima", document(importValid30), nil), 409, "ARCHIVED")
	want(request(0, "importApiDefinitionRevision", "POST", frozenDetail+"/revisions", "zapima", document(importValid30), key()), 409, "ARCHIVED")
}
