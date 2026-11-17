import {
  Card,
  Sheet,
  SheetContent,
  SheetTitle,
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
import { PageHeader, PageShell } from "../patterns/PageHeader.tsx";
import React, { useState, useEffect, useMemo } from "react";
import type { Project, SpaceItem } from "../../types.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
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

interface SpaceListViewProps {
  currentProject: Project;
  onSelectSpace: (
    spaceId: string,
    initialTab?: "overview" | "structure" | "permissions" | "settings",
  ) => void;
  spaceService?: SpaceService;
  /** ?demo=fixture keeps the T004 offline journey; default is real Core. */
  demo?: boolean;
}

export const SpaceListView: React.FC<SpaceListViewProps> = ({
  currentProject,
  onSelectSpace,
  spaceService: injectedService,
  demo = false,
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
    totalCollections: number;
    totalDocs: number;
    docsAvailable: boolean;
    collectionsAvailable: boolean;
  }>({
    totalSpaces: 0,
    activeSpaces: 0,
    archivedSpaces: 0,
    totalCollections: 0,
    totalDocs: 0,
    docsAvailable: true,
    collectionsAvailable: true,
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

  // 当前选中高亮行（对应右侧 Inspector 检查器）
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  // <1280 时检查器为抽屉形态（状态矩阵"1024检查器抽屉"）；行点击打开，可显式关闭
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1280px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setInspectorDrawerOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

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
        collectionsAvailable: res.summary.collectionsAvailable ?? true,
      });
      if (
        res.spaces.length > 0 &&
        (!selectedSpaceId || !res.spaces.some((s) => s.id === selectedSpaceId))
      ) {
        setSelectedSpaceId(res.spaces[0].id);
      }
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
  const metadataSupported = !contractMode
    ? true
    : spaces.length
      ? spaces[0].slug !== undefined
      : undefined;
  const handleCreateSpace = async (input: CreateSpaceInput, key: string) => {
    const created = await service.createSpace(currentProject.id, input, key);
    await loadData(true);
    setSelectedSpaceId(created.id);
  };

  const selectedSpace =
    spaces.find((s) => s.id === selectedSpaceId) ?? spaces[0] ?? null;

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
      {/* 主体工作区：画布卡片流列表 + 右侧 Inspector */}
      <div className="flex-1 flex min-w-0 overflow-hidden">
        {/* 左侧表格列表区域 */}
        <PageShell>
          <PageHeader
            title="知识空间"
            description="管理项目内的知识空间、集合结构与内容默认值。"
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
                    name="collections"
                    size={16}
                    className="text-muted-foreground"
                  />
                  <span className="font-semibold text-foreground">
                    {summary.collectionsAvailable === false
                      ? "未提供"
                      : summary.totalCollections}
                  </span>{" "}
                  个集合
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
                {contractMode && (
                  <div className="text-[11px] text-muted-foreground">
                    统计来自既有契约读取（listSpaces/listCollections/listProjectDocuments）；
                    契约未提供的描述、默认值、负责人等字段显示为未提供。
                  </div>
                )}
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

                {/* 受众过滤 */}
                <div className="w-40">
                  <SelectControl
                    aria-label="默认受众"
                    value={audienceFilter}
                    disabled={contractMode}
                    onChange={(val) => setAudienceFilter(val)}
                    options={[
                      {
                        value: "all",
                        label: contractMode
                          ? "受众: 未提供（契约无受众字段）"
                          : "默认受众: 全部",
                      },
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
                    disabled={contractMode}
                    onChange={(val) => setOwnerFilter(val)}
                    options={[
                      {
                        value: "all",
                        label: contractMode
                          ? "负责人筛选不可用"
                          : "负责人: 全部",
                      },
                      { value: "产品知识团队", label: "产品知识团队" },
                      { value: "API 团队", label: "API 团队" },
                      { value: "研发效能团队", label: "研发效能团队" },
                      { value: "运维团队", label: "运维团队" },
                    ]}
                  />
                </div>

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

              {/* 排序 */}
              <div className="flex items-center gap-2 text-xs">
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
                      <TableHead className="py-2.5 px-4">空间名称</TableHead>
                      <TableHead className="py-2.5 px-4">文档规模</TableHead>
                      <TableHead className="py-2.5 px-4">集合数</TableHead>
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
                      const isSelected = s.id === selectedSpaceId;
                      const isArchived = s.lifecycle === "archived";
                      const openInspector = () => {
                        setSelectedSpaceId(s.id);
                        setInspectorDrawerOpen(
                          !window.matchMedia("(min-width: 1280px)").matches,
                        );
                      };

                      return (
                        <TableRow
                          key={s.id}
                          onClick={openInspector}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? "bg-accent/65 hover:bg-accent/65"
                              : "hover:bg-muted"
                          }`}
                        >
                          {/* 空间名称与描述 */}
                          <TableCell className="py-3.5 px-4">
                            <div className="flex items-start gap-3">
                              <div
                                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                                  isArchived
                                    ? "bg-muted text-muted-foreground border-border"
                                    : isSelected
                                      ? "bg-primary text-primary-foreground border-primary/30"
                                      : "bg-muted text-muted-foreground border-border"
                                }`}
                              >
                                <Icon
                                  name={
                                    s.id === "space-user-guide"
                                      ? "menu_book"
                                      : s.id === "space-dev-knowledge"
                                        ? "terminal"
                                        : s.id === "space-internal-rd"
                                          ? "account_tree"
                                          : "settings_suggest"
                                  }
                                  size={18}
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <Button
                                    variant="ghost"
                                    type="button"
                                    aria-pressed={isSelected}
                                    className="h-auto min-h-8 whitespace-normal justify-start text-left font-semibold text-foreground truncate hover:text-primary"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      openInspector();
                                    }}
                                  >
                                    {s.name}
                                  </Button>
                                </div>
                                <p className="text-[11px] text-muted-foreground line-clamp-1 mt-0.5">
                                  {s.description || "暂无描述"}
                                </p>
                              </div>
                            </div>
                          </TableCell>

                          {/* 文档规模 */}
                          <TableCell className="py-3.5 px-4 font-medium text-foreground">
                            {s.docCount === undefined
                              ? "未提供"
                              : `${s.docCount} 篇`}
                          </TableCell>

                          {/* 集合数 */}
                          <TableCell className="py-3.5 px-4 text-muted-foreground">
                            {s.collectionCount === undefined
                              ? "未提供"
                              : `${s.collectionCount} 个集合`}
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
                            <div className="flex items-center justify-end gap-1.5">
                              <Button
                                variant="outline"
                                size="sm"
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectSpace(s.id, "overview");
                                }}
                                className="min-h-8"
                              >
                                打开空间
                                <Icon name="arrow_forward" size={12} />
                              </Button>
                              <Button
                                variant="outline"
                                size="icon-sm"
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectSpace(s.id, "settings");
                                }}
                                className="min-h-8 w-8 text-muted-foreground"
                                title="空间设置"
                                aria-label="空间设置"
                              >
                                <Icon name="settings" size={15} />
                              </Button>
                            </div>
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

        {/* 右侧选定空间详情检查器 (Inspector，统一 288px / w-72)：≥1280 常驻；<1280 为抽屉（状态矩阵"1024检查器抽屉"） */}
        {selectedSpace && (
          <aside className="console-inspector hidden xl:flex p-5 flex-col justify-between">
            <SpaceInspectorContent
              space={selectedSpace}
              onSelectSpace={onSelectSpace}
            />
          </aside>
        )}
        {selectedSpace && inspectorDrawerOpen && (
          <SpaceInspectorDrawer
            space={selectedSpace}
            onSelectSpace={onSelectSpace}
            onClose={() => setInspectorDrawerOpen(false)}
          />
        )}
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

/** 检查器内容（桌面常驻与窄屏抽屉共用，P2-T013 只收敛呈现形态不改交互）。 */
function SpaceInspectorContent({
  space,
  onSelectSpace,
}: {
  space: SpaceItem;
  onSelectSpace: (
    spaceId: string,
    initialTab?: "overview" | "structure" | "permissions" | "settings",
  ) => void;
}) {
  return (
    <>
      <div>
        <div className="flex items-center justify-between pb-3 border-b border-border mb-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Icon name="info" size={16} className="text-primary" />
            <span>空间详情检查器</span>
          </div>
          <span className="text-[10px] font-mono text-muted-foreground uppercase">
            Inspector
          </span>
        </div>

        {/* 空间基本信息 */}
        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-medium text-muted-foreground">
                当前选定空间
              </span>
              <span
                className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                  space.lifecycle === "archived"
                    ? "bg-muted text-muted-foreground border-border"
                    : "bg-success-surface text-success-surface-foreground border-success-border"
                }`}
              >
                {space.lifecycle === "archived" ? "已归档" : "正常"}
              </span>
            </div>
            <h3 className="text-sm font-bold text-foreground">{space.name}</h3>
            <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
              {space.description || "暂无空间描述"}
            </p>
          </div>

          <div className="p-3 bg-muted rounded-lg space-y-2.5 text-xs border border-border">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">文档规模</span>
              <span className="font-semibold text-foreground">
                {space.docCount === undefined
                  ? "未提供"
                  : `${space.docCount} 篇`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">集合体系</span>
              <span className="font-semibold text-foreground">
                {space.collectionCount === undefined
                  ? "未提供"
                  : `${space.collectionCount} 个集合 (无ACL控制)`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">默认受众分类</span>
              <span className="font-semibold text-primary">
                {space.defaultAudience === undefined
                  ? "未提供"
                  : space.defaultAudience.charAt(0).toUpperCase() +
                    space.defaultAudience.slice(1)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">主集合约束</span>
              <span className="text-foreground">每文档最多 1 个主集合</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">负责人</span>
              <span className="text-foreground font-medium">
                {space.ownerTeam === undefined && space.ownerName === undefined
                  ? space.ownerTeamId || space.ownerUserId
                    ? "已指定"
                    : "未指定"
                  : `${space.ownerTeam ?? ""} (${space.ownerName ?? ""})`}
              </span>
            </div>
          </div>

          {/* 发布站点引用关系 */}
          <div>
            <h4 className="text-xs font-semibold text-foreground mb-2 flex items-center justify-between">
              <span>发布站点引用关系</span>
              <span className="text-[11px] font-normal text-muted-foreground">
                {space.sitesCount === undefined
                  ? "未提供"
                  : `${space.sitesCount} 站点引用`}
              </span>
            </h4>
            {space.sites === undefined ? (
              <div className="p-3 bg-muted rounded-lg text-center text-xs text-muted-foreground border border-border">
                发布站点信息未开放（Phase 3）
              </div>
            ) : space.sites.length > 0 ? (
              <div className="space-y-1.5">
                {space.sites.map((st) => (
                  <div
                    key={st.id}
                    className="flex items-center justify-between p-2 rounded-lg bg-muted border border-border text-xs"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Icon
                        name={
                          st.type === "developer_portal"
                            ? "terminal"
                            : "language"
                        }
                        size={14}
                        className="text-muted-foreground"
                      />
                      <span className="font-medium text-foreground truncate">
                        {st.name}
                      </span>
                    </div>
                    <span className="text-[11px] text-muted-foreground shrink-0 font-mono">
                      引用 {st.docCount} 篇
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-3 bg-muted rounded-lg text-center text-xs text-muted-foreground border border-border">
                暂无发布站点引用本空间
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 检查器底部快速入口 */}
      <div className="pt-4 border-t border-border space-y-2">
        <Button
          size="sm"
          type="button"
          onClick={() => onSelectSpace(space.id, "structure")}
          className="w-full"
        >
          <Icon name="folder_open" size={14} />
          进入空间目录
        </Button>
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={() => onSelectSpace(space.id, "settings")}
          className="w-full"
        >
          <Icon name="settings" size={14} />
          空间配置
        </Button>
      </div>
    </>
  );
}

/** <1280 的检查器抽屉：Esc/遮罩关闭、焦点移入与恢复（共享键盘收敛）。 */
function SpaceInspectorDrawer({
  space,
  onSelectSpace,
  onClose,
}: {
  space: SpaceItem;
  onSelectSpace: (
    spaceId: string,
    initialTab?: "overview" | "structure" | "permissions" | "settings",
  ) => void;
  onClose: () => void;
}) {
  const dialogFocus = useDialogFocus();
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        {...dialogFocus}
        aria-describedby={undefined}
        showCloseButton={false}
        className="xl:hidden w-[85vw] max-w-sm overflow-y-auto p-5"
      >
        <SheetTitle className="sr-only">空间详情检查器</SheetTitle>
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭检查器"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </Button>
        </div>
        <SpaceInspectorContent space={space} onSelectSpace={onSelectSpace} />
      </SheetContent>
    </Sheet>
  );
}
