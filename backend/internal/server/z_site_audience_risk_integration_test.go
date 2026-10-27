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
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P3-T011 exercises the public-access Audience risk confirmation end to end:
// the advisory exposure read, the administrator-only confirmation with exact
// set equality, the snapshot/preview gate relaxation, derived staleness,
// idempotent replay, lock serialization and late-failure rollback.
func TestSiteAudienceRiskIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS and Worker")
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
	body := `{"schema":"kdoc","version":1,"type":"document","content":[]}`

	// paradmin is the Project administrator; parowner owns the Site but is
	// only a Project viewer — the frozen rule says the owner cannot confirm
	// public risk even though the owner may build and preview.
	exec(`INSERT INTO organizations(id,name) VALUES('pao','Access');
 INSERT INTO users(id,display_name) VALUES('paradmin','Admin'),('parowner','Owner'),('parviewer','Viewer');
 INSERT INTO organization_memberships VALUES('pao','paradmin','administrator'),('pao','parowner','viewer'),('pao','parviewer','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('pap','pao','Access','en','pa0'),('pap2','pao','Foreign','en','pa0');
 INSERT INTO project_memberships VALUES('pap','paradmin','administrator'),('pap','parowner','viewer'),('pap','parviewer','viewer');
 INSERT INTO project_versions(id,project_id,key,name,status,metadata_version) VALUES('parv1','pap','v1','One','active','parv');
 INSERT INTO spaces(id,project_id,name) VALUES('parspace','pap','Guides');
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
   ('pardoc1','pap','parspace','m1'),('pardoc2','pap','parspace','m2'),('pardoc3','pap','parspace','m3');
 INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
   ('pardoc1','en','draft'),('pardoc2','en','draft'),('pardoc3','en','draft');
 INSERT INTO sites(id,project_id,owner_user_id,draft,metadata_version) VALUES
   ('parsite_foreign','pap2','paradmin','{"name":"Foreign","description":"","basePath":"/foreign","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"productVersionId":null,"accessMode":"public","themePreset":"help-center"}','paf0');`)
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
   ('pardoc1','en',1,'pw1','Public guide','Public','[]',$1::jsonb),
   ('pardoc2','en',1,'pw2','Customer guide','Customer','["parv1"]',$2::jsonb),
   ('pardoc3','en',1,'pw3','Private guide','Private','[]',$3::jsonb)`, body, body, body)
	exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('pardoc1','pardoc2')`)
	tokens := map[string]string{}
	for _, user := range []string{"paradmin", "parowner", "parviewer"} {
		token := "access-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	request := func(method, path, user string, payload any, headers map[string]string) liveProjectResult {
		t.Helper()
		var encoded []byte
		if payload != nil {
			encoded, _ = json.Marshal(payload)
		}
		r, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(encoded))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			r.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if payload != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		response, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		var decoded map[string]any
		if e = json.Unmarshal(raw, &decoded); e != nil {
			t.Fatal(e, string(raw))
		}
		operation := "getSite"
		route := strings.Split(path, "?")[0]
		switch {
		case strings.HasSuffix(route, "/audience-risk"):
			operation = "getSiteAudienceRisk"
			if method == "POST" {
				operation = "confirmSiteAudienceRisk"
			}
		case strings.HasSuffix(route, "/sites"):
			operation = "listSites"
			if method == "POST" {
				operation = "createSite"
			}
		case strings.HasSuffix(route, "/draft"):
			operation = "saveSiteDraft"
		case strings.HasSuffix(route, "/sources"):
			operation = "getSiteSources"
			if method == "PUT" {
				operation = "replaceSiteSources"
			}
		case strings.HasSuffix(route, "/publications"):
			operation = "listSitePublications"
			if method == "POST" {
				operation = "createSitePublication"
			}
		case strings.Contains(route, "/publications/"):
			operation = "getSitePublication"
		case strings.HasSuffix(route, "/previews"):
			operation = "createSitePreview"
		case strings.Contains(route, "/previews/"):
			operation = "getSitePreview"
		}
		if response.StatusCode < 500 {
			h := map[string]string{"content-type": response.Header.Get("Content-Type"), "cache-control": response.Header.Get("Cache-Control")}
			if v := response.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			if v := response.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": response.StatusCode, "input": map[string]any{"headers": h, "body": decoded}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: response.StatusCode, body: decoded, raw: raw, etag: response.Header.Get("ETag")}
	}
	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status {
			t.Fatalf("status %d != %d: %s", r.status, status, string(r.raw))
		}
		if code != "" {
			if got, _ := r.body["code"].(string); got != code {
				t.Fatalf("code %q != %q: %s", got, code, string(r.raw))
			}
		}
	}
	coverage := func(pairs ...[2]string) []map[string]any {
		out := []map[string]any{}
		for _, pair := range pairs {
			out = append(out, map[string]any{"documentId": pair[0], "audience": pair[1]})
		}
		return out
	}
	base := "/sites/parsite"

	// The public Site under test is created through the real API so the draft,
	// template initialization and owner assignment match production behavior.
	created := request("POST", "/projects/pap/sites", "paradmin", map[string]any{"name": "Help", "template": "help-center", "ownerUserId": "parowner"}, map[string]string{"Idempotency-Key": "access-site-0001"})
	want(created, 201, "")
	siteID, _ := created.body["siteId"].(string)
	base = "/sites/" + siteID
	// This suite is the run's only site_audience_confirmation producer, so
	// the Project filter counts exactly its own events.
	confirmations := func() string {
		return "SELECT count(*) FROM outbox_events WHERE project_id='pap' AND payload->'target'->>'kind'='site_audience_confirmation'"
	}
	site := request("GET", base, "paradmin", nil, nil)
	want(site, 200, "")
	draft, _ := site.body["draft"].(map[string]any)
	if draft["accessMode"] != "public" {
		t.Fatalf("expected public template draft, got %v", draft["accessMode"])
	}
	sources := request("PUT", base+"/sources", "paradmin", map[string]any{"sources": []map[string]any{{"kind": "space", "label": "Guides", "spaceId": "parspace", "collectionId": nil}}}, map[string]string{"If-Match": request("GET", base+"/sources", "paradmin", nil, nil).etag})
	want(sources, 200, "")

	t.Run("admission", func(t *testing.T) {
		want(request("GET", base+"/audience-risk", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", base+"/audience-risk", "parviewer", nil, nil), 403, "FORBIDDEN")
		owner := request("GET", base+"/audience-risk", "parowner", nil, nil)
		want(owner, 200, "")
		admin := request("GET", base+"/audience-risk", "paradmin", nil, nil)
		want(admin, 200, "")
		if owner.etag == "" {
			t.Fatal("risk read must carry a strong ETag")
		}
		if cc, _ := admin.body["flagged"].([]any); len(cc) == 0 {
			t.Fatalf("expected the Customer document flagged, got %s", string(admin.raw))
		}
		// The current Site owner may read the risk but must never be able to
		// stand in for a Project administrator on the public-risk decision.
		want(request("POST", base+"/audience-risk", "parowner", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, map[string]string{"Idempotency-Key": "access-owner-confirm-01"}), 403, "FORBIDDEN")
		want(request("POST", base+"/audience-risk", "parviewer", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, map[string]string{"Idempotency-Key": "access-viewer-confirm-1"}), 403, "FORBIDDEN")
		want(request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, nil), 400, "MALFORMED_REQUEST")
		// Hidden identities mask as the same 404 for reads and confirmations.
		want(request("GET", "/sites/parsite_foreign/audience-risk", "parowner", nil, nil), 404, "NOT_FOUND")
		want(request("POST", "/sites/parsite_foreign/audience-risk", "parowner", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, map[string]string{"Idempotency-Key": "access-foreign-01"}), 404, "NOT_FOUND")
		// Revoked membership loses even the read immediately.
		exec("DELETE FROM project_memberships WHERE project_id='pap' AND user_id='parviewer'")
		want(request("GET", base+"/audience-risk", "parviewer", nil, nil), 404, "NOT_FOUND")
		exec("INSERT INTO project_memberships VALUES('pap','parviewer','viewer')")
	})

	t.Run("flagged_computation", func(t *testing.T) {
		risk := request("GET", base+"/audience-risk", "paradmin", nil, nil)
		want(risk, 200, "")
		flagged, _ := risk.body["flagged"].([]any)
		if len(flagged) != 1 {
			t.Fatalf("expected exactly one flagged pair, got %s", string(risk.raw))
		}
		entry, _ := flagged[0].(map[string]any)
		if entry["documentId"] != "pardoc2" || entry["audience"] != "Customer" || entry["title"] != "Customer guide" {
			t.Fatalf("unexpected exposure entry: %v", entry)
		}
		if risk.body["stale"] != false || risk.body["confirmation"] != nil {
			t.Fatalf("unconfirmed site must be fresh with null confirmation: %s", string(risk.raw))
		}
		// pardoc2 freezes its applicability to the parv1 product version, and
		// the Site has no version filter, so the pair is exposed right now.
		_ = draft
	})

	t.Run("confirmation_exact_set_and_persistence", func(t *testing.T) {
		// An empty attestation confirms nothing and is a semantic rejection.
		want(request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage()}, map[string]string{"Idempotency-Key": "access-confirm-empty1"}), 422, "VALIDATION_FAILED")
		want(request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc1", "Public"})}, map[string]string{"Idempotency-Key": "access-confirm-wrong1"}), 422, "VALIDATION_FAILED")
		// An unknown classification never enters the stored coverage.
		want(request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Partner"})}, map[string]string{"Idempotency-Key": "access-confirm-partner"}), 422, "VALIDATION_FAILED")
		siteBefore := request("GET", base, "paradmin", nil, nil)
		confirmed := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, map[string]string{"Idempotency-Key": "access-confirm-0001"})
		want(confirmed, 201, "")
		if confirmed.body["confirmedByUserId"] != "paradmin" || confirmed.body["siteId"] != siteID {
			t.Fatalf("unexpected confirmation record: %s", string(confirmed.raw))
		}
		if covered, _ := confirmed.body["covered"].([]any); len(covered) != 1 {
			t.Fatalf("expected the exact covered set echoed, got %s", string(confirmed.raw))
		}
		if n := count("SELECT count(*) FROM site_audience_confirmations WHERE site_id=$1 AND confirmed_by='paradmin' AND confirmed_at IS NOT NULL", siteID); n != 1 {
			t.Fatalf("expected exactly one confirmation row, got %d", n)
		}
		if n := count(confirmations()); n != 1 {
			t.Fatalf("expected exactly one confirmation event, got %d", n)
		}
		if n := count("SELECT count(*) FROM core_change_audit a JOIN outbox_events e ON e.id=a.event_id WHERE e.payload->'target'->>'kind'='site_audience_confirmation'"); n != 1 {
			t.Fatalf("expected the paired audit row, got %d", n)
		}
		// Metadata-only event: never the covered classification list or titles.
		if n := count(`SELECT count(*) FROM outbox_events WHERE payload->'target'->>'kind'='site_audience_confirmation' AND (payload->>'operation'<>'site-audience-confirm' OR payload ? 'covered' OR payload->'versions'->>'metadataVersion' IS NULL)`); n != 0 {
			t.Fatalf("confirmation event leaked payload data")
		}
		// The confirmation writes no Site draft/owner/pointer change and no
		// content rows: the Site representation keeps its ETag.
		siteAfter := request("GET", base, "paradmin", nil, nil)
		if siteAfter.etag != siteBefore.etag {
			t.Fatalf("confirmation must not touch the Site representation")
		}
		// Idempotent replay returns the original success without a new event.
		replayed := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, map[string]string{"Idempotency-Key": "access-confirm-0001"})
		want(replayed, 201, "")
		if replayed.body["confirmedAt"] != confirmed.body["confirmedAt"] {
			t.Fatalf("replay must preserve the original confirmation time")
		}
		if n := count(confirmations()); n != 1 {
			t.Fatalf("replay must not emit a second event, got %d", n)
		}
		// Same key with different intent is rejected.
		want(request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc3", "Private"})}, map[string]string{"Idempotency-Key": "access-confirm-0001"}), 409, "IDEMPOTENCY_KEY_REUSED")
	})

	t.Run("gate_relaxation_and_preview", func(t *testing.T) {
		// pardoc2 still applies to parv1 and the Site has no version filter,
		// so the confirmed pair is exactly what generation pins.
		snap := request("POST", base+"/publications", "paradmin", map[string]any{}, map[string]string{"Idempotency-Key": "access-snapshot-0001"})
		want(snap, 201, "")
		if n := count("SELECT count(*) FROM publications WHERE site_id=$1", siteID); n != 1 {
			t.Fatalf("expected the snapshot stored, got %d", n)
		}
		if n := count("SELECT count(*) FROM sites WHERE id=$1 AND current_publication_id IS NOT NULL", siteID); n != 0 {
			t.Fatalf("confirmation and snapshot must not activate anything")
		}
		detail := request("GET", base+"/publications/"+snap.body["publicationId"].(string), "paradmin", nil, nil)
		want(detail, 200, "")
		manifest, _ := detail.body["manifest"].(map[string]any)
		documents, _ := manifest["documents"].([]any)
		found := false
		for _, item := range documents {
			doc, _ := item.(map[string]any)
			if doc["documentId"] == "pardoc2" {
				found = true
				if doc["audience"] != "Customer" {
					t.Fatalf("manifest must carry the frozen classification, got %v", doc["audience"])
				}
			}
		}
		if !found {
			t.Fatalf("confirmed Customer document missing from the snapshot")
		}
		preview := request("POST", base+"/previews", "paradmin", map[string]any{}, map[string]string{"Idempotency-Key": "access-preview-0001"})
		want(preview, 201, "")
		previewAfterConfirm := request("GET", base+"/previews/"+preview.body["previewId"].(string), "paradmin", nil, nil)
		want(previewAfterConfirm, 200, "")
		if previewAfterConfirm.body["stale"] == true {
			t.Fatalf("a confirmation must not expire existing previews")
		}
	})

	t.Run("staleness_after_scope_grows", func(t *testing.T) {
		// Approve a new Private revision of the dormant pardoc3: the exposure
		// grows beyond the stored confirmation without any Site edit.
		exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='pardoc3'`)
		stale := request("GET", base+"/audience-risk", "paradmin", nil, nil)
		want(stale, 200, "")
		if stale.body["stale"] != true {
			t.Fatalf("expected stale=true after the scope grew, got %s", string(stale.raw))
		}
		want(request("POST", base+"/publications", "paradmin", map[string]any{}, map[string]string{"Idempotency-Key": "access-snapshot-stale1"}), 422, "VALIDATION_FAILED")
		gate := request("POST", base+"/previews", "paradmin", map[string]any{}, map[string]string{"Idempotency-Key": "access-preview-stale1"})
		want(gate, 422, "VALIDATION_FAILED")
		pointer := "/documents/pardoc3/audience"
		if issues, _ := gate.body["errors"].([]any); len(issues) == 0 {
			t.Fatalf("expected per-document pointers, got %s", string(gate.raw))
		} else {
			first, _ := issues[0].(map[string]any)
			if first["pointer"] != pointer {
				t.Fatalf("expected pointer %s, got %v", pointer, first["pointer"])
			}
		}
		// A stale coverage set is rejected with request-position pointers.
		want(request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, map[string]string{"Idempotency-Key": "access-confirm-stale1"}), 422, "VALIDATION_FAILED")
		expanded := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"}, [2]string{"pardoc3", "Private"})}, map[string]string{"Idempotency-Key": "access-confirm-0002"})
		want(expanded, 201, "")
		if n := count(confirmations()); n != 2 {
			t.Fatalf("re-confirmation must emit a second event, got %d", n)
		}
		if n := count("SELECT count(*) FROM site_audience_confirmations WHERE site_id=$1", siteID); n != 1 {
			t.Fatalf("re-confirmation replaces the single row, got %d", n)
		}
		snap := request("POST", base+"/publications", "paradmin", map[string]any{}, map[string]string{"Idempotency-Key": "access-snapshot-0002"})
		want(snap, 201, "")
		// Audience escalation on a confirmed document is a new pair.
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
		 VALUES('pardoc2','en',2,'pw2b','Customer guide','Private','[]',$1::jsonb)`, body)
		exec(`UPDATE document_variants SET approved_revision=2 WHERE document_id='pardoc2' AND locale='en'`)
		want(request("POST", base+"/publications", "paradmin", map[string]any{}, map[string]string{"Idempotency-Key": "access-snapshot-esc1"}), 422, "VALIDATION_FAILED")
		escalated := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Private"}, [2]string{"pardoc3", "Private"})}, map[string]string{"Idempotency-Key": "access-confirm-0003"})
		want(escalated, 201, "")
		want(request("POST", base+"/publications", "paradmin", map[string]any{}, map[string]string{"Idempotency-Key": "access-snapshot-0003"}), 201, "")
	})

	t.Run("concurrent_confirmation_serialized", func(t *testing.T) {
		// Hold the Site write lock while the confirmation waits; the holder
		// grows the exposure before committing, so the serialized handler
		// recomputes the funnel and rejects the dialog input that just went
		// stale. The submitted set is exactly the pre-lock exposure.
		conn, err := pool.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Release()
		tx, err := conn.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, "SELECT id FROM sites WHERE id=$1 FOR UPDATE", siteID); err != nil {
			t.Fatal(err)
		}
		done := make(chan struct{})
		result := make(chan liveProjectResult, 1)
		go func() {
			defer close(done)
			r := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Private"}, [2]string{"pardoc3", "Private"})}, map[string]string{"Idempotency-Key": "access-confirm-race1"})
			result <- r
		}()
		if _, err = tx.Exec(ctx, `INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('pardoc4','pap','parspace','m4')`); err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(ctx, `INSERT INTO document_variants(document_id,locale,editorial_state) VALUES('pardoc4','en','draft')`); err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(ctx, `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
		 VALUES('pardoc4','en',1,'pw4','Partner guide','Partner','[]',$1::jsonb)`, body); err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(ctx, `UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='pardoc4'`); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		<-done
		r := <-result
		if r.status != 422 {
			t.Fatalf("serialized confirmation must see the grown exposure, got %d: %s", r.status, string(r.raw))
		}
		// pardoc4 (Partner) is now part of the exposure the dialog missed.
		grown := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Private"}, [2]string{"pardoc3", "Private"}, [2]string{"pardoc4", "Partner"})}, map[string]string{"Idempotency-Key": "access-confirm-0004"})
		want(grown, 201, "")
	})

	t.Run("late_failure_rollback", func(t *testing.T) {
		events := count(confirmations())
		rows := count("SELECT count(*) FROM site_audience_confirmations")
		exec(`CREATE FUNCTION par_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'confirmation request failure'; END $$;
		 CREATE TRIGGER par_fault BEFORE INSERT ON site_audience_confirmation_requests FOR EACH ROW EXECUTE FUNCTION par_fault()`)
		response := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Private"}, [2]string{"pardoc3", "Private"}, [2]string{"pardoc4", "Partner"})}, map[string]string{"Idempotency-Key": "access-confirm-fault1"})
		exec(`DROP TRIGGER par_fault ON site_audience_confirmation_requests; DROP FUNCTION par_fault()`)
		if response.status < 500 {
			t.Fatalf("expected the late failure to surface, got %d", response.status)
		}
		if count(confirmations()) != events || count("SELECT count(*) FROM site_audience_confirmations") != rows {
			t.Fatalf("late failure must roll back row, event and audit")
		}
		if n := count("SELECT count(*) FROM site_audience_confirmation_requests WHERE request_key='access-confirm-fault1'"); n != 0 {
			t.Fatalf("failed attempts must not consume the idempotency key")
		}
		retry := request("POST", base+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Private"}, [2]string{"pardoc3", "Private"}, [2]string{"pardoc4", "Partner"})}, map[string]string{"Idempotency-Key": "access-confirm-fault1"})
		want(retry, 201, "")
	})

	t.Run("restricted_site_has_no_anonymous_exposure", func(t *testing.T) {
		restricted := request("POST", "/projects/pap/sites", "paradmin", map[string]any{"name": "Internal", "template": "internal-knowledge", "ownerUserId": "paradmin"}, map[string]string{"Idempotency-Key": "access-site-0002"})
		want(restricted, 201, "")
		rid, _ := restricted.body["siteId"].(string)
		draft := request("GET", "/sites/"+rid, "paradmin", nil, nil).body["draft"].(map[string]any)
		saved := request("PUT", "/sites/"+rid+"/draft", "paradmin", draftWith(draft, map[string]any{"accessMode": "restricted"}), map[string]string{"If-Match": request("GET", "/sites/"+rid, "paradmin", nil, nil).etag})
		want(saved, 200, "")
		risk := request("GET", "/sites/"+rid+"/audience-risk", "paradmin", nil, nil)
		want(risk, 200, "")
		if risk.body["accessMode"] != "restricted" {
			t.Fatalf("expected restricted access mode, got %v", risk.body["accessMode"])
		}
		if flagged, _ := risk.body["flagged"].([]any); len(flagged) != 0 {
			t.Fatalf("restricted sites expose nothing anonymously")
		}
		// Without a public exposure there is nothing to confirm.
		want(request("POST", "/sites/"+rid+"/audience-risk", "paradmin", map[string]any{"covered": coverage([2]string{"pardoc2", "Customer"})}, map[string]string{"Idempotency-Key": "access-confirm-restri1"}), 422, "VALIDATION_FAILED")
	})
}

// draftWith copies the saved draft with the given keys replaced, keeping the
// closed SiteDraft shape required by saveSiteDraft.
func draftWith(draft map[string]any, overrides map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range draft {
		out[k] = v
	}
	for k, v := range overrides {
		out[k] = v
	}
	return out
}
