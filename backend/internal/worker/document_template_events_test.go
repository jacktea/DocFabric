package worker

import (
	"context"
	"testing"
)

// P2-T159: document_template change events are classified as irrelevant for
// both search projections; every production core.change.v1 consumer must ack
// them safely as no-ops without touching storage or Meilisearch.
func TestDocumentTemplateEventsAckedAsNoop(t *testing.T) {
	payload := []byte(`{"id":"evt-tpl-1","eventType":"core.change.v1","schemaVersion":1,"projectId":"p1","actorId":"u1","mutationId":"abcdefghijklmnopqrstuvwxyz0123456789_ABCDEF","operation":"document-template-create","occurredAt":"2026-12-20T12:00:00.123456Z","change":"created","target":{"kind":"document_template","id":"tpl_1","locale":"en-US"},"versions":{"metadataVersion":"v1"}}`)
	event := Event{
		ID: "evt-tpl-1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "tpl_1", Payload: payload,
	}
	if IsPublicationBuildCommand(event) {
		t.Fatal("document_template event must not be a publication build command")
	}
	ctx := context.Background()
	if errs := AdminSearchBatchProjectionHandler(nil, nil, nil)(ctx, []Event{event}); len(errs) != 0 {
		t.Fatalf("admin search projection did not ack document_template: %v", errs)
	}
	if err := ReaderSearchProjectionHandler(nil, nil, nil)(ctx, event); err != nil {
		t.Fatalf("reader search projection did not ack document_template: %v", err)
	}
	if err := AdminChunkProjectionHandler(nil, nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("admin chunk projection did not ack document_template: %v", err)
	}
	if err := ReaderChunkProjectionHandler(nil, nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("reader chunk projection did not ack document_template: %v", err)
	}
	if err := ReaderChunkDeferredEnqueuer(nil, nil)(ctx, event); err != nil {
		t.Fatalf("reader chunk deferred enqueuer did not ack document_template: %v", err)
	}
	if err := AdminChunkDelayEnqueueHandler(nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("admin chunk delay enqueue handler did not ack document_template: %v", err)
	}
}

func TestDocumentTemplateCategoryEventsAckedAsNoop(t *testing.T) {
	payload := []byte(`{"id":"evt-tcat-1","eventType":"core.change.v1","schemaVersion":1,"projectId":"p1","actorId":"u1","mutationId":"abcdefghijklmnopqrstuvwxyz0123456789_ABCDEF","operation":"document-template-category-create","occurredAt":"2026-12-20T12:00:00.123456Z","change":"created","target":{"kind":"document_template_category","id":"tcat_1"},"versions":{"metadataVersion":"v1"}}`)
	event := Event{
		ID: "evt-tcat-1", ProjectID: "p1", Type: CoreChangeEventType, AggregateID: "tcat_1", Payload: payload,
	}
	if IsPublicationBuildCommand(event) {
		t.Fatal("document_template_category event must not be a publication build command")
	}
	ctx := context.Background()
	if errs := AdminSearchBatchProjectionHandler(nil, nil, nil)(ctx, []Event{event}); len(errs) != 0 {
		t.Fatalf("admin search projection did not ack document_template_category: %v", errs)
	}
	if err := ReaderSearchProjectionHandler(nil, nil, nil)(ctx, event); err != nil {
		t.Fatalf("reader search projection did not ack document_template_category: %v", err)
	}
	if err := AdminChunkProjectionHandler(nil, nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("admin chunk projection did not ack document_template_category: %v", err)
	}
	if err := ReaderChunkProjectionHandler(nil, nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("reader chunk projection did not ack document_template_category: %v", err)
	}
	if err := ReaderChunkDeferredEnqueuer(nil, nil)(ctx, event); err != nil {
		t.Fatalf("reader chunk deferred enqueuer did not ack document_template_category: %v", err)
	}
	if err := AdminChunkDelayEnqueueHandler(nil, ChunkProjectionConfig{})(ctx, event); err != nil {
		t.Fatalf("admin chunk delay enqueue handler did not ack document_template_category: %v", err)
	}
}
