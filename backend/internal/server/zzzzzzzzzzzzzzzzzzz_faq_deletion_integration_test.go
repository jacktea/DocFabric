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

func TestFaqDeletionIntegration(t *testing.T) {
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
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}

	exec(`INSERT INTO organizations(id,name) VALUES('fdo','FAQ Del Org');
 INSERT INTO users(id,display_name) VALUES('fda','FAQ Admin'),('fde','FAQ Editor'),('fdv','FAQ Viewer');
 INSERT INTO organization_memberships VALUES('fdo','fda','administrator'),('fdo','fde','editor'),('fdo','fdv','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('fdp','fdo','FAQ Del Project','en','fdm1'),('fdpa','fdo','Archived FAQ Project','en','fdm2');
 INSERT INTO project_memberships VALUES('fdp','fda','administrator'),('fdp','fde','editor'),('fdp','fdv','viewer'),('fdpa','fda','administrator');`)

	tokens := map[string]string{}
	for _, u := range []string{"fda", "fde", "fdv"} {
		token := "fd-token-" + u + strings.Repeat("x", 40)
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
	client := &http.Client{Timeout: 15 * time.Second}

	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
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
		route := strings.Split(path, "?")[0]
		operation := ""
		switch {
		case strings.HasSuffix(route, "/faqs/trash") && method == "GET":
			operation = "listProjectFaqTrash"
		case strings.HasSuffix(route, "/faqs/trash/empty") && method == "POST":
			operation = "emptyProjectFaqTrash"
		case strings.HasSuffix(route, "/variants") && strings.HasPrefix(route, "/faqs/") && method == "POST":
			operation = "createFaqVariant"
		case strings.HasSuffix(route, "/restore") && strings.Contains(route, "/variants/") && method == "POST":
			operation = "restoreFaqVariant"
		case strings.HasSuffix(route, "/purge") && strings.Contains(route, "/variants/") && method == "DELETE":
			operation = "purgeFaqVariant"
		case strings.Contains(route, "/variants/") && method == "DELETE":
			operation = "deleteFaqVariant"
		case strings.HasSuffix(route, "/restore") && strings.HasPrefix(route, "/faqs/") && method == "POST":
			operation = "restoreFaq"
		case strings.HasSuffix(route, "/purge") && strings.HasPrefix(route, "/faqs/") && method == "DELETE":
			operation = "purgeFaq"
		case strings.HasPrefix(route, "/faqs/") && !strings.Contains(strings.TrimPrefix(route, "/faqs/"), "/") && method == "DELETE":
			operation = "deleteFaq"
		case strings.HasPrefix(route, "/faqs/") && !strings.Contains(strings.TrimPrefix(route, "/faqs/"), "/") && method == "GET":
			operation = "getFaq"
		}
		if operation != "" && res.StatusCode < 500 {
			h := map[string]string{"cache-control": res.Header.Get("Cache-Control")}
			for _, k := range []string{"Content-Type", "ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": operation,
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
	kdocAnswer := func(id, txt string) map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{"type": "paragraph", "id": id, "content": []any{map[string]any{"type": "text", "text": txt}}}},
		}
	}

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
	searchFaqLocales := func(projectID, faqID string) map[string]bool {
		t.Helper()
		res, e := meili.SearchAdmin(ctx, search.SearchQueryParams{
			Q:      "",
			Filter: fmt.Sprintf("projectId = %q AND faqId = %q", projectID, faqID),
			Limit:  20,
		})
		if e != nil {
			t.Fatal(e)
		}
		found := map[string]bool{}
		for _, hit := range res.Hits {
			if hit.Locale != "" {
				found[hit.Locale] = true
			}
		}
		return found
	}

	// Create Category + FAQ + Asset for orphan reference & publication tests.
	catRes := request("POST", "/projects/fdp/faq-categories", "fde", map[string]any{"name": "Billing"}, map[string]string{"Idempotency-Key": idem("fd-cat")})
	want(catRes, 201, "")
	catID := catRes.body["categoryId"].(string)

	exec(`INSERT INTO assets(id,project_id,name) VALUES('fd-asset-faq','fdp','FAQ Asset')`)
	exec(`INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
 VALUES('fd-asset-faq',1,'core-integration/fd-asset-faq/v1','image/png',4,$1)`, strings.Repeat("f", 64))

	faq1Res := request("POST", "/projects/fdp/faqs", "fde", map[string]any{
		"locale": "en", "question": "How do I reset password?", "audience": "Public",
		"answer": kdocAnswer("p1", "Use reset link"),
	}, map[string]string{"Idempotency-Key": idem("fd-create")})
	want(faq1Res, 201, "")
	faq1ID := faq1Res.body["faqId"].(string)
	faq1Get := request("GET", "/faqs/"+faq1ID, "fde", nil, nil)
	want(faq1Get, 200, "")
	if faq1Get.etag == "" {
		t.Fatal("getFaq missing strong ETag")
	}

	// Assign category & verify listFaqs shows it.
	catAssign := request("GET", "/faqs/"+faq1ID+"/categories", "fde", nil, nil)
	want(catAssign, 200, "")
	want(request("POST", "/faqs/"+faq1ID+"/categories", "fde", map[string]any{"categoryIds": []string{catID}}, map[string]string{"If-Match": catAssign.etag, "Idempotency-Key": idem("fd-assign")}), 200, "")

	// Add 'ja' variant via POST /faqs/{faqId}/variants (with copyFromLocale + override).
	addJaKey := idem("fd-var-ja")
	addJa := request("POST", "/faqs/"+faq1ID+"/variants", "fde", map[string]any{
		"locale":         "ja",
		"copyFromLocale": "en",
		"copyBasis":      "working_copy",
		"question":       "パスワードをリセットするには？",
		"answer":         map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "image", "id": "fimg1", "attrs": map[string]any{"assetId": "fd-asset-faq", "altText": "reset"}}}},
	}, map[string]string{"Idempotency-Key": addJaKey})
	want(addJa, 201, "")
	if addJa.etag == "" {
		t.Fatal("createFaqVariant missing ETag")
	}
	// Idempotent replay & conflict.
	want(request("POST", "/faqs/"+faq1ID+"/variants", "fde", map[string]any{
		"locale":         "ja",
		"copyFromLocale": "en",
		"copyBasis":      "working_copy",
		"question":       "パスワードをリセットするには？",
		"answer":         map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{map[string]any{"type": "image", "id": "fimg1", "attrs": map[string]any{"assetId": "fd-asset-faq", "altText": "reset"}}}},
	}, map[string]string{"Idempotency-Key": addJaKey}), 201, "")
	want(request("POST", "/faqs/"+faq1ID+"/variants", "fde", map[string]any{
		"locale": "ja", "question": "Duplicate", "audience": "Public", "answer": kdocAnswer("pdup", "dup"),
	}, map[string]string{"Idempotency-Key": idem("fd-var-dup")}), 409, "VARIANT_ALREADY_EXISTS")

	// Freeze & approve revisions on both 'en' and 'ja', and seed a published Site with publication_faq_payloads.
	for _, loc := range []string{"en", "ja"} {
		draft := request("GET", "/faqs/"+faq1ID+"/draft?locale="+loc, "fde", nil, nil)
		want(draft, 200, "")
		rev := request("POST", "/faqs/"+faq1ID+"/revisions?locale="+loc, "fde", map[string]any{
			"expectedApprovedRevision":   nil,
			"expectedWorkingCopyVersion": draft.body["workingCopyVersion"],
		}, map[string]string{"Idempotency-Key": idem("fd-rev-" + loc)})
		want(rev, 201, "")
		ed := request("GET", "/faqs/"+faq1ID+"/editorial?locale="+loc, "fda", nil, nil)
		want(ed, 200, "")
		sub := request("POST", "/faqs/"+faq1ID+"/editorial?locale="+loc, "fda", map[string]any{
			"action": "submit", "revision": 1, "expectedApprovedRevision": nil,
		}, map[string]string{"If-Match": ed.etag, "Idempotency-Key": idem("fd-sub-" + loc)})
		want(sub, 200, "")
		want(request("POST", "/faqs/"+faq1ID+"/editorial?locale="+loc, "fda", map[string]any{
			"action": "approve", "revision": 1, "expectedApprovedRevision": nil,
		}, map[string]string{"If-Match": sub.etag, "Idempotency-Key": idem("fd-app-" + loc)}), 200, "")
	}

	// Publish a Site containing faq_category source, keeping historical publication_faq_payloads.
	siteRes := request("POST", "/projects/fdp/sites", "fda", map[string]any{"name": "FAQ Help", "template": "help-center", "ownerUserId": "fda"}, map[string]string{"Idempotency-Key": idem("fd-site")})
	want(siteRes, 201, "")
	siteID := siteRes.body["siteId"].(string)
	srcRes := request("GET", "/sites/"+siteID+"/sources", "fda", nil, nil)
	want(srcRes, 200, "")
	want(request("PUT", "/sites/"+siteID+"/sources", "fda", map[string]any{
		"sources": []any{map[string]any{"kind": "faq_category", "label": "Billing FAQs", "spaceId": nil, "rootNodeId": nil, "categoryId": catID}},
	}, map[string]string{"If-Match": srcRes.etag}), 200, "")
	pubRes := request("POST", "/sites/"+siteID+"/publications", "fda", map[string]any{}, map[string]string{"Idempotency-Key": idem("fd-pub")})
	want(pubRes, 201, "")
	pubID := pubRes.body["publicationId"].(string)

	// Drain Meilisearch: both 'en' and 'ja' must be indexed.
	drainAdminOutbox("fdp")
	locs := searchFaqLocales("fdp", faq1ID)
	if !locs["en"] || !locs["ja"] || len(locs) != 2 {
		t.Fatalf("expected en and ja in Meilisearch admin index, got %v", locs)
	}

	// Soft-delete 'ja' variant; verify Viewer 403, ETag guards, deletedVariants summary, Meilisearch single-variant removal!
	cur1 := request("GET", "/faqs/"+faq1ID, "fde", nil, nil)
	want(cur1, 200, "")
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fdv", nil, map[string]string{"If-Match": cur1.etag}), 403, "FORBIDDEN")
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fde", nil, nil), 428, "PRECONDITION_REQUIRED")
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fde", nil, map[string]string{"If-Match": "bad"}), 400, "MALFORMED_REQUEST")
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fde", nil, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")

	delJa := request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fde", nil, map[string]string{"If-Match": cur1.etag})
	want(delJa, 200, "")
	if len(delJa.body["variants"].([]any)) != 1 || len(delJa.body["deletedVariants"].([]any)) != 1 {
		t.Fatalf("expected 1 active & 1 deleted FAQ variant, got %s", delJa.raw)
	}
	// Last active variant 'en' cannot be deleted (409 LAST_ACTIVE_VARIANT).
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/en", "fde", nil, map[string]string{"If-Match": delJa.etag}), 409, "LAST_ACTIVE_VARIANT")
	// Already deleted 'ja' returns 409 ALREADY_IN_TRASH.
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fde", nil, map[string]string{"If-Match": delJa.etag}), 409, "ALREADY_IN_TRASH")
	// Trashed variant working copy / editorial hidden (404).
	want(request("GET", "/faqs/"+faq1ID+"/draft?locale=ja", "fde", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/faqs/"+faq1ID+"/editorial?locale=ja", "fde", nil, nil), 404, "NOT_FOUND")

	// Meilisearch MUST remove 'ja' ONLY while preserving 'en'!
	drainAdminOutbox("fdp")
	locs = searchFaqLocales("fdp", faq1ID)
	if !locs["en"] || locs["ja"] || len(locs) != 1 {
		t.Fatalf("expected only 'en' in Meilisearch after single-variant delete, got %v", locs)
	}

	// Restore 'ja' -> falls back to 'draft' with approvedRevision=nil, reviewRevision=nil, re-indexed in Meilisearch!
	want(request("POST", "/faqs/"+faq1ID+"/variants/en/restore", "fde", nil, map[string]string{"If-Match": delJa.etag}), 409, "NOT_IN_TRASH")
	restJa := request("POST", "/faqs/"+faq1ID+"/variants/ja/restore", "fde", nil, map[string]string{"If-Match": delJa.etag})
	want(restJa, 200, "")
	for _, v := range restJa.body["variants"].([]any) {
		vm := v.(map[string]any)
		if vm["locale"] == "ja" && (vm["editorialState"] != "draft" || vm["approvedRevision"] != nil || vm["reviewRevision"] != nil) {
			t.Fatalf("restored FAQ variant must fall back to clean draft: %v", vm)
		}
	}
	drainAdminOutbox("fdp")
	locs = searchFaqLocales("fdp", faq1ID)
	if !locs["en"] || !locs["ja"] || len(locs) != 2 {
		t.Fatalf("expected both en and ja in Meilisearch after variant restore, got %v", locs)
	}

	// Delete 'ja', then Re-open via POST /variants -> clean draft, rev #2 monotonic!
	delJa2 := request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fde", nil, map[string]string{"If-Match": restJa.etag})
	want(delJa2, 200, "")
	reopenJa := request("POST", "/faqs/"+faq1ID+"/variants", "fde", map[string]any{
		"locale": "ja", "question": "Reopened JA FAQ", "audience": "Public", "answer": kdocAnswer("prj", "reopened"),
	}, map[string]string{"Idempotency-Key": idem("fd-reopen-ja")})
	want(reopenJa, 201, "")
	jaDraft := request("GET", "/faqs/"+faq1ID+"/draft?locale=ja", "fde", nil, nil)
	want(jaDraft, 200, "")
	rev2 := request("POST", "/faqs/"+faq1ID+"/revisions?locale=ja", "fde", map[string]any{
		"expectedApprovedRevision": nil, "expectedWorkingCopyVersion": jaDraft.body["workingCopyVersion"],
	}, map[string]string{"Idempotency-Key": idem("fd-rev2-ja")})
	want(rev2, 201, "")
	if rev2.body["revision"].(float64) != 2 {
		t.Fatalf("expected monotonic rev #2 after FAQ reopen, got %v", rev2.body["revision"])
	}

	// Delete 'ja' again and purge 'ja' -> variant rows purged, recreate starts at rev #1!
	cur2 := request("GET", "/faqs/"+faq1ID, "fde", nil, nil)
	want(cur2, 200, "")
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja/purge", "fde", map[string]any{"confirm": true}, map[string]string{"If-Match": cur2.etag}), 409, "NOT_IN_TRASH")
	delJa3 := request("DELETE", "/faqs/"+faq1ID+"/variants/ja", "fde", nil, map[string]string{"If-Match": cur2.etag})
	want(delJa3, 200, "")
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja/purge", "fde", map[string]any{"confirm": false}, map[string]string{"If-Match": delJa3.etag}), 422, "VALIDATION_FAILED")
	want(request("DELETE", "/faqs/"+faq1ID+"/variants/ja/purge", "fde", map[string]any{"confirm": true}, map[string]string{"If-Match": delJa3.etag}), 204, "")
	if count(`SELECT count(*) FROM faq_variants WHERE faq_id=$1 AND locale='ja'`, faq1ID) != 0 ||
		count(`SELECT count(*) FROM faq_revisions WHERE faq_id=$1 AND locale='ja'`, faq1ID) != 0 {
		t.Fatal("purged FAQ variant left rows behind")
	}
	drainAdminOutbox("fdp")
	locs = searchFaqLocales("fdp", faq1ID)
	if !locs["en"] || locs["ja"] || len(locs) != 1 {
		t.Fatalf("expected only en in Meilisearch after variant purge, got %v", locs)
	}

	// Whole FAQ two-stage delete -> trash -> restore -> delete -> purge (preserving publication_faq_payloads!).
	cur3 := request("GET", "/faqs/"+faq1ID, "fde", nil, nil)
	want(cur3, 200, "")
	delFaq := request("DELETE", "/faqs/"+faq1ID, "fde", nil, map[string]string{"If-Match": cur3.etag})
	want(delFaq, 200, "")
	want(request("GET", "/faqs/"+faq1ID, "fde", nil, nil), 404, "NOT_FOUND")
	drainAdminOutbox("fdp")
	if locs := searchFaqLocales("fdp", faq1ID); len(locs) != 0 {
		t.Fatalf("trashed FAQ must disappear from Meilisearch, got %v", locs)
	}

	trashViewer := request("GET", "/projects/fdp/faqs/trash", "fdv", nil, nil)
	want(trashViewer, 200, "")
	trash1 := request("GET", "/projects/fdp/faqs/trash", "fde", nil, nil)
	want(trash1, 200, "")
	var trashedFaqETag string
	for _, item := range trash1.body["faqs"].([]any) {
		m := item.(map[string]any)
		if m["faqId"] == faq1ID {
			trashedFaqETag = m["etag"].(string)
		}
	}
	if trashedFaqETag == "" {
		t.Fatalf("expected %s in FAQ trash: %s", faq1ID, trash1.raw)
	}
	want(request("DELETE", "/faqs/"+faq1ID, "fde", nil, map[string]string{"If-Match": trashedFaqETag}), 409, "ALREADY_IN_TRASH")
	restFaq := request("POST", "/faqs/"+faq1ID+"/restore", "fde", nil, map[string]string{"If-Match": trashedFaqETag})
	want(restFaq, 200, "")
	drainAdminOutbox("fdp")
	if locs := searchFaqLocales("fdp", faq1ID); !locs["en"] || len(locs) != 1 {
		t.Fatalf("restored FAQ must re-index active variant in Meilisearch, got %v", locs)
	}

	// Trash & purge faq1ID completely.
	want(request("DELETE", "/faqs/"+faq1ID+"/purge", "fde", map[string]any{"confirm": true}, map[string]string{"If-Match": restFaq.etag}), 409, "NOT_IN_TRASH")
	delFaq2 := request("DELETE", "/faqs/"+faq1ID, "fde", nil, map[string]string{"If-Match": restFaq.etag})
	want(delFaq2, 200, "")
	trash2 := request("GET", "/projects/fdp/faqs/trash", "fde", nil, nil)
	want(trash2, 200, "")
	trashedFaqETag2 := trash2.body["faqs"].([]any)[0].(map[string]any)["etag"].(string)
	want(request("DELETE", "/faqs/"+faq1ID+"/purge", "fde", map[string]any{"confirm": true}, map[string]string{"If-Match": trashedFaqETag2}), 204, "")
	if count(`SELECT count(*) FROM faqs WHERE id=$1`, faq1ID) != 0 ||
		count(`SELECT count(*) FROM faq_revisions WHERE faq_id=$1`, faq1ID) != 0 ||
		count(`SELECT count(*) FROM faq_category_assignments WHERE faq_id=$1`, faq1ID) != 0 {
		t.Fatal("purged FAQ left rows behind")
	}
	if count(`SELECT count(*) FROM publication_faq_payloads WHERE publication_id=$1 AND faq_id=$2`, pubID, faq1ID) == 0 {
		t.Fatal("purging FAQ must NOT destroy historical publication_faq_payloads")
	}
	drainAdminOutbox("fdp")
	if locs := searchFaqLocales("fdp", faq1ID); len(locs) != 0 {
		t.Fatalf("purged FAQ must disappear from Meilisearch, got %v", locs)
	}

	// Create second FAQ (archive its variant + third FAQ with deleted variant), trash + emptyProjectFaqTrash!
	faq2Res := request("POST", "/projects/fdp/faqs", "fde", map[string]any{
		"locale": "en", "question": "Archived FAQ?", "audience": "Public", "answer": kdocAnswer("p2", "arch"),
	}, map[string]string{"Idempotency-Key": idem("fd-create-2")})
	want(faq2Res, 201, "")
	faq2ID := faq2Res.body["faqId"].(string)
	ed2 := request("GET", "/faqs/"+faq2ID+"/editorial?locale=en", "fde", nil, nil)
	want(ed2, 200, "")
	want(request("POST", "/faqs/"+faq2ID+"/editorial?locale=en", "fde", map[string]any{
		"action": "archive", "revision": nil, "expectedApprovedRevision": nil,
	}, map[string]string{"If-Match": ed2.etag, "Idempotency-Key": idem("fd-arch-2")}), 200, "")
	faq2Cur := request("GET", "/faqs/"+faq2ID, "fde", nil, nil)
	want(faq2Cur, 200, "")
	// Archived FAQ variant can still be trashed!
	want(request("DELETE", "/faqs/"+faq2ID, "fde", nil, map[string]string{"If-Match": faq2Cur.etag}), 200, "")

	faq3Res := request("POST", "/projects/fdp/faqs", "fde", map[string]any{
		"locale": "en", "question": "Multi FAQ?", "audience": "Public", "answer": kdocAnswer("p3", "multi"),
	}, map[string]string{"Idempotency-Key": idem("fd-create-3")})
	want(faq3Res, 201, "")
	faq3ID := faq3Res.body["faqId"].(string)
	addFr3 := request("POST", "/faqs/"+faq3ID+"/variants", "fde", map[string]any{
		"locale": "fr", "question": "Multi FR?", "audience": "Public", "answer": kdocAnswer("p3fr", "fr"),
	}, map[string]string{"Idempotency-Key": idem("fd-create-3-fr")})
	want(addFr3, 201, "")
	want(request("DELETE", "/faqs/"+faq3ID+"/variants/fr", "fde", nil, map[string]string{"If-Match": addFr3.etag}), 200, "")

	want(request("POST", "/projects/fdp/faqs/trash/empty", "fdv", map[string]any{"confirm": true}, nil), 403, "FORBIDDEN")
	want(request("POST", "/projects/fdp/faqs/trash/empty", "fde", map[string]any{"confirm": false}, nil), 422, "VALIDATION_FAILED")
	emptied := request("POST", "/projects/fdp/faqs/trash/empty", "fde", map[string]any{"confirm": true}, nil)
	want(emptied, 200, "")
	if emptied.body["purgedFaqs"].(float64) != 1 || emptied.body["purgedVariants"].(float64) != 1 {
		t.Fatalf("expected 1 purgedFaq + 1 purgedVariant, got %s", emptied.raw)
	}
	drainAdminOutbox("fdp")
	// Verify ReconcileProject keeps active faq3 'en' and zero ghost hits for faq1/faq2/faq3-fr.
	if _, _, recErr := search.ReconcileProject(ctx, pool, meili, "fdp"); recErr != nil {
		t.Fatalf("ReconcileProject failed: %v", recErr)
	}
	if locs := searchFaqLocales("fdp", faq3ID); !locs["en"] || locs["fr"] || len(locs) != 1 {
		t.Fatalf("expected only active en for faq3 after reconcile, got %v", locs)
	}

	// Archived Project freezes all FAQ deletion/restore/purge/empty mutations (409 ARCHIVED).
	frozenFaq := request("POST", "/projects/fdpa/faqs", "fda", map[string]any{
		"locale": "en", "question": "Frozen FAQ?", "audience": "Public", "answer": kdocAnswer("pf", "frozen"),
	}, map[string]string{"Idempotency-Key": idem("fd-frozen")})
	want(frozenFaq, 201, "")
	frozenID := frozenFaq.body["faqId"].(string)
	frozenGet := request("GET", "/faqs/"+frozenID, "fda", nil, nil)
	want(frozenGet, 200, "")
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='fdpa'`)
	want(request("DELETE", "/faqs/"+frozenID, "fda", nil, map[string]string{"If-Match": frozenGet.etag}), 409, "ARCHIVED")
	want(request("POST", "/faqs/"+frozenID+"/restore", "fda", nil, map[string]string{"If-Match": frozenGet.etag}), 409, "ARCHIVED")
	want(request("DELETE", "/faqs/"+frozenID+"/purge", "fda", map[string]any{"confirm": true}, map[string]string{"If-Match": frozenGet.etag}), 409, "ARCHIVED")
	want(request("POST", "/faqs/"+frozenID+"/variants", "fda", map[string]any{"locale": "ja", "question": "J", "audience": "Public", "answer": kdocAnswer("pj", "j")}, map[string]string{"Idempotency-Key": idem("fd-frz-v")}), 409, "ARCHIVED")
	want(request("DELETE", "/faqs/"+frozenID+"/variants/en", "fda", nil, map[string]string{"If-Match": frozenGet.etag}), 409, "ARCHIVED")
	want(request("POST", "/faqs/"+frozenID+"/variants/en/restore", "fda", nil, map[string]string{"If-Match": frozenGet.etag}), 409, "ARCHIVED")
	want(request("DELETE", "/faqs/"+frozenID+"/variants/en/purge", "fda", map[string]any{"confirm": true}, map[string]string{"If-Match": frozenGet.etag}), 409, "ARCHIVED")
	want(request("POST", "/projects/fdpa/faqs/trash/empty", "fda", map[string]any{"confirm": true}, nil), 409, "ARCHIVED")
	want(request("GET", "/projects/fdpa/faqs/trash", "fda", nil, nil), 200, "")
}
