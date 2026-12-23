package core

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	defaultFileMaxBytes int64 = 100 * 1024 * 1024 // 100 MiB
	maxFileTitleRunes         = 200
	maxFileDescription        = 2000
	maxFileVersionNote        = 500
	maxFileNameRunes          = 255
	maxFileExtensionLen       = 32
)

var defaultBlockedFileExtensions = []string{
	".exe", ".msi", ".bat", ".cmd", ".com", ".scr", ".sh", ".dll", ".so", ".dylib",
}

type fileUploadPolicy struct {
	maxBytes    int64
	blockedExts map[string]bool
}

func loadFileUploadPolicyFromEnv() fileUploadPolicy {
	maxBytes := defaultFileMaxBytes
	if raw := strings.TrimSpace(os.Getenv("DOCFABRIC_FILE_MAX_BYTES")); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
			maxBytes = parsed
		}
	}
	rawBlocked := strings.TrimSpace(os.Getenv("DOCFABRIC_FILE_BLOCKED_EXTENSIONS"))
	list := defaultBlockedFileExtensions
	if rawBlocked != "" {
		parts := strings.Split(rawBlocked, ",")
		list = make([]string, 0, len(parts))
		for _, item := range parts {
			ext := strings.ToLower(strings.TrimSpace(item))
			if ext == "" {
				continue
			}
			if !strings.HasPrefix(ext, ".") {
				ext = "." + ext
			}
			list = append(list, ext)
		}
	}
	blocked := make(map[string]bool, len(list))
	for _, ext := range list {
		blocked[ext] = true
	}
	return fileUploadPolicy{maxBytes: maxBytes, blockedExts: blocked}
}

func (a *API) activeFileUploadPolicy() fileUploadPolicy {
	if a != nil && a.filePolicySet {
		return a.filePolicy
	}
	return loadFileUploadPolicyFromEnv()
}

// ActiveFileMaxBytes returns the configured single-file limit (DOCFABRIC_FILE_MAX_BYTES,
// default 100 MiB) so Core uploads and Worker publication builds enforce the same cap.
func ActiveFileMaxBytes() int64 {
	return loadFileUploadPolicyFromEnv().maxBytes
}

func (p fileUploadPolicy) isBlockedExtension(filename string) bool {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(filename)))
	ext := strings.ToLower(filepath.Ext(base))
	if ext == "" {
		return false
	}
	return p.blockedExts[ext]
}

func sanitizeOriginalFilename(raw string) string {
	name := strings.ReplaceAll(raw, "\\", "/")
	name = filepath.Base(strings.TrimSpace(name))
	name = strings.Map(func(r rune) rune {
		if r == 0 || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == "/" {
		return "file"
	}
	if utf8.RuneCountInString(name) > maxFileNameRunes {
		ext := normalizedFileExtension(name)
		runes := []rune(name)
		limit := maxFileNameRunes - len(ext)
		if limit < 1 {
			return string(runes[:maxFileNameRunes])
		}
		return string(runes[:limit]) + ext
	}
	return name
}

func normalizedFileExtension(filename string) string {
	base := sanitizeOriginalFilename(filename)
	ext := strings.ToLower(filepath.Ext(base))
	if ext == "" || ext == base || len(ext) > maxFileExtensionLen || len(ext) < 2 {
		return ""
	}
	for i := 1; i < len(ext); i++ {
		c := ext[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			return ""
		}
	}
	return ext
}

func defaultTitleFromFilename(filename string) string {
	base := sanitizeOriginalFilename(filename)
	ext := filepath.Ext(base)
	title := base
	if ext != "" && ext != base {
		title = strings.TrimSuffix(base, ext)
	}
	title = strings.TrimSpace(title)
	if title == "" {
		title = base
	}
	runes := []rune(title)
	if len(runes) > maxFileTitleRunes {
		return strings.TrimSpace(string(runes[:maxFileTitleRunes]))
	}
	return title
}

func isConvertibleToKdoc(extension string) bool {
	ext := strings.ToLower(strings.TrimSpace(extension))
	return ext == ".docx" || ext == ".md"
}

func fileStorageObjectKey(projectID, documentID string, version int) string {
	return fmt.Sprintf("files/%s/%s/v%d", projectID, documentID, version)
}

func fileAttachmentDisposition(filename string) string {
	safe := sanitizeOriginalFilename(filename)
	var ascii strings.Builder
	for _, r := range safe {
		switch {
		case r >= 0x20 && r <= 0x7e && r != '"' && r != '\\' && r != ';':
			ascii.WriteRune(r)
		case r == ' ':
			ascii.WriteByte(' ')
		default:
			ascii.WriteByte('_')
		}
	}
	fallback := strings.TrimSpace(ascii.String())
	if fallback == "" || strings.Trim(fallback, "._ ") == "" {
		fallback = "download" + normalizedFileExtension(safe)
	}
	if len(fallback) > 200 {
		fallback = fallback[:200]
	}
	encoded := url.PathEscape(safe)
	return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, fallback, encoded)
}

func fileSecurityHeaders(filename, etag string) map[string]string {
	return map[string]string{
		"Content-Type":            "application/octet-stream",
		"Cache-Control":           "no-store",
		"ETag":                    etag,
		"Content-Disposition":     fileAttachmentDisposition(filename),
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "sandbox",
	}
}
