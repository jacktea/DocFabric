package core

import (
	"bytes"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
)

// Id (OpenAPI) and core_id (migration 0001) both require an alphanumeric lead.
// base64url can lead with '-' (index 62) or '_' (index 63), so the generator
// must retry instead of returning an otherwise-valid payload. This test forces
// both invalid leads deterministically and then supplies one valid payload.
func TestRandomTokenFromRejectsNonAlphanumericLead(t *testing.T) {
	for _, lead := range []byte{0xF8, 0xFC} {
		var invalid [32]byte
		for i := range invalid {
			invalid[i] = lead
		}
		reader := bytes.NewReader(append(invalid[:], make([]byte, 32)...))
		got := randomTokenFrom(reader)
		if got != strings.Repeat("A", 43) {
			t.Fatalf("lead %#x: randomTokenFrom = %q, want the following valid attempt", lead, got)
		}
		if !idPattern.MatchString(got) {
			t.Fatalf("lead %#x: randomTokenFrom = %q does not match the Id contract", lead, got)
		}
	}
}

func TestRandomTokenMatchesIdContract(t *testing.T) {
	for i := 0; i < 2000; i++ {
		token := randomToken()
		if len(token) != 43 {
			t.Fatalf("randomToken() length = %d, want 43 (32 bytes base64url)", len(token))
		}
		if !idPattern.MatchString(token) {
			t.Fatalf("randomToken() = %q does not match the Id contract", token)
		}
	}
}

func TestProblemTraceIdMatchesIdContract(t *testing.T) {
	codes := []string{
		"MALFORMED_REQUEST", "INVALID_CURSOR", "UNAUTHENTICATED", "FORBIDDEN",
		"NOT_FOUND", "ACTIVATION_CONFLICT", "PREVIEW_STALE", "BUILD_NOT_READY",
		"ARCHIVED", "IDEMPOTENCY_KEY_REUSED", "IDEMPOTENCY_IN_PROGRESS",
		"VERSION_KEY_EXISTS", "API_DEFINITION_SLUG_EXISTS", "RESOURCE_CONFLICT",
		"VALIDATION_FAILED", "PRECONDITION_REQUIRED", "LAST_ADMINISTRATOR",
		"MEMBERSHIP_EXISTS",
		"INTERNAL_ERROR", "EDITORIAL_CONFLICT", "STORAGE_UNAVAILABLE",
		"SEARCH_UNAVAILABLE",
	}
	assertTraceID := func(t *testing.T, body any, label string) {
		t.Helper()
		problemBody, ok := body.(map[string]any)
		if !ok {
			t.Fatalf("%s body = %T, want problem map", label, body)
		}
		traceID, ok := problemBody["traceId"].(string)
		if !ok || !idPattern.MatchString(traceID) {
			t.Fatalf("%s traceId = %q does not match the Id contract", label, traceID)
		}
	}
	for _, code := range codes {
		for i := 0; i < 10; i++ {
			assertTraceID(t, problem(code).body, code)
		}
	}
	assertTraceID(t, invalid("/name").body, "VALIDATION_FAILED")
}

// The 422 blocking-import response is the path the contract checks caught:
// it reuses randomToken directly for traceId instead of a "t_" prefixed value.
func TestApiDefinitionImportBlockedTraceIdMatchesIdContract(t *testing.T) {
	for i := 0; i < 1000; i++ {
		response := apiDefinitionImportBlocked(openapiimport.Assessment{})
		body, ok := response.body.(map[string]any)
		if !ok {
			t.Fatalf("blocked import body = %T, want problem map", response.body)
		}
		traceID, ok := body["traceId"].(string)
		if !ok || !idPattern.MatchString(traceID) {
			t.Fatalf("blocked import traceId = %q does not match the Id contract", traceID)
		}
	}
}
