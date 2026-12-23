// Package nativepkg implements the pure-Go streaming encoder, decoder,
// integrity/safety verifier, KDoc reference remapper, and slug disambiguator
// for DocFabric native lossless packages (.dfpkg V1).
package nativepkg

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
)

// Format and security constants aligned with ADR-078, ADR-082, and
// docs/design/native-lossless-package-spec.md §2.
const (
	FormatName                = "docfabric.package"
	FormatVersionV1           = 1
	FormatVersionV2           = 2
	SupportedFormatVersion    = 1
	MaxSupportedFormatVersion = 2
	SupportedKDocVersion      = 1

	MIMEType      = "application/vnd.docfabric.package+zip"
	FileExtension = ".dfpkg"

	DefaultMaxExpansionRatio     = 20
	DefaultMaxFiles              = 80000
	DefaultMaxDocuments          = 10000
	DefaultMaxTreeDepth          = transfer.MaxSpaceTreeDepth
	DefaultMaxAssetBytes         = int64(8 << 20)
	DefaultMaxFileBytes          = int64(100 << 20)
	DefaultMaxKDocJSONBytes      = int64(20 << 20)
	DefaultMaxDrawingSchemaBytes = int64(4 << 20)
	DefaultMaxDrawingSVGBytes    = int64(4 << 20)
	DefaultMaxDrawingPNGBytes    = int64(8 << 20)
	DefaultMaxMetadataBytes      = int64(20 << 20)
)

// ErrorCode maps package rejection reasons to OpenAPI ImportBlockingCode values.
type ErrorCode string

const (
	ErrCodeIntegrityFailed    ErrorCode = "PACKAGE_INTEGRITY_FAILED"
	ErrCodeInvalidStructure   ErrorCode = "INVALID_PACKAGE_STRUCTURE"
	ErrCodeUnsupportedVersion ErrorCode = "UNSUPPORTED_PACKAGE_VERSION"
	ErrCodeTransferLimit      ErrorCode = "TRANSFER_LIMIT_EXCEEDED"
	ErrCodeAssetTooLarge      ErrorCode = "ASSET_TOO_LARGE"
	ErrCodeValidationFailed   ErrorCode = "VALIDATION_FAILED"
)

// Sentinel errors returned by nativepkg (wrapped inside *PackageError).
var (
	ErrIntegrityFailed    = errors.New("nativepkg: package integrity check failed")
	ErrInvalidStructure   = errors.New("nativepkg: invalid package structure")
	ErrUnsupportedVersion = errors.New("nativepkg: unsupported package version")
	ErrLimitExceeded      = errors.New("nativepkg: transfer limit exceeded")
	ErrAssetTooLarge      = errors.New("nativepkg: asset exceeds size limit")
	ErrValidationFailed   = errors.New("nativepkg: validation failed")
)

// PackageError provides structured diagnostic metadata alongside sentinel matching.
type PackageError struct {
	Code     ErrorCode
	Sentinel error
	Path     string
	Message  string
	Cause    error
	Issues   []kdoc.Issue
}

func (e *PackageError) Error() string {
	if e == nil {
		return ""
	}
	var b strings.Builder
	b.WriteString(string(e.Code))
	if e.Path != "" {
		b.WriteString(" (")
		b.WriteString(e.Path)
		b.WriteString(")")
	}
	if e.Message != "" {
		b.WriteString(": ")
		b.WriteString(e.Message)
	}
	if e.Cause != nil {
		b.WriteString(": ")
		b.WriteString(e.Cause.Error())
	}
	return b.String()
}

func (e *PackageError) Unwrap() []error {
	if e == nil {
		return nil
	}
	var errs []error
	if e.Sentinel != nil {
		errs = append(errs, e.Sentinel)
	}
	if e.Cause != nil {
		errs = append(errs, e.Cause)
	}
	return errs
}

func newPackageError(code ErrorCode, sentinel error, path, message string, cause error, issues ...kdoc.Issue) error {
	return &PackageError{
		Code:     code,
		Sentinel: sentinel,
		Path:     path,
		Message:  message,
		Cause:    cause,
		Issues:   issues,
	}
}

// PackageKind identifies the top-level granularity of a .dfpkg archive.
type PackageKind string

const (
	KindSpace    PackageKind = "space"
	KindDocument PackageKind = "document"
)

// PackageScope identifies the exported subtree scope.
type PackageScope string

const (
	ScopeFull     PackageScope = "full"
	ScopeSubtree  PackageScope = "subtree"
	ScopeDocument PackageScope = "document"
)

// ContentMode identifies whether working copies or approved revisions were packaged.
type ContentMode string

const (
	ContentModeWorkingCopy ContentMode = "working_copy"
	ContentModeApproved    ContentMode = "approved"
)

// SpaceNodeKind distinguishes folder and document tree nodes in space.json.
type SpaceNodeKind string

const (
	NodeKindFolder   SpaceNodeKind = "folder"
	NodeKindDocument SpaceNodeKind = "document"
)

// DocumentKind identifies the document type carried in a .dfpkg V1/V2 archive.
type DocumentKind string

const (
	DocumentKindKDoc  DocumentKind = "kdoc"
	DocumentKindFile  DocumentKind = "file"
	DocumentKindBoard DocumentKind = "board"
)

// TemplateMeta is the optional forward-compatible manifest.templateMeta
// object attached when a .dfpkg document package represents a document
// template (ADR-079 D1; ADR-078 D8 keeps formatVersion at 1).
type TemplateMeta struct {
	Name         string `json:"name"`
	Description  string `json:"description"`
	Category     string `json:"category"`
	TitlePattern string `json:"titlePattern"`
}

// Manifest models manifest.json in .dfpkg V1.
type Manifest struct {
	Format            string         `json:"format"`
	FormatVersion     int            `json:"formatVersion"`
	Kind              PackageKind    `json:"kind"`
	Scope             PackageScope   `json:"scope"`
	KDocSchemaVersion int            `json:"kdocSchemaVersion"`
	ExportedAt        string         `json:"exportedAt"`
	ContentMode       ContentMode    `json:"contentMode"`
	Locales           []string       `json:"locales"`
	Source            ManifestSource `json:"source"`
	Stats             ManifestStats  `json:"stats"`
	Files             []FileEntry    `json:"files"`
	TemplateMeta      *TemplateMeta  `json:"templateMeta,omitempty"`
}

// ManifestSource records optional source environment provenance identifiers.
type ManifestSource struct {
	OrganizationID *string `json:"organizationId,omitempty"`
	ProjectID      *string `json:"projectId,omitempty"`
	SpaceID        *string `json:"spaceId,omitempty"`
	RootNodeID     *string `json:"rootNodeId,omitempty"`
	RootDocumentID *string `json:"rootDocumentId,omitempty"`
}

// ManifestStats records exact entity and blob counts in the package.
type ManifestStats struct {
	DocumentCount          int `json:"documentCount"`
	VariantCount           int `json:"variantCount"`
	FolderCount            int `json:"folderCount"`
	AssetCount             int `json:"assetCount"`
	DrawingCount           int `json:"drawingCount"`
	SnippetCount           int `json:"snippetCount"`
	BlobCount              int `json:"blobCount"`
	SkippedUnapprovedCount int `json:"skippedUnapprovedCount"`
	FileCount              int `json:"fileCount,omitempty"`
	BoardCount             int `json:"boardCount,omitempty"`
}

// FileEntry records the SHA-256 and byte length of every archive member except manifest.json.
type FileEntry struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Bytes  int64  `json:"bytes"`
}

// SpaceSnapshot models space.json for kind="space" packages.
type SpaceSnapshot struct {
	Space SpaceMetadata `json:"space"`
	Nodes []SpaceNode   `json:"nodes"`
}

// SpaceMetadata models the space object inside space.json.
// DefaultLocale and Description are required by space.schema.json (DefaultLocale may be null).
type SpaceMetadata struct {
	OriginalID        string  `json:"originalId"`
	Name              string  `json:"name"`
	Slug              string  `json:"slug"`
	Description       string  `json:"description"`
	DefaultAudience   string  `json:"defaultAudience"`
	DefaultLocale     *string `json:"defaultLocale"`
	CoverImageAssetID *string `json:"coverImageAssetId,omitempty"`
	OwnerUserID       *string `json:"ownerUserId,omitempty"`
	OwnerTeamID       *string `json:"ownerTeamId,omitempty"`
}

// SpaceNode models one pre-order node inside space.json.
// ParentOriginalID is required by space.schema.json and may be null for root nodes.
type SpaceNode struct {
	OriginalID       string            `json:"originalId"`
	Kind             SpaceNodeKind     `json:"kind"`
	DocumentKind     DocumentKind      `json:"documentKind,omitempty"`
	ParentOriginalID *string           `json:"parentOriginalId"`
	Position         int               `json:"position"`
	Name             *string           `json:"name,omitempty"`
	Slug             *string           `json:"slug,omitempty"`
	Labels           map[string]string `json:"labels,omitempty"`
	DocumentID       *string           `json:"documentId,omitempty"`
}

// DocumentMetadata models documents/<docId>/document.json.
type DocumentMetadata struct {
	OriginalID     string       `json:"originalId"`
	DocumentKind   DocumentKind `json:"documentKind,omitempty"`
	Description    string       `json:"description,omitempty"`
	Slug           *string      `json:"slug,omitempty"`
	ReviewDate     *string      `json:"reviewDate,omitempty"`
	ExpirationDate *string      `json:"expirationDate,omitempty"`
	OwnerUserID    *string      `json:"ownerUserId,omitempty"`
	CreatedAt      *string      `json:"createdAt,omitempty"`
	UpdatedAt      *string      `json:"updatedAt,omitempty"`
}

// EffectiveKind returns the normalized DocumentKind (defaulting omitted to kdoc).
func (d DocumentMetadata) EffectiveKind() DocumentKind {
	if d.DocumentKind == "" {
		return DocumentKindKDoc
	}
	return d.DocumentKind
}

// FileDocumentEntry models one item in resources/files.json (.dfpkg V2).
type FileDocumentEntry struct {
	DocumentID        string      `json:"documentId"`
	Title             string      `json:"title"`
	OriginalFilename  string      `json:"originalFilename"`
	Extension         string      `json:"extension"`
	DeclaredMediaType string      `json:"declaredMediaType"`
	MediaType         string      `json:"mediaType"`
	ByteSize          int64       `json:"byteSize"`
	SHA256            string      `json:"sha256"`
	Note              *string     `json:"note,omitempty"`
	BlobPath          string      `json:"blobPath"`
	SourceState       ContentMode `json:"sourceState"`
	SourceVersion     int         `json:"sourceVersion"`
}

// BoardDocumentEntry models one item in resources/boards.json (.dfpkg V2).
type BoardDocumentEntry struct {
	DocumentID     string      `json:"documentId"`
	Title          string      `json:"title"`
	SourceState    ContentMode `json:"sourceState"`
	SourceVersion  *int        `json:"sourceVersion,omitempty"`
	Note           *string     `json:"note,omitempty"`
	WidthPx        int         `json:"widthPx"`
	HeightPx       int         `json:"heightPx"`
	ExtractedText  *string     `json:"extractedText,omitempty"`
	SchemaSHA256   string      `json:"schemaSha256"`
	SchemaBytes    int64       `json:"schemaBytes"`
	SchemaBlobPath string      `json:"schemaBlobPath"`
	SVGSHA256      string      `json:"svgSha256"`
	SVGBytes       int64       `json:"svgBytes"`
	SVGBlobPath    string      `json:"svgBlobPath"`
	PNGSHA256      *string     `json:"pngSha256,omitempty"`
	PNGBytes       *int64      `json:"pngBytes,omitempty"`
	PNGBlobPath    *string     `json:"pngBlobPath,omitempty"`
}

// Variant models documents/<docId>/variants/<locale>.json.
type Variant struct {
	Locale           string         `json:"locale"`
	Title            string         `json:"title"`
	Audience         string         `json:"audience"`
	SourceState      ContentMode    `json:"sourceState"`
	SourceRevisionNo *int           `json:"sourceRevisionNo,omitempty"`
	Body             map[string]any `json:"body"`
}

// DocumentBundle groups one document's metadata and all packaged locale variants.
type DocumentBundle struct {
	Document DocumentMetadata
	Variants []Variant
}

// AssetEntry models one item in resources/assets.json.
type AssetEntry struct {
	OriginalID     string  `json:"originalId"`
	Name           string  `json:"name"`
	MediaType      string  `json:"mediaType"`
	ByteSize       int64   `json:"byteSize"`
	SHA256         string  `json:"sha256"`
	DefaultAltText *string `json:"defaultAltText,omitempty"`
	FolderName     *string `json:"folderName,omitempty"`
	BlobPath       string  `json:"blobPath"`
}

// DrawingEntry models one item in resources/drawings.json.
type DrawingEntry struct {
	OriginalID     string  `json:"originalId"`
	Version        int     `json:"version"`
	Title          string  `json:"title"`
	WidthPx        int     `json:"widthPx"`
	HeightPx       int     `json:"heightPx"`
	ExtractedText  *string `json:"extractedText,omitempty"`
	SchemaSHA256   string  `json:"schemaSha256"`
	SchemaBytes    int64   `json:"schemaBytes"`
	SchemaBlobPath string  `json:"schemaBlobPath"`
	SVGSHA256      string  `json:"svgSha256"`
	SVGBytes       int64   `json:"svgBytes"`
	SVGBlobPath    string  `json:"svgBlobPath"`
	PNGSHA256      *string `json:"pngSha256,omitempty"`
	PNGBytes       *int64  `json:"pngBytes,omitempty"`
	PNGBlobPath    *string `json:"pngBlobPath,omitempty"`
}

// SnippetEntry models one item in resources/snippets.json.
type SnippetEntry struct {
	OriginalID string           `json:"originalId"`
	Name       string           `json:"name"`
	Revision   int              `json:"revision"`
	Variants   []SnippetVariant `json:"variants"`
}

// SnippetVariant models one localized body inside SnippetEntry.
type SnippetVariant struct {
	Locale     string         `json:"locale"`
	BodySHA256 string         `json:"bodySha256"`
	Body       map[string]any `json:"body"`
}

// BlobRef describes a content-addressed blob stored in blobs/<sha256>.
type BlobRef struct {
	SHA256 string
	Bytes  int64
	Path   string
}

var (
	sha256HexPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	safeSegmentRegexp = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
	idPattern         = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
	localePattern     = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)
)

// CanonicalJSONSHA256 computes a deterministic lowercase hex SHA-256 over the
// canonical encoding/json serialization of value.
func CanonicalJSONSHA256(value any) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", fmt.Errorf("nativepkg: marshal canonical json: %w", err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}
