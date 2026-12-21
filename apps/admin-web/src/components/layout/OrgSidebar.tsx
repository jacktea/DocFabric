import React, { useState } from "react";
import {
  Button,
  ConsoleIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Organization, OperatorUser } from "../../types.ts";
import { ORG_NAV_ITEMS } from "../../constants/navigation.ts";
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
  isOrganizationAdmin?: boolean;
  activeNav: string;
  counts?: OrgNavCounts;
  canSwitchOrganization: boolean;
  initialOrgSwitcherOpen?: boolean;
  /** 桌面端 Icon Rail 收起态（56px）；移动端抽屉固定传 false。 */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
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
  isOrganizationAdmin,
  activeNav,
  counts,
  canSwitchOrganization,
  initialOrgSwitcherOpen = false,
  collapsed = false,
  onToggleCollapse,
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

  const canViewOrgOps = isOrganizationAdmin ?? user.role === "admin";
  const visibleNavItems = ORG_NAV_ITEMS.filter(
    (item) =>
      canViewOrgOps || (item.id !== "audit-logs" && item.id !== "outbox-dlq"),
  );

  const orgInitials = currentOrg.name.slice(0, 2);

  const orgCardSummary = (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-xs font-semibold text-foreground">
          {orgInitials}
        </div>
        {!collapsed && (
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
        )}
      </div>
      {!collapsed && canSwitchOrganization && (
        <ConsoleIcon
          name={orgSwitcherOpen ? "expand_less" : "unfold_more"}
          size={16}
          className="ml-1 shrink-0 text-muted-foreground"
        />
      )}
    </>
  );

  const switcherButton = (
    <button
      type="button"
      title={collapsed ? undefined : "切换企业与组织"}
      aria-label={
        collapsed
          ? `${orgInitials} · ${currentOrg.fullName} · 切换组织`
          : undefined
      }
      aria-expanded={orgSwitcherOpen}
      aria-haspopup="dialog"
      className={cn(
        "flex items-center rounded-lg border border-border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
        collapsed ? "size-10 justify-center p-0" : "w-full justify-between p-2",
        orgSwitcherOpen ? "bg-accent" : "bg-surface hover:bg-secondary",
      )}
    >
      {collapsed ? (
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-xs font-semibold text-foreground">
          {orgInitials}
        </div>
      ) : (
        orgCardSummary
      )}
    </button>
  );

  const collapseToggleButton = onToggleCollapse ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-testid="sidebar-collapse-toggle"
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          aria-expanded={!collapsed}
          onClick={onToggleCollapse}
        >
          <ConsoleIcon
            name={collapsed ? "panel_left_open" : "panel_left_close"}
            size={16}
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {collapsed ? "展开侧栏 (⌘\\ / Ctrl+\\)" : "收起侧栏 (⌘\\ / Ctrl+\\)"}
      </TooltipContent>
    </Tooltip>
  ) : null;

  return (
    <aside
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "relative z-30 flex h-full shrink-0 flex-col justify-between border-r border-border bg-muted transition-[width] duration-150 select-none",
        collapsed ? "w-14" : "w-64",
        className,
      )}
    >
      {/* Top Section */}
      <div
        className={cn("flex flex-col", collapsed ? "gap-3 p-2" : "gap-4 p-3")}
      >
        {/* Org Switcher Banner */}
        <div className={collapsed ? "flex justify-center" : undefined}>
          {canSwitchOrganization ? (
            <Popover open={orgSwitcherOpen} onOpenChange={setOrgSwitcherOpen}>
              {collapsed ? (
                <Tooltip open={orgSwitcherOpen ? false : undefined}>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>{switcherButton}</PopoverTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="right" sideOffset={8}>
                    {currentOrg.fullName} · 切换组织
                  </TooltipContent>
                </Tooltip>
              ) : (
                <PopoverTrigger asChild>{switcherButton}</PopoverTrigger>
              )}
              <PopoverContent
                side={collapsed ? "right" : "bottom"}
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
          ) : collapsed ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  aria-label={currentOrg.fullName}
                  className="flex size-10 items-center justify-center rounded-lg border border-border bg-surface"
                >
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-xs font-semibold text-foreground">
                    {orgInitials}
                  </div>
                </div>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                {currentOrg.fullName}
              </TooltipContent>
            </Tooltip>
          ) : (
            <div className="flex w-full items-center justify-between rounded-lg border border-border bg-surface p-2">
              {orgCardSummary}
            </div>
          )}
        </div>

        {/* Navigation Tree (Organization-Scoped Strict) */}
        <nav aria-label="组织管理导航" className="space-y-1">
          {/* 落实冻结决议 9：左侧分组“组织空间”统一改为“组织管理” */}
          {collapsed ? (
            <Separator className="mx-auto my-2 w-6" />
          ) : (
            <div className="px-3 pb-2 text-xs font-medium text-muted-foreground">
              组织管理
            </div>
          )}

          {visibleNavItems.map((item) => {
            const isActive = activeNav === item.id;
            const badge = navBadge(item.id, counts);
            const navButton = (
              <button
                key={item.id}
                data-testid={`sidebar-nav-${item.id}`}
                onClick={() => onSelectNav(item.id)}
                type="button"
                aria-current={isActive ? "page" : undefined}
                aria-label={collapsed ? item.label : undefined}
                className={cn(
                  "relative flex min-h-9 w-full items-center rounded-lg text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  collapsed
                    ? "justify-center px-0"
                    : "justify-between gap-2 px-3 text-left",
                  isActive
                    ? "bg-accent text-accent-foreground before:absolute before:inset-y-2 before:inset-s-0 before:w-0.5 before:rounded-full before:bg-primary"
                    : "text-secondary-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                {collapsed ? (
                  <ConsoleIcon name={item.icon} size={18} />
                ) : (
                  <>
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
                  </>
                )}
              </button>
            );

            if (!collapsed) return navButton;

            return (
              <Tooltip key={item.id}>
                <TooltipTrigger asChild>{navButton}</TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                  {badge ? `${item.label} · ${badge}` : item.label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </nav>
      </div>

      {/* Footer Info Area & Collapse Toggle */}
      <div
        className={cn(
          "border-t border-border text-xs text-muted-foreground",
          collapsed ? "flex flex-col items-center p-2" : "space-y-2 p-3",
        )}
      >
        {!collapsed && (
          <>
            <div className="flex items-center justify-between">
              <span>所属企业</span>
              <span className="font-mono font-medium text-secondary-foreground">
                {currentOrg.badge ?? "默认企业"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>组织版本</span>
              <span className="text-secondary-foreground">
                {currentOrg.plan}
              </span>
            </div>
          </>
        )}
        {collapseToggleButton && (
          <div
            className={cn(
              "flex items-center",
              collapsed ? "justify-center" : "justify-between pt-1",
            )}
          >
            {!collapsed && (
              <span className="text-[11px] text-muted-foreground">
                收起导航栏
              </span>
            )}
            {collapseToggleButton}
          </div>
        )}
      </div>
    </aside>
  );
};
