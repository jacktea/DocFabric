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
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

// Real PostgreSQL and HTTP; every declared response is validated by the Node
// runner against OpenAPI. Categories are Project organization metadata only.
func TestFaqClassificationIntegration(t *testing.T) {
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
	jsonOf := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	textBody := func(text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{
				map[string]any{"type": "text", "text": text},
			}},
		}}
	}
	refBody := func(refs ...map[string]any) map[string]any {
		content := []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{
			map[string]any{"type": "text", "text": "See related documents"},
		}}}
		for i, ref := range refs {
			ref["id"] = fmt.Sprintf("ref%d", i+1)
			content = append(content, map[string]any{
				"type": "documentRef", "id": fmt.Sprintf("ref%d", i+1),
				"attrs": map[string]any{"documentId": ref["documentId"], "blockId": "p1"},
			})
		}
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": content}
	}
	doc1Body := jsonOf(textBody("Document body"))
	doc2Body := jsonOf(textBody("Hidden body"))
	doc3Body := jsonOf(textBody("Foreign body"))
	exec(`INSERT INTO organizations(id,name) VALUES('zfco','FAQ Org'),('zfcof','FAQ Foreign');
 INSERT INTO users(id,display_name) VALUES('zfca','Admin'),('zfce','Editor'),('zfcr','Reviewer'),('zfcv','Viewer'),('zfcg','Org Only'),('zfcf','Foreign');
 INSERT INTO organization_memberships VALUES('zfco','zfca','administrator'),('zfco','zfce','editor'),('zfco','zfcr','reviewer'),('zfco','zfcv','viewer'),('zfco','zfcg','administrator'),('zfcof','zfcf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('zfcp','zfco','FAQ Project','en','m1'),('zfcp2','zfco','Second FAQ Project','en','m1'),('zfcfo','zfcof','Foreign FAQ Project','en','m1');
 INSERT INTO project_memberships VALUES('zfcp','zfca','administrator'),('zfcp','zfce','editor'),('zfcp','zfcr','reviewer'),('zfcp','zfcv','viewer'),('zfcp2','zfca','administrator'),('zfcfo','zfcf','administrator');
 INSERT INTO spaces(id,project_id,name) VALUES('zfcs','zfcp','FAQ Docs'),('zfcsp2','zfcp2','Second Docs');
 INSERT INTO documents(id,project_id,space_id,metadata_version,permission_mode) VALUES
  ('zfcdoc','zfcp','zfcs','dm1','inherit'),
  ('zfchidden','zfcp','zfcs','dm2','custom'),
  ('zfcother','zfcp2','zfcsp2','dm3','inherit');
 INSERT INTO document_variants(document_id,locale) VALUES ('zfcdoc','en'),('zfchidden','en'),('zfcother','en');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('zfcdoc','en','dv1','User guide','Public','` + doc1Body + `'),
  ('zfchidden','en','dv2','Hidden guide','Public','` + doc2Body + `'),
  ('zfcother','en','dv3','Foreign guide','Public','` + doc3Body + `')`)
	tokens := map[string]string{}
	for _, u := range []string{"zfca", "zfce", "zfcr", "zfcv", "zfcg", "zfcf"} {
		token := "faq-cat-" + u + strings.Repeat("x", 40)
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
	keyN := 0
	key := func() map[string]string {
		keyN++
		return map[string]string{"Idempotency-Key": fmt.Sprintf("faq-cat-intent-%06d", keyN)}
	}

	var base, c1, secondCategory string
	var updated, assigned liveProjectResult
	t.Run("core_classification_and_related_documents", func(t *testing.T) {
		// A Project-scoped viewer cannot create or mutate categories.
		createInput := jsonOf(map[string]any{"locale": "en", "question": "How?", "answer": textBody("one"), "audience": "Public"})
		want(request(0, "createFaq", "POST", "/projects/zfcp/faqs", "zfce", createInput, key()), 201, "")
		faqID := ""
		{
			list := request(0, "listFaqs", "GET", "/projects/zfcp/faqs", "zfce", "", nil)
			want(list, 200, "")
			faqID = list.body["items"].([]any)[0].(map[string]any)["faqId"].(string)
		}
		base = "/faqs/" + faqID

		categoryInput := jsonOf(map[string]any{"name": "Security", "sortOrder": 10})
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfcv", categoryInput, key()), 403, "FORBIDDEN")
		createKey := key()
		created := request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", categoryInput, createKey)
		want(created, 201, "")
		c1 = created.body["categoryId"].(string)
		want(request(1, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", categoryInput, createKey), 201, "")
		if request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "security"}), key()).status != 422 {
			t.Fatal("case-insensitive duplicate accepted")
		}
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "  "}), key()), 422, "VALIDATION_FAILED")
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "Bad", "sortOrder": -1}), key()), 422, "VALIDATION_FAILED")
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "TooBig", "sortOrder": 2147483648}), key()), 422, "VALIDATION_FAILED")
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "Bad", "extra": true}), key()), 422, "VALIDATION_FAILED")
		c2 := request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "Access", "sortOrder": 20}), key())
		want(c2, 201, "")
		secondCategory = c2.body["categoryId"].(string)
		c3 := request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "Retired"}), key())
		want(c3, 201, "")
		thirdCategory := c3.body["categoryId"].(string)

		// Category list: active default, archived opt-in, bound cursor filter.
		listCategories := request(0, "listFaqCategories", "GET", "/projects/zfcp/faq-categories?limit=1", "zfcv", "", nil)
		want(listCategories, 200, "")
		if listCategories.body["nextCursor"] == nil {
			t.Fatal("expected category continuation")
		}
		cursor := listCategories.body["nextCursor"].(string)
		want(request(0, "listFaqCategories", "GET", "/projects/zfcp/faq-categories?limit=1&cursor="+cursor, "zfcv", "", nil), 200, "")
		want(request(0, "listFaqCategories", "GET", "/projects/zfcp/faq-categories?limit=1&includeArchived=true&cursor="+cursor, "zfcv", "", nil), 400, "INVALID_CURSOR")
		want(request(0, "listFaqCategories", "GET", "/projects/zfcp/faq-categories", "zfcg", "", nil), 404, "NOT_FOUND")
		want(request(0, "listFaqCategories", "GET", "/projects/zfcp/faq-categories?includeArchived=maybe", "zfce", "", nil), 422, "VALIDATION_FAILED")

		// Category identity read and strong conditional rename.
		getCategory := request(0, "getFaqCategory", "GET", "/faq-categories/"+c1, "zfcv", "", nil)
		want(getCategory, 200, "")
		want(request(0, "getFaqCategory", "GET", "/faq-categories/"+c1, "zfcf", "", nil), 404, "NOT_FOUND")
		editorCategory := request(0, "getFaqCategory", "GET", "/faq-categories/"+c1, "zfce", "", nil)
		want(editorCategory, 200, "")
		updateInput := jsonOf(map[string]any{"name": "Security & Compliance", "sortOrder": 5})
		want(request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+c1, "zfcv", updateInput, map[string]string{"If-Match": getCategory.etag}), 403, "FORBIDDEN")
		want(request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+c1, "zfce", updateInput, nil), 428, "PRECONDITION_REQUIRED")
		want(request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+c1, "zfce", updateInput, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
		updated = request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+c1, "zfce", updateInput, map[string]string{"If-Match": editorCategory.etag})
		want(updated, 200, "")
		want(request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+c1, "zfce", updateInput, map[string]string{"If-Match": editorCategory.etag}), 412, "RESOURCE_CONFLICT")
		if request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+c1, "zfce", jsonOf(map[string]any{"name": "access"}), map[string]string{"If-Match": updated.etag}).status != 422 {
			t.Fatal("rename to existing name accepted")
		}

		// Archive is terminal and detaches all ordinary memberships atomically.
		want(request(0, "archiveFaqCategory", "POST", "/faq-categories/"+thirdCategory+"/archive", "zfcv", "", key()), 403, "FORBIDDEN")
		archiveKey := key()
		archived := request(0, "archiveFaqCategory", "POST", "/faq-categories/"+thirdCategory+"/archive", "zfce", "", archiveKey)
		want(archived, 200, "")
		want(request(1, "archiveFaqCategory", "POST", "/faq-categories/"+thirdCategory+"/archive", "zfce", "", archiveKey), 200, "")
		eventsBefore := scalar("SELECT count(*)::text FROM outbox_events WHERE project_id='zfcp'")
		want(request(0, "archiveFaqCategory", "POST", "/faq-categories/"+thirdCategory+"/archive", "zfce", "", key()), 200, "")
		if scalar("SELECT count(*)::text FROM outbox_events WHERE project_id='zfcp'") != eventsBefore {
			t.Fatal("archived category no-op emitted an event")
		}
		want(request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+thirdCategory, "zfce", jsonOf(map[string]any{"name": "Reopen"}), map[string]string{"If-Match": archived.etag}), 409, "ARCHIVED")
		archivedList := request(0, "listFaqCategories", "GET", "/projects/zfcp/faq-categories?includeArchived=true", "zfcv", "", nil)
		want(archivedList, 200, "")
		if len(archivedList.body["items"].([]any)) != 3 {
			t.Fatal("archived category missing from includeArchived list")
		}
		if len(request(0, "listFaqCategories", "GET", "/projects/zfcp/faq-categories", "zfcv", "", nil).body["items"].([]any)) != 2 {
			t.Fatal("archived category leaked into active list")
		}

		// 0..N memberships: full replacement, no Primary and no duplicate FAQ.
		want(request(0, "getFaqCategoryAssignments", "GET", base+"/categories", "zfcv", "", nil), 200, "")
		assignments := request(0, "getFaqCategoryAssignments", "GET", base+"/categories", "zfce", "", nil)
		want(assignments, 200, "")
		assignInput := jsonOf(map[string]any{"categoryIds": []string{c1, secondCategory}})
		want(request(0, "replaceFaqCategoryAssignments", "POST", base+"/categories", "zfcv", assignInput, map[string]string{"If-Match": assignments.etag, "Idempotency-Key": "faq-cat-assign-000001"}), 403, "FORBIDDEN")
		want(request(0, "replaceFaqCategoryAssignments", "POST", base+"/categories", "zfce", assignInput, map[string]string{"Idempotency-Key": "faq-cat-assign-000002"}), 428, "PRECONDITION_REQUIRED")
		want(request(0, "replaceFaqCategoryAssignments", "POST", base+"/categories", "zfce", assignInput, map[string]string{"If-Match": `"stale"`, "Idempotency-Key": "faq-cat-assign-000003"}), 412, "RESOURCE_CONFLICT")
		assignKey := map[string]string{"If-Match": assignments.etag, "Idempotency-Key": "faq-cat-assign-000004"}
		assigned = request(0, "replaceFaqCategoryAssignments", "POST", base+"/categories", "zfce", assignInput, assignKey)
		want(assigned, 200, "")
		if len(assigned.body["categories"].([]any)) != 2 {
			t.Fatal("membership replacement lost a category")
		}
		want(request(1, "replaceFaqCategoryAssignments", "POST", base+"/categories", "zfce", assignInput, assignKey), 200, "")
		for _, bad := range []string{
			jsonOf(map[string]any{"categoryIds": []string{c1, c1}}),
			jsonOf(map[string]any{"categoryIds": []string{"fct_missing"}}),
			jsonOf(map[string]any{"categoryIds": []string{thirdCategory}}),
			jsonOf(map[string]any{"categoryIds": []string{"cat-foreign"}}),
		} {
			want(request(0, "replaceFaqCategoryAssignments", "POST", base+"/categories", "zfce", bad, map[string]string{"If-Match": assigned.etag, "Idempotency-Key": fmt.Sprintf("faq-cat-assign-bad-%06d", keyN+1)}), 422, "VALIDATION_FAILED")
			keyN++
		}
		if scalar("SELECT count(*)::text FROM faqs WHERE id=$1", faqID) != "1" ||
			scalar("SELECT count(*)::text FROM faq_working_copies WHERE faq_id=$1", faqID) != "1" ||
			scalar("SELECT count(*)::text FROM faq_variants WHERE faq_id=$1", faqID) != "1" {
			t.Fatal("category membership duplicated FAQ content")
		}
		if scalar("SELECT count(*)::text FROM information_schema.columns WHERE table_name IN ('faq_categories','faq_category_assignments') AND (column_name ILIKE '%primary%' OR column_name ILIKE '%acl%' OR column_name ILIKE '%role%')") != "0" {
			t.Fatal("category storage introduced Primary or ACL")
		}
		if scalar("SELECT count(*)::text FROM space_nodes WHERE document_id=$1", faqID) != "0" {
			t.Fatal("FAQ appeared as a space_nodes document member")
		}
		// The identity view carries the active category summaries.
		getFaq := request(0, "getFaq", "GET", base, "zfcv", "", nil)
		want(getFaq, 200, "")
		if len(getFaq.body["categories"].([]any)) != 2 {
			t.Fatal("FAQ identity omitted category summaries")
		}

		// Uncategorized and category filters are mutually exclusive and fixed by
		// the continuation snapshot.
		secondInput := jsonOf(map[string]any{"locale": "en", "question": "Second?", "answer": textBody("second"), "audience": "Public"})
		secondFaq := request(0, "createFaq", "POST", "/projects/zfcp/faqs", "zfce", secondInput, key())
		want(secondFaq, 201, "")
		secondID := secondFaq.body["faqId"].(string)
		secondAssign := request(0, "getFaqCategoryAssignments", "GET", "/faqs/"+secondID+"/categories", "zfce", "", nil)
		want(secondAssign, 200, "")
		want(request(0, "replaceFaqCategoryAssignments", "POST", "/faqs/"+secondID+"/categories", "zfce", jsonOf(map[string]any{"categoryIds": []string{c1}}), map[string]string{"If-Match": secondAssign.etag, "Idempotency-Key": "faq-cat-assign-000005"}), 200, "")
		uncategorizedList := request(0, "listFaqs", "GET", "/projects/zfcp/faqs?uncategorized=true", "zfcv", "", nil)
		want(uncategorizedList, 200, "")
		if len(uncategorizedList.body["items"].([]any)) != 0 {
			t.Fatal("categorized FAQ appeared as uncategorized")
		}
		byCategory := request(0, "listFaqs", "GET", "/projects/zfcp/faqs?categoryId="+c1+"&limit=1", "zfcv", "", nil)
		want(byCategory, 200, "")
		if byCategory.body["nextCursor"] == nil {
			t.Fatal("expected category-filter continuation")
		}
		cursor = byCategory.body["nextCursor"].(string)
		want(request(0, "listFaqs", "GET", "/projects/zfcp/faqs?categoryId="+c1+"&limit=1&cursor="+cursor, "zfcv", "", nil), 200, "")
		want(request(0, "listFaqs", "GET", "/projects/zfcp/faqs?uncategorized=true&limit=1&cursor="+cursor, "zfcv", "", nil), 400, "INVALID_CURSOR")
		want(request(0, "listFaqs", "GET", "/projects/zfcp/faqs?categoryId="+thirdCategory, "zfcv", "", nil), 422, "VALIDATION_FAILED")
		want(request(0, "listFaqs", "GET", "/projects/zfcp/faqs?categoryId=fct_missing", "zfcv", "", nil), 422, "VALIDATION_FAILED")
		want(request(0, "listFaqs", "GET", "/projects/zfcp/faqs?categoryId="+c1+"&uncategorized=true", "zfcv", "", nil), 422, "VALIDATION_FAILED")
		want(request(0, "listFaqs", "GET", "/projects/zfcp/faqs?uncategorized=false", "zfcv", "", nil), 422, "VALIDATION_FAILED")

		// Related Documents: same-Project readable refs only; missing, cross-Project
		// and invisible targets share one masked 422 without the documentId.
		documentRef := map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "See the guide"}}},
			map[string]any{"type": "documentRef", "id": "ref1", "attrs": map[string]any{"documentId": "zfcdoc", "blockId": "p1"}},
		}}
		draft := request(0, "getFaqWorkingCopy", "GET", base+"/draft?locale=en", "zfce", "", nil)
		want(draft, 200, "")
		save := func(answer any, docID string) liveProjectResult {
			r := request(0, "saveFaqWorkingCopy", "PUT", base+"/draft?locale=en", "zfce", jsonOf(map[string]any{"question": "How?", "answer": answer, "audience": "Public", "expectedApprovedRevision": draft.body["approvedRevision"]}), map[string]string{"If-Match": draft.etag})
			if docID != "" {
				if r.status != 422 || strings.Contains(string(r.raw), docID) {
					t.Fatalf("reference to %s was not masked: %d %s", docID, r.status, r.raw)
				}
				if r.body["code"] != "VALIDATION_FAILED" || r.body["errors"].([]any)[0].(map[string]any)["pointer"] != "/answer" {
					t.Fatalf("reference rejection shape changed: %s", r.raw)
				}
			}
			return r
		}
		want(save(documentRef, ""), 200, "")
		draft = request(0, "getFaqWorkingCopy", "GET", base+"/draft?locale=en", "zfce", "", nil)
		want(draft, 200, "")
		want(save(refBody(map[string]any{"documentId": "zfcother"}), "zfcother"), 422, "")
		want(save(refBody(map[string]any{"documentId": "zfc_missing"}), "zfc_missing"), 422, "")
		want(save(refBody(map[string]any{"documentId": "zfchidden"}), "zfchidden"), 422, "")
		saved := request(0, "getFaqWorkingCopy", "GET", base+"/draft?locale=en", "zfce", "", nil)
		want(saved, 200, "")
		revisionKey := key()
		want(request(0, "createFaqRevision", "POST", base+"/revisions?locale=en", "zfce", jsonOf(map[string]any{"expectedWorkingCopyVersion": saved.body["workingCopyVersion"], "expectedApprovedRevision": saved.body["approvedRevision"]}), revisionKey), 201, "")
		related := request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=en&revision=1", "zfce", "", nil)
		want(related, 200, "")
		if related.body["source"] != "revision" || len(related.body["items"].([]any)) != 1 {
			t.Fatal("revision related-document read differs")
		}
		// A stored draft may already contain refs that later become invisible or
		// disappear; resolution reports explicit state without leaking metadata.
		exec("UPDATE faq_working_copies SET answer=$2 WHERE faq_id=$1 AND locale='en'", faqID, jsonOf(refBody(
			map[string]any{"documentId": "zfcdoc"},
			map[string]any{"documentId": "zfc_missing"},
			map[string]any{"documentId": "zfchidden"},
		)))
		live := request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=en", "zfce", "", nil)
		want(live, 200, "")
		states := map[string]string{}
		for _, item := range live.body["items"].([]any) {
			entry := item.(map[string]any)
			docID := entry["documentId"].(string)
			states[docID] = entry["state"].(string)
			if (states[docID] == "missing" || states[docID] == "unavailable") && entry["title"] != nil {
				t.Fatalf("%s leaked a title", docID)
			}
		}
		if states["zfcdoc"] != "available" || states["zfc_missing"] != "missing" || states["zfchidden"] != "unavailable" {
			t.Fatalf("unexpected related-document states: %v", states)
		}
		if request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=en&revision=99", "zfcv", "", nil).status != 404 ||
			request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=e", "zfcv", "", nil).status != 422 ||
			request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=en&revision=0", "zfcv", "", nil).status != 422 {
			t.Fatal("related-document query validation differs")
		}
		want(request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=en", "zfcf", "", nil), 404, "NOT_FOUND")

		// Revocation is checked before idempotency replay.
		exec("DELETE FROM project_memberships WHERE project_id='zfcp' AND user_id='zfce'")
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", categoryInput, createKey), 404, "NOT_FOUND")
		want(request(0, "getFaqCategory", "GET", "/faq-categories/"+c1, "zfce", "", nil), 404, "NOT_FOUND")
		exec("INSERT INTO project_memberships VALUES('zfcp','zfce','editor')")

		// A late database failure rolls back category, events, audit and replay key.
		exec(`CREATE FUNCTION test_faq_category_fail() RETURNS trigger LANGUAGE plpgsql AS $$ /* Core trigger body */ BEGIN RAISE EXCEPTION 'injected category failure'; END $$;
 CREATE TRIGGER zz_test_faq_category_fail AFTER INSERT ON faq_categories FOR EACH ROW EXECUTE FUNCTION test_faq_category_fail();`)
		beforeCategories := scalar("SELECT count(*)::text FROM faq_categories")
		beforeEvents := scalar("SELECT count(*)::text FROM outbox_events")
		beforeAudit := scalar("SELECT count(*)::text FROM core_change_audit")
		failureKey := key()
		requestKey := failureKey["Idempotency-Key"]
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "Rollback"}), failureKey), 500, "INTERNAL_ERROR")
		if scalar("SELECT count(*)::text FROM faq_categories") != beforeCategories ||
			scalar("SELECT count(*)::text FROM outbox_events") != beforeEvents ||
			scalar("SELECT count(*)::text FROM core_change_audit") != beforeAudit ||
			scalar("SELECT count(*)::text FROM faq_requests WHERE principal_id='zfce' AND request_key=$1", requestKey) != "0" {
			t.Fatal("failed category create leaked state")
		}
		exec("DROP TRIGGER zz_test_faq_category_fail ON faq_categories; DROP FUNCTION test_faq_category_fail()")
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfce", jsonOf(map[string]any{"name": "Rollback"}), failureKey), 201, "")

		// Archive space changes only the reference resolution state; FAQ itself is
		// not archived and no duplicate content or Publication is created.
		publicationsBefore := scalar("SELECT count(*)::text FROM publications")
		exec("UPDATE spaces SET lifecycle='archived' WHERE id='zfcs'")
		archivedRef := request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=en", "zfce", "", nil)
		want(archivedRef, 200, "")
		for _, item := range archivedRef.body["items"].([]any) {
			if item.(map[string]any)["documentId"] == "zfcdoc" && item.(map[string]any)["state"] != "archived" {
				t.Fatal("archived Space reference state missing")
			}
		}
		if scalar("SELECT count(*)::text FROM publications") != publicationsBefore {
			t.Fatal("FAQ category work created a Publication")
		}
	})

	t.Run("admin_search_projection", func(t *testing.T) {
		// Actual consumers receive every category event. P5-T005 makes
		// faq_category_assignment an admin trigger (it reprojects the FAQ's
		// categoryId set), so the real engine is supplied; faq_category itself
		// stays irrelevant and the reader projection stays unaffected.
		meili, meiliErr := search.NewMeili(search.MeiliConfig{
			Endpoint: os.Getenv("DOCFABRIC_MEILISEARCH_URL"),
			APIKey:   os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY"),
		})
		if meiliErr != nil {
			t.Fatal(meiliErr)
		}
		route := worker.RouteCoreChange(func(context.Context, worker.Event) error {
			t.Error("FAQ category invoked publication builder")
			return nil
		}, worker.AdminSearchProjectionHandler(pool, meili, slog.Default()), worker.ReaderSearchProjectionHandler(pool, meili, slog.Default()))
		rows, e2 := pool.Query(ctx, "SELECT id,project_id,event_type,aggregate_id,payload FROM outbox_events WHERE project_id='zfcp' AND payload->'target'->>'kind' LIKE 'faq_category%'")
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
		rows.Close()
		if e2 = rows.Err(); e2 != nil {
			t.Fatal(e2)
		}
		if len(events) == 0 {
			t.Fatal("no FAQ category events")
		}
		kinds := map[string]bool{}
		for _, event := range events {
			var envelope struct {
				Target struct {
					Kind string `json:"kind"`
				} `json:"target"`
			}
			if e2 = json.Unmarshal(event.Payload, &envelope); e2 != nil {
				t.Fatal(e2)
			}
			kinds[envelope.Target.Kind] = true
			if e2 = route(ctx, event); e2 != nil {
				t.Fatal(e2)
			}
		}
		if !kinds["faq_category"] || !kinds["faq_category_assignment"] {
			t.Fatalf("missing category event kinds: %v", kinds)
		}
	})

	t.Run("project_archive_freeze", func(t *testing.T) {
		// Project archive freezes every category write while reads stay available.
		want(request(0, "archiveProject", "POST", "/projects/zfcp/archive", "zfca", "", key()), 200, "")
		want(request(0, "createFaqCategory", "POST", "/projects/zfcp/faq-categories", "zfca", jsonOf(map[string]any{"name": "Late"}), key()), 409, "ARCHIVED")
		want(request(0, "updateFaqCategory", "PATCH", "/faq-categories/"+c1, "zfca", jsonOf(map[string]any{"name": "Late"}), map[string]string{"If-Match": updated.etag}), 409, "ARCHIVED")
		want(request(0, "archiveFaqCategory", "POST", "/faq-categories/"+secondCategory+"/archive", "zfca", "", key()), 409, "ARCHIVED")
		want(request(0, "replaceFaqCategoryAssignments", "POST", base+"/categories", "zfca", jsonOf(map[string]any{"categoryIds": []string{c1}}), map[string]string{"If-Match": assigned.etag, "Idempotency-Key": "faq-cat-assign-000006"}), 409, "ARCHIVED")
		want(request(0, "getFaqCategory", "GET", "/faq-categories/"+c1, "zfcv", "", nil), 200, "")
		want(request(0, "getFaqCategoryAssignments", "GET", base+"/categories", "zfcv", "", nil), 200, "")
		want(request(0, "getFaqRelatedDocuments", "GET", base+"/related-documents?locale=en", "zfcv", "", nil), 200, "")
	})

	t.Log("FAQ classification invariants passed: 0..N ordinary categories, uncategorized filter, no Primary/ACL/duplicate, typed related Documents with masked states, archive freezes and transactional events")
}
