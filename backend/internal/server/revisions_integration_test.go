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
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestRevisionsIntegration(t *testing.T) {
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
		var v string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&v); e != nil {
			t.Fatal(e)
		}
		return v
	}
	exec(`INSERT INTO organizations(id,name) VALUES('ro','Review'),('rfo','Foreign');
 INSERT INTO users(id,display_name) VALUES('ra','Admin'),('re','Editor'),('rr','Reviewer'),('rv','Viewer'),('rg','Org only'),('rf','Foreign');
 INSERT INTO organization_memberships VALUES('ro','ra','administrator'),('ro','re','editor'),('ro','rr','reviewer'),('ro','rv','viewer'),('ro','rg','administrator'),('rfo','rf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('rp','ro','Review','en','v1'),('rfp','rfo','Foreign','en','v1');
 INSERT INTO project_memberships VALUES('rp','ra','administrator'),('rp','re','editor'),('rp','rr','reviewer'),('rp','rv','viewer'),('rfp','rf','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('rs','rp','Review'),('rfs','rfp','Foreign');`)
	tokens := map[string]string{}
	for _, u := range []string{"ra", "re", "rr", "rv", "rg", "rf"} {
		token := "revision-" + u + strings.Repeat("x", 40)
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
	client := &http.Client{Timeout: 15 * time.Second}
	request := func(instance int, method, path, user, body string, headers map[string]string) liveProjectResult {
		t.Helper()
		req, e := http.NewRequest(method, servers[instance].URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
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
		data, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		decoded := map[string]any{}
		if e = json.Unmarshal(data, &decoded); e != nil {
			t.Fatalf("%d: %s", res.StatusCode, data)
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("missing no-store")
		}
		route := strings.Split(path, "?")[0]
		operation := "getWorkingCopy"
		switch {
		case strings.HasSuffix(route, "/editorial"):
			operation = "getEditorial"
			if method == "POST" {
				operation = "applyEditorialAction"
			}
		case strings.HasSuffix(route, "/revisions"):
			operation = "listRevisions"
			if method == "POST" {
				operation = "createRevision"
			}
		case strings.HasSuffix(route, "/draft"):
			if method == "PUT" {
				operation = "saveWorkingCopy"
			}
		case strings.HasSuffix(route, "/documents"):
			operation = "createDocument"
		default:
			operation = "getDocument"
		}
		if res.StatusCode < 500 {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": res.Header.Get("Cache-Control")}
			for _, k := range []string{"ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: data, etag: res.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || code != "" && r.body["code"] != code {
			t.Fatalf("want %d/%s got %d: %s", status, code, r.status, r.raw)
		}
	}
	encode := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	body := func(text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "paragraph", "id": "rp1", "content": []any{map[string]any{"type": "text", "text": text}}}}}
	}
	key := 0
	nextKey := func() string { key++; return fmt.Sprintf("revision-key-%08d", key) }
	create := func() string {
		r := request(0, "POST", "/spaces/rs/documents", "re", encode(map[string]any{"locale": "en", "title": "Original", "audience": "Public", "body": body("Original")}), map[string]string{"Idempotency-Key": nextKey()})
		want(r, 201, "")
		return r.body["documentId"].(string)
	}
	id := create()
	other := create()
	base := "/documents/" + id
	read := func(user, suffix string) liveProjectResult {
		path := base + suffix
		if suffix != "" {
			path += "?locale=en"
		}
		r := request(0, "GET", path, user, "", nil)
		want(r, 200, "")
		return r
	}
	freezeInput := func(w liveProjectResult) string {
		return encode(map[string]any{"expectedWorkingCopyVersion": w.body["workingCopyVersion"], "expectedApprovedRevision": w.body["approvedRevision"]})
	}
	freeze := func(w liveProjectResult, k string) liveProjectResult {
		return request(0, "POST", base+"/revisions?locale=en", "re", freezeInput(w), map[string]string{"Idempotency-Key": k})
	}
	editorial := func(user string) liveProjectResult { return read(user, "/editorial") }
	actBody := func(action string, revision, basis any, reason string) string {
		b := map[string]any{"action": action, "revision": revision, "expectedApprovedRevision": basis}
		if reason != "" {
			b["reason"] = reason
		}
		return encode(b)
	}
	act := func(user string, e liveProjectResult, action string, revision any, reason string) liveProjectResult {
		return request(0, "POST", base+"/editorial?locale=en", user, actBody(action, revision, e.body["approvedRevision"], reason), map[string]string{"If-Match": e.etag, "Idempotency-Key": nextKey()})
	}
	save := func(text string) liveProjectResult {
		w := read("re", "/draft")
		r := request(0, "PUT", base+"/draft?locale=en", "re", encode(map[string]any{"expectedApprovedRevision": w.body["approvedRevision"], "title": text, "audience": "Internal", "body": body(text)}), map[string]string{"If-Match": w.etag})
		want(r, 200, "")
		return r
	}
	siteState := func() string {
		// Site/Publication storage is not delivered in Phase 1. Assert that review
		// adds no such storage or publish work; this is not activation acceptance.
		// notification.event.v1 rows (ADR-071) are not publication work either.
		return scalar("SELECT count(*)::text FROM pg_tables WHERE schemaname='public' AND (tablename LIKE '%publication%' OR tablename='sites')") + scalar("SELECT coalesce(json_agg(row_to_json(e) ORDER BY id)::text,'[]') FROM outbox_events e WHERE event_type NOT IN ('core.change.v1','notification.event.v1')")
	}
	publicationBefore := siteState()
	var firstRevision liveProjectResult
	t.Run("exact_snapshot_replay_and_failures", func(t *testing.T) {
		w := read("re", "/draft")
		k := nextKey()
		firstRevision = freeze(w, k)
		want(firstRevision, 201, "")
		if firstRevision.body["sourceWorkingCopyVersion"] != w.body["workingCopyVersion"] || firstRevision.body["title"] != "Original" || !reflect.DeepEqual(firstRevision.body["body"], w.body["body"]) {
			t.Fatal("snapshot not exact saved wire version")
		}
		if editorial("rr").body["editorialState"] != "draft" {
			t.Fatal("freeze submitted implicitly")
		}
		save("Later draft")
		replay := request(1, "POST", base+"/revisions?locale=en", "re", freezeInput(w), map[string]string{"Idempotency-Key": k})
		want(replay, 201, "")
		if !reflect.DeepEqual(replay.body, firstRevision.body) {
			t.Fatal("replay drift")
		}
		changed := read("re", "/draft")
		want(freeze(changed, k), 409, "IDEMPOTENCY_KEY_REUSED")
		stale := freeze(w, nextKey())
		want(stale, 409, "DOCUMENT_CONFLICT")
		c := stale.body["conflict"].(map[string]any)
		if c["comparable"] != true || c["approvedBase"] != nil || !reflect.DeepEqual(c["latestWorkingCopy"], changed.body) {
			t.Fatal("incomplete conflict")
		}
		for _, bad := range []string{`{}`, `{"expectedApprovedRevision":null,"expectedWorkingCopyVersion":"x","body":{}}`, `{"expectedApprovedRevision":0,"expectedWorkingCopyVersion":"x"}`} {
			want(request(0, "POST", base+"/revisions?locale=en", "re", bad, map[string]string{"Idempotency-Key": nextKey()}), 422, "VALIDATION_FAILED")
		}
		want(request(0, "POST", base+"/revisions?locale=en", "re", freezeInput(changed), nil), 400, "MALFORMED_REQUEST")
		want(request(0, "POST", base+"/revisions?locale=en", "re", encode(map[string]any{"expectedWorkingCopyVersion": strings.Trim(read("re", "").etag, `"`), "expectedApprovedRevision": nil}), map[string]string{"Idempotency-Key": nextKey()}), 409, "DOCUMENT_CONFLICT")
		want(request(0, "POST", base+"/revisions?locale=en", "rr", freezeInput(changed), map[string]string{"Idempotency-Key": nextKey()}), 409, "DOCUMENT_CONFLICT")
		if scalar("SELECT count(*)::text FROM document_revisions WHERE document_id=$1", id) != "1" {
			t.Fatal("failure allocated revision")
		}
		exec("UPDATE revision_action_requests SET completed_at=clock_timestamp()-interval '25 hours' WHERE document_id=$1 AND request_key=$2", id, k)
		want(freeze(changed, k), 201, "")
	})
	t.Run("concurrent_monotonic_and_idempotent", func(t *testing.T) {
		w := read("re", "/draft")
		var results [4]liveProjectResult
		var wg sync.WaitGroup
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = request(i%2, "POST", base+"/revisions?locale=en", "re", freezeInput(w), map[string]string{"Idempotency-Key": fmt.Sprintf("parallel-revision-%08d", i)})
			}(i)
		}
		wg.Wait()
		for _, r := range results {
			want(r, 201, "")
		}
		if scalar("SELECT string_agg(revision_no::text,',' ORDER BY revision_no) FROM document_revisions WHERE document_id=$1", id) != "1,2,3,4,5,6" {
			t.Fatal("nonmonotonic allocation")
		}
		shared := nextKey()
		for i := range results {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				results[i] = request(i%2, "POST", base+"/revisions?locale=en", "re", freezeInput(w), map[string]string{"Idempotency-Key": shared})
			}(i)
		}
		wg.Wait()
		for _, r := range results {
			want(r, 201, "")
			if !reflect.DeepEqual(r.body, results[0].body) {
				t.Fatal("duplicate key allocated twice")
			}
		}
	})
	t.Run("history_snapshot_exact_filter_and_reauthorization", func(t *testing.T) {
		page := request(0, "GET", base+"/revisions?locale=en&limit=1", "rv", "", nil)
		want(page, 200, "")
		cursor := page.body["nextCursor"].(string)
		want(freeze(read("re", "/draft"), nextKey()), 201, "")
		total := 1
		next := cursor
		for next != "" {
			r := request(1, "GET", base+"/revisions?locale=en&limit=1&cursor="+next, "rv", "", nil)
			want(r, 200, "")
			total += len(r.body["items"].([]any))
			next = ""
			if c, ok := r.body["nextCursor"].(string); ok {
				next = c
			}
		}
		if total != 8 {
			t.Fatalf("live keyset did not reach new revision 8 cleanly: %d", total)
		}
		var revSnapExists bool
		if e := pool.QueryRow(context.Background(), "SELECT to_regclass('public.revision_list_snapshots') IS NOT NULL").Scan(&revSnapExists); e != nil || revSnapExists {
			t.Fatalf("expected revision_list_snapshots to be dropped by migration 0017, exists=%v (%v)", revSnapExists, e)
		}
		exact := request(0, "GET", base+"/revisions?locale=en&revision=1", "rv", "", nil)
		want(exact, 200, "")
		if !reflect.DeepEqual(exact.body["items"].([]any)[0], firstRevision.body) {
			t.Fatal("history changed")
		}
		empty := request(0, "GET", base+"/revisions?locale=en&revision=999", "rv", "", nil)
		want(empty, 200, "")
		if len(empty.body["items"].([]any)) != 0 {
			t.Fatal("nonempty missing exact filter")
		}
		want(request(0, "GET", base+"/revisions?locale=en&limit=1&cursor="+cursor+"&limit=2", "rv", "", nil), 400, "MALFORMED_REQUEST")
		want(request(0, "GET", base+"/revisions?locale=en&limit=1&cursor="+cursor+"&revision=1", "rv", "", nil), 400, "INVALID_CURSOR")
		want(request(0, "GET", base+"/revisions?locale=en&limit=2&cursor="+cursor, "rv", "", nil), 400, "INVALID_CURSOR")
		want(request(0, "GET", base+"/revisions?locale=en&limit=1&cursor="+cursor, "re", "", nil), 400, "INVALID_CURSOR")
		want(request(0, "GET", "/documents/"+other+"/revisions?locale=en&limit=1&cursor="+cursor, "rv", "", nil), 400, "INVALID_CURSOR")
		for _, q := range []string{"revision=0", "revision=1.5", "limit=101", "locale="} {
			want(request(0, "GET", base+"/revisions?locale=en&"+q, "rv", "", nil), map[bool]int{true: 400, false: 422}[q == "locale="], map[bool]string{true: "MALFORMED_REQUEST", false: "VALIDATION_FAILED"}[q == "locale="])
		}
		exec("UPDATE project_memberships SET role='editor' WHERE project_id='rp' AND user_id='rv'")
		want(request(0, "GET", base+"/revisions?locale=en&limit=1&cursor="+cursor, "rv", "", nil), 400, "INVALID_CURSOR")
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id='rp' AND user_id='rv'")
		shortSrv := httptest.NewServer(NewRouter(pool, core.New(pool).SetCursorTTL(10*time.Millisecond)))
		defer shortSrv.Close()
		shortReq, _ := http.NewRequest("GET", shortSrv.URL+"/api/v1"+base+"/revisions?locale=en&limit=1", nil)
		shortReq.Header.Set("Authorization", "Bearer "+tokens["rv"])
		shortResp, e := (&http.Client{Timeout: 5 * time.Second}).Do(shortReq)
		if e != nil {
			t.Fatal(e)
		}
		var shortBody map[string]any
		_ = json.NewDecoder(shortResp.Body).Decode(&shortBody)
		_ = shortResp.Body.Close()
		expired := shortBody["nextCursor"].(string)
		time.Sleep(25 * time.Millisecond)
		want(request(0, "GET", base+"/revisions?locale=en&limit=1&cursor="+expired, "rv", "", nil), 400, "INVALID_CURSOR")
	})
	t.Run("exact_review_return_approval_and_stale_context", func(t *testing.T) {
		e := editorial("re")
		want(act("re", e, "approve", 1, ""), 403, "FORBIDDEN")
		re := editorial("rr")
		want(act("rr", re, "approve", 1, ""), 409, "EDITORIAL_CONFLICT")
		want(act("rr", re, "return", 1, "reason"), 409, "EDITORIAL_CONFLICT")
		want(act("re", e, "submit", 999, ""), 404, "NOT_FOUND")
		submitted := act("re", e, "submit", 1, "")
		want(submitted, 200, "")
		if submitted.body["reviewRevision"] != float64(1) {
			t.Fatal("wrong pending target")
		}
		save("After submission")
		pending := editorial("rr")
		want(act("rr", pending, "submit", 2, ""), 409, "EDITORIAL_CONFLICT")
		want(act("rr", pending, "approve", 2, ""), 409, "EDITORIAL_CONFLICT")
		for _, bad := range []string{actBody("return", 1, nil, ""), actBody("return", 1, nil, " "), `{"action":"archive","revision":1,"expectedApprovedRevision":null}`, `{"action":"submit","revision":null,"expectedApprovedRevision":null}`} {
			want(request(0, "POST", base+"/editorial?locale=en", "rr", bad, map[string]string{"If-Match": pending.etag, "Idempotency-Key": nextKey()}), 422, "VALIDATION_FAILED")
		}
		returned := act("rr", pending, "return", 1, "Needs a correction")
		want(returned, 200, "")
		if returned.body["editorialState"] != "draft" || returned.body["reviewRevision"] != nil {
			t.Fatal("return failed")
		}
		decisions := returned.body["decisions"].([]any)
		d := decisions[len(decisions)-1].(map[string]any)
		if d["reason"] != "Needs a correction" || d["actorId"] != "rr" || d["revision"] != float64(1) {
			t.Fatal("decision target/reason not retained")
		}
		want(act("rr", pending, "approve", 1, ""), 412, "RESOURCE_CONFLICT")
		want(act("re", editorial("re"), "submit", 2, ""), 200, "")
		pending = editorial("rr")
		draft := read("re", "/draft")
		metadata := read("re", "")
		approveBody := actBody("approve", 2, nil, "Approved exact two")
		approveKey := nextKey()
		headers := map[string]string{"If-Match": pending.etag, "Idempotency-Key": approveKey}
		approved := request(0, "POST", base+"/editorial?locale=en", "rr", approveBody, headers)
		want(approved, 200, "")
		if approved.body["approvedRevision"] != float64(2) || approved.body["reviewRevision"] != nil || approved.body["editorialState"] != "approved" {
			t.Fatal("approval pointers wrong")
		}
		replay := request(1, "POST", base+"/editorial?locale=en", "rr", approveBody, headers)
		want(replay, 200, "")
		if !reflect.DeepEqual(replay.body, approved.body) || replay.etag != approved.etag {
			t.Fatal("approval replay drift")
		}
		want(request(1, "POST", base+"/editorial?locale=en", "rr", actBody("approve", 2, nil, "different"), headers), 409, "IDEMPOTENCY_KEY_REUSED")
		newer := read("re", "/draft")
		if newer.etag == draft.etag || newer.body["title"] != draft.body["title"] || newer.body["approvedRevision"] != float64(2) || read("re", "").etag == metadata.etag {
			t.Fatal("approval failed to rotate context or modified draft")
		}
		oldFreeze := freeze(draft, nextKey())
		want(oldFreeze, 409, "DOCUMENT_CONFLICT")
		c := oldFreeze.body["conflict"].(map[string]any)
		if c["comparable"] != false || c["approvedBase"].(map[string]any)["revision"] != float64(2) || !reflect.DeepEqual(c["latestWorkingCopy"], newer.body) {
			t.Fatal("approval conflict wrong")
		}
		current := editorial("rr")
		want(request(0, "POST", base+"/editorial?locale=en", "rr", actBody("submit", 1, nil, ""), map[string]string{"If-Match": current.etag, "Idempotency-Key": nextKey()}), 409, "EDITORIAL_CONFLICT")
		want(act("rr", current, "approve", 2, ""), 409, "EDITORIAL_CONFLICT")
		want(act("re", editorial("re"), "submit", 1, ""), 200, "")
		want(act("rr", editorial("rr"), "return", 1, "Keep prior approved two"), 200, "")
		if editorial("rr").body["approvedRevision"] != float64(2) {
			t.Fatal("return cleared prior approval")
		}
		if siteState() != publicationBefore {
			t.Fatal("review/approval changed Publication or Site")
		}
		// Replaying an old approval after later transitions must return its original response.
		want(request(1, "POST", base+"/editorial?locale=en", "rr", approveBody, headers), 200, "")
		exec("UPDATE project_memberships SET role='editor' WHERE project_id='rp' AND user_id='rr'")
		want(request(1, "POST", base+"/editorial?locale=en", "rr", approveBody, headers), 403, "FORBIDDEN")
		exec("UPDATE project_memberships SET role='reviewer' WHERE project_id='rp' AND user_id='rr'")
	})
	t.Run("concurrent_decisions_token_isolation_and_pending_replay", func(t *testing.T) {
		e := editorial("re")
		for _, tag := range []string{read("re", "/draft").etag, read("re", "").etag, editorial("rr").etag} {
			want(request(0, "POST", base+"/editorial?locale=en", "re", actBody("submit", 1, e.body["approvedRevision"], ""), map[string]string{"If-Match": tag, "Idempotency-Key": nextKey()}), 412, "RESOURCE_CONFLICT")
		}
		want(act("re", e, "submit", 1, ""), 200, "")
		pending := editorial("rr")
		var results [2]liveProjectResult
		var wg sync.WaitGroup
		for i, action := range []string{"approve", "return"} {
			wg.Add(1)
			go func(i int, action string) {
				defer wg.Done()
				results[i] = request(i, "POST", base+"/editorial?locale=en", "rr", actBody(action, 1, pending.body["approvedRevision"], "Concurrent decision"), map[string]string{"If-Match": pending.etag, "Idempotency-Key": fmt.Sprintf("decision-race-%08d", i)})
			}(i, action)
		}
		wg.Wait()
		wins, stale := 0, 0
		for _, r := range results {
			switch r.status {
			case 200:
				wins++
			case 412:
				stale++
			default:
				t.Fatalf("unexpected race result: %s", r.raw)
			}
		}
		if wins != 1 || stale != 1 {
			t.Fatal("decision race had multiple winners")
		}
		// A stale pre-submission context remains stale after returning to draft (ABA).
		current := editorial("re")
		want(act("re", e, "submit", 1, ""), 412, "RESOURCE_CONFLICT")
		if current.body["editorialState"] == "in_review" {
			t.Fatal("race retained pending target")
		}
		w := read("re", "/draft")
		k := nextKey()
		conn, err := pool.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		lockKey := "re|" + id + "|en|revision-create|" + k
		if _, err = conn.Exec(ctx, "SELECT pg_advisory_lock(hashtextextended($1,0))", lockKey); err != nil {
			conn.Release()
			t.Fatal(err)
		}
		want(freeze(w, k), 409, "IDEMPOTENCY_IN_PROGRESS")
		if _, err = conn.Exec(ctx, "SELECT pg_advisory_unlock(hashtextextended($1,0))", lockKey); err != nil {
			t.Fatal(err)
		}
		conn.Release()
		want(freeze(w, k), 201, "")
		exec("UPDATE project_memberships SET role='viewer' WHERE project_id='rp' AND user_id='re'")
		want(freeze(w, k), 403, "FORBIDDEN")
		exec("UPDATE project_memberships SET role='editor' WHERE project_id='rp' AND user_id='re'")
		for _, table := range []string{"spaces", "projects"} {
			target := "rs"
			if table == "projects" {
				target = "rp"
			}
			exec("UPDATE "+table+" SET lifecycle='archived' WHERE id=$1", target)
			want(freeze(w, k), 409, "ARCHIVED")
			exec("UPDATE "+table+" SET lifecycle='active' WHERE id=$1", target)
		}
	})
	t.Run("late_failure_atomicity_and_immutable_history", func(t *testing.T) {
		w := read("re", "/draft")
		k := nextKey()
		before := scalar("SELECT count(*)::text FROM document_revisions WHERE document_id=$1", id)
		exec(`CREATE FUNCTION reject_revision_protocol() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test-only late protocol failure'; END; $$;
 CREATE TRIGGER reject_revision_protocol BEFORE INSERT ON revision_action_requests FOR EACH ROW EXECUTE FUNCTION reject_revision_protocol();`)
		want(freeze(w, k), 500, "INTERNAL_ERROR")
		if scalar("SELECT count(*)::text FROM document_revisions WHERE document_id=$1", id) != before {
			t.Fatal("revision survived failed protocol insert")
		}
		e := editorial("re")
		decisionKey := nextKey()
		decisionBody := actBody("submit", 1, e.body["approvedRevision"], "")
		decisionHeaders := map[string]string{"If-Match": e.etag, "Idempotency-Key": decisionKey}
		want(request(0, "POST", base+"/editorial?locale=en", "re", decisionBody, decisionHeaders), 500, "INTERNAL_ERROR")
		if editorial("re").etag != e.etag {
			t.Fatal("failed decision survived rollback")
		}
		exec("DROP TRIGGER reject_revision_protocol ON revision_action_requests; DROP FUNCTION reject_revision_protocol()")
		want(freeze(w, k), 201, "")
		want(request(1, "POST", base+"/editorial?locale=en", "re", decisionBody, decisionHeaders), 200, "")
		pending := editorial("rr")
		oldDraft := read("re", "/draft")
		oldMeta := read("re", "")
		exec(`CREATE FUNCTION reject_editorial_metadata() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test-only metadata failure'; END; $$;
 CREATE TRIGGER reject_editorial_metadata BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION reject_editorial_metadata();`)
		want(act("rr", pending, "approve", 1, ""), 500, "INTERNAL_ERROR")
		if editorial("rr").etag != pending.etag || read("re", "/draft").etag != oldDraft.etag || read("re", "").etag != oldMeta.etag {
			t.Fatal("failed approval partially committed")
		}
		exec("DROP TRIGGER reject_editorial_metadata ON documents; DROP FUNCTION reject_editorial_metadata()")
		want(act("rr", pending, "approve", 1, ""), 200, "")
		for _, sql := range []string{"UPDATE document_revisions SET title='rewrite' WHERE document_id=$1", "DELETE FROM document_revisions WHERE document_id=$1", "UPDATE document_editorial_decisions SET reason='rewrite' WHERE document_id=$1", "DELETE FROM document_editorial_decisions WHERE document_id=$1"} {
			if _, e := pool.Exec(ctx, sql, id); e == nil {
				t.Fatal("immutable history accepted mutation")
			}
		}
	})
	t.Run("permission_exception_masking_revocation_and_archive", func(t *testing.T) {
		for _, suffix := range []string{"/draft", "/revisions", "/editorial"} {
			for _, user := range []string{"rg", "rf", "missing"} {
				status, code := 404, "NOT_FOUND"
				if user == "missing" {
					status, code = 401, "UNAUTHENTICATED"
				}
				r := request(0, "GET", base+suffix+"?locale=en", user, "", nil)
				want(r, status, code)
				if strings.Contains(string(r.raw), "Original") || strings.Contains(string(r.raw), "approvedRevision") {
					t.Fatal("masked response leaked")
				}
			}
			want(request(0, "GET", base+suffix+"?locale=fr", "re", "", nil), 404, "NOT_FOUND")
		}
		w := read("re", "/draft")
		want(request(0, "POST", base+"/revisions?locale=en", "rv", freezeInput(w), map[string]string{"Idempotency-Key": nextKey()}), 403, "FORBIDDEN")
		e := editorial("re")
		want(request(0, "POST", base+"/editorial?locale=en", "re", actBody("submit", 1, e.body["approvedRevision"], ""), map[string]string{"Idempotency-Key": nextKey()}), 428, "PRECONDITION_REQUIRED")
		want(request(0, "POST", base+"/editorial?locale=en", "re", actBody("submit", 1, e.body["approvedRevision"], ""), map[string]string{"If-Match": "W/" + e.etag, "Idempotency-Key": nextKey()}), 400, "MALFORMED_REQUEST")
		exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", id)
		want(request(0, "GET", base+"/revisions?locale=en", "rr", "", nil), 404, "NOT_FOUND")
		want(request(0, "GET", base+"/editorial?locale=en", "ra", "", nil), 200, "")
		exec("INSERT INTO document_role_grants VALUES($1,'rr','viewer')", id)
		want(request(0, "GET", base+"/revisions?locale=en", "rr", "", nil), 200, "")
		want(act("rr", e, "approve", 1, ""), 403, "FORBIDDEN")
		exec("UPDATE document_role_grants SET role='reviewer' WHERE document_id=$1 AND user_id='rr'", id)
		reauthorized := editorial("rr")
		want(act("rr", reauthorized, "submit", 1, ""), 200, "")
		pending := editorial("rr")
		exec("DELETE FROM document_role_grants WHERE document_id=$1", id)
		want(act("rr", pending, "approve", 1, ""), 404, "NOT_FOUND")
		exec("UPDATE documents SET permission_mode='inherit' WHERE id=$1", id)
		want(act("rr", editorial("rr"), "return", 1, "Retry after revoke"), 200, "")
		for _, table := range []string{"spaces", "projects"} {
			target := "rs"
			if table == "projects" {
				target = "rp"
			}
			exec("UPDATE "+table+" SET lifecycle='archived' WHERE id=$1", target)
			want(freeze(w, nextKey()), 409, "ARCHIVED")
			want(act("re", e, "submit", 1, ""), 409, "ARCHIVED")
			want(request(0, "GET", base+"/revisions?locale=en", "re", "", nil), 200, "")
			exec("UPDATE "+table+" SET lifecycle='active' WHERE id=$1", target)
		}
		// Archive consumes pending review and preserves the last approved pointer.
		want(act("re", editorial("re"), "submit", 1, ""), 200, "")
		want(act("re", editorial("re"), "archive", nil, "Explicit archive"), 200, "")
		archived := editorial("rr")
		if archived.body["editorialState"] != "archived" || archived.body["reviewRevision"] != nil || archived.body["approvedRevision"] != float64(1) {
			t.Fatal("archive pointers")
		}
		for _, action := range []string{"submit", "approve", "return", "archive"} {
			target := any(1)
			if action == "archive" {
				target = nil
			}
			want(act("rr", archived, action, target, "Archived"), 409, "ARCHIVED")
		}
		want(freeze(w, nextKey()), 409, "ARCHIVED")
		want(request(0, "PUT", base+"/draft?locale=en", "re", `{}`, map[string]string{"If-Match": w.etag}), 409, "ARCHIVED")
		want(request(0, "GET", base+"/revisions?locale=en", "rv", "", nil), 200, "")
		if siteState() != publicationBefore {
			t.Fatal("archive altered publications")
		}
	})
	t.Run("archive_from_draft_and_approved", func(t *testing.T) {
		originalBase := base
		defer func() { base = originalBase }()
		for _, initial := range []string{"draft", "approved"} {
			base = "/documents/" + create()
			if initial == "approved" {
				want(freeze(read("re", "/draft"), nextKey()), 201, "")
				want(act("ra", editorial("ra"), "submit", 1, ""), 200, "")
				want(act("ra", editorial("ra"), "approve", 1, ""), 200, "")
			}
			archived := act("re", editorial("re"), "archive", nil, "Archive "+initial)
			want(archived, 200, "")
			if archived.body["editorialState"] != "archived" {
				t.Fatal("archive failed")
			}
		}
	})
}
