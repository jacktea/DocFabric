import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@docfabric/ui";
import type { Tagged } from "../../services/editorService.ts";
import { DEFAULT_API_BASE_URL } from "../../services/http.ts";
import {
  HttpSiteDistributionService,
  MAX_REDIRECT_NOTE_LENGTH,
  MAX_SITE_REDIRECTS_PER_SITE,
  SITE_REDIRECT_STATUS_CODES,
  SiteDistributionError,
  formatCloudflareRedirects,
  formatNginxRedirects,
  normalizeMountPrefix,
  normalizeRedirectSourcePath,
  normalizeRedirectTargetPath,
  redirectFieldErrorsFromProblem,
  validateRedirectDraft,
  type SiteDistributionService,
  type SiteRedirect,
  type SiteRedirectDraft,
  type SiteRedirectFieldErrors,
  type SiteRedirectList,
  type SiteRedirectStatusCode,
} from "../../services/siteDistributionService.ts";
import type { Site } from "../../services/siteService.ts";
import { randomId } from "../../utils/randomId.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  ConfirmAction,
  DataTable,
  FilterToolbar,
  FormField,
  ModalDialog,
  Section,
  StatusBadge,
  copyTextToClipboard,
  type DataTableColumn,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { demoServices } from "../../services/demoServices.ts";

export interface SiteRedirectsSectionProps {
  site: Tagged<Site>;
  canWrite: boolean;
  frozen: boolean;
  service?: SiteDistributionService;
  demo?: boolean;
}

const PAGE_SIZE = 50;

const EMPTY_REDIRECT_DRAFT: SiteRedirectDraft = {
  sourcePath: "",
  targetPath: "",
  statusCode: 301,
  note: "",
};

const STATUS_CODE_OPTIONS = SITE_REDIRECT_STATUS_CODES.map((code) => ({
  value: String(code),
  label:
    code === 301
      ? "301 — 永久重定向（推荐，SEO 权重传递）"
      : code === 302
        ? "302 — 临时重定向"
        : code === 307
          ? "307 — 临时重定向（保留请求方法）"
          : "308 — 永久重定向（保留请求方法）",
}));

// DataTable 的行级 memo 比较 getRowProps 引用，不能在渲染里内联新建。
const redirectRowProps = (row: SiteRedirectList["items"][number]) => ({
  "data-testid": `redirect-row-${row.redirectId}`,
});

function statusCodeTone(
  code: SiteRedirectStatusCode,
): "accent" | "info" | "neutral" {
  if (code === 301 || code === 308) return "accent";
  return "info";
}

export function SiteRedirectsSection({
  site,
  canWrite,
  frozen,
  service,
  demo = false,
}: SiteRedirectsSectionProps) {
  const siteId = site.value.siteId;
  const writable = canWrite && !frozen;
  const effectiveService = useMemo(
    () =>
      service ??
      (demo
        ? demoServices().siteDistribution({ siteId })
        : new HttpSiteDistributionService(DEFAULT_API_BASE_URL)),
    [service, demo, siteId],
  );

  const [list, setList] = useState<SiteRedirectList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([
    undefined,
  ]);
  const [pageIndex, setPageIndex] = useState(0);
  const seq = useRef(0);
  const loadController = useRef<AbortController | null>(null);

  const addButtonRef = useRef<HTMLButtonElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const editButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const deleteButtonRefs = useRef(new Map<string, HTMLButtonElement>());

  const [formOpen, setFormOpen] = useState(false);
  const [editingTarget, setEditingTarget] = useState<SiteRedirect | null>(null);
  const [draft, setDraft] = useState<SiteRedirectDraft>(EMPTY_REDIRECT_DRAFT);
  const [fieldErrors, setFieldErrors] = useState<SiteRedirectFieldErrors>({});
  const [formError, setFormError] = useState("");
  const [formConflict, setFormConflict] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const createKeyRef = useRef(randomId());

  const [deleteTarget, setDeleteTarget] = useState<SiteRedirect | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState("");
  const [exportItems, setExportItems] = useState<SiteRedirect[]>([]);
  const [exportTab, setExportTab] = useState<"cloudflare" | "nginx">(
    "cloudflare",
  );
  const [copiedFormat, setCopiedFormat] = useState<string | null>(null);
  const [copyAnnouncement, setCopyAnnouncement] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const currentCursor = cursorStack[pageIndex];

  const load = useCallback(
    async (opts?: { q?: string; cursor?: string }) => {
      const n = ++seq.current;
      const controller = new AbortController();
      loadController.current?.abort();
      loadController.current = controller;
      setLoading(true);
      setError("");
      try {
        const res = await effectiveService.listSiteRedirects(siteId, {
          q: opts?.q ?? appliedQuery,
          cursor: opts?.cursor ?? currentCursor,
          limit: PAGE_SIZE,
          signal: controller.signal,
        });
        if (n !== seq.current || controller.signal.aborted) return;
        setList(res);
      } catch (err) {
        if (n === seq.current && !controller.signal.aborted) {
          setError(
            err instanceof SiteDistributionError
              ? err.message
              : viewErrorFrom(err).message,
          );
        }
      } finally {
        if (n === seq.current) setLoading(false);
      }
    },
    [appliedQuery, currentCursor, effectiveService, siteId],
  );

  useEffect(() => {
    setSearch("");
    setAppliedQuery("");
    setCursorStack([undefined]);
    setPageIndex(0);
  }, [siteId]);

  useEffect(() => {
    void load();
    return () => {
      seq.current++;
      loadController.current?.abort();
    };
  }, [load]);

  const applySearch = (nextQuery: string) => {
    setCursorStack([undefined]);
    setPageIndex(0);
    setAppliedQuery(nextQuery.trim());
  };

  const openCreateModal = () => {
    setEditingTarget(null);
    setDraft(EMPTY_REDIRECT_DRAFT);
    setFieldErrors({});
    setFormError("");
    setFormConflict(false);
    createKeyRef.current = randomId();
    setFormOpen(true);
  };

  const openEditModal = (item: SiteRedirect) => {
    setEditingTarget(item);
    setDraft({
      sourcePath: item.sourcePath,
      targetPath: item.targetPath,
      statusCode: item.statusCode,
      note: item.note,
    });
    setFieldErrors({});
    setFormError("");
    setFormConflict(false);
    setFormOpen(true);
  };

  const closeFormModal = () => {
    if (formBusy) return;
    setFormOpen(false);
    setEditingTarget(null);
    setFieldErrors({});
    setFormError("");
    setFormConflict(false);
  };

  const updateDraftField = <K extends keyof SiteRedirectDraft>(
    key: K,
    value: SiteRedirectDraft[K],
  ) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => ({ ...prev, [key]: undefined }));
    setFormError("");
    setFormConflict(false);
    if (!editingTarget) {
      createKeyRef.current = randomId();
    }
  };

  const submitForm = async () => {
    if (!writable || formBusy) return;
    const localErrors = validateRedirectDraft(draft);
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      return;
    }
    const normalizedSrc = normalizeRedirectSourcePath(draft.sourcePath);
    const normalizedTgt = normalizeRedirectTargetPath(draft.targetPath);
    if (!normalizedSrc.ok || !normalizedTgt.ok) return;

    setFormBusy(true);
    setFormError("");
    setFormConflict(false);
    setMessage("");
    try {
      if (editingTarget) {
        await effectiveService.updateSiteRedirect(
          siteId,
          editingTarget.redirectId,
          {
            sourcePath: normalizedSrc.value,
            targetPath: normalizedTgt.value,
            statusCode: draft.statusCode,
            note: draft.note.trim(),
          },
          editingTarget.etag,
        );
        setMessage(
          `已更新重定向规则：${normalizedSrc.value} → ${normalizedTgt.value}`,
        );
      } else {
        await effectiveService.createSiteRedirect(
          siteId,
          {
            sourcePath: normalizedSrc.value,
            targetPath: normalizedTgt.value,
            statusCode: draft.statusCode,
            note: draft.note.trim(),
          },
          createKeyRef.current,
        );
        setMessage(
          `已创建 ${draft.statusCode} 重定向：${normalizedSrc.value} → ${normalizedTgt.value}`,
        );
      }
      setFormOpen(false);
      setEditingTarget(null);
      setCursorStack([undefined]);
      setPageIndex(0);
      await load({ cursor: undefined });
    } catch (err) {
      if (err instanceof SiteDistributionError) {
        setFormError(err.message);
        const mapped = redirectFieldErrorsFromProblem(err.problem);
        if (Object.keys(mapped).length > 0) {
          setFieldErrors(mapped);
        }
        if (err.status === 412 || err.status === 428) {
          setFormConflict(true);
        }
      } else {
        setFormError(viewErrorFrom(err).message);
      }
    } finally {
      setFormBusy(false);
    }
  };

  const confirmDelete = async () => {
    const target = deleteTarget;
    if (!target || !writable) return;
    setDeleteBusy(true);
    setError("");
    setMessage("");
    try {
      await effectiveService.deleteSiteRedirect(
        siteId,
        target.redirectId,
        target.etag,
      );
      setDeleteTarget(null);
      setMessage(`已删除重定向规则：${target.sourcePath}`);
      await load();
    } catch (err) {
      setDeleteTarget(null);
      setError(
        err instanceof SiteDistributionError
          ? err.message
          : viewErrorFrom(err).message,
      );
      await load();
    } finally {
      setDeleteBusy(false);
    }
  };

  const openExportModal = async () => {
    setExportOpen(true);
    setExportLoading(true);
    setExportError("");
    try {
      const all = await effectiveService.listAllSiteRedirects(siteId);
      setExportItems(all);
    } catch (err) {
      setExportError(
        err instanceof SiteDistributionError
          ? err.message
          : viewErrorFrom(err).message,
      );
    } finally {
      setExportLoading(false);
    }
  };

  const mountPrefix = normalizeMountPrefix(
    site.value.primaryEntrypoint?.basePath ??
      site.value.defaultEntrypoint?.basePath ??
      "",
  );
  const cloudflareSnippet = useMemo(
    () => formatCloudflareRedirects(exportItems, mountPrefix),
    [exportItems, mountPrefix],
  );
  const nginxSnippet = useMemo(
    () => formatNginxRedirects(exportItems, mountPrefix),
    [exportItems, mountPrefix],
  );

  const handleCopySnippet = (
    format: "cloudflare" | "nginx",
    content: string,
  ) => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    void copyTextToClipboard(content).then((ok) => {
      if (ok) {
        setCopiedFormat(format);
        setCopyAnnouncement(
          format === "cloudflare"
            ? "已复制 Cloudflare / Netlify _redirects 配置"
            : "已复制 Nginx location 配置",
        );
      } else {
        setCopyAnnouncement("无法访问剪贴板，请手动复制。");
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedFormat(null);
        setCopyAnnouncement("");
        copyTimerRef.current = null;
      }, 2000);
    });
  };

  const columns: readonly DataTableColumn<SiteRedirect>[] = useMemo<
    readonly DataTableColumn<SiteRedirect>[]
  >(
    () => [
      {
        id: "sourcePath",
        header: "源路径",
        cell: (row) => (
          <code className="break-all font-mono text-xs text-foreground">
            {row.sourcePath}
          </code>
        ),
      },
      {
        id: "targetPath",
        header: "目标路径",
        cell: (row) => (
          <code className="break-all font-mono text-xs text-foreground">
            {row.targetPath}
          </code>
        ),
      },
      {
        id: "statusCode",
        header: "状态码",
        cell: (row) => (
          <StatusBadge tone={statusCodeTone(row.statusCode)}>
            {row.statusCode}
          </StatusBadge>
        ),
      },
      {
        id: "note",
        header: "备注",
        cell: (row) => (
          <span className="break-words text-xs text-muted-foreground">
            {row.note || "—"}
          </span>
        ),
      },
      ...(writable
        ? [
            {
              id: "actions",
              header: "操作",
              align: "right" as const,
              cell: (row: SiteRedirect) => (
                <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                  <Button
                    ref={(node) => {
                      if (node)
                        editButtonRefs.current.set(row.redirectId, node);
                      else editButtonRefs.current.delete(row.redirectId);
                    }}
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid={`redirect-edit-${row.redirectId}`}
                    onClick={() => openEditModal(row)}
                  >
                    编辑
                  </Button>
                  <Button
                    ref={(node) => {
                      if (node)
                        deleteButtonRefs.current.set(row.redirectId, node);
                      else deleteButtonRefs.current.delete(row.redirectId);
                    }}
                    type="button"
                    variant="destructive"
                    size="xs"
                    data-testid={`redirect-delete-${row.redirectId}`}
                    onClick={() => setDeleteTarget(row)}
                  >
                    删除…
                  </Button>
                </div>
              ),
            },
          ]
        : []),
    ],
    [deleteButtonRefs, editButtonRefs, openEditModal, writable],
  );

  const formFallbackRef = editingTarget
    ? {
        current:
          editButtonRefs.current.get(editingTarget.redirectId) ??
          addButtonRef.current,
      }
    : addButtonRef;

  return (
    <Section
      id="site-redirects-heading"
      title="路径重定向（301/302）"
      description="配置站点内实时路径重定向规则，无需重建站点即可生效；支持导出 Cloudflare _redirects 与 Nginx 静态配置。"
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
          >
            <ConsoleIcon name="refresh" size={14} />
            刷新规则
          </Button>
          <Button
            ref={exportButtonRef}
            type="button"
            variant="outline"
            size="sm"
            data-testid="redirects-export-btn"
            onClick={() => void openExportModal()}
          >
            <ConsoleIcon name="code" size={14} />
            导出静态重定向配置
          </Button>
          {writable && (
            <Button
              ref={addButtonRef}
              type="button"
              size="sm"
              data-testid="redirects-add-btn"
              onClick={openCreateModal}
            >
              <ConsoleIcon name="add" size={14} />
              添加重定向
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {message && (
          <Alert variant="success" role="status">
            <ConsoleIcon name="check_circle" size={16} />
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        )}

        {error && list && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{error}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setError("")}
              >
                关闭提示
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          <FilterToolbar
            variant="flush"
            searchValue={search}
            onSearchChange={(val) => {
              setSearch(val);
              if (val === "" && appliedQuery !== "") {
                applySearch("");
              }
            }}
            onSearchSubmit={() => applySearch(search)}
            onSearchClear={() => {
              setSearch("");
              applySearch("");
            }}
            searchInputTestId="redirects-search-input"
            searchAriaLabel="搜索重定向规则"
            searchPlaceholder="按源路径或目标路径搜索…"
            submitLabel="搜索"
            hasActiveFilters={Boolean(appliedQuery)}
            onReset={() => {
              setSearch("");
              applySearch("");
            }}
            resetLabel="清除搜索"
            trailing={
              <span className="tabular-nums">
                {list
                  ? `共 ${list.total} 条规则（上限 ${MAX_SITE_REDIRECTS_PER_SITE} 条）`
                  : `单站上限 ${MAX_SITE_REDIRECTS_PER_SITE} 条`}
              </span>
            }
          />
          <DataTable
            ariaLabel="站点路径重定向列表"
            columns={columns}
            rows={list?.items ?? []}
            getRowKey={(row) => row.redirectId}
            getRowProps={redirectRowProps}
            loading={loading}
            loadingLabel="正在加载重定向规则…"
            error={!list && error ? { message: error, err: null } : null}
            onRetry={() => void load()}
            filtered={Boolean(appliedQuery)}
            emptyTitle="暂未配置路径重定向"
            emptyDescription={
              writable
                ? "点击「添加重定向」配置 301/302 跳转，或在「导航」改写路径后一键生成 301。"
                : "当前站点尚未配置路径重定向规则。"
            }
            emptyAction={
              writable
                ? { label: "添加重定向", onClick: openCreateModal }
                : undefined
            }
            noResultsTitle="没有匹配的重定向规则"
            noResultsDescription="请尝试调整搜索关键词或清除筛选。"
            onResetFilters={() => {
              setSearch("");
              applySearch("");
            }}
            pagination={
              list && (pageIndex > 0 || list.nextCursor !== null)
                ? {
                    itemCount: list.items.length,
                    total: list.total,
                    pageNumber: pageIndex + 1,
                    pageSize: PAGE_SIZE,
                    prevDisabled: pageIndex === 0,
                    nextDisabled: list.nextCursor === null,
                    loading,
                    onPrev: () => {
                      if (pageIndex > 0) {
                        setPageIndex((i) => i - 1);
                      }
                    },
                    onNext: () => {
                      if (list.nextCursor) {
                        const next = list.nextCursor;
                        setCursorStack((prev) => {
                          const head = prev.slice(0, pageIndex + 1);
                          return [...head, next];
                        });
                        setPageIndex((i) => i + 1);
                      }
                    },
                  }
                : null
            }
          />
        </div>
      </div>

      {formOpen && (
        <ModalDialog
          layout="panel"
          size="md"
          label={editingTarget ? "编辑路径重定向" : "添加路径重定向"}
          title={editingTarget ? "编辑路径重定向" : "添加路径重定向"}
          description="源路径与目标路径不需包含站点挂载前缀；保存后 Core 自动触发缓存失效。"
          showCloseButton={!formBusy}
          fallbackFocusRef={formFallbackRef}
          onClose={closeFormModal}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                disabled={formBusy}
                onClick={closeFormModal}
              >
                取消
              </Button>
              <Button
                type="submit"
                form="site-redirect-form"
                disabled={formBusy || formConflict}
                data-testid="redirect-submit-btn"
              >
                {formBusy
                  ? "保存中…"
                  : editingTarget
                    ? "保存修改"
                    : "创建重定向"}
              </Button>
            </>
          }
        >
          <form
            id="site-redirect-form"
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submitForm();
            }}
          >
            {formError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>{formError}</span>
                  {formConflict && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setFormOpen(false);
                        setEditingTarget(null);
                        setFormConflict(false);
                        void load();
                      }}
                    >
                      刷新列表以获取最新 ETag
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <FormField
              id="redirect-source-path"
              label="源路径"
              required
              description="站点内相对路径（以 / 开头，不含域名/挂载前缀/查询参数），禁止占用 /、/search、/robots.txt、/sitemap.xml、/llms*.txt、*.md 与 /_auth 等保留路径。"
              error={fieldErrors.sourcePath}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  autoFocus
                  disabled={formBusy}
                  maxLength={512}
                  placeholder="/docs/old-guide"
                  className="font-mono text-xs"
                  value={draft.sourcePath}
                  onChange={(e) =>
                    updateDraftField("sourcePath", e.target.value)
                  }
                />
              )}
            </FormField>

            <FormField
              id="redirect-target-path"
              label="目标路径"
              required
              description="站内规范化路径（如 /guide/quickstart?from=old#top）或完整的 http(s):// 外部链接；系统自动拦截环路。"
              error={fieldErrors.targetPath}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  disabled={formBusy}
                  maxLength={1024}
                  placeholder="/guide/quickstart"
                  className="font-mono text-xs"
                  value={draft.targetPath}
                  onChange={(e) =>
                    updateDraftField("targetPath", e.target.value)
                  }
                />
              )}
            </FormField>

            <FormField
              id="redirect-status-code"
              label="HTTP 状态码"
              required
              error={fieldErrors.statusCode}
            >
              {(controlProps) => (
                <SelectControl
                  id={controlProps.id}
                  aria-label="HTTP 状态码"
                  value={String(draft.statusCode)}
                  disabled={formBusy}
                  onChange={(val) =>
                    updateDraftField(
                      "statusCode",
                      Number(val) as SiteRedirectStatusCode,
                    )
                  }
                  options={STATUS_CODE_OPTIONS}
                />
              )}
            </FormField>

            <FormField
              id="redirect-note"
              label="备注（可选）"
              description={`最多 ${MAX_REDIRECT_NOTE_LENGTH} 个字符，便于记录迁址原因。`}
              error={fieldErrors.note}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  disabled={formBusy}
                  maxLength={MAX_REDIRECT_NOTE_LENGTH}
                  placeholder="例如：2026-12 文档目录重构"
                  value={draft.note}
                  onChange={(e) => updateDraftField("note", e.target.value)}
                />
              )}
            </FormField>
          </form>
        </ModalDialog>
      )}

      {deleteTarget && (
        <ConfirmAction
          open={Boolean(deleteTarget)}
          onOpenChange={(open) => {
            if (!open && !deleteBusy) setDeleteTarget(null);
          }}
          title="删除路径重定向规则？"
          description="删除后该路径将立即停止重定向并触发运行时缓存失效（使用强 ETag 校验并发修改）。"
          details={
            <div className="space-y-1 font-mono text-xs">
              <p className="break-all text-foreground">
                {deleteTarget.sourcePath} → {deleteTarget.targetPath}
              </p>
              <p>状态码：{deleteTarget.statusCode}</p>
            </div>
          }
          confirmLabel="确认删除"
          confirming={deleteBusy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = deleteTarget
              ? deleteButtonRefs.current.get(deleteTarget.redirectId)
              : null;
            (trigger ?? addButtonRef.current)?.focus({ preventScroll: true });
          }}
          onConfirm={confirmDelete}
        />
      )}

      {exportOpen && (
        <ModalDialog
          layout="panel"
          size="lg"
          label="导出静态重定向配置"
          title="导出静态重定向配置"
          description={
            mountPrefix
              ? `已自动拼合当前主入口挂载前缀：${mountPrefix}（共 ${exportItems.length} 条规则）`
              : `当前使用根路径挂载（无额外前缀，共 ${exportItems.length} 条规则）`
          }
          fallbackFocusRef={exportButtonRef}
          onClose={() => setExportOpen(false)}
          footer={
            <Button
              type="button"
              variant="outline"
              onClick={() => setExportOpen(false)}
            >
              关闭
            </Button>
          }
        >
          {exportLoading ? (
            <p className="py-4 text-xs text-muted-foreground">
              正在拉取全量重定向规则…
            </p>
          ) : exportError ? (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{exportError}</AlertDescription>
            </Alert>
          ) : (
            <div className="space-y-3">
              <Tabs
                value={exportTab}
                onValueChange={(val) =>
                  setExportTab(val as "cloudflare" | "nginx")
                }
              >
                <TabsList aria-label="静态导出格式">
                  <TabsTrigger
                    value="cloudflare"
                    data-testid="export-tab-cloudflare"
                  >
                    Cloudflare / Netlify (_redirects)
                  </TabsTrigger>
                  <TabsTrigger value="nginx" data-testid="export-tab-nginx">
                    Nginx (location)
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="cloudflare" className="space-y-2 pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      保存为静态输出目录根目录下的 <code>_redirects</code>{" "}
                      文件。
                    </p>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="copy-cloudflare-redirects-btn"
                      onClick={() =>
                        handleCopySnippet("cloudflare", cloudflareSnippet)
                      }
                    >
                      <ConsoleIcon
                        name={
                          copiedFormat === "cloudflare"
                            ? "check"
                            : "content_copy"
                        }
                        size={13}
                      />
                      {copiedFormat === "cloudflare"
                        ? "已复制"
                        : "复制 _redirects"}
                    </Button>
                  </div>
                  <pre
                    tabIndex={0}
                    aria-label="Cloudflare _redirects 配置预览"
                    className="max-h-64 overflow-x-auto rounded-xl bg-foreground p-3 font-mono text-xs leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
                  >
                    {cloudflareSnippet}
                  </pre>
                </TabsContent>

                <TabsContent value="nginx" className="space-y-2 pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      放入对应站点 <code>server &#123; ... &#125;</code>{" "}
                      块中生效。
                    </p>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="copy-nginx-redirects-btn"
                      onClick={() => handleCopySnippet("nginx", nginxSnippet)}
                    >
                      <ConsoleIcon
                        name={
                          copiedFormat === "nginx" ? "check" : "content_copy"
                        }
                        size={13}
                      />
                      {copiedFormat === "nginx" ? "已复制" : "复制 Nginx 配置"}
                    </Button>
                  </div>
                  <pre
                    tabIndex={0}
                    aria-label="Nginx location 配置预览"
                    className="max-h-64 overflow-x-auto rounded-xl bg-foreground p-3 font-mono text-xs leading-relaxed text-background focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
                  >
                    {nginxSnippet}
                  </pre>
                </TabsContent>
              </Tabs>
              <span role="status" aria-live="polite" className="sr-only">
                {copyAnnouncement}
              </span>
            </div>
          )}
        </ModalDialog>
      )}
    </Section>
  );
}
