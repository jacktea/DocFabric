import React from "react";
import {
  Button,
  Card,
  CardContent,
  CardFooter,
  ConsoleIcon,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Project } from "../../types.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";

interface ProjectCardProps {
  project: Project;
  viewMode: "grid" | "list";
  onEnterProject: (project: Project) => void;
}

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  viewMode,
  onEnterProject,
}) => {
  const getSiteIcon = (type: string) => {
    switch (type) {
      case "help_center":
        return "help_center";
      case "developer_portal":
        return "terminal";
      case "internal_kb":
        return "lock";
      case "community":
        return "code";
      default:
        return "description";
    }
  };

  // 冻结决定 9：最多展示 3 个站点，多出展示 +N
  const visibleSites = project.sites.slice(0, 3);
  const extraSitesCount = project.sites.length - visibleSites.length;
  const metricsAvailable = project.metricsAvailable !== false;

  if (viewMode === "list") {
    return (
      <Card className="group gap-0 py-0 shadow-xs transition-colors hover:border-input">
        <CardContent className="flex items-center justify-between gap-2 p-4">
          <div className="flex min-w-0 flex-1 items-center gap-3.5 pr-4">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-sm font-semibold text-foreground">
              {project.code}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-foreground transition-colors group-hover:text-primary">
                  {project.name}
                </h3>
                {project.version && (
                  <StatusBadge
                    tone="neutral"
                    className="px-1.5 py-0 font-mono text-[11px]"
                  >
                    {project.version}
                  </StatusBadge>
                )}
                {project.status === "archived" && (
                  <StatusBadge tone="warning" className="text-[10px]">
                    已归档
                  </StatusBadge>
                )}
                {project.team && (
                  <>
                    <span className="text-xs text-muted-foreground">·</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {project.team}
                    </span>
                  </>
                )}
              </div>
              {project.description && (
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {project.description}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-4">
            <div className="hidden text-right md:block">
              {metricsAvailable ? (
                <>
                  <div className="font-mono text-xs font-medium text-secondary-foreground">
                    {project.contentCount} 项内容 · {project.sitesCount} 个站点
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {project.lastVisited}
                  </div>
                </>
              ) : (
                <div className="text-xs text-muted-foreground">
                  内容/站点统计未提供
                </div>
              )}
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onEnterProject(project)}
            >
              <span>进入项目</span>
              <ConsoleIcon name="arrow_forward" size={16} />
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="group flex flex-col justify-between gap-0 overflow-hidden py-0 shadow-xs">
      <CardContent className="border-b border-border p-4">
        <div className="flex items-start justify-between">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-sm font-semibold text-foreground">
              {project.code}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-base font-semibold text-foreground transition-colors group-hover:text-primary">
                  {project.name}
                </h3>
                {project.version && (
                  <StatusBadge
                    tone="neutral"
                    className="px-1.5 py-0 font-mono text-[11px]"
                  >
                    {project.version}
                  </StatusBadge>
                )}
                {project.status === "archived" && (
                  <StatusBadge tone="warning" className="text-[11px]">
                    已归档
                  </StatusBadge>
                )}
              </div>
              {project.description && (
                <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  {project.description}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Project Metrics Summary (项知识内容 / 发布站点 / 待复核隐患) */}
        {metricsAvailable ? (
          <div className="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-muted p-3 text-xs">
            <div className="px-2">
              <div className="text-[11px] font-medium text-muted-foreground">
                知识内容
              </div>
              <div className="mt-1 text-sm font-medium tabular-nums text-foreground">
                {project.contentCount}{" "}
                <span className="text-xs font-normal text-muted-foreground">
                  项
                </span>
              </div>
            </div>
            <div className="border-l border-border px-2">
              <div className="text-[11px] font-medium text-muted-foreground">
                发布站点
              </div>
              <div className="mt-1 text-sm font-medium tabular-nums text-foreground">
                {project.sitesCount}{" "}
                <span className="text-xs font-normal text-muted-foreground">
                  个
                </span>
              </div>
            </div>
            <div className="border-l border-border px-2">
              <div className="text-[11px] font-medium text-muted-foreground">
                待复核隐患
              </div>
              <div
                className={cn(
                  "mt-0.5 font-mono text-sm font-semibold",
                  project.risksCount > 0 ? "text-warning" : "text-success",
                )}
              >
                {project.risksCount} 项
                {project.risksCount === 0 && (
                  <span className="ml-1 font-sans text-[10px]">(良好)</span>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
            内容、站点和成员统计暂不可用
          </div>
        )}

        {/* Sites Badges (最多展示 3 个，超过展示 +N) */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted-foreground">发布站点:</span>
          {metricsAvailable ? (
            <>
              {visibleSites.map((site) => (
                <StatusBadge
                  key={site.id}
                  tone="neutral"
                  icon={getSiteIcon(site.type)}
                  className="rounded-md px-2 py-0.5 font-normal"
                >
                  {site.name}
                </StatusBadge>
              ))}
              {extraSitesCount > 0 && (
                <StatusBadge
                  tone="neutral"
                  variant="outline"
                  className="px-1.5 py-0 font-mono text-[11px]"
                >
                  +{extraSitesCount}
                </StatusBadge>
              )}
              {project.sites.length === 0 && (
                <span className="text-xs text-muted-foreground">暂无站点</span>
              )}
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              站点数据暂不可用
            </span>
          )}
        </div>
      </CardContent>

      {/* Card Footer */}
      <CardFooter className="flex items-center justify-between bg-muted px-4 py-3 text-xs">
        <div className="mr-2 flex min-w-0 items-center gap-2 truncate text-muted-foreground">
          {project.team && <span className="truncate">{project.team}</span>}
          {metricsAvailable ? (
            <>
              <span>·</span>
              <span className="shrink-0">成员 {project.membersCount} 位</span>
              <span>·</span>
              <span className="shrink-0 font-mono">{project.lastUpdated}</span>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              · 成员与更新时间未提供
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onEnterProject(project)}
        >
          <span>进入项目</span>
          <ConsoleIcon name="arrow_forward" size={16} />
        </Button>
      </CardFooter>
    </Card>
  );
};
