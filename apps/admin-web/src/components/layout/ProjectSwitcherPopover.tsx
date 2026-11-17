import React, { useEffect, useRef, useState } from "react";
import {
  Button,
  ConsoleIcon,
  Input,
  ScrollArea,
  Separator,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Project, Organization } from "../../types.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";

interface ProjectSwitcherPopoverProps {
  currentProject: Project;
  projects: Project[];
  currentOrg: Organization;
  onSelectProject: (project: Project) => void;
  onNavigateToHub: () => void;
  onOpenCreateProject?: () => void;
  onClose: () => void;
}

export const ProjectSwitcherPopover: React.FC<ProjectSwitcherPopoverProps> = ({
  currentProject,
  projects,
  currentOrg,
  onSelectProject,
  onNavigateToHub,
  onOpenCreateProject,
  onClose,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 严格只筛选当前组织下当前用户有权限的项目
  const filteredProjects = projects.filter(
    (p) => !p.orgId || p.orgId === currentOrg.id,
  );

  const query = searchTerm.toLowerCase();
  const matchedProjects = filteredProjects.filter(
    (p) =>
      p.name.toLowerCase().includes(query) ||
      p.code.toLowerCase().includes(query) ||
      p.version.toLowerCase().includes(query) ||
      p.description.toLowerCase().includes(query),
  );

  const starredProjects = matchedProjects.filter((p) => p.starred);

  return (
    <div className="flex flex-col overflow-hidden text-foreground">
      {/* Search Filter Bar */}
      <div className="border-b border-border bg-muted/50 p-2.5">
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
            aria-label="搜索项目"
            placeholder="搜索项目名称、代号或版本…"
            className="w-full pl-8 pr-10"
          />
          <kbd className="pointer-events-none absolute right-2 rounded border border-border bg-muted px-1 py-0.5 font-mono text-[9px] leading-none text-muted-foreground">
            ESC
          </kbd>
        </div>
      </div>

      {/* Scrollable Project List Container */}
      <ScrollArea className="max-h-[340px]">
        <div className="space-y-2.5 p-1.5">
          {/* Group 1: 当前组织可访问项目 */}
          <div>
            <div className="flex items-center justify-between px-2 py-2 text-xs font-medium text-muted-foreground">
              <span>当前组织项目</span>
              <span className="font-mono text-[10px] font-normal">
                {currentOrg.name} ({matchedProjects.length})
              </span>
            </div>

            <div className="mt-0.5 space-y-0.5">
              {matchedProjects.length === 0 ? (
                <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                  未找到匹配的项目
                </div>
              ) : (
                matchedProjects.map((project) => {
                  const isActive = project.id === currentProject.id;
                  return (
                    <button
                      type="button"
                      aria-current={isActive ? "true" : undefined}
                      key={project.id}
                      onClick={() => {
                        onSelectProject(project);
                        onClose();
                      }}
                      className={cn(
                        "group flex min-h-10 w-full cursor-pointer items-center justify-between rounded-md border px-2 py-2 text-left transition-colors",
                        isActive
                          ? "border-primary/30 bg-accent text-foreground"
                          : "border-transparent text-secondary-foreground hover:bg-secondary",
                      )}
                    >
                      <span className="min-w-0 flex-1 pr-2">
                        <span className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              "size-2 shrink-0 rounded-full",
                              isActive
                                ? "bg-primary"
                                : "bg-input group-hover:bg-muted-foreground",
                            )}
                          />
                          <span
                            className={cn(
                              "truncate text-xs",
                              isActive
                                ? "font-semibold text-primary"
                                : "font-medium text-foreground",
                            )}
                          >
                            {project.name}
                          </span>
                          {project.version && (
                            <StatusBadge
                              tone={isActive ? "accent" : "neutral"}
                              className="px-1 py-0 font-mono text-[10px]"
                            >
                              {project.version}
                            </StatusBadge>
                          )}
                        </span>
                        <span
                          className={cn(
                            "block truncate pl-3.5 text-xs",
                            isActive
                              ? "text-primary/80"
                              : "text-muted-foreground",
                          )}
                        >
                          {project.team ? `${project.team} · ` : ""}
                          {project.sitesCount}个发布站点
                        </span>
                      </span>

                      {isActive ? (
                        <ConsoleIcon
                          name="check"
                          size={18}
                          className="shrink-0 text-primary"
                        />
                      ) : (
                        <ConsoleIcon
                          name="star"
                          size={16}
                          className={cn(
                            "shrink-0 transition-opacity",
                            project.starred
                              ? "text-warning"
                              : "text-muted-foreground opacity-0 group-hover:opacity-100",
                          )}
                        />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Group 2: 星标收藏 (快捷访问) */}
          {starredProjects.length > 0 && (
            <div className="border-t border-border pt-1">
              <div className="flex items-center gap-1 px-2 py-2 text-xs font-medium text-muted-foreground">
                <ConsoleIcon name="grade" size={13} className="text-warning" />
                <span>快捷星标收藏</span>
              </div>
              <div className="mt-0.5 space-y-0.5">
                {starredProjects.map((sp) => (
                  <button
                    type="button"
                    key={`starred-${sp.id}`}
                    onClick={() => {
                      onSelectProject(sp);
                      onClose();
                    }}
                    className="group flex min-h-9 w-full cursor-pointer items-center justify-between rounded-md px-2 py-2 text-left text-secondary-foreground transition-colors hover:bg-secondary"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ConsoleIcon
                        name="folder"
                        size={16}
                        className="text-muted-foreground group-hover:text-primary"
                      />
                      <span className="truncate text-xs font-medium text-foreground">
                        {sp.name}
                      </span>
                    </span>
                    {sp.version && (
                      <StatusBadge
                        tone="neutral"
                        className="px-1 py-0 font-mono text-[10px]"
                      >
                        {sp.version}
                      </StatusBadge>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </ScrollArea>

      <Separator />

      {/* Bottom Action Footer: 统一提供“新建项目”与“前往项目中心” */}
      <div className="flex items-center justify-between gap-1.5 bg-muted/50 p-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="flex-1 text-xs"
          onClick={() => {
            onClose();
            if (onOpenCreateProject) {
              onOpenCreateProject();
            } else {
              onNavigateToHub();
            }
          }}
        >
          <ConsoleIcon name="add" size={14} />
          <span>新建项目</span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="flex-1 text-xs text-muted-foreground hover:text-primary"
          onClick={() => {
            onClose();
            onNavigateToHub();
          }}
        >
          <ConsoleIcon name="grid_view" size={14} />
          <span>项目中心 ↗</span>
        </Button>
      </div>
    </div>
  );
};
