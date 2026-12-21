package source

import (
	"encoding/json"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/oapi-codegen/nullable"
)

// ToCoreAPIKDoc converts a validated map[string]any KDoc document into coreapi.KDoc.
func ToCoreAPIKDoc(body map[string]any) (coreapi.KDoc, error) {
	var out coreapi.KDoc
	if err := transfer.ValidateKDocBody(body); err != nil {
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

// ToCoreAPIExportWarningCode converts a domain ExportWarningCode into coreapi.ExportWarningCode.
func ToCoreAPIExportWarningCode(code transfer.ExportWarningCode) coreapi.ExportWarningCode {
	return coreapi.ExportWarningCode(code)
}

// ToCoreAPIExportWarningCodes converts domain export warning codes, never returning nil.
func ToCoreAPIExportWarningCodes(codes []transfer.ExportWarningCode) []coreapi.ExportWarningCode {
	if len(codes) == 0 {
		return []coreapi.ExportWarningCode{}
	}
	out := make([]coreapi.ExportWarningCode, len(codes))
	for i, c := range codes {
		out[i] = ToCoreAPIExportWarningCode(c)
	}
	return out
}

// ToCoreAPIExportWarning converts a domain ExportWarning into coreapi.ExportWarning.
func ToCoreAPIExportWarning(w transfer.ExportWarning) coreapi.ExportWarning {
	ids := make([]coreapi.Id, len(w.DocumentIDs))
	for i, id := range w.DocumentIDs {
		ids[i] = coreapi.Id(id)
	}
	return coreapi.ExportWarning{
		Code:        ToCoreAPIExportWarningCode(w.Code),
		Message:     w.Message,
		DocumentIds: ids,
	}
}

// ToCoreAPIExportWarnings converts domain export warnings, never returning nil.
func ToCoreAPIExportWarnings(warnings []transfer.ExportWarning) []coreapi.ExportWarning {
	if len(warnings) == 0 {
		return []coreapi.ExportWarning{}
	}
	out := make([]coreapi.ExportWarning, len(warnings))
	for i, w := range warnings {
		out[i] = ToCoreAPIExportWarning(w)
	}
	return out
}

// ToCoreAPIImportWarningCode converts a domain ImportWarningCode into coreapi.ImportWarningCode.
func ToCoreAPIImportWarningCode(code transfer.ImportWarningCode) coreapi.ImportWarningCode {
	return coreapi.ImportWarningCode(code)
}

// ToCoreAPIImportWarning converts a domain ImportWarning into coreapi.ImportWarning.
func ToCoreAPIImportWarning(w transfer.ImportWarning) coreapi.ImportWarning {
	return coreapi.ImportWarning{
		Code:    ToCoreAPIImportWarningCode(w.Code),
		Message: w.Message,
		Path:    toNullableStringOrNull(w.Path),
	}
}

// ToCoreAPIImportWarnings converts domain import warnings, never returning nil.
func ToCoreAPIImportWarnings(warnings []transfer.ImportWarning) []coreapi.ImportWarning {
	if len(warnings) == 0 {
		return []coreapi.ImportWarning{}
	}
	out := make([]coreapi.ImportWarning, len(warnings))
	for i, w := range warnings {
		out[i] = ToCoreAPIImportWarning(w)
	}
	return out
}

// NewCoreAPIImportWarning constructs a schema-compliant coreapi.ImportWarning
// using transfer.NewImportWarning's rune clamping rules.
func NewCoreAPIImportWarning(code coreapi.ImportWarningCode, message, entryPath string) coreapi.ImportWarning {
	return ToCoreAPIImportWarning(transfer.NewImportWarning(transfer.ImportWarningCode(code), message, entryPath))
}

// ToCoreAPIImportBlockingCode converts a domain ImportBlockingCode into coreapi.ImportBlockingCode.
func ToCoreAPIImportBlockingCode(code transfer.ImportBlockingCode) coreapi.ImportBlockingCode {
	return coreapi.ImportBlockingCode(code)
}

// ToCoreAPIImportBlockingError converts a domain ImportBlockingError into coreapi.ImportBlockingError.
func ToCoreAPIImportBlockingError(e transfer.ImportBlockingError) coreapi.ImportBlockingError {
	return coreapi.ImportBlockingError{
		Code:    ToCoreAPIImportBlockingCode(e.Code),
		Message: e.Message,
		Path:    toNullableStringOrNull(e.Path),
	}
}

// ToCoreAPIImportBlockingErrors converts domain blocking errors, never returning nil.
func ToCoreAPIImportBlockingErrors(errs []transfer.ImportBlockingError) []coreapi.ImportBlockingError {
	if len(errs) == 0 {
		return []coreapi.ImportBlockingError{}
	}
	out := make([]coreapi.ImportBlockingError, len(errs))
	for i, e := range errs {
		out[i] = ToCoreAPIImportBlockingError(e)
	}
	return out
}

// ToCoreAPIImportImageKind converts a domain ImportImageKind into coreapi.ImportImageKind.
func ToCoreAPIImportImageKind(kind transfer.ImportImageKind) coreapi.ImportImageKind {
	return coreapi.ImportImageKind(kind)
}

// ToCoreAPIImportImageRef converts a domain ImportImageRef into coreapi.ImportImageRef.
// Empty optional string fields and nil ByteSize are emitted as explicit null so
// JSON serialization never writes "" against OpenAPI pattern constraints.
func ToCoreAPIImportImageRef(ref transfer.ImportImageRef) coreapi.ImportImageRef {
	byteSize := nullable.NewNullNullable[int]()
	if ref.ByteSize != nil {
		byteSize = nullable.NewNullableWithValue(*ref.ByteSize)
	}
	return coreapi.ImportImageRef{
		Kind:               ToCoreAPIImportImageKind(ref.Kind),
		SourceRef:          ref.SourceRef,
		PlaceholderAssetId: coreapi.Id(ref.PlaceholderAssetID),
		AltText:            toNullableStringOrNull(ref.AltText),
		MediaType:          toNullableStringOrNull(ref.MediaType),
		ByteSize:           byteSize,
		ResolvedAssetId:    toNullableStringOrNull(ref.ResolvedAssetID),
	}
}

// ToCoreAPIImportImageRefs converts domain image refs, never returning nil.
func ToCoreAPIImportImageRefs(refs []transfer.ImportImageRef) []coreapi.ImportImageRef {
	if len(refs) == 0 {
		return []coreapi.ImportImageRef{}
	}
	out := make([]coreapi.ImportImageRef, len(refs))
	for i, r := range refs {
		out[i] = ToCoreAPIImportImageRef(r)
	}
	return out
}

// ToCoreAPIImportLinkStats converts domain link stats into coreapi.ImportLinkStats.
func ToCoreAPIImportLinkStats(s transfer.ImportLinkStats) coreapi.ImportLinkStats {
	return coreapi.ImportLinkStats{
		External:      s.External,
		RelativeTotal: s.RelativeTotal,
		Resolved:      s.Resolved,
		Unresolved:    s.Unresolved,
	}
}

// ToCoreAPIImportArchiveState converts a domain ImportArchiveState into coreapi.ImportArchiveState.
func ToCoreAPIImportArchiveState(state transfer.ImportArchiveState) coreapi.ImportArchiveState {
	return coreapi.ImportArchiveState(state)
}

// ToCoreAPISpaceNodeKind converts transfer.NodeKind into coreapi.SpaceNodeKind.
func ToCoreAPISpaceNodeKind(kind transfer.NodeKind) coreapi.SpaceNodeKind {
	return coreapi.SpaceNodeKind(kind)
}

// ToCoreAPIImportTreeNode converts a domain ImportTreeNode recursively into coreapi.ImportTreeNode.
func ToCoreAPIImportTreeNode(n transfer.ImportTreeNode) coreapi.ImportTreeNode {
	return coreapi.ImportTreeNode{
		Path:            n.Path,
		Kind:            ToCoreAPISpaceNodeKind(n.Kind),
		Title:           n.Title,
		Depth:           n.Depth,
		DirectoryFolded: n.DirectoryFolded,
		EntryPath:       toNullableStringOrNull(n.EntryPath),
		DocumentCount:   n.DocumentCount,
		ByteSize:        n.ByteSize,
		Children:        ToCoreAPIImportTreeNodes(n.Children),
	}
}

// ToCoreAPIImportTreeNodes converts domain tree nodes, never returning nil.
func ToCoreAPIImportTreeNodes(nodes []transfer.ImportTreeNode) []coreapi.ImportTreeNode {
	if len(nodes) == 0 {
		return []coreapi.ImportTreeNode{}
	}
	out := make([]coreapi.ImportTreeNode, len(nodes))
	for i, n := range nodes {
		out[i] = ToCoreAPIImportTreeNode(n)
	}
	return out
}

// ToCoreAPIArchiveImportPreview converts a domain ArchiveImportPreview into the
// frozen OpenAPI ArchiveImportPreview DTO.
func ToCoreAPIArchiveImportPreview(p transfer.ArchiveImportPreview) coreapi.ArchiveImportPreview {
	jobID := nullable.NewNullNullable[coreapi.Id]()
	if p.PreviewJobID != nil && *p.PreviewJobID != "" {
		jobID = nullable.NewNullableWithValue(coreapi.Id(*p.PreviewJobID))
	}
	exp := nullable.NewNullNullable[time.Time]()
	if p.ExpiresAt != nil {
		exp = nullable.NewNullableWithValue(*p.ExpiresAt)
	}
	return coreapi.ArchiveImportPreview{
		State:          ToCoreAPIImportArchiveState(p.State),
		Mode:           coreapi.ArchiveImportPreviewMode(p.Mode),
		Format:         coreapi.ArchiveImportPreviewFormat(p.Format),
		Tree:           ToCoreAPIImportTreeNodes(p.Tree),
		DocumentCount:  p.DocumentCount,
		FolderCount:    p.FolderCount,
		ImageCount:     p.ImageCount,
		LinkStats:      ToCoreAPIImportLinkStats(p.LinkStats),
		Warnings:       ToCoreAPIImportWarnings(p.Warnings),
		BlockingErrors: ToCoreAPIImportBlockingErrors(p.BlockingErrors),
		SourceSha256:   p.SourceSHA256,
		ByteSize:       p.ByteSize,
		PreviewJobId:   jobID,
		ExpiresAt:      exp,
	}
}

// FromCoreAPICoverImageMode converts *coreapi.CoverImageMode into *transfer.CoverImageMode.
func FromCoreAPICoverImageMode(mode *coreapi.CoverImageMode) *transfer.CoverImageMode {
	if mode == nil {
		return nil
	}
	out := transfer.CoverImageMode(*mode)
	return &out
}

// FromCoreAPIPDFOptions converts *coreapi.PdfOptions into *transfer.PDFOptions
// while preserving unspecified/null/value three-state semantics.
func FromCoreAPIPDFOptions(in *coreapi.PdfOptions) *transfer.PDFOptions {
	if in == nil {
		return nil
	}
	var paper *transfer.PDFPaperSize
	if in.PaperSize != nil {
		p := transfer.PDFPaperSize(*in.PaperSize)
		paper = &p
	}
	var tpl *transfer.PDFTemplate
	if in.Template != nil {
		t := transfer.PDFTemplate(*in.Template)
		tpl = &t
	}
	return &transfer.PDFOptions{
		AccentColor:          fromCoreAPINullableString(in.AccentColor),
		CoverFooterText:      fromCoreAPINullableString(in.CoverFooterText),
		CoverImageAssetID:    fromCoreAPINullableString(in.CoverImageAssetId),
		CoverImageMode:       FromCoreAPICoverImageMode(in.CoverImageMode),
		CoverLogoAssetID:     fromCoreAPINullableString(in.CoverLogoAssetId),
		CoverSubtitle:        fromCoreAPINullableString(in.CoverSubtitle),
		CoverTitle:           fromCoreAPINullableString(in.CoverTitle),
		FooterText:           fromCoreAPINullableString(in.FooterText),
		HeaderText:           fromCoreAPINullableString(in.HeaderText),
		IncludeCover:         copyBoolPtr(in.IncludeCover),
		IncludeTOC:           copyBoolPtr(in.IncludeToc),
		NumberSections:       copyBoolPtr(in.NumberSections),
		PageBreakPerDocument: copyBoolPtr(in.PageBreakPerDocument),
		PaperSize:            paper,
		Template:             tpl,
		TOCDepth:             copyIntPtr(in.TocDepth),
	}
}

// FromCoreAPIEPUBOptions converts *coreapi.EpubOptions into *transfer.EPUBOptions
// while preserving unspecified/null/value three-state semantics.
func FromCoreAPIEPUBOptions(in *coreapi.EpubOptions) *transfer.EPUBOptions {
	if in == nil {
		return nil
	}
	return &transfer.EPUBOptions{
		CoverFooterText:   fromCoreAPINullableString(in.CoverFooterText),
		CoverImageAssetID: fromCoreAPINullableString(in.CoverImageAssetId),
		CoverImageMode:    FromCoreAPICoverImageMode(in.CoverImageMode),
		CoverLogoAssetID:  fromCoreAPINullableString(in.CoverLogoAssetId),
		CoverSubtitle:     fromCoreAPINullableString(in.CoverSubtitle),
		CoverTitle:        fromCoreAPINullableString(in.CoverTitle),
		IncludeCover:      copyBoolPtr(in.IncludeCover),
	}
}

func toNullableStringOrNull(s string) nullable.Nullable[string] {
	if s == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(s)
}

func fromCoreAPINullableString(n nullable.Nullable[string]) transfer.Optional[string] {
	if !n.IsSpecified() {
		return transfer.Optional[string]{}
	}
	if n.IsNull() {
		return transfer.OptionalNull[string]()
	}
	return transfer.OptionalValue(n.MustGet())
}

func copyBoolPtr(p *bool) *bool {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func copyIntPtr(p *int) *int {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}
