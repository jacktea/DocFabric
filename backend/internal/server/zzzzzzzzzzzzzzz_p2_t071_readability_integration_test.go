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
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

func TestP2T071ReadabilityAndPermissionMaskIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS and Meilisearch")
	}
	endpoint := os.Getenv("DOCFABRIC_MEILISEARCH_URL")
	apiKey := os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY")
	if endpoint == "" || apiKey == "" {
		t.Fatal("P2-T071 integration requires DOCFABRIC_MEILISEARCH_URL and DOCFABRIC_MEILISEARCH_API_KEY")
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
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: endpoint, APIKey: apiKey})
	if err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureAdminIndex(ctx); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}

	exec(`INSERT INTO organizations(id,name) VALUES('t71o','T71 Org'),('t71fo','T71 Foreign Org');
 INSERT INTO users(id,display_name) VALUES
  ('t71ad','Alice Admin'),
  ('t71bob','Bob Operator'),
  ('t71ed','Erin Editor'),
  ('t71for','Frank Foreign');
 INSERT INTO organization_memberships VALUES
  ('t71o','t71ad','administrator'),
  ('t71o','t71bob','editor'),
  ('t71o','t71ed','editor'),
  ('t71fo','t71for','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('t71p','t71o','T71 Project','en','t71m0'),
  ('t71fp','t71fo','T71 Foreign Project','en','t71fm0');
 INSERT INTO project_memberships VALUES
  ('t71p','t71ad','administrator'),
  ('t71p','t71bob','editor'),
  ('t71p','t71ed','editor'),
  ('t71fp','t71for','administrator');
 INSERT INTO project_versions(id,project_id,key,name,status,metadata_version) VALUES
  ('t71v1','t71p','v1.0','Release 1.0','active','t71vm1');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
  ('t71sp_pub','t71p','Public Guides','inherit'),
  ('t71sp_priv','t71p','Restricted Space','restricted'),
  ('t71sp_for','t71fp','Foreign Space','inherit');`)

	tokens := map[string]string{}
	for _, u := range []string{"t71ad", "t71bob", "t71ed", "t71for"} {
		token := "t71-tok-" + u + strings.Repeat("x", 32)
		tokens[u] = token
		sum := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`, hex.EncodeToString(sum[:]), u)
	}

	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorageAndSearch(pool, store, engine)))
	defer srv.Close()

	type t71Result struct {
		status int
		etag   string
		body   map[string]any
		raw    string
	}
	req := func(method, path, user string, body any, headers map[string]string) t71Result {
		t.Helper()
		var encoded []byte
		if body != nil {
			encoded, _ = json.Marshal(body)
		}
		r, e := http.NewRequest(method, srv.URL+"/api/v1"+path, bytes.NewReader(encoded))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			r.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			r.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		resp, e := http.DefaultClient.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer func() { _ = resp.Body.Close() }()
		raw, _ := io.ReadAll(resp.Body)
		parsed := map[string]any{}
		_ = json.Unmarshal(raw, &parsed)
		return t71Result{status: resp.StatusCode, etag: resp.Header.Get("ETag"), body: parsed, raw: string(raw)}
	}

	// Seed documents, FAQ, API, Snippet, Site, Build, Deactivation, Audience risk, Editorial decisions.
	link := func(href string) map[string]any {
		return map[string]any{"type": "text", "text": href, "marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": href}}}}
	}
	sourceBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "t71-h1",
				"attrs":   map[string]any{"level": float64(2)},
				"content": []any{map[string]any{"type": "text", "text": "部署说明"}},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "t71-p-unapproved",
				"content": []any{map[string]any{"type": "text", "text": "参见未批准目标文档"}, map[string]any{"type": "text", "text": "详情", "marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "t71-occ-1", "documentId": "t71doc_unapproved"}}}}},
			},
			map[string]any{
				"type":  "documentRef",
				"id":    "t71-ref-secret",
				"attrs": map[string]any{"documentId": "t71doc_secret"},
			},
			map[string]any{
				"type":  "documentRef",
				"id":    "t71-ref-foreign",
				"attrs": map[string]any{"documentId": "t71doc_foreign"},
			},
			map[string]any{
				"type":  "documentRef",
				"id":    "t71-ref-missing",
				"attrs": map[string]any{"documentId": "t71doc_missing"},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "t71-p-inline-secret",
				"content": []any{map[string]any{"type": "text", "text": "绝密入口"}, map[string]any{"type": "text", "text": "Secret Anchor", "marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "t71-occ-secret", "documentId": "t71doc_secret"}}}}},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "t71-p-ext",
				"content": []any{link("https://example.com/t71")},
			},
			map[string]any{
				"type":  "snippetRef",
				"id":    "t71-snip-block",
				"attrs": map[string]any{"snippetId": "t71snip1", "revision": float64(1)},
			},
		},
	}
	simpleBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{"type": "paragraph", "id": "t71-simple-p", "content": []any{map[string]any{"type": "text", "text": "Simple body"}}}},
	}
	srcJSON, _ := json.Marshal(sourceBody)
	simpleJSON, _ := json.Marshal(simpleBody)

	exec(`INSERT INTO snippets(id,project_id,name) VALUES('t71snip1','t71p','Security Disclaimer');
 INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by)
  VALUES('t71snip1',1,'en','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"t71-sn-p","content":[{"type":"text","text":"Disclaimer"}]}]}'::jsonb,clock_timestamp(),'t71ad');
 INSERT INTO documents(id,project_id,space_id,metadata_version,permission_mode) VALUES
  ('t71doc_src','t71p','t71sp_pub','dm1','inherit'),
  ('t71doc_unapproved','t71p','t71sp_pub','dm2','inherit'),
  ('t71doc_secret','t71p','t71sp_priv','dm3','custom'),
  ('t71doc_foreign','t71fp','t71sp_for','dm4','inherit');
 INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
  ('t71doc_src','en','draft'),
  ('t71doc_unapproved','en','draft'),
  ('t71doc_secret','en','draft'),
  ('t71doc_foreign','en','draft');`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
  ('t71doc_src','en','wc1','Source Deployment Guide','Customer','["t71v1"]',$1),
  ('t71doc_unapproved','en','wc2','Unapproved Reference Guide','Public','["t71v1"]',$2),
  ('t71doc_secret','en','wc3','Classified Secret Title','Internal','[]',$2),
  ('t71doc_foreign','en','wc4','Foreign Secret Title','Public','[]',$2)`,
		string(srcJSON), string(simpleJSON))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
  ('t71doc_src','en',1,'wc1','Source Deployment Guide','Customer','["t71v1"]',$1),
  ('t71doc_secret','en',1,'wc3','Classified Secret Title','Internal','[]',$2),
  ('t71doc_foreign','en',1,'wc4','Foreign Secret Title','Public','[]',$2)`,
		string(srcJSON), string(simpleJSON))
	exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('t71doc_secret','t71doc_foreign') AND locale='en';
 INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id)
  VALUES('t71ed1','t71doc_src','en',1,'submit',1,'t71bob');
 INSERT INTO faq_categories(id,project_id,name,lifecycle,metadata_version)
  VALUES('t71fct1','t71p','Billing FAQ','active','fcm1');
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('t71faq1','t71p','fm1');
 INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES('t71faq1','en','draft');
 INSERT INTO faq_category_assignments(faq_id,category_id) VALUES('t71faq1','t71fct1');`)
	exec(`INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,applicable_product_version_ids,answer)
  VALUES('t71faq1','en','fwc1','How does billing work?','Public','["t71v1"]',$1)`,
		string(simpleJSON))
	exec(`INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,applicable_product_version_ids,answer)
  VALUES('t71faq1','en',1,'fwc1','How does billing work?','Public','["t71v1"]',$1)`,
		string(simpleJSON))
	exec(`INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id)
  VALUES('t71fed1','t71faq1','en',1,'submit',1,'t71bob');
 INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,applicable_product_version_ids,metadata_version)
  VALUES('t71api1','t71p','orders-api','Orders API','Order endpoints','active','["t71v1"]','am1');`)

	// 1. Check DocumentHealth strict permission mask for Erin Editor (who cannot read t71doc_secret or t71doc_foreign).
	t.Run("document_health_strict_permission_mask", func(t *testing.T) {
		health := req("GET", "/documents/t71doc_src/health", "t71ed", nil, nil)
		if health.status != 200 {
			t.Fatalf("health status=%d body=%s", health.status, health.raw)
		}
		for _, forbidden := range []string{"Classified Secret Title", "Foreign Secret Title"} {
			if strings.Contains(health.raw, forbidden) {
				t.Fatalf("unauthorized title %q leaked in health response: %s", forbidden, health.raw)
			}
		}
		contexts := health.body["contexts"].([]any)
		wc := contexts[0].(map[string]any)
		issues := wc["issues"].([]any)
		var unapprovedIssue, secretIssue, foreignIssue, missingIssue map[string]any
		for _, raw := range issues {
			item := raw.(map[string]any)
			switch item["targetId"] {
			case "t71doc_unapproved":
				unapprovedIssue = item
			case "t71doc_secret":
				if item["pointer"] == "/content/2" {
					secretIssue = item
				}
			case "t71doc_foreign":
				foreignIssue = item
			case "t71doc_missing":
				missingIssue = item
			}
		}
		if unapprovedIssue == nil || unapprovedIssue["targetTitle"] != "Unapproved Reference Guide" || unapprovedIssue["sourceTitle"] != "Source Deployment Guide" {
			t.Fatalf("expected readable targetTitle/sourceTitle on unapproved issue, got %#v", unapprovedIssue)
		}
		if ex, _ := unapprovedIssue["blockExcerpt"].(string); !strings.Contains(ex, "参见未批准目标文档") {
			t.Fatalf("expected readable blockExcerpt on unapproved issue, got %#v", unapprovedIssue["blockExcerpt"])
		}
		for name, masked := range map[string]map[string]any{
			"secret":  secretIssue,
			"foreign": foreignIssue,
			"missing": missingIssue,
		} {
			if masked == nil {
				t.Fatalf("missing %s issue in %s", name, health.raw)
			}
			if masked["reason"] != "target_unavailable" {
				t.Fatalf("%s reason=%v, want target_unavailable", name, masked["reason"])
			}
			if masked["targetTitle"] != nil {
				t.Fatalf("%s targetTitle must be null, got %#v", name, masked["targetTitle"])
			}
			if masked["blockExcerpt"] != nil {
				t.Fatalf("%s blockExcerpt must be null, got %#v", name, masked["blockExcerpt"])
			}
		}
	})

	// 2. Check PublicationReferenceDiagnostic strict permission mask.
	t.Run("publication_reference_diagnostics_mask", func(t *testing.T) {
		siteRes := req("POST", "/projects/t71p/sites", "t71ad", map[string]any{
			"name": "T71 Diagnostics Site", "template": "help-center", "ownerUserId": "t71ed",
		}, map[string]string{"Idempotency-Key": "t71-site-diag-idemp-0001"})
		if siteRes.status != 201 {
			t.Fatalf("create site=%d %s", siteRes.status, siteRes.raw)
		}
		siteID := siteRes.body["siteId"].(string)
		srcGet := req("GET", "/sites/"+siteID+"/sources", "t71ad", nil, nil)
		srcPut := req("PUT", "/sites/"+siteID+"/sources", "t71ad", map[string]any{
			"sources": []map[string]any{{"kind": "space", "label": "Public", "spaceId": "t71sp_pub", "collectionId": nil}},
		}, map[string]string{"If-Match": srcGet.etag})
		if srcPut.status != 200 {
			t.Fatalf("put sources=%d %s", srcPut.status, srcPut.raw)
		}
		// Approve t71doc_src & confirm public risk so reference diagnostics fire.
		exec(`UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='t71doc_src' AND locale='en'`)
		confirm := req("POST", "/sites/"+siteID+"/audience-risk", "t71ad", map[string]any{
			"covered": []map[string]any{{"documentId": "t71doc_src", "audience": "Customer"}},
		}, map[string]string{"Idempotency-Key": "t71-risk-confirm-idemp-01"})
		if confirm.status != 201 {
			t.Fatalf("confirm risk=%d %s", confirm.status, confirm.raw)
		}
		// Erin (site owner, no access to t71sp_priv/t71doc_secret) creates a
		// preview. P3-T033 no longer blocks generation on document references;
		// the frozen diagnostics ride on the preview's snapshot detail.
		diagResp := req("POST", "/sites/"+siteID+"/previews", "t71ed", map[string]any{}, map[string]string{"Idempotency-Key": "t71-prev-diag-idemp-0001"})
		if diagResp.status != 201 {
			t.Fatalf("expected 201 preview, got %d %s", diagResp.status, diagResp.raw)
		}
		if strings.Contains(diagResp.raw, "Classified Secret Title") || strings.Contains(diagResp.raw, "Foreign Secret Title") {
			t.Fatalf("unauthorized target title leaked in publication diagnostics: %s", diagResp.raw)
		}
		snapshot, _ := diagResp.body["snapshot"].(map[string]any)
		diags, _ := snapshot["referenceDiagnostics"].([]any)
		if len(diags) == 0 {
			t.Fatalf("expected referenceDiagnostics items")
		}
		sawReadable, sawMasked := false, false
		for _, raw := range diags {
			item := raw.(map[string]any)
			if item["sourceTitle"] != "Source Deployment Guide" {
				t.Fatalf("expected sourceTitle, got %#v", item)
			}
			if item["reason"] == "target_unavailable" {
				sawMasked = true
				if _, hasTargetID := item["targetDocumentId"]; hasTargetID {
					t.Fatalf("masked diagnostic must omit targetDocumentId: %#v", item)
				}
				if item["targetTitle"] != nil || item["blockExcerpt"] != nil {
					t.Fatalf("masked diagnostic must keep targetTitle and blockExcerpt null: %#v", item)
				}
			} else if item["targetDocumentId"] == "t71doc_unapproved" {
				sawReadable = true
				if item["targetTitle"] != "Unapproved Reference Guide" {
					t.Fatalf("expected readable targetTitle, got %#v", item)
				}
				if ex, _ := item["blockExcerpt"].(string); !strings.Contains(ex, "参见未批准目标文档") {
					t.Fatalf("expected blockExcerpt, got %#v", item["blockExcerpt"])
				}
			}
		}
		if !sawReadable || !sawMasked {
			t.Fatalf("expected both readable and masked diagnostics, got %s", diagResp.raw)
		}
	})

	// 3. Check SnippetReferences documentTitle & blockExcerpt (with permission filtering).
	t.Run("snippet_references_readability", func(t *testing.T) {
		refs := req("GET", "/snippets/t71snip1/references", "t71ed", nil, nil)
		if refs.status != 200 {
			t.Fatalf("snippet refs status=%d %s", refs.status, refs.raw)
		}
		items := refs.body["items"].([]any)
		if len(items) == 0 {
			t.Fatalf("expected snippet reference items")
		}
		first := items[0].(map[string]any)
		if first["documentTitle"] != "Source Deployment Guide" {
			t.Fatalf("expected documentTitle, got %#v", first)
		}
		if first["blockExcerpt"] != "章节「部署说明」" {
			t.Fatalf("expected heading context blockExcerpt, got %#v", first["blockExcerpt"])
		}
	})

	// 4. Check Site, Deactivation, AudienceRisk, PublicationBuild, EditorialDecision display names + removed member fallback.
	t.Run("member_display_names_and_removed_fallback", func(t *testing.T) {
		siteRes := req("POST", "/projects/t71p/sites", "t71ad", map[string]any{
			"name": "T71 Bob Site", "template": "blank", "ownerUserId": "t71bob",
		}, map[string]string{"Idempotency-Key": "t71-site-bob-idemp-0001"})
		if siteRes.status != 201 {
			t.Fatalf("create bob site=%d %s", siteRes.status, siteRes.raw)
		}
		if siteRes.body["ownerDisplayName"] != "Bob Operator" {
			t.Fatalf("ownerDisplayName=%v, want Bob Operator", siteRes.body["ownerDisplayName"])
		}
		siteID := siteRes.body["siteId"].(string)

		// Bob creates a publication (via Admin) and build, confirms risk (by Admin), and deactivates site (by Bob).
		pub := req("POST", "/sites/"+siteID+"/publications", "t71ad", map[string]any{}, map[string]string{"Idempotency-Key": "t71-pub-bob-idemp-00001"})
		if pub.status != 201 {
			t.Fatalf("create pub=%d %s", pub.status, pub.raw)
		}
		pubID := pub.body["publicationId"].(string)
		bld := req("POST", "/sites/"+siteID+"/publications/"+pubID+"/builds", "t71bob", map[string]any{"retryOf": nil}, map[string]string{"Idempotency-Key": "t71-bld-bob-idemp-00001"})
		if bld.status != 201 {
			t.Fatalf("create build=%d %s", bld.status, bld.raw)
		}
		if bld.body["createdByDisplayName"] != "Bob Operator" {
			t.Fatalf("createdByDisplayName=%v", bld.body["createdByDisplayName"])
		}
		buildID := bld.body["buildId"].(string)

		// Deactivate by Bob
		deact := req("POST", "/sites/"+siteID+"/deactivate", "t71bob", map[string]any{"confirmed": true, "reason": "test"}, map[string]string{"Idempotency-Key": "t71-deact-bob-idemp-001"})
		if deact.status != 201 {
			t.Fatalf("deactivate=%d %s", deact.status, deact.raw)
		}
		if deact.body["deactivatedByDisplayName"] != "Bob Operator" {
			t.Fatalf("deactivatedByDisplayName=%v", deact.body["deactivatedByDisplayName"])
		}

		// Check EditorialDecision before removal
		docEd := req("GET", "/documents/t71doc_src/editorial?locale=en", "t71ad", nil, nil)
		if docEd.status != 200 {
			t.Fatalf("doc editorial=%d %s", docEd.status, docEd.raw)
		}
		if dec := docEd.body["decisions"].([]any)[0].(map[string]any); dec["actorDisplayName"] != "Bob Operator" {
			t.Fatalf("doc decision actorDisplayName=%v", dec["actorDisplayName"])
		}
		faqEd := req("GET", "/faqs/t71faq1/editorial?locale=en", "t71ad", nil, nil)
		if faqEd.status != 200 {
			t.Fatalf("faq editorial=%d %s", faqEd.status, faqEd.raw)
		}
		if dec := faqEd.body["decisions"].([]any)[0].(map[string]any); dec["actorDisplayName"] != "Bob Operator" {
			t.Fatalf("faq decision actorDisplayName=%v", dec["actorDisplayName"])
		}

		// Remove Bob from the organization!
		del := req("DELETE", "/organizations/t71o/members/t71bob", "t71ad", nil, nil)
		if del.status != 204 {
			t.Fatalf("remove org member=%d %s", del.status, del.raw)
		}

		// Verify all read models now explicitly fall back to "已移除成员" while retaining IDs.
		siteAfter := req("GET", "/sites/"+siteID, "t71ad", nil, nil)
		if siteAfter.body["ownerUserId"] != "t71bob" || siteAfter.body["ownerDisplayName"] != "已移除成员" {
			t.Fatalf("after removal site=%s", siteAfter.raw)
		}
		bldAfter := req("GET", "/sites/"+siteID+"/builds/"+buildID, "t71ad", nil, nil)
		if bldAfter.body["createdByUserId"] != "t71bob" || bldAfter.body["createdByDisplayName"] != "已移除成员" {
			t.Fatalf("after removal build=%s", bldAfter.raw)
		}
		deactAfter := req("POST", "/sites/"+siteID+"/deactivate", "t71ad", map[string]any{"confirmed": true, "reason": "test"}, map[string]string{"Idempotency-Key": "t71-deact-after-idemp-1"})
		if deactAfter.status != 200 || deactAfter.body["deactivatedByDisplayName"] != "已移除成员" {
			t.Fatalf("after removal deactivation=%d %s", deactAfter.status, deactAfter.raw)
		}
		docEdAfter := req("GET", "/documents/t71doc_src/editorial?locale=en", "t71ad", nil, nil)
		if dec := docEdAfter.body["decisions"].([]any)[0].(map[string]any); dec["actorDisplayName"] != "已移除成员" {
			t.Fatalf("after removal doc decision=%s", docEdAfter.raw)
		}
		faqEdAfter := req("GET", "/faqs/t71faq1/editorial?locale=en", "t71ad", nil, nil)
		if dec := faqEdAfter.body["decisions"].([]any)[0].(map[string]any); dec["actorDisplayName"] != "已移除成员" {
			t.Fatalf("after removal faq decision=%s", faqEdAfter.raw)
		}

		// Also verify AudienceRisk confirmedByDisplayName with a removed confirmer.
		exec(`INSERT INTO users(id,display_name) VALUES('t71gone','Gone Admin')`)
		exec(`INSERT INTO site_audience_confirmations(id,site_id,project_id,covered,confirmed_by,metadata_version)
		 VALUES('t71sac1',$1,'t71p','[{"documentId":"t71doc_src","audience":"Customer"}]'::jsonb,'t71gone','sacm1')
		 ON CONFLICT(site_id) DO UPDATE SET confirmed_by='t71gone'`, siteID)
		riskAfter := req("GET", "/sites/"+siteID+"/audience-risk", "t71ad", nil, nil)
		if riskAfter.status != 200 {
			t.Fatalf("risk=%d %s", riskAfter.status, riskAfter.raw)
		}
		conf := riskAfter.body["confirmation"].(map[string]any)
		if conf["confirmedByUserId"] != "t71gone" || conf["confirmedByDisplayName"] != "已移除成员" {
			t.Fatalf("expected removed member fallback on audience risk confirmation, got %s", riskAfter.raw)
		}
	})

	// 5. Check AdminSearchHit hydration (spaceName, apiDefinitionName, faqCategoryNames, applicableProductVersionKeys) & permission mask.
	t.Run("admin_search_hydration_and_mask", func(t *testing.T) {
		if _, _, e := search.ReconcileProject(ctx, pool, engine, "t71p"); e != nil {
			t.Fatal(e)
		}
		res := req("GET", "/projects/t71p/search?limit=50", "t71ad", nil, nil)
		if res.status != 200 {
			t.Fatalf("admin search=%d %s", res.status, res.raw)
		}
		items := res.body["items"].([]any)
		var docHit, faqHit, apiHit map[string]any
		for _, raw := range items {
			h := raw.(map[string]any)
			switch h["kind"] {
			case "document":
				if h["documentId"] == "t71doc_src" {
					docHit = h
				}
			case "faq":
				if h["faqId"] == "t71faq1" {
					faqHit = h
				}
			case "api_contract":
				if h["apiDefinitionId"] == "t71api1" {
					apiHit = h
				}
			}
		}
		if docHit == nil || docHit["spaceName"] != "Public Guides" {
			t.Fatalf("expected docHit.spaceName='Public Guides', got %#v", docHit)
		}
		if keys, _ := docHit["applicableProductVersionKeys"].([]any); len(keys) != 1 || keys[0] != "v1.0" {
			t.Fatalf("expected docHit.applicableProductVersionKeys=['v1.0'], got %#v", docHit["applicableProductVersionKeys"])
		}
		if faqHit == nil {
			t.Fatalf("missing faqHit in %s", res.raw)
		}
		if cats, _ := faqHit["faqCategoryNames"].([]any); len(cats) != 1 || cats[0] != "Billing FAQ" {
			t.Fatalf("expected faqHit.faqCategoryNames=['Billing FAQ'], got %#v", faqHit["faqCategoryNames"])
		}
		if apiHit == nil || apiHit["apiDefinitionName"] != "Orders API" {
			t.Fatalf("expected apiHit.apiDefinitionName='Orders API', got %#v", apiHit)
		}

		// Erin (no access to t71sp_priv) must not see t71doc_secret or its spaceName in search results.
		erinRes := req("GET", "/projects/t71p/search?q=Classified", "t71ed", nil, nil)
		if erinRes.status != 200 {
			t.Fatalf("erin search=%d %s", erinRes.status, erinRes.raw)
		}
		if strings.Contains(erinRes.raw, "Classified Secret Title") || strings.Contains(erinRes.raw, "Restricted Space") {
			t.Fatalf("unauthorized document/space leaked in admin search: %s", erinRes.raw)
		}
	})
}
