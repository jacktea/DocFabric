import React from "react";
import type { Project } from "../../types.ts";
import { PROJECT_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { Icon } from "../common/Icon.tsx";

interface WorkspaceSlotProps {
  currentProject: Project;
  activeRoute: string;
}

export const WorkspaceSlot: React.FC<WorkspaceSlotProps> = ({
  currentProject,
  activeRoute,
}) => {
  const currentNav = PROJECT_NAV_ITEMS.find((item) => item.id === activeRoute);

  // If on canonical default overview, render canonical locked slot from prototype 56ee1707da574ef894916e0c41cb9e51
  if (activeRoute === "overview") {
    return (
      <main className="flex-1 bg-slate-50/50 flex flex-col overflow-auto relative p-8">
        <div className="w-full h-full min-h-[520px] rounded-lg border-2 border-dashed border-slate-200 bg-white/60 flex flex-col items-center justify-center p-8 text-center shadow-[inset_0_1px_2px_rgba(0,0,0,0.02)]">
          <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 mb-3 border border-slate-200/80">
            <Icon name="space_dashboard" size={24} />
          </div>

          <h2 className="text-sm font-semibold text-slate-700 tracking-tight">
            DocFabric Project App Shell V1 — LOCKED
          </h2>

          <p className="text-xs text-slate-400 max-w-md mt-1.5 leading-relaxed">
            已整合为单一项目上下文切换器（Project Context Switcher）：项目名称{" "}
            {currentProject.name} ({currentProject.version})
            为主要视觉标识，所属组织「智汇科技有限公司」为二级附属上下文。纯导航面包屑联动，此区域为标准业务工作区插槽。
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

  // Other sub-routes render structured skeleton slot
  return (
    <main className="flex-1 bg-slate-50/50 flex flex-col overflow-auto relative p-8">
      <div className="w-full h-full min-h-[520px] rounded-lg border-2 border-dashed border-slate-200 bg-white/60 flex flex-col items-center justify-center p-8 text-center shadow-[inset_0_1px_2px_rgba(0,0,0,0.02)]">
        <div className="w-12 h-12 rounded-full bg-brand-50 flex items-center justify-center text-brand-700 mb-3 border border-brand-200/80">
          <Icon name={currentNav?.icon ?? "layers"} size={24} />
        </div>

        <h2 className="text-sm font-semibold text-slate-800 tracking-tight">
          {currentProject.name} · {currentNav?.label} (骨架占位)
        </h2>

        <p className="text-xs text-slate-500 max-w-md mt-1.5 leading-relaxed">
          当前处于 P0-T016 Admin Web 骨架阶段。根据规划与 ADR-002 /
          ADR-008，业务模块在 Phase 1+（如文档编校 Phase 1、结构编辑 Phase
          2、站点发布 Phase 3）正式接入。当前后端 Core API 如实返回
          501，本端不伪造业务假实现。
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono font-medium bg-amber-50 text-amber-700 border border-amber-200">
            ● ROUTE_SKELETON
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
