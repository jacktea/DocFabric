package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/oapi-codegen/nullable"
)

const (
	// CrossEntitySourceBudgetRunes is the hard character budget for combined
	// source documents in generate_faq_drafts (ADR-063 D2 / Spec §2.2).
	CrossEntitySourceBudgetRunes = 48000
	// CrossEntityContractBudgetRunes is the hard character budget for the
	// normalized OpenAPI contract summary in generate_api_guide (Spec §3.2).
	CrossEntityContractBudgetRunes = 48000
	// CrossEntityMaxSourceDocuments bounds sourceDocumentIds per FAQ draft job.
	CrossEntityMaxSourceDocuments = 5
	// CrossEntityMaxFaqItems bounds maxItems per FAQ draft job.
	CrossEntityMaxFaqItems = 15
	// CrossEntityDefaultFaqItems is the default maxItems when omitted.
	CrossEntityDefaultFaqItems = 6
	// CrossEntityMaxFaqQuestionRunes enforces CommitAiFaqDraftItem.question maxLength.
	CrossEntityMaxFaqQuestionRunes = 300
	// CrossEntityMaxGuideTitleRunes enforces AiGeneratedDocumentTitle maxLength.
	CrossEntityMaxGuideTitleRunes = 200
	// CrossEntityMaxGuideSlugRunes enforces ContentSlug maxLength.
	CrossEntityMaxGuideSlugRunes = 64
	// CrossEntityMaxGuidanceRunes bounds optional author guidance.
	CrossEntityMaxGuidanceRunes = 500
	// CrossEntityMaxCodeBlockExtractRunes prevents noisy huge code blocks from
	// exhausting source document budgets during FAQ extraction.
	CrossEntityMaxCodeBlockExtractRunes = 400
)

var contentSlugRe = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// CrossEntityWarning describes a non-fatal truncation or reference degradation
// surfaced to the author in ai_jobs.result_payload.warnings[].
type CrossEntityWarning struct {
	Code       string `json:"code"`
	DocumentID string `json:"documentId,omitempty"`
	Message    string `json:"message"`
}

// CrossEntitySourceDocument supplies one readable document's KDoc V1 body
// (strictly without annotations/comments) to the pure extraction engine.
type CrossEntitySourceDocument struct {
	DocumentID string         `json:"documentId"`
	Title      string         `json:"title"`
	Locale     string         `json:"locale,omitempty"`
	Body       map[string]any `json:"body"`
}

// ExtractedSourceDocument holds the budgeted plain-text representation of one
// source document ready for prompt assembly.
type ExtractedSourceDocument struct {
	DocumentID string `json:"documentId"`
	Title      string `json:"title"`
	Locale     string `json:"locale,omitempty"`
	Text       string `json:"text"`
	Truncated  bool   `json:"truncated"`
}

// GenerateFaqDraftsInput configures pure FAQ draft extraction over 1..5 docs.
type GenerateFaqDraftsInput struct {
	Locale      string
	MaxItems    int
	Guidance    string
	Documents   []CrossEntitySourceDocument
	TotalBudget int // Optional override; defaults to CrossEntitySourceBudgetRunes (48,000).
}

// GeneratedFaqDraftItem represents one validated candidate FAQ stored in
// ai_jobs.result_payload.items[].
type GeneratedFaqDraftItem struct {
	DraftKey                   string         `json:"draftKey"`
	Question                   string         `json:"question"`
	AnswerKdoc                 map[string]any `json:"answerKdoc"`
	AnswerSummary              string         `json:"answerSummary"`
	SuggestedSourceDocumentIDs []string       `json:"suggestedSourceDocumentIds"`
}

// GenerateFaqDraftsResult is the full structured outcome of generate_faq_drafts.
type GenerateFaqDraftsResult struct {
	Items    []GeneratedFaqDraftItem `json:"items"`
	Warnings []CrossEntityWarning    `json:"warnings"`
	Model    string                  `json:"model,omitempty"`
	Usage    TokenUsage              `json:"usage,omitempty"`
}

// FaqLinkedDocument identifies one validated source Document to link at the
// end of a committed FAQ answer KDoc via a documentLink mark.
type FaqLinkedDocument struct {
	DocumentID string `json:"documentId"`
	Title      string `json:"title"`
	BlockID    string `json:"blockId,omitempty"`
}

// ApiContractSummaryInput configures OpenAPI normalized contract trimming.
type ApiContractSummaryInput struct {
	ApiDefinitionID string
	Revision        int
	ApiTitle        string
	ApiDescription  string
	Contract        *coreapi.ApiDefinitionContract
	OperationIDs    []string // Optional subset; every value must exist in Contract.Operations.
	TotalBudget     int      // Optional override; defaults to CrossEntityContractBudgetRunes (48,000).
}

// ApiContractSummaryResult holds the trimmed OpenAPI contract text alongside
// the exact Revision operationId whitelist and any truncation warning.
type ApiContractSummaryResult struct {
	SummaryText          string               `json:"summaryText"`
	AllowedOperationIDs  map[string]struct{}  `json:"-"`
	IncludedOperationIDs []string             `json:"includedOperationIds"`
	Truncated            bool                 `json:"truncated"`
	Warnings             []CrossEntityWarning `json:"warnings"`
}

// ApiGuideConvertOptions controls controlled KDoc conversion with an apiRef
// whitelist bound to a single ApiDefinitionRevision.
type ApiGuideConvertOptions struct {
	ApiDefinitionID     string
	AllowedOperationIDs map[string]struct{}
	IDPrefix            string
}

// ApiGuideConvertResult holds the validated KDoc V1 guide body along with
// referenced operation IDs and any invalid_api_ref_stripped warnings.
type ApiGuideConvertResult struct {
	Document               map[string]any
	ReferencedOperationIDs []string
	Warnings               []CrossEntityWarning
	DegradedCount          int
}

// GenerateApiGuideInput configures pure OpenAPI -> getting-started guide generation.
type GenerateApiGuideInput struct {
	ApiDefinitionID string
	Revision        int
	ApiTitle        string
	ApiDescription  string
	Locale          string
	GuideStyle      string // quickstart | integration | reference_overview
	Guidance        string
	OperationIDs    []string
	Contract        *coreapi.ApiDefinitionContract
	TotalBudget     int // Optional override; defaults to CrossEntityContractBudgetRunes (48,000).
}

// GenerateApiGuideResult is the staged result payload for generate_api_guide.
type GenerateApiGuideResult struct {
	Title                  string               `json:"title"`
	SuggestedSlug          string               `json:"suggestedSlug"`
	Body                   map[string]any       `json:"body"`
	Warnings               []CrossEntityWarning `json:"warnings"`
	SourceRevision         int                  `json:"sourceRevision"`
	ReferencedOperationIDs []string             `json:"referencedOperationIds"`
	Model                  string               `json:"model,omitempty"`
	Usage                  TokenUsage           `json:"usage,omitempty"`
}

// ExtractSourceDocumentsContext extracts structured plain text from 1..5 KDoc V1
// source documents (ignoring any annotation data) and enforces the 48,000-rune
// budget evenly across documents, emitting source_truncated warnings on cut.
func ExtractSourceDocumentsContext(docs []CrossEntitySourceDocument, totalBudget int) ([]ExtractedSourceDocument, []CrossEntityWarning, error) {
	if len(docs) == 0 {
		return nil, nil, errors.New("at least one source document is required")
	}
	deduped := make([]CrossEntitySourceDocument, 0, len(docs))
	seen := make(map[string]struct{}, len(docs))
	for _, doc := range docs {
		id := strings.TrimSpace(doc.DocumentID)
		if id == "" {
			return nil, nil, errors.New("source documentId must not be empty")
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		doc.DocumentID = id
		deduped = append(deduped, doc)
	}
	if len(deduped) > CrossEntityMaxSourceDocuments {
		return nil, nil, fmt.Errorf("at most %d source documents are allowed, got %d", CrossEntityMaxSourceDocuments, len(deduped))
	}

	budget := totalBudget
	if budget <= 0 {
		budget = CrossEntitySourceBudgetRunes
	}
	perDocQuota := budget / len(deduped)
	if perDocQuota < 1 {
		perDocQuota = 1
	}

	extracted := make([]ExtractedSourceDocument, 0, len(deduped))
	warnings := make([]CrossEntityWarning, 0)
	for _, doc := range deduped {
		fullText := extractKDocDocumentText(doc.Title, doc.Body)
		truncated := false
		if utf8.RuneCountInString(fullText) > perDocQuota {
			fullText = truncateTextCleanly(fullText, perDocQuota)
			truncated = true
			warnings = append(warnings, CrossEntityWarning{
				Code:       "source_truncated",
				DocumentID: doc.DocumentID,
				Message: fmt.Sprintf(
					"Source document %s exceeded per-document budget (%d characters) and was truncated.",
					doc.DocumentID, perDocQuota,
				),
			})
		}
		extracted = append(extracted, ExtractedSourceDocument{
			DocumentID: doc.DocumentID,
			Title:      strings.TrimSpace(doc.Title),
			Locale:     strings.TrimSpace(doc.Locale),
			Text:       fullText,
			Truncated:  truncated,
		})
	}
	return extracted, warnings, nil
}

// BuildFaqDraftsChatRequest constructs the grounded ChatRequest for extracting
// candidate FAQs from budgeted source documents.
func BuildFaqDraftsChatRequest(input GenerateFaqDraftsInput, extracted []ExtractedSourceDocument) (ChatRequest, error) {
	if len(extracted) == 0 {
		return ChatRequest{}, errors.New("extracted source documents must not be empty")
	}
	locale := strings.TrimSpace(input.Locale)
	if locale == "" {
		return ChatRequest{}, errors.New("locale is required")
	}
	maxItems := normalizeFaqMaxItems(input.MaxItems)
	guidance := truncateRunesRaw(strings.TrimSpace(input.Guidance), CrossEntityMaxGuidanceRunes)

	sysPrompt := "You are DocFabric's technical FAQ extraction assistant. " +
		"Generate concise, accurate Frequently Asked Questions strictly grounded in the provided source documents. " +
		"Never invent facts, endpoints, configuration keys, or documentIds. " +
		fmt.Sprintf("Write every question and answer in target locale %q. ", locale) +
		fmt.Sprintf("Generate at most %d high-value FAQ items. ", maxItems) +
		fmt.Sprintf("Each question must be 1..%d characters. ", CrossEntityMaxFaqQuestionRunes) +
		"Each answer must be clean prose or structured Markdown (headings, paragraphs, lists, tables, callouts, code blocks), with NO raw HTML, NO images, NO forged links, and NO fabricated entity references. " +
		"Return ONLY a valid JSON object with exact shape: " +
		"{\"items\":[{\"question\":\"...\",\"answer\":\"...\",\"sourceDocumentIds\":[\"doc_id\"]}]}. " +
		"Each item's sourceDocumentIds must only contain documentIds from the provided sources."

	var userPrompt strings.Builder
	fmt.Fprintf(&userPrompt, "Target Locale: %s\nMax Items: %d\n", locale, maxItems)
	if guidance != "" {
		fmt.Fprintf(&userPrompt, "Author Guidance: %s\n", guidance)
	}
	userPrompt.WriteString("\nSource Documents:\n")
	for i, doc := range extracted {
		title := doc.Title
		if title == "" {
			title = doc.DocumentID
		}
		fmt.Fprintf(&userPrompt, "\n--- Source [%d] documentId=%s title=%q ---\n%s\n", i+1, doc.DocumentID, title, doc.Text)
	}

	respFormat := "json_object"
	return ChatRequest{
		Messages: []ChatMessage{
			{Role: "system", Content: sysPrompt},
			{Role: "user", Content: userPrompt.String()},
		},
		ResponseFormat: &respFormat,
	}, nil
}

type rawFaqResponseEnvelope struct {
	Items  []rawFaqDraftItem `json:"items"`
	FAQs   []rawFaqDraftItem `json:"faqs"`
	Drafts []rawFaqDraftItem `json:"drafts"`
}

type rawFaqDraftItem struct {
	Question          string         `json:"question"`
	Answer            any            `json:"answer"`
	AnswerMarkdown    string         `json:"answerMarkdown"`
	AnswerParagraphs  []string       `json:"answerParagraphs"`
	AnswerKdoc        map[string]any `json:"answerKdoc"`
	SourceDocumentIDs []string       `json:"sourceDocumentIds"`
}

// ParseFaqDraftsLLMOutput tolerantly parses the model's JSON response (stripping
// Markdown code fences, commentary wrappers, and trailing commas), enforces
// question length 1..300, filters empty/invalid items, converts answers into
// validated KDoc V1, and returns at most maxItems items.
func ParseFaqDraftsLLMOutput(raw string, allowedSourceDocIDs []string, maxItems int) ([]GeneratedFaqDraftItem, error) {
	payload, err := extractJSONPayload(raw)
	if err != nil {
		return nil, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: fmt.Sprintf("malformed FAQ JSON response: %v", err)}
	}

	var rawItems []rawFaqDraftItem
	trimmed := strings.TrimSpace(string(payload))
	if strings.HasPrefix(trimmed, "[") {
		if err := json.Unmarshal(payload, &rawItems); err != nil {
			return nil, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "malformed FAQ JSON array"}
		}
	} else {
		var env rawFaqResponseEnvelope
		if err := json.Unmarshal(payload, &env); err != nil {
			return nil, &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "malformed FAQ JSON object"}
		}
		switch {
		case len(env.Items) > 0:
			rawItems = env.Items
		case len(env.FAQs) > 0:
			rawItems = env.FAQs
		case len(env.Drafts) > 0:
			rawItems = env.Drafts
		}
	}

	limit := normalizeFaqMaxItems(maxItems)
	allowedSet := make(map[string]struct{}, len(allowedSourceDocIDs))
	cleanAllowedOrder := make([]string, 0, len(allowedSourceDocIDs))
	for _, id := range allowedSourceDocIDs {
		trimmedID := strings.TrimSpace(id)
		if trimmedID == "" {
			continue
		}
		if _, ok := allowedSet[trimmedID]; !ok {
			allowedSet[trimmedID] = struct{}{}
			cleanAllowedOrder = append(cleanAllowedOrder, trimmedID)
		}
	}

	out := make([]GeneratedFaqDraftItem, 0, min(limit, len(rawItems)))
	for _, item := range rawItems {
		if len(out) >= limit {
			break
		}
		q := normalizeSingleLineText(item.Question)
		qLen := utf8.RuneCountInString(q)
		if qLen < 1 || qLen > CrossEntityMaxFaqQuestionRunes {
			continue
		}

		answerRaw := resolveRawFaqAnswer(item)
		if strings.TrimSpace(answerRaw) == "" {
			continue
		}
		convRes, convErr := ConvertAuthoringOutputToKDoc(answerRaw, ConvertOptions{
			IDPrefix: fmt.Sprintf("faq_ai_%d", len(out)+1),
		})
		if convErr != nil {
			continue
		}
		summary := summarizeKDocPlainText(convRes.Document, 200)
		if strings.TrimSpace(summary) == "" {
			continue
		}
		verdict, _ := kdoc.NewFormal().Validate(convRes.Document)
		if verdict != kdoc.VerdictValid {
			continue
		}

		suggestedDocs := filterAllowedSourceIDs(item.SourceDocumentIDs, allowedSet, cleanAllowedOrder)
		out = append(out, GeneratedFaqDraftItem{
			DraftKey:                   fmt.Sprintf("faq_%d", len(out)+1),
			Question:                   q,
			AnswerKdoc:                 convRes.Document,
			AnswerSummary:              summary,
			SuggestedSourceDocumentIDs: suggestedDocs,
		})
	}

	if len(out) == 0 {
		return nil, &UpstreamError{
			DiagnosticCode: "INVALID_RESPONSE",
			Message:        "no valid FAQ items found in model response",
		}
	}
	return out, nil
}

// GenerateFaqDraftsWithChat executes the full pure-Go Chat pipeline for
// generate_faq_drafts (extract + budget -> prompt -> ChatCompletion -> parse + KDoc validate).
func GenerateFaqDraftsWithChat(ctx context.Context, client *Client, ep ResolvedEndpoint, input GenerateFaqDraftsInput) (GenerateFaqDraftsResult, error) {
	if client == nil {
		return GenerateFaqDraftsResult{}, errors.New("ai client is nil")
	}
	extracted, warnings, err := ExtractSourceDocumentsContext(input.Documents, input.TotalBudget)
	if err != nil {
		return GenerateFaqDraftsResult{}, err
	}
	req, err := BuildFaqDraftsChatRequest(input, extracted)
	if err != nil {
		return GenerateFaqDraftsResult{}, err
	}
	req.Temperature = ep.Temperature
	req.MaxOutputTokens = ep.MaxOutputTokens

	resp, err := client.ChatCompletion(ctx, ep, req)
	if err != nil {
		return GenerateFaqDraftsResult{Model: ep.Model, Usage: resp.Usage, Warnings: warnings}, err
	}

	allowedIDs := make([]string, 0, len(extracted))
	for _, doc := range extracted {
		allowedIDs = append(allowedIDs, doc.DocumentID)
	}
	items, parseErr := ParseFaqDraftsLLMOutput(resp.Content, allowedIDs, input.MaxItems)
	if parseErr != nil {
		return GenerateFaqDraftsResult{Model: resp.Model, Usage: resp.Usage, Warnings: warnings}, parseErr
	}
	return GenerateFaqDraftsResult{
		Items:    items,
		Warnings: warnings,
		Model:    resp.Model,
		Usage:    resp.Usage,
	}, nil
}

// AppendDocumentLinksToFaqKdoc idempotently appends a controlled reference
// paragraph carrying valid documentLink marks (unique occurrenceId + documentId)
// at the tail of an FAQ answer KDoc, verifying the output via both
// kdoc.Validate and kdoc.InspectDocumentLinks.
func AppendDocumentLinksToFaqKdoc(body map[string]any, linkedDocs []FaqLinkedDocument) (map[string]any, error) {
	if len(body) == 0 {
		return nil, errors.New("faq answer kdoc body is empty")
	}
	normalized, err := roundTripJSON(body)
	if err != nil {
		return nil, fmt.Errorf("clone faq kdoc body: %w", err)
	}
	docMap, ok := normalized.(map[string]any)
	if !ok {
		return nil, errors.New("faq answer kdoc body must be a JSON object")
	}
	if verdict, issues := kdoc.NewFormal().Validate(docMap); verdict != kdoc.VerdictValid {
		return nil, fmt.Errorf("input faq kdoc is invalid: %v", issues)
	}

	existingLinks, existingLinkIssues := kdoc.InspectDocumentLinks(docMap)
	if len(existingLinkIssues) > 0 {
		return nil, fmt.Errorf("input faq kdoc has invalid document links: %v", existingLinkIssues)
	}

	existingDocIDs := make(map[string]bool, len(existingLinks))
	usedOccIDs := make(map[string]bool, len(existingLinks))
	for occID, link := range existingLinks {
		usedOccIDs[occID] = true
		if link.DocumentID != "" {
			existingDocIDs[link.DocumentID] = true
		}
	}

	toAppend := make([]FaqLinkedDocument, 0, len(linkedDocs))
	seenReqDocIDs := make(map[string]bool, len(linkedDocs))
	for _, doc := range linkedDocs {
		docID := strings.TrimSpace(doc.DocumentID)
		if !kdocNodeIDRe.MatchString(docID) {
			return nil, fmt.Errorf("invalid linked documentId %q", doc.DocumentID)
		}
		blockID := strings.TrimSpace(doc.BlockID)
		if blockID != "" && !kdocNodeIDRe.MatchString(blockID) {
			return nil, fmt.Errorf("invalid linked blockId %q", doc.BlockID)
		}
		if seenReqDocIDs[docID] || existingDocIDs[docID] {
			continue
		}
		seenReqDocIDs[docID] = true
		toAppend = append(toAppend, FaqLinkedDocument{
			DocumentID: docID,
			Title:      strings.TrimSpace(doc.Title),
			BlockID:    blockID,
		})
	}

	if len(toAppend) == 0 {
		return docMap, nil
	}

	usedBlockIDs := collectAllKDocIDs(docMap)
	paraID := allocateUniqueKDocID("faq_ref", usedBlockIDs)

	conv := &kdocConverter{}
	inlines := make([]any, 0, 1+len(toAppend)*2)
	inlines = append(inlines, map[string]any{
		"type": "text",
		"text": "参考文档：",
	})

	for idx, doc := range toAppend {
		if idx > 0 {
			inlines = append(inlines, map[string]any{
				"type": "text",
				"text": "、",
			})
		}
		cleanTitle, _ := conv.sanitizePlainText(doc.Title, false)
		label := normalizeSingleLineText(cleanTitle)
		if label == "" {
			label = doc.DocumentID
		}
		occID := allocateUniqueKDocID("occ_faq", usedOccIDs)
		attrs := map[string]any{
			"occurrenceId": occID,
			"documentId":   doc.DocumentID,
		}
		if doc.BlockID != "" {
			attrs["blockId"] = doc.BlockID
		}
		inlines = append(inlines, map[string]any{
			"type": "text",
			"text": label,
			"marks": []any{
				map[string]any{
					"type":  "documentLink",
					"attrs": attrs,
				},
			},
		})
	}

	content, _ := docMap["content"].([]any)
	content = append(content, map[string]any{
		"type":    "paragraph",
		"id":      paraID,
		"content": inlines,
	})
	docMap["content"] = content

	if verdict, issues := kdoc.NewFormal().Validate(docMap); verdict != kdoc.VerdictValid {
		return nil, fmt.Errorf("appended faq kdoc failed validation: %v", issues)
	}
	if _, linkIssues := kdoc.InspectDocumentLinks(docMap); len(linkIssues) > 0 {
		return nil, fmt.Errorf("appended faq kdoc failed documentLink inspection: %v", linkIssues)
	}
	return docMap, nil
}

// SummarizeOpenAPIContract extracts API metadata, Servers, SecuritySchemes, and
// selected (or prioritized) Operations from an exact ApiDefinitionContract,
// trimming strictly at operation boundaries when exceeding 48,000 runes and
// emitting a contract_truncated warning.
func SummarizeOpenAPIContract(input ApiContractSummaryInput) (ApiContractSummaryResult, error) {
	if input.Contract == nil {
		return ApiContractSummaryResult{}, errors.New("normalized contract is nil")
	}
	contract := input.Contract
	apiDefID := strings.TrimSpace(input.ApiDefinitionID)
	if apiDefID == "" {
		apiDefID = string(contract.ApiDefinitionId)
	}
	revision := input.Revision
	if revision <= 0 {
		revision = int(contract.Revision)
	}

	allowedOpIDs := make(map[string]struct{}, len(contract.Operations))
	opByID := make(map[string]coreapi.ApiContractOperation, len(contract.Operations))
	for _, op := range contract.Operations {
		if opID := nullableString(op.OperationId); opID != "" {
			allowedOpIDs[opID] = struct{}{}
			if _, exists := opByID[opID]; !exists {
				opByID[opID] = op
			}
		}
	}

	var selectedOps []coreapi.ApiContractOperation
	if len(input.OperationIDs) > 0 {
		seenReq := make(map[string]struct{}, len(input.OperationIDs))
		for _, rawID := range input.OperationIDs {
			opID := strings.TrimSpace(rawID)
			if opID == "" {
				return ApiContractSummaryResult{}, errors.New("requested operationId must not be empty")
			}
			if _, dup := seenReq[opID]; dup {
				continue
			}
			seenReq[opID] = struct{}{}
			op, exists := opByID[opID]
			if !exists {
				return ApiContractSummaryResult{}, fmt.Errorf("requested operationId %q not found in revision %d", opID, revision)
			}
			selectedOps = append(selectedOps, op)
		}
	} else {
		selectedOps = make([]coreapi.ApiContractOperation, len(contract.Operations))
		copy(selectedOps, contract.Operations)
		// Keep non-deprecated operations first in original contract order so
		// deprecated endpoints are trimmed first if the 48k budget is tight.
		sort.SliceStable(selectedOps, func(i, j int) bool {
			return !selectedOps[i].Deprecated && selectedOps[j].Deprecated
		})
	}

	schemaByName := make(map[string]coreapi.ApiContractSchema, len(contract.Schemas))
	for _, s := range contract.Schemas {
		schemaByName[s.Name] = s
	}

	budget := input.TotalBudget
	if budget <= 0 {
		budget = CrossEntityContractBudgetRunes
	}

	header := buildContractHeaderSummary(apiDefID, revision, input.ApiTitle, input.ApiDescription, contract)
	warnings := make([]CrossEntityWarning, 0)
	includedOpIDs := make([]string, 0, len(selectedOps))

	headerRunes := utf8.RuneCountInString(header)
	if headerRunes >= budget {
		trimmedHeader := truncateTextCleanly(header, budget)
		warnings = append(warnings, CrossEntityWarning{
			Code:    "contract_truncated",
			Message: fmt.Sprintf("API contract header exceeded %d characters; operations were truncated.", budget),
		})
		return ApiContractSummaryResult{
			SummaryText:          trimmedHeader,
			AllowedOperationIDs:  allowedOpIDs,
			IncludedOperationIDs: includedOpIDs,
			Truncated:            true,
			Warnings:             warnings,
		}, nil
	}

	var out strings.Builder
	out.WriteString(header)
	usedRunes := headerRunes
	truncated := false

	if len(selectedOps) > 0 {
		opsHeader := "\nOperations:\n"
		opsHeaderRunes := utf8.RuneCountInString(opsHeader)
		if usedRunes+opsHeaderRunes <= budget {
			out.WriteString(opsHeader)
			usedRunes += opsHeaderRunes
			for idx, op := range selectedOps {
				opBlock := formatContractOperationSummary(op, schemaByName)
				opRunes := utf8.RuneCountInString(opBlock)
				if usedRunes+opRunes > budget {
					truncated = true
					warnings = append(warnings, CrossEntityWarning{
						Code: "contract_truncated",
						Message: fmt.Sprintf(
							"API contract summary exceeded %d characters and was truncated at operation boundary (%d of %d operations included).",
							budget, idx, len(selectedOps),
						),
					})
					break
				}
				out.WriteString(opBlock)
				usedRunes += opRunes
				if opID := nullableString(op.OperationId); opID != "" {
					includedOpIDs = append(includedOpIDs, opID)
				}
			}
		} else {
			truncated = true
			warnings = append(warnings, CrossEntityWarning{
				Code:    "contract_truncated",
				Message: fmt.Sprintf("API contract summary exceeded %d characters; operations were truncated.", budget),
			})
		}
	}

	return ApiContractSummaryResult{
		SummaryText:          out.String(),
		AllowedOperationIDs:  allowedOpIDs,
		IncludedOperationIDs: includedOpIDs,
		Truncated:            truncated,
		Warnings:             warnings,
	}, nil
}

// BuildApiGuideChatRequest constructs the grounded ChatRequest for generating
// an API getting-started guide from a trimmed OpenAPI contract summary.
func BuildApiGuideChatRequest(input GenerateApiGuideInput, summary ApiContractSummaryResult) (ChatRequest, error) {
	apiDefID := strings.TrimSpace(input.ApiDefinitionID)
	if apiDefID == "" {
		return ChatRequest{}, errors.New("apiDefinitionId is required")
	}
	locale := strings.TrimSpace(input.Locale)
	if locale == "" {
		return ChatRequest{}, errors.New("locale is required")
	}
	style := normalizeGuideStyle(input.GuideStyle)
	guidance := truncateRunesRaw(strings.TrimSpace(input.Guidance), CrossEntityMaxGuidanceRunes)

	sysPrompt := "You are DocFabric's API technical documentation writer. " +
		"Generate a clear, accurate getting-started guide grounded strictly in the provided OpenAPI contract summary. " +
		fmt.Sprintf("Write in locale %q using guide style %q. ", locale, style) +
		"Allowed KDoc V1 blocks: heading, paragraph, bulletList, orderedList, codeBlock, callout, steps, table, divider, blockquote, and whitelisted apiRef nodes. " +
		fmt.Sprintf("When referencing an API endpoint with an apiRef block, you MUST use exact attrs {\"apiDefinitionId\":%q,\"operationId\":\"<exact operationId>\"} where operationId appears verbatim in the contract summary. ", apiDefID) +
		"Never invent operationIds, endpoints, servers, security schemes, raw HTML, images, or non-API references. " +
		"Return ONLY a single JSON object with exact shape: " +
		"{\"title\":\"...\",\"suggestedSlug\":\"kebab-case-slug\",\"blocks\":[{\"type\":\"heading\",\"attrs\":{\"level\":2},\"content\":[{\"type\":\"text\",\"text\":\"...\"}]},{\"type\":\"apiRef\",\"attrs\":{\"apiDefinitionId\":\"" + apiDefID + "\",\"operationId\":\"...\"}}]}."

	var userPrompt strings.Builder
	fmt.Fprintf(&userPrompt, "Target Locale: %s\nGuide Style: %s\nTarget ApiDefinitionId: %s\nRevision: %d\n", locale, style, apiDefID, input.Revision)
	if guidance != "" {
		fmt.Fprintf(&userPrompt, "Author Guidance: %s\n", guidance)
	}
	userPrompt.WriteString("\nOpenAPI Contract Summary:\n")
	userPrompt.WriteString(summary.SummaryText)

	respFormat := "json_object"
	return ChatRequest{
		Messages: []ChatMessage{
			{Role: "system", Content: sysPrompt},
			{Role: "user", Content: userPrompt.String()},
		},
		ResponseFormat: &respFormat,
	}, nil
}

// ConvertApiGuideOutputToKDoc converts structured JSON blocks/document or
// controlled Markdown into validated KDoc V1 while enforcing the exact
// ApiDefinitionID + Revision operationId whitelist for apiRef nodes.
func ConvertApiGuideOutputToKDoc(raw string, opts ApiGuideConvertOptions) (ApiGuideConvertResult, error) {
	apiDefID := strings.TrimSpace(opts.ApiDefinitionID)
	if !kdocNodeIDRe.MatchString(apiDefID) {
		return ApiGuideConvertResult{}, fmt.Errorf("invalid target apiDefinitionId %q", opts.ApiDefinitionID)
	}
	prefix := opts.IDPrefix
	if !kdocNodeIDRe.MatchString(prefix) {
		prefix = "api_guide_blk"
	}

	whitelist := &apiRefWhitelistConfig{
		apiDefinitionID:   apiDefID,
		allowedOperations: opts.AllowedOperationIDs,
		referencedSeen:    make(map[string]struct{}),
		warnings:          make([]CrossEntityWarning, 0),
	}
	conv := &kdocConverter{
		idPrefix:        prefix,
		usedIDs:         make(map[string]struct{}),
		apiRefWhitelist: whitelist,
	}

	var topBlocks []map[string]any
	trimmed := strings.TrimSpace(raw)
	if trimmed != "" {
		if structured, ok := tryParseStructuredKDoc(trimmed); ok {
			topBlocks = conv.convertStructuredTopLevel(structured)
		} else {
			lines := normalizeMarkdownLines(trimmed)
			topBlocks = conv.parseMarkdownBlocks(lines)
		}
	}

	return finalizeApiGuideKDoc(conv, whitelist, topBlocks, trimmed, prefix)
}

// SanitizeApiGuideKDoc re-validates and sanitizes an already-structured KDoc V1
// body against the controlled block set and exact apiRef whitelist (for both
// worker staging and Core commit-api-guide verification).
func SanitizeApiGuideKDoc(body map[string]any, opts ApiGuideConvertOptions) (ApiGuideConvertResult, error) {
	if len(body) == 0 {
		return ApiGuideConvertResult{}, errors.New("api guide body is empty")
	}
	apiDefID := strings.TrimSpace(opts.ApiDefinitionID)
	if !kdocNodeIDRe.MatchString(apiDefID) {
		return ApiGuideConvertResult{}, fmt.Errorf("invalid target apiDefinitionId %q", opts.ApiDefinitionID)
	}
	prefix := opts.IDPrefix
	if !kdocNodeIDRe.MatchString(prefix) {
		prefix = "api_guide_blk"
	}

	normalized, err := roundTripJSON(body)
	if err != nil {
		return ApiGuideConvertResult{}, fmt.Errorf("normalize api guide body: %w", err)
	}

	whitelist := &apiRefWhitelistConfig{
		apiDefinitionID:   apiDefID,
		allowedOperations: opts.AllowedOperationIDs,
		referencedSeen:    make(map[string]struct{}),
		warnings:          make([]CrossEntityWarning, 0),
	}
	conv := &kdocConverter{
		idPrefix:        prefix,
		usedIDs:         make(map[string]struct{}),
		apiRefWhitelist: whitelist,
	}

	topBlocks := conv.convertStructuredTopLevel(normalized)
	return finalizeApiGuideKDoc(conv, whitelist, topBlocks, "", prefix)
}

type rawApiGuideResponse struct {
	Title         string `json:"title"`
	SuggestedSlug string `json:"suggestedSlug"`
	Slug          string `json:"slug"`
	Body          any    `json:"body"`
	Blocks        []any  `json:"blocks"`
	Content       any    `json:"content"`
	BodyMarkdown  string `json:"bodyMarkdown"`
	Markdown      string `json:"markdown"`
}

// ParseApiGuideLLMOutput tolerantly parses the model's response for
// generate_api_guide, normalizes title & suggestedSlug, enforces the apiRef
// whitelist, and ensures 100% kdoc.Validate compliance.
func ParseApiGuideLLMOutput(raw string, apiDefinitionID string, revision int, allowedOperationIDs map[string]struct{}, fallbackTitle string) (GenerateApiGuideResult, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return GenerateApiGuideResult{}, &UpstreamError{
			DiagnosticCode: "INVALID_RESPONSE",
			Message:        "empty API guide response",
		}
	}

	opts := ApiGuideConvertOptions{
		ApiDefinitionID:     apiDefinitionID,
		AllowedOperationIDs: allowedOperationIDs,
		IDPrefix:            "api_guide",
	}

	// If the model responded with pure Markdown prose rather than JSON, convert
	// it safely unless it clearly attempted JSON (starts with {/[ or fenced json).
	if !looksLikeJSONPayload(trimmed) {
		convRes, err := ConvertApiGuideOutputToKDoc(trimmed, opts)
		if err != nil {
			return GenerateApiGuideResult{}, err
		}
		title := normalizeGuideTitle(fallbackTitle, "API Getting Started Guide")
		return GenerateApiGuideResult{
			Title:                  title,
			SuggestedSlug:          normalizeGuideSlug("", title, revision),
			Body:                   convRes.Document,
			Warnings:               convRes.Warnings,
			SourceRevision:         revision,
			ReferencedOperationIDs: convRes.ReferencedOperationIDs,
		}, nil
	}

	payload, err := extractJSONPayload(trimmed)
	if err != nil {
		return GenerateApiGuideResult{}, &UpstreamError{
			DiagnosticCode: "INVALID_RESPONSE",
			Message:        fmt.Sprintf("malformed API guide JSON response: %v", err),
		}
	}

	var parsedMap map[string]any
	if err := json.Unmarshal(payload, &parsedMap); err != nil {
		// Also accept top-level block array if the model omitted the wrapper object.
		var rawArr []any
		if arrErr := json.Unmarshal(payload, &rawArr); arrErr != nil {
			return GenerateApiGuideResult{}, &UpstreamError{
				DiagnosticCode: "INVALID_RESPONSE",
				Message:        "malformed API guide JSON object",
			}
		}
		convRes, convErr := SanitizeApiGuideKDoc(map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": rawArr,
		}, opts)
		if convErr != nil {
			return GenerateApiGuideResult{}, convErr
		}
		title := normalizeGuideTitle(fallbackTitle, "API Getting Started Guide")
		return GenerateApiGuideResult{
			Title:                  title,
			SuggestedSlug:          normalizeGuideSlug("", title, revision),
			Body:                   convRes.Document,
			Warnings:               convRes.Warnings,
			SourceRevision:         revision,
			ReferencedOperationIDs: convRes.ReferencedOperationIDs,
		}, nil
	}

	var env rawApiGuideResponse
	if err := json.Unmarshal(payload, &env); err != nil {
		// Fields are any/string typed, so a failure here means the envelope JSON
		// itself is broken; report it instead of silently parsing an empty struct.
		return GenerateApiGuideResult{}, &UpstreamError{
			DiagnosticCode: "INVALID_RESPONSE",
			Message:        fmt.Sprintf("malformed API guide JSON envelope: %v", err),
		}
	}

	var convRes ApiGuideConvertResult
	var convErr error
	switch {
	case env.Body != nil:
		switch bodyVal := env.Body.(type) {
		case map[string]any:
			convRes, convErr = SanitizeApiGuideKDoc(bodyVal, opts)
		case string:
			convRes, convErr = ConvertApiGuideOutputToKDoc(bodyVal, opts)
		default:
			convErr = &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "unsupported body type in API guide JSON"}
		}
	case len(env.Blocks) > 0:
		convRes, convErr = SanitizeApiGuideKDoc(map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": env.Blocks,
		}, opts)
	case env.Content != nil:
		switch cVal := env.Content.(type) {
		case []any:
			convRes, convErr = SanitizeApiGuideKDoc(map[string]any{
				"schema":  "kdoc",
				"version": 1,
				"type":    "document",
				"content": cVal,
			}, opts)
		case string:
			convRes, convErr = ConvertApiGuideOutputToKDoc(cVal, opts)
		default:
			convErr = &UpstreamError{DiagnosticCode: "INVALID_RESPONSE", Message: "unsupported content type in API guide JSON"}
		}
	case strings.TrimSpace(env.BodyMarkdown) != "":
		convRes, convErr = ConvertApiGuideOutputToKDoc(env.BodyMarkdown, opts)
	case strings.TrimSpace(env.Markdown) != "":
		convRes, convErr = ConvertApiGuideOutputToKDoc(env.Markdown, opts)
	default:
		return GenerateApiGuideResult{}, &UpstreamError{
			DiagnosticCode: "INVALID_RESPONSE",
			Message:        "API guide JSON missing body/blocks/content",
		}
	}
	if convErr != nil {
		return GenerateApiGuideResult{}, convErr
	}

	title := normalizeGuideTitle(env.Title, fallbackTitle)
	if title == "" {
		title = "API Getting Started Guide"
	}
	rawSlug := firstNonEmptyTrimmed(env.SuggestedSlug, env.Slug)
	slug := normalizeGuideSlug(rawSlug, title, revision)

	return GenerateApiGuideResult{
		Title:                  title,
		SuggestedSlug:          slug,
		Body:                   convRes.Document,
		Warnings:               convRes.Warnings,
		SourceRevision:         revision,
		ReferencedOperationIDs: convRes.ReferencedOperationIDs,
	}, nil
}

// GenerateApiGuideWithChat executes the full pure-Go Chat pipeline for
// generate_api_guide (contract trim -> prompt -> ChatCompletion -> whitelist KDoc).
func GenerateApiGuideWithChat(ctx context.Context, client *Client, ep ResolvedEndpoint, input GenerateApiGuideInput) (GenerateApiGuideResult, error) {
	if client == nil {
		return GenerateApiGuideResult{}, errors.New("ai client is nil")
	}
	summary, err := SummarizeOpenAPIContract(ApiContractSummaryInput{
		ApiDefinitionID: input.ApiDefinitionID,
		Revision:        input.Revision,
		ApiTitle:        input.ApiTitle,
		ApiDescription:  input.ApiDescription,
		Contract:        input.Contract,
		OperationIDs:    input.OperationIDs,
		TotalBudget:     input.TotalBudget,
	})
	if err != nil {
		return GenerateApiGuideResult{}, err
	}
	req, err := BuildApiGuideChatRequest(input, summary)
	if err != nil {
		return GenerateApiGuideResult{}, err
	}
	req.Temperature = ep.Temperature
	req.MaxOutputTokens = ep.MaxOutputTokens

	resp, err := client.ChatCompletion(ctx, ep, req)
	if err != nil {
		return GenerateApiGuideResult{
			Warnings:       summary.Warnings,
			SourceRevision: input.Revision,
			Model:          ep.Model,
			Usage:          resp.Usage,
		}, err
	}

	fallbackTitle := strings.TrimSpace(input.ApiTitle)
	if fallbackTitle != "" {
		fallbackTitle += " Guide"
	} else {
		fallbackTitle = "API Getting Started Guide"
	}
	parsed, parseErr := ParseApiGuideLLMOutput(resp.Content, input.ApiDefinitionID, input.Revision, summary.AllowedOperationIDs, fallbackTitle)
	if parseErr != nil {
		return GenerateApiGuideResult{
			Warnings:       summary.Warnings,
			SourceRevision: input.Revision,
			Model:          resp.Model,
			Usage:          resp.Usage,
		}, parseErr
	}

	combinedWarnings := make([]CrossEntityWarning, 0, len(summary.Warnings)+len(parsed.Warnings))
	combinedWarnings = append(combinedWarnings, summary.Warnings...)
	combinedWarnings = append(combinedWarnings, parsed.Warnings...)
	parsed.Warnings = combinedWarnings
	parsed.Model = resp.Model
	parsed.Usage = resp.Usage
	return parsed, nil
}

// -----------------------------------------------------------------------------
// Internal KDoc whitelist helpers (coupled cleanly to kdocConverter in pkg ai)
// -----------------------------------------------------------------------------

func (c *kdocConverter) sanitizeAllowedAPIRefBlock(m map[string]any) map[string]any {
	attrs, _ := m["attrs"].(map[string]any)
	apiDefID := strings.TrimSpace(stringValue(attrs["apiDefinitionId"]))
	opID := strings.TrimSpace(stringValue(attrs["operationId"]))

	if apiDefID == c.apiRefWhitelist.apiDefinitionID &&
		kdocNodeIDRe.MatchString(apiDefID) &&
		opID != "" {
		if _, allowed := c.apiRefWhitelist.allowedOperations[opID]; allowed {
			if _, seen := c.apiRefWhitelist.referencedSeen[opID]; !seen {
				c.apiRefWhitelist.referencedSeen[opID] = struct{}{}
				c.apiRefWhitelist.referencedOrder = append(c.apiRefWhitelist.referencedOrder, opID)
			}
			return map[string]any{
				"type": "apiRef",
				"id":   c.candidateID(m["id"]),
				"attrs": map[string]any{
					"apiDefinitionId": apiDefID,
					"operationId":     opID,
				},
			}
		}
	}

	c.degraded++
	c.apiRefWhitelist.warnings = append(c.apiRefWhitelist.warnings, CrossEntityWarning{
		Code:    "invalid_api_ref_stripped",
		Message: fmt.Sprintf("Stripped invalid apiRef (apiDefinitionId=%q, operationId=%q) outside revision whitelist.", apiDefID, opID),
	})
	if opID != "" {
		cleanOpID, _ := c.sanitizePlainText(opID, false)
		cleanOpID = normalizeSingleLineText(cleanOpID)
		if cleanOpID != "" {
			return map[string]any{
				"type": "paragraph",
				"id":   c.nextID(),
				"content": []any{
					map[string]any{
						"type":  "text",
						"text":  cleanOpID,
						"marks": []any{map[string]any{"type": "code"}},
					},
				},
			}
		}
	}
	return nil
}

func (c *kdocConverter) degradeInlineAPIRef(m map[string]any) map[string]any {
	attrs, _ := m["attrs"].(map[string]any)
	apiDefID := strings.TrimSpace(stringValue(attrs["apiDefinitionId"]))
	opID := strings.TrimSpace(stringValue(attrs["operationId"]))

	c.degraded++
	_, allowed := c.apiRefWhitelist.allowedOperations[opID]
	if apiDefID != c.apiRefWhitelist.apiDefinitionID || opID == "" || !allowed {
		c.apiRefWhitelist.warnings = append(c.apiRefWhitelist.warnings, CrossEntityWarning{
			Code:    "invalid_api_ref_stripped",
			Message: fmt.Sprintf("Stripped invalid inline apiRef (apiDefinitionId=%q, operationId=%q) outside revision whitelist.", apiDefID, opID),
		})
	}
	if opID == "" {
		return nil
	}
	cleanOpID, _ := c.sanitizePlainText(opID, false)
	cleanOpID = normalizeSingleLineText(cleanOpID)
	if cleanOpID == "" {
		return nil
	}
	return map[string]any{
		"type":  "text",
		"text":  cleanOpID,
		"marks": []any{map[string]any{"type": "code"}},
	}
}

func finalizeApiGuideKDoc(
	conv *kdocConverter,
	whitelist *apiRefWhitelistConfig,
	topBlocks []map[string]any,
	rawFallback string,
	prefix string,
) (ApiGuideConvertResult, error) {
	content := make([]any, 0, len(topBlocks))
	for _, blk := range topBlocks {
		conv.ensureUniqueIDs(blk, false)
		content = append(content, blk)
	}
	doc := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": content,
	}
	normalized, err := roundTripJSON(doc)
	if err != nil {
		return ApiGuideConvertResult{}, err
	}
	docMap, _ := normalized.(map[string]any)
	verdict, issues := kdoc.NewFormal().Validate(docMap)
	if verdict != kdoc.VerdictValid {
		fallback := conv.safeFallbackDocument(rawFallback, prefix)
		fbNorm, fbErr := roundTripJSON(fallback)
		if fbErr != nil {
			return ApiGuideConvertResult{}, fmt.Errorf("api guide kdoc fallback marshal failed: %w", fbErr)
		}
		fbMap, _ := fbNorm.(map[string]any)
		fbVerdict, fbIssues := kdoc.NewFormal().Validate(fbMap)
		if fbVerdict != kdoc.VerdictValid {
			return ApiGuideConvertResult{}, fmt.Errorf("api guide kdoc validation failed after fallback: %v (%v)", issues, fbIssues)
		}
		return ApiGuideConvertResult{
			Document:               fbMap,
			ReferencedOperationIDs: []string{},
			Warnings:               whitelist.warnings,
			DegradedCount:          conv.degraded + 1,
		}, nil
	}

	refs := whitelist.referencedOrder
	if refs == nil {
		refs = []string{}
	}
	return ApiGuideConvertResult{
		Document:               docMap,
		ReferencedOperationIDs: refs,
		Warnings:               whitelist.warnings,
		DegradedCount:          conv.degraded,
	}, nil
}

// -----------------------------------------------------------------------------
// Plaintext KDoc extraction & budget helpers
// -----------------------------------------------------------------------------

func extractKDocDocumentText(title string, body map[string]any) string {
	var b strings.Builder
	if trimmed := strings.TrimSpace(title); trimmed != "" {
		b.WriteString("# ")
		b.WriteString(trimmed)
		b.WriteString("\n\n")
	}
	if len(body) > 0 {
		extractKDocBlocksText(&b, asAnySlice(body["content"]))
	}
	return strings.TrimSpace(b.String())
}

func extractKDocBlocksText(b *strings.Builder, blocks []any) {
	for _, raw := range blocks {
		blk, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		switch stringValue(blk["type"]) {
		case "heading":
			attrs, _ := blk["attrs"].(map[string]any)
			level := intValue(attrs["level"], 2)
			if level < 1 {
				level = 1
			} else if level > 6 {
				level = 6
			}
			if text := strings.TrimSpace(extractKDocInlinesText(asAnySlice(blk["content"]))); text != "" {
				b.WriteString(strings.Repeat("#", level))
				b.WriteByte(' ')
				b.WriteString(text)
				b.WriteByte('\n')
			}
		case "paragraph":
			if text := strings.TrimSpace(extractKDocInlinesText(asAnySlice(blk["content"]))); text != "" {
				b.WriteString(text)
				b.WriteByte('\n')
			}
		case "codeBlock":
			var cb strings.Builder
			for _, child := range asAnySlice(blk["content"]) {
				if cm, ok := child.(map[string]any); ok {
					cb.WriteString(stringValue(cm["text"]))
				}
			}
			code := strings.TrimSpace(cb.String())
			if code != "" {
				if utf8.RuneCountInString(code) > CrossEntityMaxCodeBlockExtractRunes {
					code = truncateTextCleanly(code, CrossEntityMaxCodeBlockExtractRunes) + "..."
				}
				b.WriteString("```\n")
				b.WriteString(code)
				b.WriteString("\n```\n")
			}
		case "mathBlock":
			if attrs, ok := blk["attrs"].(map[string]any); ok {
				if latex := strings.TrimSpace(stringValue(attrs["latex"])); latex != "" {
					b.WriteString(latex)
					b.WriteByte('\n')
				}
			}
		case "image":
			if attrs, ok := blk["attrs"].(map[string]any); ok {
				if alt := strings.TrimSpace(stringValue(attrs["altText"])); alt != "" {
					b.WriteString("[Image: ")
					b.WriteString(alt)
					b.WriteString("]\n")
				}
			}
		case "tab":
			if attrs, ok := blk["attrs"].(map[string]any); ok {
				if label := strings.TrimSpace(stringValue(attrs["label"])); label != "" {
					b.WriteString("## ")
					b.WriteString(label)
					b.WriteByte('\n')
				}
			}
			extractKDocBlocksText(b, asAnySlice(blk["content"]))
		case "details":
			if attrs, ok := blk["attrs"].(map[string]any); ok {
				if summary := strings.TrimSpace(stringValue(attrs["summary"])); summary != "" {
					b.WriteString(summary)
					b.WriteByte('\n')
				}
			}
			extractKDocBlocksText(b, asAnySlice(blk["content"]))
		case "table":
			for _, rawRow := range asAnySlice(blk["content"]) {
				row, ok := rawRow.(map[string]any)
				if !ok {
					continue
				}
				cells := make([]string, 0)
				for _, rawCell := range asAnySlice(row["content"]) {
					cell, ok := rawCell.(map[string]any)
					if !ok {
						continue
					}
					var cb strings.Builder
					extractKDocBlocksText(&cb, asAnySlice(cell["content"]))
					cellText := normalizeSingleLineText(cb.String())
					if cellText != "" {
						cells = append(cells, cellText)
					}
				}
				if len(cells) > 0 {
					b.WriteString(strings.Join(cells, " | "))
					b.WriteByte('\n')
				}
			}
		case "bulletList", "orderedList", "taskList":
			for idx, rawItem := range asAnySlice(blk["content"]) {
				item, ok := rawItem.(map[string]any)
				if !ok {
					continue
				}
				var ib strings.Builder
				extractKDocBlocksText(&ib, asAnySlice(item["content"]))
				itemText := strings.TrimSpace(ib.String())
				if itemText == "" {
					continue
				}
				switch stringValue(blk["type"]) {
				case "orderedList":
					fmt.Fprintf(b, "%d. %s\n", idx+1, itemText)
				case "taskList":
					attrs, _ := item["attrs"].(map[string]any)
					if checked, _ := attrs["checked"].(bool); checked {
						fmt.Fprintf(b, "- [x] %s\n", itemText)
					} else {
						fmt.Fprintf(b, "- [ ] %s\n", itemText)
					}
				default:
					fmt.Fprintf(b, "- %s\n", itemText)
				}
			}
		case "blockquote", "callout", "steps", "step", "tabs":
			extractKDocBlocksText(b, asAnySlice(blk["content"]))
		case "drawingBlock":
			// Surface only sanitized single-line title; never expose drawingId, version, or primitive coordinates.
			if attrs, ok := blk["attrs"].(map[string]any); ok {
				if title := normalizeSingleLineText(stringValue(attrs["title"])); title != "" {
					fmt.Fprintf(b, "[Drawing: %s]\n", title)
				}
			}
		default:
			// Ignore pure entity references (snippetRef, documentRef, apiRef, embed,
			// attachment, divider, mermaidBlock) so no raw IDs leak as prose.
		}
	}
}

func extractKDocInlinesText(inlines []any) string {
	var b strings.Builder
	for _, raw := range inlines {
		inl, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		switch stringValue(inl["type"]) {
		case "text":
			b.WriteString(stringValue(inl["text"]))
		case "hardBreak":
			b.WriteByte('\n')
		case "inlineMath":
			if attrs, ok := inl["attrs"].(map[string]any); ok {
				if latex := stringValue(attrs["latex"]); latex != "" {
					b.WriteString(latex)
				}
			}
		}
	}
	return b.String()
}

func summarizeKDocPlainText(doc map[string]any, maxRunes int) string {
	var b strings.Builder
	extractKDocBlocksText(&b, asAnySlice(doc["content"]))
	text := normalizeSingleLineText(b.String())
	if maxRunes <= 0 || utf8.RuneCountInString(text) <= maxRunes {
		return text
	}
	if maxRunes <= 3 {
		return truncateRunesRaw(text, maxRunes)
	}
	return strings.TrimSpace(truncateRunesRaw(text, maxRunes-3)) + "..."
}

func truncateTextCleanly(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	cut := runes[:maxRunes]
	// Prefer trimming back to the nearest newline/space within the final 20%
	// so words or lines aren't split unnecessarily.
	minBoundary := maxRunes * 4 / 5
	for i := len(cut) - 1; i >= minBoundary; i-- {
		if cut[i] == '\n' || cut[i] == ' ' {
			trimmed := strings.TrimRight(string(cut[:i]), " \t\n")
			if trimmed != "" {
				return trimmed
			}
			break
		}
	}
	return strings.TrimRight(string(cut), " \t\n")
}

func truncateRunesRaw(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}

// -----------------------------------------------------------------------------
// Tolerant JSON extraction & validation helpers
// -----------------------------------------------------------------------------

func extractJSONPayload(raw string) ([]byte, error) {
	cleaned := strings.TrimPrefix(raw, "\uFEFF")
	cleaned = strings.ReplaceAll(cleaned, "\r\n", "\n")
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return nil, errors.New("empty response")
	}

	candidates := make([]string, 0, 3)
	if fenced, ok := extractMarkdownFencePayload(cleaned); ok {
		candidates = append(candidates, fenced)
	}
	candidates = append(candidates, cleaned)
	if balanced, ok := extractBalancedJSON(cleaned); ok && balanced != cleaned {
		candidates = append(candidates, balanced)
	}

	for _, cand := range candidates {
		if cand == "" {
			continue
		}
		if json.Valid([]byte(cand)) {
			return []byte(cand), nil
		}
		noTrailing := stripTrailingCommasOutsideStrings(cand)
		if json.Valid([]byte(noTrailing)) {
			return []byte(noTrailing), nil
		}
		if balanced, ok := extractBalancedJSON(cand); ok {
			if json.Valid([]byte(balanced)) {
				return []byte(balanced), nil
			}
			noTrailingBal := stripTrailingCommasOutsideStrings(balanced)
			if json.Valid([]byte(noTrailingBal)) {
				return []byte(noTrailingBal), nil
			}
		}
	}
	return nil, errors.New("unable to locate valid JSON object or array")
}

func extractMarkdownFencePayload(s string) (string, bool) {
	lines := strings.Split(s, "\n")
	for i := 0; i < len(lines); i++ {
		trimmed := strings.TrimSpace(lines[i])
		if !strings.HasPrefix(trimmed, "```") {
			continue
		}
		lang := strings.TrimSpace(strings.TrimPrefix(trimmed, "```"))
		var body []string
		closedAt := -1
		for j := i + 1; j < len(lines); j++ {
			if strings.TrimSpace(lines[j]) == "```" {
				closedAt = j
				break
			}
			body = append(body, lines[j])
		}
		if closedAt < 0 {
			break
		}
		i = closedAt
		if lang == "" || strings.EqualFold(lang, "json") || strings.EqualFold(lang, "kdoc") || strings.EqualFold(lang, "jsonc") {
			return strings.TrimSpace(strings.Join(body, "\n")), true
		}
	}
	return "", false
}

func extractBalancedJSON(s string) (string, bool) {
	start := -1
	var openCh, closeCh byte
	for i := 0; i < len(s); i++ {
		if s[i] == '{' || s[i] == '[' {
			start = i
			openCh = s[i]
			if openCh == '{' {
				closeCh = '}'
			} else {
				closeCh = ']'
			}
			break
		}
	}
	if start < 0 {
		return "", false
	}

	depth := 0
	inStr := false
	escaped := false
	for i := start; i < len(s); i++ {
		ch := s[i]
		if inStr {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inStr = false
			}
			continue
		}
		switch ch {
		case '"':
			inStr = true
		case openCh:
			depth++
		case closeCh:
			depth--
			if depth == 0 {
				return strings.TrimSpace(s[start : i+1]), true
			}
		}
	}
	return "", false
}

func stripTrailingCommasOutsideStrings(s string) string {
	// Fast path via regex when no string literals contain ",}" or ",]", or
	// scan respecting strings so string literals remain untouched.
	var b strings.Builder
	b.Grow(len(s))
	inStr := false
	escaped := false
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if inStr {
			b.WriteByte(ch)
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inStr = false
			}
			continue
		}
		if ch == '"' {
			inStr = true
			b.WriteByte(ch)
			continue
		}
		if ch == ',' {
			j := i + 1
			for j < len(s) && (s[j] == ' ' || s[j] == '\t' || s[j] == '\n' || s[j] == '\r') {
				j++
			}
			if j < len(s) && (s[j] == '}' || s[j] == ']') {
				continue
			}
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func looksLikeJSONPayload(trimmed string) bool {
	if strings.HasPrefix(trimmed, "{") || strings.HasPrefix(trimmed, "[") {
		return true
	}
	if strings.HasPrefix(trimmed, "```json") || strings.Contains(trimmed, "\n```json") {
		return true
	}
	if _, ok := extractMarkdownFencePayload(trimmed); ok {
		return true
	}
	return false
}

func normalizeFaqMaxItems(maxItems int) int {
	if maxItems <= 0 {
		return CrossEntityDefaultFaqItems
	}
	if maxItems > CrossEntityMaxFaqItems {
		return CrossEntityMaxFaqItems
	}
	return maxItems
}

func normalizeSingleLineText(s string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
}

func resolveRawFaqAnswer(item rawFaqDraftItem) string {
	if len(item.AnswerKdoc) > 0 {
		if raw, err := json.Marshal(item.AnswerKdoc); err == nil {
			return string(raw)
		}
	}
	if len(item.AnswerParagraphs) > 0 {
		nonEmpty := make([]string, 0, len(item.AnswerParagraphs))
		for _, p := range item.AnswerParagraphs {
			if t := strings.TrimSpace(p); t != "" {
				nonEmpty = append(nonEmpty, t)
			}
		}
		if len(nonEmpty) > 0 {
			return strings.Join(nonEmpty, "\n\n")
		}
	}
	switch v := item.Answer.(type) {
	case string:
		if strings.TrimSpace(v) != "" {
			return v
		}
	case map[string]any:
		if raw, err := json.Marshal(v); err == nil {
			return string(raw)
		}
	case []any:
		if raw, err := json.Marshal(v); err == nil {
			return string(raw)
		}
	}
	return item.AnswerMarkdown
}

func filterAllowedSourceIDs(raw []string, allowed map[string]struct{}, fallbackAll []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, id := range raw {
		trimmed := strings.TrimSpace(id)
		if _, ok := allowed[trimmed]; !ok {
			continue
		}
		if _, dup := seen[trimmed]; dup {
			continue
		}
		seen[trimmed] = struct{}{}
		out = append(out, trimmed)
	}
	if len(out) == 0 && len(fallbackAll) > 0 {
		out = append(out, fallbackAll...)
	}
	return out
}

func collectAllKDocIDs(doc map[string]any) map[string]bool {
	used := make(map[string]bool)
	var walk func(any)
	walk = func(val any) {
		node, ok := val.(map[string]any)
		if !ok {
			return
		}
		if id, ok := node["id"].(string); ok && id != "" {
			used[id] = true
		}
		for _, child := range asAnySlice(node["content"]) {
			walk(child)
		}
	}
	walk(doc)
	return used
}

func allocateUniqueKDocID(prefix string, used map[string]bool) string {
	for i := 1; ; i++ {
		cand := fmt.Sprintf("%s_%d", prefix, i)
		if !used[cand] {
			used[cand] = true
			return cand
		}
	}
}

// -----------------------------------------------------------------------------
// OpenAPI normalized contract formatting helpers
// -----------------------------------------------------------------------------

func buildContractHeaderSummary(
	apiDefID string,
	revision int,
	apiTitle string,
	apiDescription string,
	contract *coreapi.ApiDefinitionContract,
) string {
	var b strings.Builder
	b.WriteString("API Metadata:\n")
	fmt.Fprintf(&b, "- apiDefinitionId: %s\n", apiDefID)
	fmt.Fprintf(&b, "- revision: %d\n", revision)
	if strings.TrimSpace(apiTitle) != "" {
		fmt.Fprintf(&b, "- title: %s\n", strings.TrimSpace(apiTitle))
	}
	if contract.ApiVersion != "" {
		fmt.Fprintf(&b, "- apiVersion: %s\n", contract.ApiVersion)
	}
	if contract.OpenapiVersion != "" {
		fmt.Fprintf(&b, "- openapiVersion: %s\n", contract.OpenapiVersion)
	}
	if strings.TrimSpace(apiDescription) != "" {
		fmt.Fprintf(&b, "- description: %s\n", truncateTextCleanly(normalizeSingleLineText(apiDescription), 400))
	}

	if len(contract.Servers) > 0 {
		b.WriteString("\nServers:\n")
		for _, srv := range contract.Servers {
			desc := nullableString(srv.Description)
			if desc != "" {
				fmt.Fprintf(&b, "- %s (%s)\n", srv.Url, truncateTextCleanly(normalizeSingleLineText(desc), 160))
			} else {
				fmt.Fprintf(&b, "- %s\n", srv.Url)
			}
		}
	}

	if len(contract.SecuritySchemes) > 0 {
		b.WriteString("\nSecurity Schemes:\n")
		for _, sec := range contract.SecuritySchemes {
			var details []string
			details = append(details, string(sec.Type))
			if s := nullableString(sec.Scheme); s != "" {
				details = append(details, "scheme="+s)
			}
			if bf := nullableString(sec.BearerFormat); bf != "" {
				details = append(details, "bearerFormat="+bf)
			}
			if inVal, err := sec.In.Get(); err == nil && inVal != "" {
				details = append(details, "in="+string(inVal))
			}
			if pn := nullableString(sec.ParamName); pn != "" {
				details = append(details, "param="+pn)
			}
			if len(sec.Flows) > 0 {
				flowNames := make([]string, 0, len(sec.Flows))
				for _, f := range sec.Flows {
					flowNames = append(flowNames, string(f.Name))
				}
				details = append(details, "flows=["+strings.Join(flowNames, ",")+"]")
			}
			fmt.Fprintf(&b, "- %s (%s)", sec.Name, strings.Join(details, ", "))
			if desc := nullableString(sec.Description); desc != "" {
				fmt.Fprintf(&b, ": %s", truncateTextCleanly(normalizeSingleLineText(desc), 160))
			}
			b.WriteByte('\n')
		}
	}

	if len(contract.Security) > 0 {
		b.WriteString("\nDefault Security Requirements:\n")
		for _, req := range contract.Security {
			b.WriteString("- ")
			b.WriteString(formatSecurityRequirement(req))
			b.WriteByte('\n')
		}
	}

	if len(contract.Tags) > 0 {
		b.WriteString("\nTags:\n")
		for _, tag := range contract.Tags {
			if desc := nullableString(tag.Description); desc != "" {
				fmt.Fprintf(&b, "- %s (%d ops): %s\n", tag.Name, tag.OperationCount, truncateTextCleanly(normalizeSingleLineText(desc), 120))
			} else {
				fmt.Fprintf(&b, "- %s (%d ops)\n", tag.Name, tag.OperationCount)
			}
		}
	}

	return b.String()
}

func formatContractOperationSummary(op coreapi.ApiContractOperation, schemas map[string]coreapi.ApiContractSchema) string {
	var b strings.Builder
	opID := nullableString(op.OperationId)
	if opID == "" {
		opID = "(none)"
	}
	fmt.Fprintf(&b, "- %s %s | operationId=%s", op.Method, op.Path, opID)
	if op.Deprecated {
		b.WriteString(" [DEPRECATED]")
	}
	if len(op.Tags) > 0 {
		fmt.Fprintf(&b, " | tags=[%s]", strings.Join(op.Tags, ","))
	}
	b.WriteByte('\n')

	if summary := nullableString(op.Summary); summary != "" {
		fmt.Fprintf(&b, "  summary: %s\n", truncateTextCleanly(normalizeSingleLineText(summary), 240))
	}
	if desc := nullableString(op.Description); desc != "" {
		fmt.Fprintf(&b, "  description: %s\n", truncateTextCleanly(normalizeSingleLineText(desc), 400))
	}
	if op.SecurityExplicit {
		if sec, err := op.Security.Get(); err == nil {
			if len(sec) == 0 {
				b.WriteString("  security: none (explicitly unauthenticated)\n")
			} else {
				reqs := make([]string, 0, len(sec))
				for _, r := range sec {
					reqs = append(reqs, formatSecurityRequirement(r))
				}
				fmt.Fprintf(&b, "  security: %s\n", strings.Join(reqs, " OR "))
			}
		}
	}
	if len(op.Parameters) > 0 {
		params := make([]string, 0, len(op.Parameters))
		for _, p := range op.Parameters {
			reqMark := ""
			if p.Required {
				reqMark = "*"
			}
			params = append(params, fmt.Sprintf("%s%s (%s: %s)", p.Name, reqMark, p.In, formatTypeRef(p.Schema)))
		}
		fmt.Fprintf(&b, "  parameters: %s\n", strings.Join(params, ", "))
	}
	if rb, err := op.RequestBody.Get(); err == nil {
		reqLabel := "optional"
		if rb.Required {
			reqLabel = "required"
		}
		ct := strings.Join(rb.ContentTypes, ",")
		if ct == "" {
			ct = "any"
		}
		fmt.Fprintf(&b, "  requestBody (%s, %s): %s\n", reqLabel, ct, formatTypeRefWithSchemaHint(rb.Schema, schemas))
	}
	if len(op.Responses) > 0 {
		resps := make([]string, 0, len(op.Responses))
		for _, r := range op.Responses {
			entry := fmt.Sprintf("%s (%s)", r.Status, formatTypeRef(r.Schema))
			if desc := nullableString(r.Description); desc != "" {
				entry += ": " + truncateTextCleanly(normalizeSingleLineText(desc), 80)
			}
			resps = append(resps, entry)
		}
		fmt.Fprintf(&b, "  responses: %s\n", strings.Join(resps, "; "))
	}
	return b.String()
}

func formatSecurityRequirement(req coreapi.ApiContractSecurityRequirement) string {
	if len(req) == 0 {
		return "{}"
	}
	keys := make([]string, 0, len(req))
	for k := range req {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		scopes := req[k]
		if len(scopes) > 0 {
			parts = append(parts, fmt.Sprintf("%s[%s]", k, strings.Join(scopes, ",")))
		} else {
			parts = append(parts, k)
		}
	}
	return strings.Join(parts, " + ")
}

func formatTypeRef(ref coreapi.ApiContractTypeRef) string {
	t := ref.Type
	if t == "" {
		t = "any"
	}
	if refName := nullableString(ref.Ref); refName != "" {
		t = refName
	} else if t == "union" && ref.Variants != nil && len(*ref.Variants) > 0 {
		limit := min(4, len(*ref.Variants))
		parts := make([]string, 0, limit)
		for i := 0; i < limit; i++ {
			parts = append(parts, formatTypeRef((*ref.Variants)[i]))
		}
		if len(*ref.Variants) > limit {
			parts = append(parts, fmt.Sprintf("+%d", len(*ref.Variants)-limit))
		}
		t = strings.Join(parts, "|")
	}
	if itemRef, err := ref.Items.Get(); err == nil {
		t = "array<" + formatTypeRef(itemRef) + ">"
	}
	if ref.Enum != nil && len(*ref.Enum) > 0 {
		limit := min(5, len(*ref.Enum))
		enumText := strings.Join((*ref.Enum)[:limit], "|")
		if len(*ref.Enum) > limit {
			enumText += "|..."
		}
		t += "[" + enumText + "]"
	}
	if ref.Nullable {
		t += "|null"
	}
	return t
}

func formatTypeRefWithSchemaHint(ref coreapi.ApiContractTypeRef, schemas map[string]coreapi.ApiContractSchema) string {
	base := formatTypeRef(ref)
	refName := nullableString(ref.Ref)
	if refName == "" {
		if itemRef, err := ref.Items.Get(); err == nil {
			if itemName := nullableString(itemRef.Ref); itemName != "" {
				hint := formatTypeRefWithSchemaHint(itemRef, schemas)
				if hint != formatTypeRef(itemRef) {
					return strings.Replace(base, formatTypeRef(itemRef), hint, 1)
				}
			}
		}
		return base
	}
	schemaName := refName
	if idx := strings.LastIndex(refName, "/"); idx >= 0 {
		schemaName = refName[idx+1:]
	}
	schema, ok := schemas[schemaName]
	if !ok {
		return base
	}
	if len(schema.Properties) == 0 {
		if schema.Enum != nil && len(*schema.Enum) > 0 && !strings.Contains(base, "[") {
			limit := min(5, len(*schema.Enum))
			enumText := strings.Join((*schema.Enum)[:limit], "|")
			if len(*schema.Enum) > limit {
				enumText += "|..."
			}
			return fmt.Sprintf("%s enum[%s]", base, enumText)
		}
		return base
	}
	reqSet := make(map[string]bool, len(schema.Required))
	for _, r := range schema.Required {
		reqSet[r] = true
	}
	maxProps := min(8, len(schema.Properties))
	props := make([]string, 0, maxProps)
	for i := 0; i < maxProps; i++ {
		prop := schema.Properties[i]
		mark := ""
		if reqSet[prop.Name] {
			mark = "*"
		}
		propType := prop.Type
		if itemRef, err := prop.Items.Get(); err == nil {
			propType = "array<" + formatTypeRef(itemRef) + ">"
		} else if propRef := nullableString(prop.Ref); propRef != "" {
			propType = propRef
		}
		if prop.Nullable {
			propType += "|null"
		}
		props = append(props, fmt.Sprintf("%s%s:%s", prop.Name, mark, propType))
	}
	if len(schema.Properties) > maxProps {
		props = append(props, fmt.Sprintf("+%d more", len(schema.Properties)-maxProps))
	}
	return fmt.Sprintf("%s {%s}", base, strings.Join(props, ", "))
}

func nullableString(n nullable.Nullable[string]) string {
	v, err := n.Get()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(v)
}

func normalizeGuideStyle(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "integration":
		return "integration"
	case "reference_overview":
		return "reference_overview"
	default:
		return "quickstart"
	}
}

func normalizeGuideTitle(primary, fallback string) string {
	conv := &kdocConverter{}
	for _, cand := range []string{primary, fallback} {
		clean, _ := conv.sanitizePlainText(cand, false)
		norm := normalizeSingleLineText(clean)
		if norm != "" {
			return truncateRunesRaw(norm, CrossEntityMaxGuideTitleRunes)
		}
	}
	return ""
}

func normalizeGuideSlug(rawSlug, title string, revision int) string {
	for _, cand := range []string{rawSlug, title} {
		slug := slugifyASCII(cand)
		if slug != "" {
			return slug
		}
	}
	if revision > 0 {
		return fmt.Sprintf("api-guide-v%d", revision)
	}
	return "api-guide"
}

func slugifyASCII(input string) string {
	var b strings.Builder
	prevHyphen := true
	for _, r := range strings.ToLower(strings.TrimSpace(input)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevHyphen = false
			if b.Len() >= CrossEntityMaxGuideSlugRunes {
				break
			}
			continue
		}
		if (r == '-' || r == '_' || unicode.IsSpace(r) || r == '/') && !prevHyphen && b.Len() < CrossEntityMaxGuideSlugRunes {
			b.WriteByte('-')
			prevHyphen = true
		}
	}
	slug := strings.Trim(b.String(), "-")
	if len(slug) > CrossEntityMaxGuideSlugRunes {
		slug = strings.Trim(slug[:CrossEntityMaxGuideSlugRunes], "-")
	}
	if contentSlugRe.MatchString(slug) {
		return slug
	}
	return ""
}
