package core

// P2-T111 (ADR-061 D5/D6): the two-step import service.
//
// Step 1 (`previewSpaceImport` / `previewDocumentImport`) parses the upload
// synchronously and writes nothing — except that a ready Markdown archive is
// staged under transfer/imports/... together with one `pending_confirm`
// transfer job carrying a one-hour deadline. Step 2 (`commitSpaceImport` /
// `applyDocumentImport`) re-sends the exact bytes, proves the digest still
// matches, stores or reuses the images and writes the draft. Import never
// creates a Revision, never submits for review, never approves and never
// touches a Publication.
//
// Authorization is the frozen ADR-061 D6 matrix: Editor or Administrator only
// (a Reviewer may edit a draft but must not import), an archived Project/Space
// is 409 ARCHIVED, and an invisible Space/Document/Locale is the same masked
// 404 as an absent one.
//
// Replay semantics reuse the durable mechanisms already in the schema instead
// of adding new ones: a synchronous single-file commit replays through
// document_create_requests (the table createDocument owns), a staged archive
// commit replays from the job row it already advanced, a document overwrite is
// protected by its strong If-Match (a repeated apply carries a now-stale tag
// and answers 412), and a document preview writes nothing at all.

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/docx"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
	"github.com/oapi-codegen/nullable"
)

// The Core import operation names select the query-parameter allowlist and
// the per-operation dispatch. The Core change-audit operation written inside the
// transaction keeps the frozen core.change.v1 vocabulary (`space-create` /
// `document-create` / `draft-save`), so the existing Worker projections react
// to an imported draft exactly like any other draft write.
const (
	ImportSpacePreviewOp        = "space-import-preview"
	ImportSpaceCommitOp         = "space-import-commit"
	ImportDocumentPreviewOp     = "document-import-preview"
	ImportDocumentApplyOp       = "document-import-apply"
	ImportProjectSpacePreviewOp = "project-space-import-preview"
	ImportProjectSpaceCommitOp  = "project-space-import-commit"

	importMaxMultipartParts                = 24
	importMaxFieldBytes                    = 4096
	importPreviewRequest                   = "archive_preview"
	importNativeSpacePreviewRequest        = "native_space_preview"
	importNativeProjectSpacePreviewRequest = "native_project_space_preview"
)

var sha256Pattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// StrictServerInterface entry points: each runs inside the shared
// authenticated Project transaction, so authorization, the archived guard,
// image uploads and the draft write commit together.

// PreviewSpaceImport implements StrictServerInterface for step 1 of a
// Space-scoped import.
func (a *API) PreviewSpaceImport(ctx context.Context, r coreapi.PreviewSpaceImportRequestObject) (coreapi.PreviewSpaceImportResponseObject, error) {
	return a.projectOperation(ctx, ImportSpacePreviewOp, string(r.SpaceId), r)
}

// CommitSpaceImport implements StrictServerInterface for step 2: a synchronous
// single Document or a staged-archive enqueue.
func (a *API) CommitSpaceImport(ctx context.Context, r coreapi.CommitSpaceImportRequestObject) (coreapi.CommitSpaceImportResponseObject, error) {
	return a.projectOperation(ctx, ImportSpaceCommitOp, string(r.SpaceId), r)
}

// PreviewDocumentImport implements StrictServerInterface for the overwrite
// preflight of one exact Document/Locale draft.
func (a *API) PreviewDocumentImport(ctx context.Context, r coreapi.PreviewDocumentImportRequestObject) (coreapi.PreviewDocumentImportResponseObject, error) {
	return a.projectOperation(ctx, ImportDocumentPreviewOp, string(r.DocumentId), r)
}

// ApplyDocumentImport implements StrictServerInterface for the strong If-Match
// draft overwrite.
func (a *API) ApplyDocumentImport(ctx context.Context, r coreapi.ApplyDocumentImportRequestObject) (coreapi.ApplyDocumentImportResponseObject, error) {
	return a.projectOperation(ctx, ImportDocumentApplyOp, string(r.DocumentId), r)
}

// PreviewProjectSpaceImport implements StrictServerInterface for Project-level
// new-Space native package preflight.
func (a *API) PreviewProjectSpaceImport(ctx context.Context, r coreapi.PreviewProjectSpaceImportRequestObject) (coreapi.PreviewProjectSpaceImportResponseObject, error) {
	return a.projectOperation(ctx, ImportProjectSpacePreviewOp, string(r.ProjectId), r)
}

// CommitProjectSpaceImport implements StrictServerInterface for Project-level
// new-Space native package atomic commit.
func (a *API) CommitProjectSpaceImport(ctx context.Context, r coreapi.CommitProjectSpaceImportRequestObject) (coreapi.CommitProjectSpaceImportResponseObject, error) {
	return a.projectOperation(ctx, ImportProjectSpaceCommitOp, string(r.ProjectId), r)
}

// The import problems carry required fields the generic problem() table cannot
// express (acceptedFormats, scope/limitBytes, missingSnippets, depth).

func importUnsupportedFormatProblem() *projectResponse {
	return importUnsupportedFormatFor("markdown", "docx", "archive_markdown", "native_package")
}

func importUnsupportedFormatFor(accepted ...string) *projectResponse {
	return &projectResponse{status: http.StatusUnprocessableEntity, body: map[string]any{
		"type":            "urn:docfabric:problem:import-unsupported-format",
		"title":           "Unsupported import format",
		"status":          http.StatusUnprocessableEntity,
		"code":            "IMPORT_UNSUPPORTED_FORMAT",
		"traceId":         newTraceID(),
		"acceptedFormats": accepted,
	}}
}

func importTreeDepthExceededProblem(depth int) *projectResponse {
	return &projectResponse{status: http.StatusUnprocessableEntity, body: map[string]any{
		"type":     "urn:docfabric:problem:import-tree-depth-exceeded",
		"title":    "Archive tree is too deep",
		"status":   http.StatusUnprocessableEntity,
		"code":     "IMPORT_TREE_DEPTH_EXCEEDED",
		"traceId":  newTraceID(),
		"maxDepth": 10,
		"depth":    depth,
	}}
}

func snippetApprovalForbiddenProblem(missing []coreapi.NativePackageMissingSnippet) *projectResponse {
	if len(missing) == 0 {
		return problem("FORBIDDEN")
	}
	return &projectResponse{status: http.StatusForbidden, body: map[string]any{
		"type":            "urn:docfabric:problem:snippet-approval-forbidden",
		"title":           "Snippet approval requires Reviewer or Administrator role",
		"status":          http.StatusForbidden,
		"code":            "SNIPPET_APPROVAL_FORBIDDEN",
		"traceId":         newTraceID(),
		"missingSnippets": missing,
	}}
}

func nativePkgErrorProblem(err error) *projectResponse {
	var pkgErr *nativepkg.PackageError
	if errors.As(err, &pkgErr) {
		switch pkgErr.Code {
		case nativepkg.ErrCodeIntegrityFailed:
			return problem("PACKAGE_INTEGRITY_FAILED")
		case nativepkg.ErrCodeInvalidStructure:
			return problem("INVALID_PACKAGE_STRUCTURE")
		case nativepkg.ErrCodeUnsupportedVersion:
			return problem("UNSUPPORTED_PACKAGE_VERSION")
		case nativepkg.ErrCodeTransferLimit:
			return problem("TRANSFER_LIMIT_EXCEEDED")
		case nativepkg.ErrCodeAssetTooLarge, nativepkg.ErrCodeValidationFailed:
			return invalid("/file")
		}
	}
	switch {
	case errors.Is(err, nativepkg.ErrIntegrityFailed):
		return problem("PACKAGE_INTEGRITY_FAILED")
	case errors.Is(err, nativepkg.ErrInvalidStructure):
		return problem("INVALID_PACKAGE_STRUCTURE")
	case errors.Is(err, nativepkg.ErrUnsupportedVersion):
		return problem("UNSUPPORTED_PACKAGE_VERSION")
	case errors.Is(err, nativepkg.ErrLimitExceeded):
		return problem("TRANSFER_LIMIT_EXCEEDED")
	default:
		return invalid("/file")
	}
}

func importPayloadTooLargeProblem(scope string, limit int64) *projectResponse {
	return &projectResponse{status: http.StatusRequestEntityTooLarge, body: map[string]any{
		"type":       "urn:docfabric:problem:import-payload-too-large",
		"title":      "Import payload too large",
		"status":     http.StatusRequestEntityTooLarge,
		"code":       "IMPORT_PAYLOAD_TOO_LARGE",
		"traceId":    newTraceID(),
		"scope":      scope,
		"limitBytes": limit,
	}}
}

func importArchiveUnsafeProblem() *projectResponse {
	return &projectResponse{status: http.StatusUnprocessableEntity, body: map[string]any{
		"type":    "urn:docfabric:problem:import-archive-unsafe",
		"title":   "Archive cannot be imported",
		"status":  http.StatusUnprocessableEntity,
		"code":    "IMPORT_ARCHIVE_UNSAFE",
		"traceId": newTraceID(),
	}}
}

func importPreviewExpiredProblem() *projectResponse {
	return &projectResponse{status: http.StatusGone, body: map[string]any{
		"type":    "urn:docfabric:problem:import-preview-expired",
		"title":   "Import preview expired",
		"status":  http.StatusGone,
		"code":    "IMPORT_PREVIEW_EXPIRED",
		"traceId": newTraceID(),
	}}
}

// setAuditOperation rewrites the Core change-audit operation for the writes that
// follow, so an imported draft emits the same core.change.v1 envelope as any
// other create/save (and the frozen operation vocabulary is never extended).
func (s *projectSession) setAuditOperation(operation string) error {
	_, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation',$1,true)`, operation)
	return err
}

// importMultipart is one parsed upload: either an in-memory buffer for small
// single-file requests or a streamed temporary file on disk for large archives.
type importMultipart struct {
	file        []byte
	filePath    string
	fileSize    int64
	sha256      string
	fileName    string
	fields      map[string]string
	multiFields map[string][]string
}

func (m importMultipart) value(name string) string { return m.fields[name] }

func (m importMultipart) hasFile() bool { return len(m.file) > 0 || m.filePath != "" }

func (m importMultipart) size() int64 {
	if m.filePath != "" {
		return m.fileSize
	}
	return int64(len(m.file))
}

func (m importMultipart) digest() string {
	if m.sha256 != "" {
		return m.sha256
	}
	if len(m.file) > 0 {
		return transfer.SHA256Hex(m.file)
	}
	return ""
}

func (m importMultipart) readSmallBytes() ([]byte, error) {
	if m.file != nil {
		return m.file, nil
	}
	if m.filePath != "" {
		return os.ReadFile(m.filePath)
	}
	return nil, nil
}

// readImportMultipart reads one multipart/form-data request. Archive uploads are
// streamed directly to a temporary file while hashing so multi-GiB ZIPs never
// buffer in RAM; single-file uploads stay bounded by ImportSingleFileLimit.
func (s *projectSession) readImportMultipart(reader *multipart.Reader, allowed map[string]bool, limit int64, scope string) (importMultipart, *projectResponse, error) {
	// The authoritative pass of an import that writes objects runs the handler
	// again on a request body the validation pass already consumed.
	if s.objects != nil {
		if upload, ok := s.wire.importUploads[scope]; ok {
			return upload, nil, nil
		}
	}
	out := importMultipart{fields: map[string]string{}}
	cleanupUpload := func() {
		if out.filePath != "" {
			_ = os.Remove(out.filePath)
			out.filePath = ""
		}
	}
	if reader == nil {
		return out, problem("MALFORMED_REQUEST"), nil
	}
	if media, _, err := mime.ParseMediaType(s.wire.request.Header.Get("Content-Type")); err != nil || media != "multipart/form-data" {
		return out, problem("MALFORMED_REQUEST"), nil
	}
	parts := 0
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			cleanupUpload()
			return out, problem("MALFORMED_REQUEST"), nil
		}
		parts++
		if parts > importMaxMultipartParts {
			_ = part.Close()
			cleanupUpload()
			return out, problem("MALFORMED_REQUEST"), nil
		}
		name := part.FormName()
		if !allowed[name] {
			_ = part.Close()
			cleanupUpload()
			return out, invalid("/" + name), nil
		}
		if name == "file" {
			if out.hasFile() {
				_ = part.Close()
				cleanupUpload()
				return out, invalid("/file"), nil
			}
			if scope == "archive_upload" {
				tmpFile, createErr := os.CreateTemp("", "docfabric-import-*.upload")
				if createErr != nil {
					_ = part.Close()
					cleanupUpload()
					return out, nil, createErr
				}
				tmpPath := tmpFile.Name()
				hasher := sha256.New()
				mw := io.MultiWriter(tmpFile, hasher)
				var written int64
				var copyErr error
				if limit > 0 {
					written, copyErr = io.Copy(mw, io.LimitReader(part, limit+1))
				} else {
					written, copyErr = io.Copy(mw, part)
				}
				closeFileErr := tmpFile.Close()
				_ = part.Close()
				if limit > 0 && written > limit {
					_ = os.Remove(tmpPath)
					cleanupUpload()
					return out, importPayloadTooLargeProblem(scope, limit), nil
				}
				if copyErr != nil || closeFileErr != nil {
					_ = os.Remove(tmpPath)
					cleanupUpload()
					return out, problem("MALFORMED_REQUEST"), nil
				}
				if written == 0 {
					_ = os.Remove(tmpPath)
					cleanupUpload()
					return out, invalid("/file"), nil
				}
				out.filePath = tmpPath
				out.fileSize = written
				out.sha256 = hex.EncodeToString(hasher.Sum(nil))
				if filename := strings.TrimSpace(part.FileName()); filename != "" {
					out.fileName = filename
				}
				continue
			}

			var data []byte
			var readErr error
			if limit > 0 {
				data, readErr = io.ReadAll(io.LimitReader(part, limit+1))
			} else {
				data, readErr = io.ReadAll(part)
			}
			_ = part.Close()
			if limit > 0 && int64(len(data)) > limit {
				cleanupUpload()
				return out, importPayloadTooLargeProblem(scope, limit), nil
			}
			if readErr != nil {
				cleanupUpload()
				return out, problem("MALFORMED_REQUEST"), nil
			}
			if len(data) == 0 {
				cleanupUpload()
				return out, invalid("/file"), nil
			}
			out.file = data
			out.fileSize = int64(len(data))
			out.sha256 = transfer.SHA256Hex(data)
			if filename := strings.TrimSpace(part.FileName()); filename != "" {
				out.fileName = filename
			}
			continue
		}
		value, readErr := io.ReadAll(io.LimitReader(part, importMaxFieldBytes+1))
		_ = part.Close()
		if readErr != nil || len(value) > importMaxFieldBytes {
			cleanupUpload()
			return out, invalid("/" + name), nil
		}
		text := strings.TrimSpace(string(value))
		if name == "selectedLocales" {
			if out.multiFields == nil {
				out.multiFields = map[string][]string{}
			}
			out.multiFields[name] = append(out.multiFields[name], text)
			if _, exists := out.fields[name]; !exists {
				out.fields[name] = text
			}
			continue
		}
		if _, duplicate := out.fields[name]; duplicate {
			cleanupUpload()
			return out, invalid("/" + name), nil
		}
		out.fields[name] = text
		if name == "fileName" && text != "" {
			out.fileName = text
		}
	}
	if s.objects != nil {
		if s.wire.importUploads == nil {
			s.wire.importUploads = map[string]importMultipart{}
		}
		s.wire.importUploads[scope] = out
	}
	return out, nil, nil
}

// importFormatOfFile sniffs the provider format from a disk-backed upload
// without reading multi-GiB archives into RAM.
func importFormatOfFile(fileName, filePath string, fileSize int64) string {
	ext := strings.ToLower(path.Ext(strings.TrimSpace(fileName)))
	f, err := os.Open(filePath)
	if err != nil {
		return ""
	}
	header := make([]byte, 4)
	n, _ := io.ReadFull(f, header)
	_ = f.Close()
	isZip := n == 4 && bytes.HasPrefix(header, []byte("PK\x03\x04"))
	switch ext {
	case ".md", ".markdown":
		if isZip {
			return ""
		}
		if fileSize > ImportSingleFileLimit {
			// Let the caller return 413 single_file rather than buffering an oversized file.
			return "markdown"
		}
		raw, readErr := os.ReadFile(filePath)
		if readErr != nil || !utf8.Valid(raw) {
			return ""
		}
		return "markdown"
	case ".docx":
		if !isZip || !docxFileLooksValid(filePath) {
			return ""
		}
		return "docx"
	case ".zip":
		if !isZip {
			return ""
		}
		return "archive_markdown"
	case ".dfpkg":
		if !isZip {
			return ""
		}
		return "native_package"
	default:
		return ""
	}
}

func importFormatOfUpload(fileName string, upload importMultipart) string {
	if upload.filePath != "" {
		return importFormatOfFile(fileName, upload.filePath, upload.fileSize)
	}
	return importFormatOf(fileName, upload.file)
}

func docxFileLooksValid(filePath string) bool {
	zr, err := zip.OpenReader(filePath)
	if err != nil {
		return false
	}
	defer func() { _ = zr.Close() }()
	for _, entry := range zr.File {
		if entry.Name == "word/document.xml" {
			return true
		}
	}
	return false
}

// importFormatOf sniffs the provider format from the filename and the bytes
// together: the name alone never selects a parser, and a name/bytes mismatch
// is 422 IMPORT_UNSUPPORTED_FORMAT.
func importFormatOf(fileName string, data []byte) string {
	ext := strings.ToLower(path.Ext(strings.TrimSpace(fileName)))
	isZip := len(data) >= 4 && bytes.HasPrefix(data, []byte("PK\x03\x04"))
	switch ext {
	case ".md", ".markdown":
		if isZip || !utf8.Valid(data) {
			return ""
		}
		return "markdown"
	case ".docx":
		if !isZip || !docxPackageLooksValid(data) {
			return ""
		}
		return "docx"
	case ".zip":
		if !isZip {
			return ""
		}
		return "archive_markdown"
	case ".dfpkg":
		if !isZip {
			return ""
		}
		return "native_package"
	default:
		return ""
	}
}

// docxPackageLooksValid confirms the central directory really carries the main
// OOXML part, so a renamed plain ZIP cannot pass as Word.
func docxPackageLooksValid(data []byte) bool {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return false
	}
	for _, entry := range zr.File {
		if entry.Name == "word/document.xml" {
			return true
		}
	}
	return false
}

// parsedImport is the transport-neutral result of one synchronous parse.
type parsedImport struct {
	format         string
	suggestedTitle string
	body           map[string]any
	images         []coreapi.ImportImageRef
	imageBytes     map[string][]byte
	warnings       []coreapi.ImportWarning
	sourceSha256   string
	byteSize       int
}

// parseSingleImport parses one .md or .docx upload. `fileName` only supplies
// the title fallback; the format selects the parser.
func parseSingleImport(format, fileName string, data []byte) (parsedImport, error) {
	switch format {
	case "markdown":
		parsed, err := markdown.Parse(data, markdown.ParseOptions{FileName: fileName, EntryPath: fileName})
		if err != nil {
			return parsedImport{}, err
		}
		return parsedImport{
			format: "markdown", suggestedTitle: parsed.SuggestedTitle, body: parsed.Body,
			images: source.ToCoreAPIImportImageRefs(parsed.Images), imageBytes: parsed.ImageBytes, warnings: source.ToCoreAPIImportWarnings(parsed.Warnings),
			sourceSha256: parsed.SourceSHA256, byteSize: parsed.ByteSize,
		}, nil
	case "docx":
		parsed, err := docx.Parse(data, docx.ParseOptions{FileName: fileName, EntryPath: fileName})
		if err != nil {
			return parsedImport{}, err
		}
		return parsedImport{
			format: "docx", suggestedTitle: parsed.SuggestedTitle, body: parsed.Body,
			images: source.ToCoreAPIImportImageRefs(parsed.Images), imageBytes: parsed.ImageBytes, warnings: source.ToCoreAPIImportWarnings(parsed.Warnings),
			sourceSha256: parsed.SourceSHA256, byteSize: parsed.ByteSize,
		}, nil
	default:
		return parsedImport{}, errImportFormatUnsupported
	}
}

var errImportFormatUnsupported = errors.New("core: unsupported import format")

// importImagesPreview fills resolvedAssetId for references whose exact bytes
// already exist in the Project. Nothing is written: it is a read-only
// deduplication probe telling the client what a commit would reuse. Every other
// reference is set to an explicit null (an unspecified nullable would serialize
// as an empty id and violate the contract's Id pattern).
func (s *projectSession) importImagesPreview(project string, parsed *parsedImport) ([]coreapi.ImportWarning, error) {
	warnings := append([]coreapi.ImportWarning{}, parsed.warnings...)
	nullRef := importNullableID("")
	for i := range parsed.images {
		ref := &parsed.images[i]
		ref.ResolvedAssetId = nullRef
		var data []byte
		if ref.Kind != coreapi.ImportImageKindExternal {
			data = parsed.imageBytes[string(ref.PlaceholderAssetId)]
		}
		if len(data) == 0 {
			continue
		}
		existing, hit, err := findImportAsset(s.ctx, s.tx, project, transfer.SHA256Hex(data))
		if err != nil {
			return nil, err
		}
		if !hit {
			continue
		}
		ref.ResolvedAssetId = importNullableID(existing)
		if len(warnings) < transfer.MaxImportWarnings {
			warnings = append(warnings, source.NewCoreAPIImportWarning(coreapi.ImportWarningImageDeduplicated,
				fmt.Sprintf("image %q already exists in this Project as Asset %s and will be reused", ref.SourceRef, existing), ref.SourceRef))
		}
	}
	return warnings, nil
}

// singleDocumentPreview assembles the frozen SingleDocumentImportPreview.
func singleDocumentPreview(parsed parsedImport, warnings []coreapi.ImportWarning) (coreapi.SingleDocumentImportPreview, error) {
	previewBody, err := source.ToCoreAPIKDoc(parsed.body)
	if err != nil {
		return coreapi.SingleDocumentImportPreview{}, err
	}
	images := parsed.images
	if images == nil {
		images = []coreapi.ImportImageRef{}
	}
	return coreapi.SingleDocumentImportPreview{
		Mode:           coreapi.SingleDocumentImportPreviewModeSingle,
		Format:         coreapi.SingleDocumentImportPreviewFormat(parsed.format),
		SuggestedTitle: parsed.suggestedTitle,
		Body:           previewBody,
		Images:         images,
		Warnings:       ImportWarningsOrEmpty(warnings),
		SourceSha256:   parsed.sourceSha256,
		ByteSize:       parsed.byteSize,
	}, nil
}

// spaceImportScope is the resolved, authorized target of one Space import.
type spaceImportScope struct {
	project, space, spaceRole string
}

// authorizeSpaceImport performs the full Space-scoped admission: Project
// admission, a masked 404 for an invisible Space, the Editor/Administrator
// boundary and the archived 409.
func (s *projectSession) authorizeSpaceImport(spaceID string, write bool) (spaceImportScope, *projectResponse, error) {
	var scope spaceImportScope
	if !idPattern.MatchString(spaceID) {
		return scope, invalid("/spaceId"), nil
	}
	project, reject, err := s.spaceProject(spaceID)
	if reject != nil || err != nil {
		return scope, reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return scope, reject, err
	}
	space, reject, err := s.loadSpace(spaceID, project, write)
	if reject != nil || err != nil {
		return scope, reject, err
	}
	scope = spaceImportScope{project: project, space: spaceID, spaceRole: space.role}
	if !canBulkExport(space.role) {
		// The same Editor/Administrator boundary as bulk export: a Reviewer may
		// edit a draft but must not import (ADR-061 D6).
		return scope, problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || space.lifecycle == "archived" {
		return scope, problem("ARCHIVED"), nil
	}
	return scope, nil, nil
}

// previewSpaceImport implements POST /spaces/{spaceId}/import/preview.
func (s *projectSession) previewSpaceImport(spaceID string, reader *multipart.Reader) (*projectResponse, error) {
	scope, reject, err := s.authorizeSpaceImport(spaceID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	cfg := s.api.transferConfig()
	upload, reject, err := s.readImportMultipart(reader, map[string]bool{
		"file": true, "fileName": true, "contentSha256": true,
	}, cfg.ImportArchiveMaxBytes, "archive_upload")
	if reject != nil || err != nil {
		return reject, err
	}
	if upload.fileName == "" {
		return invalid("/fileName"), nil
	}
	format := importFormatOfUpload(upload.fileName, upload)
	if format == "" {
		return importUnsupportedFormatProblem(), nil
	}
	if digest := upload.value("contentSha256"); digest != "" {
		if !sha256Pattern.MatchString(digest) || digest != upload.digest() {
			return invalid("/contentSha256"), nil
		}
	}
	if format != "archive_markdown" && format != "native_package" && upload.size() > ImportSingleFileLimit {
		return importPayloadTooLargeProblem("single_file", ImportSingleFileLimit), nil
	}
	if format == "native_package" {
		return s.stageNativeSpaceImport(scope, key, upload)
	}
	if format != "archive_markdown" {
		rawBytes, readErr := upload.readSmallBytes()
		if readErr != nil {
			return nil, readErr
		}
		parsed, parseErr := parseSingleImport(format, upload.fileName, rawBytes)
		if parseErr != nil {
			return invalid("/file"), nil
		}
		warnings, probeErr := s.importImagesPreview(scope.project, &parsed)
		if probeErr != nil {
			return nil, probeErr
		}
		preview, previewErr := singleDocumentPreview(parsed, warnings)
		if previewErr != nil {
			return invalid("/file"), nil
		}
		return &projectResponse{status: http.StatusOK, body: preview}, nil
	}
	return s.stageArchiveImport(scope, key, upload)
}

// archiveStageSummary is the durable summary of one staged archive preview: the
// RustFS staging key, the statistics the preview answered and the replay keys.
// The job row keeps its artifact tuple empty — that tuple is reserved for
// produced export bytes.
type archiveStageSummary struct {
	RequestKind        string                        `json:"requestKind"`
	IdempotencyKey     string                        `json:"idempotencyKey"`
	RequestFingerprint string                        `json:"requestFingerprint"`
	StorageKey         string                        `json:"storageKey"`
	FileName           string                        `json:"fileName"`
	SourceSha256       string                        `json:"sourceSha256"`
	ByteSize           int                           `json:"byteSize"`
	DocumentCount      int                           `json:"documentCount"`
	FolderCount        int                           `json:"folderCount"`
	ImageCount         int                           `json:"imageCount"`
	LinkStats          coreapi.ImportLinkStats       `json:"linkStats"`
	Tree               []coreapi.ImportTreeNode      `json:"tree"`
	Warnings           []coreapi.ImportWarning       `json:"warnings"`
	BlockingErrors     []coreapi.ImportBlockingError `json:"blockingErrors"`
}

// stageArchiveImport parses a Markdown archive, stages the original bytes under
// transfer/imports/<orgId>/<jobId>/upload.zip for one hour and records the
// pending_confirm job. A structurally unsafe archive is answered 200 with
// state=blocked and no staging id, so it can never be committed.
func (s *projectSession) stageArchiveImport(scope spaceImportScope, key string, upload importMultipart) (*projectResponse, error) {
	fingerprint := digest("archive-preview|" + upload.fileName + "|" + upload.digest())
	if replay, hit, err := s.findStagedArchivePreview(scope.project, key, fingerprint); err != nil || hit != nil {
		if hit != nil {
			return hit, nil
		}
		if replay != nil {
			return replay, nil
		}
		return nil, err
	}
	cfg := s.api.transferConfig()
	parseOpts := markdown.ArchiveParseOptions{
		MaxCompressedBytes:   cfg.ImportArchiveMaxBytes,
		MaxUncompressedBytes: cfg.ImportArchiveMaxUncompressedBytes,
		MaxDocuments:         cfg.ImportMaxDocuments,
		MaxFiles:             cfg.ImportMaxFiles,
		SkipImageBytes:       true,
	}
	var (
		parsed *markdown.ParsedArchive
		err    error
	)
	if upload.filePath != "" && s.wire != nil && s.wire.importArchivePreviews != nil {
		parsed = s.wire.importArchivePreviews[upload.filePath]
	}
	if parsed == nil {
		if upload.filePath != "" {
			f, openErr := os.Open(upload.filePath)
			if openErr != nil {
				return nil, openErr
			}
			parsed, err = markdown.ParseArchiveReader(f, upload.fileSize, upload.sha256, parseOpts)
			_ = f.Close()
		} else {
			parsed, err = markdown.ParseArchive(upload.file, parseOpts)
		}
		if err != nil {
			return importArchiveUnsafeProblem(), nil
		}
		if upload.filePath != "" && s.wire != nil {
			if s.wire.importArchivePreviews == nil {
				s.wire.importArchivePreviews = map[string]*markdown.ParsedArchive{}
			}
			s.wire.importArchivePreviews[upload.filePath] = parsed
		}
	}
	if parsed.State != transfer.ImportArchiveStateReady {
		// Fully explained but not committable: no staging id, no object, no row.
		return &projectResponse{status: http.StatusOK, body: source.ToCoreAPIArchiveImportPreview(parsed.ToArchiveImportPreview(nil, nil))}, nil
	}
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	var orgID string
	if err := s.tx.QueryRow(s.ctx, "SELECT organization_id FROM projects WHERE id=$1", scope.project).Scan(&orgID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	jobID := s.plannedID("space-import-preview", "trj")
	expiresAt := time.Now().Add(ImportPreviewTTL)
	storageKey := s.storage.Key("transfer/imports/" + orgID + "/" + jobID + "/upload.zip")
	// The package is stored between the validation and the authoritative
	// transaction, never while one is open.
	var putErr error
	if upload.filePath != "" {
		putErr = s.putFile(storageKey, upload.filePath, upload.fileSize, upload.sha256, "application/zip")
	} else {
		putErr = s.put(storageKey, upload.file, "application/zip")
	}
	if putErr != nil {
		if errors.Is(putErr, errStagedObjectsChanged) {
			return nil, putErr
		}
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	s.stageObjectCleanup(storageKey)
	preview := source.ToCoreAPIArchiveImportPreview(parsed.ToArchiveImportPreview(&jobID, &expiresAt))
	summary := archiveStageSummary{
		RequestKind: importPreviewRequest, IdempotencyKey: key, RequestFingerprint: fingerprint,
		StorageKey: storageKey, FileName: upload.fileName,
		SourceSha256: parsed.SourceSHA256, ByteSize: parsed.ByteSize,
		DocumentCount: parsed.DocumentCount, FolderCount: parsed.FolderCount,
		ImageCount: parsed.ImageCount, LinkStats: source.ToCoreAPIImportLinkStats(parsed.LinkStats), Tree: preview.Tree,
		Warnings: preview.Warnings, BlockingErrors: preview.BlockingErrors,
	}
	summaryRaw, err := json.Marshal(summary)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `
 INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,created_by_user_id,
  direction,job_type,status,input_payload,preview_payload,expires_at,progress_current,progress_total)
 VALUES($1,$2,$3,$4,$5,'import','import_markdown_zip','pending_confirm','{}'::jsonb,$6::jsonb,$7,0,$8)`,
		jobID, orgID, scope.project, scope.space, s.principal, string(summaryRaw), expiresAt, parsed.DocumentCount); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: preview}, nil
}

// findStagedArchivePreview returns the retained preview for a repeated
// Idempotency-Key inside its 24-hour replay window. A different fingerprint is
// IDEMPOTENCY_KEY_REUSED; an unknown key reports neither.
func (s *projectSession) findStagedArchivePreview(project, key, fingerprint string) (*projectResponse, *projectResponse, error) {
	var existingID, existingFP string
	err := s.tx.QueryRow(s.ctx, `SELECT id,COALESCE(preview_payload->>'requestFingerprint','')
 FROM document_transfer_jobs
 WHERE project_id=$1 AND created_by_user_id=$2
   AND COALESCE(preview_payload->>'requestKind','')=$3
   AND COALESCE(preview_payload->>'idempotencyKey','')=$4
   AND created_at > clock_timestamp()-interval '24 hours'
 ORDER BY created_at DESC, id DESC LIMIT 1`, project, s.principal, importPreviewRequest, key).
		Scan(&existingID, &existingFP)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if existingFP != fingerprint {
		return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	row, reject, err := s.loadTransferJob(existingID, project)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	preview, err := stagedArchivePreview(row)
	if err != nil {
		return nil, nil, err
	}
	return nil, &projectResponse{status: http.StatusOK, body: preview}, nil
}

// stagedArchivePreview reconstructs the exact ordered preview of a staged job,
// so a replay answers the same body including the same previewJobId.
func stagedArchivePreview(row transferJobRow) (coreapi.ArchiveImportPreview, error) {
	var stored archiveStageSummary
	if len(row.previewPayload) == 0 || json.Unmarshal(row.previewPayload, &stored) != nil ||
		stored.StorageKey == "" || stored.SourceSha256 == "" {
		return coreapi.ArchiveImportPreview{}, errors.New("staged archive preview is unreadable")
	}
	tree := stored.Tree
	if tree == nil {
		tree = []coreapi.ImportTreeNode{}
	}
	blocking := stored.BlockingErrors
	if blocking == nil {
		blocking = []coreapi.ImportBlockingError{}
	}
	return coreapi.ArchiveImportPreview{
		Mode:           coreapi.ArchiveImportPreviewModeArchive,
		State:          coreapi.ImportArchiveStateReady,
		Format:         coreapi.ArchiveImportPreviewFormatArchiveMarkdown,
		Tree:           tree,
		DocumentCount:  stored.DocumentCount,
		FolderCount:    stored.FolderCount,
		ImageCount:     stored.ImageCount,
		LinkStats:      stored.LinkStats,
		Warnings:       ImportWarningsOrEmpty(stored.Warnings),
		BlockingErrors: blocking,
		SourceSha256:   stored.SourceSha256,
		ByteSize:       stored.ByteSize,
		PreviewJobId:   nullable.NewNullableWithValue(coreapi.Id(row.id)),
		ExpiresAt:      nullable.NewNullableWithValue(row.expiresAt.UTC()),
	}, nil
}

// commitSpaceImport implements POST /spaces/{spaceId}/import/commit.
func (s *projectSession) commitSpaceImport(spaceID string, reader *multipart.Reader) (*projectResponse, error) {
	scope, reject, err := s.authorizeSpaceImport(spaceID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	cfg := s.api.transferConfig()
	upload, reject, err := s.readImportMultipart(reader, map[string]bool{
		"source": true, "locale": true, "audience": true, "parentNodeId": true,
		"position": true, "assetFolderId": true, "importExternalImages": true,
		"previewJobId": true, "file": true, "fileName": true, "sourceSha256": true,
		"title": true, "slug": true, "snippetFallbackMode": true,
	}, cfg.ImportArchiveMaxBytes, "archive_upload")
	if reject != nil || err != nil {
		return reject, err
	}
	switch upload.value("source") {
	case "single_file":
		return s.commitSingleFile(scope, key, upload)
	case "archive_preview":
		return s.commitArchivePreview(scope, key, upload)
	case "native_package_preview":
		return s.commitNativeSpacePreview(scope, key, upload)
	default:
		return invalid("/source"), nil
	}
}

// singleFileCommitOptions is the validated shape of a synchronous commit.
type singleFileCommitOptions struct {
	locale, audience   string
	title              string
	slug               string
	parentNodeID       *string
	position           *int
	assetFolderID      string
	importExternalImgs bool
}

func parseImportBool(upload importMultipart, name string, fallback bool) (bool, *projectResponse) {
	raw, ok := upload.fields[name]
	if !ok {
		return fallback, nil
	}
	switch strings.ToLower(raw) {
	case "true", "1":
		return true, nil
	case "false", "0":
		return false, nil
	default:
		return fallback, invalid("/" + name)
	}
}

func audienceAllowed(value string) bool {
	switch value {
	case "Public", "Customer", "Partner", "Internal", "Private":
		return true
	}
	return false
}

// parseSingleFileCommit validates the single_file commit strictly: the source
// shape is closed, so a staged-archive field or a missing digest is 422 at its
// own pointer.
func parseSingleFileCommit(upload importMultipart) (singleFileCommitOptions, *projectResponse) {
	var options singleFileCommitOptions
	if !upload.hasFile() || upload.value("fileName") == "" {
		return options, invalid("/file")
	}
	if upload.value("sourceSha256") == "" {
		return options, invalid("/sourceSha256")
	}
	if upload.value("previewJobId") != "" {
		return options, invalid("/source")
	}
	var reject *projectResponse
	if options.importExternalImgs, reject = parseImportBool(upload, "importExternalImages", true); reject != nil {
		return options, reject
	}
	options.locale = upload.value("locale")
	if !localePattern.MatchString(options.locale) {
		return options, invalid("/locale")
	}
	options.audience = upload.value("audience")
	if !audienceAllowed(options.audience) {
		return options, invalid("/audience")
	}
	options.title = strings.TrimSpace(upload.value("title"))
	if runes := utf8.RuneCountInString(options.title); runes < 1 || runes > 200 {
		return options, invalid("/title")
	}
	if raw := upload.value("slug"); raw != "" {
		if len(raw) > maxContentSlug || !contentSlugPattern.MatchString(raw) {
			return options, invalid("/slug")
		}
		options.slug = raw
	}
	if raw := upload.value("parentNodeId"); raw != "" {
		if !idPattern.MatchString(raw) {
			return options, invalid("/parentNodeId")
		}
		parent := raw
		options.parentNodeID = &parent
	}
	if raw := upload.value("position"); raw != "" {
		position, err := strconv.Atoi(raw)
		if err != nil || position < 1 {
			return options, invalid("/position")
		}
		options.position = &position
	}
	options.assetFolderID = upload.value("assetFolderId")
	if options.assetFolderID != "" && !idPattern.MatchString(options.assetFolderID) {
		return options, invalid("/assetFolderId")
	}
	return options, nil
}

// commitSingleFile creates one draft Document synchronously, images included.
func (s *projectSession) commitSingleFile(scope spaceImportScope, key string, upload importMultipart) (*projectResponse, error) {
	options, reject := parseSingleFileCommit(upload)
	if reject != nil {
		return reject, nil
	}
	format := importFormatOfUpload(upload.value("fileName"), upload)
	if format == "" || format == "archive_markdown" {
		return importUnsupportedFormatProblem(), nil
	}
	if upload.size() > ImportSingleFileLimit {
		return importPayloadTooLargeProblem("single_file", ImportSingleFileLimit), nil
	}
	sourceSha := upload.digest()
	if upload.value("sourceSha256") != sourceSha {
		return invalid("/sourceSha256"), nil
	}
	fingerprint := digest("single-commit|" + upload.value("fileName") + "|" + sourceSha + "|" +
		options.locale + "|" + options.audience + "|" + options.title + "|" + options.slug + "|" +
		options.assetFolderID + "|" + strconv.FormatBool(options.importExternalImgs))
	if replay, hit, err := s.findImportDocumentCreateReplay(scope.space, key, fingerprint); err != nil || hit != nil {
		if hit != nil {
			return hit, nil
		}
		if replay != nil {
			return replay, nil
		}
		return nil, err
	}
	rawBytes, readErr := upload.readSmallBytes()
	if readErr != nil {
		return nil, readErr
	}
	parsed, err := parseSingleImport(format, upload.value("fileName"), rawBytes)
	if err != nil {
		return invalid("/file"), nil
	}
	folder, reject, err := resolveImportAssetFolder(s.ctx, s.tx, scope.project, options.assetFolderID)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject, err := s.validateTargetParent(scope.space, "", "document", options.parentNodeID, 1); reject != nil || err != nil {
		return reject, err
	}
	siblings, err := s.listSiblingNodes(scope.space, options.parentNodeID, "")
	if err != nil {
		return nil, err
	}
	position := len(siblings) + 1
	if options.position != nil {
		if *options.position > len(siblings)+1 {
			return invalid("/position"), nil
		}
		position = *options.position
	}
	// The Core change audit must name a frozen operation before the first write,
	// including the image Asset inserts below.
	if err := s.setAuditOperation("document-create"); err != nil {
		return nil, err
	}
	pipeline := newImportImagePipeline(s.ctx, s.tx, s.storage, s.api.assetFetchHTTPClient)
	// The imported objects are written outside this transaction.
	pipeline.session = s
	committed := false
	defer func() {
		if !committed {
			pipeline.rollback()
		}
	}()
	images, err := pipeline.resolve(scope.project, folder, parsed.images, parsed.imageBytes, options.importExternalImgs)
	if err != nil {
		return nil, err
	}
	body, err := replaceImportImagePlaceholders(parsed.body, images.AssetIDs, parsed.images)
	if err != nil {
		return invalid("/file"), nil
	}
	if !s.validKDocForWrite(body) {
		return invalid("/file"), nil
	}
	if reject, err := s.validateInlineDocumentTargets(scope.project, body, "/file"); reject != nil || err != nil {
		return reject, err
	}
	var explicitSlug *string
	if options.slug != "" {
		explicitSlug = &options.slug
	}
	slug, err := s.allocateContentSlug(scope.space, options.title, "document", explicitSlug)
	if err != nil {
		return contentSlugWriteError(err)
	}
	if _, err := s.tx.Exec(s.ctx, "DELETE FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3",
		s.principal, scope.space, key); err != nil {
		return nil, err
	}
	documentID := newEntityID("d")
	version := randomSecretToken()
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
 VALUES($1,$2,$3,$4,$5)`, documentID, scope.project, scope.space, version, slug); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, documentID, options.locale); err != nil {
		return nil, err
	}
	bodyRaw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6)`, documentID, options.locale, randomSecretToken(), options.title, options.audience, bodyRaw); err != nil {
		return nil, err
	}
	if position <= len(siblings) {
		if err := s.insertAndRenumberSiblings(scope.space, options.parentNodeID, position); err != nil {
			return nil, err
		}
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
 VALUES($1,$2,'document',$3,$4,$1,$5)`, documentID, scope.space, options.parentNodeID, position, randomSecretToken()); err != nil {
		return nil, err
	}
	row, reject, err := s.loadDocument(documentID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	draft, err := s.draftRepresentation(documentID, options.locale, row.role())
	if err != nil {
		return nil, err
	}
	warnings := mergeImportWarnings(parsed.warnings, images.Warnings)
	imported := coreapi.ImportedDocument{
		DocumentId:         coreapi.Id(documentID),
		ProjectId:          scope.project,
		SpaceId:            scope.space,
		Locale:             coreapi.Locale(options.locale),
		Title:              coreapi.Name(options.title),
		Slug:               coreapi.ContentSlug(slug),
		ParentNodeId:       importParentNodeID(options.parentNodeID),
		Position:           position,
		WorkingCopyVersion: draft.WorkingCopyVersion,
		Warnings:           warnings,
	}
	response := &projectResponse{status: http.StatusCreated, body: imported, etag: strconv.Quote(draft.WorkingCopyVersion)}
	createdRaw, err := json.Marshal(imported)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO document_create_requests(principal_id,space_id,request_key,fingerprint,document_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
		s.principal, scope.space, key, fingerprint, documentID, createdRaw, response.etag); err != nil {
		return nil, err
	}
	committed = true
	return response, nil
}

// findImportDocumentCreateReplay returns the exact retained Created response of a
// repeated single-file commit. It shares the createDocument replay table, so an
// import key and a create key of the same principal+Space can never describe
// different intents without an IDEMPOTENCY_KEY_REUSED answer.
func (s *projectSession) findImportDocumentCreateReplay(space, key, fingerprint string) (*projectResponse, *projectResponse, error) {
	var storedFingerprint, documentID, storedETag string
	var storedBody []byte
	err := s.tx.QueryRow(s.ctx, `SELECT fingerprint,document_id,response_body,response_etag
 FROM document_create_requests
 WHERE principal_id=$1 AND space_id=$2 AND request_key=$3
   AND completed_at > clock_timestamp()-interval '24 hours'`, s.principal, space, key).
		Scan(&storedFingerprint, &documentID, &storedBody, &storedETag)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	if storedFingerprint != fingerprint {
		return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	var imported coreapi.ImportedDocument
	if len(storedBody) == 0 || json.Unmarshal(storedBody, &imported) != nil || imported.DocumentId == "" {
		return nil, nil, errors.New("retained import create replay is unreadable")
	}
	// Reauthorize the created identity: a member removed since the first success
	// must not keep reading the imported draft.
	row, reject, err := s.loadDocument(documentID, false)
	if reject != nil || err != nil {
		return nil, reject, err
	}
	if !canBulkExport(row.role()) {
		return nil, problem("FORBIDDEN"), nil
	}
	if row.projectArchived || row.spaceArchived {
		return nil, problem("ARCHIVED"), nil
	}
	return nil, &projectResponse{status: http.StatusCreated, body: imported, etag: storedETag}, nil
}

// archiveCommitOptions is the validated shape of an archive commit.
type archiveCommitOptions struct {
	locale, audience     string
	parentNodeID         string
	assetFolderID        string
	importExternalImages bool
}

func parseArchiveCommitOptions(upload importMultipart) (archiveCommitOptions, *projectResponse) {
	options := archiveCommitOptions{}
	var reject *projectResponse
	if options.importExternalImages, reject = parseImportBool(upload, "importExternalImages", true); reject != nil {
		return options, reject
	}
	options.locale = upload.value("locale")
	if !localePattern.MatchString(options.locale) {
		return options, invalid("/locale")
	}
	options.audience = upload.value("audience")
	if !audienceAllowed(options.audience) {
		return options, invalid("/audience")
	}
	if raw := upload.value("parentNodeId"); raw != "" {
		if !idPattern.MatchString(raw) {
			return options, invalid("/parentNodeId")
		}
		options.parentNodeID = raw
	}
	if raw := upload.value("assetFolderId"); raw != "" {
		if !idPattern.MatchString(raw) {
			return options, invalid("/assetFolderId")
		}
		options.assetFolderID = raw
	}
	return options, nil
}

// commitArchivePreview advances one staged archive job from pending_confirm to
// queued and writes the Worker dispatch event in this same transaction.
func (s *projectSession) commitArchivePreview(scope spaceImportScope, key string, upload importMultipart) (*projectResponse, error) {
	if upload.hasFile() || upload.value("fileName") != "" || upload.value("title") != "" ||
		upload.value("slug") != "" || upload.value("sourceSha256") != "" || upload.value("position") != "" {
		return invalid("/source"), nil
	}
	previewJobID := upload.value("previewJobId")
	if previewJobID == "" || !idPattern.MatchString(previewJobID) {
		return invalid("/previewJobId"), nil
	}
	options, reject := parseArchiveCommitOptions(upload)
	if reject != nil {
		return reject, nil
	}
	fingerprint := digest("archive-commit|" + previewJobID + "|" + options.locale + "|" +
		options.audience + "|" + options.parentNodeID + "|" + options.assetFolderID + "|" +
		strconv.FormatBool(options.importExternalImages))
	row, reject, err := s.loadTransferJob(previewJobID, scope.project)
	if reject != nil || err != nil {
		if reject != nil && reject.status == http.StatusNotFound {
			// The contract answers one 410 for an unknown, foreign, used or elapsed
			// preview: re-upload is the only recovery.
			return importPreviewExpiredProblem(), nil
		}
		return reject, err
	}
	if row.direction != "import" || row.jobType != "import_markdown_zip" ||
		row.space == nil || *row.space != scope.space || row.createdBy == nil || *row.createdBy != s.principal {
		return importPreviewExpiredProblem(), nil
	}
	switch coreapi.TransferJobStatus(row.status) {
	case coreapi.TransferJobStatusPendingConfirm:
		if !time.Now().Before(row.expiresAt) {
			return importPreviewExpiredProblem(), nil
		}
	case coreapi.TransferJobStatusQueued, coreapi.TransferJobStatusRunning,
		coreapi.TransferJobStatusSucceeded, coreapi.TransferJobStatusFailed:
		// Already committed once: an identical re-sent intent replays the job, any
		// other key is refused exactly like an expired preview.
		if replay, hit, err := replayCommittedArchive(row, s.principal, key, fingerprint); err != nil || hit != nil {
			if hit != nil {
				return hit, nil
			}
			if replay != nil {
				return replay, nil
			}
			return nil, err
		}
		return importPreviewExpiredProblem(), nil
	default:
		return importPreviewExpiredProblem(), nil
	}
	var stored archiveStageSummary
	if len(row.previewPayload) == 0 || json.Unmarshal(row.previewPayload, &stored) != nil {
		return importPreviewExpiredProblem(), nil
	}
	if reject, err := s.validateTargetParent(scope.space, "", "folder", optionalImportParent(options.parentNodeID), 1); reject != nil || err != nil {
		return reject, err
	}
	if options.assetFolderID != "" {
		if _, reject, err := resolveImportAssetFolder(s.ctx, s.tx, scope.project, options.assetFolderID); reject != nil || err != nil {
			return reject, err
		}
	}
	payload := map[string]any{
		"locale":               options.locale,
		"audience":             options.audience,
		"parentNodeId":         options.parentNodeID,
		"assetFolderId":        options.assetFolderID,
		"importExternalImages": options.importExternalImages,
		"spaceId":              scope.space,
		"organizationId":       row.organization,
		"fileName":             stored.FileName,
		"sourceSha256":         stored.SourceSha256,
		"storageKey":           stored.StorageKey,
		"progressTotal":        stored.DocumentCount,
		"_idempotencyKey":      key,
		"_requestFingerprint":  fingerprint,
	}
	payloadRaw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	updated, err := scanTransferJob(s.tx.QueryRow(s.ctx, `UPDATE document_transfer_jobs
 SET status='queued',input_payload=$2::jsonb,progress_current=0,progress_total=$3,
     available_at=clock_timestamp(),updated_at=clock_timestamp()
 WHERE id=$1 AND status='pending_confirm'
 RETURNING `+transferJobColumns, previewJobID, string(payloadRaw), stored.DocumentCount))
	if errors.Is(err, pgx.ErrNoRows) {
		return importPreviewExpiredProblem(), nil
	}
	if err != nil {
		return nil, err
	}
	event := map[string]any{
		"jobId":          updated.id,
		"jobType":        updated.jobType,
		"direction":      "import",
		"organizationId": updated.organization,
		"projectId":      updated.project,
		"spaceId":        scope.space,
		"actorId":        s.principal,
		"operation":      "transfer-job-create",
	}
	eventRaw, err := json.Marshal(event)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `INSERT INTO outbox_events (id,project_id,event_type,aggregate_id,payload,occurred_at)
 VALUES ($1,$2,'transfer.job.v1',$3,$4::jsonb,clock_timestamp())`,
		newEntityID("evt"), scope.project, updated.id, string(eventRaw)); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusAccepted, body: importJobView(updated, s.principal)}, nil
}

// replayCommittedArchive answers an identical re-sent archive commit from the
// job row it already advanced. A different key or fingerprint is refused by the
// caller as IMPORT_PREVIEW_EXPIRED, matching "already committed once".
func replayCommittedArchive(row transferJobRow, principal, key, fingerprint string) (*projectResponse, *projectResponse, error) {
	var input struct {
		IdempotencyKey     string `json:"_idempotencyKey"`
		RequestFingerprint string `json:"_requestFingerprint"`
	}
	if len(row.inputPayload) == 0 || json.Unmarshal(row.inputPayload, &input) != nil {
		return nil, nil, nil
	}
	if input.IdempotencyKey != key {
		return nil, nil, nil
	}
	if input.RequestFingerprint != fingerprint {
		return nil, problem("IDEMPOTENCY_KEY_REUSED"), nil
	}
	return nil, &projectResponse{status: http.StatusAccepted, body: importJobView(row, principal)}, nil
}

// optionalImportParent passes an empty parent as SQL NULL.
func optionalImportParent(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

// importParentNodeID builds the nullable id for ImportedDocument.parentNodeId.
func importParentNodeID(value *string) nullable.Nullable[coreapi.Id] {
	if value == nil {
		return nullable.NewNullNullable[coreapi.Id]()
	}
	return nullable.NewNullableWithValue(coreapi.Id(*value))
}

// documentImportScope is the resolved, authorized target of one Document
// overwrite.
type documentImportScope struct {
	project, document, locale, role, documentKind string
}

// authorizeDocumentImport enforces the ADR-061 D6 boundary for the in-place
// overwrite: a masked 404 for an invisible Document or a missing/archived Locale
// variant (for kdoc), the Editor/Administrator boundary, and the archived
// Project/Space/document 409.
func (s *projectSession) authorizeDocumentImport(documentID, locale string, write bool) (documentImportScope, *projectResponse, error) {
	var scope documentImportScope
	if !idPattern.MatchString(documentID) {
		return scope, invalid("/documentId"), nil
	}
	if !localePattern.MatchString(locale) {
		return scope, invalid("/locale"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL", documentID).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return scope, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return scope, nil, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return scope, reject, err
	}
	row, reject, err := s.loadDocument(documentID, write)
	if reject != nil || err != nil {
		return scope, reject, err
	}
	normalized := normalizeLocale(locale)
	effectiveLocale := normalized
	state := "draft"
	switch row.documentKind {
	case "file":
		if err = s.tx.QueryRow(s.ctx, `SELECT editorial_state::text FROM document_file_states WHERE document_id=$1`, documentID).Scan(&state); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return scope, problem("NOT_FOUND"), nil
			}
			return scope, nil, err
		}
	case "board":
		if err = s.tx.QueryRow(s.ctx, `SELECT editorial_state::text FROM document_board_states WHERE document_id=$1`, documentID).Scan(&state); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return scope, problem("NOT_FOUND"), nil
			}
			return scope, nil, err
		}
	default:
		err = s.tx.QueryRow(s.ctx, `SELECT locale,editorial_state FROM document_variants
 WHERE document_id=$1 AND (locale=$2 OR lower(locale)=lower($2)) AND deleted_at IS NULL
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1 FOR SHARE`, documentID, normalized).Scan(&effectiveLocale, &state)
		if errors.Is(err, pgx.ErrNoRows) {
			return scope, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return scope, nil, err
		}
	}
	role := row.role()
	if !canBulkExport(role) {
		return scope, problem("FORBIDDEN"), nil
	}
	if state == "archived" {
		return scope, problem("ARCHIVED"), nil
	}
	if p.Lifecycle == "archived" || row.projectArchived || row.spaceArchived {
		return scope, problem("ARCHIVED"), nil
	}
	scope = documentImportScope{project: project, document: documentID, locale: effectiveLocale, role: role, documentKind: row.documentKind}
	return scope, nil, nil
}

// previewDocumentImport implements POST /documents/{documentId}/import/preview.
// The ETag quotes the current draft version, exactly the value apply requires.
func (s *projectSession) previewDocumentImport(documentID, locale string, reader *multipart.Reader) (*projectResponse, error) {
	scope, reject, err := s.authorizeDocumentImport(documentID, locale, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, reject, err := s.idempotencyKey(); reject != nil || err != nil {
		return reject, err
	}
	cfg := s.api.transferConfig()
	upload, reject, err := s.readImportMultipart(reader, map[string]bool{
		"file": true, "fileName": true,
	}, cfg.ImportArchiveMaxBytes, "archive_upload")
	if reject != nil || err != nil {
		return reject, err
	}
	if upload.fileName == "" {
		return invalid("/fileName"), nil
	}
	format := importFormatOfUpload(upload.fileName, upload)
	if format == "" || format == "archive_markdown" {
		// An archive is never a single-document overwrite.
		return importUnsupportedFormatFor("markdown", "docx", "native_package"), nil
	}
	if format == "native_package" {
		return s.previewNativeDocumentImport(scope, upload)
	}
	if scope.documentKind != "" && scope.documentKind != "kdoc" {
		return crossKindOverwriteProblem(format, scope.documentKind), nil
	}
	if upload.size() > ImportSingleFileLimit {
		return importPayloadTooLargeProblem("single_file", ImportSingleFileLimit), nil
	}
	rawBytes, readErr := upload.readSmallBytes()
	if readErr != nil {
		return nil, readErr
	}
	parsed, err := parseSingleImport(format, upload.fileName, rawBytes)
	if err != nil {
		return invalid("/file"), nil
	}
	warnings, err := s.importImagesPreview(scope.project, &parsed)
	if err != nil {
		return nil, err
	}
	previewBody, err := source.ToCoreAPIKDoc(parsed.body)
	if err != nil {
		return invalid("/file"), nil
	}
	current, err := s.draftRepresentation(scope.document, scope.locale, scope.role)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	images := parsed.images
	if images == nil {
		images = []coreapi.ImportImageRef{}
	}
	preview := coreapi.DocumentImportPreview{
		DocumentId:         scope.document,
		Locale:             coreapi.Locale(scope.locale),
		Format:             coreapi.DocumentImportPreviewFormat(parsed.format),
		SuggestedTitle:     parsed.suggestedTitle,
		Body:               previewBody,
		Images:             images,
		Warnings:           ImportWarningsOrEmpty(warnings),
		SourceSha256:       parsed.sourceSha256,
		ByteSize:           parsed.byteSize,
		WorkingCopyVersion: current.WorkingCopyVersion,
	}
	return &projectResponse{status: http.StatusOK, body: preview, etag: strconv.Quote(current.WorkingCopyVersion)}, nil
}

// applyDocumentImport implements POST /documents/{documentId}/import/apply: the
// strong If-Match draft overwrite. Only the body is replaced; the title,
// audience, approved Revision, review state and every Publication stay exactly
// as they were, and no Revision is created.
func (s *projectSession) applyDocumentImport(documentID, locale string, ifMatch []string, reader *multipart.Reader) (*projectResponse, error) {
	// Authorization precedes every precondition, exactly like saveWorkingCopy: an
	// invisible Document is 404, a Viewer/Reviewer is 403 and an archived scope is
	// 409 before any If-Match answer. The tag itself is then decided before the
	// body is read, so a missing, weak, list or wildcard value never reaches the
	// parser.
	scope, reject, err := s.authorizeDocumentImport(documentID, locale, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if len(ifMatch) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(ifMatch) != 1 || !etagPattern.MatchString(ifMatch[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if _, reject, err := s.idempotencyKey(); reject != nil || err != nil {
		return reject, err
	}
	cfg := s.api.transferConfig()
	upload, reject, err := s.readImportMultipart(reader, map[string]bool{
		"file": true, "fileName": true, "sourceSha256": true,
		"assetFolderId": true, "importExternalImages": true,
		"selectedLocales": true, "snippetFallbackMode": true,
	}, cfg.ImportArchiveMaxBytes, "archive_upload")
	if reject != nil || err != nil {
		return reject, err
	}
	if !upload.hasFile() || upload.value("fileName") == "" {
		return invalid("/file"), nil
	}
	if upload.value("sourceSha256") == "" {
		return invalid("/sourceSha256"), nil
	}
	format := importFormatOfUpload(upload.value("fileName"), upload)
	if format == "" || format == "archive_markdown" {
		return importUnsupportedFormatFor("markdown", "docx", "native_package"), nil
	}
	sourceSha := upload.digest()
	if upload.value("sourceSha256") != sourceSha {
		return invalid("/sourceSha256"), nil
	}
	if format == "native_package" {
		return s.applyNativeDocumentImport(scope, ifMatch[0], upload)
	}
	if scope.documentKind != "" && scope.documentKind != "kdoc" {
		return crossKindOverwriteProblem(format, scope.documentKind), nil
	}
	if upload.size() > ImportSingleFileLimit {
		return importPayloadTooLargeProblem("single_file", ImportSingleFileLimit), nil
	}
	rawBytes, readErr := upload.readSmallBytes()
	if readErr != nil {
		return nil, readErr
	}
	importExternalImages, reject := parseImportBool(upload, "importExternalImages", true)
	if reject != nil {
		return reject, nil
	}
	assetFolderID := upload.value("assetFolderId")
	if assetFolderID != "" && !idPattern.MatchString(assetFolderID) {
		return invalid("/assetFolderId"), nil
	}
	parsed, err := parseSingleImport(format, upload.value("fileName"), rawBytes)
	if err != nil {
		return invalid("/file"), nil
	}
	// The current draft is the concurrency basis: a stale tag answers the exact
	// existing 412 DOCUMENT_CONFLICT shape the editor conflict dialog consumes.
	current, err := s.draftRepresentation(scope.document, scope.locale, scope.role)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if ifMatch[0] != strconv.Quote(current.WorkingCopyVersion) {
		return s.draftConflict(current, current.ApprovedRevision, true, http.StatusPreconditionFailed)
	}
	folder, reject, err := resolveImportAssetFolder(s.ctx, s.tx, scope.project, assetFolderID)
	if reject != nil || err != nil {
		return reject, err
	}
	// The Core change audit must name a frozen operation before the first write,
	// including the image Asset inserts below.
	if err := s.setAuditOperation("draft-save"); err != nil {
		return nil, err
	}
	pipeline := newImportImagePipeline(s.ctx, s.tx, s.storage, s.api.assetFetchHTTPClient)
	// The imported objects are written outside this transaction.
	pipeline.session = s
	committed := false
	defer func() {
		if !committed {
			pipeline.rollback()
		}
	}()
	images, err := pipeline.resolve(scope.project, folder, parsed.images, parsed.imageBytes, importExternalImages)
	if err != nil {
		return nil, err
	}
	body, err := replaceImportImagePlaceholders(parsed.body, images.AssetIDs, parsed.images)
	if err != nil {
		return invalid("/file"), nil
	}
	if existingRaw, marshalErr := json.Marshal(current.Body); marshalErr == nil {
		var existingBody map[string]any
		if unmarshalErr := json.Unmarshal(existingRaw, &existingBody); unmarshalErr == nil {
			body = transfer.InheritBlockIDs(existingBody, body)
		}
	}
	if !s.validKDocForWrite(body) {
		return invalid("/body"), nil
	}
	if reject, err := s.validateInlineDocumentTargets(scope.project, body, "/body"); reject != nil || err != nil {
		return reject, err
	}
	if reject, err := s.validateSnippetRefs(scope.project, scope.locale, body); reject != nil || err != nil {
		return reject, err
	}
	bodyRaw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE document_working_copies
 SET version=$3,body=$4,updated_at=clock_timestamp()
 WHERE document_id=$1 AND locale=$2`, scope.document, scope.locale, randomSecretToken(), bodyRaw); err != nil {
		return nil, err
	}
	// The Document view carries Locale titles; rotate its metadata basis so an
	// existing list snapshot cannot keep showing the pre-import value.
	if _, err := s.tx.Exec(s.ctx, `UPDATE documents SET metadata_version=$2 WHERE id=$1`,
		scope.document, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := s.draftRepresentation(scope.document, scope.locale, scope.role)
	if err != nil {
		return nil, err
	}
	result := coreapi.DocumentImportApplyResult{
		WorkingCopy:     updated,
		Warnings:        mergeImportWarnings(parsed.warnings, images.Warnings),
		RevisionCreated: false,
	}
	committed = true
	return &projectResponse{status: http.StatusOK, body: result, etag: strconv.Quote(updated.WorkingCopyVersion)}, nil
}

// ImportHTTP dispatches one import upload from the Core router. It builds the
// generated request object from the raw HTTP request (the Locale query
// parameter, the Idempotency-Key and If-Match headers) instead of the generated
// binder, so a missing If-Match answers the contract's 428 problem+json rather
// than the generator's text/plain binding error.
func (a *API) ImportHTTP(w http.ResponseWriter, r *http.Request, operation, id string) {
	wire := &projectWire{request: r}
	defer wire.cleanup()
	ctx := context.WithValue(r.Context(), projectWireKey{}, wire)
	reader, readerErr := r.MultipartReader()
	if readerErr != nil {
		_ = problem("MALFORMED_REQUEST").write(w)
		return
	}
	locale := r.URL.Query().Get("locale")
	idempotency := coreapi.IdempotencyKey(r.Header.Get("Idempotency-Key"))
	var (
		result *projectResponse
		err    error
	)
	switch operation {
	case ImportSpacePreviewOp:
		var responses coreapi.PreviewSpaceImportResponseObject
		responses, err = a.PreviewSpaceImport(ctx, coreapi.PreviewSpaceImportRequestObject{
			SpaceId: coreapi.SpaceId(id),
			Params:  coreapi.PreviewSpaceImportParams{IdempotencyKey: idempotency},
			Body:    reader,
		})
		result, _ = responses.(*projectResponse)
	case ImportSpaceCommitOp:
		var responses coreapi.CommitSpaceImportResponseObject
		responses, err = a.CommitSpaceImport(ctx, coreapi.CommitSpaceImportRequestObject{
			SpaceId: coreapi.SpaceId(id),
			Params:  coreapi.CommitSpaceImportParams{IdempotencyKey: idempotency},
			Body:    reader,
		})
		result, _ = responses.(*projectResponse)
	case ImportDocumentPreviewOp:
		var responses coreapi.PreviewDocumentImportResponseObject
		responses, err = a.PreviewDocumentImport(ctx, coreapi.PreviewDocumentImportRequestObject{
			DocumentId: coreapi.DocumentId(id),
			Params:     coreapi.PreviewDocumentImportParams{Locale: coreapi.Locale(locale), IdempotencyKey: idempotency},
			Body:       reader,
		})
		result, _ = responses.(*projectResponse)
	case ImportDocumentApplyOp:
		var responses coreapi.ApplyDocumentImportResponseObject
		responses, err = a.ApplyDocumentImport(ctx, coreapi.ApplyDocumentImportRequestObject{
			DocumentId: coreapi.DocumentId(id),
			Params: coreapi.ApplyDocumentImportParams{
				Locale: coreapi.Locale(locale), IdempotencyKey: idempotency,
				IfMatch: coreapi.IfMatch(r.Header.Get("If-Match")),
			},
			Body: reader,
		})
		result, _ = responses.(*projectResponse)
	case ImportProjectSpacePreviewOp:
		var responses coreapi.PreviewProjectSpaceImportResponseObject
		responses, err = a.PreviewProjectSpaceImport(ctx, coreapi.PreviewProjectSpaceImportRequestObject{
			ProjectId: coreapi.ProjectId(id),
			Params:    coreapi.PreviewProjectSpaceImportParams{IdempotencyKey: idempotency},
			Body:      reader,
		})
		result, _ = responses.(*projectResponse)
	default:
		_ = problem("NOT_FOUND").write(w)
		return
	}
	if err != nil {
		slog.Default().Error("import operation failed", "operation", operation, "error", err.Error())
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if result == nil {
		slog.Default().Error("import operation produced no response", "operation", operation)
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	_ = result.write(w)
}

// importOperation dispatches the four import operations inside the shared
// authenticated transaction. ImportHTTP hands the raw *multipart.Reader through
// the generated request objects; the query map is already validated by
// projectOperation, so only `locale` can be present.
func (s *projectSession) importOperation(operation, id string, query map[string][]string, request any) (*projectResponse, error) {
	locale := ""
	if values, present := query["locale"]; present {
		if len(values) != 1 {
			return invalid("/locale"), nil
		}
		locale = values[0]
	}
	switch operation {
	case ImportSpacePreviewOp:
		r, ok := request.(coreapi.PreviewSpaceImportRequestObject)
		if !ok {
			return problem("INTERNAL_ERROR"), nil
		}
		return s.previewSpaceImport(id, r.Body)
	case ImportSpaceCommitOp:
		r, ok := request.(coreapi.CommitSpaceImportRequestObject)
		if !ok {
			return problem("INTERNAL_ERROR"), nil
		}
		return s.commitSpaceImport(id, r.Body)
	case ImportDocumentPreviewOp:
		r, ok := request.(coreapi.PreviewDocumentImportRequestObject)
		if !ok {
			return problem("INTERNAL_ERROR"), nil
		}
		return s.previewDocumentImport(id, locale, r.Body)
	case ImportDocumentApplyOp:
		r, ok := request.(coreapi.ApplyDocumentImportRequestObject)
		if !ok {
			return problem("INTERNAL_ERROR"), nil
		}
		return s.applyDocumentImport(id, locale, s.wire.request.Header.Values("If-Match"), r.Body)
	case ImportProjectSpacePreviewOp:
		r, ok := request.(coreapi.PreviewProjectSpaceImportRequestObject)
		if !ok {
			return problem("INTERNAL_ERROR"), nil
		}
		return s.previewProjectSpaceImport(id, r.Body)
	case ImportProjectSpaceCommitOp:
		return s.commitProjectSpaceImport(id)
	default:
		return problem("NOT_FOUND"), nil
	}
}
