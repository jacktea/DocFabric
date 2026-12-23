package transfer

import "time"

// Optional models a three-state field (unspecified, explicit null, or value)
// without depending on OpenAPI DTO nullable wrappers.
type Optional[T any] struct {
	Value     T
	Valid     bool
	Specified bool
}

// OptionalValue returns a specified non-null Optional holding v.
func OptionalValue[T any](v T) Optional[T] {
	return Optional[T]{Value: v, Valid: true, Specified: true}
}

// OptionalNull returns a specified null Optional.
func OptionalNull[T any]() Optional[T] {
	return Optional[T]{Specified: true}
}

// IsSpecified reports whether the caller explicitly supplied the field.
func (o Optional[T]) IsSpecified() bool { return o.Specified }

// IsNull reports whether the field was explicitly set to null.
func (o Optional[T]) IsNull() bool { return o.Specified && !o.Valid }

// HasValue reports whether the field holds a non-null value.
func (o Optional[T]) HasValue() bool { return o.Specified && o.Valid }

// Get returns the held value and whether it is present and non-null.
func (o Optional[T]) Get() (T, bool) {
	if o.Specified && o.Valid {
		return o.Value, true
	}
	var zero T
	return zero, false
}

// ExportWarningCode enumerates structured export degradation reasons.
type ExportWarningCode string

const (
	ExportWarningAttachmentMetadataOnly    ExportWarningCode = "attachment_metadata_only"
	ExportWarningDocumentRefUnavailable    ExportWarningCode = "document_ref_unavailable"
	ExportWarningFilenameNormalized        ExportWarningCode = "filename_normalized"
	ExportWarningImageUnavailable          ExportWarningCode = "image_unavailable"
	ExportWarningLinkTargetOutsideScope    ExportWarningCode = "link_target_outside_scope"
	ExportWarningMathDegraded              ExportWarningCode = "math_degraded"
	ExportWarningMermaidDegraded           ExportWarningCode = "mermaid_degraded"
	ExportWarningMissingLocale             ExportWarningCode = "missing_locale"
	ExportWarningNoApprovedRevision        ExportWarningCode = "no_approved_revision"
	ExportWarningNonKdocSkipped            ExportWarningCode = "non_kdoc_skipped"
	ExportWarningRenderBlockDegraded       ExportWarningCode = "render_block_degraded"
	ExportWarningRenderDocumentDegraded    ExportWarningCode = "render_document_degraded"
	ExportWarningSnippetUnavailable        ExportWarningCode = "snippet_unavailable"
	ExportWarningTableMergedCellsFlattened ExportWarningCode = "table_merged_cells_flattened"
)

// ExportWarning records one structured export warning and its affected documents.
type ExportWarning struct {
	Code        ExportWarningCode
	Message     string
	DocumentIDs []string
}

// ImportWarningCode enumerates structured import degradation reasons.
type ImportWarningCode string

const (
	ImportWarningCommentRemoved                ImportWarningCode = "comment_removed"
	ImportWarningDanglingDocumentLinkFlattened ImportWarningCode = "dangling_document_link_flattened"
	ImportWarningEmptyFolderSkipped            ImportWarningCode = "empty_folder_skipped"
	ImportWarningExternalImageFetchFailed      ImportWarningCode = "external_image_fetch_failed"
	ImportWarningExternalImageSkipped          ImportWarningCode = "external_image_skipped"
	ImportWarningFrontMatterRemoved            ImportWarningCode = "front_matter_removed"
	ImportWarningHTMLStripped                  ImportWarningCode = "html_stripped"
	ImportWarningHeaderFooterIgnored           ImportWarningCode = "header_footer_ignored"
	ImportWarningImageDeduplicated             ImportWarningCode = "image_deduplicated"
	ImportWarningImageUnavailable              ImportWarningCode = "image_unavailable"
	ImportWarningLinkTargetOutsideArchive      ImportWarningCode = "link_target_outside_archive"
	ImportWarningLinkTargetUnresolved          ImportWarningCode = "link_target_unresolved"
	ImportWarningMacroIgnored                  ImportWarningCode = "macro_ignored"
	ImportWarningMathDegraded                  ImportWarningCode = "math_degraded"
	ImportWarningPathNormalized                ImportWarningCode = "path_normalized"
	ImportWarningSlugDisambiguated             ImportWarningCode = "slug_disambiguated"
	ImportWarningSnippetInlineExpanded         ImportWarningCode = "snippet_inline_expanded"
	ImportWarningStyleIgnored                  ImportWarningCode = "style_ignored"
	ImportWarningSystemFileIgnored             ImportWarningCode = "system_file_ignored"
	ImportWarningTableMergedCellsFlattened     ImportWarningCode = "table_merged_cells_flattened"
	ImportWarningTextBoxFlattened              ImportWarningCode = "text_box_flattened"
	ImportWarningTrackedChangesFlattened       ImportWarningCode = "tracked_changes_flattened"
	ImportWarningUnresolvedApiRef              ImportWarningCode = "unresolved_api_ref"
	ImportWarningUnresolvedDocumentRef         ImportWarningCode = "unresolved_document_ref"
	ImportWarningUnresolvedMention             ImportWarningCode = "unresolved_mention"
	ImportWarningUnresolvedOwnerCleared        ImportWarningCode = "unresolved_owner_cleared"
)

// ImportWarning records one structured import warning. Empty Path denotes a
// package-wide warning.
type ImportWarning struct {
	Code    ImportWarningCode
	Message string
	Path    string
}

// ImportBlockingCode enumerates blocking import refusal codes.
type ImportBlockingCode string

const (
	ImportBlockingCodeImportArchiveUnsafe             ImportBlockingCode = "IMPORT_ARCHIVE_UNSAFE"
	ImportBlockingCodeImportInvalidPackageKind        ImportBlockingCode = "INVALID_PACKAGE_KIND"
	ImportBlockingCodeImportInvalidPackageStructure   ImportBlockingCode = "INVALID_PACKAGE_STRUCTURE"
	ImportBlockingCodeImportPackageIntegrityFailed    ImportBlockingCode = "PACKAGE_INTEGRITY_FAILED"
	ImportBlockingCodeImportPayloadTooLarge           ImportBlockingCode = "IMPORT_PAYLOAD_TOO_LARGE"
	ImportBlockingCodeImportPreviewExpired            ImportBlockingCode = "IMPORT_PREVIEW_EXPIRED"
	ImportBlockingCodeImportSnippetApprovalForbidden  ImportBlockingCode = "SNIPPET_APPROVAL_FORBIDDEN"
	ImportBlockingCodeImportTransferLimitExceeded     ImportBlockingCode = "TRANSFER_LIMIT_EXCEEDED"
	ImportBlockingCodeImportTreeDepthExceeded         ImportBlockingCode = "IMPORT_TREE_DEPTH_EXCEEDED"
	ImportBlockingCodeImportUnsupportedFormat         ImportBlockingCode = "IMPORT_UNSUPPORTED_FORMAT"
	ImportBlockingCodeImportUnsupportedPackageVersion ImportBlockingCode = "UNSUPPORTED_PACKAGE_VERSION"
)

// ImportBlockingError records one blocking import refusal. Empty Path denotes
// a package-wide error.
type ImportBlockingError struct {
	Code    ImportBlockingCode
	Message string
	Path    string
}

// ImportImageKind identifies where an imported image reference originated.
type ImportImageKind string

const (
	ImportImageKindEmbedded ImportImageKind = "embedded"
	ImportImageKindExternal ImportImageKind = "external"
	ImportImageKindLocal    ImportImageKind = "local"
)

// ImportImageRef holds one discovered image reference inside an imported body.
type ImportImageRef struct {
	Kind               ImportImageKind
	SourceRef          string
	PlaceholderAssetID string
	AltText            string
	MediaType          string
	ByteSize           *int
	ResolvedAssetID    string
}

// ImportLinkStats summarizes same-archive link resolution outcomes.
type ImportLinkStats struct {
	External      int
	RelativeTotal int
	Resolved      int
	Unresolved    int
}

// ImportArchiveState indicates whether an imported archive can be committed.
type ImportArchiveState string

const (
	ImportArchiveStateReady   ImportArchiveState = "ready"
	ImportArchiveStateBlocked ImportArchiveState = "blocked"
)

// ImportTreeNode represents one folder or document entry in an archive preview tree.
type ImportTreeNode struct {
	Path            string
	Kind            NodeKind
	Title           string
	Depth           int
	DirectoryFolded bool
	EntryPath       string
	DocumentCount   int
	ByteSize        int
	Children        []ImportTreeNode
}

// ArchiveImportPreview is the domain-level summary of a parsed archive import.
type ArchiveImportPreview struct {
	State          ImportArchiveState
	Mode           string
	Format         string
	PreviewJobID   *string
	ExpiresAt      *time.Time
	DocumentCount  int
	FolderCount    int
	ImageCount     int
	ByteSize       int
	SourceSHA256   string
	LinkStats      ImportLinkStats
	Tree           []ImportTreeNode
	Warnings       []ImportWarning
	BlockingErrors []ImportBlockingError
}

// CoverImageMode controls how cover hero imagery is resolved during export.
type CoverImageMode string

const (
	CoverImageModeCustom  CoverImageMode = "custom"
	CoverImageModeInherit CoverImageMode = "inherit"
	CoverImageModeNone    CoverImageMode = "none"
)

// PDFTemplate identifies a built-in Typst PDF template preset.
type PDFTemplate string

const (
	PDFTemplateCompactPrint      PDFTemplate = "compact_print"
	PDFTemplateExecutiveReport   PDFTemplate = "executive_report"
	PDFTemplateTechnicalHandbook PDFTemplate = "technical_handbook"
)

// Valid reports whether t is a recognized built-in PDF template preset.
func (t PDFTemplate) Valid() bool {
	switch t {
	case PDFTemplateCompactPrint, PDFTemplateExecutiveReport, PDFTemplateTechnicalHandbook:
		return true
	default:
		return false
	}
}

// PDFPaperSize identifies a paper size preset for Typst PDF export.
type PDFPaperSize string

const (
	PDFPaperSizeA4     PDFPaperSize = "A4"
	PDFPaperSizeLetter PDFPaperSize = "Letter"
)

// PDFOptions holds presentation overrides for Typst PDF export.
type PDFOptions struct {
	AccentColor          Optional[string]
	CoverFooterText      Optional[string]
	CoverImageAssetID    Optional[string]
	CoverImageMode       *CoverImageMode
	CoverLogoAssetID     Optional[string]
	CoverSubtitle        Optional[string]
	CoverTitle           Optional[string]
	FooterText           Optional[string]
	HeaderText           Optional[string]
	IncludeCover         *bool
	IncludeTOC           *bool
	NumberSections       *bool
	PageBreakPerDocument *bool
	PaperSize            *PDFPaperSize
	Template             *PDFTemplate
	TOCDepth             *int
}

// EPUBOptions holds cover and presentation overrides for EPUB 3 export.
type EPUBOptions struct {
	CoverFooterText   Optional[string]
	CoverImageAssetID Optional[string]
	CoverImageMode    *CoverImageMode
	CoverLogoAssetID  Optional[string]
	CoverSubtitle     Optional[string]
	CoverTitle        Optional[string]
	IncludeCover      *bool
}
