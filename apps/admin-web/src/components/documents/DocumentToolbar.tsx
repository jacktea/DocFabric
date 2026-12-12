import React from "react";
import type { SpaceItem, DocumentFilterParams } from "../../types.ts";
import { FilterToolbar, type FilterToolbarProps } from "../patterns/index.ts";

export interface DocumentToolbarProps {
  spaces: SpaceItem[];
  filters: DocumentFilterParams;
  onFilterChange: (filters: Partial<DocumentFilterParams>) => void;
  onResetFilters: () => void;
  /** 契约是否提供成员名册（负责人显示名）；Phase 7 前真实模式为 false。 */
  ownerDirectory?: boolean;
  /** 项目真实启用/已出现的语种列表（来自项目默认语种与已加载文档变体）。 */
  locales?: readonly string[];
  /** 动态负责人目录（来自已加载文档/空间的 ownerName/ownerTeam，不使用假名单）。 */
  owners?: readonly string[];
}

/**
 * Builds strongly-typed `FilterToolbarProps` for `DocumentManagementView`
 * so `ListPage.filterToolbar` and `DocumentToolbar` share one canonical definition.
 */
export function buildDocumentFilterToolbarProps({
  spaces,
  filters,
  onFilterChange,
  onResetFilters,
  ownerDirectory = true,
  locales = [],
  owners = [],
}: DocumentToolbarProps): FilterToolbarProps {
  const ownerOptions = ownerDirectory ? owners : [];

  return {
    searchValue: filters.search ?? "",
    searchPlaceholder: "搜索文档",
    searchAriaLabel: "搜索文档",
    onSearchChange: (search) => onFilterChange({ search }),
    hasActiveFilters: Boolean(
      filters.search ||
      [
        filters.spaceId,
        filters.subtreeRootNodeId,
        filters.editorialState,
        filters.audience,
        filters.locale,
        filters.owner,
        filters.view,
      ].some((value) => value && value !== "all"),
    ),
    resetLabel: "重置筛选",
    onReset: onResetFilters,
    filters: [
      {
        label: "知识空间",
        id: "filter-space",
        value: filters.spaceId ?? "all",
        onChange: (val) => {
          onFilterChange({
            spaceId: val,
            subtreeRootNodeId: undefined,
          });
        },
        options: [
          { value: "all", label: "全部空间" },
          ...spaces.map((s) => ({ value: s.id, label: s.name })),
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
          ...locales.map((locale) => ({ value: locale, label: locale })),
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
    ],
  };
}

export const DocumentToolbar: React.FC<DocumentToolbarProps> = (props) => (
  <FilterToolbar {...buildDocumentFilterToolbarProps(props)} />
);
