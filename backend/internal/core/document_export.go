package core

// P2-T106 (ADR-061 D2/D3/D6): the synchronous single-Document export.
//
// The read path resolves the caller's live effective permission through
// internal/transfer/source, so a Document outside that scope is masked exactly
// like a missing one and never reaches the artifact or its warning header.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/docx"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
	"github.com/oapi-codegen/nullable"
)

var pdfHexColorPattern = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

var documentExportFormats = map[string]bool{"markdown": true, "docx": true, "native_package": true}
var documentExportSources = map[string]bool{"working_copy": true, "approved": true, "revision": true}

// exportRequest is the validated, transport-neutral form of the synchronous and
// asynchronous single-Document requests.
type exportRequest struct {
	format         string
	locale         string
	locales        []string
	source         string
	revision       int64
	hasRevision    bool
	contentMode    transfer.ContentMode
	rootNodeID     string
	pdfOptions     *coreapi.PdfOptions
	pdfOptionsRaw  json.RawMessage
	epubOptions    *coreapi.EpubOptions
	epubOptionsRaw json.RawMessage
}

func parseOptionalLocales(raw json.RawMessage, pointer string) ([]string, *projectResponse) {
	var list []string
	if json.Unmarshal(raw, &list) != nil || len(list) == 0 || len(list) > 100 {
		return nil, invalid(pointer)
	}
	seen := make(map[string]bool, len(list))
	for _, loc := range list {
		if !localePattern.MatchString(loc) || seen[loc] {
			return nil, invalid(pointer)
		}
		seen[loc] = true
	}
	return list, nil
}

// parseDocumentExport validates {format?, locale?, locales?, source, revision, pdfOptions?}
// strictly: unknown keys, an inconsistent revision and an unknown enum are each
// 422 VALIDATION_FAILED at their own JSON pointer.
func parseDocumentExport(body map[string]json.RawMessage, allowFormat, allowPDFOptions bool) (exportRequest, *projectResponse) {
	var request exportRequest
	allowed := map[string]bool{"locale": true, "source": true, "revision": true}
	if allowFormat {
		allowed["format"] = true
		allowed["locales"] = true
	}
	if allowPDFOptions {
		allowed["pdfOptions"] = true
	}
	for key := range body {
		if !allowed[key] {
			return request, invalid("/" + key)
		}
	}
	if allowFormat {
		var format string
		if raw, ok := body["format"]; !ok || json.Unmarshal(raw, &format) != nil || !documentExportFormats[format] {
			return request, invalid("/format")
		}
		request.format = format
	}
	sourceRaw, ok := body["source"]
	if !ok || string(sourceRaw) == "null" {
		return request, invalid("/source")
	}
	var basis string
	if json.Unmarshal(sourceRaw, &basis) != nil || !documentExportSources[basis] {
		return request, invalid("/source")
	}
	request.source = basis
	revisionRaw, hasRevision := body["revision"]
	if !hasRevision {
		return request, invalid("/revision")
	}
	if string(revisionRaw) == "null" {
		if basis == "revision" {
			return request, invalid("/revision")
		}
	} else {
		if basis != "revision" {
			return request, invalid("/revision")
		}
		var value int64
		if json.Unmarshal(revisionRaw, &value) != nil || value < 1 {
			return request, invalid("/revision")
		}
		request.revision, request.hasRevision = value, true
	}
	rawLocale, hasLocale := body["locale"]
	hasNonNullLocale := hasLocale && string(rawLocale) != "null"
	rawLocales, hasLocales := body["locales"]
	hasNonNullLocales := hasLocales && string(rawLocales) != "null"
	if allowFormat && request.format == "native_package" && request.source != "revision" {
		if hasNonNullLocale && hasNonNullLocales {
			return request, invalid("/locales")
		}
		if hasNonNullLocale {
			locale, reject := parseRequiredLocale(rawLocale, "/locale")
			if reject != nil {
				return request, reject
			}
			request.locale = locale
			request.locales = []string{locale}
		} else if hasNonNullLocales {
			locales, reject := parseOptionalLocales(rawLocales, "/locales")
			if reject != nil {
				return request, reject
			}
			request.locales = locales
		}
	} else {
		if hasNonNullLocales {
			return request, invalid("/locales")
		}
		if !hasNonNullLocale {
			return request, invalid("/locale")
		}
		locale, reject := parseRequiredLocale(rawLocale, "/locale")
		if reject != nil {
			return request, reject
		}
		request.locale = locale
		request.locales = []string{locale}
	}
	if allowPDFOptions {
		if rawPDF, ok := body["pdfOptions"]; ok && string(rawPDF) != "null" {
			var options coreapi.PdfOptions
			if json.Unmarshal(rawPDF, &options) != nil {
				return request, invalid("/pdfOptions")
			}
			if reject := validatePdfOptions(rawPDF, options); reject != nil {
				return request, reject
			}
			request.pdfOptions = &options
			request.pdfOptionsRaw = append(json.RawMessage(nil), rawPDF...)
		}
	}
	return request, nil
}

// validatePdfOptions re-checks the presentation bounds the contract declares so
// a hand-rolled client cannot push an out-of-range value into Typst.
func validatePdfOptions(raw json.RawMessage, options coreapi.PdfOptions) *projectResponse {
	var strict map[string]json.RawMessage
	if json.Unmarshal(raw, &strict) != nil {
		return invalid("/pdfOptions")
	}
	for key := range strict {
		switch key {
		case "template", "paperSize", "includeCover", "coverTitle", "coverSubtitle",
			"coverLogoAssetId", "coverImageMode", "coverImageAssetId", "coverFooterText",
			"includeToc", "tocDepth", "numberSections", "pageBreakPerDocument",
			"headerText", "footerText", "accentColor":
		default:
			return invalid("/pdfOptions/" + key)
		}
	}
	if options.Template != nil && !options.Template.Valid() {
		return invalid("/pdfOptions/template")
	}
	if options.PaperSize != nil && *options.PaperSize != coreapi.A4 && *options.PaperSize != coreapi.Letter {
		return invalid("/pdfOptions/paperSize")
	}
	if options.TocDepth != nil && (*options.TocDepth < 1 || *options.TocDepth > 4) {
		return invalid("/pdfOptions/tocDepth")
	}
	if options.AccentColor.IsSpecified() && !options.AccentColor.IsNull() {
		color, err := options.AccentColor.Get()
		if err != nil || !pdfHexColorPattern.MatchString(color) {
			return invalid("/pdfOptions/accentColor")
		}
	}
	if reject := validateCoverOptions("/pdfOptions", options.CoverTitle, options.CoverSubtitle,
		options.CoverFooterText, options.CoverImageMode, options.CoverImageAssetId); reject != nil {
		return reject
	}
	texts := []struct {
		key   string
		value nullable.Nullable[string]
		limit int
	}{
		{"headerText", options.HeaderText, 120},
		{"footerText", options.FooterText, 120},
	}
	for _, text := range texts {
		if !text.value.IsSpecified() || text.value.IsNull() {
			continue
		}
		value, err := text.value.Get()
		if err != nil || len([]rune(value)) > text.limit {
			return invalid("/pdfOptions/" + text.key)
		}
	}
	return nil
}

// validateEpubOptions enforces the closed EPUB cover options contract.
func validateEpubOptions(raw json.RawMessage, options coreapi.EpubOptions) *projectResponse {
	var strict map[string]json.RawMessage
	if json.Unmarshal(raw, &strict) != nil {
		return invalid("/epubOptions")
	}
	for key := range strict {
		switch key {
		case "includeCover", "coverTitle", "coverSubtitle",
			"coverLogoAssetId", "coverImageMode", "coverImageAssetId", "coverFooterText":
		default:
			return invalid("/epubOptions/" + key)
		}
	}
	return validateCoverOptions("/epubOptions", options.CoverTitle, options.CoverSubtitle,
		options.CoverFooterText, options.CoverImageMode, options.CoverImageAssetId)
}

func validateCoverOptions(
	prefix string,
	coverTitle, coverSubtitle, coverFooterText nullable.Nullable[string],
	coverImageMode *coreapi.CoverImageMode,
	coverImageAssetID nullable.Nullable[coreapi.Id],
) *projectResponse {
	if coverImageMode != nil {
		switch *coverImageMode {
		case coreapi.CoverImageModeInherit:
			if coverImageAssetID.IsSpecified() && !coverImageAssetID.IsNull() {
				return invalid(prefix + "/coverImageAssetId")
			}
		case coreapi.CoverImageModeNone:
			if coverImageAssetID.IsSpecified() && !coverImageAssetID.IsNull() {
				return invalid(prefix + "/coverImageAssetId")
			}
		case coreapi.CoverImageModeCustom:
			if !coverImageAssetID.IsSpecified() || coverImageAssetID.IsNull() {
				return invalid(prefix + "/coverImageAssetId")
			}
		default:
			return invalid(prefix + "/coverImageMode")
		}
	}
	texts := []struct {
		key      string
		value    nullable.Nullable[string]
		minRunes int
		limit    int
	}{
		{"coverTitle", coverTitle, 1, 120},
		{"coverSubtitle", coverSubtitle, 1, 200},
		{"coverFooterText", coverFooterText, 0, 120},
	}
	for _, text := range texts {
		if !text.value.IsSpecified() || text.value.IsNull() {
			continue
		}
		value, err := text.value.Get()
		runeLen := len([]rune(value))
		if err != nil || runeLen < text.minRunes || runeLen > text.limit {
			return invalid(prefix + "/" + text.key)
		}
	}
	return nil
}

// exportDocument implements POST /documents/{documentId}/export.
func (s *projectSession) exportDocument(documentID string) (*projectResponse, error) {
	request, reject := parseDocumentExport(s.wire.body, true, false)
	if reject != nil {
		return reject, nil
	}
	scope, reject, err := s.openProjectThrough(`SELECT p.organization_id, d.project_id
 FROM documents d JOIN projects p ON p.id=d.project_id
 WHERE d.id=$1 AND d.deleted_at IS NULL`, documentID, "/documentId", AccessRead)
	if reject != nil || err != nil {
		return reject, err
	}
	row, reject, err := scope.OpenDocument(documentID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	// A read-only role is enough for one Document, including an archived
	// Project/Space that stays exportable for archival retention (D6).
	meta := source.DocumentMeta{
		DocumentID: row.id, ProjectID: row.project, SpaceID: row.space,
		Slug: derefString(row.slug), DocumentKind: row.documentKind, Role: row.role(),
	}
	if request.format != "native_package" && row.documentKind != "kdoc" {
		return unsupportedDocumentKindExportProblem("/format", row.documentKind), nil
	}
	// The request is refused inside the transaction, by the committed body
	// alone: an empty body, a missing Locale or a missing Revision reads no
	// object. The bundle, which resolves objects, is built after the commit.
	refusal := source.New(s.tx, nil, row.project, s.principal, request.locale, transfer.ContentModeLatestDraft)
	if request.format == "native_package" {
		if err = refusal.ExportableNativeDocument(s.ctx, meta, request.locales, request.source, request.revision); err != nil {
			return exportSourceFailure(err)
		}
		db := s.api.db
		orgID := scope.Project.OrganizationId
		return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
			tmpFile, tmpErr := os.CreateTemp("", "docfabric-native-doc-*.dfpkg")
			if tmpErr != nil {
				return nil, tmpErr
			}
			tmpPath := tmpFile.Name()
			cleanupTmp := func() {
				_ = tmpFile.Close()
				_ = os.Remove(tmpPath)
			}
			loader := source.New(db, storage, row.project, s.principal, request.locale, transfer.ContentModeLatestDraft)
			result, writeErr := loader.WriteNativeDocumentPackage(ctx, tmpFile, meta, orgID, request.locales, request.source, request.revision)
			if writeErr != nil {
				cleanupTmp()
				return exportSourceFailure(writeErr)
			}
			stat, statErr := tmpFile.Stat()
			if statErr != nil {
				cleanupTmp()
				return nil, statErr
			}
			if _, seekErr := tmpFile.Seek(0, io.SeekStart); seekErr != nil {
				cleanupTmp()
				return nil, seekErr
			}
			warnings, warnErr := json.Marshal(result.WarningCodes())
			if warnErr != nil {
				cleanupTmp()
				return nil, warnErr
			}
			return &projectResponse{
				status:       200,
				stream:       &tempFileReadCloser{file: tmpFile, path: tmpPath},
				streamLength: stat.Size(),
				contentType:  nativepkg.MIMEType,
				headers: map[string]string{
					"Content-Disposition":         contentDisposition(result.Filename),
					"X-DocFabric-Export-Warnings": string(warnings),
				},
			}, nil
		})
	}
	if err = refusal.Exportable(s.ctx, meta, request.source, request.revision); err != nil {
		return exportSourceFailure(err)
	}
	// The bundle resolves Assets, drawings and Snippets from object storage and
	// is built once the transaction has committed, on pooled connections
	// instead of the request transaction.
	db := s.api.db
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		loader := source.New(db, storage, row.project, s.principal, request.locale, transfer.ContentModeLatestDraft)
		bundle, err := loader.SingleBundle(ctx, meta, request.source, request.revision)
		if err != nil {
			return exportSourceFailure(err)
		}
		var (
			data      []byte
			mediaType string
			filename  string
		)
		switch request.format {
		case "docx":
			result, renderErr := docx.ExportSingleDocument(bundle, docx.Options{})
			if renderErr != nil {
				return exportSourceFailure(renderErr)
			}
			data, mediaType, filename = result.Data, result.MediaType, result.Filename
		default:
			result, renderErr := markdown.ExportSingleDocument(bundle, markdown.Options{})
			if renderErr != nil {
				return exportSourceFailure(renderErr)
			}
			data, mediaType, filename = result.Data, result.MediaType, result.Filename
		}
		warnings, err := json.Marshal(source.ToCoreAPIExportWarningCodes(bundle.WarningCodes()))
		if err != nil {
			return nil, err
		}
		return &projectResponse{
			status:      200,
			raw:         data,
			contentType: contractMediaType(mediaType),
			headers: map[string]string{
				"Content-Disposition":         contentDisposition(filename),
				"X-DocFabric-Export-Warnings": string(warnings),
			},
		}, nil
	})
}

// contractMediaType drops media type parameters: the export contract declares
// the bare type and a response header is compared against it verbatim.
func contractMediaType(mediaType string) string {
	if index := strings.IndexByte(mediaType, ';'); index >= 0 {
		return strings.TrimSpace(mediaType[:index])
	}
	return mediaType
}

func unsupportedDocumentKindExportProblem(pointer, docKind string) *projectResponse {
	reject := invalid(pointer)
	body := reject.body.(map[string]any)
	body["detail"] = fmt.Sprintf("该格式仅支持导出在线文档，%s 文档请使用 DocFabric 原生包（.dfpkg）导出", docKind)
	body["errors"] = []map[string]string{
		{"pointer": pointer, "code": "document_kind_not_supported"},
	}
	return reject
}

// exportSourceFailure maps a content-resolution failure to its masked problem.
// A missing Locale/Revision and an unreadable Document are both 404 so the
// caller cannot distinguish them; an empty body is 422 EXPORT_EMPTY_SCOPE
// rather than an empty file.
func exportSourceFailure(err error) (*projectResponse, error) {
	switch {
	case errors.Is(err, source.ErrUnsupportedDocumentKind):
		return unsupportedDocumentKindExportProblem("/format", "非在线文档"), nil
	case errors.Is(err, transfer.ErrEmptyScope), errors.Is(err, transfer.ErrInvalidKDoc):
		return problem("EXPORT_EMPTY_SCOPE"), nil
	case errors.Is(err, nativepkg.ErrLimitExceeded), errors.Is(err, nativepkg.ErrAssetTooLarge),
		errors.Is(err, nativepkg.ErrValidationFailed):
		return invalid(""), nil
	case errors.Is(err, source.ErrNotReadable), errors.Is(err, source.ErrNoVariant),
		errors.Is(err, source.ErrNoApproved), errors.Is(err, source.ErrNoRevision),
		errors.Is(err, source.ErrNoSpace), errors.Is(err, source.ErrNoRoot):
		return problem("NOT_FOUND"), nil
	default:
		return nil, err
	}
}

// contentDisposition renders an RFC 6266 attachment header: an ASCII-safe
// quoted filename, plus the exact UTF-8 name when it is not ASCII. Neither part
// can carry a quote, CR or LF.
func contentDisposition(filename string) string {
	name := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r == '"' || r == '\\' {
			return '-'
		}
		return r
	}, filename)
	if name == "" {
		name = "export"
	}
	if isASCII(name) {
		return fmt.Sprintf("attachment; filename=%q", name)
	}
	fallback := strings.Map(func(r rune) rune {
		if r > 0x7e || r < 0x20 {
			return '_'
		}
		return r
	}, name)
	return fmt.Sprintf("attachment; filename=%q; filename*=UTF-8''%s", fallback, url.PathEscape(name))
}

func isASCII(value string) bool {
	for i := 0; i < len(value); i++ {
		if value[i] > 0x7e || value[i] < 0x20 {
			return false
		}
	}
	return true
}
