import React from "react";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";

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
  return (
    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-2">
      {/* Search and Filters */}
      <div className="flex flex-wrap items-center gap-2 flex-1">
        {/* Search input */}
        <div className="relative w-full sm:w-64">
          <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-slate-400">
            <Icon name="search" size={16} />
          </span>
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索项目"
            aria-label="搜索项目"
            className="console-input w-full pl-8 pr-8"
          />
          {searchTerm && (
            <button
              onClick={() => onSearchChange("")}
              className="absolute inset-y-0 right-0 pr-2 flex items-center text-slate-400 hover:text-slate-600"
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>

        {/* Status Filter */}
        <div className="w-36">
          <UiSelect
            sizeVariant="md"
            value={statusFilter}
            onChange={(val) => onStatusFilterChange(val)}
            options={[
              { value: "all", label: "项目状态: 全部" },
              { value: "active", label: "正常" },
              { value: "archived", label: "已归档" },
            ]}
          />
        </div>

        {/* Team Filter */}
        <div className="w-44">
          <UiSelect
            sizeVariant="md"
            value={teamFilter}
            disabled={!metricsAvailable}
            onChange={(val) => onTeamFilterChange(val)}
            options={[
              {
                value: "all",
                label: `归属团队: ${metricsAvailable ? "全部团队" : "未提供"}`,
              },
              ...teams.map((t) => ({ value: t, label: t })),
            ]}
          />
        </div>
      </div>

      {/* Sort & View Toggle */}
      <div className="flex items-center gap-2 md:shrink-0">
        <div className="min-w-0 flex-1 md:w-48">
          <UiSelect
            sizeVariant="md"
            value={sortBy}
            onChange={(val) => onSortByChange(val)}
            options={[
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
            ]}
          />
        </div>

        {/* View Mode Toggle */}
        <div className="console-panel inline-flex shrink-0 rounded-lg p-1">
          <button
            onClick={() => onViewModeChange("grid")}
            className={`h-7 w-7 flex items-center justify-center rounded-md cursor-pointer transition-colors ${
              viewMode === "grid"
                ? "bg-[var(--console-selected)] text-brand-700"
                : "text-slate-400 hover:text-slate-700"
            }`}
            aria-pressed={viewMode === "grid"}
            title="网格卡片视图"
          >
            <Icon name="grid_view" size={16} />
          </button>
          <button
            onClick={() => onViewModeChange("list")}
            className={`h-7 w-7 flex items-center justify-center rounded-md cursor-pointer transition-colors ${
              viewMode === "list"
                ? "bg-[var(--console-selected)] text-brand-700"
                : "text-slate-400 hover:text-slate-700"
            }`}
            aria-pressed={viewMode === "list"}
            title="紧凑列表清单视图"
          >
            <Icon name="view_list" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
};
