package core

import (
	"strings"
	"testing"
)

func TestClassifyOutboxReplayabilityWhitelist(t *testing.T) {
	cases := []struct {
		eventType string
		payload   string
		replay    bool
		reason    string
	}{
		{"outbox.probe", `{}`, true, ""},
		{"notification.event.v1", `{"kind":"revision.submitted"}`, true, ""},
		{"core.change.v1", `{"target":{"kind":"document","id":"doc_1"},"operation":"draft-save","change":"updated"}`, true, ""},
		{"core.change.v1", `{"target":{"kind":"publication_build","id":"pb_1"},"operation":"publication-build-update","change":"updated"}`, true, ""},
		{"core.change.v1", `{"target":{"kind":"publication_build","id":"pb_1"},"operation":"publication-build-create","change":"created"}`, false, "PUBLICATION_BUILD_TERMINAL"},
		{"ai.job.v1", `{"jobId":"j1"}`, false, "AI_JOB_TERMINAL"},
		{"transfer.job.v1", `{"jobId":"t1"}`, false, "TRANSFER_JOB_TERMINAL"},
		{"unknown.event.v9", `{}`, false, "UNKNOWN_EVENT_TYPE"},
		{"core.change.v1", `not-json`, false, "UNKNOWN_EVENT_TYPE"},
	}
	for _, tc := range cases {
		replayable, reason := classifyOutboxReplayability(tc.eventType, []byte(tc.payload))
		if replayable != tc.replay || reason != tc.reason {
			t.Fatalf("classifyOutboxReplayability(%q, %s) = (%v,%q), want (%v,%q)",
				tc.eventType, tc.payload, replayable, reason, tc.replay, tc.reason)
		}
	}
}

func TestRedactOpsErrorStripsURLsRecipientsAndBoundsLength(t *testing.T) {
	if redactOpsError(nil) != nil {
		t.Fatal("nil error must stay nil")
	}
	blank := "   "
	if redactOpsError(&blank) != nil {
		t.Fatal("blank error must become null")
	}
	raw := "delivery to https://hooks.example.test/secret-token failed for ops@example.test password=abc"
	got := redactOpsError(&raw)
	if got == nil || strings.Contains(*got, "hooks.example.test") ||
		strings.Contains(*got, "secret-token") || strings.Contains(*got, "ops@example.test") {
		t.Fatalf("redaction leaked sensitive text: %v", got)
	}
	if !strings.Contains(*got, "[redacted-url]") || !strings.Contains(*got, "[redacted-recipient]") {
		t.Fatalf("redaction markers missing: %q", *got)
	}
	long := strings.Repeat("x", 1200)
	if bounded := redactOpsError(&long); bounded == nil || len([]rune(*bounded)) != 1000 {
		t.Fatalf("long error not bounded to 1000 runes: %v", bounded != nil)
	}
}
