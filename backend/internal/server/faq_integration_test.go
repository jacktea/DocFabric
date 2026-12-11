package server

import (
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
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

// Real PostgreSQL and HTTP; every declared response is validated by the Node
// runner against OpenAPI. Injected 500s test transactional failure, not fixtures.
func TestFaqIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('zfaqo','Snippet Org'),('zfaqfo','Foreign');
 INSERT INTO users(id,display_name) VALUES('zfaqa','Admin'),('zfaqe','Editor'),('zfaqr','Reviewer'),('zfaqv','Viewer'),('zfaqg','Org Only'),('zfaqf','Foreign'),('zfaqx','Scoped');
 INSERT INTO organization_memberships VALUES('zfaqo','zfaqa','administrator'),('zfaqo','zfaqe','editor'),('zfaqo','zfaqr','reviewer'),('zfaqo','zfaqv','viewer'),('zfaqo','zfaqg','administrator'),('zfaqo','zfaqx','viewer'),('zfaqfo','zfaqf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('zfaqp','zfaqo','Snippets','en','m1'),('zfaqp2','zfaqo','Second','en','m1'),('zfaqfp','zfaqfo','Foreign','en','m1');
 INSERT INTO project_memberships VALUES('zfaqp','zfaqa','administrator'),('zfaqp','zfaqe','editor'),('zfaqp','zfaqr','reviewer'),('zfaqp','zfaqv','viewer'),('zfaqp','zfaqx','viewer'),('zfaqp2','zfaqa','administrator'),('zfaqfp','zfaqf','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('zfaqs','zfaqp','Docs');
 INSERT INTO space_role_grants VALUES('zfaqs','zfaqx','reviewer');`)
	tokens := map[string]string{}
	for _, u := range []string{"zfaqa", "zfaqe", "zfaqr", "zfaqv", "zfaqg", "zfaqf", "zfaqx"} {
		token := "faq-" + u + strings.Repeat("x", 40)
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
		return map[string]string{"Idempotency-Key": fmt.Sprintf("faq-intent-%06d", keyN)}
	}
	textBody := func(text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": text}}}}}
	}
	createInput := jsonOf(map[string]any{"question": "How?", "locale": "en", "answer": textBody("one"), "audience": "Public"})
	for _, u := range []string{"", "zfaqv", "zfaqx", "zfaqg", "zfaqf"} {
		status, code := 403, "FORBIDDEN"
		if u == "" {
			status, code = 401, "UNAUTHENTICATED"
		}
		if u == "zfaqg" || u == "zfaqf" {
			status, code = 404, "NOT_FOUND"
		}
		want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", u, createInput, key()), status, code)
	}
	inline := inlineDocumentLinkBody(t)
	inlineCreate := jsonOf(map[string]any{"question": "Inline link?", "locale": "en", "answer": inline, "audience": "Public"})
	want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", inlineCreate, key()), 422, "VALIDATION_FAILED")
	var id, base string
	var createKey map[string]string
	t.Run("core_editorial_and_version_retirement", func(t *testing.T) {
		createKey = key()
		created := request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", createInput, createKey)
		want(created, 201, "")
		id = created.body["faqId"].(string)
		base = "/faqs/" + id
		want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", jsonOf(map[string]any{"question": "Retired?", "locale": "en", "answer": textBody("x"), "audience": "Public", "applicableProductVersionIds": []string{}}), key()), 422, "VALIDATION_FAILED")
		want(request(1, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", createInput, createKey), 201, "")
		want(request(0, "getFaq", "GET", base, "zfaqv", "", nil), 200, "")
		want(request(0, "getFaq", "GET", base, "zfaqf", "", nil), 404, "NOT_FOUND")
		want(request(0, "listFaqs", "GET", "/projects/zfaqp/faqs?limit=1", "zfaqv", "", nil), 200, "")
		draft := func() liveProjectResult {
			return request(0, "getFaqWorkingCopy", "GET", base+"/draft?locale=en", "zfaqe", "", nil)
		}
		d := draft()
		want(d, 200, "")
		if _, has := d.body["applicableProductVersionIds"]; has {
			t.Fatalf("unexpected applicableProductVersionIds on FAQ draft: %v", d.body)
		}
		save := func(current liveProjectResult, text, user string) liveProjectResult {
			return request(0, "saveFaqWorkingCopy", "PUT", base+"/draft?locale=en", user, jsonOf(map[string]any{"question": "How?", "answer": textBody(text), "audience": "Public", "expectedApprovedRevision": current.body["approvedRevision"]}), map[string]string{"If-Match": current.etag})
		}
		want(save(d, "denied", "zfaqv"), 403, "FORBIDDEN")
		want(request(0, "saveFaqWorkingCopy", "PUT", base+"/draft?locale=en", "zfaqe", jsonOf(map[string]any{"question": "How?", "answer": textBody("x"), "audience": "Public", "applicableProductVersionIds": []string{}, "expectedApprovedRevision": d.body["approvedRevision"]}), map[string]string{"If-Match": d.etag}), 422, "VALIDATION_FAILED")
		inlineSave := jsonOf(map[string]any{"question": "Inline link?", "answer": inline, "audience": "Public", "expectedApprovedRevision": d.body["approvedRevision"]})
		want(request(0, "saveFaqWorkingCopy", "PUT", base+"/draft?locale=en", "zfaqe", inlineSave, map[string]string{"If-Match": d.etag}), 422, "VALIDATION_FAILED")
		if after := draft(); after.etag != d.etag {
			t.Fatal("rejected inline link advanced the FAQ draft")
		}
		updated := save(d, "two", "zfaqe")
		want(updated, 200, "")
		want(save(d, "stale", "zfaqe"), 412, "FAQ_CONFLICT")
		if scalar("SELECT count(*)::text FROM faq_revisions WHERE faq_id=$1", id) != "0" {
			t.Fatal("ordinary save created revision")
		}
		freeze := func(d liveProjectResult, h map[string]string) liveProjectResult {
			return request(0, "createFaqRevision", "POST", base+"/revisions?locale=en", "zfaqe", jsonOf(map[string]any{"expectedWorkingCopyVersion": d.body["workingCopyVersion"], "expectedApprovedRevision": d.body["approvedRevision"]}), h)
		}
		fk := key()
		r := freeze(updated, fk)
		want(r, 201, "")
		if _, has := r.body["applicableProductVersionIds"]; has {
			t.Fatalf("unexpected applicableProductVersionIds on FAQ revision: %v", r.body)
		}
		want(freeze(updated, fk), 201, "")
		want(request(0, "listFaqRevisions", "GET", base+"/revisions?locale=en&revision=1", "zfaqv", "", nil), 200, "")
		editorial := func(user string) liveProjectResult {
			return request(0, "getFaqEditorial", "GET", base+"/editorial?locale=en", user, "", nil)
		}
		action := func(user, name string, target any, e liveProjectResult) liveProjectResult {
			h := key()
			h["If-Match"] = e.etag
			in := map[string]any{"action": name, "revision": target, "expectedApprovedRevision": e.body["approvedRevision"]}
			if name == "return" {
				in["reason"] = "Please revise"
			}
			return request(0, "applyFaqEditorialAction", "POST", base+"/editorial?locale=en", user, jsonOf(in), h)
		}
		e := editorial("zfaqe")
		want(e, 200, "")
		want(action("zfaqe", "submit", 1, e), 200, "")
		want(save(updated, "draft after submission", "zfaqe"), 200, "")
		want(action("zfaqe", "approve", 1, editorial("zfaqe")), 403, "FORBIDDEN")
		before := scalar("SELECT count(*)::text FROM publications")
		want(action("zfaqr", "approve", 2, editorial("zfaqr")), 404, "NOT_FOUND")
		want(action("zfaqr", "approve", 1, editorial("zfaqr")), 200, "")
		if scalar("SELECT count(*)::text FROM publications") != before {
			t.Fatal("approval published")
		}
		if scalar("SELECT answer->'content'->0->'content'->0->>'text' FROM faq_revisions WHERE faq_id=$1 AND locale='en' AND revision_no=1", id) != "two" {
			t.Fatal("review followed draft")
		}
		// Immutable database history is enforced even for trusted direct SQL.
		if _, err = pool.Exec(ctx, "UPDATE faq_revisions SET question='rewrite' WHERE faq_id=$1", id); err == nil {
			t.Fatal("mutable revision")
		}
		if _, err = pool.Exec(ctx, "DELETE FROM faq_editorial_decisions WHERE faq_id=$1", id); err == nil {
			t.Fatal("mutable decisions")
		}
		d = draft()
		want(d, 200, "")
		want(freeze(d, key()), 201, "")
		want(action("zfaqe", "submit", 2, editorial("zfaqe")), 200, "")
		want(action("zfaqr", "return", 2, editorial("zfaqr")), 200, "")
		want(action("zfaqe", "archive", nil, editorial("zfaqe")), 200, "")
		want(save(d, "archived", "zfaqe"), 409, "ARCHIVED")
		want(freeze(d, fk), 409, "ARCHIVED")
		want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", createInput, createKey), 409, "ARCHIVED")
		// Add a locale to the same identity without reviving the archived locale.
		want(request(0, "createFaqLocale", "POST", base+"/locales", "zfaqe", jsonOf(map[string]any{"question": "怎么做？", "locale": "zh-CN", "answer": textBody("中文"), "audience": "Public", "applicableProductVersionIds": []string{}}), key()), 422, "VALIDATION_FAILED")
		localeIn := jsonOf(map[string]any{"question": "怎么做？", "locale": "zh-CN", "answer": textBody("中文"), "audience": "Public"})
		want(request(0, "createFaqLocale", "POST", base+"/locales", "zfaqe", localeIn, key()), 201, "")
		want(request(0, "getFaqWorkingCopy", "GET", base+"/draft?locale=zh-CN", "zfaqv", "", nil), 200, "")
		want(request(0, "createFaqLocale", "POST", base+"/locales", "zfaqe", localeIn, key()), 409, "EDITORIAL_CONFLICT")
		next := request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", createInput, key())
		want(next, 201, "")
		nextID := next.body["faqId"].(string)

		// Two independent HTTP processes replay one exact request atomically.
		nextBase := "/faqs/" + nextID
		nd := request(0, "getFaqWorkingCopy", "GET", nextBase+"/draft?locale=en", "zfaqe", "", nil)
		freezeInput := jsonOf(map[string]any{"expectedWorkingCopyVersion": nd.body["workingCopyVersion"], "expectedApprovedRevision": nil})
		sharedKey := key()
		var wg sync.WaitGroup
		results := make(chan liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func(instance int) {
				defer wg.Done()
				results <- request(instance, "createFaqRevision", "POST", nextBase+"/revisions?locale=en", "zfaqe", freezeInput, sharedKey)
			}(i)
		}
		wg.Wait()
		close(results)
		for result := range results {
			want(result, 201, "")
		}
		if scalar("SELECT count(*)::text FROM faq_revisions WHERE faq_id=$1", nextID) != "1" {
			t.Fatal("concurrent replay duplicated revision")
		}
		// A late database failure rolls back identity, content, event, audit and replay key.
		exec(`CREATE FUNCTION test_faq_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected FAQ failure'; END $$;
 CREATE TRIGGER zz_test_faq_fail AFTER INSERT ON faq_working_copies FOR EACH ROW EXECUTE FUNCTION test_faq_fail();`)
		beforeFaqs := scalar("SELECT count(*)::text FROM faqs")
		beforeEvents := scalar("SELECT count(*)::text FROM outbox_events")
		failureKey := key()
		want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", createInput, failureKey), 500, "INTERNAL_ERROR")
		if scalar("SELECT count(*)::text FROM faqs") != beforeFaqs || scalar("SELECT count(*)::text FROM outbox_events") != beforeEvents {
			t.Fatal("failed create leaked state")
		}
		exec("DROP TRIGGER zz_test_faq_fail ON faq_working_copies; DROP FUNCTION test_faq_fail()")
		want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", createInput, failureKey), 201, "")
	})
	t.Run("admin_search_projection", func(t *testing.T) {
		// Actual consumers receive every FAQ event. Since P5-T005 FAQ editorial
		// events are admin projection triggers, so a real engine is supplied; the
		// reader projection still ignores them (only activation may write).
		meili, meiliErr := search.NewMeili(search.MeiliConfig{
			Endpoint: os.Getenv("DOCFABRIC_MEILISEARCH_URL"),
			APIKey:   os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY"),
		})
		if meiliErr != nil {
			t.Fatal(meiliErr)
		}
		route := worker.RouteCoreChange(func(context.Context, worker.Event) error { t.Error("FAQ invoked publication builder"); return nil }, worker.AdminSearchProjectionHandler(pool, meili, slog.Default()), worker.ReaderSearchProjectionHandler(pool, meili, slog.Default()))
		rows, e2 := pool.Query(ctx, "SELECT id,project_id,event_type,aggregate_id,payload FROM outbox_events WHERE project_id='zfaqp' AND event_type='core.change.v1' AND payload->'target'->>'kind' LIKE 'faq%'")
		if e2 != nil {
			t.Fatal(e2)
		}
		events := []worker.Event{}
		for rows.Next() {
			var event worker.Event
			if e2 = rows.Scan(&event.ID, &event.ProjectID, &event.Type, &event.AggregateID, &event.Payload); e2 != nil {
				t.Fatal(e2)
			}
			events = append(events, event)
		}
		e2 = rows.Err()
		rows.Close()
		if e2 != nil {
			t.Fatal(e2)
		}
		if len(events) == 0 {
			t.Fatal("no FAQ events")
		}
		for _, event := range events {
			if e2 = route(ctx, event); e2 != nil {
				t.Fatal(e2)
			}
		}
	})
	t.Run("revocation_and_archive", func(t *testing.T) {
		// Revocation is checked at query time and before idempotency replay.
		exec("DELETE FROM project_memberships WHERE project_id='zfaqp' AND user_id='zfaqe'")
		want(request(0, "getFaq", "GET", base, "zfaqe", "", nil), 404, "NOT_FOUND")
		want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqe", createInput, createKey), 404, "NOT_FOUND")
		exec("UPDATE projects SET lifecycle='archived' WHERE id='zfaqp'")
		want(request(0, "createFaq", "POST", "/projects/zfaqp/faqs", "zfaqa", createInput, key()), 409, "ARCHIVED")
		want(request(0, "getFaq", "GET", base, "zfaqa", "", nil), 200, "")
		if scalar("SELECT count(*)::text FROM core_change_audit WHERE project_id='zfaqp'") == "0" {
			t.Fatal("missing transactional audit")
		}
	})
	t.Log("FAQ core invariants passed: Project isolation, exact review, save/revision separation, archive, permission revocation")
}
