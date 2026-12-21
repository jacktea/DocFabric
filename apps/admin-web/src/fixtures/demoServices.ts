import { FixtureEditorService } from "./editorFixture.ts";
import {
  FIXTURE_ORGS,
  FIXTURE_PROJECTS,
  FIXTURE_SPACES,
  FIXTURE_SPACE_DIRECT_GRANTS,
  FIXTURE_SPACE_FOLDERS,
  FIXTURE_USER,
  FIXTURE_DOCUMENTS,
} from "./mockData.ts";
import { FixtureAiService } from "./services/aiServiceFixture.ts";
import { fixtureAiCrossEntityService } from "./services/aiCrossEntityServiceFixture.ts";
import { fixtureAnnotationService } from "./services/annotationServiceFixture.ts";
import { FixtureApiDefinitionService } from "./services/apiDefinitionServiceFixture.ts";
import { FixtureApiTokenService } from "./services/apiTokenServiceFixture.ts";
import { FixtureAssetService } from "./services/assetServiceFixture.ts";
import { FixtureAuditLogService } from "./services/auditLogServiceFixture.ts";
import { FixtureCliDownloadService } from "./services/cliDownloadServiceFixture.ts";
import { DefaultDocumentService } from "./services/documentServiceFixture.ts";
import { FixtureDocumentTemplateService } from "./services/documentTemplateServiceFixture.ts";
import type { DocumentService as ConsoleDocumentService } from "../services/documentService.ts";
import { FixtureDrawingService } from "./services/drawingServiceFixture.ts";
import { FixtureFaqService } from "./services/faqServiceFixture.ts";
import { FixtureGovernanceService } from "./services/governanceServiceFixture.ts";
import { FixtureIdentityService } from "./services/identityServiceFixture.ts";
import { FixtureOnboardingService } from "./services/onboardingServiceFixture.ts";
import { FixtureOrganizationMemberService } from "./services/organizationMemberServiceFixture.ts";
import { FixtureOutboxDlqService } from "./services/outboxDlqServiceFixture.ts";
import { FixtureOverviewService } from "./services/overviewServiceFixture.ts";
import { FixturePermissionService } from "./services/permissionServiceFixture.ts";
import { FixtureProjectAdminService } from "./services/projectAdminServiceFixture.ts";
import { DefaultProjectService } from "./services/projectServiceFixture.ts";
import { FixtureSearchService } from "./services/searchServiceFixture.ts";
import { FixtureSiteDistributionService } from "./services/siteDistributionServiceFixture.ts";
import { FixtureSiteRuntimeService } from "./services/siteRuntimeServiceFixture.ts";
import { FixtureSiteEntrypointService } from "./services/siteServiceFixture.ts";
import { FixtureSnippetService } from "./services/snippetServiceFixture.ts";
import { DefaultSpaceService } from "./services/spaceServiceFixture.ts";
import { FixtureTeamService } from "./services/teamServiceFixture.ts";
import { fixtureTransferService } from "./services/transferServiceFixture.ts";
import { FixtureTrashService } from "./services/trashServiceFixture.ts";
import { FixtureWebhookService } from "./services/webhookServiceFixture.ts";

/**
 * P8-T021: single dynamic entry for every `?demo=fixture` implementation and
 * fixture dataset. This module (and the 15k+ lines it aggregates) is only
 * reached through `loadDemoServices()`; the production graph never imports it
 * statically.
 */
export function createDemoServices() {
  const fixtureData = {
    organizations: FIXTURE_ORGS,
    user: FIXTURE_USER,
    projects: FIXTURE_PROJECTS,
    spaces: FIXTURE_SPACES,
    spaceFolders: FIXTURE_SPACE_FOLDERS,
    spaceDirectGrants: FIXTURE_SPACE_DIRECT_GRANTS,
    documents: FIXTURE_DOCUMENTS,
  };
  return {
    data: fixtureData,
    ai: (...args: ConstructorParameters<typeof FixtureAiService>) =>
      new FixtureAiService(...args),
    aiCrossEntity: () => fixtureAiCrossEntityService,
    annotation: () => fixtureAnnotationService,
    apiDefinition: (
      ...args: ConstructorParameters<typeof FixtureApiDefinitionService>
    ) => new FixtureApiDefinitionService(...args),
    apiToken: (...args: ConstructorParameters<typeof FixtureApiTokenService>) =>
      new FixtureApiTokenService(...args),
    asset: (...args: ConstructorParameters<typeof FixtureAssetService>) =>
      new FixtureAssetService(...args),
    auditLog: (...args: ConstructorParameters<typeof FixtureAuditLogService>) =>
      new FixtureAuditLogService(...args),
    cliDownload: (
      ...args: ConstructorParameters<typeof FixtureCliDownloadService>
    ) => new FixtureCliDownloadService(...args),
    document: (...args: ConstructorParameters<typeof DefaultDocumentService>) =>
      new DefaultDocumentService(...args),
    documentTemplate: (documentService?: ConsoleDocumentService) =>
      new FixtureDocumentTemplateService(documentService),
    drawing: (...args: ConstructorParameters<typeof FixtureDrawingService>) =>
      new FixtureDrawingService(...args),
    editor: (...args: ConstructorParameters<typeof FixtureEditorService>) =>
      new FixtureEditorService(...args),
    faq: (...args: ConstructorParameters<typeof FixtureFaqService>) =>
      new FixtureFaqService(...args),
    governance: (
      ...args: ConstructorParameters<typeof FixtureGovernanceService>
    ) => new FixtureGovernanceService(...args),
    identity: (...args: ConstructorParameters<typeof FixtureIdentityService>) =>
      new FixtureIdentityService(...args),
    onboarding: (
      ...args: ConstructorParameters<typeof FixtureOnboardingService>
    ) => new FixtureOnboardingService(...args),
    organizationMember: (
      ...args: ConstructorParameters<typeof FixtureOrganizationMemberService>
    ) => new FixtureOrganizationMemberService(...args),
    outboxDlq: (
      ...args: ConstructorParameters<typeof FixtureOutboxDlqService>
    ) => new FixtureOutboxDlqService(...args),
    overview: (...args: ConstructorParameters<typeof FixtureOverviewService>) =>
      new FixtureOverviewService(...args),
    permission: (
      ...args: ConstructorParameters<typeof FixturePermissionService>
    ) => new FixturePermissionService(...args),
    projectAdmin: (
      ...args: ConstructorParameters<typeof FixtureProjectAdminService>
    ) => new FixtureProjectAdminService(...args),
    project: (...args: ConstructorParameters<typeof DefaultProjectService>) =>
      new DefaultProjectService(...args),
    search: (...args: ConstructorParameters<typeof FixtureSearchService>) =>
      new FixtureSearchService(...args),
    siteDistribution: (
      ...args: ConstructorParameters<typeof FixtureSiteDistributionService>
    ) => new FixtureSiteDistributionService(...args),
    siteRuntime: (
      ...args: ConstructorParameters<typeof FixtureSiteRuntimeService>
    ) => new FixtureSiteRuntimeService(...args),
    siteEntrypoint: (
      ...args: ConstructorParameters<typeof FixtureSiteEntrypointService>
    ) => new FixtureSiteEntrypointService(...args),
    snippet: (...args: ConstructorParameters<typeof FixtureSnippetService>) =>
      new FixtureSnippetService(...args),
    space: (...args: ConstructorParameters<typeof DefaultSpaceService>) =>
      new DefaultSpaceService(...args),
    team: (...args: ConstructorParameters<typeof FixtureTeamService>) =>
      new FixtureTeamService(...args),
    transfer: () => fixtureTransferService,
    trash: (...args: ConstructorParameters<typeof FixtureTrashService>) =>
      new FixtureTrashService(...args),
    webhook: (...args: ConstructorParameters<typeof FixtureWebhookService>) =>
      new FixtureWebhookService(...args),
  };
}
