package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func makeTestPNG(t *testing.T, width, height int, compression png.CompressionLevel) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 128, A: 255})
		}
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: compression}
	if err := enc.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestGIF(t *testing.T) []byte {
	t.Helper()
	palette := color.Palette{color.RGBA{0, 0, 0, 255}, color.RGBA{255, 0, 0, 255}}
	img := image.NewPaletted(image.Rect(0, 0, 8, 8), palette)
	var buf bytes.Buffer
	if err := gif.Encode(&buf, img, nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestWebP() []byte {
	// Minimal RIFF/WEBP header recognized by http.DetectContentType.
	return []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x9d\x01\x2a\x01\x00\x01\x00\x02\x00\x34\x25\xa4\x00\x03\x70\x00\xfe\xfb\xfd\x50\x00")
}

func makeTestAVIF() []byte {
	// Minimal ISOBMFF ftyp box with 'avif' major brand.
	return []byte{
		0x00, 0x00, 0x00, 0x18,
		'f', 't', 'y', 'p',
		'a', 'v', 'i', 'f',
		0x00, 0x00, 0x00, 0x00,
		'm', 'i', 'f', '1',
		'a', 'v', 'i', 'f',
	}
}

func writeBinaryFile(t *testing.T, name string, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func withAVIFTranscoderFactory(t *testing.T, fn func() avifTranscoder) {
	t.Helper()
	prev := defaultAVIFTranscoderFactory
	defaultAVIFTranscoderFactory = fn
	t.Cleanup(func() {
		defaultAVIFTranscoderFactory = prev
	})
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestAssetUploadHelp(t *testing.T) {
	res := runCLI(t, "asset", "--help")
	if res.code != exitOK || !strings.Contains(res.stdout, "usage: docfabric asset upload") {
		t.Fatalf("code=%d stdout=%q stderr=%q", res.code, res.stdout, res.stderr)
	}
	global := runCLI(t, "--help")
	if global.code != exitOK || !strings.Contains(global.stdout, "asset upload") {
		t.Fatalf("global help missing asset upload: %q", global.stdout)
	}
}

func TestAssetUploadCreatesViaRESTAndDeduplicatesViaMCP(t *testing.T) {
	pngBytes := makeTestPNG(t, 600, 600, png.NoCompression)
	if len(pngBytes) <= (1<<20) || len(pngBytes) > maxLocalAssetBytes {
		t.Fatalf("unexpected test PNG size: %d", len(pngBytes))
	}
	wantSHA := sha256Hex(pngBytes)

	var postCount atomic.Int32
	var listCount atomic.Int32
	var hitDedup atomic.Bool

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-token" {
			t.Errorf("missing bearer auth: %q", r.Header.Get("Authorization"))
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/mcp/v1":
			listCount.Add(1)
			var items []map[string]any
			if hitDedup.Load() {
				items = []map[string]any{{
					"assetId":         "ast_reused_1",
					"projectId":       "prj_1",
					"name":            "large.png",
					"currentVersion":  1,
					"latestMediaType": "image/png",
					"latestByteSize":  len(pngBytes),
					"latestSha256":    wantSHA,
					"etag":            "\"etag-1\"",
				}}
			} else {
				items = []map[string]any{}
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      "1",
				"result": map[string]any{
					"isError":           false,
					"structuredContent": map[string]any{"items": items, "nextCursor": nil},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/projects/prj_1/assets":
			postCount.Add(1)
			if r.Header.Get("Idempotency-Key") != "custom-idem-key-123456" {
				t.Errorf("Idempotency-Key = %q", r.Header.Get("Idempotency-Key"))
			}
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if body["validation"] != "adminMedia" || body["mediaType"] != "image/png" ||
				body["name"] != "custom-hero.png" || body["defaultAltText"] != "Hero alt" || body["folderId"] != "fld_9" {
				t.Fatalf("unexpected CreateAsset payload: %v", body)
			}
			decoded, err := base64.StdEncoding.DecodeString(body["content"].(string))
			if err != nil || !bytes.Equal(decoded, pngBytes) {
				t.Fatalf("decoded content mismatch (err=%v, len=%d)", err, len(decoded))
			}
			w.Header().Set("ETag", "\"etag-created\"")
			writeJSON(w, http.StatusCreated, map[string]any{
				"assetId":        "ast_new_1",
				"projectId":      "prj_1",
				"name":           "custom-hero.png",
				"defaultAltText": "Hero alt",
				"currentVersion": 1,
			})
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	filePath := writeBinaryFile(t, "large.png", pngBytes)
	tokenPath := writeToken(t)

	// 1. Miss -> REST POST upload (> 1 MiB PNG)
	res1 := runCLI(t, "--base-url", server.URL, "--token-file", tokenPath, "--json",
		"asset", "upload", filePath, "--project", "prj_1",
		"--name", "custom-hero.png", "--alt", "Hero alt", "--folder", "fld_9",
		"--idempotency-key", "custom-idem-key-123456")
	if res1.code != exitOK {
		t.Fatalf("upload failed: code=%d stderr=%s stdout=%s", res1.code, res1.stderr, res1.stdout)
	}
	out1 := decodeJSON(t, res1.stdout)
	if out1["ok"] != true || out1["command"] != "asset.upload" || out1["assetId"] != "ast_new_1" ||
		out1["reused"] != false || out1["sha256"] != wantSHA || out1["etag"] != "\"etag-created\"" {
		t.Fatalf("unexpected json output: %v", out1)
	}
	if postCount.Load() != 1 || listCount.Load() != 1 {
		t.Fatalf("counts post=%d list=%d", postCount.Load(), listCount.Load())
	}

	// 2. Hit -> reused without REST POST
	hitDedup.Store(true)
	res2 := runCLI(t, "--base-url", server.URL, "--token-file", tokenPath, "--json",
		"asset", "upload", "--project", "prj_1", filePath)
	if res2.code != exitOK {
		t.Fatalf("dedup failed: code=%d stderr=%s", res2.code, res2.stderr)
	}
	out2 := decodeJSON(t, res2.stdout)
	if out2["assetId"] != "ast_reused_1" || out2["reused"] != true || out2["sha256"] != wantSHA {
		t.Fatalf("unexpected reused output: %v", out2)
	}
	if postCount.Load() != 1 || listCount.Load() != 2 {
		t.Fatalf("expected no additional POST: post=%d list=%d", postCount.Load(), listCount.Load())
	}
	if strings.Contains(res1.stdout+res1.stderr+res2.stdout+res2.stderr, "secret-token") {
		t.Fatal("token leaked")
	}
}

func TestAssetUploadSupportsFormatsAndFallbackWhenMCPAbsent(t *testing.T) {
	tests := []struct {
		name     string
		filename string
		bytes    []byte
		wantType string
		wantName string
	}{
		{name: "jpeg", filename: "photo.jpg", bytes: makeTestJPEG(t), wantType: "image/jpeg", wantName: "photo.jpg"},
		{name: "webp", filename: "pic.webp", bytes: makeTestWebP(), wantType: "image/webp", wantName: "pic.webp"},
		{name: "svg", filename: "icon.svg", bytes: []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`), wantType: "image/svg+xml", wantName: "icon.svg"},
		{name: "pdf", filename: "manual.pdf", bytes: []byte("%PDF-1.4\n%%EOF\n"), wantType: "application/pdf", wantName: "manual.pdf"},
		{name: "gif-to-png", filename: "anim.gif", bytes: makeTestGIF(t), wantType: "image/png", wantName: "anim.png"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/mcp/v1" {
					http.NotFound(w, r)
					return
				}
				if r.Method == http.MethodPost && r.URL.Path == "/api/v1/projects/prj_1/assets" {
					var body map[string]any
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Fatal(err)
					}
					if body["mediaType"] != tc.wantType || body["name"] != tc.wantName {
						t.Fatalf("got mediaType=%v name=%v, want %s %s", body["mediaType"], body["name"], tc.wantType, tc.wantName)
					}
					w.Header().Set("ETag", "\"e1\"")
					writeJSON(w, http.StatusCreated, map[string]any{
						"assetId": "ast_1", "projectId": "prj_1", "name": tc.wantName, "currentVersion": 1,
					})
					return
				}
				http.NotFound(w, r)
			}))
			defer server.Close()

			fp := writeBinaryFile(t, tc.filename, tc.bytes)
			res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
				"asset", "upload", fp, "--project", "prj_1")
			if res.code != exitOK {
				t.Fatalf("exit %d, stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
			}
			out := decodeJSON(t, res.stdout)
			if out["mediaType"] != tc.wantType || out["name"] != tc.wantName {
				t.Fatalf("unexpected output: %v", out)
			}
		})
	}
}

func TestAssetUploadAVIFTranscodeAndMissingConverter(t *testing.T) {
	validPNG := makeTestPNG(t, 12, 12, png.DefaultCompression)
	avifFile := writeBinaryFile(t, "cover.avif", makeTestAVIF())

	// 1. Missing converter -> exitValidation (3)
	withAVIFTranscoderFactory(t, func() avifTranscoder {
		return &hostAVIFTranscoder{
			findConverters: func() []avifConverter { return nil },
		}
	})
	missingRes := runCLI(t, "--base-url", "https://example.com", "--token-file", writeToken(t), "--json",
		"asset", "upload", avifFile, "--project", "prj_1")
	if missingRes.code != exitValidation {
		t.Fatalf("missing converter exit=%d, want %d; stdout=%s stderr=%s", missingRes.code, exitValidation, missingRes.stdout, missingRes.stderr)
	}
	if !strings.Contains(missingRes.stdout, "no host AVIF-to-PNG converter found") {
		t.Fatalf("unexpected error output: %s", missingRes.stdout)
	}

	// 2. Fallback from failing sips to avifdec -> exitOK (0)
	var tried []string
	withAVIFTranscoderFactory(t, func() avifTranscoder {
		return &hostAVIFTranscoder{
			findConverters: func() []avifConverter {
				return []avifConverter{
					{name: "sips", path: "/usr/bin/sips", args: func(in, out string) []string { return []string{in, out} }},
					{name: "avifdec", path: "/usr/local/bin/avifdec", args: func(in, out string) []string { return []string{in, out} }},
				}
			},
			runCommand: func(ctx context.Context, bin string, args []string) ([]byte, error) {
				tried = append(tried, bin)
				if strings.HasSuffix(bin, "sips") {
					return []byte("sips failed"), os.ErrInvalid
				}
				outPath := args[len(args)-1]
				return nil, os.WriteFile(outPath, validPNG, 0o600)
			},
		}
	})

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/mcp/v1" {
			http.NotFound(w, r)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["name"] != "cover.png" || body["mediaType"] != "image/png" {
			t.Fatalf("unexpected AVIF upload payload: name=%v mediaType=%v", body["name"], body["mediaType"])
		}
		w.Header().Set("ETag", "\"e_avif\"")
		writeJSON(w, http.StatusCreated, map[string]any{
			"assetId": "ast_avif", "projectId": "prj_1", "name": "cover.png", "currentVersion": 1,
		})
	}))
	defer server.Close()

	okRes := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"asset", "upload", avifFile, "--project", "prj_1")
	if okRes.code != exitOK {
		t.Fatalf("avif upload exit=%d stderr=%s stdout=%s", okRes.code, okRes.stderr, okRes.stdout)
	}
	if len(tried) != 2 || tried[0] != "/usr/bin/sips" || tried[1] != "/usr/local/bin/avifdec" {
		t.Fatalf("converter fallback order = %v", tried)
	}
	out := decodeJSON(t, okRes.stdout)
	if out["name"] != "cover.png" || out["mediaType"] != "image/png" || out["sha256"] != sha256Hex(validPNG) {
		t.Fatalf("unexpected avif json result: %v", out)
	}
}

func TestAssetUploadExitCodes(t *testing.T) {
	validPNG := makeTestPNG(t, 8, 8, png.DefaultCompression)
	validFile := writeBinaryFile(t, "ok.png", validPNG)
	oversize := make([]byte, maxLocalAssetBytes+1)
	copy(oversize, validPNG)
	oversizeFile := writeBinaryFile(t, "too-big.png", oversize)
	emptyFile := writeBinaryFile(t, "empty.png", nil)
	txtFile := writeBinaryFile(t, "note.txt", []byte("plain text"))
	dirPath := t.TempDir()

	// Usage errors (exit 2)
	if res := runCLI(t, "--base-url", "https://example.com", "--token-file", writeToken(t), "asset", "upload", filepath.Join(dirPath, "missing.png"), "--project", "prj_1"); res.code != exitUsage {
		t.Fatalf("missing file code=%d, want %d", res.code, exitUsage)
	}
	if res := runCLI(t, "--base-url", "https://example.com", "--token-file", writeToken(t), "asset", "upload", dirPath, "--project", "prj_1"); res.code != exitUsage {
		t.Fatalf("directory code=%d, want %d", res.code, exitUsage)
	}
	if res := runCLI(t, "--base-url", "https://example.com", "--token-file", writeToken(t), "asset", "upload", emptyFile, "--project", "prj_1"); res.code != exitUsage {
		t.Fatalf("empty file code=%d, want %d", res.code, exitUsage)
	}

	// Local validation errors (exit 3)
	if res := runCLI(t, "--base-url", "https://example.com", "--token-file", writeToken(t), "asset", "upload", oversizeFile, "--project", "prj_1"); res.code != exitValidation {
		t.Fatalf("oversize file code=%d, want %d", res.code, exitValidation)
	}
	if res := runCLI(t, "--base-url", "https://example.com", "--token-file", writeToken(t), "asset", "upload", txtFile, "--project", "prj_1"); res.code != exitValidation {
		t.Fatalf("unsupported file code=%d, want %d", res.code, exitValidation)
	}

	// Remote status mapping: 403 -> exitAuth (4), 409 -> exitConflict (5), 503 -> exitRuntime (1)
	for _, tc := range []struct {
		status int
		code   string
		want   int
	}{
		{status: http.StatusForbidden, code: "FORBIDDEN", want: exitAuth},
		{status: http.StatusConflict, code: "ARCHIVED", want: exitConflict},
		{status: http.StatusServiceUnavailable, code: "STORAGE_UNAVAILABLE", want: exitRuntime},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/mcp/v1" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/problem+json")
			w.WriteHeader(tc.status)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": tc.status, "code": tc.code, "title": tc.code,
			})
		}))
		res := runCLI(t, "--base-url", srv.URL, "--token-file", writeToken(t), "--json",
			"asset", "upload", validFile, "--project", "prj_1")
		srv.Close()
		if res.code != tc.want {
			t.Fatalf("status %d -> exit %d, want %d (stdout=%s stderr=%s)", tc.status, res.code, tc.want, res.stdout, res.stderr)
		}
	}
}

func TestAVIFMagicAndDefaultNameHelpers(t *testing.T) {
	if !hasAVIFMagic([]byte{0, 0, 0, 20, 'f', 't', 'y', 'p', 'm', 'i', 'f', '1', 0, 0, 0, 0, 'a', 'v', 'i', 'f'}) {
		t.Fatal("expected compatible avif brand to match")
	}
	if !hasAVIFMagic([]byte{0, 0, 0, 16, 'f', 't', 'y', 'p', 'a', 'v', 'i', 's', 0, 0, 0, 0}) {
		t.Fatal("expected avis major brand to match")
	}
	if hasAVIFMagic([]byte{0, 0, 0, 16, 'f', 't', 'y', 'p', 'm', 'p', '4', '2', 0, 0, 0, 0}) {
		t.Fatal("mp42 should not match AVIF")
	}
	if got := defaultAssetName("/tmp/hero.AVIF", ".png"); got != "hero.png" {
		t.Fatalf("defaultAssetName(.AVIF) = %q", got)
	}
	if got := defaultAssetName("/tmp/rawfile", ".png"); got != "rawfile.png" {
		t.Fatalf("defaultAssetName(no ext) = %q", got)
	}
}

func TestValidateLocalAssetPathAndTranscodeInjectionGuards(t *testing.T) {
	badPaths := []string{
		"-rf",
		"-output.avif",
		"/tmp/-evil.avif",
		"concat:/etc/passwd|/etc/hosts",
		"http://evil.example/a.avif",
		"https://evil.example/a.avif",
		"file:///etc/passwd",
		"pipe:0",
		"mvg:/tmp/a.mvg",
		"  ",
		"/tmp/bad\x00.avif",
	}
	for _, p := range badPaths {
		if _, err := validateLocalAssetPath(p); err == nil {
			t.Fatalf("expected validateLocalAssetPath(%q) to fail", p)
		}
		if _, err := prepareLocalAsset(context.Background(), p, "", nil); err == nil {
			t.Fatalf("expected prepareLocalAsset(%q) to fail", p)
		}
		tr := &hostAVIFTranscoder{
			findConverters: func() []avifConverter {
				return []avifConverter{{name: "avifdec", path: "/usr/bin/avifdec", args: func(in, out string) []string { return []string{"--", in, out} }}}
			},
		}
		if _, err := tr.TranscodeToPNG(context.Background(), p, []byte("dummy")); err == nil {
			t.Fatalf("expected TranscodeToPNG(%q) to fail", p)
		}
	}

	// Verify TranscodeToPNG stages into a safe temp input.avif when bytes are provided
	// and never passes the original user filePath to converters, plus CLI arg separators.
	validPNG := makeTestPNG(t, 8, 8, png.DefaultCompression)
	var seenArgs [][]string
	tr := &hostAVIFTranscoder{
		findConverters: func() []avifConverter {
			return []avifConverter{
				{name: "avifdec", path: "/usr/local/bin/avifdec", args: func(in, out string) []string { return []string{"--", in, out} }},
				{name: "ffmpeg", path: "/usr/local/bin/ffmpeg", args: func(in, out string) []string {
					return []string{"-y", "-protocol_whitelist", "file", "-i", in, "-frames:v", "1", out}
				}},
			}
		},
		runCommand: func(_ context.Context, bin string, args []string) ([]byte, error) {
			seenArgs = append(seenArgs, append([]string{bin}, args...))
			if strings.HasSuffix(bin, "avifdec") {
				return []byte("fail"), os.ErrInvalid
			}
			outPath := args[len(args)-1]
			return nil, os.WriteFile(outPath, validPNG, 0o600)
		},
	}
	avifFile := writeBinaryFile(t, "safe.avif", makeTestAVIF())
	pngOut, err := tr.TranscodeToPNG(context.Background(), avifFile, makeTestAVIF())
	if err != nil {
		t.Fatalf("unexpected TranscodeToPNG error: %v", err)
	}
	if len(pngOut) == 0 || len(seenArgs) != 2 {
		t.Fatalf("unexpected output or converter invocation count: %d", len(seenArgs))
	}
	if seenArgs[0][1] != "--" || strings.HasPrefix(seenArgs[0][2], "-") || filepath.Base(seenArgs[0][2]) != "input.avif" {
		t.Fatalf("avifdec args must use '--' and staged input.avif, got %v", seenArgs[0])
	}
	if seenArgs[1][2] != "-protocol_whitelist" || seenArgs[1][3] != "file" {
		t.Fatalf("ffmpeg args must restrict -protocol_whitelist file, got %v", seenArgs[1])
	}
}
