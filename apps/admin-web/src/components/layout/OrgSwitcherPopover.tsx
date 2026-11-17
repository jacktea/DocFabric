import React, { useEffect, useRef, useState } from "react";
import { ConsoleIcon, Input, ScrollArea, Separator } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Organization, OperatorUser } from "../../types.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";

interface OrgSwitcherPopoverProps {
  currentOrg: Organization;
  organizations: Organization[];
  user: OperatorUser;
  onSelectOrg: (org: Organization) => void;
  onClose: () => void;
}

export const OrgSwitcherPopover: React.FC<OrgSwitcherPopoverProps> = ({
  currentOrg,
  organizations,
  user,
  onSelectOrg,
  onClose,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filteredOrgs = organizations.filter(
    (o) =>
      o.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      o.fullName.toLowerCase().includes(searchTerm.toLowerCase()),
  );

  return (
    <div className="flex flex-col overflow-hidden select-none text-foreground">
      {/* Top Search Header */}
      <div className="border-b border-border bg-muted/50 p-2.5 pb-2">
        <div className="relative flex w-full items-center">
          <ConsoleIcon
            name="search"
            size={16}
            className="pointer-events-none absolute left-2.5 text-muted-foreground"
          />
          <Input
            ref={inputRef}
            size="sm"
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            aria-label="搜索组织"
            placeholder="搜索组织"
            className="w-full pl-8 pr-10"
          />
          <kbd className="pointer-events-none absolute right-2 rounded border border-border bg-muted px-1 py-0.5 font-mono text-[9px] text-muted-foreground">
            ESC
          </kbd>
        </div>
        <div className="mt-2 flex items-center justify-between px-1 text-[11px] text-muted-foreground">
          <span className="max-w-[170px] truncate">
            {user.name} ({user.email})
          </span>
          <span className="font-mono text-secondary-foreground">
            {organizations.length} 个组织
          </span>
        </div>
      </div>

      {/* Section Label: 冻结决定——组织管理与所属组织 */}
      <div className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
        所属企业与组织
      </div>

      {/* Organization List */}
      <ScrollArea className="max-h-60">
        <div className="space-y-1 px-1.5 py-1">
          {filteredOrgs.length === 0 ? (
            <div className="py-4 text-center text-xs text-muted-foreground">
              未找到匹配的组织
            </div>
          ) : (
            filteredOrgs.map((org) => {
              const isCurrent = org.id === currentOrg.id;
              return (
                <button
                  key={org.id}
                  type="button"
                  aria-current={isCurrent ? "true" : undefined}
                  onClick={() => {
                    onSelectOrg(org);
                    onClose();
                  }}
                  className={cn(
                    "flex min-h-10 w-full cursor-pointer items-center justify-between rounded-md border p-2 text-left transition-colors",
                    isCurrent
                      ? "border-primary/30 bg-accent text-foreground"
                      : "border-transparent text-secondary-foreground hover:bg-secondary",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        "flex size-7 shrink-0 items-center justify-center rounded text-xs font-bold",
                        isCurrent
                          ? "bg-primary text-primary-foreground"
                          : "bg-secondary text-secondary-foreground",
                      )}
                    >
                      {org.name.slice(0, 1)}
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-semibold">
                          {org.name}
                        </span>
                        {org.badge && (
                          <StatusBadge
                            tone="accent"
                            className="px-1.5 py-0 text-[10px]"
                          >
                            {org.badge}
                          </StatusBadge>
                        )}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {org.projectsCount} 个项目 · {org.membersCount} 位成员
                      </span>
                    </span>
                  </span>

                  {isCurrent && (
                    <ConsoleIcon
                      name="check"
                      size={16}
                      className="ml-2 shrink-0 text-primary"
                    />
                  )}
                </button>
              );
            })
          )}
        </div>
      </ScrollArea>

      <Separator />

      {/* Footer Notice: 冻结纠正 */}
      <div className="bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
        切换组织后将重新加载该组织的项目列表
      </div>
    </div>
  );
};
