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

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestDocumentAuthoringIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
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

	exec(`INSERT INTO organizations(id,name) VALUES('dao','Authoring Org'),('dafo','Foreign Authoring Org');
 INSERT INTO users(id,display_name) VALUES
  ('daa','Author Admin'),('dae','Author Editor'),('dar','Author Reviewer'),('dav','Author Viewer'),
  ('dadoconly','Doc Only Editor'),('daorg','Org Admin Only'),('daf','Foreign Admin');
 INSERT INTO organization_memberships VALUES
  ('dao','daa','administrator'),('dao','dae','editor'),('dao','dar','reviewer'),('dao','dav','viewer'),
  ('dao','dadoconly','viewer'),('dao','daorg','administrator'),('dafo','daf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('dap','dao','Authoring Project','en','dapm1'),
  ('dapa','dao','Archived Authoring Project','en','dapm2'),
  ('dafp','dafo','Foreign Authoring Project','en','dapm3');
 INSERT INTO project_versions(id,project_id,key,name) VALUES
  ('dav1','dap','v1.0','v1.0'),('dav2','dap','v2.0','v2.0'),('davf','dafp','vf','vf');
 UPDATE projects SET default_product_version_id='dav1' WHERE id='dap';
 INSERT INTO project_memberships VALUES
  ('dap','daa','administrator'),('dap','dae','editor'),('dap','dar','reviewer'),('dap','dav','viewer'),
  ('dap','dadoconly','viewer'),('dapa','daa','administrator'),('dafp','daf','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale) VALUES
  ('das','dap','Main Space','en'),
  ('das2','dap','Target Space','zh-CN'),
  ('dasr','dap','Restricted Space','en'),
  ('dasa','dapa','Archive Space','en'),
  ('dasf','dafp','Foreign Space','en');
 UPDATE spaces SET permission_mode='restricted' WHERE id='dasr';`)

	tokens := map[string]string{}
	for _, u := range []string{"daa", "dae", "dar", "dav", "dadoconly", "daorg", "daf"} {
		token := "doc-authoring-token-" + u + strings.Repeat("x", 32)
		tokens[u] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), u)
	}

	active := httptest.NewServer(NewRouter(pool, core.New(pool).WithInlineDocumentLinks(true)))
	defer func() { active.Close() }()
	client := &http.Client{Timeout: 15 * time.Second}

	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var payload string
		switch v := body.(type) {
		case nil:
		case string:
			payload = v
		default:
			b, e := json.Marshal(v)
			if e != nil {
				t.Fatal(e)
			}
			payload = string(b)
		}
		req, e := http.NewRequest(method, active.URL+"/api/v1"+path, strings.NewReader(payload))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if payload != "" {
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
		var decoded map[string]any
		if res.StatusCode != 204 && res.StatusCode != 501 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("status %d invalid json: %s", res.StatusCode, data)
			}
			if res.Header.Get("Cache-Control") != "no-store" {
				t.Fatalf("missing no-store on %s %s", method, path)
			}
		} else if res.StatusCode == 204 && res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("missing no-store on 204 %s %s", method, path)
		}

		route := strings.Split(path, "?")[0]
		operation := ""
		switch {
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/duplicate"):
			operation = "duplicateDocument"
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/variants"):
			operation = "createDocumentVariant"
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/draft"):
			if method == "GET" {
				operation = "getWorkingCopy"
			} else {
				operation = "saveWorkingCopy"
			}
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/revisions"):
			operation = "createRevision"
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/editorial"):
			if method == "GET" {
				operation = "getEditorial"
			} else {
				operation = "applyEditorialAction"
			}
		case strings.HasPrefix(route, "/documents/"):
			operation = "getDocument"
		case strings.HasPrefix(route, "/spaces/") && strings.HasSuffix(route, "/folders"):
			operation = "createSpaceFolder"
		case strings.HasPrefix(route, "/spaces/") && strings.HasSuffix(route, "/tree"):
			operation = "getSpaceTree"
		case strings.HasPrefix(route, "/spaces/") && strings.HasSuffix(route, "/documents"):
			operation = "createDocument"
		case strings.HasPrefix(route, "/spaces/") && strings.HasSuffix(route, "/archive"):
			operation = "archiveSpace"
		case strings.HasPrefix(route, "/projects/") && strings.HasSuffix(route, "/archive"):
			operation = "archiveProject"
		case strings.HasPrefix(route, "/projects/") && strings.HasSuffix(route, "/snippets"):
			operation = "createSnippet"
		case strings.HasPrefix(route, "/snippets/") && strings.HasSuffix(route, "/draft"):
			if method == "GET" {
				operation = "getSnippetDraft"
			} else {
				operation = "saveSnippetDraft"
			}
		case strings.HasPrefix(route, "/snippets/") && strings.HasSuffix(route, "/revisions"):
			operation = "createSnippetRevision"
		case strings.HasPrefix(route, "/snippets/") && strings.HasSuffix(route, "/approve"):
			operation = "approveSnippetRevision"
		case strings.HasPrefix(route, "/snippets/"):
			operation = "getSnippet"
		}
		if res.StatusCode < 500 && operation != "" {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": res.Header.Get("Cache-Control")}
			if res.StatusCode == 204 {
				h = map[string]string{"cache-control": res.Header.Get("Cache-Control")}
			}
			for _, k := range []string{"ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			var bodyVal any = decoded
			if res.StatusCode == 204 {
				bodyVal = nil
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": bodyVal}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: data, etag: res.Header.Get("ETag")}
	}

	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d/%s, got %d: %s", status, code, r.status, r.raw)
		}
	}

	keySeq := 0
	nextKey := func() string {
		keySeq++
		return fmt.Sprintf("da-idem-key-%06d", keySeq)
	}

	kdocText := func(blockID, text string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{
					"type":    "paragraph",
					"id":      blockID,
					"content": []any{map[string]any{"type": "text", "text": text}},
				},
			},
		}
	}

	t.Run("duplicate_same_space_cross_space_positioning_and_slugs", func(t *testing.T) {
		folder := request("POST", "/spaces/das/folders", "dae", map[string]any{"name": "Guide Folder"}, map[string]string{"Idempotency-Key": nextKey()})
		want(folder, 201, "")
		folderID := folder.body["nodeId"].(string)

		d1 := request("POST", "/spaces/das/documents", "dae", map[string]any{
			"locale":      "en",
			"title":       "Quickstart Guide",
			"audience":    "Customer",
			"ownerUserId": "dae",
			"body":        kdocText("qs_p1", "Quickstart EN"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(d1, 201, "")
		d1ID := d1.body["documentId"].(string)

		d2 := request("POST", "/spaces/das/documents", "dae", map[string]any{
			"locale":   "en",
			"title":    "After Guide",
			"audience": "Public",
			"body":     kdocText("af_p1", "After"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(d2, 201, "")
		d2ID := d2.body["documentId"].(string)

		// Add second locale and approve revision 1 for en so we verify duplicate reads WorkingCopy.
		want(request("POST", "/documents/"+d1ID+"/variants", "dae", map[string]any{
			"locale":                      "zh-CN",
			"title":                       "快速上手",
			"audience":                    "Internal",
			"applicableProductVersionIds": []string{"dav2"},
			"body":                        kdocText("qs_zh_1", "快速上手正文"),
		}, map[string]string{"Idempotency-Key": nextKey()}), 201, "")

		// Same-space duplicate with empty JSON {} defaults to sibling immediately after d1, all locales, copyGovernanceOwner=false.
		dup1 := request("POST", "/documents/"+d1ID+"/duplicate", "dae", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()})
		want(dup1, 201, "")
		dup1ID := dup1.body["documentId"].(string)
		if !strings.HasPrefix(dup1ID, "d_") || dup1ID == d1ID {
			t.Fatalf("expected fresh d_ ID, got %q", dup1ID)
		}
		if dup1.body["spaceId"] != "das" || dup1.body["slug"] != "quickstart-guide-2" {
			t.Fatalf("unexpected space/slug on dup1: %v / %v", dup1.body["spaceId"], dup1.body["slug"])
		}
		if dup1.body["ownerUserId"] != nil {
			t.Fatalf("expected ownerUserId null when copyGovernanceOwner omitted, got %v", dup1.body["ownerUserId"])
		}
		if dup1.body["parentNodeId"] != nil || dup1.body["position"] != float64(3) {
			t.Fatalf("expected dup1 placed immediately after d1 (pos 3), got parent=%v pos=%v", dup1.body["parentNodeId"], dup1.body["position"])
		}
		variants := dup1.body["variants"].([]any)
		if len(variants) != 2 {
			t.Fatalf("expected 2 variants cloned, got %d", len(variants))
		}
		if variants[0].(map[string]any)["title"] != "Quickstart Guide（副本）" || variants[1].(map[string]any)["title"] != "快速上手（副本）" {
			t.Fatalf("unexpected cloned titles: %v", variants)
		}
		// d2 should have shifted from position 3 to 4.
		tree := request("GET", "/spaces/das/tree", "dae", nil, nil)
		want(tree, 200, "")
		posByID := map[string]int{}
		for _, item := range tree.body["nodes"].([]any) {
			n := item.(map[string]any)
			posByID[n["nodeId"].(string)] = int(n["position"].(float64))
		}
		if posByID[folderID] != 1 || posByID[d1ID] != 2 || posByID[dup1ID] != 3 || posByID[d2ID] != 4 {
			t.Fatalf("unexpected sibling positions after same-space duplicate: %v", posByID)
		}

		// Second duplicate gets -3 slug and position 3.
		dup2 := request("POST", "/documents/"+d1ID+"/duplicate", "dae", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()})
		want(dup2, 201, "")
		if dup2.body["slug"] != "quickstart-guide-3" || dup2.body["position"] != float64(3) {
			t.Fatalf("unexpected second duplicate slug/pos: %v / %v", dup2.body["slug"], dup2.body["position"])
		}

		// Duplicate into folder with explicit position, title override, and copyGovernanceOwner=true.
		dupInFolder := request("POST", "/documents/"+d1ID+"/duplicate", "dae", map[string]any{
			"parentNodeId":        folderID,
			"position":            1,
			"title":               "Custom Nested Copy",
			"copyGovernanceOwner": true,
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(dupInFolder, 201, "")
		if dupInFolder.body["parentNodeId"] != folderID || dupInFolder.body["position"] != float64(1) || dupInFolder.body["ownerUserId"] != "dae" || dupInFolder.body["slug"] != "custom-nested-copy" {
			t.Fatalf("unexpected folder duplicate metadata: %s", dupInFolder.raw)
		}

		// Cross-space duplicate into das2 defaults to root end and preserves slug when unique.
		cross1 := request("POST", "/documents/"+d1ID+"/duplicate", "dae", map[string]any{
			"targetSpaceId": "das2",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(cross1, 201, "")
		if cross1.body["spaceId"] != "das2" || cross1.body["parentNodeId"] != nil || cross1.body["position"] != float64(1) || cross1.body["slug"] != "quickstart-guide" {
			t.Fatalf("unexpected cross-space duplicate 1: %s", cross1.raw)
		}
		cross2 := request("POST", "/documents/"+d1ID+"/duplicate", "dae", map[string]any{
			"targetSpaceId": "das2",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(cross2, 201, "")
		if cross2.body["position"] != float64(2) || cross2.body["slug"] != "quickstart-guide-2" {
			t.Fatalf("unexpected cross-space duplicate 2: %s", cross2.raw)
		}

		// Archived source Space -> active target Space is allowed.
		exec(`INSERT INTO spaces(id,project_id,name,default_locale) VALUES('das_src_arch','dap','Archived Source','en')`)
		srcInArch := request("POST", "/spaces/das_src_arch/documents", "daa", map[string]any{
			"locale":   "en",
			"title":    "Source Before Archive",
			"audience": "Public",
			"body":     kdocText("sa_1", "archived source body"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(srcInArch, 201, "")
		want(request("POST", "/spaces/das_src_arch/archive", "daa", nil, map[string]string{"Idempotency-Key": nextKey()}), 200, "")
		crossFromArch := request("POST", "/documents/"+srcInArch.body["documentId"].(string)+"/duplicate", "daa", map[string]any{
			"targetSpaceId": "das2",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(crossFromArch, 201, "")
		if crossFromArch.body["spaceId"] != "das2" {
			t.Fatalf("expected copy into active targetSpaceId from archived source, got %s", crossFromArch.raw)
		}
	})

	t.Run("duplicate_kdoc_remapping_locale_mode_and_zero_inheritance", func(t *testing.T) {
		extDoc := request("POST", "/spaces/das/documents", "daa", map[string]any{
			"locale":   "en",
			"title":    "External Target",
			"audience": "Public",
			"body":     kdocText("ext_b1", "External"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(extDoc, 201, "")
		extDocID := extDoc.body["documentId"].(string)

		srcDoc := request("POST", "/spaces/das/documents", "daa", map[string]any{
			"locale":      "en",
			"title":       "Rich Source",
			"audience":    "Customer",
			"ownerUserId": "daa",
			"body":        kdocText("init_1", "init"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(srcDoc, 201, "")
		srcID := srcDoc.body["documentId"].(string)

		richENBody := map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{"type": "heading", "id": "h_src_top", "attrs": map[string]any{"level": 1}, "content": []any{map[string]any{"type": "text", "text": "Top"}}},
				map[string]any{
					"type": "paragraph",
					"id":   "p_src_anchor",
					"content": []any{
						map[string]any{"type": "text", "text": "TopLink", "marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": "#h_src_top"}}}},
						map[string]any{"type": "text", "text": "Split", "marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ_s1", "documentId": srcID, "blockId": "call_p"}}}},
						map[string]any{"type": "text", "text": "Self", "marks": []any{map[string]any{"type": "bold"}, map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ_s1", "documentId": srcID, "blockId": "call_p"}}}},
						map[string]any{"type": "text", "text": "Ext", "marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ_e1", "documentId": extDocID, "blockId": "ext_b1"}}}},
					},
				},
				map[string]any{
					"type": "callout", "id": "call_src", "attrs": map[string]any{"kind": "info"},
					"content": []any{map[string]any{"type": "paragraph", "id": "call_p", "content": []any{map[string]any{"type": "text", "text": "Tip"}}}},
				},
				map[string]any{
					"type": "documentRef", "id": "dref_self_src", "attrs": map[string]any{"documentId": srcID, "blockId": "call_p"},
				},
				map[string]any{
					"type": "documentRef", "id": "dref_ext_src", "attrs": map[string]any{"documentId": extDocID, "blockId": "ext_b1"},
				},
			},
		}
		draftEN := request("GET", "/documents/"+srcID+"/draft?locale=en", "daa", nil, nil)
		want(draftEN, 200, "")
		savedEN := request("PUT", "/documents/"+srcID+"/draft?locale=en", "daa", map[string]any{
			"expectedApprovedRevision":    nil,
			"title":                       "Rich Source Updated",
			"audience":                    "Internal",
			"applicableProductVersionIds": []string{"dav1"},
			"body":                        richENBody,
		}, map[string]string{"If-Match": draftEN.etag})
		want(savedEN, 200, "")

		// Freeze & approve rev 1, then save newer working copy so we verify WorkingCopy is cloned.
		rev1 := request("POST", "/documents/"+srcID+"/revisions?locale=en", "daa", map[string]any{
			"expectedApprovedRevision":   nil,
			"expectedWorkingCopyVersion": savedEN.body["workingCopyVersion"],
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(rev1, 201, "")
		ed0 := request("GET", "/documents/"+srcID+"/editorial?locale=en", "daa", nil, nil)
		want(ed0, 200, "")
		edSub := request("POST", "/documents/"+srcID+"/editorial?locale=en", "daa", map[string]any{
			"action": "submit", "revision": 1, "expectedApprovedRevision": nil,
		}, map[string]string{"If-Match": ed0.etag, "Idempotency-Key": nextKey()})
		want(edSub, 200, "")
		edApp := request("POST", "/documents/"+srcID+"/editorial?locale=en", "daa", map[string]any{
			"action": "approve", "revision": 1, "expectedApprovedRevision": nil,
		}, map[string]string{"If-Match": edSub.etag, "Idempotency-Key": nextKey()})
		want(edApp, 200, "")

		// Add zh-CN variant and set custom grants + governance dates on source.
		want(request("POST", "/documents/"+srcID+"/variants", "daa", map[string]any{
			"locale": "zh-CN", "title": "富文本源文档", "audience": "Private", "body": kdocText("zh_b1", "中文正文"),
		}, map[string]string{"Idempotency-Key": nextKey()}), 201, "")
		exec(`UPDATE documents SET permission_mode='custom', review_date='2027-01-15', expiration_date='2027-12-31' WHERE id=$1`, srcID)
		exec(`INSERT INTO document_role_grants(document_id,user_id,role) VALUES($1,'dae','editor')`, srcID)

		// Single locale mode
		singleDup := request("POST", "/documents/"+srcID+"/duplicate", "daa", map[string]any{
			"localeMode":   "single",
			"sourceLocale": "zh-CN",
			"title":        "仅中文副本",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(singleDup, 201, "")
		if len(singleDup.body["variants"].([]any)) != 1 || singleDup.body["variants"].([]any)[0].(map[string]any)["locale"] != "zh-CN" || singleDup.body["variants"].([]any)[0].(map[string]any)["title"] != "仅中文副本" {
			t.Fatalf("unexpected single-locale duplicate variants: %s", singleDup.raw)
		}

		// All-locale duplicate by dae (who has document grant read on srcID and edit on das).
		allDup := request("POST", "/documents/"+srcID+"/duplicate", "dae", map[string]any{
			"localeMode": "all",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(allDup, 201, "")
		dupID := allDup.body["documentId"].(string)

		// Zero inheritance assertions in DB
		if n := count(`SELECT count(*) FROM document_revisions WHERE document_id=$1`, dupID); n != 0 {
			t.Fatalf("expected 0 revisions on duplicate, got %d", n)
		}
		if n := count(`SELECT count(*) FROM document_editorial_decisions WHERE document_id=$1`, dupID); n != 0 {
			t.Fatalf("expected 0 editorial decisions on duplicate, got %d", n)
		}
		if n := count(`SELECT count(*) FROM document_role_grants WHERE document_id=$1`, dupID); n != 0 {
			t.Fatalf("expected 0 document_role_grants on duplicate, got %d", n)
		}
		var permMode string
		var revDate, expDate *time.Time
		if err := pool.QueryRow(ctx, `SELECT permission_mode,review_date,expiration_date FROM documents WHERE id=$1`, dupID).Scan(&permMode, &revDate, &expDate); err != nil {
			t.Fatal(err)
		}
		if permMode != "inherit" || revDate != nil || expDate != nil {
			t.Fatalf("inherited restricted/governance state: mode=%s rev=%v exp=%v", permMode, revDate, expDate)
		}
		for _, item := range allDup.body["variants"].([]any) {
			v := item.(map[string]any)
			if v["editorialState"] != "draft" || v["approvedRevision"] != nil || v["reviewRevision"] != nil {
				t.Fatalf("variant not reset to clean draft: %v", v)
			}
		}

		// Inspect remapped KDoc blocks, #blockId anchor, occurrenceIds, and documentRef/documentLink targets.
		dupDraft := request("GET", "/documents/"+dupID+"/draft?locale=en", "dae", nil, nil)
		want(dupDraft, 200, "")
		dupContent := dupDraft.body["body"].(map[string]any)["content"].([]any)
		newHeadID := dupContent[0].(map[string]any)["id"].(string)
		newParaID := dupContent[1].(map[string]any)["id"].(string)
		newCalloutID := dupContent[2].(map[string]any)["id"].(string)
		newCallParaID := dupContent[2].(map[string]any)["content"].([]any)[0].(map[string]any)["id"].(string)
		newRefSelfID := dupContent[3].(map[string]any)["id"].(string)
		newRefExtID := dupContent[4].(map[string]any)["id"].(string)

		for _, nid := range []string{newHeadID, newParaID, newCalloutID, newCallParaID, newRefSelfID, newRefExtID} {
			if !strings.HasPrefix(nid, "b_") {
				t.Fatalf("expected b_ remapped block ID, got %q", nid)
			}
		}
		if newHeadID == "h_src_top" || newCallParaID == "call_p" {
			t.Fatal("block IDs were not remapped")
		}
		inlines := dupContent[1].(map[string]any)["content"].([]any)
		anchorHref := inlines[0].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)["href"].(string)
		if anchorHref != "#"+newHeadID {
			t.Fatalf("expected anchor #%s, got %s", newHeadID, anchorHref)
		}
		split1 := inlines[1].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
		split2 := inlines[2].(map[string]any)["marks"].([]any)[1].(map[string]any)["attrs"].(map[string]any)
		if split1["occurrenceId"] == "occ_s1" || split1["occurrenceId"] != split2["occurrenceId"] {
			t.Fatalf("expected shared fresh occurrenceId, got %v / %v", split1["occurrenceId"], split2["occurrenceId"])
		}
		if split1["documentId"] != dupID || split1["blockId"] != newCallParaID {
			t.Fatalf("expected self documentLink targeting (%s, %s), got (%v, %v)", dupID, newCallParaID, split1["documentId"], split1["blockId"])
		}
		extLink := inlines[3].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
		if extLink["occurrenceId"] == "occ_e1" || extLink["documentId"] != extDocID || extLink["blockId"] != "ext_b1" {
			t.Fatalf("unexpected cross-doc link after remap: %v", extLink)
		}
		selfRefAttrs := dupContent[3].(map[string]any)["attrs"].(map[string]any)
		if selfRefAttrs["documentId"] != dupID || selfRefAttrs["blockId"] != newCallParaID {
			t.Fatalf("expected self documentRef targeting (%s, %s), got %v", dupID, newCallParaID, selfRefAttrs)
		}
		extRefAttrs := dupContent[4].(map[string]any)["attrs"].(map[string]any)
		if extRefAttrs["documentId"] != extDocID || extRefAttrs["blockId"] != "ext_b1" {
			t.Fatalf("cross-doc documentRef altered: %v", extRefAttrs)
		}

		// Duplicate is independently editable and can freeze revisions.
		dupSaved := request("PUT", "/documents/"+dupID+"/draft?locale=en", "dae", map[string]any{
			"expectedApprovedRevision":    nil,
			"title":                       "Edited Duplicate",
			"audience":                    "Public",
			"applicableProductVersionIds": []string{"dav1"},
			"body":                        dupDraft.body["body"],
		}, map[string]string{"If-Match": dupDraft.etag})
		want(dupSaved, 200, "")
		want(request("POST", "/documents/"+dupID+"/revisions?locale=en", "dae", map[string]any{
			"expectedApprovedRevision":   nil,
			"expectedWorkingCopyVersion": dupSaved.body["workingCopyVersion"],
		}, map[string]string{"Idempotency-Key": nextKey()}), 201, "")
	})

	t.Run("duplicate_permissions_masking_archive_and_idempotency", func(t *testing.T) {
		base := request("POST", "/spaces/das/documents", "daa", map[string]any{
			"locale":   "en",
			"title":    "Auth Base",
			"audience": "Public",
			"body":     kdocText("ab_1", "Base"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(base, 201, "")
		baseID := base.body["documentId"].(string)

		// Unauthenticated 401, viewer 403, non-member / foreign / absent masked 404
		want(request("POST", "/documents/"+baseID+"/duplicate", "", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 401, "UNAUTHENTICATED")
		want(request("POST", "/documents/"+baseID+"/duplicate", "dav", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 403, "FORBIDDEN")
		want(request("POST", "/documents/"+baseID+"/duplicate", "daorg", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")
		want(request("POST", "/documents/"+baseID+"/duplicate", "daf", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")
		want(request("POST", "/documents/d_absent_999/duplicate", "daa", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")

		// Custom restricted doc invisible to dae -> masked 404
		hiddenDoc := request("POST", "/spaces/das/documents", "daa", map[string]any{
			"locale": "en", "title": "Hidden Doc", "audience": "Private", "body": kdocText("hd_1", "Hidden"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(hiddenDoc, 201, "")
		hiddenID := hiddenDoc.body["documentId"].(string)
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, hiddenID)
		want(request("POST", "/documents/"+hiddenID+"/duplicate", "dae", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")

		// Restricted parent doc invisible to dae, visible child under it -> child duplicates to Space root (never inherits hidden parent)
		visibleChild := request("POST", "/spaces/das/documents", "daa", map[string]any{
			"locale": "en", "title": "Visible Child", "audience": "Public", "parentNodeId": hiddenID, "body": kdocText("vc_1", "Child"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(visibleChild, 201, "")
		childDup := request("POST", "/documents/"+visibleChild.body["documentId"].(string)+"/duplicate", "dae", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()})
		want(childDup, 201, "")
		if childDup.body["parentNodeId"] != nil {
			t.Fatalf("expected floated duplicate at root (nil parent), got %v", childDup.body["parentNodeId"])
		}

		// Restricted space doc with direct document grant for dadoconly:
		// - defaulting to dasr (no Space write) -> 403 FORBIDDEN
		// - explicit targetSpaceId=das (no Space write for viewer dadoconly) -> 403 FORBIDDEN
		// - explicit targetSpaceId=das for dae -> 201 after granting read on doc
		docInRestricted := request("POST", "/spaces/dasr/documents", "daa", map[string]any{
			"locale": "en", "title": "Restricted Space Doc", "audience": "Private", "body": kdocText("rsd_1", "Secret"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(docInRestricted, 201, "")
		rsdID := docInRestricted.body["documentId"].(string)
		exec(`INSERT INTO document_role_grants(document_id,user_id,role) VALUES($1,'dadoconly','editor'),($1,'dae','viewer')`, rsdID)
		want(request("POST", "/documents/"+rsdID+"/duplicate", "dadoconly", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 403, "FORBIDDEN")
		crossAllowed := request("POST", "/documents/"+rsdID+"/duplicate", "dae", map[string]any{"targetSpaceId": "das"}, map[string]string{"Idempotency-Key": nextKey()})
		want(crossAllowed, 201, "")

		// Invisible/foreign/missing targetSpaceId -> 422 /targetSpaceId
		for _, badTarget := range []string{"dasr", "dasf", "s_missing"} {
			want(request("POST", "/documents/"+baseID+"/duplicate", "dae", map[string]any{"targetSpaceId": badTarget}, map[string]string{"Idempotency-Key": nextKey()}), 422, "VALIDATION_FAILED")
		}

		// Validation checks -> 422
		for _, badBody := range []map[string]any{
			{"localeMode": "single"},
			{"localeMode": "single", "sourceLocale": "fr-FR"},
			{"localeMode": "invalid"},
			{"title": ""},
			{"title": "   "},
			{"position": 999},
			{"parentNodeId": hiddenID},
			{"copyGovernanceOwner": "yes"},
			{"unknownField": 1},
		} {
			want(request("POST", "/documents/"+baseID+"/duplicate", "dae", badBody, map[string]string{"Idempotency-Key": nextKey()}), 422, "VALIDATION_FAILED")
		}

		// Archive rejection 409 ARCHIVED (target Space & target Project)
		exec(`INSERT INTO spaces(id,project_id,name,default_locale) VALUES('das_tarch','dap','Target Arch','en')`)
		want(request("POST", "/spaces/das_tarch/archive", "daa", nil, map[string]string{"Idempotency-Key": nextKey()}), 200, "")
		want(request("POST", "/documents/"+baseID+"/duplicate", "daa", map[string]any{"targetSpaceId": "das_tarch"}, map[string]string{"Idempotency-Key": nextKey()}), 409, "ARCHIVED")

		archProjDoc := request("POST", "/spaces/dasa/documents", "daa", map[string]any{
			"locale": "en", "title": "Arch Proj Doc", "audience": "Public", "body": kdocText("ap_1", "Arch"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(archProjDoc, 201, "")
		want(request("POST", "/projects/dapa/archive", "daa", nil, map[string]string{"Idempotency-Key": nextKey()}), 200, "")
		want(request("POST", "/documents/"+archProjDoc.body["documentId"].(string)+"/duplicate", "daa", map[string]any{}, map[string]string{"Idempotency-Key": nextKey()}), 409, "ARCHIVED")

		// Idempotency: missing/bad key -> 400; replay exact 201; conflict -> 409 IDEMPOTENCY_KEY_REUSED
		want(request("POST", "/documents/"+baseID+"/duplicate", "dae", map[string]any{}, nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/documents/"+baseID+"/duplicate", "dae", map[string]any{}, map[string]string{"Idempotency-Key": "too-short"}), 400, "MALFORMED_REQUEST")

		idemKey := nextKey()
		idemPayload := map[string]any{"title": "Idem Copy"}
		beforeDocs := count(`SELECT count(*) FROM documents WHERE project_id='dap'`)
		first := request("POST", "/documents/"+baseID+"/duplicate", "dae", idemPayload, map[string]string{"Idempotency-Key": idemKey})
		want(first, 201, "")
		replay := request("POST", "/documents/"+baseID+"/duplicate", "dae", idemPayload, map[string]string{"Idempotency-Key": idemKey})
		want(replay, 201, "")
		if !reflect.DeepEqual(first.body, replay.body) || first.etag != replay.etag {
			t.Fatalf("duplicate replay mismatch:\nfirst=%s\nreplay=%s", first.raw, replay.raw)
		}
		if afterDocs := count(`SELECT count(*) FROM documents WHERE project_id='dap'`); afterDocs != beforeDocs+1 {
			t.Fatalf("expected 1 created document, count grew from %d to %d", beforeDocs, afterDocs)
		}
		want(request("POST", "/documents/"+baseID+"/duplicate", "dae", map[string]any{"title": "Different Title"}, map[string]string{"Idempotency-Key": idemKey}), 409, "IDEMPOTENCY_KEY_REUSED")

		// Replay rejects if created document later becomes invisible to caller
		createdID := first.body["documentId"].(string)
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, createdID)
		want(request("POST", "/documents/"+baseID+"/duplicate", "dae", idemPayload, map[string]string{"Idempotency-Key": idemKey}), 404, "NOT_FOUND")
		exec(`UPDATE documents SET permission_mode='inherit' WHERE id=$1`, createdID)

		// Concurrent identical requests with same key produce exactly 1 document
		concKey := nextKey()
		beforeConc := count(`SELECT count(*) FROM documents WHERE project_id='dap'`)
		var wg sync.WaitGroup
		results := make([]liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				results[idx] = request("POST", "/documents/"+baseID+"/duplicate", "dae", map[string]any{"title": "Concurrent Copy"}, map[string]string{"Idempotency-Key": concKey})
			}(i)
		}
		wg.Wait()
		for i, res := range results {
			want(res, 201, "")
			if res.body["documentId"] != results[0].body["documentId"] {
				t.Fatalf("concurrent duplicate[%d] returned different docId %v vs %v", i, res.body["documentId"], results[0].body["documentId"])
			}
		}
		if afterConc := count(`SELECT count(*) FROM documents WHERE project_id='dap'`); afterConc != beforeConc+1 {
			t.Fatalf("expected 1 created doc under concurrency, count grew from %d to %d", beforeConc, afterConc)
		}

		// Advisory lock contention -> 409 IDEMPOTENCY_IN_PROGRESS
		lockKey := nextKey()
		lockTx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = lockTx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", "dae:"+lockKey); err != nil {
			_ = lockTx.Rollback(ctx)
			t.Fatal(err)
		}
		want(request("POST", "/documents/"+baseID+"/duplicate", "dae", map[string]any{}, map[string]string{"Idempotency-Key": lockKey}), 409, "IDEMPOTENCY_IN_PROGRESS")
		_ = lockTx.Rollback(ctx)
	})

	t.Run("variant_create_copy_modes_blank_validation_and_version_rotation", func(t *testing.T) {
		// Create approved snippet in en and unapproved/en-only snippet for validation checks.
		snip := request("POST", "/projects/dap/snippets", "dae", map[string]any{
			"name": "Reusable Snippet", "locale": "en", "body": kdocText("sn_1", "Snippet EN"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(snip, 201, "")
		snipID := snip.body["snippetId"].(string)
		snipGetDraft := request("GET", "/snippets/"+snipID+"/draft?locale=en", "dae", nil, nil)
		want(snipGetDraft, 200, "")
		snipDraft := request("PUT", "/snippets/"+snipID+"/draft?locale=en", "dae", map[string]any{
			"expectedApprovedRevision": nil, "body": kdocText("sn_1", "Snippet EN Approved"),
		}, map[string]string{"If-Match": snipGetDraft.etag})
		want(snipDraft, 200, "")
		snipRev := request("POST", "/snippets/"+snipID+"/revisions?locale=en", "dae", map[string]any{
			"expectedApprovedRevision": nil, "expectedWorkingCopyVersion": snipDraft.body["workingCopyVersion"],
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(snipRev, 201, "")
		snipMeta := request("GET", "/snippets/"+snipID, "dar", nil, nil)
		want(snipMeta, 200, "")
		want(request("POST", "/snippets/"+snipID+"/revisions/1/approve?locale=en", "dar", map[string]any{
			"expectedApprovedRevision": nil,
		}, map[string]string{"If-Match": snipMeta.etag, "Idempotency-Key": nextKey()}), 200, "")

		// Target document for linking
		linkTarget := request("POST", "/spaces/das/documents", "dae", map[string]any{
			"locale": "en", "title": "Link Target", "audience": "Public", "body": kdocText("lt_b1", "Target"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(linkTarget, 201, "")
		linkTargetID := linkTarget.body["documentId"].(string)

		// Source document for variant tests
		doc := request("POST", "/spaces/das/documents", "dae", map[string]any{
			"locale":                      "en",
			"title":                       "Approved Title",
			"audience":                    "Customer",
			"applicableProductVersionIds": []string{"dav1"},
			"body":                        kdocText("v_b1", "Approved EN Body"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(doc, 201, "")
		docID := doc.body["documentId"].(string)

		// Freeze & approve revision 1, then update working copy to V2 Draft
		d0 := request("GET", "/documents/"+docID+"/draft?locale=en", "dae", nil, nil)
		want(d0, 200, "")
		r1 := request("POST", "/documents/"+docID+"/revisions?locale=en", "dae", map[string]any{
			"expectedApprovedRevision": nil, "expectedWorkingCopyVersion": d0.body["workingCopyVersion"],
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(r1, 201, "")
		e0 := request("GET", "/documents/"+docID+"/editorial?locale=en", "dae", nil, nil)
		want(e0, 200, "")
		eSub := request("POST", "/documents/"+docID+"/editorial?locale=en", "dae", map[string]any{
			"action": "submit", "revision": 1, "expectedApprovedRevision": nil,
		}, map[string]string{"If-Match": e0.etag, "Idempotency-Key": nextKey()})
		want(eSub, 200, "")
		eDar := request("GET", "/documents/"+docID+"/editorial?locale=en", "dar", nil, nil)
		want(eDar, 200, "")
		eApp := request("POST", "/documents/"+docID+"/editorial?locale=en", "dar", map[string]any{
			"action": "approve", "revision": 1, "expectedApprovedRevision": nil,
		}, map[string]string{"If-Match": eDar.etag, "Idempotency-Key": nextKey()})
		want(eApp, 200, "")

		d1 := request("GET", "/documents/"+docID+"/draft?locale=en", "dae", nil, nil)
		want(d1, 200, "")
		want(request("PUT", "/documents/"+docID+"/draft?locale=en", "dae", map[string]any{
			"expectedApprovedRevision":    1,
			"title":                       "Draft EN Title",
			"audience":                    "Internal",
			"applicableProductVersionIds": []string{"dav1", "dav2"},
			"body":                        kdocText("v_b1", "Draft EN Body"),
		}, map[string]string{"If-Match": d1.etag}), 200, "")

		beforeDoc := request("GET", "/documents/"+docID, "dae", nil, nil)
		want(beforeDoc, 200, "")
		var metaBefore string
		if err := pool.QueryRow(ctx, `SELECT metadata_version FROM documents WHERE id=$1`, docID).Scan(&metaBefore); err != nil {
			t.Fatal(err)
		}

		// 1) Copy from working_copy (default copyBasis)
		vZH := request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{
			"locale":         "zh-CN",
			"copyFromLocale": "en",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(vZH, 201, "")
		if vZH.etag == "" || vZH.etag == beforeDoc.etag {
			t.Fatalf("expected rotated Document ETag, got %q vs before %q", vZH.etag, beforeDoc.etag)
		}
		var metaAfter string
		if err := pool.QueryRow(ctx, `SELECT metadata_version FROM documents WHERE id=$1`, docID).Scan(&metaAfter); err != nil {
			t.Fatal(err)
		}
		if metaAfter == metaBefore {
			t.Fatal("documents.metadata_version was not rotated")
		}
		zhDraft := request("GET", "/documents/"+docID+"/draft?locale=zh-CN", "dae", nil, nil)
		want(zhDraft, 200, "")
		if zhDraft.body["title"] != "Draft EN Title" || zhDraft.body["audience"] != "Internal" || zhDraft.body["approvedRevision"] != nil {
			t.Fatalf("unexpected zh-CN draft cloned from working_copy: %s", zhDraft.raw)
		}
		if !reflect.DeepEqual(zhDraft.body["applicableProductVersionIds"], []any{"dav1", "dav2"}) {
			t.Fatalf("unexpected versions on zh-CN draft: %v", zhDraft.body["applicableProductVersionIds"])
		}

		// 2) Copy from approved_revision with title override
		vFR := request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{
			"locale":         "fr-FR",
			"copyFromLocale": "en",
			"copyBasis":      "approved_revision",
			"title":          "Titre Approuvé",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(vFR, 201, "")
		frDraft := request("GET", "/documents/"+docID+"/draft?locale=fr-FR", "dae", nil, nil)
		want(frDraft, 200, "")
		if frDraft.body["title"] != "Titre Approuvé" || frDraft.body["audience"] != "Customer" || frDraft.body["approvedRevision"] != nil {
			t.Fatalf("unexpected fr-FR draft cloned from approved_revision: %s", frDraft.raw)
		}
		if !reflect.DeepEqual(frDraft.body["applicableProductVersionIds"], []any{"dav1"}) {
			t.Fatalf("unexpected versions on fr-FR draft: %v", frDraft.body["applicableProductVersionIds"])
		}
		frText := frDraft.body["body"].(map[string]any)["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"]
		if frText != "Approved EN Body" {
			t.Fatalf("expected approved revision body cloned, got %v", frText)
		}

		// Ensure original en variant & approvedRevision were untouched
		enEd := request("GET", "/documents/"+docID+"/editorial?locale=en", "dae", nil, nil)
		want(enEd, 200, "")
		if enEd.body["approvedRevision"] != float64(1) {
			t.Fatalf("en approvedRevision mutated: %s", enEd.raw)
		}

		// 3) CopyBasis=approved_revision when source locale has no approved revision -> 422 /copyBasis
		want(request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{
			"locale":         "es-ES",
			"copyFromLocale": "zh-CN",
			"copyBasis":      "approved_revision",
		}, map[string]string{"Idempotency-Key": nextKey()}), 422, "VALIDATION_FAILED")

		// 4) Blank creation omitting applicableProductVersionIds inherits project default (dav1), with inline documentLink
		vDE := request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{
			"locale":   "de-DE",
			"title":    "Deutscher Entwurf",
			"audience": "Public",
			"body": map[string]any{
				"schema":  "kdoc",
				"version": 1,
				"type":    "document",
				"content": []any{
					map[string]any{
						"type": "paragraph",
						"id":   "de_p1",
						"content": []any{
							map[string]any{
								"type": "text",
								"text": "Siehe Ziel",
								"marks": []any{
									map[string]any{
										"type":  "documentLink",
										"attrs": map[string]any{"occurrenceId": "de_occ_1", "documentId": linkTargetID, "blockId": "lt_b1"},
									},
								},
							},
						},
					},
				},
			},
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(vDE, 201, "")
		deDraft := request("GET", "/documents/"+docID+"/draft?locale=de-DE", "dae", nil, nil)
		want(deDraft, 200, "")
		if !reflect.DeepEqual(deDraft.body["applicableProductVersionIds"], []any{"dav1"}) {
			t.Fatalf("expected blank creation to inherit project default dav1, got %v", deDraft.body["applicableProductVersionIds"])
		}

		// 5) Validation errors (422): invalid KDoc, missing fields on blank, foreign docLink, wrong-locale snippetRef, bad version, unknown copyFromLocale, copyBasis without copyFromLocale
		for _, bad := range []map[string]any{
			{"locale": "ja-JP", "title": "JP"}, // missing audience & body
			{"locale": "ja-JP", "title": "JP", "audience": "Public", "body": map[string]any{"bad": true}},
			{"locale": "ja-JP", "title": "JP", "audience": "Public", "applicableProductVersionIds": []string{"davf"}, "body": kdocText("j1", "ok")},
			{"locale": "ja-JP", "title": "JP", "audience": "Public", "applicableProductVersionIds": nil, "body": kdocText("j1", "ok")},
			{"locale": "ja-JP", "title": "JP", "audience": "Public", "body": map[string]any{
				"schema": "kdoc", "version": 1, "type": "document",
				"content": []any{map[string]any{"type": "snippetRef", "id": "sr1", "attrs": map[string]any{"snippetId": snipID, "revision": 1}}},
			}}, // snipID is approved in en, not ja-JP
			{"locale": "ja-JP", "copyBasis": "working_copy", "title": "JP", "audience": "Public", "body": kdocText("j1", "ok")},
			{"locale": "ja-JP", "copyFromLocale": "ko-KR"},
			{"locale": "ja-JP", "copyFromLocale": "en", "unknown": true},
		} {
			want(request("POST", "/documents/"+docID+"/variants", "dae", bad, map[string]string{"Idempotency-Key": nextKey()}), 422, "VALIDATION_FAILED")
		}

		// Blank creation with valid en snippetRef succeeds
		docEnSnip := request("POST", "/spaces/das/documents", "dae", map[string]any{
			"locale": "fr-FR", "title": "FR Base", "audience": "Public", "body": kdocText("fb_1", "FR"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(docEnSnip, 201, "")
		want(request("POST", "/documents/"+docEnSnip.body["documentId"].(string)+"/variants", "dae", map[string]any{
			"locale":   "en",
			"title":    "EN With Snippet",
			"audience": "Public",
			"body": map[string]any{
				"schema": "kdoc", "version": 1, "type": "document",
				"content": []any{map[string]any{"type": "snippetRef", "id": "sr_ok", "attrs": map[string]any{"snippetId": snipID, "revision": 1}}},
			},
		}, map[string]string{"Idempotency-Key": nextKey()}), 201, "")

		// 6) Duplicate locale -> 409 VARIANT_ALREADY_EXISTS with exact OpenAPI const title
		dupExact := request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{
			"locale": "zh-CN", "copyFromLocale": "en",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(dupExact, 409, "VARIANT_ALREADY_EXISTS")
		if dupExact.body["title"] != "Locale variant already exists" {
			t.Fatalf("unexpected problem title: %v", dupExact.body["title"])
		}
		dupCase := request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{
			"locale": "zh-cn", "copyFromLocale": "en",
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(dupCase, 409, "VARIANT_ALREADY_EXISTS")
	})

	t.Run("variant_create_permissions_archive_and_idempotency", func(t *testing.T) {
		doc := request("POST", "/spaces/das/documents", "daa", map[string]any{
			"locale": "en", "title": "Variant Auth", "audience": "Public", "body": kdocText("va_1", "Auth"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(doc, 201, "")
		docID := doc.body["documentId"].(string)

		want(request("POST", "/documents/"+docID+"/variants", "", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 401, "UNAUTHENTICATED")
		want(request("POST", "/documents/"+docID+"/variants", "dav", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 403, "FORBIDDEN")
		want(request("POST", "/documents/"+docID+"/variants", "daorg", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")
		want(request("POST", "/documents/"+docID+"/variants", "daf", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")
		want(request("POST", "/documents/d_missing_var/variants", "daa", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")

		// Custom document invisible to dae -> masked 404
		hiddenDoc := request("POST", "/spaces/das/documents", "daa", map[string]any{
			"locale": "en", "title": "Secret Variant Doc", "audience": "Private", "body": kdocText("svd_1", "Secret"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(hiddenDoc, 201, "")
		hiddenID := hiddenDoc.body["documentId"].(string)
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, hiddenID)
		want(request("POST", "/documents/"+hiddenID+"/variants", "dae", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 404, "NOT_FOUND")

		// Archived Space / Project -> 409 ARCHIVED
		exec(`INSERT INTO spaces(id,project_id,name,default_locale) VALUES('das_varch','dap','Var Arch Space','en')`)
		archSpaceDoc := request("POST", "/spaces/das_varch/documents", "daa", map[string]any{
			"locale": "en", "title": "Arch Var", "audience": "Public", "body": kdocText("av_1", "Arch"),
		}, map[string]string{"Idempotency-Key": nextKey()})
		want(archSpaceDoc, 201, "")
		want(request("POST", "/spaces/das_varch/archive", "daa", nil, map[string]string{"Idempotency-Key": nextKey()}), 200, "")
		want(request("POST", "/documents/"+archSpaceDoc.body["documentId"].(string)+"/variants", "daa", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 409, "ARCHIVED")
		// dapa was archived in previous subtest -> project archive 409
		var archProjDocID string
		if err := pool.QueryRow(ctx, `SELECT id FROM documents WHERE project_id='dapa' LIMIT 1`).Scan(&archProjDocID); err != nil {
			t.Fatal(err)
		}
		want(request("POST", "/documents/"+archProjDocID+"/variants", "daa", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": nextKey()}), 409, "ARCHIVED")

		// Idempotency: missing/short key -> 400, replay -> 201 exact match, mismatch -> 409 IDEMPOTENCY_KEY_REUSED
		want(request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": "short"}), 400, "MALFORMED_REQUEST")

		idemKey := nextKey()
		payload := map[string]any{"locale": "zh-CN", "copyFromLocale": "en"}
		first := request("POST", "/documents/"+docID+"/variants", "dae", payload, map[string]string{"Idempotency-Key": idemKey})
		want(first, 201, "")
		replay := request("POST", "/documents/"+docID+"/variants", "dae", payload, map[string]string{"Idempotency-Key": idemKey})
		want(replay, 201, "")
		if !reflect.DeepEqual(first.body, replay.body) || first.etag != replay.etag {
			t.Fatalf("variant replay mismatch:\nfirst=%s\nreplay=%s", first.raw, replay.raw)
		}
		want(request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{"locale": "fr-FR", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": idemKey}), 409, "IDEMPOTENCY_KEY_REUSED")

		// Concurrent identical variant requests succeed once
		concKey := nextKey()
		var wg sync.WaitGroup
		results := make([]liveProjectResult, 2)
		for i := 0; i < 2; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				results[idx] = request("POST", "/documents/"+docID+"/variants", "dae", map[string]any{"locale": "ja-JP", "copyFromLocale": "en"}, map[string]string{"Idempotency-Key": concKey})
			}(i)
		}
		wg.Wait()
		for _, res := range results {
			want(res, 201, "")
		}
		if n := count(`SELECT count(*) FROM document_variants WHERE document_id=$1 AND locale='ja-JP'`, docID); n != 1 {
			t.Fatalf("expected 1 ja-JP variant, got %d", n)
		}
	})

	t.Run("outbox_events_and_paired_audit", func(t *testing.T) {
		for _, kind := range []string{"document", "space_node", "document_variant", "document_working_copy"} {
			if n := count(`SELECT count(*) FROM outbox_events WHERE project_id='dap' AND event_type='core.change.v1' AND payload->>'operation'='document-duplicate' AND payload->'target'->>'kind'=$1`, kind); n == 0 {
				t.Fatalf("missing document-duplicate outbox event for target kind %s", kind)
			}
		}
		for _, kind := range []string{"document_variant", "document_working_copy"} {
			if n := count(`SELECT count(*) FROM outbox_events WHERE project_id='dap' AND event_type='core.change.v1' AND payload->>'operation'='document-variant-create' AND payload->'target'->>'kind'=$1`, kind); n == 0 {
				t.Fatalf("missing document-variant-create outbox event for target kind %s", kind)
			}
		}
		if mismatch := count(`SELECT count(*) FROM outbox_events o LEFT JOIN core_change_audit a ON a.event_id=o.id WHERE o.project_id='dap' AND a.event_id IS NULL`); mismatch != 0 {
			t.Fatalf("found %d outbox events without paired audit rows", mismatch)
		}
	})
}
