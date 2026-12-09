package search

import (
	"slices"
	"strings"
	"testing"
)

func TestPlainTextAndChunkKDocBodyIncludeColumnsAndNumberedHeadings(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-search-1",
				"attrs":   map[string]any{"level": 1, "numbering": true, "numberingStart": 2},
				"content": []any{map[string]any{"type": "text", "text": "Deployment Architecture"}},
			},
			map[string]any{
				"type":  "columns",
				"id":    "cols-search-1",
				"attrs": map[string]any{"gap": 24},
				"content": []any{
					map[string]any{
						"type":  "column",
						"id":    "col-search-l",
						"attrs": map[string]any{"width": 50},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p-col-l", "content": []any{map[string]any{"type": "text", "text": "Primary Kubernetes Cluster"}}},
						},
					},
					map[string]any{
						"type":  "column",
						"id":    "col-search-r",
						"attrs": map[string]any{"width": 50},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p-col-r", "content": []any{map[string]any{"type": "text", "text": "Secondary Standby Region"}}},
						},
					},
				},
			},
		},
	}

	plain := PlainText(body)
	for _, want := range []string{
		"Deployment Architecture",
		"Primary Kubernetes Cluster",
		"Secondary Standby Region",
	} {
		if !strings.Contains(plain, want) {
			t.Errorf("PlainText missing %q in:\n%s", want, plain)
		}
	}

	chunks := ChunkKDocBody(body, ChunkOptions{MaxChunkRunes: 500})
	if len(chunks) == 0 {
		t.Fatalf("expected non-empty chunks")
	}
	foundCols := false
	for _, ch := range chunks {
		if slices.Contains(ch.BlockIDs, "cols-search-1") &&
			strings.Contains(ch.BodyText, "Primary Kubernetes Cluster") &&
			strings.Contains(ch.BodyText, "Secondary Standby Region") {
			foundCols = true
		}
	}
	if !foundCols {
		t.Errorf("expected chunk containing cols-search-1 and both column texts, got %+v", chunks)
	}
}
