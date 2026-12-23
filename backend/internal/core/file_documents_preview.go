package core

import (
	"bytes"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"strings"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/pkg/transfer"
	_ "golang.org/x/image/webp"
)

const (
	filePreviewNone  = "none"
	filePreviewPDF   = "pdf"
	filePreviewImage = "image"
	filePreviewText  = "text"

	maxTextPreviewBytes  = 2 * 1024 * 1024  // 2 MiB
	maxImagePreviewBytes = 32 * 1024 * 1024 // 32 MiB
	pdfHeaderScanBytes   = 1024
	pdfTailScanBytes     = 64 * 1024
)

type filePreviewInspection struct {
	mediaType   string
	previewKind string
	downgraded  bool
}

var rasterPreviewMediaByExt = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif":  "image/gif",
}

var textPreviewExtensions = map[string]bool{
	".txt": true, ".md": true, ".markdown": true,
	".json": true, ".yaml": true, ".yml": true,
	".csv": true, ".log": true, ".xml": true,
	".toml": true, ".ini": true, ".conf": true,
	".sql": true, ".go": true, ".ts": true, ".tsx": true,
	".js": true, ".jsx": true, ".mjs": true, ".cjs": true,
	".py": true, ".css": true, ".rs": true, ".java": true,
	".kt": true, ".c": true, ".h": true, ".cpp": true, ".hpp": true,
}

// Active web/script formats always carry Content-Disposition: attachment plus
// sandbox CSP and nosniff to prevent same-origin XSS even if fetched as text.
var forceAttachmentExtensions = map[string]bool{
	".html": true, ".htm": true, ".xhtml": true,
	".xml": true, ".js": true, ".mjs": true, ".cjs": true,
}

var nonInlineWebExtensions = map[string]bool{
	".html": true, ".htm": true, ".xhtml": true,
}

func isPreviewCandidateExtension(ext string) bool {
	norm := strings.ToLower(strings.TrimSpace(ext))
	if norm == ".pdf" || norm == ".svg" {
		return true
	}
	if _, ok := rasterPreviewMediaByExt[norm]; ok {
		return true
	}
	return textPreviewExtensions[norm]
}

func hasValidPDFHeader(data []byte) bool {
	if len(data) < 8 || !bytes.HasPrefix(data, []byte("%PDF-")) {
		return false
	}
	major := data[5]
	dot := data[6]
	minor := data[7]
	return (major == '1' || major == '2') && dot == '.' && minor >= '0' && minor <= '9'
}

func inspectPDFFile(filePath string, fileSize int64) bool {
	if fileSize < 12 {
		return false
	}
	f, err := os.Open(filePath)
	if err != nil {
		return false
	}
	defer f.Close()

	headLen := min(fileSize, pdfHeaderScanBytes)
	head := make([]byte, headLen)
	if _, err = io.ReadFull(f, head); err != nil {
		return false
	}
	if !hasValidPDFHeader(head) {
		return false
	}

	tailLen := min(fileSize, pdfTailScanBytes)
	if _, err = f.Seek(fileSize-tailLen, io.SeekStart); err != nil {
		return false
	}
	tail := make([]byte, tailLen)
	if _, err = io.ReadFull(f, tail); err != nil {
		return false
	}
	return bytes.Contains(bytes.TrimSpace(tail), []byte("%%EOF"))
}

func isValidRasterImage(data []byte, expectedMedia string) bool {
	if len(data) == 0 {
		return false
	}
	detected := strings.SplitN(http.DetectContentType(data), ";", 2)[0]
	if detected != expectedMedia {
		return false
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return false
	}
	if cfg.Width > adminMediaMaxSide || cfg.Height > adminMediaMaxSide ||
		int64(cfg.Width)*int64(cfg.Height) > adminMediaMaxPixels {
		return false
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return false
	}
	return decoded.Bounds().Dx() == cfg.Width && decoded.Bounds().Dy() == cfg.Height
}

func hasBinaryControlByte(data []byte) bool {
	for _, b := range data {
		if b == 0 || (b < 0x20 && b != '\t' && b != '\n' && b != '\r') {
			return true
		}
	}
	return false
}

func isValidSafeUTF8Text(data []byte) bool {
	if len(data) == 0 || len(data) > maxTextPreviewBytes {
		return false
	}
	if hasBinaryControlByte(data) {
		return false
	}
	return utf8.Valid(data)
}

func readBoundedFile(filePath string, maxBytes int64) ([]byte, bool) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil || int64(len(data)) > maxBytes {
		return nil, false
	}
	return data, true
}

// inspectUploadedFilePreview performs authoritative server-side magic-byte and
// structural verification before committing document_file_versions.media_type.
// Forged, corrupt, oversized, or unsafe previewable files downgrade cleanly to
// application/octet-stream so they can only be downloaded as sandboxed attachments.
func inspectUploadedFilePreview(filePath, ext string, fileSize int64) filePreviewInspection {
	norm := strings.ToLower(strings.TrimSpace(ext))
	if nonInlineWebExtensions[norm] {
		return filePreviewInspection{mediaType: "application/octet-stream", previewKind: filePreviewNone, downgraded: false}
	}
	if norm == ".pdf" {
		if inspectPDFFile(filePath, fileSize) {
			return filePreviewInspection{mediaType: "application/pdf", previewKind: filePreviewPDF, downgraded: false}
		}
		return filePreviewInspection{mediaType: "application/octet-stream", previewKind: filePreviewNone, downgraded: true}
	}
	if expectedMedia, ok := rasterPreviewMediaByExt[norm]; ok {
		if fileSize > 0 && fileSize <= maxImagePreviewBytes {
			if data, readOK := readBoundedFile(filePath, maxImagePreviewBytes); readOK && isValidRasterImage(data, expectedMedia) {
				return filePreviewInspection{mediaType: expectedMedia, previewKind: filePreviewImage, downgraded: false}
			}
		}
		return filePreviewInspection{mediaType: "application/octet-stream", previewKind: filePreviewNone, downgraded: true}
	}
	if norm == ".svg" {
		if fileSize > 0 && fileSize <= int64(transfer.MaxDrawingSvgBytes) {
			if data, readOK := readBoundedFile(filePath, int64(transfer.MaxDrawingSvgBytes)); readOK && transfer.ValidateDrawingSVG(data) == nil {
				return filePreviewInspection{mediaType: "image/svg+xml", previewKind: filePreviewImage, downgraded: false}
			}
		}
		return filePreviewInspection{mediaType: "application/octet-stream", previewKind: filePreviewNone, downgraded: true}
	}
	if textPreviewExtensions[norm] {
		if fileSize > 0 && fileSize <= maxTextPreviewBytes {
			if data, readOK := readBoundedFile(filePath, maxTextPreviewBytes); readOK && isValidSafeUTF8Text(data) {
				return filePreviewInspection{mediaType: "text/plain; charset=utf-8", previewKind: filePreviewText, downgraded: false}
			}
		}
		return filePreviewInspection{mediaType: "application/octet-stream", previewKind: filePreviewNone, downgraded: true}
	}
	return filePreviewInspection{mediaType: "application/octet-stream", previewKind: filePreviewNone, downgraded: false}
}

// deriveFilePreview derives the authoritative API previewKind and downgraded
// flag from the committed extension and verified media_type columns without
// introducing a new migration beyond 0020.
func deriveFilePreview(ext, verifiedMediaType string) (string, bool) {
	norm := strings.ToLower(strings.TrimSpace(ext))
	if nonInlineWebExtensions[norm] {
		return filePreviewNone, false
	}
	switch strings.ToLower(strings.TrimSpace(verifiedMediaType)) {
	case "application/pdf":
		if norm == ".pdf" {
			return filePreviewPDF, false
		}
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		if expected, ok := rasterPreviewMediaByExt[norm]; ok && expected == strings.ToLower(strings.TrimSpace(verifiedMediaType)) {
			return filePreviewImage, false
		}
	case "image/svg+xml":
		if norm == ".svg" {
			return filePreviewImage, false
		}
	case "text/plain; charset=utf-8":
		if textPreviewExtensions[norm] {
			return filePreviewText, false
		}
	}
	if isPreviewCandidateExtension(norm) {
		return filePreviewNone, true
	}
	return filePreviewNone, false
}

// validateInlinePreviewBytes provides defense-in-depth at read time before
// serving a file with a preview Content-Type or inline disposition.
func validateInlinePreviewBytes(ext, verifiedMediaType string, data []byte, prefixOnly bool) bool {
	kind, _ := deriveFilePreview(ext, verifiedMediaType)
	if kind == filePreviewNone {
		return false
	}
	mt := strings.ToLower(strings.TrimSpace(verifiedMediaType))
	switch kind {
	case filePreviewPDF:
		return hasValidPDFHeader(data)
	case filePreviewImage:
		if mt == "image/svg+xml" {
			if prefixOnly {
				return false
			}
			return transfer.ValidateDrawingSVG(data) == nil
		}
		detected := strings.SplitN(http.DetectContentType(data), ";", 2)[0]
		if detected != mt {
			return false
		}
		if prefixOnly {
			return true
		}
		return isValidRasterImage(data, mt)
	case filePreviewText:
		if prefixOnly {
			return !hasBinaryControlByte(data)
		}
		return isValidSafeUTF8Text(data)
	default:
		return false
	}
}

func fileDispositionHeader(mode, filename string) string {
	base := fileAttachmentDisposition(filename)
	if mode == "inline" {
		return "inline" + strings.TrimPrefix(base, "attachment")
	}
	return base
}

func filePreviewResponseHeaders(filename, ext, verifiedMediaType, etag string, requestInline bool) map[string]string {
	norm := strings.ToLower(strings.TrimSpace(ext))
	kind, _ := deriveFilePreview(norm, verifiedMediaType)
	if !requestInline || kind == filePreviewNone {
		return fileSecurityHeaders(filename, etag)
	}
	dispositionMode := "inline"
	if forceAttachmentExtensions[norm] {
		dispositionMode = "attachment"
	}
	return map[string]string{
		"Content-Type":            verifiedMediaType,
		"Cache-Control":           "no-store",
		"ETag":                    etag,
		"Content-Disposition":     fileDispositionHeader(dispositionMode, filename),
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "sandbox",
	}
}
