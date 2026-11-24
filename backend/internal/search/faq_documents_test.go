package search

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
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
		"schema": "faq-payload", "version": 3, "projectId": "airplm",
		"faqId": "faq-sso", "revision": 3,
		"locale":   map[string]any{"target": "zh-CN", "actual": "zh-CN", "fallback": false},
		"question": "如何配置企业 SSO？",
		"audience": "Internal",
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
		"schema": "publication", "version": 3, "publicationId": "pub-1",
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

// ADR-057: historical V1/V2 manifests bind FAQ Payload V1, V3 manifests bind
// FAQ Payload V3, cross-version pairs and retired v2 wrappers are rejected, and
// unknown manifest versions fail closed.
func TestBuildReaderFaqDocumentsVersionMatrix(t *testing.T) {
	root := repoRoot(t)
	v1Payload, err := os.ReadFile(filepath.Join(root, "packages", "publication-schema", "examples", "faq-payload.json"))
	if err != nil {
		t.Fatal(err)
	}
	v3Payload, err := os.ReadFile(filepath.Join(root, "packages", "publication-schema", "examples", "faq-payload-v3.json"))
	if err != nil {
		t.Fatal(err)
	}
	v2Wrapper, _ := json.Marshal(map[string]any{
		"schema":  "faq-payload",
		"version": 2,
		"payload": json.RawMessage(v1Payload),
	})
	buildManifest := func(manifestVersion int, payloadBytes []byte) []byte {
		manifest := map[string]any{
			"schema": "publication", "version": manifestVersion, "publicationId": "pub-1",
			"site": map[string]any{"siteId": "site-1", "projectId": "project-1", "name": "Help", "access": map[string]any{"mode": "public"}},
			"faqs": []any{map[string]any{
				"scope": "project", "projectId": "project-1", "faqId": "faq-1", "revision": 7,
				"locale":   map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience": "Customer", "title": "How do I sign in?",
				"route": "/en/faq/faq-1",
				"payload": map[string]any{
					"path": "faqs/faq-1/r7-en.json", "sha256": sha256Hex(payloadBytes), "mediaType": "application/json",
				},
			}},
		}
		raw, _ := json.Marshal(manifest)
		return raw
	}

	for _, tc := range []struct {
		name            string
		manifestVersion int
		payload         []byte
		wantErr         bool
	}{
		{"v1_manifest_with_v1_payload", 1, v1Payload, false},
		{"v2_manifest_with_v1_payload", 2, v1Payload, false},
		{"v3_manifest_with_v3_payload", 3, v3Payload, false},
		{"v3_manifest_with_v1_payload_rejected", 3, v1Payload, true},
		{"v1_manifest_with_v3_payload_rejected", 1, v3Payload, true},
		{"v2_manifest_with_v3_payload_rejected", 2, v3Payload, true},
		{"v2_manifest_with_retired_v2_wrapper_rejected", 2, v2Wrapper, true},
		{"v3_manifest_with_retired_v2_wrapper_rejected", 3, v2Wrapper, true},
		{"v4_manifest_rejected", 4, v3Payload, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			docs, err := BuildReaderFaqDocuments("site-1", "pub-1", buildManifest(tc.manifestVersion, tc.payload), map[string][]byte{
				FaqPayloadKey("faq-1", "en"): tc.payload,
			})
			if (err != nil) != tc.wantErr {
				t.Fatalf("err=%v wantErr=%v", err, tc.wantErr)
			}
			if !tc.wantErr {
				if len(docs) != 1 || docs[0].BodyText != "Use the account you already have." {
					t.Fatalf("unexpected docs: %+v", docs)
				}
				if verdict, issues, err := ValidateReaderFaqDocument(docs[0]); err != nil || verdict != VerdictValid {
					t.Fatalf("built reader FAQ invalid: %v %v %v", verdict, issues, err)
				}
			}
		})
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
