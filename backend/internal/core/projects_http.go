package core

// This adapter uses generated request/response interfaces and models. It owns
// transport binding so authorization/archive precede semantic validation and a
// missing If-Match can be 428 rather than the generator's early text/plain 400.
import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/pkg/transfer/markdown"
)

type projectWireKey struct{}
type projectWire struct {
	request *http.Request
	body    map[string]json.RawMessage
	// importUploads, importArchivePreviews and importImages keep what the validation
	// pass of an import read from the request and from external image URLs, so the
	// authoritative pass judges exactly the same bytes.
	importUploads         map[string]importMultipart
	importArchivePreviews map[string]*markdown.ParsedArchive
	importNativeFiles     []string
	importImages          map[string]fetchedImportImage
	fileUpload            *fileUploadMultipart
}

func (w *projectWire) cleanup() {
	if w == nil {
		return
	}
	for k, upload := range w.importUploads {
		if upload.filePath != "" {
			_ = os.Remove(upload.filePath)
			upload.filePath = ""
			w.importUploads[k] = upload
		}
	}
	for _, path := range w.importNativeFiles {
		if path != "" {
			_ = os.Remove(path)
		}
	}
	w.importNativeFiles = nil
	w.importArchivePreviews = nil
	if w.fileUpload != nil && w.fileUpload.filePath != "" {
		_ = os.Remove(w.fileUpload.filePath)
		w.fileUpload.filePath = ""
	}
}

// fetchedImportImage is one external image download, or its failure, as the
// validation pass of an import saw it.
type fetchedImportImage struct {
	image externalImportImage
	err   error
}

// readBodyStatus distinguishes a malformed body from one that exceeded the
// transport ceiling, so callers can answer 413 without re-reading the stream.
type readBodyStatus int

const (
	readBodyOK readBodyStatus = iota
	readBodyMalformed
	readBodyTooLarge
)

func maxBytesStatus(err error) readBodyStatus {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return readBodyTooLarge
	}
	return readBodyMalformed
}

// readJSONObject enforces the transport contract shared by authenticated and
// anonymous JSON endpoints: application/json, one object, no duplicate keys,
// no trailing data and a bounded body.
func readJSONObject(w http.ResponseWriter, r *http.Request, limit int64) (map[string]json.RawMessage, readBodyStatus) {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return nil, readBodyMalformed
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	open, err := decoder.Token()
	if err != nil {
		return nil, maxBytesStatus(err)
	}
	if open != json.Delim('{') {
		return nil, readBodyMalformed
	}
	body := map[string]json.RawMessage{}
	for decoder.More() {
		key, err := decoder.Token()
		name, valid := key.(string)
		_, duplicate := body[name]
		var value json.RawMessage
		if err != nil {
			return nil, maxBytesStatus(err)
		}
		if !valid || duplicate {
			return nil, readBodyMalformed
		}
		if err := decoder.Decode(&value); err != nil {
			return nil, maxBytesStatus(err)
		}
		body[name] = value
	}
	if closing, err := decoder.Token(); err != nil || closing != json.Delim('}') {
		if err != nil {
			return nil, maxBytesStatus(err)
		}
		return nil, readBodyMalformed
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		if err == nil {
			return nil, readBodyMalformed
		}
		return nil, maxBytesStatus(err)
	}
	return body, readBodyOK
}

func readOptionalJSONObject(w http.ResponseWriter, r *http.Request, limit int64) (map[string]json.RawMessage, readBodyStatus) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		return nil, maxBytesStatus(err)
	}
	if len(raw) == 0 {
		return map[string]json.RawMessage{}, readBodyOK
	}
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return nil, readBodyMalformed
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	open, err := decoder.Token()
	if err != nil {
		return nil, readBodyMalformed
	}
	if open != json.Delim('{') {
		return nil, readBodyMalformed
	}
	body := map[string]json.RawMessage{}
	for decoder.More() {
		key, err := decoder.Token()
		name, valid := key.(string)
		_, duplicate := body[name]
		var value json.RawMessage
		if err != nil || !valid || duplicate || decoder.Decode(&value) != nil {
			return nil, readBodyMalformed
		}
		body[name] = value
	}
	if closing, err := decoder.Token(); err != nil || closing != json.Delim('}') {
		return nil, readBodyMalformed
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return nil, readBodyMalformed
	}
	return body, readBodyOK
}

// ProjectHandler mounts the Project, permission, Space lifecycle, Collection
// structure, product version, WorkingCopy, exact editorial and Asset operations.
func writeReadBodyProblem(w http.ResponseWriter, status readBodyStatus, drawingRoute bool) {
	// OpenAPI declares 413 only for drawing create/revision payloads. Other
	// generic write endpoints have no 413 response in the published contract,
	// so their transport overflow stays the existing 400 MALFORMED_REQUEST
	// rather than inventing an undeclared status. The readBodyTooLarge
	// classification is retained for the operations that do declare it.
	if status == readBodyTooLarge && drawingRoute {
		_ = drawingPayloadTooLargeProblem("body", int(drawingJSONBodyLimit)).write(w)
		return
	}
	_ = problem("MALFORMED_REQUEST").write(w)
}

func (a *API) ProjectHandler(fallback http.Handler) http.Handler {
	if a.db == nil {
		return fallback
	}
	return newProjectRouteHandler(a, fallback)
}

type projectResponse struct {
	status int
	body   any
	etag   string
	// cacheControl overrides the default of never caching; it names
	// content-addressed bytes of one immutable version.
	cacheControl string
	// raw carries a non-JSON success body (an exported artifact or a binary
	// document stream). contentType names its media type; body is ignored when
	// raw or stream is set.
	raw          []byte
	stream       io.ReadCloser
	streamLength int64
	contentType  string
	// location and setCookie support the OIDC redirect, session login/rotation
	// and logout responses (P7-T003/P7-T008).
	location          string
	setCookie         []string
	headers           map[string]string
	retryAfter        int
	noWWWAuthenticate bool
	// deferred produces the response body after the transaction commits and its
	// connection is back in the pool: object storage is read there, never
	// inside the transaction. It returns the finished response, a problem
	// response, or an error.
	deferred func(ctx context.Context) (*projectResponse, error)
}

func (p *projectResponse) VisitLoginWithPasswordResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitSelectLoginOrganizationResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListAuthOrganizationsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListCliDownloadsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitDownloadCliBuildResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitSwitchAuthOrganizationResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitChangeAuthPasswordResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitResetOrganizationMemberPasswordResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListOrganizationApiTokensResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreateOrganizationApiTokenResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitRevokeOrganizationApiTokenResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitPurgeOrganizationApiTokenResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetOrganizationIdentityProviderResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitPutOrganizationIdentityProviderResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitDeleteOrganizationIdentityProviderResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListIdentityProviderAccountsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitBindIdentityProviderAccountResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitUnbindIdentityProviderAccountResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitStartOidcLoginResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCompleteOidcLoginResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetAuthSessionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitLogoutAuthSessionResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) write(w http.ResponseWriter) error {
	if p.cacheControl == "" {
		p.cacheControl = "no-store"
	}
	w.Header().Set("Cache-Control", p.cacheControl)
	for _, cookie := range p.setCookie {
		w.Header().Add("Set-Cookie", cookie)
	}
	if p.retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(p.retryAfter))
	}
	for k, v := range p.headers {
		w.Header().Set(k, v)
	}
	if p.location != "" {
		w.Header().Set("Location", p.location)
		w.WriteHeader(p.status)
		return nil
	}
	// A conditional read answers with its validators only: no content type
	// and no body.
	if p.status == http.StatusNotModified {
		w.Header().Set("ETag", p.etag)
		w.WriteHeader(p.status)
		return nil
	}
	if p.status == http.StatusNoContent {
		w.WriteHeader(p.status)
		return nil
	}
	if p.stream != nil {
		defer func() { _ = p.stream.Close() }()
		if p.contentType != "" {
			w.Header().Set("Content-Type", p.contentType)
		}
		if p.etag != "" {
			w.Header().Set("ETag", p.etag)
		}
		if p.streamLength >= 0 {
			w.Header().Set("Content-Length", strconv.FormatInt(p.streamLength, 10))
		}
		w.WriteHeader(p.status)
		_, err := io.Copy(w, p.stream)
		return err
	}
	if p.raw != nil {
		if p.contentType != "" {
			w.Header().Set("Content-Type", p.contentType)
		}
		if p.etag != "" {
			w.Header().Set("ETag", p.etag)
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(p.raw)))
		w.WriteHeader(p.status)
		_, err := w.Write(p.raw)
		return err
	}
	b, err := json.Marshal(p.body)
	if err != nil {
		return err
	}
	media := "application/json"
	if p.status >= 400 {
		media = "application/problem+json"
	}
	w.Header().Set("Content-Type", media)
	if p.status == 401 && !p.noWWWAuthenticate {
		w.Header().Set("WWW-Authenticate", "Bearer")
	}
	if p.etag != "" {
		w.Header().Set("ETag", p.etag)
	}
	w.WriteHeader(p.status)
	_, err = w.Write(append(b, '\n'))
	return err
}
func (p *projectResponse) VisitListProjectsResponse(w http.ResponseWriter) error  { return p.write(w) }
func (p *projectResponse) VisitCreateProjectResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitGetProjectResponse(w http.ResponseWriter) error    { return p.write(w) }
func (p *projectResponse) VisitUpdateProjectResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitArchiveProjectResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListSpacesResponse(w http.ResponseWriter) error  { return p.write(w) }
func (p *projectResponse) VisitCreateSpaceResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitGetSpaceResponse(w http.ResponseWriter) error    { return p.write(w) }
func (p *projectResponse) VisitUpdateSpaceResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitArchiveSpaceResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDocumentResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitGetProjectAnalyticsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectDocumentsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListSpaceDocumentsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetSpaceTreeResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitListSpaceTrashResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitEmptySpaceTrashResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetSpaceDeletePreflightResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteSpaceResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDocumentDeletePreflightResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteDocumentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRestoreDocumentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitPurgeDocumentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteDocumentVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRestoreDocumentVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitPurgeDocumentVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateSpaceFolderResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateSpaceNodeResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteSpaceFolderResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDocumentResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitUploadSpaceFileResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateFileDocumentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDuplicateDocumentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDocumentVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDocumentGovernanceResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateDocumentGovernanceResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDocumentHealthResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectGovernanceResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetPublicationHealthResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetWorkingCopyResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitSaveWorkingCopyResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetLatestAssetCleanupResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitStartAssetCleanupResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetAssetCleanupResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitActOnAssetCleanupResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListAssetsResponse(w http.ResponseWriter) error  { return p.write(w) }
func (p *projectResponse) VisitQueryAssetsResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitCreateAssetResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitImportAssetFromUrlResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetAssetResponse(w http.ResponseWriter) error    { return p.write(w) }
func (p *projectResponse) VisitUpdateAssetResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitListAssetVersionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplaceAssetResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitGetAssetVersionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetAssetVersionPreviewResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetAssetVersionContentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateProjectDrawingResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDrawingRevisionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDrawingRevisionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDrawingRevisionSvgResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDrawingRevisionSchemaResponse(w http.ResponseWriter) error {
	return p.write(w)
}

// P2-T106 transfer responses: the binary visitors stream already-built bytes
// with the exact declared media type; the JSON visitors reuse write().
func (p *projectResponse) VisitExportDocumentResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreateDocumentExportJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}

// P2-T111 import responses: the four import operations answer JSON only, so
// every visitor reuses write() and the problem+json content type it derives.
func (p *projectResponse) VisitPreviewSpaceImportResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCommitSpaceImportResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitPreviewDocumentImportResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitApplyDocumentImportResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitPreviewProjectSpaceImportResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCommitProjectSpaceImportResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreateSpaceExportJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListProjectTransferJobsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetTransferJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCancelTransferJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitDeleteTransferJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetTransferJobArtifactResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitFindMissingMermaidRendersResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitPutMermaidRenderCacheResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListAssetFoldersResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateAssetFolderResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetAssetFolderResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRenameAssetFolderResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteAssetFolderResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitMoveAssetsResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitListApiDefinitionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateApiDefinitionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetApiDefinitionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateApiDefinitionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitArchiveApiDefinitionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteApiDefinitionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectApiDefinitionTrashResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitEmptyProjectApiDefinitionTrashResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetApiDefinitionDeletePreflightResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRestoreApiDefinitionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitPurgeApiDefinitionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectFaqTrashResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitEmptyProjectFaqTrashResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteFaqResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRestoreFaqResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitPurgeFaqResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateFaqVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteFaqVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRestoreFaqVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitPurgeFaqVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListApiDefinitionRevisionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetApiDefinitionRevisionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitPreflightApiDefinitionRevisionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitImportApiDefinitionRevisionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetApiDefinitionContractResponse(w http.ResponseWriter) error {
	return p.write(w)
}

// assetVersionNumber decodes the exact version path segment; anything that is
// not a positive decimal integer in the contract range becomes 0, which the
// session reports as invalid input after authentication like other shapes.
func assetVersionNumber(segment string) int {
	if !assetVersionPattern.MatchString(segment) {
		return 0
	}
	n, err := strconv.ParseInt(segment, 10, 64)
	if err != nil || n < 1 || n > 9007199254740991 {
		return 0
	}
	return int(n)
}

var assetVersionPattern = regexp.MustCompile(`^[1-9][0-9]{0,15}$`)

func problem(code string) *projectResponse {
	d, ok := domainProblemCatalog[code]
	if !ok {
		d = problemDef{status: 500, title: "Internal error", slug: "internal-error"}
	}
	return &projectResponse{status: d.status, body: map[string]any{"type": "urn:docfabric:problem:" + d.slug, "title": d.title, "status": d.status, "code": code, "traceId": newTraceID()}}
}
func invalid(pointer string) *projectResponse {
	p := problem("VALIDATION_FAILED")
	p.body.(map[string]any)["errors"] = []map[string]string{{"pointer": pointer, "code": "invalid"}}
	return p
}

func (p *projectResponse) VisitListSitesResponse(w http.ResponseWriter) error { return p.write(w) }

func (p *projectResponse) VisitCreateSiteResponse(w http.ResponseWriter) error { return p.write(w) }

func (p *projectResponse) VisitGetSiteResponse(w http.ResponseWriter) error { return p.write(w) }

func (p *projectResponse) VisitUpdateSiteResponse(w http.ResponseWriter) error { return p.write(w) }

func (p *projectResponse) VisitSaveSiteDraftResponse(w http.ResponseWriter) error { return p.write(w) }

func (p *projectResponse) VisitGetSitePinsResponse(w http.ResponseWriter) error { return p.write(w) }

func (p *projectResponse) VisitReplaceSitePinsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetSiteSourcesResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitReplaceSiteSourcesResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitResolveSiteSourcesResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetSiteNavigationResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitReplaceSiteNavigationResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitResolveSiteNavigationResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitSearchProjectResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func parseSearchProjectParams(q url.Values) coreapi.SearchProjectParams {
	var params coreapi.SearchProjectParams
	if q.Has("q") {
		v := q.Get("q")
		params.Q = &v
	}
	if q.Has("kind") {
		v := coreapi.SearchProjectParamsKind(q.Get("kind"))
		params.Kind = &v
	}
	if q.Has("spaceId") {
		v := q.Get("spaceId")
		params.SpaceId = &v
	}
	if q.Has("categoryId") {
		v := q.Get("categoryId")
		params.CategoryId = &v
	}
	if q.Has("locale") {
		v := q.Get("locale")
		params.Locale = &v
	}
	if q.Has("editorialState") {
		v := coreapi.SearchProjectParamsEditorialState(q.Get("editorialState"))
		params.EditorialState = &v
	}
	if q.Has("offset") {
		if val, err := strconv.Atoi(q.Get("offset")); err == nil {
			params.Offset = &val
		}
	}
	if q.Has("limit") {
		if val, err := strconv.Atoi(q.Get("limit")); err == nil {
			params.Limit = &val
		}
	}
	return params
}

func (p *projectResponse) VisitGetSiteThemeResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitReplaceSiteThemeResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitResolveSiteThemeResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListSitePublicationsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreateSitePublicationResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetSitePublicationResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreatePublicationBuildResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitListPublicationBuildsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetPublicationBuildResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetPublicationBuildContentResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitCreateSitePreviewResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetSitePreviewsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetSitePreviewResponse(w http.ResponseWriter) error { return p.write(w) }

func (p *projectResponse) VisitCreateSitePreviewBuildResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetSitePreviewAssetContentResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitGetSiteAudienceRiskResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitConfirmSiteAudienceRiskResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (r *projectResponse) VisitGetSiteActivationComparisonResponse(w http.ResponseWriter) error {
	return r.write(w)
}
func (r *projectResponse) VisitActivateSitePublicationResponse(w http.ResponseWriter) error {
	return r.write(w)
}
func (r *projectResponse) VisitCreateSiteActivationBuildResponse(w http.ResponseWriter) error {
	return r.write(w)
}
func (r *projectResponse) VisitResolveSiteThemeV2Response(w http.ResponseWriter) error {
	return r.write(w)
}

func (p *projectResponse) VisitListSitePublicationHistoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetSiteRollbackComparisonResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRollbackSitePublicationResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeactivateSiteResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListOrganizationSiteRuntimesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateOrganizationSiteRuntimeResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetOrganizationSiteRuntimeResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateOrganizationSiteRuntimeResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCheckOrganizationSiteRuntimeHealthResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListSiteEntrypointsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateSiteEntrypointResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitVerifySiteEntrypointResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitSetSitePrimaryEntrypointResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRevokeSiteEntrypointResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitRestoreSiteEntrypointResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReleaseSiteEntrypointResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateSiteSlugResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitSetSiteDefaultRuntimeResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitResolveRuntimeEntrypointResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteSitePublicationResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeletePublicationBuildResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeletePublicationRollbackResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetSiteDistributionSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplaceSiteDistributionSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListSiteRedirectsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateSiteRedirectResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateSiteRedirectResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteSiteRedirectResponse(w http.ResponseWriter) error {
	return p.write(w)
}
