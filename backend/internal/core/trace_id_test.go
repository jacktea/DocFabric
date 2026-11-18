package core

import (
	"regexp"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
)

var traceIDPattern = regexp.MustCompile(`^t_[0-9a-hjkmnp-tv-z]{16}$`)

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
		if !ok || !traceIDPattern.MatchString(traceID) {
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

func TestApiDefinitionImportBlockedTraceIdMatchesIdContract(t *testing.T) {
	for i := 0; i < 1000; i++ {
		response := apiDefinitionImportBlocked(openapiimport.Assessment{})
		body, ok := response.body.(map[string]any)
		if !ok {
			t.Fatalf("blocked import body = %T, want problem map", response.body)
		}
		traceID, ok := body["traceId"].(string)
		if !ok || !traceIDPattern.MatchString(traceID) {
			t.Fatalf("blocked import traceId = %q does not match the Id contract", traceID)
		}
	}
}
