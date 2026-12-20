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
  /** 可选的结构化负责人选项（如项目成员目录 userId -> 显示名）。提供时优先启用。 */
  ownerOptions?: readonly { value: string; label: string }[];
  /** 空间内文档管理页隐藏冗余的「知识空间」筛选。 */
  hideSpaceFilter?: boolean;
  /** 可选的目录子树筛选选项（仅限单空间上下文）。 */
  subtreeOptions?: readonly { value: string; label: string }[];
  /** 是否展示审阅人与未解决批注联合筛选（P2-T162 文档台账启用）。 */
  reviewFilters?: boolean;
}

/**
 * Builds strongly-typed `FilterToolbarProps` for document management lists
 * so `ListPage.filterToolbar`, `SpaceDocumentsTab`, and `DocumentToolbar` share one canonical definition.
 */
export function buildDocumentFilterToolbarProps({
  spaces,
  filters,
  onFilterChange,
  onResetFilters,
  ownerDirectory = true,
  locales = [],
  owners = [],
  ownerOptions: structuredOwnerOptions,
  hideSpaceFilter = false,
  subtreeOptions,
  reviewFilters = false,
}: DocumentToolbarProps): FilterToolbarProps {
  const hasStructuredOwners = structuredOwnerOptions !== undefined;
  const ownerEnabled = hasStructuredOwners || ownerDirectory;
  const resolvedOwnerOptions = hasStructuredOwners
    ? structuredOwnerOptions
    : ownerDirectory
      ? owners.map((name) => ({ value: name, label: name }))
      : [];

  return {
    searchValue: filters.search ?? "",
    searchPlaceholder: "搜索文档",
    searchAriaLabel: "搜索文档",
    onSearchChange: (search) => onFilterChange({ search }),
    hasActiveFilters: Boolean(
      filters.search ||
      [
        hideSpaceFilter ? undefined : filters.spaceId,
        filters.subtreeRootNodeId,
        filters.editorialState,
        filters.audience,
        filters.locale,
        filters.owner,
        filters.assignedReviewerUserId,
        filters.hasOpenAnnotations === undefined
          ? "all"
          : String(filters.hasOpenAnnotations),
        filters.view,
      ].some((value) => value && value !== "all"),
    ),
    resetLabel: "重置筛选",
    onReset: onResetFilters,
    filters: [
      ...(hideSpaceFilter
        ? []
        : [
            {
              label: "知识空间",
              id: "filter-space",
              value: filters.spaceId ?? "all",
              onChange: (val: string) => {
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
          ]),
      ...(subtreeOptions
        ? [
            {
              id: "document-filter-subtree",
              label: "目录范围",
              value: filters.subtreeRootNodeId ?? "all",
              onChange: (val: string) => {
                onFilterChange({
                  subtreeRootNodeId: val === "all" ? undefined : val,
                });
              },
              options: [{ value: "all", label: "全部目录" }, ...subtreeOptions],
            },
          ]
        : []),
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
        disabled: !ownerEnabled,
        onChange: (val) => onFilterChange({ owner: val }),
        options: [
          {
            value: "all",
            label: ownerEnabled ? "全部负责人" : "负责人未开放",
          },
          ...resolvedOwnerOptions,
        ],
      },
      ...(reviewFilters
        ? [
            {
              id: "document-filter-reviewer",
              label: "审阅人",
              value: filters.assignedReviewerUserId ?? "all",
              onChange: (val: string) => {
                onFilterChange({
                  assignedReviewerUserId: val,
                  ...(val !== "all" ? { view: "all" as const } : {}),
                });
              },
              options: [
                { value: "all", label: "全部审阅人" },
                { value: "me", label: "待我审阅" },
                { value: "unassigned", label: "未指派审阅人" },
              ],
            },
            {
              id: "document-filter-open-annotations",
              label: "未解决批注",
              value:
                filters.hasOpenAnnotations === undefined
                  ? "all"
                  : String(filters.hasOpenAnnotations),
              onChange: (val: string) => {
                onFilterChange({
                  hasOpenAnnotations:
                    val === "all" ? undefined : val === "true",
                });
              },
              options: [
                { value: "all", label: "全部批注状态" },
                { value: "true", label: "有未解决批注" },
                { value: "false", label: "无未解决批注" },
              ],
            },
          ]
        : []),
    ],
  };
}

export const DocumentToolbar: React.FC<DocumentToolbarProps> = (props) => (
  <FilterToolbar {...buildDocumentFilterToolbarProps(props)} />
);
