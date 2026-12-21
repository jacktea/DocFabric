import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { useAuth } from "../auth/AuthProvider.tsx";
import {
  aiCrossEntityService as defaultAiCrossEntityService,
  type AiCrossEntityService,
} from "./aiCrossEntityService.ts";
import { aiService as defaultAiService, type AiService } from "./aiService.ts";
import {
  HttpAnnotationService,
  type AnnotationService,
} from "./annotationService.ts";
import {
  HttpApiDefinitionService,
  type ApiDefinitionService,
} from "./apiDefinitionService.ts";
import {
  HttpApiTokenService,
  type ApiTokenService,
} from "./apiTokenService.ts";
import { HttpAssetService, type AssetService } from "./assetService.ts";
import {
  httpAuditLogService,
  type AuditLogService,
} from "./auditLogService.ts";
import {
  HttpCliDownloadService,
  type CliDownloadService,
} from "./cliDownloadService.ts";
import {
  demoServices,
  demoServicesReady,
  type DemoServices,
} from "./demoServices.ts";
import {
  defaultDocumentService,
  type DocumentService,
} from "./documentService.ts";
import {
  httpDocumentTemplateService,
  type DocumentTemplateService,
} from "./documentTemplateService.ts";
import { HttpDrawingService, type DrawingService } from "./drawingService.ts";
import { HttpEditorService, type EditorService } from "./editorService.ts";
import { HttpFaqService, type FaqService } from "./faqService.ts";
import { HttpGovernanceService } from "./governanceService.ts";
import type { GovernanceService } from "./governanceModel.ts";
import { DEFAULT_API_BASE_URL } from "./http.ts";
import {
  HttpIdentityService,
  type IdentityService,
} from "./identityService.ts";
import {
  HttpOnboardingService,
  type OnboardingService,
} from "./onboardingService.ts";
import {
  HttpOrganizationMemberService,
  type OrganizationMemberService,
} from "./organizationMemberService.ts";
import {
  httpOutboxDlqService,
  type OutboxDlqService,
} from "./outboxDlqService.ts";
import {
  organizationProfileService,
  type OrganizationProfileService,
} from "./organizationProfileService.ts";
import {
  HttpOverviewService,
  type OverviewService,
} from "./overviewService.ts";
import {
  HttpPermissionService,
  type PermissionService,
} from "./permissionService.ts";
import {
  HttpProjectAdminService,
  type ProjectAdminService,
} from "./projectAdminService.ts";
import {
  defaultProjectService,
  type ProjectService,
} from "./projectService.ts";
import { HttpSearchService, type SearchService } from "./searchService.ts";
import {
  HttpSiteDistributionService,
  type SiteDistributionService,
} from "./siteDistributionService.ts";
import {
  HttpSiteRuntimeService,
  type SiteRuntimeService,
} from "./siteRuntimeService.ts";
import {
  HttpSiteEntrypointService,
  HttpSiteService,
  type SiteEntrypointService,
  type SiteService,
} from "./siteService.ts";
import { HttpSnippetService, type SnippetService } from "./snippetService.ts";
import { HttpSpaceService, type SpaceService } from "./spaceService.ts";
import { HttpTeamService, type TeamService } from "./teamService.ts";
import {
  httpTransferService,
  type TransferService,
} from "./transferService.ts";
import { HttpTrashService, type TrashService } from "./trashService.ts";
import { HttpWebhookService, type WebhookService } from "./webhookService.ts";

export interface ConsoleServices {
  readonly demo: boolean;
  readonly ai: AiService;
  readonly aiCrossEntity: AiCrossEntityService;
  readonly annotation: AnnotationService;
  readonly apiDefinition: ApiDefinitionService;
  readonly apiToken: ApiTokenService;
  readonly asset: AssetService;
  readonly auditLog: AuditLogService;
  readonly cliDownload: CliDownloadService;
  readonly document: DocumentService;
  readonly documentTemplate: DocumentTemplateService;
  readonly drawing: DrawingService;
  readonly editor: EditorService;
  readonly faq: FaqService;
  readonly governance: GovernanceService;
  readonly identity: IdentityService;
  readonly onboarding: OnboardingService;
  readonly organizationMember: OrganizationMemberService;
  readonly organizationProfile: OrganizationProfileService;
  readonly outboxDlq: OutboxDlqService;
  readonly overview: OverviewService;
  readonly permission: PermissionService;
  readonly project: ProjectService;
  readonly projectAdmin: ProjectAdminService;
  readonly search: SearchService;
  readonly site: SiteService;
  readonly siteDistribution: SiteDistributionService;
  readonly siteEntrypoint: SiteEntrypointService;
  readonly siteRuntime: SiteRuntimeService;
  readonly snippet: SnippetService;
  readonly space: SpaceService;
  readonly team: TeamService;
  readonly transfer: TransferService;
  readonly trash: TrashService;
  createApiDefinition(
    ...args: Parameters<DemoServices["apiDefinition"]>
  ): ApiDefinitionService;
  createEditor(...args: Parameters<DemoServices["editor"]>): EditorService;
  createGovernance(
    ...args: Parameters<DemoServices["governance"]>
  ): GovernanceService;
  createOrganizationMember(
    ...args: Parameters<DemoServices["organizationMember"]>
  ): OrganizationMemberService;
  createPermission(
    ...args: Parameters<DemoServices["permission"]>
  ): PermissionService;
  createSiteDistribution(
    ...args: Parameters<DemoServices["siteDistribution"]>
  ): SiteDistributionService;
  createSiteEntrypoint(
    ...args: Parameters<DemoServices["siteEntrypoint"]>
  ): SiteEntrypointService;
  createSiteRuntime(
    ...args: Parameters<DemoServices["siteRuntime"]>
  ): SiteRuntimeService;
  createWebhook(...args: Parameters<DemoServices["webhook"]>): WebhookService;
}

interface LiveBag {
  ai?: AiService;
  aiCrossEntity?: AiCrossEntityService;
  annotation?: AnnotationService;
  apiDefinition?: ApiDefinitionService;
  apiToken?: ApiTokenService;
  asset?: AssetService;
  auditLog?: AuditLogService;
  cliDownload?: CliDownloadService;
  document?: DocumentService;
  documentTemplate?: DocumentTemplateService;
  drawing?: DrawingService;
  editor?: EditorService;
  faq?: FaqService;
  governance?: GovernanceService;
  identity?: IdentityService;
  onboarding?: OnboardingService;
  organizationMember?: OrganizationMemberService;
  organizationProfile?: OrganizationProfileService;
  outboxDlq?: OutboxDlqService;
  overview?: OverviewService;
  permission?: PermissionService;
  project?: ProjectService;
  projectAdmin?: ProjectAdminService;
  search?: SearchService;
  site?: SiteService;
  siteDistribution?: SiteDistributionService;
  siteEntrypoint?: SiteEntrypointService;
  siteRuntime?: SiteRuntimeService;
  snippet?: SnippetService;
  space?: SpaceService;
  team?: TeamService;
  transfer?: TransferService;
  trash?: TrashService;
  webhook?: WebhookService;
}

function stableCacheKey(prefix: string, args: unknown[]): string | null {
  if (args.length === 0) return prefix;
  try {
    return `${prefix}:${JSON.stringify(args)}`;
  } catch {
    return null;
  }
}

export function createConsoleServices(demo: boolean): ConsoleServices {
  const live: LiveBag = {};
  const resolved: Record<string, unknown> = {};

  function singleton<T>(key: string, create: () => T): T {
    if (!(key in resolved)) {
      resolved[key] = create();
    }
    return resolved[key] as T;
  }

  function scoped<T>(prefix: string, args: unknown[], create: () => T): T {
    if (!demo || args.length === 0) return create();
    const key = stableCacheKey(prefix, args);
    if (!key) return create();
    if (!(key in resolved)) {
      resolved[key] = create();
    }
    return resolved[key] as T;
  }

  const container: ConsoleServices = {
    demo,
    get ai() {
      return singleton("ai", () =>
        demo ? demoServices().ai() : (live.ai ??= defaultAiService),
      );
    },
    get aiCrossEntity() {
      return singleton("aiCrossEntity", () =>
        demo
          ? demoServices().aiCrossEntity()
          : (live.aiCrossEntity ??= defaultAiCrossEntityService),
      );
    },
    get annotation() {
      return singleton("annotation", () =>
        demo
          ? demoServices().annotation()
          : (live.annotation ??= new HttpAnnotationService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get apiDefinition() {
      return singleton("apiDefinition", () =>
        demo
          ? demoServices().apiDefinition()
          : (live.apiDefinition ??= new HttpApiDefinitionService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get apiToken() {
      return singleton("apiToken", () =>
        demo
          ? demoServices().apiToken()
          : (live.apiToken ??= new HttpApiTokenService(DEFAULT_API_BASE_URL)),
      );
    },
    get asset() {
      return singleton("asset", () =>
        demo
          ? demoServices().asset()
          : (live.asset ??= new HttpAssetService(DEFAULT_API_BASE_URL)),
      );
    },
    get auditLog() {
      return singleton("auditLog", () =>
        demo
          ? demoServices().auditLog()
          : (live.auditLog ??= httpAuditLogService),
      );
    },
    get cliDownload() {
      return singleton("cliDownload", () =>
        demo
          ? demoServices().cliDownload()
          : (live.cliDownload ??= new HttpCliDownloadService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get document() {
      return singleton("document", () =>
        demo
          ? demoServices().document()
          : (live.document ??= defaultDocumentService),
      );
    },
    get documentTemplate() {
      return singleton("documentTemplate", () =>
        demo
          ? demoServices().documentTemplate(container.document)
          : (live.documentTemplate ??= httpDocumentTemplateService),
      );
    },
    get drawing() {
      return singleton("drawing", () =>
        demo
          ? demoServices().drawing()
          : (live.drawing ??= new HttpDrawingService(DEFAULT_API_BASE_URL)),
      );
    },
    get editor() {
      return singleton("editor", () =>
        demo
          ? demoServices().editor()
          : (live.editor ??= new HttpEditorService(DEFAULT_API_BASE_URL, "")),
      );
    },
    get faq() {
      return singleton("faq", () =>
        demo
          ? demoServices().faq()
          : (live.faq ??= new HttpFaqService(DEFAULT_API_BASE_URL)),
      );
    },
    get governance() {
      return singleton("governance", () =>
        demo
          ? demoServices().governance()
          : (live.governance ??= new HttpGovernanceService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get identity() {
      return singleton("identity", () =>
        demo
          ? demoServices().identity()
          : (live.identity ??= new HttpIdentityService(DEFAULT_API_BASE_URL)),
      );
    },
    get onboarding() {
      return singleton("onboarding", () =>
        demo
          ? demoServices().onboarding()
          : (live.onboarding ??= new HttpOnboardingService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get organizationMember() {
      return singleton("organizationMember", () =>
        demo
          ? demoServices().organizationMember()
          : (live.organizationMember ??= new HttpOrganizationMemberService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get organizationProfile() {
      return singleton(
        "organizationProfile",
        () => (live.organizationProfile ??= organizationProfileService),
      );
    },
    get outboxDlq() {
      return singleton("outboxDlq", () =>
        demo
          ? demoServices().outboxDlq()
          : (live.outboxDlq ??= httpOutboxDlqService),
      );
    },
    get overview() {
      return singleton("overview", () =>
        demo
          ? demoServices().overview()
          : (live.overview ??= new HttpOverviewService(DEFAULT_API_BASE_URL)),
      );
    },
    get permission() {
      return singleton("permission", () =>
        demo
          ? demoServices().permission()
          : (live.permission ??= new HttpPermissionService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get project() {
      return singleton("project", () =>
        demo
          ? demoServices().project()
          : (live.project ??= defaultProjectService),
      );
    },
    get projectAdmin() {
      return singleton("projectAdmin", () =>
        demo
          ? demoServices().projectAdmin()
          : (live.projectAdmin ??= new HttpProjectAdminService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get search() {
      return singleton("search", () =>
        demo
          ? demoServices().search()
          : (live.search ??= new HttpSearchService(DEFAULT_API_BASE_URL)),
      );
    },
    get site() {
      return singleton(
        "site",
        () => (live.site ??= new HttpSiteService(DEFAULT_API_BASE_URL)),
      );
    },
    get siteDistribution() {
      return singleton("siteDistribution", () =>
        demo
          ? demoServices().siteDistribution()
          : (live.siteDistribution ??= new HttpSiteDistributionService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get siteEntrypoint() {
      return singleton("siteEntrypoint", () =>
        demo
          ? demoServices().siteEntrypoint()
          : (live.siteEntrypoint ??= new HttpSiteEntrypointService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get siteRuntime() {
      return singleton("siteRuntime", () =>
        demo
          ? demoServices().siteRuntime()
          : (live.siteRuntime ??= new HttpSiteRuntimeService(
              DEFAULT_API_BASE_URL,
            )),
      );
    },
    get snippet() {
      return singleton("snippet", () =>
        demo
          ? demoServices().snippet()
          : (live.snippet ??= new HttpSnippetService(DEFAULT_API_BASE_URL)),
      );
    },
    get space() {
      return singleton("space", () =>
        demo
          ? demoServices().space()
          : (live.space ??= new HttpSpaceService(DEFAULT_API_BASE_URL)),
      );
    },
    get team() {
      return singleton("team", () =>
        demo
          ? demoServices().team()
          : (live.team ??= new HttpTeamService(DEFAULT_API_BASE_URL)),
      );
    },
    get transfer() {
      return singleton("transfer", () =>
        demo
          ? demoServices().transfer()
          : (live.transfer ??= httpTransferService),
      );
    },
    get trash() {
      return singleton("trash", () =>
        demo
          ? demoServices().trash()
          : (live.trash ??= new HttpTrashService(DEFAULT_API_BASE_URL)),
      );
    },

    createApiDefinition(...args) {
      return scoped("apiDefinition", args, () =>
        demo ? demoServices().apiDefinition(...args) : container.apiDefinition,
      );
    },
    createEditor(...args) {
      return scoped("editor", args, () =>
        demo ? demoServices().editor(...args) : container.editor,
      );
    },
    createGovernance(...args) {
      return scoped("governance", args, () =>
        demo ? demoServices().governance(...args) : container.governance,
      );
    },
    createOrganizationMember(...args) {
      return scoped("organizationMember", args, () =>
        demo
          ? demoServices().organizationMember(...args)
          : container.organizationMember,
      );
    },
    createPermission(...args) {
      return scoped("permission", args, () =>
        demo ? demoServices().permission(...args) : container.permission,
      );
    },
    createSiteDistribution(...args) {
      return scoped("siteDistribution", args, () =>
        demo
          ? demoServices().siteDistribution(...args)
          : container.siteDistribution,
      );
    },
    createSiteEntrypoint(...args) {
      return scoped("siteEntrypoint", args, () =>
        demo
          ? demoServices().siteEntrypoint(...args)
          : container.siteEntrypoint,
      );
    },
    createSiteRuntime(...args) {
      return scoped("siteRuntime", args, () =>
        demo ? demoServices().siteRuntime(...args) : container.siteRuntime,
      );
    },
    createWebhook(...args) {
      return scoped("webhook", args, () =>
        demo
          ? demoServices().webhook(...args)
          : (live.webhook ??= new HttpWebhookService(DEFAULT_API_BASE_URL)),
      );
    },
  };

  return container;
}

const defaultLiveServices = createConsoleServices(false);

const ConsoleServicesContext = createContext<ConsoleServices | null>(null);

export interface ConsoleServicesProviderProps {
  demo?: boolean;
  services?: ConsoleServices;
  children?: ReactNode;
}

export function ConsoleServicesProvider({
  demo,
  services,
  children,
}: ConsoleServicesProviderProps) {
  const auth = useAuth();
  const effectiveDemo = demo ?? auth.demo;
  const value = useMemo<ConsoleServices>(
    () =>
      services ??
      (effectiveDemo ? createConsoleServices(true) : defaultLiveServices),
    [services, effectiveDemo],
  );
  return createElement(ConsoleServicesContext.Provider, { value }, children);
}

/**
 * Consume container-provided ConsoleServices (falling back cleanly outside
 * `ConsoleServicesProvider` for isolated component/SSR tests). Passing an
 * explicit boolean override selects matching demo vs live services without
 * loading fixture bundles in production mode.
 */
export function useConsoleServices(demoOverride?: boolean): ConsoleServices {
  const ctx = useContext(ConsoleServicesContext);
  const auth = useAuth();
  const targetDemo = demoOverride ?? ctx?.demo ?? auth.demo;
  return useMemo(() => {
    if (ctx && ctx.demo === targetDemo) return ctx;
    return targetDemo ? createConsoleServices(true) : defaultLiveServices;
  }, [ctx, targetDemo]);
}

/**
 * Fixture-only document title resolver for snippet reference previews; returns
 * null in real sessions without statically importing `fixtures/mockData.ts`.
 */
export function demoDocumentTitle(documentId: string): string | null {
  const docs = demoServicesReady() ? demoServices().data.documents : null;
  return docs?.find((d) => d.id === documentId)?.title ?? null;
}
