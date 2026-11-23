package core

import (
	"encoding/json"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func TestKDocHealthRefsPointersAndKinds(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{
				map[string]any{"type": "text", "text": "in", "marks": []any{
					map[string]any{"type": "link", "attrs": map[string]any{"href": "#p1"}},
					map[string]any{"type": "link", "attrs": map[string]any{"href": "https://example.com"}},
					map[string]any{"type": "bold"},
				}},
			}},
			map[string]any{"type": "image", "id": "img", "attrs": map[string]any{"assetId": "asset-1"}},
			map[string]any{"type": "snippetRef", "id": "snip", "attrs": map[string]any{"snippetId": "snippet-1", "revision": float64(3)}},
			map[string]any{"type": "documentRef", "id": "doc", "attrs": map[string]any{"documentId": "doc-2", "blockId": "b-2"}},
			map[string]any{"type": "apiRef", "id": "api", "attrs": map[string]any{"apiDefinitionId": "api-1", "operationId": "getThing"}},
		},
	}
	refs := kdocHealthRefs(body)
	if len(refs) != 6 {
		t.Fatalf("refs=%d %#v", len(refs), refs)
	}
	byPointer := map[string]healthRef{}
	for _, ref := range refs {
		byPointer[ref.pointer] = ref
	}
	link, ok := byPointer["/content/0/content/0/marks/0"]
	if !ok || link.referenceType != coreapi.HealthReferenceTypeBlockLink || link.targetID != "p1" || link.blockID != "p1" {
		t.Fatalf("block link %#v", link)
	}
	external, ok := byPointer["/content/0/content/0/marks/1"]
	if !ok || external.referenceType != coreapi.HealthReferenceTypeExternalLink || external.targetID != "https://example.com" {
		t.Fatalf("external link %#v", external)
	}
	if _, ok := byPointer["/content/0/content/0/marks/2"]; ok {
		t.Fatal("non-link mark became a health reference")
	}
	image, ok := byPointer["/content/1"]
	if !ok || image.referenceType != coreapi.HealthReferenceTypeAssetReference || image.targetID != "asset-1" || image.blockID != "img" {
		t.Fatalf("asset %#v", image)
	}
	snippet, ok := byPointer["/content/2"]
	if !ok || snippet.referenceType != coreapi.HealthReferenceTypeSnippetReference || snippet.revision != 3 || snippet.targetID != "snippet-1" {
		t.Fatalf("snippet %#v", snippet)
	}
	document, ok := byPointer["/content/3"]
	if !ok || document.referenceType != coreapi.HealthReferenceTypeDocumentReference || document.anchor != "b-2" || document.targetID != "doc-2" {
		t.Fatalf("document %#v", document)
	}
	api, ok := byPointer["/content/4"]
	if !ok || api.referenceType != coreapi.HealthReferenceTypeApiReference || api.operationID != "getThing" {
		t.Fatalf("api %#v", api)
	}
}

func TestPublicationHealthClosureReportsEveryBindingKind(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "documentRef", "id": "ref-doc", "attrs": map[string]any{"documentId": "target", "blockId": "anchor-1"}},
			map[string]any{"type": "snippetRef", "id": "ref-snippet", "attrs": map[string]any{"snippetId": "snippet-1", "revision": 1}},
			map[string]any{"type": "image", "id": "ref-asset", "attrs": map[string]any{"assetId": "asset-1"}},
			map[string]any{"type": "apiRef", "id": "ref-api", "attrs": map[string]any{"apiDefinitionId": "api-1"}},
		},
	}
	target := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{"type": "paragraph", "id": "other-anchor", "content": []any{}}},
	}
	bindings := map[string]any{
		"documents": []any{map[string]any{"blockId": "ref-doc", "documentId": "target", "targetLocale": "en"}},
		"snippets":  []any{map[string]any{"blockId": "ref-snippet", "snippetId": "snippet-1", "revision": float64(2), "locale": "en"}},
		"assets":    []any{map[string]any{"blockId": "ref-asset", "assetId": "asset-1", "version": float64(2)}},
		"apis":      []any{map[string]any{"blockId": "ref-api", "apiDefinitionId": "api-1", "definitionRevision": float64(2)}},
	}
	manifest := map[string]any{
		"documents": []any{
			map[string]any{
				"documentId": "source",
				"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
				"body":       body,
				"bindings":   bindings,
			},
			map[string]any{
				"documentId": "target",
				"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
				"body":       target,
				"bindings":   map[string]any{},
			},
		},
		"snippets": []any{
			map[string]any{"snippetId": "snippet-1", "revision": float64(1), "locale": "en", "body": map[string]any{}, "bindings": map[string]any{}},
		},
		"assets": []any{map[string]any{"assetId": "asset-1", "version": float64(1)}},
		"apis":   []any{map[string]any{"apiDefinitionId": "api-1", "definitionRevision": float64(1)}},
	}
	closure := publicationHealthClosure(manifest)
	collector := &publicationIssueCollector{closure: closure}
	collector.checkBindings("/documents/source", "en", "en", "Source Doc", body, bindings)
	reasons := map[string]string{}
	for _, issue := range collector.issues {
		reasons[issue.Pointer] = string(issue.Reason)
	}
	want := map[string]string{
		"/documents/source/blocks/ref-doc":     "missing_anchor",
		"/documents/source/blocks/ref-snippet": "missing_snippet_revision",
		"/documents/source/blocks/ref-asset":   "missing_asset_version",
		"/documents/source/blocks/ref-api":     "missing_api_revision",
	}
	for pointer, reason := range want {
		if reasons[pointer] != reason {
			t.Fatalf("%s=%q, want %q (all %#v)", pointer, reasons[pointer], reason, reasons)
		}
	}
	if collector.references != 4 {
		t.Fatalf("references=%d", collector.references)
	}
	// A valid binding can still name a document missing from the manifest.
	delete(closure.documents["en"], "target")
	collector.checkBindings("/documents/source", "en", "en", "Source Doc", body, map[string]any{
		"documents": []any{map[string]any{"blockId": "ref-doc", "documentId": "target", "targetLocale": "en"}},
	})
	found := false
	for _, issue := range collector.issues {
		if issue.Reason == coreapi.MissingManifestDocument && issue.TargetId == "target" {
			found = true
		}
	}
	if !found {
		t.Fatal("missing manifest document not reported")
	}
	if _, err := json.Marshal(collector.issues); err != nil {
		t.Fatal(err)
	}
}

func TestPublicationHealthStrictBindingModeAcrossManifestVersions(t *testing.T) {
	sourceBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "documentRef", "id": "ref-doc", "attrs": map[string]any{"documentId": "missing-doc", "blockId": "b-1"}},
		},
	}
	emptyBindings := map[string]any{"documents": []any{}, "snippets": []any{}, "assets": []any{}, "apis": []any{}}

	for _, tc := range []struct {
		version    float64
		wantIssues int
	}{
		{version: 1, wantIssues: 1}, // V1 strict binding rejects missing document binding
		{version: 2, wantIssues: 0}, // V2 allows degraded documentRef without binding
		{version: 3, wantIssues: 0}, // V3 preserves V2 non-strict excerpt degradation
	} {
		manifest := map[string]any{
			"schema":  "publication",
			"version": tc.version,
			"documents": []any{
				map[string]any{
					"documentId": "source",
					"locale":     map[string]any{"target": "en", "actual": "en", "fallback": false},
					"body":       sourceBody,
					"bindings":   emptyBindings,
				},
			},
		}
		closure := publicationHealthClosure(manifest)
		collector := &publicationIssueCollector{
			closure: closure,
			strict:  manifestNumber(manifest, "version") == 1,
			issues:  []coreapi.PublicationHealthIssue{},
		}
		collector.checkBindings("/documents/source", "en", "en", "Source Doc", sourceBody, emptyBindings)
		if len(collector.issues) != tc.wantIssues {
			t.Fatalf("manifest version %v issues=%d, want %d (%#v)", tc.version, len(collector.issues), tc.wantIssues, collector.issues)
		}
	}
}
