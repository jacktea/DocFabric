import React from "react";
import type {
  SpaceItem,
  CollectionItem,
  DocumentFilterParams,
} from "../../types.ts";
import { Icon } from "../common/Icon.tsx";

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
        <select
          id="filter-space"
          value={filters.spaceId ?? "all"}
          onChange={(e) => {
            const newSpace = e.target.value;
            // 切换或清空 Space 时，自动重置 collectionId
            onFilterChange({
              spaceId: newSpace,
              collectionId: "all",
            });
          }}
          className="border border-slate-200 text-xs py-1 px-2 pr-6 rounded bg-white text-slate-700 hover:border-slate-300 focus:ring-1 focus:ring-indigo-600 focus:border-indigo-600 outline-none cursor-pointer"
        >
          <option value="all">知识空间: 全部空间</option>
          {spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        {/* 2. 集合筛选 (filter-collection) —— 严格依赖 Space Filter */}
        <select
          id="filter-collection"
          disabled={!isSpaceSelected}
          value={filters.collectionId ?? ""}
          onChange={(e) => onFilterChange({ collectionId: e.target.value })}
          className={`border border-slate-200 text-xs py-1 px-2 pr-6 rounded outline-none transition-colors ${
            !isSpaceSelected
              ? "bg-slate-50 text-slate-400 disabled:cursor-not-allowed border-slate-200"
              : "bg-white text-slate-700 hover:border-slate-300 focus:ring-1 focus:ring-indigo-600 focus:border-indigo-600 cursor-pointer"
          }`}
        >
          {!isSpaceSelected ? (
            <option value="">集合: 请先选择知识空间</option>
          ) : (
            <>
              <option value="all">集合: 全部集合</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </>
          )}
        </select>

        {/* 3. 编校状态筛选 (严格禁止 published) */}
        <select
          value={filters.editorialState ?? "all"}
          onChange={(e) =>
            onFilterChange({
              editorialState: e.target.value as any,
            })
          }
          className="border border-slate-200 text-xs py-1 px-2 pr-6 rounded bg-white text-slate-700 hover:border-slate-300 focus:ring-1 focus:ring-indigo-600 focus:border-indigo-600 outline-none cursor-pointer"
        >
          <option value="all">状态: 全部状态</option>
          <option value="draft">草稿</option>
          <option value="in_review">审核中</option>
          <option value="approved">已批准</option>
          <option value="archived">已归档</option>
        </select>

        {/* 4. 适用版本筛选（真实模式选项来自 listProjectVersions 契约键位） */}
        <select
          value={filters.version ?? "all"}
          onChange={(e) => onFilterChange({ version: e.target.value })}
          className="border border-slate-200 text-xs py-1 px-2 pr-6 rounded bg-white text-slate-700 hover:border-slate-300 focus:ring-1 focus:ring-indigo-600 focus:border-indigo-600 outline-none cursor-pointer"
        >
          <option value="all">适用版本: 全部版本</option>
          {versions.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>

        {/* 5. 受众筛选 */}
        <select
          value={filters.audience ?? "all"}
          onChange={(e) => onFilterChange({ audience: e.target.value })}
          className="border border-slate-200 text-xs py-1 px-2 pr-6 rounded bg-white text-slate-700 hover:border-slate-300 focus:ring-1 focus:ring-indigo-600 focus:border-indigo-600 outline-none cursor-pointer"
        >
          <option value="all">受众: 全部受众</option>
          <option value="Public">Public</option>
          <option value="Customer">Customer</option>
          <option value="Partner">Partner</option>
          <option value="Internal">Internal</option>
          <option value="Private">Private</option>
        </select>

        {/* 6. 语言筛选 */}
        <select
          value={filters.locale ?? "all"}
          onChange={(e) => onFilterChange({ locale: e.target.value })}
          className="border border-slate-200 text-xs py-1 px-2 pr-6 rounded bg-white text-slate-700 hover:border-slate-300 focus:ring-1 focus:ring-indigo-600 focus:border-indigo-600 outline-none cursor-pointer"
        >
          <option value="all">语言: 全部语言</option>
          <option value="zh-CN">zh-CN</option>
          <option value="en-US">en-US</option>
        </select>

        {/* 7. 负责人筛选（契约未开放成员名册时显式不可用，Phase 7） */}
        <select
          value={filters.owner ?? "all"}
          disabled={!ownerDirectory}
          title={
            ownerDirectory
              ? undefined
              : "正式契约未提供成员显示名（Phase 7 未开放），负责人筛选不可用"
          }
          onChange={(e) => onFilterChange({ owner: e.target.value })}
          className={`border text-xs py-1 px-2 pr-6 rounded outline-none transition-colors ${
            ownerDirectory
              ? "border-slate-200 bg-white text-slate-700 hover:border-slate-300 focus:ring-1 focus:ring-indigo-600 focus:border-indigo-600 cursor-pointer"
              : "border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed"
          }`}
        >
          <option value="all">
            {ownerDirectory ? "负责人: 全部负责人" : "负责人: 未开放"}
          </option>
          {ownerOptions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>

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
