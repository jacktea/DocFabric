package core

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTempBytes(t *testing.T, name string, data []byte) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func makeTestPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{G: 200, A: 255})
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestGIF(t *testing.T) []byte {
	t.Helper()
	pal := color.Palette{color.White, color.Black}
	img := image.NewPaletted(image.Rect(0, 0, 2, 2), pal)
	img.SetColorIndex(0, 0, 1)
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestInspectUploadedFilePreview_PDF(t *testing.T) {
	validPDF := []byte("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n")
	res := inspectUploadedFilePreview(writeTempBytes(t, "ok.pdf", validPDF), ".pdf", int64(len(validPDF)))
	if res.mediaType != "application/pdf" || res.previewKind != filePreviewPDF || res.downgraded {
		t.Fatalf("valid pdf got %+v", res)
	}

	// Forged HTML renamed to .pdf must downgrade.
	forged := []byte("<!doctype html><script>alert(1)</script>")
	res = inspectUploadedFilePreview(writeTempBytes(t, "forged.pdf", forged), ".pdf", int64(len(forged)))
	if res.mediaType != "application/octet-stream" || res.previewKind != filePreviewNone || !res.downgraded {
		t.Fatalf("forged pdf must downgrade, got %+v", res)
	}

	// Truncated PDF missing %%EOF must downgrade.
	truncated := []byte("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\n")
	res = inspectUploadedFilePreview(writeTempBytes(t, "trunc.pdf", truncated), ".pdf", int64(len(truncated)))
	if res.mediaType != "application/octet-stream" || res.previewKind != filePreviewNone || !res.downgraded {
		t.Fatalf("truncated pdf must downgrade, got %+v", res)
	}

	// Invalid header version must downgrade.
	badHeader := []byte("%PDF-9.9\n%%EOF\n")
	res = inspectUploadedFilePreview(writeTempBytes(t, "badver.pdf", badHeader), ".pdf", int64(len(badHeader)))
	if res.previewKind != filePreviewNone || !res.downgraded {
		t.Fatalf("invalid pdf version must downgrade, got %+v", res)
	}
}

func TestInspectUploadedFilePreview_Images(t *testing.T) {
	pngBytes := makeTestPNG(t)
	jpgBytes := makeTestJPEG(t)
	gifBytes := makeTestGIF(t)

	for _, tc := range []struct {
		ext  string
		data []byte
		want string
	}{
		{".png", pngBytes, "image/png"},
		{".jpg", jpgBytes, "image/jpeg"},
		{".jpeg", jpgBytes, "image/jpeg"},
		{".gif", gifBytes, "image/gif"},
	} {
		res := inspectUploadedFilePreview(writeTempBytes(t, "img"+tc.ext, tc.data), tc.ext, int64(len(tc.data)))
		if res.mediaType != tc.want || res.previewKind != filePreviewImage || res.downgraded {
			t.Fatalf("ext %s got %+v, want %s", tc.ext, res, tc.want)
		}
	}

	// Extension / magic mismatch (JPEG bytes named .png) must downgrade.
	mismatch := inspectUploadedFilePreview(writeTempBytes(t, "bad.png", jpgBytes), ".png", int64(len(jpgBytes)))
	if mismatch.previewKind != filePreviewNone || !mismatch.downgraded || mismatch.mediaType != "application/octet-stream" {
		t.Fatalf("mismatched image must downgrade, got %+v", mismatch)
	}

	// Corrupt PNG header must downgrade.
	corrupt := []byte("\x89PNG\r\n\x1a\nnot-a-valid-ihdr")
	bad := inspectUploadedFilePreview(writeTempBytes(t, "corrupt.png", corrupt), ".png", int64(len(corrupt)))
	if bad.previewKind != filePreviewNone || !bad.downgraded {
		t.Fatalf("corrupt png must downgrade, got %+v", bad)
	}
}

func TestInspectUploadedFilePreview_SVG(t *testing.T) {
	safeSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#123456"/></svg>`)
	res := inspectUploadedFilePreview(writeTempBytes(t, "safe.svg", safeSVG), ".svg", int64(len(safeSVG)))
	if res.mediaType != "image/svg+xml" || res.previewKind != filePreviewImage || res.downgraded {
		t.Fatalf("safe svg got %+v", res)
	}

	for name, bad := range map[string]string{
		"script":        `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
		"event":         `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="1" height="1"/></svg>`,
		"foreignObject": `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>hi</div></foreignObject></svg>`,
		"externalHref":  `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>`,
		"malformed":     `<svg xmlns="http://www.w3.org/2000/svg"><rect>`,
		"html":          `<!doctype html><html><body>hi</body></html>`,
	} {
		data := []byte(bad)
		got := inspectUploadedFilePreview(writeTempBytes(t, name+".svg", data), ".svg", int64(len(data)))
		if got.mediaType != "application/octet-stream" || got.previewKind != filePreviewNone || !got.downgraded {
			t.Fatalf("unsafe svg (%s) must downgrade, got %+v", name, got)
		}
	}
}

func TestInspectUploadedFilePreview_TextAndActiveFiles(t *testing.T) {
	for _, ext := range []string{".txt", ".md", ".json", ".yaml", ".yml", ".csv", ".log", ".toml", ".ini", ".sql", ".go", ".ts", ".py", ".css", ".xml", ".js"} {
		data := []byte("hello world\n中文测试\t123\n")
		res := inspectUploadedFilePreview(writeTempBytes(t, "sample"+ext, data), ext, int64(len(data)))
		if res.mediaType != "text/plain; charset=utf-8" || res.previewKind != filePreviewText || res.downgraded {
			t.Fatalf("valid text %s got %+v", ext, res)
		}
	}

	// Over 2 MiB must downgrade.
	oversize := bytes.Repeat([]byte("a"), maxTextPreviewBytes+1)
	res := inspectUploadedFilePreview(writeTempBytes(t, "big.txt", oversize), ".txt", int64(len(oversize)))
	if res.previewKind != filePreviewNone || !res.downgraded || res.mediaType != "application/octet-stream" {
		t.Fatalf("oversize text must downgrade, got %+v", res)
	}

	// Invalid UTF-8 must downgrade.
	badUTF8 := []byte{0xff, 0xfe, 0x00, 0x41}
	res = inspectUploadedFilePreview(writeTempBytes(t, "bad.txt", badUTF8), ".txt", int64(len(badUTF8)))
	if res.previewKind != filePreviewNone || !res.downgraded {
		t.Fatalf("invalid utf-8 text must downgrade, got %+v", res)
	}

	// NUL / binary control bytes inside valid UTF-8 must downgrade.
	withNUL := []byte("hello\x00world")
	res = inspectUploadedFilePreview(writeTempBytes(t, "nul.log", withNUL), ".log", int64(len(withNUL)))
	if res.previewKind != filePreviewNone || !res.downgraded {
		t.Fatalf("nul byte text must downgrade, got %+v", res)
	}

	// HTML files are never inline-previewable (forced attachment download, not downgraded).
	for _, ext := range []string{".html", ".htm", ".xhtml"} {
		html := []byte("<h1>hello</h1>")
		res := inspectUploadedFilePreview(writeTempBytes(t, "page"+ext, html), ext, int64(len(html)))
		if res.previewKind != filePreviewNone || res.downgraded || res.mediaType != "application/octet-stream" {
			t.Fatalf("html %s got %+v", ext, res)
		}
	}

	// Non-previewable office/archive formats stay none & not downgraded.
	for _, ext := range []string{".docx", ".xlsx", ".pptx", ".zip", ".xmind"} {
		data := []byte("PK\x03\x04dummy")
		res := inspectUploadedFilePreview(writeTempBytes(t, "doc"+ext, data), ext, int64(len(data)))
		if res.previewKind != filePreviewNone || res.downgraded || res.mediaType != "application/octet-stream" {
			t.Fatalf("office %s got %+v", ext, res)
		}
	}
}

func TestFilePreviewResponseHeaders_ForceAttachmentForActiveTypes(t *testing.T) {
	etag := `"abc"`
	// Safe PDF inline.
	h := filePreviewResponseHeaders("report.pdf", ".pdf", "application/pdf", etag, true)
	if h["Content-Type"] != "application/pdf" ||
		!strings.HasPrefix(h["Content-Disposition"], "inline; ") ||
		h["X-Content-Type-Options"] != "nosniff" ||
		h["Content-Security-Policy"] != "sandbox" {
		t.Fatalf("pdf inline headers=%v", h)
	}

	// Safe SVG inline still carries sandbox + nosniff.
	h = filePreviewResponseHeaders("arch.svg", ".svg", "image/svg+xml", etag, true)
	if h["Content-Type"] != "image/svg+xml" ||
		!strings.HasPrefix(h["Content-Disposition"], "inline; ") ||
		h["X-Content-Type-Options"] != "nosniff" ||
		h["Content-Security-Policy"] != "sandbox" {
		t.Fatalf("svg inline headers=%v", h)
	}

	// .xml / .js stay attachment even when inline preview is requested.
	for _, ext := range []string{".xml", ".js", ".mjs", ".cjs"} {
		h = filePreviewResponseHeaders("data"+ext, ext, "text/plain; charset=utf-8", etag, true)
		if h["Content-Type"] != "text/plain; charset=utf-8" ||
			!strings.HasPrefix(h["Content-Disposition"], "attachment; ") ||
			h["X-Content-Type-Options"] != "nosniff" ||
			h["Content-Security-Policy"] != "sandbox" {
			t.Fatalf("active text %s inline headers=%v", ext, h)
		}
	}

	// Downgraded / HTML / attachment request always octet-stream + attachment.
	for _, tc := range []struct {
		name      string
		ext       string
		mediaType string
		inline    bool
	}{
		{"forged.pdf", ".pdf", "application/octet-stream", true},
		{"page.html", ".html", "text/plain; charset=utf-8", true},
		{"report.pdf", ".pdf", "application/pdf", false},
	} {
		h = filePreviewResponseHeaders(tc.name, tc.ext, tc.mediaType, etag, tc.inline)
		if h["Content-Type"] != "application/octet-stream" ||
			!strings.HasPrefix(h["Content-Disposition"], "attachment; ") ||
			h["X-Content-Type-Options"] != "nosniff" ||
			h["Content-Security-Policy"] != "sandbox" {
			t.Fatalf("forced attachment %+v got headers=%v", tc, h)
		}
	}
}

func TestDeriveFilePreviewAndValidateReadBytes(t *testing.T) {
	if kind, down := deriveFilePreview(".pdf", "application/pdf"); kind != filePreviewPDF || down {
		t.Fatalf("got %s %v", kind, down)
	}
	if kind, down := deriveFilePreview(".pdf", "application/octet-stream"); kind != filePreviewNone || !down {
		t.Fatalf("legacy/downgraded pdf got %s %v", kind, down)
	}
	if kind, down := deriveFilePreview(".docx", "application/octet-stream"); kind != filePreviewNone || down {
		t.Fatalf("docx got %s %v", kind, down)
	}
	if kind, down := deriveFilePreview(".html", "application/octet-stream"); kind != filePreviewNone || down {
		t.Fatalf("html got %s %v", kind, down)
	}
	if !validateInlinePreviewBytes(".pdf", "application/pdf", []byte("%PDF-1.7\n"), true) {
		t.Fatalf("expected valid pdf prefix")
	}
	if validateInlinePreviewBytes(".pdf", "application/pdf", []byte("<html>"), true) {
		t.Fatalf("expected forged pdf prefix rejected")
	}
	if !validateInlinePreviewBytes(".svg", "image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`), false) {
		t.Fatalf("expected safe svg accepted")
	}
	if validateInlinePreviewBytes(".svg", "image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>`), false) {
		t.Fatalf("expected unsafe svg rejected")
	}
}

func TestPrepareImportedFileBlob(t *testing.T) {
	policy := loadFileUploadPolicyFromEnv()
	spoofPath := writeTempBytes(t, "spoof.pdf", []byte("<!doctype html><script>alert(1)</script>"))
	if _, ext, insp, blocked := prepareImportedFileBlob(spoofPath, "spoof.pdf", ".pdf", 40, policy); blocked || ext != ".pdf" || insp.mediaType != "application/octet-stream" || !insp.downgraded {
		t.Fatalf("spoofed pdf got ext=%q insp=%+v blocked=%v", ext, insp, blocked)
	}
	evilSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	svgPath := writeTempBytes(t, "evil.svg", evilSVG)
	if _, ext, insp, blocked := prepareImportedFileBlob(svgPath, "evil.svg", ".svg", int64(len(evilSVG)), policy); blocked || ext != ".svg" || insp.mediaType != "application/octet-stream" || !insp.downgraded {
		t.Fatalf("evil svg got ext=%q insp=%+v blocked=%v", ext, insp, blocked)
	}
	validPDF := []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n")
	pdfPath := writeTempBytes(t, "valid.pdf", validPDF)
	if _, ext, insp, blocked := prepareImportedFileBlob(pdfPath, "valid.pdf", ".pdf", int64(len(validPDF)), policy); blocked || ext != ".pdf" || insp.mediaType != "application/pdf" || insp.downgraded {
		t.Fatalf("valid pdf got ext=%q insp=%+v blocked=%v", ext, insp, blocked)
	}
	exePath := writeTempBytes(t, "notes.txt", []byte("MZ"))
	if _, _, _, blocked := prepareImportedFileBlob(exePath, "notes.txt", ".exe", 2, policy); !blocked {
		t.Fatal("expected blocked raw extension .exe to be rejected")
	}
}
