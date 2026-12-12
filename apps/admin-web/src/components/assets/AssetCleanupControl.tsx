import { randomId } from "../../utils/randomId.ts";
import { useEffect, useRef, useState } from "react";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@docfabric/ui";
import { OverlayFocusRestorer } from "../patterns/index.ts";
import type {
  AssetCleanupAction,
  AssetCleanupJob,
  HttpAssetService,
} from "../../services/assetService.ts";

const jobLabels: Record<AssetCleanupJob["state"], string> = {
  scanning: "正在扫描项目素材",
  awaiting_confirmation: "候选已就绪，等待确认",
  running: "正在复核并回收素材",
  completed: "清理已完成",
  failed: "源文件回收失败，任务已暂停",
  cancelled: "本次扫描已取消",
};

const candidateLabels: Record<
  AssetCleanupJob["candidates"][number]["state"],
  string
> = {
  pending: "待复核",
  reclaiming: "正在回收源文件",
  deleted: "已清理",
  skipped: "已跳过",
  failed: "回收失败",
};

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "清理请求失败，请重试。";
}

export function AssetCleanupControl({
  projectId,
  archived,
  service,
  onLibraryChanged,
}: {
  projectId: string;
  archived: boolean;
  service: HttpAssetService;
  onLibraryChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [job, setJob] = useState<AssetCleanupJob | null>(null);
  const [page, setPage] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const startKey = useRef<string | null>(null);
  const cancelConfirmation = useRef<HTMLButtonElement>(null);
  const after = page.at(-1);
  const jobId = job?.jobId;
  const watching = job?.state === "scanning" || job?.state === "running";

  useEffect(() => {
    if (confirming) cancelConfirmation.current?.focus();
  }, [confirming]);

  const [pollRetry, setPollRetry] = useState(0);
  useEffect(() => {
    // Closing the dialog always stops polling, even if a cleanup job is still
    // running. Reopening starts a fresh read from the latest task state.
    if (!open || busy) return;
    const controller = new AbortController();
    const { signal } = controller;
    const stop = startAdaptivePoll({
      signal,
      initialDelayMs: 1000,
      maxDelayMs: 5000,
      maxAttempts: 180,
      poll: async () => {
        const value =
          watching && jobId
            ? await service.getCleanup(projectId, jobId, after, signal)
            : await service.latestCleanup(projectId, signal);
        if (signal.aborted) return false;
        setJob(value);
        setLoaded(true);
        return value?.state === "scanning" || value?.state === "running";
      },
      onError: (failure) => {
        if (!signal.aborted) setError(errorText(failure));
      },
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [after, busy, jobId, open, pollRetry, projectId, service, watching]);

  const retired = (job?.deletedCount ?? 0) + (job?.failedCount ?? 0);
  const lastRetired = useRef(0);
  useEffect(() => {
    if (!watching && retired > lastRetired.current) onLibraryChanged();
    if (!watching) lastRetired.current = retired;
  }, [onLibraryChanged, retired, watching]);

  async function request(run: () => Promise<AssetCleanupJob | null>) {
    setBusy(true);
    setError("");
    try {
      setJob(await run());
      setLoaded(true);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function start() {
    setPage([]);
    const key = (startKey.current ??= randomId());
    void request(async () => {
      const value = await service.startCleanup(projectId, key);
      startKey.current = null;
      return value;
    });
  }

  function act(action: AssetCleanupAction) {
    if (!jobId) return;
    setConfirming(false);
    setPage([]);
    void request(() => service.actOnCleanup(projectId, jobId, action));
  }

  function changePage(next: string[]) {
    if (!jobId) return;
    void request(async () => {
      const value = await service.getCleanup(projectId, jobId, next.at(-1));
      setPage(next);
      return value;
    });
  }

  function close() {
    setOpen(false);
    setConfirming(false);
  }

  const empty = job?.state === "completed" && job.candidateCount === 0;
  const startAvailable =
    !job || job.state === "completed" || job.state === "cancelled";
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setPage([]);
          setError("");
          setLoaded(false);
          setOpen(true);
        }}
      >
        清理未使用素材
      </Button>
      {open && (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) close();
          }}
        >
          <DialogContent
            layout="panel"
            size="xl"
            showCloseButton={!busy}
            aria-label="清理未使用素材"
            onEscapeKeyDown={(event) => {
              if (busy) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle>清理未使用素材</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {archived && (
                <p className="text-[13px] text-muted-foreground">
                  项目已归档，可以查看已有清理记录。
                </p>
              )}
              {error && (
                <div
                  className="flex flex-wrap items-center gap-2 text-[13px] text-destructive"
                  role="alert"
                >
                  {error}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      if (startKey.current) start();
                      else {
                        setPage([]);
                        setError("");
                        setPollRetry((value) => value + 1);
                      }
                    }}
                  >
                    重试请求
                  </Button>
                </div>
              )}
              <div
                className="text-[13px] text-muted-foreground"
                role="status"
                aria-live="polite"
              >
                {!loaded && !error && <p>正在读取清理任务…</p>}
                {loaded && !job && (
                  <p>扫描项目中未被服务端保存内容引用的素材。</p>
                )}
                {job && (
                  <>
                    <p className="font-medium text-foreground">
                      {empty ? "没有可清理的素材" : jobLabels[job.state]}
                    </p>
                    <p className="mt-1">
                      已扫描 {job.scannedCount} 项
                      {job.state !== "scanning" &&
                        `，候选 ${job.candidateCount} 项`}
                    </p>
                    {(job.state === "running" ||
                      retired > 0 ||
                      job.skippedCount > 0) && (
                      <p className="mt-1">
                        已清理 {job.deletedCount} 项，已跳过 {job.skippedCount}{" "}
                        项，失败 {job.failedCount} 项
                      </p>
                    )}
                  </>
                )}
              </div>
              {job && job.candidates.length > 0 && (
                <ul className="max-h-56 overflow-auto divide-y divide-border rounded-lg border border-border">
                  {job.candidates.map((candidate) => (
                    <li
                      key={candidate.assetId}
                      className="flex justify-between gap-3 px-3 py-2 text-[13px]"
                    >
                      <span className="min-w-0 break-all">
                        {candidate.name}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {candidateLabels[candidate.state]}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {job && (page.length > 0 || job.nextAfter) && (
                <nav aria-label="清理候选分页" className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || page.length === 0}
                    onClick={() => changePage(page.slice(0, -1))}
                  >
                    上一页
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || !job.nextAfter}
                    onClick={() =>
                      job.nextAfter && changePage([...page, job.nextAfter])
                    }
                  >
                    下一页
                  </Button>
                </nav>
              )}
              {confirming && (
                <p className="rounded-lg bg-warning-surface p-3 text-[13px] text-warning-surface-foreground leading-relaxed">
                  确认后，系统会复核这 {job?.candidateCount}{" "}
                  项候选，永久删除仍无引用的素材及其全部版本和源文件。仅保存在浏览器中的草稿及外部直接链接可能需要重选素材。
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={close}
              >
                关闭
              </Button>
              {loaded && (!archived || job?.state === "failed") && (
                <>
                  {startAvailable && (
                    <Button type="button" disabled={busy} onClick={start}>
                      开始扫描
                    </Button>
                  )}
                  {(job?.state === "scanning" ||
                    job?.state === "awaiting_confirmation") &&
                    !confirming && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => act("cancel")}
                      >
                        放弃本次扫描
                      </Button>
                    )}
                  {job?.state === "awaiting_confirmation" &&
                    (confirming ? (
                      <>
                        <Button
                          ref={cancelConfirmation}
                          type="button"
                          variant="outline"
                          onClick={() => setConfirming(false)}
                        >
                          取消确认
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={busy}
                          onClick={() => act("confirm")}
                        >
                          确认永久清理
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirming(true)}
                      >
                        查看永久清理说明
                      </Button>
                    ))}
                  {job?.state === "failed" && (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => act("retry")}
                    >
                      重试回收
                    </Button>
                  )}
                </>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
