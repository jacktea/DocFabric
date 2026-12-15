package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type capturedUpload struct {
	fields map[string]string
	file   []byte
	name   string
}

type docSyncServer struct {
	t        *testing.T
	mu       sync.Mutex
	uploads  []capturedUpload
	preview  map[string]any
	blocked  bool
	jobCalls int
}

func (s *docSyncServer) capture(r *http.Request) capturedUpload {
	s.t.Helper()
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		s.t.Fatalf("parse multipart: %v", err)
	}
	upload := capturedUpload{fields: map[string]string{}}
	for key, values := range r.MultipartForm.Value {
		if len(values) > 0 {
			upload.fields[key] = values[0]
		}
	}
	if file, header, err := r.FormFile("file"); err == nil {
		defer file.Close()
		data, err := io.ReadAll(file)
		if err != nil {
			s.t.Fatal(err)
		}
		upload.file = data
		upload.name = header.Filename
	}
	s.mu.Lock()
	s.uploads = append(s.uploads, upload)
	s.mu.Unlock()
	return upload
}

func (s *docSyncServer) handler(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_1/import/preview":
		upload := s.capture(r)
		sum := sha256.Sum256(upload.file)
		sha := hex.EncodeToString(sum[:])
		if s.blocked {
			writeJSON(w, http.StatusOK, map[string]any{
				"mode": "archive", "state": "blocked", "format": "archive_markdown", "tree": []any{},
				"documentCount": 0, "folderCount": 0, "imageCount": 0,
				"linkStats":      map[string]int{"relativeTotal": 0, "resolved": 0, "unresolved": 0, "external": 0},
				"warnings":       []any{},
				"blockingErrors": []map[string]any{{"code": "ENTRY_CEILING", "message": "too many entries", "path": "docs"}},
				"sourceSha256":   sha, "byteSize": len(upload.file), "previewJobId": nil, "expiresAt": nil,
			})
			return
		}
		if strings.HasSuffix(upload.name, ".zip") {
			writeJSON(w, http.StatusOK, map[string]any{
				"mode": "archive", "state": "ready", "format": "archive_markdown", "tree": []any{},
				"documentCount": 2, "folderCount": 1, "imageCount": 1,
				"linkStats":      map[string]int{"relativeTotal": 3, "resolved": 2, "unresolved": 1, "external": 0},
				"warnings":       []any{},
				"blockingErrors": []any{}, "sourceSha256": sha, "byteSize": len(upload.file),
				"previewJobId": "preview_1", "expiresAt": "2026-12-11T12:00:00Z",
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"mode": "single", "format": "markdown", "suggestedTitle": "Quickstart",
			"body": map[string]any{}, "images": []any{}, "warnings": []any{},
			"sourceSha256": sha, "byteSize": len(upload.file),
		})
	case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_1/import/commit":
		upload := s.capture(r)
		if upload.fields["source"] == "archive_preview" {
			writeJSON(w, http.StatusAccepted, map[string]any{
				"jobId": "job_1", "status": "queued", "progressCurrent": 0, "progressTotal": 2,
				"warnings": []any{}, "importResult": nil, "errorCode": nil, "errorMessage": nil,
			})
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{
			"documentId": "doc_1", "projectId": "prj_1", "spaceId": "spc_1", "locale": upload.fields["locale"],
			"title": upload.fields["title"], "slug": "quickstart", "parentNodeId": nil, "position": 1,
			"workingCopyVersion": "1", "warnings": []any{},
		})
	case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/job_1":
		s.mu.Lock()
		s.jobCalls++
		call := s.jobCalls
		s.mu.Unlock()
		if call == 1 {
			writeJSON(w, http.StatusOK, map[string]any{
				"jobId": "job_1", "status": "running", "progressCurrent": 1, "progressTotal": 2,
				"warnings": []any{}, "importResult": nil, "errorCode": nil, "errorMessage": nil,
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"jobId": "job_1", "status": "succeeded", "progressCurrent": 2, "progressTotal": 2,
			"warnings": []any{},
			"importResult": map[string]any{
				"foldersCreated": 1, "documentsCreated": 2, "assetsUploaded": 1, "assetsReused": 0,
				"linksResolved": 2, "linksUnresolved": 1, "warnings": []any{},
			},
			"errorCode": nil, "errorMessage": nil,
		})
	default:
		s.t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	}
}

func TestDocSyncSingleDryRunWritesNothing(t *testing.T) {
	server := &docSyncServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	file := filepath.Join(t.TempDir(), "quickstart.md")
	if err := os.WriteFile(file, []byte("# Quickstart\n\nHello.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"doc", "sync", file, "--space", "spc_1", "--locale", "en", "--dry-run")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if len(server.uploads) != 1 {
		t.Fatalf("expected one preview upload, got %d", len(server.uploads))
	}
	payload := decodeJSON(t, result.stdout)
	if payload["dryRun"] != true || payload["mode"] != "single" {
		t.Fatalf("unexpected payload: %v", payload)
	}
	preview, _ := payload["preview"].(map[string]any)
	if preview["suggestedTitle"] != "Quickstart" {
		t.Fatalf("unexpected preview: %v", preview)
	}
}

func TestDocSyncSingleCommitUsesPreviewDigest(t *testing.T) {
	server := &docSyncServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	file := filepath.Join(t.TempDir(), "quickstart.md")
	if err := os.WriteFile(file, []byte("# Quickstart\n\nHello.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"doc", "sync", file, "--space", "spc_1", "--locale", "en", "--audience", "Internal", "--title", "Quickstart")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if len(server.uploads) != 2 {
		t.Fatalf("expected preview+commit, got %d uploads", len(server.uploads))
	}
	commit := server.uploads[1]
	if commit.fields["source"] != "single_file" || commit.fields["title"] != "Quickstart" ||
		commit.fields["locale"] != "en" || commit.fields["parentNodeId"] != "" {
		t.Fatalf("unexpected commit fields: %v", commit.fields)
	}
	if len(commit.fields["sourceSha256"]) != 64 {
		t.Fatalf("missing sourceSha256: %v", commit.fields)
	}
	payload := decodeJSON(t, result.stdout)
	document, _ := payload["document"].(map[string]any)
	if document["documentId"] != "doc_1" || document["workingCopyVersion"] != "1" {
		t.Fatalf("unexpected document: %v", document)
	}
}

func TestDocSyncDirectoryPackagesDeterministicZip(t *testing.T) {
	root := t.TempDir()
	docs := filepath.Join(root, "docs")
	if err := os.MkdirAll(filepath.Join(docs, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"a.md":       "# A\n",
		"sub/b.md":   "# B\n",
		"img.png":    "png",
		".hidden.md": "# hidden\n",
		"skip.txt":   "text",
	} {
		if err := os.WriteFile(filepath.Join(docs, filepath.FromSlash(name)), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	server := &docSyncServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"doc", "sync", docs, "--space", "spc_1", "--locale", "en", "--dry-run")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if len(server.uploads) != 1 || server.uploads[0].name != "docs.zip" {
		t.Fatalf("unexpected uploads: %+v", server.uploads)
	}
	archive := server.uploads[0].file
	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, item := range reader.File {
		names = append(names, item.Name)
		if !item.Modified.Equal(zipEpoch()) {
			t.Fatalf("entry %s modified=%v, want fixed epoch", item.Name, item.Modified)
		}
	}
	want := []string{"a.md", "img.png", "sub/b.md"}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("entries = %v, want %v", names, want)
	}
}

func TestDocSyncArchiveCommitPollsJob(t *testing.T) {
	server := &docSyncServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	archive := filepath.Join(t.TempDir(), "docs.zip")
	createTestZip(t, archive, map[string]string{"a.md": "# A\n", "sub/b.md": "# B\n"})
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"doc", "sync", archive, "--space", "spc_1", "--locale", "en", "--timeout", "2s", "--interval", "10ms")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	payload := decodeJSON(t, result.stdout)
	job, _ := payload["job"].(map[string]any)
	resultBlock, _ := payload["importResult"].(map[string]any)
	if job["status"] != "succeeded" || resultBlock["documentsCreated"] != float64(2) {
		t.Fatalf("unexpected payload: %v", payload)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	commit := server.uploads[1]
	if commit.fields["source"] != "archive_preview" || commit.fields["previewJobId"] != "preview_1" {
		t.Fatalf("unexpected commit fields: %v", commit.fields)
	}
}

func TestDocSyncBlockedArchiveDoesNotCommit(t *testing.T) {
	server := &docSyncServer{t: t, blocked: true}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	archive := filepath.Join(t.TempDir(), "docs.zip")
	createTestZip(t, archive, map[string]string{"a.md": "# A\n"})
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"doc", "sync", archive, "--space", "spc_1", "--locale", "en")
	if result.code != exitValidation {
		t.Fatalf("exit %d, want %d; stdout=%s stderr=%s", result.code, exitValidation, result.stdout, result.stderr)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if len(server.uploads) != 1 {
		t.Fatalf("blocked archive must not commit; uploads=%d", len(server.uploads))
	}
}

func createTestZip(t *testing.T, path string, files map[string]string) {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for name, content := range files {
		part, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buffer.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
}

func zipEpoch() time.Time {
	return time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)
}

func TestDocSyncRejectsTraversalArchive(t *testing.T) {
	archive := filepath.Join(t.TempDir(), "bad.zip")
	createTestZip(t, archive, map[string]string{"../evil.md": "# Evil\n"})
	result := runCLI(t, "--base-url", "http://127.0.0.1:1", "--token-file", writeToken(t),
		"doc", "sync", archive, "--space", "spc_1", "--locale", "en", "--dry-run")
	if result.code != exitUsage {
		t.Fatalf("exit %d, want %d; stdout=%s stderr=%s", result.code, exitUsage, result.stdout, result.stderr)
	}
	if !strings.Contains(result.stderr, "unsafe ZIP entry") {
		t.Fatalf("stderr=%q", result.stderr)
	}
}

func TestDocSyncDirectoryStreamingTempCleanupAndContentDigest(t *testing.T) {
	tmpRoot := t.TempDir()
	t.Setenv("TMPDIR", tmpRoot)
	docs := filepath.Join(t.TempDir(), "bundle")
	if err := os.MkdirAll(docs, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "index.md"), []byte("# Hello\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docs, "pic.png"), bytes.Repeat([]byte{0x89, 'P', 'N', 'G'}, 64), 0o600); err != nil {
		t.Fatal(err)
	}

	server := &docSyncServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()

	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"doc", "sync", docs, "--space", "spc_1", "--locale", "en", "--dry-run")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	payload := decodeJSON(t, result.stdout)
	fileMeta, _ := payload["file"].(map[string]any)
	server.mu.Lock()
	uploaded := server.uploads[0]
	server.mu.Unlock()
	if gotBytes, ok := fileMeta["bytes"].(float64); !ok || int(gotBytes) != len(uploaded.file) {
		t.Fatalf("reported file.bytes=%v, uploaded=%d", fileMeta["bytes"], len(uploaded.file))
	}
	if uploaded.fields["contentSha256"] != fileMeta["sha256"] {
		t.Fatalf("contentSha256 mismatch: field=%v file=%v", uploaded.fields["contentSha256"], fileMeta["sha256"])
	}
	matches, err := filepath.Glob(filepath.Join(tmpRoot, "docfabric-sync-*.zip"))
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 0 {
		t.Fatalf("expected temp sync archives cleaned up, left: %v", matches)
	}
}
