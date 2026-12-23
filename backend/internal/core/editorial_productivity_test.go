package core

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

func bulkBody(t *testing.T, value any) map[string]json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	return body
}

func TestParseBulkDocumentRequestRejectsForbiddenAndLimits(t *testing.T) {
	for _, action := range []string{"approve", "publish"} {
		_, reject := parseBulkDocumentRequest(bulkBody(t, map[string]any{
			"action": action, "documentIds": []string{"doc-1"},
		}))
		if reject == nil || reject.status != 422 {
			t.Fatalf("%s must be invalid 422, got %+v", action, reject)
		}
	}
	ids := make([]string, 51)
	for i := range ids {
		ids[i] = "doc-" + string(rune('a'+i%26)) + string(rune('0'+i/26))
	}
	_, reject := parseBulkDocumentRequest(bulkBody(t, map[string]any{
		"action": "assign_owner", "documentIds": ids, "ownerUserId": "u1",
	}))
	if reject == nil || reject.status != 422 {
		t.Fatalf(">50 ids must be rejected 422, got %+v", reject)
	}
	_, reject = parseBulkDocumentRequest(bulkBody(t, map[string]any{
		"action": "assign_owner", "documentIds": []string{"doc-1", "doc-1"}, "ownerUserId": "u1",
	}))
	if reject == nil || reject.status != 422 {
		t.Fatalf("duplicate ids must be rejected 422, got %+v", reject)
	}
	_, reject = parseBulkDocumentRequest(bulkBody(t, map[string]any{
		"action": "set_audience", "documentIds": []string{"doc-1"}, "audience": "Internal", "applyAllVariants": true,
	}))
	if reject != nil {
		t.Fatalf("valid all-variant audience rejected: %+v", reject)
	}
	// P2-T173: submit_review allows omitting locale at parse time for
	// language-independent standalone boards; KDoc missing-locale rejection is
	// enforced per document kind in bulkSubmitReview.
	req, reject := parseBulkDocumentRequest(bulkBody(t, map[string]any{
		"action": "submit_review", "documentIds": []string{"doc-1"},
	}))
	if reject != nil || req.hasLocale {
		t.Fatalf("board-compatible submit without locale must parse with hasLocale=false, got %+v %+v", req, reject)
	}
	req, reject = parseBulkDocumentRequest(bulkBody(t, map[string]any{
		"action": "set_governance_dates", "documentIds": []string{"doc-1"},
		"reviewDate": "2026-12-31", "clearFields": []string{"expiration_date"},
	}))
	if reject != nil || req.reviewDate == nil || *req.reviewDate != "2026-12-31" || !req.clearFields[coreapi.BulkClearFieldExpirationDate] {
		t.Fatalf("valid governance payload rejected: %+v %+v", req, reject)
	}
}

func TestEditorialWriteETagExcludesDerivedFields(t *testing.T) {
	assigned := nullable.NewNullableWithValue(coreapi.NullableId("reviewer-1"))
	base := coreapi.Editorial{
		DocumentId:                  "doc-1",
		Locale:                      "en",
		EditorialState:              "in_review",
		ReviewRevision:              revisionNullable(intPtr(1)),
		ApprovedRevision:            revisionNullable(nil),
		AssignedReviewerUserId:      assigned,
		AssignedReviewerDisplayName: nullable.NewNullableWithValue("Reviewer One"),
		UnresolvedAnnotationCount:   intPtr(0),
		UnresolvedAnnotationPolicy:  policyPtr(coreapi.UnresolvedAnnotationPolicyWarn),
		Decisions: []coreapi.EditorialDecision{{
			Sequence: 1, Action: "submit", Revision: revisionNullable(intPtr(1)),
			ActorId: "editor-1", ActorDisplayName: nullable.NewNullableWithValue("Editor One"),
			Reason: nullable.NewNullNullable[string](), CreatedAt: time.Unix(0, 0).UTC(),
		}},
	}
	first := editorialWriteETag("v1", "editor-1", "editor", base)
	derived := base
	derived.AssignedReviewerDisplayName = nullable.NewNullableWithValue("Renamed Reviewer")
	derived.UnresolvedAnnotationCount = intPtr(3)
	derived.UnresolvedAnnotationPolicy = policyPtr(coreapi.UnresolvedAnnotationPolicyBlock)
	derived.Decisions = append([]coreapi.EditorialDecision(nil), base.Decisions...)
	derived.Decisions[0].ActorDisplayName = nullable.NewNullableWithValue("Renamed Actor")
	if got := editorialWriteETag("v1", "editor-1", "editor", derived); got != first {
		t.Fatalf("derived annotation/policy/display changes altered write ETag: %s != %s", got, first)
	}
	changed := base
	changed.AssignedReviewerUserId = nullable.NewNullableWithValue(coreapi.NullableId("reviewer-2"))
	if got := editorialWriteETag("v1", "editor-1", "editor", changed); got == first {
		t.Fatal("assignment change must alter write ETag")
	}
	if got := editorialWriteETag("v2", "editor-1", "editor", base); got == first {
		t.Fatal("version change must alter write ETag")
	}
}

func TestBulkSubmitChildKeyIsFixedLengthDeterministic(t *testing.T) {
	a := bulkSubmitChildKey("request-key-000001", "doc-1")
	b := bulkSubmitChildKey("request-key-000001", "doc-1")
	c := bulkSubmitChildKey("request-key-000001", "doc-2")
	if a != b || a == c || len(a) != 64 || strings.Trim(a, "0123456789abcdef") != "" {
		t.Fatalf("unexpected child keys: %q %q %q", a, b, c)
	}
}

func intPtr(v int) *int { return &v }
func policyPtr(v coreapi.UnresolvedAnnotationPolicy) *coreapi.UnresolvedAnnotationPolicy {
	return &v
}
