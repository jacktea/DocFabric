import React, { useState } from "react";
import type { Project } from "../../types.ts";
import { PROJECT_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { Icon } from "../common/Icon.tsx";
import { DocumentManagementView } from "../documents/DocumentManagementView.tsx";
import { SpaceListView } from "../spaces/SpaceListView.tsx";
import { SpaceDetailView } from "../spaces/SpaceDetailView.tsx";
import { AssetManagementView } from "../assets/AssetManagementView.tsx";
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

interface WorkspaceSlotProps {
  currentProject: Project;
  activeRoute: string;
  initialCreateOpen?: boolean;
  initialSpaceId?: string | null;
  initialSpaceTab?: "overview" | "structure" | "permissions" | "settings";
}

export const WorkspaceSlot: React.FC<WorkspaceSlotProps> = ({
  currentProject,
  activeRoute,
  initialCreateOpen = false,
  initialSpaceId = null,
  initialSpaceTab = "overview",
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

  // If on canonical default overview, render canonical locked slot from prototype 56ee1707da574ef894916e0c41cb9e51
  if (activeRoute === "overview") {
    return (
      <main className="flex-1 bg-slate-50/50 flex flex-col overflow-auto relative p-8">
        <div className="w-full h-full min-h-[520px] rounded-xl border-2 border-dashed border-slate-200 bg-white/60 flex flex-col items-center justify-center p-8 text-center shadow-[inset_0_1px_2px_rgba(0,0,0,0.02)]">
          <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 mb-3 border border-slate-200/80">
            <Icon name="space_dashboard" size={24} />
          </div>

          <h2 className="text-sm font-semibold text-slate-700 tracking-tight">
            DocFabric Project App Shell V1 — LOCKED
          </h2>

          <p className="text-xs text-slate-500 max-w-md mt-1.5 leading-relaxed">
            已整合为单一项目上下文切换器（Project Context Switcher）：项目名称{" "}
            {currentProject.name} ({currentProject.version})
            为主要视觉标识，所属组织为二级附属上下文。纯导航面包屑联动，此区域为标准业务工作区插槽。
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
              ● SHELL_LOCKED
            </span>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono text-slate-500 bg-slate-100 border border-slate-200">
              Width: calc(100vw - 240px)
            </span>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono text-slate-500 bg-slate-100 border border-slate-200">
              TopBar: 48px
            </span>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono text-brand-700 bg-brand-50 border border-brand-200">
              No Persistent Creation CTA in Sidebar
            </span>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono text-brand-700 bg-brand-50 border border-brand-200">
              No AI / Collab Placeholders
            </span>
          </div>
        </div>
      </main>
    );
  }

  // P2-T003 文档管理聚合列表视图 (对应原型 1bfebb39ecba44d7bc775b4dd6c84205)
  if (activeRoute === "documents") {
    const documentId = editorParams.get("documentId");
    if (documentId)
      return (
        <React.Suspense
          fallback={
            <main role="status" className="p-10">
              正在加载编辑器…
            </main>
          }
        >
          <DocumentEditor
            key={`${currentProject.id}/${documentId}/${editorParams.get("locale") ?? "zh-CN"}/${editorParams.get("demo")}/${editorParams.get("scenario")}/${editorParams.get("mode")}`}
            projectId={currentProject.id}
            documentId={documentId}
            locale={editorParams.get("locale") ?? "zh-CN"}
            context={editorParams.get("context")}
            demo={editorParams.get("demo") === "editor"}
            scenario={editorParams.get("scenario") ?? ""}
          />
        </React.Suspense>
      );
    return (
      <DocumentManagementView
        currentProject={currentProject}
        initialCreateOpen={initialCreateOpen}
      />
    );
  }

  // P2-T004 Space 管理与内容结构四页 (对应原型 5381cb407acd4f02b3c9dacdaa087597 / 55434780443a4991890f936bc704e50c / 1677ec2b21ab4fd4b0f515b45758fb12 / 1f3ef54bcad747e49515014e99126178 / fe3eb236c4dc46f6b843ff5a5cc600ff)
  if (activeRoute === "spaces") {
    if (selectedSpaceId) {
      return (
        <SpaceDetailView
          currentProject={currentProject}
          spaceId={selectedSpaceId}
          initialTab={selectedSpaceTab}
          onBackToList={() => setSelectedSpaceId(null)}
        />
      );
    }
    return (
      <SpaceListView
        currentProject={currentProject}
        onSelectSpace={(spaceId, tab = "overview") => {
          setSelectedSpaceId(spaceId);
          setSelectedSpaceTab(tab);
        }}
      />
    );
  }

  // P2-T009 素材库、上传与选择器 (对应原型 f5f6ecadf7ca4b28b1e19c302a8c1a86)
  if (activeRoute === "assets") {
    return <AssetManagementView currentProject={currentProject} />;
  }

  // P2-T010 Snippet 管理、编辑与引用升级 (对应原型 63686ade1939488ba596880a439ccb65 / ede9c4384b9646c786fbd4deb1dfd8a9)
  if (activeRoute === "snippets") {
    const snippetId = editorParams.get("snippetId");
    if (snippetId)
      return (
        <React.Suspense
          fallback={
            <main role="status" className="p-10">
              正在加载复用内容编辑器…
            </main>
          }
        >
          <SnippetEditorView
            key={`${currentProject.id}/${snippetId}/${editorParams.get("locale") ?? "zh-CN"}`}
            projectId={currentProject.id}
            snippetId={snippetId}
            onBack={() => {
              window.location.hash = `/project/${currentProject.name.toLowerCase()}/snippets`;
            }}
            onOpenDocument={(documentId) => {
              window.location.hash = `/project/${currentProject.name.toLowerCase()}/documents?documentId=${documentId}`;
            }}
          />
        </React.Suspense>
      );
    return (
      <React.Suspense
        fallback={
          <main role="status" className="p-10">
            正在加载复用内容…
          </main>
        }
      >
        <SnippetManagementView
          currentProject={currentProject}
          initialSelectedSnippetId={editorParams.get("selected") ?? undefined}
          onOpenEditor={(snippetId) => {
            window.location.hash = `/project/${currentProject.name.toLowerCase()}/snippets?snippetId=${snippetId}`;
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
          <main role="status" className="p-10">
            正在加载{activeRoute === "versions" ? "版本管理" : "项目设置"}…
          </main>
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
          <main role="status" className="p-10">
            正在加载成员与权限…
          </main>
        }
      >
        <MembersPermissionsView currentProject={currentProject} demo={demo} />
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
