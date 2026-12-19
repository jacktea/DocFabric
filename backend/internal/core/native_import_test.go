package core

import (
	"bytes"
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nativepkg"
)

func TestNativeParseSelectedLocales(t *testing.T) {
	cases := []struct {
		name      string
		upload    importMultipart
		want      []string
		wantHas   bool
		wantError bool
	}{
		{
			name:    "absent",
			upload:  importMultipart{fields: map[string]string{}},
			wantHas: false,
		},
		{
			name: "multi_part_fields",
			upload: importMultipart{
				fields:      map[string]string{"selectedLocales": "en"},
				multiFields: map[string][]string{"selectedLocales": {"en", "zh-cn"}},
			},
			want:    []string{"en", "zh-CN"},
			wantHas: true,
		},
		{
			name:    "json_array",
			upload:  importMultipart{fields: map[string]string{"selectedLocales": `["en","fr-ca"]`}},
			want:    []string{"en", "fr-CA"},
			wantHas: true,
		},
		{
			name:    "comma_separated",
			upload:  importMultipart{fields: map[string]string{"selectedLocales": "en, zh-cn, ja"}},
			want:    []string{"en", "zh-CN", "ja"},
			wantHas: true,
		},
		{
			name:      "duplicate_case_insensitive",
			upload:    importMultipart{fields: map[string]string{"selectedLocales": "en,EN"}},
			wantHas:   true,
			wantError: true,
		},
		{
			name:      "empty_string",
			upload:    importMultipart{fields: map[string]string{"selectedLocales": "  "}},
			wantHas:   true,
			wantError: true,
		},
		{
			name:      "bad_locale",
			upload:    importMultipart{fields: map[string]string{"selectedLocales": "not_a_locale!"}},
			wantHas:   true,
			wantError: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, has, reject := parseSelectedLocales(tc.upload)
			if has != tc.wantHas {
				t.Fatalf("has = %v, want %v", has, tc.wantHas)
			}
			if tc.wantError {
				if reject == nil || reject.status != http.StatusUnprocessableEntity {
					t.Fatalf("expected 422 reject, got %+v", reject)
				}
				return
			}
			if reject != nil {
				t.Fatalf("unexpected reject: %+v", reject)
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestNativeSlugAndLabelHelpers(t *testing.T) {
	if got := normalizeSpaceSlugBase("", "My Product Docs!"); got != "my-product-docs" {
		t.Fatalf("normalizeSpaceSlugBase = %q", got)
	}
	if got := normalizeSpaceSlugBase("ab", "ab"); got != "ab-space" {
		t.Fatalf("short space slug = %q, want ab-space", got)
	}
	explicit := "custom-slug"
	if got := normalizeContentSlugBase(&explicit, "Ignored", "page"); got != "custom-slug" {
		t.Fatalf("explicit slug = %q", got)
	}
	bad := "BAD SLUG!"
	if got := normalizeContentSlugBase(&bad, "中文标题", "fallback-doc"); got == "" {
		t.Fatalf("expected non-empty fallback slug")
	}

	labels := sanitizeNativeFolderLabels(map[string]string{
		"en":          "Guides",
		"zh-cn":       "指南",
		"bad_locale!": "Drop me",
		"fr":          "   ",
	})
	if len(labels) != 2 || labels["en"] != "Guides" || labels["zh-CN"] != "指南" {
		t.Fatalf("unexpected sanitized labels: %+v", labels)
	}
}

func TestNativeTopoSortMissingSnippets(t *testing.T) {
	sParent := nativepkg.SnippetEntry{
		OriginalID: "snp_parent", Name: "Parent", Revision: 1,
		Variants: []nativepkg.SnippetVariant{{
			Locale: "en", BodySHA256: "a",
			Body: map[string]any{
				"schema": "kdoc", "version": 1, "type": "document",
				"content": []any{
					map[string]any{"type": "snippetRef", "id": "b1", "attrs": map[string]any{"snippetId": "snp_child", "revision": float64(1)}},
				},
			},
		}},
	}
	sChild := nativepkg.SnippetEntry{
		OriginalID: "snp_child", Name: "Child", Revision: 1,
		Variants: []nativepkg.SnippetVariant{{
			Locale: "en", BodySHA256: "b",
			Body: map[string]any{
				"schema": "kdoc", "version": 1, "type": "document",
				"content": []any{
					map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "leaf"}}},
				},
			},
		}},
	}
	ordered := topoSortMissingSnippets([]nativepkg.SnippetEntry{sParent, sChild})
	if len(ordered) != 2 || ordered[0].OriginalID != "snp_child" || ordered[1].OriginalID != "snp_parent" {
		t.Fatalf("unexpected topo order: %+v", []string{ordered[0].OriginalID, ordered[1].OriginalID})
	}
}

func TestNativePkgErrorProblemMapping(t *testing.T) {
	cases := []struct {
		err  error
		code string
	}{
		{nativepkg.ErrIntegrityFailed, "PACKAGE_INTEGRITY_FAILED"},
		{nativepkg.ErrInvalidStructure, "INVALID_PACKAGE_STRUCTURE"},
		{nativepkg.ErrUnsupportedVersion, "UNSUPPORTED_PACKAGE_VERSION"},
		{nativepkg.ErrLimitExceeded, "TRANSFER_LIMIT_EXCEEDED"},
	}
	for _, tc := range cases {
		resp := nativePkgErrorProblem(tc.err)
		if resp.status != http.StatusUnprocessableEntity {
			t.Fatalf("%v status = %d, want 422", tc.err, resp.status)
		}
		m := resp.body.(map[string]any)
		if m["code"] != tc.code {
			t.Fatalf("%v code = %v, want %s", tc.err, m["code"], tc.code)
		}
	}
}

func TestNativeFilterResourcesForVariants(t *testing.T) {
	var buf bytes.Buffer
	w, err := nativepkg.NewStreamWriter(&buf, nativepkg.WriterConfig{
		Kind: nativepkg.KindDocument, Scope: nativepkg.ScopeDocument, ContentMode: nativepkg.ContentModeWorkingCopy,
	})
	if err != nil {
		t.Fatal(err)
	}
	b1 := []byte("asset-en")
	b2 := []byte("asset-fr-only")
	bSnip := []byte("asset-in-snippet")
	ref1, err := w.WriteBlobBytes(b1, 0)
	if err != nil {
		t.Fatal(err)
	}
	ref2, err := w.WriteBlobBytes(b2, 0)
	if err != nil {
		t.Fatal(err)
	}
	refSnip, err := w.WriteBlobBytes(bSnip, 0)
	if err != nil {
		t.Fatal(err)
	}
	enBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "image", "id": "i1", "attrs": map[string]any{"assetId": "a_en"}},
			map[string]any{"type": "snippetRef", "id": "s1", "attrs": map[string]any{"snippetId": "snp_en", "revision": 1}},
		},
	}
	frBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "image", "id": "i2", "attrs": map[string]any{"assetId": "a_fr"}},
		},
	}
	snipBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "image", "id": "i3", "attrs": map[string]any{"assetId": "a_snip"}},
		},
	}
	snipSHA, err := nativepkg.CanonicalJSONSHA256(snipBody)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.WriteDocument(nativepkg.DocumentMetadata{OriginalID: "d1"}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteVariant("d1", nativepkg.Variant{Locale: "en", Title: "EN", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: enBody}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteVariant("d1", nativepkg.Variant{Locale: "fr", Title: "FR", Audience: "Internal", SourceState: nativepkg.ContentModeWorkingCopy, Body: frBody}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteAssets([]nativepkg.AssetEntry{
		{OriginalID: "a_en", Name: "en.png", MediaType: "image/png", ByteSize: ref1.Bytes, SHA256: ref1.SHA256, BlobPath: ref1.Path},
		{OriginalID: "a_fr", Name: "fr.png", MediaType: "image/png", ByteSize: ref2.Bytes, SHA256: ref2.SHA256, BlobPath: ref2.Path},
		{OriginalID: "a_snip", Name: "snip.png", MediaType: "image/png", ByteSize: refSnip.Bytes, SHA256: refSnip.SHA256, BlobPath: refSnip.Path},
	}); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteSnippets([]nativepkg.SnippetEntry{{
		OriginalID: "snp_en", Name: "Banner", Revision: 1,
		Variants: []nativepkg.SnippetVariant{{Locale: "en", BodySHA256: snipSHA, Body: snipBody}},
	}}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Close(); err != nil {
		t.Fatal(err)
	}

	arch, err := nativepkg.OpenArchiveBytes(buf.Bytes(), nil)
	if err != nil {
		t.Fatal(err)
	}
	assets, _, snippets := filterNativeResourcesForVariants(arch, []nativepkg.Variant{arch.Documents[0].Variants[0]})
	if len(assets) != 2 || len(snippets) != 1 {
		t.Fatalf("got %d assets / %d snippets, want 2/1", len(assets), len(snippets))
	}
	for _, a := range assets {
		if a.OriginalID == "a_fr" {
			t.Fatalf("unexpected fr-only asset included: %+v", assets)
		}
	}
}

func TestParseProjectSpaceImportCommitBody(t *testing.T) {
	raw := func(s string) json.RawMessage { return json.RawMessage(s) }
	id, name, slug, mode, reject := parseProjectSpaceImportCommitBody(map[string]json.RawMessage{
		"previewJobId":        raw(`"trj_01TEST"`),
		"name":                raw(`"  Renamed Space  "`),
		"slug":                raw(`"renamed-space"`),
		"snippetFallbackMode": raw(`"inline_expand"`),
	})
	if reject != nil || id != "trj_01TEST" || name == nil || *name != "Renamed Space" || slug == nil || *slug != "renamed-space" || mode != "inline_expand" {
		t.Fatalf("unexpected parse result: id=%q name=%v slug=%v mode=%q reject=%v", id, name, slug, mode, reject)
	}
	if _, _, _, _, r := parseProjectSpaceImportCommitBody(map[string]json.RawMessage{
		"previewJobId": raw(`"trj_01TEST"`),
		"slug":         raw(`"ab"`),
	}); r == nil || r.status != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for short slug, got %+v", r)
	}
	if _, _, _, _, r := parseProjectSpaceImportCommitBody(map[string]json.RawMessage{
		"previewJobId": raw(`"trj_01TEST"`),
		"unknown":      raw(`true`),
	}); r == nil || r.status != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for unknown field, got %+v", r)
	}
	_ = coreapi.ImportWarningCode("")
}
