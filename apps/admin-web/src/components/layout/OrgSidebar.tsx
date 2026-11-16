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
  canSwitchOrganization: boolean;
  initialOrgSwitcherOpen?: boolean;
  className?: string;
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
  canSwitchOrganization,
  initialOrgSwitcherOpen = false,
  className = "",
  onSelectNav,
  onSelectOrg,
}) => {
  const [orgSwitcherOpen, setOrgSwitcherOpen] = useState(
    initialOrgSwitcherOpen,
  );
  const triggerRef = useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setOrgSwitcherOpen(canSwitchOrganization && initialOrgSwitcherOpen);
  }, [canSwitchOrganization, initialOrgSwitcherOpen]);

  return (
    <aside
      className={`console-sidebar w-64 border-r flex-col justify-between shrink-0 select-none z-30 relative h-full ${className}`}
    >
      {/* Top Section */}
      <div className="flex flex-col gap-4 p-3">
        {/* Org Switcher Banner */}
        <div className="relative">
          <div
            ref={triggerRef}
            tabIndex={canSwitchOrganization ? 0 : undefined}
            onClick={
              canSwitchOrganization
                ? () => setOrgSwitcherOpen(!orgSwitcherOpen)
                : undefined
            }
            onKeyDown={(e) => {
              if (
                canSwitchOrganization &&
                (e.key === "Enter" || e.key === " ")
              ) {
                e.preventDefault();
                setOrgSwitcherOpen(!orgSwitcherOpen);
              }
            }}
            className={`p-2 rounded-lg border flex items-center justify-between transition-colors ${canSwitchOrganization ? "cursor-pointer hover:bg-[var(--console-hover)]" : ""} ${
              orgSwitcherOpen
                ? "border-[var(--console-line)] bg-[var(--console-selected)]"
                : "bg-[var(--console-surface)] border-[var(--console-line)]"
            }`}
            title={canSwitchOrganization ? "切换企业与组织" : undefined}
            role={canSwitchOrganization ? "button" : undefined}
            aria-expanded={canSwitchOrganization ? orgSwitcherOpen : undefined}
            aria-haspopup={canSwitchOrganization ? "dialog" : undefined}
          >
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[var(--console-hover)] text-[var(--console-ink)] flex items-center justify-center font-semibold text-xs shrink-0">
                {currentOrg.name.slice(0, 2)}
              </div>
              <div className="truncate">
                <div className="flex items-center space-x-1.5">
                  <span className="text-[13px] font-semibold text-[var(--console-ink)] truncate">
                    {currentOrg.fullName}
                  </span>
                </div>
                <div className="console-muted text-xs truncate">
                  <span>{currentOrg.plan}</span>
                </div>
              </div>
            </div>
            {canSwitchOrganization && (
              <Icon
                name={orgSwitcherOpen ? "expand_less" : "unfold_more"}
                size={16}
                className="text-slate-400 shrink-0 ml-1"
              />
            )}
          </div>

          {/* Org Switcher Popover */}
          {canSwitchOrganization && orgSwitcherOpen && (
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
        <nav aria-label="组织管理导航" className="space-y-1">
          {/* 落实冻结决议 9：左侧分组“组织空间”统一改为“组织管理” */}
          <div className="console-nav-label">组织管理</div>

          {ORG_NAV_ITEMS.map((item) => {
            const isActive = activeNav === item.id;
            const badge = navBadge(item.id, counts);
            return (
              <button
                key={item.id}
                onClick={() => onSelectNav(item.id)}
                type="button"
                aria-current={isActive ? "page" : undefined}
                className="console-nav-item"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon name={item.icon} size={16} />
                  <span className="truncate">{item.label}</span>
                </span>
                {badge && <span className="console-count">{badge}</span>}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Footer Info Area */}
      <div className="console-muted p-3 border-t border-[var(--console-line)] text-xs space-y-2">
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
      </div>
    </aside>
  );
};
