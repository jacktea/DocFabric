package search

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func sha256Hex(value []byte) string {
	digest := sha256.Sum256(value)
	return hex.EncodeToString(digest[:])
}

// P5-T005: the admin FAQ projection reads the editable truth, including an
// unsubmitted WorkingCopy, and carries its own key family and category ids.
func TestBuildAdminFaqDocumentProjectsWorkingCopyTruth(t *testing.T) {
	approved := int64(4)
	truth := AdminFaqTruthRow{
		FaqID: "faq-sso", ProjectID: "airplm", Locale: "zh-CN",
		State: "draft", Approved: &approved, WCVersion: "fwc_1",
		Title: "如何配置企业 SSO？", Audience: "Internal",
		VersionIDs:  []byte(`["airplm-v1"]`),
		Answer:      []byte(`{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"在组织设置中接入身份提供商"}]}]}`),
		CategoryIDs: []byte(`["fcat-billing","fcat-getting-started"]`),
		UpdatedAt:   time.Date(2026, 11, 7, 0, 0, 0, 123456000, time.UTC),
	}
	document, err := BuildAdminFaqDocument(truth)
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if document.DocumentKey != "admf:airplm:faq-sso:zh-CN" {
		t.Fatalf("key %q", document.DocumentKey)
	}
	if document.IndexID != AdminFaqIndexKeyFormat("airplm", "faq-sso", "zh-CN") {
		t.Fatalf("engine key %q", document.IndexID)
	}
	if document.BodyText != "在组织设置中接入身份提供商" {
		t.Fatalf("bodyText %q", document.BodyText)
	}
	if len(document.FaqCategoryIDs) != 2 || document.FaqCategoryIDs[0] != "fcat-billing" {
		t.Fatalf("categories %v", document.FaqCategoryIDs)
	}
	verdict, issues, err := ValidateAdminFaqDocument(document)
	if err != nil || verdict != VerdictValid {
		t.Fatalf("built FAQ must validate: %v %v %v", verdict, issues, err)
	}
	// The FAQ shape never accepts the Document-only identity fields.
	encoded, _ := json.Marshal(document)
	var fields map[string]any
	_ = json.Unmarshal(encoded, &fields)
	if len(fields) != len(adminFaqSchemaFields) {
		t.Fatalf("FAQ projection field set drifted: %v", fields)
	}
	for _, field := range adminFaqSchemaFields {
		if _, ok := fields[field]; !ok {
			t.Fatalf("FAQ projection is missing schema field %q", field)
		}
	}
	// A broken approved pointer never reaches the index.
	broken := document
	broken.EditorialState = "approved"
	broken.ApprovedRevision = nil
	verdict, issues, _ = ValidateAdminFaqDocument(broken)
	if verdict != VerdictInvalid {
		t.Fatalf("approved without revision must fail: %v %v", verdict, issues)
	}
}

// P5-T005: the reader FAQ projection is built only from the frozen manifest
// entry and its digest-verified payload. Categories become opaque keys.
func TestBuildReaderFaqDocumentsFromFrozenPayload(t *testing.T) {
	payload := map[string]any{
		"schema": "faq-payload", "version": 1, "projectId": "airplm",
		"faqId": "faq-sso", "revision": 3,
		"locale":                      map[string]any{"target": "zh-CN", "actual": "zh-CN", "fallback": false},
		"question":                    "如何配置企业 SSO？",
		"audience":                    "Internal",
		"applicableProductVersionIds": []any{"airplm-v1"},
		"answer": map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{
				map[string]any{"type": "text", "text": "在组织设置中接入身份提供商"},
			}}},
		},
		"categories": []any{
			map[string]any{"categoryId": "fcat-getting-started", "name": "入门指南", "sortOrder": 0},
			map[string]any{"categoryId": "fcat-billing", "name": "账单", "sortOrder": 1},
		},
		"bindings": map[string]any{"assets": []any{}, "snippets": []any{}, "documents": []any{}, "apis": []any{}},
	}
	content, _ := json.Marshal(payload)
	digest := sha256Hex(content)
	manifest := map[string]any{
		"schema": "publication", "version": 1, "publicationId": "pub-1",
		"site": map[string]any{"siteId": "site-1", "projectId": "airplm", "name": "Help", "access": map[string]any{"mode": "public"}},
		"faqs": []any{map[string]any{
			"scope": "project", "projectId": "airplm", "faqId": "faq-sso", "revision": 3,
			"locale":   map[string]any{"target": "zh-CN", "actual": "zh-CN", "fallback": false},
			"audience": "Internal", "title": "如何配置企业 SSO？",
			"route": "/help/zh-CN/faq/faq-sso",
			"payload": map[string]any{
				"path": "faqs/faq-sso/r3-zh-CN.json", "sha256": digest, "mediaType": "application/json",
			},
		}},
	}
	manifestBytes, _ := json.Marshal(manifest)
	documents, err := BuildReaderFaqDocuments("site-1", "pub-1", manifestBytes, map[string][]byte{
		FaqPayloadKey("faq-sso", "zh-CN"): content,
	})
	if err != nil {
		t.Fatalf("build FAQ: %v", err)
	}
	if len(documents) != 1 {
		t.Fatalf("FAQ documents %d", len(documents))
	}
	document := documents[0]
	if document.DocumentKey != "rdrf:site-1:pub-1:faq-sso:zh-CN" {
		t.Fatalf("key %q", document.DocumentKey)
	}
	if document.IndexID != ReaderFaqIndexKeyFormat("site-1", "pub-1", "faq-sso", "zh-CN") {
		t.Fatalf("engine key %q", document.IndexID)
	}
	if document.BodyText != "在组织设置中接入身份提供商" {
		t.Fatalf("bodyText %q", document.BodyText)
	}
	if document.Route != "/help/zh-CN/faq/faq-sso" || document.Kind != "faq" {
		t.Fatalf("identity drifted: %+v", document)
	}
	if len(document.FaqCategoryKeys) != 2 || document.FaqCategoryKeys[0] != FaqCategoryFilterKey("fcat-billing") {
		t.Fatalf("category keys %v", document.FaqCategoryKeys)
	}
	verdict, issues, err := ValidateReaderFaqDocument(document)
	if err != nil || verdict != VerdictValid {
		t.Fatalf("built reader FAQ must validate: %v %v %v", verdict, issues, err)
	}
	// A payload that does not match the manifest digest must never project.
	if _, err := BuildReaderFaqDocuments("site-1", "pub-1", manifestBytes, map[string][]byte{
		FaqPayloadKey("faq-sso", "zh-CN"): []byte(strings.Replace(string(content), "如何配置", "篡改问题", 1)),
	}); err == nil || !strings.Contains(err.Error(), "digest mismatch") {
		t.Fatalf("tampered payload must fail digest verification: %v", err)
	}
	// A missing payload is an honest failure, never an empty body.
	if _, err := BuildReaderFaqDocuments("site-1", "pub-1", manifestBytes, map[string][]byte{}); err == nil {
		t.Fatal("missing payload must fail")
	}
}

// P5-T005: the opaque category key must be the same derivation the reader UI
// computes (cat-<first 12 hex of sha256(categoryId)>).
func TestFaqCategoryFilterKeyMatchesReaderDerivation(t *testing.T) {
	if got := FaqCategoryFilterKey("fcat-getting-started"); got != "cat-0d8eb0aec81e" {
		t.Fatalf("category filter key drifted: %s", got)
	}
	if !FaqCategoryFilterKeyPattern.MatchString(FaqCategoryFilterKey("fcat-billing")) {
		t.Fatal("category filter key shape drifted")
	}
}
