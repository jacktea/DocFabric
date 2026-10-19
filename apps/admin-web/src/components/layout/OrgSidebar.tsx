import React, { useState } from "react";
import type { Organization, OperatorUser } from "../../types.ts";
import { ORG_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { OrgSwitcherPopover } from "./OrgSwitcherPopover.tsx";
import { Icon } from "../common/Icon.tsx";

interface OrgSidebarProps {
  currentOrg: Organization;
  organizations: Organization[];
  user: OperatorUser;
  activeNav: string;
  initialOrgSwitcherOpen?: boolean;
  onSelectNav: (id: string) => void;
  onSelectOrg: (org: Organization) => void;
}

export const OrgSidebar: React.FC<OrgSidebarProps> = ({
  currentOrg,
  organizations,
  user,
  activeNav,
  initialOrgSwitcherOpen = false,
  onSelectNav,
  onSelectOrg,
}) => {
  const [orgSwitcherOpen, setOrgSwitcherOpen] = useState(
    initialOrgSwitcherOpen,
  );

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
            onClick={() => setOrgSwitcherOpen(!orgSwitcherOpen)}
            className={`p-2 rounded bg-white border flex items-center justify-between shadow-sm cursor-pointer transition-colors ${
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
              onSelectOrg={(org) => {
                onSelectOrg(org);
                setOrgSwitcherOpen(false);
              }}
              onClose={() => setOrgSwitcherOpen(false)}
            />
          )}
        </div>

        {/* Navigation Tree (Organization-Scoped Strict) */}
        <nav aria-label="组织空间导航" className="space-y-0.5 pt-1">
          <div className="px-2.5 py-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
            组织空间
          </div>

          {ORG_NAV_ITEMS.map((item) => {
            const isActive = activeNav === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectNav(item.id)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs transition-colors cursor-pointer text-left ${
                  isActive
                    ? "bg-brand-50 text-brand-700 font-semibold border-l-2 border-brand-700"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                }`}
              >
                <div className="flex items-center space-x-2">
                  <Icon
                    name={item.icon}
                    size={16}
                    className={isActive ? "text-brand-700" : "text-slate-400"}
                  />
                  <span>{item.label}</span>
                </div>
                {item.badge && (
                  <span
                    className={`text-[11px] px-1.5 py-0.2 rounded font-mono font-medium ${
                      isActive
                        ? "bg-brand-100 text-brand-700"
                        : "bg-slate-200/70 text-slate-500"
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Section */}
      <div className="p-2.5 border-t border-slate-200 space-y-2">
        <div className="space-y-0.5">
          <a
            href="javascript:void(0)"
            className="text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded flex items-center justify-between px-2.5 py-1 text-xs transition-colors"
          >
            <div className="flex items-center space-x-2">
              <Icon name="support" size={15} />
              <span>帮助文档</span>
            </div>
            <Icon name="open_in_new" size={12} className="text-slate-400" />
          </a>
          <a
            href="javascript:void(0)"
            className="text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded flex items-center justify-between px-2.5 py-1 text-xs transition-colors"
          >
            <div className="flex items-center space-x-2">
              <Icon name="notifications" size={15} />
              <span>通知中心</span>
            </div>
          </a>
        </div>

        {/* Current Admin Card */}
        <div className="p-2 rounded bg-white border border-slate-200/80 flex items-center justify-between">
          <div className="flex items-center space-x-2 truncate">
            <div className="w-6 h-6 rounded bg-slate-800 text-white font-medium text-[10px] flex items-center justify-center shrink-0">
              {user.initials}
            </div>
            <div className="truncate">
              <div className="text-xs font-semibold text-slate-800 truncate">
                {user.name}
              </div>
              <div className="text-[10px] text-slate-400 truncate">
                {user.title}
              </div>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};
