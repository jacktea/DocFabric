package core

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/ai"
)

func testGIF(t *testing.T) []byte {
	t.Helper()
	palette := color.Palette{color.RGBA{R: 0, G: 0, B: 0, A: 255}, color.RGBA{R: 255, G: 0, B: 0, A: 255}}
	img := image.NewPaletted(image.Rect(0, 0, 2, 2), palette)
	img.SetColorIndex(0, 0, 1)
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatalf("encode gif: %v", err)
	}
	return buf.Bytes()
}

func TestValidateExternalImageURL(t *testing.T) {
	valid := []string{
		"https://cdn.example.com/images/arch.png?w=800&fmt=auto",
		"http://example.org:8080/assets/logo.svg#ignored",
	}
	for _, raw := range valid {
		parsed, normalized, err := validateExternalImageURL(raw, false, false)
		if err != nil {
			t.Fatalf("validateExternalImageURL(%q) unexpected err: %v", raw, err)
		}
		if parsed.Fragment != "" || strings.Contains(normalized, "#") {
			t.Fatalf("fragment not stripped: %s", normalized)
		}
	}

	ssrfBlocked := []string{
		"http://localhost/pic.png",
		"http://sub.localhost/pic.png",
		"http://127.0.0.1:8080/pic.png",
		"http://10.0.0.1/pic.png",
		"http://172.16.0.5/pic.png",
		"http://192.168.1.1/pic.png",
		"http://169.254.169.254/latest/meta-data/",
		"http://metadata.google.internal/computeMetadata/v1/",
		"http://[fd00:ec2::254]/latest/meta-data/",
		"http://[::1]/pic.png",
	}
	for _, raw := range ssrfBlocked {
		_, _, err := validateExternalImageURL(raw, false, false)
		if !errors.Is(err, ai.ErrSSRFBlocked) {
			t.Fatalf("validateExternalImageURL(%q) = %v, want ErrSSRFBlocked", raw, err)
		}
	}

	invalidSyntax := []string{
		"",
		"ftp://example.com/a.png",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"https://user:pass@example.com/a.png",
		"https://example.com/has space.png",
		"https:///missing-host.png",
		"https://example.com:99999/a.png",
	}
	for _, raw := range invalidSyntax {
		if _, _, err := validateExternalImageURL(raw, false, false); err == nil {
			t.Fatalf("validateExternalImageURL(%q) expected error", raw)
		}
	}
}

func TestNewExternalImageHTTPClientBlocksRedirectToPrivateAndStripsCredentials(t *testing.T) {
	client := newExternalImageHTTPClient(2 * time.Second)
	publicOrigin, _ := http.NewRequest(http.MethodGet, "https://cdn.example.com/a.png", nil)

	// Redirect to loopback must be blocked.
	redirectLoopback, _ := http.NewRequest(http.MethodGet, "http://127.0.0.1/internal.png", nil)
	if err := client.CheckRedirect(redirectLoopback, []*http.Request{publicOrigin}); !errors.Is(err, ai.ErrSSRFBlocked) {
		t.Fatalf("redirect to loopback got %v, want ErrSSRFBlocked", err)
	}

	// Redirect to metadata IP must be blocked.
	redirectMetadata, _ := http.NewRequest(http.MethodGet, "http://169.254.169.254/latest", nil)
	if err := client.CheckRedirect(redirectMetadata, []*http.Request{publicOrigin}); !errors.Is(err, ai.ErrSSRFBlocked) {
		t.Fatalf("redirect to IMDS got %v, want ErrSSRFBlocked", err)
	}

	// Redirect to valid public URL strips Authorization and Cookie.
	redirectPublic, _ := http.NewRequest(http.MethodGet, "https://img.example.org/b.png", nil)
	redirectPublic.Header.Set("Authorization", "Bearer secret")
	redirectPublic.Header.Set("Cookie", "sid=secret")
	if err := client.CheckRedirect(redirectPublic, []*http.Request{publicOrigin}); err != nil {
		t.Fatalf("redirect to public URL unexpected err: %v", err)
	}
	if redirectPublic.Header.Get("Authorization") != "" || redirectPublic.Header.Get("Cookie") != "" {
		t.Fatal("sensitive headers were not stripped on redirect")
	}

	// Too many redirects rejected.
	if err := client.CheckRedirect(redirectPublic, make([]*http.Request, maxExternalImageRedirects)); !errors.Is(err, ai.ErrRedirectRejected) {
		t.Fatalf("too many redirects got %v, want ErrRedirectRejected", err)
	}
}

func TestDeriveImportedAssetName(t *testing.T) {
	cases := []struct {
		url       string
		mediaType string
		want      string
	}{
		{"https://cdn.example.com/docs/diagram.png?w=600", "image/png", "diagram.png"},
		{"https://cdn.example.com/docs/%E6%9E%B6%E6%9E%84%E5%9B%BE.jpg", "image/jpeg", "架构图.jpg"},
		{"https://cdn.example.com/image?id=42", "image/webp", "image.webp"},
		{"https://cdn.example.com/", "image/svg+xml", "imported-image.svg"},
		{"https://cdn.example.com/photo.gif", "image/png", "photo.png"},
		{"https://cdn.example.com/" + strings.Repeat("a", 220) + ".png", "image/png", strings.Repeat("a", 176) + ".png"},
	}
	for _, tc := range cases {
		if got := deriveImportedAssetName(tc.url, tc.mediaType); got != tc.want {
			t.Errorf("deriveImportedAssetName(%q, %q) = %q, want %q", tc.url, tc.mediaType, got, tc.want)
		}
	}
}

func TestFetchAndValidateExternalImage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(testPNG)
		case "/ok.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write(testJPEG(t))
		case "/ok.svg":
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write(testSVG())
		case "/ok.gif":
			w.Header().Set("Content-Type", "image/gif")
			_, _ = w.Write(testGIF(t))
		case "/html":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>not an image</body></html>"))
		case "/pdf":
			w.Header().Set("Content-Type", "application/pdf")
			_, _ = w.Write(testPDF())
		case "/corrupt.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(testPNG[:24])
		case "/huge.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(bytes.Repeat([]byte("A"), maxAssetBytes+10))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := srv.Client()

	for _, tc := range []struct {
		path      string
		wantMedia string
	}{
		{"/ok.png", "image/png"},
		{"/ok.jpg", "image/jpeg"},
		{"/ok.svg", "image/svg+xml"},
		{"/ok.gif", "image/png"},
	} {
		fetched, reject := fetchAndValidateExternalImage(context.Background(), client, srv.URL+tc.path)
		if reject != nil {
			t.Fatalf("%s rejected unexpectedly: %#v", tc.path, reject.body)
		}
		if fetched.mediaType != tc.wantMedia {
			t.Fatalf("%s mediaType = %q, want %q", tc.path, fetched.mediaType, tc.wantMedia)
		}
	}

	for _, tc := range []struct {
		path string
		code string
	}{
		{"/html", "unsupported_media_type"},
		{"/pdf", "unsupported_media_type"},
		{"/corrupt.png", "content_corrupt"},
		{"/huge.png", "file_too_large"},
		{"/missing", "fetch_failed"},
	} {
		_, reject := fetchAndValidateExternalImage(context.Background(), client, srv.URL+tc.path)
		pointer, code := validationCode(t, reject)
		if pointer != "/url" || code != tc.code {
			t.Fatalf("%s got (%q, %q), want (/url, %q)", tc.path, pointer, code, tc.code)
		}
	}
}
