package core

import (
	"context"
	"errors"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/search"
)

type fakeMetricWriter struct {
	calls   int
	metrics []search.SearchMetric
	err     error
}

func (f *fakeMetricWriter) InsertSearchMetric(_ context.Context, metric search.SearchMetric) error {
	f.calls++
	f.metrics = append(f.metrics, metric)
	return f.err
}

func TestRecordSearchMetricIsBestEffort(t *testing.T) {
	writer := &fakeMetricWriter{err: errors.New("database unavailable")}
	api := &API{metrics: writer}
	// A failing writer is logged and swallowed: the recorder returns normally,
	// so the already-fixed search response is unaffected (ADR-031 §4).
	api.recordSearchMetric(context.Background(), search.SearchMetric{
		Surface:     search.MetricSurfaceAdmin,
		ProjectID:   "project",
		QueryText:   "guide",
		ResultTotal: 2,
	})
	if writer.calls != 1 {
		t.Fatalf("writer calls = %d, want 1", writer.calls)
	}
}

func TestRecordSearchMetricSkipsNonSearches(t *testing.T) {
	writer := &fakeMetricWriter{}
	api := &API{metrics: writer}
	api.recordSearchMetric(context.Background(), search.SearchMetric{
		Surface:   search.MetricSurfaceAdmin,
		ProjectID: "project",
		QueryText: "   ",
	})
	if writer.calls != 0 {
		t.Fatalf("filter-only request was recorded: %d calls", writer.calls)
	}
	var skeleton API
	skeleton.recordSearchMetric(context.Background(), search.SearchMetric{
		Surface:   search.MetricSurfaceAdmin,
		ProjectID: "project",
		QueryText: "guide",
	})
	if writer.calls != 0 {
		t.Fatalf("nil writer recorded: %d calls", writer.calls)
	}
}

func TestOptionalMetricFilter(t *testing.T) {
	if got := optionalMetricFilter[string](nil); got != "" {
		t.Fatalf("nil filter = %q, want empty", got)
	}
	value := "document"
	if got := optionalMetricFilter(&value); got != "document" {
		t.Fatalf("present filter = %q, want document", got)
	}
}
