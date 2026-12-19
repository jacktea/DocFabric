package worker

import (
	"context"
	"testing"
	"time"
)

func TestMapTransferProgressRange(t *testing.T) {
	cases := []struct {
		name                  string
		start, end, done, tot int
		want                  int
	}{
		{"zero done", 0, 10, 0, 5, 0},
		{"midway", 0, 10, 2, 4, 5},
		{"offset range", 4, 9, 5, 10, 6},
		{"full done caps at end", 4, 9, 10, 10, 9},
		{"over done caps at end", 4, 9, 15, 10, 9},
		{"empty span", 5, 5, 3, 5, 5},
		{"zero total", 2, 8, 1, 0, 2},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := mapTransferProgressRange(tc.start, tc.end, tc.done, tc.tot); got != tc.want {
				t.Fatalf("mapTransferProgressRange(%d,%d,%d,%d) = %d, want %d",
					tc.start, tc.end, tc.done, tc.tot, got, tc.want)
			}
		})
	}
}

func TestTransferProgressTrackerThrottlingAndCap(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	var recorded []int
	shouldApply := true
	tracker := newTransferProgressTracker(10, func(_ context.Context, current int) (bool, error) {
		if !shouldApply {
			return false, nil
		}
		recorded = append(recorded, current)
		return true, nil
	})
	tracker.now = func() time.Time { return now }

	// First positive update sends immediately.
	if err := tracker.report(context.Background(), 2); err != nil {
		t.Fatal(err)
	}
	// Duplicate or regressed values are ignored.
	if err := tracker.report(context.Background(), 2); err != nil {
		t.Fatal(err)
	}
	if err := tracker.report(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	// Updates within minGap are throttled.
	now = now.Add(50 * time.Millisecond)
	if err := tracker.report(context.Background(), 4); err != nil {
		t.Fatal(err)
	}
	// After minGap, update proceeds.
	now = now.Add(200 * time.Millisecond)
	if err := tracker.report(context.Background(), 5); err != nil {
		t.Fatal(err)
	}
	// Skipped update rolls back cursor so retry succeeds immediately.
	shouldApply = false
	now = now.Add(250 * time.Millisecond)
	if err := tracker.report(context.Background(), 7); err != nil {
		t.Fatal(err)
	}
	shouldApply = true
	if err := tracker.report(context.Background(), 7); err != nil {
		t.Fatal(err)
	}
	// Live progress stays strictly below total (10 -> max 9).
	now = now.Add(250 * time.Millisecond)
	if err := tracker.report(context.Background(), 10); err != nil {
		t.Fatal(err)
	}

	want := []int{2, 5, 7, 9}
	if len(recorded) != len(want) {
		t.Fatalf("recorded = %v, want %v", recorded, want)
	}
	for i := range want {
		if recorded[i] != want[i] {
			t.Fatalf("recorded = %v, want %v", recorded, want)
		}
	}
}

func TestTransferProgressTrackerSingleDocStaysZero(t *testing.T) {
	called := false
	tracker := newTransferProgressTracker(1, func(_ context.Context, _ int) (bool, error) {
		called = true
		return true, nil
	})
	if err := tracker.report(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	if called {
		t.Fatal("expected single-document job not to report live completion before terminal commit")
	}
}
