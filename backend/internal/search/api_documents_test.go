package search

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func validateAdminAPI(t *testing.T, document AdminAPIDocument) (string, []Issue) {
	t.Helper()
	encoded, err := json.Marshal(document)
	if err != nil {
		t.Fatalf("marshal admin API: %v", err)
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatalf("decode admin API: %v", err)
	}
	return ValidateAdmin(decoded)
}

func validateReaderAPI(t *testing.T, document ReaderAPIDocument) (string, []Issue) {
	t.Helper()
	encoded, err := json.Marshal(document)
	if err != nil {
		t.Fatalf("marshal reader API: %v", err)
	}
	var decoded any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatalf("decode reader API: %v", err)
	}
	return ValidateReader(decoded)
}

// P6-T007: the admin API document is locale-neutral and pins only the latest
// imported revision. The derived contract is never part of the field set.
func TestBuildAdminAPIDocumentProjectsLatestRevision(t *testing.T) {
	revision := int64(2)
	apiVersion := "2026-02"
	openapiVersion := "3.1.0"
	state := "valid"
	document, err := BuildAdminAPIDocument(AdminAPITruthRow{
		APIDefinitionID: "search-users", ProjectID: "airplm",
		Name: "AirPLM Users API", Description: "管理 AirPLM 用户与访问权限范围。",
		Lifecycle: "active",
		UpdatedAt: time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC),
		Revision:  &revision, APIVersion: &apiVersion,
		OpenapiVersion: &openapiVersion, ValidationState: &state,
	})
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if document.DocumentKey != "adma:airplm:search-users" {
		t.Fatalf("key %q", document.DocumentKey)
	}
	if document.IndexID != AdminAPIIndexKeyFormat("airplm", "search-users") {
		t.Fatalf("engine key %q", document.IndexID)
	}
	if document.Kind != "api_contract" || document.Lifecycle != "active" {
		t.Fatalf("identity %+v", document)
	}
	if document.DefinitionRevision == nil || *document.DefinitionRevision != 2 {
		t.Fatalf("revision %v", document.DefinitionRevision)
	}
	if document.Title != "AirPLM Users API" || document.BodyText != "管理 AirPLM 用户与访问权限范围。" {
		t.Fatalf("searchable text drifted: %+v", document)
	}
	verdict, issues := validateAdminAPI(t, document)
	if verdict != VerdictValid {
		t.Fatalf("built admin API must validate: %v %v", verdict, issues)
	}
	// Closed field set: API definitions never borrow Document/FAQ/reader fields.
	encoded, _ := json.Marshal(document)
	var fields map[string]any
	_ = json.Unmarshal(encoded, &fields)
	if len(fields) != len(adminAPISchemaFields) {
		t.Fatalf("admin API field set drifted: %v", fields)
	}
	for _, field := range adminAPISchemaFields {
		if _, ok := fields[field]; !ok {
			t.Fatalf("admin API document is missing schema field %q", field)
		}
	}
	// A definition without any imported revision is valid and carries nulls.
	without, err := BuildAdminAPIDocument(AdminAPITruthRow{
		APIDefinitionID: "draft-api", ProjectID: "airplm",
		Name: "Draft API", Lifecycle: "active",
		UpdatedAt: time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("build without revision: %v", err)
	}
	if without.DefinitionRevision != nil || without.APIVersion != nil || without.ValidationState != nil {
		t.Fatalf("revision-less definition must carry nulls: %+v", without)
	}
	if verdict, issues := validateAdminAPI(t, without); verdict != VerdictValid {
		t.Fatalf("revision-less admin API must validate: %v %v", verdict, issues)
	}
}

func apiReaderFixture() ([]byte, []byte) {
	payload := map[string]any{
		"schema": "api-payload", "version": 1, "projectId": "airplm",
		"apiDefinitionId": "search-users", "definitionRevision": 2,
		"apiVersion": "2026-02", "title": "AirPLM Users API",
		"description": "管理 AirPLM 用户与访问权限范围的示例契约。",
		"locale":      map[string]any{"target": "en", "actual": "en", "fallback": false},
	}
	content, _ := json.Marshal(payload)
	manifest := map[string]any{
		"schema": "publication", "version": 1, "publicationId": "pub-1",
		"site": map[string]any{"siteId": "site-1", "projectId": "airplm", "name": "Help", "access": map[string]any{"mode": "public"}},
		"apis": []any{map[string]any{
			"scope": "project", "projectId": "airplm", "apiDefinitionId": "search-users",
			"definitionRevision": 2, "apiVersion": "2026-02",
			"locale":   map[string]any{"target": "en", "actual": "en", "fallback": false},
			"audience": "Public", "title": "AirPLM Users API",
			"route": "/v1/en/api/search-users",
			"payload": map[string]any{
				"path": "apis/search-users/r2-en.json", "sha256": sha256Hex(content), "mediaType": "application/json",
			},
		}},
	}
	manifestBytes, _ := json.Marshal(manifest)
	return manifestBytes, content
}

// P6-T007: the reader API document comes only from the exact serving manifest
// entry and its digest-verified frozen payload.
func TestBuildReaderAPIDocumentsFromFrozenPayload(t *testing.T) {
	manifestBytes, content := apiReaderFixture()
	documents, err := BuildReaderAPIDocuments("site-1", "pub-1", manifestBytes, map[string][]byte{
		APIPayloadKey("search-users", "en"): content,
	})
	if err != nil {
		t.Fatalf("build API: %v", err)
	}
	if len(documents) != 1 {
		t.Fatalf("API documents %d", len(documents))
	}
	document := documents[0]
	if document.DocumentKey != "rdra:site-1:pub-1:search-users:en" {
		t.Fatalf("key %q", document.DocumentKey)
	}
	if document.IndexID != ReaderAPIIndexKeyFormat("site-1", "pub-1", "search-users", "en") {
		t.Fatalf("engine key %q", document.IndexID)
	}
	if document.Revision != 2 || document.Locale != "en" || document.ActualLocale != "en" ||
		document.LocaleFallback || document.Route != "/v1/en/api/search-users" ||
		document.Audience != "Public" {
		t.Fatalf("reader identity drifted: %+v", document)
	}
	if document.BodyText != "管理 AirPLM 用户与访问权限范围的示例契约。" {
		t.Fatalf("reader body must be the payload description: %q", document.BodyText)
	}
	if verdict, issues := validateReaderAPI(t, document); verdict != VerdictValid {
		t.Fatalf("built reader API must validate: %v %v", verdict, issues)
	}
	encoded, _ := json.Marshal(document)
	var fields map[string]any
	_ = json.Unmarshal(encoded, &fields)
	if len(fields) != len(readerAPISchemaFields) {
		t.Fatalf("reader API field set drifted: %v", fields)
	}
}

// P6-T007: digest, identity, key duplication and manifest binding are all
// fail-closed before a document reaches the engine.
func TestBuildReaderAPIDocumentsRejectsTamperedInput(t *testing.T) {
	manifestBytes, content := apiReaderFixture()
	// Digest mismatch.
	tampered := []byte(strings.Replace(string(content), "示例契约", "篡改描述", 1))
	if _, err := BuildReaderAPIDocuments("site-1", "pub-1", manifestBytes, map[string][]byte{
		APIPayloadKey("search-users", "en"): tampered,
	}); err == nil || !strings.Contains(err.Error(), "digest mismatch") {
		t.Fatalf("tampered payload must fail digest verification: %v", err)
	}
	// Missing payload.
	if _, err := BuildReaderAPIDocuments("site-1", "pub-1", manifestBytes, map[string][]byte{}); err == nil ||
		!strings.Contains(err.Error(), "no frozen payload") {
		t.Fatalf("missing payload must fail: %v", err)
	}
	// Payload identity mismatch: the digest is correct but the title differs.
	var payload map[string]any
	_ = json.Unmarshal(content, &payload)
	payload["title"] = "Other API"
	mismatched, _ := json.Marshal(payload)
	var manifest map[string]any
	_ = json.Unmarshal(manifestBytes, &manifest)
	entry := manifest["apis"].([]any)[0].(map[string]any)
	entry["payload"].(map[string]any)["sha256"] = sha256Hex(mismatched)
	identityManifest, _ := json.Marshal(manifest)
	if _, err := BuildReaderAPIDocuments("site-1", "pub-1", identityManifest, map[string][]byte{
		APIPayloadKey("search-users", "en"): mismatched,
	}); err == nil || !strings.Contains(err.Error(), "identity mismatch") {
		t.Fatalf("identity mismatch must fail: %v", err)
	}
	// Duplicate identity: two entries collapse to the same engine key.
	var duplicated map[string]any
	_ = json.Unmarshal(manifestBytes, &duplicated)
	apis := duplicated["apis"].([]any)
	duplicated["apis"] = append(apis, apis[0])
	duplicateManifest, _ := json.Marshal(duplicated)
	if _, err := BuildReaderAPIDocuments("site-1", "pub-1", duplicateManifest, map[string][]byte{
		APIPayloadKey("search-users", "en"): content,
	}); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("duplicate API identity must fail: %v", err)
	}
	// The manifest must belong to the serving site/publication.
	if _, err := BuildReaderAPIDocuments("site-2", "pub-1", manifestBytes, map[string][]byte{
		APIPayloadKey("search-users", "en"): content,
	}); err == nil || !strings.Contains(err.Error(), "siteId") {
		t.Fatalf("wrong site must fail: %v", err)
	}
	if _, err := BuildReaderAPIDocuments("site-1", "pub-2", manifestBytes, map[string][]byte{
		APIPayloadKey("search-users", "en"): content,
	}); err == nil || !strings.Contains(err.Error(), "publicationId") {
		t.Fatalf("wrong publication must fail: %v", err)
	}
}

func TestBuildReaderAPIDocumentsSupportsV1V2V3AndRejectsV4(t *testing.T) {
	manifestBytes, content := apiReaderFixture()
	var base map[string]any
	if err := json.Unmarshal(manifestBytes, &base); err != nil {
		t.Fatal(err)
	}
	for _, version := range []int{1, 2, 3} {
		base["version"] = version
		raw, _ := json.Marshal(base)
		docs, err := BuildReaderAPIDocuments("site-1", "pub-1", raw, map[string][]byte{
			APIPayloadKey("search-users", "en"): content,
		})
		if err != nil {
			t.Fatalf("manifest v%d rejected: %v", version, err)
		}
		if len(docs) != 1 || docs[0].APIDefinitionID != "search-users" {
			t.Fatalf("manifest v%d unexpected docs: %+v", version, docs)
		}
		if verdict, issues := validateReaderAPI(t, docs[0]); verdict != VerdictValid {
			t.Fatalf("manifest v%d reader API invalid: %v %v", version, verdict, issues)
		}
	}
	base["version"] = 4
	rawV4, _ := json.Marshal(base)
	if _, err := BuildReaderAPIDocuments("site-1", "pub-1", rawV4, map[string][]byte{
		APIPayloadKey("search-users", "en"): content,
	}); err == nil {
		t.Fatal("manifest v4 must be rejected")
	}
}
