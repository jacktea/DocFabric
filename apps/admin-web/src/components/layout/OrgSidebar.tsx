import React, { useState, useRef } from "react";
import type { Organization, OperatorUser } from "../../types.ts";
import { ORG_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { OrgSwitcherPopover } from "./OrgSwitcherPopover.tsx";
import { Icon } from "../common/Icon.tsx";

/**
 * Live Organization counters for the sidebar. Every value is optional: when a
 * read fails or the caller has not loaded it yet the badge is omitted instead
 * of showing a stale or invented number.
 */
export interface OrgNavCounts {
  projects?: number;
  teams?: number;
  members?: number;
  /** True only when the Organization has a configured OIDC identity provider. */
  oidc?: boolean;
}

interface OrgSidebarProps {
  currentOrg: Organization;
  organizations: Organization[];
  user: OperatorUser;
  activeNav: string;
  counts?: OrgNavCounts;
  initialOrgSwitcherOpen?: boolean;
  onSelectNav: (id: string) => void;
  onSelectOrg: (org: Organization) => void;
}

const navBadge = (id: string, counts?: OrgNavCounts): string | undefined => {
  switch (id) {
    case "projects":
      return counts?.projects === undefined
        ? undefined
        : String(counts.projects);
    case "teams":
      return counts?.teams === undefined ? undefined : String(counts.teams);
    case "members":
      return counts?.members === undefined ? undefined : String(counts.members);
    case "integrations":
      return counts?.oidc ? "OIDC" : undefined;
    default:
      return undefined;
  }
};

export const OrgSidebar: React.FC<OrgSidebarProps> = ({
  currentOrg,
  organizations,
  user,
  activeNav,
  counts,
  initialOrgSwitcherOpen = false,
  onSelectNav,
  onSelectOrg,
}) => {
  const [orgSwitcherOpen, setOrgSwitcherOpen] = useState(
    initialOrgSwitcherOpen,
  );
  const triggerRef = useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setOrgSwitcherOpen(initialOrgSwitcherOpen);
  }, [initialOrgSwitcherOpen]);

  return (
    <aside className="w-64 bg-slate-50 border-r border-slate-200 flex flex-col justify-between shrink-0 select-none z-30 relative h-full">
      {/* Top Section */}
      <div className="flex flex-col space-y-2 p-2.5">
        {/* Org Switcher Banner */}
        <div className="relative">
          <div
            ref={triggerRef}
            tabIndex={0}
            onClick={() => setOrgSwitcherOpen(!orgSwitcherOpen)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setOrgSwitcherOpen(!orgSwitcherOpen);
              }
            }}
            className={`p-2 rounded bg-white border flex items-center justify-between shadow-2xs cursor-pointer transition-colors outline-none focus:ring-2 focus:ring-brand-500 ${
              orgSwitcherOpen
                ? "border-brand-500 bg-brand-50/30"
                : "border-slate-200 hover:border-slate-300"
            }`}
            title="切换企业与组织"
            role="button"
            aria-expanded={orgSwitcherOpen}
            aria-haspopup="dialog"
          >
            <div className="flex items-center space-x-2 truncate">
              <div className="w-7 h-7 rounded bg-brand-700 text-white flex items-center justify-center font-bold text-[11px] shadow-xs shrink-0">
                {currentOrg.name.slice(0, 2)}
              </div>
              <div className="truncate">
                <div className="flex items-center space-x-1.5">
                  <span className="text-xs font-semibold text-slate-900 truncate">
                    {currentOrg.fullName}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 flex items-center space-x-1">
                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-600"></span>
                  <span>{currentOrg.plan}</span>
                </div>
              </div>
            </div>
            <Icon
              name={orgSwitcherOpen ? "expand_less" : "unfold_more"}
              size={15}
              className="text-slate-400 shrink-0 ml-1"
            />
          </div>

          {/* Org Switcher Popover */}
          {orgSwitcherOpen && (
            <OrgSwitcherPopover
              currentOrg={currentOrg}
              organizations={organizations}
              user={user}
              triggerRef={triggerRef}
              onSelectOrg={(org) => {
                onSelectOrg(org);
                setOrgSwitcherOpen(false);
              }}
              onClose={() => setOrgSwitcherOpen(false)}
            />
          )}
        </div>

        {/* Navigation Tree (Organization-Scoped Strict) */}
        <nav aria-label="组织管理导航" className="space-y-0.5 pt-1">
          {/* 落实冻结决议 9：左侧分组“组织空间”统一改为“组织管理” */}
          <div className="px-2.5 py-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
            组织管理
          </div>

          {ORG_NAV_ITEMS.map((item) => {
            const isActive = activeNav === item.id;
            const badge = navBadge(item.id, counts);
            return (
              <button
                key={item.id}
                onClick={() => onSelectNav(item.id)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors text-left cursor-pointer group ${
                  isActive
                    ? "bg-white text-brand-700 font-semibold shadow-2xs border border-slate-200/80"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-100/70"
                }`}
              >
                <div className="flex items-center space-x-2">
                  <Icon
                    name={item.icon}
                    size={17}
                    className={
                      isActive
                        ? "text-brand-700"
                        : "text-slate-400 group-hover:text-slate-600"
                    }
                  />
                  <span className="text-xs">{item.label}</span>
                </div>
                {badge && (
                  <span className="text-[10px] bg-slate-200/70 text-slate-600 px-1 rounded font-mono">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Footer Info Area */}
      <div className="p-3 border-t border-slate-200/80 text-[11px] text-slate-400 space-y-1.5 bg-white/40">
        <div className="flex items-center justify-between">
          <span>所属企业</span>
          <span className="font-mono text-slate-600 font-medium">
            {currentOrg.badge ?? "默认企业"}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>组织版本</span>
          <span className="text-slate-600">{currentOrg.plan}</span>
        </div>
        <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between text-[10px] text-slate-400">
          <span>统一项目管理 · Phase 2</span>
          <span>DocFabric</span>
        </div>
      </div>
    </aside>
  );
};
