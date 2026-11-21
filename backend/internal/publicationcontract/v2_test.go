package publicationcontract

import (
	"encoding/json"
	"testing"
)

func v2Manifest(t *testing.T) map[string]any {
	t.Helper()
	body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p-source", "content": []any{
				map[string]any{"type": "text", "text": "See "},
				map[string]any{"type": "text", "text": "target", "marks": []any{
					map[string]any{"type": "documentLink", "attrs": map[string]any{
						"occurrenceId": "occ-1", "documentId": "doc-target", "blockId": "p-target",
					}},
				}},
			}},
			map[string]any{"type": "documentRef", "id": "ref-1", "attrs": map[string]any{
				"documentId": "doc-target", "blockId": "p-target",
			}},
		},
	}
	targetBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p-target", "content": []any{
				map[string]any{"type": "text", "text": "Frozen target text"},
			}},
		},
	}
	return map[string]any{
		"schema": "publication", "version": 2, "publicationId": "pub-1",
		"site":           map[string]any{"siteId": "site-1", "projectId": "project-1", "name": "Site", "access": map[string]any{"mode": "public"}},
		"theme":          map[string]any{"name": "help-center", "tokens": map[string]any{"primaryColor": "#111111", "backgroundColor": "#FFFFFF", "textColor": "#000000", "fontFamily": "system-sans"}},
		"locales":        map[string]any{"default": "en", "targets": []any{"en"}, "missingTranslation": "hide"},
		"productVersion": nil,
		"navigation":     []any{},
		"documents": []any{
			map[string]any{
				"documentId": "doc-source", "spaceId": "space-1", "revision": 1,
				"locale":   map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience": "Public", "title": "Source", "route": "/en/source", "body": body,
				"bindings": map[string]any{
					"assets": []any{}, "snippets": []any{},
					"documents": []any{
						map[string]any{"blockId": "p-source", "occurrenceId": "occ-1", "documentId": "doc-target", "targetLocale": "en"},
						map[string]any{"blockId": "ref-1", "documentId": "doc-target", "targetLocale": "en"},
					},
					"apis": []any{},
				},
			},
			map[string]any{
				"documentId": "doc-target", "spaceId": "space-1", "revision": 3,
				"locale":   map[string]any{"target": "en", "actual": "en", "fallback": false},
				"audience": "Public", "title": "Target", "route": "/en/target", "body": targetBody,
				"bindings": map[string]any{"assets": []any{}, "snippets": []any{}, "documents": []any{}, "apis": []any{}},
			},
		},
		"snippets": []any{},
		"faqs":     []any{},
		"apis":     []any{},
		"assets":   []any{},
		"resolution": map[string]any{
			"hidden": []any{}, "archivedSpaces": []any{},
		},
		"excerpts": []any{
			map[string]any{
				"sourceBlockId": "ref-1", "available": true,
				"target": map[string]any{
					"documentId": "doc-target", "revision": 3,
					"locale": map[string]any{"target": "en", "actual": "en", "fallback": false},
					"title":  "Target", "blockId": "p-target",
					"content": []any{map[string]any{"type": "paragraph", "id": "p-target", "content": []any{
						map[string]any{"type": "text", "text": "Frozen target text"},
					}}},
				},
			},
		},
	}
}

func encodeManifest(t *testing.T, manifest map[string]any) []byte {
	t.Helper()
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestValidateV2FrozenExcerptClosure(t *testing.T) {
	valid := encodeManifest(t, v2Manifest(t))
	if err := ValidateV2(valid, nil); err != nil {
		t.Fatalf("valid V2 manifest rejected: %v", err)
	}

	cases := []struct {
		name   string
		mutate func(map[string]any)
	}{
		{"missing excerpt", func(m map[string]any) { m["excerpts"] = []any{} }},
		{"orphan excerpt", func(m map[string]any) {
			excerpts := m["excerpts"].([]any)
			clone := map[string]any{"sourceBlockId": "not-a-ref", "available": false}
			m["excerpts"] = append(excerpts, clone)
		}},
		{"unavailable with target", func(m map[string]any) {
			entry := m["excerpts"].([]any)[0].(map[string]any)
			entry["available"] = false
		}},
		{"excerpt identity mismatch", func(m map[string]any) {
			entry := m["excerpts"].([]any)[0].(map[string]any)
			entry["target"].(map[string]any)["blockId"] = "p-other"
		}},
		{"fallback excerpt", func(m map[string]any) {
			entry := m["excerpts"].([]any)[0].(map[string]any)
			locale := entry["target"].(map[string]any)["locale"].(map[string]any)
			locale["fallback"] = true
		}},
		{"binding target absent", func(m map[string]any) {
			documents := m["documents"].([]any)
			bindings := documents[0].(map[string]any)["bindings"].(map[string]any)
			bindings["documents"] = []any{map[string]any{"blockId": "p-source", "occurrenceId": "occ-1", "documentId": "doc-ghost", "targetLocale": "en"}}
		}},
		{"binding anchor absent", func(m map[string]any) {
			documents := m["documents"].([]any)
			bindings := documents[0].(map[string]any)["bindings"].(map[string]any)
			bindings["documents"] = []any{map[string]any{"blockId": "ref-1", "documentId": "doc-target", "targetLocale": "en"}}
			// Keep the excerpt identity consistent but point both the reference
			// and the excerpt at a block the frozen target body does not carry.
			body := documents[0].(map[string]any)["body"].(map[string]any)
			for _, item := range body["content"].([]any) {
				if block, ok := item.(map[string]any); ok && block["type"] == "documentRef" {
					block["attrs"].(map[string]any)["blockId"] = "p-nope"
				}
			}
			entry := m["excerpts"].([]any)[0].(map[string]any)
			entry["target"].(map[string]any)["blockId"] = "p-nope"
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			manifest := v2Manifest(t)
			tc.mutate(manifest)
			if err := ValidateV2(encodeManifest(t, manifest), nil); err == nil {
				t.Fatal("invalid V2 manifest accepted")
			}
		})
	}
}

func TestValidateV2AcceptsDanglingLinkAndUnavailableExcerpt(t *testing.T) {
	manifest := v2Manifest(t)
	documents := manifest["documents"].([]any)
	source := documents[0].(map[string]any)
	// Remove the documentLink binding entirely and turn the excerpt unavailable:
	// both are the intended degradation, not snapshot corruption.
	source["bindings"].(map[string]any)["documents"] = []any{
		map[string]any{"blockId": "ref-1", "documentId": "doc-target", "targetLocale": "en"},
	}
	entry := manifest["excerpts"].([]any)[0].(map[string]any)
	delete(entry, "target")
	entry["available"] = false
	if err := ValidateV2(encodeManifest(t, manifest), nil); err != nil {
		t.Fatalf("degraded V2 manifest rejected: %v", err)
	}
}

func TestValidateV2RejectsBindingBlockInExcerpt(t *testing.T) {
	manifest := v2Manifest(t)
	entry := manifest["excerpts"].([]any)[0].(map[string]any)
	entry["target"].(map[string]any)["content"] = []any{
		map[string]any{"type": "image", "id": "p-target", "attrs": map[string]any{"assetId": "asset-1"}},
	}
	if err := ValidateV2(encodeManifest(t, manifest), nil); err == nil {
		t.Fatal("excerpt with a binding block accepted")
	}
}
