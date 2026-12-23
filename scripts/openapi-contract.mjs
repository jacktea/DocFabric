// P0-T009 offline contract validation. No HTTP service, ACL or workflow implementation.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import SwaggerParser from "@apidevtools/swagger-parser";
import { Ajv2020 } from "ajv/dist/2020.js";
import { createKDocValidator } from "./kdoc-validator.mjs";
import {
  checkResponseSemantics,
  checkProtocolCases,
  validateExchange,
} from "./api-protocol.mjs";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const openapiFiles = [
  "api/openapi.yaml",
  "api/fixtures/cases.json",
  "api/fixtures/protocol.json",
  "api/PROTOCOL.md",
  "scripts/api-protocol.mjs",
  "scripts/openapi-contract.mjs",
];
// Full parent list plus the explicitly authorized Document PATCH, the P1-T010
// permission operations, the P1-T002 Space lifecycle/archive operations, the
// P1-T003 Collection structure operations, the P1-T009 product versions and
// the P1-T007 Project-owned Asset library with immutable versions.
export const routes = {
  // P7-T010 Organization profile metadata.
  getOrganizationProfile: ["/organizations/{organizationId}", "get"],
  updateOrganizationProfile: ["/organizations/{organizationId}", "patch"],
  // P7-T002 Organization member administration and target-user explanation.
  listOrganizationMembers: ["/organizations/{organizationId}/members", "get"],
  createOrganizationMember: ["/organizations/{organizationId}/members", "post"],
  updateOrganizationMember: [
    "/organizations/{organizationId}/members/{userId}",
    "put",
  ],
  removeOrganizationMember: [
    "/organizations/{organizationId}/members/{userId}",
    "delete",
  ],
  explainEffectivePermissions: [
    "/projects/{projectId}/permissions/explain",
    "get",
  ],
  listTeams: ["/organizations/{organizationId}/teams", "get"],
  createTeam: ["/organizations/{organizationId}/teams", "post"],
  getTeam: ["/teams/{teamId}", "get"],
  updateTeam: ["/teams/{teamId}", "put"],
  replaceTeamMembers: ["/teams/{teamId}/members", "put"],
  listProjectMembers: ["/projects/{projectId}/members", "get"],
  listApiDefinitions: ["/projects/{projectId}/api-definitions", "get"],
  createApiDefinition: ["/projects/{projectId}/api-definitions", "post"],
  getApiDefinition: ["/api-definitions/{apiDefinitionId}", "get"],
  updateApiDefinition: ["/api-definitions/{apiDefinitionId}", "patch"],
  deleteApiDefinition: ["/api-definitions/{apiDefinitionId}", "delete"],
  listProjectApiDefinitionTrash: [
    "/projects/{projectId}/api-definitions/trash",
    "get",
  ],
  emptyProjectApiDefinitionTrash: [
    "/projects/{projectId}/api-definitions/trash/empty",
    "post",
  ],
  getApiDefinitionDeletePreflight: [
    "/api-definitions/{apiDefinitionId}/delete-preflight",
    "get",
  ],
  restoreApiDefinition: ["/api-definitions/{apiDefinitionId}/restore", "post"],
  purgeApiDefinition: ["/api-definitions/{apiDefinitionId}/purge", "delete"],
  archiveApiDefinition: ["/api-definitions/{apiDefinitionId}/archive", "post"],
  listApiDefinitionRevisions: [
    "/api-definitions/{apiDefinitionId}/revisions",
    "get",
  ],
  importApiDefinitionRevision: [
    "/api-definitions/{apiDefinitionId}/revisions",
    "post",
  ],
  preflightApiDefinitionRevision: [
    "/api-definitions/{apiDefinitionId}/revisions/preflight",
    "post",
  ],
  getApiDefinitionRevision: [
    "/api-definitions/{apiDefinitionId}/revisions/{revision}",
    "get",
  ],
  getApiDefinitionContract: [
    "/api-definitions/{apiDefinitionId}/revisions/{revision}/contract",
    "get",
  ],
  executeApiDefinitionTryIt: [
    "/api-definitions/{apiDefinitionId}/revisions/{revision}/try-it",
    "post",
  ],
  createFaq: ["/projects/{projectId}/faqs", "post"],
  listFaqs: ["/projects/{projectId}/faqs", "get"],
  listProjectFaqTrash: ["/projects/{projectId}/faqs/trash", "get"],
  emptyProjectFaqTrash: ["/projects/{projectId}/faqs/trash/empty", "post"],
  getFaq: ["/faqs/{faqId}", "get"],
  deleteFaq: ["/faqs/{faqId}", "delete"],
  restoreFaq: ["/faqs/{faqId}/restore", "post"],
  purgeFaq: ["/faqs/{faqId}/purge", "delete"],
  createFaqLocale: ["/faqs/{faqId}/locales", "post"],
  createFaqVariant: ["/faqs/{faqId}/variants", "post"],
  deleteFaqVariant: ["/faqs/{faqId}/variants/{locale}", "delete"],
  restoreFaqVariant: ["/faqs/{faqId}/variants/{locale}/restore", "post"],
  purgeFaqVariant: ["/faqs/{faqId}/variants/{locale}/purge", "delete"],
  getFaqWorkingCopy: ["/faqs/{faqId}/draft", "get"],
  saveFaqWorkingCopy: ["/faqs/{faqId}/draft", "put"],
  createFaqRevision: ["/faqs/{faqId}/revisions", "post"],
  listFaqRevisions: ["/faqs/{faqId}/revisions", "get"],
  getFaqEditorial: ["/faqs/{faqId}/editorial", "get"],
  applyFaqEditorialAction: ["/faqs/{faqId}/editorial", "post"],
  listFaqCategories: ["/projects/{projectId}/faq-categories", "get"],
  createFaqCategory: ["/projects/{projectId}/faq-categories", "post"],
  getFaqCategory: ["/faq-categories/{categoryId}", "get"],
  updateFaqCategory: ["/faq-categories/{categoryId}", "patch"],
  archiveFaqCategory: ["/faq-categories/{categoryId}/archive", "post"],
  getFaqCategoryAssignments: ["/faqs/{faqId}/categories", "get"],
  replaceFaqCategoryAssignments: ["/faqs/{faqId}/categories", "post"],
  getFaqRelatedDocuments: ["/faqs/{faqId}/related-documents", "get"],
  getPublicSitePublication: ["/public/sites/{siteId}/publication", "get"],
  getPublicSitePublicationResource: [
    "/public/sites/{siteId}/publication/resources",
    "get",
  ],
  listSitePublicationHistory: ["/sites/{siteId}/history", "get"],
  getSiteRollbackComparison: [
    "/sites/{siteId}/builds/{buildId}/rollback",
    "get",
  ],
  rollbackSitePublication: [
    "/sites/{siteId}/builds/{buildId}/rollback",
    "post",
  ],
  deactivateSite: ["/sites/{siteId}/deactivate", "post"],
  createSiteActivationBuild: [
    "/sites/{siteId}/publications/{publicationId}/builds-with-activation",
    "post",
  ],
  getSiteActivationComparison: [
    "/sites/{siteId}/builds/{buildId}/activation",
    "get",
  ],
  activateSitePublication: [
    "/sites/{siteId}/builds/{buildId}/activation",
    "post",
  ],
  resolveSiteThemeV2: ["/sites/{siteId}/theme/resolution-v2", "get"],
  getSiteAudienceRisk: ["/sites/{siteId}/audience-risk", "get"],
  confirmSiteAudienceRisk: ["/sites/{siteId}/audience-risk", "post"],
  createSitePreview: ["/sites/{siteId}/previews", "post"],
  getSitePreviews: ["/sites/{siteId}/previews", "get"],
  getSitePreview: ["/sites/{siteId}/previews/{previewId}", "get"],
  createSitePreviewBuild: [
    "/sites/{siteId}/previews/{previewId}/builds",
    "post",
  ],
  getSitePreviewAssetContent: [
    "/sites/{siteId}/previews/{previewId}/assets/{assetId}/content",
    "get",
  ],
  listPublicationBuilds: [
    "/sites/{siteId}/publications/{publicationId}/builds",
    "get",
  ],
  createPublicationBuild: [
    "/sites/{siteId}/publications/{publicationId}/builds",
    "post",
  ],
  getPublicationBuild: ["/sites/{siteId}/builds/{buildId}", "get"],
  deletePublicationBuild: ["/sites/{siteId}/builds/{buildId}", "delete"],
  deletePublicationRollback: [
    "/sites/{siteId}/rollbacks/{rollbackId}",
    "delete",
  ],
  getPublicationBuildContent: [
    "/sites/{siteId}/builds/{buildId}/content",
    "get",
  ],
  listSites: ["/projects/{projectId}/sites", "get"],
  createSite: ["/projects/{projectId}/sites", "post"],
  getSite: ["/sites/{siteId}", "get"],
  updateSite: ["/sites/{siteId}", "patch"],
  saveSiteDraft: ["/sites/{siteId}/draft", "put"],
  getSitePins: ["/projects/{projectId}/site-pins", "get"],
  replaceSitePins: ["/projects/{projectId}/site-pins", "put"],
  getSiteSources: ["/sites/{siteId}/sources", "get"],
  replaceSiteSources: ["/sites/{siteId}/sources", "put"],
  resolveSiteSources: ["/sites/{siteId}/sources/resolution", "get"],
  getSiteNavigation: ["/sites/{siteId}/navigation", "get"],
  replaceSiteNavigation: ["/sites/{siteId}/navigation", "put"],
  resolveSiteNavigation: ["/sites/{siteId}/navigation/resolution", "get"],
  getSiteTheme: ["/sites/{siteId}/theme", "get"],
  replaceSiteTheme: ["/sites/{siteId}/theme", "put"],
  resolveSiteTheme: ["/sites/{siteId}/theme/resolution", "get"],
  listSitePublications: ["/sites/{siteId}/publications", "get"],
  createSitePublication: ["/sites/{siteId}/publications", "post"],
  getSitePublication: ["/sites/{siteId}/publications/{publicationId}", "get"],
  deleteSitePublication: [
    "/sites/{siteId}/publications/{publicationId}",
    "delete",
  ],
  // P8-T002 current-content and frozen-Publication dependency health.
  getDocumentHealth: ["/documents/{documentId}/health", "get"],
  getPublicationHealth: [
    "/sites/{siteId}/publications/{publicationId}/health",
    "get",
  ],
  listSnippets: ["/projects/{projectId}/snippets", "get"],
  createSnippet: ["/projects/{projectId}/snippets", "post"],
  getSnippet: ["/snippets/{snippetId}", "get"],
  getSnippetDraft: ["/snippets/{snippetId}/draft", "get"],
  saveSnippetDraft: ["/snippets/{snippetId}/draft", "put"],
  listSnippetRevisions: ["/snippets/{snippetId}/revisions", "get"],
  createSnippetRevision: ["/snippets/{snippetId}/revisions", "post"],
  approveSnippetRevision: [
    "/snippets/{snippetId}/revisions/{revision}/approve",
    "post",
  ],
  archiveSnippet: ["/snippets/{snippetId}/archive", "post"],
  listSnippetReferences: ["/snippets/{snippetId}/references", "get"],
  listProjects: ["/projects", "get"],
  createProject: ["/projects", "post"],
  getProject: ["/projects/{projectId}", "get"],
  getProjectCounts: ["/projects/{projectId}/counts", "get"],
  updateProject: ["/projects/{projectId}", "patch"],
  getOrganizationCounts: ["/organizations/{organizationId}/counts", "get"],
  archiveProject: ["/projects/{projectId}/archive", "post"],
  listSpaceOwnerCandidates: [
    "/projects/{projectId}/space-owner-candidates",
    "get",
  ],
  listSpaces: ["/projects/{projectId}/spaces", "get"],
  createSpace: ["/projects/{projectId}/spaces", "post"],
  previewProjectSpaceImport: [
    "/projects/{projectId}/spaces/import/preview",
    "post",
  ],
  commitProjectSpaceImport: [
    "/projects/{projectId}/spaces/import/commit",
    "post",
  ],
  getSpace: ["/spaces/{spaceId}", "get"],
  updateSpace: ["/spaces/{spaceId}", "patch"],
  archiveSpace: ["/spaces/{spaceId}/archive", "post"],
  getSpaceDeletePreflight: ["/spaces/{spaceId}/delete-preflight", "get"],
  deleteSpace: ["/spaces/{spaceId}", "delete"],
  getSpaceTree: ["/spaces/{spaceId}/tree", "get"],
  listSpaceTrash: ["/spaces/{spaceId}/trash", "get"],
  emptySpaceTrash: ["/spaces/{spaceId}/trash/empty", "post"],
  createSpaceFolder: ["/spaces/{spaceId}/folders", "post"],
  updateSpaceNode: ["/spaces/{spaceId}/nodes/{nodeId}", "patch"],
  deleteSpaceFolder: ["/spaces/{spaceId}/nodes/{nodeId}", "delete"],
  getLatestAssetCleanup: ["/projects/{projectId}/asset-cleanup", "get"],
  startAssetCleanup: ["/projects/{projectId}/asset-cleanup", "post"],
  getAssetCleanup: ["/projects/{projectId}/asset-cleanup/{jobId}", "get"],
  actOnAssetCleanup: ["/projects/{projectId}/asset-cleanup/{jobId}", "post"],
  listAssets: ["/projects/{projectId}/assets", "get"],
  queryAssets: ["/projects/{projectId}/assets/query", "get"],
  createAsset: ["/projects/{projectId}/assets", "post"],
  importAssetFromUrl: ["/projects/{projectId}/assets/import-url", "post"],
  listAssetFolders: ["/projects/{projectId}/asset-folders", "get"],
  createAssetFolder: ["/projects/{projectId}/asset-folders", "post"],
  getAssetFolder: ["/asset-folders/{folderId}", "get"],
  renameAssetFolder: ["/asset-folders/{folderId}", "patch"],
  deleteAssetFolder: ["/asset-folders/{folderId}", "delete"],
  moveAssets: ["/projects/{projectId}/assets/move", "post"],
  getAsset: ["/assets/{assetId}", "get"],
  updateAsset: ["/assets/{assetId}", "patch"],
  listAssetVersions: ["/assets/{assetId}/versions", "get"],
  replaceAsset: ["/assets/{assetId}/versions", "post"],
  getAssetVersion: ["/assets/{assetId}/versions/{version}", "get"],
  getAssetVersionPreview: [
    "/assets/{assetId}/versions/{version}/previews/{variant}",
    "get",
  ],
  getAssetVersionContent: [
    "/assets/{assetId}/versions/{version}/content",
    "get",
  ],
  listProjectDocuments: ["/projects/{projectId}/documents", "get"],
  listSpaceDocuments: ["/spaces/{spaceId}/documents", "get"],
  createDocument: ["/spaces/{spaceId}/documents", "post"],
  getDocument: ["/documents/{documentId}", "get"],
  uploadSpaceFile: ["/spaces/{spaceId}/files", "post"],
  updateFileDocument: ["/documents/{documentId}/file", "patch"],
  getDocumentFileContent: ["/documents/{documentId}/file/content", "get"],
  listDocumentFileVersions: ["/documents/{documentId}/file/versions", "get"],
  uploadDocumentFileVersion: ["/documents/{documentId}/file/versions", "post"],
  restoreDocumentFileVersion: [
    "/documents/{documentId}/file/versions/{version}/restore",
    "post",
  ],
  getDocumentFileEditorial: ["/documents/{documentId}/file/editorial", "get"],
  actOnDocumentFileEditorial: [
    "/documents/{documentId}/file/editorial",
    "post",
  ],
  assignDocumentFileReviewer: [
    "/documents/{documentId}/file/editorial/reviewer",
    "put",
  ],
  createSpaceBoard: ["/spaces/{spaceId}/boards", "post"],
  getBoardDraft: ["/documents/{documentId}/board", "get"],
  saveBoardDraft: ["/documents/{documentId}/board/draft", "put"],
  getBoardDraftSvg: ["/documents/{documentId}/board/draft/svg", "get"],
  listBoardVersions: ["/documents/{documentId}/board/versions", "get"],
  createBoardVersion: ["/documents/{documentId}/board/versions", "post"],
  restoreBoardVersion: [
    "/documents/{documentId}/board/versions/{version}/restore",
    "post",
  ],
  getBoardVersionContent: [
    "/documents/{documentId}/board/versions/{version}/content",
    "get",
  ],
  getBoardEditorial: ["/documents/{documentId}/board/editorial", "get"],
  actOnBoardEditorial: ["/documents/{documentId}/board/editorial", "post"],
  getDocumentDeletePreflight: [
    "/documents/{documentId}/delete-preflight",
    "get",
  ],
  deleteDocument: ["/documents/{documentId}", "delete"],
  restoreDocument: ["/documents/{documentId}/restore", "post"],
  purgeDocument: ["/documents/{documentId}/purge", "delete"],
  duplicateDocument: ["/documents/{documentId}/duplicate", "post"],
  createDocumentVariant: ["/documents/{documentId}/variants", "post"],
  deleteDocumentVariant: [
    "/documents/{documentId}/variants/{locale}",
    "delete",
  ],
  restoreDocumentVariant: [
    "/documents/{documentId}/variants/{locale}/restore",
    "post",
  ],
  purgeDocumentVariant: [
    "/documents/{documentId}/variants/{locale}/purge",
    "delete",
  ],
  getWorkingCopy: ["/documents/{documentId}/draft", "get"],
  saveWorkingCopy: ["/documents/{documentId}/draft", "put"],
  createRevision: ["/documents/{documentId}/revisions", "post"],
  listRevisions: ["/documents/{documentId}/revisions", "get"],
  getEditorial: ["/documents/{documentId}/editorial", "get"],
  applyEditorialAction: ["/documents/{documentId}/editorial", "post"],
  // P8-T001 Document-level governance metadata and derived health markers.
  getDocumentGovernance: ["/documents/{documentId}/governance", "get"],
  updateDocumentGovernance: ["/documents/{documentId}/governance", "put"],
  // P8-T003 project-level governance dashboard, filters and summary.
  listProjectGovernance: ["/projects/{projectId}/governance", "get"],
  getProjectAnalytics: ["/projects/{projectId}/analytics", "get"],
  getPermissions: ["/projects/{projectId}/permissions", "get"],
  updatePermissions: ["/projects/{projectId}/permissions", "put"],
  searchProject: ["/projects/{projectId}/search", "get"],
  searchSite: ["/public/sites/{siteId}/search", "get"],
  // P8-T004 reader analytics: anonymous page-view and feedback events.
  recordSitePageView: ["/public/sites/{siteId}/analytics/page-views", "post"],
  getSiteFeedback: ["/public/sites/{siteId}/analytics/feedback", "get"],
  submitSiteFeedback: ["/public/sites/{siteId}/analytics/feedback", "post"],
  // P7-T003 Organization OIDC identity. Login/session/logout are anonymous by
  // contract (cookie-only or no credential); management operations accept the
  // bearer credential or the same session cookie.
  getOrganizationIdentityProvider: [
    "/organizations/{organizationId}/identity-provider",
    "get",
  ],
  putOrganizationIdentityProvider: [
    "/organizations/{organizationId}/identity-provider",
    "put",
  ],
  deleteOrganizationIdentityProvider: [
    "/organizations/{organizationId}/identity-provider",
    "delete",
  ],
  listIdentityProviderAccounts: [
    "/organizations/{organizationId}/identity-provider/accounts",
    "get",
  ],
  bindIdentityProviderAccount: [
    "/organizations/{organizationId}/identity-provider/accounts/{userId}",
    "put",
  ],
  unbindIdentityProviderAccount: [
    "/organizations/{organizationId}/identity-provider/accounts/{userId}",
    "delete",
  ],
  resetOrganizationMemberPassword: [
    "/organizations/{organizationId}/members/{userId}/password-reset",
    "post",
  ],
  listOrganizationApiTokens: [
    "/organizations/{organizationId}/api-tokens",
    "get",
  ],
  createOrganizationApiToken: [
    "/organizations/{organizationId}/api-tokens",
    "post",
  ],
  revokeOrganizationApiToken: [
    "/organizations/{organizationId}/api-tokens/{tokenId}",
    "delete",
  ],
  purgeOrganizationApiToken: [
    "/organizations/{organizationId}/api-tokens/{tokenId}/purge",
    "delete",
  ],
  // P3-T020 Organization SiteRuntimes, Site Entrypoints/Slug and internal resolve.
  listOrganizationSiteRuntimes: [
    "/organizations/{organizationId}/site-runtimes",
    "get",
  ],
  createOrganizationSiteRuntime: [
    "/organizations/{organizationId}/site-runtimes",
    "post",
  ],
  getOrganizationSiteRuntime: [
    "/organizations/{organizationId}/site-runtimes/{runtimeId}",
    "get",
  ],
  updateOrganizationSiteRuntime: [
    "/organizations/{organizationId}/site-runtimes/{runtimeId}",
    "patch",
  ],
  checkOrganizationSiteRuntimeHealth: [
    "/organizations/{organizationId}/site-runtimes/{runtimeId}/health-check",
    "post",
  ],
  listSiteEntrypoints: ["/sites/{siteId}/entrypoints", "get"],
  createSiteEntrypoint: ["/sites/{siteId}/entrypoints", "post"],
  verifySiteEntrypoint: [
    "/sites/{siteId}/entrypoints/{entrypointId}/verify",
    "post",
  ],
  setSitePrimaryEntrypoint: [
    "/sites/{siteId}/entrypoints/{entrypointId}/set-primary",
    "post",
  ],
  revokeSiteEntrypoint: [
    "/sites/{siteId}/entrypoints/{entrypointId}/revoke",
    "post",
  ],
  restoreSiteEntrypoint: [
    "/sites/{siteId}/entrypoints/{entrypointId}/restore",
    "post",
  ],
  releaseSiteEntrypoint: [
    "/sites/{siteId}/entrypoints/{entrypointId}/release",
    "post",
  ],
  updateSiteSlug: ["/sites/{siteId}/slug", "patch"],
  setSiteDefaultRuntime: ["/sites/{siteId}/default-runtime", "put"],
  resolveRuntimeEntrypoint: ["/internal/runtime/resolve", "get"],
  loginWithPassword: ["/auth/login", "post"],
  selectLoginOrganization: ["/auth/login/organization", "post"],
  listAuthOrganizations: ["/auth/organizations", "get"],
  switchAuthOrganization: ["/auth/session/organization", "post"],
  changeAuthPassword: ["/auth/password", "post"],
  startOidcLogin: ["/auth/oidc/{organizationId}/authorize", "get"],
  completeOidcLogin: ["/auth/oidc/callback", "get"],
  getAuthSession: ["/auth/session", "get"],
  logoutAuthSession: ["/auth/logout", "post"],
  // P9-T001 Phase 9 AI foundation settings, jobs and usage contracts.
  getOrganizationAiSettings: [
    "/organizations/{organizationId}/ai/settings",
    "get",
  ],
  replaceOrganizationAiSettings: [
    "/organizations/{organizationId}/ai/settings",
    "put",
  ],
  testOrganizationAiConnection: [
    "/organizations/{organizationId}/ai/test-connection",
    "post",
  ],
  getOrganizationAiUsage: ["/organizations/{organizationId}/ai/usage", "get"],
  getProjectAiSettings: ["/projects/{projectId}/ai/settings", "get"],
  replaceProjectAiSettings: ["/projects/{projectId}/ai/settings", "put"],
  listProjectAiJobs: ["/projects/{projectId}/ai/jobs", "get"],
  getProjectAiUsage: ["/projects/{projectId}/ai/usage", "get"],
  getSiteAiSettings: ["/sites/{siteId}/ai/settings", "get"],
  replaceSiteAiSettings: ["/sites/{siteId}/ai/settings", "put"],
  getAiJob: ["/ai/jobs/{jobId}", "get"],
  cancelAiJob: ["/ai/jobs/{jobId}/cancel", "post"],
  // P9-T003 Phase 9 AI authoring SSE stream and variant translation/apply contracts.
  streamProjectAiAuthoring: [
    "/projects/{projectId}/ai/authoring/stream",
    "post",
  ],
  translateDocumentVariant: [
    "/documents/{documentId}/ai/translate-variant",
    "post",
  ],
  streamTranslateDocumentVariant: [
    "/documents/{documentId}/ai/translate-variant/stream",
    "post",
  ],
  applyAiJob: ["/ai/jobs/{jobId}/apply", "post"],
  // P9-T011 (0.93.0) Phase 9 stage 2 cross-entity generation enqueue/commit.
  generateProjectFaqDrafts: [
    "/projects/{projectId}/ai/generate-faq-drafts",
    "post",
  ],
  commitAiFaqDraftsJob: ["/ai/jobs/{jobId}/commit-faq-drafts", "post"],
  generateApiDefinitionGuide: [
    "/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide",
    "post",
  ],
  commitAiApiGuideJob: ["/ai/jobs/{jobId}/commit-api-guide", "post"],
  // P9-T008 Phase 9 Grounded RAG Q&A SSE endpoints.
  askProjectAi: ["/projects/{projectId}/ai/ask", "post"],
  askPublicSiteAi: ["/public/sites/{siteId}/ai/ask", "post"],
  // P2-T103 (0.88.0) management-side document export and transfer jobs.
  exportDocument: ["/documents/{documentId}/export", "post"],
  createDocumentExportJob: ["/documents/{documentId}/export-jobs", "post"],
  createSpaceExportJob: ["/spaces/{spaceId}/export-jobs", "post"],
  listProjectTransferJobs: ["/projects/{projectId}/transfer-jobs", "get"],
  getTransferJob: ["/transfer-jobs/{jobId}", "get"],
  cancelTransferJob: ["/transfer-jobs/{jobId}/cancel", "post"],
  getTransferJobArtifact: ["/transfer-jobs/{jobId}/artifact", "get"],
  // P2-T109 (0.89.0) stage-2 import preflight/commit and overwrite apply.
  previewSpaceImport: ["/spaces/{spaceId}/import/preview", "post"],
  commitSpaceImport: ["/spaces/{spaceId}/import/commit", "post"],
  previewDocumentImport: ["/documents/{documentId}/import/preview", "post"],
  applyDocumentImport: ["/documents/{documentId}/import/apply", "post"],
  // 0.90.0 deleteTransferJob removes one terminal transfer record and its
  // stored artifact under the same initiator/administrator boundary as cancel.
  deleteTransferJob: ["/transfer-jobs/{jobId}", "delete"],
  // 0.91.0 persistent browser-rendered Mermaid PNG cache for PDF / Word export.
  findMissingMermaidRenders: [
    "/projects/{projectId}/mermaid-cache/missing",
    "post",
  ],
  putMermaidRenderCache: ["/projects/{projectId}/mermaid-cache", "put"],
  // 0.92.0 (P2-T115) Document inline/block annotations, comments and inbox.
  listDocumentAnnotationThreads: [
    "/documents/{documentId}/annotation-threads",
    "get",
  ],
  createDocumentAnnotationThread: [
    "/documents/{documentId}/annotation-threads",
    "post",
  ],
  getDocumentAnnotationThread: [
    "/documents/{documentId}/annotation-threads/{threadId}",
    "get",
  ],
  deleteDocumentAnnotationThread: [
    "/documents/{documentId}/annotation-threads/{threadId}",
    "delete",
  ],
  createDocumentAnnotationComment: [
    "/documents/{documentId}/annotation-threads/{threadId}/comments",
    "post",
  ],
  updateDocumentAnnotationComment: [
    "/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}",
    "patch",
  ],
  deleteDocumentAnnotationComment: [
    "/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}",
    "delete",
  ],
  resolveDocumentAnnotationThread: [
    "/documents/{documentId}/annotation-threads/{threadId}/resolve",
    "post",
  ],
  reopenDocumentAnnotationThread: [
    "/documents/{documentId}/annotation-threads/{threadId}/reopen",
    "post",
  ],
  listDocumentAnnotationMentionCandidates: [
    "/documents/{documentId}/annotation-mention-candidates",
    "get",
  ],
  listProjectAnnotationInbox: [
    "/projects/{projectId}/annotations/inbox",
    "get",
  ],
  markProjectAnnotationInboxRead: [
    "/projects/{projectId}/annotations/inbox/mark-read",
    "post",
  ],
  // 0.95.0 (P2-T122 / ADR-064) project-scoped Drawing Board operations.
  createProjectDrawing: ["/projects/{projectId}/drawings", "post"],
  createDrawingRevision: [
    "/projects/{projectId}/drawings/{drawingId}/revisions",
    "post",
  ],
  getDrawingRevision: [
    "/projects/{projectId}/drawings/{drawingId}/revisions/{version}",
    "get",
  ],
  getDrawingRevisionSvg: [
    "/projects/{projectId}/drawings/{drawingId}/revisions/{version}/svg",
    "get",
  ],
  getDrawingRevisionSchema: [
    "/projects/{projectId}/drawings/{drawingId}/revisions/{version}/schema",
    "get",
  ],
  // 0.96.0 (P3-T044 / ADR-068) Site SEO, real-time redirects, and AI-Ready distribution.
  getSiteDistributionSettings: ["/sites/{siteId}/distribution-settings", "get"],
  replaceSiteDistributionSettings: [
    "/sites/{siteId}/distribution-settings",
    "put",
  ],
  listSiteRedirects: ["/sites/{siteId}/redirects", "get"],
  createSiteRedirect: ["/sites/{siteId}/redirects", "post"],
  updateSiteRedirect: ["/sites/{siteId}/redirects/{redirectId}", "patch"],
  deleteSiteRedirect: ["/sites/{siteId}/redirects/{redirectId}", "delete"],
  // 0.98.0 (P3-T064 / ADR-071) outbound webhooks, delivery records and SMTP.
  listOrganizationWebhookSubscriptions: [
    "/organizations/{organizationId}/webhook-subscriptions",
    "get",
  ],
  createOrganizationWebhookSubscription: [
    "/organizations/{organizationId}/webhook-subscriptions",
    "post",
  ],
  getOrganizationWebhookSubscription: [
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
    "get",
  ],
  updateOrganizationWebhookSubscription: [
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
    "patch",
  ],
  deleteOrganizationWebhookSubscription: [
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
    "delete",
  ],
  rotateOrganizationWebhookSecret: [
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
    "post",
  ],
  testOrganizationWebhookSubscription: [
    "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/tests",
    "post",
  ],
  listOrganizationWebhookDeliveries: [
    "/organizations/{organizationId}/webhook-deliveries",
    "get",
  ],
  getOrganizationNotificationSmtpSettings: [
    "/organizations/{organizationId}/notification-smtp-settings",
    "get",
  ],
  updateOrganizationNotificationSmtpSettings: [
    "/organizations/{organizationId}/notification-smtp-settings",
    "put",
  ],
  listProjectWebhookSubscriptions: [
    "/projects/{projectId}/webhook-subscriptions",
    "get",
  ],
  createProjectWebhookSubscription: [
    "/projects/{projectId}/webhook-subscriptions",
    "post",
  ],
  getProjectWebhookSubscription: [
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
    "get",
  ],
  updateProjectWebhookSubscription: [
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
    "patch",
  ],
  deleteProjectWebhookSubscription: [
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
    "delete",
  ],
  rotateProjectWebhookSecret: [
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
    "post",
  ],
  testProjectWebhookSubscription: [
    "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/tests",
    "post",
  ],
  listProjectWebhookDeliveries: [
    "/projects/{projectId}/webhook-deliveries",
    "get",
  ],
  listCliDownloads: ["/cli/downloads", "get"],
  downloadCliBuild: ["/cli/downloads/{fileName}", "get"],
  // P2-T158 (0.106.0) v1.2-C editorial productivity templates, bulk actions,
  // editorial settings and reviewer assignment.
  listDocumentTemplateCategories: [
    "/projects/{projectId}/document-template-categories",
    "get",
  ],
  createDocumentTemplateCategory: [
    "/projects/{projectId}/document-template-categories",
    "post",
  ],
  getDocumentTemplateCategory: [
    "/projects/{projectId}/document-template-categories/{categoryId}",
    "get",
  ],
  updateDocumentTemplateCategory: [
    "/projects/{projectId}/document-template-categories/{categoryId}",
    "put",
  ],
  deleteDocumentTemplateCategory: [
    "/projects/{projectId}/document-template-categories/{categoryId}",
    "delete",
  ],
  listDocumentTemplates: ["/projects/{projectId}/document-templates", "get"],
  createDocumentTemplate: ["/projects/{projectId}/document-templates", "post"],
  getDocumentTemplate: [
    "/projects/{projectId}/document-templates/{templateId}",
    "get",
  ],
  updateDocumentTemplate: [
    "/projects/{projectId}/document-templates/{templateId}",
    "put",
  ],
  deleteDocumentTemplate: [
    "/projects/{projectId}/document-templates/{templateId}",
    "delete",
  ],
  createDocumentFromTemplate: [
    "/projects/{projectId}/document-templates/{templateId}/create-document",
    "post",
  ],
  saveDocumentAsTemplate: ["/documents/{documentId}/save-as-template", "post"],
  exportDocumentTemplatePackage: [
    "/projects/{projectId}/document-templates/{templateId}/export",
    "get",
  ],
  importDocumentTemplatePackage: [
    "/projects/{projectId}/document-templates/import",
    "post",
  ],
  bulkOperateDocuments: ["/projects/{projectId}/documents/bulk", "post"],
  getProjectEditorialSettings: [
    "/projects/{projectId}/editorial-settings",
    "get",
  ],
  updateProjectEditorialSettings: [
    "/projects/{projectId}/editorial-settings",
    "put",
  ],
  listEditorialReviewerCandidates: [
    "/documents/{documentId}/editorial/reviewer-candidates",
    "get",
  ],
  assignEditorialReviewer: [
    "/documents/{documentId}/editorial/reviewer",
    "put",
  ],
  // P8-T035 (0.107.0) v1.2-A audit logs, Outbox DLQ and webhook delivery replay.
  listOrganizationAuditLogs: [
    "/organizations/{organizationId}/audit-logs",
    "get",
  ],
  exportOrganizationAuditLogs: [
    "/organizations/{organizationId}/audit-logs/export",
    "get",
  ],
  listProjectAuditLogs: ["/projects/{projectId}/audit-logs", "get"],
  exportProjectAuditLogs: ["/projects/{projectId}/audit-logs/export", "get"],
  listOrganizationOutboxDlq: [
    "/organizations/{organizationId}/outbox-dlq",
    "get",
  ],
  replayOrganizationOutboxDlqEvent: [
    "/organizations/{organizationId}/outbox-dlq/{eventId}/replay",
    "post",
  ],
  bulkReplayOrganizationOutboxDlq: [
    "/organizations/{organizationId}/outbox-dlq/bulk-replay",
    "post",
  ],
  discardOrganizationOutboxDlqEvent: [
    "/organizations/{organizationId}/outbox-dlq/{eventId}/discard",
    "post",
  ],
  replayOrganizationWebhookDelivery: [
    "/organizations/{organizationId}/webhook-deliveries/{deliveryId}/replay",
    "post",
  ],
  bulkReplayOrganizationWebhookDeliveries: [
    "/organizations/{organizationId}/webhook-deliveries/bulk-replay",
    "post",
  ],
  replayProjectWebhookDelivery: [
    "/projects/{projectId}/webhook-deliveries/{deliveryId}/replay",
    "post",
  ],
  bulkReplayProjectWebhookDeliveries: [
    "/projects/{projectId}/webhook-deliveries/bulk-replay",
    "post",
  ],
};

// Anonymous login/session operations and the management operations that may
// authenticate with the browser session cookie are explicit P7-T003/P7-T008
// exceptions; every other authenticated operation accepts the global
// bearer-or-cookie alternatives (ADR-040/ADR-043).
const identityAuthOperations = new Set([
  "startOidcLogin",
  "completeOidcLogin",
  "getAuthSession",
  "logoutAuthSession",
  "loginWithPassword",
  "selectLoginOrganization",
  "switchAuthOrganization",
  "changeAuthPassword",
]);
const identityCookieOperations = new Set([
  "getOrganizationIdentityProvider",
  "putOrganizationIdentityProvider",
  "deleteOrganizationIdentityProvider",
  "listIdentityProviderAccounts",
  "bindIdentityProviderAccount",
  "unbindIdentityProviderAccount",
]);
// P7-T004/P7-T005: the public reader reads and the reader search keep the
// anonymous alternative and add optional bearer/session credentials for
// restricted-mode runtime reads. They declare their own 401/403 instead of the
// anonymous empty security array.
const privateReaderOperations = new Set([
  "getPublicSitePublication",
  "getPublicSitePublicationResource",
  "searchSite",
  // P8-T004 reader analytics: anonymous plus the optional restricted-reader
  // credential, with the two write operations declared as POST.
  "recordSitePageView",
  "getSiteFeedback",
  "submitSiteFeedback",
  // P9-T008 reader RAG Q&A: anonymous public or restricted-reader credential.
  "askPublicSiteAi",
]);
const privateReaderWriteOperations = new Set([
  "recordSitePageView",
  "submitSiteFeedback",
  "askPublicSiteAi",
]);
const rendererTokenOperations = new Set(["resolveRuntimeEntrypoint"]);

/** @param {any} value @param {(value:any)=>void} visit */
function walk(value, visit) {
  if (!value || typeof value !== "object") return;
  visit(value);
  for (const child of Object.values(value)) walk(child, visit);
}

const defaultOpenApiPath = resolve(repoRoot, "api/openapi.yaml");
const defaultKDocSchemaPath = resolve(
  repoRoot,
  "packages/kdoc-schema/schema.json",
);
/** @type {Map<string, { apiMtimeMs: number, apiSize: number, kdocMtimeMs: number, kdocSize: number, api: any }>} */
const openApiCache = new Map();

/** Validate OAS schema and local references using the real pinned parser.
 * @param {string} [path] @returns {Promise<any>} */
export async function loadOpenAPI(path = defaultOpenApiPath) {
  const resolvedPath = resolve(path);
  const apiStat = statSync(resolvedPath);
  const kdocStat = statSync(defaultKDocSchemaPath);
  const cached = openApiCache.get(resolvedPath);
  if (
    cached &&
    cached.apiMtimeMs === apiStat.mtimeMs &&
    cached.apiSize === apiStat.size &&
    cached.kdocMtimeMs === kdocStat.mtimeMs &&
    cached.kdocSize === kdocStat.size
  ) {
    return structuredClone(cached.api);
  }
  const raw = /** @type {any} */ (await SwaggerParser.parse(resolvedPath));
  // Network resolution is intentionally disabled: formal contracts are local.
  await SwaggerParser.validate(resolvedPath, { resolve: { http: false } });
  assert.equal(raw.openapi, "3.1.0");
  assert.deepEqual(raw.servers, [
    {
      url: "/api/v1",
      description:
        "Relative service root; all declared Core operations execute against PostgreSQL; approval never publishes",
    },
  ]);
  assert.deepEqual(raw.security, [{ bearerAuth: [] }, { cookieAuth: [] }]);
  /** @type {Record<string, string[]>} */
  const actual = {};
  for (const [pathName, item] of Object.entries(
    /** @type {any} */ (raw).paths,
  )) {
    for (const method of [
      "get",
      "post",
      "patch",
      "put",
      "delete",
      "options",
      "head",
      "trace",
    ]) {
      const op = item[method];
      if (!op) continue;
      assert.equal(typeof op.operationId, "string");
      assert(!actual[op.operationId], "duplicate operationId");
      actual[op.operationId] = [pathName, method];
      // The only anonymous operations are the P3-T010 public reader reads and
      // the P4-T005 reader search: an explicit empty security array on a
      // getPublicSite-prefixed GET or on the /public/sites search GET is a
      // deliberate contract boundary (ADR-028/ADR-030), any other override is
      // a mistake.
      const publicReader =
        op.operationId.startsWith("getPublicSite") ||
        op.operationId === "searchSite";
      const identityAuth = identityAuthOperations.has(op.operationId);
      const privateReader = privateReaderOperations.has(op.operationId);
      if (privateReader) {
        // Anonymous remains a valid alternative; credentials are optional so
        // a public Site keeps serving unauthenticated readers unchanged.
        assert(
          (method === "get" ||
            (method === "post" &&
              privateReaderWriteOperations.has(op.operationId))) &&
            JSON.stringify(op.security) ===
              JSON.stringify([{}, { bearerAuth: [] }, { cookieAuth: [] }]),
          `${op.operationId} must accept anonymous, bearerAuth or cookieAuth`,
        );
      } else if (publicReader || identityAuth) {
        // Anonymity must be contract-visible: exactly an empty security array.
        assert(
          (publicReader ? method === "get" : true) &&
            Array.isArray(op.security) &&
            op.security.length === 0,
          `${op.operationId} must declare explicit anonymous security`,
        );
      } else if (identityCookieOperations.has(op.operationId)) {
        // The session cookie is an alternate credential; bearer stays valid.
        assert(
          JSON.stringify(op.security) ===
            JSON.stringify([{ bearerAuth: [] }, { cookieAuth: [] }]),
          `${op.operationId} must accept bearerAuth or cookieAuth`,
        );
      } else if (rendererTokenOperations.has(op.operationId)) {
        assert(
          method === "get" &&
            JSON.stringify(op.security) ===
              JSON.stringify([{ rendererTokenAuth: [] }]),
          `${op.operationId} must require rendererTokenAuth`,
        );
      } else if (op.security !== undefined) {
        assert(false, "No anonymous operation override");
      }
      const parameters = [
        ...(item.parameters ?? []),
        ...(op.parameters ?? []),
      ].map((p) =>
        p.$ref
          ? p.$ref
              .slice(2)
              .split("/")
              .reduce(
                (/** @type {any} */ v, /** @type {string} */ token) => v[token],
                raw,
              )
          : p,
      );
      for (const match of pathName.matchAll(/\{([^}]+)\}/g)) {
        assert(
          parameters.some(
            (p) =>
              p.in === "path" && p.name === match[1] && p.required === true,
          ),
          `${op.operationId} missing required path parameter ${match[1]}`,
        );
      }
      for (const status of [
        // Public reader reads and anonymous identity operations declare their
        // own rejection statuses; the cookie-only session/logout pair still
        // declares 401, and the callback declares its 403 assertion errors.
        ...(identityAuth || (publicReader && !privateReader)
          ? []
          : rendererTokenOperations.has(op.operationId)
            ? ["401", "404"]
            : ["401", "403"]),
        ...(pathName.includes("{") ? ["404"] : []),
        ...(method !== "get" && !privateReader ? ["422"] : []),
        ...((["put", "patch"].includes(method) &&
          // Team and Organization settings have no archived state. Their
          // conditional writes report a false If-Match as 412.
          ![
            "updateTeam",
            "updateOrganizationProfile",
            "replaceOrganizationAiSettings",
          ].includes(op.operationId)) ||
        op.operationId === "createSpace" ||
        op.operationId === "createSpaceFolder" ||
        op.operationId === "deleteSpaceFolder" ||
        op.operationId === "createDocument" ||
        op.operationId === "duplicateDocument" ||
        op.operationId === "createDocumentVariant" ||
        op.operationId === "createRevision" ||
        op.operationId === "createAsset" ||
        op.operationId === "importAssetFromUrl" ||
        op.operationId === "replaceAsset" ||
        op.operationId === "streamProjectAiAuthoring" ||
        op.operationId === "translateDocumentVariant" ||
        op.operationId === "applyAiJob"
          ? ["409"]
          : []),
      ]) {
        assert(op.responses[status], `${op.operationId} missing ${status}`);
      }
    }
  }
  assert.deepEqual(
    actual,
    routes,
    "Route inventory differs from PHASE-0/session scope",
  );
  assert.equal(
    raw.components.schemas.KDoc.$ref,
    "../packages/kdoc-schema/schema.json",
  );
  // P3-T032: EditorialKDoc is exactly KDoc V1; the cross-site V2 source is gone.
  walk(raw, (node) => {
    if (node.$ref)
      assert(
        node.$ref.startsWith("#/") ||
          node.$ref === "../packages/kdoc-schema/schema.json",
        "Unowned external reference",
      );
  });
  openApiCache.set(resolvedPath, {
    apiMtimeMs: apiStat.mtimeMs,
    apiSize: apiStat.size,
    kdocMtimeMs: kdocStat.mtimeMs,
    kdocSize: kdocStat.size,
    api: structuredClone(raw),
  });
  return raw;
}

/** Compile actual OAS 3.1 schemas with Ajv 2020-12, without copying KDoc.
 * @param {any} api */
export function compileAPI(api) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  });
  // Go enum names are generator annotations with no wire semantics.
  ajv.addKeyword("x-enum-varnames");
  // Editorial audit timestamps use RFC3339; do not silently ignore the format.
  ajv.addFormat("date-time", {
    type: "string",
    validate: (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
        value,
      ) && Number.isFinite(Date.parse(value)),
  });
  // P8-T001 governance dates are real UTC calendar days: reject 2026-02-30.
  ajv.addFormat("date", {
    type: "string",
    validate: (value) => {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (!match) return false;
      const [year, month, day] = match.slice(1).map(Number);
      if (year < 1970 || year > 9999) return false;
      const date = new Date(Date.UTC(year, month - 1, day));
      return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
      );
    },
  });
  // Binary response schemas (`format: binary`) are one opaque byte stream. The
  // fixture carrying it is a string; its exact bytes are checked by the media
  // type specific assertions, not by the JSON validator.
  ajv.addFormat("binary", {
    type: "string",
    validate: (value) => typeof value === "string",
  });
  ajv.addFormat("int64", { type: "number", validate: Number.isInteger });
  ajv.addFormat("double", { type: "number", validate: Number.isFinite });
  const kdocSchema = JSON.parse(
    readFileSync(resolve(repoRoot, "packages/kdoc-schema/schema.json"), "utf8"),
  );
  ajv.addSchema(kdocSchema);
  /** Rebase only local OAS schema references for standalone Ajv compilation.
   * @param {any} value @returns {any} */
  const rebase = (value) => {
    if (Array.isArray(value)) return value.map(rebase);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        key === "$ref"
          ? child === "../packages/kdoc-schema/schema.json"
            ? kdocSchema.$id
            : child.replace("#/components/schemas/", "urn:docfabric:api:")
          : rebase(child),
      ]),
    );
  };
  for (const [name, schema] of Object.entries(api.components.schemas)) {
    ajv.addSchema({ ...rebase(schema), $id: "urn:docfabric:api:" + name });
  }
  // Force compilation of unused components too: unknown refs/keywords cannot hide.
  for (const name of Object.keys(api.components.schemas))
    ajv.getSchema("urn:docfabric:api:" + name);
  const kdoc = createKDocValidator();
  /** @type {Map<string, import("ajv").ValidateFunction>} */
  const operationValidators = new Map();
  /** @param {import("ajv").ValidateFunction} check @param {unknown} input @param {"authoring"|"integrity"} [mode] */
  function validateCompiled(check, input, mode = "authoring") {
    const ok = check(input);
    const errors = (check.errors ?? []).map(
      (e) => `${e.instancePath}: ${e.message}`,
    );
    if (ok)
      walk(input, (node) => {
        if (node.schema === "kdoc") {
          // Responses carry stored history: write-only semantics that postdate
          // it are not part of response integrity.
          const result =
            mode === "integrity"
              ? kdoc.validateIntegrity(node)
              : kdoc.validate(node);
          for (const issue of result.issues)
            errors.push(`KDoc ${issue.path}: ${issue.message}`);
        }
      });
    return { valid: Boolean(ok) && errors.length === 0, errors };
  }
  /** @param {any} schema @param {unknown} input @param {"authoring"|"integrity"} [mode] */
  function validate(schema, input, mode = "authoring") {
    return validateCompiled(ajv.compile(rebase(schema)), input, mode);
  }
  /** @param {any} ref @returns {any} */
  const deref = (ref) =>
    ref?.$ref?.startsWith("#/components/")
      ? ref.$ref
          .slice(2)
          .split("/")
          .reduce(
            (/** @type {any} */ value, /** @type {string} */ token) =>
              value[token],
            api,
          )
      : ref;
  /** @param {string} operationId @param {'request'|'response'} direction @param {any} input @param {number} [status] */
  function validateOperation(operationId, direction, input, status) {
    // Fixture header bags model parsed HTTP fields; normalize without mutating caller data.
    if (
      input?.headers &&
      typeof input.headers === "object" &&
      !Array.isArray(input.headers)
    ) {
      const pairs = Object.entries(input.headers).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]);
      if (new Set(pairs.map(([name]) => name)).size !== pairs.length)
        return { valid: false, errors: ["duplicate normalized header"] };
      input = { ...input, headers: Object.fromEntries(pairs) };
    }
    assert(
      Object.hasOwn(routes, operationId),
      `Unknown operation ${operationId}`,
    );
    const [path, method] =
      routes[/** @type {keyof typeof routes} */ (operationId)];
    const item = api.paths[path],
      op = item[method];
    if (direction === "response") {
      const response = deref(op.responses[String(status)]);
      assert(response, `Unspecified response status ${status}`);
      const hasContent = response.content !== undefined;
      // Errors are always problem+json; a success is JSON, SSE or one of the
      // declared binary representations (Markdown text, ZIP, OOXML, PDF). The
      // recorded content type must be one of the declared alternatives so a
      // fixture cannot smuggle an undeclared media type through.
      const declared = Object.keys(response.content ?? {});
      const recorded = String(
        input.headers?.["content-type"] ??
          input.headers?.["Content-Type"] ??
          "",
      );
      // Media type parameters are legal on a live response (SSE producers send
      // `text/event-stream; charset=utf-8`), so the bare type decides which
      // declared representation the capture belongs to.
      const recordedMedia = recorded.split(";")[0].trim().toLowerCase();
      const media = !hasContent
        ? null
        : Number(status) >= 400
          ? "application/problem+json"
          : recordedMedia && declared.includes(recordedMedia)
            ? recordedMedia
            : declared.includes("text/event-stream")
              ? "text/event-stream"
              : declared.includes("application/json")
                ? "application/json"
                : null;
      assert(
        !hasContent || media !== null,
        `Undeclared response media type "${recorded}" for ${operationId}`,
      );
      const cacheKey = `response:${operationId}:${status}:${media ?? ""}`;
      let check = operationValidators.get(cacheKey);
      if (!check) {
        const properties = {
          ...(hasContent
            ? {
                // SSE, CSV, JSON and plain text responses may include an
                // explicit UTF-8 charset parameter; every other declared
                // representation is matched by its bare media type.
                "content-type":
                  media === "text/event-stream" ||
                  media === "text/csv" ||
                  media === "application/json" ||
                  media === "text/plain"
                    ? {
                        type: "string",
                        enum: [media, `${media}; charset=utf-8`],
                      }
                    : { type: "string", const: media },
              }
            : {}),
          "cache-control": { type: "string", const: "no-store" },
          ...Object.fromEntries(
            Object.entries(response.headers ?? {}).map(([key, value]) => [
              key.toLowerCase(),
              deref(value).schema,
            ]),
          ),
        };
        const optionalHeaders = new Set(
          Object.entries(response.headers ?? {})
            .filter(([, value]) => deref(value).required === false)
            .map(([key]) => key.toLowerCase()),
        );
        check = ajv.compile(
          rebase({
            type: "object",
            additionalProperties: false,
            required: ["headers", "body"],
            properties: {
              headers: {
                type: "object",
                additionalProperties: false,
                // Password login is the one operation whose 200 response has
                // two shapes: a session cookie on success, or no cookie when an
                // Organization must be selected. Headers marked required: false
                // are additive/optional; every other declared response header
                // remains mandatory.
                required: Object.keys(properties).filter(
                  (name) =>
                    !optionalHeaders.has(name) &&
                    !(
                      operationId === "loginWithPassword" &&
                      Number(status) === 200 &&
                      name === "set-cookie"
                    ),
                ),
                properties,
              },
              body: media ? response.content[media].schema : { type: "null" },
            },
          }),
        );
        operationValidators.set(cacheKey, check);
      }
      const result = validateCompiled(check, input, "integrity");
      if (result.valid)
        result.errors.push(
          ...checkResponseSemantics(operationId, Number(status), input),
        );
      result.valid = result.valid && result.errors.length === 0;
      return result;
    }
    const cacheKey = `request:${operationId}`;
    let check = operationValidators.get(cacheKey);
    if (!check) {
      /** @type {Record<string, any>} */
      const properties = {};
      const required = [];
      const parameters = [
        ...(item.parameters ?? []),
        ...(op.parameters ?? []),
      ].map(deref);
      for (const location of ["path", "query", "headers"]) {
        const params = parameters
          .filter(
            (p) => p.in === (location === "headers" ? "header" : location),
          )
          .map((p) =>
            location === "headers" ? { ...p, name: p.name.toLowerCase() } : p,
          );
        if (!params.length) continue;
        properties[location] = {
          type: "object",
          additionalProperties: false,
          required: params.filter((p) => p.required).map((p) => p.name),
          properties: Object.fromEntries(params.map((p) => [p.name, p.schema])),
        };
        if (params.some((p) => p.required)) required.push(location);
      }
      if (op.requestBody) {
        // P2-T109 adds the four import operations. A multipart upload is recorded
        // as one JSON object of its declared parts (a binary part is its exact
        // UTF-8 fixture text), so the same Ajv pass still judges every declared
        // field, `additionalProperties: false` and the if/then shape rules.
        const body = deref(op.requestBody).content;
        const media = body["application/json"]
          ? "application/json"
          : body["multipart/form-data"]
            ? "multipart/form-data"
            : null;
        assert(media, `Undeclared request media type for ${operationId}`);
        properties.body = body[media].schema;
        if (op.requestBody.required) required.push("body");
      }
      check = ajv.compile(
        rebase({
          type: "object",
          additionalProperties: false,
          required,
          properties,
        }),
      );
      operationValidators.set(cacheKey, check);
    }
    return validateCompiled(check, input);
  }
  return { validate, validateOperation };
}

/** @param {any} api @param {any} matrix @param {ReturnType<typeof compileAPI>} [validator] */
export function checkCases(api, matrix, validator = compileAPI(api)) {
  assert.deepEqual(Object.keys(matrix).sort(), ["entries", "version"]);
  assert.equal(matrix.version, 1);
  assert(Array.isArray(matrix.entries) && matrix.entries.length > 0);
  const ids = new Set(),
    covered = new Set();
  const results = matrix.entries.map((/** @type {any} */ entry) => {
    assert.deepEqual(
      Object.keys(entry).sort(),
      (entry.direction === "response"
        ? ["id", "operationId", "direction", "status", "input", "expect"]
        : ["id", "operationId", "direction", "input", "expect"]
      ).sort(),
    );
    assert.equal(typeof entry.id, "string");
    assert(!ids.has(entry.id), "duplicate fixture id");
    ids.add(entry.id);
    assert(
      ["request", "response"].includes(entry.direction),
      "unknown fixture direction",
    );
    assert(
      ["valid", "invalid"].includes(entry.expect),
      "unknown expected verdict",
    );
    const result = validator.validateOperation(
      entry.operationId,
      entry.direction,
      entry.input,
      entry.status,
    );
    assert.equal(
      result.valid,
      entry.expect === "valid",
      `${entry.id}: ${result.errors.join("; ")}`,
    );
    if (entry.expect === "valid")
      covered.add(entry.operationId + ":" + entry.direction);
    return { id: entry.id, verdict: result.valid ? "valid" : "invalid" };
  });
  for (const id of Object.keys(routes))
    for (const direction of ["request", "response"])
      assert(
        covered.has(id + ":" + direction),
        `Missing success fixture ${id}:${direction}`,
      );
  assert(
    matrix.entries.some((/** @type {any} */ e) => e.expect === "invalid"),
    "Missing negative fixtures",
  );
  return {
    operations: Object.keys(routes).length,
    cases: results.length,
    results,
  };
}

export async function checkOpenAPI() {
  // No orphan fixture can silently escape validation.
  assert.deepEqual(readdirSync(resolve(repoRoot, "api/fixtures")).sort(), [
    "cases.json",
    "mcp-protocol.json",
    "protocol.json",
  ]);
  const api = await loadOpenAPI();
  const validator = compileAPI(api);
  const matrix = JSON.parse(
    readFileSync(resolve(repoRoot, "api/fixtures/cases.json"), "utf8"),
  );
  const report = checkCases(api, matrix, validator);
  const entriesById = new Map(
    matrix.entries.map((/** @type {any} */ e) => [e.id, e]),
  );
  for (const operationId of Object.keys(routes)) {
    const request = entriesById.get(operationId + "-request");
    const response = entriesById.get(operationId + "-response");
    assert(request && response, `Missing paired example ${operationId}`);
    const result = validateExchange(
      api,
      {
        operationId,
        request: request.input,
        response: { status: response.status, input: response.input },
      },
      validator,
    );
    assert(result.valid, `${operationId}: ${result.errors.join("; ")}`);
  }
  const protocol = checkProtocolCases(
    api,
    JSON.parse(
      readFileSync(resolve(repoRoot, "api/fixtures/protocol.json"), "utf8"),
    ),
    validator,
  );
  // Validate any examples embedded later in formal Schema Objects too.
  /** @param {any} schema */
  const walkSchema = (schema) => {
    if (!schema || typeof schema !== "object") return;
    const examplesList = Array.isArray(schema.examples) ? schema.examples : [];
    for (const example of [
      ...examplesList,
      ...(Object.hasOwn(schema, "example") ? [schema.example] : []),
    ]) {
      const { valid, errors } = validator.validate(schema, example);
      assert(valid, `Invalid embedded example: ${errors.join("; ")}`);
    }
    if (schema.properties && typeof schema.properties === "object") {
      for (const propSchema of Object.values(schema.properties)) {
        walkSchema(propSchema);
      }
    }
    for (const mapKey of ["$defs", "definitions"]) {
      if (schema[mapKey] && typeof schema[mapKey] === "object") {
        for (const sub of Object.values(schema[mapKey])) walkSchema(sub);
      }
    }
    for (const subKey of [
      "items",
      "additionalProperties",
      "not",
      "if",
      "then",
      "else",
    ]) {
      if (schema[subKey] && typeof schema[subKey] === "object") {
        walkSchema(schema[subKey]);
      }
    }
    for (const listKey of ["allOf", "oneOf", "anyOf", "prefixItems"]) {
      if (Array.isArray(schema[listKey])) {
        for (const sub of schema[listKey]) walkSchema(sub);
      }
    }
  };
  for (const schema of Object.values(api.components.schemas)) {
    walkSchema(schema);
  }
  return { ...report, protocol };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.log(JSON.stringify(await checkOpenAPI(), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
