import React, { useState } from "react";
import {
  ConsoleIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Organization, OperatorUser } from "../../types.ts";
import { ORG_NAV_ITEMS } from "../../fixtures/mockData.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { OrgSwitcherPopover } from "./OrgSwitcherPopover.tsx";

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
    canSwitchOrganization && initialOrgSwitcherOpen,
  );

  React.useEffect(() => {
    setOrgSwitcherOpen(canSwitchOrganization && initialOrgSwitcherOpen);
  }, [canSwitchOrganization, initialOrgSwitcherOpen]);

  const orgCardSummary = (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-xs font-semibold text-foreground">
          {currentOrg.name.slice(0, 2)}
        </div>
        <div className="min-w-0 truncate text-left">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[13px] font-semibold text-foreground">
              {currentOrg.fullName}
            </span>
          </div>
          <div className="truncate text-xs text-muted-foreground">
            <span>{currentOrg.plan}</span>
          </div>
        </div>
      </div>
      {canSwitchOrganization && (
        <ConsoleIcon
          name={orgSwitcherOpen ? "expand_less" : "unfold_more"}
          size={16}
          className="ml-1 shrink-0 text-muted-foreground"
        />
      )}
    </>
  );

  return (
    <aside
      className={cn(
        "relative z-30 flex h-full w-64 shrink-0 flex-col justify-between border-r border-border bg-muted select-none",
        className,
      )}
    >
      {/* Top Section */}
      <div className="flex flex-col gap-4 p-3">
        {/* Org Switcher Banner */}
        {canSwitchOrganization ? (
          <Popover open={orgSwitcherOpen} onOpenChange={setOrgSwitcherOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                title="切换企业与组织"
                aria-expanded={orgSwitcherOpen}
                aria-haspopup="dialog"
                className={cn(
                  "flex w-full items-center justify-between rounded-lg border border-border p-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  orgSwitcherOpen
                    ? "bg-accent"
                    : "bg-surface hover:bg-secondary",
                )}
              >
                {orgCardSummary}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={8}
              aria-label="切换组织"
              className="w-72 max-w-[calc(100vw-24px)] overflow-hidden p-0"
            >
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
            </PopoverContent>
          </Popover>
        ) : (
          <div className="flex w-full items-center justify-between rounded-lg border border-border bg-surface p-2">
            {orgCardSummary}
          </div>
        )}

        {/* Navigation Tree (Organization-Scoped Strict) */}
        <nav aria-label="组织管理导航" className="space-y-1">
          {/* 落实冻结决议 9：左侧分组“组织空间”统一改为“组织管理” */}
          <div className="px-3 pb-2 text-xs font-medium text-muted-foreground">
            组织管理
          </div>

          {ORG_NAV_ITEMS.map((item) => {
            const isActive = activeNav === item.id;
            const badge = navBadge(item.id, counts);
            return (
              <button
                key={item.id}
                onClick={() => onSelectNav(item.id)}
                type="button"
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "relative flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isActive
                    ? "bg-accent text-accent-foreground before:absolute before:inset-y-2 before:inset-s-0 before:w-0.5 before:rounded-full before:bg-primary"
                    : "text-secondary-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <ConsoleIcon name={item.icon} size={16} />
                  <span className="truncate">{item.label}</span>
                </span>
                {badge && (
                  <StatusBadge
                    tone={isActive ? "accent" : "neutral"}
                    variant={isActive ? "default" : "outline"}
                    className="px-1.5 py-0 font-mono text-[11px] tabular-nums"
                  >
                    {badge}
                  </StatusBadge>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Footer Info Area */}
      <div className="space-y-2 border-t border-border p-3 text-xs text-muted-foreground">
        <div className="flex items-center justify-between">
          <span>所属企业</span>
          <span className="font-mono font-medium text-secondary-foreground">
            {currentOrg.badge ?? "默认企业"}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>组织版本</span>
          <span className="text-secondary-foreground">{currentOrg.plan}</span>
        </div>
      </div>
    </aside>
  );
};
