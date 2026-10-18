package worker

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestNextBackoffDoublesPerEarlierFailure(t *testing.T) {
	base := 100 * time.Millisecond
	cases := []struct {
		attempts int
		want     time.Duration
	}{
		{attempts: 1, want: base},
		{attempts: 2, want: 200 * time.Millisecond},
		{attempts: 3, want: 400 * time.Millisecond},
		{attempts: 5, want: 1600 * time.Millisecond},
	}
	for _, tc := range cases {
		if got := NextBackoff(base, tc.attempts); got != tc.want {
			t.Fatalf("NextBackoff(attempts=%d) = %s, want %s", tc.attempts, got, tc.want)
		}
	}
}

func TestNextBackoffGuards(t *testing.T) {
	base := time.Second
	if got := NextBackoff(base, 0); got != base {
		t.Fatalf("attempts=0 must fall back to the base, got %s", got)
	}
	if got := NextBackoff(base, 100); got != base<<16 {
		t.Fatalf("attempts=100 must cap the shift, got %s", got)
	}
	if got := NextBackoff(base, 17); got <= 0 {
		t.Fatalf("capped shift must stay positive, got %s", got)
	}
}

func TestErrorMessageTruncatesOnRuneBoundary(t *testing.T) {
	short := errors.New("no handler registered for event type \"docfabric.unknown\"")
	if got := errorMessage(short); got != short.Error() {
		t.Fatalf("short message changed: %q", got)
	}
	// Multi-byte runes: cutting bytes could split one and break UTF-8 text.
	long := errors.New(strings.Repeat("事件", maxLastErrorRunes))
	got := errorMessage(long)
	if runeCount := len([]rune(got)); runeCount != maxLastErrorRunes {
		t.Fatalf("truncated message has %d runes, want %d", runeCount, maxLastErrorRunes)
	}
	if !strings.HasSuffix(got, "事件") {
		t.Fatalf("truncation split a rune: %q", got[len(got)-8:])
	}
}

func TestProbeEventTypeIsNotABusinessType(t *testing.T) {
	// The skeleton's single completable type is the probe; everything else
	// fails with a diagnosable no-handler error in ProcessOne.
	if ProbeEventType != "outbox.probe" {
		t.Fatalf("probe event type renamed: %q", ProbeEventType)
	}
}
