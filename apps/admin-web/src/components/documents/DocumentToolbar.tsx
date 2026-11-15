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
    <div className="console-panel space-y-3 p-3">
      {/* 搜索框 */}
      <div className="relative w-full sm:max-w-sm">
        <Icon
          name="search"
          size={16}
          className="console-muted absolute left-3 top-2.5 pointer-events-none"
        />
        <input
          type="text"
          value={filters.search ?? ""}
          onChange={(e) => onFilterChange({ search: e.target.value })}
          aria-label="搜索文档"
          placeholder="搜索文档"
          className="console-input w-full pl-9"
        />
      </div>

      {/* 级联与多维筛选下拉列表 */}
      <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
        {/* 1. 知识空间筛选 (filter-space) */}
        <div className="min-w-0 sm:w-40">
          <UiSelect
            sizeVariant="md"
            aria-label="知识空间"
            id="filter-space"
            value={filters.spaceId ?? "all"}
            onChange={(val) => {
              onFilterChange({
                spaceId: val,
                collectionId: "all",
              });
            }}
            options={[
              { value: "all", label: "全部空间" },
              ...spaces.map((s) => ({ value: s.id, label: s.name })),
            ]}
          />
        </div>

        {/* 2. 集合筛选 (filter-collection) —— 严格依赖 Space Filter */}
        <div className="min-w-0 sm:w-40">
          <UiSelect
            sizeVariant="md"
            aria-label="集合"
            id="filter-collection"
            disabled={!isSpaceSelected}
            value={isSpaceSelected ? (filters.collectionId ?? "all") : ""}
            onChange={(val) => onFilterChange({ collectionId: val })}
            options={
              !isSpaceSelected
                ? [{ value: "", label: "请先选空间" }]
                : [
                    { value: "all", label: "全部集合" },
                    ...collections.map((c) => ({ value: c.id, label: c.name })),
                  ]
            }
          />
        </div>

        {/* 3. 编校状态筛选 (严格禁止 published) */}
        <div className="min-w-0 sm:w-32">
          <UiSelect
            sizeVariant="md"
            aria-label="编校状态"
            value={filters.editorialState ?? "all"}
            onChange={(val) =>
              onFilterChange({
                editorialState: val as any,
              })
            }
            options={[
              { value: "all", label: "全部状态" },
              { value: "draft", label: "草稿" },
              { value: "in_review", label: "审核中" },
              { value: "approved", label: "已批准" },
              { value: "archived", label: "已归档" },
            ]}
          />
        </div>

        {/* 4. 适用版本筛选（真实模式选项来自 listProjectVersions 契约键位） */}
        <div className="min-w-0 sm:w-36">
          <UiSelect
            sizeVariant="md"
            aria-label="适用版本"
            value={filters.version ?? "all"}
            onChange={(val) => onFilterChange({ version: val })}
            options={[
              { value: "all", label: "全部版本" },
              ...versions.map((v) => ({ value: v, label: v })),
            ]}
          />
        </div>

        {/* 5. 受众筛选 */}
        <div className="min-w-0 sm:w-32">
          <UiSelect
            sizeVariant="md"
            aria-label="受众"
            value={filters.audience ?? "all"}
            onChange={(val) => onFilterChange({ audience: val })}
            options={[
              { value: "all", label: "全部受众" },
              { value: "Public", label: "Public" },
              { value: "Customer", label: "Customer" },
              { value: "Partner", label: "Partner" },
              { value: "Internal", label: "Internal" },
              { value: "Private", label: "Private" },
            ]}
          />
        </div>

        {/* 6. 语言筛选 */}
        <div className="min-w-0 sm:w-28">
          <UiSelect
            sizeVariant="md"
            aria-label="语言"
            value={filters.locale ?? "all"}
            onChange={(val) => onFilterChange({ locale: val })}
            options={[
              { value: "all", label: "全部语言" },
              { value: "zh-CN", label: "zh-CN" },
              { value: "en-US", label: "en-US" },
            ]}
          />
        </div>

        {/* 7. 负责人筛选（契约未开放成员名册时显式不可用，Phase 7） */}
        <div className="min-w-0 sm:w-36">
          <UiSelect
            sizeVariant="md"
            aria-label="负责人"
            value={filters.owner ?? "all"}
            disabled={!ownerDirectory}
            onChange={(val) => onFilterChange({ owner: val })}
            options={[
              {
                value: "all",
                label: ownerDirectory ? "全部负责人" : "负责人未开放",
              },
              ...ownerOptions.map((name) => ({ value: name, label: name })),
            ]}
          />
        </div>

        {/* 重置筛选按钮 */}
        <button
          type="button"
          onClick={onResetFilters}
          className="console-button justify-self-start"
        >
          重置筛选
        </button>
      </div>
    </div>
  );
};
