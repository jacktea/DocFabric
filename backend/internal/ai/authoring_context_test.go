package ai

import (
	"context"
	"testing"
)

func TestDefaultAuthoringContextProvider(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "heading",
				"id":    "h1",
				"attrs": map[string]any{"level": float64(1)},
				"content": []any{
					map[string]any{"type": "text", "text": "Authentication"},
				},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p1",
				"content": []any{
					map[string]any{"type": "text", "text": "Use bearer tokens on API calls."},
				},
			},
		},
	}

	provider := DefaultAuthoringContextProvider{}
	res, err := provider.ResolveAuthoringContext(context.Background(), AuthoringContextRequest{
		Title:               "API Guide",
		Body:                body,
		UseProjectKnowledge: true,
	})
	if err != nil {
		t.Fatalf("ResolveAuthoringContext failed: %v", err)
	}
	if !res.Meta.KnowledgeRequested || res.Meta.KnowledgeAvailable {
		t.Fatalf("expected requested=true, available=false, got %+v", res.Meta)
	}
	if res.Meta.DegradedReason == nil || *res.Meta.DegradedReason != "project_knowledge_not_enabled" {
		t.Fatalf("expected degraded reason project_knowledge_not_enabled, got %+v", res.Meta.DegradedReason)
	}
	if len(res.OutlineHeadings) != 1 || res.OutlineHeadings[0] != "Authentication" {
		t.Fatalf("unexpected headings: %+v", res.OutlineHeadings)
	}
	if res.LocalExcerpt == "" {
		t.Fatalf("expected fallback local excerpt from body")
	}
}
