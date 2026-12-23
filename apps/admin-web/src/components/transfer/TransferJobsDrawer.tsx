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
  Badge,
  Button,
  ConsoleIcon,
  Progress,
  toast,
} from "@docfabric/ui";
import { AsyncState, StatusBadge, ConfirmAction } from "../patterns/index.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  emitImportCompleted,
  isTransferJobActive,
  TRANSFER_JOBS_CHANGED_EVENT,
  triggerBrowserDownload,
  type TransferJob,
  type TransferJobStatus,
  type TransferJobsChangedDetail,
  type TransferService,
} from "../../services/transferService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  canCancelTransferJob,
  canDeleteTransferJob,
  canDownloadTransferJob,
  exportWarningLabel,
  formatRetentionRemaining,
  formatTransferByteSize,
  formatTransferFailureReason,
  importWarningLabel,
  isTransferArtifactExpired,
  transferJobStatusMeta,
  transferJobTypeLabel,
} from "./transferLabels.ts";
import { mergeTransferJobPoll } from "./transferJobsModel.ts";

export interface TransferJobsDrawerProps {
  open: boolean;
  projectId: string;
  projectName: string;
  demo?: boolean;
  transferService?: TransferService;
  highlightJobId?: string | null;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onActiveCountChange?: (count: number) => void;
}

const STATUS_FILTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "pending_confirm", label: "待确认" },
  { value: "queued", label: "排队中" },
  { value: "running", label: "处理中" },
  { value: "succeeded", label: "已完成" },
  { value: "failed", label: "失败" },
  { value: "cancelled", label: "已取消" },
  { value: "expired", label: "已过期 (24h)" },
];

export const TransferJobsDrawer: React.FC<TransferJobsDrawerProps> = ({
  open,
  projectId,
  projectName,
  demo = false,
  transferService: injectedService,
  highlightJobId = null,
  triggerRef,
  onClose,
  onActiveCountChange,
}) => {
  const consoleServices = useConsoleServices(demo);
  const service = useMemo(
    () => injectedService ?? consoleServices.transfer,
    [injectedService, consoleServices],
  );

  const [statusFilter, setStatusFilter] = useState<string>("");
  const [jobs, setJobs] = useState<TransferJob[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TransferJob | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [expandedWarnings, setExpandedWarnings] = useState<
    Record<string, boolean>
  >({});

  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(open);
  const aliveRef = useRef(true);
  const fetchGenRef = useRef(0);
  const activeImportJobIdsRef = useRef<Set<string>>(new Set());
  const notifiedImportJobIdsRef = useRef<Set<string>>(new Set());
  const loadedMoreRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      fetchGenRef.current++;
    };
  }, []);

  const trackImportCompletions = useCallback(
    (items: TransferJob[]) => {
      for (const job of items) {
        if (job.direction !== "import") continue;
        if (job.status === "queued" || job.status === "running") {
          activeImportJobIdsRef.current.add(job.jobId);
        } else if (
          job.status === "succeeded" &&
          activeImportJobIdsRef.current.has(job.jobId) &&
          !notifiedImportJobIdsRef.current.has(job.jobId)
        ) {
          notifiedImportJobIdsRef.current.add(job.jobId);
          activeImportJobIdsRef.current.delete(job.jobId);
          emitImportCompleted({
            projectId: job.projectId || projectId,
            spaceId: job.spaceId ?? undefined,
            jobId: job.jobId,
          });
        }
      }
    },
    [projectId],
  );

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      requestAnimationFrame(() => closeBtnRef.current?.focus());
    } else if (!open && wasOpenRef.current) {
      const target =
        triggerRef?.current ??
        (previousFocusRef.current?.isConnected
          ? previousFocusRef.current
          : null);
      requestAnimationFrame(() => target?.focus());
    }
    wasOpenRef.current = open;
  }, [open, triggerRef]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const loadJobs = useCallback(
    async (
      silent = false,
      options?: { signal?: AbortSignal; throwOnError?: boolean },
    ) => {
      if (!projectId) return;
      const gen = ++fetchGenRef.current;
      if (!silent) {
        setLoading(true);
        setLoadError(null);
        loadedMoreRef.current = false;
      }
      try {
        const res = await service.listProjectTransferJobs(
          projectId,
          {
            limit: 25,
            status: statusFilter
              ? (statusFilter as TransferJobStatus)
              : undefined,
          },
          options?.signal,
        );
        if (
          !aliveRef.current ||
          gen !== fetchGenRef.current ||
          options?.signal?.aborted
        )
          return;
        setJobs((previous) =>
          mergeTransferJobPoll(
            previous,
            res.items,
            silent && loadedMoreRef.current,
          ),
        );
        trackImportCompletions(res.items);
        if (!loadedMoreRef.current) setNextCursor(res.nextCursor ?? null);
        setLoadError(null);
        if (!statusFilter) {
          onActiveCountChange?.(
            res.items.filter((j) => isTransferJobActive(j.status)).length,
          );
        }
      } catch (err) {
        if (!aliveRef.current || gen !== fetchGenRef.current) return;
        if (options?.throwOnError) throw err;
        setLoadError(
          err instanceof Error
            ? err.message
            : "加载导入导出任务失败，请稍后重试。",
        );
      } finally {
        if (aliveRef.current && gen === fetchGenRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [projectId, service, statusFilter, onActiveCountChange],
  );

  useEffect(() => {
    if (!open) return;
    loadedMoreRef.current = false;
    void loadJobs(false);
  }, [open, loadJobs]);

  useEffect(() => {
    if (!open) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TransferJobsChangedDetail>).detail;
      if (detail?.projectId && detail.projectId !== projectId) return;
      if (detail?.job) {
        const incoming = detail.job;
        trackImportCompletions([incoming]);
        setJobs((prev) => {
          const exists = prev.some((item) => item.jobId === incoming.jobId);
          if (exists) {
            return prev.map((item) =>
              item.jobId === incoming.jobId ? incoming : item,
            );
          }
          if (!statusFilter || incoming.status === statusFilter) {
            return [incoming, ...prev];
          }
          return prev;
        });
      } else {
        void loadJobs(true);
      }
    };
    window.addEventListener(TRANSFER_JOBS_CHANGED_EVENT, handler);
    return () =>
      window.removeEventListener(TRANSFER_JOBS_CHANGED_EVENT, handler);
  }, [open, projectId, statusFilter, loadJobs]);

  const hasActiveJobs = useMemo(
    () => jobs.some((job) => isTransferJobActive(job.status)),
    [jobs],
  );

  useEffect(() => {
    if (!open || !hasActiveJobs) return;
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 1000,
      maxDelayMs: 3000,
      immediate: false,
      poll: async () => {
        await loadJobs(true, {
          signal: controller.signal,
          throwOnError: true,
        });
        return true;
      },
      onError: (err) => {
        if (controller.signal.aborted) return;
        setLoadError(
          err instanceof Error ? err.message : "刷新传输任务失败，请稍后重试。",
        );
      },
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [open, hasActiveJobs, loadJobs]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setActionError(null);
    try {
      const res = await service.listProjectTransferJobs(projectId, {
        limit: 25,
        cursor: nextCursor,
        status: statusFilter ? (statusFilter as TransferJobStatus) : undefined,
      });
      if (!aliveRef.current) return;
      loadedMoreRef.current = true;
      setJobs((prev) => {
        const seen = new Set(prev.map((j) => j.jobId));
        const extra = res.items.filter((j) => !seen.has(j.jobId));
        return [...prev, ...extra];
      });
      setNextCursor(res.nextCursor ?? null);
    } catch (err) {
      if (!aliveRef.current) return;
      setActionError(
        err instanceof Error ? err.message : "加载更多任务失败，请稍后重试。",
      );
    } finally {
      if (aliveRef.current) setLoadingMore(false);
    }
  };

  const handleCancel = async (jobId: string) => {
    if (cancellingId) return;
    setCancellingId(jobId);
    setActionError(null);
    try {
      const updated = await service.cancelTransferJob(jobId);
      if (!aliveRef.current) return;
      setJobs((prev) =>
        prev.map((item) => (item.jobId === jobId ? updated : item)),
      );
      toast.info("已取消传输任务。");
      window.dispatchEvent(
        new CustomEvent<TransferJobsChangedDetail>(
          TRANSFER_JOBS_CHANGED_EVENT,
          { detail: { projectId, job: updated } },
        ),
      );
    } catch (err) {
      if (!aliveRef.current) return;
      const msg = err instanceof Error ? err.message : "取消任务失败。";
      setActionError(msg);
      toast.error(msg);
      void loadJobs(true);
    } finally {
      if (aliveRef.current) setCancellingId(null);
    }
  };

  const handleDownload = async (job: TransferJob) => {
    if (downloadingId) return;
    setDownloadingId(job.jobId);
    setActionError(null);
    try {
      const result = await service.downloadTransferJobArtifact(
        job.jobId,
        job.artifact?.filename,
      );
      if (!aliveRef.current) return;
      triggerBrowserDownload(result.blob, result.filename);
      toast.success(`已开始下载：${result.filename}`);
    } catch (err) {
      if (!aliveRef.current) return;
      const msg = err instanceof Error ? err.message : "下载导出制品失败。";
      setActionError(msg);
      toast.error(msg);
      void loadJobs(true);
    } finally {
      if (aliveRef.current) setDownloadingId(null);
    }
  };

  const handleDelete = async (job: TransferJob) => {
    if (deletingId) return;
    setDeletingId(job.jobId);
    setActionError(null);
    try {
      await service.deleteTransferJob(job.jobId);
      if (!aliveRef.current) return;
      setJobs((prev) => prev.filter((item) => item.jobId !== job.jobId));
      setDeleteTarget(null);
      toast.success("已删除任务记录。");
      // No `job` in the detail: other listeners reload instead of patching.
      window.dispatchEvent(
        new CustomEvent<TransferJobsChangedDetail>(
          TRANSFER_JOBS_CHANGED_EVENT,
          { detail: { projectId } },
        ),
      );
    } catch (err) {
      if (!aliveRef.current) return;
      const msg =
        err instanceof Error ? err.message : "删除任务记录失败，请稍后重试。";
      setActionError(msg);
      toast.error(msg);
      setDeleteTarget(null);
      void loadJobs(true);
    } finally {
      if (aliveRef.current) setDeletingId(null);
    }
  };

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-background/50 backdrop-blur-[1px] lg:hidden"
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        id="project-transfer-jobs-drawer"
        role="dialog"
        aria-modal="false"
        aria-labelledby="transfer-drawer-title"
        data-testid="transfer-jobs-drawer"
        className="console-palette fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-surface text-foreground shadow-xl sm:w-[460px]"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-primary/25 bg-accent text-primary">
              <ConsoleIcon name="download" size={15} />
            </div>
            <div className="min-w-0">
              <h2
                id="transfer-drawer-title"
                className="truncate text-sm font-semibold text-foreground"
              >
                导入导出任务
              </h2>
              <p className="truncate text-[11px] text-muted-foreground">
                {projectName} · 导出制品保留 24 小时
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={loading}
              data-testid="transfer-drawer-refresh"
              aria-label="刷新任务列表"
              onClick={() => void loadJobs(false)}
            >
              <ConsoleIcon
                name="refresh"
                size={13}
                className={loading ? "animate-spin" : undefined}
              />
              <span>刷新</span>
            </Button>
            <Button
              ref={closeBtnRef}
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="关闭导入导出任务抽屉"
              data-testid="transfer-drawer-close"
              onClick={onClose}
            >
              <ConsoleIcon name="close" size={16} />
            </Button>
          </div>
        </header>

        {/* 状态筛选栏 */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2">
          <span className="text-xs text-muted-foreground">任务筛选</span>
          <div className="w-40">
            <SelectControl
              aria-label="按任务状态筛选"
              data-testid="transfer-drawer-status-filter"
              size="sm"
              value={statusFilter}
              onChange={setStatusFilter}
              options={STATUS_FILTER_OPTIONS}
            />
          </div>
        </div>

        {/* 主体列表 */}
        <div
          className="min-h-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden p-4"
          aria-live="polite"
          data-testid="transfer-drawer-body"
        >
          {actionError && (
            <Alert
              variant="destructive"
              role="alert"
              data-testid="transfer-drawer-action-error"
            >
              <ConsoleIcon name="error" size={15} />
              <AlertDescription className="flex items-start justify-between gap-2 text-xs">
                <span className="min-w-0 flex-1 break-words">
                  {actionError}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="关闭错误提示"
                  onClick={() => setActionError(null)}
                >
                  <ConsoleIcon name="close" size={12} />
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {loading ? (
            <div
              role="status"
              data-testid="transfer-drawer-loading"
              className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 p-4 text-xs text-muted-foreground"
            >
              <ConsoleIcon name="sync" size={14} className="animate-spin" />
              <span>正在加载导入导出任务…</span>
            </div>
          ) : loadError ? (
            <AsyncState
              variant="compact"
              error={{ message: loadError, err: null }}
              title="无法加载任务列表"
              primaryAction={{
                label: "重试",
                onClick: () => void loadJobs(false),
              }}
            />
          ) : jobs.length === 0 ? (
            <div
              data-testid="transfer-drawer-empty"
              className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-8 text-center"
            >
              <div className="mx-auto mb-2 flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <ConsoleIcon name="inbox" size={18} />
              </div>
              <p className="text-sm font-medium text-foreground">
                暂无匹配的导入导出任务
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                在知识空间导入文档、压缩包或 DocFabric
                原生包，或发起单篇/整库导出后，任务进度与结果将显示在此处。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {jobs.map((job) => {
                const statusMeta = transferJobStatusMeta(job.status);
                const active = isTransferJobActive(job.status);
                const expired = isTransferArtifactExpired(job);
                const canDownload = canDownloadTransferJob(job);
                const canCancel = canCancelTransferJob(job);
                const canDelete = canDeleteTransferJob(job);
                const pct =
                  job.progressTotal > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (job.progressCurrent / job.progressTotal) * 100,
                        ),
                      )
                    : 0;
                const warningsOpen = Boolean(expandedWarnings[job.jobId]);
                const isHighlighted = highlightJobId === job.jobId;

                return (
                  <article
                    key={job.jobId}
                    data-testid={`transfer-job-item-${job.jobId}`}
                    className={`min-w-0 space-y-2.5 rounded-xl border p-3.5 transition-colors ${
                      isHighlighted
                        ? "border-primary bg-accent/35"
                        : "border-border bg-card"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13px] font-semibold text-foreground">
                            {transferJobTypeLabel(job.jobType)}
                          </span>
                          {job.locale && (
                            <Badge
                              variant="secondary"
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {job.locale}
                            </Badge>
                          )}
                        </div>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {new Date(job.createdAt).toLocaleString("zh-CN")} ·{" "}
                          {job.jobId}
                        </p>
                      </div>
                      <StatusBadge
                        tone={statusMeta.tone}
                        dot={statusMeta.dot}
                        className="shrink-0"
                      >
                        {statusMeta.label}
                      </StatusBadge>
                    </div>

                    {job.status === "pending_confirm" && (
                      <p className="text-[11px] text-muted-foreground">
                        等待确认导入配置后开始处理
                      </p>
                    )}

                    {active && job.status !== "pending_confirm" && (
                      <div className="space-y-1.5">
                        <Progress
                          value={pct}
                          indeterminate={job.status === "queued" || pct === 0}
                          aria-label={`任务 ${job.jobId} 进度`}
                        />
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>
                            {job.status === "queued"
                              ? "排队中，等待后台处理…"
                              : pct === 0
                                ? job.direction === "import"
                                  ? "正在解析包并准备资源…"
                                  : "正在生成导出文件…"
                                : `处理进度：${job.progressCurrent} / ${job.progressTotal}（${pct}%）`}
                          </span>
                          {job.attempts > 1 && (
                            <span>
                              第 {job.attempts}/{job.maxAttempts} 次尝试
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {job.status === "failed" && (
                      <Alert
                        variant="destructive"
                        className="py-2"
                        data-testid={`transfer-job-error-${job.jobId}`}
                      >
                        <ConsoleIcon name="error" size={14} />
                        <AlertDescription className="break-words text-xs">
                          {formatTransferFailureReason(job)}
                        </AlertDescription>
                      </Alert>
                    )}

                    {job.artifact && (
                      <div className="space-y-1 rounded-lg border border-border/80 bg-muted/25 px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                            {job.artifact.filename}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                            {formatTransferByteSize(job.artifact.byteSize)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          {expired ? (
                            <StatusBadge
                              tone="neutral"
                              data-testid={`transfer-job-expired-${job.jobId}`}
                            >
                              制品已过期（超过 24h 留存期）
                            </StatusBadge>
                          ) : (
                            <span>
                              {formatRetentionRemaining(job.artifact.expiresAt)}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {!job.artifact && job.status === "expired" && (
                      <div data-testid={`transfer-job-expired-${job.jobId}`}>
                        <StatusBadge tone="neutral">
                          制品已过期（超过 24h 留存期）
                        </StatusBadge>
                      </div>
                    )}

                    {job.importResult && (
                      <div
                        className="space-y-2 rounded-lg border border-border/80 bg-muted/25 px-3 py-2 text-xs"
                        data-testid={`transfer-job-import-result-${job.jobId}`}
                      >
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-foreground">
                          <span>
                            新建文档{" "}
                            <strong className="font-semibold">
                              {job.importResult.documentsCreated}
                            </strong>{" "}
                            篇
                          </span>
                          <span>
                            文件夹{" "}
                            <strong className="font-semibold">
                              {job.importResult.foldersCreated}
                            </strong>{" "}
                            个
                          </span>
                          <span>
                            素材上传{" "}
                            <strong className="font-semibold">
                              {job.importResult.assetsUploaded}
                            </strong>{" "}
                            / 复用{" "}
                            <strong className="font-semibold">
                              {job.importResult.assetsReused}
                            </strong>
                          </span>
                          <span>
                            内链重写{" "}
                            <strong className="font-semibold">
                              {job.importResult.linksResolved}
                            </strong>
                            {job.importResult.linksUnresolved > 0
                              ? `（未解析 ${job.importResult.linksUnresolved}）`
                              : ""}
                          </span>
                          {job.importResult.variantsCreated !== undefined && (
                            <span>
                              语种变体{" "}
                              <strong className="font-semibold">
                                {job.importResult.variantsCreated ?? 0}
                              </strong>{" "}
                              个
                            </span>
                          )}
                          {(job.importResult.filesCreated ?? 0) > 0 && (
                            <span>
                              文件文档{" "}
                              <strong className="font-semibold">
                                {job.importResult.filesCreated}
                              </strong>{" "}
                              个
                            </span>
                          )}
                          {(job.importResult.boardsCreated ?? 0) > 0 && (
                            <span>
                              独立画板{" "}
                              <strong className="font-semibold">
                                {job.importResult.boardsCreated}
                              </strong>{" "}
                              个
                            </span>
                          )}
                          {job.importResult.drawingsCreated !== undefined && (
                            <span>
                              画板新建{" "}
                              <strong className="font-semibold">
                                {job.importResult.drawingsCreated ?? 0}
                              </strong>{" "}
                              / 复用{" "}
                              <strong className="font-semibold">
                                {job.importResult.drawingsReused ?? 0}
                              </strong>
                            </span>
                          )}
                          {job.importResult.snippetsCreated !== undefined && (
                            <span>
                              复用内容新建{" "}
                              <strong className="font-semibold">
                                {job.importResult.snippetsCreated ?? 0}
                              </strong>{" "}
                              / 复用{" "}
                              <strong className="font-semibold">
                                {job.importResult.snippetsReused ?? 0}
                              </strong>
                            </span>
                          )}
                          {job.importResult.createdSpaceId && (
                            <span className="w-full break-all text-[11px] text-muted-foreground">
                              已创建新知识空间：
                              <span className="font-mono text-foreground">
                                {job.importResult.createdSpaceId}
                              </span>
                            </span>
                          )}
                        </div>
                        {job.importResult.warnings.length > 0 && (
                          <div className="space-y-1 rounded-md border border-warning-border/70 bg-warning-surface/40 px-2.5 py-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-warning-surface-foreground">
                                导入降级与提示（
                                {job.importResult.warnings.length} 项）
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                data-testid={`transfer-job-import-warnings-toggle-${job.jobId}`}
                                onClick={() =>
                                  setExpandedWarnings((prev) => ({
                                    ...prev,
                                    [`imp:${job.jobId}`]:
                                      !prev[`imp:${job.jobId}`],
                                  }))
                                }
                              >
                                {expandedWarnings[`imp:${job.jobId}`]
                                  ? "收起明细"
                                  : "展开明细"}
                              </Button>
                            </div>
                            {expandedWarnings[`imp:${job.jobId}`] && (
                              <ul
                                className="space-y-1 border-t border-warning-border/50 pt-1 text-[11px] text-warning-surface-foreground"
                                data-testid={`transfer-job-import-warnings-list-${job.jobId}`}
                              >
                                {job.importResult.warnings.map((w, idx) => (
                                  <li
                                    key={`${w.code}-${idx}`}
                                    className="space-y-0.5 break-words"
                                  >
                                    <div className="font-medium">
                                      · {importWarningLabel(w.code)}
                                      {w.path ? ` (${w.path})` : ""}
                                    </div>
                                    {w.message && (
                                      <div className="pl-2.5 text-muted-foreground">
                                        {w.message}
                                      </div>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {(job.skippedNonKdocCount ?? 0) > 0 &&
                      job.direction === "export" && (
                        <div
                          className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
                          data-testid={`transfer-job-skipped-non-kdoc-${job.jobId}`}
                        >
                          <ConsoleIcon name="info" size={14} />
                          <span>
                            已自动忽略{" "}
                            <strong className="font-semibold text-foreground">
                              {job.skippedNonKdocCount}
                            </strong>{" "}
                            个非在线文档（文件或独立画板）
                          </span>
                        </div>
                      )}

                    {job.warnings.length > 0 && (
                      <div className="space-y-1.5 rounded-lg border border-warning-border/70 bg-warning-surface/40 px-3 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-warning-surface-foreground">
                            跳过与降级告警（{job.warnings.length} 项）
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-testid={`transfer-job-warnings-toggle-${job.jobId}`}
                            onClick={() =>
                              setExpandedWarnings((prev) => ({
                                ...prev,
                                [job.jobId]: !prev[job.jobId],
                              }))
                            }
                          >
                            {warningsOpen ? "收起明细" : "展开明细"}
                          </Button>
                        </div>
                        {warningsOpen && (
                          <ul
                            className="space-y-1.5 border-t border-warning-border/50 pt-1.5 text-[11px] text-warning-surface-foreground"
                            data-testid={`transfer-job-warnings-list-${job.jobId}`}
                          >
                            {job.warnings.map((w, idx) => (
                              <li
                                key={`${w.code}-${idx}`}
                                className="space-y-0.5 break-words"
                              >
                                <div className="font-medium">
                                  · {exportWarningLabel(w.code)}
                                  {w.documentIds.length > 0
                                    ? `（涉及 ${w.documentIds.length} 篇）`
                                    : ""}
                                </div>
                                {w.message && (
                                  <div className="pl-2.5 text-muted-foreground">
                                    {w.message}
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {(canDownload || canCancel || canDelete) && (
                      <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                        {canCancel && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={cancellingId === job.jobId}
                            data-testid={`transfer-job-cancel-${job.jobId}`}
                            onClick={() => void handleCancel(job.jobId)}
                          >
                            <ConsoleIcon name="close" size={13} />
                            <span>
                              {cancellingId === job.jobId
                                ? "取消中…"
                                : "取消任务"}
                            </span>
                          </Button>
                        )}
                        {canDownload && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={downloadingId === job.jobId}
                            data-testid={`transfer-job-download-${job.jobId}`}
                            onClick={() => void handleDownload(job)}
                          >
                            <ConsoleIcon name="download" size={13} />
                            <span>
                              {downloadingId === job.jobId
                                ? "下载中…"
                                : "下载制品"}
                            </span>
                          </Button>
                        )}
                        {canDelete && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={deletingId === job.jobId}
                            data-testid={`transfer-job-delete-${job.jobId}`}
                            aria-label={`删除记录：${transferJobTypeLabel(job.jobType)}`}
                            onClick={() => setDeleteTarget(job)}
                          >
                            <ConsoleIcon name="delete" size={13} />
                            <span>
                              {deletingId === job.jobId
                                ? "删除中…"
                                : "删除记录"}
                            </span>
                          </Button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}

              {nextCursor && (
                <div className="pt-1 text-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loadingMore}
                    data-testid="transfer-drawer-load-more"
                    onClick={() => void handleLoadMore()}
                  >
                    {loadingMore ? "加载中…" : "加载更多任务"}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        <ConfirmAction
          open={deleteTarget !== null}
          onOpenChange={(next) => {
            if (!next) setDeleteTarget(null);
          }}
          ariaLabel="删除任务记录确认"
          title="删除这条任务记录？"
          description="记录将从任务列表移除，其导出制品或导入暂存文件（若仍留存）会被立即删除，此操作不可恢复。已下载到本地的文件不受影响。"
          details={
            deleteTarget ? (
              <span>
                {transferJobTypeLabel(deleteTarget.jobType)} ·{" "}
                {new Date(deleteTarget.createdAt).toLocaleString("zh-CN")}
              </span>
            ) : null
          }
          confirmLabel="确认删除"
          cancelLabel="取消"
          confirmVariant="destructive"
          confirming={
            deleteTarget !== null && deletingId === deleteTarget.jobId
          }
          onConfirm={() => {
            if (deleteTarget) void handleDelete(deleteTarget);
          }}
        />
      </aside>
    </>
  );
};
