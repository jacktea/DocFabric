package core

import (
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func TestSelfReferenceHealthUsesContextBodyWithoutApproval(t *testing.T) {
	resolver := newHealthResolver(&projectSession{}, "proj-1")
	selfID := "doc_self_1"

	t.Run("valid self documentRef, documentLink, and whole-doc ref report zero issues", func(t *testing.T) {
		body := map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{
					"type": "heading", "id": "h-intro", "attrs": map[string]any{"level": 2},
					"content": []any{map[string]any{"type": "text", "text": "Intro"}},
				},
				map[string]any{
					"type": "paragraph", "id": "p-links",
					"content": []any{
						map[string]any{
							"type": "text", "text": "go to intro",
							"marks": []any{map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ-1",
									"documentId":   selfID,
									"blockId":      "h-intro",
								},
							}},
						},
					},
				},
				map[string]any{
					"type": "documentRef", "id": "ref-self-sec",
					"attrs": map[string]any{"documentId": selfID, "blockId": "h-intro"},
				},
				map[string]any{
					"type": "documentRef", "id": "ref-self-whole",
					"attrs": map[string]any{"documentId": selfID},
				},
			},
		}
		issues, summary, truncated, err := resolver.checkContext(selfID, body, "zh-CN", "Self Doc")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if truncated || len(issues) != 0 || summary.Broken != 0 || summary.References != 3 {
			t.Fatalf("got issues=%#v summary=%#v truncated=%v", issues, summary, truncated)
		}
	})

	t.Run("missing self anchor reports anchor_missing for both documentRef and documentLink", func(t *testing.T) {
		body := map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{
					"type": "paragraph", "id": "p-broken",
					"content": []any{
						map[string]any{
							"type": "text", "text": "missing inline",
							"marks": []any{map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ-missing",
									"documentId":   selfID,
									"blockId":      "h-nope",
								},
							}},
						},
					},
				},
				map[string]any{
					"type": "documentRef", "id": "ref-missing",
					"attrs": map[string]any{"documentId": selfID, "blockId": "h-nope"},
				},
			},
		}
		issues, summary, _, err := resolver.checkContext(selfID, body, "zh-CN", "Self Doc")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(issues) != 2 || summary.Broken != 2 || summary.References != 2 {
			t.Fatalf("got issues=%#v summary=%#v, want 2 anchor_missing", issues, summary)
		}
		for _, issue := range issues {
			if issue.Reason != coreapi.HealthIssueReasonAnchorMissing {
				t.Fatalf("got reason %q, want %q", issue.Reason, coreapi.HealthIssueReasonAnchorMissing)
			}
			if issue.TargetTitle.MustGet() != "Self Doc" {
				t.Fatalf("got targetTitle %q, want Self Doc", issue.TargetTitle.MustGet())
			}
		}
	})
}
