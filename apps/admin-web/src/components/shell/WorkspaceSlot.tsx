import React from "react";
import type { Project } from "../../types.ts";
import { PROJECT_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { Icon } from "../common/Icon.tsx";
import { DocumentManagementView } from "../documents/DocumentManagementView.tsx";

interface WorkspaceSlotProps {
  currentProject: Project;
  activeRoute: string;
  initialCreateOpen?: boolean;
}

export const WorkspaceSlot: React.FC<WorkspaceSlotProps> = ({
  currentProject,
  activeRoute,
  initialCreateOpen = false,
}) => {
  const currentNav = PROJECT_NAV_ITEMS.find((item) => item.id === activeRoute);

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
    return (
      <DocumentManagementView
        currentProject={currentProject}
        initialCreateOpen={initialCreateOpen}
      />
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
          统一项目壳已锁定（P2-T002），文档管理聚合列表已就绪（P2-T003）。根据规划与设计冻结决定，各业务模块在后续任务（P2-T004
          Space 管理、P2-T005 文档编辑器等）按计划接入。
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
