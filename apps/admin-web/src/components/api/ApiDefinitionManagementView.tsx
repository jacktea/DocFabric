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
  apiDefinitionWritable,
  apiDefinitionDeleteBlockedReason,
  API_DEFINITION_DELETE_CONFIRMATION,
  filterDefinitions,
  formatDateTime,
  loadedDefinitionCounts,
  type ApiDefinitionFilters,
  type ApiDefinitionLifecycle,
  type ApiDefinitionRole,
} from "./apiDefinitionList.ts";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { Icon } from "../common/Icon.tsx";
import { LifecycleChip, ValidationChip } from "./ApiDefinitionChips.tsx";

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
  const [menuId, setMenuId] = useState<string | null>(null);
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

  useEffect(() => {
    if (!menuId) return;
    const close = () => setMenuId(null);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuId(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", escape);
    };
  }, [menuId]);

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

  if (loading) {
    return <ViewSkeleton label="正在加载 API 定义…" />;
  }
  if (error) {
    return (
      <ViewErrorState
        error={error}
        title="API 定义加载失败"
        onRetry={() => void load()}
        secondary={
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
    <main className="console-management flex-1 flex flex-col overflow-auto">
      <div className="px-4 py-4 sm:px-6 sm:py-6 border-b border-[var(--console-line)] bg-white">
        <div className="max-w-[1280px] mx-auto flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="console-page-title break-words">API 定义</h1>
            <p className="console-management-copy">
              在项目内管理 OpenAPI
              定义与不可变修订。导入只追加历史，不发布、不构建，也不改变当前激活站点。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="console-count">
              已载入 {items.length} 条{nextCursor ? " · 还有更多" : ""}
            </span>
            {canWrite && (
              <button
                type="button"
                className="console-button console-button-primary"
                onClick={() => setCreateOpen(true)}
              >
                新建 API 定义
              </button>
            )}
          </div>
        </div>
        {readOnlyReason && (
          <div className="max-w-[1280px] mx-auto mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
            {readOnlyReason}
          </div>
        )}
      </div>

      <div className="flex-1 px-4 py-4 sm:px-6 overflow-auto">
        <div className="max-w-[1280px] mx-auto space-y-3">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-[var(--console-muted)] mr-1">
              已载入范围：
            </span>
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
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  className={`rounded-md border px-2 py-1 font-medium transition-colors ${
                    selected
                      ? "border-brand-200 bg-brand-50 text-brand-700"
                      : "border-[var(--console-line)] bg-white text-[var(--console-muted)] hover:border-brand-200"
                  }`}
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
                </button>
              );
            })}
            <span className="text-[var(--console-muted)] ml-1">
              契约未提供集合总数，计数仅覆盖已载入结果
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex-1 min-w-[min(100%,240px)]">
              <span className="sr-only">搜索 API 定义</span>
              <input
                value={filters.query}
                onChange={(event) =>
                  setFilters({ ...filters, query: event.target.value })
                }
                placeholder="在已载入结果中搜索名称、slug 或描述"
                className="console-input w-full pl-8"
              />
              <span className="absolute left-2.5 top-2.5 text-[var(--console-muted)]">
                <Icon name="search" size={15} />
              </span>
            </label>
            <select
              aria-label="生命周期筛选"
              value={filters.lifecycle}
              onChange={(event) =>
                setFilters({
                  ...filters,
                  lifecycle: event.target
                    .value as ApiDefinitionFilters["lifecycle"],
                })
              }
              className="console-input"
            >
              <option value="all">全部生命周期</option>
              <option value="active">使用中</option>
              <option value="archived">已归档</option>
            </select>
            <select
              aria-label="验证状态筛选"
              value={filters.validation}
              onChange={(event) =>
                setFilters({
                  ...filters,
                  validation: event.target
                    .value as ApiDefinitionFilters["validation"],
                })
              }
              className="console-input"
            >
              <option value="all">全部验证状态</option>
              <option value="valid">有效</option>
              <option value="warning">告警</option>
              <option value="invalid">无效</option>
            </select>
            {hasFilter && (
              <button
                type="button"
                className="px-2.5 py-2 text-xs rounded-lg border border-[var(--console-line)] text-[var(--console-muted)] hover:bg-white"
                onClick={() => setFilters(DEFAULT_API_DEFINITION_FILTERS)}
              >
                清除筛选
              </button>
            )}
          </div>

          {items.length === 0 ? (
            <div className="console-panel">
              <ViewEmptyState
                icon="api"
                title="还没有 API 定义"
                hint={
                  canWrite
                    ? "创建第一个定义后，可粘贴或选择 OpenAPI 3.0/3.1 文档进行预解析与导入。"
                    : "当前为只读访问；有编辑权限的项目成员创建定义后可在此查看。"
                }
                primary={
                  canWrite
                    ? {
                        label: "新建 API 定义",
                        onClick: () => setCreateOpen(true),
                      }
                    : undefined
                }
              />
            </div>
          ) : visible.length === 0 ? (
            <div className="console-panel">
              <ViewNoResults
                onReset={() => setFilters(DEFAULT_API_DEFINITION_FILTERS)}
              />
            </div>
          ) : (
            <div
              className="console-panel console-management-table"
              role="region"
              aria-label="API 定义表格"
              tabIndex={0}
            >
              <table className="w-full min-w-[980px] text-xs">
                <thead className="bg-[var(--console-sidebar)] text-[var(--console-muted)]">
                  <tr>
                    <th className="text-left font-medium px-4 py-2.5">
                      名称与摘要
                    </th>
                    <th className="text-left font-medium px-3 py-2.5">
                      契约与修订
                    </th>
                    <th className="text-left font-medium px-3 py-2.5">规模</th>
                    <th className="text-left font-medium px-3 py-2.5">验证</th>
                    <th className="text-left font-medium px-3 py-2.5">
                      适用版本
                    </th>
                    <th className="text-left font-medium px-3 py-2.5">
                      站点引用
                    </th>
                    <th className="text-left font-medium px-3 py-2.5">
                      最近更新
                    </th>
                    <th className="text-left font-medium px-4 py-2.5">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--console-line)]">
                  {visible.map((item) => {
                    const latest = item.latestRevision;
                    const deleteBlocked = apiDefinitionDeleteBlockedReason(
                      role,
                      projectLifecycle,
                      item,
                    );
                    return (
                      <tr
                        key={item.apiDefinitionId}
                        className="hover:bg-[var(--console-hover)]"
                      >
                        <td className="px-4 py-3 align-top">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[var(--console-ink)] truncate max-w-[220px]">
                              {item.name}
                            </span>
                            <LifecycleChip lifecycle={item.lifecycle} />
                          </div>
                          <div className="font-mono text-[10px] text-[var(--console-muted)] mt-0.5">
                            {item.slug}
                          </div>
                          <div className="text-[var(--console-muted)] mt-1 max-w-[280px] line-clamp-2">
                            {item.description || "暂无描述"}
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top">
                          {latest ? (
                            <div className="space-y-0.5">
                              <div className="font-mono text-[var(--console-secondary)]">
                                v{latest.apiVersion}
                              </div>
                              <div className="text-[var(--console-muted)]">
                                #{latest.revision} · OpenAPI{" "}
                                {latest.openapiVersion}
                              </div>
                              <div className="text-[10px] uppercase text-[var(--console-muted)]">
                                {latest.sourceFormat}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[var(--console-muted)]">
                              尚无修订
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 align-top text-[var(--console-muted)]">
                          {latest ? `${latest.revision} 个修订` : "0 个修订"}
                          <div className="text-[10px] text-[var(--console-muted)] mt-0.5">
                            接口/标签/模型见详情
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top">
                          {latest ? (
                            <ValidationChip state={latest.validationState} />
                          ) : (
                            <span className="text-[var(--console-muted)]">
                              未解析
                            </span>
                          )}
                          <div className="text-[10px] text-[var(--console-muted)] mt-1">
                            摘要不含诊断计数
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top text-[var(--console-muted)]">
                          {item.applicableProductVersionIds.length
                            ? `${item.applicableProductVersionIds.length} 个版本`
                            : "未指定"}
                          <div className="text-[10px] text-[var(--console-muted)] mt-0.5">
                            不套用项目默认版本
                          </div>
                        </td>
                        <td className="px-3 py-3 align-top text-[var(--console-muted)]">
                          按站点快照固定
                        </td>
                        <td className="px-3 py-3 align-top text-[var(--console-muted)] whitespace-nowrap">
                          {formatDateTime(item.updatedAt)}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              className="whitespace-nowrap text-brand-700 hover:text-brand-800 font-medium"
                              onClick={() =>
                                onOpenDefinition(item.apiDefinitionId)
                              }
                            >
                              打开详情
                            </button>
                            <div
                              className="relative"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <button
                                type="button"
                                aria-label={`更多操作：${item.name}`}
                                aria-haspopup="menu"
                                aria-expanded={menuId === item.apiDefinitionId}
                                className="h-6 w-6 rounded-md border border-[var(--console-line)] text-[var(--console-muted)] hover:bg-[var(--console-sidebar)]"
                                onClick={() =>
                                  setMenuId(
                                    menuId === item.apiDefinitionId
                                      ? null
                                      : item.apiDefinitionId,
                                  )
                                }
                              >
                                …
                              </button>
                              {menuId === item.apiDefinitionId && (
                                <div
                                  role="menu"
                                  aria-label={`${item.name} 的操作`}
                                  className="absolute right-0 z-10 mt-1 w-44 rounded-lg border border-[var(--console-line)] bg-white py-1 shadow-lg"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="block w-full px-3 py-1.5 text-left text-xs text-[var(--console-secondary)] hover:bg-[var(--console-hover)]"
                                    onClick={() => {
                                      setMenuId(null);
                                      onOpenDefinition(item.apiDefinitionId);
                                    }}
                                  >
                                    打开详情
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={
                                      Boolean(deleteBlocked) || deleting
                                    }
                                    title={deleteBlocked ?? undefined}
                                    className="block w-full px-3 py-1.5 text-left text-xs text-rose-700 hover:bg-rose-50 disabled:opacity-50 disabled:cursor-not-allowed"
                                    onClick={() => {
                                      setMenuId(null);
                                      setDeleteError(null);
                                      setDeleteTarget(item);
                                    }}
                                  >
                                    删除空定义
                                  </button>
                                  {deleteBlocked && (
                                    <p className="px-3 pb-1 text-[10px] text-[var(--console-muted)]">
                                      {deleteBlocked}
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {moreError && (
            <p
              role="alert"
              className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2"
            >
              加载更多失败：{moreError}
            </p>
          )}
          {nextCursor && (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                className="px-3 py-2 rounded-lg border border-[var(--console-line)] bg-white text-xs font-medium text-[var(--console-muted)] hover:border-brand-200 disabled:opacity-60"
                onClick={() => void loadMore()}
              >
                {loadingMore ? "正在加载…" : "加载更多"}
              </button>
            </div>
          )}

          <p className="text-[11px] text-[var(--console-muted)] leading-relaxed">
            提示：契约只提供游标分页，不提供集合总数；以上计数仅覆盖已载入结果。
            验证状态与修订计数来自冻结的 Definition
            Revision；本页不展示运行监控、 发布状态或站点使用次数。
          </p>
        </div>
      </div>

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
        <OverlayDialog
          label="删除 API 定义"
          onClose={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        >
          <div className="w-[420px] p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[var(--console-ink)]">
              删除 {deleteTarget.name}？
            </h2>
            <p className="text-[11px] text-[var(--console-muted)] leading-relaxed">
              {API_DEFINITION_DELETE_CONFIRMATION}
            </p>
            {deleteError && (
              <p role="alert" className="text-[11px] text-rose-700">
                {deleteError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 rounded-lg border border-[var(--console-line)] text-xs text-[var(--console-muted)]"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold disabled:opacity-50"
                disabled={deleting}
                onClick={() => void removeDefinition()}
              >
                {deleting ? "正在删除…" : "确认删除"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}
    </main>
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
    <OverlayDialog
      label="新建 API 定义"
      onClose={onClose}
      panelClassName="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-[var(--console-line)] overflow-hidden"
    >
      <form
        className="p-5 space-y-4"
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
        <div>
          <h2 className="text-sm font-semibold text-[var(--console-ink)]">
            新建 API 定义
          </h2>
          <p className="text-[11px] text-[var(--console-muted)] mt-1">
            Definition 是项目级身份，不归 Space；创建后可导入不可变修订。
          </p>
        </div>

        {problem && (
          <p
            role="alert"
            className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2"
          >
            {problem}
          </p>
        )}

        <label className="block">
          <span className="text-xs font-medium text-[var(--console-secondary)]">
            名称
          </span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            className="mt-1 w-full px-3 py-2 text-xs rounded-lg border border-[var(--console-line)] focus:outline-none focus:ring-2 focus:ring-brand-500"
            placeholder="例如 AirPLM 平台 API"
          />
        </label>

        <label className="block">
          <span className="text-xs font-medium text-[var(--console-secondary)]">
            内部标识（slug，创建后不可改）
          </span>
          <input
            value={slugValue}
            onChange={(event) => {
              setSlugTouched(true);
              setSlug(event.target.value);
            }}
            className="mt-1 w-full px-3 py-2 text-xs font-mono rounded-lg border border-[var(--console-line)] focus:outline-none focus:ring-2 focus:ring-brand-500"
            placeholder="airplm-platform"
          />
          {!slugValid && (
            <span className="text-[11px] text-rose-600 mt-1 block">
              仅允许小写字母、数字与连字符，且首尾不能为连字符。
            </span>
          )}
        </label>

        <label className="block">
          <span className="text-xs font-medium text-[var(--console-secondary)]">
            描述
          </span>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            className="mt-1 w-full px-3 py-2 text-xs rounded-lg border border-[var(--console-line)] focus:outline-none focus:ring-2 focus:ring-brand-500"
            placeholder="说明该 API 的业务范围"
          />
        </label>

        <fieldset>
          <legend className="text-xs font-medium text-[var(--console-secondary)]">
            适用产品版本（可选）
          </legend>
          <p className="text-[11px] text-[var(--console-muted)] mt-0.5">
            省略即为空；不会套用项目默认产品版本。
          </p>
          <div className="mt-1.5 max-h-28 overflow-auto border border-[var(--console-line)] rounded-lg p-2 space-y-1">
            {versions.length === 0 ? (
              <p className="text-[11px] text-[var(--console-muted)]">
                暂无可选版本。
              </p>
            ) : (
              versions.map((version) => (
                <label
                  key={version.versionId}
                  className="flex items-center gap-2 text-[11px] text-[var(--console-muted)]"
                >
                  <input
                    type="checkbox"
                    checked={versionIds.includes(version.versionId)}
                    onChange={(event) =>
                      setVersionIds(
                        event.target.checked
                          ? [...versionIds, version.versionId]
                          : versionIds.filter((id) => id !== version.versionId),
                      )
                    }
                  />
                  <span className="font-mono">{version.key}</span>
                  <span className="text-[var(--console-muted)]">
                    {version.name}
                  </span>
                </label>
              ))
            )}
          </div>
        </fieldset>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            className="px-3 py-2 text-xs rounded-lg border border-[var(--console-line)] text-[var(--console-muted)]"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="console-button console-button-primary text-xs disabled:opacity-40"
          >
            {submitting ? "正在创建…" : "创建"}
          </button>
        </div>
      </form>
    </OverlayDialog>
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
