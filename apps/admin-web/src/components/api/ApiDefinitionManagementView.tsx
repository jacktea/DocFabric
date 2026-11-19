import React, { useCallback, useEffect, useMemo, useState } from "react";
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
  type CoreProjectVersion,
  type ProjectAdminService,
} from "../../services/projectAdminService.ts";
import {
  DEFAULT_API_DEFINITION_FILTERS,
  apiDefinitionDeleteBlockedReason,
  apiDefinitionWritable,
  API_DEFINITION_DELETE_CONFIRMATION,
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
import {
  Button,
  Checkbox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Textarea,
} from "@docfabric/ui";
import {
  AsyncState,
  ConfirmAction,
  DataTable,
  FilterToolbar,
  ListPage,
  OverlayFocusRestorer,
  type DataTableColumn,
} from "../patterns/index.ts";

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

interface ApiDefinitionManagementViewProps {
  currentProject: Project;
  demo?: boolean;
  demoRole?: ApiDefinitionRole;
  demoScenario?: FixtureApiDefinitionScenario;
  apiDefinitionService?: ApiDefinitionService;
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
  onOpenDefinition,
}) => {
  const demoMode = demo;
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
  const versionService = useMemo<ProjectAdminService>(() => {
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
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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
        versionService.getProject(currentProject.id),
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
  }, [service, versionService, currentProject.id]);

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
  }, [load]);

  const removeDefinition = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await service.deleteApiDefinition(deleteTarget.apiDefinitionId);
      setItems((prev) =>
        prev.filter(
          (item) => item.apiDefinitionId !== deleteTarget.apiDefinitionId,
        ),
      );
      setDeleteTarget(null);
      // Refresh from Core so pagination and counts reflect the removal.
      await load();
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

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
      id: "versions",
      header: "适用版本",
      cell: (item) => (
        <div className="text-muted-foreground">
          {item.applicableProductVersionIds.length
            ? `${item.applicableProductVersionIds.length} 个版本`
            : "未指定"}
          <div className="mt-0.5 text-[10px] text-muted-foreground">
            不套用项目默认版本
          </div>
        </div>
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
      cell: (item) => {
        const deleteBlocked = apiDefinitionDeleteBlockedReason(
          role,
          projectLifecycle,
          item,
        );
        return (
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 whitespace-nowrap"
              onClick={() => onOpenDefinition(item.apiDefinitionId)}
            >
              打开详情
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  aria-label={`更多操作：${item.name}`}
                >
                  …
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  onSelect={() => onOpenDefinition(item.apiDefinitionId)}
                >
                  打开详情
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  disabled={Boolean(deleteBlocked) || deleting}
                  onSelect={() => {
                    setDeleteError(null);
                    setDeleteTarget(item);
                  }}
                >
                  删除空定义
                </DropdownMenuItem>
                {deleteBlocked && (
                  <p className="px-2 pb-1.5 pt-0 text-[10px] text-muted-foreground">
                    {deleteBlocked}
                  </p>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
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
        readOnlyReason ? (
          <div className="rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-xs text-warning-surface-foreground">
            {readOnlyReason}
          </div>
        ) : undefined
      }
      summary={
        <section className="space-y-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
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
            <span className="ml-1 text-muted-foreground">
              契约未提供集合总数，计数仅覆盖已载入结果
            </span>
          </div>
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
        </section>
      }
      footer={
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
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            提示：契约只提供游标分页，不提供集合总数；以上计数仅覆盖已载入结果。
            验证状态与修订计数来自冻结的 Definition
            Revision；本页不展示运行监控、 发布状态或站点使用次数。
          </p>
        </>
      }
    >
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
              ? { label: "新建 API 定义", onClick: () => setCreateOpen(true) }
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

      {createOpen && canWrite && (
        <CreateApiDefinitionDialog
          projectId={currentProject.id}
          service={service}
          versionService={versionService}
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            setCreateOpen(false);
            setItems((prev) => [created, ...prev]);
            onOpenDefinition(created.apiDefinitionId);
          }}
        />
      )}
      {deleteTarget && (
        <ConfirmAction
          open
          ariaLabel="删除 API 定义"
          title={`删除 ${deleteTarget.name}？`}
          description={API_DEFINITION_DELETE_CONFIRMATION}
          details={
            deleteError ? (
              <span role="alert" className="text-destructive">
                {deleteError}
              </span>
            ) : undefined
          }
          confirmLabel={deleting ? "正在删除…" : "确认删除"}
          confirming={deleting}
          onConfirm={() => void removeDefinition()}
          onCancel={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        />
      )}
    </ListPage>
  );
};

function CreateApiDefinitionDialog({
  projectId,
  service,
  versionService,
  onClose,
  onCreated,
}: {
  projectId: string;
  service: ApiDefinitionService;
  versionService: ProjectAdminService;
  onClose: () => void;
  onCreated: (created: CoreApiDefinition) => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [versionIds, setVersionIds] = useState<string[]>([]);
  const [versions, setVersions] = useState<CoreProjectVersion[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void versionService
      .listVersions(projectId)
      .then((result) => {
        if (alive) setVersions(result.items);
      })
      .catch(() => {
        if (alive) setVersions([]);
      });
    return () => {
      alive = false;
    };
  }, [versionService, projectId]);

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
                applicableProductVersionIds: versionIds,
              });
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

            <fieldset className="space-y-1.5">
              <legend className="text-[13px] font-medium text-foreground">
                适用产品版本（可选）
              </legend>
              <p className="text-xs text-muted-foreground">
                省略即为空；不会套用项目默认产品版本。
              </p>
              <div
                tabIndex={0}
                aria-label="适用产品版本列表"
                className="mt-1 max-h-28 space-y-1 overflow-auto rounded-lg border border-border p-2 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
              >
                {versions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    暂无可选版本。
                  </p>
                ) : (
                  versions.map((version) => (
                    <label
                      key={version.versionId}
                      className="flex items-center gap-2 text-xs text-muted-foreground"
                    >
                      <Checkbox
                        checked={versionIds.includes(version.versionId)}
                        onCheckedChange={(checked) =>
                          setVersionIds(
                            checked
                              ? [...versionIds, version.versionId]
                              : versionIds.filter(
                                  (id) => id !== version.versionId,
                                ),
                          )
                        }
                      />
                      <span className="font-mono">{version.key}</span>
                      <span>{version.name}</span>
                    </label>
                  ))
                )}
              </div>
            </fieldset>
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
