package kdoc

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

// The binary must carry the complete formal schema, including Unicode and all
// definitions, so validation never depends on its launch directory.
func TestEmbeddedFormalSchemaMatchesSource(t *testing.T) {
	if !reflect.DeepEqual(NewFormal().schema, loadSchema(t)) {
		t.Fatal("embedded schema differs from formal source")
	}
	if len(formalSchemas) != 1 {
		t.Fatalf("expected exactly 1 embedded schema in kdoc, got %d", len(formalSchemas))
	}
	if _, ok := formalSchemas[FormalSchemaID]; !ok {
		t.Fatalf("expected FormalSchemaID %q in formalSchemas", FormalSchemaID)
	}
	if !reflect.DeepEqual(FormalSchemaResource(), loadSchema(t)) {
		t.Fatal("FormalSchemaResource differs from formal source")
	}
}

func repoRoot(t *testing.T) string {
	t.Helper()
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	return filepath.Join(filepath.Dir(thisFile), "..", "..")
}

func loadSchema(t *testing.T) any {
	t.Helper()
	schemaBytes, err := os.ReadFile(filepath.Join(repoRoot(t), "packages", "kdoc-schema", "schema.json"))
	if err != nil {
		t.Fatalf("read schema.json: %v", err)
	}
	var schema any
	if err := json.Unmarshal(schemaBytes, &schema); err != nil {
		t.Fatalf("parse schema.json: %v", err)
	}
	return schema
}

func validate(t *testing.T, document string) (string, []Issue) {
	t.Helper()
	var parsed any
	if err := json.Unmarshal([]byte(document), &parsed); err != nil {
		t.Fatalf("parse document: %v", err)
	}
	return New(loadSchema(t)).Validate(parsed)
}

func doc(content string) string {
	return `{"schema":"kdoc","version":1,"type":"document","content":[` + content + `]}`
}

// TestSharedFixtureMatrix pins the Go end to the exact verdicts and issue
// lists recorded in the shared manifest; the TS side runs the same matrix.
func TestSharedFixtureMatrix(t *testing.T) {
	manifest := filepath.Join(repoRoot(t), "packages", "kdoc-schema", "fixtures", "cases.json")
	schemaPath := filepath.Join(repoRoot(t), "packages", "kdoc-schema", "schema.json")
	report, err := RunMatrix(manifest, schemaPath)
	if err != nil {
		t.Fatalf("RunMatrix: %v", err)
	}
	if len(report.Results) == 0 {
		t.Fatal("matrix ran zero entries")
	}
	for _, result := range report.Results {
		if !result.MatchesManifest {
			t.Errorf("%s: verdict %q issues %v disagree with cases.json", result.File, result.Verdict, result.Issues)
		}
	}
	if !report.OK {
		t.Fatal("shared fixture matrix disagrees with cases.json")
	}
}

func TestUnknownNodeCollapsesToOneLocatedIssue(t *testing.T) {
	verdict, issues := validate(t, doc(`{"type":"html","id":"raw"}`))
	if verdict != VerdictInvalid {
		t.Fatalf("verdict = %q", verdict)
	}
	want := []Issue{{Path: "/content/0", Code: "schema",
		Message: "no allowed node schema matches type 'html'"}}
	if len(issues) != 1 || issues[0] != want[0] {
		t.Fatalf("issues = %v; want %v", issues, want)
	}
}

func TestKnownTypeWithBadAttrsKeepsPreciseErrors(t *testing.T) {
	_, issues := validate(t, doc(`{"type":"image","id":"img","attrs":{"assetId":"a","altText":null}}`))
	want := Issue{Path: "/content/0/attrs/altText", Code: "schema", Message: "must be string"}
	if len(issues) != 1 || issues[0] != want {
		t.Fatalf("issues = %v; want [%v]", issues, want)
	}
}

func TestDuplicateBlockIDsAreSemanticLayerWithPaths(t *testing.T) {
	document := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"paragraph","id":"dup","content":[]},
		{"type":"paragraph","id":"dup","content":[]},
		{"type":"blockquote","id":"q","content":[
			{"type":"paragraph","id":"dup","content":[]}
		]}
	]}`
	verdict, issues := validate(t, document)
	if verdict != VerdictInvalid {
		t.Fatalf("verdict = %q", verdict)
	}
	if len(issues) != 2 ||
		issues[0].Path != "/content/1" ||
		issues[1].Path != "/content/2/content/0" {
		t.Fatalf("issues = %v; want repeats at /content/1 and /content/2/content/0", issues)
	}
	for _, issue := range issues {
		if issue.Code != "duplicate_block_id" ||
			issue.Message != "duplicate block id 'dup'" {
			t.Fatalf("issue = %v", issue)
		}
	}
}

// The structural layer short-circuits: duplicate IDs are only reported for
// structurally valid documents, never mixed with schema issues.
func TestStructureFailureSuppressesDuplicateLayer(t *testing.T) {
	document := `{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"html","id":"same"},
		{"type":"paragraph","id":"same","content":[]}
	]}`
	_, issues := validate(t, document)
	if len(issues) != 1 || issues[0].Code != "schema" {
		t.Fatalf("issues = %v; want exactly one structural issue", issues)
	}
}

// U+00A0 in href is the ECMA-262 vs RE2 \s divergence probe; both ends must
// reject it now that schema.json spells the whitespace class out literally.
func TestHrefNBSPRejected(t *testing.T) {
	for _, href := range []string{
		"https://example.org/\u00a0x",
		"https://example.org/\u2003x",
		"https://example.org/\ufeff",
		"https://example.org/\u000bx",
	} {
		document := map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{
					"type": "paragraph", "id": "p",
					"content": []any{
						map[string]any{
							"type": "text", "text": "x",
							"marks": []any{
								map[string]any{
									"type":  "link",
									"attrs": map[string]any{"href": href},
								},
							},
						},
					},
				},
			},
		}
		encoded, err := json.Marshal(document)
		if err != nil {
			t.Fatalf("marshal document: %v", err)
		}
		verdict, issues := validate(t, string(encoded))
		if verdict != VerdictInvalid {
			t.Fatalf("href %q: verdict = %q", href, verdict)
		}
		if len(issues) != 1 || !strings.Contains(issues[0].Message, "must match pattern") {
			t.Fatalf("href %q: issues = %v", href, issues)
		}
	}
}

func TestValidDocumentsPass(t *testing.T) {
	verdict, issues := validate(t, doc(`{"type":"snippetRef","id":"s","attrs":{"snippetId":"snippet-1","revision":9007199254740991}}`))
	if verdict != VerdictValid || len(issues) != 0 {
		t.Fatalf("verdict = %q issues = %v", verdict, issues)
	}
	verdict, issues = validate(t, doc(`{"type":"image","id":"i","attrs":{"assetId":"asset-1","altText":""}}`))
	if verdict != VerdictValid || len(issues) != 0 {
		t.Fatalf("verdict = %q issues = %v", verdict, issues)
	}
}

func TestUnsupportedSchemaKeywordFailsClosed(t *testing.T) {
	schema := loadSchema(t)
	if _, ok := schema.(map[string]any); !ok {
		t.Fatal("schema root must be an object")
	}
	clone := deepCopyMap(schema.(map[string]any))
	defs := clone["$defs"].(map[string]any)
	paragraph := defs["paragraph"].(map[string]any)
	paragraph["deprecatedKeyword"] = map[string]any{"type": "string"}
	var parsed any
	if err := json.Unmarshal([]byte(doc(`{"type":"paragraph","id":"p","content":[]}`)), &parsed); err != nil {
		t.Fatal(err)
	}
	verdict, issues := New(clone).Validate(parsed)
	if verdict != VerdictInvalid || len(issues) != 1 ||
		issues[0].Message != "unsupported schema keyword 'deprecatedKeyword'" {
		t.Fatalf("verdict = %q issues = %v; want closed failure", verdict, issues)
	}
}

func deepCopyMap(source map[string]any) map[string]any {
	encoded, err := json.Marshal(source)
	if err != nil {
		panic(err)
	}
	var cloned map[string]any
	if err := json.Unmarshal(encoded, &cloned); err != nil {
		panic(err)
	}
	return cloned
}

func TestComparePathsOrdersNumerically(t *testing.T) {
	ordered := []string{"/content/2", "/content/10", "/content/10/attrs", "/title"}
	for i := 1; i < len(ordered); i++ {
		if comparePaths(ordered[i-1], ordered[i]) >= 0 {
			t.Fatalf("%s should sort before %s", ordered[i-1], ordered[i])
		}
		if comparePaths(ordered[i], ordered[i-1]) <= 0 {
			t.Fatalf("%s should sort after %s", ordered[i], ordered[i-1])
		}
	}
}

func TestValidateIntegrityPreservesHistoricalNestedDocuments(t *testing.T) {
	root := repoRoot(t)
	validator := New(loadSchema(t))
	for _, name := range []string{
		"invalid-nested-table-direct.json",
		"invalid-nested-table-indirect.json",
		"invalid-nested-tabs-direct.json",
		"invalid-nested-tabs-indirect.json",
		"invalid-nested-depth-exceeded.json",
		"invalid-nested-combined-order.json",
	} {
		raw, err := os.ReadFile(filepath.Join(root, "packages", "kdoc-schema", "fixtures", "cases", name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		var parsed any
		if err := json.Unmarshal(raw, &parsed); err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		if verdict, issues := validator.Validate(parsed); verdict != VerdictInvalid || len(issues) == 0 {
			t.Fatalf("%s: Validate = (%q, %v); want invalid with issues", name, verdict, issues)
		}
		if verdict, issues := validator.ValidateIntegrity(parsed); verdict != VerdictValid || len(issues) != 0 {
			t.Fatalf("%s: ValidateIntegrity = (%q, %v); want valid for historical compatibility", name, verdict, issues)
		}
	}
}

func TestDeepListsInsideDepthThreeStructuralContainersPassValidate(t *testing.T) {
	node := map[string]any{
		"type": "bulletList",
		"id":   "go-list-8",
		"content": []any{
			map[string]any{
				"type": "listItem",
				"id":   "go-li-8",
				"content": []any{
					map[string]any{"type": "paragraph", "id": "go-leaf", "content": []any{}},
				},
			},
		},
	}
	for level := 7; level >= 1; level-- {
		node = map[string]any{
			"type": "bulletList",
			"id":   "go-list-" + string(rune('0'+level)),
			"content": []any{
				map[string]any{
					"type":    "listItem",
					"id":      "go-li-" + string(rune('0'+level)),
					"content": []any{node},
				},
			},
		}
	}
	document := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{
				"type": "details", "id": "go-d1", "attrs": map[string]any{"summary": "S"},
				"content": []any{
					map[string]any{
						"type": "callout", "id": "go-c2", "attrs": map[string]any{"kind": "info"},
						"content": []any{
							map[string]any{
								"type":    "blockquote",
								"id":      "go-b3",
								"content": []any{node},
							},
						},
					},
				},
			},
		},
	}
	verdict, issues := New(loadSchema(t)).Validate(document)
	if verdict != VerdictValid || len(issues) != 0 {
		t.Fatalf("Validate = (%q, %v); want valid", verdict, issues)
	}
}

func TestValidateIntegrityPreservesHistoricalColumnsNestingDocuments(t *testing.T) {
	root := repoRoot(t)
	validator := New(loadSchema(t))
	for _, name := range []string{
		"invalid-nested-columns-direct.json",
		"invalid-nested-columns-indirect.json",
		"invalid-columns-in-table.json",
		"invalid-columns-depth-exceeded.json",
	} {
		raw, err := os.ReadFile(filepath.Join(root, "packages", "kdoc-schema", "fixtures", "cases", name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		var parsed any
		if err := json.Unmarshal(raw, &parsed); err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		if verdict, issues := validator.Validate(parsed); verdict != VerdictInvalid || len(issues) == 0 {
			t.Fatalf("%s: Validate = (%q, %v); want invalid with issues", name, verdict, issues)
		}
		if verdict, issues := validator.ValidateIntegrity(parsed); verdict != VerdictValid || len(issues) != 0 {
			t.Fatalf("%s: ValidateIntegrity = (%q, %v); want valid for historical compatibility", name, verdict, issues)
		}
	}
}

func TestColumnsMaxItemsAndHeadingNumberingInGoValidator(t *testing.T) {
	verdict, issues := validate(t, doc(`{"type":"heading","id":"h-num","attrs":{"level":2,"numbering":true,"numberingStart":2},"content":[{"type":"text","text":"Sec"}]}`))
	if verdict != VerdictValid || len(issues) != 0 {
		t.Fatalf("heading numbering Validate = (%q, %v); want valid", verdict, issues)
	}

	verdict, issues = validate(t, doc(`{"type":"columns","id":"cols-7","content":[
		{"type":"column","id":"c1","content":[{"type":"paragraph","id":"p1","content":[]}]},
		{"type":"column","id":"c2","content":[{"type":"paragraph","id":"p2","content":[]}]},
		{"type":"column","id":"c3","content":[{"type":"paragraph","id":"p3","content":[]}]},
		{"type":"column","id":"c4","content":[{"type":"paragraph","id":"p4","content":[]}]},
		{"type":"column","id":"c5","content":[{"type":"paragraph","id":"p5","content":[]}]},
		{"type":"column","id":"c6","content":[{"type":"paragraph","id":"p6","content":[]}]},
		{"type":"column","id":"c7","content":[{"type":"paragraph","id":"p7","content":[]}]}
	]}`))
	want := Issue{Path: "/content/0/content", Code: "schema", Message: "must have at most 6 items"}
	if verdict != VerdictInvalid || len(issues) != 1 || issues[0] != want {
		t.Fatalf("7-column Validate = (%q, %v); want [%v]", verdict, issues, want)
	}
}

func TestSectionExemptFromStructuralNestingAndPreservedInIntegrity(t *testing.T) {
	if IsStructuralContainer("section") {
		t.Fatal("section must not be counted as a structural container")
	}
	raw, err := os.ReadFile(filepath.Join(repoRoot(t), "packages", "kdoc-schema", "fixtures", "cases", "invalid-section-depth-exceeded.json"))
	if err != nil {
		t.Fatalf("read invalid-section-depth-exceeded.json: %v", err)
	}
	var parsed any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("parse fixture: %v", err)
	}
	validator := NewFormal()
	if verdict, issues := validator.Validate(parsed); verdict != VerdictInvalid || len(issues) != 1 || issues[0].Code != "max_nesting_depth" {
		t.Fatalf("Validate = (%q, %v); want max_nesting_depth", verdict, issues)
	}
	if verdict, issues := validator.ValidateIntegrity(parsed); verdict != VerdictValid || len(issues) != 0 {
		t.Fatalf("ValidateIntegrity = (%q, %v); want valid", verdict, issues)
	}
}
