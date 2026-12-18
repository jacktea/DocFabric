package server

import (
	"bytes"
	"compress/gzip"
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
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestWorkingCopiesIntegration(t *testing.T) {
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
		var result string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&result); e != nil {
			t.Fatal(e)
		}
		return result
	}
	exec(`INSERT INTO organizations(id,name) VALUES('wo','Working copies'),('wfo','Foreign');
 INSERT INTO users(id,display_name) VALUES('wa','Admin'),('we','Editor'),('wr','Reviewer'),('wv','Viewer'),('wg','Org only'),('wf','Foreign');
 INSERT INTO organization_memberships VALUES('wo','wa','administrator'),('wo','we','editor'),('wo','wr','reviewer'),('wo','wv','viewer'),('wo','wg','administrator'),('wfo','wf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('wp','wo','Docs','en','m1'),('wfp','wfo','Foreign','en','m1');
 INSERT INTO project_memberships VALUES('wp','wa','administrator'),('wp','we','editor'),('wp','wr','reviewer'),('wp','wv','viewer'),('wfp','wf','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('ws','wp','Docs','inherit'),('wfs','wfp','Foreign','inherit');`)
	tokens := map[string]string{}
	for _, user := range []string{"wa", "we", "wr", "wv", "wg", "wf"} {
		token := "working-copy-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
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
		for key, value := range headers {
			req.Header.Set(key, value)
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
		if res.StatusCode != 501 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("%d: %s", res.StatusCode, data)
			}
			if res.Header.Get("Cache-Control") != "no-store" {
				t.Fatal("missing no-store")
			}
		}
		operation := "getWorkingCopy"
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/draft"):
			if method == "PUT" {
				operation = "saveWorkingCopy"
			}
		case strings.HasSuffix(route, "/revisions"):
			operation = "listRevisions"
			if method == "POST" {
				operation = "createRevision"
			}
		case strings.HasSuffix(route, "/documents"):
			operation = "createDocument"
			if method == "GET" {
				operation = "listProjectDocuments"
			}
		case strings.HasSuffix(route, "/governance"):
			operation = "getDocumentGovernance"
			if method == "PUT" {
				operation = "updateDocumentGovernance"
			}
		default:
			operation = "getDocument"
			if method == "DELETE" {
				operation = "deleteDocument"
			}
		}
		if res.StatusCode < 500 {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": res.Header.Get("Cache-Control")}
			for _, k := range []string{"ETag", "X-Document-ETag", "X-Document-Governance-ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: data, etag: res.Header.Get("ETag"), headers: res.Header.Clone()}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || code != "" && r.body["code"] != code {
			t.Fatalf("want %d/%s, got %d: %s", status, code, r.status, r.raw)
		}
	}
	encode := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	body := func(text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "paragraph", "id": "stable-p1", "content": []any{map[string]any{"type": "text", "text": text}}}}}
	}
	create := func(space, user, key string) string {
		b := map[string]any{"locale": "en", "title": "Initial", "audience": "Public", "body": body("original")}
		r := request(0, "POST", "/spaces/"+space+"/documents", user, encode(b), map[string]string{"Idempotency-Key": key})
		want(r, 201, "")
		return r.body["documentId"].(string)
	}
	id := create("ws", "we", "working-create-key-01")
	other := create("ws", "we", "working-create-key-02")
	foreign := create("wfs", "wf", "working-create-key-03")
	path := "/documents/" + id + "/draft?locale=en"
	read := func() liveProjectResult {
		r := request(0, "GET", path, "we", "", nil)
		want(r, 200, "")
		if r.etag != strconv.Quote(r.body["workingCopyVersion"].(string)) {
			t.Fatal("draft ETag differs from token")
		}
		return r
	}
	input := func(title string, approved any) map[string]any {
		return map[string]any{"title": title, "audience": "Internal", "body": body("edited " + title), "expectedApprovedRevision": approved}
	}
	save := func(tag string, b map[string]any) liveProjectResult {
		return request(0, "PUT", path, "we", encode(b), map[string]string{"If-Match": tag})
	}
	state := func() string {
		return scalar(`SELECT row_to_json(w)::text FROM document_working_copies w WHERE document_id=$1 AND locale='en'`, id)
	}
	revisions := func() string { return scalar("SELECT count(*)::text FROM document_revisions WHERE document_id=$1", id) }
	conflict := func(r liveProjectResult, status int, comparable bool, expected any, latest liveProjectResult, approved any) {
		t.Helper()
		want(r, status, "DOCUMENT_CONFLICT")
		c := r.body["conflict"].(map[string]any)
		if c["documentId"] != id || c["locale"] != "en" || c["comparable"] != comparable || !reflect.DeepEqual(c["expectedApprovedRevision"], expected) ||
			c["latestETag"] != latest.etag || !reflect.DeepEqual(c["latestWorkingCopy"], latest.body) || !reflect.DeepEqual(c["approvedBase"], approved) {
			t.Fatalf("bad complete conflict: %s", r.raw)
		}
	}
	t.Run("initial_full_replacement_metadata_and_persistence", func(t *testing.T) {
		first := read()
		if _, has := first.body["applicableProductVersionIds"]; has || first.body["title"] != "Initial" || first.body["approvedRevision"] != nil || encode(first.body["body"]) != encode(body("original")) {
			t.Fatal(first.body)
		}
		meta := request(0, "GET", "/documents/"+id, "we", "", nil)
		want(meta, 200, "")
		gov := request(0, "GET", "/documents/"+id+"/governance", "we", "", nil)
		want(gov, 200, "")
		b := input("替换 ✅", nil)
		saved := save(first.etag, b)
		want(saved, 200, "")
		if _, has := saved.body["applicableProductVersionIds"]; has || saved.etag == first.etag || saved.body["title"] != b["title"] || saved.body["audience"] != "Internal" || encode(saved.body["body"]) != encode(b["body"]) || revisions() != "0" {
			t.Fatal(saved.body)
		}
		got := read()
		if !bytes.Equal(got.raw, saved.raw) || got.etag != saved.etag {
			t.Fatal("save/read mismatch")
		}
		// Fresh API and pool, not in-memory state.
		fresh, e := pgxpool.New(ctx, "")
		if e != nil {
			t.Fatal(e)
		}
		defer fresh.Close()
		servers[1].Close()
		servers[1] = httptest.NewServer(NewRouter(fresh, core.New(fresh)))
		restarted := request(1, "GET", path, "we", "", nil)
		want(restarted, 200, "")
		if !bytes.Equal(restarted.raw, saved.raw) || restarted.etag != saved.etag {
			t.Fatal("restart lost persisted draft")
		}
		servers[1].Close()
		servers[1] = httptest.NewServer(NewRouter(pool, core.New(pool)))
		changedMeta := request(0, "GET", "/documents/"+id, "we", "", nil)
		want(changedMeta, 200, "")
		if meta.etag == changedMeta.etag {
			t.Fatal("Document representation retained stale ETag")
		}
		want(request(0, "PUT", "/documents/"+id+"/governance", "we", `{"ownerUserId":null,"reviewDate":null,"expirationDate":null}`, map[string]string{"If-Match": gov.etag}), 412, "RESOURCE_CONFLICT")
		emptied := save(got.etag, input("explicit empty", nil))
		want(emptied, 200, "")
		if read().etag != emptied.etag {
			t.Fatal("PUT returned unquoted/wrong token")
		}
		same := save(emptied.etag, input("explicit empty", nil))
		want(same, 200, "")
		if same.etag == emptied.etag {
			t.Fatal("identical save did not rotate token")
		}
	})
	t.Run("transport_validation_and_failure_atomicity", func(t *testing.T) {
		current := read()
		original := state()
		want(request(0, "PUT", path, "we", encode(input("x", nil)), nil), 428, "PRECONDITION_REQUIRED")
		for _, tag := range []string{`W/"weak"`, "*", `"a","b"`, "bad", "\"\""} {
			want(save(tag, input("x", nil)), 400, "MALFORMED_REQUEST")
		}
		for _, key := range []string{"title", "audience", "body", "expectedApprovedRevision"} {
			b := input("x", nil)
			delete(b, key)
			want(save(current.etag, b), 422, "VALIDATION_FAILED")
		}
		invalids := []map[string]any{}
		for _, value := range []any{nil, []any{}, []any{"wv1"}, 12} {
			b := input("x", nil)
			b["applicableProductVersionIds"] = value
			invalids = append(invalids, b)
		}
		for _, value := range []any{"wrong", nil, 0, -1, 1.5, 9007199254740992.0} {
			b := input("x", nil)
			b["expectedApprovedRevision"] = value
			if value != nil {
				invalids = append(invalids, b)
			}
		}
		b := input("x", nil)
		b["body"] = map[string]any{"type": "html", "html": "<script>secret</script>"}
		invalids = append(invalids, b)
		b = input("x", nil)
		duplicate := body("duplicate")
		duplicate["content"] = []any{body("one")["content"].([]any)[0], body("two")["content"].([]any)[0]}
		b["body"] = duplicate
		invalids = append(invalids, b)
		for _, pair := range []struct {
			key   string
			value any
		}{{"title", nil}, {"title", ""}, {"audience", "External"}, {"body", nil}, {"expectedWorkingCopyVersion", "private"}} {
			b := input("x", nil)
			b[pair.key] = pair.value
			invalids = append(invalids, b)
		}
		for _, b := range invalids {
			want(save(current.etag, b), 422, "VALIDATION_FAILED")
		}
		want(request(0, "PUT", path, "we", `{"title":"one","title":"two"}`, map[string]string{"If-Match": current.etag}), 400, "MALFORMED_REQUEST")
		want(request(0, "PUT", path, "we", `{} {}`, map[string]string{"If-Match": current.etag}), 400, "MALFORMED_REQUEST")
		for _, query := range []string{"?locale=en&locale=fr", "?locale=en&unknown=1"} {
			want(request(0, "GET", "/documents/"+id+"/draft"+query, "we", "", nil), 400, "MALFORMED_REQUEST")
		}
		for _, query := range []string{"", "?locale=bad_locale"} {
			want(request(0, "GET", "/documents/"+id+"/draft"+query, "we", "", nil), 422, "VALIDATION_FAILED")
		}
		if state() != original || read().etag != current.etag || revisions() != "0" {
			t.Fatal("failed request modified draft")
		}
		want(save(current.etag, input("valid retry", nil)), 200, "")
	})
	t.Run("tokens_bind_actor_document_locale_and_representation", func(t *testing.T) {
		current := read()
		otherRead := request(0, "GET", "/documents/"+other+"/draft?locale=en", "we", "", nil)
		want(otherRead, 200, "")
		adminRead := request(0, "GET", path, "wa", "", nil)
		want(adminRead, 200, "")
		meta := request(0, "GET", "/documents/"+id, "we", "", nil)
		want(meta, 200, "")
		// A second Locale is a SQL fixture; translation creation is not implemented.
		exec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'fr');
  INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
  SELECT document_id,'fr','same-nonce','French secret',audience,body FROM document_working_copies WHERE document_id=$1 AND locale='en'`, id)
		fr := request(0, "GET", "/documents/"+id+"/draft?locale=fr", "we", "", nil)
		want(fr, 200, "")
		for _, tag := range []string{otherRead.etag, adminRead.etag, meta.etag, fr.etag} {
			conflict(save(tag, input("wrong token", nil)), 412, true, nil, current, nil)
		}
		if read().etag != current.etag {
			t.Fatal("foreign token changed draft")
		}
	})
	t.Run("double_client_single_winner_and_deliberate_retry", func(t *testing.T) {
		current := read()
		before := revisions()
		results := make([]liveProjectResult, 2)
		var wg sync.WaitGroup
		start := make(chan struct{})
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				<-start
				results[i] = request(i, "PUT", path, "we", encode(input(fmt.Sprint("racer-", i), nil)), map[string]string{"If-Match": current.etag})
			}(i)
		}
		close(start)
		wg.Wait()
		wins := 0
		latest := read()
		for _, r := range results {
			if r.status == 200 {
				wins++
				if !reflect.DeepEqual(r.body, latest.body) {
					t.Fatal("wrong winner")
				}
			} else {
				conflict(r, 412, true, nil, latest, nil)
			}
		}
		if wins != 1 || before != revisions() {
			t.Fatalf("wins=%d, revisions changed", wins)
		}
		conflict(save(current.etag, input("stale", nil)), 412, true, nil, latest, nil)
		want(save(latest.etag, input("reconciled", nil)), 200, "")
	})
	t.Run("exact_approval_bases_null_same_changed_and_ABA", func(t *testing.T) {
		before := read()
		// Explicit SQL snapshots/approval-pointer fixtures, not implemented review actions.
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
  SELECT document_id,locale,1,$2,title,audience,body FROM document_working_copies WHERE document_id=$1 AND locale='en';
  UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id=$1 AND locale='en'`, id, before.body["workingCopyVersion"])
		// A newer unapproved revision must never replace the exact approved base.
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
  SELECT document_id,locale,2,$2,'Unapproved newer snapshot',audience,body FROM document_working_copies WHERE document_id=$1 AND locale='en'`, id, before.body["workingCopyVersion"])
		current := read()
		if before.etag == current.etag || current.body["approvedRevision"] != float64(1) {
			t.Fatal("approval did not rotate draft context")
		}
		var base map[string]any
		raw := scalar(`SELECT json_build_object('documentId',document_id,'locale',locale,'revision',revision_no,'sourceWorkingCopyVersion',source_working_copy_version,'title',title,'audience',audience,'body',body)::text FROM document_revisions WHERE document_id=$1 AND locale='en' AND revision_no=1`, id)
		if e := json.Unmarshal([]byte(raw), &base); e != nil {
			t.Fatal(e)
		}
		conflict(save(before.etag, input("both stale", nil)), 412, false, nil, current, base)
		conflict(save(current.etag, input("approval mismatch", nil)), 409, false, nil, current, base)
		conflict(save(current.etag, input("unknown expected", 17)), 409, false, float64(17), current, base)
		conflict(save(before.etag, input("same approval", 1)), 412, true, float64(1), current, base)
		saved := save(current.etag, input("after approval", 1))
		want(saved, 200, "")
		// Saving cannot overwrite the immutable approved snapshot or its editorial pointers.
		if scalar("SELECT title FROM document_revisions WHERE document_id=$1 AND locale='en' AND revision_no=1", id) != base["title"] || revisions() != "2" ||
			scalar("SELECT editorial_state::text FROM document_variants WHERE document_id=$1 AND locale='en'", id) != "approved" {
			t.Fatal("save changed review/approved state")
		}
		oldMeta := request(0, "GET", "/documents/"+id, "we", "", nil)
		want(oldMeta, 200, "")
		exec(`UPDATE document_variants SET approved_revision=1 WHERE document_id=$1 AND locale='en'`, id)
		if read().etag != saved.etag {
			t.Fatal("no-op approval pointer update rotated token")
		}
		exec(`UPDATE document_variants SET approved_revision=2 WHERE document_id=$1 AND locale='en';
  UPDATE document_variants SET approved_revision=1,editorial_state='approved' WHERE document_id=$1 AND locale='en'`, id)
		afterABA := read()
		if afterABA.etag == saved.etag {
			t.Fatal("approval A-B-A restored old token")
		}
		newMeta := request(0, "GET", "/documents/"+id, "we", "", nil)
		want(newMeta, 200, "")
		if oldMeta.etag == newMeta.etag {
			t.Fatal("approval A-B-A restored metadata basis")
		}
		conflict(save(saved.etag, input("ABA stale", 1)), 412, true, float64(1), afterABA, base)
		exec(`UPDATE document_variants SET approved_revision=NULL,editorial_state='draft' WHERE document_id=$1 AND locale='en'`, id)
		noBase := read()
		conflict(save(noBase.etag, input("removed approval", 1)), 409, false, float64(1), noBase, nil)
		conflict(save(afterABA.etag, input("both stale null", 1)), 412, false, float64(1), noBase, nil)
		want(save(noBase.etag, input("new null basis", nil)), 200, "")
		// A Locale conflict never returns the other Locale's approved Revision.
		fr := request(0, "GET", "/documents/"+id+"/draft?locale=fr", "we", "", nil)
		want(fr, 200, "")
		frConflict := request(0, "PUT", "/documents/"+id+"/draft?locale=fr", "we", encode(input("fr stale", nil)), map[string]string{"If-Match": before.etag})
		want(frConflict, 412, "DOCUMENT_CONFLICT")
		c := frConflict.body["conflict"].(map[string]any)
		if c["locale"] != "fr" || c["approvedBase"] != nil || !reflect.DeepEqual(c["latestWorkingCopy"], fr.body) {
			t.Fatal("cross-Locale context leak")
		}
	})
	t.Run("late_persistence_failure_rollback_and_retry", func(t *testing.T) {
		current := read()
		original := state()
		exec(`CREATE FUNCTION reject_working_copy_metadata() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test-only late failure'; END; $$;
  CREATE TRIGGER reject_working_copy_metadata BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION reject_working_copy_metadata();`)
		want(save(current.etag, input("late failure", nil)), 500, "INTERNAL_ERROR")
		if state() != original {
			t.Fatal("late failure retained partial draft")
		}
		exec("DROP TRIGGER reject_working_copy_metadata ON documents; DROP FUNCTION reject_working_copy_metadata()")
		if read().etag != current.etag {
			t.Fatal("failed save consumed token")
		}
		want(save(current.etag, input("late retry", nil)), 200, "")
	})
	t.Run("metadata_list_snapshot_stability", func(t *testing.T) {
		page := request(0, "GET", "/projects/wp/documents?limit=1", "we", "", nil)
		want(page, 200, "")
		cursor, ok := page.body["nextCursor"].(string)
		if !ok {
			t.Fatal("expected nonterminal snapshot")
		}
		first := page.body["items"].([]any)[0].(map[string]any)["documentId"].(string)
		target := id
		if first == id {
			target = other
		}
		// Change the row that the continuation will return.
		targetPath := "/documents/" + target + "/draft?locale=en"
		old := request(0, "GET", targetPath, "we", "", nil)
		want(old, 200, "")
		update := input("snapshot newer title", nil)
		saved := request(0, "PUT", targetPath, "we", encode(update), map[string]string{"If-Match": old.etag})
		want(saved, 200, "")
		continued := request(0, "GET", "/projects/wp/documents?limit=1&cursor="+cursor, "we", "", nil)
		want(continued, 200, "")
		item := continued.body["items"].([]any)[0].(map[string]any)
		if item["documentId"] != target || item["variants"].([]any)[0].(map[string]any)["title"] != "snapshot newer title" {
			t.Fatal("keyset continuation did not reflect live working copy update")
		}
		fresh := request(0, "GET", "/projects/wp/documents?limit=100", "we", "", nil)
		want(fresh, 200, "")
		found := false
		for _, v := range fresh.body["items"].([]any) {
			row := v.(map[string]any)
			if row["documentId"] == target {
				for _, variant := range row["variants"].([]any) {
					if variant.(map[string]any)["locale"] == "en" && variant.(map[string]any)["title"] == "snapshot newer title" {
						found = true
					}
				}
			}
		}
		if !found {
			t.Fatal("new list missed saved title")
		}
	})
	t.Run("permission_masking_revocation_archive_and_revision_boundary", func(t *testing.T) {
		current := read()
		original := state()
		want(request(0, "GET", path, "", "", nil), 401, "UNAUTHENTICATED")
		want(request(0, "PUT", path, "wv", encode(input("denied", nil)), map[string]string{"If-Match": current.etag}), 403, "FORBIDDEN")
		for _, u := range []string{"wg", "wf"} {
			want(request(0, "GET", path, u, "", nil), 404, "NOT_FOUND")
			want(request(0, "PUT", path, u, encode(input("denied", nil)), map[string]string{"If-Match": current.etag}), 404, "NOT_FOUND")
		}
		for _, p := range []string{"/documents/missing/draft?locale=en", "/documents/" + foreign + "/draft?locale=en", "/documents/" + id + "/draft?locale=de"} {
			want(request(0, "GET", p, "we", "", nil), 404, "NOT_FOUND")
			want(request(0, "PUT", p, "we", encode(input("absent", nil)), map[string]string{"If-Match": current.etag}), 404, "NOT_FOUND")
		}
		exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", id)
		hidden := request(0, "PUT", path, "we", encode(input("revoked", nil)), map[string]string{"If-Match": current.etag})
		want(hidden, 404, "NOT_FOUND")
		if len(hidden.body) != 5 || hidden.body["conflict"] != nil {
			t.Fatal("revocation leaked context")
		}
		// Direct Document edit exception works even under a restricted parent.
		exec("UPDATE spaces SET permission_mode='restricted' WHERE id='ws'; INSERT INTO document_role_grants VALUES($1,'we','editor')", id)
		want(request(0, "GET", path, "we", "", nil), 200, "")
		want(save(read().etag, input("direct exception", nil)), 200, "")
		exec("DELETE FROM document_role_grants WHERE document_id=$1 AND user_id='we'", id)
		want(request(0, "GET", path, "we", "", nil), 404, "NOT_FOUND")
		// Project administrators retain governance access to a custom Document.
		want(request(0, "GET", path, "wa", "", nil), 200, "")
		exec("UPDATE spaces SET permission_mode='inherit' WHERE id='ws'; UPDATE documents SET permission_mode='inherit' WHERE id=$1", id)
		if original == state() {
			t.Fatal("successful direct exception did not persist")
		}
		current = read()
		original = state()
		for _, scope := range []string{"spaces", "projects"} {
			table, key := "spaces", "ws"
			if scope == "projects" {
				table, key = "projects", "wp"
			}
			exec("UPDATE "+table+" SET lifecycle='archived' WHERE id=$1", key)
			want(request(0, "GET", path, "we", "", nil), 200, "")
			want(save(current.etag, input("archived", nil)), 409, "ARCHIVED")
			// SQL restore is fixture cleanup, not an archive restore endpoint.
			exec("UPDATE "+table+" SET lifecycle='active' WHERE id=$1", key)
		}
		if state() != original || revisions() != "2" {
			t.Fatal("permission/archive failed write changed persisted state")
		}
		want(request(0, "GET", "/documents/"+id+"/revisions?locale=en", "we", "", nil), 200, "")
		want(request(0, "POST", "/documents/"+id+"/revisions?locale=en", "we", `{"expectedWorkingCopyVersion":"old","expectedApprovedRevision":null}`, map[string]string{"Idempotency-Key": "working-revision-key-01"}), 409, "DOCUMENT_CONFLICT")
	})
	t.Run("single_roundtrip_etags_and_gzip_request", func(t *testing.T) {
		tempDoc := create("ws", "we", "working-single-rt-key-01")
		tempDraftPath := "/documents/" + tempDoc + "/draft?locale=en"
		initialDraft := request(0, "GET", tempDraftPath, "we", "", nil)
		want(initialDraft, 200, "")
		initialGov := request(0, "GET", "/documents/"+tempDoc+"/governance", "we", "", nil)
		want(initialGov, 200, "")

		// 1. PUT /draft with Content-Encoding: gzip succeeds and emits strong Document + Governance ETags.
		payload := encode(input("Single Roundtrip Title", nil))
		var gz bytes.Buffer
		zw := gzip.NewWriter(&gz)
		if _, wErr := zw.Write([]byte(payload)); wErr != nil {
			t.Fatal(wErr)
		}
		if cErr := zw.Close(); cErr != nil {
			t.Fatal(cErr)
		}
		gzReq, rErr := http.NewRequest("PUT", servers[0].URL+"/api/v1"+tempDraftPath, &gz)
		if rErr != nil {
			t.Fatal(rErr)
		}
		gzReq.Header.Set("Authorization", "Bearer "+tokens["we"])
		gzReq.Header.Set("Content-Type", "application/json")
		gzReq.Header.Set("Content-Encoding", "gzip")
		gzReq.Header.Set("If-Match", initialDraft.etag)
		gzRes, dErr := client.Do(gzReq)
		if dErr != nil {
			t.Fatal(dErr)
		}
		gzData, rAllErr := io.ReadAll(gzRes.Body)
		_ = gzRes.Body.Close()
		if rAllErr != nil {
			t.Fatal(rAllErr)
		}
		if gzRes.StatusCode != 200 {
			t.Fatalf("gzipped PUT /draft = %d: %s", gzRes.StatusCode, gzData)
		}
		docETag := gzRes.Header.Get("X-Document-ETag")
		govETag := gzRes.Header.Get("X-Document-Governance-ETag")
		draftETag := gzRes.Header.Get("ETag")
		if docETag == "" || govETag == "" || draftETag == "" {
			t.Fatalf("missing synchronized ETag headers: draft=%q doc=%q gov=%q", draftETag, docETag, govETag)
		}
		// Log LIVE_CONTRACT capture for the gzipped saveWorkingCopy response.
		var gzDecoded map[string]any
		if uErr := json.Unmarshal(gzData, &gzDecoded); uErr != nil {
			t.Fatal(uErr)
		}
		capture, _ := json.Marshal(map[string]any{
			"operationId": "saveWorkingCopy",
			"status":      gzRes.StatusCode,
			"input": map[string]any{
				"headers": map[string]string{
					"content-type":               gzRes.Header.Get("Content-Type"),
					"cache-control":              gzRes.Header.Get("Cache-Control"),
					"etag":                       draftETag,
					"x-document-etag":            docETag,
					"x-document-governance-etag": govETag,
				},
				"body": gzDecoded,
			},
		})
		t.Logf("LIVE_CONTRACT %s", capture)

		// 2.Returned headers match subsequent GET /documents/{id} and GET /documents/{id}/governance byte-for-byte.
		latestMeta := request(0, "GET", "/documents/"+tempDoc, "we", "", nil)
		want(latestMeta, 200, "")
		if docETag != latestMeta.etag {
			t.Fatalf("X-Document-ETag mismatch: got %q, want %q", docETag, latestMeta.etag)
		}
		latestGov := request(0, "GET", "/documents/"+tempDoc+"/governance", "we", "", nil)
		want(latestGov, 200, "")
		if govETag != latestGov.etag {
			t.Fatalf("X-Document-Governance-ETag mismatch: got %q, want %q", govETag, latestGov.etag)
		}

		// 3. Zero-second-GET round-trip: save again and immediately mutate governance & delete without intermediate GETs.
		saved2 := request(0, "PUT", tempDraftPath, "we", encode(input("Zero Second GET", nil)), map[string]string{"If-Match": draftETag})
		want(saved2, 200, "")
		nextDocETag := saved2.headers.Get("X-Document-ETag")
		nextGovETag := saved2.headers.Get("X-Document-Governance-ETag")
		if nextDocETag == "" || nextDocETag == docETag || nextGovETag == "" || nextGovETag == govETag {
			t.Fatalf("expected rotated synchronized ETags, got doc=%q (prev %q) gov=%q (prev %q)", nextDocETag, docETag, nextGovETag, govETag)
		}
		// Pre-save governance ETag is stale -> 412.
		want(request(0, "PUT", "/documents/"+tempDoc+"/governance", "we", `{"ownerUserId":null,"reviewDate":null,"expirationDate":null}`, map[string]string{"If-Match": initialGov.etag}), 412, "RESOURCE_CONFLICT")
		// Synchronized X-Document-Governance-ETag succeeds without calling GET /governance.
		govUpdate := request(0, "PUT", "/documents/"+tempDoc+"/governance", "we", `{"ownerUserId":"we","reviewDate":null,"expirationDate":null}`, map[string]string{"If-Match": nextGovETag})
		want(govUpdate, 200, "")

		// Save again to verify X-Document-ETag authorizes DELETE /documents/{id} directly without calling GET /documents/{id}.
		saved3 := request(0, "PUT", tempDraftPath, "we", encode(input("Direct Delete ETag", nil)), map[string]string{"If-Match": saved2.etag})
		want(saved3, 200, "")
		directDocETag := saved3.headers.Get("X-Document-ETag")
		if directDocETag == "" {
			t.Fatal("missing X-Document-ETag on third save")
		}
		delRes := request(0, "DELETE", "/documents/"+tempDoc, "we", `{}`, map[string]string{"If-Match": directDocETag})
		want(delRes, 200, "")
	})
}
