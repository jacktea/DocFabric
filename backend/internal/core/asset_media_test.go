package core

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
)

var testPNG = mustBase64("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg==")

func mustBase64(value string) []byte {
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		panic(err)
	}
	return decoded
}

func testJPEG(t *testing.T) []byte {
	t.Helper()
	source := image.NewRGBA(image.Rect(0, 0, 2, 2))
	source.Set(0, 0, color.RGBA{R: 255, A: 255})
	var buffer bytes.Buffer
	if err := jpeg.Encode(&buffer, source, nil); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return buffer.Bytes()
}

func testPDF() []byte {
	return []byte("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
}

func testSVG() []byte {
	return []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`)
}

func validationCode(t *testing.T, response *projectResponse) (string, string) {
	t.Helper()
	if response == nil {
		t.Fatal("expected a rejection")
	}
	if response.status != 422 {
		t.Fatalf("status = %d, want 422", response.status)
	}
	body, ok := response.body.(map[string]any)
	if !ok {
		t.Fatalf("body = %T, want map", response.body)
	}
	if body["code"] != "VALIDATION_FAILED" {
		t.Fatalf("code = %v, want VALIDATION_FAILED", body["code"])
	}
	issues, ok := body["errors"].([]map[string]string)
	if !ok || len(issues) == 0 {
		t.Fatalf("errors = %#v, want at least one InputIssue", body["errors"])
	}
	return issues[0]["pointer"], issues[0]["code"]
}

func TestAdminMediaAcceptsTheFiveDeclaredTypes(t *testing.T) {
	cases := []struct {
		name     string
		declared string
		data     []byte
	}{
		{"png", "image/png", testPNG},
		{"jpeg", "image/jpeg", testJPEG(t)},
		{"webp", "image/webp", mustBase64("UklGRjgAAABXRUJQVlA4ICwAAABwAQCdASoBAAEAAgA0JaACdAFAAAD+7/3DBskU3I/+5wP/9sn//2yf+pAAAA==")},
		{"svg", "image/svg+xml", testSVG()},
		{"pdf", "application/pdf", testPDF()},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if reject := validateAdminMedia(tc.data, tc.declared); reject != nil {
				t.Fatalf("unexpected rejection: %#v", reject.body)
			}
		})
	}
}

func TestAdminMediaRejectsOutsideTheAllowlist(t *testing.T) {
	pointer, code := validationCode(t, validateAdminMedia([]byte("plain text"), "text/plain"))
	if pointer != "/mediaType" || code != "unsupported_media_type" {
		t.Fatalf("got %s %s", pointer, code)
	}
}

func TestAdminMediaRejectsDeclaredAllowlistedButDetectedOther(t *testing.T) {
	pointer, code := validationCode(t, validateAdminMedia([]byte("plain text"), "image/png"))
	if pointer != "/content" || code != "unsupported_media_type" {
		t.Fatalf("got %s %s", pointer, code)
	}
}

func TestAdminMediaRejectsMimeMismatch(t *testing.T) {
	pointer, code := validationCode(t, validateAdminMedia(testJPEG(t), "image/png"))
	if pointer != "/content" || code != "media_type_mismatch" {
		t.Fatalf("got %s %s", pointer, code)
	}
}

func TestAdminMediaRejectsCorruptContent(t *testing.T) {
	truncated := testPNG[:24] // valid signature, no complete IHDR/image data
	pointer, code := validationCode(t, validateAdminMedia(truncated, "image/png"))
	if pointer != "/content" || code != "content_corrupt" {
		t.Fatalf("png: got %s %s", pointer, code)
	}

	brokenSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><rect>`)
	pointer, code = validationCode(t, validateAdminMedia(brokenSVG, "image/svg+xml"))
	if pointer != "/content" || code != "content_corrupt" {
		t.Fatalf("svg: got %s %s", pointer, code)
	}

	brokenPDF := []byte("%PDF-1.4\ntrailer<</Root 1 0 R>>\n")
	pointer, code = validationCode(t, validateAdminMedia(brokenPDF, "application/pdf"))
	if pointer != "/content" || code != "content_corrupt" {
		t.Fatalf("pdf: got %s %s", pointer, code)
	}
}

func TestAdminMediaRejectsSVGWithTrailingContent(t *testing.T) {
	for _, content := range []string{`<svg/><html/>`, `<svg/>trailing text`} {
		t.Run(content, func(t *testing.T) {
			pointer, code := validationCode(t, validateAdminMedia([]byte(content), "image/svg+xml"))
			if pointer != "/content" || code != "content_corrupt" {
				t.Fatalf("got %s %s", pointer, code)
			}
		})
	}
}

func TestAdminMediaRejectsNonSVGXMLRoot(t *testing.T) {
	pointer, code := validationCode(t, validateAdminMedia([]byte(`<html><body/></html>`), "image/svg+xml"))
	if pointer != "/content" || code != "content_corrupt" {
		t.Fatalf("got %s %s", pointer, code)
	}
}

func TestValidateAssetInputAdminMediaMode(t *testing.T) {
	body := func(mediaType string, content []byte, extra map[string]any) map[string]json.RawMessage {
		raw := map[string]any{
			"name":      "asset",
			"mediaType": mediaType,
			"content":   base64.StdEncoding.EncodeToString(content),
		}
		for key, value := range extra {
			raw[key] = value
		}
		encoded := map[string]json.RawMessage{}
		for key, value := range raw {
			b, err := json.Marshal(value)
			if err != nil {
				t.Fatal(err)
			}
			encoded[key] = b
		}
		return encoded
	}

	if _, reject := validateAssetInput(body("image/png", testPNG, nil), true); reject != nil {
		t.Fatalf("legacy mode must keep the generic contract: %#v", reject.body)
	}
	if _, reject := validateAssetInput(body("image/png", testPNG, map[string]any{"validation": "adminMedia"}), true); reject != nil {
		t.Fatalf("strict mode accepted a valid PNG: %#v", reject.body)
	}
	if _, reject := validateAssetInput(body("image/png", testJPEG(t), map[string]any{"validation": "adminMedia"}), true); reject == nil {
		t.Fatal("strict mode accepted bytes whose content does not match the declared type")
	}
	if _, reject := validateAssetInput(body("image/png", testPNG, map[string]any{"validation": "other"}), true); reject == nil || reject.status != 422 {
		t.Fatal("unknown validation mode must be 422")
	}
}
