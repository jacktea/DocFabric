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
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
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
	importImages          map[string]fetchedImportImage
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
	w.importArchivePreviews = nil
}

// fetchedImportImage is one external image download, or its failure, as the
// validation pass of an import saw it.
type fetchedImportImage struct {
	image ExternalImportImage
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
		_ = drawingPayloadTooLargeProblem("body", 24<<20).write(w)
		return
	}
	_ = problem("MALFORMED_REQUEST").write(w)
}

func (a *API) ProjectHandler(fallback http.Handler) http.Handler {
	if a.db == nil {
		return fallback
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {

		// All FAQ paths share the existing authenticated transport and transaction boundary.
		path := strings.TrimPrefix(r.URL.Path, "/api/v1")
		segment := strings.Split(strings.Trim(path, "/"), "/")

		faqProject := len(segment) == 3 && segment[0] == "projects" && segment[2] == "faqs" && (r.Method == "GET" || r.Method == "POST")
		faqTrash := len(segment) == 4 && segment[0] == "projects" && segment[2] == "faqs" && segment[3] == "trash" && r.Method == "GET"
		faqTrashEmpty := len(segment) == 5 && segment[0] == "projects" && segment[2] == "faqs" && segment[3] == "trash" && segment[4] == "empty" && r.Method == "POST"
		faqSingle := len(segment) == 2 && segment[0] == "faqs" && (r.Method == "GET" || r.Method == "DELETE")
		faqRestore := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "restore" && r.Method == "POST"
		faqPurge := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "purge" && r.Method == "DELETE"
		faqVariants := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "variants" && r.Method == "POST"
		faqVariantSingle := len(segment) == 4 && segment[0] == "faqs" && segment[2] == "variants" && r.Method == "DELETE"
		faqVariantRestore := len(segment) == 5 && segment[0] == "faqs" && segment[2] == "variants" && segment[4] == "restore" && r.Method == "POST"
		faqVariantPurge := len(segment) == 5 && segment[0] == "faqs" && segment[2] == "variants" && segment[4] == "purge" && r.Method == "DELETE"
		faqLocale := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "locales" && r.Method == "POST"
		faqDraft := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "draft" && (r.Method == "GET" || r.Method == "PUT")
		faqRevisions := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "revisions" && (r.Method == "GET" || r.Method == "POST")
		faqEditorial := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "editorial" && (r.Method == "GET" || r.Method == "POST")
		faqCategories := len(segment) == 3 && segment[0] == "projects" && segment[2] == "faq-categories" && (r.Method == "GET" || r.Method == "POST")
		faqCategory := strings.HasPrefix(path, "/faq-categories/") && len(segment) == 2 && (r.Method == "GET" || r.Method == "PATCH")
		faqCategoryArchive := len(segment) == 3 && segment[0] == "faq-categories" && segment[2] == "archive" && r.Method == "POST"
		faqCategoryAssignments := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "categories" && (r.Method == "GET" || r.Method == "POST")
		faqRelatedDocuments := len(segment) == 3 && segment[0] == "faqs" && segment[2] == "related-documents" && r.Method == "GET"
		faqRoute := faqProject || faqTrash || faqTrashEmpty || faqSingle || faqRestore || faqPurge || faqVariants || faqVariantSingle || faqVariantRestore || faqVariantPurge || faqLocale || faqDraft || faqRevisions || faqEditorial || faqCategories || faqCategory || faqCategoryArchive || faqCategoryAssignments || faqRelatedDocuments
		projectApiDefinitions := len(segment) == 3 && segment[0] == "projects" && segment[2] == "api-definitions" && (r.Method == "GET" || r.Method == "POST")
		apiDefinitionTrash := len(segment) == 4 && segment[0] == "projects" && segment[2] == "api-definitions" && segment[3] == "trash" && r.Method == "GET"
		apiDefinitionTrashEmpty := len(segment) == 5 && segment[0] == "projects" && segment[2] == "api-definitions" && segment[3] == "trash" && segment[4] == "empty" && r.Method == "POST"
		apiDefinitionSingle := len(segment) == 2 && segment[0] == "api-definitions" && (r.Method == "GET" || r.Method == "PATCH" || r.Method == "DELETE")
		apiDefinitionDeletePreflight := len(segment) == 3 && segment[0] == "api-definitions" && segment[2] == "delete-preflight" && r.Method == "GET"
		apiDefinitionRestore := len(segment) == 3 && segment[0] == "api-definitions" && segment[2] == "restore" && r.Method == "POST"
		apiDefinitionPurge := len(segment) == 3 && segment[0] == "api-definitions" && segment[2] == "purge" && r.Method == "DELETE"
		apiDefinitionArchive := len(segment) == 3 && segment[0] == "api-definitions" && segment[2] == "archive" && r.Method == "POST"
		apiDefinitionRevisions := len(segment) == 3 && segment[0] == "api-definitions" && segment[2] == "revisions" && (r.Method == "GET" || r.Method == "POST")
		apiDefinitionRevision := len(segment) == 4 && segment[0] == "api-definitions" && segment[2] == "revisions" && r.Method == "GET"
		apiDefinitionPreflight := len(segment) == 4 && segment[0] == "api-definitions" && segment[2] == "revisions" && segment[3] == "preflight" && r.Method == "POST"
		apiDefinitionContract := len(segment) == 5 && segment[0] == "api-definitions" && segment[2] == "revisions" && segment[4] == "contract" && r.Method == "GET"
		apiDefinitionTryIt := len(segment) == 5 && segment[0] == "api-definitions" && segment[2] == "revisions" && segment[4] == "try-it" && r.Method == "POST"
		apiDefinitionGuide := len(segment) == 6 && segment[0] == "api-definitions" && segment[2] == "revisions" && segment[4] == "ai" && segment[5] == "generate-guide" && r.Method == "POST"
		apiDefinitionRoute := projectApiDefinitions || apiDefinitionTrash || apiDefinitionTrashEmpty || apiDefinitionSingle || apiDefinitionDeletePreflight || apiDefinitionRestore || apiDefinitionPurge || apiDefinitionArchive || apiDefinitionRevisions || apiDefinitionRevision || apiDefinitionPreflight || apiDefinitionContract || apiDefinitionTryIt || apiDefinitionGuide
		// P3-T077/ADR-076: the docfabric CLI builds bundled with this deployment.
		cliDownloads := r.Method == "GET" && len(segment) == 2 && segment[0] == "cli" && segment[1] == "downloads"
		cliDownload := r.Method == "GET" && len(segment) == 3 && segment[0] == "cli" && segment[1] == "downloads"
		history := len(segment) == 3 && segment[0] == "sites" && segment[2] == "history" && r.Method == "GET"
		rollback := len(segment) == 5 && segment[0] == "sites" && segment[2] == "builds" && segment[4] == "rollback" && (r.Method == "GET" || r.Method == "POST")
		activation := len(segment) == 5 && segment[0] == "sites" && segment[2] == "builds" && segment[4] == "activation" && (r.Method == "GET" || r.Method == "POST")
		activationBuild := len(segment) == 5 && segment[0] == "sites" && segment[2] == "publications" && segment[4] == "builds-with-activation" && r.Method == "POST"
		themeV2 := len(segment) == 4 && segment[0] == "sites" && segment[2] == "theme" && segment[3] == "resolution-v2" && r.Method == "GET"
		previews := len(segment) == 3 && segment[0] == "sites" && segment[2] == "previews" && (r.Method == "GET" || r.Method == "POST")
		previewSingle := len(segment) == 4 && segment[0] == "sites" && segment[2] == "previews" && r.Method == "GET"
		previewBuild := len(segment) == 5 && segment[0] == "sites" && segment[2] == "previews" && segment[4] == "builds" && r.Method == "POST"
		previewAsset := len(segment) == 7 && segment[0] == "sites" && segment[2] == "previews" && segment[4] == "assets" && segment[6] == "content" && r.Method == "GET"
		projectSites := len(segment) == 3 && segment[0] == "projects" && segment[2] == "sites" && (r.Method == "GET" || r.Method == "POST")
		siteSingle := len(segment) == 2 && segment[0] == "sites" && (r.Method == "GET" || r.Method == "PATCH")
		siteDraft := len(segment) == 3 && segment[0] == "sites" && segment[2] == "draft" && r.Method == "PUT"
		sitePins := len(segment) == 3 && segment[0] == "projects" && segment[2] == "site-pins" && (r.Method == "GET" || r.Method == "PUT")
		siteSources := len(segment) == 3 && segment[0] == "sites" && segment[2] == "sources" && (r.Method == "GET" || r.Method == "PUT")
		siteAudienceRisk := len(segment) == 3 && segment[0] == "sites" && segment[2] == "audience-risk" && (r.Method == "GET" || r.Method == "POST")
		siteDeactivate := len(segment) == 3 && segment[0] == "sites" && segment[2] == "deactivate" && r.Method == "POST"
		siteSourcesResolution := len(segment) == 4 && segment[0] == "sites" && segment[2] == "sources" && segment[3] == "resolution" && r.Method == "GET"
		siteNavigation := len(segment) == 3 && segment[0] == "sites" && segment[2] == "navigation" && (r.Method == "GET" || r.Method == "PUT")
		siteNavigationResolution := len(segment) == 4 && segment[0] == "sites" && segment[2] == "navigation" && segment[3] == "resolution" && r.Method == "GET"
		siteTheme := len(segment) == 3 && segment[0] == "sites" && segment[2] == "theme" && (r.Method == "GET" || r.Method == "PUT")
		siteThemeResolution := len(segment) == 4 && segment[0] == "sites" && segment[2] == "theme" && segment[3] == "resolution" && r.Method == "GET"
		siteDistributionSettings := len(segment) == 3 && segment[0] == "sites" && segment[2] == "distribution-settings" && (r.Method == "GET" || r.Method == "PUT")
		siteRedirects := len(segment) == 3 && segment[0] == "sites" && segment[2] == "redirects" && (r.Method == "GET" || r.Method == "POST")
		siteRedirectSingle := len(segment) == 4 && segment[0] == "sites" && segment[2] == "redirects" && (r.Method == "PATCH" || r.Method == "DELETE")
		builds := len(segment) == 5 && segment[0] == "sites" && segment[2] == "publications" && segment[4] == "builds" && (r.Method == "GET" || r.Method == "POST")
		buildSingle := len(segment) == 4 && segment[0] == "sites" && segment[2] == "builds" && (r.Method == "GET" || r.Method == "DELETE")
		rollbackSingle := len(segment) == 4 && segment[0] == "sites" && segment[2] == "rollbacks" && r.Method == "DELETE"
		buildContent := len(segment) == 5 && segment[0] == "sites" && segment[2] == "builds" && segment[4] == "content" && r.Method == "GET"
		sitePublications := len(segment) == 3 && segment[0] == "sites" && segment[2] == "publications" && (r.Method == "GET" || r.Method == "POST")
		sitePublicationSingle := len(segment) == 4 && segment[0] == "sites" && segment[2] == "publications" && (r.Method == "GET" || r.Method == "DELETE")
		sitePublicationHealth := len(segment) == 5 && segment[0] == "sites" && segment[2] == "publications" && segment[4] == "health" && r.Method == "GET"
		single := strings.HasPrefix(path, "/projects/") && len(segment) == 2
		collection := path == "/projects"
		permission := len(segment) == 3 && segment[0] == "projects" && segment[2] == "permissions" && (r.Method == "GET" || r.Method == "PUT")
		// Teams are Organization-scoped identities; their grants still resolve
		// through the same authenticated Project transport (ADR-039).
		teamListCreate := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "teams" && (r.Method == "GET" || r.Method == "POST")
		teamSingle := len(segment) == 2 && segment[0] == "teams" && (r.Method == "GET" || r.Method == "PUT")
		teamMembers := len(segment) == 3 && segment[0] == "teams" && segment[2] == "members" && r.Method == "PUT"
		projectMembers := len(segment) == 3 && segment[0] == "projects" && segment[2] == "members" && r.Method == "GET"
		// P7-T002 Organization member administration shares the authenticated
		// Organization boundary; explanation is a Project-scoped read.
		organizationProfile := len(segment) == 2 && segment[0] == "organizations" &&
			(r.Method == "GET" || r.Method == "PATCH")
		organizationCounts := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "counts" && r.Method == "GET"
		projectCounts := len(segment) == 3 && segment[0] == "projects" && segment[2] == "counts" && r.Method == "GET"
		organizationMembers := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "members" &&
			(r.Method == "GET" || r.Method == "POST")
		organizationMember := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "members" &&
			(r.Method == "PUT" || r.Method == "DELETE")
		organizationMemberReset := len(segment) == 5 && segment[0] == "organizations" && segment[2] == "members" &&
			segment[4] == "password-reset" && r.Method == "POST"
		// P7-T009 Organization-scoped third-party API tokens.
		organizationApiTokens := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "api-tokens" &&
			(r.Method == "GET" || r.Method == "POST")
		organizationApiToken := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "api-tokens" &&
			r.Method == "DELETE"
		// P3-T020 Organization-scoped SiteRuntimes, Site entrypoints/slug and internal runtime resolve.
		siteRuntimes := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "site-runtimes" &&
			(r.Method == "GET" || r.Method == "POST")
		siteRuntimeSingle := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "site-runtimes" &&
			(r.Method == "GET" || r.Method == "PATCH")
		siteRuntimeHealthCheck := len(segment) == 5 && segment[0] == "organizations" && segment[2] == "site-runtimes" &&
			segment[4] == "health-check" && r.Method == "POST"
		// P3-T064 (ADR-071) notification subscriptions, delivery records and SMTP
		// settings share the authenticated Organization/Project transport.
		orgWebhookSubscriptions := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "webhook-subscriptions" && (r.Method == "GET" || r.Method == "POST")
		orgWebhookSubscription := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "webhook-subscriptions" && (r.Method == "GET" || r.Method == "PATCH" || r.Method == "DELETE")
		orgWebhookAction := len(segment) == 5 && segment[0] == "organizations" && segment[2] == "webhook-subscriptions" && (segment[4] == "secret-rotations" || segment[4] == "tests") && r.Method == "POST"
		orgWebhookDeliveries := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "webhook-deliveries" && r.Method == "GET"
		orgNotificationSmtp := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "notification-smtp-settings" && (r.Method == "GET" || r.Method == "PUT")
		projectWebhookSubscriptions := len(segment) == 3 && segment[0] == "projects" && segment[2] == "webhook-subscriptions" && (r.Method == "GET" || r.Method == "POST")
		projectWebhookSubscription := len(segment) == 4 && segment[0] == "projects" && segment[2] == "webhook-subscriptions" && (r.Method == "GET" || r.Method == "PATCH" || r.Method == "DELETE")
		projectWebhookAction := len(segment) == 5 && segment[0] == "projects" && segment[2] == "webhook-subscriptions" && (segment[4] == "secret-rotations" || segment[4] == "tests") && r.Method == "POST"
		projectWebhookDeliveries := len(segment) == 3 && segment[0] == "projects" && segment[2] == "webhook-deliveries" && r.Method == "GET"
		notificationRoute := orgWebhookSubscriptions || orgWebhookSubscription || orgWebhookAction || orgWebhookDeliveries || orgNotificationSmtp ||
			projectWebhookSubscriptions || projectWebhookSubscription || projectWebhookAction || projectWebhookDeliveries
		siteEntrypoints := len(segment) == 3 && segment[0] == "sites" && segment[2] == "entrypoints" &&
			(r.Method == "GET" || r.Method == "POST")
		siteEntrypointVerify := len(segment) == 5 && segment[0] == "sites" && segment[2] == "entrypoints" &&
			segment[4] == "verify" && r.Method == "POST"
		siteEntrypointSetPrimary := len(segment) == 5 && segment[0] == "sites" && segment[2] == "entrypoints" &&
			segment[4] == "set-primary" && r.Method == "POST"
		siteEntrypointRevoke := len(segment) == 5 && segment[0] == "sites" && segment[2] == "entrypoints" &&
			segment[4] == "revoke" && r.Method == "POST"
		siteEntrypointRestore := len(segment) == 5 && segment[0] == "sites" && segment[2] == "entrypoints" &&
			segment[4] == "restore" && r.Method == "POST"
		siteEntrypointRelease := len(segment) == 5 && segment[0] == "sites" && segment[2] == "entrypoints" &&
			segment[4] == "release" && r.Method == "POST"
		siteSlugUpdate := len(segment) == 3 && segment[0] == "sites" && segment[2] == "slug" &&
			r.Method == "PATCH"
		siteDefaultRuntime := len(segment) == 3 && segment[0] == "sites" && segment[2] == "default-runtime" &&
			r.Method == "PUT"
		runtimeResolve := path == "/internal/runtime/resolve" && r.Method == "GET"
		permissionExplain := len(segment) == 4 && segment[0] == "projects" && segment[2] == "permissions" &&
			segment[3] == "explain" && r.Method == "GET"
		// P7-T003 Organization identity: management routes carry the usual
		// bearer/cookie transport; login/callback/session/logout are anonymous.
		identityProvider := len(segment) == 3 && segment[0] == "organizations" && segment[2] == "identity-provider" &&
			(r.Method == "GET" || r.Method == "PUT" || r.Method == "DELETE")
		identityProviderAccounts := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "identity-provider" &&
			segment[3] == "accounts" && r.Method == "GET"
		identityProviderAccount := len(segment) == 5 && segment[0] == "organizations" && segment[2] == "identity-provider" &&
			segment[3] == "accounts" && (r.Method == "PUT" || r.Method == "DELETE")
		authAuthorize := r.Method == "GET" && len(segment) == 4 && segment[0] == "auth" && segment[1] == "oidc" && segment[3] == "authorize"
		authCallback := r.Method == "GET" && len(segment) == 3 && segment[0] == "auth" && segment[1] == "oidc" && segment[2] == "callback"
		authSession := r.Method == "GET" && len(segment) == 2 && segment[0] == "auth" && segment[1] == "session"
		authLogout := r.Method == "POST" && len(segment) == 2 && segment[0] == "auth" && segment[1] == "logout"
		authLogin := r.Method == "POST" && len(segment) == 2 && segment[0] == "auth" && segment[1] == "login"
		authSelectOrganization := r.Method == "POST" && len(segment) == 3 && segment[0] == "auth" &&
			segment[1] == "login" && segment[2] == "organization"
		authOrganizations := r.Method == "GET" && len(segment) == 2 && segment[0] == "auth" && segment[1] == "organizations"
		authSwitchOrganization := r.Method == "POST" && len(segment) == 3 && segment[0] == "auth" &&
			segment[1] == "session" && segment[2] == "organization"
		authChangePassword := r.Method == "POST" && len(segment) == 2 && segment[0] == "auth" && segment[1] == "password"
		projectArchive := len(segment) == 3 && segment[0] == "projects" && segment[2] == "archive" && r.Method == "POST"
		projectSpaces := len(segment) == 3 && segment[0] == "projects" && segment[2] == "spaces" && (r.Method == "GET" || r.Method == "POST")
		spaceOwnerCandidates := len(segment) == 3 && segment[0] == "projects" && segment[2] == "space-owner-candidates" && r.Method == "GET"
		spaceSingle := strings.HasPrefix(path, "/spaces/") && len(segment) == 2 && (r.Method == "GET" || r.Method == "PATCH")
		spaceArchive := len(segment) == 3 && segment[0] == "spaces" && segment[2] == "archive" && r.Method == "POST"
		spaceTree := len(segment) == 3 && segment[0] == "spaces" && segment[2] == "tree" && r.Method == "GET"
		spaceTrash := len(segment) == 3 && segment[0] == "spaces" && segment[2] == "trash" && r.Method == "GET"
		spaceTrashEmpty := len(segment) == 4 && segment[0] == "spaces" && segment[2] == "trash" && segment[3] == "empty" && r.Method == "POST"
		spaceFolders := len(segment) == 3 && segment[0] == "spaces" && segment[2] == "folders" && r.Method == "POST"
		spaceNodeSingle := len(segment) == 4 && segment[0] == "spaces" && segment[2] == "nodes" && (r.Method == "PATCH" || r.Method == "DELETE")
		documentSingle := strings.HasPrefix(path, "/documents/") && len(segment) == 2 && (r.Method == "GET" || r.Method == "DELETE")
		documentDeletePreflight := len(segment) == 3 && segment[0] == "documents" && segment[2] == "delete-preflight" && r.Method == "GET"
		documentRestore := len(segment) == 3 && segment[0] == "documents" && segment[2] == "restore" && r.Method == "POST"
		documentPurge := len(segment) == 3 && segment[0] == "documents" && segment[2] == "purge" && r.Method == "DELETE"
		documentDuplicate := len(segment) == 3 && segment[0] == "documents" && segment[2] == "duplicate" && r.Method == "POST"
		documentVariants := len(segment) == 3 && segment[0] == "documents" && segment[2] == "variants" && r.Method == "POST"
		documentVariantSingle := len(segment) == 4 && segment[0] == "documents" && segment[2] == "variants" && r.Method == "DELETE"
		documentVariantRestore := len(segment) == 5 && segment[0] == "documents" && segment[2] == "variants" && segment[4] == "restore" && r.Method == "POST"
		documentVariantPurge := len(segment) == 5 && segment[0] == "documents" && segment[2] == "variants" && segment[4] == "purge" && r.Method == "DELETE"
		documentGovernance := len(segment) == 3 && segment[0] == "documents" && segment[2] == "governance" && (r.Method == "GET" || r.Method == "PUT")
		documentHealth := len(segment) == 3 && segment[0] == "documents" && segment[2] == "health" && r.Method == "GET"
		// P2-T106 (ADR-061 D2/D3): synchronous Document export, async export jobs
		// and the transfer job drawer / detail / record deletion / cancel /
		// authorized download.
		documentExport := len(segment) == 3 && segment[0] == "documents" && segment[2] == "export" && r.Method == "POST"
		documentExportJob := len(segment) == 3 && segment[0] == "documents" && segment[2] == "export-jobs" && r.Method == "POST"
		spaceExportJob := len(segment) == 3 && segment[0] == "spaces" && segment[2] == "export-jobs" && r.Method == "POST"
		projectTransferJobs := len(segment) == 3 && segment[0] == "projects" && segment[2] == "transfer-jobs" && r.Method == "GET"
		transferJob := len(segment) == 2 && segment[0] == "transfer-jobs" && (r.Method == "GET" || r.Method == "DELETE")
		transferJobCancel := len(segment) == 3 && segment[0] == "transfer-jobs" && segment[2] == "cancel" && r.Method == "POST"
		transferJobArtifact := len(segment) == 3 && segment[0] == "transfer-jobs" && segment[2] == "artifact" && r.Method == "GET"
		mermaidCacheMissing := len(segment) == 4 && segment[0] == "projects" && segment[2] == "mermaid-cache" && segment[3] == "missing" && r.Method == "POST"
		mermaidCachePut := len(segment) == 3 && segment[0] == "projects" && segment[2] == "mermaid-cache" && r.Method == "PUT"
		// P2-T111 (ADR-061 D5): the four import operations. Authorization, the
		// archived guard, the multipart parse, image ingestion and the draft write
		// all happen inside the operation's own transaction; this router only
		// dispatches the generated strict handler so it can own MultipartReader().
		spaceImportPreview := len(segment) == 4 && segment[0] == "spaces" && segment[2] == "import" && segment[3] == "preview" && r.Method == "POST"
		spaceImportCommit := len(segment) == 4 && segment[0] == "spaces" && segment[2] == "import" && segment[3] == "commit" && r.Method == "POST"
		documentImportPreview := len(segment) == 4 && segment[0] == "documents" && segment[2] == "import" && segment[3] == "preview" && r.Method == "POST"
		documentImportApply := len(segment) == 4 && segment[0] == "documents" && segment[2] == "import" && segment[3] == "apply" && r.Method == "POST"
		importRoute := spaceImportPreview || spaceImportCommit || documentImportPreview || documentImportApply
		transferRoute := documentExport || documentExportJob || spaceExportJob || projectTransferJobs || transferJob || transferJobCancel || transferJobArtifact || mermaidCacheMissing || mermaidCachePut
		projectDocuments := len(segment) == 3 && segment[0] == "projects" && segment[2] == "documents" && r.Method == "GET"
		projectAnalytics := len(segment) == 3 && segment[0] == "projects" && segment[2] == "analytics" && r.Method == "GET"
		projectGovernance := len(segment) == 3 && segment[0] == "projects" && segment[2] == "governance" && r.Method == "GET"
		spaceDocuments := len(segment) == 3 && segment[0] == "spaces" && segment[2] == "documents" && (r.Method == "GET" || r.Method == "POST")
		draft := len(segment) == 3 && segment[0] == "documents" && segment[2] == "draft" && (r.Method == "GET" || r.Method == "PUT")
		revision := len(segment) == 3 && segment[0] == "documents" && segment[2] == "revisions" && (r.Method == "GET" || r.Method == "POST")
		editorial := len(segment) == 3 && segment[0] == "documents" && segment[2] == "editorial" && (r.Method == "GET" || r.Method == "POST")
		projectSnippets := len(segment) == 3 && segment[0] == "projects" && segment[2] == "snippets" && (r.Method == "GET" || r.Method == "POST")
		snippetSingle := len(segment) == 2 && segment[0] == "snippets" && r.Method == "GET"
		snippetDraft := len(segment) == 3 && segment[0] == "snippets" && segment[2] == "draft" && (r.Method == "GET" || r.Method == "PUT")
		snippetRevisions := len(segment) == 3 && segment[0] == "snippets" && segment[2] == "revisions" && (r.Method == "GET" || r.Method == "POST")
		snippetApprove := len(segment) == 5 && segment[0] == "snippets" && segment[2] == "revisions" && segment[4] == "approve" && r.Method == "POST"
		snippetArchive := len(segment) == 3 && segment[0] == "snippets" && segment[2] == "archive" && r.Method == "POST"
		snippetReferences := len(segment) == 3 && segment[0] == "snippets" && segment[2] == "references" && r.Method == "GET"
		assetCleanup := len(segment) >= 3 && len(segment) <= 4 && segment[0] == "projects" &&
			segment[2] == "asset-cleanup" && (r.Method == "GET" || r.Method == "POST")
		startAssetCleanup := assetCleanup && len(segment) == 3 && r.Method == "POST"
		projectAssets := len(segment) == 3 && segment[0] == "projects" && segment[2] == "assets" && (r.Method == "GET" || r.Method == "POST")
		projectAssetImportUrl := len(segment) == 4 && segment[0] == "projects" && segment[2] == "assets" && segment[3] == "import-url" && r.Method == "POST"
		projectAssetQuery := len(segment) == 4 && segment[0] == "projects" && segment[2] == "assets" && segment[3] == "query" && r.Method == "GET"
		// P2-T039 flat Asset folders and the batch move. Folder writes and the
		// move carry a JSON object; the folder list takes no query parameters.
		projectAssetFolders := len(segment) == 3 && segment[0] == "projects" && segment[2] == "asset-folders" && (r.Method == "GET" || r.Method == "POST")
		assetFolderSingle := len(segment) == 2 && segment[0] == "asset-folders" && (r.Method == "GET" || r.Method == "PATCH" || r.Method == "DELETE")
		projectAssetMove := len(segment) == 4 && segment[0] == "projects" && segment[2] == "assets" && segment[3] == "move" && r.Method == "POST"
		assetSingle := strings.HasPrefix(path, "/assets/") && len(segment) == 2 && (r.Method == "GET" || r.Method == "PATCH")
		assetVersions := len(segment) == 3 && segment[0] == "assets" && segment[2] == "versions" && (r.Method == "GET" || r.Method == "POST")
		assetVersion := len(segment) == 4 && segment[0] == "assets" && segment[2] == "versions" && r.Method == "GET"
		assetPreview := len(segment) == 6 && segment[0] == "assets" && segment[2] == "versions" && segment[4] == "previews" && r.Method == "GET"
		assetContent := len(segment) == 5 && segment[0] == "assets" && segment[2] == "versions" && segment[4] == "content" && r.Method == "GET"
		// P2-T123 (ADR-064) Project-scoped Drawing Board routes.
		projectDrawings := len(segment) == 3 && segment[0] == "projects" && segment[2] == "drawings" && r.Method == "POST"
		drawingRevisions := len(segment) == 5 && segment[0] == "projects" && segment[2] == "drawings" && segment[4] == "revisions" && r.Method == "POST"
		drawingRevision := len(segment) == 6 && segment[0] == "projects" && segment[2] == "drawings" && segment[4] == "revisions" && r.Method == "GET"
		drawingRevisionSvg := len(segment) == 7 && segment[0] == "projects" && segment[2] == "drawings" && segment[4] == "revisions" && segment[6] == "svg" && r.Method == "GET"
		drawingRevisionSchema := len(segment) == 7 && segment[0] == "projects" && segment[2] == "drawings" && segment[4] == "revisions" && segment[6] == "schema" && r.Method == "GET"
		drawingRoute := projectDrawings || drawingRevisions || drawingRevision || drawingRevisionSvg || drawingRevisionSchema
		projectSearch := len(segment) == 3 && segment[0] == "projects" && segment[2] == "search" && r.Method == "GET"
		// P9-T002 AI foundation routes (ADR-059 / OpenAPI 0.82.0).
		orgAiSettings := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "ai" && segment[3] == "settings" && (r.Method == "GET" || r.Method == "PUT")
		orgAiTest := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "ai" && segment[3] == "test-connection" && r.Method == "POST"
		orgAiUsage := len(segment) == 4 && segment[0] == "organizations" && segment[2] == "ai" && segment[3] == "usage" && r.Method == "GET"
		projAiSettings := len(segment) == 4 && segment[0] == "projects" && segment[2] == "ai" && segment[3] == "settings" && (r.Method == "GET" || r.Method == "PUT")
		projAiJobs := len(segment) == 4 && segment[0] == "projects" && segment[2] == "ai" && segment[3] == "jobs" && r.Method == "GET"
		projAiUsage := len(segment) == 4 && segment[0] == "projects" && segment[2] == "ai" && segment[3] == "usage" && r.Method == "GET"
		projAiFaqDrafts := len(segment) == 4 && segment[0] == "projects" && segment[2] == "ai" && segment[3] == "generate-faq-drafts" && r.Method == "POST"
		siteAiSettings := len(segment) == 4 && segment[0] == "sites" && segment[2] == "ai" && segment[3] == "settings" && (r.Method == "GET" || r.Method == "PUT")
		aiJobSingle := len(segment) == 3 && segment[0] == "ai" && segment[1] == "jobs" && r.Method == "GET"
		aiJobCancel := len(segment) == 4 && segment[0] == "ai" && segment[1] == "jobs" && segment[3] == "cancel" && r.Method == "POST"
		aiJobApply := len(segment) == 4 && segment[0] == "ai" && segment[1] == "jobs" && segment[3] == "apply" && r.Method == "POST"
		aiCommitFaqDrafts := len(segment) == 4 && segment[0] == "ai" && segment[1] == "jobs" && segment[3] == "commit-faq-drafts" && r.Method == "POST"
		aiCommitApiGuide := len(segment) == 4 && segment[0] == "ai" && segment[1] == "jobs" && segment[3] == "commit-api-guide" && r.Method == "POST"
		projAiAuthoringStream := len(segment) == 5 && segment[0] == "projects" && segment[2] == "ai" && segment[3] == "authoring" && segment[4] == "stream" && r.Method == "POST"
		projAiAsk := len(segment) == 4 && segment[0] == "projects" && segment[2] == "ai" && segment[3] == "ask" && r.Method == "POST"
		publicSiteAiAsk := len(segment) == 5 && segment[0] == "public" && segment[1] == "sites" && segment[3] == "ai" && segment[4] == "ask" && r.Method == "POST"
		docAiTranslateVariant := len(segment) == 4 && segment[0] == "documents" && segment[2] == "ai" && segment[3] == "translate-variant" && r.Method == "POST"
		docAiTranslateVariantStream := len(segment) == 5 && segment[0] == "documents" && segment[2] == "ai" && segment[3] == "translate-variant" && segment[4] == "stream" && r.Method == "POST"
		aiRoute := orgAiSettings || orgAiTest || orgAiUsage || projAiSettings || projAiJobs || projAiUsage || projAiFaqDrafts || siteAiSettings || aiJobSingle || aiJobCancel || aiJobApply || aiCommitFaqDrafts || aiCommitApiGuide || projAiAuthoringStream || projAiAsk || docAiTranslateVariant || docAiTranslateVariantStream
		// P2-T116 (ADR-062) Document annotations, @mention candidates and inbox routes.
		docAnnotationThreads := len(segment) == 3 && segment[0] == "documents" && segment[2] == "annotation-threads" && (r.Method == "GET" || r.Method == "POST")
		docAnnotationThreadSingle := len(segment) == 4 && segment[0] == "documents" && segment[2] == "annotation-threads" && (r.Method == "GET" || r.Method == "DELETE")
		docAnnotationComments := len(segment) == 5 && segment[0] == "documents" && segment[2] == "annotation-threads" && segment[4] == "comments" && r.Method == "POST"
		docAnnotationCommentSingle := len(segment) == 6 && segment[0] == "documents" && segment[2] == "annotation-threads" && segment[4] == "comments" && (r.Method == "PATCH" || r.Method == "DELETE")
		docAnnotationResolve := len(segment) == 5 && segment[0] == "documents" && segment[2] == "annotation-threads" && segment[4] == "resolve" && r.Method == "POST"
		docAnnotationReopen := len(segment) == 5 && segment[0] == "documents" && segment[2] == "annotation-threads" && segment[4] == "reopen" && r.Method == "POST"
		docAnnotationMentionCandidates := len(segment) == 3 && segment[0] == "documents" && segment[2] == "annotation-mention-candidates" && r.Method == "GET"
		projectAnnotationInbox := len(segment) == 4 && segment[0] == "projects" && segment[2] == "annotations" && segment[3] == "inbox" && r.Method == "GET"
		projectAnnotationInboxMarkRead := len(segment) == 5 && segment[0] == "projects" && segment[2] == "annotations" && segment[3] == "inbox" && segment[4] == "mark-read" && r.Method == "POST"
		annotationRoute := docAnnotationThreads || docAnnotationThreadSingle || docAnnotationComments || docAnnotationCommentSingle || docAnnotationResolve || docAnnotationReopen || docAnnotationMentionCandidates || projectAnnotationInbox || projectAnnotationInboxMarkRead
		if !(importRoute || notificationRoute || transferRoute || aiRoute || annotationRoute || cliDownloads || cliDownload || publicSiteAiAsk || apiDefinitionRoute || faqRoute || history || rollback || rollbackSingle || activation || activationBuild || themeV2 || previews || previewSingle || previewBuild || previewAsset || builds || buildSingle || buildContent || projectSites || siteSingle || siteDraft || sitePins || siteSources || siteAudienceRisk || siteDeactivate || siteSourcesResolution || siteNavigation || siteNavigationResolution || siteTheme || siteThemeResolution || siteDistributionSettings || siteRedirects || siteRedirectSingle || sitePublications || sitePublicationSingle || sitePublicationHealth || permission || teamListCreate || teamSingle || teamMembers || projectMembers || projectArchive || projectSpaces || spaceOwnerCandidates || spaceSingle || spaceArchive ||
			spaceTree || spaceTrash || spaceTrashEmpty || spaceFolders || spaceNodeSingle ||
			documentSingle || documentDeletePreflight || documentRestore || documentPurge || documentDuplicate || documentVariants || documentVariantSingle || documentVariantRestore || documentVariantPurge || projectDocuments || projectAnalytics || projectGovernance || spaceDocuments || draft || revision || editorial || documentGovernance || documentHealth ||
			assetCleanup || projectAssets || projectAssetImportUrl || projectAssetQuery || projectAssetFolders || assetFolderSingle || projectAssetMove || assetSingle || assetVersions || assetVersion || assetPreview || assetContent ||
			drawingRoute ||
			projectSnippets || snippetSingle || snippetDraft || snippetRevisions || snippetApprove || snippetArchive || snippetReferences ||
			projectSearch || identityProvider || identityProviderAccounts || identityProviderAccount ||
			organizationProfile || organizationCounts || projectCounts || organizationMembers || organizationMember || organizationMemberReset ||
			organizationApiTokens || organizationApiToken || permissionExplain ||
			siteRuntimes || siteRuntimeSingle || siteRuntimeHealthCheck ||
			siteEntrypoints || siteEntrypointVerify || siteEntrypointSetPrimary || siteEntrypointRevoke || siteEntrypointRestore || siteEntrypointRelease || siteSlugUpdate ||
			siteDefaultRuntime ||
			runtimeResolve ||
			authAuthorize || authCallback || authSession || authLogout ||
			authLogin || authSelectOrganization || authOrganizations || authSwitchOrganization || authChangePassword ||
			collection && (r.Method == "GET" || r.Method == "POST") ||
			single && (r.Method == "GET" || r.Method == "PATCH")) {
			a.pendingHandler(w, r, fallback)
			return
		}
		// Import uploads are multipart/form-data: the JSON body readers below
		// must not touch them. ImportHTTP builds the strict request object from
		// the raw request so the operation owns authorization, the multipart
		// parse and the write inside one authenticated transaction. It reports
		// the real internal failure instead of a generic problem so an
		// unrecoverable error stays diagnosable.
		if importRoute {
			switch {
			case spaceImportPreview:
				a.ImportHTTP(w, r, ImportSpacePreviewOp, segment[1])
			case spaceImportCommit:
				a.ImportHTTP(w, r, ImportSpaceCommitOp, segment[1])
			case documentImportPreview:
				a.ImportHTTP(w, r, ImportDocumentPreviewOp, segment[1])
			default:
				a.ImportHTTP(w, r, ImportDocumentApplyOp, segment[1])
			}
			return
		}
		if runtimeResolve {
			a.runtimeResolveHTTP(w, r)
			return
		}
		if authAuthorize || authCallback || authSession || authLogout || authLogin || authSelectOrganization {
			a.authHTTP(w, r)
			return
		}
		if publicSiteAiAsk {
			a.streamPublicSiteAiAskHTTP(r.Context(), w, segment[2], r)
			return
		}
		wire := &projectWire{request: r}
		// Archive commands are body-less POSTs; every other write carries one
		// JSON object. A trailing archive body is malformed, not ignored. Asset
		// uploads carry base64 content, so their transport cap sits above the
		// contract's 8 MiB decoded maximum; every other body stays at 1 MiB.
		if r.Method == "POST" || r.Method == "PATCH" || r.Method == "PUT" {
			if orgWebhookAction || projectWebhookAction || startAssetCleanup || projectArchive || spaceArchive || snippetArchive || faqCategoryArchive || apiDefinitionArchive || siteRuntimeHealthCheck || siteEntrypointSetPrimary || aiJobCancel || transferJobCancel || documentVariantRestore || faqRestore || faqVariantRestore || apiDefinitionRestore || docAnnotationResolve || docAnnotationReopen {
				if body, _ := io.LimitReader(r.Body, 1).Read(make([]byte, 1)); body > 0 {
					_ = problem("MALFORMED_REQUEST").write(w)
					return
				}
			} else if documentRestore {
				body, status := readOptionalJSONObject(w, r, 1<<20)
				if status != readBodyOK {
					writeReadBodyProblem(w, status, false)
					return
				}
				wire.body = body
			} else {
				var limit int64 = 1 << 20
				if (projectAssets || assetVersions) && r.Method == "POST" {
					limit = 12 << 20
				}
				if (apiDefinitionRevisions && r.Method == "POST") || apiDefinitionPreflight {
					limit = 12 << 20
				}
				if apiDefinitionTryIt {
					limit = 2 << 20
				}
				if mermaidCachePut {
					limit = 16 << 20
				}
				if (projectDrawings || drawingRevisions) && r.Method == "POST" {
					limit = 24 << 20
				}
				body, status := readJSONObject(w, r, limit)
				if status != readBodyOK {
					writeReadBodyProblem(w, status, projectDrawings || drawingRevisions)
					return
				}
				wire.body = body
			}
		} else if r.Method == "DELETE" {
			if documentVariantSingle || faqSingle || faqVariantSingle || buildSingle || rollbackSingle || sitePublicationSingle || (siteRedirectSingle && r.Method == "DELETE") || (docAnnotationThreadSingle && r.Method == "DELETE") || (docAnnotationCommentSingle && r.Method == "DELETE") {
				if body, _ := io.LimitReader(r.Body, 1).Read(make([]byte, 1)); body > 0 {
					_ = problem("MALFORMED_REQUEST").write(w)
					return
				}
			} else if documentSingle || (apiDefinitionSingle && r.Method == "DELETE") {
				body, status := readOptionalJSONObject(w, r, 1<<20)
				if status != readBodyOK {
					writeReadBodyProblem(w, status, false)
					return
				}
				wire.body = body
			} else if documentPurge || documentVariantPurge || faqPurge || faqVariantPurge || apiDefinitionPurge {
				body, status := readJSONObject(w, r, 1<<20)
				if status != readBodyOK {
					writeReadBodyProblem(w, status, false)
					return
				}
				wire.body = body
			}
		}
		ctx := context.WithValue(r.Context(), projectWireKey{}, wire)
		var err error
		switch {
		case cliDownloads || cliDownload:
			if cliDownload {
				result, e := a.DownloadCliBuild(ctx, coreapi.DownloadCliBuildRequestObject{
					FileName: coreapi.CliDownloadFileName(segment[2]),
				})
				err = e
				if err == nil {
					err = result.VisitDownloadCliBuildResponse(w)
				}
				break
			}
			result, e := a.ListCliDownloads(ctx, coreapi.ListCliDownloadsRequestObject{})
			err = e
			if err == nil {
				err = result.VisitListCliDownloadsResponse(w)
			}
		case aiRoute:
			if projAiAuthoringStream {
				a.streamProjectAiAuthoringHTTP(ctx, w, segment[1], wire)
				return
			}
			if projAiAsk {
				a.streamProjectAiAskHTTP(ctx, w, segment[1], wire)
				return
			}
			if docAiTranslateVariantStream {
				a.streamTranslateDocumentVariantHTTP(ctx, w, segment[1], wire)
				return
			}
			if orgAiTest {
				result, e := a.TestOrganizationAiConnection(ctx, coreapi.TestOrganizationAiConnectionRequestObject{OrganizationId: segment[1]})
				err = e
				if err == nil {
					err = result.VisitTestOrganizationAiConnectionResponse(w)
				}
			} else {
				var op, targetID string
				switch {
				case orgAiSettings && r.Method == "GET":
					op, targetID = opOrgAiSettingsGet, segment[1]
				case orgAiSettings && r.Method == "PUT":
					op, targetID = opOrgAiSettingsReplace, segment[1]
				case orgAiUsage:
					op, targetID = opOrgAiUsage, segment[1]
				case projAiSettings && r.Method == "GET":
					op, targetID = opProjectAiSettingsGet, segment[1]
				case projAiSettings && r.Method == "PUT":
					op, targetID = opProjectAiSettingsPut, segment[1]
				case projAiJobs:
					op, targetID = opProjectAiJobsList, segment[1]
				case projAiUsage:
					op, targetID = opProjectAiUsage, segment[1]
				case projAiFaqDrafts:
					op, targetID = opAiGenerateFaqDrafts, segment[1]
				case siteAiSettings && r.Method == "GET":
					op, targetID = opSiteAiSettingsGet, segment[1]
				case siteAiSettings && r.Method == "PUT":
					op, targetID = opSiteAiSettingsReplace, segment[1]
				case aiJobSingle:
					op, targetID = opAiJobGet, segment[2]
				case aiJobCancel:
					op, targetID = opAiJobCancel, segment[2]
				case aiJobApply:
					op, targetID = opAiJobApply, segment[2]
				case aiCommitFaqDrafts:
					op, targetID = opAiCommitFaqDrafts, segment[2]
				case aiCommitApiGuide:
					op, targetID = opAiCommitApiGuide, segment[2]
				case docAiTranslateVariant:
					op, targetID = opTranslateDocumentVariant, segment[1]
				}
				var response *projectResponse
				response, err = a.projectOperation(ctx, op, targetID, nil)
				if err == nil {
					err = response.write(w)
				}
			}
		case history || rollback || rollbackSingle || activation || activationBuild || themeV2 || previews || previewSingle || previewBuild || previewAsset || builds || buildSingle || buildContent || projectSites || siteSingle || siteDraft || sitePins || siteSources || siteAudienceRisk || siteDeactivate ||
			siteSourcesResolution || siteNavigation || siteNavigationResolution || siteTheme || siteThemeResolution ||
			sitePublications || sitePublicationSingle || sitePublicationHealth:
			op := "site-get"
			var extra any
			switch {
			case history:
				op = "publication-history"
			case rollbackSingle:
				op = "publication-rollback-delete"
				extra = segment[3]
			case rollback:
				op = "publication-rollback-compare"
				if r.Method == "POST" {
					op = "publication-rollback"
				}
				extra = segment[3]
			case activation:
				op = "publication-activation-compare"
				if r.Method == "POST" {
					op = "publication-activate"
				}
				extra = segment[3]
			case activationBuild:
				op = "publication-activation-build"
				extra = segment[3]
			case themeV2:
				op = "site-theme-resolve-v2"
			case previews:
				op = "site-preview-list"
				if r.Method == "POST" {
					op = "site-preview-create"
				}
			case previewSingle || previewBuild:
				op = "site-preview-get"
				if previewBuild {
					op = "site-preview-build"
				}
				extra = segment[3]
			case previewAsset:
				op = "site-preview-asset"
				extra = []string{segment[3], segment[5]}
			case builds:
				op = "publication-build-list"
				if r.Method == "POST" {
					op = "publication-build-create"
				}
				extra = segment[3]
			case buildSingle || buildContent:
				op = "publication-build-get"
				if buildContent {
					op = "publication-build-content"
				} else if r.Method == "DELETE" {
					op = "publication-build-delete"
				}
				extra = segment[3]
			case projectSites:
				op = "site-list"
				if r.Method == "POST" {
					op = "site-create"
				}
			case siteDraft:
				op = "site-save"
			case siteSingle && r.Method == "PATCH":
				op = "site-update"
			case sitePins:
				op = "site-pins-get"
				if r.Method == "PUT" {
					op = "site-pins-replace"
				}
			case siteSourcesResolution:
				op = "site-sources-resolve"
			case siteNavigationResolution:
				op = "site-navigation-resolve"
			case siteThemeResolution:
				op = "site-theme-resolve"
			case sitePublicationSingle:
				op = "publication-get"
				if r.Method == "DELETE" {
					op = "publication-snapshot-delete"
				}
				extra = segment[3]
			case sitePublicationHealth:
				op = "publication-health-get"
				extra = segment[3]
			case sitePublications:
				op = "publication-list"
				if r.Method == "POST" {
					op = "publication-snapshot-create"
				}
			case siteNavigation:
				op = "site-navigation-get"
				if r.Method == "PUT" {
					op = "site-navigation-replace"
				}
			case siteTheme:
				op = "site-theme-get"
				if r.Method == "PUT" {
					op = "site-theme-replace"
				}
			case siteSources:
				op = "site-sources-get"
				if r.Method == "PUT" {
					op = "site-sources-replace"
				}
			case siteAudienceRisk:
				op = "site-audience-risk-get"
				if r.Method == "POST" {
					op = "site-audience-confirm"
				}
			case siteDeactivate:
				op = "site-deactivate"
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], extra)
			if err == nil {
				err = response.write(w)
			}
		case siteDistributionSettings && r.Method == "GET":
			result, e := a.GetSiteDistributionSettings(ctx, coreapi.GetSiteDistributionSettingsRequestObject{SiteId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetSiteDistributionSettingsResponse(w)
			}
		case siteDistributionSettings:
			result, e := a.ReplaceSiteDistributionSettings(ctx, coreapi.ReplaceSiteDistributionSettingsRequestObject{SiteId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitReplaceSiteDistributionSettingsResponse(w)
			}
		case siteRedirects && r.Method == "GET":
			result, e := a.ListSiteRedirects(ctx, coreapi.ListSiteRedirectsRequestObject{SiteId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListSiteRedirectsResponse(w)
			}
		case siteRedirects:
			result, e := a.CreateSiteRedirect(ctx, coreapi.CreateSiteRedirectRequestObject{SiteId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateSiteRedirectResponse(w)
			}
		case siteRedirectSingle && r.Method == "PATCH":
			result, e := a.UpdateSiteRedirect(ctx, coreapi.UpdateSiteRedirectRequestObject{SiteId: segment[1], RedirectId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitUpdateSiteRedirectResponse(w)
			}
		case siteRedirectSingle:
			result, e := a.DeleteSiteRedirect(ctx, coreapi.DeleteSiteRedirectRequestObject{SiteId: segment[1], RedirectId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitDeleteSiteRedirectResponse(w)
			}
		case teamListCreate || teamSingle || teamMembers || projectMembers:
			op := "project-member-list"
			switch {
			case teamListCreate:
				op = "team-list"
				if r.Method == "POST" {
					op = "team-create"
				}
			case teamSingle:
				op = "team-get"
				if r.Method == "PUT" {
					op = "team-update"
				}
			case teamMembers:
				op = "team-members-replace"
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], nil)
			if err == nil {
				err = response.write(w)
			}
		case organizationProfile && r.Method == http.MethodGet:
			result, e := a.GetOrganizationProfile(ctx, coreapi.GetOrganizationProfileRequestObject{OrganizationId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetOrganizationProfileResponse(w)
			}
		case organizationProfile:
			result, e := a.UpdateOrganizationProfile(ctx, coreapi.UpdateOrganizationProfileRequestObject{OrganizationId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitUpdateOrganizationProfileResponse(w)
			}
		case organizationCounts:
			result, e := a.GetOrganizationCounts(ctx, coreapi.GetOrganizationCountsRequestObject{OrganizationId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetOrganizationCountsResponse(w)
			}
		case projectCounts:
			result, e := a.GetProjectCounts(ctx, coreapi.GetProjectCountsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetProjectCountsResponse(w)
			}
		case organizationMembers || organizationMember:
			op := "organization-member-list"
			var request any
			switch {
			case organizationMembers && r.Method == "POST":
				op = "organization-member-create"
			case organizationMember && r.Method == "PUT":
				op = "organization-member-update"
				request = segment[3]
			case organizationMember && r.Method == "DELETE":
				op = "organization-member-remove"
				request = segment[3]
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], request)
			if err == nil {
				err = response.write(w)
			}
		case notificationRoute:
			var response *projectResponse
			response, err = a.notificationHTTP(ctx, r, segment)
			if err == nil {
				err = response.write(w)
			}
		case organizationMemberReset:
			var response *projectResponse
			response, err = a.projectOperation(ctx, "organization-member-password-reset", segment[1], segment[3])
			if err == nil {
				err = response.write(w)
			}
		case organizationApiTokens || organizationApiToken:
			op := "organization-api-tokens"
			var request any
			if organizationApiTokens && r.Method == "POST" {
				op = "organization-api-token-create"
			}
			if organizationApiToken {
				op = "organization-api-token-revoke"
				request = segment[3]
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], request)
			if err == nil {
				err = response.write(w)
			}
		case siteRuntimes || siteRuntimeSingle || siteRuntimeHealthCheck ||
			siteEntrypoints || siteEntrypointVerify || siteEntrypointSetPrimary || siteEntrypointRevoke || siteEntrypointRestore || siteEntrypointRelease || siteSlugUpdate ||
			siteDefaultRuntime:
			switch {
			case siteRuntimeHealthCheck:
				result, e := a.CheckOrganizationSiteRuntimeHealth(ctx, coreapi.CheckOrganizationSiteRuntimeHealthRequestObject{
					OrganizationId: segment[1],
					RuntimeId:      segment[3],
				})
				err = e
				if err == nil {
					err = result.VisitCheckOrganizationSiteRuntimeHealthResponse(w)
				}
			case siteEntrypointVerify:
				result, e := a.VerifySiteEntrypoint(ctx, coreapi.VerifySiteEntrypointRequestObject{
					SiteId:       segment[1],
					EntrypointId: segment[3],
				})
				err = e
				if err == nil {
					err = result.VisitVerifySiteEntrypointResponse(w)
				}
			default:
				var op string
				var request any
				switch {
				case siteRuntimes && r.Method == "GET":
					op = "site-runtime-list"
				case siteRuntimes && r.Method == "POST":
					op = "site-runtime-create"
				case siteRuntimeSingle && r.Method == "GET":
					op = "site-runtime-get"
					request = segment[3]
				case siteRuntimeSingle && r.Method == "PATCH":
					op = "site-runtime-update"
					request = segment[3]
				case siteEntrypoints && r.Method == "GET":
					op = "site-entrypoint-list"
				case siteEntrypoints && r.Method == "POST":
					op = "site-entrypoint-create"
				case siteEntrypointSetPrimary:
					op = "site-entrypoint-set-primary"
					request = segment[3]
				case siteEntrypointRevoke:
					op = "site-entrypoint-revoke"
					request = segment[3]
				case siteEntrypointRestore:
					op = "site-entrypoint-restore"
					request = segment[3]
				case siteEntrypointRelease:
					op = "site-entrypoint-release"
					request = segment[3]
				case siteSlugUpdate:
					op = "site-slug-update"
				case siteDefaultRuntime:
					op = "site-default-runtime-set"
				}
				var response *projectResponse
				response, err = a.projectOperation(ctx, op, segment[1], request)
				if err == nil {
					err = response.write(w)
				}
			}
		case authOrganizations || authSwitchOrganization || authChangePassword:
			op := "auth-organizations"
			switch {
			case authSwitchOrganization:
				op = "auth-switch-organization"
			case authChangePassword:
				op = "auth-password-change"
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, "", nil)
			if err == nil {
				err = response.write(w)
			}
		case permissionExplain:
			result, e := a.ExplainEffectivePermissions(ctx, coreapi.ExplainEffectivePermissionsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitExplainEffectivePermissionsResponse(w)
			}
		case identityProvider || identityProviderAccounts || identityProviderAccount:
			op := "identity-provider-get"
			var request any
			switch {
			case identityProvider && r.Method == "PUT":
				op = "identity-provider-put"
			case identityProvider && r.Method == "DELETE":
				op = "identity-provider-delete"
			case identityProviderAccounts:
				op = "identity-accounts"
			case identityProviderAccount:
				op = "identity-account-bind"
				if r.Method == "DELETE" {
					op = "identity-account-unbind"
				}
				request = segment[4]
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], request)
			if err == nil {
				err = response.write(w)
			}
		case apiDefinitionRoute:
			if apiDefinitionTryIt {
				result, e := a.ExecuteApiDefinitionTryIt(ctx, coreapi.ExecuteApiDefinitionTryItRequestObject{
					ApiDefinitionId: segment[1],
					Revision:        coreapi.RevisionNumber(assetVersionNumber(segment[3])),
				})
				err = e
				if err == nil {
					err = result.VisitExecuteApiDefinitionTryItResponse(w)
				}
				break
			}
			op := "api-definition-get"
			target := 0
			switch {
			case projectApiDefinitions:
				op = "api-definition-list"
				if r.Method == "POST" {
					op = "api-definition-create"
				}
			case apiDefinitionTrash:
				op = "project-api-definition-trash-list"
			case apiDefinitionTrashEmpty:
				op = "project-api-definition-trash-empty"
			case apiDefinitionSingle && r.Method == "PATCH":
				op = "api-definition-update"
			case apiDefinitionSingle && r.Method == "DELETE":
				op = "api-definition-delete"
			case apiDefinitionDeletePreflight:
				op = "api-definition-delete-preflight"
			case apiDefinitionRestore:
				op = "api-definition-restore"
			case apiDefinitionPurge:
				op = "api-definition-purge"
			case apiDefinitionArchive:
				op = "api-definition-archive"
			case apiDefinitionRevisions:
				op = "api-definition-revision-list"
				if r.Method == "POST" {
					op = "api-definition-revision-import"
				}
			case apiDefinitionPreflight:
				op = "api-definition-revision-preflight"
			case apiDefinitionRevision:
				op = "api-definition-revision-get"
				target = assetVersionNumber(segment[3])
			case apiDefinitionContract:
				op = "api-definition-revision-contract"
				target = assetVersionNumber(segment[3])
			case apiDefinitionGuide:
				op = opAiGenerateApiGuide
				target = assetVersionNumber(segment[3])
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], target)
			if err == nil {
				err = response.write(w)
			}
		case faqRoute:
			op := "faq-get"
			var reqArg any
			switch {
			case faqProject:
				op = "faq-list"
				if r.Method == "POST" {
					op = "faq-create"
				}
			case faqTrash:
				op = "project-faq-trash-list"
			case faqTrashEmpty:
				op = "project-faq-trash-empty"
			case faqSingle && r.Method == "DELETE":
				op = "faq-delete"
			case faqRestore:
				op = "faq-restore"
			case faqPurge:
				op = "faq-purge"
			case faqVariants:
				op = "faq-variant-create"
			case faqVariantSingle:
				op = "faq-variant-delete"
				reqArg = segment[3]
			case faqVariantRestore:
				op = "faq-variant-restore"
				reqArg = segment[3]
			case faqVariantPurge:
				op = "faq-variant-purge"
				reqArg = segment[3]
			case faqLocale:
				op = "faq-locale-create"
			case faqDraft:
				op = "faq-draft-get"
				if r.Method == "PUT" {
					op = "faq-draft-save"
				}
			case faqRevisions:
				op = "faq-revision-list"
				if r.Method == "POST" {
					op = "faq-revision-create"
				}
			case faqEditorial:
				op = "faq-editorial-get"
				if r.Method == "POST" {
					op = "faq-editorial-action"
				}
			case faqCategories:
				op = "faq-category-list"
				if r.Method == "POST" {
					op = "faq-category-create"
				}
			case faqCategory:
				op = "faq-category-get"
				if r.Method == "PATCH" {
					op = "faq-category-update"
				}
			case faqCategoryArchive:
				op = "faq-category-archive"
			case faqCategoryAssignments:
				op = "faq-category-assignments-get"
				if r.Method == "POST" {
					op = "faq-category-assign"
				}
			case faqRelatedDocuments:
				op = "faq-related-documents"
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], reqArg)
			if err == nil {
				err = response.write(w)
			}
		case projectSnippets || snippetSingle || snippetDraft || snippetRevisions || snippetApprove || snippetArchive || snippetReferences:
			op := "snippet-get"
			target := 0
			switch {
			case projectSnippets:
				op = "snippet-list"
				if r.Method == "POST" {
					op = "snippet-create"
				}
			case snippetDraft:
				op = "snippet-draft"
				if r.Method == "PUT" {
					op = "snippet-save"
				}
			case snippetRevisions:
				op = "snippet-revisions"
				if r.Method == "POST" {
					op = "snippet-freeze"
				}
			case snippetApprove:
				op = "snippet-approve"
				target = assetVersionNumber(segment[3])
			case snippetArchive:
				op = "snippet-archive"
			case snippetReferences:
				op = "snippet-references"
			}
			var response *projectResponse
			response, err = a.projectOperation(ctx, op, segment[1], target)
			if err == nil {
				err = response.write(w)
			}
		case assetCleanup:
			op := "asset-cleanup-latest"
			var extra any
			if startAssetCleanup {
				op = "asset-cleanup-start"
			} else if len(segment) == 4 {
				op, extra = "asset-cleanup-get", segment[3]
				if r.Method == "POST" {
					op = "asset-cleanup-act"
				}
			}
			result, e := a.projectOperation(ctx, op, segment[1], extra)
			err = e
			if err == nil {
				err = result.write(w)
			}
		case projectAssetQuery:
			result, e := a.QueryAssets(ctx, coreapi.QueryAssetsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitQueryAssetsResponse(w)
			}
		case projectAssetFolders && r.Method == "GET":
			result, e := a.ListAssetFolders(ctx, coreapi.ListAssetFoldersRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListAssetFoldersResponse(w)
			}
		case projectAssetFolders:
			result, e := a.CreateAssetFolder(ctx, coreapi.CreateAssetFolderRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateAssetFolderResponse(w)
			}
		case projectAssetMove:
			result, e := a.MoveAssets(ctx, coreapi.MoveAssetsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitMoveAssetsResponse(w)
			}
		case assetFolderSingle && r.Method == "GET":
			result, e := a.GetAssetFolder(ctx, coreapi.GetAssetFolderRequestObject{FolderId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetAssetFolderResponse(w)
			}
		case assetFolderSingle && r.Method == "PATCH":
			result, e := a.RenameAssetFolder(ctx, coreapi.RenameAssetFolderRequestObject{FolderId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitRenameAssetFolderResponse(w)
			}
		case assetFolderSingle:
			result, e := a.DeleteAssetFolder(ctx, coreapi.DeleteAssetFolderRequestObject{FolderId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitDeleteAssetFolderResponse(w)
			}
		case projectAssets && r.Method == "GET":
			result, e := a.ListAssets(ctx, coreapi.ListAssetsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListAssetsResponse(w)
			}
		case projectAssets:
			result, e := a.CreateAsset(ctx, coreapi.CreateAssetRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateAssetResponse(w)
			}
		case projectAssetImportUrl:
			result, e := a.ImportAssetFromUrl(ctx, coreapi.ImportAssetFromUrlRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitImportAssetFromUrlResponse(w)
			}
		case assetSingle && r.Method == "GET":
			result, e := a.GetAsset(ctx, coreapi.GetAssetRequestObject{AssetId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetAssetResponse(w)
			}
		case assetSingle:
			result, e := a.UpdateAsset(ctx, coreapi.UpdateAssetRequestObject{AssetId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitUpdateAssetResponse(w)
			}
		case assetVersions && r.Method == "GET":
			result, e := a.ListAssetVersions(ctx, coreapi.ListAssetVersionsRequestObject{AssetId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListAssetVersionsResponse(w)
			}
		case assetVersions:
			result, e := a.ReplaceAsset(ctx, coreapi.ReplaceAssetRequestObject{AssetId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitReplaceAssetResponse(w)
			}
		case assetVersion:
			result, e := a.GetAssetVersion(ctx, coreapi.GetAssetVersionRequestObject{AssetId: segment[1], Version: assetVersionNumber(segment[3])})
			err = e
			if err == nil {
				err = result.VisitGetAssetVersionResponse(w)
			}
		case assetPreview:
			result, e := a.GetAssetVersionPreview(ctx, coreapi.GetAssetVersionPreviewRequestObject{
				AssetId: segment[1], Version: assetVersionNumber(segment[3]), Variant: coreapi.AssetPreviewVariant(segment[5]),
			})
			err = e
			if err == nil {
				err = result.VisitGetAssetVersionPreviewResponse(w)
			}
		case assetContent:
			result, e := a.GetAssetVersionContent(ctx, coreapi.GetAssetVersionContentRequestObject{AssetId: segment[1], Version: assetVersionNumber(segment[3])})
			err = e
			if err == nil {
				err = result.VisitGetAssetVersionContentResponse(w)
			}
		case projectDrawings:
			result, e := a.CreateProjectDrawing(ctx, coreapi.CreateProjectDrawingRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateProjectDrawingResponse(w)
			}
		case drawingRevisions:
			result, e := a.CreateDrawingRevision(ctx, coreapi.CreateDrawingRevisionRequestObject{ProjectId: segment[1], DrawingId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitCreateDrawingRevisionResponse(w)
			}
		case drawingRevision:
			result, e := a.GetDrawingRevision(ctx, coreapi.GetDrawingRevisionRequestObject{ProjectId: segment[1], DrawingId: segment[3], Version: assetVersionNumber(segment[5])})
			err = e
			if err == nil {
				err = result.VisitGetDrawingRevisionResponse(w)
			}
		case drawingRevisionSvg:
			result, e := a.GetDrawingRevisionSvg(ctx, coreapi.GetDrawingRevisionSvgRequestObject{ProjectId: segment[1], DrawingId: segment[3], Version: assetVersionNumber(segment[5])})
			err = e
			if err == nil {
				err = result.VisitGetDrawingRevisionSvgResponse(w)
			}
		case drawingRevisionSchema:
			result, e := a.GetDrawingRevisionSchema(ctx, coreapi.GetDrawingRevisionSchemaRequestObject{ProjectId: segment[1], DrawingId: segment[3], Version: assetVersionNumber(segment[5])})
			err = e
			if err == nil {
				err = result.VisitGetDrawingRevisionSchemaResponse(w)
			}
		case revision || editorial:
			var response *projectResponse
			op := "revision-list"
			if revision && r.Method == "POST" {
				op = "revision-create"
			}
			if editorial {
				op = "editorial-get"
				if r.Method == "POST" {
					op = "editorial-action"
				}
			}
			response, err = a.projectOperation(ctx, op, segment[1], nil)
			if err == nil {
				err = response.write(w)
			}
		case draft && r.Method == "GET":
			result, e := a.GetWorkingCopy(ctx, coreapi.GetWorkingCopyRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetWorkingCopyResponse(w)
			}
		case draft:
			result, e := a.SaveWorkingCopy(ctx, coreapi.SaveWorkingCopyRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitSaveWorkingCopyResponse(w)
			}
		case projectDocuments:
			result, e := a.ListProjectDocuments(ctx, coreapi.ListProjectDocumentsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListProjectDocumentsResponse(w)
			}
		case projectSearch:
			result, e := a.SearchProject(ctx, coreapi.SearchProjectRequestObject{
				ProjectId: segment[1],
				Params:    parseSearchProjectParams(r.URL.Query()),
			})
			err = e
			if err == nil {
				err = result.VisitSearchProjectResponse(w)
			}
		case spaceTree:
			result, e := a.GetSpaceTree(ctx, coreapi.GetSpaceTreeRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetSpaceTreeResponse(w)
			}
		case spaceTrash:
			result, e := a.ListSpaceTrash(ctx, coreapi.ListSpaceTrashRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListSpaceTrashResponse(w)
			}
		case spaceTrashEmpty:
			result, e := a.EmptySpaceTrash(ctx, coreapi.EmptySpaceTrashRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitEmptySpaceTrashResponse(w)
			}
		case spaceFolders:
			result, e := a.CreateSpaceFolder(ctx, coreapi.CreateSpaceFolderRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateSpaceFolderResponse(w)
			}
		case spaceNodeSingle && r.Method == "PATCH":
			result, e := a.UpdateSpaceNode(ctx, coreapi.UpdateSpaceNodeRequestObject{SpaceId: segment[1], NodeId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitUpdateSpaceNodeResponse(w)
			}
		case spaceNodeSingle:
			result, e := a.DeleteSpaceFolder(ctx, coreapi.DeleteSpaceFolderRequestObject{SpaceId: segment[1], NodeId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitDeleteSpaceFolderResponse(w)
			}
		case spaceDocuments && r.Method == "GET":
			result, e := a.ListSpaceDocuments(ctx, coreapi.ListSpaceDocumentsRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListSpaceDocumentsResponse(w)
			}
		case spaceDocuments:
			result, e := a.CreateDocument(ctx, coreapi.CreateDocumentRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateDocumentResponse(w)
			}
		case permission:
			id := strings.TrimSuffix(strings.TrimPrefix(path, "/projects/"), "/permissions")
			if r.Method == "PUT" {
				result, e := a.UpdatePermissions(ctx, coreapi.UpdatePermissionsRequestObject{ProjectId: id})
				err = e
				if err == nil {
					err = result.VisitUpdatePermissionsResponse(w)
				}
			} else {
				result, e := a.GetPermissions(ctx, coreapi.GetPermissionsRequestObject{ProjectId: id})
				err = e
				if err == nil {
					err = result.VisitGetPermissionsResponse(w)
				}
			}
		case projectArchive:
			result, e := a.ArchiveProject(ctx, coreapi.ArchiveProjectRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitArchiveProjectResponse(w)
			}
		case spaceArchive:
			result, e := a.ArchiveSpace(ctx, coreapi.ArchiveSpaceRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitArchiveSpaceResponse(w)
			}
		case documentSingle && r.Method == "GET":
			result, e := a.GetDocument(ctx, coreapi.GetDocumentRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetDocumentResponse(w)
			}
		case documentSingle && r.Method == "DELETE":
			result, e := a.DeleteDocument(ctx, coreapi.DeleteDocumentRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitDeleteDocumentResponse(w)
			}
		case documentDeletePreflight:
			result, e := a.GetDocumentDeletePreflight(ctx, coreapi.GetDocumentDeletePreflightRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetDocumentDeletePreflightResponse(w)
			}
		case documentRestore:
			result, e := a.RestoreDocument(ctx, coreapi.RestoreDocumentRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitRestoreDocumentResponse(w)
			}
		case documentPurge:
			result, e := a.PurgeDocument(ctx, coreapi.PurgeDocumentRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitPurgeDocumentResponse(w)
			}
		case documentDuplicate:
			result, e := a.DuplicateDocument(ctx, coreapi.DuplicateDocumentRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitDuplicateDocumentResponse(w)
			}
		case documentVariants:
			result, e := a.CreateDocumentVariant(ctx, coreapi.CreateDocumentVariantRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateDocumentVariantResponse(w)
			}
		case documentVariantSingle:
			result, e := a.DeleteDocumentVariant(ctx, coreapi.DeleteDocumentVariantRequestObject{DocumentId: segment[1], Locale: segment[3]})
			err = e
			if err == nil {
				err = result.VisitDeleteDocumentVariantResponse(w)
			}
		case documentVariantRestore:
			result, e := a.RestoreDocumentVariant(ctx, coreapi.RestoreDocumentVariantRequestObject{DocumentId: segment[1], Locale: segment[3]})
			err = e
			if err == nil {
				err = result.VisitRestoreDocumentVariantResponse(w)
			}
		case documentVariantPurge:
			result, e := a.PurgeDocumentVariant(ctx, coreapi.PurgeDocumentVariantRequestObject{DocumentId: segment[1], Locale: segment[3]})
			err = e
			if err == nil {
				err = result.VisitPurgeDocumentVariantResponse(w)
			}
		case documentGovernance && r.Method == "GET":
			result, e := a.GetDocumentGovernance(ctx, coreapi.GetDocumentGovernanceRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetDocumentGovernanceResponse(w)
			}
		case documentGovernance:
			result, e := a.UpdateDocumentGovernance(ctx, coreapi.UpdateDocumentGovernanceRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitUpdateDocumentGovernanceResponse(w)
			}
		case documentHealth:
			result, e := a.GetDocumentHealth(ctx, coreapi.GetDocumentHealthRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetDocumentHealthResponse(w)
			}
		case docAnnotationThreads && r.Method == "GET":
			result, e := a.ListDocumentAnnotationThreads(ctx, coreapi.ListDocumentAnnotationThreadsRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListDocumentAnnotationThreadsResponse(w)
			}
		case docAnnotationThreads:
			result, e := a.CreateDocumentAnnotationThread(ctx, coreapi.CreateDocumentAnnotationThreadRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateDocumentAnnotationThreadResponse(w)
			}
		case docAnnotationThreadSingle && r.Method == "GET":
			result, e := a.GetDocumentAnnotationThread(ctx, coreapi.GetDocumentAnnotationThreadRequestObject{DocumentId: segment[1], ThreadId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitGetDocumentAnnotationThreadResponse(w)
			}
		case docAnnotationThreadSingle:
			result, e := a.DeleteDocumentAnnotationThread(ctx, coreapi.DeleteDocumentAnnotationThreadRequestObject{DocumentId: segment[1], ThreadId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitDeleteDocumentAnnotationThreadResponse(w)
			}
		case docAnnotationComments:
			result, e := a.CreateDocumentAnnotationComment(ctx, coreapi.CreateDocumentAnnotationCommentRequestObject{DocumentId: segment[1], ThreadId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitCreateDocumentAnnotationCommentResponse(w)
			}
		case docAnnotationCommentSingle && r.Method == "PATCH":
			result, e := a.UpdateDocumentAnnotationComment(ctx, coreapi.UpdateDocumentAnnotationCommentRequestObject{DocumentId: segment[1], ThreadId: segment[3], CommentId: segment[5]})
			err = e
			if err == nil {
				err = result.VisitUpdateDocumentAnnotationCommentResponse(w)
			}
		case docAnnotationCommentSingle:
			result, e := a.DeleteDocumentAnnotationComment(ctx, coreapi.DeleteDocumentAnnotationCommentRequestObject{DocumentId: segment[1], ThreadId: segment[3], CommentId: segment[5]})
			err = e
			if err == nil {
				err = result.VisitDeleteDocumentAnnotationCommentResponse(w)
			}
		case docAnnotationResolve:
			result, e := a.ResolveDocumentAnnotationThread(ctx, coreapi.ResolveDocumentAnnotationThreadRequestObject{DocumentId: segment[1], ThreadId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitResolveDocumentAnnotationThreadResponse(w)
			}
		case docAnnotationReopen:
			result, e := a.ReopenDocumentAnnotationThread(ctx, coreapi.ReopenDocumentAnnotationThreadRequestObject{DocumentId: segment[1], ThreadId: segment[3]})
			err = e
			if err == nil {
				err = result.VisitReopenDocumentAnnotationThreadResponse(w)
			}
		case docAnnotationMentionCandidates:
			result, e := a.ListDocumentAnnotationMentionCandidates(ctx, coreapi.ListDocumentAnnotationMentionCandidatesRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListDocumentAnnotationMentionCandidatesResponse(w)
			}
		case projectAnnotationInbox:
			result, e := a.ListProjectAnnotationInbox(ctx, coreapi.ListProjectAnnotationInboxRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListProjectAnnotationInboxResponse(w)
			}
		case projectAnnotationInboxMarkRead:
			result, e := a.MarkProjectAnnotationInboxRead(ctx, coreapi.MarkProjectAnnotationInboxReadRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitMarkProjectAnnotationInboxReadResponse(w)
			}
		case documentExport:
			result, e := a.ExportDocument(ctx, coreapi.ExportDocumentRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitExportDocumentResponse(w)
			}
		case documentExportJob:
			result, e := a.CreateDocumentExportJob(ctx, coreapi.CreateDocumentExportJobRequestObject{DocumentId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateDocumentExportJobResponse(w)
			}
		case spaceExportJob:
			result, e := a.CreateSpaceExportJob(ctx, coreapi.CreateSpaceExportJobRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateSpaceExportJobResponse(w)
			}
		case projectTransferJobs:
			result, e := a.ListProjectTransferJobs(ctx, coreapi.ListProjectTransferJobsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListProjectTransferJobsResponse(w)
			}
		case transferJob && r.Method == "GET":
			result, e := a.GetTransferJob(ctx, coreapi.GetTransferJobRequestObject{JobId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetTransferJobResponse(w)
			}
		case transferJob:
			result, e := a.DeleteTransferJob(ctx, coreapi.DeleteTransferJobRequestObject{JobId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitDeleteTransferJobResponse(w)
			}
		case transferJobCancel:
			result, e := a.CancelTransferJob(ctx, coreapi.CancelTransferJobRequestObject{JobId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCancelTransferJobResponse(w)
			}
		case transferJobArtifact:
			result, e := a.GetTransferJobArtifact(ctx, coreapi.GetTransferJobArtifactRequestObject{JobId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetTransferJobArtifactResponse(w)
			}
		case mermaidCacheMissing:
			result, e := a.FindMissingMermaidRenders(ctx, coreapi.FindMissingMermaidRendersRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitFindMissingMermaidRendersResponse(w)
			}
		case mermaidCachePut:
			result, e := a.PutMermaidRenderCache(ctx, coreapi.PutMermaidRenderCacheRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitPutMermaidRenderCacheResponse(w)
			}
		case projectAnalytics:
			result, e := a.GetProjectAnalytics(ctx, coreapi.GetProjectAnalyticsRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetProjectAnalyticsResponse(w)
			}
		case projectGovernance:
			result, e := a.ListProjectGovernance(ctx, coreapi.ListProjectGovernanceRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListProjectGovernanceResponse(w)
			}
		case spaceOwnerCandidates:
			result, e := a.ListSpaceOwnerCandidates(ctx, coreapi.ListSpaceOwnerCandidatesRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListSpaceOwnerCandidatesResponse(w)
			}
		case projectSpaces && r.Method == "GET":
			result, e := a.ListSpaces(ctx, coreapi.ListSpacesRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitListSpacesResponse(w)
			}
		case projectSpaces:
			result, e := a.CreateSpace(ctx, coreapi.CreateSpaceRequestObject{ProjectId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitCreateSpaceResponse(w)
			}
		case spaceSingle && r.Method == "GET":
			result, e := a.GetSpace(ctx, coreapi.GetSpaceRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitGetSpaceResponse(w)
			}
		case spaceSingle:
			result, e := a.UpdateSpace(ctx, coreapi.UpdateSpaceRequestObject{SpaceId: segment[1]})
			err = e
			if err == nil {
				err = result.VisitUpdateSpaceResponse(w)
			}
		case collection && r.Method == "GET":
			result, e := a.ListProjects(ctx, coreapi.ListProjectsRequestObject{})
			err = e
			if err == nil {
				err = result.VisitListProjectsResponse(w)
			}
		case collection:
			result, e := a.CreateProject(ctx, coreapi.CreateProjectRequestObject{})
			err = e
			if err == nil {
				err = result.VisitCreateProjectResponse(w)
			}
		case r.Method == "GET":
			result, e := a.GetProject(ctx, coreapi.GetProjectRequestObject{ProjectId: strings.TrimPrefix(path, "/projects/")})
			err = e
			if err == nil {
				err = result.VisitGetProjectResponse(w)
			}
		default:
			result, e := a.UpdateProject(ctx, coreapi.UpdateProjectRequestObject{ProjectId: strings.TrimPrefix(path, "/projects/")})
			err = e
			if err == nil {
				err = result.VisitUpdateProjectResponse(w)
			}
		}
		if err != nil {
			slog.Error("core project handler failed",
				"method", r.Method,
				"path", r.URL.Path,
				"error", err.Error(),
			)
			_ = problem("INTERNAL_ERROR").write(w)
		}
	})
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
	type spec struct {
		status      int
		title, slug string
	}
	defs := map[string]spec{
		"MALFORMED_REQUEST":            {400, "Malformed request", "malformed-request"},
		"INVALID_CURSOR":               {400, "Cursor unavailable", "invalid-cursor"},
		"UNAUTHENTICATED":              {401, "Authentication required", "unauthenticated"},
		"FORBIDDEN":                    {403, "Action denied", "forbidden"},
		"NOT_FOUND":                    {404, "Resource unavailable", "not-found"},
		"ACTIVATION_CONFLICT":          {409, "Active candidate changed", "activation-conflict"},
		"PREVIEW_STALE":                {409, "Draft preview is stale", "preview-stale"},
		"ASSET_CLEANUP_STATE":          {409, "Cleanup action unavailable", "asset-cleanup-state"},
		"ASSET_FOLDER_NAME_CONFLICT":   {409, "Folder name already used", "asset-folder-name-conflict"},
		"ASSET_FOLDER_NOT_EMPTY":       {409, "Folder still holds assets", "asset-folder-not-empty"},
		"BUILD_NOT_READY":              {409, "Build artifact is not ready", "build-not-ready"},
		"ARCHIVED":                     {409, "Resource is archived", "archived"},
		"IDEMPOTENCY_KEY_REUSED":       {409, "Key already used for another request", "idempotency-key-reused"},
		"IDEMPOTENCY_IN_PROGRESS":      {409, "Request in progress", "idempotency-in-progress"},
		"API_DEFINITION_SLUG_EXISTS":   {409, "API definition slug already exists", "api-definition-slug-exists"},
		"API_DEFINITION_HAS_REVISIONS": {409, "API definition has revisions", "api-definition-has-revisions"},
		"RESOURCE_CONFLICT":            {412, "Resource changed", "resource-conflict"},
		"VALIDATION_FAILED":            {422, "Invalid input", "validation-failed"},
		"PRECONDITION_REQUIRED":        {428, "If-Match required", "precondition-required"},
		"LAST_ADMINISTRATOR":           {409, "Last administrator required", "last-administrator"},
		"MEMBERSHIP_EXISTS":            {409, "Membership already exists", "membership-exists"},
		"INTERNAL_ERROR":               {500, "Internal error", "internal-error"},
		"EDITORIAL_CONFLICT":           {409, "Editorial context changed", "editorial-conflict"},
		"STORAGE_UNAVAILABLE":          {503, "Object storage unavailable", "storage-unavailable"},
		"SEARCH_UNAVAILABLE":           {503, "Search service unavailable", "search-unavailable"},
		// P7-T003 identity (ADR-040). None of these echo a subject, token,
		// secret, state or provider response body.
		"REDIRECT_URI_NOT_ALLOWED":       {400, "Return address not allowed", "redirect-uri-not-allowed"},
		"OIDC_STATE_INVALID":             {400, "Login state invalid", "oidc-state-invalid"},
		"ACCOUNT_NOT_LINKED":             {403, "Account not linked", "account-not-linked"},
		"ORGANIZATION_ACCESS_DENIED":     {403, "Organization access denied", "organization-access-denied"},
		"OIDC_TOKEN_INVALID":             {403, "Identity assertion rejected", "oidc-token-invalid"},
		"IDENTITY_PROVIDER_EXISTS":       {409, "Identity provider already configured", "identity-provider-exists"},
		"IDENTITY_PROVIDER_HAS_ACCOUNTS": {409, "Identity provider has linked accounts", "identity-provider-has-accounts"},
		"IDENTITY_PROVIDER_DISABLED":     {409, "Identity provider disabled", "identity-provider-disabled"},
		"SUBJECT_ALREADY_LINKED":         {409, "Subject already linked", "subject-already-linked"},
		// P7-T008/P7-T009 local accounts, sessions and Organization tokens
		// (ADR-043). Login failures stay uniform; these codes describe only
		// authenticated administration boundaries and throttling.
		"TOO_MANY_ATTEMPTS":                  {429, "Too many login attempts", "too-many-attempts"},
		"LOGIN_SELECTION_INVALID":            {401, "Login selection invalid", "login-selection-invalid"},
		"PASSWORD_CHANGE_REQUIRED":           {403, "Password change required", "password-change-required"},
		"PASSWORD_NOT_SET":                   {409, "No local password", "password-not-set"},
		"EMAIL_EXISTS":                       {409, "Email already exists", "email-exists"},
		"USERNAME_EXISTS":                    {409, "Username already exists", "username-exists"},
		"USER_HAS_OTHER_ORGANIZATIONS":       {409, "Account belongs to another Organization", "user-has-other-organizations"},
		"CANNOT_DISABLE_SELF":                {409, "Cannot disable the current account", "cannot-disable-self"},
		"SELF_PASSWORD_RESET":                {409, "Use self-service password change", "self-password-reset"},
		"ORGANIZATION_SWITCH_REQUIRES_LOGIN": {409, "Re-authentication required", "organization-switch-requires-login"},
		"OWNER_NOT_MEMBER":                   {409, "Token owner is not a member", "owner-not-member"},
		// P3-T020 SiteRuntime, SiteEntrypoint and Site slug conflicts (ADR-053).
		"DEFAULT_RUNTIME_REQUIRED": {409, "Default site runtime required", "default-runtime-required"},
		"ENTRYPOINT_CONFLICT":      {409, "Site entrypoint already exists", "entrypoint-conflict"},
		"ENTRYPOINT_REVOKED":       {409, "Site entrypoint is revoked", "entrypoint-revoked"},
		"ENTRYPOINT_NOT_REVOKED":   {409, "Site entrypoint is not revoked", "entrypoint-not-revoked"},
		"ENTRYPOINT_RELEASED":      {409, "Site entrypoint is released", "entrypoint-released"},
		"ENTRYPOINT_NOT_VERIFIED":  {409, "Site entrypoint is not verified", "entrypoint-not-verified"},
		"ENTRYPOINT_MANAGED_DERIVED": {
			409, "Managed default entrypoint is derived from the Site slug", "entrypoint-managed-derived",
		},
		"SITE_SLUG_EXISTS": {409, "Site slug already exists", "site-slug-exists"},
		// P2-T074 Space unified tree & Document variant conflicts (ADR-056).
		"FOLDER_NOT_EMPTY":       {409, "Folder is not empty", "folder-not-empty"},
		"NODE_IN_USE":            {409, "Node is referenced by a Site configuration", "node-in-use"},
		"VARIANT_ALREADY_EXISTS": {409, "Locale variant already exists", "variant-already-exists"},
		// P2-T087 Content two-stage deletion & trash conflicts (ADR-060).
		"LAST_ACTIVE_VARIANT": {409, "Cannot delete the last active locale variant", "last-active-variant"},
		"NOT_IN_TRASH":        {409, "Resource is not in trash", "not-in-trash"},
		"ALREADY_IN_TRASH":    {409, "Resource is already in trash", "already-in-trash"},
		// Publication deletion conflicts.
		"PUBLICATION_IN_USE":            {409, "Publication or build is currently active", "publication-in-use"},
		"PUBLICATION_BUILD_IN_PROGRESS": {409, "Publication build is in progress", "publication-build-in-progress"},
		// P2-T106 document export & transfer job errors (ADR-061 D2/D3): the
		// exported artifact lifecycle has its own closed code set.
		"EXPORT_EMPTY_SCOPE":            {422, "Nothing to export", "export-empty-scope"},
		"EXPORT_RENDERER_UNAVAILABLE":   {503, "PDF renderer unavailable", "export-renderer-unavailable"},
		"TRANSFER_ARTIFACT_EXPIRED":     {410, "Artifact expired", "transfer-artifact-expired"},
		"TRANSFER_ARTIFACT_UNAVAILABLE": {409, "Artifact not ready", "transfer-artifact-unavailable"},
		"TRANSFER_JOB_NOT_CANCELLABLE":  {409, "Transfer job cannot be cancelled", "transfer-job-not-cancellable"},
		"TRANSFER_JOB_NOT_DELETABLE":    {409, "Transfer record cannot be deleted", "transfer-job-not-deletable"},
		// P9-T002/T003 AI foundation & authoring errors (ADR-059).
		"AI_JOB_NOT_CANCELLABLE": {409, "AI job cannot be cancelled in its current state", "ai-job-not-cancellable"},
		"AI_JOB_NOT_APPLICABLE":  {409, "AI job result cannot be applied in its current state", "ai-job-not-applicable"},
		"AI_FEATURE_DISABLED":    {403, "AI feature disabled", "ai-feature-disabled"},
		"AI_RATE_LIMITED":        {429, "AI request rate limit exceeded", "ai-rate-limited"},
		"AI_UNAVAILABLE":         {503, "AI provider unavailable", "ai-unavailable"},
		// P9-T013 Phase 9 stage 2 cross-entity generation (ADR-063 / OpenAPI 0.93.0).
		"AI_JOB_ALREADY_APPLIED": {409, "AI job result already applied", "ai-job-already-applied"},
		"AI_SOURCE_SCOPE_INVALID": {
			422, "AI source scope is invalid or unavailable", "ai-source-scope-invalid",
		},
		// P2-T115/P2-T116 document inline annotations & @mention problems (ADR-062).
		"ANNOTATION_ROOT_COMMENT_UNDELETABLE": {409, "Root annotation comment cannot be deleted directly", "annotation-root-comment-undeletable"},
		"ANNOTATION_MENTION_FORBIDDEN":        {422, "One or more mentioned users cannot access this document", "annotation-mention-forbidden"},
		// P2-T123 drawing board validation problems (ADR-064).
		"DRAWING_SCHEMA_INVALID": {422, "Drawing schema is invalid", "drawing-schema-invalid"},
		"DRAWING_SVG_UNSAFE":     {422, "Drawing SVG failed safety validation", "drawing-svg-unsafe"},
		// P3-T044/P3-T045 Site redirect validation & conflict problems (ADR-068).
		"SITE_REDIRECT_CONFLICT":       {409, "Site redirect source path already exists", "site-redirect-conflict"},
		"SITE_REDIRECT_CYCLE":          {422, "Site redirect forms a cycle", "site-redirect-cycle"},
		"SITE_REDIRECT_LIMIT_EXCEEDED": {422, "Site redirect rule limit exceeded", "site-redirect-limit-exceeded"},
	}
	d := defs[code]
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
