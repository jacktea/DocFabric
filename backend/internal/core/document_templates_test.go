package core

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
)

func TestBuiltinTemplatesValid(t *testing.T) {
	specs := builtinTemplateSpecs()
	if len(specs) != 4 {
		t.Fatalf("builtin template count = %d, want 4", len(specs))
	}
	wantIDs := map[string]bool{
		builtinPRDID: true, builtinSOPID: true, builtinPostmortemID: true, builtinReleaseNotesID: true,
	}
	validator := kdoc.NewFormal()
	for _, spec := range specs {
		if !wantIDs[spec.ID] {
			t.Fatalf("unexpected builtin id %q", spec.ID)
		}
		delete(wantIDs, spec.ID)
		if !idPattern.MatchString(spec.ID) {
			t.Fatalf("builtin id %q violates core_id", spec.ID)
		}
		if !validTemplateCategory(spec.Category) {
			t.Fatalf("%s category %q invalid", spec.ID, spec.Category)
		}
		body := spec.Body()
		if verdict, issues := validator.Validate(body); verdict != kdoc.VerdictValid {
			t.Fatalf("%s body invalid: %+v", spec.ID, issues)
		}
		if spec.Name == "" || spec.TitlePattern == "" || spec.Description == "" {
			t.Fatalf("%s metadata incomplete", spec.ID)
		}
		dto, err := builtinTemplateDTO("project-1", spec)
		if err != nil {
			t.Fatalf("%s dto: %v", spec.ID, err)
		}
		if dto.Source != "builtin" || string(dto.TemplateId) != spec.ID {
			t.Fatalf("%s dto metadata = %+v", spec.ID, dto)
		}
		if _, ok := findBuiltinTemplate(spec.ID); !ok {
			t.Fatalf("findBuiltinTemplate(%s) failed", spec.ID)
		}
	}
	if len(wantIDs) != 0 {
		t.Fatalf("missing builtins: %v", wantIDs)
	}
}

func TestParseTemplateCreateAndReplaceBodies(t *testing.T) {
	validBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "Hi"}}}},
	}
	rawBody, _ := json.Marshal(validBody)
	body := map[string]json.RawMessage{
		"name":            json.RawMessage(`"  Release Notes  "`),
		"locale":          json.RawMessage(`"en-us"`),
		"body":            rawBody,
		"category":        json.RawMessage(`"release_notes"`),
		"defaultAudience": json.RawMessage(`"Internal"`),
		"description":     json.RawMessage(`"desc"`),
		"titlePattern":    json.RawMessage(`"Release — {title}"`),
		"spaceId":         json.RawMessage(`null`),
	}
	in, reject := parseCreateTemplateBody(body)
	if reject != nil {
		t.Fatalf("valid create body rejected: %+v", reject)
	}
	if in.name != "Release Notes" || in.locale != "en-US" || in.category != "release_notes" || in.spaceID != nil {
		t.Fatalf("unexpected parsed create input: %+v", in)
	}
	defaultBody := map[string]json.RawMessage{
		"name":   json.RawMessage(`"A Template"`),
		"locale": json.RawMessage(`"zh-cn"`),
		"body":   rawBody,
	}
	defaults, reject := parseCreateTemplateBody(defaultBody)
	if reject != nil {
		t.Fatalf("default create body rejected: %+v", reject)
	}
	if defaults.category != "custom" || defaults.defaultAudience != "Internal" || defaults.locale != "zh-CN" {
		t.Fatalf("unexpected defaults: %+v", defaults)
	}
	invalidCases := []map[string]json.RawMessage{
		{"name": json.RawMessage(`"   "`), "locale": json.RawMessage(`"en"`), "body": rawBody},
		{"name": json.RawMessage(`"x"`), "locale": json.RawMessage(`"bad_locale"`), "body": rawBody},
		{"name": json.RawMessage(`"x"`), "locale": json.RawMessage(`"en"`), "body": rawBody, "category": json.RawMessage(`"bad category!"`)},
		{"name": json.RawMessage(`"x"`), "locale": json.RawMessage(`"en"`), "body": rawBody, "extra": json.RawMessage(`true`)},
		{"name": json.RawMessage(`"x"`), "locale": json.RawMessage(`"en"`), "body": json.RawMessage(`{"schema":"kdoc","version":2,"type":"document","content":[]}`)},
	}
	for i, tc := range invalidCases {
		if _, reject := parseCreateTemplateBody(tc); reject == nil || reject.status != http.StatusUnprocessableEntity {
			t.Fatalf("invalid create case %d accepted: %+v", i, reject)
		}
	}
	replace := map[string]json.RawMessage{
		"name":            json.RawMessage(`"Name"`),
		"description":     json.RawMessage(`""`),
		"category":        json.RawMessage(`"custom"`),
		"locale":          json.RawMessage(`"en"`),
		"defaultAudience": json.RawMessage(`"Public"`),
		"titlePattern":    json.RawMessage(`""`),
		"body":            rawBody,
	}
	if _, reject := parseReplaceTemplateBody(replace); reject != nil {
		t.Fatalf("valid replace rejected: %+v", reject)
	}
	delete(replace, "titlePattern")
	if _, reject := parseReplaceTemplateBody(replace); reject == nil || reject.status != http.StatusUnprocessableEntity {
		t.Fatalf("replace missing required field accepted: %+v", reject)
	}
}

func TestTemplateBodyRegeneratesIDsAndDegradesLinks(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{
				"type": "heading", "id": "h1", "attrs": map[string]any{"level": 2},
				"content": []any{map[string]any{"type": "text", "text": "Intro"}},
			},
			map[string]any{
				"type": "paragraph", "id": "p1",
				"content": []any{
					map[string]any{"type": "text", "text": "jump", "marks": []any{
						map[string]any{"type": "link", "attrs": map[string]any{"href": "#h1"}},
					}},
					map[string]any{"type": "text", "text": " ok", "marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{
							"occurrenceId": "occ1", "documentId": "d_ok", "blockId": "b_ok",
						}},
					}},
					map[string]any{"type": "text", "text": " gone", "marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{
							"occurrenceId": "occ2", "documentId": "d_gone", "blockId": "b_gone",
						}},
					}},
				},
			},
		},
	}
	warnings := degradeDocumentLinks(body, map[string]bool{"d_ok": true})
	if len(warnings) != 1 || warnings[0].Code != "document_link_unavailable" || warnings[0].TargetId.IsNull() {
		t.Fatalf("unexpected degrade warnings: %+v", warnings)
	}
	if got, _ := warnings[0].TargetId.Get(); got != "d_gone" {
		t.Fatalf("warning targetId = %q, want d_gone", got)
	}
	// The unavailable documentLink mark was removed while the readable one stayed.
	marks := body["content"].([]any)[1].(map[string]any)["content"].([]any)[2].(map[string]any)["marks"]
	if marks != nil {
		t.Fatalf("unavailable link mark was not removed: %#v", marks)
	}
	first := body["content"].([]any)[1].(map[string]any)["content"].([]any)[0].(map[string]any)["marks"].([]any)[0].(map[string]any)
	firstLinkAttrs := first["attrs"].(map[string]any)
	firstHref := firstLinkAttrs["href"].(string)
	d1, _, err := remapKDocForDuplicate(body, "", "d_new_1", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	d2, _, err := remapKDocForDuplicate(body, "", "d_new_2", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	h1 := d1["content"].([]any)[0].(map[string]any)
	h2 := d2["content"].([]any)[0].(map[string]any)
	if h1["id"] == "h1" || h2["id"] == "h1" || h1["id"] == h2["id"] {
		t.Fatalf("block IDs not regenerated uniquely: %v %v", h1["id"], h2["id"])
	}
	p1 := d1["content"].([]any)[1].(map[string]any)
	anchor := p1["content"].([]any)[0].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)["href"].(string)
	if anchor != "#"+h1["id"].(string) {
		t.Fatalf("anchor %q not rewritten to new block id %v", anchor, h1["id"])
	}
	_ = firstHref
	link1 := p1["content"].([]any)[1].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
	link2 := d2["content"].([]any)[1].(map[string]any)["content"].([]any)[1].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
	if link1["occurrenceId"] == "occ1" || link1["occurrenceId"] == link2["occurrenceId"] {
		t.Fatalf("occurrenceId not regenerated uniquely: %v %v", link1["occurrenceId"], link2["occurrenceId"])
	}
}

func TestNativeTemplateMetaRoundTrip(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "Template"}}}},
	}
	var buf bytes.Buffer
	_, err := nativepkg.WritePackage(&buf, nativepkg.PackageInput{
		Config: nativepkg.WriterConfig{
			Kind: nativepkg.KindDocument, Scope: nativepkg.ScopeDocument, ContentMode: nativepkg.ContentModeWorkingCopy,
			TemplateMeta: &nativepkg.TemplateMeta{Name: "Template", Description: "Desc", Category: "custom", TitlePattern: "T — {title}"},
		},
		Documents: []nativepkg.DocumentBundle{{
			Document: nativepkg.DocumentMetadata{OriginalID: "tpl_1"},
			Variants: []nativepkg.Variant{{Locale: "en-US", Title: "Template", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: body}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	arch, err := nativepkg.OpenArchiveBytes(buf.Bytes(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if arch.Manifest.FormatVersion != 1 || arch.Manifest.TemplateMeta == nil || arch.Manifest.TemplateMeta.Name != "Template" ||
		arch.Manifest.TemplateMeta.TitlePattern != "T — {title}" {
		t.Fatalf("templateMeta roundtrip failed: %+v", arch.Manifest.TemplateMeta)
	}
}

func TestResolveImportedTemplateMetaFallback(t *testing.T) {
	noName := templateImportOptions{}
	meta := &nativepkg.TemplateMeta{Name: strings.Repeat("x", 121), Category: "sop"}
	name, _, category, _, warning := resolveImportedTemplateMeta(noName, meta, nativepkg.Variant{Title: "  Packaged Title  "})
	if name != "Packaged Title" || category != "sop" || warning == "" {
		t.Fatalf("fallback meta = name %q category %q warning %q", name, category, warning)
	}
	explicit := "Explicit"
	opts := templateImportOptions{name: &explicit, description: new(string), category: stringPtr("custom")}
	name, _, category, _, warning = resolveImportedTemplateMeta(opts, meta, nativepkg.Variant{Title: "Ignored"})
	if name != "Explicit" || category != "custom" || warning != "" {
		t.Fatalf("explicit meta = name %q category %q warning %q", name, category, warning)
	}
}

func stringPtr(v string) *string { return &v }

func TestTemplateDocumentBodyRoundTripRemapValid(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1, "numbering": true}, "content": []any{map[string]any{"type": "text", "text": "Title"}}},
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{
				map[string]any{"type": "text", "text": "link", "marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ1", "documentId": "d_ok", "blockId": "b1"}}}},
			}},
			map[string]any{"type": "table", "id": "t1", "attrs": map[string]any{"borderStyle": "solid", "borderWidth": 2, "borderColor": "#112233", "borderOpacity": 80}, "content": []any{
				map[string]any{"type": "tableRow", "id": "r1", "content": []any{
					map[string]any{"type": "tableHeader", "id": "th1", "attrs": map[string]any{"colwidth": []any{120, 240}}, "content": []any{map[string]any{"type": "paragraph", "id": "hp1", "content": []any{map[string]any{"type": "text", "text": "Col"}}}}},
					map[string]any{"type": "tableCell", "id": "tc1", "attrs": map[string]any{"backgroundColor": "#fafafa"}, "content": []any{map[string]any{"type": "paragraph", "id": "cp1", "content": []any{map[string]any{"type": "text", "text": "Val"}}}}},
				}},
			}},
			map[string]any{"type": "image", "id": "i1", "attrs": map[string]any{"assetId": "a1", "altText": "Alt"}},
			map[string]any{"type": "drawingBlock", "id": "d1", "attrs": map[string]any{"drawingId": "drw1", "version": 1}},
		},
	}
	rawBody, _ := json.Marshal(body)
	var normalized any
	_ = json.Unmarshal(rawBody, &normalized)
	dtoBody, err := source.ToCoreAPIKDoc(normalized.(map[string]any))
	if err != nil {
		t.Fatal(err)
	}
	tpl := coreapi.DocumentTemplate{Body: dtoBody}
	decoded, reject := templateBodyForProjectAndLocale(tpl)
	if reject != nil || decoded == nil {
		t.Fatalf("decode template body failed: %+v", reject)
	}
	cloned, err := cloneKDocMap(decoded)
	if err != nil {
		t.Fatal(err)
	}
	remapped, _, err := remapKDocForDuplicate(cloned, "", "d_new", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if verdict, issues := documentValidator.Validate(remapped); verdict != "valid" {
		t.Fatalf("remapped body invalid: %+v\n%v", issues, remapped)
	}
}

func TestTemplateCategoryHelpers(t *testing.T) {
	specs := builtinTemplateCategorySpecs()
	if len(specs) != 5 {
		t.Fatalf("builtin category count = %d, want 5", len(specs))
	}
	if !isBuiltinTemplateCategoryID("prd") || !isBuiltinTemplateCategoryID("custom") || isBuiltinTemplateCategoryID("tcat_123") {
		t.Fatal("unexpected isBuiltinTemplateCategoryID result")
	}
	if !isReservedBuiltinCategoryName("PRD") || !isReservedBuiltinCategoryName("故障复盘") || isReservedBuiltinCategoryName("设计评审") {
		t.Fatal("unexpected isReservedBuiltinCategoryName result")
	}
	if !validTemplateCategory("tcat_012345") || validTemplateCategory("bad cat!") || validTemplateCategory("") {
		t.Fatal("unexpected validTemplateCategory format check")
	}
	if name, reject := normalizeTemplateCategoryName("  设计评审  "); reject != nil || name != "设计评审" {
		t.Fatalf("normalizeTemplateCategoryName = %q, %+v", name, reject)
	}
	if _, reject := normalizeTemplateCategoryName("   "); reject == nil || reject.status != http.StatusUnprocessableEntity {
		t.Fatalf("blank category name accepted: %+v", reject)
	}
}
