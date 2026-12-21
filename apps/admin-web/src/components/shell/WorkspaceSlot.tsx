import React, { useCallback, useEffect, useState } from "react";
import { Card, CardContent, ConsoleIcon } from "@docfabric/ui";
import type { Project, SpaceItem } from "../../types.ts";
import type { ProjectAiSettings } from "../../services/aiService.ts";
import { PROJECT_NAV_ITEMS } from "../../constants/navigation.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { PageShell } from "../patterns/PageHeader.tsx";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
const TemplateLibraryView = React.lazy(() =>
  import("../templates/TemplateLibraryView.tsx").then((m) => ({
    default: m.TemplateLibraryView,
  })),
);
const TemplateEditorView = React.lazy(() =>
  import("../templates/TemplateEditorView.tsx").then((m) => ({
    default: m.TemplateEditorView,
  })),
);
const SpaceListView = React.lazy(() =>
  import("../spaces/SpaceListView.tsx").then((m) => ({
    default: m.SpaceListView,
  })),
);
const SpaceWorkspaceView = React.lazy(() =>
  import("../spaces/SpaceWorkspaceView.tsx").then((m) => ({
    default: m.SpaceWorkspaceView,
  })),
);
const DocumentDeepLinkResolver = React.lazy(() =>
  import("./DocumentDeepLinkResolver.tsx").then((m) => ({
    default: m.DocumentDeepLinkResolver,
  })),
);
const AssetManagementView = React.lazy(() =>
  import("../assets/AssetManagementView.tsx").then((m) => ({
    default: m.AssetManagementView,
  })),
);
import {
  buildProjectSectionHash,
  buildSpaceDocHash,
  buildSpaceFolderHash,
  buildSpaceWorkspaceHash,
  buildSpacesListHash,
  buildTemplatesHash,
  buildTemplateEditorHash,
  type ParsedProjectRoute,
  type SpaceWorkspaceTab,
} from "../../utils/projectRoutes.ts";
import type { FixtureApiDefinitionScenario } from "../../services/apiDefinitionService.ts";
import type { ApiDefinitionRole } from "../api/apiDefinitionList.ts";
const SiteManagementView = React.lazy(() =>
  import("../sites/SiteManagementView.tsx").then((m) => ({
    default: m.SiteManagementView,
  })),
);
const SnippetManagementView = React.lazy(() =>
  import("../snippets/SnippetManagementView.tsx").then((module) => ({
    default: module.SnippetManagementView,
  })),
);
const SnippetEditorView = React.lazy(() =>
  import("../snippets/SnippetEditorView.tsx").then((module) => ({
    default: module.SnippetEditorView,
  })),
);
const ProjectSettingsView = React.lazy(() =>
  import("../settings/ProjectSettingsView.tsx").then((module) => ({
    default: module.ProjectSettingsView,
  })),
);
const ProjectNotificationsView = React.lazy(() =>
  import("../notifications/OrganizationNotificationsView.tsx").then(
    (module) => ({ default: module.ProjectNotificationsView }),
  ),
);
const AuditLogsView = React.lazy(() =>
  import("../audit/AuditLogsView.tsx").then((module) => ({
    default: module.AuditLogsView,
  })),
);
const MembersPermissionsView = React.lazy(() =>
  import("../members/MembersPermissionsView.tsx").then((module) => ({
    default: module.MembersPermissionsView,
  })),
);
const ProjectOverviewView = React.lazy(() =>
  import("../overview/ProjectOverviewView.tsx").then((module) => ({
    default: module.ProjectOverviewView,
  })),
);
const ProjectSearchView = React.lazy(() =>
  import("../search/ProjectSearchView.tsx").then((module) => ({
    default: module.ProjectSearchView,
  })),
);
const FaqManagementView = React.lazy(() =>
  import("../faqs/FaqManagementView.tsx").then((module) => ({
    default: module.FaqManagementView,
  })),
);
const ApiDefinitionManagementView = React.lazy(() =>
  import("../api/ApiDefinitionManagementView.tsx").then((module) => ({
    default: module.ApiDefinitionManagementView,
  })),
);
const ApiDefinitionDetailView = React.lazy(() =>
  import("../api/ApiDefinitionDetailView.tsx").then((module) => ({
    default: module.ApiDefinitionDetailView,
  })),
);
const FaqEditorView = React.lazy(() =>
  import("../faqs/FaqEditorView.tsx").then((module) => ({
    default: module.FaqEditorView,
  })),
);
const AnalyticsDashboardView = React.lazy(() =>
  import("../analytics/AnalyticsDashboardView.tsx").then((module) => ({
    default: module.AnalyticsDashboardView,
  })),
);
const GovernanceDashboardView = React.lazy(() =>
  import("../governance/GovernanceDashboardView.tsx").then((module) => ({
    default: module.GovernanceDashboardView,
  })),
);

interface WorkspaceSlotProps {
  currentProject: Project;
  organizationName?: string;
  demo: boolean;
  /** Organization administrator: may manage Project-scoped notification subscriptions. */
  organizationAdministrator?: boolean;
  activeRoute: string;
  parsedRoute?: ParsedProjectRoute;
  searchFocusRequest: number;
  initialCreateOpen?: boolean;
  initialSpaceId?: string | null;
  writableSpaces?: SpaceItem[];
  projectAiSettings?: ProjectAiSettings | null;
  registerSpaceSettingsLeave?: (check: (() => boolean) | null) => void;
  initialSpaceTab?: SpaceWorkspaceTab;
  onSyncRouteFromHash?: () => void;
}

function slotLoadingFallback(label: string) {
  return <AsyncState state="loading" variant="compact" loadingLabel={label} />;
}

const RetiredDocumentsRedirect: React.FC<{
  targetHash: string;
  onRedirected: (hash: string) => void;
}> = ({ targetHash, onRedirected }) => {
  useEffect(() => {
    window.history.replaceState(window.history.state, "", `#${targetHash}`);
    onRedirected(`#${targetHash}`);
  }, [targetHash, onRedirected]);
  return slotLoadingFallback("正在跳转到目标工作区…");
};

export const WorkspaceSlot: React.FC<WorkspaceSlotProps> = ({
  currentProject,
  organizationName,
  demo,
  organizationAdministrator = false,
  activeRoute,
  parsedRoute,
  searchFocusRequest,
  initialCreateOpen = false,
  initialSpaceId = null,
  initialSpaceTab = "workspace",
  writableSpaces,
  projectAiSettings,
  registerSpaceSettingsLeave,
  onSyncRouteFromHash,
}) => {
  const currentNav = PROJECT_NAV_ITEMS.find((item) => item.id === activeRoute);
  const [fallbackHash, setFallbackHash] = useState(window.location.hash);
  React.useEffect(() => {
    if (parsedRoute) return;
    const update = () => setFallbackHash(window.location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, [parsedRoute]);
  // Derive route/query from AppRoot's `parsedRoute` when provided so
  // `activeRoute` and query parameters stay atomically synchronized during
  // hashchange transitions (avoids stale query reads in intermediate commits).
  const editorHash = parsedRoute
    ? `${parsedRoute.route}/${parsedRoute.spaceId ?? ""}/${parsedRoute.documentId ?? ""}/${parsedRoute.deepLinkDocumentId ?? ""}?${parsedRoute.queryString}`
    : fallbackHash;
  const editorParams = React.useMemo(
    () =>
      parsedRoute
        ? new URLSearchParams(parsedRoute.queryString)
        : new URLSearchParams(fallbackHash.split("?")[1] ?? ""),
    [parsedRoute, fallbackHash],
  );
  // Single demo source: the project shell's fixture flag OR `?demo=fixture`
  // carried in the current hash. Every child view receives the same value.
  const pageDemo = demo || editorParams.get("demo") === "fixture";
  const handleSelectSpace = useCallback(
    (spaceId: string, tab: SpaceWorkspaceTab = "workspace") => {
      window.location.hash = buildSpaceWorkspaceHash(
        currentProject.id,
        spaceId,
        {
          tab,
          demo: pageDemo,
        },
      );
    },
    [currentProject.id, pageDemo],
  );

  const syncAfterReplace = useCallback(
    (hash: string) => {
      if (!parsedRoute) setFallbackHash(hash);
      onSyncRouteFromHash?.();
    },
    [parsedRoute, onSyncRouteFromHash],
  );
  const handleDeepLinkResolved = useCallback(() => {
    syncAfterReplace(window.location.hash);
  }, [syncAfterReplace]);
  const applySpaceNavigationHash = useCallback(
    (nextHash: string, replace?: boolean) => {
      if (replace) {
        window.history.replaceState(window.history.state, "", `#${nextHash}`);
        syncAfterReplace(`#${nextHash}`);
      } else {
        window.location.hash = nextHash;
      }
    },
    [syncAfterReplace],
  );
  const handleDeepLinkNavigate = useCallback(
    (targetSpaceId: string, docId: string, locale?: string) => {
      window.location.hash = buildSpaceDocHash({
        projectId: currentProject.id,
        spaceId: targetSpaceId,
        documentId: docId,
        locale,
        demo: pageDemo ? "fixture" : false,
      });
    },
    [currentProject.id, pageDemo],
  );
  const handleDeepLinkBack = useCallback(() => {
    window.location.hash = buildSpacesListHash(currentProject.id, {
      demo: pageDemo,
    });
  }, [currentProject.id, pageDemo]);

  // P2-T014 Project Overview 真实聚合（对应原型 48767a8c08654052b7a7f1d3e6bee3e4 本地语义修正版）。
  // 原 P0-T016 锁定工作区占位的设计来源声明已移入 docs/issues/evidence/P2-T014.md；
  // 锁定壳约束（导航隔离 / 无持久创建 CTA / 无 AI 协同占位）由 Shell 与不变量测试继续守护。
  if (activeRoute === "overview") {
    const overviewDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载项目总览…")}>
        <ProjectOverviewView
          key={currentProject.id}
          currentProject={currentProject}
          demo={overviewDemo}
        />
      </React.Suspense>
    );
  }

  if (activeRoute === "analytics") {
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载访问分析")}>
        <AnalyticsDashboardView
          key={`${currentProject.id}/${demo}`}
          projectId={currentProject.id}
          demo={demo}
        />
      </React.Suspense>
    );
  }

  // P8-T003 project-level content governance. The entry lives in the Project
  // Overview summary bar, matching the approved information architecture.
  if (activeRoute === "governance") {
    const governanceDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载内容治理…")}>
        <GovernanceDashboardView
          key={`${currentProject.id}/${governanceDemo}/${editorParams.get("scenario") ?? ""}`}
          currentProject={currentProject}
          demo={governanceDemo}
          scenario={editorParams.get("scenario") ?? ""}
        />
      </React.Suspense>
    );
  }

  if (activeRoute === "sites") {
    const sitesDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载发布站点…")}>
        <SiteManagementView
          key={currentProject.id}
          currentProject={currentProject}
          demo={sitesDemo}
          initialSiteId={editorParams.get("siteId")}
          // P3-T013 引导串联深链：?create=open 直开新建对话，?siteTab= 一步到达目标 tab。
          initialCreateOpen={editorParams.get("create") === "open"}
          initialSiteTab={editorParams.get("siteTab")}
        />
      </React.Suspense>
    );
  }

  if (activeRoute === "templates") {
    const activeTemplateId =
      parsedRoute?.templateId ?? editorParams.get("templateId");
    const openDocument = (doc: {
      id: string;
      spaceId: string;
      locales: string[];
      variants: Array<{ locale: string }>;
    }) => {
      const displayedLocale =
        doc.variants.find(
          (variant) => variant.locale === currentProject.defaultLocale,
        )?.locale ??
        doc.locales[0] ??
        currentProject.defaultLocale ??
        "zh-CN";
      window.location.hash = buildSpaceDocHash({
        projectId: currentProject.id,
        spaceId: doc.spaceId,
        documentId: doc.id,
        locale: displayedLocale,
        demo: pageDemo ? "editor" : false,
      });
    };
    if (activeTemplateId) {
      return (
        <React.Suspense fallback={slotLoadingFallback("正在加载模板编辑器…")}>
          <TemplateEditorView
            key={`${currentProject.id}/${activeTemplateId}/${pageDemo}`}
            currentProject={currentProject}
            templateId={activeTemplateId}
            spaces={writableSpaces}
            demo={pageDemo}
            registerLeave={registerSpaceSettingsLeave}
            onBack={() => {
              window.location.hash = buildTemplatesHash(currentProject.id, {
                demo: pageDemo,
              });
            }}
            onOpenTemplate={(nextTemplateId) => {
              window.location.hash = buildTemplateEditorHash(
                currentProject.id,
                nextTemplateId,
                { demo: pageDemo },
              );
            }}
            onOpenDocument={openDocument}
          />
        </React.Suspense>
      );
    }
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载模板库…")}>
        <TemplateLibraryView
          key={`${currentProject.id}/${pageDemo}`}
          currentProject={currentProject}
          spaces={writableSpaces}
          demo={pageDemo}
          initialCreateDocOpen={editorParams.get("createDoc") === "open"}
          onOpenTemplate={(nextTemplateId) => {
            window.location.hash = buildTemplateEditorHash(
              currentProject.id,
              nextTemplateId,
              { demo: pageDemo },
            );
          }}
          onOpenDocument={openDocument}
        />
      </React.Suspense>
    );
  }

  if (activeRoute === "documents") {
    const deepLinkDocId =
      parsedRoute?.deepLinkDocumentId ?? editorParams.get("documentId");
    if (deepLinkDocId) {
      return (
        <React.Suspense fallback={slotLoadingFallback("正在解析文档深链…")}>
          <DocumentDeepLinkResolver
            key={`${currentProject.id}/${deepLinkDocId}/${editorHash}`}
            currentProject={currentProject}
            documentId={deepLinkDocId}
            query={editorParams}
            demo={demo}
            writableSpaces={writableSpaces}
            onResolvedToSpace={handleDeepLinkResolved}
            onNavigateSpaceDoc={handleDeepLinkNavigate}
            onBackToDocuments={handleDeepLinkBack}
          />
        </React.Suspense>
      );
    }
    const redirectTarget =
      editorParams.get("createMode") === "template"
        ? buildTemplatesHash(currentProject.id, {
            demo: pageDemo,
            createDoc: true,
          })
        : buildSpacesListHash(currentProject.id, { demo: pageDemo });
    return (
      <RetiredDocumentsRedirect
        targetHash={redirectTarget}
        onRedirected={syncAfterReplace}
      />
    );
  }

  if (activeRoute === "spaces") {
    const effectiveSpaceId =
      parsedRoute?.spaceId ?? initialSpaceId ?? editorParams.get("spaceId");
    const effectiveSpaceTab: SpaceWorkspaceTab =
      parsedRoute?.spaceTab ?? initialSpaceTab ?? "workspace";
    const selectedDocId = parsedRoute?.documentId ?? null;
    const selectedFolderId = parsedRoute?.folderId ?? null;
    const reviewMode =
      parsedRoute?.reviewMode ?? editorParams.get("mode") === "review";

    if (effectiveSpaceId) {
      return (
        <React.Suspense fallback={slotLoadingFallback("正在加载知识空间…")}>
          <SpaceWorkspaceView
            key={`${currentProject.id}/${effectiveSpaceId}`}
            currentProject={currentProject}
            spaceId={effectiveSpaceId}
            activeTab={effectiveSpaceTab}
            selectedDocumentId={selectedDocId}
            selectedFolderId={selectedFolderId}
            selectedLocale={editorParams.get("locale") ?? undefined}
            reviewMode={reviewMode}
            reviewIntent={editorParams.get("intent") === "governance_review"}
            routeQuery={editorParams}
            writableSpaces={writableSpaces}
            projectAiSettings={projectAiSettings}
            initialSubtreeRootNodeId={editorParams.get("subtree") ?? undefined}
            demo={pageDemo}
            registerSpaceSettingsLeave={registerSpaceSettingsLeave}
            onBackToList={() => {
              window.location.hash = buildSpacesListHash(currentProject.id, {
                demo: pageDemo,
              });
            }}
            onSelectTab={(tab, opts) => {
              window.location.hash = buildSpaceWorkspaceHash(
                currentProject.id,
                effectiveSpaceId,
                {
                  tab,
                  locale: opts?.locale ?? editorParams.get("locale"),
                  subtree: opts?.subtree,
                  demo: pageDemo,
                },
              );
            }}
            onSelectDocument={(documentId, opts) => {
              const nextHash = buildSpaceDocHash({
                projectId: currentProject.id,
                spaceId: effectiveSpaceId,
                documentId,
                locale: opts?.locale,
                review: opts?.reviewMode,
                blockId: opts?.blockId,
                referenceType: opts?.referenceType,
                targetId: opts?.targetId,
                anchor: opts?.anchor,
                revision: opts?.revision,
                view: opts?.view,
                demo: pageDemo,
              });
              applySpaceNavigationHash(nextHash, opts?.replace);
            }}
            onSelectFolder={(folderId, opts) => {
              const nextHash = buildSpaceFolderHash(
                currentProject.id,
                effectiveSpaceId,
                folderId,
                {
                  demo: pageDemo,
                  locale: opts?.locale ?? editorParams.get("locale"),
                },
              );
              applySpaceNavigationHash(nextHash, opts?.replace);
            }}
            onSelectSpaceRoot={(opts) => {
              const nextHash = buildSpaceWorkspaceHash(
                currentProject.id,
                effectiveSpaceId,
                {
                  tab: "workspace",
                  locale: opts?.locale ?? editorParams.get("locale"),
                  demo: pageDemo,
                },
              );
              applySpaceNavigationHash(nextHash, opts?.replace);
            }}
            onNavigateSpaceDoc={(targetSpaceId, docId, locale) => {
              window.location.hash = buildSpaceDocHash({
                projectId: currentProject.id,
                spaceId: targetSpaceId,
                documentId: docId,
                locale,
                demo: pageDemo,
              });
            }}
          />
        </React.Suspense>
      );
    }
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载知识空间列表…")}>
        <SpaceListView
          key={currentProject.id}
          currentProject={currentProject}
          demo={pageDemo}
          autoOpenCreate={
            initialCreateOpen || editorParams.get("create") === "open"
          }
          onSelectSpace={handleSelectSpace}
        />
      </React.Suspense>
    );
  }

  // P2-T009 素材库、上传与选择器 (对应原型 f5f6ecadf7ca4b28b1e19c302a8c1a86)
  if (activeRoute === "assets") {
    const assetsDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载素材库…")}>
        <AssetManagementView
          currentProject={currentProject}
          demo={assetsDemo}
        />
      </React.Suspense>
    );
  }

  // P2-T010 Snippet 管理、编辑与引用升级 (对应原型 63686ade1939488ba596880a439ccb65 / ede9c4384b9646c786fbd4deb1dfd8a9)
  if (activeRoute === "snippets") {
    const snippetsDemo = pageDemo;
    const snippetId = editorParams.get("snippetId");
    if (snippetId)
      return (
        <React.Suspense
          fallback={slotLoadingFallback("正在加载复用内容编辑器…")}
        >
          <SnippetEditorView
            key={`${currentProject.id}/${snippetId}/${editorParams.get("locale") ?? currentProject.defaultLocale ?? "zh-CN"}/${snippetsDemo}`}
            projectId={currentProject.id}
            snippetId={snippetId}
            initialLocale={editorParams.get("locale") ?? undefined}
            defaultLocale={currentProject.defaultLocale}
            demo={snippetsDemo}
            onBack={() => {
              window.location.hash = buildProjectSectionHash(
                currentProject.id,
                "snippets",
                { demo: snippetsDemo },
              );
            }}
            onOpenDocument={(documentId) => {
              window.location.hash = buildSpaceDocHash({
                projectId: currentProject.id,
                documentId,
                demo: snippetsDemo ? "fixture" : false,
              });
            }}
          />
        </React.Suspense>
      );
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载复用内容…")}>
        <SnippetManagementView
          key={`${currentProject.id}/${snippetsDemo}`}
          currentProject={currentProject}
          demo={snippetsDemo}
          initialPreviewSnippetId={editorParams.get("selected") ?? undefined}
          onOpenEditor={(id, locale) => {
            window.location.hash = buildProjectSectionHash(
              currentProject.id,
              "snippets",
              { demo: snippetsDemo, query: { snippetId: id, locale } },
            );
          }}
          onOpenDocument={(documentId) => {
            window.location.hash = buildSpaceDocHash({
              projectId: currentProject.id,
              documentId,
              demo: snippetsDemo ? "fixture" : false,
            });
          }}
        />
      </React.Suspense>
    );
  }

  // P2-T011 项目设置 (对应原型 8c2535dcecfb4c51a60002373fcbfb38)
  if (activeRoute === "settings") {
    const routeDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载项目设置…")}>
        <ProjectSettingsView
          key={currentProject.id}
          currentProject={currentProject}
          organizationName={organizationName}
          registerLeave={registerSpaceSettingsLeave}
          demo={routeDemo}
        />
      </React.Suspense>
    );
  }

  // P2-T012 基础成员与有效权限 UI (对应原型 0b523ac9fb0c4e389336e37402f5789f)
  if (activeRoute === "members") {
    const membersDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载成员与权限…")}>
        <MembersPermissionsView
          currentProject={currentProject}
          demo={membersDemo}
        />
      </React.Suspense>
    );
  }

  // P5-T003 FAQ 管理与结构化编辑（对应选定原型 ada5d479…/4015591… 冻结修正版）。
  // ?faqId= 进入编辑器；?demo=fixture 保留离线旅程。
  if (activeRoute === "faq") {
    const faqDemo = pageDemo;
    const faqId = editorParams.get("faqId");
    if (faqId)
      return (
        <React.Suspense fallback={slotLoadingFallback("正在加载 FAQ 编辑器…")}>
          <FaqEditorView
            key={`${currentProject.id}/${faqId}/${editorParams.get("locale") ?? currentProject.defaultLocale ?? "zh-CN"}/${faqDemo}`}
            projectId={currentProject.id}
            faqId={faqId}
            initialLocale={editorParams.get("locale") ?? undefined}
            defaultLocale={currentProject.defaultLocale}
            projectRole={currentProject.role}
            projectArchived={currentProject.status === "archived"}
            demo={faqDemo}
            onBack={() => {
              window.location.hash = buildProjectSectionHash(
                currentProject.id,
                "faq",
                { demo: faqDemo },
              );
            }}
            onOpenDocument={(documentId) => {
              window.location.hash = buildSpaceDocHash({
                projectId: currentProject.id,
                documentId,
                demo: faqDemo ? "fixture" : false,
              });
            }}
          />
        </React.Suspense>
      );
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载 FAQ…")}>
        <FaqManagementView
          key={`${currentProject.id}/${faqDemo}`}
          currentProject={currentProject}
          projectAiSettings={projectAiSettings}
          demo={faqDemo}
          onOpenEditor={(id, faqLocale) => {
            window.location.hash = buildProjectSectionHash(
              currentProject.id,
              "faq",
              { demo: faqDemo, query: { faqId: id, locale: faqLocale } },
            );
          }}
        />
      </React.Suspense>
    );
  }

  // P3-T068 项目「通知」：项目级订阅与投递记录，权限跟随项目管理员。
  if (activeRoute === "notifications") {
    const notificationsDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载通知…")}>
        <ProjectNotificationsView
          key={`${currentProject.id}/${notificationsDemo}`}
          currentProject={currentProject}
          demo={notificationsDemo}
          canManage={
            notificationsDemo ||
            currentProject.role === "administrator" ||
            organizationAdministrator
          }
        />
      </React.Suspense>
    );
  }

  // P8-T038 项目「审计日志」：仅项目管理员或组织管理员可读可导出，归档项目只读保留。
  if (activeRoute === "audit-logs") {
    const auditDemo = pageDemo;
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载审计日志…")}>
        <AuditLogsView
          key={`${currentProject.id}/${auditDemo}`}
          scopeKind="project"
          currentProject={currentProject}
          demo={auditDemo}
          canManage={
            auditDemo ||
            currentProject.role === "administrator" ||
            organizationAdministrator
          }
        />
      </React.Suspense>
    );
  }

  // P4-T003 管理端搜索 UI (对应选定原型 ce18655b44aa48dd935183fc8eae0953 本地语义修正版)
  if (activeRoute === "search") {
    const searchDemo = pageDemo;
    const initialTerm = editorParams.get("q") || "";
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载项目搜索…")}>
        <ProjectSearchView
          key={`${currentProject.id}/${editorHash}`}
          currentProject={currentProject}
          demo={searchDemo}
          initialSearchTerm={initialTerm}
          focusRequest={searchFocusRequest}
        />
      </React.Suspense>
    );
  }

  // P6-T003 API 定义管理、概览、修订与设置/导入
  // (对应选定原型 a44b3ca3… / 33fdcd0a… / af237d43… / cf08eb88…)。
  // ?apiDefinitionId= 进入详情；?demo=fixture 保留离线旅程。
  if (activeRoute === "api") {
    const apiDemo = pageDemo;
    const apiDefinitionId = editorParams.get("apiDefinitionId");
    const roleParam = editorParams.get("role");
    const scenarioParam = editorParams.get("scenario");
    const demoRole =
      roleParam === "administrator" ||
      roleParam === "editor" ||
      roleParam === "reviewer" ||
      roleParam === "viewer"
        ? (roleParam as ApiDefinitionRole)
        : undefined;
    const demoScenario =
      scenarioParam === "auth" ||
      scenarioParam === "forbidden" ||
      scenarioParam === "empty" ||
      scenarioParam === "conflict"
        ? (scenarioParam as FixtureApiDefinitionScenario)
        : "";
    const basePath = buildProjectSectionHash(currentProject.id, "api");
    const baseParams = new URLSearchParams();
    if (apiDemo) baseParams.set("demo", "fixture");
    if (demoRole) baseParams.set("role", demoRole);
    if (demoScenario) baseParams.set("scenario", demoScenario);
    const baseQuery = baseParams.toString();
    const withQuery = (extra: Record<string, string> = {}) => {
      const params = new URLSearchParams(baseQuery);
      for (const [key, value] of Object.entries(extra)) params.set(key, value);
      const query = params.toString();
      return `${basePath}${query ? `?${query}` : ""}`;
    };
    if (apiDefinitionId)
      return (
        <React.Suspense
          fallback={slotLoadingFallback("正在加载 API 定义详情…")}
        >
          <ApiDefinitionDetailView
            key={`${currentProject.id}/${apiDefinitionId}/${apiDemo}/${demoRole ?? ""}/${demoScenario}`}
            currentProject={currentProject}
            apiDefinitionId={apiDefinitionId}
            demo={apiDemo}
            demoRole={demoRole}
            demoScenario={demoScenario}
            projectAiSettings={projectAiSettings}
            initialTab={
              editorParams.get("apiTab") === "revisions"
                ? "revisions"
                : editorParams.get("apiTab") === "interfaces"
                  ? "interfaces"
                  : editorParams.get("apiTab") === "models"
                    ? "models"
                    : editorParams.get("apiTab") === "security"
                      ? "security"
                      : editorParams.get("apiTab") === "settings"
                        ? "settings"
                        : "overview"
            }
            onBack={() => {
              window.location.hash = withQuery();
            }}
          />
        </React.Suspense>
      );
    return (
      <React.Suspense fallback={slotLoadingFallback("正在加载 API 定义…")}>
        <ApiDefinitionManagementView
          key={`${currentProject.id}/${apiDemo}/${demoRole ?? ""}/${demoScenario}`}
          currentProject={currentProject}
          demo={apiDemo}
          demoRole={demoRole}
          demoScenario={demoScenario}
          onOpenDefinition={(id, tab) => {
            window.location.hash = withQuery({
              apiDefinitionId: id,
              ...(tab ? { apiTab: tab } : {}),
            });
          }}
        />
      </React.Suspense>
    );
  }

  // Other sub-routes render structured skeleton slot
  return (
    <PageShell>
      <Card className="min-h-[520px] border-2 border-dashed shadow-xs">
        <CardContent className="flex h-full min-h-[520px] flex-col items-center justify-center p-8 text-center">
          <div className="mb-3 flex size-12 items-center justify-center rounded-full border border-primary/25 bg-accent text-primary">
            <ConsoleIcon name={currentNav?.icon ?? "layers"} size={24} />
          </div>

          <h2 className="text-sm font-semibold tracking-tight text-foreground">
            {currentProject.name} · {currentNav?.label} (Phase 2 标准占位)
          </h2>

          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-muted-foreground">
            统一项目壳已锁定（P2-T002），文档管理聚合列表已就绪（P2-T003），知识空间管理与内容结构已就绪（P2-T004）。各业务模块在后续任务（P2-T005
            文档编辑器等）按计划接入。
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <StatusBadge tone="warning" dot>
              ROUTE_STANDBY
            </StatusBadge>
            <StatusBadge tone="neutral" className="font-mono">
              Route: #{activeRoute}
            </StatusBadge>
            <StatusBadge tone="neutral" className="font-mono">
              Scope: Project ({currentProject.code})
            </StatusBadge>
          </div>
        </CardContent>
      </Card>
    </PageShell>
  );
};
