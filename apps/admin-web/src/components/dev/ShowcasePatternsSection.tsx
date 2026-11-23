import React, { useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConsoleIcon,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@docfabric/ui";
import { FIXTURE_PROJECTS } from "../../fixtures/mockData.ts";
import {
  OrganizationProfileError,
  type OrganizationProfileScope,
  type OrganizationProfileService,
  type TaggedOrganizationProfile,
} from "../../services/organizationProfileService.ts";
import {
  adminHttpError,
  FIXTURE_CORE_PROJECT,
  FixtureProjectAdminService,
  type CoreProject,
  type CoreProjectVersion,
  type ListVersionsOptions,
  type ProjectAdminService,
} from "../../services/projectAdminService.ts";
import { OrganizationSettings } from "../organizations/OrganizationSettings.tsx";
import { VersionManagementView } from "../versions/VersionManagementView.tsx";
import {
  AsyncState,
  DataTable,
  DetailPage,
  FilterToolbar,
  ListPage,
  Section,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
  type ServerSortState,
  type StatusTone,
} from "../patterns/index.ts";
import {
  TanStackDataTable,
  type TanStackRowSelectionState,
  type TanStackSortingState,
  type TanStackServerColumn,
} from "../patterns/TanStackDataTable.tsx";

interface ShowcaseServerRow {
  id: string;
  title: string;
  space: string;
  status: string;
  tone: StatusTone;
  updatedAt: string;
}

const ALL_SERVER_ROWS: readonly ShowcaseServerRow[] = [
  {
    id: "DOC-201",
    title: "AirPLM 快速上手与权限边界",
    space: "核心帮助中心",
    status: "已批准",
    tone: "success",
    updatedAt: "2026-11-17",
  },
  {
    id: "DOC-202",
    title: "产品版本默认值不回溯规则说明",
    space: "架构规范",
    status: "审核中",
    tone: "warning",
    updatedAt: "2026-11-16",
  },
  {
    id: "DOC-203",
    title: "强 If-Match 条件写与 412 冲突恢复",
    space: "内部知识库",
    status: "草稿",
    tone: "info",
    updatedAt: "2026-11-15",
  },
  {
    id: "DOC-204",
    title: "OpenAPI 3.1 合同校验与不可变修订",
    space: "开发者门户",
    status: "已批准",
    tone: "success",
    updatedAt: "2026-11-14",
  },
  {
    id: "DOC-205",
    title: "站点构建与显式激活分离流程",
    space: "核心帮助中心",
    status: "需要复审",
    tone: "danger",
    updatedAt: "2026-11-13",
  },
  {
    id: "DOC-206",
    title: "归档空间与既有发布制品保留规范",
    space: "内部知识库",
    status: "已归档",
    tone: "neutral",
    updatedAt: "2026-11-12",
  },
];

type ListAsyncPreview =
  | "data"
  | "loading"
  | "empty"
  | "no-results"
  | "error"
  | "unauthorized-401"
  | "unauthorized-403";

type OrgScenario =
  | "writable"
  | "readonly"
  | "conflict-412"
  | "validation-422"
  | "loading"
  | "error"
  | "unauthorized";

type VersionScenario =
  | "admin"
  | "readonly"
  | "archived"
  | "cursor-paginated"
  | "empty"
  | "error"
  | "unauthorized";

function createShowcaseOrgService(
  scenario: OrgScenario,
): OrganizationProfileService {
  let etagCounter = 1;
  let stored = {
    organizationId: "org-showcase",
    name: "智汇科技有限公司",
    description: "DocFabric 统一文档知识平台组织设置样板。",
    authorization: {
      principalId: "user-showcase",
      organizationId: "org-showcase",
      role: (scenario === "readonly" ? "viewer" : "administrator") as
        "administrator" | "viewer",
    },
  };
  let remoteAhead = scenario === "conflict-412";

  return {
    async read(
      _scope: OrganizationProfileScope,
    ): Promise<TaggedOrganizationProfile> {
      if (scenario === "loading") {
        return await new Promise(() => {});
      }
      if (scenario === "error") {
        throw new Error("network down");
      }
      if (scenario === "unauthorized") {
        throw new OrganizationProfileError(403, {
          type: "urn:docfabric:problem:forbidden",
          title: "Forbidden",
          status: 403,
          code: "FORBIDDEN",
          traceId: "showcase-org-403",
        });
      }
      if (remoteAhead) {
        return {
          profile: {
            ...stored,
            description: "另一位管理员刚刚更新了组织描述（服务端最新基准）。",
          },
          etag: `"org-etag-${etagCounter + 1}"`,
        };
      }
      return {
        profile: structuredClone(stored),
        etag: `"org-etag-${etagCounter}"`,
      };
    },
    async update(_scope, etag, body) {
      if (scenario === "validation-422") {
        throw new OrganizationProfileError(422, {
          type: "urn:docfabric:problem:validation-failed",
          title: "Validation failed",
          status: 422,
          code: "VALIDATION_FAILED",
          traceId: "showcase-org-422",
          errors: [{ pointer: "/name", code: "invalid" }],
        });
      }
      if (remoteAhead) {
        throw new OrganizationProfileError(412, {
          type: "urn:docfabric:problem:resource-conflict",
          title: "Precondition failed",
          status: 412,
          code: "RESOURCE_CONFLICT",
          traceId: "showcase-org-412",
        });
      }
      if (!etag) {
        throw new OrganizationProfileError(428, {
          type: "urn:docfabric:problem:precondition-required",
          title: "Precondition required",
          status: 428,
          code: "PRECONDITION_REQUIRED",
          traceId: "showcase-org-428",
        });
      }
      stored = {
        ...stored,
        name: body.name ?? stored.name,
        description: body.description ?? stored.description,
      };
      etagCounter += 1;
      return {
        profile: structuredClone(stored),
        etag: `"org-etag-${etagCounter}"`,
      };
    },
  };
}

function createShowcaseVersionService(
  scenario: VersionScenario,
): ProjectAdminService {
  const baseProject: CoreProject = structuredClone(FIXTURE_CORE_PROJECT);
  if (scenario === "readonly") {
    baseProject.authorization = {
      ...baseProject.authorization,
      role: "viewer",
    };
  }
  if (scenario === "archived") {
    baseProject.lifecycle = "archived";
  }

  let extraVersions: CoreProjectVersion[] | undefined;
  if (scenario === "empty") {
    extraVersions = [];
  } else if (scenario === "cursor-paginated") {
    extraVersions = [
      {
        versionId: "ver-01",
        projectId: baseProject.projectId,
        key: "v1.0",
        name: "AirPLM 1.0 基础版",
        status: "archived",
        authorization: baseProject.authorization,
      },
      {
        versionId: "ver-02",
        projectId: baseProject.projectId,
        key: "v2.0",
        name: "AirPLM 2.0 稳定版",
        status: "maintenance",
        authorization: baseProject.authorization,
      },
      {
        versionId: "ver-03",
        projectId: baseProject.projectId,
        key: "v3.0",
        name: "AirPLM 3.0 企业增强版",
        status: "active",
        authorization: baseProject.authorization,
      },
      {
        versionId: "ver-04",
        projectId: baseProject.projectId,
        key: "v3.1",
        name: "AirPLM 3.1 协同演进版",
        status: "active",
        authorization: baseProject.authorization,
      },
      {
        versionId: "ver-05",
        projectId: baseProject.projectId,
        key: "v3.2",
        name: "AirPLM 3.2 预发布版",
        status: "active",
        authorization: baseProject.authorization,
      },
    ];
    baseProject.defaultProductVersionId = "ver-03";
  }

  const inner = new FixtureProjectAdminService(baseProject, extraVersions);
  return {
    demo: true,
    async getProject(projectId: string) {
      if (scenario === "error") {
        throw adminHttpError(503, { code: "UNAVAILABLE" }, "showcase");
      }
      if (scenario === "unauthorized") {
        throw adminHttpError(403, { code: "FORBIDDEN" }, "showcase");
      }
      return await inner.getProject(projectId);
    },
    updateProject: (projectId, input, etag) =>
      inner.updateProject(projectId, input, etag),
    archiveProject: (projectId, idempotencyKey) =>
      inner.archiveProject(projectId, idempotencyKey),
    async listVersions(projectId: string, options?: ListVersionsOptions) {
      if (scenario === "error") {
        throw adminHttpError(503, { code: "UNAVAILABLE" }, "showcase");
      }
      if (scenario === "unauthorized") {
        throw adminHttpError(403, { code: "FORBIDDEN" }, "showcase");
      }
      return await inner.listVersions(projectId, options);
    },
    createVersion: (projectId, input, idempotencyKey) =>
      inner.createVersion(projectId, input, idempotencyKey),
    getVersion: (versionId) => inner.getVersion(versionId),
    updateVersion: (versionId, input, etag) =>
      inner.updateVersion(versionId, input, etag),
  };
}

/**
 * Showcase section demonstrating the three page compositions (`ListPage`,
 * `SettingsPage`, `DetailPage`), all 9 reusable patterns, `DataTable` vs
 * `@tanstack/react-table` server adapter, and full interactive states for both
 * `OrganizationSettings` and `VersionManagementView`.
 */
export const ShowcasePatternsSection: React.FC = () => {
  const [tableEngine, setTableEngine] = useState<"basic" | "tanstack">("basic");
  const [asyncMode, setAsyncMode] = useState<ListAsyncPreview>("data");
  const [serverSearch, setServerSearch] = useState("");
  const [serverStatus, setServerStatus] = useState("");
  const [serverPage, setServerPage] = useState(0);
  const [maskedTotal, setMaskedTotal] = useState(false);
  const [basicSort, setBasicSort] = useState<ServerSortState | null>({
    key: "updatedAt",
    direction: "desc",
  });
  const [tanstackSort, setTanstackSort] = useState<TanStackSortingState>([
    { id: "updatedAt", desc: true },
  ]);
  const [rowSelection, setRowSelection] = useState<TanStackRowSelectionState>(
    {},
  );
  const [detailTab, setDetailTab] = useState<
    "overview" | "history" | "settings"
  >("overview");

  const [orgScenario, setOrgScenario] = useState<OrgScenario>("conflict-412");
  const [versionScenario, setVersionScenario] =
    useState<VersionScenario>("admin");

  const orgService = useMemo(
    () => createShowcaseOrgService(orgScenario),
    [orgScenario],
  );
  const versionService = useMemo(
    () => createShowcaseVersionService(versionScenario),
    [versionScenario],
  );

  // Simulated server query (filters, sorts, and cursor-slices on the server side)
  const serverSlice = useMemo(() => {
    const filtered = ALL_SERVER_ROWS.filter((row) => {
      if (serverStatus && row.status !== serverStatus) return false;
      if (
        serverSearch.trim() &&
        !row.title.toLowerCase().includes(serverSearch.trim().toLowerCase()) &&
        !row.id.toLowerCase().includes(serverSearch.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
    const activeSort =
      tableEngine === "tanstack" && tanstackSort[0]
        ? {
            key: tanstackSort[0].id,
            direction: tanstackSort[0].desc
              ? ("desc" as const)
              : ("asc" as const),
          }
        : basicSort;
    const sorted = activeSort
      ? [...filtered].sort((a, b) => {
          const av = String(a[activeSort.key as keyof ShowcaseServerRow] ?? "");
          const bv = String(b[activeSort.key as keyof ShowcaseServerRow] ?? "");
          return activeSort.direction === "asc"
            ? av.localeCompare(bv, "zh-CN")
            : bv.localeCompare(av, "zh-CN");
        })
      : filtered;
    const pageSize = 3;
    const start = serverPage * pageSize;
    return {
      items: sorted.slice(start, start + pageSize),
      total: maskedTotal ? null : sorted.length,
      hasNext: start + pageSize < sorted.length,
      hasPrev: serverPage > 0,
      pageSize,
    };
  }, [
    serverSearch,
    serverStatus,
    serverPage,
    maskedTotal,
    tableEngine,
    basicSort,
    tanstackSort,
  ]);

  const basicColumns = useMemo<readonly DataTableColumn<ShowcaseServerRow>[]>(
    () => [
      {
        id: "id",
        header: "标识",
        sortKey: "id",
        cell: (row) => (
          <span className="font-mono text-xs text-muted-foreground">
            {row.id}
          </span>
        ),
      },
      {
        id: "title",
        header: "文档标题",
        sortKey: "title",
        cell: (row) => <span className="font-medium">{row.title}</span>,
      },
      {
        id: "space",
        header: "所属空间",
        cell: (row) => (
          <span className="text-muted-foreground">{row.space}</span>
        ),
      },
      {
        id: "status",
        header: "状态",
        cell: (row) => <StatusBadge tone={row.tone}>{row.status}</StatusBadge>,
      },
      {
        id: "updatedAt",
        header: "更新时间",
        sortKey: "updatedAt",
        cell: (row) => (
          <span className="tabular-nums text-muted-foreground">
            {row.updatedAt}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (row) => (
          <TableRowActions
            inlineActions={[
              {
                id: "open",
                label: "打开",
                onClick: () => {},
              },
              {
                id: "settings",
                label: "设置",
                variant: "ghost",
                icon: "settings",
                iconPlacement: "only",
                ariaLabel: `设置：${row.title}`,
                tooltip: "设置",
                onClick: () => {},
              },
            ]}
            overflowAriaLabel={`更多操作：${row.title}`}
            overflowActions={[
              {
                id: "copy-id",
                label: "复制标识",
                icon: "content_copy",
                onSelect: () => {},
              },
              {
                id: "archive",
                label: "归档",
                icon: "archive",
                variant: "destructive",
                onSelect: () => {},
              },
            ]}
          />
        ),
      },
    ],
    [],
  );

  const tanstackColumns = useMemo<
    readonly TanStackServerColumn<ShowcaseServerRow>[]
  >(
    () => [
      {
        id: "id",
        accessorKey: "id",
        header: "标识",
        cell: ({ row }) => (
          <span className="font-mono text-xs text-muted-foreground">
            {row.original.id}
          </span>
        ),
      },
      {
        id: "title",
        accessorKey: "title",
        header: "文档标题",
        cell: ({ row }) => (
          <span className="font-medium">{row.original.title}</span>
        ),
      },
      {
        id: "space",
        accessorKey: "space",
        enableSorting: false,
        header: "所属空间",
        cell: ({ row }) => (
          <span className="text-muted-foreground">{row.original.space}</span>
        ),
      },
      {
        id: "status",
        accessorKey: "status",
        enableSorting: false,
        header: "状态",
        cell: ({ row }) => (
          <StatusBadge tone={row.original.tone}>
            {row.original.status}
          </StatusBadge>
        ),
      },
      {
        id: "updatedAt",
        accessorKey: "updatedAt",
        header: "更新时间",
        cell: ({ row }) => (
          <span className="tabular-nums text-muted-foreground">
            {row.original.updatedAt}
          </span>
        ),
      },
    ],
    [],
  );

  const resolvedAsyncError =
    asyncMode === "unauthorized-401"
      ? { message: "会话已过期", err: { status: 401 } }
      : asyncMode === "unauthorized-403"
        ? { message: "无权查看受限内容", err: { status: 403 } }
        : asyncMode === "error"
          ? { message: "服务暂时不可用（HTTP 503）", err: { status: 503 } }
          : null;

  const displayRows =
    asyncMode === "empty" || asyncMode === "no-results"
      ? []
      : serverSlice.items;

  return (
    <Card data-testid="showcase-patterns-section">
      <CardHeader>
        <CardTitle>9. 管理端页面模式与双业务样板全状态（P2-T056）</CardTitle>
        <CardDescription>
          覆盖列表 / 设置 /
          详情三种页面构成，PageHeader、Section、FilterToolbar、FormField、FormActions、AsyncState（loading
          / empty / no-results / error /
          unauthorized）、StatusBadge、PaginationBar、ConfirmAction，以及分离的基础服务端
          Table 与按需 @tanstack/react-table 适配器。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="list-pattern">
          <TabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
            <TabsTrigger value="list-pattern" data-testid="pattern-tab-list">
              列表模式与表格适配器
            </TabsTrigger>
            <TabsTrigger
              value="detail-pattern"
              data-testid="pattern-tab-detail"
            >
              详情模式与状态徽章
            </TabsTrigger>
            <TabsTrigger
              value="settings-pattern"
              data-testid="pattern-tab-settings"
            >
              样板一：组织设置全状态
            </TabsTrigger>
            <TabsTrigger
              value="versions-pattern"
              data-testid="pattern-tab-versions"
            >
              样板二：版本管理全状态
            </TabsTrigger>
          </TabsList>

          {/* Tab 1: ListPage + FilterToolbar + DataTable vs TanStackDataTable + AsyncState + PaginationBar */}
          <TabsContent value="list-pattern" className="space-y-4 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">表格引擎：</span>
                <Button
                  size="xs"
                  variant={tableEngine === "basic" ? "default" : "outline"}
                  data-testid="pattern-engine-basic"
                  onClick={() => setTableEngine("basic")}
                >
                  基础服务端 DataTable
                </Button>
                <Button
                  size="xs"
                  variant={tableEngine === "tanstack" ? "default" : "outline"}
                  data-testid="pattern-engine-tanstack"
                  onClick={() => setTableEngine("tanstack")}
                >
                  TanStack 服务端适配器
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">异步状态：</span>
                {(
                  [
                    ["data", "正常数据"],
                    ["loading", "loading"],
                    ["empty", "empty"],
                    ["no-results", "no-results"],
                    ["error", "error"],
                    ["unauthorized-401", "401 未登录"],
                    ["unauthorized-403", "403 无权"],
                  ] as const
                ).map(([mode, label]) => (
                  <Button
                    key={mode}
                    size="xs"
                    variant={asyncMode === mode ? "default" : "outline"}
                    data-testid={`pattern-async-${mode}`}
                    onClick={() => setAsyncMode(mode)}
                  >
                    {label}
                  </Button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-foreground">
                <Switch
                  checked={maskedTotal}
                  onCheckedChange={setMaskedTotal}
                  aria-label="模拟权限掩码总数未知"
                />
                <span>掩码未知总数 (total=null)</span>
              </label>
            </div>

            <div className="overflow-hidden rounded-xl border border-border">
              <ListPage
                as="div"
                header={{
                  title: "服务端分页列表模式",
                  meta: (
                    <StatusBadge tone="accent">
                      {tableEngine === "tanstack"
                        ? "TanStack v9 manual"
                        : "轻量 Table"}
                    </StatusBadge>
                  ),
                  description:
                    "保留服务端 cursor、服务端排序回调与权限掩码总数；绝不在前端对当前页切片做全量排序或伪分页。",
                  actions: (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setAsyncMode("data");
                        setServerSearch("");
                        setServerStatus("");
                        setServerPage(0);
                      }}
                    >
                      重置演示状态
                    </Button>
                  ),
                }}
                toolbar={
                  <FilterToolbar
                    searchValue={serverSearch}
                    onSearchChange={(val) => {
                      setServerSearch(val);
                      setServerPage(0);
                    }}
                    searchPlaceholder="输入文档标题或 ID（服务端查询）…"
                    filters={[
                      {
                        id: "showcase-pattern-status",
                        label: "状态过滤",
                        value: serverStatus,
                        onChange: (val) => {
                          setServerStatus(val);
                          setServerPage(0);
                        },
                        options: [
                          { value: "", label: "全部状态" },
                          { value: "已批准", label: "已批准" },
                          { value: "审核中", label: "审核中" },
                          { value: "草稿", label: "草稿" },
                          { value: "需要复审", label: "需要复审" },
                          { value: "已归档", label: "已归档" },
                        ],
                      },
                    ]}
                    hasActiveFilters={Boolean(serverSearch || serverStatus)}
                    onReset={() => {
                      setServerSearch("");
                      setServerStatus("");
                      setServerPage(0);
                    }}
                    trailing={
                      tableEngine === "tanstack" &&
                      Object.keys(rowSelection).length > 0
                        ? `当前页已勾选 ${Object.keys(rowSelection).length} 项`
                        : "排序与分页由服务端执行"
                    }
                  />
                }
              >
                <Section
                  title="内容清单"
                  variant="flush"
                  actions={
                    <span className="text-xs text-muted-foreground">
                      每页 3 条切片
                    </span>
                  }
                >
                  {tableEngine === "basic" ? (
                    <DataTable
                      ariaLabel="基础服务端分页示例表"
                      columns={basicColumns}
                      rows={displayRows}
                      getRowKey={(row) => row.id}
                      loading={asyncMode === "loading"}
                      loadingLabel="正在请求服务端切片…"
                      error={resolvedAsyncError}
                      onRetry={() => setAsyncMode("data")}
                      filtered={
                        asyncMode === "no-results" ||
                        Boolean(serverSearch || serverStatus)
                      }
                      emptyTitle="暂无内容记录"
                      emptyDescription="当前项目下尚无内容条目。"
                      onResetFilters={() => {
                        setAsyncMode("data");
                        setServerSearch("");
                        setServerStatus("");
                        setServerPage(0);
                      }}
                      sort={basicSort}
                      onSortChange={(next) => {
                        setBasicSort(next);
                        setServerPage(0);
                      }}
                      pagination={
                        displayRows.length > 0
                          ? {
                              itemCount: displayRows.length,
                              total: serverSlice.total,
                              pageNumber: serverPage + 1,
                              pageSize: serverSlice.pageSize,
                              maskedTotalHint: maskedTotal
                                ? "仅统计当前授权可见切片"
                                : undefined,
                              onPrev: () =>
                                setServerPage((p) => Math.max(0, p - 1)),
                              onNext: () => setServerPage((p) => p + 1),
                              prevDisabled: !serverSlice.hasPrev,
                              nextDisabled: !serverSlice.hasNext,
                            }
                          : null
                      }
                    />
                  ) : (
                    <TanStackDataTable
                      ariaLabel="TanStack 服务端适配器示例表"
                      columns={tanstackColumns}
                      rows={displayRows}
                      getRowId={(row) => row.id}
                      loading={asyncMode === "loading"}
                      loadingLabel="正在请求 TanStack 服务端切片…"
                      error={resolvedAsyncError}
                      onRetry={() => setAsyncMode("data")}
                      filtered={
                        asyncMode === "no-results" ||
                        Boolean(serverSearch || serverStatus)
                      }
                      emptyTitle="暂无内容记录"
                      onResetFilters={() => {
                        setAsyncMode("data");
                        setServerSearch("");
                        setServerStatus("");
                        setServerPage(0);
                      }}
                      sorting={tanstackSort}
                      onSortingChange={(updater) => {
                        setTanstackSort((prev) =>
                          typeof updater === "function"
                            ? updater(prev)
                            : updater,
                        );
                        setServerPage(0);
                      }}
                      enablePageSelection
                      rowSelection={rowSelection}
                      onRowSelectionChange={setRowSelection}
                      pagination={
                        displayRows.length > 0
                          ? {
                              itemCount: displayRows.length,
                              total: serverSlice.total,
                              pageNumber: serverPage + 1,
                              pageSize: serverSlice.pageSize,
                              maskedTotalHint: maskedTotal
                                ? "当前页勾选不跨游标页"
                                : undefined,
                              onPrev: () =>
                                setServerPage((p) => Math.max(0, p - 1)),
                              onNext: () => setServerPage((p) => p + 1),
                              prevDisabled: !serverSlice.hasPrev,
                              nextDisabled: !serverSlice.hasNext,
                            }
                          : null
                      }
                    />
                  )}
                </Section>
              </ListPage>
            </div>
          </TabsContent>

          {/* Tab 2: DetailPage + DetailHeader + DetailTabs + StatusBadge + AsyncState */}
          <TabsContent value="detail-pattern" className="space-y-4 pt-3">
            <div className="overflow-hidden rounded-xl border border-border">
              <DetailPage
                as="div"
                header={{
                  projectName: "AirPLM",
                  parentLabel: "知识空间",
                  currentLabel: "用户指南",
                  onBack: () => setDetailTab("overview"),
                  backLabel: "返回列表",
                  icon: "menu_book",
                  title: "用户指南（DetailPage 模式）",
                  description:
                    "由 DetailHeader（单箭头返回 + 面包屑）+ DetailTabs + Section + 288px 检查器组成。",
                  badges: (
                    <>
                      <StatusBadge tone="success" dot>
                        活跃
                      </StatusBadge>
                      <StatusBadge tone="accent">默认空间</StatusBadge>
                      <StatusBadge tone="warning">待复审 2</StatusBadge>
                      <StatusBadge tone="danger">坏链 1</StatusBadge>
                      <StatusBadge tone="info">草稿中</StatusBadge>
                    </>
                  ),
                  meta: (
                    <>
                      <span>标识：user-guide</span>
                      <span>默认语言：跟随项目 (zh-CN)</span>
                    </>
                  ),
                }}
                tabs={{
                  ariaLabel: "详情模式标签页",
                  tabs: [
                    { id: "overview", label: "概览", icon: "dashboard" },
                    {
                      id: "history",
                      label: "修订历史",
                      icon: "history",
                      count: 4,
                    },
                    { id: "settings", label: "设置", icon: "settings" },
                  ],
                  activeTab: detailTab,
                  onChange: setDetailTab,
                }}
                inspector={
                  <Section title="上下文检查器（288px）" headingLevel="h3">
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      右侧检查器固定 288px（窄屏自动堆叠到主内容下方），消费相同
                      Section 与 StatusBadge 语义令牌。
                    </p>
                  </Section>
                }
              >
                <Section
                  title={
                    detailTab === "overview"
                      ? "详情概览分区"
                      : detailTab === "history"
                        ? "精确修订历史（不可变）"
                        : "详情设置分区"
                  }
                >
                  {detailTab === "overview" && (
                    <p className="text-[13px] leading-relaxed text-muted-foreground">
                      DetailPage 与 ConsoleDetailHeader / ConsoleDetailTabs
                      共用统一实现，后续 P2-T060 / P2-T062 / P2-T063
                      直接复用本结构。
                    </p>
                  )}
                  {detailTab === "history" && (
                    <AsyncState
                      state="empty"
                      variant="compact"
                      icon="history"
                      title="暂无待审阅修订"
                      description="普通保存工作副本不生成 Revision，提审后生成不可变修订。"
                    />
                  )}
                  {detailTab === "settings" && (
                    <Alert variant="info" role="status">
                      <ConsoleIcon name="info" size={16} />
                      <AlertDescription className="text-xs">
                        设置类表单与并发冲突处理见「样板一：组织设置全状态」标签页。
                      </AlertDescription>
                    </Alert>
                  )}
                </Section>
              </DetailPage>
            </div>
          </TabsContent>

          {/* Tab 3: Real OrganizationSettings Sample in All States */}
          <TabsContent value="settings-pattern" className="space-y-4 pt-3">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
              <span className="font-medium text-foreground">
                组织设置样板状态：
              </span>
              {(
                [
                  ["writable", "管理员可写"],
                  ["readonly", "非管理员只读"],
                  ["conflict-412", "412 冲突恢复 + 确认弹窗"],
                  ["validation-422", "422 字段报错"],
                  ["loading", "加载中"],
                  ["error", "网络失败 + 重试"],
                  ["unauthorized", "403 无权"],
                ] as const
              ).map(([scenario, label]) => (
                <Button
                  key={scenario}
                  size="xs"
                  variant={orgScenario === scenario ? "default" : "outline"}
                  data-testid={`showcase-org-${scenario}`}
                  onClick={() => setOrgScenario(scenario)}
                >
                  {label}
                </Button>
              ))}
            </div>

            <div className="overflow-hidden rounded-xl border border-border">
              <OrganizationSettings
                key={orgScenario}
                embedded
                scope={{
                  organizationId: "org-showcase",
                  principalId: "user-showcase",
                }}
                href={(nav) => `#/org/${nav}`}
                navigate={() => {}}
                registerLeave={() => {}}
                service={orgService}
                onRefreshNames={async () => {}}
              />
            </div>
          </TabsContent>

          {/* Tab 4: Real VersionManagementView Sample in All States */}
          <TabsContent value="versions-pattern" className="space-y-4 pt-3">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
              <span className="font-medium text-foreground">
                版本管理样板状态：
              </span>
              {(
                [
                  ["admin", "管理员完整交互"],
                  ["readonly", "成员只读"],
                  ["archived", "已归档项目冻结"],
                  ["cursor-paginated", "多页服务端游标分页"],
                  ["empty", "首次空版本"],
                  ["error", "服务异常 + 重试"],
                  ["unauthorized", "403 无权"],
                ] as const
              ).map(([scenario, label]) => (
                <Button
                  key={scenario}
                  size="xs"
                  variant={versionScenario === scenario ? "default" : "outline"}
                  data-testid={`showcase-version-${scenario}`}
                  onClick={() => setVersionScenario(scenario)}
                >
                  {label}
                </Button>
              ))}
            </div>

            <div className="overflow-hidden rounded-xl border border-border">
              <VersionManagementView
                key={versionScenario}
                embedded
                currentProject={FIXTURE_PROJECTS[0]}
                service={versionService}
                pageSize={versionScenario === "cursor-paginated" ? 2 : 20}
              />
            </div>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
};
