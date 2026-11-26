import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Project } from "../../types.ts";
import type {
  ApiDefinitionService,
  CoreApiDefinition,
} from "../../services/apiDefinitionService.ts";
import {
  FixtureApiDefinitionService,
  HttpApiDefinitionService,
  type FixtureApiDefinitionScenario,
} from "../../services/apiDefinitionService.ts";
import {
  FixtureProjectAdminService,
  HttpProjectAdminService,
  type ProjectAdminService,
} from "../../services/projectAdminService.ts";
import {
  DEFAULT_API_DEFINITION_FILTERS,
  apiDefinitionDeleteBlockedReason,
  apiDefinitionWritable,
  filterDefinitions,
  formatDateTime,
  loadedDefinitionCounts,
  type ApiDefinitionFilters,
  type ApiDefinitionLifecycle,
  type ApiDefinitionRole,
} from "./apiDefinitionList.ts";
import { LifecycleChip, ValidationChip } from "./ApiDefinitionChips.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import {
  FixtureTrashService,
  HttpTrashService,
  type TrashService,
  type TrashedApiDefinitionItem,
} from "../../services/trashService.ts";
import { DeleteApiDefinitionModal } from "../trash/DeleteDocumentModal.tsx";
import {
  EmptyTrashDialog,
  PurgeConfirmDialog,
} from "../trash/TrashConfirmDialogs.tsx";
import {
  apiTrashCount,
  formatTrashDateTime,
  restoreApiFeedbackMessage,
} from "../trash/trashFormatters.ts";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Textarea,
  toast,
} from "@docfabric/ui";
import {
  AsyncState,
  DataTable,
  FilterToolbar,
  ListPage,
  OverlayFocusRestorer,
  Section,
  TableRowActions,
  type DataTableColumn,
} from "../patterns/index.ts";

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

interface ApiDefinitionManagementViewProps {
  currentProject: Project;
  demo?: boolean;
  demoRole?: ApiDefinitionRole;
  demoScenario?: FixtureApiDefinitionScenario;
  apiDefinitionService?: ApiDefinitionService;
  trashService?: TrashService;
  onOpenDefinition: (apiDefinitionId: string, tab?: string) => void;
}

/**
 * P6-T003 API 定义管理（对应选定原型 a44b3ca3da2b470d8d19ba12cbac5ab9）。
 * Definition 是 Project 级 identity：不归 Space、无负责人/团队字段、
 * 不读取 Publication；导入与“已发布”无关。
 */
export const ApiDefinitionManagementView: React.FC<
  ApiDefinitionManagementViewProps
> = ({
  currentProject,
  demo = false,
  demoRole,
  demoScenario = "",
  apiDefinitionService,
  trashService: injectedTrashService,
  onOpenDefinition,
}) => {
  const demoMode = demo;
  const effectiveTrashService = useMemo<TrashService>(
    () =>
      injectedTrashService ??
      (demoMode
        ? new FixtureTrashService()
        : new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedTrashService, demoMode],
  );
  const service = useMemo<ApiDefinitionService>(
    () =>
      apiDefinitionService ??
      (demoMode
        ? new FixtureApiDefinitionService({
            role: demoRole,
            scenario: demoScenario,
          })
        : new HttpApiDefinitionService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [apiDefinitionService, demoMode, demoRole, demoScenario],
  );
  const projectAdminService = useMemo<ProjectAdminService>(() => {
    if (!demoMode)
      return new HttpProjectAdminService(DEFAULT_API_BASE_URL, NO_HEADERS);
    const fixture = new FixtureProjectAdminService();
    if (demoRole) fixture.setActorRole(demoRole);
    return fixture;
  }, [demoMode, demoRole]);

  const [items, setItems] = useState<CoreApiDefinition[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [error, setError] = useState<ViewError | null>(null);
  const [role, setRole] = useState<ApiDefinitionRole>(
    demoRole ?? "administrator",
  );
  const [projectLifecycle, setProjectLifecycle] =
    useState<ApiDefinitionLifecycle>("active");
  const [filters, setFilters] = useState<ApiDefinitionFilters>(
    DEFAULT_API_DEFINITION_FILTERS,
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CoreApiDefinition | null>(
    null,
  );
  const [viewTab, setViewTab] = useState<"list" | "trash">("list");
  const [trashItems, setTrashItems] = useState<TrashedApiDefinitionItem[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashError, setTrashError] = useState<string | null>(null);
  const [trashBanner, setTrashBanner] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] =
    useState<TrashedApiDefinitionItem | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const [emptyTrashBusy, setEmptyTrashBusy] = useState(false);
  const [emptyTrashError, setEmptyTrashError] = useState<string | null>(null);
  const emptyTrashBtnRef = useRef<HTMLButtonElement>(null);

  const loadTrash = useCallback(async () => {
    setTrashLoading(true);
    setTrashError(null);
    try {
      const list = await effectiveTrashService.listProjectApiDefinitionTrash(
        currentProject.id,
      );
      setTrashItems(list.items);
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : "加载 API 回收站失败");
    } finally {
      setTrashLoading(false);
    }
  }, [effectiveTrashService, currentProject.id]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMoreError(null);
    try {
      const [result, project] = await Promise.all([
        service.listApiDefinitions(currentProject.id, {
          lifecycle: "all",
          limit: 20,
        }),
        projectAdminService.getProject(currentProject.id),
      ]);
      setItems(result.items);
      setNextCursor(result.nextCursor);
      setRole(project.value.authorization.role);
      setProjectLifecycle(project.value.lifecycle);
    } catch (err) {
      setError(viewErrorFrom(err));
    } finally {
      setLoading(false);
    }
  }, [service, projectAdminService, currentProject.id]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const result = await service.listApiDefinitions(currentProject.id, {
        lifecycle: "all",
        limit: 20,
        cursor: nextCursor,
      });
      setItems((prev) => {
        const seen = new Set(prev.map((item) => item.apiDefinitionId));
        return [
          ...prev,
          ...result.items.filter((item) => !seen.has(item.apiDefinitionId)),
        ];
      });
      setNextCursor(result.nextCursor);
    } catch (err) {
      setMoreError((err as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, service, currentProject.id]);

  useEffect(() => {
    void load();
    void loadTrash();
  }, [load, loadTrash]);

  const visible = filterDefinitions(items, filters);
  const counts = loadedDefinitionCounts(items);
  const hasFilter =
    filters.query.trim() !== "" ||
    filters.lifecycle !== "all" ||
    filters.validation !== "all";
  const canWrite = apiDefinitionWritable(role, projectLifecycle);
  const readOnlyReason =
    projectLifecycle === "archived"
      ? "项目已归档，API 定义只读。"
      : role === "viewer"
        ? "当前角色为 viewer，只能查看 API 定义与修订。"
        : null;

  const columns: readonly DataTableColumn<CoreApiDefinition>[] = [
    {
      id: "name",
      header: "名称与摘要",
      cell: (item) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="max-w-[220px] truncate font-semibold text-foreground">
              {item.name}
            </span>
            <LifecycleChip lifecycle={item.lifecycle} />
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
            {item.slug}
          </div>
          <div className="mt-1 line-clamp-2 max-w-[280px] text-muted-foreground">
            {item.description || "暂无描述"}
          </div>
        </div>
      ),
    },
    {
      id: "contract",
      header: "契约与修订",
      cell: (item) => {
        const latest = item.latestRevision;
        return latest ? (
          <div className="space-y-0.5">
            <div className="font-mono text-secondary-foreground">
              v{latest.apiVersion}
            </div>
            <div className="text-muted-foreground">
              #{latest.revision} · OpenAPI {latest.openapiVersion}
            </div>
            <div className="text-[10px] uppercase text-muted-foreground">
              {latest.sourceFormat}
            </div>
          </div>
        ) : (
          <span className="text-muted-foreground">尚无修订</span>
        );
      },
    },
    {
      id: "scale",
      header: "规模",
      cell: (item) => (
        <div className="text-muted-foreground">
          {item.latestRevision
            ? `${item.latestRevision.revision} 个修订`
            : "0 个修订"}
          <div className="mt-0.5 text-[10px] text-muted-foreground">
            接口/标签/模型见详情
          </div>
        </div>
      ),
    },
    {
      id: "validation",
      header: "验证",
      cell: (item) =>
        item.latestRevision ? (
          <div>
            <ValidationChip state={item.latestRevision.validationState} />
            <div className="mt-1 text-[10px] text-muted-foreground">
              摘要不含诊断计数
            </div>
          </div>
        ) : (
          <span className="text-muted-foreground">未解析</span>
        ),
    },
    {
      id: "sites",
      header: "站点引用",
      cell: () => <span className="text-muted-foreground">按站点快照固定</span>,
    },
    {
      id: "updated",
      header: "最近更新",
      cell: (item) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {formatDateTime(item.updatedAt)}
        </span>
      ),
    },
    {
      id: "actions",
      header: "操作",
      align: "right",
      cell: (item) => {
        const deleteBlocked = apiDefinitionDeleteBlockedReason(
          role,
          projectLifecycle,
          item,
        );
        return (
          <TableRowActions
            inlineActions={[
              {
                id: "open-detail",
                label: "打开详情",
                onClick: () => onOpenDefinition(item.apiDefinitionId),
              },
            ]}
            overflowAriaLabel={`更多操作：${item.name}`}
            overflowActions={[
              {
                id: "menu-open-detail",
                label: "打开详情",
                icon: "open_in_new",
                onSelect: () => onOpenDefinition(item.apiDefinitionId),
              },
              {
                id: "delete-definition",
                label: "删除 API 文档",
                icon: "delete",
                variant: "destructive",
                disabled: Boolean(deleteBlocked),
                disabledReason: deleteBlocked ?? undefined,
                dataTestId: `delete-api-${item.apiDefinitionId}`,
                onSelect: () => {
                  setDeleteTarget(item);
                },
              },
            ]}
          />
        );
      },
    },
  ];

  if (loading) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载 API 定义…"
      />
    );
  }
  if (error) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="API 定义加载失败"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
        secondaryAction={
          !demoMode
            ? {
                label: "重新登录",
                onClick: () => (window.location.hash = "#/login"),
              }
            : undefined
        }
      />
    );
  }

  return (
    <ListPage
      as="main"
      data-testid="api-definition-management"
      header={{
        title: "API 定义",
        meta: (
          <span className="text-xs tabular-nums text-muted-foreground">
            已载入 {items.length} 条{nextCursor ? " · 还有更多" : ""}
          </span>
        ),
        description: (
          <>
            在项目内管理 OpenAPI
            定义与不可变修订。导入只追加历史，不发布、不构建，也不改变当前激活站点。
          </>
        ),
        actions: canWrite ? (
          <Button type="button" onClick={() => setCreateOpen(true)}>
            <ConsoleIcon name="add" size={16} />
            新建 API 定义
          </Button>
        ) : undefined,
      }}
      banners={
        <div className="space-y-3">
          <div
            role="group"
            aria-label="API 文档视图切换"
            className="inline-flex w-fit items-center gap-1 rounded-lg border border-border bg-muted/60 p-1"
          >
            <Button
              type="button"
              size="xs"
              variant={viewTab === "list" ? "secondary" : "ghost"}
              aria-pressed={viewTab === "list"}
              data-testid="api-tab-list"
              onClick={() => setViewTab("list")}
            >
              API 列表
            </Button>
            <Button
              type="button"
              size="xs"
              variant={viewTab === "trash" ? "secondary" : "ghost"}
              aria-pressed={viewTab === "trash"}
              data-testid="api-tab-trash"
              onClick={() => {
                setViewTab("trash");
                void loadTrash();
              }}
            >
              回收站
              {apiTrashCount({
                projectId: currentProject.id,
                items: trashItems,
              }) > 0
                ? ` (${apiTrashCount({ projectId: currentProject.id, items: trashItems })})`
                : ""}
            </Button>
          </div>
          {readOnlyReason && (
            <div className="rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-xs text-warning-surface-foreground">
              {readOnlyReason}
            </div>
          )}
          {trashBanner && (
            <Alert data-testid="api-trash-restore-banner">
              <ConsoleIcon name="info" size={16} />
              <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                <span>{trashBanner}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setTrashBanner(null)}
                >
                  关闭
                </Button>
              </AlertDescription>
            </Alert>
          )}
        </div>
      }
      summary={
        viewTab === "list" ? (
          <Section
            ariaLabel="已载入范围统计"
            contentClassName="flex flex-wrap items-center gap-1.5 text-xs tabular-nums"
          >
            <span className="mr-1 text-muted-foreground">已载入范围：</span>
            {(
              [
                ["all", "全部", counts.total],
                ["active", "使用中", counts.active],
                ["archived", "已归档", counts.archived],
                ["valid", "有效", counts.valid],
                ["warning", "告警", counts.warning],
                ["invalid", "需要处理", counts.invalid],
              ] as const
            ).map(([key, label, count]) => {
              const kind =
                key === "valid" || key === "warning" || key === "invalid"
                  ? "validation"
                  : "lifecycle";
              const selected =
                kind === "lifecycle"
                  ? filters.lifecycle === key
                  : filters.validation === key;
              return (
                <Button
                  key={key}
                  type="button"
                  size="xs"
                  variant={selected ? "secondary" : "outline"}
                  aria-pressed={selected}
                  onClick={() =>
                    setFilters({
                      ...filters,
                      ...(kind === "lifecycle"
                        ? {
                            lifecycle: key as ApiDefinitionFilters["lifecycle"],
                          }
                        : {
                            validation:
                              key as ApiDefinitionFilters["validation"],
                          }),
                    })
                  }
                >
                  {label} {count}
                </Button>
              );
            })}
            {nextCursor && (
              <span className="ml-1 text-muted-foreground">
                仅统计已载入结果
              </span>
            )}
          </Section>
        ) : undefined
      }
      toolbar={
        viewTab === "list" ? (
          <FilterToolbar
            searchValue={filters.query}
            onSearchChange={(query) => setFilters({ ...filters, query })}
            searchPlaceholder="在已载入结果中搜索名称、slug 或描述"
            searchAriaLabel="搜索 API 定义"
            filters={[
              {
                id: "api-definition-lifecycle-filter",
                label: "生命周期筛选",
                value: filters.lifecycle,
                onChange: (value) =>
                  setFilters({
                    ...filters,
                    lifecycle: value as ApiDefinitionFilters["lifecycle"],
                  }),
                options: [
                  { value: "all", label: "全部生命周期" },
                  { value: "active", label: "使用中" },
                  { value: "archived", label: "已归档" },
                ],
              },
              {
                id: "api-definition-validation-filter",
                label: "验证状态筛选",
                value: filters.validation,
                onChange: (value) =>
                  setFilters({
                    ...filters,
                    validation: value as ApiDefinitionFilters["validation"],
                  }),
                options: [
                  { value: "all", label: "全部验证状态" },
                  { value: "valid", label: "有效" },
                  { value: "warning", label: "告警" },
                  { value: "invalid", label: "无效" },
                ],
              },
            ]}
            hasActiveFilters={hasFilter}
            onReset={() => setFilters(DEFAULT_API_DEFINITION_FILTERS)}
            resetLabel="清除筛选"
          />
        ) : undefined
      }
      footer={
        viewTab === "list" && (moreError || nextCursor) ? (
          <>
            {moreError && (
              <p
                role="alert"
                className="rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-xs text-destructive-surface-foreground"
              >
                加载更多失败：{moreError}
              </p>
            )}
            {nextCursor && (
              <div className="flex justify-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? "正在加载…" : "加载更多"}
                </Button>
              </div>
            )}
          </>
        ) : undefined
      }
    >
      {viewTab === "list" ? (
        <Section ariaLabel="API 定义列表" variant="flush">
          {items.length === 0 ? (
            <AsyncState
              state="empty"
              variant="compact"
              icon="api"
              title="还没有 API 定义"
              description={
                canWrite
                  ? "创建第一个定义后，可粘贴或选择 OpenAPI 3.0/3.1 文档进行预解析与导入。"
                  : "当前为只读访问；有编辑权限的项目成员创建定义后可在此查看。"
              }
              primaryAction={
                canWrite
                  ? {
                      label: "新建 API 定义",
                      onClick: () => setCreateOpen(true),
                    }
                  : undefined
              }
            />
          ) : (
            <DataTable
              ariaLabel="API 定义表格"
              minWidthClassName="min-w-[980px]"
              columns={columns}
              rows={visible}
              getRowKey={(item) => item.apiDefinitionId}
              filtered={visible.length !== items.length}
              onResetFilters={() => setFilters(DEFAULT_API_DEFINITION_FILTERS)}
            />
          )}
        </Section>
      ) : (
        <Section
          ariaLabel="API 文档回收站"
          title="API 文档回收站"
          description="已删除 API 文档已释放原 slug；还原时若原 slug 已被新文档占用，系统将自动重分配新 slug。"
          actions={
            canWrite && trashItems.length > 0 ? (
              <Button
                ref={emptyTrashBtnRef}
                type="button"
                variant="outline"
                size="sm"
                className="border-destructive-border text-destructive hover:bg-destructive-surface"
                data-testid="api-empty-trash-btn"
                onClick={() => {
                  setEmptyTrashError(null);
                  setEmptyTrashOpen(true);
                }}
              >
                <ConsoleIcon name="delete" size={14} />
                清空回收站
              </Button>
            ) : undefined
          }
          variant="flush"
        >
          {trashError && (
            <div className="p-4">
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                  <span>{trashError}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void loadTrash()}
                  >
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          )}
          {trashLoading ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载 API 回收站…"
            />
          ) : trashItems.length === 0 ? (
            <AsyncState
              state="empty"
              variant="compact"
              icon="api"
              title="API 回收站为空"
              description="当前没有已删除的 API 文档。"
            />
          ) : (
            <DataTable<TrashedApiDefinitionItem>
              ariaLabel="API 回收站列表"
              minWidthClassName="min-w-[880px]"
              getRowKey={(row) => row.apiDefinitionId}
              rows={trashItems}
              columns={[
                {
                  id: "name",
                  header: "名称",
                  cell: (row) => (
                    <div className="space-y-0.5">
                      <div className="font-medium text-foreground">
                        {row.name}
                      </div>
                      <div className="font-mono text-[11px] text-muted-foreground">
                        {row.apiDefinitionId}
                      </div>
                    </div>
                  ),
                },
                {
                  id: "slug",
                  header: "原 Slug",
                  cell: (row) => (
                    <span className="font-mono text-xs text-muted-foreground">
                      {row.slug ?? "—"}
                    </span>
                  ),
                },
                {
                  id: "lifecycle",
                  header: "生命周期",
                  cell: (row) => <LifecycleChip lifecycle={row.lifecycle} />,
                },
                {
                  id: "revisions",
                  header: "修订数",
                  cell: (row) => (
                    <span className="tabular-nums text-xs">
                      {row.revisionCount}
                    </span>
                  ),
                },
                {
                  id: "deletedBy",
                  header: "删除人",
                  cell: (row) => (
                    <span className="text-xs text-muted-foreground">
                      {row.deletedByName || row.deletedBy}
                    </span>
                  ),
                },
                {
                  id: "deletedAt",
                  header: "删除时间",
                  cell: (row) => (
                    <span className="tabular-nums text-xs text-muted-foreground">
                      {formatTrashDateTime(row.deletedAt)}
                    </span>
                  ),
                },
                {
                  id: "actions",
                  header: "操作",
                  align: "right",
                  cell: (row) => {
                    const restoring = restoringId === row.apiDefinitionId;
                    return (
                      <TableRowActions
                        inlineActions={
                          canWrite
                            ? [
                                {
                                  id: "restore-api",
                                  label: restoring ? "还原中…" : "还原",
                                  disabled: Boolean(restoringId) || purgeBusy,
                                  dataTestId: `restore-api-${row.apiDefinitionId}`,
                                  onClick: () => {
                                    setRestoringId(row.apiDefinitionId);
                                    setTrashError(null);
                                    void (async () => {
                                      try {
                                        const restored =
                                          await effectiveTrashService.restoreApiDefinition(
                                            row.apiDefinitionId,
                                            row.etag,
                                          );
                                        notifyNavCountsChanged("api");
                                        const msg = restoreApiFeedbackMessage(
                                          restored.value,
                                        );
                                        toast.success(msg);
                                        if (restored.value.slugReallocated) {
                                          setTrashBanner(msg);
                                        }
                                        await Promise.all([
                                          load(),
                                          loadTrash(),
                                        ]);
                                      } catch (err) {
                                        const msg =
                                          err instanceof Error
                                            ? err.message
                                            : "还原 API 文档失败";
                                        setTrashError(msg);
                                        toast.error(msg);
                                      } finally {
                                        setRestoringId(null);
                                      }
                                    })();
                                  },
                                },
                                {
                                  id: "purge-api",
                                  label: "彻底删除",
                                  tone: "destructive",
                                  disabled: Boolean(restoringId) || purgeBusy,
                                  dataTestId: `purge-api-${row.apiDefinitionId}`,
                                  onClick: () => {
                                    setPurgeError(null);
                                    setPurgeTarget(row);
                                  },
                                },
                              ]
                            : []
                        }
                        overflowAriaLabel={`更多操作：${row.name}`}
                        overflowActions={[]}
                      />
                    );
                  },
                },
              ]}
            />
          )}
        </Section>
      )}

      {createOpen && canWrite && (
        <CreateApiDefinitionDialog
          projectId={currentProject.id}
          service={service}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            setCreateOpen(false);
            setItems((prev) => [created, ...prev]);
            onOpenDefinition(created.apiDefinitionId);
          }}
        />
      )}
      {deleteTarget && (
        <DeleteApiDefinitionModal
          open
          definition={deleteTarget}
          loadLatestEtag={() =>
            service
              .getApiDefinition(deleteTarget.apiDefinitionId)
              .then((res) => res.etag)
          }
          trashService={effectiveTrashService}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            toast.success(`已将 API 文档「${deleteTarget.name}」移入回收站`);
            setDeleteTarget(null);
            void Promise.all([load(), loadTrash()]);
          }}
        />
      )}
      <PurgeConfirmDialog
        open={purgeTarget !== null}
        itemName={purgeTarget?.name ?? ""}
        itemTypeLabel="API 文档"
        busy={purgeBusy}
        error={purgeError}
        onCancel={() => {
          if (!purgeBusy) setPurgeTarget(null);
        }}
        onConfirm={() => {
          if (!purgeTarget || purgeBusy) return;
          setPurgeBusy(true);
          setPurgeError(null);
          void (async () => {
            try {
              await effectiveTrashService.purgeApiDefinition(
                purgeTarget.apiDefinitionId,
                purgeTarget.etag,
              );
              notifyNavCountsChanged("api");
              toast.success(`已彻底删除 API 文档「${purgeTarget.name}」`);
              setPurgeTarget(null);
              await loadTrash();
            } catch (err) {
              setPurgeError(
                err instanceof Error ? err.message : "彻底删除 API 文档失败",
              );
            } finally {
              setPurgeBusy(false);
            }
          })();
        }}
      />
      <EmptyTrashDialog
        open={emptyTrashOpen}
        title="清空项目 API 文档回收站"
        summaryText={`将永久清除回收站中的 ${trashItems.length} 个已删除 API 文档及全部修订历史（不影响已发布线上站点快照）。`}
        busy={emptyTrashBusy}
        error={emptyTrashError}
        fallbackFocusElement={emptyTrashBtnRef.current}
        onClose={() => {
          if (!emptyTrashBusy) setEmptyTrashOpen(false);
        }}
        onConfirm={() => {
          if (emptyTrashBusy) return;
          setEmptyTrashBusy(true);
          setEmptyTrashError(null);
          void (async () => {
            try {
              const res =
                await effectiveTrashService.emptyProjectApiDefinitionTrash(
                  currentProject.id,
                );
              notifyNavCountsChanged("api");
              toast.success(`已清空回收站（清除 ${res.purgedCount} 项）`);
              setEmptyTrashOpen(false);
              await loadTrash();
            } catch (err) {
              setEmptyTrashError(
                err instanceof Error ? err.message : "清空 API 回收站失败",
              );
            } finally {
              setEmptyTrashBusy(false);
            }
          })();
        }}
      />
    </ListPage>
  );
};

function CreateApiDefinitionDialog({
  projectId,
  service,
  onClose,
  onCreated,
}: {
  projectId: string;
  service: ApiDefinitionService;
  onClose: () => void;
  onCreated: (created: CoreApiDefinition) => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const slugValue = slugTouched ? slug : slugify(name);
  const slugValid = SLUG_PATTERN.test(slugValue);
  const nameValid = name.trim().length > 0;
  const canSubmit = nameValid && slugValid && !submitting;

  return (
    <Dialog open onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <OverlayFocusRestorer />
      <DialogContent
        layout="panel"
        size="lg"
        showCloseButton={!submitting}
        aria-label="新建 API 定义"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>新建 API 定义</DialogTitle>
          <DialogDescription>
            Definition 是项目级身份，不归 Space；创建后可导入不可变修订。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!canSubmit) return;
            setSubmitting(true);
            setProblem(null);
            try {
              const created = await service.createApiDefinition(projectId, {
                name: name.trim(),
                slug: slugValue,
                description: description.trim(),
              });
              notifyNavCountsChanged("api");
              onCreated(created.value);
            } catch (err) {
              setProblem((err as Error).message);
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <DialogBody>
            {problem && (
              <p
                role="alert"
                className="rounded-lg border border-destructive-border bg-destructive-surface px-3 py-2 text-[13px] text-destructive-surface-foreground"
              >
                {problem}
              </p>
            )}

            <Field
              data-invalid={nameValid ? undefined : true}
              className="gap-1.5"
            >
              <FieldLabel htmlFor="api-definition-create-name">名称</FieldLabel>
              <Input
                id="api-definition-create-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                placeholder="例如 AirPLM 平台 API"
              />
            </Field>

            <Field
              data-invalid={slugValid ? undefined : true}
              className="gap-1.5"
            >
              <FieldLabel htmlFor="api-definition-create-slug">
                内部标识（slug，创建后不可改）
              </FieldLabel>
              <Input
                id="api-definition-create-slug"
                value={slugValue}
                onChange={(event) => {
                  setSlugTouched(true);
                  setSlug(event.target.value);
                }}
                className="font-mono"
                placeholder="airplm-platform"
                aria-invalid={!slugValid || undefined}
                aria-describedby={
                  !slugValid ? "api-definition-create-slug-error" : undefined
                }
              />
              {!slugValid && (
                <FieldDescription
                  id="api-definition-create-slug-error"
                  className="text-destructive"
                >
                  仅允许小写字母、数字与连字符，且首尾不能为连字符。
                </FieldDescription>
              )}
            </Field>

            <Field className="gap-1.5">
              <FieldLabel htmlFor="api-definition-create-description">
                描述
              </FieldLabel>
              <Textarea
                id="api-definition-create-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                placeholder="说明该 API 的业务范围"
              />
            </Field>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" loading={submitting} disabled={!canSubmit}>
              {submitting ? "正在创建…" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
}
