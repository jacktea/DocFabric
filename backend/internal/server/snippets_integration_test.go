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
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// Real PostgreSQL and HTTP; every declared response is validated by the Node
// runner against OpenAPI. Injected 500s test transactional failure, not fixtures.
func TestSnippetsIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('zsnso','Snippet Org'),('zsnsfo','Foreign');
 INSERT INTO users(id,display_name) VALUES('zsnsa','Admin'),('zsnse','Editor'),('zsnsr','Reviewer'),('zsnsv','Viewer'),('zsnsg','Org Only'),('zsnsf','Foreign'),('zsnsx','Scoped');
 INSERT INTO organization_memberships VALUES('zsnso','zsnsa','administrator'),('zsnso','zsnse','editor'),('zsnso','zsnsr','reviewer'),('zsnso','zsnsv','viewer'),('zsnso','zsnsg','administrator'),('zsnso','zsnsx','viewer'),('zsnsfo','zsnsf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('zsnsp','zsnso','Snippets','en','m1'),('zsnsp2','zsnso','Second','en','m1'),('zsnsfp','zsnsfo','Foreign','en','m1');
 INSERT INTO project_memberships VALUES('zsnsp','zsnsa','administrator'),('zsnsp','zsnse','editor'),('zsnsp','zsnsr','reviewer'),('zsnsp','zsnsv','viewer'),('zsnsp','zsnsx','viewer'),('zsnsp2','zsnsa','administrator'),('zsnsfp','zsnsf','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('zsnss','zsnsp','Docs');
 INSERT INTO space_role_grants VALUES('zsnss','zsnsx','reviewer');`)
	tokens := map[string]string{}
	for _, u := range []string{"zsnsa", "zsnse", "zsnsr", "zsnsv", "zsnsg", "zsnsf", "zsnsx"} {
		token := "snippet-" + u + strings.Repeat("x", 40)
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
		if e = json.Unmarshal(raw, &b); e != nil {
			t.Fatalf("%s %d %s", path, res.StatusCode, raw)
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("missing no-store")
		}
		if res.StatusCode != 500 {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": "no-store"}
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
		return map[string]string{"Idempotency-Key": fmt.Sprintf("snippet-intent-%06d", keyN)}
	}
	textBody := func(text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": text}}}}}
	}
	refBody := func(id string, n int) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "snippetRef", "id": "ref1", "attrs": map[string]any{"snippetId": id, "revision": n}}}}
	}
	createInput := jsonOf(map[string]any{"name": "Safety", "locale": "en", "body": textBody("one")})
	for _, u := range []string{"", "zsnsv", "zsnsx", "zsnsg", "zsnsf"} {
		status, code := 403, "FORBIDDEN"
		if u == "" {
			status, code = 401, "UNAUTHENTICATED"
		}
		if u == "zsnsg" || u == "zsnsf" {
			status, code = 404, "NOT_FOUND"
		}
		want(request(0, "createSnippet", "POST", "/projects/zsnsp/snippets", u, createInput, key()), status, code)
	}
	createKey := key()
	created := request(0, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", createInput, createKey)
	want(created, 201, "")
	id := created.body["snippetId"].(string)
	base := "/snippets/" + id
	replay := request(1, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", createInput, createKey)
	want(replay, 201, "")
	if !reflect.DeepEqual(created.body, replay.body) || created.etag != replay.etag {
		t.Fatal("create replay changed")
	}
	want(request(1, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", strings.Replace(createInput, "Safety", "Changed", 1), createKey), 409, "IDEMPOTENCY_KEY_REUSED")
	want(request(0, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", `{"name":null,"locale":"en","body":{}}`, key()), 422, "VALIDATION_FAILED")
	for _, u := range []string{"zsnsa", "zsnse", "zsnsr", "zsnsv", "zsnsx"} {
		want(request(0, "getSnippet", "GET", base, u, "", nil), 200, "")
	}
	for _, p := range []string{base, "/snippets/missing"} {
		want(request(0, "getSnippet", "GET", p, "zsnsf", "", nil), 404, "NOT_FOUND")
	}
	want(request(0, "getSnippetDraft", "GET", base+"/draft?locale=fr", "zsnsa", "", nil), 404, "NOT_FOUND")
	want(request(0, "getSnippetDraft", "GET", base+"/draft?locale=en&locale=fr", "zsnsa", "", nil), 400, "MALFORMED_REQUEST")
	getDraft := func(user string) liveProjectResult {
		return request(0, "getSnippetDraft", "GET", base+"/draft?locale=en", user, "", nil)
	}
	freeze := func(user string, d liveProjectResult, h map[string]string) liveProjectResult {
		return request(1, "createSnippetRevision", "POST", base+"/revisions?locale=en", user, jsonOf(map[string]any{"expectedWorkingCopyVersion": d.body["workingCopyVersion"], "expectedApprovedRevision": d.body["approvedRevision"]}), h)
	}
	d := getDraft("zsnse")
	want(d, 200, "")
	want(freeze("zsnsv", d, key()), 403, "FORBIDDEN")
	want(request(0, "createSnippetRevision", "POST", base+"/revisions?locale=en", "zsnse", `{"expectedWorkingCopyVersion":"stale","expectedApprovedRevision":null}`, key()), 409, "EDITORIAL_CONFLICT")
	fkey := key()
	r1 := freeze("zsnse", d, fkey)
	want(r1, 201, "")
	if r1.body["revision"] != float64(1) || r1.body["approvedAt"] != nil {
		t.Fatal("freeze approved unexpectedly")
	}
	want(freeze("zsnse", d, fkey), 201, "")
	createDoc := func(user string, body any, h map[string]string) liveProjectResult {
		return request(0, "createDocument", "POST", "/spaces/zsnss/documents", user, jsonOf(map[string]any{"locale": "en", "title": "Consumer", "audience": "Public", "membership": map[string]any{"collectionIds": []string{}, "primaryCollectionId": nil}, "body": body}), h)
	}
	want(createDoc("zsnse", refBody(id, 1), key()), 422, "VALIDATION_FAILED")
	approve := func(n int, user string, expected any, h map[string]string) liveProjectResult {
		return request(0, "approveSnippetRevision", "POST", fmt.Sprintf("%s/revisions/%d/approve?locale=en", base, n), user, jsonOf(map[string]any{"expectedApprovedRevision": expected}), h)
	}
	meta := request(0, "getSnippet", "GET", base, "zsnse", "", nil)
	ah := key()
	ah["If-Match"] = meta.etag
	want(approve(1, "zsnse", nil, ah), 403, "FORBIDDEN")
	want(approve(1, "zsnsr", nil, key()), 428, "PRECONDITION_REQUIRED")
	ah = key()
	ah["If-Match"] = `W/"weak"`
	want(approve(1, "zsnsr", nil, ah), 400, "MALFORMED_REQUEST")
	meta = request(0, "getSnippet", "GET", base, "zsnsr", "", nil)
	ah = key()
	ah["If-Match"] = meta.etag
	approved1 := approve(1, "zsnsr", nil, ah)
	want(approved1, 200, "")
	if approved1.body["approvedBy"] != "zsnsr" || approved1.body["approvedAt"] == nil {
		t.Fatal("approval attribution missing")
	}
	want(approve(1, "zsnsr", nil, ah), 200, "")
	changed := key()
	changed["If-Match"] = meta.etag
	want(approve(1, "zsnsr", nil, changed), 412, "RESOURCE_CONFLICT")
	meta = request(0, "getSnippet", "GET", base, "zsnsr", "", nil)
	changed = key()
	changed["If-Match"] = meta.etag
	want(approve(1, "zsnsr", float64(1), changed), 409, "EDITORIAL_CONFLICT")
	doc := createDoc("zsnse", refBody(id, 1), key())
	want(doc, 201, "")
	docID := doc.body["documentId"].(string)
	docBase := "/documents/" + docID
	foreign := request(0, "createSnippet", "POST", "/projects/zsnsp2/snippets", "zsnsa", createInput, key())
	want(foreign, 201, "")
	want(createDoc("zsnse", refBody(foreign.body["snippetId"].(string), 1), key()), 422, "VALIDATION_FAILED")
	want(createDoc("zsnse", refBody("missing", 1), key()), 422, "VALIDATION_FAILED")
	want(createDoc("zsnse", refBody(id, 99), key()), 422, "VALIDATION_FAILED")
	// Exact consumer review flow, before and after an explicit WorkingCopy upgrade.
	docDraft := func(user string) liveProjectResult {
		return request(0, "getWorkingCopy", "GET", docBase+"/draft?locale=en", user, "", nil)
	}
	docFreeze := func(d liveProjectResult) liveProjectResult {
		return request(0, "createRevision", "POST", docBase+"/revisions?locale=en", "zsnse", jsonOf(map[string]any{"expectedWorkingCopyVersion": d.body["workingCopyVersion"], "expectedApprovedRevision": d.body["approvedRevision"]}), key())
	}
	editorial := func(action, user string, n int, expected any) liveProjectResult {
		e := request(0, "getEditorial", "GET", docBase+"/editorial?locale=en", user, "", nil)
		h := key()
		h["If-Match"] = e.etag
		return request(1, "applyEditorialAction", "POST", docBase+"/editorial?locale=en", user, jsonOf(map[string]any{"action": action, "revision": n, "expectedApprovedRevision": expected}), h)
	}
	cd := docDraft("zsnse")
	cr1 := docFreeze(cd)
	want(cr1, 201, "")
	want(editorial("submit", "zsnse", 1, nil), 200, "")
	want(editorial("approve", "zsnsr", 1, nil), 200, "")
	oldDraft := docDraft("zsnse")
	oldHistory := request(0, "listRevisions", "GET", docBase+"/revisions?locale=en", "zsnse", "", nil)
	// Save the Snippet draft with strict conditions; wrong actor/type/old token fail.
	d = getDraft("zsnse")
	saveBody := jsonOf(map[string]any{"body": textBody("two"), "expectedApprovedRevision": 1})
	want(request(0, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnse", saveBody, nil), 428, "PRECONDITION_REQUIRED")
	for _, tag := range []string{`*`, `W/"weak"`, `"a","b"`, `"stale"`} {
		status, code := 400, "MALFORMED_REQUEST"
		if tag == `"stale"` {
			status, code = 412, "RESOURCE_CONFLICT"
		}
		want(request(0, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnse", saveBody, map[string]string{"If-Match": tag}), status, code)
	}
	want(request(0, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnsr", saveBody, map[string]string{"If-Match": d.etag}), 412, "RESOURCE_CONFLICT")
	want(request(0, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnsv", saveBody, map[string]string{"If-Match": d.etag}), 403, "FORBIDDEN")
	save := request(0, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnse", saveBody, map[string]string{"If-Match": d.etag})
	want(save, 200, "")
	if save.etag == d.etag {
		t.Fatal("save did not rotate")
	}
	// Nested Snippet refs use the same exact-approved validation.
	want(request(0, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnse", jsonOf(map[string]any{"body": refBody(id, 99), "expectedApprovedRevision": 1}), map[string]string{"If-Match": save.etag}), 422, "VALIDATION_FAILED")
	r2 := freeze("zsnse", save, key())
	want(r2, 201, "")
	meta = request(0, "getSnippet", "GET", base, "zsnsr", "", nil)
	ah2 := key()
	ah2["If-Match"] = meta.etag
	approved2 := approve(2, "zsnsr", 1, ah2)
	want(approved2, 200, "")
	if !reflect.DeepEqual(docDraft("zsnse").body, oldDraft.body) {
		t.Fatal("Snippet approval silently changed consumer")
	}
	if !reflect.DeepEqual(request(0, "listRevisions", "GET", docBase+"/revisions?locale=en", "zsnse", "", nil).body, oldHistory.body) {
		t.Fatal("Snippet approval changed history")
	}
	// Approval replay remains exact after a later approval; it does not move basis back.
	again := approve(1, "zsnsr", nil, ah)
	want(again, 200, "")
	if !reflect.DeepEqual(again.body, approved1.body) {
		t.Fatal("approval replay changed")
	}
	if getDraft("zsnse").body["approvedRevision"] != float64(2) {
		t.Fatal("replay moved pointer")
	}
	saveConsumer := func(body any, d liveProjectResult) liveProjectResult {
		return request(0, "saveWorkingCopy", "PUT", docBase+"/draft?locale=en", "zsnse", jsonOf(map[string]any{"title": d.body["title"], "audience": d.body["audience"], "applicableProductVersionIds": d.body["applicableProductVersionIds"], "expectedApprovedRevision": d.body["approvedRevision"], "body": body}), map[string]string{"If-Match": d.etag})
	}
	want(saveConsumer(refBody(id, 99), oldDraft), 422, "VALIDATION_FAILED")
	if !reflect.DeepEqual(docDraft("zsnse").body, oldDraft.body) {
		t.Fatal("invalid reference partially saved")
	}
	upgrade := saveConsumer(refBody(id, 2), oldDraft)
	want(upgrade, 200, "")
	if !reflect.DeepEqual(request(0, "listRevisions", "GET", docBase+"/revisions?locale=en", "zsnse", "", nil).body, oldHistory.body) {
		t.Fatal("explicit upgrade changed history")
	}
	e := request(0, "getEditorial", "GET", docBase+"/editorial?locale=en", "zsnse", "", nil)
	if e.body["approvedRevision"] != float64(1) {
		t.Fatal("upgrade implicitly approved")
	}
	cr2 := docFreeze(upgrade)
	want(cr2, 201, "")
	want(editorial("submit", "zsnse", 2, 1), 200, "")
	want(editorial("approve", "zsnsr", 2, 1), 200, "")
	// References preserve old and new precise occurrences. Filter through custom
	// Document permissions, and invalidate a cursor even after revoke/regrant.
	refs := request(0, "listSnippetReferences", "GET", base+"/references", "zsnse", "", nil)
	want(refs, 200, "")
	if len(refs.body["items"].([]any)) != 3 {
		t.Fatal("missing direct reference locations")
	}
	page := request(0, "listSnippetReferences", "GET", base+"/references?limit=1", "zsnse", "", nil)
	want(page, 200, "")
	cursor := page.body["nextCursor"].(string)
	want(request(1, "listSnippetReferences", "GET", base+"/references?limit=1&cursor="+cursor, "zsnsv", "", nil), 400, "INVALID_CURSOR")
	exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", docID)
	hidden := request(0, "listSnippetReferences", "GET", base+"/references", "zsnse", "", nil)
	want(hidden, 200, "")
	if len(hidden.body["items"].([]any)) != 0 {
		t.Fatal("hidden reference leaked")
	}
	want(request(0, "listSnippetReferences", "GET", base+"/references?limit=1&cursor="+cursor, "zsnse", "", nil), 400, "INVALID_CURSOR")
	exec("INSERT INTO document_role_grants VALUES($1,'zsnse','editor')", docID)
	want(request(0, "listSnippetReferences", "GET", base+"/references?limit=1&cursor="+cursor, "zsnse", "", nil), 400, "INVALID_CURSOR")
	visible := request(0, "listSnippetReferences", "GET", base+"/references", "zsnse", "", nil)
	want(visible, 200, "")
	if len(visible.body["items"].([]any)) != 3 {
		t.Fatal("direct Document grant not applied")
	}
	adminRefs := request(0, "listSnippetReferences", "GET", base+"/references", "zsnsa", "", nil)
	want(adminRefs, 200, "")
	if len(adminRefs.body["items"].([]any)) != 3 {
		t.Fatal("admin governance lost")
	}
	exec("UPDATE documents SET permission_mode='inherit' WHERE id=$1", docID)
	// A trusted SQL seed with invalid references demonstrates that freeze and
	// submit/approve revalidate stored bodies, rather than trusting old save checks.
	badRaw := jsonOf(refBody(id, 99))
	exec("UPDATE document_working_copies SET body=$2 WHERE document_id=$1 AND locale='en'", docID, badRaw)
	want(docFreeze(docDraft("zsnse")), 422, "VALIDATION_FAILED")
	exec("UPDATE document_working_copies SET body=$2 WHERE document_id=$1 AND locale='en'", docID, jsonOf(refBody(id, 2)))
	// Stored Revision validation must also run at submit and approve.
	exec("INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES($1,'en',3,'seed','Seed','Public','[]',$2)", docID, badRaw)
	want(editorial("submit", "zsnse", 3, 2), 422, "VALIDATION_FAILED")
	exec("UPDATE document_variants SET editorial_state='in_review',review_revision=3 WHERE document_id=$1 AND locale='en'", docID)
	want(editorial("approve", "zsnsr", 3, 2), 422, "VALIDATION_FAILED")
	exec("UPDATE document_variants SET editorial_state='approved',review_revision=NULL WHERE document_id=$1 AND locale='en'", docID)
	// Wrong Locale has no implicit English fallback.
	exec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'fr'); INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES($1,'fr','fr1','French','Public','[]',$2)`, docID, jsonOf(refBody(id, 1)))
	french := request(0, "getWorkingCopy", "GET", docBase+"/draft?locale=fr", "zsnse", "", nil)
	want(request(0, "createRevision", "POST", docBase+"/revisions?locale=fr", "zsnse", jsonOf(map[string]any{"expectedWorkingCopyVersion": french.body["workingCopyVersion"], "expectedApprovedRevision": nil}), key()), 422, "VALIDATION_FAILED")
	// Concurrent saves use the same complete strong draft basis: only one wins.
	d = getDraft("zsnse")
	concurrentInput := jsonOf(map[string]any{"body": textBody("race"), "expectedApprovedRevision": 2})
	results := make([]liveProjectResult, 2)
	var wg sync.WaitGroup
	for i := range 2 {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i] = request(i, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnse", concurrentInput, map[string]string{"If-Match": d.etag})
		}(i)
	}
	wg.Wait()
	statuses := []int{results[0].status, results[1].status}
	slices.Sort(statuses)
	if !reflect.DeepEqual(statuses, []int{200, 412}) {
		t.Fatalf("concurrent saves: %v", statuses)
	}
	// A late protocol insert failure rolls back identity, revision and approval.
	exec(`CREATE FUNCTION test_snippet_fail() RETURNS trigger AS $$ BEGIN IF NEW.request_key LIKE 'snippet-fail-%' THEN RAISE EXCEPTION 'injected Snippet protocol failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql; CREATE TRIGGER test_snippet_fail BEFORE INSERT ON snippet_requests FOR EACH ROW EXECUTE FUNCTION test_snippet_fail();`)
	before := scalar("SELECT count(*)::text FROM snippets WHERE project_id='zsnsp'")
	want(request(0, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", createInput, map[string]string{"Idempotency-Key": "snippet-fail-create"}), 500, "")
	if scalar("SELECT count(*)::text FROM snippets WHERE project_id='zsnsp'") != before {
		t.Fatal("failed create left identity")
	}
	d = getDraft("zsnse")
	want(freeze("zsnse", d, map[string]string{"Idempotency-Key": "snippet-fail-freeze"}), 500, "")
	if scalar("SELECT max(revision_no)::text FROM snippet_revisions WHERE snippet_id=$1", id) != "2" {
		t.Fatal("failed freeze consumed number")
	}
	r3 := freeze("zsnse", d, key())
	want(r3, 201, "")
	if r3.body["revision"] != float64(3) {
		t.Fatal("revision gap")
	}
	meta = request(0, "getSnippet", "GET", base, "zsnsr", "", nil)
	failAH := map[string]string{"Idempotency-Key": "snippet-fail-approve", "If-Match": meta.etag}
	want(approve(3, "zsnsr", 2, failAH), 500, "")
	if scalar("SELECT (approved_at IS NULL)::text FROM snippet_revisions WHERE snippet_id=$1 AND revision_no=3", id) != "true" {
		t.Fatal("failed approval committed")
	}
	if getDraft("zsnse").body["approvedRevision"] != float64(2) {
		t.Fatal("failed approval moved pointer")
	}
	exec("DROP TRIGGER test_snippet_fail ON snippet_requests; DROP FUNCTION test_snippet_fail()")
	// Failures consume no replay key: retry the same failed approval succeeds.
	want(approve(3, "zsnsr", 2, failAH), 200, "")
	// Concurrent freezes allocate distinct monotonic numbers under the identity.
	d = getDraft("zsnse")
	raceKeys := []map[string]string{key(), key()}
	for i := range 2 {
		wg.Add(1)
		go func(i int) { defer wg.Done(); results[i] = freeze("zsnse", d, raceKeys[i]) }(i)
	}
	wg.Wait()
	want(results[0], 201, "")
	want(results[1], 201, "")
	nums := []int{int(results[0].body["revision"].(float64)), int(results[1].body["revision"].(float64))}
	slices.Sort(nums)
	if !reflect.DeepEqual(nums, []int{4, 5}) {
		t.Fatalf("concurrent allocation: %v", nums)
	}
	meta = request(0, "getSnippet", "GET", base, "zsnsr", "", nil)
	raceKeys = []map[string]string{key(), key()}
	for _, h := range raceKeys {
		h["If-Match"] = meta.etag
	}
	for i := range 2 {
		wg.Add(1)
		go func(i int) { defer wg.Done(); results[i] = approve(4, "zsnsr", 3, raceKeys[i]) }(i)
	}
	wg.Wait()
	statuses = []int{results[0].status, results[1].status}
	slices.Sort(statuses)
	if !reflect.DeepEqual(statuses, []int{200, 412}) {
		t.Fatalf("concurrent approval: %v", statuses)
	}
	// Legacy approved rows from the original Snippet tables remain readable
	// without inventing or requiring a post-migration mutable WorkingCopy.
	exec("INSERT INTO snippets(id,project_id,name) VALUES('legacy-snippet','zsnsp','Legacy'); INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES('legacy-snippet',1,'en',$1,clock_timestamp(),'zsnsa')", jsonOf(textBody("legacy")))
	legacy := request(0, "listSnippetRevisions", "GET", "/snippets/legacy-snippet/revisions?locale=en&revision=1", "zsnse", "", nil)
	want(legacy, 200, "")
	if len(legacy.body["items"].([]any)) != 1 {
		t.Fatal("legacy approved content disappeared")
	}
	want(request(0, "getSnippetDraft", "GET", "/snippets/legacy-snippet/draft?locale=en", "zsnse", "", nil), 404, "NOT_FOUND")
	// Mixed-case list order follows ASCII; snapshots bind limit, principal/filter.
	exec("INSERT INTO snippets(id,project_id,name) VALUES('SnA','zsnsp','A'),('SnaZ','zsnsp','a')")
	list := request(0, "listSnippets", "GET", "/projects/zsnsp/snippets?limit=1", "zsnse", "", nil)
	want(list, 200, "")
	if list.body["items"].([]any)[0].(map[string]any)["snippetId"] != "SnA" {
		t.Fatal("Snippet list not ASCII ordered")
	}
	lc := list.body["nextCursor"].(string)
	want(request(1, "listSnippets", "GET", "/projects/zsnsp/snippets?limit=2&cursor="+lc, "zsnse", "", nil), 400, "INVALID_CURSOR")
	want(request(0, "listSnippetRevisions", "GET", base+"/revisions?locale=en&limit=1&cursor="+lc, "zsnse", "", nil), 400, "INVALID_CURSOR")
	history := request(0, "listSnippetRevisions", "GET", base+"/revisions?locale=en&limit=1", "zsnse", "", nil)
	want(history, 200, "")
	hc := history.body["nextCursor"].(string)
	want(request(1, "listSnippetRevisions", "GET", base+"/revisions?locale=en&limit=1&revision=1&cursor="+hc, "zsnse", "", nil), 400, "INVALID_CURSOR")
	want(request(1, "listSnippetRevisions", "GET", base+"/revisions?locale=en&limit=1&cursor="+hc, "zsnse", "", nil), 200, "")
	// Revoked Project membership is checked before replay, then regrant does not
	// make any earlier list snapshot valid again.
	exec("DELETE FROM project_memberships WHERE project_id='zsnsp' AND user_id='zsnse'")
	want(request(1, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", createInput, createKey), 404, "NOT_FOUND")
	exec("INSERT INTO project_memberships VALUES('zsnsp','zsnse','editor')")
	want(request(0, "listSnippets", "GET", "/projects/zsnsp/snippets?limit=1&cursor="+lc, "zsnse", "", nil), 400, "INVALID_CURSOR")
	// Archive freezes all Snippet writes, while old approved references remain
	// resolvable and consumers can continue selecting exact approved snapshots.
	meta = request(0, "getSnippet", "GET", base, "zsnse", "", nil)
	archiveKey := key()
	archiveKey["If-Match"] = meta.etag
	archived := request(0, "archiveSnippet", "POST", base+"/archive", "zsnse", "", archiveKey)
	want(archived, 200, "")
	archiveReplay := request(1, "archiveSnippet", "POST", base+"/archive", "zsnse", "", archiveKey)
	want(archiveReplay, 200, "")
	if !reflect.DeepEqual(archived.body, archiveReplay.body) || archived.etag != archiveReplay.etag {
		t.Fatal("archive replay changed")
	}
	want(request(0, "getSnippetDraft", "GET", base+"/draft?locale=en", "zsnse", "", nil), 200, "")
	want(freeze("zsnse", d, key()), 409, "ARCHIVED")
	want(approve(3, "zsnsr", 2, failAH), 409, "ARCHIVED")
	want(request(0, "saveSnippetDraft", "PUT", base+"/draft?locale=en", "zsnse", saveBody, map[string]string{"If-Match": d.etag}), 409, "ARCHIVED")
	want(request(0, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", createInput, createKey), 409, "ARCHIVED")
	want(createDoc("zsnse", refBody(id, 1), key()), 201, "")
	// Project archive rejects every write including replay; read-only queries stay.
	exec("UPDATE projects SET lifecycle='archived' WHERE id='zsnsp'")
	want(request(0, "createSnippet", "POST", "/projects/zsnsp/snippets", "zsnse", createInput, key()), 409, "ARCHIVED")
	want(request(1, "archiveSnippet", "POST", base+"/archive", "zsnse", "", archiveKey), 409, "ARCHIVED")
	want(request(0, "listSnippetReferences", "GET", base+"/references", "zsnse", "", nil), 200, "")
	want(request(0, "getSnippet", "GET", base, "zsnse", "", nil), 200, "")
	if scalar("SELECT count(*)::text FROM outbox_events WHERE project_id='zsnsp' AND event_type <> 'core.change.v1'") != "0" {
		t.Fatal("unexpected publication/outbox side effect")
	}
	t.Log("Snippet real HTTP: drafts, exact approvals, no consumer propagation, explicit upgrade/re-review, ACL-filtered locations, concurrency, durable replay, archive and late rollback verified")
}
