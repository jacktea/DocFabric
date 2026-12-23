package core

import "net/http"

// P8-T015: conditional GETs. A read whose contract declares If-None-Match
// answers 304 Not Modified, without a body, when the header carries its
// current strong ETag. The request is authorized exactly like the full read:
// only the answer differs.

// conditionalGET lists, by the operation the Core router dispatches on, the
// JSON reads that projectOperation itself answers conditionally. Their
// representations carry principal-specific fields and are never cached: the
// 304 only saves the body of a request that was authorized again.
// testdata/conditional_get.json names the same operations by their contract
// operationId; the contract test holds that file against the OpenAPI document
// and TestConditionalGETOperations keeps it in step with this set. The
// object-backed reads decide inside their handlers, where the committed digest
// is known before object storage is read.
var conditionalGET = map[string]bool{
	"get":                          true,
	"space-get":                    true,
	"document-get":                 true,
	"draft-get":                    true,
	"editorial-get":                true,
	"document-governance-get":      true,
	"permissions":                  true,
	"asset-get":                    true,
	"asset-folder-get":             true,
	"snippet-get":                  true,
	"snippet-draft":                true,
	"faq-get":                      true,
	"faq-draft-get":                true,
	"faq-editorial-get":            true,
	"faq-category-get":             true,
	"faq-category-assignments-get": true,
	"api-definition-get":           true,
	"site-get":                     true,
	"site-sources-get":             true,
	"site-audience-risk-get":       true,
	"site-navigation-get":          true,
	"site-theme-get":               true,
	"site-pins-get":                true,
	"publication-get":              true,
	"team-get":                     true,
	"identity-provider-get":        true,
	"site-runtime-get":             true,
	opOrgAiSettingsGet:             true,
	opProjectAiSettingsGet:         true,
	opSiteAiSettingsGet:            true,
	opAnnotationThreadGet:          true,
	opSiteDistributionGet:          true,
	// The Organization and the Project subscription read share one operation.
	opNotificationSubscriptionGet: true,
	opNotificationSmtpSettingsGet: true,
	opDocumentTemplateGet:         true,
	opDocumentTemplateCategoryGet: true,
	opGetDocumentFileEditorial:    true,
	opGetBoardDraft:               true,
	opGetBoardEditorial:           true,
}

// immutableCacheControl lets the caller's own cache keep content-addressed
// bytes of one immutable version without asking again.
const immutableCacheControl = "private, max-age=31536000, immutable"

// notModified reports whether the caller already holds the representation
// tagged etag: If-None-Match is exactly that one strong ETag. A list, a weak
// tag and the wildcard never match and answer the full representation.
func (s *projectSession) notModified(etag string) bool {
	return etag != "" && s.wire.request.Header.Get("If-None-Match") == etag
}

// notModifiedResponse is the bodyless answer of a conditional read. An empty
// cacheControl keeps the default of never caching.
func notModifiedResponse(etag, cacheControl string) *projectResponse {
	return &projectResponse{status: http.StatusNotModified, etag: etag, cacheControl: cacheControl}
}

// objectETag is the strong tag of a representation whose content is one
// stored object: the quoted digest of those bytes.
func objectETag(sha256 string) string {
	return `"` + sha256 + `"`
}

// notModifiedObject answers the conditional read of an immutable object tagged
// by its committed digest; false reports that the bytes must be read.
func (s *projectSession) notModifiedObject(sha256 string) (*projectResponse, bool) {
	etag := objectETag(sha256)
	if !s.notModified(etag) {
		return nil, false
	}
	return notModifiedResponse(etag, immutableCacheControl), true
}
