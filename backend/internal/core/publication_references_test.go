package core

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestFrozenDocumentLinks(t *testing.T) {
	packages := "../../../packages"
	read := func(parts ...string) []byte {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join(append([]string{packages}, parts...)...))
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	decode := func(raw []byte, out any) {
		t.Helper()
		if err := json.Unmarshal(raw, out); err != nil {
			t.Fatal(err)
		}
	}
	encode := func(value any) []byte {
		t.Helper()
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	manifest := read("publication-schema", "examples", "valid.json")
	faq := read("publication-schema", "examples", "faq-payload.json")
	files := map[string][]byte{"faq/faq-1-r7.json": faq}
	if !ValidPublicationDocumentReferences(manifest, files) {
		t.Fatal("historical V1 manifest and FAQ payload rejected")
	}

	var matrix struct {
		Cases []struct {
			Name         string
			Expect       bool
			TargetAnchor string
			Bindings     []any
		}
	}
	decode(read("publication-schema", "examples", "document-link-bindings.json"), &matrix)
	if len(matrix.Cases) < 8 {
		t.Fatal("missing binding test cases")
	}
	inline, err := os.ReadFile(filepath.Join("..", "..", "..", "api", "schemas", "fixtures", "kdoc-valid-document-links.json"))
	if err != nil {
		t.Fatal(err)
	}
	var validBody map[string]any
	decode(inline, &validBody)
	for _, enabled := range []bool{false, true} {
		session := projectSession{api: (&API{}).WithInlineDocumentLinks(enabled)}
		if session.validKDocForWrite(validBody) != enabled {
			t.Fatalf("inline KDoc write admission disagrees with flag %v", enabled)
		}
	}
	for _, tc := range matrix.Cases {
		for _, scope := range []string{"documents", "snippets", "faqs"} {
			t.Run(scope+"/"+tc.Name, func(t *testing.T) {
				var candidate, payload, body map[string]any
				decode(manifest, &candidate)
				decode(faq, &payload)
				decode(inline, &body)
				if tc.TargetAnchor != "" {
					quote := manifestEntries(body["content"])[0]
					paragraph := manifestEntries(quote["content"])[0]
					for _, run := range manifestEntries(paragraph["content"]) {
						for _, mark := range manifestEntries(run["marks"]) {
							attrs, _ := mark["attrs"].(map[string]any)
							if attrs["occurrenceId"] == "ref-a" {
								attrs["blockId"] = tc.TargetAnchor
							}
						}
					}
				}
				source, bodyKey := payload, "answer"
				if scope != "faqs" {
					source, bodyKey = manifestEntries(candidate[scope])[0], "body"
				}
				sourceBody := source[bodyKey].(map[string]any)
				sourceBody["content"] = append(sourceBody["content"].([]any), body["content"].([]any)...)
				bindings := source["bindings"].(map[string]any)
				bindings["documents"] = append(bindings["documents"].([]any), tc.Bindings...)
				files["faq/faq-1-r7.json"] = encode(payload)
				if got := ValidPublicationDocumentReferences(encode(candidate), files); got != tc.Expect {
					t.Fatalf("closure valid = %v, want %v", got, tc.Expect)
				}
			})
		}
	}

	// Publication V3 + FAQ Payload V3 compatibility: valid V3 passes; malformed
	// or orphan document binding in V3 fails.
	v3Manifest := read("publication-schema", "fixtures", "v3", "valid.json")
	v3Faq := read("publication-schema", "examples", "faq-payload-v3.json")
	v3Files := map[string][]byte{"faq/faq-1-r7.json": v3Faq}
	if !ValidPublicationDocumentReferences(v3Manifest, v3Files) {
		t.Fatal("V3 manifest and V3 FAQ payload rejected")
	}
	var brokenV3 map[string]any
	decode(v3Manifest, &brokenV3)
	docBindings := manifestEntries(brokenV3["documents"])[0]["bindings"].(map[string]any)
	docBindings["documents"] = append(docBindings["documents"].([]any), map[string]any{
		"blockId": "orphan-block", "documentId": "doc-missing", "targetLocale": "en",
	})
	if ValidPublicationDocumentReferences(encode(brokenV3), v3Files) {
		t.Fatal("V3 manifest with invalid document binding accepted")
	}
}
