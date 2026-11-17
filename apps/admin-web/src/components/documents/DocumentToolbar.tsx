import React from "react";
import type {
  SpaceItem,
  CollectionItem,
  DocumentFilterParams,
} from "../../types.ts";
import { FilterToolbar } from "../patterns/index.ts";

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
    <FilterToolbar
      searchValue={filters.search ?? ""}
      searchPlaceholder="搜索文档"
      searchAriaLabel="搜索文档"
      onSearchChange={(search) => onFilterChange({ search })}
      hasActiveFilters={Boolean(
        filters.search ||
        [
          filters.spaceId,
          filters.collectionId,
          filters.editorialState,
          filters.version,
          filters.audience,
          filters.locale,
          filters.owner,
          filters.view,
        ].some((value) => value && value !== "all"),
      )}
      resetLabel="重置筛选"
      onReset={onResetFilters}
      filters={[
        {
          label: "知识空间",
          id: "filter-space",
          value: filters.spaceId ?? "all",
          onChange: (val) => {
            onFilterChange({
              spaceId: val,
              collectionId: "all",
            });
          },
          options: [
            { value: "all", label: "全部空间" },
            ...spaces.map((s) => ({ value: s.id, label: s.name })),
          ],
        },
        {
          label: "集合",
          id: "filter-collection",
          disabled: !isSpaceSelected,
          value: isSpaceSelected ? (filters.collectionId ?? "all") : "",
          onChange: (val) => onFilterChange({ collectionId: val }),
          options: !isSpaceSelected
            ? [{ value: "", label: "请先选空间" }]
            : [
                { value: "all", label: "全部集合" },
                ...collections.map((c) => ({ value: c.id, label: c.name })),
              ],
        },
        {
          id: "document-filter-2",

          label: "编校状态",
          value: filters.editorialState ?? "all",
          onChange: (val) =>
            onFilterChange({
              editorialState: val as DocumentFilterParams["editorialState"],
            }),
          options: [
            { value: "all", label: "全部状态" },
            { value: "draft", label: "草稿" },
            { value: "in_review", label: "审核中" },
            { value: "approved", label: "已批准" },
            { value: "archived", label: "已归档" },
          ],
        },
        {
          id: "document-filter-3",

          label: "适用版本",
          value: filters.version ?? "all",
          onChange: (val) => onFilterChange({ version: val }),
          options: [
            { value: "all", label: "全部版本" },
            ...versions.map((v) => ({ value: v, label: v })),
          ],
        },
        {
          id: "document-filter-4",

          label: "受众",
          value: filters.audience ?? "all",
          onChange: (val) => onFilterChange({ audience: val }),
          options: [
            { value: "all", label: "全部受众" },
            { value: "Public", label: "Public" },
            { value: "Customer", label: "Customer" },
            { value: "Partner", label: "Partner" },
            { value: "Internal", label: "Internal" },
            { value: "Private", label: "Private" },
          ],
        },
        {
          id: "document-filter-5",

          label: "语言",
          value: filters.locale ?? "all",
          onChange: (val) => onFilterChange({ locale: val }),
          options: [
            { value: "all", label: "全部语言" },
            { value: "zh-CN", label: "zh-CN" },
            { value: "en-US", label: "en-US" },
          ],
        },
        {
          id: "document-filter-6",

          label: "负责人",
          value: filters.owner ?? "all",
          disabled: !ownerDirectory,
          onChange: (val) => onFilterChange({ owner: val }),
          options: [
            {
              value: "all",
              label: ownerDirectory ? "全部负责人" : "负责人未开放",
            },
            ...ownerOptions.map((name) => ({ value: name, label: name })),
          ],
        },
      ]}
    />
  );
};
