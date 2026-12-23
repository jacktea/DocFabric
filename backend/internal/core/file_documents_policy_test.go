package core

import (
	"regexp"
	"strings"
	"testing"
)

func TestFileUploadPolicyDefaultsAndOverrides(t *testing.T) {
	t.Setenv("DOCFABRIC_FILE_MAX_BYTES", "")
	t.Setenv("DOCFABRIC_FILE_BLOCKED_EXTENSIONS", "")
	p := loadFileUploadPolicyFromEnv()
	if p.maxBytes != 100*1024*1024 {
		t.Fatalf("default maxBytes=%d, want 104857600", p.maxBytes)
	}
	for _, ext := range []string{".exe", ".msi", ".bat", ".cmd", ".com", ".scr", ".sh", ".dll", ".so", ".dylib"} {
		if !p.isBlockedExtension("malware" + ext) {
			t.Fatalf("expected %s to be blocked", ext)
		}
	}
	if !p.isBlockedExtension("report.pdf.EXE") {
		t.Fatalf("expected uppercase double extension .EXE to be blocked")
	}
	for _, name := range []string{"spec.pdf", "deck.pptx", "sheet.xlsx", "doc.docx", "map.xmind", "flow.vsdx", "arch.drawio", "bundle.zip", "page.html", "script.js"} {
		if p.isBlockedExtension(name) {
			t.Fatalf("did not expect %s to be blocked on upload", name)
		}
	}

	t.Setenv("DOCFABRIC_FILE_MAX_BYTES", "2048")
	t.Setenv("DOCFABRIC_FILE_BLOCKED_EXTENSIONS", " .ps1 , vbs ")
	custom := loadFileUploadPolicyFromEnv()
	if custom.maxBytes != 2048 {
		t.Fatalf("custom maxBytes=%d, want 2048", custom.maxBytes)
	}
	if !custom.isBlockedExtension("a.ps1") || !custom.isBlockedExtension("b.VBS") {
		t.Fatalf("custom blocked extensions not applied")
	}
	if custom.isBlockedExtension("a.exe") {
		t.Fatalf("override list should replace defaults")
	}
}

func TestFilenameHelpersAndSecurityDisposition(t *testing.T) {
	if got := defaultTitleFromFilename("Q4 Architecture Spec.pdf"); got != "Q4 Architecture Spec" {
		t.Fatalf("got %q", got)
	}
	if got := defaultTitleFromFilename("产品手册.v2.docx"); got != "产品手册.v2" {
		t.Fatalf("got %q", got)
	}
	if got := defaultTitleFromFilename("README"); got != "README" {
		t.Fatalf("got %q", got)
	}
	if got := defaultTitleFromFilename(".env"); got != ".env" {
		t.Fatalf("got %q", got)
	}
	longName := strings.Repeat("a", 250) + ".pdf"
	if got := len([]rune(defaultTitleFromFilename(longName))); got != 200 {
		t.Fatalf("expected title truncated to 200 runes, got %d", got)
	}

	if got := normalizedFileExtension("Report.PDF"); got != ".pdf" {
		t.Fatalf("got %q", got)
	}
	if got := normalizedFileExtension("Makefile"); got != "" {
		t.Fatalf("got %q", got)
	}
	if got := normalizedFileExtension("notes.中文"); got != "" {
		t.Fatalf("expected non-ASCII extension normalized to empty, got %q", got)
	}

	if !isConvertibleToKdoc(".docx") || !isConvertibleToKdoc(".md") {
		t.Fatalf(".docx and .md must be convertible")
	}
	if isConvertibleToKdoc(".pdf") || isConvertibleToKdoc(".xlsx") || isConvertibleToKdoc(".html") {
		t.Fatalf("unexpected convertible extension")
	}

	re := regexp.MustCompile(`^attachment; filename="[^"\r\n]{1,255}"`)
	for _, fn := range []string{"spec.pdf", "产品手册 v1.docx", "evil\"\r\nX-Test: 1.html"} {
		got := fileAttachmentDisposition(fn)
		if !re.MatchString(got) {
			t.Fatalf("disposition %q does not match OpenAPI contract", got)
		}
		if strings.ContainsAny(got, "\r\n") {
			t.Fatalf("header injection detected in %q", got)
		}
	}
}
