package core

import (
	"net/url"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func TestGovernanceFilterValidation(t *testing.T) {
	valid := []url.Values{
		{},
		{"issueType": {"needs_review"}},
		{"issueType": {"needs_review,expired,broken,unassigned"}},
		{"spaceId": {"space-1"}, "ownerUserId": {"unassigned"}, "editorialState": {"in_review"}, "sort": {"urgency"}, "limit": {"100"}},
		{"ownerUserId": {"user-1"}, "sort": {"review_date"}},
	}
	for _, query := range valid {
		filter, reject, err := governanceFilterFromQuery(query)
		if reject != nil || err != nil {
			t.Fatalf("valid query rejected: %v (%v %v)", query, reject, err)
		}
		if filter.limit < 1 || filter.limit > 100 {
			t.Fatalf("limit out of range: %v", query)
		}
	}
	invalid := []url.Values{
		{"issueType": {""}},
		{"issueType": {"needs_review,"}},
		{"issueType": {"unknown"}},
		{"spaceId": {"bad id"}},
		{"ownerUserId": {"bad id"}},
		{"editorialState": {"published"}},
		{"sort": {"newest"}},
		{"limit": {"0"}},
		{"limit": {"101"}},
		{"limit": {"many"}},
	}
	for _, query := range invalid {
		_, reject, err := governanceFilterFromQuery(query)
		if err != nil {
			t.Fatalf("invalid query errored unexpectedly: %v: %v", query, err)
		}
		if reject == nil || reject.status != 422 {
			t.Fatalf("invalid query accepted: %v", query)
		}
	}
}

func TestGovernanceFilterScopeIsDeterministic(t *testing.T) {
	first := governanceFilter{issueTypes: map[string]bool{
		governanceNeedsReview: true, governanceExpired: true, governanceBroken: true,
	}, spaceID: "space-1", ownerSet: true, ownerID: "user-1", editorialState: "approved", sort: coreapi.Urgency}
	second := governanceFilter{issueTypes: map[string]bool{
		governanceBroken: true, governanceNeedsReview: true, governanceExpired: true,
	}, spaceID: "space-1", ownerSet: true, ownerID: "user-1", editorialState: "approved", sort: coreapi.Urgency}
	if first.scope() != second.scope() {
		t.Fatalf("scope depends on map order: %q != %q", first.scope(), second.scope())
	}
	second.editorialState = "draft"
	if first.scope() == second.scope() {
		t.Fatal("scope ignored a filter change")
	}
}

func TestGovernanceUrgencyOrder(t *testing.T) {
	now := time.Now().UTC()
	past := now.AddDate(0, 0, -1)
	future := now.AddDate(0, 0, 1)
	owner := "user-1"
	entries := []governanceEntry{
		{row: documentRow{id: "unassigned", owner: nil}},
		{row: documentRow{id: "review", owner: &owner, reviewDate: &past}},
		{row: documentRow{id: "broken", owner: &owner, reviewDate: &past}, broken: 2},
		{row: documentRow{id: "expired", owner: &owner, expirationDate: &past}},
		{row: documentRow{id: "healthy", owner: &owner, reviewDate: &future, expirationDate: &future}},
	}
	for index := range entries {
		entry := &entries[index]
		today := now.Format(time.DateOnly)
		entry.needsReview = dateText(entry.row.reviewDate) != "" && today >= dateText(entry.row.reviewDate)
		entry.expired = dateText(entry.row.expirationDate) != "" && today > dateText(entry.row.expirationDate)
		entry.unassigned = entry.row.owner == nil
	}
	sortGovernance(entries, coreapi.Urgency)
	want := []string{"expired", "broken", "review", "unassigned", "healthy"}
	for index, id := range want {
		if entries[index].row.id != id {
			t.Fatalf("urgency order at %d: want %s got %s", index, id, entries[index].row.id)
		}
	}
}

func TestGovernanceFilterMatching(t *testing.T) {
	owner := "user-1"
	entry := governanceEntry{
		row:         documentRow{id: "doc-1", space: "space-1", owner: &owner, reviewDate: nil},
		variants:    []coreapi.VariantSummary{{Locale: "en", EditorialState: coreapi.VariantSummaryEditorialStateInReview}},
		needsReview: true,
	}
	if !entry.matches(governanceFilter{issueTypes: map[string]bool{governanceNeedsReview: true}, limit: 50}) {
		t.Fatal("needs_review filter should match")
	}
	if entry.matches(governanceFilter{issueTypes: map[string]bool{governanceBroken: true}, limit: 50}) {
		t.Fatal("broken filter should not match a healthy reference set")
	}
	if !entry.matches(governanceFilter{spaceID: "space-1", ownerSet: true, ownerID: "user-1", editorialState: "in_review", limit: 50}) {
		t.Fatal("space/owner/state filters should match")
	}
	if entry.matches(governanceFilter{spaceID: "space-2", limit: 50}) {
		t.Fatal("another Space must not match")
	}
	if entry.matches(governanceFilter{ownerSet: true, ownerUnassigned: true, limit: 50}) {
		t.Fatal("unassigned filter must not match an owned Document")
	}
	if entry.matches(governanceFilter{editorialState: "draft", limit: 50}) {
		t.Fatal("draft filter must not match an in_review variant")
	}
	healthy := governanceEntry{row: documentRow{id: "doc-2", owner: nil}}
	if healthy.matches(governanceFilter{limit: 50}) {
		t.Fatal("Documents without any marker must not enter the default list")
	}
}
