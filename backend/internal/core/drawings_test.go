package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"
)

type failingDrawingStore struct {
	failOnSubstring string
	puts            []string
	deletes         []string
}

func (f *failingDrawingStore) Key(relative string) string { return "prefix/" + relative }

func (f *failingDrawingStore) Put(_ context.Context, key string, _ []byte, _ string) error {
	if f.failOnSubstring != "" && strings.Contains(key, f.failOnSubstring) {
		return errors.New("injected storage put failure")
	}
	f.puts = append(f.puts, key)
	return nil
}

func (f *failingDrawingStore) Get(_ context.Context, _ string) ([]byte, error) {
	return nil, errors.New("not implemented")
}

func (f *failingDrawingStore) Delete(_ context.Context, key string) error {
	f.deletes = append(f.deletes, key)
	return nil
}

func validDrawingBodyMap() map[string]json.RawMessage {
	schema := `{"schemaVersion":1,"elements":[{"visualId":"n1","text":{"value":"API Gateway"}}],"edges":[{"edgeId":"e1","labels":[{"text":{"value":"HTTPS"}}]}]}`
	svg := `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="120" viewBox="0 0 200 120"><rect width="200" height="120" fill="#ffffff"/></svg>`
	raw := func(v any) json.RawMessage {
		b, _ := json.Marshal(v)
		return b
	}
	return map[string]json.RawMessage{
		"title":      raw("Architecture"),
		"schemaJson": raw(schema),
		"svgContent": raw(svg),
		"pngBase64":  raw(base64.StdEncoding.EncodeToString(testPNG)),
		"widthPx":    raw(200),
		"heightPx":   raw(120),
	}
}

func TestValidateDrawingInputAcceptsValidAndNullablePng(t *testing.T) {
	body := validDrawingBodyMap()
	in, reject := validateDrawingInput(body)
	if reject != nil {
		t.Fatalf("unexpected reject: %d %#v", reject.status, reject.body)
	}
	if !in.hasPng || in.widthPx != 200 || in.heightPx != 120 {
		t.Fatalf("unexpected parsed input: %+v", in)
	}
	if in.extractedText != "API Gateway HTTPS" {
		t.Fatalf("extractedText = %q, want %q", in.extractedText, "API Gateway HTTPS")
	}

	delete(body, "pngBase64")
	inNoPng, reject := validateDrawingInput(body)
	if reject != nil || inNoPng.hasPng {
		t.Fatalf("expected omitted pngBase64 to succeed without png, reject=%#v", reject)
	}

	body["pngBase64"] = json.RawMessage("null")
	inNullPng, reject := validateDrawingInput(body)
	if reject != nil || inNullPng.hasPng {
		t.Fatalf("expected null pngBase64 to succeed without png, reject=%#v", reject)
	}
}

func TestValidateDrawingInputRejectsPayloadsAndBoundaries(t *testing.T) {
	raw := func(v any) json.RawMessage {
		b, _ := json.Marshal(v)
		return b
	}
	expectCode := func(name string, body map[string]json.RawMessage, wantStatus int, wantCode, wantPart string) {
		t.Helper()
		_, reject := validateDrawingInput(body)
		if reject == nil {
			t.Fatalf("%s: expected rejection", name)
		}
		if reject.status != wantStatus {
			t.Fatalf("%s: status = %d, want %d (body=%#v)", name, reject.status, wantStatus, reject.body)
		}
		m := reject.body.(map[string]any)
		if m["code"] != wantCode {
			t.Fatalf("%s: code = %v, want %s", name, m["code"], wantCode)
		}
		if wantPart != "" && m["part"] != wantPart {
			t.Fatalf("%s: part = %v, want %s", name, m["part"], wantPart)
		}
	}

	// schemaJson > 4 MiB
	b := validDrawingBodyMap()
	b["schemaJson"] = raw(strings.Repeat("a", maxDrawingSchemaBytes+1))
	expectCode("schema too large", b, http.StatusRequestEntityTooLarge, "DRAWING_PAYLOAD_TOO_LARGE", "schema_json")

	// svgContent > 4 MiB
	b = validDrawingBodyMap()
	b["svgContent"] = raw(strings.Repeat("a", maxDrawingSvgBytes+1))
	expectCode("svg too large", b, http.StatusRequestEntityTooLarge, "DRAWING_PAYLOAD_TOO_LARGE", "svg_content")

	// decoded pngBase64 > 8 MiB
	b = validDrawingBodyMap()
	oversizedPng := append(append([]byte{}, pngMagicHeader...), make([]byte, maxDrawingPngBytes+1-len(pngMagicHeader))...)
	b["pngBase64"] = raw(base64.StdEncoding.EncodeToString(oversizedPng))
	expectCode("png too large", b, http.StatusRequestEntityTooLarge, "DRAWING_PAYLOAD_TOO_LARGE", "png_base64")

	// Invalid ViewSchema cases -> 422 DRAWING_SCHEMA_INVALID
	for name, schema := range map[string]string{
		"malformed json":     "{bad",
		"trailing json":      `{"schemaVersion":1,"elements":[],"edges":[]} {}`,
		"wrong version":      `{"schemaVersion":2,"elements":[],"edges":[]}`,
		"float version":      `{"schemaVersion":1.5,"elements":[],"edges":[]}`,
		"missing elements":   `{"schemaVersion":1,"edges":[]}`,
		"elements not array": `{"schemaVersion":1,"elements":{},"edges":[]}`,
		"missing edges":      `{"schemaVersion":1,"elements":[]}`,
		"edges not array":    `{"schemaVersion":1,"elements":[],"edges":{}}`,
	} {
		b = validDrawingBodyMap()
		b["schemaJson"] = raw(schema)
		expectCode(name, b, http.StatusUnprocessableEntity, "DRAWING_SCHEMA_INVALID", "")
	}

	// Corrupt PNG -> 422 VALIDATION_FAILED
	b = validDrawingBodyMap()
	b["pngBase64"] = raw(base64.StdEncoding.EncodeToString([]byte("not a png")))
	expectCode("non-png bytes", b, http.StatusUnprocessableEntity, "VALIDATION_FAILED", "")

	// Dimensions & title bounds -> 422 VALIDATION_FAILED
	b = validDrawingBodyMap()
	b["widthPx"] = raw(0)
	expectCode("widthPx zero", b, http.StatusUnprocessableEntity, "VALIDATION_FAILED", "")

	b = validDrawingBodyMap()
	b["heightPx"] = raw(maxDrawingDimensionPx + 1)
	expectCode("heightPx too large", b, http.StatusUnprocessableEntity, "VALIDATION_FAILED", "")

	b = validDrawingBodyMap()
	b["title"] = raw(strings.Repeat("测", maxDrawingTitleRunes+1))
	expectCode("title > 200 runes", b, http.StatusUnprocessableEntity, "VALIDATION_FAILED", "")

	b = validDrawingBodyMap()
	b["unknownField"] = raw(true)
	expectCode("unknown field", b, http.StatusUnprocessableEntity, "VALIDATION_FAILED", "")
}

func TestValidateDrawingSVGSecurityFence(t *testing.T) {
	validSVGs := []string{
		`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`,
		"\xef\xbb\xbf<?xml version=\"1.0\" encoding=\"UTF-8\"?><svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"><text>https://label-only.example</text><style>.box{fill:#fff}</style></svg>",
	}
	for _, s := range validSVGs {
		if reject := validateDrawingSVG([]byte(s)); reject != nil {
			t.Fatalf("expected valid SVG to pass, got %#v for %s", reject.body, s)
		}
	}

	unsafeSVGs := []struct {
		name string
		svg  string
	}{
		{"truncated", `<svg xmlns="http://www.w3.org/2000/svg"><rect>`},
		{"html root", `<html><body><svg/></body></html>`},
		{"script tag", `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`},
		{"namespaced script", `<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script></svg>`},
		{"foreignObject", `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"/></foreignObject></svg>`},
		{"onload attr", `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`},
		{"uppercase ONCLICK", `<svg xmlns="http://www.w3.org/2000/svg"><rect ONCLICK="alert(1)"/></svg>`},
		{"javascript uri", `<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect/></a></svg>`},
		{"obfuscated javascript uri", `<svg xmlns="http://www.w3.org/2000/svg"><a href="j&#x61;vascript:alert(1)"><rect/></a></svg>`},
		{"vbscript uri", `<svg xmlns="http://www.w3.org/2000/svg"><a href="vbscript:msgbox(1)"><rect/></a></svg>`},
		{"data text html", `<svg xmlns="http://www.w3.org/2000/svg"><image href="data:text/html;base64,PHNjcmlwdD4="/></svg>`},
		{"external https image", `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/a.png"/></svg>`},
		{"external http xlink", `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="http://evil.example/sprite.svg#id"/></svg>`},
		{"css @import in style tag", `<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("evil.css");</style></svg>`},
		{"css external url in style tag", `<svg xmlns="http://www.w3.org/2000/svg"><style>.a{background:url(https://evil.example/bg.png)}</style></svg>`},
		{"css @import in style attr", `<svg xmlns="http://www.w3.org/2000/svg"><rect style="@import 'evil.css'"/></svg>`},
		{"external url in style attr", `<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(https://evil.example/grad)"/></svg>`},
		{"entity directive", `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "http://evil.example/xxe">]><svg xmlns="http://www.w3.org/2000/svg"/>`},
	}
	for _, tc := range unsafeSVGs {
		t.Run(tc.name, func(t *testing.T) {
			reject := validateDrawingSVG([]byte(tc.svg))
			if reject == nil || reject.status != http.StatusUnprocessableEntity {
				t.Fatalf("expected 422 rejection, got %#v", reject)
			}
			if reject.body.(map[string]any)["code"] != "DRAWING_SVG_UNSAFE" {
				t.Fatalf("code = %v, want DRAWING_SVG_UNSAFE", reject.body.(map[string]any)["code"])
			}
		})
	}
}

func TestExtractDrawingTextDeduplicatesAndTruncates(t *testing.T) {
	schema := map[string]any{
		"elements": []any{
			map[string]any{"text": map[string]any{"value": "  Auth   Service  "}},
			map[string]any{"label": "Auth Service"},
			map[string]any{"title": "Database Cluster"},
			map[string]any{"table": map[string]any{"cells": []any{
				map[string]any{"text": "User Table"},
				map[string]any{"text": "Auth Service"},
			}}},
		},
		"edges": []any{
			map[string]any{"labels": []any{
				map[string]any{"text": map[string]any{"value": "SQL/TLS"}},
				"gRPC",
			}},
		},
	}
	got := extractDrawingText(schema)
	want := "Auth Service Database Cluster User Table SQL/TLS gRPC"
	if got != want {
		t.Fatalf("extractDrawingText = %q, want %q", got, want)
	}

	huge := map[string]any{
		"elements": []any{
			map[string]any{"text": strings.Repeat("画", maxDrawingExtractedTextRunes+500)},
		},
		"edges": []any{},
	}
	truncated := extractDrawingText(huge)
	if !utf8.ValidString(truncated) || utf8.RuneCountInString(truncated) != maxDrawingExtractedTextRunes {
		t.Fatalf("expected %d valid runes, got %d (valid=%v)", maxDrawingExtractedTextRunes, utf8.RuneCountInString(truncated), utf8.ValidString(truncated))
	}
}

func TestStoreDrawingArtifactsRollsBackOnPartialFailure(t *testing.T) {
	store := &failingDrawingStore{failOnSubstring: ".png"}
	sess := &projectSession{ctx: context.Background(), storage: store}
	in := drawingUploadInput{
		schemaBytes: []byte(`{"schemaVersion":1,"elements":[],"edges":[]}`),
		svgBytes:    []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`),
		hasPng:      true,
		pngBytes:    testPNG,
	}
	_, _, _, reject, err := sess.storeDrawingArtifacts("p1", "drw_1", 1, in)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if reject == nil || reject.status != http.StatusServiceUnavailable || reject.body.(map[string]any)["code"] != "STORAGE_UNAVAILABLE" {
		t.Fatalf("expected 503 STORAGE_UNAVAILABLE, got %#v", reject)
	}
	if len(store.puts) != 2 {
		t.Fatalf("expected 2 written objects before png failure, got %v", store.puts)
	}
	for _, undo := range sess.cleanup {
		undo()
	}
	if len(store.deletes) != 2 {
		t.Fatalf("expected 2 cleanup deletes, got %v", store.deletes)
	}
}
