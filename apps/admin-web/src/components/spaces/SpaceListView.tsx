import {
  ConsoleIcon as Icon,
  Button,
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@docfabric/ui";
import {
  ListPage,
  Section,
  StatusBadge,
  TruncateTip,
} from "../patterns/index.ts";
import { TableRowActions } from "../patterns/TableRowActions.tsx";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Project, SpaceItem } from "../../types.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import {
  filterAndSortSpaces,
  type SpaceService,
  type SpaceFilterParams,
  type CreateSpaceInput,
} from "../../services/spaceService.ts";
import { CreateSpaceModal } from "./CreateSpaceModal.tsx";
import { DeleteSpaceModal } from "./DeleteSpaceModal.tsx";
import { ImportNewSpaceModal } from "../transfer/ImportNewSpaceModal.tsx";
import { IMPORT_COMPLETED_EVENT } from "../../services/transferService.ts";
import {
  BoundAssetPreview,
  type BoundAssetMeta,
} from "../assets/AssetPreview.tsx";
import type { AssetService } from "../../services/assetService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

interface SpaceListViewProps {
  currentProject: Project;
  onSelectSpace: (
    spaceId: string,
    initialTab?: "workspace" | "overview" | "permissions" | "settings",
  ) => void;
  spaceService?: SpaceService;
  assetService?: AssetService;
  /** ?demo=fixture keeps the T004 offline journey; default is real Core. */
  demo?: boolean;
  autoOpenCreate?: boolean;
}

function spaceGlyph(spaceId: string): string {
  if (spaceId === "space-user-guide") return "menu_book";
  if (spaceId === "space-dev-knowledge") return "terminal";
  if (spaceId === "space-internal-rd") return "account_tree";
  return "settings_suggest";
}

const BOOK_COVER_SURFACES = [
  "bg-card",
  "bg-secondary/55",
  "bg-accent/40",
  "bg-muted/65",
] as const;

function spaceCornerRibbon(
  space: SpaceItem,
): { label: string; className: string } | null {
  if (space.lifecycle === "archived") {
    return {
      label: "已归档",
      className:
        "bg-muted/95 text-muted-foreground border-b border-r border-border/70",
    };
  }
  switch (space.defaultAudience) {
    case "public":
      return {
        label: "公开",
        className: "bg-primary text-primary-foreground",
      };
    case "customer":
      return {
        label: "外部",
        className: "bg-primary text-primary-foreground",
      };
    case "partner":
      return {
        label: "伙伴",
        className: "bg-primary text-primary-foreground",
      };
    default:
      return null;
  }
}

interface SpaceGridCardProps {
  space: SpaceItem;
  index: number;
  assetService?: AssetService;
  demoMode: boolean;
  canDelete?: boolean;
  onSelectSpace: SpaceListViewProps["onSelectSpace"];
  onRequestDelete?: (space: SpaceItem) => void;
}

const SpaceGridCard: React.FC<SpaceGridCardProps> = React.memo(
  ({
    space,
    index,
    assetService,
    demoMode,
    canDelete = false,
    onSelectSpace,
    onRequestDelete,
  }) => {
    const [hasCoverImage, setHasCoverImage] = useState(false);

    useEffect(() => {
      setHasCoverImage(false);
    }, [space.coverImageAssetId]);

    const handleResolved = (meta: BoundAssetMeta | null, missing: boolean) => {
      if (missing || !meta) {
        setHasCoverImage(false);
        return;
      }
      const imageReady =
        meta.mediaType === "image/svg+xml" ||
        meta.details.image?.previewState === "ready";
      setHasCoverImage(imageReady);
    };

    const isArchived = space.lifecycle === "archived";
    const ribbon = spaceCornerRibbon(space);
    const surfaceClass = isArchived
      ? "bg-muted/70"
      : BOOK_COVER_SURFACES[index % BOOK_COVER_SURFACES.length];

    return (
      <div
        tabIndex={0}
        data-space-card={space.id}
        onClick={() => onSelectSpace(space.id, "workspace")}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          onSelectSpace(space.id, "workspace");
        }}
        className="group relative aspect-[210/297] flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-xs cursor-pointer transition-[transform,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-primary hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* 底层：无封面或加载期间的轻量书封底面 + 左侧书脊线 */}
        <div
          className={`absolute inset-0 pointer-events-none transition-colors ${surfaceClass}`}
        >
          {!hasCoverImage && (
            <div
              aria-hidden="true"
              className={`absolute inset-y-0 left-0 w-1 ${
                isArchived ? "bg-border" : "bg-primary/25"
              }`}
            />
          )}
          <div
            aria-hidden="true"
            className="absolute -bottom-2.5 -right-2.5 w-14 h-14 rounded-tl-2xl bg-foreground/[0.035] flex items-center justify-center text-foreground/[0.10]"
          >
            <Icon name={spaceGlyph(space.id)} size={24} />
          </div>
        </div>

        {/* 封面图片（铺满紧凑书封） */}
        {space.coverImageAssetId && (
          <div className="absolute inset-0 pointer-events-none">
            <BoundAssetPreview
              assetId={space.coverImageAssetId}
              assetService={assetService}
              demo={demoMode}
              variant="thumbnail"
              alt={`${space.name} 封面`}
              imageClassName="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              placeholderClassName="block h-full w-full opacity-0"
              fallback={null}
              onResolved={handleResolved}
            />
            {hasCoverImage && (
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/25 to-black/75"
              />
            )}
          </div>
        )}

        {/* 左上角紧凑标签（贴角丝带） */}
        {ribbon && (
          <span
            className={`absolute top-0 left-0 z-20 rounded-br-md px-2 py-0.5 text-[11px] font-medium leading-4 pointer-events-none ${ribbon.className}`}
          >
            {ribbon.label}
          </span>
        )}

        {/* 右上角悬停快捷设置/删除按钮 */}
        <div className="absolute top-1.5 right-1.5 z-20 flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            aria-label={`设置空间：${space.name}`}
            title="空间设置"
            className="h-6 w-6 rounded-md bg-card/85 text-foreground backdrop-blur-xs shadow-xs hover:bg-card"
            onClick={(event) => {
              event.stopPropagation();
              onSelectSpace(space.id, "settings");
            }}
          >
            <Icon name="settings" size={13} />
          </Button>
          {canDelete && onRequestDelete && (
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label={`删除空间：${space.name}`}
              title="删除空间"
              data-testid={`grid-delete-space-${space.id}`}
              className="h-6 w-6 rounded-md bg-card/85 text-destructive-surface-foreground backdrop-blur-xs shadow-xs hover:bg-destructive-surface"
              onClick={(event) => {
                event.stopPropagation();
                onRequestDelete(space);
              }}
            >
              <Icon name="delete" size={13} />
            </Button>
          )}
        </div>

        {/* 书封文字区：标题、可选简介与底部轻量元信息 */}
        <div className="relative z-10 flex flex-1 flex-col px-3 pt-6 pb-2.5 pointer-events-none">
          <h2
            className={`text-[13px] font-semibold leading-snug line-clamp-2 ${
              hasCoverImage
                ? "text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)]"
                : "text-foreground group-hover:text-primary transition-colors"
            }`}
            title={space.name}
          >
            {space.name}
          </h2>
          {space.description && (
            <p
              className={`mt-1 text-xs leading-relaxed line-clamp-2 ${
                hasCoverImage
                  ? "text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.4)]"
                  : "text-muted-foreground"
              }`}
            >
              {space.description}
            </p>
          )}
          {(space.docCount !== undefined ||
            space.defaultLocale !== undefined) && (
            <div
              className={`mt-auto flex items-center gap-1.5 pt-2 text-[11px] leading-4 tabular-nums ${
                hasCoverImage ? "text-white/90" : "text-muted-foreground"
              }`}
            >
              {space.docCount !== undefined && <span>{space.docCount} 篇</span>}
              {space.docCount !== undefined &&
                space.defaultLocale !== undefined && (
                  <span aria-hidden="true">·</span>
                )}
              {space.defaultLocale !== undefined && (
                <span className="truncate font-mono">
                  {space.defaultLocale ?? "跟随项目"}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  },
);

export const SpaceListView: React.FC<SpaceListViewProps> = ({
  currentProject,
  onSelectSpace,
  spaceService: injectedService,
  assetService,
  demo = false,
  autoOpenCreate = false,
}) => {
  const demoMode = demo;
  const consoleServices = useConsoleServices(demoMode);
  const baseService = useMemo(
    () => injectedService ?? consoleServices.space,
    [injectedService, consoleServices],
  );
  const [service, setService] = useState<SpaceService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const contractMode = !service.demo;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [allSpaces, setAllSpaces] = useState<SpaceItem[]>([]);
  const [summary, setSummary] = useState<{
    totalSpaces: number;
    activeSpaces: number;
    archivedSpaces: number;
    totalFolders: number;
    totalDocs: number;
    docsAvailable: boolean;
    foldersAvailable: boolean;
  }>({
    totalSpaces: 0,
    activeSpaces: 0,
    archivedSpaces: 0,
    totalFolders: 0,
    totalDocs: 0,
    docsAvailable: true,
    foldersAvailable: true,
  });

  // 筛选与排序状态
  const [search, setSearch] = useState("");
  const [audienceFilter, setAudienceFilter] = useState("all");
  const [ownerFilter, setOwnerFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<
    "active" | "archived" | "all"
  >("all");
  const [sortBy, setSortBy] = useState<"updated" | "name" | "docs" | "created">(
    demo ? "updated" : "name",
  );
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const loadSeqRef = useRef(0);
  const folderLoadAttemptedRef = useRef<string | null>(null);

  // 新建弹窗
  const [createModalOpen, setCreateModalOpen] = useState(false);
  // 删除空间弹窗
  const [deleteTargetSpace, setDeleteTargetSpace] = useState<SpaceItem | null>(
    null,
  );
  // 「导入为新知识空间」弹窗（仅 Project Administrator）
  const [importNewSpaceOpen, setImportNewSpaceOpen] = useState(false);
  const importNewSpaceTriggerRef = useRef<HTMLButtonElement | null>(null);

  // 刷新加载全量空间：默认网格视图不请求每个空间的完整文档树（仅列表视图按需拉取）。
  const loadData = useCallback(
    async (background = false, includeFolderCounts?: boolean) => {
      const seq = ++loadSeqRef.current;
      try {
        if (!background) {
          setLoading(true);
          folderLoadAttemptedRef.current = includeFolderCounts
            ? currentProject.id
            : null;
        }
        setError(null);
        const wantFolders =
          includeFolderCounts ??
          (!contractMode || viewModeRef.current === "list");
        if (wantFolders) {
          folderLoadAttemptedRef.current = currentProject.id;
        }
        const res = await service.listSpaces(currentProject.id, undefined, {
          includeCounts: true,
          includeFolderCounts: wantFolders,
        });
        if (seq !== loadSeqRef.current) return;
        setAllSpaces(res.spaces);
        setSummary({
          ...res.summary,
          docsAvailable: res.summary.docsAvailable ?? true,
          foldersAvailable: res.summary.foldersAvailable ?? true,
        });
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(viewErrorFrom(err));
      } finally {
        if (seq === loadSeqRef.current && !background) setLoading(false);
      }
    },
    [currentProject.id, service, contractMode],
  );

  useEffect(() => {
    folderLoadAttemptedRef.current = null;
    void loadData();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [loadData]);

  useEffect(() => {
    const onImportCompleted = (event: Event) => {
      const detail = (
        event as CustomEvent<{ projectId?: string; jobId?: string }>
      ).detail;
      if (detail?.projectId && detail.projectId !== currentProject.id) return;
      void loadData(true);
    };
    window.addEventListener(IMPORT_COMPLETED_EVENT, onImportCompleted);
    return () =>
      window.removeEventListener(IMPORT_COMPLETED_EVENT, onImportCompleted);
  }, [currentProject.id, loadData]);

  // 仅当用户主动切换到列表视图且尚未尝试过文件夹计数拉取时，后台补齐一次（失败不死循环）。
  useEffect(() => {
    if (
      contractMode &&
      viewMode === "list" &&
      !loading &&
      !error &&
      !summary.foldersAvailable &&
      allSpaces.length > 0 &&
      folderLoadAttemptedRef.current !== currentProject.id
    ) {
      folderLoadAttemptedRef.current = currentProject.id;
      void loadData(true, true);
    }
  }, [
    contractMode,
    currentProject.id,
    viewMode,
    loading,
    error,
    summary.foldersAvailable,
    allSpaces.length,
    loadData,
  ]);

  const spaces = useMemo(() => {
    const params: SpaceFilterParams = {
      search,
      audience: audienceFilter,
      owner: ownerFilter,
      status: statusFilter,
      sort: sortBy,
    };
    return filterAndSortSpaces(allSpaces, params, demo ? "updated" : "name");
  }, [
    allSpaces,
    search,
    audienceFilter,
    ownerFilter,
    statusFilter,
    sortBy,
    demo,
  ]);

  const isProjectAdministrator =
    !contractMode || currentProject.role === "administrator";
  const canCreate =
    currentProject.status === "active" && isProjectAdministrator;
  const canDelete =
    isProjectAdministrator && currentProject.status !== "archived";
  const canImportNewSpace = isProjectAdministrator;
  const importNewSpaceDisabledReason =
    currentProject.status === "archived"
      ? "当前项目已归档，导入新建知识空间已禁用（仅允许导出）。"
      : null;

  useEffect(() => {
    if (autoOpenCreate && canCreate) {
      setCreateModalOpen(true);
    }
  }, [autoOpenCreate, canCreate]);
  const metadataSupported = !contractMode
    ? true
    : allSpaces.length
      ? allSpaces[0].slug !== undefined
      : undefined;
  const handleCreateSpace = async (input: CreateSpaceInput, key: string) => {
    await service.createSpace(currentProject.id, input, key);
    await loadData(true);
    // 侧栏徽标由 ProjectAppShell 持有；创建后显式刷新，不必离开当前页。
    window.dispatchEvent(new CustomEvent("docfabric:spaces-changed"));
  };

  const ownerOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const space of allSpaces) {
      if (space.ownerTeam) seen.add(space.ownerTeam);
      if (space.ownerName) seen.add(space.ownerName);
    }
    return [...seen].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [allSpaces]);

  const defaultSort = demo ? "updated" : "name";
  const hasActiveFilters = Boolean(
    search ||
    audienceFilter !== "all" ||
    ownerFilter !== "all" ||
    statusFilter !== "all" ||
    sortBy !== defaultSort,
  );

  // 重置筛选
  const handleResetFilters = () => {
    setSearch("");
    setAudienceFilter("all");
    setOwnerFilter("all");
    setStatusFilter("all");
    setSortBy(defaultSort);
  };

  return (
    <>
      <ListPage
        as="main"
        data-testid="space-list-view"
        header={{
          title: "知识空间",
          description: "管理项目内的全部知识空间、单父级目录树与默认内容规则。",
          actions:
            canCreate || canImportNewSpace ? (
              <div className="flex flex-wrap items-center gap-2">
                {canImportNewSpace && (
                  <Button
                    ref={importNewSpaceTriggerRef}
                    size="sm"
                    type="button"
                    variant="outline"
                    disabled={Boolean(importNewSpaceDisabledReason)}
                    title={
                      importNewSpaceDisabledReason ??
                      "导入 DocFabric 原生包（.dfpkg）为新知识空间"
                    }
                    data-testid="space-import-new-btn"
                    onClick={() => setImportNewSpaceOpen(true)}
                  >
                    <Icon name="file_upload" size={16} />
                    导入为新知识空间（.dfpkg）
                  </Button>
                )}
                {canCreate && (
                  <Button
                    size="sm"
                    type="button"
                    onClick={() => setCreateModalOpen(true)}
                  >
                    <Icon name="add" size={16} />
                    新建知识空间
                  </Button>
                )}
              </div>
            ) : undefined,
        }}
        contextBanner={
          currentProject.status === "archived"
            ? {
                tone: "warning",
                icon: "archive",
                title: "项目已归档，只读。",
                "data-testid": "spaces-archived-banner",
              }
            : undefined
        }
        summaryBar={{
          ariaLabel: "知识空间统计摘要",
          "data-testid": "spaces-summary-bar",
          items: [
            {
              id: "spaces",
              label: "知识空间",
              value: summary.totalSpaces,
              tone: "accent",
              emphasis: true,
            },
            {
              id: "folders",
              label: "文件夹",
              value:
                summary.foldersAvailable === false
                  ? null
                  : summary.totalFolders,
              tone: "neutral",
            },
            {
              id: "docs",
              label: "文档",
              value: summary.docsAvailable === false ? null : summary.totalDocs,
              tone: "neutral",
            },
          ],
          hint: "严格归属：1 篇文档仅属 1 个空间 · 知识空间仅容纳文档，FAQ 与 API 契约由项目独立维护",
        }}
        filterToolbar={{
          searchValue: search,
          onSearchChange: setSearch,
          searchAriaLabel: "搜索知识空间",
          searchPlaceholder: "搜索空间名称、标识或描述",
          hasActiveFilters,
          onReset: handleResetFilters,
          filters: [
            {
              id: "space-audience-filter",
              label: "默认受众",
              value: audienceFilter,
              onChange: setAudienceFilter,
              className: "w-40",
              options: [
                { value: "all", label: "默认受众: 全部" },
                { value: "public", label: "Public" },
                { value: "customer", label: "Customer" },
                { value: "internal", label: "Internal" },
                { value: "partner", label: "Partner" },
                { value: "private", label: "Private" },
              ],
            },
            {
              id: "space-owner-filter",
              label: "负责人",
              value: ownerFilter,
              onChange: setOwnerFilter,
              className: "w-40",
              options: [
                { value: "all", label: "负责人: 全部" },
                ...ownerOptions.map((owner) => ({
                  value: owner,
                  label: owner,
                })),
              ],
            },
            {
              id: "space-status-filter",
              label: "空间状态",
              value: statusFilter,
              onChange: (val) =>
                setStatusFilter(val as "active" | "archived" | "all"),
              className: "w-32",
              options: [
                { value: "all", label: "状态: 全部" },
                { value: "active", label: "正常" },
                { value: "archived", label: "已归档" },
              ],
            },
            {
              id: "space-sort-filter",
              label: "排序",
              value: sortBy,
              onChange: (val) =>
                setSortBy(val as "updated" | "name" | "docs" | "created"),
              className: "w-44",
              options: [
                {
                  value: "updated",
                  label: `最近更新${contractMode ? "（未提供）" : ""}`,
                  disabled: contractMode,
                },
                { value: "name", label: "名称 (A-Z)" },
                {
                  value: "docs",
                  label: "文档规模 (多到少)",
                },
                {
                  value: "created",
                  label: `创建时间${contractMode ? "（未提供）" : ""}`,
                  disabled: contractMode,
                },
              ],
            },
          ],
          trailing: (
            <div className="inline-flex items-center rounded-lg border border-border bg-muted p-0.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setViewMode("grid")}
                aria-pressed={viewMode === "grid"}
                data-testid="spaces-view-grid-btn"
                className={`h-7 px-2 rounded-md text-xs flex items-center gap-1 ${
                  viewMode === "grid"
                    ? "bg-surface text-foreground font-semibold shadow-xs hover:bg-surface hover:text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                aria-label="网格视图"
              >
                <Icon name="grid_view" size={14} />
                <span>网格</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setViewMode("list")}
                aria-pressed={viewMode === "list"}
                data-testid="spaces-view-list-btn"
                className={`h-7 px-2 rounded-md text-xs flex items-center gap-1 ${
                  viewMode === "list"
                    ? "bg-surface text-foreground font-semibold shadow-xs hover:bg-surface hover:text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                aria-label="列表视图"
              >
                <Icon name="format_list_bulleted" size={14} />
                <span>列表</span>
              </Button>
            </div>
          ),
        }}
      >
        {loading ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在载入知识空间列表..."
          />
        ) : error ? (
          <AsyncState
            state="error"
            error={error}
            title="载入知识空间遇到错误"
            secondaryAction={{
              label: "重新登录",
              onClick: () => (window.location.hash = "#/login"),
            }}
            primaryAction={{
              label: "重试加载",
              onClick: () => void loadData(),
            }}
          />
        ) : spaces.length === 0 ? (
          // 空状态机覆盖：筛选无结果与首次空数据互斥
          hasActiveFilters ? (
            <Section ariaLabel="知识空间空状态">
              <AsyncState
                state="no-results"
                title="未找到匹配的知识空间"
                description="没有空间符合当前筛选与搜索条件"
                primaryAction={{
                  label: "重置筛选条件",
                  onClick: handleResetFilters,
                }}
              />
            </Section>
          ) : (
            <Section ariaLabel="知识空间空状态">
              <AsyncState
                state="empty"
                icon="folder_open"
                title="暂无知识空间"
                description="创建首个知识空间，开启项目内容结构化管理"
                primaryAction={
                  canCreate
                    ? {
                        label: "新建知识空间",
                        onClick: () => setCreateModalOpen(true),
                      }
                    : undefined
                }
              />
            </Section>
          )
        ) : viewMode === "grid" ? (
          <div className="space-y-3">
            <div
              className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,152px),1fr))] gap-3"
              role="region"
              aria-label="知识空间网格"
              data-testid="spaces-grid-view"
            >
              {spaces.map((s, index) => (
                <SpaceGridCard
                  key={s.id}
                  space={s}
                  index={index}
                  assetService={assetService}
                  demoMode={demoMode}
                  canDelete={canDelete}
                  onSelectSpace={onSelectSpace}
                  onRequestDelete={setDeleteTargetSpace}
                />
              ))}
            </div>

            <div className="px-1 py-0.5 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2 tabular-nums">
              <span>
                显示 1–{spaces.length} / 共 {summary.totalSpaces} 个空间
              </span>
            </div>
          </div>
        ) : (
          <Section
            ariaLabel="知识空间列表"
            variant="flush"
            footer={
              <div className="flex w-full flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                <span>
                  显示 1–{spaces.length} / 共 {summary.totalSpaces} 个空间
                </span>
              </div>
            }
          >
            <div
              className="overflow-x-auto"
              role="region"
              aria-label="知识空间表格"
              tabIndex={0}
            >
              <Table className="w-full min-w-[960px] text-left border-collapse">
                <TableHeader>
                  <TableRow className="border-b border-border text-xs font-medium">
                    <TableHead className="max-w-[340px] py-2.5 px-4">
                      空间名称
                    </TableHead>
                    <TableHead className="py-2.5 px-4">文档规模</TableHead>
                    <TableHead className="py-2.5 px-4">文件夹数</TableHead>
                    <TableHead className="py-2.5 px-4">默认语言</TableHead>
                    <TableHead className="py-2.5 px-4">默认受众</TableHead>
                    <TableHead className="py-2.5 px-4">负责人</TableHead>
                    <TableHead className="py-2.5 px-4">状态</TableHead>
                    <TableHead className="py-2.5 px-4 text-right">
                      操作
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-border text-xs">
                  {spaces.map((s) => {
                    const isArchived = s.lifecycle === "archived";

                    return (
                      <TableRow
                        key={s.id}
                        onClick={() => onSelectSpace(s.id, "workspace")}
                        className="cursor-pointer transition-colors hover:bg-muted"
                      >
                        {/* 空间名称与描述：列宽封顶，描述单行截断 + hover 全文 */}
                        <TableCell className="max-w-[340px] py-2.5 px-4">
                          <div className="flex items-center gap-3">
                            <div
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border border-border overflow-hidden ${
                                isArchived
                                  ? "bg-muted text-muted-foreground"
                                  : "bg-accent text-primary"
                              }`}
                            >
                              {s.coverImageAssetId ? (
                                <BoundAssetPreview
                                  assetId={s.coverImageAssetId}
                                  assetService={assetService}
                                  demo={demoMode}
                                  variant="thumbnail"
                                  alt={`${s.name} 封面`}
                                  imageClassName="w-full h-full object-cover"
                                  fallback={
                                    <Icon name={spaceGlyph(s.id)} size={18} />
                                  }
                                />
                              ) : (
                                <Icon name={spaceGlyph(s.id)} size={18} />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <Button
                                  variant="link"
                                  type="button"
                                  className="h-auto min-h-8 whitespace-normal justify-start px-0 text-left font-semibold text-foreground truncate hover:text-primary"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onSelectSpace(s.id, "workspace");
                                  }}
                                >
                                  {s.name}
                                </Button>
                              </div>
                              <TruncateTip
                                text={s.description || "暂无描述"}
                                lines={1}
                                className="mt-0.5 text-xs text-muted-foreground"
                              />
                            </div>
                          </div>
                        </TableCell>

                        {/* 文档规模 */}
                        <TableCell className="py-3.5 px-4 font-medium text-foreground">
                          {s.docCount === undefined ? "—" : `${s.docCount} 篇`}
                        </TableCell>

                        {/* 文件夹数 */}
                        <TableCell className="py-3.5 px-4 text-muted-foreground">
                          {s.folderCount === undefined
                            ? "—"
                            : `${s.folderCount} 个文件夹`}
                        </TableCell>

                        {/* 默认语言 */}
                        <TableCell className="py-3.5 px-4 text-muted-foreground font-mono text-xs">
                          {s.defaultLocale ??
                            (s.defaultLocale === null ? "跟随项目" : "—")}
                        </TableCell>

                        {/* 默认受众 */}
                        <TableCell className="py-3.5 px-4">
                          <span className="text-muted-foreground">
                            {s.defaultAudience === undefined
                              ? "—"
                              : s.defaultAudience.charAt(0).toUpperCase() +
                                s.defaultAudience.slice(1)}
                          </span>
                        </TableCell>

                        {/* 负责人 */}
                        <TableCell className="py-3.5 px-4">
                          {s.ownerTeam === undefined &&
                          s.ownerName === undefined ? (
                            <span className="text-muted-foreground">
                              {s.ownerTeamId || s.ownerUserId
                                ? "已指定"
                                : "未指定"}
                            </span>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <div className="w-5 h-5 rounded-full bg-muted text-muted-foreground flex items-center justify-center text-xs font-semibold">
                                {s.ownerName ? s.ownerName.charAt(0) : "负"}
                              </div>
                              <span className="text-foreground">
                                {s.ownerTeam}{" "}
                                {s.ownerName ? `(${s.ownerName})` : ""}
                              </span>
                            </div>
                          )}
                        </TableCell>

                        {/* 状态 */}
                        <TableCell className="py-3.5 px-4 whitespace-nowrap">
                          <StatusBadge
                            tone={isArchived ? "neutral" : "success"}
                            dot
                          >
                            {isArchived ? "已归档" : "正常"}
                          </StatusBadge>
                        </TableCell>

                        {/* 操作 */}
                        <TableCell className="py-3.5 px-4 whitespace-nowrap text-right">
                          <TableRowActions
                            inlineActions={[
                              {
                                id: "workspace",
                                label: "打开工作区",
                                onClick: () => onSelectSpace(s.id, "workspace"),
                              },
                              {
                                id: "settings",
                                label: "空间设置",
                                variant: "ghost",
                                icon: "settings",
                                iconPlacement: "only",
                                ariaLabel: `设置空间：${s.name}`,
                                tooltip: "空间设置",
                                onClick: () => onSelectSpace(s.id, "settings"),
                              },
                            ]}
                            overflowActions={
                              canDelete
                                ? [
                                    {
                                      id: "delete",
                                      label: "删除空间",
                                      icon: "delete",
                                      variant: "destructive",
                                      dataTestId: `list-delete-space-${s.id}`,
                                      onSelect: () => setDeleteTargetSpace(s),
                                    },
                                  ]
                                : undefined
                            }
                            overflowAriaLabel={`更多操作：${s.name}`}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </Section>
        )}
      </ListPage>

      {/* 新建空间弹窗 */}
      {createModalOpen && canCreate && (
        <CreateSpaceModal
          key={currentProject.id}
          onClose={() => setCreateModalOpen(false)}
          onSubmit={handleCreateSpace}
          projectId={currentProject.id}
          projectLocale={currentProject.defaultLocale}
          service={service}
          metadataSupported={metadataSupported}
        />
      )}

      {/* 导入为新知识空间（仅 Project Administrator） */}
      {importNewSpaceOpen && canImportNewSpace && (
        <ImportNewSpaceModal
          key={currentProject.id}
          projectId={currentProject.id}
          projectName={currentProject.name}
          demo={demo}
          fallbackFocusElement={importNewSpaceTriggerRef.current}
          onClose={() => setImportNewSpaceOpen(false)}
          onCommitted={() => {
            void loadData(true);
          }}
        />
      )}
      {/* 删除空间弹窗 */}
      {deleteTargetSpace && (
        <DeleteSpaceModal
          isOpen
          space={deleteTargetSpace}
          service={service}
          onClose={() => setDeleteTargetSpace(null)}
          onDeleted={() => {
            setDeleteTargetSpace(null);
            void loadData(true);
            window.dispatchEvent(new CustomEvent("docfabric:spaces-changed"));
          }}
        />
      )}
    </>
  );
};
