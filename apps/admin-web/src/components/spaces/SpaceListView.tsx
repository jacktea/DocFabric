import {
  Card,
  ConsoleIcon as Icon,
  Button,
  Input,
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@docfabric/ui";
import { PageHeader, PageShell, TruncateTip } from "../patterns/PageHeader.tsx";
import { TableRowActions } from "../patterns/TableRowActions.tsx";
import React, { useState, useEffect, useMemo } from "react";
import type { Project, SpaceItem } from "../../types.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
  type SpaceFilterParams,
  type CreateSpaceInput,
} from "../../services/spaceService.ts";
import { CreateSpaceModal } from "./CreateSpaceModal.tsx";
import {
  BoundAssetPreview,
  type BoundAssetMeta,
} from "../assets/AssetPreview.tsx";
import type { AssetService } from "../../services/assetService.ts";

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
  onSelectSpace: SpaceListViewProps["onSelectSpace"];
}

const SpaceGridCard: React.FC<SpaceGridCardProps> = ({
  space,
  index,
  assetService,
  demoMode,
  onSelectSpace,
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
      className="group relative aspect-[210/297] flex flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-xs cursor-pointer transition-all duration-200 hover:-translate-y-0.5 hover:border-primary hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* 底层：无封面或加载期间的极简书籍纸面背景 */}
      <div
        className={`absolute inset-0 pointer-events-none transition-colors ${surfaceClass}`}
      >
        <div
          aria-hidden="true"
          className="absolute -bottom-5 -right-5 w-28 h-28 rounded-tl-3xl bg-foreground/[0.035] flex items-center justify-center text-foreground/[0.09]"
        >
          <Icon name={spaceGlyph(space.id)} size={48} />
        </div>
      </div>

      {/* 封面图片（铺满 A4 书封） */}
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
              className="absolute inset-x-0 top-0 h-[62%] bg-gradient-to-b from-black/65 via-black/30 to-transparent"
            />
          )}
        </div>
      )}

      {/* 左上角紧凑标签（贴角丝带） */}
      {ribbon && (
        <span
          className={`absolute top-0 left-0 z-20 rounded-br-lg px-2.5 py-1 text-[11px] font-medium leading-none pointer-events-none ${ribbon.className}`}
        >
          {ribbon.label}
        </span>
      )}

      {/* 右上角悬停快捷设置按钮 */}
      <div className="absolute top-2 right-2 z-20 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          aria-label={`设置空间：${space.name}`}
          title="空间设置"
          className="h-7 w-7 rounded-md bg-card/85 text-foreground backdrop-blur-xs shadow-xs hover:bg-card"
          onClick={(event) => {
            event.stopPropagation();
            onSelectSpace(space.id, "settings");
          }}
        >
          <Icon name="settings" size={14} />
        </Button>
      </div>

      {/* 书封文字区：仅标题与可选简介 */}
      <div className="relative z-10 flex-1 px-4 pt-9 pb-5 pointer-events-none">
        <h2
          className={`text-[15px] font-semibold leading-snug line-clamp-3 ${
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
            className={`mt-2 text-xs leading-relaxed line-clamp-3 ${
              hasCoverImage
                ? "text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.4)]"
                : "text-muted-foreground"
            }`}
          >
            {space.description}
          </p>
        )}
      </div>
    </div>
  );
};

export const SpaceListView: React.FC<SpaceListViewProps> = ({
  currentProject,
  onSelectSpace,
  spaceService: injectedService,
  assetService,
  demo = false,
  autoOpenCreate = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      injectedService ??
      (demoMode
        ? new DefaultSpaceService()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedService, demoMode],
  );
  const [service, setService] = useState<SpaceService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const contractMode = !service.demo;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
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

  // 新建弹窗
  const [createModalOpen, setCreateModalOpen] = useState(false);

  // 刷新加载列表
  const loadData = async (background = false) => {
    try {
      if (!background) setLoading(true);
      setError(null);
      const params: SpaceFilterParams = {
        search,
        audience: audienceFilter,
        owner: ownerFilter,
        status: statusFilter,
        sort: sortBy,
      };
      const res = await service.listSpaces(currentProject.id, params);
      setSpaces(res.spaces);
      setSummary({
        ...res.summary,
        docsAvailable: res.summary.docsAvailable ?? true,
        foldersAvailable: res.summary.foldersAvailable ?? true,
      });
    } catch (err) {
      setError(viewErrorFrom(err));
    } finally {
      if (!background) setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [
    currentProject.id,
    search,
    audienceFilter,
    ownerFilter,
    statusFilter,
    sortBy,
    service,
  ]);

  const canCreate =
    currentProject.status === "active" &&
    (!contractMode || currentProject.role === "administrator");

  useEffect(() => {
    if (autoOpenCreate && canCreate) {
      setCreateModalOpen(true);
    }
  }, [autoOpenCreate, canCreate]);
  const metadataSupported = !contractMode
    ? true
    : spaces.length
      ? spaces[0].slug !== undefined
      : undefined;
  const handleCreateSpace = async (input: CreateSpaceInput, key: string) => {
    await service.createSpace(currentProject.id, input, key);
    await loadData(true);
    // 侧栏徽标由 ProjectAppShell 持有；创建后显式刷新，不必离开当前页。
    window.dispatchEvent(new CustomEvent("docfabric:spaces-changed"));
  };

  // 重置筛选
  const handleResetFilters = () => {
    setSearch("");
    setAudienceFilter("all");
    setOwnerFilter("all");
    setStatusFilter("all");
    setSortBy(demo ? "updated" : "name");
  };

  return (
    <div className="console-page console-management flex-1 flex h-full overflow-hidden">
      {/* 主体工作区：全宽空间表格列表 */}
      <div className="flex-1 flex min-w-0 overflow-hidden">
        <PageShell>
          <PageHeader
            title="知识空间"
            description="管理项目内的全部知识空间、单父级目录树与默认内容规则。"
            actions={
              canCreate && (
                <Button
                  size="sm"
                  type="button"
                  onClick={() => setCreateModalOpen(true)}
                >
                  <Icon name="add" size={16} />
                  新建知识空间
                </Button>
              )
            }
          />
          {/* 统计与筛选工具栏卡片 */}
          <section className="console-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-border">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-secondary-foreground tabular-nums">
                <div className="flex items-center gap-1.5">
                  <Icon name="hub" size={16} className="text-primary" />
                  <span className="font-semibold text-foreground">
                    {summary.totalSpaces}
                  </span>{" "}
                  个知识空间
                </div>
                <div className="flex items-center gap-1.5">
                  <Icon
                    name="folder"
                    size={16}
                    className="text-muted-foreground"
                  />
                  <span className="font-semibold text-foreground">
                    {summary.foldersAvailable === false
                      ? "未提供"
                      : summary.totalFolders}
                  </span>{" "}
                  个文件夹
                </div>
                <div className="flex items-center gap-1.5">
                  <Icon
                    name="description"
                    size={16}
                    className="text-muted-foreground"
                  />
                  <span className="font-semibold text-foreground">
                    {summary.docsAvailable === false
                      ? "未提供"
                      : summary.totalDocs}
                  </span>{" "}
                  篇文档
                </div>
                <div className="flex items-center gap-1.5 text-secondary-foreground bg-secondary px-2 py-0.5 rounded-md text-[11px]">
                  <Icon
                    name="domain_verification"
                    size={14}
                    className="text-primary"
                  />
                  <span>严格归属：1篇文档仅属1个空间</span>
                </div>
              </div>

              <div className="text-xs text-muted-foreground flex items-center gap-1">
                <Icon name="info" size={14} />
                <span>知识空间仅容纳文档。FAQ 与 API 契约由项目独立维护。</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[min(100%,320px)]">
                {/* 搜索框 */}
                <div className="relative w-64 max-w-full">
                  <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-muted-foreground">
                    <Icon name="search" size={16} />
                  </span>
                  <Input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="搜索知识空间"
                    placeholder="搜索空间名称、标识或描述"
                    className="w-full pl-8 pr-8"
                  />
                  {search && (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      onClick={() => setSearch("")}
                      className="absolute inset-y-0 right-0 pr-2 flex items-center text-muted-foreground hover:text-foreground"
                    >
                      <Icon name="close" size={14} />
                    </Button>
                  )}
                </div>

                {!contractMode && (
                  <>
                    {/* 受众过滤 */}
                    <div className="w-40">
                      <SelectControl
                        aria-label="默认受众"
                        value={audienceFilter}
                        onChange={(val) => setAudienceFilter(val)}
                        options={[
                          { value: "all", label: "默认受众: 全部" },
                          { value: "public", label: "Public" },
                          { value: "customer", label: "Customer" },
                          { value: "internal", label: "Internal" },
                          { value: "partner", label: "Partner" },
                          { value: "private", label: "Private" },
                        ]}
                      />
                    </div>

                    {/* 负责人过滤 */}
                    <div className="w-40">
                      <SelectControl
                        aria-label="负责人"
                        value={ownerFilter}
                        onChange={(val) => setOwnerFilter(val)}
                        options={[
                          { value: "all", label: "负责人: 全部" },
                          { value: "产品知识团队", label: "产品知识团队" },
                          { value: "API 团队", label: "API 团队" },
                          { value: "研发效能团队", label: "研发效能团队" },
                          { value: "运维团队", label: "运维团队" },
                        ]}
                      />
                    </div>
                  </>
                )}

                {/* 状态过滤 */}
                <div className="w-32">
                  <SelectControl
                    aria-label="空间状态"
                    value={statusFilter}
                    onChange={(val) =>
                      setStatusFilter(val as "active" | "archived" | "all")
                    }
                    options={[
                      { value: "all", label: "状态: 全部" },
                      { value: "active", label: "正常" },
                      { value: "archived", label: "已归档" },
                    ]}
                  />
                </div>
              </div>

              {/* 排序与视图切换 */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">排序:</span>
                <div className="w-40">
                  <SelectControl
                    aria-label="排序"
                    value={sortBy}
                    onChange={(val) =>
                      setSortBy(val as "updated" | "name" | "docs" | "created")
                    }
                    options={[
                      {
                        value: "updated",
                        label: `最近更新${contractMode ? "（未提供）" : ""}`,
                        disabled: contractMode,
                      },
                      { value: "name", label: "名称 (A-Z)" },
                      {
                        value: "docs",
                        label: `文档规模 (多到少)${contractMode ? "（未提供）" : ""}`,
                        disabled: contractMode,
                      },
                      {
                        value: "created",
                        label: `创建时间${contractMode ? "（未提供）" : ""}`,
                        disabled: contractMode,
                      },
                    ]}
                  />
                </div>
                <div className="flex items-center border border-border rounded-md p-0.5 bg-secondary ml-1">
                  <Button
                    type="button"
                    size="xs"
                    variant={viewMode === "grid" ? "secondary" : "ghost"}
                    onClick={() => setViewMode("grid")}
                    aria-pressed={viewMode === "grid"}
                    data-testid="spaces-view-grid-btn"
                    className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                      viewMode === "grid"
                        ? "bg-card text-primary font-semibold shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                    aria-label="网格视图"
                  >
                    <Icon name="grid_view" size={15} />
                    <span>网格</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={viewMode === "list" ? "secondary" : "ghost"}
                    onClick={() => setViewMode("list")}
                    aria-pressed={viewMode === "list"}
                    data-testid="spaces-view-list-btn"
                    className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                      viewMode === "list"
                        ? "bg-card text-primary font-semibold shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                    aria-label="列表视图"
                  >
                    <Icon name="format_list_bulleted" size={15} />
                    <span>列表</span>
                  </Button>
                </div>
              </div>
            </div>
          </section>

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
              primaryAction={{ label: "重试加载", onClick: loadData }}
            />
          ) : spaces.length === 0 ? (
            // 空状态机覆盖：筛选无结果与首次空数据互斥
            search ||
            audienceFilter !== "all" ||
            ownerFilter !== "all" ||
            statusFilter !== "all" ? (
              <Card className="gap-0 py-0 shadow-xs">
                <AsyncState
                  state="no-results"
                  title="未找到匹配的知识空间"
                  description="没有空间符合当前筛选与搜索条件"
                  primaryAction={{
                    label: "重置筛选条件",
                    onClick: handleResetFilters,
                  }}
                />
              </Card>
            ) : (
              <Card className="gap-0 py-0 shadow-xs">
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
              </Card>
            )
          ) : viewMode === "grid" ? (
            <div className="space-y-4">
              <div
                className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-5"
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
                    onSelectSpace={onSelectSpace}
                  />
                ))}
              </div>

              <div className="px-4 py-3 rounded-lg border border-border bg-card text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2 tabular-nums">
                <span>
                  显示 1–{spaces.length} / 共 {summary.totalSpaces} 个空间
                </span>
              </div>
            </div>
          ) : (
            <Card className="gap-0 py-0 shadow-xs overflow-hidden">
              <div
                className="console-management-table"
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
                  <TableBody className="divide-y divide-[var(--console-line)] text-xs">
                    {spaces.map((s) => {
                      const isArchived = s.lifecycle === "archived";

                      return (
                        <TableRow
                          key={s.id}
                          onClick={() => onSelectSpace(s.id, "workspace")}
                          className="cursor-pointer transition-colors hover:bg-muted"
                        >
                          {/* 空间名称与描述：列宽封顶，描述单行截断 + hover 全文 */}
                          <TableCell className="max-w-[340px] py-3.5 px-4">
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
                                  className="mt-0.5 text-[11px] text-muted-foreground"
                                />
                              </div>
                            </div>
                          </TableCell>

                          {/* 文档规模 */}
                          <TableCell className="py-3.5 px-4 font-medium text-foreground">
                            {s.docCount === undefined
                              ? "未提供"
                              : `${s.docCount} 篇`}
                          </TableCell>

                          {/* 文件夹数 */}
                          <TableCell className="py-3.5 px-4 text-muted-foreground">
                            {s.folderCount === undefined
                              ? "未提供"
                              : `${s.folderCount} 个文件夹`}
                          </TableCell>

                          {/* 默认语言 */}
                          <TableCell className="py-3.5 px-4 text-muted-foreground font-mono text-[11px]">
                            {s.defaultLocale ??
                              (s.defaultLocale === null ? "跟随项目" : "—")}
                          </TableCell>

                          {/* 默认受众 */}
                          <TableCell className="py-3.5 px-4">
                            <span className="text-muted-foreground">
                              {s.defaultAudience === undefined
                                ? "未提供"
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
                                <div className="w-5 h-5 rounded-full bg-muted text-muted-foreground flex items-center justify-center text-[10px] font-semibold">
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
                            {isArchived ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-muted text-muted-foreground border border-border">
                                <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground" />
                                已归档
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-success-surface text-success-surface-foreground border border-success-border">
                                <span className="w-1.5 h-1.5 rounded-full bg-success" />
                                正常
                              </span>
                            )}
                          </TableCell>

                          {/* 操作 */}
                          <TableCell className="py-3.5 px-4 whitespace-nowrap text-right">
                            <TableRowActions
                              inlineActions={[
                                {
                                  id: "workspace",
                                  label: "打开工作区",
                                  onClick: () =>
                                    onSelectSpace(s.id, "workspace"),
                                },
                                {
                                  id: "settings",
                                  label: "空间设置",
                                  variant: "ghost",
                                  icon: "settings",
                                  iconPlacement: "only",
                                  ariaLabel: `设置空间：${s.name}`,
                                  tooltip: "空间设置",
                                  onClick: () =>
                                    onSelectSpace(s.id, "settings"),
                                },
                              ]}
                            />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* 表格底部状态栏 */}
              <div className="px-4 py-3 border-t border-border text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2 tabular-nums">
                <span>
                  显示 1–{spaces.length} / 共 {summary.totalSpaces} 个空间 ·
                  每页 10 项
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled
                    className="min-h-7"
                  >
                    上一页
                  </Button>
                  <span className="min-w-7 h-7 px-2 rounded-lg bg-primary text-primary-foreground font-medium flex items-center justify-center text-xs">
                    1
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled
                    className="min-h-7"
                  >
                    下一页
                  </Button>
                </div>
              </div>
            </Card>
          )}
        </PageShell>
      </div>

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
    </div>
  );
};
