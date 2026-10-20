package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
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
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

// Real HTTP commands, real PostgreSQL producer/claim transactions and an
// independent committed SQL sink. No production business consumer is registered.
func TestEventsIntegration(t *testing.T) {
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
	exec(`INSERT INTO organizations(id,name) VALUES('zeco','Events');
 INSERT INTO users(id,display_name) VALUES('zeca','Admin'),('zece','Editor'),('zecv','Viewer');
 INSERT INTO organization_memberships VALUES('zeco','zeca','administrator'),('zeco','zece','editor'),('zeco','zecv','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('zecp','zeco','Events','en','m1');
 INSERT INTO project_memberships VALUES('zecp','zeca','administrator'),('zecp','zece','editor'),('zecp','zecv','viewer');`)
	tokens := map[string]string{}
	for _, u := range []string{"zeca", "zece", "zecv"} {
		token := "events-" + u + strings.Repeat("x", 40)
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
	request := func(instance int, op, method, path, user, body string, headers map[string]string) liveProjectResult {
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
		// These untrusted claims must never replace the credential's actor.
		req.Header.Set("X-Actor-Id", "zecv")
		req.Header.Set("X-User-Id", "zecv")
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
			t.Fatal(e)
		}
		if res.StatusCode < 500 {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": res.Header.Get("Cache-Control")}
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
	want := func(r liveProjectResult, status int) {
		t.Helper()
		if r.status != status {
			t.Fatalf("got %d %s, want %d", r.status, r.raw, status)
		}
	}
	key := func(k string) map[string]string { return map[string]string{"Idempotency-Key": k} }
	create := func(instance int, k, name string) liveProjectResult {
		return request(instance, "createSpace", "POST", "/projects/zecp/spaces", "zeca", `{"name":"`+name+`"}`, key(k))
	}
	state := func() string {
		return scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='zecp'`) + "/" + scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='zecp'`) + "/" + scalar(`SELECT count(*)::text FROM spaces WHERE project_id='zecp'`)
	}
	if state() != "0/0/0" {
		t.Fatal("operator seed falsely audited")
	}
	r := create(0, "events-create-key-0001", "Private marker")
	want(r, 201)
	id := r.body["spaceId"].(string)
	if state() != "1/1/1" {
		t.Fatal("missing atomic event/audit")
	}
	if scalar(`SELECT payload->>'actorId' FROM outbox_events WHERE project_id='zecp'`) != "zeca" {
		t.Fatal("client actor trusted")
	}
	if scalar(`SELECT (payload->'versions'->>'metadataVersion'=s.metadata_version)::text FROM outbox_events e JOIN spaces s ON s.id=e.aggregate_id WHERE e.project_id='zecp'`) != "true" {
		t.Fatal("wrong exact metadata version")
	}
	want(create(1, "events-create-key-0001", "Private marker"), 201)
	want(create(1, "events-create-key-0001", "Different"), 409)
	want(request(0, "createSpace", "POST", "/projects/zecp/spaces", "zecv", `{"name":"Denied"}`, key("events-denied-key-01")), 403)
	want(request(0, "createSpace", "POST", "/projects/zecp/spaces", "", `{"name":"Denied"}`, key("events-denied-key-02")), 401)
	want(request(0, "createSpace", "POST", "/projects/zecp/spaces", "zeca", `{"name":"X","actorId":"zecv"}`, key("events-denied-key-03")), 422)
	want(request(0, "updateSpace", "PATCH", "/spaces/"+id, "zeca", `{"name":"Stale"}`, map[string]string{"If-Match": `"stale"`}), 412)
	if state() != "1/1/1" {
		t.Fatal("replay/rejection emitted change")
	}

	// Faults at three later boundaries, including deferred COMMIT failure.
	for _, fault := range []struct{ name, setup, cleanup string }{
		{"event", `CREATE FUNCTION zec_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'event failure'; END $$; CREATE TRIGGER zec_failure BEFORE INSERT ON outbox_events FOR EACH ROW WHEN (NEW.project_id='zecp') EXECUTE FUNCTION zec_fail();`, `DROP TRIGGER zec_failure ON outbox_events; DROP FUNCTION zec_fail();`},
		{"audit", `CREATE FUNCTION zec_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit failure'; END $$; CREATE TRIGGER zec_failure BEFORE INSERT ON core_change_audit FOR EACH ROW WHEN (NEW.project_id='zecp') EXECUTE FUNCTION zec_fail();`, `DROP TRIGGER zec_failure ON core_change_audit; DROP FUNCTION zec_fail();`},
		{"protocol", `CREATE FUNCTION zec_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'protocol failure'; END $$; CREATE TRIGGER zec_failure BEFORE INSERT ON space_create_requests FOR EACH ROW WHEN (NEW.project_id='zecp') EXECUTE FUNCTION zec_fail();`, `DROP TRIGGER zec_failure ON space_create_requests; DROP FUNCTION zec_fail();`},
		{"commit", `CREATE FUNCTION zec_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'deferred commit failure'; END $$; CREATE CONSTRAINT TRIGGER zec_failure AFTER INSERT ON core_change_audit DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.project_id='zecp') EXECUTE FUNCTION zec_fail();`, `DROP TRIGGER zec_failure ON core_change_audit; DROP FUNCTION zec_fail();`},
	} {
		before := state()
		exec(fault.setup)
		k := "events-fault-key-" + fault.name
		failed := create(0, k, "Fault "+fault.name)
		exec(fault.cleanup)
		want(failed, 500)
		if state() != before {
			t.Fatalf("%s left successful changes", fault.name)
		}
		if scalar(`SELECT count(*)::text FROM space_create_requests WHERE project_id='zecp' AND request_key=$1`, k) != "0" {
			t.Fatal("failure consumed key")
		}
		want(create(1, k, "Fault "+fault.name), 201)
	}
	// A content command creates several rows. A late protocol failure must roll
	// all of their events/audits back, and a draft save must not mint a Revision.
	contentSpace := create(0, "events-content-space-key", "Content")
	want(contentSpace, 201)
	docPath := "/spaces/" + contentSpace.body["spaceId"].(string) + "/documents"
	docBody := `{"locale":"en","title":"Sensitive title","audience":"Internal","body":{"schema":"kdoc","version":1,"type":"document","content":[]},"membership":{"collectionIds":[],"primaryCollectionId":null}}`
	contentBefore := state()
	exec(`CREATE FUNCTION zec_doc_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'late content failure'; END $$;
 CREATE TRIGGER zec_doc_fail BEFORE INSERT ON document_create_requests FOR EACH ROW EXECUTE FUNCTION zec_doc_fail();`)
	failedDoc := request(0, "createDocument", "POST", docPath, "zece", docBody, key("events-content-create-key"))
	exec(`DROP TRIGGER zec_doc_fail ON document_create_requests; DROP FUNCTION zec_doc_fail();`)
	want(failedDoc, 500)
	if state() != contentBefore || scalar(`SELECT count(*)::text FROM documents WHERE project_id='zecp'`) != "0" {
		t.Fatal("content rollback left changes")
	}
	doc := request(1, "createDocument", "POST", docPath, "zece", docBody, key("events-content-create-key"))
	want(doc, 201)
	docID := doc.body["documentId"].(string)
	if scalar(`SELECT count(DISTINCT payload->>'mutationId')::text FROM outbox_events WHERE project_id='zecp' AND payload->>'operation'='document-create'`) != "1" {
		t.Fatal("multi-row mutation context split")
	}
	if scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='zecp' AND payload->>'operation'='document-create'`) != "3" {
		t.Fatal("missing content row notifications")
	}
	if scalar(`SELECT bool_and(payload->>'actorId'='zece')::text FROM outbox_events WHERE project_id='zecp' AND payload->>'operation'='document-create'`) != "true" {
		t.Fatal("content actor incorrect")
	}
	draftPath := "/documents/" + docID + "/draft?locale=en"
	draft := request(0, "getWorkingCopy", "GET", draftPath, "zece", "", nil)
	want(draft, 200)
	saved := request(1, "saveWorkingCopy", "PUT", draftPath, "zece", `{"title":"Changed private title","audience":"Internal","body":{"schema":"kdoc","version":1,"type":"document","content":[]},"applicableProductVersionIds":[],"expectedApprovedRevision":null}`, map[string]string{"If-Match": draft.etag})
	want(saved, 200)
	if scalar(`SELECT count(*)::text FROM document_revisions WHERE document_id=$1`, docID) != "0" {
		t.Fatal("save created immutable revision")
	}
	if scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='zecp' AND payload->>'operation'='draft-save'`) != "2" {
		t.Fatal("save missing draft/identity changes")
	}
	// A single persisted winner and no event on replay across service instances.
	before := scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='zecp'`)
	var results [2]liveProjectResult
	var wg sync.WaitGroup
	for i := range results {
		wg.Add(1)
		go func(i int) { defer wg.Done(); results[i] = create(i, "events-concurrent-key-01", "Concurrent") }(i)
	}
	wg.Wait()
	for _, v := range results {
		if v.status != 201 && v.status != 409 {
			t.Fatalf("unexpected concurrent status %d", v.status)
		}
	}
	if scalar(`SELECT count(*)::text FROM spaces WHERE project_id='zecp' AND name='Concurrent'`) != "1" {
		t.Fatal("duplicate business mutation")
	}
	if scalar(`SELECT (count(*)-1)::text FROM outbox_events WHERE project_id='zecp'`) != before {
		t.Fatal("duplicate business event")
	}
	before = state()
	want(create(1, "events-concurrent-key-01", "Concurrent"), 201)
	if state() != before {
		t.Fatal("replay emitted another event")
	}

	// Permission add/remove/mode and archive retain their real authorization path.
	permissions := func() liveProjectResult {
		return request(0, "getPermissions", "GET", "/projects/zecp/permissions?spaceId="+id, "zeca", "", nil)
	}
	for _, body := range []string{`{"userId":"zece","role":"editor","mode":"restricted"}`, `{"userId":"zece","role":null}`} {
		v := permissions()
		want(v, 200)
		want(request(0, "updatePermissions", "PUT", "/projects/zecp/permissions?spaceId="+id, "zeca", body, map[string]string{"If-Match": v.etag}), 200)
	}
	if scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='zecp' AND payload->'target'->>'kind'='space_grant' AND payload->>'change'='deleted'`) != "1" {
		t.Fatal("permission removal not emitted")
	}
	want(request(0, "archiveSpace", "POST", "/spaces/"+id+"/archive", "zeca", "", key("events-archive-key-01")), 200)
	before = state()
	want(request(1, "archiveSpace", "POST", "/spaces/"+id+"/archive", "zeca", "", key("events-archive-key-01")), 200)
	want(request(0, "updateSpace", "PATCH", "/spaces/"+id, "zeca", `{"name":"Archived"}`, map[string]string{"If-Match": r.etag}), 409)
	if state() != before {
		t.Fatal("archive no-op/rejection emitted change")
	}
	want(request(0, "getProject", "GET", "/projects/zecp", "zeca", "", nil), 200)
	want(request(1, "getProject", "GET", "/projects/zecp", "zece", "", nil), 200)
	before = state()
	exec(`UPDATE projects SET name='Trusted operator outside Core context' WHERE id='zecp'`)
	if state() != before {
		t.Fatal("transaction-local actor leaked into direct SQL")
	}
	// Prove context is reset on every pooled connection used by these requests.
	conns := make([]*pgxpool.Conn, 0, pool.Stat().TotalConns())
	for range pool.Stat().TotalConns() {
		c, e := pool.Acquire(ctx)
		if e != nil {
			t.Fatal(e)
		}
		conns = append(conns, c)
	}
	for _, c := range conns {
		var empty bool
		e := c.QueryRow(ctx, `SELECT coalesce(current_setting('docfabric.actor_id',true),'')='' AND coalesce(current_setting('docfabric.operation',true),'')='' AND coalesce(current_setting('docfabric.mutation_id',true),'')=''`).Scan(&empty)
		c.Release()
		if e != nil || !empty {
			t.Fatal("context survived transaction", e)
		}
	}

	// The current registry must fail a real produced event, back off and retain
	// the dead letter. It must never claim indexing/publication success.
	eventID := scalar(`SELECT id FROM outbox_events WHERE project_id='zecp' ORDER BY occurred_at,id LIMIT 1`)
	exec(`UPDATE outbox_events SET available_at='infinity' WHERE id<>$1`, eventID)
	cfg := worker.Config{MaxAttempts: 2, RetryBackoff: time.Hour}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	w := worker.New(pool, cfg, logger, map[string]worker.Handler{worker.ProbeEventType: worker.ProbeHandler(logger)})
	for i := 0; i < 2; i++ {
		claimed, e := w.ProcessOne(ctx)
		if e != nil || !claimed {
			t.Fatal("unregistered event not attempted", e)
		}
		if scalar(`SELECT (processed_at IS NULL AND last_error LIKE '%no handler registered%' AND available_at>clock_timestamp())::text FROM outbox_events WHERE id=$1`, eventID) != "true" {
			t.Fatal("missing honest failure/backoff")
		}
		if i == 0 {
			claimed, e = w.ProcessOne(ctx)
			if e != nil || claimed {
				t.Fatal("backoff ignored", e)
			}
		}
		exec(`UPDATE outbox_events SET available_at=clock_timestamp()-interval '1 second' WHERE id=$1`, eventID)
	}
	claimed, e := w.ProcessOne(ctx)
	if e != nil || claimed {
		t.Fatal("dead letter reclaimed", e)
	}
	if scalar(`SELECT attempts::text FROM outbox_events WHERE id=$1`, eventID) != "2" {
		t.Fatal("dead letter lost")
	}

	// Test-only independently committed SQL sink: the first delivery succeeds
	// externally but claim bookkeeping fails. Redelivery must deduplicate by ID.
	exec(`CREATE TABLE zec_test_sink(event_id text PRIMARY KEY, deliveries int NOT NULL);
 CREATE FUNCTION zec_fail_processed() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'claim commit boundary'; END $$;
 CREATE TRIGGER zec_fail_processed BEFORE UPDATE ON outbox_events FOR EACH ROW WHEN (NEW.processed_at IS NOT NULL) EXECUTE FUNCTION zec_fail_processed();`)
	exec(`UPDATE outbox_events SET attempts=0,available_at=clock_timestamp()-interval '1 second' WHERE id=$1`, eventID)
	calls := 0
	handler := func(ctx context.Context, event worker.Event) error {
		calls++
		_, e := pool.Exec(ctx, `INSERT INTO zec_test_sink VALUES($1,1) ON CONFLICT(event_id) DO NOTHING`, event.ID)
		return e
	}
	w = worker.New(pool, cfg, logger, map[string]worker.Handler{"core.change.v1": handler})
	if _, e = w.ProcessOne(ctx); e == nil {
		t.Fatal("claim bookkeeping fault did not roll back")
	}
	if scalar(`SELECT (processed_at IS NULL AND attempts=0)::text FROM outbox_events WHERE id=$1`, eventID) != "true" {
		t.Fatal("failed claim persisted")
	}
	if scalar(`SELECT deliveries::text FROM zec_test_sink WHERE event_id=$1`, eventID) != "1" {
		t.Fatal("external commit absent")
	}
	exec(`DROP TRIGGER zec_fail_processed ON outbox_events; DROP FUNCTION zec_fail_processed();`)
	w = worker.New(pool, cfg, logger, map[string]worker.Handler{"core.change.v1": handler})
	claimed, e = w.ProcessOne(ctx)
	if e != nil || !claimed {
		t.Fatal(e)
	}
	if calls != 2 || scalar(`SELECT sum(deliveries)::text FROM zec_test_sink`) != "1" {
		t.Fatal("redelivery not deduplicated")
	}
	if scalar(`SELECT (processed_at IS NOT NULL)::text FROM outbox_events WHERE id=$1`, eventID) != "true" {
		t.Fatal("successful delivery not marked")
	}
	exec(`DROP TABLE zec_test_sink`)
	for _, sql := range []string{`UPDATE core_change_audit SET actor_id='zecv' WHERE event_id=$1`, `DELETE FROM core_change_audit WHERE event_id=$1`, `UPDATE outbox_events SET payload='{}' WHERE id=$1`, `UPDATE outbox_events SET event_type='outbox.probe' WHERE id=$1`, `DELETE FROM outbox_events WHERE id=$1`} {
		if _, e = pool.Exec(ctx, sql, eventID); e == nil {
			t.Fatal("immutable event/audit accepted mutation")
		}
	}
	if state() != before {
		t.Fatal("delivery changed producer event/audit cardinality")
	}
	t.Log("Core events: commit/producer/audit/protocol/deferred failure, retry/replay, actors, ACL/archive, context reset, unregistered retry/dead-letter and independently committed deduplicated redelivery verified")
}
