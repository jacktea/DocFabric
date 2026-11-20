// Package core is the Knowledge Core module boundary of the Go modular
// monolith (ADR-002). P1-T001 implements four Project operations with real
// identity and PostgreSQL state. P1-T010 adds effective permissions and direct
// grant management. P1-T002 adds the Space lifecycle (list/create/read/rename
// and explicit Project/Space archive). P1-T003 adds Collection structure
// operations and Document membership read/replace. P1-T009 adds product
// versions with the default initial value rule. P1-T004 implements Document
// creation and management lists. P1-T005 adds conditional WorkingCopy reads
// and full replacement saves. P1-T006 implements exact immutable Revisions and
// editorial decisions. P1-T007 adds Project-owned Assets with append-only
// immutable versions in S3-compatible storage; every declared operation has a
// PostgreSQL implementation.
package core

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

// ErrNotImplemented marks an operation that no business implementation owns
// yet. The HTTP layer maps it to 501; it is never a business response.
var ErrNotImplemented = errors.New("core business operation not implemented")

// SearchClient is the search engine interface (P4-T003 admin query, P4-T005
// reader query). Both methods hit physically isolated indexes; no shared
// query path exists.
type SearchClient interface {
	SearchAdmin(ctx context.Context, params search.SearchQueryParams) (*search.AdminSearchResult, error)
	SearchReader(ctx context.Context, params search.SearchQueryParams) (*search.ReaderSearchResult, error)
}

// API adapts the generated Core strict server interface to the Knowledge
// Core module. PostgreSQL owns identity, project and durable protocol state;
// the object store owns immutable Asset version bytes only.
type API struct {
	inlineDocumentLinks bool
	// crossSiteDocumentLinks is the authorized KDoc V2 write switch (P3-T019 /
	// ADR-049). Reading V2 always works; only writing requires this flag, and
	// only an isolated acceptance environment enables it.
	crossSiteDocumentLinks bool
	db                     *pgxpool.Pool
	storage                ObjectStore
	search                 SearchClient
	// metrics records raw search detail for the two query surfaces
	// (P4-T006/ADR-031). It is best-effort: a failed insert never changes a
	// search response, and a nil writer (skeleton without a pool) records
	// nothing.
	metrics search.MetricWriter
	// events records P8-T004 reader page views and helpful votes (ADR-047).
	// A nil writer (skeleton without a pool) answers the analytics operations
	// honestly instead of fabricating a write.
	events analytics.Writer
	// identity holds the OIDC client-secret encryption key and browser-session
	// policy (P7-T003/ADR-040). The zero value keeps provider configuration
	// unavailable rather than falling back to plaintext.
	identity IdentityConfig
	// navigationClient fetches the verified target page from its registered
	// entrypoint during cross-site arrival (P3-T018). The zero value falls back
	// to a bounded default client.
	navigationClient *http.Client
	// renderer configures default SiteRuntime provisioning and internal runtime
	// resolution/invalidation authentication (P3-T020/ADR-053).
	renderer           RendererConfig
	rendererHTTPClient *http.Client
}

// RendererConfig configures default managed SiteRuntime provisioning and the
// shared secret for internal renderer resolution and invalidation callbacks
// (P3-T020/ADR-053).
type RendererConfig struct {
	PublicURL     string
	InternalURL   string
	RoutingMode   string
	Secret        string
	AllowLoopback bool
}

// WithRenderer attaches the multi-site renderer bootstrap and internal token
// policy. RoutingMode defaults to "path".
func (a *API) WithRenderer(cfg RendererConfig) *API {
	if cfg.RoutingMode == "" {
		cfg.RoutingMode = "path"
	}
	a.renderer = cfg
	return a
}

// WithRendererHTTPClient overrides the HTTP client used for outbound health
// probes, HTTP domain challenges and internal invalidation pushes (testing
// only). Production callers keep the default SSRF-safe client.
func (a *API) WithRendererHTTPClient(client *http.Client) *API {
	a.rendererHTTPClient = client
	return a
}

// IdentityConfig is the server-only identity integration policy. SecretKey is
// a 32-byte AES-256-GCM key; it never leaves the process.
type IdentityConfig struct {
	SecretKey    []byte
	SessionTTL   time.Duration
	CookieSecure bool
	HTTPTimeout  time.Duration
	// ConsoleOrigins is the exact Origin allowlist for cookie-authenticated
	// unsafe requests and password login (ADR-043/P3-T028). Same-host origins
	// are always accepted (embedded /admin console); the allowlist covers
	// externally hosted consoles such as the Vite dev server.
	ConsoleOrigins []string
}

const (
	defaultSessionTTL  = 8 * time.Hour
	defaultOIDCTimeout = 10 * time.Second
)

// WithIdentity attaches the OIDC identity policy. Missing optional durations
// fall back to documented defaults; CookieSecure defaults to true.
func (a *API) WithIdentity(cfg IdentityConfig) *API {
	if cfg.SessionTTL <= 0 {
		cfg.SessionTTL = defaultSessionTTL
	}
	if cfg.HTTPTimeout <= 0 {
		cfg.HTTPTimeout = defaultOIDCTimeout
	}
	a.identity = cfg
	return a
}

// WithNavigationHTTPClient replaces the managed-entry upstream client
// (P3-T018). Tests use a loopback renderer; the running server keeps the
// bounded default.
func (a *API) WithNavigationHTTPClient(client *http.Client) *API {
	a.navigationClient = client
	return a
}

// New uses the supplied real pool. With no pool it retains the P0 skeleton
// behavior for compatibility probes; the running server always supplies a pool.
// Without an object store, Asset byte operations answer 503.
func New(pools ...*pgxpool.Pool) *API {
	api := &API{}
	if len(pools) > 0 {
		api.db = pools[0]
		api.metrics = search.NewPostgresMetricWriter(pools[0])
		api.events = analytics.NewPostgresWriter(pools[0])
	}
	return api
}

// NewWithStorage is the running server's constructor: real pool plus the
// configured S3-compatible object store.
func NewWithStorage(pool *pgxpool.Pool, store ObjectStore) *API {
	return &API{
		db:      pool,
		storage: store,
		metrics: search.NewPostgresMetricWriter(pool),
		events:  analytics.NewPostgresWriter(pool),
	}
}

// NewWithStorageAndSearch constructs the API with both storage and search engine clients.
func NewWithStorageAndSearch(pool *pgxpool.Pool, store ObjectStore, searchClient SearchClient) *API {
	return &API{
		db:      pool,
		storage: store,
		search:  searchClient,
		metrics: search.NewPostgresMetricWriter(pool),
		events:  analytics.NewPostgresWriter(pool),
	}
}

// WithInlineDocumentLinks configures write admission before the API serves requests.
func (a *API) WithInlineDocumentLinks(enabled bool) *API {
	a.inlineDocumentLinks = enabled
	return a
}

// WithCrossSiteDocumentLinks enables the KDoc V2 write switch (P3-T019). The
// zero value keeps every V2 body ingress rejected; strict readers accept V2
// regardless so a stopped-write deployment can still read written content.
func (a *API) WithCrossSiteDocumentLinks(enabled bool) *API {
	a.crossSiteDocumentLinks = enabled
	return a
}

// WithSearch attaches a search engine client to the API.
func (a *API) WithSearch(searchClient SearchClient) *API {
	a.search = searchClient
	return a
}

// Alignment with the generated strict interface is a compile-time contract:
// adding an OpenAPI operation without a handler here fails the build.
var _ coreapi.StrictServerInterface = (*API)(nil)

func (a *API) ListAssets(ctx context.Context, r coreapi.ListAssetsRequestObject) (coreapi.ListAssetsResponseObject, error) {
	return a.projectOperation(ctx, "asset-list", r.ProjectId, r)
}

func (a *API) QueryAssets(ctx context.Context, r coreapi.QueryAssetsRequestObject) (coreapi.QueryAssetsResponseObject, error) {
	return a.projectOperation(ctx, "asset-query", r.ProjectId, r)
}

func (a *API) CreateAsset(ctx context.Context, r coreapi.CreateAssetRequestObject) (coreapi.CreateAssetResponseObject, error) {
	return a.projectOperation(ctx, "asset-create", r.ProjectId, r)
}

func (a *API) GetAsset(ctx context.Context, r coreapi.GetAssetRequestObject) (coreapi.GetAssetResponseObject, error) {
	return a.projectOperation(ctx, "asset-get", r.AssetId, r)
}

func (a *API) UpdateAsset(ctx context.Context, r coreapi.UpdateAssetRequestObject) (coreapi.UpdateAssetResponseObject, error) {
	return a.projectOperation(ctx, "asset-update", r.AssetId, r)
}

func (a *API) ListAssetVersions(ctx context.Context, r coreapi.ListAssetVersionsRequestObject) (coreapi.ListAssetVersionsResponseObject, error) {
	return a.projectOperation(ctx, "asset-version-list", r.AssetId, r)
}

func (a *API) ReplaceAsset(ctx context.Context, r coreapi.ReplaceAssetRequestObject) (coreapi.ReplaceAssetResponseObject, error) {
	return a.projectOperation(ctx, "asset-replace", r.AssetId, r)
}

func (a *API) GetAssetVersion(ctx context.Context, r coreapi.GetAssetVersionRequestObject) (coreapi.GetAssetVersionResponseObject, error) {
	return a.projectOperation(ctx, "asset-version-get", r.AssetId, r)
}

func (a *API) GetAssetVersionPreview(ctx context.Context, r coreapi.GetAssetVersionPreviewRequestObject) (coreapi.GetAssetVersionPreviewResponseObject, error) {
	return a.projectOperation(ctx, "asset-version-preview", r.AssetId, r)
}

func (a *API) GetAssetVersionContent(ctx context.Context, r coreapi.GetAssetVersionContentRequestObject) (coreapi.GetAssetVersionContentResponseObject, error) {
	return a.projectOperation(ctx, "asset-version-content", r.AssetId, r)
}

func (a *API) ListAssetFolders(ctx context.Context, r coreapi.ListAssetFoldersRequestObject) (coreapi.ListAssetFoldersResponseObject, error) {
	return a.projectOperation(ctx, "asset-folder-list", r.ProjectId, r)
}

func (a *API) CreateAssetFolder(ctx context.Context, r coreapi.CreateAssetFolderRequestObject) (coreapi.CreateAssetFolderResponseObject, error) {
	return a.projectOperation(ctx, "asset-folder-create", r.ProjectId, r)
}

func (a *API) GetAssetFolder(ctx context.Context, r coreapi.GetAssetFolderRequestObject) (coreapi.GetAssetFolderResponseObject, error) {
	return a.projectOperation(ctx, "asset-folder-get", r.FolderId, r)
}

func (a *API) RenameAssetFolder(ctx context.Context, r coreapi.RenameAssetFolderRequestObject) (coreapi.RenameAssetFolderResponseObject, error) {
	return a.projectOperation(ctx, "asset-folder-update", r.FolderId, r)
}

func (a *API) DeleteAssetFolder(ctx context.Context, r coreapi.DeleteAssetFolderRequestObject) (coreapi.DeleteAssetFolderResponseObject, error) {
	return a.projectOperation(ctx, "asset-folder-delete", r.FolderId, r)
}

func (a *API) MoveAssets(ctx context.Context, r coreapi.MoveAssetsRequestObject) (coreapi.MoveAssetsResponseObject, error) {
	return a.projectOperation(ctx, "asset-move", r.ProjectId, r)
}

func (a *API) ListApiDefinitions(ctx context.Context, r coreapi.ListApiDefinitionsRequestObject) (coreapi.ListApiDefinitionsResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-list", r.ProjectId, r)
}

func (a *API) CreateApiDefinition(ctx context.Context, r coreapi.CreateApiDefinitionRequestObject) (coreapi.CreateApiDefinitionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-create", r.ProjectId, r)
}

func (a *API) GetApiDefinition(ctx context.Context, r coreapi.GetApiDefinitionRequestObject) (coreapi.GetApiDefinitionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-get", r.ApiDefinitionId, r)
}

func (a *API) UpdateApiDefinition(ctx context.Context, r coreapi.UpdateApiDefinitionRequestObject) (coreapi.UpdateApiDefinitionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-update", r.ApiDefinitionId, r)
}

func (a *API) ArchiveApiDefinition(ctx context.Context, r coreapi.ArchiveApiDefinitionRequestObject) (coreapi.ArchiveApiDefinitionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-archive", r.ApiDefinitionId, r)
}

func (a *API) DeleteApiDefinition(ctx context.Context, r coreapi.DeleteApiDefinitionRequestObject) (coreapi.DeleteApiDefinitionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-delete", r.ApiDefinitionId, r)
}

func (a *API) ListApiDefinitionRevisions(ctx context.Context, r coreapi.ListApiDefinitionRevisionsRequestObject) (coreapi.ListApiDefinitionRevisionsResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-revision-list", r.ApiDefinitionId, r)
}

func (a *API) GetApiDefinitionRevision(ctx context.Context, r coreapi.GetApiDefinitionRevisionRequestObject) (coreapi.GetApiDefinitionRevisionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-revision-get", r.ApiDefinitionId, r.Revision)
}

func (a *API) GetApiDefinitionContract(ctx context.Context, r coreapi.GetApiDefinitionContractRequestObject) (coreapi.GetApiDefinitionContractResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-revision-contract", r.ApiDefinitionId, r.Revision)
}

func (a *API) PreflightApiDefinitionRevision(ctx context.Context, r coreapi.PreflightApiDefinitionRevisionRequestObject) (coreapi.PreflightApiDefinitionRevisionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-revision-preflight", r.ApiDefinitionId, r)
}

func (a *API) ImportApiDefinitionRevision(ctx context.Context, r coreapi.ImportApiDefinitionRevisionRequestObject) (coreapi.ImportApiDefinitionRevisionResponseObject, error) {
	return a.projectOperation(ctx, "api-definition-revision-import", r.ApiDefinitionId, r)
}

func (a *API) GetDocument(ctx context.Context, r coreapi.GetDocumentRequestObject) (coreapi.GetDocumentResponseObject, error) {
	return a.projectOperation(ctx, "document-get", r.DocumentId, r)
}

func (a *API) UpdateDocument(ctx context.Context, r coreapi.UpdateDocumentRequestObject) (coreapi.UpdateDocumentResponseObject, error) {
	return a.projectOperation(ctx, "document-update", r.DocumentId, r)
}

func (a *API) GetDocumentGovernance(ctx context.Context, r coreapi.GetDocumentGovernanceRequestObject) (coreapi.GetDocumentGovernanceResponseObject, error) {
	return a.projectOperation(ctx, "document-governance-get", r.DocumentId, r)
}

func (a *API) ListProjectGovernance(ctx context.Context, r coreapi.ListProjectGovernanceRequestObject) (coreapi.ListProjectGovernanceResponseObject, error) {
	return a.projectOperation(ctx, "project-governance-list", r.ProjectId, r)
}

func (a *API) UpdateDocumentGovernance(ctx context.Context, r coreapi.UpdateDocumentGovernanceRequestObject) (coreapi.UpdateDocumentGovernanceResponseObject, error) {
	return a.projectOperation(ctx, "document-governance-update", r.DocumentId, r)
}

func (a *API) GetDocumentHealth(ctx context.Context, r coreapi.GetDocumentHealthRequestObject) (coreapi.GetDocumentHealthResponseObject, error) {
	return a.projectOperation(ctx, "document-health-get", r.DocumentId, r)
}

func (a *API) GetPublicationHealth(ctx context.Context, r coreapi.GetPublicationHealthRequestObject) (coreapi.GetPublicationHealthResponseObject, error) {
	return a.projectOperation(ctx, "publication-health-get", r.SiteId, r)
}

func (a *API) ListCollections(ctx context.Context, r coreapi.ListCollectionsRequestObject) (coreapi.ListCollectionsResponseObject, error) {
	return a.projectOperation(ctx, "collection-list", r.SpaceId, r)
}

func (a *API) CreateCollection(ctx context.Context, r coreapi.CreateCollectionRequestObject) (coreapi.CreateCollectionResponseObject, error) {
	return a.projectOperation(ctx, "collection-create", r.SpaceId, r)
}

func (a *API) GetCollection(ctx context.Context, r coreapi.GetCollectionRequestObject) (coreapi.GetCollectionResponseObject, error) {
	return a.projectOperation(ctx, "collection-get", r.CollectionId, r)
}

func (a *API) UpdateCollection(ctx context.Context, r coreapi.UpdateCollectionRequestObject) (coreapi.UpdateCollectionResponseObject, error) {
	return a.projectOperation(ctx, "collection-update", r.CollectionId, r)
}

func (a *API) ListProjectVersions(ctx context.Context, r coreapi.ListProjectVersionsRequestObject) (coreapi.ListProjectVersionsResponseObject, error) {
	return a.projectOperation(ctx, "version-list", r.ProjectId, r)
}

func (a *API) CreateProjectVersion(ctx context.Context, r coreapi.CreateProjectVersionRequestObject) (coreapi.CreateProjectVersionResponseObject, error) {
	return a.projectOperation(ctx, "version-create", r.ProjectId, r)
}

func (a *API) GetProjectVersion(ctx context.Context, r coreapi.GetProjectVersionRequestObject) (coreapi.GetProjectVersionResponseObject, error) {
	return a.projectOperation(ctx, "version-get", r.VersionId, r)
}

func (a *API) UpdateProjectVersion(ctx context.Context, r coreapi.UpdateProjectVersionRequestObject) (coreapi.UpdateProjectVersionResponseObject, error) {
	return a.projectOperation(ctx, "version-update", r.VersionId, r)
}

func (a *API) GetWorkingCopy(ctx context.Context, r coreapi.GetWorkingCopyRequestObject) (coreapi.GetWorkingCopyResponseObject, error) {
	return a.projectOperation(ctx, "draft-get", r.DocumentId, r)
}

func (a *API) SaveWorkingCopy(ctx context.Context, r coreapi.SaveWorkingCopyRequestObject) (coreapi.SaveWorkingCopyResponseObject, error) {
	return a.projectOperation(ctx, "draft-save", r.DocumentId, r)
}

func (a *API) ListRevisions(ctx context.Context, r coreapi.ListRevisionsRequestObject) (coreapi.ListRevisionsResponseObject, error) {
	return a.projectOperation(ctx, "revision-list", r.DocumentId, r)
}

func (a *API) CreateRevision(ctx context.Context, r coreapi.CreateRevisionRequestObject) (coreapi.CreateRevisionResponseObject, error) {
	return a.projectOperation(ctx, "revision-create", r.DocumentId, r)
}

func (a *API) GetEditorial(ctx context.Context, r coreapi.GetEditorialRequestObject) (coreapi.GetEditorialResponseObject, error) {
	return a.projectOperation(ctx, "editorial-get", r.DocumentId, r)
}
func (a *API) ApplyEditorialAction(ctx context.Context, r coreapi.ApplyEditorialActionRequestObject) (coreapi.ApplyEditorialActionResponseObject, error) {
	return a.projectOperation(ctx, "editorial-action", r.DocumentId, r)
}

func (a *API) ListProjects(ctx context.Context, r coreapi.ListProjectsRequestObject) (coreapi.ListProjectsResponseObject, error) {
	return a.projectOperation(ctx, "list", "", r)
}

func (a *API) CreateProject(ctx context.Context, r coreapi.CreateProjectRequestObject) (coreapi.CreateProjectResponseObject, error) {
	return a.projectOperation(ctx, "create", "", r)
}

func (a *API) GetProject(ctx context.Context, r coreapi.GetProjectRequestObject) (coreapi.GetProjectResponseObject, error) {
	return a.projectOperation(ctx, "get", r.ProjectId, r)
}

func (a *API) UpdateProject(ctx context.Context, r coreapi.UpdateProjectRequestObject) (coreapi.UpdateProjectResponseObject, error) {
	return a.projectOperation(ctx, "update", r.ProjectId, r)
}

func (a *API) ListProjectDocuments(ctx context.Context, r coreapi.ListProjectDocumentsRequestObject) (coreapi.ListProjectDocumentsResponseObject, error) {
	return a.projectOperation(ctx, "project-document-list", r.ProjectId, r)
}

func (a *API) ListCrossSiteDocumentTargets(ctx context.Context, r coreapi.ListCrossSiteDocumentTargetsRequestObject) (coreapi.ListCrossSiteDocumentTargetsResponseObject, error) {
	return a.projectOperation(ctx, "cross-site-document-targets", r.ProjectId, r)
}

func (a *API) ListSpaces(ctx context.Context, r coreapi.ListSpacesRequestObject) (coreapi.ListSpacesResponseObject, error) {
	return a.projectOperation(ctx, "space-list", r.ProjectId, r)
}

func (a *API) CreateSpace(ctx context.Context, r coreapi.CreateSpaceRequestObject) (coreapi.CreateSpaceResponseObject, error) {
	return a.projectOperation(ctx, "space-create", r.ProjectId, r)
}

func (a *API) GetSpace(ctx context.Context, r coreapi.GetSpaceRequestObject) (coreapi.GetSpaceResponseObject, error) {
	return a.projectOperation(ctx, "space-get", r.SpaceId, r)
}

func (a *API) UpdateSpace(ctx context.Context, r coreapi.UpdateSpaceRequestObject) (coreapi.UpdateSpaceResponseObject, error) {
	return a.projectOperation(ctx, "space-update", r.SpaceId, r)
}

func (a *API) ArchiveSpace(ctx context.Context, r coreapi.ArchiveSpaceRequestObject) (coreapi.ArchiveSpaceResponseObject, error) {
	return a.projectOperation(ctx, "space-archive", r.SpaceId, r)
}

func (a *API) ArchiveProject(ctx context.Context, r coreapi.ArchiveProjectRequestObject) (coreapi.ArchiveProjectResponseObject, error) {
	return a.projectOperation(ctx, "project-archive", r.ProjectId, r)
}

func (a *API) ListSpaceDocuments(ctx context.Context, r coreapi.ListSpaceDocumentsRequestObject) (coreapi.ListSpaceDocumentsResponseObject, error) {
	return a.projectOperation(ctx, "space-document-list", r.SpaceId, r)
}

func (a *API) CreateDocument(ctx context.Context, r coreapi.CreateDocumentRequestObject) (coreapi.CreateDocumentResponseObject, error) {
	return a.projectOperation(ctx, "document-create", r.SpaceId, r)
}

func (a *API) ListSnippets(ctx context.Context, r coreapi.ListSnippetsRequestObject) (coreapi.ListSnippetsResponseObject, error) {
	return a.projectOperation(ctx, "snippet-list", r.ProjectId, r)
}

func (a *API) CreateSnippet(ctx context.Context, r coreapi.CreateSnippetRequestObject) (coreapi.CreateSnippetResponseObject, error) {
	return a.projectOperation(ctx, "snippet-create", r.ProjectId, r)
}

func (a *API) GetSnippet(ctx context.Context, r coreapi.GetSnippetRequestObject) (coreapi.GetSnippetResponseObject, error) {
	return a.projectOperation(ctx, "snippet-get", r.SnippetId, r)
}

func (a *API) GetSnippetDraft(ctx context.Context, r coreapi.GetSnippetDraftRequestObject) (coreapi.GetSnippetDraftResponseObject, error) {
	return a.projectOperation(ctx, "snippet-draft", r.SnippetId, r)
}

func (a *API) SaveSnippetDraft(ctx context.Context, r coreapi.SaveSnippetDraftRequestObject) (coreapi.SaveSnippetDraftResponseObject, error) {
	return a.projectOperation(ctx, "snippet-save", r.SnippetId, r)
}

func (a *API) ListSnippetRevisions(ctx context.Context, r coreapi.ListSnippetRevisionsRequestObject) (coreapi.ListSnippetRevisionsResponseObject, error) {
	return a.projectOperation(ctx, "snippet-revisions", r.SnippetId, r)
}

func (a *API) CreateSnippetRevision(ctx context.Context, r coreapi.CreateSnippetRevisionRequestObject) (coreapi.CreateSnippetRevisionResponseObject, error) {
	return a.projectOperation(ctx, "snippet-freeze", r.SnippetId, r)
}

func (a *API) ApproveSnippetRevision(ctx context.Context, r coreapi.ApproveSnippetRevisionRequestObject) (coreapi.ApproveSnippetRevisionResponseObject, error) {
	return a.projectOperation(ctx, "snippet-approve", r.SnippetId, r.Revision)
}

func (a *API) ArchiveSnippet(ctx context.Context, r coreapi.ArchiveSnippetRequestObject) (coreapi.ArchiveSnippetResponseObject, error) {
	return a.projectOperation(ctx, "snippet-archive", r.SnippetId, r)
}

func (a *API) ListSnippetReferences(ctx context.Context, r coreapi.ListSnippetReferencesRequestObject) (coreapi.ListSnippetReferencesResponseObject, error) {
	return a.projectOperation(ctx, "snippet-references", r.SnippetId, r)
}

func (a *API) ListSites(ctx context.Context, r coreapi.ListSitesRequestObject) (coreapi.ListSitesResponseObject, error) {
	return a.projectOperation(ctx, "site-list", r.ProjectId, r)
}

func (a *API) CreateSite(ctx context.Context, r coreapi.CreateSiteRequestObject) (coreapi.CreateSiteResponseObject, error) {
	return a.projectOperation(ctx, "site-create", r.ProjectId, r)
}

func (a *API) GetSite(ctx context.Context, r coreapi.GetSiteRequestObject) (coreapi.GetSiteResponseObject, error) {
	return a.projectOperation(ctx, "site-get", r.SiteId, r)
}

func (a *API) SaveSiteDraft(ctx context.Context, r coreapi.SaveSiteDraftRequestObject) (coreapi.SaveSiteDraftResponseObject, error) {
	return a.projectOperation(ctx, "site-save", r.SiteId, r)
}

func (a *API) UpdateSite(ctx context.Context, r coreapi.UpdateSiteRequestObject) (coreapi.UpdateSiteResponseObject, error) {
	return a.projectOperation(ctx, "site-update", r.SiteId, r)
}

func (a *API) GetSitePins(ctx context.Context, r coreapi.GetSitePinsRequestObject) (coreapi.GetSitePinsResponseObject, error) {
	return a.projectOperation(ctx, "site-pins-get", r.ProjectId, r)
}

func (a *API) ReplaceSitePins(ctx context.Context, r coreapi.ReplaceSitePinsRequestObject) (coreapi.ReplaceSitePinsResponseObject, error) {
	return a.projectOperation(ctx, "site-pins-replace", r.ProjectId, r)
}

func (a *API) GetSiteSources(ctx context.Context, r coreapi.GetSiteSourcesRequestObject) (coreapi.GetSiteSourcesResponseObject, error) {
	return a.projectOperation(ctx, "site-sources-get", r.SiteId, r)
}

func (a *API) GetSiteAudienceRisk(ctx context.Context, r coreapi.GetSiteAudienceRiskRequestObject) (coreapi.GetSiteAudienceRiskResponseObject, error) {
	return a.projectOperation(ctx, "site-audience-risk-get", r.SiteId, r)
}

func (a *API) ConfirmSiteAudienceRisk(ctx context.Context, r coreapi.ConfirmSiteAudienceRiskRequestObject) (coreapi.ConfirmSiteAudienceRiskResponseObject, error) {
	return a.projectOperation(ctx, "site-audience-confirm", r.SiteId, r)
}

func (a *API) ReplaceSiteSources(ctx context.Context, r coreapi.ReplaceSiteSourcesRequestObject) (coreapi.ReplaceSiteSourcesResponseObject, error) {
	return a.projectOperation(ctx, "site-sources-replace", r.SiteId, r)
}

func (a *API) ResolveSiteSources(ctx context.Context, r coreapi.ResolveSiteSourcesRequestObject) (coreapi.ResolveSiteSourcesResponseObject, error) {
	return a.projectOperation(ctx, "site-sources-resolve", r.SiteId, r)
}

func (a *API) GetSiteNavigation(ctx context.Context, r coreapi.GetSiteNavigationRequestObject) (coreapi.GetSiteNavigationResponseObject, error) {
	return a.projectOperation(ctx, "site-navigation-get", r.SiteId, r)
}

func (a *API) ReplaceSiteNavigation(ctx context.Context, r coreapi.ReplaceSiteNavigationRequestObject) (coreapi.ReplaceSiteNavigationResponseObject, error) {
	return a.projectOperation(ctx, "site-navigation-replace", r.SiteId, r)
}

func (a *API) ResolveSiteNavigation(ctx context.Context, r coreapi.ResolveSiteNavigationRequestObject) (coreapi.ResolveSiteNavigationResponseObject, error) {
	return a.projectOperation(ctx, "site-navigation-resolve", r.SiteId, r)
}

func (a *API) GetSiteTheme(ctx context.Context, r coreapi.GetSiteThemeRequestObject) (coreapi.GetSiteThemeResponseObject, error) {
	return a.projectOperation(ctx, "site-theme-get", r.SiteId, r)
}

func (a *API) ReplaceSiteTheme(ctx context.Context, r coreapi.ReplaceSiteThemeRequestObject) (coreapi.ReplaceSiteThemeResponseObject, error) {
	return a.projectOperation(ctx, "site-theme-replace", r.SiteId, r)
}

func (a *API) ResolveSiteTheme(ctx context.Context, r coreapi.ResolveSiteThemeRequestObject) (coreapi.ResolveSiteThemeResponseObject, error) {
	return a.projectOperation(ctx, "site-theme-resolve", r.SiteId, r)
}

func (a *API) ListSitePublications(ctx context.Context, r coreapi.ListSitePublicationsRequestObject) (coreapi.ListSitePublicationsResponseObject, error) {
	return a.projectOperation(ctx, "publication-list", r.SiteId, r)
}

func (a *API) CreateSitePublication(ctx context.Context, r coreapi.CreateSitePublicationRequestObject) (coreapi.CreateSitePublicationResponseObject, error) {
	return a.projectOperation(ctx, "publication-snapshot-create", r.SiteId, r)
}

func (a *API) GetSitePublication(ctx context.Context, r coreapi.GetSitePublicationRequestObject) (coreapi.GetSitePublicationResponseObject, error) {
	return a.projectOperation(ctx, "publication-get", r.SiteId, r.PublicationId)
}

func (a *API) GetSiteActivationComparison(ctx context.Context, r coreapi.GetSiteActivationComparisonRequestObject) (coreapi.GetSiteActivationComparisonResponseObject, error) {
	return a.projectOperation(ctx, "publication-activation-compare", r.SiteId, r.BuildId)
}
func (a *API) ActivateSitePublication(ctx context.Context, r coreapi.ActivateSitePublicationRequestObject) (coreapi.ActivateSitePublicationResponseObject, error) {
	return a.projectOperation(ctx, "publication-activate", r.SiteId, r.BuildId)
}
func (a *API) CreateSiteActivationBuild(ctx context.Context, r coreapi.CreateSiteActivationBuildRequestObject) (coreapi.CreateSiteActivationBuildResponseObject, error) {
	return a.projectOperation(ctx, "publication-activation-build", r.SiteId, r.PublicationId)
}
func (a *API) ResolveSiteThemeV2(ctx context.Context, r coreapi.ResolveSiteThemeV2RequestObject) (coreapi.ResolveSiteThemeV2ResponseObject, error) {
	return a.projectOperation(ctx, "site-theme-resolve-v2", r.SiteId, r)
}

func (a *API) ListSitePublicationHistory(ctx context.Context, r coreapi.ListSitePublicationHistoryRequestObject) (coreapi.ListSitePublicationHistoryResponseObject, error) {
	return a.projectOperation(ctx, "publication-history", r.SiteId, r.Params)
}
func (a *API) GetSiteRollbackComparison(ctx context.Context, r coreapi.GetSiteRollbackComparisonRequestObject) (coreapi.GetSiteRollbackComparisonResponseObject, error) {
	return a.projectOperation(ctx, "publication-rollback-compare", r.SiteId, r.BuildId)
}
func (a *API) RollbackSitePublication(ctx context.Context, r coreapi.RollbackSitePublicationRequestObject) (coreapi.RollbackSitePublicationResponseObject, error) {
	return a.projectOperation(ctx, "publication-rollback", r.SiteId, r.BuildId)
}

func (a *API) SearchProject(ctx context.Context, r coreapi.SearchProjectRequestObject) (coreapi.SearchProjectResponseObject, error) {
	return a.searchProject(ctx, r)
}

func (a *API) ListOrganizationSiteRuntimes(ctx context.Context, r coreapi.ListOrganizationSiteRuntimesRequestObject) (coreapi.ListOrganizationSiteRuntimesResponseObject, error) {
	return a.projectOperation(ctx, "site-runtime-list", r.OrganizationId, r)
}

func (a *API) CreateOrganizationSiteRuntime(ctx context.Context, r coreapi.CreateOrganizationSiteRuntimeRequestObject) (coreapi.CreateOrganizationSiteRuntimeResponseObject, error) {
	return a.projectOperation(ctx, "site-runtime-create", r.OrganizationId, r)
}

func (a *API) GetOrganizationSiteRuntime(ctx context.Context, r coreapi.GetOrganizationSiteRuntimeRequestObject) (coreapi.GetOrganizationSiteRuntimeResponseObject, error) {
	return a.projectOperation(ctx, "site-runtime-get", r.OrganizationId, r)
}

func (a *API) UpdateOrganizationSiteRuntime(ctx context.Context, r coreapi.UpdateOrganizationSiteRuntimeRequestObject) (coreapi.UpdateOrganizationSiteRuntimeResponseObject, error) {
	return a.projectOperation(ctx, "site-runtime-update", r.OrganizationId, r)
}

func (a *API) CheckOrganizationSiteRuntimeHealth(ctx context.Context, r coreapi.CheckOrganizationSiteRuntimeHealthRequestObject) (coreapi.CheckOrganizationSiteRuntimeHealthResponseObject, error) {
	return a.checkOrganizationSiteRuntimeHealth(ctx, r)
}

func (a *API) ListSiteEntrypoints(ctx context.Context, r coreapi.ListSiteEntrypointsRequestObject) (coreapi.ListSiteEntrypointsResponseObject, error) {
	return a.projectOperation(ctx, "site-entrypoint-list", r.SiteId, r)
}

func (a *API) CreateSiteEntrypoint(ctx context.Context, r coreapi.CreateSiteEntrypointRequestObject) (coreapi.CreateSiteEntrypointResponseObject, error) {
	return a.projectOperation(ctx, "site-entrypoint-create", r.SiteId, r)
}

func (a *API) VerifySiteEntrypoint(ctx context.Context, r coreapi.VerifySiteEntrypointRequestObject) (coreapi.VerifySiteEntrypointResponseObject, error) {
	return a.verifySiteEntrypoint(ctx, r)
}

func (a *API) SetSitePrimaryEntrypoint(ctx context.Context, r coreapi.SetSitePrimaryEntrypointRequestObject) (coreapi.SetSitePrimaryEntrypointResponseObject, error) {
	return a.projectOperation(ctx, "site-entrypoint-set-primary", r.SiteId, r)
}

func (a *API) RevokeSiteEntrypoint(ctx context.Context, r coreapi.RevokeSiteEntrypointRequestObject) (coreapi.RevokeSiteEntrypointResponseObject, error) {
	return a.projectOperation(ctx, "site-entrypoint-revoke", r.SiteId, r)
}

func (a *API) RestoreSiteEntrypoint(ctx context.Context, r coreapi.RestoreSiteEntrypointRequestObject) (coreapi.RestoreSiteEntrypointResponseObject, error) {
	return a.projectOperation(ctx, "site-entrypoint-restore", r.SiteId, r)
}

func (a *API) ReleaseSiteEntrypoint(ctx context.Context, r coreapi.ReleaseSiteEntrypointRequestObject) (coreapi.ReleaseSiteEntrypointResponseObject, error) {
	return a.projectOperation(ctx, "site-entrypoint-release", r.SiteId, r)
}

func (a *API) UpdateSiteSlug(ctx context.Context, r coreapi.UpdateSiteSlugRequestObject) (coreapi.UpdateSiteSlugResponseObject, error) {
	return a.projectOperation(ctx, "site-slug-update", r.SiteId, r)
}

func (a *API) SetSiteDefaultRuntime(ctx context.Context, r coreapi.SetSiteDefaultRuntimeRequestObject) (coreapi.SetSiteDefaultRuntimeResponseObject, error) {
	return a.projectOperation(ctx, "site-default-runtime-set", r.SiteId, r)
}

func (a *API) ResolveRuntimeEntrypoint(ctx context.Context, r coreapi.ResolveRuntimeEntrypointRequestObject) (coreapi.ResolveRuntimeEntrypointResponseObject, error) {
	return a.resolveRuntimeEntrypoint(ctx, r)
}
