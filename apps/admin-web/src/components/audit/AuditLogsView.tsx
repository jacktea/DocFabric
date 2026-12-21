import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConsoleIcon,
  DatePicker,
  Input,
  Label,
} from "@docfabric/ui";
import type { Organization, Project } from "../../types.ts";
import {
  AUDIT_CHANGE_LABELS,
  AUDIT_COVERAGE_NOTICE,
  AUDIT_SCOPE_LABELS,
  AuditLogError,
  buildAuditDateBounds,
  describeAuditLogProblem,
  httpAuditLogService,
  type AuditLogEntry,
  type AuditLogExportFormat,
  type AuditLogFilter,
  type AuditLogScope,
  type AuditLogService,
  type AuditLogTarget,
} from "../../services/auditLogService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { triggerBrowserDownload } from "../../services/transferService.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  AsyncState,
  CopyableId,
  DataTable,
  ListPage,
  Section,
  StatusBadge,
  type DataTableColumn,
  type ViewTabItem,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AuditLogDetailDrawer } from "./AuditLogDetailDrawer.tsx";

export interface AuditLogsViewProps {
  scopeKind: "organization" | "project";
  currentOrg?: Organization;
  currentProject?: Project;
  projects?: readonly Project[];
  canManage: boolean;
  demo?: boolean;
  service?: AuditLogService;
}

interface FilterDraft {
  scope: AuditLogScope;
  projectId: string;
  fromDate: string;
  toDate: string;
  actorId: string;
  operation: string;
  targetKind: string;
  targetId: string;
  mutationId: string;
}

const EMPTY_DRAFT: FilterDraft = {
  scope: "all",
  projectId: "",
  fromDate: "",
  toDate: "",
  actorId: "",
  operation: "",
  targetKind: "",
  targetId: "",
  mutationId: "",
};

const AUDIT_PAGE_SIZE = 50;

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

function buildFilterFromDraft(
  scopeKind: "organization" | "project",
  draft: FilterDraft,
): { filter?: AuditLogFilter; error?: string } {
  const bounds = buildAuditDateBounds(draft.fromDate, draft.toDate);
  if (bounds.error) return { error: bounds.error };
  const filter: AuditLogFilter = {
    limit: AUDIT_PAGE_SIZE,
    actorId: draft.actorId.trim() || undefined,
    operation: draft.operation.trim() || undefined,
    targetKind: draft.targetKind.trim() || undefined,
    targetId: draft.targetId.trim() || undefined,
    mutationId: draft.mutationId.trim() || undefined,
    from: bounds.from,
    to: bounds.to,
  };
  if (scopeKind === "organization") {
    filter.scope = draft.scope;
    if (draft.scope !== "organization" && draft.projectId.trim()) {
      filter.projectId = draft.projectId.trim();
    }
  }
  return { filter };
}

export const AuditLogsView: React.FC<AuditLogsViewProps> = ({
  scopeKind,
  currentOrg,
  currentProject,
  projects = [],
  canManage,
  demo = false,
  service,
}) => {
  const consoleServices = useConsoleServices(demo);
  const activeService = useMemo<AuditLogService>(
    () => service ?? (demo ? consoleServices.auditLog : httpAuditLogService),
    [service, demo, consoleServices],
  );

  const target = useMemo<AuditLogTarget>(() => {
    if (scopeKind === "project") {
      return {
        kind: "project",
        organizationId: currentProject?.orgId || currentOrg?.id || "org-1",
        projectId: currentProject?.id || "project-airplm",
      };
    }
    return {
      kind: "organization",
      organizationId: currentOrg?.id || "org-1",
    };
  }, [scopeKind, currentOrg?.id, currentProject?.id, currentProject?.orgId]);

  const archivedProject =
    scopeKind === "project" && currentProject?.status === "archived";

  const projectNamesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of projects) {
      map.set(item.id, item.name);
    }
    if (currentProject?.id) {
      map.set(currentProject.id, currentProject.name);
    }
    return map;
  }, [projects, currentProject]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const listSeqRef = useRef(0);
  const listControllerRef = useRef<AbortController | null>(null);
  const exportControllerRef = useRef<AbortController | null>(null);

  const [draft, setDraft] = useState<FilterDraft>(EMPTY_DRAFT);
  const [appliedDraft, setAppliedDraft] = useState<FilterDraft>(EMPTY_DRAFT);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(canManage);
  const [listError, setListError] = useState<ViewError | null>(null);
  const [filterValidationError, setFilterValidationError] = useState("");

  const [exportingFormat, setExportingFormat] =
    useState<AuditLogExportFormat | null>(null);
  const [exportError, setExportError] = useState("");
  const [exportLimitExceeded, setExportLimitExceeded] = useState(false);
  const [exportNotice, setExportNotice] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [restricted, setRestricted] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<AuditLogEntry | null>(
    null,
  );

  const restrict = useCallback(() => {
    listControllerRef.current?.abort();
    exportControllerRef.current?.abort();
    setRestricted(true);
    setEntries([]);
    setTotal(null);
    setNextCursor(null);
    setListError(null);
    setLoading(false);
    setSelectedEntry(null);
    setExportError("");
    setExportNotice("");
  }, []);

  const fetchPage = useCallback(
    async (nextFilterDraft: FilterDraft, cursor: string | null) => {
      if (!canManage) return;
      const built = buildFilterFromDraft(scopeKind, nextFilterDraft);
      if (built.error || !built.filter) {
        setFilterValidationError(built.error ?? "筛选参数无效。");
        return;
      }
      setFilterValidationError("");
      listControllerRef.current?.abort();
      const controller = new AbortController();
      listControllerRef.current = controller;
      const seq = ++listSeqRef.current;
      setLoading(true);
      setListError(null);
      try {
        const res = await activeService.list(
          target,
          { ...built.filter, cursor: cursor ?? undefined },
          controller.signal,
        );
        if (seq !== listSeqRef.current || controller.signal.aborted) return;
        setEntries(res.items);
        setNextCursor(res.nextCursor ?? null);
        setTotal(typeof res.total === "number" ? res.total : null);
      } catch (err) {
        if (seq !== listSeqRef.current || controller.signal.aborted) return;
        if (
          err instanceof AuditLogError &&
          [401, 403, 404].includes(err.status)
        ) {
          restrict();
          return;
        }
        setEntries([]);
        setNextCursor(null);
        if (err instanceof AuditLogError) {
          setListError({
            message: describeAuditLogProblem(
              err.status,
              err.code,
              err.problem?.errors?.[0]?.pointer,
            ),
            err,
          });
        } else {
          setListError(viewErrorFrom(err));
        }
      } finally {
        if (seq === listSeqRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [activeService, canManage, restrict, scopeKind, target],
  );

  useEffect(() => {
    if (!canManage) return;
    setRestricted(false);
    setDraft(EMPTY_DRAFT);
    setAppliedDraft(EMPTY_DRAFT);
    setCursors([null]);
    setPageIndex(0);
    setNextCursor(null);
    setSelectedEntry(null);
    setExportError("");
    setExportLimitExceeded(false);
    setExportNotice("");
    void fetchPage(EMPTY_DRAFT, null);
    if (typeof headingRef.current?.focus === "function") {
      headingRef.current.focus({ preventScroll: true });
    }
    return () => {
      listSeqRef.current += 1;
      listControllerRef.current?.abort();
      exportControllerRef.current?.abort();
    };
  }, [canManage, fetchPage]);

  const applyDraft = (nextDraft: FilterDraft) => {
    const built = buildFilterFromDraft(scopeKind, nextDraft);
    if (built.error) {
      setFilterValidationError(built.error);
      return;
    }
    setExportError("");
    setExportLimitExceeded(false);
    setAppliedDraft(nextDraft);
    setCursors([null]);
    setPageIndex(0);
    setNextCursor(null);
    void fetchPage(nextDraft, null);
  };

  const handleResetFilters = () => {
    const resetScope = scopeKind === "organization" ? draft.scope : "all";
    const nextDraft: FilterDraft = { ...EMPTY_DRAFT, scope: resetScope };
    setDraft(nextDraft);
    applyDraft(nextDraft);
  };

  const handleScopeChange = (nextScope: AuditLogScope) => {
    const nextDraft: FilterDraft = {
      ...draft,
      scope: nextScope,
      projectId: nextScope === "organization" ? "" : draft.projectId,
    };
    setDraft(nextDraft);
    applyDraft(nextDraft);
  };

  const handleNextPage = () => {
    if (!nextCursor) return;
    const nextCursors = [...cursors, nextCursor];
    const nextIndex = pageIndex + 1;
    setCursors(nextCursors);
    setPageIndex(nextIndex);
    void fetchPage(appliedDraft, nextCursors[nextIndex] ?? null);
  };

  const handlePrevPage = () => {
    if (pageIndex === 0) return;
    const prevIndex = pageIndex - 1;
    setPageIndex(prevIndex);
    void fetchPage(appliedDraft, cursors[prevIndex] ?? null);
  };

  const handleExport = async (format: AuditLogExportFormat) => {
    if (!canManage || exportingFormat) return;
    const built = buildFilterFromDraft(scopeKind, appliedDraft);
    if (built.error || !built.filter) {
      setExportError(built.error ?? "当前筛选条件无效，无法导出。");
      return;
    }
    exportControllerRef.current?.abort();
    const controller = new AbortController();
    exportControllerRef.current = controller;
    setExportingFormat(format);
    setExportError("");
    setExportLimitExceeded(false);
    setExportNotice("");
    try {
      const result = await activeService.exportLogs(
        target,
        built.filter,
        format,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      triggerBrowserDownload(result.blob, result.filename);
      const message = `已导出审计日志（${result.filename}），本次导出已记入审计账本。`;
      setExportNotice(message);
      setAnnouncement(message);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (
        err instanceof AuditLogError &&
        [401, 403, 404].includes(err.status)
      ) {
        restrict();
        return;
      }
      if (err instanceof AuditLogError) {
        setExportLimitExceeded(err.code === "AUDIT_EXPORT_LIMIT_EXCEEDED");
        setExportError(
          describeAuditLogProblem(
            err.status,
            err.code,
            err.problem?.errors?.[0]?.pointer,
          ),
        );
      } else {
        setExportError("导出失败，请检查网络连接后重试。");
      }
    } finally {
      if (!controller.signal.aborted) {
        setExportingFormat(null);
      }
    }
  };

  const hasActiveFilters = Boolean(
    (scopeKind === "organization" && appliedDraft.projectId.trim()) ||
    appliedDraft.fromDate.trim() ||
    appliedDraft.toDate.trim() ||
    appliedDraft.actorId.trim() ||
    appliedDraft.operation.trim() ||
    appliedDraft.targetKind.trim() ||
    appliedDraft.targetId.trim() ||
    appliedDraft.mutationId.trim() ||
    (scopeKind === "organization" && appliedDraft.scope !== "all"),
  );

  const scopeTabs: readonly ViewTabItem<AuditLogScope>[] = useMemo(
    () => [
      { id: "all", label: "全部账本", testId: "audit-scope-all" },
      {
        id: "organization",
        label: "仅组织级",
        testId: "audit-scope-organization",
      },
      { id: "project", label: "仅项目级", testId: "audit-scope-project" },
    ],
    [],
  );

  const columns: DataTableColumn<AuditLogEntry>[] = useMemo<
    DataTableColumn<AuditLogEntry>[]
  >(
    () => [
      {
        id: "occurredAt",
        header: "时间",
        cell: (entry) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
            {formatDateTime(entry.occurredAt)}
          </span>
        ),
      },
      ...(scopeKind === "organization"
        ? ([
            {
              id: "scope",
              header: "作用域",
              cell: (entry) => (
                <div className="min-w-0 space-y-0.5">
                  <StatusBadge
                    tone={entry.scope === "organization" ? "accent" : "info"}
                  >
                    {AUDIT_SCOPE_LABELS[entry.scope]}
                  </StatusBadge>
                  {entry.projectId && (
                    <p className="max-w-[160px] truncate text-[11px] text-muted-foreground">
                      {projectNamesById.get(entry.projectId) ?? entry.projectId}
                    </p>
                  )}
                </div>
              ),
            },
          ] satisfies DataTableColumn<AuditLogEntry>[])
        : []),
      {
        id: "actor",
        header: "操作者",
        cell: (entry) => (
          <div className="min-w-0 space-y-0.5">
            <p className="truncate text-[13px] font-medium text-foreground">
              {entry.actorDisplayName ?? "已移除成员"}
            </p>
            <CopyableId
              value={entry.actorId}
              label="操作者 ID"
              truncate={{ head: 8, tail: 4 }}
            />
          </div>
        ),
      },
      {
        id: "operation",
        header: "操作",
        cell: (entry) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
              {entry.operation}
            </code>
            {entry.change && (
              <StatusBadge tone="neutral">
                {AUDIT_CHANGE_LABELS[entry.change]}
              </StatusBadge>
            )}
          </div>
        ),
      },
      {
        id: "target",
        header: "目标对象",
        cell: (entry) => (
          <div className="min-w-0 space-y-0.5">
            <p className="font-mono text-xs text-foreground">
              {entry.targetKind ?? "—"}
            </p>
            {entry.targetId && (
              <CopyableId
                value={entry.targetId}
                label="目标 ID"
                truncate={{ head: 8, tail: 4 }}
              />
            )}
          </div>
        ),
      },
      {
        id: "mutationId",
        header: "追踪 ID",
        cell: (entry) => (
          <CopyableId
            value={entry.mutationId}
            label="追踪 ID"
            truncate={{ head: 10, tail: 4 }}
          />
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (entry) => (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid={`audit-detail-btn-${entry.id}`}
            onClick={() => setSelectedEntry(entry)}
          >
            查看详情
          </Button>
        ),
      },
    ],
    [projectNamesById, scopeKind],
  );

  if (!canManage || restricted) {
    return (
      <AsyncState
        state="unauthorized"
        variant="page"
        unauthorizedKind="forbidden"
        description="审计日志仅对组织管理员或项目管理员开放；当前账号无权查看，此页面不会请求或泄露任何审计元数据。"
      />
    );
  }

  return (
    <>
      <ListPage
        data-testid="audit-logs-page"
        header={{
          title: "审计日志",
          headingRef,
          description:
            scopeKind === "organization"
              ? "检索组织与名下全部项目的不可变变更记录，并支持合规 CSV / JSON 导出。"
              : "检索本项目的不可变变更记录，并支持合规 CSV / JSON 导出。",
          meta: (
            <StatusBadge tone={archivedProject ? "warning" : "accent"}>
              {archivedProject
                ? "已归档 · 只读可导出"
                : scopeKind === "organization"
                  ? "组织管理员"
                  : "项目管理员"}
            </StatusBadge>
          ),
          actions: (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loading}
                onClick={() =>
                  void fetchPage(appliedDraft, cursors[pageIndex] ?? null)
                }
              >
                <ConsoleIcon name="refresh" size={14} />
                刷新
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="audit-export-csv"
                disabled={loading || exportingFormat !== null}
                onClick={() => void handleExport("csv")}
              >
                <ConsoleIcon name="download" size={14} />
                {exportingFormat === "csv" ? "导出中…" : "导出 CSV"}
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="audit-export-json"
                disabled={loading || exportingFormat !== null}
                onClick={() => void handleExport("json")}
              >
                <ConsoleIcon name="download" size={14} />
                {exportingFormat === "json" ? "导出中…" : "导出 JSON"}
              </Button>
            </>
          ),
        }}
        viewTabs={
          scopeKind === "organization"
            ? {
                ariaLabel: "审计账本作用域",
                items: scopeTabs,
                activeView: appliedDraft.scope,
                onChange: handleScopeChange,
              }
            : undefined
        }
        summaryBar={{
          ariaLabel: "审计日志摘要",
          items: [
            {
              id: "total",
              label: "匹配记录",
              value: loading ? "加载中…" : total !== null ? `${total} 条` : "—",
              tone: "accent",
              emphasis: true,
            },
            {
              id: "page",
              label: "当前页",
              value: `第 ${pageIndex + 1} 页（${entries.length} 条）`,
              tone: "neutral",
            },
            {
              id: "export-ceiling",
              label: "同步导出上限",
              value: "10,000 条",
              tone: "info",
            },
          ],
          hint: "无状态 Keyset 分页；单次同步导出上限 10,000 条，绝不静默截断。",
        }}
        banners={
          <>
            {archivedProject && (
              <Alert variant="warning" role="status">
                <ConsoleIcon name="archive" size={16} />
                <AlertDescription>
                  项目已归档：内容写操作已冻结，历史审计记录仍可只读检索与导出留存。
                </AlertDescription>
              </Alert>
            )}
            <Alert variant="info" role="status">
              <ConsoleIcon name="info" size={16} />
              <AlertDescription className="text-xs leading-5">
                {AUDIT_COVERAGE_NOTICE}
              </AlertDescription>
            </Alert>
            {exportNotice && (
              <Alert variant="success" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription>{exportNotice}</AlertDescription>
              </Alert>
            )}
            {exportError && (
              <Alert
                variant="destructive"
                role="alert"
                data-testid={
                  exportLimitExceeded
                    ? "audit-export-limit-alert"
                    : "audit-export-error-alert"
                }
              >
                <ConsoleIcon name="error" size={16} />
                <AlertTitle>
                  {exportLimitExceeded ? "导出记录数超限（422）" : "导出失败"}
                </AlertTitle>
                <AlertDescription>{exportError}</AlertDescription>
              </Alert>
            )}
            {filterValidationError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{filterValidationError}</AlertDescription>
              </Alert>
            )}
          </>
        }
      >
        <Section
          title="多维筛选"
          description="按时间范围、操作类型、操作者、目标对象或追踪 ID 精确检索；筛选变更将回到第 1 页。"
          actions={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setShowAdvanced((prev) => !prev)}
            >
              <ConsoleIcon
                name={showAdvanced ? "expand_less" : "expand_more"}
                size={14}
              />
              {showAdvanced ? "收起高级条件" : "更多筛选条件"}
            </Button>
          }
        >
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              applyDraft(draft);
            }}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1">
                <Label htmlFor="audit-from-date" className="text-xs">
                  开始日期（含）
                </Label>
                <DatePicker
                  id="audit-from-date"
                  size="sm"
                  value={draft.fromDate}
                  placeholder="选择开始日期"
                  onChange={(value) =>
                    setDraft((prev) => ({ ...prev, fromDate: value }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="audit-to-date" className="text-xs">
                  结束日期（含）
                </Label>
                <DatePicker
                  id="audit-to-date"
                  size="sm"
                  value={draft.toDate}
                  placeholder="选择结束日期"
                  onChange={(value) =>
                    setDraft((prev) => ({ ...prev, toDate: value }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="audit-operation" className="text-xs">
                  操作类型（operation）
                </Label>
                <Input
                  id="audit-operation"
                  size="sm"
                  value={draft.operation}
                  placeholder="例如 revision-approve"
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      operation: event.target.value,
                    }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="audit-target-kind" className="text-xs">
                  目标类型（targetKind）
                </Label>
                <Input
                  id="audit-target-kind"
                  size="sm"
                  value={draft.targetKind}
                  placeholder="例如 document / site"
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      targetKind: event.target.value,
                    }))
                  }
                />
              </div>
            </div>

            {showAdvanced && (
              <div className="grid grid-cols-1 gap-3 border-t border-border/60 pt-3 sm:grid-cols-2 lg:grid-cols-4">
                {scopeKind === "organization" &&
                  draft.scope !== "organization" && (
                    <div className="space-y-1">
                      <Label htmlFor="audit-project-id" className="text-xs">
                        所属项目（projectId）
                      </Label>
                      {projects.length > 0 ? (
                        <SelectControl
                          id="audit-project-id"
                          size="sm"
                          value={draft.projectId}
                          placeholder="全部项目"
                          options={[
                            { value: "", label: "全部项目" },
                            ...projects.map((project) => ({
                              value: project.id,
                              label: project.name,
                            })),
                          ]}
                          onChange={(value) =>
                            setDraft((prev) => ({
                              ...prev,
                              projectId: value,
                            }))
                          }
                        />
                      ) : (
                        <Input
                          id="audit-project-id"
                          size="sm"
                          value={draft.projectId}
                          placeholder="prj_...（可选）"
                          onChange={(event) =>
                            setDraft((prev) => ({
                              ...prev,
                              projectId: event.target.value,
                            }))
                          }
                        />
                      )}
                    </div>
                  )}
                <div className="space-y-1">
                  <Label htmlFor="audit-actor-id" className="text-xs">
                    操作者 ID（actorId）
                  </Label>
                  <Input
                    id="audit-actor-id"
                    size="sm"
                    value={draft.actorId}
                    placeholder="usr_..."
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        actorId: event.target.value,
                      }))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="audit-target-id" className="text-xs">
                    目标 ID（targetId）
                  </Label>
                  <Input
                    id="audit-target-id"
                    size="sm"
                    value={draft.targetId}
                    placeholder="目标实体 ID"
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        targetId: event.target.value,
                      }))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="audit-mutation-id" className="text-xs">
                    追踪 ID（mutationId）
                  </Label>
                  <Input
                    id="audit-mutation-id"
                    size="sm"
                    value={draft.mutationId}
                    placeholder="mut_..."
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        mutationId: event.target.value,
                      }))
                    }
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" disabled={loading}>
                  <ConsoleIcon name="search" size={14} />
                  应用筛选
                </Button>
                {hasActiveFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={handleResetFilters}
                  >
                    重置筛选
                  </Button>
                )}
              </div>
              {projects.length > 0 && scopeKind === "organization" && (
                <span className="text-[11px] text-muted-foreground">
                  当前组织共 {projects.length} 个项目可按 ID 过滤
                </span>
              )}
            </div>
          </form>
        </Section>

        <Section
          title="审计记录列表"
          description="按发生时间倒序排列，点击任意行「查看详情」打开安全元数据抽屉。"
          variant="flush"
        >
          <DataTable
            ariaLabel="审计日志列表"
            columns={columns}
            rows={entries}
            getRowKey={(entry) => entry.id}
            minWidthClassName="min-w-[960px]"
            loading={loading}
            loadingLabel="正在加载审计日志…"
            error={listError}
            onRetry={() =>
              void fetchPage(appliedDraft, cursors[pageIndex] ?? null)
            }
            filtered={hasActiveFilters}
            emptyTitle="暂无审计记录"
            emptyDescription="产生组织或项目变更操作后，不可变审计记录将按时间倒序呈现。"
            noResultsTitle="没有匹配的审计记录"
            noResultsDescription="请放宽时间窗口或调整筛选条件后重新查询。"
            onResetFilters={handleResetFilters}
            pagination={{
              itemCount: entries.length,
              total,
              pageNumber: pageIndex + 1,
              pageSize: AUDIT_PAGE_SIZE,
              onPrev: pageIndex > 0 ? handlePrevPage : undefined,
              onNext: nextCursor ? handleNextPage : undefined,
              prevDisabled: pageIndex === 0,
              nextDisabled: !nextCursor,
              loading,
            }}
          />
        </Section>
      </ListPage>

      <aside className="sr-only" aria-live="polite">
        {announcement}
      </aside>

      <AuditLogDetailDrawer
        entry={selectedEntry}
        projectNamesById={projectNamesById}
        onClose={() => setSelectedEntry(null)}
      />
    </>
  );
};
