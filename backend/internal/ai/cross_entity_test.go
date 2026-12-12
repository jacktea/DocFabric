package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/oapi-codegen/nullable"
)

func testKDocDoc(blocks ...map[string]any) map[string]any {
	content := make([]any, 0, len(blocks))
	for _, b := range blocks {
		content = append(content, b)
	}
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": content,
	}
}

func testPara(id, text string) map[string]any {
	return map[string]any{
		"type": "paragraph",
		"id":   id,
		"content": []any{
			map[string]any{"type": "text", "text": text},
		},
	}
}

func testHeading(id string, level int, text string) map[string]any {
	return map[string]any{
		"type":  "heading",
		"id":    id,
		"attrs": map[string]any{"level": float64(level)},
		"content": []any{
			map[string]any{"type": "text", "text": text},
		},
	}
}

func TestExtractSourceDocumentsContext_BudgetAndWarnings(t *testing.T) {
	// 3 docs under 48,000 total budget: doc1 short, doc2 & doc3 exceed 16,000 per-doc quota.
	longBodyA := strings.Repeat("Auth token rotation policy. ", 900) // ~25,200 chars
	longBodyB := strings.Repeat("Webhook signature check. ", 900)    // ~22,500 chars
	hugeCode := strings.Repeat("const noisy = 1;\n", 100)

	docs := []CrossEntitySourceDocument{
		{
			DocumentID: "doc_short",
			Title:      "Quickstart",
			Locale:     "en",
			Body: testKDocDoc(
				testHeading("h1", 2, "Overview"),
				testPara("p1", "Create an API key in Settings."),
				map[string]any{
					"type":    "codeBlock",
					"id":      "cb1",
					"attrs":   map[string]any{"language": "js"},
					"content": []any{map[string]any{"type": "text", "text": hugeCode}},
				},
				// Entity refs should never leak raw IDs into FAQ prose.
				map[string]any{
					"type":  "documentRef",
					"id":    "dref1",
					"attrs": map[string]any{"documentId": "secret_doc_id", "blockId": "b1"},
				},
			),
		},
		{
			DocumentID: "doc_long_1",
			Title:      "Authentication",
			Locale:     "en",
			Body:       testKDocDoc(testPara("p2", longBodyA)),
		},
		// Duplicate documentId should be deduplicated rather than double-counting quota.
		{
			DocumentID: "doc_long_1",
			Title:      "Duplicate",
			Locale:     "en",
			Body:       testKDocDoc(testPara("p2_dup", "Should be ignored")),
		},
		{
			DocumentID: "doc_long_2",
			Title:      "Webhooks",
			Locale:     "en",
			Body:       testKDocDoc(testPara("p3", longBodyB)),
		},
	}

	extracted, warnings, err := ExtractSourceDocumentsContext(docs, 0)
	if err != nil {
		t.Fatalf("ExtractSourceDocumentsContext failed: %v", err)
	}
	if len(extracted) != 3 {
		t.Fatalf("expected 3 deduplicated docs, got %d", len(extracted))
	}
	if extracted[0].Truncated {
		t.Fatalf("expected doc_short not to be truncated")
	}
	if strings.Contains(extracted[0].Text, "secret_doc_id") {
		t.Fatalf("unexpected documentRef id leaked into extracted text: %s", extracted[0].Text)
	}
	if utf8.RuneCountInString(extracted[0].Text) > 1000 {
		t.Fatalf("expected huge codeBlock to be capped, got %d runes", utf8.RuneCountInString(extracted[0].Text))
	}
	if !extracted[1].Truncated || !extracted[2].Truncated {
		t.Fatalf("expected both long docs to be truncated under 48,000/3=16,000 quota")
	}
	totalRunes := 0
	for _, ex := range extracted {
		rc := utf8.RuneCountInString(ex.Text)
		if rc > CrossEntitySourceBudgetRunes/3 {
			t.Fatalf("doc %s exceeded per-doc quota 16000: got %d", ex.DocumentID, rc)
		}
		totalRunes += rc
	}
	if totalRunes > CrossEntitySourceBudgetRunes {
		t.Fatalf("total runes %d exceeded 48,000 budget", totalRunes)
	}
	if len(warnings) != 2 {
		t.Fatalf("expected 2 source_truncated warnings, got %+v", warnings)
	}
	if warnings[0].Code != "source_truncated" || warnings[0].DocumentID != "doc_long_1" ||
		warnings[1].Code != "source_truncated" || warnings[1].DocumentID != "doc_long_2" {
		t.Fatalf("unexpected source_truncated warnings: %+v", warnings)
	}

	// Reject 0 docs or > 5 docs.
	if _, _, err := ExtractSourceDocumentsContext(nil, 0); err == nil {
		t.Fatalf("expected error for empty docs")
	}
	sixDocs := make([]CrossEntitySourceDocument, 6)
	for i := range sixDocs {
		sixDocs[i] = CrossEntitySourceDocument{DocumentID: "doc_" + string(rune('a'+i)), Body: testKDocDoc(testPara("p", "hi"))}
	}
	if _, _, err := ExtractSourceDocumentsContext(sixDocs, 0); err == nil {
		t.Fatalf("expected error for >5 docs")
	}
}

func TestParseFaqDraftsLLMOutput_FencedTrailingCommasAndValidation(t *testing.T) {
	tooLongQuestion := strings.Repeat("q", 301)
	fencedWithCommentary := "Here are the extracted FAQ candidates:\n" +
		"```json\n" +
		"{\n" +
		`  "items": [` + "\n" +
		`    {"question": "", "answer": "Empty question must be dropped.", "sourceDocumentIds": ["doc_1"]},` + "\n" +
		`    {"question": "   ", "answer": "", "sourceDocumentIds": ["doc_1"]},` + "\n" +
		`    {"question": "` + tooLongQuestion + `", "answer": "Over 300 chars question must be dropped.", "sourceDocumentIds": ["doc_1"]},` + "\n" +
		`    {"question": "How do I rotate API keys?", "answer": "Open **Settings** <script>alert(1)</script> and click [Rotate](javascript:alert(1)).\n\n- Step 1\n- Step 2", "sourceDocumentIds": ["doc_1", "forged_doc_99"]},` + "\n" +
		`    {"question": "What triggers rate limits?", "answerParagraphs": ["Requests over 120 RPM return 429.", "Retry with exponential backoff."], "sourceDocumentIds": ["unknown_only"]},` + "\n" +
		`    {"question": "Extra third item", "answer": "Should be capped when maxItems=2.", "sourceDocumentIds": ["doc_2"]},` + "\n" +
		"  ],\n" +
		"}\n" +
		"```\n" +
		"Hope this helps!"

	items, err := ParseFaqDraftsLLMOutput(fencedWithCommentary, []string{"doc_1", "doc_2"}, 2)
	if err != nil {
		t.Fatalf("ParseFaqDraftsLLMOutput failed: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 valid items capped by maxItems=2, got %d: %+v", len(items), items)
	}
	if items[0].DraftKey != "faq_1" || items[0].Question != "How do I rotate API keys?" {
		t.Fatalf("unexpected first item: %+v", items[0])
	}
	assertValidKDoc(t, items[0].AnswerKdoc)
	raw0, _ := json.Marshal(items[0].AnswerKdoc)
	if strings.Contains(string(raw0), "<script") || strings.Contains(string(raw0), "javascript:") {
		t.Fatalf("XSS leaked into FAQ answer KDoc: %s", raw0)
	}
	if len(items[0].SuggestedSourceDocumentIDs) != 1 || items[0].SuggestedSourceDocumentIDs[0] != "doc_1" {
		t.Fatalf("expected forged_doc_99 stripped, got %+v", items[0].SuggestedSourceDocumentIDs)
	}
	if len(items[1].SuggestedSourceDocumentIDs) != 2 {
		t.Fatalf("expected fallback to all allowed docs when only unknown IDs provided, got %+v", items[1].SuggestedSourceDocumentIDs)
	}
	assertValidKDoc(t, items[1].AnswerKdoc)

	// Malformed JSON must fail with INVALID_RESPONSE.
	for _, bad := range []string{"", "not json at all", `{"items": [{"question": "broken"`, `{"items": []}`} {
		_, err := ParseFaqDraftsLLMOutput(bad, []string{"doc_1"}, 6)
		if err == nil {
			t.Fatalf("expected error for malformed/empty FAQ output %q", bad)
		}
		upErr, ok := err.(*UpstreamError)
		if !ok || upErr.DiagnosticCode != "INVALID_RESPONSE" {
			t.Fatalf("expected UpstreamError INVALID_RESPONSE for %q, got %T %v", bad, err, err)
		}
	}
}

func TestAppendDocumentLinksToFaqKdoc_ValidAndIdempotent(t *testing.T) {
	original := testKDocDoc(
		testPara("faq_blk_1", "Rotate keys from Project Settings."),
	)
	docs := []FaqLinkedDocument{
		{DocumentID: "doc_auth", Title: "Authentication <b>Guide</b>"},
		{DocumentID: "doc_auth", Title: "Duplicate in same batch"},
		{DocumentID: "doc_keys", Title: "Key Lifecycle", BlockID: "blk_rotate"},
	}

	withLinks, err := AppendDocumentLinksToFaqKdoc(original, docs)
	if err != nil {
		t.Fatalf("AppendDocumentLinksToFaqKdoc failed: %v", err)
	}
	// Caller map must not be mutated.
	if len(original["content"].([]any)) != 1 {
		t.Fatalf("expected original map to remain untouched")
	}
	assertValidKDoc(t, withLinks)

	links, issues := kdoc.InspectDocumentLinks(withLinks)
	if len(issues) != 0 {
		t.Fatalf("expected 0 InspectDocumentLinks issues, got %+v", issues)
	}
	if len(links) != 2 {
		t.Fatalf("expected 2 unique documentLink occurrences, got %d (%+v)", len(links), links)
	}
	rawJSON, _ := json.Marshal(withLinks)
	if strings.Contains(string(rawJSON), "<b>") {
		t.Fatalf("expected HTML stripped from linked document title, got %s", rawJSON)
	}

	// Idempotent second call with the same docs must not append another paragraph or duplicate links.
	secondPass, err := AppendDocumentLinksToFaqKdoc(withLinks, docs)
	if err != nil {
		t.Fatalf("second AppendDocumentLinksToFaqKdoc failed: %v", err)
	}
	assertValidKDoc(t, secondPass)
	if len(secondPass["content"].([]any)) != len(withLinks["content"].([]any)) {
		t.Fatalf("expected idempotent block count %d, got %d", len(withLinks["content"].([]any)), len(secondPass["content"].([]any)))
	}
	linksAfter, issuesAfter := kdoc.InspectDocumentLinks(secondPass)
	if len(issuesAfter) != 0 || len(linksAfter) != 2 {
		t.Fatalf("expected 2 links and 0 issues after idempotent pass, got %d / %+v", len(linksAfter), issuesAfter)
	}

	// Incremental third call with one existing + one new doc only appends the new doc without colliding IDs.
	thirdPass, err := AppendDocumentLinksToFaqKdoc(secondPass, []FaqLinkedDocument{
		{DocumentID: "doc_auth", Title: "Authentication Guide"},
		{DocumentID: "doc_audit", Title: "Audit Logs"},
	})
	if err != nil {
		t.Fatalf("incremental AppendDocumentLinksToFaqKdoc failed: %v", err)
	}
	assertValidKDoc(t, thirdPass)
	linksThird, issuesThird := kdoc.InspectDocumentLinks(thirdPass)
	if len(issuesThird) != 0 || len(linksThird) != 3 {
		t.Fatalf("expected 3 links and 0 issues after incremental append, got %d / %+v", len(linksThird), issuesThird)
	}

	// Invalid documentId must fail closed.
	if _, err := AppendDocumentLinksToFaqKdoc(original, []FaqLinkedDocument{{DocumentID: "bad id!"}}); err == nil {
		t.Fatalf("expected error for invalid documentId")
	}
}

func TestSummarizeOpenAPIContract_OperationBoundaryTruncation(t *testing.T) {
	ops := make([]coreapi.ApiContractOperation, 0, 120)
	for i := 0; i < 120; i++ {
		opID := "op_" + strings.Repeat("x", 3) + "_" + string(rune('a'+(i%26))) + "_" + string(rune('0'+(i/26)))
		if i < 10 {
			opID = "coreOp" + string(rune('0'+i))
		}
		ops = append(ops, coreapi.ApiContractOperation{
			Method:      "POST",
			Path:        "/v1/resources/" + opID,
			OperationId: nullable.NewNullableWithValue(opID),
			Summary:     nullable.NewNullableWithValue("Execute operation " + opID),
			Description: nullable.NewNullableWithValue(strings.Repeat("Detailed request validation rule and response contract behavior. ", 8)),
			Deprecated:  i == 0, // First op is deprecated to verify non-deprecated ops are prioritized.
			Tags:        []string{"Resources"},
			Parameters: []coreapi.ApiContractParameter{
				{
					Name:     "workspaceId",
					In:       coreapi.ApiContractParameterIn("path"),
					Required: true,
					Schema:   coreapi.ApiContractTypeRef{Type: "string"},
				},
			},
			RequestBody: nullable.NewNullableWithValue(coreapi.ApiContractRequestBody{
				Required:     true,
				ContentTypes: []string{"application/json"},
				Schema: coreapi.ApiContractTypeRef{
					Type: "object",
					Ref:  nullable.NewNullableWithValue("#/components/schemas/CreateItemInput"),
				},
			}),
			Responses: []coreapi.ApiContractResponse{
				{
					Status:       "201",
					Description:  nullable.NewNullableWithValue("Created"),
					ContentTypes: []string{"application/json"},
					Schema:       coreapi.ApiContractTypeRef{Type: "object"},
				},
			},
		})
	}

	contract := &coreapi.ApiDefinitionContract{
		ApiDefinitionId: coreapi.Id("apidef_1"),
		Revision:        coreapi.RevisionNumber(3),
		ApiVersion:      "2.1.0",
		OpenapiVersion:  "3.1.0",
		Servers: []coreapi.ApiContractServer{
			{Url: "https://api.example.com/v1", Description: nullable.NewNullableWithValue("Production")},
		},
		SecuritySchemes: []coreapi.ApiContractSecurityScheme{
			{
				Name:         "bearerAuth",
				Type:         coreapi.ApiContractSecuritySchemeType("http"),
				Scheme:       nullable.NewNullableWithValue("bearer"),
				BearerFormat: nullable.NewNullableWithValue("JWT"),
			},
		},
		Schemas: []coreapi.ApiContractSchema{
			{
				Name:     "CreateItemInput",
				Type:     "object",
				Required: []string{"name"},
				Properties: []coreapi.ApiContractSchemaProperty{
					{Name: "name", Type: "string"},
					{Name: "enabled", Type: "boolean"},
				},
			},
		},
		Operations: ops,
	}

	res, err := SummarizeOpenAPIContract(ApiContractSummaryInput{
		ApiDefinitionID: "apidef_1",
		Revision:        3,
		ApiTitle:        "Orders API",
		Contract:        contract,
	})
	if err != nil {
		t.Fatalf("SummarizeOpenAPIContract failed: %v", err)
	}
	if !res.Truncated {
		t.Fatalf("expected large 120-operation contract to truncate at 48,000 chars")
	}
	if utf8.RuneCountInString(res.SummaryText) > CrossEntityContractBudgetRunes {
		t.Fatalf("summary exceeded 48,000 budget: got %d runes", utf8.RuneCountInString(res.SummaryText))
	}
	if len(res.Warnings) != 1 || res.Warnings[0].Code != "contract_truncated" {
		t.Fatalf("expected single contract_truncated warning, got %+v", res.Warnings)
	}
	// All 120 revision operationIds remain in the whitelist even when summary was truncated.
	if len(res.AllowedOperationIDs) != 120 {
		t.Fatalf("expected all 120 operationIds in AllowedOperationIDs, got %d", len(res.AllowedOperationIDs))
	}
	// Operation boundary check: every included op must appear with its responses line intact.
	if len(res.IncludedOperationIDs) == 0 || len(res.IncludedOperationIDs) >= 120 {
		t.Fatalf("expected partial operation inclusion, got %d", len(res.IncludedOperationIDs))
	}
	// Deprecated op (coreOp0) should be pushed after active ops and excluded first.
	for _, inc := range res.IncludedOperationIDs {
		if inc == "coreOp0" {
			t.Fatalf("expected deprecated coreOp0 to be deprioritized past truncation boundary")
		}
	}
	if !strings.Contains(res.SummaryText, "https://api.example.com/v1") || !strings.Contains(res.SummaryText, "bearerAuth") {
		t.Fatalf("expected server and security scheme in summary header:\n%s", res.SummaryText)
	}

	// Subset filtering must reject unknown operationId.
	if _, err := SummarizeOpenAPIContract(ApiContractSummaryInput{
		ApiDefinitionID: "apidef_1",
		Revision:        3,
		Contract:        contract,
		OperationIDs:    []string{"coreOp1", "nonExistentOp"},
	}); err == nil {
		t.Fatalf("expected error for unknown requested operationId")
	}
}

func TestConvertApiGuideOutputToKDoc_ApiRefWhitelistAndDegradation(t *testing.T) {
	allowed := map[string]struct{}{
		"createOrder": {},
		"getOrder":    {},
	}

	raw := "```json\n" + `{
		"title": "Orders Quickstart <script>alert(1)</script>",
		"suggestedSlug": "Orders Quickstart!! / v1",
		"blocks": [
			{"type": "heading", "id": "dup_1", "attrs": {"level": 2}, "content": [{"type": "text", "text": "Step-by-step integration"}]},
			{"type": "apiRef", "id": "dup_1", "attrs": {"apiDefinitionId": "api_orders", "operationId": "createOrder"}},
			{"type": "steps", "id": "steps_1", "content": [
				{"type": "step", "id": "step_1", "content": [
					{"type": "paragraph", "id": "p_s1", "content": [{"type": "text", "text": "Fetch order details:"}]},
					{"type": "apiRef", "id": "ref_valid_nested", "attrs": {"apiDefinitionId": "api_orders", "operationId": "getOrder"}}
				]}
			]},
			{"type": "apiRef", "id": "ref_hallucinated", "attrs": {"apiDefinitionId": "api_orders", "operationId": "deleteAllOrders"}},
			{"type": "apiRef", "id": "ref_wrong_api", "attrs": {"apiDefinitionId": "other_api", "operationId": "createOrder"}},
			{"type": "apiRef", "id": "ref_empty_op", "attrs": {"apiDefinitionId": "api_orders"}},
			{"type": "paragraph", "id": "p_inline_ref", "content": [
				{"type": "text", "text": "Inline ref: "},
				{"type": "apiRef", "attrs": {"apiDefinitionId": "api_orders", "operationId": "fakeInlineOp"}}
			]},
			{"type": "documentRef", "id": "forged_doc_ref", "attrs": {"documentId": "doc_secret", "blockId": "b1"}}
		]
	}` + "\n```"

	res, err := ParseApiGuideLLMOutput(raw, "api_orders", 2, allowed, "Fallback Title")
	if err != nil {
		t.Fatalf("ParseApiGuideLLMOutput failed: %v", err)
	}
	assertValidKDoc(t, res.Body)

	if res.Title != "Orders Quickstart" {
		t.Fatalf("expected sanitized title 'Orders Quickstart', got %q", res.Title)
	}
	if !contentSlugRe.MatchString(res.SuggestedSlug) {
		t.Fatalf("expected valid ContentSlug, got %q", res.SuggestedSlug)
	}
	if len(res.ReferencedOperationIDs) != 2 || res.ReferencedOperationIDs[0] != "createOrder" || res.ReferencedOperationIDs[1] != "getOrder" {
		t.Fatalf("expected exact whitelisted referencedOperationIds [createOrder getOrder], got %+v", res.ReferencedOperationIDs)
	}
	// Expect 4 invalid_api_ref_stripped warnings (hallucinated, wrong_api, empty_op, inline fakeInlineOp).
	strippedCount := 0
	for _, w := range res.Warnings {
		if w.Code == "invalid_api_ref_stripped" {
			strippedCount++
		}
	}
	if strippedCount != 4 {
		t.Fatalf("expected 4 invalid_api_ref_stripped warnings, got %d (%+v)", strippedCount, res.Warnings)
	}

	rawBody, _ := json.Marshal(res.Body)
	bodyStr := string(rawBody)
	for _, forbidden := range []string{"deleteAllOrders", "other_api", "fakeInlineOp", "documentRef", "<script"} {
		if forbidden == "deleteAllOrders" || forbidden == "fakeInlineOp" {
			// Degraded to inline code text, must NOT appear inside an apiRef node.
			continue
		}
		if strings.Contains(bodyStr, forbidden) {
			t.Fatalf("forbidden token %q leaked into guide KDoc: %s", forbidden, bodyStr)
		}
	}

	// Verify hallucinated operationId was downgraded to inline code paragraph rather than an apiRef node.
	blocks := res.Body["content"].([]any)
	apiRefOps := []string{}
	sawInlineCodeDowngrade := false
	var walk func(any)
	walk = func(val any) {
		m, ok := val.(map[string]any)
		if !ok {
			return
		}
		if m["type"] == "apiRef" {
			attrs := m["attrs"].(map[string]any)
			apiRefOps = append(apiRefOps, attrs["operationId"].(string))
		}
		if m["type"] == "text" && m["text"] == "deleteAllOrders" {
			if marks, ok := m["marks"].([]any); ok && len(marks) == 1 {
				if mk, ok := marks[0].(map[string]any); ok && mk["type"] == "code" {
					sawInlineCodeDowngrade = true
				}
			}
		}
		for _, ch := range asAnySlice(m["content"]) {
			walk(ch)
		}
	}
	walk(map[string]any{"content": blocks})
	if len(apiRefOps) != 2 {
		t.Fatalf("expected only 2 valid apiRef nodes remaining, got %+v", apiRefOps)
	}
	if !sawInlineCodeDowngrade {
		t.Fatalf("expected hallucinated deleteAllOrders apiRef to be downgraded to inline code: %s", bodyStr)
	}

	// Regression check: standard ConvertAuthoringOutputToKDoc must STILL forbid apiRef.
	stdRes, err := ConvertAuthoringOutputToKDoc(`[{"type":"apiRef","id":"a1","attrs":{"apiDefinitionId":"api_orders","operationId":"createOrder"}}]`, ConvertOptions{})
	if err != nil {
		t.Fatalf("standard ConvertAuthoringOutputToKDoc failed: %v", err)
	}
	stdBytes, _ := json.Marshal(stdRes.Document)
	if strings.Contains(string(stdBytes), `"type":"apiRef"`) {
		t.Fatalf("standard authoring mode must continue stripping apiRef: %s", stdBytes)
	}
}

func TestCrossEntityWithMockChatServer(t *testing.T) {
	var seenFeature string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var reqBody map[string]any
		if err := json.NewDecoder(r.Body).Decode(&reqBody); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		msgs, _ := reqBody["messages"].([]any)
		sysMsg := msgs[0].(map[string]any)["content"].(string)

		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(sysMsg, "FAQ extraction assistant") {
			seenFeature = "faq"
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "mock-chat-v1",
				"choices": []any{
					map[string]any{
						"finish_reason": "stop",
						"message": map[string]any{
							"role":    "assistant",
							"content": `{"items":[{"question":"How is SSO enabled?","answer":"Configure OIDC in Organization Settings.","sourceDocumentIds":["doc_sso"]}]}`,
						},
					},
				},
				"usage": map[string]any{"prompt_tokens": 120, "completion_tokens": 30, "total_tokens": 150},
			})
			return
		}
		seenFeature = "guide"
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "mock-chat-v1",
			"choices": []any{
				map[string]any{
					"finish_reason": "stop",
					"message": map[string]any{
						"role":    "assistant",
						"content": `{"title":"Billing API Guide","suggestedSlug":"billing-api-guide","blocks":[{"type":"apiRef","attrs":{"apiDefinitionId":"api_bill","operationId":"listInvoices"}},{"type":"apiRef","attrs":{"apiDefinitionId":"api_bill","operationId":"inventedOp"}}]}`,
					},
				},
			},
			"usage": map[string]any{"prompt_tokens": 200, "completion_tokens": 45, "total_tokens": 245},
		})
	}))
	defer srv.Close()

	client := NewClient(EnvConfig{AllowLoopback: true, AllowPrivate: true})
	ep := ResolvedEndpoint{
		Capability: CapabilityChat,
		Source:     SourceOrganization,
		BaseURL:    srv.URL + "/v1",
		Model:      "mock-chat-v1",
	}

	// 1. FAQ pipeline end-to-end
	faqRes, err := GenerateFaqDraftsWithChat(context.Background(), client, ep, GenerateFaqDraftsInput{
		Locale:   "en",
		MaxItems: 4,
		Documents: []CrossEntitySourceDocument{
			{DocumentID: "doc_sso", Title: "SSO Guide", Body: testKDocDoc(testPara("p1", "Configure OIDC in Organization Settings."))},
		},
	})
	if err != nil {
		t.Fatalf("GenerateFaqDraftsWithChat failed: %v", err)
	}
	if seenFeature != "faq" || len(faqRes.Items) != 1 || faqRes.Usage.TotalTokens != 150 {
		t.Fatalf("unexpected FAQ result: %+v", faqRes)
	}
	assertValidKDoc(t, faqRes.Items[0].AnswerKdoc)

	// 2. API Guide pipeline end-to-end
	guideRes, err := GenerateApiGuideWithChat(context.Background(), client, ep, GenerateApiGuideInput{
		ApiDefinitionID: "api_bill",
		Revision:        4,
		ApiTitle:        "Billing",
		Locale:          "en",
		GuideStyle:      "quickstart",
		Contract: &coreapi.ApiDefinitionContract{
			ApiDefinitionId: "api_bill",
			Revision:        4,
			Operations: []coreapi.ApiContractOperation{
				{Method: "GET", Path: "/invoices", OperationId: nullable.NewNullableWithValue("listInvoices")},
			},
		},
	})
	if err != nil {
		t.Fatalf("GenerateApiGuideWithChat failed: %v", err)
	}
	if seenFeature != "guide" || guideRes.SourceRevision != 4 || guideRes.Usage.TotalTokens != 245 {
		t.Fatalf("unexpected guide result: %+v", guideRes)
	}
	if len(guideRes.ReferencedOperationIDs) != 1 || guideRes.ReferencedOperationIDs[0] != "listInvoices" {
		t.Fatalf("expected only listInvoices preserved, got %+v", guideRes.ReferencedOperationIDs)
	}
	if len(guideRes.Warnings) != 1 || guideRes.Warnings[0].Code != "invalid_api_ref_stripped" {
		t.Fatalf("expected invalid_api_ref_stripped warning, got %+v", guideRes.Warnings)
	}
	assertValidKDoc(t, guideRes.Body)
}

func TestSanitizeApiGuideKDocAndMalformedGuideJSON(t *testing.T) {
	allowed := map[string]struct{}{"getUser": {}}
	editedBody := testKDocDoc(
		testHeading("h1", 2, "Users"),
		map[string]any{
			"type": "apiRef",
			"id":   "valid_ref",
			"attrs": map[string]any{
				"apiDefinitionId": "api_users",
				"operationId":     "getUser",
			},
		},
		map[string]any{
			"type": "apiRef",
			"id":   "tampered_ref",
			"attrs": map[string]any{
				"apiDefinitionId": "api_users",
				"operationId":     "dropUsers",
			},
		},
	)
	sanitized, err := SanitizeApiGuideKDoc(editedBody, ApiGuideConvertOptions{
		ApiDefinitionID:     "api_users",
		AllowedOperationIDs: allowed,
	})
	if err != nil {
		t.Fatalf("SanitizeApiGuideKDoc failed: %v", err)
	}
	assertValidKDoc(t, sanitized.Document)
	if len(sanitized.ReferencedOperationIDs) != 1 || sanitized.ReferencedOperationIDs[0] != "getUser" {
		t.Fatalf("expected only getUser retained, got %+v", sanitized.ReferencedOperationIDs)
	}
	if len(sanitized.Warnings) != 1 || sanitized.Warnings[0].Code != "invalid_api_ref_stripped" {
		t.Fatalf("expected 1 invalid_api_ref_stripped warning, got %+v", sanitized.Warnings)
	}

	// Malformed JSON and empty strings must fail with INVALID_RESPONSE.
	for _, bad := range []string{"", `{"title":"broken","blocks":[`, "```json\n{\"blocks\": [\n```"} {
		_, err := ParseApiGuideLLMOutput(bad, "api_users", 1, allowed, "Fallback")
		if err == nil {
			t.Fatalf("expected error for malformed guide payload %q", bad)
		}
		upErr, ok := err.(*UpstreamError)
		if !ok || upErr.DiagnosticCode != "INVALID_RESPONSE" {
			t.Fatalf("expected UpstreamError INVALID_RESPONSE for %q, got %T %v", bad, err, err)
		}
	}
}

func TestParseApiGuideLLMOutput_TypedEnvelopeMismatchFailsHonestly(t *testing.T) {
	allowed := map[string]struct{}{"getUser": {}}
	// Well-formed JSON whose `blocks` field carries the wrong type must name the
	// broken envelope instead of silently unmarshalling an empty struct and
	// reporting "missing body/blocks/content".
	_, err := ParseApiGuideLLMOutput(`{"blocks":"not-an-array"}`, "api_users", 1, allowed, "Fallback")
	if err == nil {
		t.Fatalf("expected error for type-mismatched guide envelope")
	}
	upErr, ok := err.(*UpstreamError)
	if !ok || upErr.DiagnosticCode != "INVALID_RESPONSE" {
		t.Fatalf("expected UpstreamError INVALID_RESPONSE, got %T %v", err, err)
	}
	if !strings.Contains(upErr.Message, "malformed API guide JSON envelope") {
		t.Fatalf("expected envelope-level message, got %q", upErr.Message)
	}
}

func TestExtractKDocBlocksText_DrawingBlockOnlySafeTitle(t *testing.T) {
	doc := map[string]any{
		"type": "document",
		"content": []any{
			map[string]any{
				"type": "drawingBlock",
				"id":   "blk_d1",
				"attrs": map[string]any{
					"drawingId": "drw_secret_id",
					"version":   float64(4),
					"title":     "Payment\n  Gateway",
					"elements":  []any{map[string]any{"x": 100, "y": 200}},
				},
			},
		},
	}
	summary := summarizeKDocPlainText(doc, 200)
	if summary != "[Drawing: Payment Gateway]" {
		t.Fatalf("unexpected drawing summary: %q", summary)
	}
	for _, forbidden := range []string{"drw_secret_id", "elements", "100", "200"} {
		if strings.Contains(summary, forbidden) {
			t.Fatalf("summary leaked %q: %q", forbidden, summary)
		}
	}
}
