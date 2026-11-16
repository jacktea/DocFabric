import React, { useState } from "react";
import type { Project } from "../../types.ts";
import { PROJECT_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { Icon } from "../common/Icon.tsx";
import { ViewSkeleton } from "../common/ListStates.tsx";
import { DocumentManagementView } from "../documents/DocumentManagementView.tsx";
import { SpaceListView } from "../spaces/SpaceListView.tsx";
import { SpaceDetailView } from "../spaces/SpaceDetailView.tsx";
import { AssetManagementView } from "../assets/AssetManagementView.tsx";
import type { FixtureApiDefinitionScenario } from "../../services/apiDefinitionService.ts";
import type { ApiDefinitionRole } from "../api/apiDefinitionList.ts";
const SiteManagementView = React.lazy(() =>
  import("../sites/SiteManagementView.tsx").then((m) => ({
    default: m.SiteManagementView,
  })),
);
const DocumentEditor = React.lazy(() =>
  import("../editor/DocumentEditor.tsx").then((module) => ({
    default: module.DocumentEditor,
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
const VersionManagementView = React.lazy(() =>
  import("../versions/VersionManagementView.tsx").then((module) => ({
    default: module.VersionManagementView,
  })),
);
const ProjectSettingsView = React.lazy(() =>
  import("../settings/ProjectSettingsView.tsx").then((module) => ({
    default: module.ProjectSettingsView,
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
  demo: boolean;
  activeRoute: string;
  searchFocusRequest: number;
  initialCreateOpen?: boolean;
  initialSpaceId?: string | null;
  registerSpaceSettingsLeave?: (check: (() => boolean) | null) => void;
  initialSpaceTab?: "overview" | "structure" | "permissions" | "settings";
}

export const WorkspaceSlot: React.FC<WorkspaceSlotProps> = ({
  currentProject,
  demo,
  activeRoute,
  searchFocusRequest,
  initialCreateOpen = false,
  initialSpaceId = null,
  initialSpaceTab = "overview",
  registerSpaceSettingsLeave,
}) => {
  const currentNav = PROJECT_NAV_ITEMS.find((item) => item.id === activeRoute);
  const [editorHash, setEditorHash] = useState(window.location.hash);
  React.useEffect(() => {
    const update = () => setEditorHash(window.location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const editorParams = new URLSearchParams(editorHash.split("?")[1] ?? "");

  // Space 模块内部视图导航状态
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(
    initialSpaceId,
  );
  const [selectedSpaceTab, setSelectedSpaceTab] = useState<
    "overview" | "structure" | "permissions" | "settings"
  >(initialSpaceTab);

  React.useEffect(() => {
    setSelectedSpaceId(initialSpaceId);
  }, [initialSpaceId]);

  React.useEffect(() => {
    setSelectedSpaceTab(initialSpaceTab);
  }, [initialSpaceTab]);

  // P2-T014 Project Overview 真实聚合（对应原型 48767a8c08654052b7a7f1d3e6bee3e4 本地语义修正版）。
  // 原 P0-T016 锁定工作区占位的设计来源声明已移入 docs/issues/evidence/P2-T014.md；
  // 锁定壳约束（导航隔离 / 无持久创建 CTA / 无 AI 协同占位）由 Shell 与不变量测试继续守护。
  if (activeRoute === "overview") {
    const demo = editorParams.get("demo") === "fixture";
    return (
      <React.Suspense
        fallback={<ViewSkeleton variant="compact" label="正在加载项目总览…" />}
      >
        <ProjectOverviewView currentProject={currentProject} demo={demo} />
      </React.Suspense>
    );
  }

  if (activeRoute === "analytics") {
    return (
      <React.Suspense fallback={<ViewSkeleton label="正在加载访问分析" />}>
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
    const governanceDemo = editorParams.get("demo") === "fixture";
    return (
      <React.Suspense fallback={<ViewSkeleton label="正在加载内容治理…" />}>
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
    return (
      <React.Suspense fallback={<ViewSkeleton label="正在加载发布站点…" />}>
        <SiteManagementView
          key={currentProject.id}
          currentProject={currentProject}
          initialSiteId={editorParams.get("siteId")}
          // P3-T013 引导串联深链：?create=open 直开新建对话，?siteTab= 一步到达目标 tab。
          initialCreateOpen={editorParams.get("create") === "open"}
          initialSiteTab={editorParams.get("siteTab")}
        />
      </React.Suspense>
    );
  }

  // P2-T003 文档管理聚合列表视图 (对应原型 1bfebb39ecba44d7bc775b4dd6c84205)。
  // P2-T015 起列表默认读取真实 Core（HttpDocumentService），?demo=fixture 保留
  // T003 演示模式；编辑器子路由沿用 ?demo=editor 的演示开关。
  if (activeRoute === "documents") {
    const documentId = editorParams.get("documentId");
    const documentDemo = editorParams.get("demo");
    if (documentId)
      return (
        <React.Suspense
          fallback={<ViewSkeleton variant="compact" label="正在加载编辑器…" />}
        >
          <DocumentEditor
            key={`${currentProject.id}/${documentId}/${editorParams.get("locale") ?? "zh-CN"}/${editorParams.get("demo")}/${editorParams.get("scenario")}/${editorParams.get("mode")}/${editorParams.get("intent")}`}
            projectId={currentProject.id}
            documentId={documentId}
            locale={editorParams.get("locale") ?? "zh-CN"}
            context={editorParams.get("context")}
            demo={documentDemo === "editor" || documentDemo === "fixture"}
            scenario={editorParams.get("scenario") ?? ""}
            reviewIntent={editorParams.get("intent") === "governance_review"}
          />
        </React.Suspense>
      );
    const listDemo = editorParams.get("demo") === "fixture";
    return (
      <DocumentManagementView
        key={`${currentProject.id}/${listDemo}`}
        currentProject={currentProject}
        initialCreateOpen={initialCreateOpen}
        demo={listDemo}
      />
    );
  }

  // P2-T004 Space 管理与内容结构四页 (对应原型 5381cb407acd4f02b3c9dacdaa087597 / 55434780443a4991890f936bc704e50c / 1677ec2b21ab4fd4b0f515b45758fb12 / 1f3ef54bcad747e49515014e99126178 / fe3eb236c4dc46f6b843ff5a5cc600ff)
  if (activeRoute === "spaces") {
    const spacesDemo = editorParams.get("demo") === "fixture";
    if (selectedSpaceId) {
      return (
        <SpaceDetailView
          key={currentProject.id + "/" + selectedSpaceId}
          registerSpaceSettingsLeave={registerSpaceSettingsLeave}
          currentProject={currentProject}
          spaceId={selectedSpaceId}
          initialTab={selectedSpaceTab}
          demo={spacesDemo}
          onBackToList={() => setSelectedSpaceId(null)}
        />
      );
    }
    return (
      <SpaceListView
        currentProject={currentProject}
        demo={spacesDemo}
        onSelectSpace={(spaceId, tab = "overview") => {
          setSelectedSpaceId(spaceId);
          setSelectedSpaceTab(tab);
        }}
      />
    );
  }

  // P2-T009 素材库、上传与选择器 (对应原型 f5f6ecadf7ca4b28b1e19c302a8c1a86)
  if (activeRoute === "assets") {
    const assetsDemo = editorParams.get("demo") === "fixture";
    return (
      <AssetManagementView currentProject={currentProject} demo={assetsDemo} />
    );
  }

  // P2-T010 Snippet 管理、编辑与引用升级 (对应原型 63686ade1939488ba596880a439ccb65 / ede9c4384b9646c786fbd4deb1dfd8a9)
  if (activeRoute === "snippets") {
    const snippetsDemo = editorParams.get("demo") === "fixture";
    const snippetId = editorParams.get("snippetId");
    if (snippetId)
      return (
        <React.Suspense
          fallback={
            <ViewSkeleton variant="compact" label="正在加载复用内容编辑器…" />
          }
        >
          <SnippetEditorView
            key={`${currentProject.id}/${snippetId}/${editorParams.get("locale") ?? "zh-CN"}/${snippetsDemo}`}
            projectId={currentProject.id}
            snippetId={snippetId}
            demo={snippetsDemo}
            onBack={() => {
              window.location.hash = `/project/${currentProject.name.toLowerCase()}/snippets${snippetsDemo ? "?demo=fixture" : ""}`;
            }}
            onOpenDocument={(documentId) => {
              window.location.hash = `/project/${currentProject.name.toLowerCase()}/documents?documentId=${documentId}`;
            }}
          />
        </React.Suspense>
      );
    return (
      <React.Suspense
        fallback={<ViewSkeleton variant="compact" label="正在加载复用内容…" />}
      >
        <SnippetManagementView
          currentProject={currentProject}
          demo={snippetsDemo}
          initialSelectedSnippetId={editorParams.get("selected") ?? undefined}
          onOpenEditor={(snippetId) => {
            window.location.hash = `/project/${currentProject.name.toLowerCase()}/snippets?snippetId=${snippetId}${snippetsDemo ? "&demo=fixture" : ""}`;
          }}
          onOpenDocument={(documentId) => {
            window.location.hash = `/project/${currentProject.name.toLowerCase()}/documents?documentId=${documentId}`;
          }}
        />
      </React.Suspense>
    );
  }

  // P2-T011 产品版本管理与项目设置 (对应原型 f02bdc8ccb33426b8de9c424de5f7339 / 8c2535dcecfb4c51a60002373fcbfb38)
  if (activeRoute === "versions" || activeRoute === "settings") {
    const demo = editorParams.get("demo") === "fixture";
    return (
      <React.Suspense
        fallback={
          <ViewSkeleton
            variant="compact"
            label={`正在加载${activeRoute === "versions" ? "版本管理" : "项目设置"}…`}
          />
        }
      >
        {activeRoute === "versions" ? (
          <VersionManagementView currentProject={currentProject} demo={demo} />
        ) : (
          <ProjectSettingsView currentProject={currentProject} demo={demo} />
        )}
      </React.Suspense>
    );
  }

  // P2-T012 基础成员与有效权限 UI (对应原型 0b523ac9fb0c4e389336e37402f5789f)
  if (activeRoute === "members") {
    const demo = editorParams.get("demo") === "fixture";
    return (
      <React.Suspense
        fallback={
          <ViewSkeleton variant="compact" label="正在加载成员与权限…" />
        }
      >
        <MembersPermissionsView currentProject={currentProject} demo={demo} />
      </React.Suspense>
    );
  }

  // P5-T003 FAQ 管理与结构化编辑（对应选定原型 ada5d479…/4015591… 冻结修正版）。
  // ?faqId= 进入编辑器；?demo=fixture 保留离线旅程。
  if (activeRoute === "faq") {
    const faqDemo = editorParams.get("demo") === "fixture";
    const faqId = editorParams.get("faqId");
    if (faqId)
      return (
        <React.Suspense
          fallback={
            <ViewSkeleton variant="compact" label="正在加载 FAQ 编辑器…" />
          }
        >
          <FaqEditorView
            key={`${currentProject.id}/${faqId}/${editorParams.get("locale") ?? "zh-CN"}/${faqDemo}`}
            projectId={currentProject.id}
            faqId={faqId}
            initialLocale={editorParams.get("locale") ?? undefined}
            demo={faqDemo}
            onBack={() => {
              window.location.hash = `/project/${currentProject.name.toLowerCase()}/faq${faqDemo ? "?demo=fixture" : ""}`;
            }}
            onOpenDocument={(documentId) => {
              window.location.hash = `/project/${currentProject.name.toLowerCase()}/documents?documentId=${documentId}`;
            }}
          />
        </React.Suspense>
      );
    return (
      <React.Suspense
        fallback={<ViewSkeleton variant="compact" label="正在加载 FAQ…" />}
      >
        <FaqManagementView
          currentProject={currentProject}
          demo={faqDemo}
          onOpenEditor={(faqId) => {
            window.location.hash = `/project/${currentProject.name.toLowerCase()}/faq?faqId=${faqId}${faqDemo ? "&demo=fixture" : ""}`;
          }}
        />
      </React.Suspense>
    );
  }

  // P4-T003 管理端搜索 UI (对应选定原型 ce18655b44aa48dd935183fc8eae0953 本地语义修正版)
  if (activeRoute === "search") {
    const demo = editorParams.get("demo") === "fixture";
    const initialTerm = editorParams.get("q") || "";
    return (
      <React.Suspense
        fallback={<ViewSkeleton variant="compact" label="正在加载项目搜索…" />}
      >
        <ProjectSearchView
          key={editorHash}
          currentProject={currentProject}
          demo={demo}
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
    const apiDemo = editorParams.get("demo") === "fixture";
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
    const basePath = `/project/${currentProject.name.toLowerCase()}/api`;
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
          fallback={
            <ViewSkeleton variant="compact" label="正在加载 API 定义详情…" />
          }
        >
          <ApiDefinitionDetailView
            key={`${currentProject.id}/${apiDefinitionId}/${apiDemo}/${demoRole ?? ""}/${demoScenario}`}
            currentProject={currentProject}
            apiDefinitionId={apiDefinitionId}
            demo={apiDemo}
            demoRole={demoRole}
            demoScenario={demoScenario}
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
      <React.Suspense
        fallback={<ViewSkeleton variant="compact" label="正在加载 API 定义…" />}
      >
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
    <main className="flex-1 bg-slate-50/50 flex flex-col overflow-auto relative p-8">
      <div className="w-full h-full min-h-[520px] rounded-xl border-2 border-dashed border-slate-200 bg-white/60 flex flex-col items-center justify-center p-8 text-center shadow-[inset_0_1px_2px_rgba(0,0,0,0.02)]">
        <div className="w-12 h-12 rounded-full bg-brand-50 flex items-center justify-center text-brand-700 mb-3 border border-brand-200/80">
          <Icon name={currentNav?.icon ?? "layers"} size={24} />
        </div>

        <h2 className="text-sm font-semibold text-slate-800 tracking-tight">
          {currentProject.name} · {currentNav?.label} (Phase 2 标准占位)
        </h2>

        <p className="text-xs text-slate-500 max-w-md mt-1.5 leading-relaxed">
          统一项目壳已锁定（P2-T002），文档管理聚合列表已就绪（P2-T003），知识空间管理与内容结构已就绪（P2-T004）。各业务模块在后续任务（P2-T005
          文档编辑器等）按计划接入。
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-medium bg-amber-50 text-amber-700 border border-amber-200">
            ● ROUTE_STANDBY
          </span>
          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono text-slate-500 bg-slate-100 border border-slate-200">
            Route: #{activeRoute}
          </span>
          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono text-slate-500 bg-slate-100 border border-slate-200">
            Scope: Project ({currentProject.code})
          </span>
        </div>
      </div>
    </main>
  );
};
