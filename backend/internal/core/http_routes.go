package core

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"path"
	"strings"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	defaultJSONBodyLimit int64 = 1 << 20
	tryItJSONBodyLimit   int64 = 2 << 20
	assetJSONBodyLimit   int64 = 12 << 20
	mermaidJSONBodyLimit int64 = 16 << 20
	drawingJSONBodyLimit int64 = 24 << 20
)

var allowedQueryByOp = func() map[string]map[string]bool {
	raw := map[string][]string{
		"revision-create":              {"locale"},
		"revision-list":                {"locale", "limit", "cursor", "revision", "includeBody"},
		"editorial-get":                {"locale"},
		"editorial-action":             {"locale"},
		"draft-get":                    {"locale"},
		"draft-save":                   {"locale"},
		"list":                         {"organizationId", "cursor", "limit"},
		"space-list":                   {"cursor", "limit", "q", "lifecycle", "ownerUserId", "includeCounts", "sort", "order"},
		"space-owner-candidates":       {"cursor", "limit", "kind", "spaceId", "candidateId"},
		"space-tree-get":               {"locale"},
		"site-list":                    {"cursor", "limit", "q", "lifecycle", "summary"},
		opSiteRedirectList:             {"q", "cursor", "limit"},
		"organization-api-tokens":      {"cursor", "limit"},
		opListOrganizationAuditLogs:    {"scope", "projectId", "actorId", "operation", "targetKind", "targetId", "mutationId", "from", "to", "cursor", "limit"},
		opExportOrganizationAuditLogs:  {"scope", "projectId", "actorId", "operation", "targetKind", "targetId", "mutationId", "from", "to", "format"},
		opListProjectAuditLogs:         {"actorId", "operation", "targetKind", "targetId", "mutationId", "from", "to", "cursor", "limit"},
		opExportProjectAuditLogs:       {"actorId", "operation", "targetKind", "targetId", "mutationId", "from", "to", "format"},
		opListOrganizationOutboxDlq:    {"state", "projectId", "eventType", "targetKind", "replayable", "from", "to", "cursor", "limit"},
		opNotificationSubscriptionList: {"cursor", "limit"},
		opNotificationDeliveryList:     {"cursor", "limit", "state", "channel", "subscriptionId"},
		"publication-build-list":       {"cursor", "limit", "summary"},
		"publication-build-content":    {"download"},
		"publication-history":          {"cursor", "limit"},
		"publication-list":             {"cursor", "limit"},
		"snippet-list":                 {"cursor", "limit", "q", "lifecycle", "includeCounts", "sort", "order"},
		"snippet-references":           {"cursor", "limit"},
		"snippet-draft":                {"locale"},
		"snippet-save":                 {"locale"},
		"snippet-freeze":               {"locale"},
		"snippet-approve":              {"locale"},
		"snippet-revisions":            {"locale", "limit", "cursor", "revision", "includeBody"},
		"asset-cleanup-get":            {"after"},
		"asset-list":                   {"cursor", "limit"},
		"asset-version-list":           {"cursor", "limit"},
		"asset-query":                  {"q", "mediaType", "canInsertImage", "sort", "direction", "limit", "cursor", "folderId", "scope"},
		"api-definition-list":          {"cursor", "limit", "lifecycle"},
		"team-list":                    {"cursor", "limit"},
		"identity-accounts":            {"cursor", "limit"},
		"project-member-list":          {"cursor", "limit", "q", "role"},
		"organization-member-list":     {"cursor", "limit", "q", "role"},
		"api-definition-revision-list": {"cursor", "limit"},
		"project-document-list":        {"cursor", "limit", "q", "subtreeRootNodeId", "editorialState", "audience", "locale", "ownerUserId", "assignedReviewerUserId", "hasOpenAnnotations", "sort", "order", "spaceId"},
		opEditorialReviewerCandidates:  {"q", "limit", "cursor"},
		opAssignEditorialReviewer:      {"locale"},
		opDocumentTemplateCategoryList: {},
		opDocumentTemplateList:         {"spaceId", "category", "scope", "q", "includeBuiltins", "cursor", "limit"},
		"space-document-list":          {"cursor", "limit", "q", "subtreeRootNodeId", "editorialState", "audience", "locale", "ownerUserId", "sort", "order"},
		"document-get":                 {"projectId"},
		opGetDocumentFileContent:       {"version", "download", "disposition"},
		opGetBoardVersionContent:       {"format", "download"},
		"document-delete-preflight":    {"childrenStrategy"},
		projectAnalyticsOperation:      {"siteId", "startDate", "endDate"},
		opOrgAiUsage:                   {"startDate", "endDate"},
		opProjectAiUsage:               {"startDate", "endDate"},
		opProjectAiJobsList:            {"cursor", "limit", "status", "jobType", "includePayload"},
		"project-governance-list":      {"cursor", "limit", "spaceId", "issueType", "ownerUserId", "editorialState", "sort"},
		"permissions":                  {"spaceId", "documentId", "action"},
		"permissions-update":           {"spaceId", "documentId"},
		"permissions-explain":          {"userId", "spaceId", "documentId"},
		"transfer-job-list":            {"cursor", "limit", "direction", "status", "jobType", "includePayload"},
		opAnnotationThreadsList:        {"locale", "status"},
		opAnnotationMentionCandidates:  {"q", "limit"},
		opAnnotationInboxList:          {"scope", "status", "unreadOnly", "cursor", "limit"},
		ImportDocumentPreviewOp:        {"locale"},
		ImportDocumentApplyOp:          {"locale"},
		"faq-list":                     {"limit", "cursor", "categoryId", "uncategorized", "q", "editorialState", "audience", "locale", "sort", "order"},
		"faq-draft-get":                {"locale"},
		"faq-draft-save":               {"locale"},
		"faq-revision-create":          {"locale"},
		"faq-revision-list":            {"locale", "limit", "cursor", "revision", "includeBody"},
		"faq-editorial-get":            {"locale"},
		"faq-editorial-action":         {"locale"},
		"faq-category-list":            {"limit", "cursor", "includeArchived"},
		"faq-related-documents":        {"locale", "revision"},
	}
	out := make(map[string]map[string]bool, len(raw))
	for op, keys := range raw {
		set := make(map[string]bool, len(keys))
		for _, k := range keys {
			set[k] = true
		}
		out[op] = set
	}
	return out
}()

type routeBodyMode uint8

const (
	bodyNone routeBodyMode = iota
	bodyRaw
	bodyEmpty
	bodyOptionalJSON
	bodyJSON
)

type routeHandlerFunc func(ctx context.Context, w http.ResponseWriter, r *http.Request, wire *projectWire) error

type routeSpec struct {
	method     string
	pattern    string
	bodyMode   routeBodyMode
	bodyLimit  int64
	drawing413 bool
	handle     routeHandlerFunc
}

func opRouteHandler(a *API, op, targetParam string, extraFn func(*http.Request) any) routeHandlerFunc {
	return func(ctx context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
		targetID := ""
		if targetParam != "" {
			targetID = r.PathValue(targetParam)
		}
		var extra any
		if extraFn != nil {
			extra = extraFn(r)
		}
		resp, err := a.projectOperation(ctx, op, targetID, extra)
		if err != nil {
			return err
		}
		return resp.write(w)
	}
}

func pathExtra(param string) func(*http.Request) any {
	return func(r *http.Request) any { return r.PathValue(param) }
}

func intExtra(param string) func(*http.Request) any {
	return func(r *http.Request) any { return assetVersionNumber(r.PathValue(param)) }
}

func strictRouteHandler[Req any, Resp any](
	reqFn func(*http.Request) Req,
	call func(context.Context, Req) (Resp, error),
	visit func(Resp, http.ResponseWriter) error,
) routeHandlerFunc {
	return func(ctx context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
		res, err := call(ctx, reqFn(r))
		if err != nil {
			return err
		}
		return visit(res, w)
	}
}

func (a *API) projectRouteSpecs() []routeSpec {
	orgNotifyExtra := func(r *http.Request) any {
		return notificationScope{organizationID: r.PathValue("organizationId"), subscriptionID: r.PathValue("subscriptionId")}
	}
	projNotifyExtra := func(r *http.Request) any {
		return notificationScope{projectID: r.PathValue("projectId"), subscriptionID: r.PathValue("subscriptionId")}
	}

	return []routeSpec{
		// Raw transport routes (own multipart/SSE/redirect/internal handling).
		{http.MethodPost, "/api/v1/spaces/{spaceId}/import/preview", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.ImportHTTP(w, r, ImportSpacePreviewOp, r.PathValue("spaceId"))
			return nil
		}},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/import/commit", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.ImportHTTP(w, r, ImportSpaceCommitOp, r.PathValue("spaceId"))
			return nil
		}},
		{http.MethodPost, "/api/v1/documents/{documentId}/import/preview", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.ImportHTTP(w, r, ImportDocumentPreviewOp, r.PathValue("documentId"))
			return nil
		}},
		{http.MethodPost, "/api/v1/documents/{documentId}/import/apply", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.ImportHTTP(w, r, ImportDocumentApplyOp, r.PathValue("documentId"))
			return nil
		}},
		{http.MethodPost, "/api/v1/projects/{projectId}/spaces/import/preview", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.ImportHTTP(w, r, ImportProjectSpacePreviewOp, r.PathValue("projectId"))
			return nil
		}},
		{http.MethodPost, "/api/v1/projects/{projectId}/spaces/import/commit", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, ImportProjectSpaceCommitOp, "projectId", nil)},
		{http.MethodGet, "/api/v1/internal/runtime/resolve", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.runtimeResolveHTTP(w, r)
			return nil
		}},
		{http.MethodGet, "/api/v1/auth/oidc/{organizationId}/authorize", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.authHTTP(w, r)
			return nil
		}},
		{http.MethodGet, "/api/v1/auth/oidc/callback", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.authHTTP(w, r)
			return nil
		}},
		{http.MethodGet, "/api/v1/auth/session", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.authHTTP(w, r)
			return nil
		}},
		{http.MethodPost, "/api/v1/auth/logout", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.authHTTP(w, r)
			return nil
		}},
		{http.MethodPost, "/api/v1/auth/login", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.authHTTP(w, r)
			return nil
		}},
		{http.MethodPost, "/api/v1/auth/login/organization", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.authHTTP(w, r)
			return nil
		}},
		{http.MethodPost, "/api/v1/public/sites/{siteId}/ai/ask", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.streamPublicSiteAiAskHTTP(r.Context(), w, r.PathValue("siteId"), r)
			return nil
		}},

		// Authenticated auth session operations.
		{http.MethodGet, "/api/v1/auth/organizations", bodyNone, 0, false, opRouteHandler(a, "auth-organizations", "", nil)},
		{http.MethodPost, "/api/v1/auth/session/organization", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "auth-switch-organization", "", nil)},
		{http.MethodPost, "/api/v1/auth/password", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "auth-password-change", "", nil)},

		// CLI downloads.
		{http.MethodGet, "/api/v1/cli/downloads", bodyNone, 0, false, strictRouteHandler(
			func(_ *http.Request) coreapi.ListCliDownloadsRequestObject {
				return coreapi.ListCliDownloadsRequestObject{}
			},
			a.ListCliDownloads,
			coreapi.ListCliDownloadsResponseObject.VisitListCliDownloadsResponse,
		)},
		{http.MethodGet, "/api/v1/cli/downloads/{fileName}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DownloadCliBuildRequestObject {
				return coreapi.DownloadCliBuildRequestObject{FileName: coreapi.CliDownloadFileName(r.PathValue("fileName"))}
			},
			a.DownloadCliBuild,
			coreapi.DownloadCliBuildResponseObject.VisitDownloadCliBuildResponse,
		)},

		// AI routes.
		{http.MethodPost, "/api/v1/projects/{projectId}/ai/authoring/stream", bodyJSON, defaultJSONBodyLimit, false, func(ctx context.Context, w http.ResponseWriter, r *http.Request, wire *projectWire) error {
			a.streamProjectAiAuthoringHTTP(ctx, w, r.PathValue("projectId"), wire)
			return nil
		}},
		{http.MethodPost, "/api/v1/projects/{projectId}/ai/ask", bodyJSON, defaultJSONBodyLimit, false, func(ctx context.Context, w http.ResponseWriter, r *http.Request, wire *projectWire) error {
			a.streamProjectAiAskHTTP(ctx, w, r.PathValue("projectId"), wire)
			return nil
		}},
		{http.MethodPost, "/api/v1/documents/{documentId}/ai/translate-variant/stream", bodyJSON, defaultJSONBodyLimit, false, func(ctx context.Context, w http.ResponseWriter, r *http.Request, wire *projectWire) error {
			a.streamTranslateDocumentVariantHTTP(ctx, w, r.PathValue("documentId"), wire)
			return nil
		}},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/ai/test-connection", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.TestOrganizationAiConnectionRequestObject {
				return coreapi.TestOrganizationAiConnectionRequestObject{OrganizationId: r.PathValue("organizationId")}
			},
			a.TestOrganizationAiConnection,
			coreapi.TestOrganizationAiConnectionResponseObject.VisitTestOrganizationAiConnectionResponse,
		)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/ai/settings", bodyNone, 0, false, opRouteHandler(a, opOrgAiSettingsGet, "organizationId", nil)},
		{http.MethodPut, "/api/v1/organizations/{organizationId}/ai/settings", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opOrgAiSettingsReplace, "organizationId", nil)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/ai/usage", bodyNone, 0, false, opRouteHandler(a, opOrgAiUsage, "organizationId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/ai/settings", bodyNone, 0, false, opRouteHandler(a, opProjectAiSettingsGet, "projectId", nil)},
		{http.MethodPut, "/api/v1/projects/{projectId}/ai/settings", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opProjectAiSettingsPut, "projectId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/ai/jobs", bodyNone, 0, false, opRouteHandler(a, opProjectAiJobsList, "projectId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/ai/usage", bodyNone, 0, false, opRouteHandler(a, opProjectAiUsage, "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/ai/generate-faq-drafts", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opAiGenerateFaqDrafts, "projectId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/ai/settings", bodyNone, 0, false, opRouteHandler(a, opSiteAiSettingsGet, "siteId", nil)},
		{http.MethodPut, "/api/v1/sites/{siteId}/ai/settings", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opSiteAiSettingsReplace, "siteId", nil)},
		{http.MethodGet, "/api/v1/ai/jobs/{jobId}", bodyNone, 0, false, opRouteHandler(a, opAiJobGet, "jobId", nil)},
		{http.MethodPost, "/api/v1/ai/jobs/{jobId}/cancel", bodyEmpty, 0, false, opRouteHandler(a, opAiJobCancel, "jobId", nil)},
		{http.MethodPost, "/api/v1/ai/jobs/{jobId}/apply", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opAiJobApply, "jobId", nil)},
		{http.MethodPost, "/api/v1/ai/jobs/{jobId}/commit-faq-drafts", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opAiCommitFaqDrafts, "jobId", nil)},
		{http.MethodPost, "/api/v1/ai/jobs/{jobId}/commit-api-guide", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opAiCommitApiGuide, "jobId", nil)},
		{http.MethodPost, "/api/v1/documents/{documentId}/ai/translate-variant", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opTranslateDocumentVariant, "documentId", nil)},

		// Sites, publications, builds, previews, entrypoints, distribution, redirects, runtimes.
		{http.MethodGet, "/api/v1/sites/{siteId}/history", bodyNone, 0, false, opRouteHandler(a, "publication-history", "siteId", nil)},
		{http.MethodDelete, "/api/v1/sites/{siteId}/rollbacks/{rollbackId}", bodyEmpty, 0, false, opRouteHandler(a, "publication-rollback-delete", "siteId", pathExtra("rollbackId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/builds/{buildId}/rollback", bodyNone, 0, false, opRouteHandler(a, "publication-rollback-compare", "siteId", pathExtra("buildId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/builds/{buildId}/rollback", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "publication-rollback", "siteId", pathExtra("buildId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/builds/{buildId}/activation", bodyNone, 0, false, opRouteHandler(a, "publication-activation-compare", "siteId", pathExtra("buildId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/builds/{buildId}/activation", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "publication-activate", "siteId", pathExtra("buildId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/publications/{publicationId}/builds-with-activation", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "publication-activation-build", "siteId", pathExtra("publicationId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/theme/resolution-v2", bodyNone, 0, false, opRouteHandler(a, "site-theme-resolve-v2", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/previews", bodyNone, 0, false, opRouteHandler(a, "site-preview-list", "siteId", nil)},
		{http.MethodPost, "/api/v1/sites/{siteId}/previews", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-preview-create", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/previews/{previewId}", bodyNone, 0, false, opRouteHandler(a, "site-preview-get", "siteId", pathExtra("previewId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/previews/{previewId}/builds", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-preview-build", "siteId", pathExtra("previewId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/previews/{previewId}/assets/{assetId}/content", bodyNone, 0, false, opRouteHandler(a, "site-preview-asset", "siteId", func(r *http.Request) any {
			return []string{r.PathValue("previewId"), r.PathValue("assetId")}
		})},
		{http.MethodGet, "/api/v1/sites/{siteId}/publications/{publicationId}/builds", bodyNone, 0, false, opRouteHandler(a, "publication-build-list", "siteId", pathExtra("publicationId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/publications/{publicationId}/builds", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "publication-build-create", "siteId", pathExtra("publicationId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/builds/{buildId}", bodyNone, 0, false, opRouteHandler(a, "publication-build-get", "siteId", pathExtra("buildId"))},
		{http.MethodDelete, "/api/v1/sites/{siteId}/builds/{buildId}", bodyEmpty, 0, false, opRouteHandler(a, "publication-build-delete", "siteId", pathExtra("buildId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/builds/{buildId}/content", bodyNone, 0, false, opRouteHandler(a, "publication-build-content", "siteId", pathExtra("buildId"))},
		{http.MethodGet, "/api/v1/projects/{projectId}/sites", bodyNone, 0, false, opRouteHandler(a, "site-list", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/sites", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-create", "projectId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}", bodyNone, 0, false, opRouteHandler(a, "site-get", "siteId", nil)},
		{http.MethodPut, "/api/v1/sites/{siteId}/draft", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-save", "siteId", nil)},
		{http.MethodPatch, "/api/v1/sites/{siteId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-update", "siteId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/site-pins", bodyNone, 0, false, opRouteHandler(a, "site-pins-get", "projectId", nil)},
		{http.MethodPut, "/api/v1/projects/{projectId}/site-pins", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-pins-replace", "projectId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/sources/resolution", bodyNone, 0, false, opRouteHandler(a, "site-sources-resolve", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/navigation/resolution", bodyNone, 0, false, opRouteHandler(a, "site-navigation-resolve", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/theme/resolution", bodyNone, 0, false, opRouteHandler(a, "site-theme-resolve", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/publications/{publicationId}", bodyNone, 0, false, opRouteHandler(a, "publication-get", "siteId", pathExtra("publicationId"))},
		{http.MethodDelete, "/api/v1/sites/{siteId}/publications/{publicationId}", bodyEmpty, 0, false, opRouteHandler(a, "publication-snapshot-delete", "siteId", pathExtra("publicationId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/publications/{publicationId}/health", bodyNone, 0, false, opRouteHandler(a, "publication-health-get", "siteId", pathExtra("publicationId"))},
		{http.MethodGet, "/api/v1/sites/{siteId}/publications", bodyNone, 0, false, opRouteHandler(a, "publication-list", "siteId", nil)},
		{http.MethodPost, "/api/v1/sites/{siteId}/publications", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "publication-snapshot-create", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/navigation", bodyNone, 0, false, opRouteHandler(a, "site-navigation-get", "siteId", nil)},
		{http.MethodPut, "/api/v1/sites/{siteId}/navigation", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-navigation-replace", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/theme", bodyNone, 0, false, opRouteHandler(a, "site-theme-get", "siteId", nil)},
		{http.MethodPut, "/api/v1/sites/{siteId}/theme", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-theme-replace", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/sources", bodyNone, 0, false, opRouteHandler(a, "site-sources-get", "siteId", nil)},
		{http.MethodPut, "/api/v1/sites/{siteId}/sources", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-sources-replace", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/audience-risk", bodyNone, 0, false, opRouteHandler(a, "site-audience-risk-get", "siteId", nil)},
		{http.MethodPost, "/api/v1/sites/{siteId}/audience-risk", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-audience-confirm", "siteId", nil)},
		{http.MethodPost, "/api/v1/sites/{siteId}/deactivate", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-deactivate", "siteId", nil)},
		{http.MethodGet, "/api/v1/sites/{siteId}/distribution-settings", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetSiteDistributionSettingsRequestObject {
				return coreapi.GetSiteDistributionSettingsRequestObject{SiteId: r.PathValue("siteId")}
			},
			a.GetSiteDistributionSettings,
			coreapi.GetSiteDistributionSettingsResponseObject.VisitGetSiteDistributionSettingsResponse,
		)},
		{http.MethodPut, "/api/v1/sites/{siteId}/distribution-settings", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.ReplaceSiteDistributionSettingsRequestObject {
				return coreapi.ReplaceSiteDistributionSettingsRequestObject{SiteId: r.PathValue("siteId")}
			},
			a.ReplaceSiteDistributionSettings,
			coreapi.ReplaceSiteDistributionSettingsResponseObject.VisitReplaceSiteDistributionSettingsResponse,
		)},
		{http.MethodGet, "/api/v1/sites/{siteId}/redirects", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListSiteRedirectsRequestObject {
				return coreapi.ListSiteRedirectsRequestObject{SiteId: r.PathValue("siteId")}
			},
			a.ListSiteRedirects,
			coreapi.ListSiteRedirectsResponseObject.VisitListSiteRedirectsResponse,
		)},
		{http.MethodPost, "/api/v1/sites/{siteId}/redirects", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateSiteRedirectRequestObject {
				return coreapi.CreateSiteRedirectRequestObject{SiteId: r.PathValue("siteId")}
			},
			a.CreateSiteRedirect,
			coreapi.CreateSiteRedirectResponseObject.VisitCreateSiteRedirectResponse,
		)},
		{http.MethodPatch, "/api/v1/sites/{siteId}/redirects/{redirectId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateSiteRedirectRequestObject {
				return coreapi.UpdateSiteRedirectRequestObject{SiteId: r.PathValue("siteId"), RedirectId: r.PathValue("redirectId")}
			},
			a.UpdateSiteRedirect,
			coreapi.UpdateSiteRedirectResponseObject.VisitUpdateSiteRedirectResponse,
		)},
		{http.MethodDelete, "/api/v1/sites/{siteId}/redirects/{redirectId}", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteSiteRedirectRequestObject {
				return coreapi.DeleteSiteRedirectRequestObject{SiteId: r.PathValue("siteId"), RedirectId: r.PathValue("redirectId")}
			},
			a.DeleteSiteRedirect,
			coreapi.DeleteSiteRedirectResponseObject.VisitDeleteSiteRedirectResponse,
		)},
		{http.MethodGet, "/api/v1/sites/{siteId}/entrypoints", bodyNone, 0, false, opRouteHandler(a, "site-entrypoint-list", "siteId", nil)},
		{http.MethodPost, "/api/v1/sites/{siteId}/entrypoints", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-entrypoint-create", "siteId", nil)},
		{http.MethodPost, "/api/v1/sites/{siteId}/entrypoints/{entrypointId}/verify", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.VerifySiteEntrypointRequestObject {
				return coreapi.VerifySiteEntrypointRequestObject{SiteId: r.PathValue("siteId"), EntrypointId: r.PathValue("entrypointId")}
			},
			a.VerifySiteEntrypoint,
			coreapi.VerifySiteEntrypointResponseObject.VisitVerifySiteEntrypointResponse,
		)},
		{http.MethodPost, "/api/v1/sites/{siteId}/entrypoints/{entrypointId}/set-primary", bodyEmpty, 0, false, opRouteHandler(a, "site-entrypoint-set-primary", "siteId", pathExtra("entrypointId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/entrypoints/{entrypointId}/revoke", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-entrypoint-revoke", "siteId", pathExtra("entrypointId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/entrypoints/{entrypointId}/restore", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-entrypoint-restore", "siteId", pathExtra("entrypointId"))},
		{http.MethodPost, "/api/v1/sites/{siteId}/entrypoints/{entrypointId}/release", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-entrypoint-release", "siteId", pathExtra("entrypointId"))},
		{http.MethodPatch, "/api/v1/sites/{siteId}/slug", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-slug-update", "siteId", nil)},
		{http.MethodPut, "/api/v1/sites/{siteId}/default-runtime", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-default-runtime-set", "siteId", nil)},

		// Organizations, teams, members, counts, API tokens, site runtimes, identity providers, notifications.
		{http.MethodGet, "/api/v1/organizations/{organizationId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetOrganizationProfileRequestObject {
				return coreapi.GetOrganizationProfileRequestObject{OrganizationId: r.PathValue("organizationId")}
			},
			a.GetOrganizationProfile,
			coreapi.GetOrganizationProfileResponseObject.VisitGetOrganizationProfileResponse,
		)},
		{http.MethodPatch, "/api/v1/organizations/{organizationId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateOrganizationProfileRequestObject {
				return coreapi.UpdateOrganizationProfileRequestObject{OrganizationId: r.PathValue("organizationId")}
			},
			a.UpdateOrganizationProfile,
			coreapi.UpdateOrganizationProfileResponseObject.VisitUpdateOrganizationProfileResponse,
		)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/counts", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetOrganizationCountsRequestObject {
				return coreapi.GetOrganizationCountsRequestObject{OrganizationId: r.PathValue("organizationId")}
			},
			a.GetOrganizationCounts,
			coreapi.GetOrganizationCountsResponseObject.VisitGetOrganizationCountsResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/counts", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetProjectCountsRequestObject {
				return coreapi.GetProjectCountsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.GetProjectCounts,
			coreapi.GetProjectCountsResponseObject.VisitGetProjectCountsResponse,
		)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/teams", bodyNone, 0, false, opRouteHandler(a, "team-list", "organizationId", nil)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/teams", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "team-create", "organizationId", nil)},
		{http.MethodGet, "/api/v1/teams/{teamId}", bodyNone, 0, false, opRouteHandler(a, "team-get", "teamId", nil)},
		{http.MethodPut, "/api/v1/teams/{teamId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "team-update", "teamId", nil)},
		{http.MethodPut, "/api/v1/teams/{teamId}/members", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "team-members-replace", "teamId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/members", bodyNone, 0, false, opRouteHandler(a, "project-member-list", "projectId", nil)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/members", bodyNone, 0, false, opRouteHandler(a, "organization-member-list", "organizationId", nil)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/members", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "organization-member-create", "organizationId", nil)},
		{http.MethodPut, "/api/v1/organizations/{organizationId}/members/{userId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "organization-member-update", "organizationId", pathExtra("userId"))},
		{http.MethodDelete, "/api/v1/organizations/{organizationId}/members/{userId}", bodyNone, 0, false, opRouteHandler(a, "organization-member-remove", "organizationId", pathExtra("userId"))},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/members/{userId}/password-reset", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "organization-member-password-reset", "organizationId", pathExtra("userId"))},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/api-tokens", bodyNone, 0, false, opRouteHandler(a, "organization-api-tokens", "organizationId", nil)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/api-tokens", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "organization-api-token-create", "organizationId", nil)},
		{http.MethodDelete, "/api/v1/organizations/{organizationId}/api-tokens/{tokenId}", bodyNone, 0, false, opRouteHandler(a, "organization-api-token-revoke", "organizationId", pathExtra("tokenId"))},
		{http.MethodDelete, "/api/v1/organizations/{organizationId}/api-tokens/{tokenId}/purge", bodyNone, 0, false, opRouteHandler(a, "organization-api-token-purge", "organizationId", pathExtra("tokenId"))},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/site-runtimes", bodyNone, 0, false, opRouteHandler(a, "site-runtime-list", "organizationId", nil)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/site-runtimes", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-runtime-create", "organizationId", nil)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/site-runtimes/{runtimeId}", bodyNone, 0, false, opRouteHandler(a, "site-runtime-get", "organizationId", pathExtra("runtimeId"))},
		{http.MethodPatch, "/api/v1/organizations/{organizationId}/site-runtimes/{runtimeId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "site-runtime-update", "organizationId", pathExtra("runtimeId"))},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/site-runtimes/{runtimeId}/health-check", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.CheckOrganizationSiteRuntimeHealthRequestObject {
				return coreapi.CheckOrganizationSiteRuntimeHealthRequestObject{OrganizationId: r.PathValue("organizationId"), RuntimeId: r.PathValue("runtimeId")}
			},
			a.CheckOrganizationSiteRuntimeHealth,
			coreapi.CheckOrganizationSiteRuntimeHealthResponseObject.VisitCheckOrganizationSiteRuntimeHealthResponse,
		)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/webhook-subscriptions", bodyNone, 0, false, opRouteHandler(a, opNotificationSubscriptionList, "organizationId", orgNotifyExtra)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/webhook-subscriptions", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opNotificationSubscriptionCreate, "organizationId", orgNotifyExtra)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}", bodyNone, 0, false, opRouteHandler(a, opNotificationSubscriptionGet, "organizationId", orgNotifyExtra)},
		{http.MethodPatch, "/api/v1/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opNotificationSubscriptionUpdate, "organizationId", orgNotifyExtra)},
		{http.MethodDelete, "/api/v1/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}", bodyNone, 0, false, opRouteHandler(a, opNotificationSubscriptionDelete, "organizationId", orgNotifyExtra)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/secret-rotations", bodyEmpty, 0, false, opRouteHandler(a, opNotificationSubscriptionRotate, "organizationId", orgNotifyExtra)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/tests", bodyEmpty, 0, false, opRouteHandler(a, opNotificationSubscriptionTest, "organizationId", orgNotifyExtra)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/webhook-deliveries", bodyNone, 0, false, opRouteHandler(a, opNotificationDeliveryList, "organizationId", orgNotifyExtra)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/notification-smtp-settings", bodyNone, 0, false, opRouteHandler(a, opNotificationSmtpSettingsGet, "organizationId", orgNotifyExtra)},
		{http.MethodPut, "/api/v1/organizations/{organizationId}/notification-smtp-settings", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opNotificationSmtpSettingsUpdate, "organizationId", orgNotifyExtra)},
		{http.MethodGet, "/api/v1/projects/{projectId}/webhook-subscriptions", bodyNone, 0, false, opRouteHandler(a, opNotificationSubscriptionList, "projectId", projNotifyExtra)},
		{http.MethodPost, "/api/v1/projects/{projectId}/webhook-subscriptions", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opNotificationSubscriptionCreate, "projectId", projNotifyExtra)},
		{http.MethodGet, "/api/v1/projects/{projectId}/webhook-subscriptions/{subscriptionId}", bodyNone, 0, false, opRouteHandler(a, opNotificationSubscriptionGet, "projectId", projNotifyExtra)},
		{http.MethodPatch, "/api/v1/projects/{projectId}/webhook-subscriptions/{subscriptionId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opNotificationSubscriptionUpdate, "projectId", projNotifyExtra)},
		{http.MethodDelete, "/api/v1/projects/{projectId}/webhook-subscriptions/{subscriptionId}", bodyNone, 0, false, opRouteHandler(a, opNotificationSubscriptionDelete, "projectId", projNotifyExtra)},
		{http.MethodPost, "/api/v1/projects/{projectId}/webhook-subscriptions/{subscriptionId}/secret-rotations", bodyEmpty, 0, false, opRouteHandler(a, opNotificationSubscriptionRotate, "projectId", projNotifyExtra)},
		{http.MethodPost, "/api/v1/projects/{projectId}/webhook-subscriptions/{subscriptionId}/tests", bodyEmpty, 0, false, opRouteHandler(a, opNotificationSubscriptionTest, "projectId", projNotifyExtra)},
		{http.MethodGet, "/api/v1/projects/{projectId}/webhook-deliveries", bodyNone, 0, false, opRouteHandler(a, opNotificationDeliveryList, "projectId", projNotifyExtra)},
		// P8-T037 observability operations: audit query/export, Outbox DLQ and webhook replay.
		{http.MethodGet, "/api/v1/organizations/{organizationId}/audit-logs", bodyNone, 0, false, opRouteHandler(a, opListOrganizationAuditLogs, "organizationId", nil)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/audit-logs/export", bodyNone, 0, false, opRouteHandler(a, opExportOrganizationAuditLogs, "organizationId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/audit-logs", bodyNone, 0, false, opRouteHandler(a, opListProjectAuditLogs, "projectId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/audit-logs/export", bodyNone, 0, false, opRouteHandler(a, opExportProjectAuditLogs, "projectId", nil)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/outbox-dlq", bodyNone, 0, false, opRouteHandler(a, opListOrganizationOutboxDlq, "organizationId", nil)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/outbox-dlq/bulk-replay", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opBulkReplayOrganizationOutbox, "organizationId", nil)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/outbox-dlq/{eventId}/replay", bodyEmpty, 0, false, opRouteHandler(a, opReplayOrganizationOutboxDlq, "organizationId", pathExtra("eventId"))},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/outbox-dlq/{eventId}/discard", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opDiscardOrganizationOutboxDlq, "organizationId", pathExtra("eventId"))},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/webhook-deliveries/bulk-replay", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opBulkReplayOrganizationWebhook, "organizationId", nil)},
		{http.MethodPost, "/api/v1/organizations/{organizationId}/webhook-deliveries/{deliveryId}/replay", bodyEmpty, 0, false, opRouteHandler(a, opReplayOrganizationWebhook, "organizationId", pathExtra("deliveryId"))},
		{http.MethodPost, "/api/v1/projects/{projectId}/webhook-deliveries/bulk-replay", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opBulkReplayProjectWebhook, "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/webhook-deliveries/{deliveryId}/replay", bodyEmpty, 0, false, opRouteHandler(a, opReplayProjectWebhook, "projectId", pathExtra("deliveryId"))},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/identity-provider", bodyNone, 0, false, opRouteHandler(a, "identity-provider-get", "organizationId", nil)},
		{http.MethodPut, "/api/v1/organizations/{organizationId}/identity-provider", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "identity-provider-put", "organizationId", nil)},
		{http.MethodDelete, "/api/v1/organizations/{organizationId}/identity-provider", bodyNone, 0, false, opRouteHandler(a, "identity-provider-delete", "organizationId", nil)},
		{http.MethodGet, "/api/v1/organizations/{organizationId}/identity-provider/accounts", bodyNone, 0, false, opRouteHandler(a, "identity-accounts", "organizationId", nil)},
		{http.MethodPut, "/api/v1/organizations/{organizationId}/identity-provider/accounts/{accountId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "identity-account-bind", "organizationId", pathExtra("accountId"))},
		{http.MethodDelete, "/api/v1/organizations/{organizationId}/identity-provider/accounts/{accountId}", bodyNone, 0, false, opRouteHandler(a, "identity-account-unbind", "organizationId", pathExtra("accountId"))},

		// API definitions.
		{http.MethodGet, "/api/v1/projects/{projectId}/api-definitions", bodyNone, 0, false, opRouteHandler(a, "api-definition-list", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/api-definitions", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "api-definition-create", "projectId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/api-definitions/trash", bodyNone, 0, false, opRouteHandler(a, "project-api-definition-trash-list", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/api-definitions/trash/empty", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "project-api-definition-trash-empty", "projectId", nil)},
		{http.MethodGet, "/api/v1/api-definitions/{apiDefinitionId}", bodyNone, 0, false, opRouteHandler(a, "api-definition-get", "apiDefinitionId", nil)},
		{http.MethodPatch, "/api/v1/api-definitions/{apiDefinitionId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "api-definition-update", "apiDefinitionId", nil)},
		{http.MethodDelete, "/api/v1/api-definitions/{apiDefinitionId}", bodyOptionalJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "api-definition-delete", "apiDefinitionId", nil)},
		{http.MethodGet, "/api/v1/api-definitions/{apiDefinitionId}/delete-preflight", bodyNone, 0, false, opRouteHandler(a, "api-definition-delete-preflight", "apiDefinitionId", nil)},
		{http.MethodPost, "/api/v1/api-definitions/{apiDefinitionId}/restore", bodyEmpty, 0, false, opRouteHandler(a, "api-definition-restore", "apiDefinitionId", nil)},
		{http.MethodDelete, "/api/v1/api-definitions/{apiDefinitionId}/purge", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "api-definition-purge", "apiDefinitionId", nil)},
		{http.MethodPost, "/api/v1/api-definitions/{apiDefinitionId}/archive", bodyEmpty, 0, false, opRouteHandler(a, "api-definition-archive", "apiDefinitionId", nil)},
		{http.MethodGet, "/api/v1/api-definitions/{apiDefinitionId}/revisions", bodyNone, 0, false, opRouteHandler(a, "api-definition-revision-list", "apiDefinitionId", nil)},
		{http.MethodPost, "/api/v1/api-definitions/{apiDefinitionId}/revisions", bodyJSON, assetJSONBodyLimit, false, opRouteHandler(a, "api-definition-revision-import", "apiDefinitionId", nil)},
		{http.MethodGet, "/api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}", bodyNone, 0, false, opRouteHandler(a, "api-definition-revision-get", "apiDefinitionId", intExtra("revision"))},
		{http.MethodPost, "/api/v1/api-definitions/{apiDefinitionId}/revisions/preflight", bodyJSON, assetJSONBodyLimit, false, opRouteHandler(a, "api-definition-revision-preflight", "apiDefinitionId", nil)},
		{http.MethodGet, "/api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}/contract", bodyNone, 0, false, opRouteHandler(a, "api-definition-revision-contract", "apiDefinitionId", intExtra("revision"))},
		{http.MethodPost, "/api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}/try-it", bodyJSON, tryItJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.ExecuteApiDefinitionTryItRequestObject {
				return coreapi.ExecuteApiDefinitionTryItRequestObject{
					ApiDefinitionId: r.PathValue("apiDefinitionId"),
					Revision:        coreapi.RevisionNumber(assetVersionNumber(r.PathValue("revision"))),
				}
			},
			a.ExecuteApiDefinitionTryIt,
			coreapi.ExecuteApiDefinitionTryItResponseObject.VisitExecuteApiDefinitionTryItResponse,
		)},
		{http.MethodPost, "/api/v1/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, opAiGenerateApiGuide, "apiDefinitionId", intExtra("revision"))},

		// FAQs & Snippets.
		{http.MethodGet, "/api/v1/projects/{projectId}/faqs", bodyNone, 0, false, opRouteHandler(a, "faq-list", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/faqs", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-create", "projectId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/faqs/trash", bodyNone, 0, false, opRouteHandler(a, "project-faq-trash-list", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/faqs/trash/empty", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "project-faq-trash-empty", "projectId", nil)},
		{http.MethodGet, "/api/v1/faqs/{faqId}", bodyNone, 0, false, opRouteHandler(a, "faq-get", "faqId", nil)},
		{http.MethodDelete, "/api/v1/faqs/{faqId}", bodyEmpty, 0, false, opRouteHandler(a, "faq-delete", "faqId", nil)},
		{http.MethodPost, "/api/v1/faqs/{faqId}/restore", bodyEmpty, 0, false, opRouteHandler(a, "faq-restore", "faqId", nil)},
		{http.MethodDelete, "/api/v1/faqs/{faqId}/purge", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-purge", "faqId", nil)},
		{http.MethodPost, "/api/v1/faqs/{faqId}/variants", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-variant-create", "faqId", nil)},
		{http.MethodDelete, "/api/v1/faqs/{faqId}/variants/{locale}", bodyEmpty, 0, false, opRouteHandler(a, "faq-variant-delete", "faqId", pathExtra("locale"))},
		{http.MethodPost, "/api/v1/faqs/{faqId}/variants/{locale}/restore", bodyEmpty, 0, false, opRouteHandler(a, "faq-variant-restore", "faqId", pathExtra("locale"))},
		{http.MethodDelete, "/api/v1/faqs/{faqId}/variants/{locale}/purge", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-variant-purge", "faqId", pathExtra("locale"))},
		{http.MethodPost, "/api/v1/faqs/{faqId}/locales", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-locale-create", "faqId", nil)},
		{http.MethodGet, "/api/v1/faqs/{faqId}/draft", bodyNone, 0, false, opRouteHandler(a, "faq-draft-get", "faqId", nil)},
		{http.MethodPut, "/api/v1/faqs/{faqId}/draft", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-draft-save", "faqId", nil)},
		{http.MethodGet, "/api/v1/faqs/{faqId}/revisions", bodyNone, 0, false, opRouteHandler(a, "faq-revision-list", "faqId", nil)},
		{http.MethodPost, "/api/v1/faqs/{faqId}/revisions", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-revision-create", "faqId", nil)},
		{http.MethodGet, "/api/v1/faqs/{faqId}/editorial", bodyNone, 0, false, opRouteHandler(a, "faq-editorial-get", "faqId", nil)},
		{http.MethodPost, "/api/v1/faqs/{faqId}/editorial", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-editorial-action", "faqId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/faq-categories", bodyNone, 0, false, opRouteHandler(a, "faq-category-list", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/faq-categories", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-category-create", "projectId", nil)},
		{http.MethodGet, "/api/v1/faq-categories/{categoryId}", bodyNone, 0, false, opRouteHandler(a, "faq-category-get", "categoryId", nil)},
		{http.MethodPatch, "/api/v1/faq-categories/{categoryId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-category-update", "categoryId", nil)},
		{http.MethodPost, "/api/v1/faq-categories/{categoryId}/archive", bodyEmpty, 0, false, opRouteHandler(a, "faq-category-archive", "categoryId", nil)},
		{http.MethodGet, "/api/v1/faqs/{faqId}/categories", bodyNone, 0, false, opRouteHandler(a, "faq-category-assignments-get", "faqId", nil)},
		{http.MethodPost, "/api/v1/faqs/{faqId}/categories", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "faq-category-assign", "faqId", nil)},
		{http.MethodGet, "/api/v1/faqs/{faqId}/related-documents", bodyNone, 0, false, opRouteHandler(a, "faq-related-documents", "faqId", nil)},

		{http.MethodGet, "/api/v1/projects/{projectId}/snippets", bodyNone, 0, false, opRouteHandler(a, "snippet-list", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/snippets", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "snippet-create", "projectId", nil)},
		{http.MethodGet, "/api/v1/snippets/{snippetId}", bodyNone, 0, false, opRouteHandler(a, "snippet-get", "snippetId", nil)},
		{http.MethodGet, "/api/v1/snippets/{snippetId}/draft", bodyNone, 0, false, opRouteHandler(a, "snippet-draft", "snippetId", nil)},
		{http.MethodPut, "/api/v1/snippets/{snippetId}/draft", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "snippet-save", "snippetId", nil)},
		{http.MethodGet, "/api/v1/snippets/{snippetId}/revisions", bodyNone, 0, false, opRouteHandler(a, "snippet-revisions", "snippetId", nil)},
		{http.MethodPost, "/api/v1/snippets/{snippetId}/revisions", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "snippet-freeze", "snippetId", nil)},
		{http.MethodPost, "/api/v1/snippets/{snippetId}/revisions/{revision}/approve", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "snippet-approve", "snippetId", intExtra("revision"))},
		{http.MethodPost, "/api/v1/snippets/{snippetId}/archive", bodyEmpty, 0, false, opRouteHandler(a, "snippet-archive", "snippetId", nil)},
		{http.MethodGet, "/api/v1/snippets/{snippetId}/references", bodyNone, 0, false, opRouteHandler(a, "snippet-references", "snippetId", nil)},

		// Assets & Drawings.
		{http.MethodGet, "/api/v1/projects/{projectId}/asset-cleanup", bodyNone, 0, false, opRouteHandler(a, "asset-cleanup-latest", "projectId", nil)},
		{http.MethodPost, "/api/v1/projects/{projectId}/asset-cleanup", bodyEmpty, 0, false, opRouteHandler(a, "asset-cleanup-start", "projectId", nil)},
		{http.MethodGet, "/api/v1/projects/{projectId}/asset-cleanup/{jobId}", bodyNone, 0, false, opRouteHandler(a, "asset-cleanup-get", "projectId", pathExtra("jobId"))},
		{http.MethodPost, "/api/v1/projects/{projectId}/asset-cleanup/{jobId}", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "asset-cleanup-act", "projectId", pathExtra("jobId"))},
		{http.MethodGet, "/api/v1/projects/{projectId}/assets/query", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.QueryAssetsRequestObject {
				return coreapi.QueryAssetsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.QueryAssets,
			coreapi.QueryAssetsResponseObject.VisitQueryAssetsResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/asset-folders", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListAssetFoldersRequestObject {
				return coreapi.ListAssetFoldersRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListAssetFolders,
			coreapi.ListAssetFoldersResponseObject.VisitListAssetFoldersResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/asset-folders", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateAssetFolderRequestObject {
				return coreapi.CreateAssetFolderRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.CreateAssetFolder,
			coreapi.CreateAssetFolderResponseObject.VisitCreateAssetFolderResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/assets/move", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.MoveAssetsRequestObject {
				return coreapi.MoveAssetsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.MoveAssets,
			coreapi.MoveAssetsResponseObject.VisitMoveAssetsResponse,
		)},
		{http.MethodGet, "/api/v1/asset-folders/{folderId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetAssetFolderRequestObject {
				return coreapi.GetAssetFolderRequestObject{FolderId: r.PathValue("folderId")}
			},
			a.GetAssetFolder,
			coreapi.GetAssetFolderResponseObject.VisitGetAssetFolderResponse,
		)},
		{http.MethodPatch, "/api/v1/asset-folders/{folderId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.RenameAssetFolderRequestObject {
				return coreapi.RenameAssetFolderRequestObject{FolderId: r.PathValue("folderId")}
			},
			a.RenameAssetFolder,
			coreapi.RenameAssetFolderResponseObject.VisitRenameAssetFolderResponse,
		)},
		{http.MethodDelete, "/api/v1/asset-folders/{folderId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteAssetFolderRequestObject {
				return coreapi.DeleteAssetFolderRequestObject{FolderId: r.PathValue("folderId")}
			},
			a.DeleteAssetFolder,
			coreapi.DeleteAssetFolderResponseObject.VisitDeleteAssetFolderResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/assets", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListAssetsRequestObject {
				return coreapi.ListAssetsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListAssets,
			coreapi.ListAssetsResponseObject.VisitListAssetsResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/assets", bodyJSON, assetJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateAssetRequestObject {
				return coreapi.CreateAssetRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.CreateAsset,
			coreapi.CreateAssetResponseObject.VisitCreateAssetResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/assets/import-url", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.ImportAssetFromUrlRequestObject {
				return coreapi.ImportAssetFromUrlRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ImportAssetFromUrl,
			coreapi.ImportAssetFromUrlResponseObject.VisitImportAssetFromUrlResponse,
		)},
		{http.MethodGet, "/api/v1/assets/{assetId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetAssetRequestObject {
				return coreapi.GetAssetRequestObject{AssetId: r.PathValue("assetId")}
			},
			a.GetAsset,
			coreapi.GetAssetResponseObject.VisitGetAssetResponse,
		)},
		{http.MethodPatch, "/api/v1/assets/{assetId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateAssetRequestObject {
				return coreapi.UpdateAssetRequestObject{AssetId: r.PathValue("assetId")}
			},
			a.UpdateAsset,
			coreapi.UpdateAssetResponseObject.VisitUpdateAssetResponse,
		)},
		{http.MethodGet, "/api/v1/assets/{assetId}/versions", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListAssetVersionsRequestObject {
				return coreapi.ListAssetVersionsRequestObject{AssetId: r.PathValue("assetId")}
			},
			a.ListAssetVersions,
			coreapi.ListAssetVersionsResponseObject.VisitListAssetVersionsResponse,
		)},
		{http.MethodPost, "/api/v1/assets/{assetId}/versions", bodyJSON, assetJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.ReplaceAssetRequestObject {
				return coreapi.ReplaceAssetRequestObject{AssetId: r.PathValue("assetId")}
			},
			a.ReplaceAsset,
			coreapi.ReplaceAssetResponseObject.VisitReplaceAssetResponse,
		)},
		{http.MethodGet, "/api/v1/assets/{assetId}/versions/{version}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetAssetVersionRequestObject {
				return coreapi.GetAssetVersionRequestObject{AssetId: r.PathValue("assetId"), Version: assetVersionNumber(r.PathValue("version"))}
			},
			a.GetAssetVersion,
			coreapi.GetAssetVersionResponseObject.VisitGetAssetVersionResponse,
		)},
		{http.MethodGet, "/api/v1/assets/{assetId}/versions/{version}/previews/{variant}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetAssetVersionPreviewRequestObject {
				return coreapi.GetAssetVersionPreviewRequestObject{
					AssetId: r.PathValue("assetId"),
					Version: assetVersionNumber(r.PathValue("version")),
					Variant: coreapi.AssetPreviewVariant(r.PathValue("variant")),
				}
			},
			a.GetAssetVersionPreview,
			coreapi.GetAssetVersionPreviewResponseObject.VisitGetAssetVersionPreviewResponse,
		)},
		{http.MethodGet, "/api/v1/assets/{assetId}/versions/{version}/content", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetAssetVersionContentRequestObject {
				return coreapi.GetAssetVersionContentRequestObject{AssetId: r.PathValue("assetId"), Version: assetVersionNumber(r.PathValue("version"))}
			},
			a.GetAssetVersionContent,
			coreapi.GetAssetVersionContentResponseObject.VisitGetAssetVersionContentResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/drawings", bodyJSON, drawingJSONBodyLimit, true, strictRouteHandler(
			func(r *http.Request) coreapi.CreateProjectDrawingRequestObject {
				return coreapi.CreateProjectDrawingRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.CreateProjectDrawing,
			coreapi.CreateProjectDrawingResponseObject.VisitCreateProjectDrawingResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/drawings/{drawingId}/revisions", bodyJSON, drawingJSONBodyLimit, true, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDrawingRevisionRequestObject {
				return coreapi.CreateDrawingRevisionRequestObject{ProjectId: r.PathValue("projectId"), DrawingId: r.PathValue("drawingId")}
			},
			a.CreateDrawingRevision,
			coreapi.CreateDrawingRevisionResponseObject.VisitCreateDrawingRevisionResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/drawings/{drawingId}/revisions/{version}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDrawingRevisionRequestObject {
				return coreapi.GetDrawingRevisionRequestObject{
					ProjectId: r.PathValue("projectId"),
					DrawingId: r.PathValue("drawingId"),
					Version:   assetVersionNumber(r.PathValue("version")),
				}
			},
			a.GetDrawingRevision,
			coreapi.GetDrawingRevisionResponseObject.VisitGetDrawingRevisionResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/drawings/{drawingId}/revisions/{version}/svg", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDrawingRevisionSvgRequestObject {
				return coreapi.GetDrawingRevisionSvgRequestObject{
					ProjectId: r.PathValue("projectId"),
					DrawingId: r.PathValue("drawingId"),
					Version:   assetVersionNumber(r.PathValue("version")),
				}
			},
			a.GetDrawingRevisionSvg,
			coreapi.GetDrawingRevisionSvgResponseObject.VisitGetDrawingRevisionSvgResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/drawings/{drawingId}/revisions/{version}/schema", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDrawingRevisionSchemaRequestObject {
				return coreapi.GetDrawingRevisionSchemaRequestObject{
					ProjectId: r.PathValue("projectId"),
					DrawingId: r.PathValue("drawingId"),
					Version:   assetVersionNumber(r.PathValue("version")),
				}
			},
			a.GetDrawingRevisionSchema,
			coreapi.GetDrawingRevisionSchemaResponseObject.VisitGetDrawingRevisionSchemaResponse,
		)},

		// Projects, Permissions, Spaces, Documents, Revisions, Annotations, Transfer, Search.
		{http.MethodGet, "/api/v1/projects", bodyNone, 0, false, strictRouteHandler(
			func(_ *http.Request) coreapi.ListProjectsRequestObject { return coreapi.ListProjectsRequestObject{} },
			a.ListProjects,
			coreapi.ListProjectsResponseObject.VisitListProjectsResponse,
		)},
		{http.MethodPost, "/api/v1/projects", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(_ *http.Request) coreapi.CreateProjectRequestObject { return coreapi.CreateProjectRequestObject{} },
			a.CreateProject,
			coreapi.CreateProjectResponseObject.VisitCreateProjectResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetProjectRequestObject {
				return coreapi.GetProjectRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.GetProject,
			coreapi.GetProjectResponseObject.VisitGetProjectResponse,
		)},
		{http.MethodPatch, "/api/v1/projects/{projectId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateProjectRequestObject {
				return coreapi.UpdateProjectRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.UpdateProject,
			coreapi.UpdateProjectResponseObject.VisitUpdateProjectResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/archive", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ArchiveProjectRequestObject {
				return coreapi.ArchiveProjectRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ArchiveProject,
			coreapi.ArchiveProjectResponseObject.VisitArchiveProjectResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/permissions", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetPermissionsRequestObject {
				return coreapi.GetPermissionsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.GetPermissions,
			coreapi.GetPermissionsResponseObject.VisitGetPermissionsResponse,
		)},
		{http.MethodPut, "/api/v1/projects/{projectId}/permissions", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdatePermissionsRequestObject {
				return coreapi.UpdatePermissionsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.UpdatePermissions,
			coreapi.UpdatePermissionsResponseObject.VisitUpdatePermissionsResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/permissions/explain", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ExplainEffectivePermissionsRequestObject {
				return coreapi.ExplainEffectivePermissionsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ExplainEffectivePermissions,
			coreapi.ExplainEffectivePermissionsResponseObject.VisitExplainEffectivePermissionsResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/spaces", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListSpacesRequestObject {
				return coreapi.ListSpacesRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListSpaces,
			coreapi.ListSpacesResponseObject.VisitListSpacesResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/spaces", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateSpaceRequestObject {
				return coreapi.CreateSpaceRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.CreateSpace,
			coreapi.CreateSpaceResponseObject.VisitCreateSpaceResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/space-owner-candidates", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListSpaceOwnerCandidatesRequestObject {
				return coreapi.ListSpaceOwnerCandidatesRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListSpaceOwnerCandidates,
			coreapi.ListSpaceOwnerCandidatesResponseObject.VisitListSpaceOwnerCandidatesResponse,
		)},
		{http.MethodGet, "/api/v1/spaces/{spaceId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetSpaceRequestObject {
				return coreapi.GetSpaceRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.GetSpace,
			coreapi.GetSpaceResponseObject.VisitGetSpaceResponse,
		)},
		{http.MethodPatch, "/api/v1/spaces/{spaceId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateSpaceRequestObject {
				return coreapi.UpdateSpaceRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.UpdateSpace,
			coreapi.UpdateSpaceResponseObject.VisitUpdateSpaceResponse,
		)},
		{http.MethodDelete, "/api/v1/spaces/{spaceId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteSpaceRequestObject {
				return coreapi.DeleteSpaceRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.DeleteSpace,
			coreapi.DeleteSpaceResponseObject.VisitDeleteSpaceResponse,
		)},
		{http.MethodGet, "/api/v1/spaces/{spaceId}/delete-preflight", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetSpaceDeletePreflightRequestObject {
				return coreapi.GetSpaceDeletePreflightRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.GetSpaceDeletePreflight,
			coreapi.GetSpaceDeletePreflightResponseObject.VisitGetSpaceDeletePreflightResponse,
		)},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/archive", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ArchiveSpaceRequestObject {
				return coreapi.ArchiveSpaceRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.ArchiveSpace,
			coreapi.ArchiveSpaceResponseObject.VisitArchiveSpaceResponse,
		)},
		{http.MethodGet, "/api/v1/spaces/{spaceId}/tree", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetSpaceTreeRequestObject {
				return coreapi.GetSpaceTreeRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.GetSpaceTree,
			coreapi.GetSpaceTreeResponseObject.VisitGetSpaceTreeResponse,
		)},
		{http.MethodGet, "/api/v1/spaces/{spaceId}/trash", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListSpaceTrashRequestObject {
				return coreapi.ListSpaceTrashRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.ListSpaceTrash,
			coreapi.ListSpaceTrashResponseObject.VisitListSpaceTrashResponse,
		)},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/trash/empty", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.EmptySpaceTrashRequestObject {
				return coreapi.EmptySpaceTrashRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.EmptySpaceTrash,
			coreapi.EmptySpaceTrashResponseObject.VisitEmptySpaceTrashResponse,
		)},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/folders", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateSpaceFolderRequestObject {
				return coreapi.CreateSpaceFolderRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.CreateSpaceFolder,
			coreapi.CreateSpaceFolderResponseObject.VisitCreateSpaceFolderResponse,
		)},
		{http.MethodPatch, "/api/v1/spaces/{spaceId}/nodes/{nodeId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateSpaceNodeRequestObject {
				return coreapi.UpdateSpaceNodeRequestObject{SpaceId: r.PathValue("spaceId"), NodeId: r.PathValue("nodeId")}
			},
			a.UpdateSpaceNode,
			coreapi.UpdateSpaceNodeResponseObject.VisitUpdateSpaceNodeResponse,
		)},
		{http.MethodDelete, "/api/v1/spaces/{spaceId}/nodes/{nodeId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteSpaceFolderRequestObject {
				return coreapi.DeleteSpaceFolderRequestObject{SpaceId: r.PathValue("spaceId"), NodeId: r.PathValue("nodeId")}
			},
			a.DeleteSpaceFolder,
			coreapi.DeleteSpaceFolderResponseObject.VisitDeleteSpaceFolderResponse,
		)},
		{http.MethodGet, "/api/v1/spaces/{spaceId}/documents", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListSpaceDocumentsRequestObject {
				return coreapi.ListSpaceDocumentsRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.ListSpaceDocuments,
			coreapi.ListSpaceDocumentsResponseObject.VisitListSpaceDocumentsResponse,
		)},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/documents", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentRequestObject {
				return coreapi.CreateDocumentRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.CreateDocument,
			coreapi.CreateDocumentResponseObject.VisitCreateDocumentResponse,
		)},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/files", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.fileUploadHTTP(w, r)
			return nil
		}},
		{http.MethodPatch, "/api/v1/documents/{documentId}/file", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateFileDocumentRequestObject {
				return coreapi.UpdateFileDocumentRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.UpdateFileDocument,
			coreapi.UpdateFileDocumentResponseObject.VisitUpdateFileDocumentResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/file/content", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.fileContentHTTP(w, r)
			return nil
		}},
		{http.MethodGet, "/api/v1/documents/{documentId}/file/versions", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListDocumentFileVersionsRequestObject {
				return coreapi.ListDocumentFileVersionsRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ListDocumentFileVersions,
			coreapi.ListDocumentFileVersionsResponseObject.VisitListDocumentFileVersionsResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/file/versions", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.fileVersionUploadHTTP(w, r)
			return nil
		}},
		{http.MethodPost, "/api/v1/documents/{documentId}/file/versions/{version}/restore", bodyOptionalJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.RestoreDocumentFileVersionRequestObject {
				return coreapi.RestoreDocumentFileVersionRequestObject{
					DocumentId: r.PathValue("documentId"),
					Version:    assetVersionNumber(r.PathValue("version")),
				}
			},
			a.RestoreDocumentFileVersion,
			coreapi.RestoreDocumentFileVersionResponseObject.VisitRestoreDocumentFileVersionResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/file/editorial", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentFileEditorialRequestObject {
				return coreapi.GetDocumentFileEditorialRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetDocumentFileEditorial,
			coreapi.GetDocumentFileEditorialResponseObject.VisitGetDocumentFileEditorialResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/file/editorial", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.ActOnDocumentFileEditorialRequestObject {
				return coreapi.ActOnDocumentFileEditorialRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ActOnDocumentFileEditorial,
			coreapi.ActOnDocumentFileEditorialResponseObject.VisitActOnDocumentFileEditorialResponse,
		)},
		{http.MethodPut, "/api/v1/documents/{documentId}/file/editorial/reviewer", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.AssignDocumentFileReviewerRequestObject {
				return coreapi.AssignDocumentFileReviewerRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.AssignDocumentFileReviewer,
			coreapi.AssignDocumentFileReviewerResponseObject.VisitAssignDocumentFileReviewerResponse,
		)},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/boards", bodyJSON, drawingJSONBodyLimit, true, strictRouteHandler(
			func(r *http.Request) coreapi.CreateSpaceBoardRequestObject {
				return coreapi.CreateSpaceBoardRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.CreateSpaceBoard,
			coreapi.CreateSpaceBoardResponseObject.VisitCreateSpaceBoardResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/board", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetBoardDraftRequestObject {
				return coreapi.GetBoardDraftRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetBoardDraft,
			coreapi.GetBoardDraftResponseObject.VisitGetBoardDraftResponse,
		)},
		{http.MethodPut, "/api/v1/documents/{documentId}/board/draft", bodyJSON, drawingJSONBodyLimit, true, strictRouteHandler(
			func(r *http.Request) coreapi.SaveBoardDraftRequestObject {
				return coreapi.SaveBoardDraftRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.SaveBoardDraft,
			coreapi.SaveBoardDraftResponseObject.VisitSaveBoardDraftResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/board/draft/svg", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetBoardDraftSvgRequestObject {
				return coreapi.GetBoardDraftSvgRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetBoardDraftSvg,
			coreapi.GetBoardDraftSvgResponseObject.VisitGetBoardDraftSvgResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/board/versions", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListBoardVersionsRequestObject {
				return coreapi.ListBoardVersionsRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ListBoardVersions,
			coreapi.ListBoardVersionsResponseObject.VisitListBoardVersionsResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/board/versions", bodyJSON, drawingJSONBodyLimit, true, strictRouteHandler(
			func(r *http.Request) coreapi.CreateBoardVersionRequestObject {
				return coreapi.CreateBoardVersionRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.CreateBoardVersion,
			coreapi.CreateBoardVersionResponseObject.VisitCreateBoardVersionResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/board/versions/{version}/restore", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.RestoreBoardVersionRequestObject {
				return coreapi.RestoreBoardVersionRequestObject{
					DocumentId: r.PathValue("documentId"),
					Version:    assetVersionNumber(r.PathValue("version")),
				}
			},
			a.RestoreBoardVersion,
			coreapi.RestoreBoardVersionResponseObject.VisitRestoreBoardVersionResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/board/versions/{version}/content", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetBoardVersionContentRequestObject {
				return coreapi.GetBoardVersionContentRequestObject{
					DocumentId: r.PathValue("documentId"),
					Version:    assetVersionNumber(r.PathValue("version")),
				}
			},
			a.GetBoardVersionContent,
			coreapi.GetBoardVersionContentResponseObject.VisitGetBoardVersionContentResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/board/editorial", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetBoardEditorialRequestObject {
				return coreapi.GetBoardEditorialRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetBoardEditorial,
			coreapi.GetBoardEditorialResponseObject.VisitGetBoardEditorialResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/board/editorial", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.ActOnBoardEditorialRequestObject {
				return coreapi.ActOnBoardEditorialRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ActOnBoardEditorial,
			coreapi.ActOnBoardEditorialResponseObject.VisitActOnBoardEditorialResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/documents", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListProjectDocumentsRequestObject {
				return coreapi.ListProjectDocumentsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListProjectDocuments,
			coreapi.ListProjectDocumentsResponseObject.VisitListProjectDocumentsResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/documents/bulk", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.BulkOperateDocumentsRequestObject {
				return coreapi.BulkOperateDocumentsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.BulkOperateDocuments,
			coreapi.BulkOperateDocumentsResponseObject.VisitBulkOperateDocumentsResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/editorial-settings", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetProjectEditorialSettingsRequestObject {
				return coreapi.GetProjectEditorialSettingsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.GetProjectEditorialSettings,
			coreapi.GetProjectEditorialSettingsResponseObject.VisitGetProjectEditorialSettingsResponse,
		)},
		{http.MethodPut, "/api/v1/projects/{projectId}/editorial-settings", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateProjectEditorialSettingsRequestObject {
				return coreapi.UpdateProjectEditorialSettingsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.UpdateProjectEditorialSettings,
			coreapi.UpdateProjectEditorialSettingsResponseObject.VisitUpdateProjectEditorialSettingsResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/search", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.SearchProjectRequestObject {
				return coreapi.SearchProjectRequestObject{
					ProjectId: r.PathValue("projectId"),
					Params:    parseSearchProjectParams(r.URL.Query()),
				}
			},
			a.SearchProject,
			coreapi.SearchProjectResponseObject.VisitSearchProjectResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/analytics", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetProjectAnalyticsRequestObject {
				return coreapi.GetProjectAnalyticsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.GetProjectAnalytics,
			coreapi.GetProjectAnalyticsResponseObject.VisitGetProjectAnalyticsResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/governance", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListProjectGovernanceRequestObject {
				return coreapi.ListProjectGovernanceRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListProjectGovernance,
			coreapi.ListProjectGovernanceResponseObject.VisitListProjectGovernanceResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/document-template-categories", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListDocumentTemplateCategoriesRequestObject {
				return coreapi.ListDocumentTemplateCategoriesRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListDocumentTemplateCategories,
			coreapi.ListDocumentTemplateCategoriesResponseObject.VisitListDocumentTemplateCategoriesResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/document-template-categories", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentTemplateCategoryRequestObject {
				return coreapi.CreateDocumentTemplateCategoryRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.CreateDocumentTemplateCategory,
			coreapi.CreateDocumentTemplateCategoryResponseObject.VisitCreateDocumentTemplateCategoryResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/document-template-categories/{categoryId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentTemplateCategoryRequestObject {
				return coreapi.GetDocumentTemplateCategoryRequestObject{ProjectId: r.PathValue("projectId"), CategoryId: r.PathValue("categoryId")}
			},
			a.GetDocumentTemplateCategory,
			coreapi.GetDocumentTemplateCategoryResponseObject.VisitGetDocumentTemplateCategoryResponse,
		)},
		{http.MethodPut, "/api/v1/projects/{projectId}/document-template-categories/{categoryId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateDocumentTemplateCategoryRequestObject {
				return coreapi.UpdateDocumentTemplateCategoryRequestObject{ProjectId: r.PathValue("projectId"), CategoryId: r.PathValue("categoryId")}
			},
			a.UpdateDocumentTemplateCategory,
			coreapi.UpdateDocumentTemplateCategoryResponseObject.VisitUpdateDocumentTemplateCategoryResponse,
		)},
		{http.MethodDelete, "/api/v1/projects/{projectId}/document-template-categories/{categoryId}", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteDocumentTemplateCategoryRequestObject {
				return coreapi.DeleteDocumentTemplateCategoryRequestObject{ProjectId: r.PathValue("projectId"), CategoryId: r.PathValue("categoryId")}
			},
			a.DeleteDocumentTemplateCategory,
			coreapi.DeleteDocumentTemplateCategoryResponseObject.VisitDeleteDocumentTemplateCategoryResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/document-templates/import", bodyRaw, 0, false, func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			a.importDocumentTemplateHTTP(w, r)
			return nil
		}},
		{http.MethodGet, "/api/v1/projects/{projectId}/document-templates", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListDocumentTemplatesRequestObject {
				return coreapi.ListDocumentTemplatesRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListDocumentTemplates,
			coreapi.ListDocumentTemplatesResponseObject.VisitListDocumentTemplatesResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/document-templates", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentTemplateRequestObject {
				return coreapi.CreateDocumentTemplateRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.CreateDocumentTemplate,
			coreapi.CreateDocumentTemplateResponseObject.VisitCreateDocumentTemplateResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/document-templates/{templateId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentTemplateRequestObject {
				return coreapi.GetDocumentTemplateRequestObject{ProjectId: r.PathValue("projectId"), TemplateId: r.PathValue("templateId")}
			},
			a.GetDocumentTemplate,
			coreapi.GetDocumentTemplateResponseObject.VisitGetDocumentTemplateResponse,
		)},
		{http.MethodPut, "/api/v1/projects/{projectId}/document-templates/{templateId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateDocumentTemplateRequestObject {
				return coreapi.UpdateDocumentTemplateRequestObject{ProjectId: r.PathValue("projectId"), TemplateId: r.PathValue("templateId")}
			},
			a.UpdateDocumentTemplate,
			coreapi.UpdateDocumentTemplateResponseObject.VisitUpdateDocumentTemplateResponse,
		)},
		{http.MethodDelete, "/api/v1/projects/{projectId}/document-templates/{templateId}", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteDocumentTemplateRequestObject {
				return coreapi.DeleteDocumentTemplateRequestObject{ProjectId: r.PathValue("projectId"), TemplateId: r.PathValue("templateId")}
			},
			a.DeleteDocumentTemplate,
			coreapi.DeleteDocumentTemplateResponseObject.VisitDeleteDocumentTemplateResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/document-templates/{templateId}/create-document", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentFromTemplateRequestObject {
				return coreapi.CreateDocumentFromTemplateRequestObject{ProjectId: r.PathValue("projectId"), TemplateId: r.PathValue("templateId")}
			},
			a.CreateDocumentFromTemplate,
			coreapi.CreateDocumentFromTemplateResponseObject.VisitCreateDocumentFromTemplateResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/document-templates/{templateId}/export", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ExportDocumentTemplatePackageRequestObject {
				return coreapi.ExportDocumentTemplatePackageRequestObject{ProjectId: r.PathValue("projectId"), TemplateId: r.PathValue("templateId")}
			},
			a.ExportDocumentTemplatePackage,
			coreapi.ExportDocumentTemplatePackageResponseObject.VisitExportDocumentTemplatePackageResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/save-as-template", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.SaveDocumentAsTemplateRequestObject {
				return coreapi.SaveDocumentAsTemplateRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.SaveDocumentAsTemplate,
			coreapi.SaveDocumentAsTemplateResponseObject.VisitSaveDocumentAsTemplateResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentRequestObject {
				return coreapi.GetDocumentRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetDocument,
			coreapi.GetDocumentResponseObject.VisitGetDocumentResponse,
		)},
		{http.MethodDelete, "/api/v1/documents/{documentId}", bodyOptionalJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteDocumentRequestObject {
				return coreapi.DeleteDocumentRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.DeleteDocument,
			coreapi.DeleteDocumentResponseObject.VisitDeleteDocumentResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/delete-preflight", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentDeletePreflightRequestObject {
				return coreapi.GetDocumentDeletePreflightRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetDocumentDeletePreflight,
			coreapi.GetDocumentDeletePreflightResponseObject.VisitGetDocumentDeletePreflightResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/restore", bodyOptionalJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.RestoreDocumentRequestObject {
				return coreapi.RestoreDocumentRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.RestoreDocument,
			coreapi.RestoreDocumentResponseObject.VisitRestoreDocumentResponse,
		)},
		{http.MethodDelete, "/api/v1/documents/{documentId}/purge", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.PurgeDocumentRequestObject {
				return coreapi.PurgeDocumentRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.PurgeDocument,
			coreapi.PurgeDocumentResponseObject.VisitPurgeDocumentResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/duplicate", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.DuplicateDocumentRequestObject {
				return coreapi.DuplicateDocumentRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.DuplicateDocument,
			coreapi.DuplicateDocumentResponseObject.VisitDuplicateDocumentResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/variants", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentVariantRequestObject {
				return coreapi.CreateDocumentVariantRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.CreateDocumentVariant,
			coreapi.CreateDocumentVariantResponseObject.VisitCreateDocumentVariantResponse,
		)},
		{http.MethodDelete, "/api/v1/documents/{documentId}/variants/{locale}", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteDocumentVariantRequestObject {
				return coreapi.DeleteDocumentVariantRequestObject{DocumentId: r.PathValue("documentId"), Locale: r.PathValue("locale")}
			},
			a.DeleteDocumentVariant,
			coreapi.DeleteDocumentVariantResponseObject.VisitDeleteDocumentVariantResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/variants/{locale}/restore", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.RestoreDocumentVariantRequestObject {
				return coreapi.RestoreDocumentVariantRequestObject{DocumentId: r.PathValue("documentId"), Locale: r.PathValue("locale")}
			},
			a.RestoreDocumentVariant,
			coreapi.RestoreDocumentVariantResponseObject.VisitRestoreDocumentVariantResponse,
		)},
		{http.MethodDelete, "/api/v1/documents/{documentId}/variants/{locale}/purge", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.PurgeDocumentVariantRequestObject {
				return coreapi.PurgeDocumentVariantRequestObject{DocumentId: r.PathValue("documentId"), Locale: r.PathValue("locale")}
			},
			a.PurgeDocumentVariant,
			coreapi.PurgeDocumentVariantResponseObject.VisitPurgeDocumentVariantResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/governance", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentGovernanceRequestObject {
				return coreapi.GetDocumentGovernanceRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetDocumentGovernance,
			coreapi.GetDocumentGovernanceResponseObject.VisitGetDocumentGovernanceResponse,
		)},
		{http.MethodPut, "/api/v1/documents/{documentId}/governance", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateDocumentGovernanceRequestObject {
				return coreapi.UpdateDocumentGovernanceRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.UpdateDocumentGovernance,
			coreapi.UpdateDocumentGovernanceResponseObject.VisitUpdateDocumentGovernanceResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/health", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentHealthRequestObject {
				return coreapi.GetDocumentHealthRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetDocumentHealth,
			coreapi.GetDocumentHealthResponseObject.VisitGetDocumentHealthResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/draft", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetWorkingCopyRequestObject {
				return coreapi.GetWorkingCopyRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.GetWorkingCopy,
			coreapi.GetWorkingCopyResponseObject.VisitGetWorkingCopyResponse,
		)},
		{http.MethodPut, "/api/v1/documents/{documentId}/draft", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.SaveWorkingCopyRequestObject {
				return coreapi.SaveWorkingCopyRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.SaveWorkingCopy,
			coreapi.SaveWorkingCopyResponseObject.VisitSaveWorkingCopyResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/revisions", bodyNone, 0, false, opRouteHandler(a, "revision-list", "documentId", nil)},
		{http.MethodPost, "/api/v1/documents/{documentId}/revisions", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "revision-create", "documentId", nil)},
		{http.MethodGet, "/api/v1/documents/{documentId}/editorial", bodyNone, 0, false, opRouteHandler(a, "editorial-get", "documentId", nil)},
		{http.MethodPost, "/api/v1/documents/{documentId}/editorial", bodyJSON, defaultJSONBodyLimit, false, opRouteHandler(a, "editorial-action", "documentId", nil)},
		{http.MethodGet, "/api/v1/documents/{documentId}/editorial/reviewer-candidates", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListEditorialReviewerCandidatesRequestObject {
				return coreapi.ListEditorialReviewerCandidatesRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ListEditorialReviewerCandidates,
			coreapi.ListEditorialReviewerCandidatesResponseObject.VisitListEditorialReviewerCandidatesResponse,
		)},
		{http.MethodPut, "/api/v1/documents/{documentId}/editorial/reviewer", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.AssignEditorialReviewerRequestObject {
				return coreapi.AssignEditorialReviewerRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.AssignEditorialReviewer,
			coreapi.AssignEditorialReviewerResponseObject.VisitAssignEditorialReviewerResponse,
		)},

		// Annotations & Inbox.
		{http.MethodGet, "/api/v1/documents/{documentId}/annotation-threads", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListDocumentAnnotationThreadsRequestObject {
				return coreapi.ListDocumentAnnotationThreadsRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ListDocumentAnnotationThreads,
			coreapi.ListDocumentAnnotationThreadsResponseObject.VisitListDocumentAnnotationThreadsResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/annotation-threads", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentAnnotationThreadRequestObject {
				return coreapi.CreateDocumentAnnotationThreadRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.CreateDocumentAnnotationThread,
			coreapi.CreateDocumentAnnotationThreadResponseObject.VisitCreateDocumentAnnotationThreadResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/annotation-threads/{threadId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetDocumentAnnotationThreadRequestObject {
				return coreapi.GetDocumentAnnotationThreadRequestObject{DocumentId: r.PathValue("documentId"), ThreadId: r.PathValue("threadId")}
			},
			a.GetDocumentAnnotationThread,
			coreapi.GetDocumentAnnotationThreadResponseObject.VisitGetDocumentAnnotationThreadResponse,
		)},
		{http.MethodDelete, "/api/v1/documents/{documentId}/annotation-threads/{threadId}", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteDocumentAnnotationThreadRequestObject {
				return coreapi.DeleteDocumentAnnotationThreadRequestObject{DocumentId: r.PathValue("documentId"), ThreadId: r.PathValue("threadId")}
			},
			a.DeleteDocumentAnnotationThread,
			coreapi.DeleteDocumentAnnotationThreadResponseObject.VisitDeleteDocumentAnnotationThreadResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/annotation-threads/{threadId}/comments", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentAnnotationCommentRequestObject {
				return coreapi.CreateDocumentAnnotationCommentRequestObject{DocumentId: r.PathValue("documentId"), ThreadId: r.PathValue("threadId")}
			},
			a.CreateDocumentAnnotationComment,
			coreapi.CreateDocumentAnnotationCommentResponseObject.VisitCreateDocumentAnnotationCommentResponse,
		)},
		{http.MethodPatch, "/api/v1/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.UpdateDocumentAnnotationCommentRequestObject {
				return coreapi.UpdateDocumentAnnotationCommentRequestObject{
					DocumentId: r.PathValue("documentId"),
					ThreadId:   r.PathValue("threadId"),
					CommentId:  r.PathValue("commentId"),
				}
			},
			a.UpdateDocumentAnnotationComment,
			coreapi.UpdateDocumentAnnotationCommentResponseObject.VisitUpdateDocumentAnnotationCommentResponse,
		)},
		{http.MethodDelete, "/api/v1/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteDocumentAnnotationCommentRequestObject {
				return coreapi.DeleteDocumentAnnotationCommentRequestObject{
					DocumentId: r.PathValue("documentId"),
					ThreadId:   r.PathValue("threadId"),
					CommentId:  r.PathValue("commentId"),
				}
			},
			a.DeleteDocumentAnnotationComment,
			coreapi.DeleteDocumentAnnotationCommentResponseObject.VisitDeleteDocumentAnnotationCommentResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/annotation-threads/{threadId}/resolve", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ResolveDocumentAnnotationThreadRequestObject {
				return coreapi.ResolveDocumentAnnotationThreadRequestObject{DocumentId: r.PathValue("documentId"), ThreadId: r.PathValue("threadId")}
			},
			a.ResolveDocumentAnnotationThread,
			coreapi.ResolveDocumentAnnotationThreadResponseObject.VisitResolveDocumentAnnotationThreadResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/annotation-threads/{threadId}/reopen", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ReopenDocumentAnnotationThreadRequestObject {
				return coreapi.ReopenDocumentAnnotationThreadRequestObject{DocumentId: r.PathValue("documentId"), ThreadId: r.PathValue("threadId")}
			},
			a.ReopenDocumentAnnotationThread,
			coreapi.ReopenDocumentAnnotationThreadResponseObject.VisitReopenDocumentAnnotationThreadResponse,
		)},
		{http.MethodGet, "/api/v1/documents/{documentId}/annotation-mention-candidates", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListDocumentAnnotationMentionCandidatesRequestObject {
				return coreapi.ListDocumentAnnotationMentionCandidatesRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ListDocumentAnnotationMentionCandidates,
			coreapi.ListDocumentAnnotationMentionCandidatesResponseObject.VisitListDocumentAnnotationMentionCandidatesResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/annotations/inbox", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListProjectAnnotationInboxRequestObject {
				return coreapi.ListProjectAnnotationInboxRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListProjectAnnotationInbox,
			coreapi.ListProjectAnnotationInboxResponseObject.VisitListProjectAnnotationInboxResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/annotations/inbox/mark-read", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.MarkProjectAnnotationInboxReadRequestObject {
				return coreapi.MarkProjectAnnotationInboxReadRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.MarkProjectAnnotationInboxRead,
			coreapi.MarkProjectAnnotationInboxReadResponseObject.VisitMarkProjectAnnotationInboxReadResponse,
		)},

		// Transfer & Mermaid cache.
		{http.MethodPost, "/api/v1/documents/{documentId}/export", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.ExportDocumentRequestObject {
				return coreapi.ExportDocumentRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.ExportDocument,
			coreapi.ExportDocumentResponseObject.VisitExportDocumentResponse,
		)},
		{http.MethodPost, "/api/v1/documents/{documentId}/export-jobs", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateDocumentExportJobRequestObject {
				return coreapi.CreateDocumentExportJobRequestObject{DocumentId: r.PathValue("documentId")}
			},
			a.CreateDocumentExportJob,
			coreapi.CreateDocumentExportJobResponseObject.VisitCreateDocumentExportJobResponse,
		)},
		{http.MethodPost, "/api/v1/spaces/{spaceId}/export-jobs", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.CreateSpaceExportJobRequestObject {
				return coreapi.CreateSpaceExportJobRequestObject{SpaceId: r.PathValue("spaceId")}
			},
			a.CreateSpaceExportJob,
			coreapi.CreateSpaceExportJobResponseObject.VisitCreateSpaceExportJobResponse,
		)},
		{http.MethodGet, "/api/v1/projects/{projectId}/transfer-jobs", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.ListProjectTransferJobsRequestObject {
				return coreapi.ListProjectTransferJobsRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.ListProjectTransferJobs,
			coreapi.ListProjectTransferJobsResponseObject.VisitListProjectTransferJobsResponse,
		)},
		{http.MethodGet, "/api/v1/transfer-jobs/{jobId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetTransferJobRequestObject {
				return coreapi.GetTransferJobRequestObject{JobId: r.PathValue("jobId")}
			},
			a.GetTransferJob,
			coreapi.GetTransferJobResponseObject.VisitGetTransferJobResponse,
		)},
		{http.MethodDelete, "/api/v1/transfer-jobs/{jobId}", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.DeleteTransferJobRequestObject {
				return coreapi.DeleteTransferJobRequestObject{JobId: r.PathValue("jobId")}
			},
			a.DeleteTransferJob,
			coreapi.DeleteTransferJobResponseObject.VisitDeleteTransferJobResponse,
		)},
		{http.MethodPost, "/api/v1/transfer-jobs/{jobId}/cancel", bodyEmpty, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.CancelTransferJobRequestObject {
				return coreapi.CancelTransferJobRequestObject{JobId: r.PathValue("jobId")}
			},
			a.CancelTransferJob,
			coreapi.CancelTransferJobResponseObject.VisitCancelTransferJobResponse,
		)},
		{http.MethodGet, "/api/v1/transfer-jobs/{jobId}/artifact", bodyNone, 0, false, strictRouteHandler(
			func(r *http.Request) coreapi.GetTransferJobArtifactRequestObject {
				return coreapi.GetTransferJobArtifactRequestObject{JobId: r.PathValue("jobId")}
			},
			a.GetTransferJobArtifact,
			coreapi.GetTransferJobArtifactResponseObject.VisitGetTransferJobArtifactResponse,
		)},
		{http.MethodPost, "/api/v1/projects/{projectId}/mermaid-cache/missing", bodyJSON, defaultJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.FindMissingMermaidRendersRequestObject {
				return coreapi.FindMissingMermaidRendersRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.FindMissingMermaidRenders,
			coreapi.FindMissingMermaidRendersResponseObject.VisitFindMissingMermaidRendersResponse,
		)},
		{http.MethodPut, "/api/v1/projects/{projectId}/mermaid-cache", bodyJSON, mermaidJSONBodyLimit, false, strictRouteHandler(
			func(r *http.Request) coreapi.PutMermaidRenderCacheRequestObject {
				return coreapi.PutMermaidRenderCacheRequestObject{ProjectId: r.PathValue("projectId")}
			},
			a.PutMermaidRenderCache,
			coreapi.PutMermaidRenderCacheResponseObject.VisitPutMermaidRenderCacheResponse,
		)},
	}
}

func isCLIDownloadTraversal(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	escaped := r.URL.EscapedPath()
	const prefix = "/api/v1/cli/downloads/"
	if strings.HasPrefix(escaped, prefix) {
		rawTail := strings.TrimPrefix(escaped, prefix)
		lowerTail := strings.ToLower(rawTail)
		if rawTail == "" || rawTail == "." || lowerTail == "%2e" ||
			strings.Contains(rawTail, "/") || strings.Contains(rawTail, "..") ||
			strings.Contains(lowerTail, "%2f") || strings.Contains(lowerTail, "%5c") || strings.Contains(lowerTail, "%2e%2e") {
			return true
		}
	}
	if strings.HasPrefix(r.URL.Path, prefix) {
		decodedTail := strings.TrimPrefix(r.URL.Path, prefix)
		if decodedTail == "" || decodedTail == "." || strings.Contains(decodedTail, "/") || strings.Contains(decodedTail, "..") {
			return true
		}
	}
	return false
}

func isObservabilityOpsRoute(method, pattern string) bool {
	if strings.Contains(pattern, "/audit-logs") || strings.Contains(pattern, "/outbox-dlq") {
		return true
	}
	return method == http.MethodPost && strings.Contains(pattern, "/webhook-deliveries/") &&
		(strings.HasSuffix(pattern, "/replay") || strings.HasSuffix(pattern, "/bulk-replay"))
}

func wrapRouteSpec(spec routeSpec) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if isObservabilityOpsRoute(spec.method, spec.pattern) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
		}
		if spec.bodyMode == bodyRaw {
			if err := spec.handle(r.Context(), w, r, nil); err != nil {
				slog.Error("core project handler failed", "method", r.Method, "path", r.URL.Path, "error", err.Error())
				_ = problem("INTERNAL_ERROR").write(w)
			}
			return
		}
		wire := &projectWire{request: r}
		switch spec.bodyMode {
		case bodyEmpty:
			if n, _ := io.LimitReader(r.Body, 1).Read(make([]byte, 1)); n > 0 {
				_ = problem("MALFORMED_REQUEST").write(w)
				return
			}
		case bodyOptionalJSON:
			limit := spec.bodyLimit
			if limit == 0 {
				limit = defaultJSONBodyLimit
			}
			body, status := readOptionalJSONObject(w, r, limit)
			if status != readBodyOK {
				writeReadBodyProblem(w, status, false)
				return
			}
			wire.body = body
		case bodyJSON:
			limit := spec.bodyLimit
			if limit == 0 {
				limit = defaultJSONBodyLimit
			}
			body, status := readJSONObject(w, r, limit)
			if status != readBodyOK {
				writeReadBodyProblem(w, status, spec.drawing413)
				return
			}
			wire.body = body
		}
		ctx := context.WithValue(r.Context(), projectWireKey{}, wire)
		if err := spec.handle(ctx, w, r, wire); err != nil {
			slog.Error("core project handler failed", "method", r.Method, "path", r.URL.Path, "error", err.Error())
			_ = problem("INTERNAL_ERROR").write(w)
		}
	}
}

func newProjectRouteHandler(a *API, fallback http.Handler) http.Handler {
	mux := http.NewServeMux()
	for _, spec := range a.projectRouteSpecs() {
		mux.HandleFunc(spec.method+" "+spec.pattern, wrapRouteSpec(spec))
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isCLIDownloadTraversal(r) {
			_ = problem("NOT_FOUND").write(w)
			return
		}
		if r.URL.Path != path.Clean(r.URL.Path) {
			fallback.ServeHTTP(w, r)
			return
		}
		_, pattern := mux.Handler(r)
		if pattern == "" {
			fallback.ServeHTTP(w, r)
			return
		}
		mux.ServeHTTP(w, r)
	})
}
