package server

import (
	"bytes"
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
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func full19BlockIntegrationKDoc(docRefTargetID, snippetID string) map[string]any {
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "ait_h1",
				"attrs":   map[string]any{"level": float64(1), "align": "left"},
				"content": []any{map[string]any{"type": "text", "text": "Authentication Overview"}, map[string]any{"type": "hardBreak"}, map[string]any{"type": "mention", "attrs": map[string]any{"userId": "ait-editor"}}},
			},
			map[string]any{
				"type":  "paragraph",
				"id":    "ait_p1",
				"attrs": map[string]any{"indent": float64(1)},
				"content": []any{
					map[string]any{"type": "text", "text": "See ", "marks": []any{map[string]any{"type": "bold"}}},
					map[string]any{"type": "text", "text": "Target Doc", "marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "ait_occ_1", "documentId": docRefTargetID, "blockId": "ait_ref_blk"}}}},
					map[string]any{"type": "text", "text": " or ", "marks": []any{map[string]any{"type": "italic"}}},
					map[string]any{"type": "text", "text": "Reference", "marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": "https://docs.example.test/ref#ait_h1"}}, map[string]any{"type": "textStyle", "attrs": map[string]any{"color": "#0F172A", "fontSize": float64(15)}}}},
					map[string]any{"type": "text", "text": "Authorization", "marks": []any{map[string]any{"type": "code"}, map[string]any{"type": "highlight", "attrs": map[string]any{"color": "#FEF08A", "opacity": float64(80)}}}},
				},
			},
			map[string]any{
				"type":    "blockquote",
				"id":      "ait_bq",
				"content": []any{map[string]any{"type": "paragraph", "id": "ait_bq_p", "content": []any{map[string]any{"type": "text", "text": "Never commit API keys."}}}},
			},
			map[string]any{
				"type":    "codeBlock",
				"id":      "ait_cb",
				"attrs":   map[string]any{"language": "go"},
				"content": []any{map[string]any{"type": "text", "text": "const SentinelCode = \"DO_NOT_TRANSLATE_CODE\"\n"}},
			},
			map[string]any{"type": "divider", "id": "ait_div"},
			map[string]any{
				"type":    "bulletList",
				"id":      "ait_bl",
				"content": []any{map[string]any{"type": "listItem", "id": "ait_bl_i", "content": []any{map[string]any{"type": "paragraph", "id": "ait_bl_p", "content": []any{map[string]any{"type": "text", "text": "First item"}}}}}},
			},
			map[string]any{
				"type":    "orderedList",
				"id":      "ait_ol",
				"attrs":   map[string]any{"start": float64(2)},
				"content": []any{map[string]any{"type": "listItem", "id": "ait_ol_i", "content": []any{map[string]any{"type": "paragraph", "id": "ait_ol_p", "content": []any{map[string]any{"type": "text", "text": "Second step"}}}}}},
			},
			map[string]any{
				"type":    "taskList",
				"id":      "ait_tl",
				"content": []any{map[string]any{"type": "taskItem", "id": "ait_tl_i", "attrs": map[string]any{"checked": false}, "content": []any{map[string]any{"type": "paragraph", "id": "ait_tl_p", "content": []any{map[string]any{"type": "text", "text": "Verify signature"}}}}}},
			},
			map[string]any{"type": "image", "id": "ait_img_1", "attrs": map[string]any{"assetId": "ait-asset-img", "altText": "Token Flow Diagram", "width": float64(480), "height": float64(240), "align": "center"}},
			map[string]any{"type": "image", "id": "ait_img_2", "attrs": map[string]any{"assetId": "ait-asset-img", "altText": ""}},
			map[string]any{"type": "attachment", "id": "ait_att", "attrs": map[string]any{"assetId": "ait-asset-pdf"}},
			map[string]any{
				"type":  "table",
				"id":    "ait_tbl",
				"attrs": map[string]any{"borderStyle": "solid", "borderWidth": float64(1), "borderColor": "#CBD5E1"},
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "ait_tr1",
						"content": []any{
							map[string]any{
								"type":    "tableHeader",
								"id":      "ait_th1",
								"attrs":   map[string]any{"colspan": float64(2), "colwidth": []any{float64(150), float64(250)}, "backgroundColor": "#F8FAFC"},
								"content": []any{map[string]any{"type": "paragraph", "id": "ait_th1_p", "content": []any{map[string]any{"type": "text", "text": "Header Column"}}}},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "ait_tr2",
						"content": []any{
							map[string]any{"type": "tableCell", "id": "ait_td1", "attrs": map[string]any{"rowspan": float64(1)}, "content": []any{map[string]any{"type": "paragraph", "id": "ait_td1_p", "content": []any{map[string]any{"type": "text", "text": "Row Value A"}}}}},
							map[string]any{"type": "tableCell", "id": "ait_td2", "content": []any{map[string]any{"type": "paragraph", "id": "ait_td2_p", "content": []any{map[string]any{"type": "text", "text": "Row Value B"}}}}},
						},
					},
				},
			},
			map[string]any{
				"type":    "callout",
				"id":      "ait_cal",
				"attrs":   map[string]any{"kind": "tip"},
				"content": []any{map[string]any{"type": "paragraph", "id": "ait_cal_p", "content": []any{map[string]any{"type": "text", "text": "Rotate keys monthly."}}}},
			},
			map[string]any{
				"type":    "steps",
				"id":      "ait_stp",
				"content": []any{map[string]any{"type": "step", "id": "ait_stp_1", "content": []any{map[string]any{"type": "paragraph", "id": "ait_stp_1p", "content": []any{map[string]any{"type": "text", "text": "Create bearer token."}}}}}},
			},
			map[string]any{
				"type":    "tabs",
				"id":      "ait_tbs",
				"content": []any{map[string]any{"type": "tab", "id": "ait_tab_1", "attrs": map[string]any{"label": "cURL Example"}, "content": []any{map[string]any{"type": "paragraph", "id": "ait_tab_1p", "content": []any{map[string]any{"type": "text", "text": "Send Authorization header."}}}}}},
			},
			map[string]any{
				"type":    "details",
				"id":      "ait_det",
				"attrs":   map[string]any{"summary": "Troubleshooting"},
				"content": []any{map[string]any{"type": "paragraph", "id": "ait_det_p", "content": []any{map[string]any{"type": "text", "text": "Check clock skew."}}}},
			},
			map[string]any{"type": "snippetRef", "id": "ait_snip", "attrs": map[string]any{"snippetId": snippetID, "revision": float64(1)}},
			map[string]any{"type": "documentRef", "id": "ait_docref", "attrs": map[string]any{"documentId": docRefTargetID, "blockId": "ait_ref_blk"}},
			map[string]any{"type": "apiRef", "id": "ait_apiref", "attrs": map[string]any{"apiDefinitionId": "ait-api-1", "operationId": "getStatus"}},
			map[string]any{"type": "embed", "id": "ait_embed", "attrs": map[string]any{"provider": "vimeo", "resourceId": "123456789"}},
		},
	}
}

func TestAiVariantTranslationIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["application_name"] = "p9-t004-ai-translate"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}

	exec(`INSERT INTO organizations(id, name) VALUES ('ait-org-a', 'AI Translate Org')`)
	exec(`INSERT INTO users(id, display_name) VALUES
		('ait-org-admin', 'Org Admin'),
		('ait-editor', 'Editor'),
		('ait-reviewer', 'Reviewer'),
		('ait-viewer', 'Viewer')`)
	exec(`INSERT INTO organization_memberships VALUES
		('ait-org-a', 'ait-org-admin', 'administrator'),
		('ait-org-a', 'ait-editor', 'viewer'),
		('ait-org-a', 'ait-reviewer', 'viewer'),
		('ait-org-a', 'ait-viewer', 'viewer')`)
	exec(`INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
		('ait-proj-a', 'ait-org-a', 'Translate Project A', 'en', 'ait-p-v1'),
		('ait-proj-arch', 'ait-org-a', 'Translate Archived Project', 'en', 'ait-pa-v1')`)
	exec(`INSERT INTO project_memberships VALUES
		('ait-proj-a', 'ait-org-admin', 'administrator'),
		('ait-proj-a', 'ait-editor', 'editor'),
		('ait-proj-a', 'ait-reviewer', 'reviewer'),
		('ait-proj-a', 'ait-viewer', 'viewer'),
		('ait-proj-arch', 'ait-editor', 'editor')`)

	tokenHash := func(token string) string {
		sum := sha256.Sum256([]byte(token))
		return hex.EncodeToString(sum[:])
	}
	tokens := map[string]string{
		"ait-org-admin": "Bearer ait-tok-org-admin-" + strings.Repeat("a", 40),
		"ait-editor":    "Bearer ait-tok-editor-" + strings.Repeat("b", 40),
		"ait-reviewer":  "Bearer ait-tok-reviewer-" + strings.Repeat("c", 40),
		"ait-viewer":    "Bearer ait-tok-viewer-" + strings.Repeat("d", 40),
	}
	for userID, hdr := range tokens {
		raw := strings.TrimPrefix(hdr, "Bearer ")
		exec(`INSERT INTO identity_credentials(user_id, token_hash, expires_at) VALUES ($1, $2, clock_timestamp() + interval '1 day')`,
			userID, tokenHash(raw))
	}

	var cancelTargetJobID atomic.Value
	cancelTargetJobID.Store("")
	var cancelLLMCalls atomic.Int32

	mockOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
			Stream   bool             `json:"stream"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		var input struct {
			SourceLocale string               `json:"sourceLocale"`
			TargetLocale string               `json:"targetLocale"`
			Items        []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		if tgt, _ := cancelTargetJobID.Load().(string); tgt != "" && input.TargetLocale == "ja" {
			if cancelLLMCalls.Add(1) == 1 {
				_, _ = pool.Exec(context.Background(), `UPDATE ai_jobs SET status = 'cancelled', updated_at = clock_timestamp() WHERE id = $1`, tgt)
			}
		}
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[" + input.TargetLocale + "] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		if req.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			rawStr := string(raw)
			mid := len(rawStr) / 2
			for _, delta := range []string{rawStr[:mid], rawStr[mid:]} {
				payload, _ := json.Marshal(map[string]any{
					"model": "mock-translate-v1",
					"choices": []map[string]any{
						{"delta": map[string]any{"content": delta}},
					},
				})
				_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
				if f, ok := w.(http.Flusher); ok {
					f.Flush()
				}
			}
			donePayload, _ := json.Marshal(map[string]any{
				"model": "mock-translate-v1",
				"choices": []map[string]any{
					{"delta": map[string]any{}, "finish_reason": "stop"},
				},
				"usage": map[string]int{
					"prompt_tokens":     25,
					"completion_tokens": 18,
					"total_tokens":      43,
				},
			})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", donePayload)
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "mock-translate-v1",
			"choices": []map[string]any{
				{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"},
			},
			"usage": map[string]int{
				"prompt_tokens":     25,
				"completion_tokens": 18,
				"total_tokens":      43,
			},
		})
	}))
	defer mockOpenAI.Close()

	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(40 + i)
	}
	aiCfg := ai.EnvConfig{
		AllowLoopback:   true,
		MaxRateLimitRPM: 60,
		RequestTimeout:  5 * time.Second,
		ProbeTimeout:    500 * time.Millisecond,
	}
	api := core.New(pool).
		WithInlineDocumentLinks(true).
		WithIdentity(core.IdentityConfig{SecretKey: secretKey, SessionTTL: time.Hour}).
		WithAI(aiCfg)
	web := httptest.NewServer(NewRouter(pool, api))
	defer web.Close()

	client := &http.Client{Timeout: 10 * time.Second}
	call := func(operation, method, path, user, ifMatch, idemKey string, body any) (int, http.Header, []byte) {
		t.Helper()
		var rBody io.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			rBody = bytes.NewReader(raw)
		}
		req, err := http.NewRequest(method, web.URL+"/api/v1"+path, rBody)
		if err != nil {
			t.Fatal(err)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if user != "" {
			req.Header.Set("Authorization", tokens[user])
		}
		if ifMatch != "" {
			req.Header.Set("If-Match", ifMatch)
		}
		if idemKey != "" {
			req.Header.Set("Idempotency-Key", idemKey)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if operation != "" && resp.StatusCode != 500 && resp.StatusCode != 501 {
			ct := resp.Header.Get("Content-Type")
			var decoded any
			okDecode := false
			if strings.HasPrefix(ct, "text/event-stream") {
				decoded = string(out)
				okDecode = true
			} else if json.Unmarshal(out, &decoded) == nil {
				okDecode = true
			}
			if okDecode {
				headers := map[string]string{
					"content-type":  ct,
					"cache-control": resp.Header.Get("Cache-Control"),
				}
				if etag := resp.Header.Get("ETag"); etag != "" {
					headers["etag"] = etag
				}
				if ra := resp.Header.Get("Retry-After"); ra != "" {
					headers["retry-after"] = ra
				}
				if rlLimit := resp.Header.Get("X-RateLimit-Limit"); rlLimit != "" {
					headers["x-ratelimit-limit"] = rlLimit
				}
				if rlRem := resp.Header.Get("X-RateLimit-Remaining"); rlRem != "" {
					headers["x-ratelimit-remaining"] = rlRem
				}
				if rlReset := resp.Header.Get("X-RateLimit-Reset"); rlReset != "" {
					headers["x-ratelimit-reset"] = rlReset
				}
				capture, _ := json.Marshal(map[string]any{
					"operationId": operation,
					"status":      resp.StatusCode,
					"input": map[string]any{
						"headers": headers,
						"body":    decoded,
					},
				})
				t.Logf("LIVE_CONTRACT %s", capture)
			}
		}
		return resp.StatusCode, resp.Header, out
	}

	// Enable org & project AI authoring settings with encrypted API key.
	_, hdr, _ := call("", "GET", "/organizations/ait-org-a/ai/settings", "ait-org-admin", "", "", nil)
	if st, _, raw := call("", "PUT", "/organizations/ait-org-a/ai/settings", "ait-org-admin", hdr.Get("ETag"), "", map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOpenAI.URL + "/v1",
			"model":        "mock-translate-v1",
			"apiKey":       "secret-translate-key",
		},
	}); st != 200 {
		t.Fatalf("enable org ai = %d body=%s", st, string(raw))
	}
	_, hdr, _ = call("", "GET", "/projects/ait-proj-a/ai/settings", "ait-org-admin", "", "", nil)
	if st, _, raw := call("", "PUT", "/projects/ait-proj-a/ai/settings", "ait-org-admin", hdr.Get("ETag"), "", map[string]any{
		"authoringEnabled":          true,
		"knowledgeAssistantEnabled": false,
	}); st != 200 {
		t.Fatalf("enable proj ai = %d body=%s", st, string(raw))
	}

	// Seed active & archived spaces, asset, snippet, target ref doc, and 19-block source doc.
	st, _, spRaw := call("", "POST", "/projects/ait-proj-a/spaces", "ait-org-admin", "", "ait-space-active-01", map[string]any{"name": "Active Space"})
	if st != 201 {
		t.Fatalf("create space = %d body=%s", st, string(spRaw))
	}
	var spObj struct {
		SpaceId string `json:"spaceId"`
	}
	_ = json.Unmarshal(spRaw, &spObj)

	exec(`INSERT INTO assets (id, project_id, name) VALUES ('ait-asset-img', 'ait-proj-a', 'Diagram'), ('ait-asset-pdf', 'ait-proj-a', 'Spec')`)
	exec(`INSERT INTO snippets (id, project_id, name) VALUES ('ait-snip-1', 'ait-proj-a', 'Auth Snippet')`)
	// P9-T006 follow-up: the source Document pins snippetRef revision 1 in
	// every Locale it is translated into; the consumer-side save validates the
	// exact (snippetId, revision, targetLocale) approval (ADR-018).
	for _, locale := range []string{"en", "zh-CN", "fr", "ja", "de"} {
		exec(`INSERT INTO snippet_revisions (snippet_id, revision_no, locale, body, approved_at, approved_by) VALUES ('ait-snip-1', 1, $1, '{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb, clock_timestamp(), 'ait-org-admin')`, locale)
		exec(`INSERT INTO snippet_working_copies (snippet_id, locale, version, body, approved_revision) VALUES ('ait-snip-1', $1, $2, '{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb, 1)`, locale, "sn-wc-"+locale)
	}

	// Create referenced target document for documentRef and documentLink.
	refDocBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "ait_ref_blk", "content": []any{map[string]any{"type": "text", "text": "Target section"}}},
		},
	}
	st, _, refRaw := call("", "POST", "/spaces/"+spObj.SpaceId+"/documents", "ait-editor", "", "ait-doc-ref-create-01", map[string]any{
		"locale":   "en",
		"title":    "Reference Target",
		"audience": "Public",
		"body":     refDocBody,
	})
	if st != 201 {
		t.Fatalf("create ref doc = %d body=%s", st, string(refRaw))
	}
	var refDoc struct {
		DocumentId string `json:"documentId"`
	}
	_ = json.Unmarshal(refRaw, &refDoc)

	// Create 19-block source document.
	srcKDoc := full19BlockIntegrationKDoc(refDoc.DocumentId, "ait-snip-1")
	if verdict, issues := kdoc.NewFormal().Validate(srcKDoc); verdict != kdoc.VerdictValid {
		t.Fatalf("19-block integration fixture invalid: %v", issues)
	}
	st, _, docRaw := call("", "POST", "/spaces/"+spObj.SpaceId+"/documents", "ait-editor", "", "ait-doc-src-create-01", map[string]any{
		"locale":   "en",
		"title":    "Authentication Guide",
		"audience": "Customer",
		"body":     srcKDoc,
	})
	if st != 201 {
		t.Fatalf("create source doc = %d body=%s", st, string(docRaw))
	}
	var srcDoc struct {
		DocumentId string `json:"documentId"`
	}
	_ = json.Unmarshal(docRaw, &srcDoc)

	// 1. Validate basis='approved_revision' before any approved revision exists -> 422.
	st, _, raw := call("translateDocumentVariant", "POST", "/documents/"+srcDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-tv-no-rev-0001", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "zh-CN",
		"basis":        "approved_revision",
	})
	if st != 422 {
		t.Fatalf("approved_revision without revision = %d body=%s, want 422", st, string(raw))
	}

	// Freeze and approve revision 1 of `en` variant, then edit working copy to prove basis='approved_revision' translates revision 1 rather than draft!
	_, wcHdr, wcRaw := call("", "GET", "/documents/"+srcDoc.DocumentId+"/draft?locale=en", "ait-editor", "", "", nil)
	var wcDraft struct {
		WorkingCopyVersion string `json:"workingCopyVersion"`
	}
	_ = json.Unmarshal(wcRaw, &wcDraft)
	st, _, revRaw := call("", "POST", "/documents/"+srcDoc.DocumentId+"/revisions?locale=en", "ait-editor", wcHdr.Get("ETag"), "ait-rev-create-0001", map[string]any{
		"expectedApprovedRevision":   nil,
		"expectedWorkingCopyVersion": wcDraft.WorkingCopyVersion,
	})
	if st != 201 {
		t.Fatalf("create revision = %d body=%s", st, string(revRaw))
	}
	_, edHdr, _ := call("", "GET", "/documents/"+srcDoc.DocumentId+"/editorial?locale=en", "ait-editor", "", "", nil)
	st, _, subRaw := call("", "POST", "/documents/"+srcDoc.DocumentId+"/editorial?locale=en", "ait-editor", edHdr.Get("ETag"), "ait-ed-submit-0001", map[string]any{
		"action":                   "submit",
		"revision":                 1,
		"expectedApprovedRevision": nil,
	})
	if st != 200 {
		t.Fatalf("submit editorial = %d body=%s", st, string(subRaw))
	}
	_, edHdr, _ = call("", "GET", "/documents/"+srcDoc.DocumentId+"/editorial?locale=en", "ait-reviewer", "", "", nil)
	st, _, appRaw := call("", "POST", "/documents/"+srcDoc.DocumentId+"/editorial?locale=en", "ait-reviewer", edHdr.Get("ETag"), "ait-ed-approve-0001", map[string]any{
		"action":                   "approve",
		"revision":                 1,
		"expectedApprovedRevision": nil,
	})
	if st != 200 {
		t.Fatalf("approve editorial = %d body=%s", st, string(appRaw))
	}

	// Update working copy title after approval so we can verify basis='approved_revision' uses "Authentication Guide".
	_, wcHdr, _ = call("", "GET", "/documents/"+srcDoc.DocumentId+"/draft?locale=en", "ait-editor", "", "", nil)
	st, _, _ = call("", "PUT", "/documents/"+srcDoc.DocumentId+"/draft?locale=en", "ait-editor", wcHdr.Get("ETag"), "", map[string]any{
		"title":                    "Draft Edited Title",
		"audience":                 "Customer",
		"body":                     srcKDoc,
		"expectedApprovedRevision": 1,
	})
	if st != 200 {
		t.Fatalf("update working copy after approval = %d", st)
	}

	// 2. Enqueue translation to non-existent target locale `zh-CN` with Idempotency-Key replay & reuse checks.
	reqBodyNew := map[string]any{
		"sourceLocale": "en",
		"targetLocale": "zh-CN",
		"basis":        "approved_revision",
	}
	st, _, jobRaw := call("translateDocumentVariant", "POST", "/documents/"+srcDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-tv-idem-0000001", reqBodyNew)
	if st != 202 {
		t.Fatalf("enqueue translate new variant = %d body=%s, want 202", st, string(jobRaw))
	}
	var job1 struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(jobRaw, &job1)

	// Replay with identical Idempotency-Key and body -> returns exact same 202 jobId.
	st, _, replayRaw := call("translateDocumentVariant", "POST", "/documents/"+srcDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-tv-idem-0000001", reqBodyNew)
	if st != 202 {
		t.Fatalf("idempotency replay = %d body=%s", st, string(replayRaw))
	}
	var jobReplay struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(replayRaw, &jobReplay)
	if jobReplay.JobId != job1.JobId {
		t.Fatalf("idempotency replay returned %s, want %s", jobReplay.JobId, job1.JobId)
	}

	// Reuse same Idempotency-Key with different targetLocale -> 409 IDEMPOTENCY_KEY_REUSED.
	st, _, reuseRaw := call("translateDocumentVariant", "POST", "/documents/"+srcDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-tv-idem-0000001", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "fr",
		"basis":        "approved_revision",
	})
	if st != 409 || !strings.Contains(string(reuseRaw), `"IDEMPOTENCY_KEY_REUSED"`) {
		t.Fatalf("idempotency key reuse = %d body=%s, want 409 IDEMPOTENCY_KEY_REUSED", st, string(reuseRaw))
	}

	// 3. Drive real Worker AIJobHandler using the actual `ai.job.v1` outbox_events row enqueued by Core for job1.
	aiHandler := worker.AIJobHandler(pool, worker.AIJobConfig{
		EnvAI:        aiCfg,
		SecretKey:    secretKey,
		RetryBackoff: 20 * time.Millisecond,
		BatchSize:    6,
	})
	runOutboxAIJob := func(jobID string) {
		t.Helper()
		var ev worker.Event
		err := pool.QueryRow(ctx, `
			SELECT id, project_id, event_type, aggregate_id, payload, attempts, occurred_at
			FROM outbox_events
			WHERE project_id = 'ait-proj-a' AND event_type = $1 AND aggregate_id = $2 AND processed_at IS NULL
			ORDER BY occurred_at ASC
			LIMIT 1`, worker.AIJobEventType, jobID,
		).Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.Attempts, &ev.OccurredAt)
		if err != nil {
			t.Fatalf("expected queued outbox ai.job.v1 event for %s: %v", jobID, err)
		}
		if err := aiHandler(ctx, ev); err != nil {
			t.Fatalf("worker AIJobHandler failed for %s: %v", jobID, err)
		}
		if _, err := pool.Exec(ctx, `UPDATE outbox_events SET processed_at = clock_timestamp() WHERE id = $1`, ev.ID); err != nil {
			t.Fatalf("mark outbox processed for %s: %v", jobID, err)
		}
	}
	runOutboxAIJob(job1.JobId)

	st, _, jobStatusRaw := call("getAiJob", "GET", "/ai/jobs/"+job1.JobId, "ait-editor", "", "", nil)
	if st != 200 || !strings.Contains(string(jobStatusRaw), `"succeeded"`) {
		t.Fatalf("getAiJob after worker = %d body=%s", st, string(jobStatusRaw))
	}

	// Verify created `zh-CN` draft WorkingCopy: translated title from revision 1 ("Authentication Guide"), 19-block KDoc preserved byte-for-byte on protected fields, valid KDoc, editorial_state='draft', zero Revisions!
	st, zhHdr, zhDraftRaw := call("", "GET", "/documents/"+srcDoc.DocumentId+"/draft?locale=zh-CN", "ait-editor", "", "", nil)
	if st != 200 {
		t.Fatalf("get created zh-CN draft = %d body=%s", st, string(zhDraftRaw))
	}
	var zhDraft struct {
		Title            string         `json:"title"`
		ApprovedRevision *int           `json:"approvedRevision"`
		Body             map[string]any `json:"body"`
	}
	_ = json.Unmarshal(zhDraftRaw, &zhDraft)
	if zhDraft.Title != "[zh-CN] Authentication Guide" || zhDraft.ApprovedRevision != nil {
		t.Fatalf("unexpected zh-CN draft: title=%q approvedRev=%v", zhDraft.Title, zhDraft.ApprovedRevision)
	}
	if verdict, issues := kdoc.NewFormal().Validate(zhDraft.Body); verdict != kdoc.VerdictValid {
		t.Fatalf("translated zh-CN draft invalid KDoc: %v", issues)
	}
	srcBlocks := srcKDoc["content"].([]any)
	zhBlocks := zhDraft.Body["content"].([]any)
	for _, idx := range []int{3, 4, 9, 10, 16, 17, 18, 19} {
		b1, _ := json.Marshal(srcBlocks[idx])
		b2, _ := json.Marshal(zhBlocks[idx])
		if string(b1) != string(b2) {
			t.Fatalf("protected block[%d] changed:\ngot:  %s\nwant: %s", idx, b2, b1)
		}
	}
	if !reflect.DeepEqual(zhBlocks[11].(map[string]any)["attrs"], srcBlocks[11].(map[string]any)["attrs"]) {
		t.Fatalf("table attrs changed")
	}

	// Applying an already-applied auto-created job returns 409 AI_JOB_NOT_APPLICABLE.
	st, _, alreadyAppliedRaw := call("applyAiJob", "POST", "/ai/jobs/"+job1.JobId+"/apply", "ait-editor", zhHdr.Get("ETag"), "", map[string]any{})
	if st != 409 || !strings.Contains(string(alreadyAppliedRaw), `"AI_JOB_NOT_APPLICABLE"`) {
		t.Fatalf("apply already-applied job = %d body=%s, want 409 AI_JOB_NOT_APPLICABLE", st, string(alreadyAppliedRaw))
	}

	// 4. Existing target variant (`fr`) workflow:
	//    Create `fr` draft first, enqueue translation (`working_copy`), Worker stages result_payload WITHOUT touching `fr` draft, then test 412 conflict & 200 If-Match apply.
	frInitBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{map[string]any{"type": "paragraph", "id": "fr_orig_1", "content": []any{map[string]any{"type": "text", "text": "Brouillon existant"}}}},
	}
	st, _, _ = call("", "POST", "/documents/"+srcDoc.DocumentId+"/variants", "ait-editor", "", "ait-create-fr-var-01", map[string]any{
		"locale":   "fr",
		"title":    "Titre FR Original",
		"audience": "Customer",
		"body":     frInitBody,
	})
	if st != 201 {
		t.Fatalf("create fr variant = %d", st)
	}
	_, frHdrBefore, _ := call("", "GET", "/documents/"+srcDoc.DocumentId+"/draft?locale=fr", "ait-editor", "", "", nil)

	st, _, job2Raw := call("translateDocumentVariant", "POST", "/documents/"+srcDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-tv-fr-exist-001", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "fr",
		"basis":        "working_copy",
	})
	if st != 202 {
		t.Fatalf("enqueue translate existing fr = %d body=%s", st, string(job2Raw))
	}
	var job2 struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(job2Raw, &job2)

	runOutboxAIJob(job2.JobId)

	// Verify `fr` draft is completely unchanged after Worker succeeded!
	_, frHdrAfterWorker, frDraftAfterWorkerRaw := call("", "GET", "/documents/"+srcDoc.DocumentId+"/draft?locale=fr", "ait-editor", "", "", nil)
	if frHdrAfterWorker.Get("ETag") != frHdrBefore.Get("ETag") || !strings.Contains(string(frDraftAfterWorkerRaw), "Brouillon existant") {
		t.Fatalf("existing fr WorkingCopy was mutated by worker: etag=%s body=%s", frHdrAfterWorker.Get("ETag"), string(frDraftAfterWorkerRaw))
	}

	// Concurrent edit updates `fr` draft -> old ETag must fail applyAiJob with 412 DOCUMENT_CONFLICT!
	st, frHdrUpdated, _ := call("", "PUT", "/documents/"+srcDoc.DocumentId+"/draft?locale=fr", "ait-editor", frHdrBefore.Get("ETag"), "", map[string]any{
		"title":                    "Titre FR Concurrent Edit",
		"audience":                 "Customer",
		"body":                     frInitBody,
		"expectedApprovedRevision": nil,
	})
	if st != 200 {
		t.Fatalf("concurrent fr draft edit = %d", st)
	}

	st, _, conflictRaw := call("applyAiJob", "POST", "/ai/jobs/"+job2.JobId+"/apply", "ait-editor", frHdrBefore.Get("ETag"), "", map[string]any{
		"expectedApprovedRevision": nil,
	})
	if st != 412 || !strings.Contains(string(conflictRaw), `"DOCUMENT_CONFLICT"`) {
		t.Fatalf("stale If-Match applyAiJob = %d body=%s, want 412 DOCUMENT_CONFLICT", st, string(conflictRaw))
	}
	// Existing concurrent edit must NOT be overwritten after 412.
	_, _, frDraftCheckRaw := call("", "GET", "/documents/"+srcDoc.DocumentId+"/draft?locale=fr", "ait-editor", "", "", nil)
	if !strings.Contains(string(frDraftCheckRaw), "Titre FR Concurrent Edit") {
		t.Fatalf("concurrent edit lost after 412: %s", string(frDraftCheckRaw))
	}

	// Now apply with fresh If-Match -> 200 WorkingCopy + ETag, 0 Revisions created!
	st, appliedHdr, appliedRaw := call("applyAiJob", "POST", "/ai/jobs/"+job2.JobId+"/apply", "ait-editor", frHdrUpdated.Get("ETag"), "", map[string]any{
		"expectedApprovedRevision": nil,
	})
	if st != 200 || appliedHdr.Get("ETag") == "" || !strings.Contains(string(appliedRaw), "[fr] Draft Edited Title") {
		t.Fatalf("fresh If-Match applyAiJob = %d etag=%q body=%s", st, appliedHdr.Get("ETag"), string(appliedRaw))
	}
	var frRevCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM document_revisions WHERE document_id = $1 AND locale = 'fr'`, srcDoc.DocumentId).Scan(&frRevCount)
	if frRevCount != 0 {
		t.Fatalf("applyAiJob must never create Revision, got count=%d", frRevCount)
	}

	// Second apply on already-applied job returns 409 AI_JOB_NOT_APPLICABLE.
	st, _, _ = call("applyAiJob", "POST", "/ai/jobs/"+job2.JobId+"/apply", "ait-editor", appliedHdr.Get("ETag"), "", map[string]any{})
	if st != 409 {
		t.Fatalf("second applyAiJob = %d, want 409", st)
	}

	// 5. Cancellation mid-flight preserves draft and records cancelled usage.
	st, _, job3Raw := call("translateDocumentVariant", "POST", "/documents/"+srcDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-tv-ja-cancel-01", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "ja",
		"basis":        "working_copy",
	})
	if st != 202 {
		t.Fatalf("enqueue ja job = %d", st)
	}
	var job3 struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(job3Raw, &job3)
	cancelTargetJobID.Store(job3.JobId)
	runOutboxAIJob(job3.JobId)
	cancelTargetJobID.Store("")
	if cancelLLMCalls.Load() != 1 {
		t.Fatalf("expected 1 LLM batch before mid-flight cancel stopped job, got %d", cancelLLMCalls.Load())
	}
	var jaCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM document_variants WHERE document_id = $1 AND locale = 'ja'`, srcDoc.DocumentId).Scan(&jaCount)
	if jaCount != 0 {
		t.Fatalf("cancelled job must not create ja variant, got %d", jaCount)
	}

	// 6. Archived space blocks applyAiJob (409 ARCHIVED) even for succeeded unapplied job.
	st, _, job4Raw := call("translateDocumentVariant", "POST", "/documents/"+srcDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-tv-fr-arch-001", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "fr",
		"basis":        "working_copy",
	})
	if st != 202 {
		t.Fatalf("enqueue fr job4 = %d", st)
	}
	var job4 struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(job4Raw, &job4)
	runOutboxAIJob(job4.JobId)
	_, spGetHdr, _ := call("", "GET", "/spaces/"+spObj.SpaceId, "ait-org-admin", "", "", nil)
	if st, _, _ := call("", "POST", "/spaces/"+spObj.SpaceId+"/archive", "ait-org-admin", spGetHdr.Get("ETag"), "ait-arch-space-01", nil); st != 200 {
		t.Fatalf("archive space = %d", st)
	}
	st, _, archApplyRaw := call("applyAiJob", "POST", "/ai/jobs/"+job4.JobId+"/apply", "ait-editor", appliedHdr.Get("ETag"), "", map[string]any{})
	if st != 409 || !strings.Contains(string(archApplyRaw), `"ARCHIVED"`) {
		t.Fatalf("archived space applyAiJob = %d body=%s, want 409 ARCHIVED", st, string(archApplyRaw))
	}

	// 7. Rate limit check on enqueue (429 AI_RATE_LIMITED with Retry-After).
	limitedAPI := core.New(pool).
		WithIdentity(core.IdentityConfig{SecretKey: secretKey, SessionTTL: time.Hour}).
		WithAI(ai.EnvConfig{AllowLoopback: true, MaxRateLimitRPM: 1, RequestTimeout: 5 * time.Second, ProbeTimeout: 500 * time.Millisecond})
	limitedWeb := httptest.NewServer(NewRouter(pool, limitedAPI))
	defer limitedWeb.Close()

	// Create a fresh active space/doc for rate-limit check.
	st, _, sp2Raw := call("", "POST", "/projects/ait-proj-a/spaces", "ait-org-admin", "", "ait-space-rl-0001", map[string]any{"name": "RL Space"})
	if st != 201 {
		t.Fatalf("create rl space = %d", st)
	}
	var sp2 struct {
		SpaceId string `json:"spaceId"`
	}
	_ = json.Unmarshal(sp2Raw, &sp2)
	st, _, d2Raw := call("", "POST", "/spaces/"+sp2.SpaceId+"/documents", "ait-editor", "", "ait-doc-rl-00001", map[string]any{
		"locale":   "en",
		"title":    "RL Doc",
		"audience": "Public",
		"body":     refDocBody,
	})
	if st != 201 {
		t.Fatalf("create rl doc = %d", st)
	}
	var d2 struct {
		DocumentId string `json:"documentId"`
	}
	_ = json.Unmarshal(d2Raw, &d2)

	st, _, streamOut := call("streamTranslateDocumentVariant", "POST", "/documents/"+d2.DocumentId+"/ai/translate-variant/stream", "ait-editor", "", "", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "de",
		"basis":        "working_copy",
	})
	if st != 200 || !strings.Contains(string(streamOut), "event: done") || !strings.Contains(string(streamOut), "[de]") {
		t.Fatalf("streamTranslateDocumentVariant = %d body=%s", st, string(streamOut))
	}

	// Verify live SSE delta.text frames carry structured Markdown formatting (heading, table, codeBlock, list, callout)
	// rather than stripping them until the final done event.
	st, _, d3Raw := call("", "POST", "/spaces/"+sp2.SpaceId+"/documents", "ait-editor", "", "ait-doc-stream-rich-01", map[string]any{
		"locale":   "en",
		"title":    "Rich Stream Doc",
		"audience": "Customer",
		"body":     srcKDoc,
	})
	if st != 201 {
		t.Fatalf("create rich stream doc = %d body=%s", st, string(d3Raw))
	}
	var d3 struct {
		DocumentId string `json:"documentId"`
	}
	_ = json.Unmarshal(d3Raw, &d3)
	st, _, richStreamOut := call("streamTranslateDocumentVariant", "POST", "/documents/"+d3.DocumentId+"/ai/translate-variant/stream", "ait-editor", "", "", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "de",
		"basis":        "working_copy",
	})
	if st != 200 || !strings.Contains(string(richStreamOut), "event: done") {
		t.Fatalf("rich streamTranslateDocumentVariant = %d body=%s", st, string(richStreamOut))
	}
	var deltaTextBuf strings.Builder
	for _, line := range strings.Split(string(richStreamOut), "\n") {
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var payload map[string]any
		if json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &payload) == nil {
			if _, hasBody := payload["body"]; hasBody {
				continue // skip done frame
			}
			if txt, ok := payload["text"].(string); ok {
				deltaTextBuf.WriteString(txt)
			}
		}
	}
	streamedMd := deltaTextBuf.String()
	for _, want := range []string{"# [de] Authentication Overview", "```go\nconst SentinelCode", "| [de] Header Column |  |\n| --- | --- |", "| [de] Row Value A | [de] Row Value B |", ":::callout[tip]", "- [de] First item"} {
		if !strings.Contains(streamedMd, want) {
			t.Fatalf("live SSE delta.text missing formatted block %q\nstreamedMd:\n%s", want, streamedMd)
		}
	}

	for i := 0; i < 2; i++ {
		bodyBytes, _ := json.Marshal(map[string]any{"sourceLocale": "en", "targetLocale": fmt.Sprintf("es-%d", i+1)})
		rlReq, _ := http.NewRequest(http.MethodPost, limitedWeb.URL+"/api/v1/documents/"+d2.DocumentId+"/ai/translate-variant", bytes.NewReader(bodyBytes))
		rlReq.Header.Set("Content-Type", "application/json")
		rlReq.Header.Set("Authorization", tokens["ait-editor"])
		rlReq.Header.Set("Idempotency-Key", fmt.Sprintf("ait-rl-key-0000000%d", i+1))
		rlResp, err := client.Do(rlReq)
		if err != nil {
			t.Fatal(err)
		}
		rlOut, _ := io.ReadAll(rlResp.Body)
		rlResp.Body.Close()
		if i == 0 && rlResp.StatusCode != 202 {
			t.Fatalf("first limited translate = %d body=%s", rlResp.StatusCode, string(rlOut))
		}
		if i == 1 {
			if rlResp.StatusCode != 429 || !strings.Contains(string(rlOut), `"AI_RATE_LIMITED"`) || rlResp.Header.Get("Retry-After") == "" {
				t.Fatalf("second limited translate = %d retryAfter=%q body=%s", rlResp.StatusCode, rlResp.Header.Get("Retry-After"), string(rlOut))
			}
			var decoded429 any
			_ = json.Unmarshal(rlOut, &decoded429)
			capture429, _ := json.Marshal(map[string]any{
				"operationId": "translateDocumentVariant",
				"status":      rlResp.StatusCode,
				"input": map[string]any{
					"headers": map[string]string{
						"content-type":          rlResp.Header.Get("Content-Type"),
						"cache-control":         rlResp.Header.Get("Cache-Control"),
						"retry-after":           rlResp.Header.Get("Retry-After"),
						"x-ratelimit-limit":     rlResp.Header.Get("X-RateLimit-Limit"),
						"x-ratelimit-remaining": rlResp.Header.Get("X-RateLimit-Remaining"),
						"x-ratelimit-reset":     rlResp.Header.Get("X-RateLimit-Reset"),
					},
					"body": decoded429,
				},
			})
			t.Logf("LIVE_CONTRACT %s", capture429)
		}
	}

	// P9-T006 follow-up: a target-Locale-unapproved snippetRef must be refused
	// at enqueue and stream time, before any AI spend or unsavable draft.
	exec(`INSERT INTO snippets (id, project_id, name) VALUES ('ait-snip-unapproved', 'ait-proj-a', 'Only EN Snippet')`)
	exec(`INSERT INTO snippet_revisions (snippet_id, revision_no, locale, body, approved_at, approved_by) VALUES ('ait-snip-unapproved', 1, 'en', '{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb, clock_timestamp(), 'ait-org-admin')`)
	unapprovedKDoc := full19BlockIntegrationKDoc(refDoc.DocumentId, "ait-snip-unapproved")
	st, _, unapprovedRaw := call("", "POST", "/spaces/"+sp2.SpaceId+"/documents", "ait-editor", "", "ait-doc-snip-unapproved", map[string]any{
		"locale":   "en",
		"title":    "Unapproved Snippet Doc",
		"audience": "Public",
		"body":     unapprovedKDoc,
	})
	if st != 201 {
		t.Fatalf("create unapproved-snippet doc = %d body=%s", st, string(unapprovedRaw))
	}
	var unapprovedDoc struct {
		DocumentId string `json:"documentId"`
	}
	_ = json.Unmarshal(unapprovedRaw, &unapprovedDoc)
	st, _, snipErr := call("translateDocumentVariant", "POST", "/documents/"+unapprovedDoc.DocumentId+"/ai/translate-variant", "ait-editor", "", "ait-snip-negative-01", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "de",
		"basis":        "working_copy",
	})
	if st != 422 || !strings.Contains(string(snipErr), `"VALIDATION_FAILED"`) || !strings.Contains(string(snipErr), `/snippetRefs`) {
		t.Fatalf("translate with target-unapproved snippetRef = %d body=%s, want 422 VALIDATION_FAILED /snippetRefs", st, string(snipErr))
	}
	var rejectedJobs int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM ai_jobs WHERE project_id = 'ait-proj-a' AND target_id = $1`, unapprovedDoc.DocumentId).Scan(&rejectedJobs); err != nil || rejectedJobs != 0 {
		t.Fatalf("rejected snippet translation created ai_jobs=%d err=%v", rejectedJobs, err)
	}
	st, _, snipStreamErr := call("streamTranslateDocumentVariant", "POST", "/documents/"+unapprovedDoc.DocumentId+"/ai/translate-variant/stream", "ait-editor", "", "", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "de",
		"basis":        "working_copy",
	})
	if st != 422 || !strings.Contains(string(snipStreamErr), `"VALIDATION_FAILED"`) || !strings.Contains(string(snipStreamErr), `/snippetRefs`) {
		t.Fatalf("stream with target-unapproved snippetRef = %d body=%s, want 422 VALIDATION_FAILED /snippetRefs", st, string(snipStreamErr))
	}

	// P9-T006 follow-up: apply-time guard. Snippet approvals are terminal in
	// the schema, so simulate a staged translation job whose result_payload
	// references an en-only snippet while the target Locale is de.
	applyTargetBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{map[string]any{"type": "paragraph", "id": "apply-target-p", "content": []any{map[string]any{"type": "text", "text": "Initial DE draft"}}}},
	}
	st, _, applyVarRaw := call("", "POST", "/documents/"+unapprovedDoc.DocumentId+"/variants", "ait-editor", "", "ait-apply-snip-var01", map[string]any{
		"locale":   "de",
		"title":    "Apply Snippet DE",
		"audience": "Public",
		"body":     applyTargetBody,
	})
	if st != 201 {
		t.Fatalf("create apply de variant = %d body=%s", st, string(applyVarRaw))
	}
	_, applyHdr, _ := call("", "GET", "/documents/"+unapprovedDoc.DocumentId+"/draft?locale=de", "ait-editor", "", "", nil)
	applyJobID := "aij_manualsnip0001"
	inputJSON, _ := json.Marshal(map[string]any{"sourceLocale": "en", "targetLocale": "de", "basis": "working_copy"})
	previewJSON, _ := json.Marshal(map[string]any{
		"targetLocale": "de",
		"title":        "Staged DE",
		"body": map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": "staged-p", "content": []any{map[string]any{"type": "text", "text": "Staged target"}}},
				map[string]any{"type": "snippetRef", "id": "staged-snip", "attrs": map[string]any{"snippetId": "ait-snip-unapproved", "revision": float64(1)}},
			},
		},
	})
	exec(`INSERT INTO ai_jobs (id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload, result_payload, progress_current, progress_total)
		VALUES ($1, 'ait-org-a', 'ait-proj-a', 'ait-editor', 'translate_variant', 'succeeded', 'document_variant', $2, $3::jsonb, $4::jsonb, 1, 1)`,
		applyJobID, unapprovedDoc.DocumentId, string(inputJSON), string(previewJSON))
	st, _, applyRevokedRaw := call("applyAiJob", "POST", "/ai/jobs/"+applyJobID+"/apply", "ait-editor", applyHdr.Get("ETag"), "", map[string]any{
		"expectedApprovedRevision": nil,
	})
	if st != 422 || !strings.Contains(string(applyRevokedRaw), `"VALIDATION_FAILED"`) || !strings.Contains(string(applyRevokedRaw), `/snippetRefs`) {
		t.Fatalf("apply staged target-unapproved snippetRef = %d body=%s, want 422 VALIDATION_FAILED /snippetRefs", st, string(applyRevokedRaw))
	}
	_, applyAfterHdr, applyAfterRaw := call("", "GET", "/documents/"+unapprovedDoc.DocumentId+"/draft?locale=de", "ait-editor", "", "", nil)
	if applyAfterHdr.Get("ETag") != applyHdr.Get("ETag") || !strings.Contains(string(applyAfterRaw), "Initial DE draft") {
		t.Fatalf("rejected apply mutated de draft: etag=%s body=%s", applyAfterHdr.Get("ETag"), string(applyAfterRaw))
	}

	// 8. Verify zero-content metering in ai_usage_events.
	var usageSucceeded, usageCancelled, usageRateLimited int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM ai_usage_events WHERE organization_id = 'ait-org-a' AND feature = 'translate_variant' AND status = 'succeeded'`).Scan(&usageSucceeded)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM ai_usage_events WHERE organization_id = 'ait-org-a' AND feature = 'translate_variant' AND status = 'cancelled'`).Scan(&usageCancelled)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM ai_usage_events WHERE organization_id = 'ait-org-a' AND feature = 'translate_variant' AND status = 'rate_limited'`).Scan(&usageRateLimited)
	if usageSucceeded < 3 || usageCancelled < 1 || usageRateLimited < 1 {
		t.Fatalf("unexpected translate_variant ai_usage_events counts: succeeded=%d cancelled=%d rate_limited=%d",
			usageSucceeded, usageCancelled, usageRateLimited)
	}
}
