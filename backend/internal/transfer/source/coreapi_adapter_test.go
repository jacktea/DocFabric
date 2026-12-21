package source

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/oapi-codegen/nullable"
)

func TestCoreAPIAdapterEnumParity(t *testing.T) {
	exportCodes := []struct {
		domain transfer.ExportWarningCode
		api    coreapi.ExportWarningCode
	}{
		{transfer.ExportWarningAttachmentMetadataOnly, coreapi.ExportWarningAttachmentMetadataOnly},
		{transfer.ExportWarningDocumentRefUnavailable, coreapi.ExportWarningDocumentRefUnavailable},
		{transfer.ExportWarningFilenameNormalized, coreapi.ExportWarningFilenameNormalized},
		{transfer.ExportWarningImageUnavailable, coreapi.ExportWarningImageUnavailable},
		{transfer.ExportWarningLinkTargetOutsideScope, coreapi.ExportWarningLinkTargetOutsideScope},
		{transfer.ExportWarningMathDegraded, coreapi.ExportWarningMathDegraded},
		{transfer.ExportWarningMermaidDegraded, coreapi.ExportWarningMermaidDegraded},
		{transfer.ExportWarningMissingLocale, coreapi.ExportWarningMissingLocale},
		{transfer.ExportWarningNoApprovedRevision, coreapi.ExportWarningNoApprovedRevision},
		{transfer.ExportWarningRenderBlockDegraded, coreapi.ExportWarningRenderBlockDegraded},
		{transfer.ExportWarningRenderDocumentDegraded, coreapi.ExportWarningRenderDocumentDegraded},
		{transfer.ExportWarningSnippetUnavailable, coreapi.ExportWarningSnippetUnavailable},
		{transfer.ExportWarningTableMergedCellsFlattened, coreapi.ExportWarningTableMergedCellsFlattened},
	}
	for _, tc := range exportCodes {
		if got := ToCoreAPIExportWarningCode(tc.domain); got != tc.api {
			t.Fatalf("export warning %q != %q", got, tc.api)
		}
	}

	importCodes := []struct {
		domain transfer.ImportWarningCode
		api    coreapi.ImportWarningCode
	}{
		{transfer.ImportWarningCommentRemoved, coreapi.ImportWarningCommentRemoved},
		{transfer.ImportWarningDanglingDocumentLinkFlattened, coreapi.ImportWarningDanglingDocumentLinkFlattened},
		{transfer.ImportWarningEmptyFolderSkipped, coreapi.ImportWarningEmptyFolderSkipped},
		{transfer.ImportWarningExternalImageFetchFailed, coreapi.ImportWarningExternalImageFetchFailed},
		{transfer.ImportWarningExternalImageSkipped, coreapi.ImportWarningExternalImageSkipped},
		{transfer.ImportWarningFrontMatterRemoved, coreapi.ImportWarningFrontMatterRemoved},
		{transfer.ImportWarningHTMLStripped, coreapi.ImportWarningHTMLStripped},
		{transfer.ImportWarningHeaderFooterIgnored, coreapi.ImportWarningHeaderFooterIgnored},
		{transfer.ImportWarningImageDeduplicated, coreapi.ImportWarningImageDeduplicated},
		{transfer.ImportWarningImageUnavailable, coreapi.ImportWarningImageUnavailable},
		{transfer.ImportWarningLinkTargetOutsideArchive, coreapi.ImportWarningLinkTargetOutsideArchive},
		{transfer.ImportWarningLinkTargetUnresolved, coreapi.ImportWarningLinkTargetUnresolved},
		{transfer.ImportWarningMacroIgnored, coreapi.ImportWarningMacroIgnored},
		{transfer.ImportWarningMathDegraded, coreapi.ImportWarningMathDegraded},
		{transfer.ImportWarningPathNormalized, coreapi.ImportWarningPathNormalized},
		{transfer.ImportWarningSlugDisambiguated, coreapi.ImportWarningSlugDisambiguated},
		{transfer.ImportWarningSnippetInlineExpanded, coreapi.ImportWarningSnippetInlineExpanded},
		{transfer.ImportWarningStyleIgnored, coreapi.ImportWarningStyleIgnored},
		{transfer.ImportWarningSystemFileIgnored, coreapi.ImportWarningSystemFileIgnored},
		{transfer.ImportWarningTableMergedCellsFlattened, coreapi.ImportWarningTableMergedCellsFlattened},
		{transfer.ImportWarningTextBoxFlattened, coreapi.ImportWarningTextBoxFlattened},
		{transfer.ImportWarningTrackedChangesFlattened, coreapi.ImportWarningTrackedChangesFlattened},
		{transfer.ImportWarningUnresolvedApiRef, coreapi.ImportWarningUnresolvedApiRef},
		{transfer.ImportWarningUnresolvedDocumentRef, coreapi.ImportWarningUnresolvedDocumentRef},
		{transfer.ImportWarningUnresolvedMention, coreapi.ImportWarningUnresolvedMention},
		{transfer.ImportWarningUnresolvedOwnerCleared, coreapi.ImportWarningUnresolvedOwnerCleared},
	}
	for _, tc := range importCodes {
		if got := ToCoreAPIImportWarningCode(tc.domain); got != tc.api {
			t.Fatalf("import warning %q != %q", got, tc.api)
		}
	}

	blockingCodes := []struct {
		domain transfer.ImportBlockingCode
		api    coreapi.ImportBlockingCode
	}{
		{transfer.ImportBlockingCodeImportArchiveUnsafe, coreapi.ImportBlockingCodeImportArchiveUnsafe},
		{transfer.ImportBlockingCodeImportInvalidPackageKind, coreapi.ImportBlockingCodeImportInvalidPackageKind},
		{transfer.ImportBlockingCodeImportInvalidPackageStructure, coreapi.ImportBlockingCodeImportInvalidPackageStructure},
		{transfer.ImportBlockingCodeImportPackageIntegrityFailed, coreapi.ImportBlockingCodeImportPackageIntegrityFailed},
		{transfer.ImportBlockingCodeImportPayloadTooLarge, coreapi.ImportBlockingCodeImportPayloadTooLarge},
		{transfer.ImportBlockingCodeImportPreviewExpired, coreapi.ImportBlockingCodeImportPreviewExpired},
		{transfer.ImportBlockingCodeImportSnippetApprovalForbidden, coreapi.ImportBlockingCodeImportSnippetApprovalForbidden},
		{transfer.ImportBlockingCodeImportTransferLimitExceeded, coreapi.ImportBlockingCodeImportTransferLimitExceeded},
		{transfer.ImportBlockingCodeImportTreeDepthExceeded, coreapi.ImportBlockingCodeImportTreeDepthExceeded},
		{transfer.ImportBlockingCodeImportUnsupportedFormat, coreapi.ImportBlockingCodeImportUnsupportedFormat},
		{transfer.ImportBlockingCodeImportUnsupportedPackageVersion, coreapi.ImportBlockingCodeImportUnsupportedPackageVersion},
	}
	for _, tc := range blockingCodes {
		if got := ToCoreAPIImportBlockingCode(tc.domain); got != tc.api {
			t.Fatalf("blocking code %q != %q", got, tc.api)
		}
	}

	if ToCoreAPIImportImageKind(transfer.ImportImageKindEmbedded) != coreapi.ImportImageKindEmbedded ||
		ToCoreAPIImportImageKind(transfer.ImportImageKindExternal) != coreapi.ImportImageKindExternal ||
		ToCoreAPIImportImageKind(transfer.ImportImageKindLocal) != coreapi.ImportImageKindLocal {
		t.Fatal("import image kind mismatch")
	}

	if string(transfer.CoverImageModeCustom) != string(coreapi.CoverImageModeCustom) ||
		string(transfer.CoverImageModeInherit) != string(coreapi.CoverImageModeInherit) ||
		string(transfer.CoverImageModeNone) != string(coreapi.CoverImageModeNone) {
		t.Fatal("cover image mode mismatch")
	}

	if string(transfer.PDFTemplateCompactPrint) != string(coreapi.CompactPrint) ||
		string(transfer.PDFTemplateExecutiveReport) != string(coreapi.ExecutiveReport) ||
		string(transfer.PDFTemplateTechnicalHandbook) != string(coreapi.TechnicalHandbook) ||
		!transfer.PDFTemplateTechnicalHandbook.Valid() ||
		transfer.PDFTemplate("unknown").Valid() {
		t.Fatal("pdf template mismatch")
	}

	if string(transfer.PDFPaperSizeA4) != string(coreapi.A4) ||
		string(transfer.PDFPaperSizeLetter) != string(coreapi.Letter) {
		t.Fatal("pdf paper size mismatch")
	}
}

func TestCoreAPIAdapterThreeStateOptions(t *testing.T) {
	mode := coreapi.CoverImageModeCustom
	tpl := coreapi.ExecutiveReport
	paper := coreapi.Letter
	includeCover := true
	tocDepth := 2

	pdfOut := FromCoreAPIPDFOptions(&coreapi.PdfOptions{
		CoverImageMode:    &mode,
		CoverImageAssetId: nullable.NewNullableWithValue(coreapi.Id("ast_cover_1")),
		CoverSubtitle:     nullable.NewNullNullable[string](), // explicit null suppresses default subtitle
		// CoverTitle intentionally omitted -> unspecified
		Template:     &tpl,
		PaperSize:    &paper,
		IncludeCover: &includeCover,
		TocDepth:     &tocDepth,
	})
	if pdfOut.CoverTitle.IsSpecified() {
		t.Fatal("expected omitted CoverTitle to stay unspecified")
	}
	if !pdfOut.CoverSubtitle.IsSpecified() || !pdfOut.CoverSubtitle.IsNull() {
		t.Fatalf("expected explicit null CoverSubtitle, got %+v", pdfOut.CoverSubtitle)
	}
	if id, ok := pdfOut.CoverImageAssetID.Get(); !ok || id != "ast_cover_1" {
		t.Fatalf("unexpected CoverImageAssetID: %+v", pdfOut.CoverImageAssetID)
	}
	if pdfOut.CoverImageMode == nil || *pdfOut.CoverImageMode != transfer.CoverImageModeCustom {
		t.Fatalf("unexpected CoverImageMode: %+v", pdfOut.CoverImageMode)
	}
	if pdfOut.Template == nil || *pdfOut.Template != transfer.PDFTemplateExecutiveReport {
		t.Fatalf("unexpected Template: %+v", pdfOut.Template)
	}
	if pdfOut.PaperSize == nil || *pdfOut.PaperSize != transfer.PDFPaperSizeLetter {
		t.Fatalf("unexpected PaperSize: %+v", pdfOut.PaperSize)
	}
	if pdfOut.TOCDepth == nil || *pdfOut.TOCDepth != 2 {
		t.Fatalf("unexpected TOCDepth: %+v", pdfOut.TOCDepth)
	}
	if FromCoreAPIPDFOptions(nil) != nil || FromCoreAPIEPUBOptions(nil) != nil {
		t.Fatal("expected nil options passthrough")
	}

	epubOut := FromCoreAPIEPUBOptions(&coreapi.EpubOptions{
		CoverSubtitle:    nullable.NewNullNullable[string](),
		CoverLogoAssetId: nullable.NewNullableWithValue(coreapi.Id("ast_logo_1")),
	})
	if epubOut.CoverTitle.IsSpecified() {
		t.Fatal("expected omitted EPUB CoverTitle to stay unspecified")
	}
	if !epubOut.CoverSubtitle.IsSpecified() || !epubOut.CoverSubtitle.IsNull() {
		t.Fatalf("expected explicit null EPUB CoverSubtitle, got %+v", epubOut.CoverSubtitle)
	}
	if logo, ok := epubOut.CoverLogoAssetID.Get(); !ok || logo != "ast_logo_1" {
		t.Fatalf("unexpected EPUB CoverLogoAssetID: %+v", epubOut.CoverLogoAssetID)
	}
}

func TestCoreAPIAdapterImportImageRefExplicitNullJSON(t *testing.T) {
	ref := ToCoreAPIImportImageRef(transfer.ImportImageRef{
		Kind:               transfer.ImportImageKindLocal,
		SourceRef:          "assets/diagram.png",
		PlaceholderAssetID: "imp_img_123",
	})
	raw, err := json.Marshal(ref)
	if err != nil {
		t.Fatalf("marshal image ref: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal image ref: %v", err)
	}
	for _, field := range []string{"altText", "mediaType", "byteSize", "resolvedAssetId"} {
		val, exists := decoded[field]
		if !exists || val != nil {
			t.Fatalf("expected %q to serialize as explicit JSON null, got exists=%v val=%#v (%s)", field, exists, val, string(raw))
		}
	}
}

func TestCoreAPIAdapterArchiveImportPreviewAndWarnings(t *testing.T) {
	blocked := ToCoreAPIArchiveImportPreview(transfer.ArchiveImportPreview{
		State:  transfer.ImportArchiveStateBlocked,
		Mode:   "archive",
		Format: "archive_markdown",
	})
	rawBlocked, err := json.Marshal(blocked)
	if err != nil {
		t.Fatalf("marshal blocked preview: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(rawBlocked, &decoded); err != nil {
		t.Fatalf("unmarshal blocked preview: %v", err)
	}
	for _, arrField := range []string{"tree", "warnings", "blockingErrors"} {
		if _, ok := decoded[arrField].([]any); !ok {
			t.Fatalf("expected %q to serialize as non-null JSON array, got %#v", arrField, decoded[arrField])
		}
	}
	if decoded["previewJobId"] != nil || decoded["expiresAt"] != nil {
		t.Fatalf("expected null previewJobId/expiresAt for blocked preview, got %s", string(rawBlocked))
	}

	jobID := "trj_123"
	exp := time.Date(2026, 12, 21, 8, 0, 0, 0, time.UTC)
	ready := ToCoreAPIArchiveImportPreview(transfer.ArchiveImportPreview{
		State:        transfer.ImportArchiveStateReady,
		Mode:         "archive",
		Format:       "archive_markdown",
		PreviewJobID: &jobID,
		ExpiresAt:    &exp,
		Tree: []transfer.ImportTreeNode{
			{Path: "guide.md", Kind: transfer.NodeKindDocument, Title: "Guide", Depth: 1},
		},
	})
	if ready.PreviewJobId.IsNull() || ready.PreviewJobId.MustGet() != "trj_123" || ready.ExpiresAt.IsNull() {
		t.Fatalf("unexpected ready preview: %+v", ready)
	}
	if !ready.Tree[0].EntryPath.IsNull() {
		t.Fatalf("expected empty EntryPath to map to explicit null, got %+v", ready.Tree[0].EntryPath)
	}

	w := NewCoreAPIImportWarning(
		coreapi.ImportWarningHTMLStripped,
		strings.Repeat("中", 600),
		strings.Repeat("a", 1100),
	)
	if utf8.RuneCountInString(w.Message) != transfer.MaxImportWarningMessageRunes {
		t.Fatalf("expected message truncated to %d runes, got %d", transfer.MaxImportWarningMessageRunes, utf8.RuneCountInString(w.Message))
	}
	if w.Path.IsNull() || utf8.RuneCountInString(w.Path.MustGet()) != transfer.MaxImportWarningPathRunes {
		t.Fatalf("expected path truncated to %d runes", transfer.MaxImportWarningPathRunes)
	}
	wEmpty := NewCoreAPIImportWarning(coreapi.ImportWarningHTMLStripped, "", "   ")
	if wEmpty.Message != string(coreapi.ImportWarningHTMLStripped) || !wEmpty.Path.IsNull() {
		t.Fatalf("unexpected empty warning normalization: %+v", wEmpty)
	}

	if got := ToCoreAPIExportWarnings(nil); got == nil || len(got) != 0 {
		t.Fatalf("expected non-nil empty export warnings slice, got %#v", got)
	}
	if got := ToCoreAPIExportWarningCodes(nil); got == nil || len(got) != 0 {
		t.Fatalf("expected non-nil empty export warning codes slice, got %#v", got)
	}
}

func TestToCoreAPIKDoc(t *testing.T) {
	valid := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p_1",
				"content": []any{map[string]any{"type": "text", "text": "hello"}},
			},
		},
	}
	if _, err := ToCoreAPIKDoc(valid); err != nil {
		t.Fatalf("expected valid KDoc, got err: %v", err)
	}
	invalid := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{map[string]any{"type": "html", "id": "bad"}},
	}
	if _, err := ToCoreAPIKDoc(invalid); !errors.Is(err, transfer.ErrInvalidKDoc) {
		t.Fatalf("expected ErrInvalidKDoc, got %v", err)
	}
}
