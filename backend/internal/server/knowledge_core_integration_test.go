package server

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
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
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

func inlineDocumentLinkBody(t *testing.T) json.RawMessage {
	t.Helper()
	body, err := os.ReadFile("../../../packages/kdoc-schema/fixtures/cases/valid-document-links.json")
	if err != nil {
		t.Fatal(err)
	}
	return body
}

// One cross-module journey through two real HTTP service instances, PostgreSQL
// and RustFS. SQL only bootstraps identities, injects faults, observes invariants
// and supplies mixed-case IDs which the public create APIs do not let us choose.
func TestKnowledgeCoreIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable PostgreSQL + RustFS + HTTP")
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
	exec(`INSERT INTO organizations(id,name) VALUES('jco','Joint acceptance');
 INSERT INTO users(id,display_name) VALUES('jca','Admin'),('jce','Editor'),('jcr','Reviewer'),('jcv','Viewer'),('jcg','Organization only');
 INSERT INTO organization_memberships VALUES('jco','jca','administrator'),('jco','jce','editor'),('jco','jcr','reviewer'),('jco','jcv','viewer'),('jco','jcg','administrator');`)
	tokens := map[string]string{}
	for _, u := range []string{"jca", "jce", "jcr", "jcv", "jcg"} {
		token := "joint-" + u + strings.Repeat("x", 40)
		tokens[u] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), u)
	}
	servers := []*httptest.Server{}
	for range 2 {
		s := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
		servers = append(servers, s)
		defer s.Close()
	}
	client := &http.Client{Timeout: 30 * time.Second}
	jsonOf := func(v any) string {
		b, e := json.Marshal(v)
		if e != nil {
			t.Fatal(e)
		}
		return string(b)
	}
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
		// Generic 500s are fault/integrity outcomes outside the declared HTTP
		// responses. They are asserted below, never counted as schema passes.
		if res.StatusCode != 500 {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": res.Header.Get("Cache-Control")}
			for _, k := range []string{"ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			capture, _ := json.Marshal(map[string]any{"suite": "knowledge-core", "operationId": op, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": b}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: b, raw: raw, etag: res.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int) liveProjectResult {
		t.Helper()
		if r.status != status {
			t.Fatalf("got %d %s, want %d", r.status, r.raw, status)
		}
		return r
	}
	get := func(op, path, user string) liveProjectResult {
		t.Helper()
		return want(request(0, op, "GET", path, user, "", nil), 200)
	}
	seq := 0
	key := func() map[string]string {
		seq++
		return map[string]string{"Idempotency-Key": fmt.Sprintf("joint-intent-%06d", seq)}
	}
	conditions := func(etag string) map[string]string { h := key(); h["If-Match"] = etag; return h }
	textBody := func(text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": text}}}}}
	}
	projectInput := `{"organizationId":"jco","name":"Joint","defaultLocale":"en","template":"blank"}`
	pk := key()
	project := want(request(0, "createProject", "POST", "/projects", "jca", projectInput, pk), 201)
	pid := project.body["projectId"].(string)
	pp := "/projects/" + pid
	state := func() string {
		return scalar(`SELECT json_build_array(
 (SELECT count(*) FROM outbox_events WHERE project_id=$1),
 (SELECT count(*) FROM core_change_audit WHERE project_id=$1),
 (SELECT count(*) FROM document_editorial_decisions WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)),
 (SELECT count(*) FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE project_id=$1)))::text`, pid)
	}
	before := state()
	replay := want(request(1, "createProject", "POST", "/projects", "jca", projectInput, pk), 201)
	if !reflect.DeepEqual(project.body, replay.body) || project.etag != replay.etag || state() != before {
		t.Fatal("project replay changed business/event/audit")
	}
	grant := func(scope, user string, role any, mode string) {
		t.Helper()
		path := pp + "/permissions" + scope
		v := get("getPermissions", path, "jca")
		b := map[string]any{"userId": user, "role": role}
		if mode != "" {
			b["mode"] = mode
		}
		want(request(1, "updatePermissions", "PUT", path, "jca", jsonOf(b), map[string]string{"If-Match": v.etag}), 200)
	}
	for u, role := range map[string]string{"jce": "editor", "jcr": "reviewer", "jcv": "viewer"} {
		grant("", u, role, "")
	}
	// Same masked shape for absent and Organization-only scope, excluding trace ID.
	hidden := want(request(0, "getProject", "GET", pp, "jcg", "", nil), 404)
	absent := want(request(1, "getProject", "GET", "/projects/joint-absent", "jcg", "", nil), 404)
	delete(hidden.body, "traceId")
	delete(absent.body, "traceId")
	if !reflect.DeepEqual(hidden.body, absent.body) {
		t.Fatal("project existence leaked")
	}
	want(request(0, "getProject", "GET", pp, "", "", nil), 401)
	versions := []string{}
	for _, k := range []string{"v1", "v2"} {
		v := want(request(0, "createProjectVersion", "POST", pp+"/versions", "jca", jsonOf(map[string]any{"key": k, "name": k}), key()), 201)
		versions = append(versions, v.body["versionId"].(string))
	}
	setDefault := func(v string) {
		p := get("getProject", pp, "jca")
		want(request(0, "updateProject", "PATCH", pp, "jca", jsonOf(map[string]any{"defaultProductVersionId": v}), map[string]string{"If-Match": p.etag}), 200)
	}
	setDefault(versions[0])
	space := want(request(0, "createSpace", "POST", pp+"/spaces", "jca", `{"name":"Guides"}`, key()), 201)
	sid := space.body["spaceId"].(string)
	sp := "/spaces/" + sid
	collection := want(request(0, "createCollection", "POST", sp+"/collections", "jca", `{"name":"Manual","parentId":null}`, key()), 201)
	cid := collection.body["collectionId"].(string)
	asset := want(request(0, "createAsset", "POST", pp+"/assets", "jce", jsonOf(map[string]any{"name": "Diagram", "defaultAltText": "Library one", "mediaType": "image/png", "content": base64.StdEncoding.EncodeToString([]byte("joint asset one"))}), key()), 201)
	aid := asset.body["assetId"].(string)
	ap := "/assets/" + aid
	oldBytes := get("getAssetVersionContent", ap+"/versions/1/content", "jcv")
	inline := inlineDocumentLinkBody(t)
	want(request(0, "createSnippet", "POST", pp+"/snippets", "jce", jsonOf(map[string]any{"name": "Inline link", "locale": "en", "body": inline}), key()), 422)
	sn := want(request(0, "createSnippet", "POST", pp+"/snippets", "jce", jsonOf(map[string]any{"name": "Notice", "locale": "en", "body": textBody("notice one")}), key()), 201)
	nid := sn.body["snippetId"].(string)
	np := "/snippets/" + nid
	snippetDraft := get("getSnippetDraft", np+"/draft?locale=en", "jce")
	want(request(0, "saveSnippetDraft", "PUT", np+"/draft?locale=en", "jce", jsonOf(map[string]any{"body": inline, "expectedApprovedRevision": nil}), map[string]string{"If-Match": snippetDraft.etag}), 422)
	if after := get("getSnippetDraft", np+"/draft?locale=en", "jce"); after.etag != snippetDraft.etag {
		t.Fatal("rejected inline link advanced the Snippet draft")
	}
	freezeSnippet := func() liveProjectResult {
		d := get("getSnippetDraft", np+"/draft?locale=en", "jce")
		return want(request(0, "createSnippetRevision", "POST", np+"/revisions?locale=en", "jce", jsonOf(map[string]any{"expectedWorkingCopyVersion": d.body["workingCopyVersion"], "expectedApprovedRevision": d.body["approvedRevision"]}), key()), 201)
	}
	approveSnippet := func(n int, basis any) {
		s := get("getSnippet", np, "jcr")
		want(request(1, "approveSnippetRevision", "POST", fmt.Sprintf("%s/revisions/%d/approve?locale=en", np, n), "jcr", jsonOf(map[string]any{"expectedApprovedRevision": basis}), conditions(s.etag)), 200)
	}
	freezeSnippet()
	approveSnippet(1, nil)
	body := func(n int) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "Guide"}}},
			map[string]any{"type": "image", "id": "image1", "attrs": map[string]any{"assetId": aid, "altText": "Consumer override"}},
			map[string]any{"type": "snippetRef", "id": "notice1", "attrs": map[string]any{"snippetId": nid, "revision": n}},
		}}
	}
	createInput := map[string]any{"locale": "en", "title": "Guide one", "audience": "Internal", "body": body(1), "membership": map[string]any{"collectionIds": []string{cid}, "primaryCollectionId": cid}}
	createDoc := func(input map[string]any) liveProjectResult {
		return want(request(0, "createDocument", "POST", sp+"/documents", "jce", jsonOf(input), key()), 201)
	}
	inlineCreate := map[string]any{"locale": "en", "title": "Inline link", "audience": "Internal", "body": inline, "membership": createInput["membership"]}
	want(request(0, "createDocument", "POST", sp+"/documents", "jce", jsonOf(inlineCreate), key()), 422)
	doc := createDoc(createInput)
	did := doc.body["documentId"].(string)
	dp := "/documents/" + did
	draft := func(user string) liveProjectResult { return get("getWorkingCopy", dp+"/draft?locale=en", user) }
	d := draft("jce")
	if !reflect.DeepEqual(d.body["applicableProductVersionIds"], []any{versions[0]}) {
		t.Fatal("default not applied to new document")
	}
	setDefault(versions[1])
	if !reflect.DeepEqual(draft("jce").body, d.body) {
		t.Fatal("default rewrote existing draft")
	}
	second := createDoc(createInput)
	secondDraft := get("getWorkingCopy", "/documents/"+second.body["documentId"].(string)+"/draft?locale=en", "jce")
	if !reflect.DeepEqual(secondDraft.body["applicableProductVersionIds"], []any{versions[1]}) {
		t.Fatal("future default ignored")
	}
	saveBody := func(d liveProjectResult, b any, title string) string {
		return jsonOf(map[string]any{"title": title, "audience": d.body["audience"], "body": b, "applicableProductVersionIds": d.body["applicableProductVersionIds"], "expectedApprovedRevision": d.body["approvedRevision"]})
	}
	save := func(instance int, d liveProjectResult, b any, title string) liveProjectResult {
		return request(instance, "saveWorkingCopy", "PUT", dp+"/draft?locale=en", "jce", saveBody(d, b, title), map[string]string{"If-Match": d.etag})
	}
	before = state()
	want(request(0, "saveWorkingCopy", "PUT", dp+"/draft?locale=en", "jcv", saveBody(d, body(1), "Denied"), map[string]string{"If-Match": d.etag}), 403)
	if state() != before {
		t.Fatal("denied save emitted changes")
	}
	want(save(0, d, inline, "Inline link"), 422)
	if after := draft("jce"); after.etag != d.etag || state() != before {
		t.Fatal("rejected inline link changed the Document draft or emitted changes")
	}
	// Same complete saved basis races across service instances: one durable winner.
	var results [2]liveProjectResult
	var wg sync.WaitGroup
	for i := range 2 {
		wg.Add(1)
		go func(i int) { defer wg.Done(); results[i] = save(i, d, body(1), fmt.Sprintf("Winner %d", i)) }(i)
	}
	wg.Wait()
	statuses := []int{results[0].status, results[1].status}
	slices.Sort(statuses)
	if !reflect.DeepEqual(statuses, []int{200, 412}) {
		t.Fatalf("save race %v", statuses)
	}
	if scalar("SELECT count(*)::text FROM document_revisions WHERE document_id=$1", did) != "0" {
		t.Fatal("save minted revision")
	}
	freeze := func(d liveProjectResult) liveProjectResult {
		return want(request(0, "createRevision", "POST", dp+"/revisions?locale=en", "jce", jsonOf(map[string]any{"expectedWorkingCopyVersion": d.body["workingCopyVersion"], "expectedApprovedRevision": d.body["approvedRevision"]}), key()), 201)
	}
	editorial := func(user string) liveProjectResult { return get("getEditorial", dp+"/editorial?locale=en", user) }
	action := func(user, act string, n any, reason string) liveProjectResult {
		e := editorial(user)
		b := map[string]any{"action": act, "revision": n, "expectedApprovedRevision": e.body["approvedRevision"]}
		if reason != "" {
			b["reason"] = reason
		}
		return request(1, "applyEditorialAction", "POST", dp+"/editorial?locale=en", user, jsonOf(b), conditions(e.etag))
	}
	r1 := freeze(draft("jce"))
	want(action("jce", "submit", 1, ""), 200)
	// Later draft edits cannot replace the pending exact Revision.
	want(save(0, draft("jce"), body(1), "Edited while reviewing"), 200)
	want(action("jce", "approve", 1, ""), 403)
	want(action("jcr", "approve", 1, ""), 200)
	if editorial("jcr").body["approvedRevision"] != float64(1) {
		t.Fatal("approval target moved")
	}
	oldHistory := get("listRevisions", dp+"/revisions?locale=en&revision=1", "jcv")
	oldDraft := draft("jce")
	// Asset replacement appends bytes; KDoc retains identity/override. Publication
	// binding of an Asset version is Phase 3, not a version field in KDoc V1.
	want(request(0, "replaceAsset", "POST", ap+"/versions", "jce", jsonOf(map[string]any{"mediaType": "image/png", "content": base64.StdEncoding.EncodeToString([]byte("joint asset two"))}), key()), 201)
	am := get("getAsset", ap, "jce")
	want(request(0, "updateAsset", "PATCH", ap, "jce", `{"defaultAltText":"Library two"}`, map[string]string{"If-Match": am.etag}), 200)
	if !reflect.DeepEqual(get("getAssetVersionContent", ap+"/versions/1/content", "jcv").body, oldBytes.body) {
		t.Fatal("old asset bytes changed")
	}
	av1 := scalar("SELECT object_key FROM asset_versions WHERE asset_id=$1 AND version=1", aid)
	bytes, err := store.Get(ctx, av1)
	if err != nil || string(bytes) != "joint asset one" {
		t.Fatal("real object bytes differ", err)
	}
	sd := get("getSnippetDraft", np+"/draft?locale=en", "jce")
	want(request(0, "saveSnippetDraft", "PUT", np+"/draft?locale=en", "jce", jsonOf(map[string]any{"body": textBody("notice two"), "expectedApprovedRevision": 1}), map[string]string{"If-Match": sd.etag}), 200)
	freezeSnippet()
	approveSnippet(2, 1)
	if !reflect.DeepEqual(draft("jce").body, oldDraft.body) || !reflect.DeepEqual(get("listRevisions", dp+"/revisions?locale=en&revision=1", "jcv").body, oldHistory.body) {
		t.Fatal("library update propagated into consumer/history")
	}
	want(save(0, oldDraft, body(2), "Explicit upgrade"), 200)
	freeze(draft("jce"))
	want(action("jce", "submit", 2, ""), 200)
	// Fail the paired audit after the business decision/pointer writes. Business,
	// replay key, outbox and audit all have to roll back, then the same intent retries.
	e := editorial("jcr")
	ah := conditions(e.etag)
	ab := jsonOf(map[string]any{"action": "approve", "revision": 2, "expectedApprovedRevision": 1})
	before = state()
	exec(`CREATE FUNCTION joint_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'joint audit failure'; END $$;
 CREATE TRIGGER joint_audit_fail BEFORE INSERT ON core_change_audit FOR EACH ROW WHEN (NEW.project_id='` + pid + `') EXECUTE FUNCTION joint_audit_fail();`)
	failed := request(0, "applyEditorialAction", "POST", dp+"/editorial?locale=en", "jcr", ab, ah)
	exec(`DROP TRIGGER joint_audit_fail ON core_change_audit; DROP FUNCTION joint_audit_fail();`)
	want(failed, 500)
	if state() != before || !reflect.DeepEqual(editorial("jcr").body, e.body) {
		t.Fatal("audit fault committed business/event/audit")
	}
	approved := want(request(1, "applyEditorialAction", "POST", dp+"/editorial?locale=en", "jcr", ab, ah), 200)
	before = state()
	ar := want(request(0, "applyEditorialAction", "POST", dp+"/editorial?locale=en", "jcr", ab, ah), 200)
	if !reflect.DeepEqual(ar.body, approved.body) || ar.etag != approved.etag || state() != before {
		t.Fatal("approval replay emitted mutation")
	}
	// A rejected third revision preserves the last approval and immutable history.
	want(save(0, draft("jce"), body(2), "Needs correction"), 200)
	freeze(draft("jce"))
	want(action("jce", "submit", 3, ""), 200)
	want(action("jcr", "return", 3, "Needs a correction"), 200)
	if editorial("jcr").body["approvedRevision"] != float64(2) {
		t.Fatal("return erased prior approval")
	}
	if !reflect.DeepEqual(get("listRevisions", dp+"/revisions?locale=en&revision=1", "jcv").body, oldHistory.body) || r1.body["revision"] != float64(1) {
		t.Fatal("history changed")
	}
	// Direct Document grants block inherited edit/review; Collection membership
	// carries no ACL. Revocation also denies durable successful replay.
	scope := "?documentId=" + did
	grant(scope, "jce", "editor", "custom")
	for _, u := range []string{"jcr", "jcv"} {
		want(request(0, "getWorkingCopy", "GET", dp+"/draft?locale=en", u, "", nil), 404)
	}
	refs := get("listSnippetReferences", np+"/references", "jcv")
	for _, v := range refs.body["items"].([]any) {
		if v.(map[string]any)["documentId"] == did {
			t.Fatal("hidden reference leaked")
		}
	}
	get("getWorkingCopy", dp+"/draft?locale=en", "jca")
	grant(scope, "jcr", "reviewer", "")
	get("getWorkingCopy", dp+"/draft?locale=en", "jcr")
	grant(scope, "jce", nil, "")
	want(request(0, "saveWorkingCopy", "PUT", dp+"/draft?locale=en", "jce", saveBody(oldDraft, body(2), "Revoked"), map[string]string{"If-Match": oldDraft.etag}), 404)
	grant(scope, "jcr", nil, "")
	before = state()
	want(request(1, "applyEditorialAction", "POST", dp+"/editorial?locale=en", "jcr", ab, ah), 404)
	if state() != before {
		t.Fatal("revoked replay emitted mutation")
	}
	grant(scope, "jce", "editor", "inherit")
	// Wrong-Space membership is rejected atomically; identity remains single-Space.
	other := want(request(0, "createSpace", "POST", pp+"/spaces", "jca", `{"name":"Other"}`, key()), 201)
	oc := want(request(0, "createCollection", "POST", "/spaces/"+other.body["spaceId"].(string)+"/collections", "jca", `{"name":"Foreign collection","parentId":null}`, key()), 201)
	dm := get("getDocument", dp, "jce")
	before = state()
	want(request(0, "updateDocument", "PATCH", dp, "jce", jsonOf(map[string]any{"collectionIds": []any{oc.body["collectionId"]}, "primaryCollectionId": oc.body["collectionId"]}), map[string]string{"If-Match": dm.etag}), 422)
	if state() != before || get("getDocument", dp, "jce").body["spaceId"] != sid {
		t.Fatal("invalid membership changed identity")
	}
	// Space and Project archive freeze writes while reads and old versions survive.
	want(request(0, "archiveSpace", "POST", sp+"/archive", "jca", "", key()), 200)
	before = state()
	want(save(0, draft("jce"), body(2), "Archived"), 409)
	want(request(0, "createDocument", "POST", sp+"/documents", "jce", jsonOf(createInput), key()), 409)
	want(action("jcr", "submit", 3, ""), 409)
	if state() != before {
		t.Fatal("archived Space writes emitted mutation")
	}
	want(request(0, "archiveProject", "POST", pp+"/archive", "jca", "", key()), 200)
	before = state()
	want(request(1, "createProject", "POST", "/projects", "jca", projectInput, pk), 409)
	want(request(0, "createAsset", "POST", pp+"/assets", "jce", `{}`, key()), 409)
	want(request(0, "saveSnippetDraft", "PUT", np+"/draft?locale=en", "jce", `{}`, map[string]string{"If-Match": sd.etag}), 409)
	get("getAssetVersionContent", ap+"/versions/1/content", "jcv")
	get("listRevisions", dp+"/revisions?locale=en&revision=1", "jcv")
	if state() != before {
		t.Fatal("archive rejection/read emitted mutation")
	}
	// Publication snapshot storage exists since P3-T005; editorial approvals
	// must never write snapshots — generation is an explicit Site command.
	if scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id=$1 AND event_type<>'core.change.v1'`, pid) != "0" || scalar(`SELECT count(*)::text FROM publications WHERE project_id=$1`, pid) != "0" {
		t.Fatal("approval created publication work")
	}
	if scalar(`SELECT count(*)::text FROM outbox_events e FULL JOIN core_change_audit a ON a.event_id=e.id WHERE coalesce(e.project_id,a.project_id)=$1 AND (e.id IS NULL OR a.event_id IS NULL)`, pid) != "0" {
		t.Fatal("unpaired event/audit")
	}

	// Adversarial identities exercise the formal ASCII ordering independently of
	// random lowercase API IDs, on the same database locale as real deployments.
	exec(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('JcZ','jco','Z','en','a'),('Jca','jco','a','en','b');
 INSERT INTO project_memberships VALUES('JcZ','jca','administrator'),('Jca','jca','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('JsZ','JcZ','Z'),('Jsa','JcZ','a');
 INSERT INTO collections(id,space_id,name,position) VALUES('JkZ','JsZ','Z',1),('Jka','JsZ','a',2);
 INSERT INTO project_versions(id,project_id,key,name) VALUES('JvZ','JcZ','Z','Z'),('Jva','JcZ','a','a');`)
	for _, tc := range []struct {
		op, path, id  string
		first, second string
	}{
		{"listProjects", "/projects?organizationId=jco", "projectId", "JcZ", "Jca"},
		{"listSpaces", "/projects/JcZ/spaces", "spaceId", "JsZ", "Jsa"},
		{"listCollections", "/spaces/JsZ/collections", "collectionId", "JkZ", "Jka"},
		{"listProjectVersions", "/projects/JcZ/versions", "versionId", "JvZ", "Jva"},
	} {
		t.Run(tc.op+"_ASCII", func(t *testing.T) {
			sep := "?"
			if strings.Contains(tc.path, "?") {
				sep = "&"
			}
			path := tc.path + sep + "limit=1"
			r := get(tc.op, path, "jca")
			if r.body["items"].([]any)[0].(map[string]any)[tc.id] != tc.first {
				t.Fatalf("ASCII first: %s", r.raw)
			}
			cursor := r.body["nextCursor"].(string)
			r = want(request(1, tc.op, "GET", path+"&cursor="+cursor, "jca", "", nil), 200)
			if r.body["items"].([]any)[0].(map[string]any)[tc.id] != tc.second {
				t.Fatalf("ASCII continuation: %s", r.raw)
			}
		})
	}
	t.Log("Joint API acceptance: real creation, four roles/custom grants, conditional race, exact review/return, library independence/explicit upgrade, defaults, archive, paired rollback/retry/replay and ASCII pagination verified")
}
