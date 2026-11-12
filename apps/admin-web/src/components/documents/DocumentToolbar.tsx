import React from "react";
import type {
  SpaceItem,
  CollectionItem,
  DocumentFilterParams,
} from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";

interface DocumentToolbarProps {
  spaces: SpaceItem[];
  collections: CollectionItem[];
  filters: DocumentFilterParams;
  onFilterChange: (filters: Partial<DocumentFilterParams>) => void;
  onResetFilters: () => void;
  /** 适用版本筛选选项：真实模式由 listProjectVersions 提供契约键位。 */
  versionOptions?: string[];
  /** 契约是否提供成员名册（负责人显示名）；Phase 7 前真实模式为 false。 */
  ownerDirectory?: boolean;
}

/** T003 演示键位（真实模式由服务提供契约口径，缺省保留冻结演示选项）。 */
const DEMO_VERSION_OPTIONS = ["v3.0", "v2.1", "v1.x", "全版本"];
const DEMO_OWNER_OPTIONS = ["李文华", "刘芳", "王敏", "陈晨", "研发效能团队"];

export const DocumentToolbar: React.FC<DocumentToolbarProps> = ({
  spaces,
  collections,
  filters,
  onFilterChange,
  onResetFilters,
  versionOptions,
  ownerDirectory = true,
}) => {
  const isSpaceSelected = Boolean(filters.spaceId && filters.spaceId !== "all");
  const versions = versionOptions ?? DEMO_VERSION_OPTIONS;
  const ownerOptions = ownerDirectory ? DEMO_OWNER_OPTIONS : [];

  return (
    <div className="bg-white border border-slate-200/90 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2.5 shadow-2xs">
      {/* 搜索框 */}
      <div className="relative w-80">
        <Icon
          name="search"
          size={16}
          className="absolute left-2.5 top-2.5 text-slate-400 pointer-events-none"
        />
        <input
          type="text"
          value={filters.search ?? ""}
          onChange={(e) => onFilterChange({ search: e.target.value })}
          placeholder="搜索文档标题、摘要或负责人... (回车检索)"
          className="w-full bg-slate-50 hover:bg-white focus:bg-white text-xs pl-8 pr-3 py-1.5 rounded border border-slate-200 focus:border-indigo-600 focus:ring-1 focus:ring-indigo-600 outline-none placeholder:text-slate-400 transition-all"
        />
      </div>

      {/* 级联与多维筛选下拉列表 */}
      <div className="flex flex-wrap items-center gap-2">
        {/* 1. 知识空间筛选 (filter-space) */}
        <div className="w-40">
          <UiSelect
            id="filter-space"
            value={filters.spaceId ?? "all"}
            onChange={(val) => {
              onFilterChange({
                spaceId: val,
                collectionId: "all",
              });
            }}
            options={[
              { value: "all", label: "知识空间: 全部空间" },
              ...spaces.map((s) => ({ value: s.id, label: s.name })),
            ]}
          />
        </div>

        {/* 2. 集合筛选 (filter-collection) —— 严格依赖 Space Filter */}
        <div className="w-40">
          <UiSelect
            id="filter-collection"
            disabled={!isSpaceSelected}
            value={filters.collectionId ?? ""}
            onChange={(val) => onFilterChange({ collectionId: val })}
            options={
              !isSpaceSelected
                ? [{ value: "", label: "集合: 请先选择知识空间" }]
                : [
                    { value: "all", label: "集合: 全部集合" },
                    ...collections.map((c) => ({ value: c.id, label: c.name })),
                  ]
            }
          />
        </div>

        {/* 3. 编校状态筛选 (严格禁止 published) */}
        <div className="w-32">
          <UiSelect
            value={filters.editorialState ?? "all"}
            onChange={(val) =>
              onFilterChange({
                editorialState: val as any,
              })
            }
            options={[
              { value: "all", label: "状态: 全部状态" },
              { value: "draft", label: "草稿" },
              { value: "in_review", label: "审核中" },
              { value: "approved", label: "已批准" },
              { value: "archived", label: "已归档" },
            ]}
          />
        </div>

        {/* 4. 适用版本筛选（真实模式选项来自 listProjectVersions 契约键位） */}
        <div className="w-36">
          <UiSelect
            value={filters.version ?? "all"}
            onChange={(val) => onFilterChange({ version: val })}
            options={[
              { value: "all", label: "适用版本: 全部版本" },
              ...versions.map((v) => ({ value: v, label: v })),
            ]}
          />
        </div>

        {/* 5. 受众筛选 */}
        <div className="w-32">
          <UiSelect
            value={filters.audience ?? "all"}
            onChange={(val) => onFilterChange({ audience: val })}
            options={[
              { value: "all", label: "受众: 全部受众" },
              { value: "Public", label: "Public" },
              { value: "Customer", label: "Customer" },
              { value: "Partner", label: "Partner" },
              { value: "Internal", label: "Internal" },
              { value: "Private", label: "Private" },
            ]}
          />
        </div>

        {/* 6. 语言筛选 */}
        <div className="w-28">
          <UiSelect
            value={filters.locale ?? "all"}
            onChange={(val) => onFilterChange({ locale: val })}
            options={[
              { value: "all", label: "语言: 全部语言" },
              { value: "zh-CN", label: "zh-CN" },
              { value: "en-US", label: "en-US" },
            ]}
          />
        </div>

        {/* 7. 负责人筛选（契约未开放成员名册时显式不可用，Phase 7） */}
        <div className="w-36">
          <UiSelect
            value={filters.owner ?? "all"}
            disabled={!ownerDirectory}
            onChange={(val) => onFilterChange({ owner: val })}
            options={[
              {
                value: "all",
                label: ownerDirectory ? "负责人: 全部负责人" : "负责人: 未开放",
              },
              ...ownerOptions.map((name) => ({ value: name, label: name })),
            ]}
          />
        </div>

        {/* 重置筛选按钮 */}
        <button
          type="button"
          onClick={onResetFilters}
          className="text-xs text-indigo-600 hover:text-indigo-800 font-medium px-2 py-1 rounded hover:bg-indigo-50 transition-colors"
        >
          重置筛选
        </button>
      </div>
    </div>
  );
};
