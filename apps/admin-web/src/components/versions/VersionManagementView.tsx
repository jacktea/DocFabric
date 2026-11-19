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
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@docfabric/ui";
import type { Project } from "../../types.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import type {
  CoreProject,
  CoreProjectVersion,
  ProjectAdminService,
  VersionStatus,
} from "../../services/projectAdminService.ts";
import {
  FixtureProjectAdminService,
  HttpProjectAdminService,
  nextVersionStatuses,
  VERSION_KEY_PATTERN,
  versionStatusLabel,
} from "../../services/projectAdminService.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  AsyncState,
  CopyableId,
  DataTable,
  FilterToolbar,
  FormActions,
  FormField,
  ListPage,
  Section,
  StatusBadge,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";

const STATUS_TONE: Record<VersionStatus, StatusTone> = {
  active: "success",
  maintenance: "warning",
  archived: "neutral",
};

export interface VersionManagementViewProps {
  currentProject: Project;
  service?: ProjectAdminService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
  /** Server cursor page limit (defaults to 20). */
  pageSize?: number;
  /** Embedded showcase mode prevents duplicate `<main>` landmarks. */
  embedded?: boolean;
}

/**
 * Product version registry view built on `ListPage`, `FilterToolbar`, `Section`,
 * `DataTable`, `PaginationBar`, `StatusBadge`, `AsyncState`, `FormField`,
 * `FormActions`, `@docfabric/ui` `Sheet`, and `Dialog`.
 *
 * Preserves per-Project unique key validation, one-way status transitions,
 * strong `If-Match` concurrency checks, and the rule that switching the default
 * product version only affects future new documents/FAQ/sites.
 */
export const VersionManagementView: React.FC<VersionManagementViewProps> = ({
  currentProject,
  service,
  demo = false,
  pageSize = 20,
  embedded = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      service ??
      (demoMode
        ? new FixtureProjectAdminService()
        : new HttpProjectAdminService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [service, demoMode],
  );
  const [admin, setAdmin] = useState<ProjectAdminService>(baseService);
  useEffect(() => setAdmin(baseService), [baseService]);

  const [project, setProject] = useState<CoreProject | null>(null);
  const [projectEtag, setProjectEtag] = useState("");
  const [versions, setVersions] = useState<CoreProjectVersion[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | VersionStatus>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<TaggedVersion | null>(null);
  const [detailTarget, setDetailTarget] = useState<CoreProjectVersion | null>(
    null,
  );
  const [feedback, setFeedback] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  const isArchivedProject = project?.lifecycle === "archived";
  const isAdmin = project?.authorization.role === "administrator";
  const writable = isAdmin && !isArchivedProject;
  const defaultId = project?.defaultProductVersionId ?? null;

  const isServerCursorPaginated = cursorStack.length > 0 || nextCursor !== null;
  const loadSeqRef = useRef(0);

  const load = useCallback(
    async (
      targetCursor: string | null = cursor,
      options: { preserveError?: boolean } = {},
    ) => {
      const requestSeq = ++loadSeqRef.current;
      setLoading(true);
      if (!options.preserveError) setError(null);
      try {
        const tagged = await admin.getProject(currentProject.id);
        if (requestSeq !== loadSeqRef.current) return;
        const list = await admin.listVersions(currentProject.id, {
          cursor: targetCursor,
          limit: pageSize,
        });
        if (requestSeq !== loadSeqRef.current) return;
        setProject(tagged.value);
        setProjectEtag(tagged.etag);
        setVersions(list.items);
        setNextCursor(list.nextCursor);
      } catch (err) {
        if (requestSeq !== loadSeqRef.current) return;
        setError(viewErrorFrom(err));
      } finally {
        if (requestSeq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [admin, currentProject.id, cursor, pageSize],
  );

  useEffect(() => {
    setProject(null);
    setVersions([]);
    setCursor(null);
    setCursorStack([]);
    setNextCursor(null);
    setSearchQuery("");
    setStatusFilter("");
    void load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin, currentProject.id, pageSize]);

  const flashFeedback = (message: string) => {
    setFeedback(message);
    window.setTimeout(
      () => setFeedback((cur) => (cur === message ? null : cur)),
      5000,
    );
  };

  const returnFocusRef = useRef<HTMLElement | null>(null);
  const restoreTriggerFocus = useCallback(() => {
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (!target || !target.isConnected) return;
    target.focus();
    window.setTimeout(() => {
      if (target.isConnected && document.activeElement !== target) {
        target.focus();
      }
    }, 0);
  }, []);

  const anyOverlayOpen = Boolean(createOpen || editTarget || detailTarget);
  const wasOverlayOpenRef = useRef(false);
  useEffect(() => {
    if (wasOverlayOpenRef.current && !anyOverlayOpen) {
      restoreTriggerFocus();
    }
    wasOverlayOpenRef.current = anyOverlayOpen;
  }, [anyOverlayOpen, restoreTriggerFocus]);

  /** 打开编辑前取当前版本表示：元数据 ETag 随每次成功写轮换。 */
  const openEditor = async (
    version: CoreProjectVersion,
    trigger?: HTMLElement | null,
  ) => {
    returnFocusRef.current =
      trigger ?? (document.activeElement as HTMLElement | null);
    setError(null);
    try {
      const tagged = await admin.getVersion(version.versionId);
      setEditTarget({ version: tagged.value, etag: tagged.etag });
    } catch (err) {
      setError(viewErrorFrom(err));
    }
  };

  const setDefault = async (version: CoreProjectVersion) => {
    if (!project) return;
    setRowBusy(version.versionId);
    setError(null);
    try {
      const tagged = await admin.updateProject(
        project.projectId,
        { defaultProductVersionId: version.versionId },
        projectEtag,
      );
      setProject(tagged.value);
      setProjectEtag(tagged.etag);
      flashFeedback(
        `默认产品版本已切换为 ${version.key}；仅影响后续新建文档/FAQ/站点的初始值，既有内容适用范围与来源规则不变。`,
      );
    } catch (err) {
      setError(viewErrorFrom(err));
      if ((err as { status?: number }).status === 412) {
        await load(cursor, { preserveError: true });
      }
    } finally {
      setRowBusy(null);
    }
  };

  const handleNextPage = () => {
    if (!nextCursor) return;
    setCursorStack((prev) => [...prev, cursor]);
    setCursor(nextCursor);
    void load(nextCursor);
  };

  const handlePrevPage = () => {
    if (cursorStack.length === 0) return;
    const prevCursor = cursorStack[cursorStack.length - 1] ?? null;
    setCursorStack((prev) => prev.slice(0, -1));
    setCursor(prevCursor);
    void load(prevCursor);
  };

  const governanceNote = isArchivedProject
    ? "项目已归档：版本注册表保持只读，新建/改名/状态推进/设为默认全部冻结。"
    : !isAdmin
      ? "版本治理（创建/改名/状态推进/设为默认）需要项目管理员权限；当前角色可查看完整注册表。"
      : null;

  // Only filter locally when the server confirmed this page is the complete registry.
  const hasFilters =
    !isServerCursorPaginated && Boolean(searchQuery.trim() || statusFilter);

  const visibleVersions = useMemo(() => {
    if (isServerCursorPaginated) return versions;
    const needle = searchQuery.trim().toLowerCase();
    return versions.filter((version) => {
      if (statusFilter && version.status !== statusFilter) return false;
      if (!needle) return true;
      return (
        version.key.toLowerCase().includes(needle) ||
        version.name.toLowerCase().includes(needle)
      );
    });
  }, [versions, isServerCursorPaginated, searchQuery, statusFilter]);

  const columns = useMemo<readonly DataTableColumn<CoreProjectVersion>[]>(
    () => [
      {
        id: "key",
        header: "版本标识",
        cell: (version) => (
          <span className="font-mono font-semibold text-foreground">
            {version.key}
          </span>
        ),
      },
      {
        id: "name",
        header: "显示名称",
        cell: (version) => (
          <span className="text-foreground">{version.name}</span>
        ),
      },
      {
        id: "status",
        header: "适用状态",
        cell: (version) => (
          <StatusBadge
            tone={STATUS_TONE[version.status]}
            dot={version.status !== "archived"}
          >
            {versionStatusLabel(version.status)}
          </StatusBadge>
        ),
      },
      {
        id: "default",
        header: "默认版本",
        cell: (version) =>
          version.versionId === defaultId ? (
            <StatusBadge tone="accent">★ 是</StatusBadge>
          ) : (
            <span className="text-muted-foreground">否</span>
          ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cellClassName: "whitespace-nowrap",
        cell: (version) => {
          const isDefault = version.versionId === defaultId;
          const frozen = version.status === "archived";
          if (frozen) {
            return (
              <div className="inline-flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={(event) => {
                    returnFocusRef.current = event.currentTarget;
                    setDetailTarget(version);
                  }}
                >
                  查看详情
                </Button>
                {isDefault && (
                  <span className="text-[11px] text-muted-foreground">
                    默认指针残留（先切换默认）
                  </span>
                )}
              </div>
            );
          }
          return (
            <div className="inline-flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={!writable}
                onClick={(event) =>
                  void openEditor(version, event.currentTarget)
                }
              >
                编辑
              </Button>
              {isDefault ? (
                <span className="px-1.5 text-xs text-muted-foreground">
                  已默认
                </span>
              ) : (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!writable || rowBusy === version.versionId}
                  loading={rowBusy === version.versionId}
                  onClick={() => void setDefault(version)}
                >
                  {rowBusy === version.versionId ? "切换中…" : "设为默认"}
                </Button>
              )}
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [defaultId, writable, rowBusy],
  );

  if (loading && !project) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载版本注册表"
      />
    );
  }

  if (error && !project) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法打开版本管理"
        primaryAction={{ label: "重试加载", onClick: () => void load(cursor) }}
        secondaryAction={{
          label: "重新登录",
          onClick: () => {
            window.location.hash = "#/login";
          },
        }}
      />
    );
  }

  const countLabel = isServerCursorPaginated
    ? `当前页 ${versions.length} 个版本`
    : `共 ${versions.length} 个版本`;

  return (
    <>
      <ListPage
        as={embedded ? "div" : "main"}
        header={{
          title: "产品版本管理",
          meta: <StatusBadge tone="neutral">{countLabel}</StatusBadge>,
          description: `管理 ${currentProject.name} 项目支持的产品版本元数据。产品版本仅作为内容适用性分类维度，独立于定义修订 (Revision) 与发布快照 (Publication)。`,
          actions: (
            <Button
              type="button"
              disabled={!writable}
              title={writable ? undefined : (governanceNote ?? undefined)}
              onClick={(event) => {
                returnFocusRef.current = event.currentTarget;
                setCreateOpen(true);
              }}
            >
              <ConsoleIcon name="add" size={16} />
              新建产品版本
            </Button>
          ),
        }}
        banners={
          <div className="space-y-3">
            {isArchivedProject && (
              <Alert variant="default" role="status">
                <ConsoleIcon name="archive" size={18} />
                <AlertTitle>当前项目已归档（只读状态）</AlertTitle>
                <AlertDescription>
                  版本注册表与项目设置已被冻结：新建、编辑、状态推进与新发布构建全部拒绝。既有
                  Revision、Publication 与线上站点保留可读。
                </AlertDescription>
              </Alert>
            )}
            {!isArchivedProject && governanceNote && (
              <Alert variant="info" role="status">
                <ConsoleIcon name="lock" size={16} />
                <AlertDescription>{governanceNote}</AlertDescription>
              </Alert>
            )}
            {error && (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{error.message}</AlertDescription>
              </Alert>
            )}
            {feedback && (
              <Alert variant="success" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription>{feedback}</AlertDescription>
              </Alert>
            )}
          </div>
        }
        toolbar={
          versions.length > 0 ? (
            <FilterToolbar
              searchValue={isServerCursorPaginated ? "" : searchQuery}
              onSearchChange={setSearchQuery}
              searchPlaceholder="筛选版本标识或显示名称…"
              searchAriaLabel="筛选版本"
              disabled={isServerCursorPaginated}
              filters={[
                {
                  id: "version-status-filter",
                  label: "按适用状态筛选",
                  value: isServerCursorPaginated ? "" : statusFilter,
                  onChange: (value) =>
                    setStatusFilter(value as "" | VersionStatus),
                  options: [
                    { value: "", label: "全部状态" },
                    { value: "active", label: "活跃支持" },
                    { value: "maintenance", label: "维护中" },
                    { value: "archived", label: "已归档" },
                  ],
                },
              ]}
              hasActiveFilters={hasFilters}
              onReset={() => {
                setSearchQuery("");
                setStatusFilter("");
              }}
              trailing="按 versionId 稳定顺序展示"
              notice={
                isServerCursorPaginated
                  ? `当前处于服务端游标分页模式（每页 ${pageSize} 条）：接口仅返回当前游标切片，不执行跨页客户端筛选或排序。`
                  : undefined
              }
            />
          ) : undefined
        }
        footer={
          <Section title="架构与语义约定" headingLevel="h3" variant="muted">
            <ol className="list-inside list-decimal space-y-1 text-xs leading-relaxed text-secondary-foreground">
              <li>
                <strong>默认版本仅影响未来</strong>
                ：新建文档与 FAQ
                的初始默认适用值。绝不级联篡改已有历史内容的版本适用范围。
              </li>
              <li>
                <strong>产品版本为元数据标签</strong>
                ：属于元数据分类，绝非 Git
                分支或继承模型，无版本继承或合并机制。
              </li>
              <li>
                <strong>站点发布按需过滤</strong>
                ：站点发布 (Publication) 按需过滤勾选对应的产品版本，互不冲突。
              </li>
            </ol>
          </Section>
        }
      >
        <Section
          title={`产品版本列表（${countLabel}）`}
          variant="flush"
          actions={
            <span className="text-[11px] text-muted-foreground">
              引用概况按需在文档/FAQ/站点消费模块解析；注册表不提供计数
            </span>
          }
        >
          <DataTable
            ariaLabel="产品版本表格"
            columns={columns}
            rows={visibleVersions}
            getRowKey={(version) => version.versionId}
            loading={loading}
            loadingLabel="正在刷新版本列表…"
            filtered={hasFilters}
            emptyTitle="尚无产品版本"
            emptyDescription="新建第一个版本后，新建文档/FAQ 即可选择适用范围"
            noResultsTitle="未找到匹配的产品版本"
            noResultsDescription="请调整搜索关键字或状态筛选条件后重试。"
            onResetFilters={() => {
              setSearchQuery("");
              setStatusFilter("");
            }}
            pagination={
              versions.length > 0
                ? {
                    itemCount: visibleVersions.length,
                    total: isServerCursorPaginated
                      ? null
                      : visibleVersions.length,
                    pageNumber: cursorStack.length + 1,
                    pageSize,
                    maskedTotalHint: isServerCursorPaginated
                      ? "服务端游标分页"
                      : undefined,
                    loading,
                    onPrev: handlePrevPage,
                    onNext: handleNextPage,
                    prevDisabled: cursorStack.length === 0,
                    nextDisabled: nextCursor === null,
                  }
                : null
            }
          />
        </Section>
      </ListPage>

      {createOpen && (
        <CreateVersionDrawer
          onClose={() => setCreateOpen(false)}
          onCreate={async (input, idempotencyKey) => {
            const created = await admin.createVersion(
              currentProject.id,
              input,
              idempotencyKey,
            );
            setCreateOpen(false);
            flashFeedback(
              `产品版本 ${created.key} 已创建并进入 活跃支持 状态。`,
            );
            await load(cursor);
          }}
        />
      )}

      {editTarget && (
        <EditVersionDialog
          tagged={editTarget}
          isDefault={editTarget.version.versionId === defaultId}
          onClose={() => setEditTarget(null)}
          onSave={async (input, etag) => {
            const tagged = await admin.updateVersion(
              editTarget.version.versionId,
              input,
              etag,
            );
            setEditTarget(null);
            flashFeedback(
              tagged.value.status === "archived"
                ? `${tagged.value.key} 已归档：冻结终态，读取与既有引用保持有效。`
                : `${tagged.value.key} 已更新。`,
            );
            await load(cursor);
          }}
          onStale={async () => {
            // 412：并发已修改。取最新表示重建编辑基准并保留当前未保存输入。
            const tagged = await admin.getVersion(editTarget.version.versionId);
            setEditTarget({ version: tagged.value, etag: tagged.etag });
          }}
        />
      )}

      {detailTarget && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDetailTarget(null);
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            aria-label={`版本详情 · ${detailTarget.key}`}
          >
            <DialogHeader>
              <DialogTitle>版本详情 · {detailTarget.key}</DialogTitle>
              <DialogDescription>
                只读查看已归档产品版本元数据与唯一标识。
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <dl className="grid grid-cols-[96px_1fr] gap-y-2.5 text-[13px]">
                <dt className="text-muted-foreground">版本标识</dt>
                <dd className="font-mono font-semibold text-foreground">
                  {detailTarget.key}
                </dd>
                <dt className="text-muted-foreground">显示名称</dt>
                <dd className="text-foreground">{detailTarget.name}</dd>
                <dt className="text-muted-foreground">适用状态</dt>
                <dd>
                  <StatusBadge tone={STATUS_TONE[detailTarget.status]}>
                    {versionStatusLabel(detailTarget.status)}
                  </StatusBadge>
                </dd>
                <dt className="text-muted-foreground">versionId</dt>
                <dd>
                  <CopyableId
                    value={detailTarget.versionId}
                    label="versionId"
                  />
                </dd>
              </dl>
              <Alert variant="default">
                <ConsoleIcon name="archive" size={16} />
                <AlertDescription>
                  已归档为<strong>冻结终态</strong>
                  ：一切写操作（含改名与状态回退）被拒绝，读取与既有内容引用保持有效；恢复不在产品范围内。
                </AlertDescription>
              </Alert>
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => setDetailTarget(null)}
              >
                关闭
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
};

interface TaggedVersion {
  version: CoreProjectVersion;
  etag: string;
}

/** 新建产品版本右侧抽屉（基于 `@docfabric/ui` `Sheet`；key 创建后不可变）。 */
function CreateVersionDrawer({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (
    input: { key: string; name: string },
    idempotencyKey: string,
  ) => Promise<void>;
}) {
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idemKeyRef = useRef<string>(crypto.randomUUID());

  const keyValid = VERSION_KEY_PATTERN.test(key);
  const keyError =
    key && !keyValid
      ? "形状要求：1-64 位，字母或数字开头，仅含字母、数字与 . _ -"
      : undefined;
  const canSubmit = keyValid && name.trim().length > 0 && !submitting;

  const updateKey = (next: string) => {
    setKey(next);
    setError(null);
    idemKeyRef.current = crypto.randomUUID();
  };

  const updateName = (next: string) => {
    setName(next);
    setError(null);
    idemKeyRef.current = crypto.randomUUID();
  };

  const doCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await onCreate(
        { key: key.trim(), name: name.trim() },
        idemKeyRef.current,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <SheetContent
        side="right"
        aria-label="新建产品版本"
        className="w-[420px] max-w-[90vw] gap-0 p-0 sm:max-w-[420px]"
      >
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle className="flex items-center gap-2">
            <ConsoleIcon
              name="deployed_code"
              size={18}
              className="text-primary"
            />
            新建产品版本
          </SheetTitle>
          <SheetDescription>
            版本标识同项目唯一，创建后不可变；跨项目允许同名。
          </SheetDescription>
        </SheetHeader>

        <form
          onSubmit={(event) => void doCreate(event)}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {error && (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <FormField
              id="version-key-input"
              label="版本标识 (Identifier)"
              required
              description="版本标识支持创建前自定义编辑，创建后将作为元数据键一键锁定（同项目唯一、不可变）。"
              error={keyError}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  autoFocus
                  className="font-mono"
                  value={key}
                  onChange={(e) => updateKey(e.target.value)}
                  placeholder="例如 v3.1"
                />
              )}
            </FormField>

            <FormField
              id="version-name-input"
              label="显示名称 (Display Name)"
              required
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  value={name}
                  onChange={(e) => updateName(e.target.value)}
                  placeholder="例如 AirPLM 3.1 智造协同版"
                />
              )}
            </FormField>

            <Alert variant="default" role="status">
              <ConsoleIcon name="layers" size={16} />
              <AlertDescription className="text-xs">
                新版本固定进入<strong> 活跃支持 </strong>
                状态；不存在初始状态、发布站点关联或“设为默认”输入。需要设为默认时，在列表中对该版本执行
                “设为默认”。
              </AlertDescription>
            </Alert>

            <Alert variant="info" role="status">
              <ConsoleIcon name="info" size={16} />
              <AlertDescription className="text-xs">
                产品版本为独立分类元数据标签，并非 Git
                分支或继承模型，不引发自动合并或代码级冲突。
              </AlertDescription>
            </Alert>
          </div>

          <SheetFooter className="border-t border-border px-5 py-4">
            <FormActions
              borderless
              saving={submitting}
              cancelLabel="取消"
              submitLabel={submitting ? "创建中…" : "确认创建"}
              submitDisabled={!canSubmit}
              onCancel={onClose}
            />
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** 改名 + 单向状态推进（基于 `@docfabric/ui` `Dialog` 与 `Select`；强 If-Match）。 */
function EditVersionDialog({
  tagged,
  isDefault,
  onClose,
  onSave,
  onStale,
}: {
  tagged: TaggedVersion;
  isDefault: boolean;
  onClose: () => void;
  onSave: (
    input: { name?: string; status?: VersionStatus },
    etag: string,
  ) => Promise<void>;
  onStale: () => Promise<void>;
}) {
  const version = tagged.version;
  const [name, setName] = useState(version.name);
  const [statusTarget, setStatusTarget] = useState<VersionStatus | "keep">(
    "keep",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleReloaded, setStaleReloaded] = useState(false);

  const targets = nextVersionStatuses(version.status);
  const trimmedName = name.trim();
  const dirty = trimmedName !== version.name || statusTarget !== "keep";
  const nameInvalid =
    trimmedName.length === 0 ? "显示名称不能为空。" : undefined;
  const archivingDefault = statusTarget === "archived" && isDefault;
  const archiveError = archivingDefault
    ? "该版本是当前默认版本：先在项目设置中清除或切换默认，再归档。"
    : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirty || submitting || nameInvalid || archivingDefault) return;
    setSubmitting(true);
    setError(null);
    const input: { name?: string; status?: VersionStatus } = {};
    if (trimmedName !== version.name) input.name = trimmedName;
    if (statusTarget !== "keep") input.status = statusTarget;
    try {
      await onSave(input, tagged.etag);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(err instanceof Error ? err.message : String(err));
      if (status === 412) {
        // 并发已修改：加载最新表示作为新基准，保留当前用户输入以便核对后重试。
        setStaleReloaded(true);
        await onStale();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogContent
        layout="panel"
        size="md"
        showCloseButton={!submitting}
        aria-label={`编辑版本 · ${version.key}`}
      >
        <DialogHeader>
          <DialogTitle>编辑版本 · {version.key}</DialogTitle>
          <DialogDescription>
            修改显示名称或单向推进支持状态；版本标识创建后不可变。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => void submit(e)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          noValidate
        >
          <DialogBody>
            {error && (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {staleReloaded && (
              <Alert variant="warning" role="status">
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="text-xs">
                  {version.status === "archived"
                    ? `该版本已在服务端归档为冻结终态（${version.name}），后续写操作将被拒绝。`
                    : `服务端最新基准：${version.name}（${versionStatusLabel(version.status)}）。当前本地输入已保留，可核对后重新保存或取消。`}
                </AlertDescription>
              </Alert>
            )}

            <FormField
              id="edit-version-key"
              label="版本标识"
              description="key 创建后不可变；“改标识”只能新建版本（既有适用性引用其精确身份）。"
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  disabled
                  className="font-mono"
                  value={version.key}
                />
              )}
            </FormField>

            <FormField
              id="edit-version-name"
              label="显示名称"
              required
              error={nameInvalid}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </FormField>

            <FormField
              id="edit-version-status"
              label="状态推进（单向）"
              description="仅允许 活跃支持→维护中→已归档（或直接归档）；逆向流转与恢复不被支持。"
              error={archiveError}
            >
              {(controlProps) => (
                <Select
                  value={statusTarget}
                  onValueChange={(val) =>
                    setStatusTarget(val as VersionStatus | "keep")
                  }
                >
                  <SelectTrigger
                    id={controlProps.id}
                    aria-label="状态推进（单向）"
                    aria-invalid={controlProps["aria-invalid"]}
                    aria-describedby={controlProps["aria-describedby"]}
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="keep">
                      保持 {versionStatusLabel(version.status)}
                    </SelectItem>
                    {targets.map((t) => (
                      <SelectItem key={t} value={t}>
                        推进到 {versionStatusLabel(t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
          </DialogBody>

          <DialogFooter>
            <FormActions
              borderless
              className="w-full"
              saving={submitting}
              cancelLabel="取消"
              submitLabel={submitting ? "保存中…" : "保存修改"}
              submitDisabled={
                !dirty || submitting || Boolean(nameInvalid) || archivingDefault
              }
              onCancel={onClose}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
