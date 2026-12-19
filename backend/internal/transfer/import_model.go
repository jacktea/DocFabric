package transfer

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/oapi-codegen/nullable"
	_ "golang.org/x/image/webp"
)

const (
	// MaxSpaceTreeDepth mirrors backend/internal/core.maxSpaceTreeDepth.
	MaxSpaceTreeDepth = 10
	// MaxImportTitleRunes bounds suggestedTitle / ImportTreeNode.title length.
	MaxImportTitleRunes = 200
	// MaxImportWarningMessageRunes matches OpenAPI ImportWarning.message maxLength.
	MaxImportWarningMessageRunes = 500
	// MaxImportWarningPathRunes matches OpenAPI ImportWarning.path maxLength.
	MaxImportWarningPathRunes = 1024
	// MaxImportWarnings matches OpenAPI ImportWarningList maxItems.
	MaxImportWarnings = 1000
	// MaxImportImages matches OpenAPI images[] maxItems.
	MaxImportImages = 2000
)

var (
	kdocIDPattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	kdocHex6Pattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	kdocLangPattern = regexp.MustCompile(`^[A-Za-z0-9_+.#-]{1,64}$`)
	// kdocLinkHrefPattern mirrors packages/kdoc-schema/schema.json link.attrs.href.
	kdocLinkHrefPattern = regexp.MustCompile(`^(?:https?://[^ \t\n\x0b\f\r\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}<>"\\]+|mailto:[^ \t\n\x0b\f\r\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}<>"\\]+|#[A-Za-z0-9][A-Za-z0-9_-]{0,127})$`)
)

// SupportedImportImageMediaTypes lists image MIME types accepted by DocFabric Asset uploads.
var SupportedImportImageMediaTypes = map[string]bool{
	"image/png":     true,
	"image/jpeg":    true,
	"image/webp":    true,
	"image/gif":     true,
	"image/svg+xml": true,
}

// BlockIDAllocator allocates whole-document unique, KDoc-valid block IDs and
// unique documentLink occurrence IDs.
type BlockIDAllocator struct {
	blockSeq int
	occSeq   int
	used     map[string]bool
}

// NewBlockIDAllocator creates an empty ID allocator.
func NewBlockIDAllocator() *BlockIDAllocator {
	return &BlockIDAllocator{used: make(map[string]bool)}
}

// NewBlockIDAllocatorWithUsed creates an ID allocator pre-seeded with IDs that
// must not be re-issued.
func NewBlockIDAllocatorWithUsed(used map[string]bool) *BlockIDAllocator {
	copied := make(map[string]bool, len(used))
	for id, taken := range used {
		if taken {
			copied[id] = true
		}
	}
	return &BlockIDAllocator{used: copied}
}

// NextBlockID returns a unique KDoc block ID.
func (a *BlockIDAllocator) NextBlockID() string {
	if a.used == nil {
		a.used = make(map[string]bool)
	}
	for {
		a.blockSeq++
		cand := "b_imp_" + strconv.Itoa(a.blockSeq)
		if !a.used[cand] {
			a.used[cand] = true
			return cand
		}
	}
}

// NextOccurrenceID returns a unique KDoc documentLink occurrenceId.
func (a *BlockIDAllocator) NextOccurrenceID() string {
	if a.used == nil {
		a.used = make(map[string]bool)
	}
	for {
		a.occSeq++
		cand := "occ_imp_" + strconv.Itoa(a.occSeq)
		if !a.used[cand] {
			a.used[cand] = true
			return cand
		}
	}
}

// DeterministicPlaceholderAssetID generates a stable, preview-only KDoc ID for
// an imported image reference so body image.attrs.assetId matches ImportImageRef.
func DeterministicPlaceholderAssetID(kind coreapi.ImportImageKind, sourceRef string) string {
	sum := sha256.Sum256([]byte(string(kind) + ":" + sourceRef))
	return "imp_img_" + hex.EncodeToString(sum[:10])
}

// DeterministicPlaceholderDrawingID generates a stable placeholder KDoc ID for
// a paired drawing resource inside a Markdown ZIP archive.
func DeterministicPlaceholderDrawingID(sourceSvgPath string) string {
	sum := sha256.Sum256([]byte("drawing:" + sourceSvgPath))
	return "imp_drw_" + hex.EncodeToString(sum[:10])
}

// DeterministicDocPlaceholderID generates a stable placeholder documentId for
// two-phase ZIP link resolution.
func DeterministicDocPlaceholderID(entryPath string, seq int) string {
	sum := sha256.Sum256([]byte(entryPath))
	return "imp_doc_" + strconv.Itoa(seq) + "_" + hex.EncodeToString(sum[:6])
}

// SHA256Hex returns lowercase 64-char hex SHA-256 of data.
func SHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// IsValidKDocID checks KDoc id lexical compliance.
func IsValidKDocID(id string) bool {
	return kdocIDPattern.MatchString(id)
}

// IsValidKDocHex6 checks 6-digit hex color syntax.
func IsValidKDocHex6(s string) bool {
	return kdocHex6Pattern.MatchString(s)
}

// IsValidKDocCodeLanguage checks codeBlock language syntax.
func IsValidKDocCodeLanguage(lang string) bool {
	return kdocLangPattern.MatchString(lang)
}

// IsSafeKDocLinkHref checks whether href satisfies KDoc V1 link.attrs.href pattern.
func IsSafeKDocLinkHref(href string) bool {
	return kdocLinkHrefPattern.MatchString(href)
}

// IsValidTreeNodePath validates an ImportTreeNode.path against OpenAPI's rules
// (non-empty, <= 1024 chars, no leading slash, no '.' or '..' segments, no control chars).
func IsValidTreeNodePath(p string) bool {
	if p == "" || utf8.RuneCountInString(p) > 1024 || strings.HasPrefix(p, "/") {
		return false
	}
	for _, r := range p {
		if r < 0x20 {
			return false
		}
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "." || seg == ".." || seg == "" {
			return false
		}
	}
	return true
}

// NormalizeKDocArrays rewrites every nil []any inside an emitted KDoc body to a
// non-nil empty slice. The schema requires arrays for `content`, `marks` and
// the table parts, and a nil Go slice serializes as JSON `null` on the next
// round trip: a real Word file with an empty heading (or an empty paragraph or
// list item from any parser) used to fail commit-time json→schema validation
// with `content: must be array` even though the in-memory document validated.
func NormalizeKDocArrays(body map[string]any) {
	normalizeKDocValue(body)
}

func normalizeKDocValue(value any) {
	switch typed := value.(type) {
	case map[string]any:
		for key, child := range typed {
			list, isList := child.([]any)
			if !isList {
				normalizeKDocValue(child)
				continue
			}
			if list == nil {
				typed[key] = []any{}
				continue
			}
			for _, item := range list {
				normalizeKDocValue(item)
			}
		}
	case []any:
		for _, item := range typed {
			normalizeKDocValue(item)
		}
	}
}

// ValidateKDocBody runs formal KDoc V1 schema + duplicate block ID + documentLink
// occurrence + documentRef integrity checks on a KDoc document map.
func ValidateKDocBody(body map[string]any) error {
	if body == nil {
		return fmt.Errorf("%w: nil body", ErrInvalidKDoc)
	}
	verdict, issues := formalValidator.Validate(body)
	if verdict != kdoc.VerdictValid {
		if len(issues) > 0 {
			return fmt.Errorf("%w: %s (%s: %s)", ErrInvalidKDoc, issues[0].Path, issues[0].Code, issues[0].Message)
		}
		return ErrInvalidKDoc
	}
	return nil
}

// ToCoreAPIKDoc converts a validated map[string]any KDoc document into coreapi.KDoc.
func ToCoreAPIKDoc(body map[string]any) (coreapi.KDoc, error) {
	var out coreapi.KDoc
	if err := ValidateKDocBody(body); err != nil {
		return out, err
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, err
	}
	return out, nil
}

// NewImportWarning constructs a schema-compliant ImportWarning.
func NewImportWarning(code coreapi.ImportWarningCode, message, entryPath string) coreapi.ImportWarning {
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = string(code)
	}
	if utf8.RuneCountInString(msg) > MaxImportWarningMessageRunes {
		msg = truncateRunes(msg, MaxImportWarningMessageRunes)
	}
	p := nullable.NewNullNullable[string]()
	trimmedPath := strings.TrimSpace(entryPath)
	if trimmedPath != "" {
		if utf8.RuneCountInString(trimmedPath) > MaxImportWarningPathRunes {
			trimmedPath = truncateRunes(trimmedPath, MaxImportWarningPathRunes)
		}
		p = nullable.NewNullableWithValue(trimmedPath)
	}
	return coreapi.ImportWarning{
		Code:    code,
		Message: msg,
		Path:    p,
	}
}

// NewImportBlockingError constructs a schema-compliant ImportBlockingError.
func NewImportBlockingError(code coreapi.ImportBlockingCode, message, entryPath string) coreapi.ImportBlockingError {
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = string(code)
	}
	if utf8.RuneCountInString(msg) > MaxImportWarningMessageRunes {
		msg = truncateRunes(msg, MaxImportWarningMessageRunes)
	}
	p := nullable.NewNullNullable[string]()
	trimmedPath := strings.TrimSpace(entryPath)
	if trimmedPath != "" {
		if utf8.RuneCountInString(trimmedPath) > MaxImportWarningPathRunes {
			trimmedPath = truncateRunes(trimmedPath, MaxImportWarningPathRunes)
		}
		p = nullable.NewNullableWithValue(trimmedPath)
	}
	return coreapi.ImportBlockingError{
		Code:    code,
		Message: msg,
		Path:    p,
	}
}

// TitleFromFilename derives a non-empty suggestedTitle from a filename stem.
func TitleFromFilename(filename string) string {
	base := path.Base(strings.ReplaceAll(strings.TrimSpace(filename), "\\", "/"))
	if base == "" || base == "." || base == "/" {
		return "Untitled Document"
	}
	ext := path.Ext(base)
	stem := strings.TrimSpace(strings.TrimSuffix(base, ext))
	if stem == "" {
		stem = base
	}
	return ClampTitle(stem, "Untitled Document")
}

// ClampTitle normalizes whitespace and caps title to MaxImportTitleRunes.
func ClampTitle(raw, fallback string) string {
	clean := strings.Join(strings.Fields(strings.TrimSpace(raw)), " ")
	if clean == "" {
		clean = strings.TrimSpace(fallback)
	}
	if clean == "" {
		clean = "Untitled Document"
	}
	if utf8.RuneCountInString(clean) > MaxImportTitleRunes {
		clean = strings.TrimSpace(truncateRunes(clean, MaxImportTitleRunes))
	}
	if clean == "" {
		return "Untitled Document"
	}
	return clean
}

// SniffImportImageMediaType detects supported image formats from raw bytes and
// filename extension, returning the normalized lowercase MIME type or empty string.
func SniffImportImageMediaType(data []byte, filename string) (string, bool) {
	if len(data) == 0 {
		return "", false
	}
	ext := strings.ToLower(path.Ext(strings.TrimSpace(filename)))
	// Check SVG carefully before http.DetectContentType (which returns text/plain or text/xml).
	if ext == ".svg" || looksLikeSVG(data) {
		if looksLikeSVG(data) {
			return "image/svg+xml", true
		}
		return "", false
	}

	if _, format, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
		switch strings.ToLower(format) {
		case "png":
			return "image/png", true
		case "jpeg", "jpg":
			return "image/jpeg", true
		case "gif":
			return "image/gif", true
		case "webp":
			return "image/webp", true
		}
	}

	detected := strings.ToLower(http.DetectContentType(data))
	if idx := strings.IndexByte(detected, ';'); idx >= 0 {
		detected = strings.TrimSpace(detected[:idx])
	}
	if SupportedImportImageMediaTypes[detected] {
		return detected, true
	}
	return "", false
}

func looksLikeSVG(data []byte) bool {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return false
	}
	sample := trimmed
	if len(sample) > 1024 {
		sample = sample[:1024]
	}
	lower := strings.ToLower(string(sample))
	if strings.Contains(lower, "<script") {
		// Reject SVG with embedded <script> tags? Allow sniffing here; SVG sanitization is handled at asset ingestion,
		// or only treat <svg as SVG.
		return strings.Contains(lower, "<svg")
	}
	return strings.HasPrefix(lower, "<svg") || (strings.HasPrefix(lower, "<?xml") && strings.Contains(lower, "<svg"))
}
