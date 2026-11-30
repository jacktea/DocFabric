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
