package worker

import (
	"context"
	"testing"
)

// P2-T160: project_editorial_settings change events are irrelevant for both
// search projections; every production core.change.v1 consumer must acknowledge
// them safely as no-ops without touching storage or Meilisearch.
func TestProjectEditorialSettingsEventsAckedAsNoop(t *testing.T) {
	payload := []byte(`{"id":"evt-settings-1","eventType":"core.change.v1","schemaVersion":1,"projectId":"p1","actorId":"u1","mutationId":"abcdefghijklmnopqrstuvwxyz0123456789_ABCDEF","operation":"project-editorial-settings-update","occurredAt":"2026-12-20T12:00:00.123456Z","change":"updated","target":{"kind":"project_editorial_settings","id":"p1"},"versions":{"metadataVersion":"v1"}}`)
	event := Event{
		ID: "evt-settings-1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "p1", Payload: payload,
	}
	if IsPublicationBuildCommand(event) {
		t.Fatal("project_editorial_settings event must not be a publication build command")
	}
	ctx := context.Background()
	if errs := AdminSearchBatchProjectionHandler(nil, nil, nil)(ctx, []Event{event}); len(errs) != 0 {
		t.Fatalf("admin search projection did not ack project_editorial_settings: %v", errs)
	}
	if err := ReaderSearchProjectionHandler(nil, nil, nil)(ctx, event); err != nil {
		t.Fatalf("reader search projection did not ack project_editorial_settings: %v", err)
	}
	if err := AdminChunkProjectionHandler(nil, nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("admin chunk projection did not ack project_editorial_settings: %v", err)
	}
	if err := ReaderChunkProjectionHandler(nil, nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("reader chunk projection did not ack project_editorial_settings: %v", err)
	}
	if err := ReaderChunkDeferredEnqueuer(nil, nil)(ctx, event); err != nil {
		t.Fatalf("reader chunk deferred enqueuer did not ack project_editorial_settings: %v", err)
	}
	if err := AdminChunkDelayEnqueueHandler(nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("admin chunk delay enqueue handler did not ack project_editorial_settings: %v", err)
	}
}
