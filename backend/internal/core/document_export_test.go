package core

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestValidatePdfOptionsAndSpaceExportParsing(t *testing.T) {
	t.Parallel()

	validBody := map[string]json.RawMessage{
		"format":      json.RawMessage(`"pdf"`),
		"locale":      json.RawMessage(`"zh-CN"`),
		"contentMode": json.RawMessage(`"approved"`),
		"rootNodeId":  json.RawMessage(`null`),
		"pdfOptions": json.RawMessage(`{
			"template": "executive_report",
			"paperSize": "A4",
			"includeCover": true,
			"coverTitle": "整洁架构",
			"coverSubtitle": "AirEdge 帮助中心",
			"coverLogoAssetId": "ast-logo-1",
			"coverImageAssetId": "ast-cover-1",
			"coverFooterText": "© 2026 AirEdge",
			"includeToc": true,
			"tocDepth": 3,
			"numberSections": true,
			"pageBreakPerDocument": true,
			"headerText": "页眉",
			"footerText": "页脚",
			"accentColor": "#0f766e"
		}`),
	}
	req, reject := parseSpaceExport(validBody)
	if reject != nil {
		t.Fatalf("expected valid space export request, got reject: %+v", reject)
	}
	if req.pdfOptions == nil || req.pdfOptions.Template == nil || *req.pdfOptions.Template != "executive_report" {
		t.Fatalf("unexpected parsed template: %+v", req.pdfOptions)
	}

	cases := []struct {
		name    string
		pdfJSON string
	}{
		{"unknown key", `{"unknownOption":true}`},
		{"invalid template", `{"template":"magazine"}`},
		{"invalid accentColor name", `{"accentColor":"blue"}`},
		{"invalid accentColor short hex", `{"accentColor":"#123"}`},
		{"oversized coverFooterText", `{"coverFooterText":"` + strings.Repeat("a", 121) + `"}`},
	}
	for _, tc := range cases {
		body := map[string]json.RawMessage{
			"format":      json.RawMessage(`"pdf"`),
			"locale":      json.RawMessage(`"zh-CN"`),
			"contentMode": json.RawMessage(`"approved"`),
			"rootNodeId":  json.RawMessage(`null`),
			"pdfOptions":  json.RawMessage(tc.pdfJSON),
		}
		if _, rej := parseSpaceExport(body); rej == nil {
			t.Fatalf("%s: expected 422 rejection, got nil", tc.name)
		}
	}
}

func TestValidateEpubAndCoverModeParsing(t *testing.T) {
	t.Parallel()

	// Valid EPUB with inherit mode
	epubInherit := map[string]json.RawMessage{
		"format":      json.RawMessage(`"epub"`),
		"locale":      json.RawMessage(`"zh-CN"`),
		"contentMode": json.RawMessage(`"approved"`),
		"rootNodeId":  json.RawMessage(`null`),
		"pdfOptions":  json.RawMessage(`null`),
		"epubOptions": json.RawMessage(`{
			"includeCover": true,
			"coverTitle": "用户手册",
			"coverSubtitle": "DocFabric",
			"coverLogoAssetId": "ast-logo-1",
			"coverImageMode": "inherit",
			"coverImageAssetId": null,
			"coverFooterText": "© 2026 DocFabric"
		}`),
	}
	req, rej := parseSpaceExport(epubInherit)
	if rej != nil {
		t.Fatalf("expected valid epub inherit request, got %+v", rej)
	}
	if req.epubOptions == nil || req.epubOptions.CoverImageMode == nil || *req.epubOptions.CoverImageMode != "inherit" {
		t.Fatalf("unexpected parsed epubOptions: %+v", req.epubOptions)
	}

	// Valid PDF with custom coverImageMode
	pdfCustom := map[string]json.RawMessage{
		"format":      json.RawMessage(`"pdf"`),
		"locale":      json.RawMessage(`"zh-CN"`),
		"contentMode": json.RawMessage(`"approved"`),
		"rootNodeId":  json.RawMessage(`null`),
		"pdfOptions": json.RawMessage(`{
			"coverImageMode": "custom",
			"coverImageAssetId": "ast-custom-1"
		}`),
	}
	if _, rej := parseSpaceExport(pdfCustom); rej != nil {
		t.Fatalf("expected valid pdf custom cover request, got %+v", rej)
	}

	invalidCases := []struct {
		name string
		body map[string]json.RawMessage
	}{
		{
			name: "epubOptions on pdf format",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"pdf"`),
				"locale":      json.RawMessage(`"zh-CN"`),
				"contentMode": json.RawMessage(`"approved"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`null`),
				"epubOptions": json.RawMessage(`{"includeCover":true}`),
			},
		},
		{
			name: "epub custom mode missing coverImageAssetId",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"epub"`),
				"locale":      json.RawMessage(`"zh-CN"`),
				"contentMode": json.RawMessage(`"approved"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`null`),
				"epubOptions": json.RawMessage(`{"coverImageMode":"custom","coverImageAssetId":null}`),
			},
		},
		{
			name: "epub inherit mode with non-null coverImageAssetId",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"epub"`),
				"locale":      json.RawMessage(`"zh-CN"`),
				"contentMode": json.RawMessage(`"approved"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`null`),
				"epubOptions": json.RawMessage(`{"coverImageMode":"inherit","coverImageAssetId":"ast-1"}`),
			},
		},
		{
			name: "pdf none mode with non-null coverImageAssetId",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"pdf"`),
				"locale":      json.RawMessage(`"zh-CN"`),
				"contentMode": json.RawMessage(`"approved"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`{"coverImageMode":"none","coverImageAssetId":"ast-1"}`),
			},
		},
		{
			name: "epub unknown key",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"epub"`),
				"locale":      json.RawMessage(`"zh-CN"`),
				"contentMode": json.RawMessage(`"approved"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`null`),
				"epubOptions": json.RawMessage(`{"unexpected":true}`),
			},
		},
	}
	for _, tc := range invalidCases {
		if _, rej := parseSpaceExport(tc.body); rej == nil {
			t.Fatalf("%s: expected 422 rejection, got nil", tc.name)
		}
	}
}

func TestValidateNativePackageExportParsing(t *testing.T) {
	t.Parallel()

	// Valid single-document native_package requests.
	validDocCases := []struct {
		name        string
		body        map[string]json.RawMessage
		wantLocales []string
	}{
		{
			name: "all locales omitted",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"source":   json.RawMessage(`"working_copy"`),
				"revision": json.RawMessage(`null`),
			},
			wantLocales: nil,
		},
		{
			name: "all locales explicit null",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"locale":   json.RawMessage(`null`),
				"locales":  json.RawMessage(`null`),
				"source":   json.RawMessage(`"approved"`),
				"revision": json.RawMessage(`null`),
			},
			wantLocales: nil,
		},
		{
			name: "multi-locales array",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"locale":   json.RawMessage(`null`),
				"locales":  json.RawMessage(`["zh-CN","en-US"]`),
				"source":   json.RawMessage(`"working_copy"`),
				"revision": json.RawMessage(`null`),
			},
			wantLocales: []string{"zh-CN", "en-US"},
		},
		{
			name: "single locale for revision",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"locale":   json.RawMessage(`"en"`),
				"locales":  json.RawMessage(`null`),
				"source":   json.RawMessage(`"revision"`),
				"revision": json.RawMessage(`2`),
			},
			wantLocales: []string{"en"},
		},
	}
	for _, tc := range validDocCases {
		req, rej := parseDocumentExport(tc.body, true, false)
		if rej != nil {
			t.Fatalf("%s: expected valid doc export, got %+v", tc.name, rej)
		}
		if len(req.locales) != len(tc.wantLocales) {
			t.Fatalf("%s: locales = %+v, want %+v", tc.name, req.locales, tc.wantLocales)
		}
	}

	// Invalid single-document native_package requests.
	invalidDocCases := []struct {
		name string
		body map[string]json.RawMessage
	}{
		{
			name: "both locale and locales specified",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"locale":   json.RawMessage(`"en"`),
				"locales":  json.RawMessage(`["zh-CN"]`),
				"source":   json.RawMessage(`"working_copy"`),
				"revision": json.RawMessage(`null`),
			},
		},
		{
			name: "revision with locales array",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"locale":   json.RawMessage(`null`),
				"locales":  json.RawMessage(`["zh-CN","en-US"]`),
				"source":   json.RawMessage(`"revision"`),
				"revision": json.RawMessage(`2`),
			},
		},
		{
			name: "duplicate locales",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"locales":  json.RawMessage(`["en","en"]`),
				"source":   json.RawMessage(`"working_copy"`),
				"revision": json.RawMessage(`null`),
			},
		},
		{
			name: "empty locales array",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"native_package"`),
				"locales":  json.RawMessage(`[]`),
				"source":   json.RawMessage(`"working_copy"`),
				"revision": json.RawMessage(`null`),
			},
		},
		{
			name: "markdown forbids locales",
			body: map[string]json.RawMessage{
				"format":   json.RawMessage(`"markdown"`),
				"locale":   json.RawMessage(`"en"`),
				"locales":  json.RawMessage(`["en"]`),
				"source":   json.RawMessage(`"working_copy"`),
				"revision": json.RawMessage(`null`),
			},
		},
	}
	for _, tc := range invalidDocCases {
		if _, rej := parseDocumentExport(tc.body, true, false); rej == nil {
			t.Fatalf("%s: expected 422 rejection, got nil", tc.name)
		}
	}

	// Space native_package parsing.
	validSpaceCases := []map[string]json.RawMessage{
		{
			"format":      json.RawMessage(`"native_package"`),
			"locale":      json.RawMessage(`null`),
			"locales":     json.RawMessage(`["zh-CN","en-US"]`),
			"contentMode": json.RawMessage(`"latest_draft"`),
			"rootNodeId":  json.RawMessage(`null`),
			"pdfOptions":  json.RawMessage(`null`),
		},
		{
			"format":      json.RawMessage(`"native_package"`),
			"contentMode": json.RawMessage(`"approved"`),
			"rootNodeId":  json.RawMessage(`"fld_1"`),
			"pdfOptions":  json.RawMessage(`null`),
		},
	}
	for i, body := range validSpaceCases {
		if _, rej := parseSpaceExport(body); rej != nil {
			t.Fatalf("validSpaceCases[%d]: got reject %+v", i, rej)
		}
	}

	invalidSpaceCases := []struct {
		name string
		body map[string]json.RawMessage
	}{
		{
			name: "native space rejects non-null pdfOptions",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"native_package"`),
				"contentMode": json.RawMessage(`"latest_draft"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`{"includeCover":true}`),
			},
		},
		{
			name: "native space rejects non-null epubOptions",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"native_package"`),
				"contentMode": json.RawMessage(`"latest_draft"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`null`),
				"epubOptions": json.RawMessage(`{"includeCover":true}`),
			},
		},
		{
			name: "markdown_zip rejects locales",
			body: map[string]json.RawMessage{
				"format":      json.RawMessage(`"markdown_zip"`),
				"locale":      json.RawMessage(`"en"`),
				"locales":     json.RawMessage(`["en"]`),
				"contentMode": json.RawMessage(`"latest_draft"`),
				"rootNodeId":  json.RawMessage(`null`),
				"pdfOptions":  json.RawMessage(`null`),
			},
		},
	}
	for _, tc := range invalidSpaceCases {
		if _, rej := parseSpaceExport(tc.body); rej == nil {
			t.Fatalf("%s: expected 422 rejection, got nil", tc.name)
		}
	}
}
