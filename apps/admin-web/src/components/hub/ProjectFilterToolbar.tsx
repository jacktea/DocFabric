import React from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import { FilterToolbar } from "../patterns/FilterToolbar.tsx";

interface ProjectFilterToolbarProps {
  searchTerm: string;
  onSearchChange: (val: string) => void;
  statusFilter: string;
  onStatusFilterChange: (val: string) => void;
  teamFilter: string;
  onTeamFilterChange: (val: string) => void;
  sortBy: string;
  onSortByChange: (val: string) => void;
  viewMode: "grid" | "list";
  onViewModeChange: (mode: "grid" | "list") => void;
  teams: string[];
  /** false: the contract provides no counts/teams/timestamps; disable those choices. */
  metricsAvailable?: boolean;
}

export const ProjectFilterToolbar: React.FC<ProjectFilterToolbarProps> = ({
  searchTerm,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  teamFilter,
  onTeamFilterChange,
  sortBy,
  onSortByChange,
  viewMode,
  onViewModeChange,
  teams,
  metricsAvailable = true,
}) => {
  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
    statusFilter !== "all" ||
    (metricsAvailable && teamFilter !== "all"),
  );

  return (
    <FilterToolbar
      searchValue={searchTerm}
      onSearchChange={onSearchChange}
      searchPlaceholder="搜索项目"
      searchAriaLabel="搜索项目"
      hasActiveFilters={hasActiveFilters}
      onReset={() => {
        onSearchChange("");
        onStatusFilterChange("all");
        onTeamFilterChange("all");
      }}
      filters={[
        {
          id: "hub-status-filter",
          label: "项目状态",
          value: statusFilter,
          onChange: onStatusFilterChange,
          className: "w-36",
          options: [
            { value: "all", label: "项目状态: 全部" },
            { value: "active", label: "正常" },
            { value: "archived", label: "已归档" },
          ],
        },
        {
          id: "hub-team-filter",
          label: "归属团队",
          value: teamFilter,
          disabled: !metricsAvailable,
          onChange: onTeamFilterChange,
          className: "w-44",
          options: [
            {
              value: "all",
              label: `归属团队: ${metricsAvailable ? "全部团队" : "未提供"}`,
            },
            ...teams.map((t) => ({ value: t, label: t })),
          ],
        },
        {
          id: "hub-sort-by",
          label: "排序方式",
          value: sortBy,
          onChange: onSortByChange,
          className: "w-48",
          options: [
            {
              value: "updated",
              label: `排序: ${
                metricsAvailable ? "最近更新" : "契约顺序（未提供更新时间）"
              }`,
              disabled: !metricsAvailable,
            },
            { value: "name", label: "按项目名称 (A-Z)" },
            {
              value: "content",
              label: `按知识内容篇数${metricsAvailable ? "" : "（未提供）"}`,
              disabled: !metricsAvailable,
            },
            {
              value: "sites",
              label: `按发布站点数${metricsAvailable ? "" : "（未提供）"}`,
              disabled: !metricsAvailable,
            },
          ],
        },
      ]}
      extraFilters={
        <div
          className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface p-0.5"
          role="group"
          aria-label="项目列表视图模式"
        >
          <Button
            type="button"
            variant={viewMode === "grid" ? "secondary" : "ghost"}
            size="icon-xs"
            onClick={() => onViewModeChange("grid")}
            aria-pressed={viewMode === "grid"}
            aria-label="网格卡片视图"
            title="网格卡片视图"
            className={
              viewMode === "grid" ? "bg-accent text-primary" : undefined
            }
          >
            <ConsoleIcon name="grid_view" size={16} />
          </Button>
          <Button
            type="button"
            variant={viewMode === "list" ? "secondary" : "ghost"}
            size="icon-xs"
            onClick={() => onViewModeChange("list")}
            aria-pressed={viewMode === "list"}
            aria-label="紧凑列表清单视图"
            title="紧凑列表清单视图"
            className={
              viewMode === "list" ? "bg-accent text-primary" : undefined
            }
          >
            <ConsoleIcon name="view_list" size={16} />
          </Button>
        </div>
      }
    />
  );
};
