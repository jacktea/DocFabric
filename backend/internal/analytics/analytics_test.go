package analytics

import (
	"strings"
	"testing"
	"time"
)

func TestVisitorDayKeyIsScopedAndIrreversible(t *testing.T) {
	day := time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)
	session := "session-0123456789abcdef"
	key := VisitorDayKey("site-a", day, session)
	if len(key) != VisitorKeyLength || strings.Contains(key, session) {
		t.Fatalf("visitor key %q leaks or has the wrong length", key)
	}
	if key != VisitorDayKey("site-a", day, session) {
		t.Fatal("visitor key is not deterministic")
	}
	if key == VisitorDayKey("site-b", day, session) {
		t.Fatal("visitor key is not site-scoped")
	}
	if key == VisitorDayKey("site-a", day.AddDate(0, 0, 1), session) {
		t.Fatal("visitor key is not day-scoped")
	}
	if key == VisitorDayKey("site-a", day, "session-fedcba9876543210") {
		t.Fatal("visitor key ignores the session")
	}
}

func TestRouteAndSessionValidation(t *testing.T) {
	for _, route := range []string{"/", "/en/v1/getting-started", "/search", "/api", "/a_b/c-d"} {
		if !ValidRoute(route) {
			t.Fatalf("route %q should be valid", route)
		}
	}
	for _, route := range []string{"", "en/v1", "/a b", "/" + strings.Repeat("a", 512), "/a?x=1", "/a#x"} {
		if ValidRoute(route) {
			t.Fatalf("route %q should be invalid", route)
		}
	}
	for _, session := range []string{"0123456789abcdef", strings.Repeat("a", 128), "A_b-0123456789abcdef"} {
		if !ValidAnonymousSession(session) {
			t.Fatalf("session %q should be valid", session)
		}
	}
	for _, session := range []string{"", "short", strings.Repeat("a", 129), "session with space", "session/with/slash"} {
		if ValidAnonymousSession(session) {
			t.Fatalf("session %q should be invalid", session)
		}
	}
}

func TestEventValidation(t *testing.T) {
	view := PageView{SiteID: "site-a", PublicationID: "pub-a", Route: "/docs/a", AnonymousSessionID: "0123456789abcdef"}
	if err := view.Validate(); err != nil {
		t.Fatal(err)
	}
	bad := view
	bad.PublicationID = ""
	if err := bad.Validate(); err == nil {
		t.Fatal("page view without a publication must fail")
	}
	vote := FeedbackVote{SiteID: "site-a", PublicationID: "pub-a", Route: "/docs/a", AnonymousSessionID: "0123456789abcdef", Helpful: true}
	if err := vote.Validate(); err != nil {
		t.Fatal(err)
	}
	badVote := vote
	badVote.Route = "docs/a"
	if err := badVote.Validate(); err == nil {
		t.Fatal("feedback vote with a non-reader route must fail")
	}
}

func TestTallyRate(t *testing.T) {
	if _, ok := (Tally{}).Rate(); ok {
		t.Fatal("0/0 must not be computed")
	}
	if _, ok := (Tally{Helpful: 1, Total: 0}).Rate(); ok {
		t.Fatal("helpful > total must not be computed")
	}
	if _, ok := (Tally{Helpful: -1, Total: 2}).Rate(); ok {
		t.Fatal("negative helpful must not be computed")
	}
	rate, ok := (Tally{Helpful: 3, Total: 4}).Rate()
	if !ok || rate != 0.75 {
		t.Fatalf("3/4 = %v/%v, want 0.75/true", rate, ok)
	}
}

func TestDayOfUsesUTC(t *testing.T) {
	local := time.Date(2026, 11, 16, 0, 30, 0, 0, time.FixedZone("UTC+8", 8*3600))
	day := dayOf(local)
	if day.key != "2026-11-15" || !day.start.Equal(time.Date(2026, 11, 15, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("dayOf(%v) = %+v, want 2026-11-15 UTC", local, day)
	}
}
