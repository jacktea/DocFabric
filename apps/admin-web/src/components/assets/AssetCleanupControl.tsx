import { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogContent } from "@docfabric/ui";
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

  useEffect(() => {
    if (!open && !watching) return;
    if (busy || error || (loaded && !watching)) return;
    let active = true;
    const timer = window.setTimeout(
      () => {
        const request =
          watching && jobId
            ? service.getCleanup(projectId, jobId, after)
            : service.latestCleanup(projectId);
        void request.then(
          (value) => {
            if (!active) return;
            setJob(value);
            setLoaded(true);
          },
          (failure: unknown) => {
            if (!active) return;
            setError(errorText(failure));
          },
        );
      },
      loaded ? 1000 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    after,
    busy,
    error,
    job,
    jobId,
    loaded,
    open,
    projectId,
    service,
    watching,
  ]);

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
    const key = (startKey.current ??= crypto.randomUUID());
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
            aria-label="清理未使用素材"
            showCloseButton={false}
            className="max-w-xl max-h-[85dvh] overflow-auto p-5"
            onEscapeKeyDown={(event) => {
              if (busy) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-lg font-semibold text-foreground">
                清理未使用素材
              </h2>
              <Button type="button" variant="outline" size="sm" onClick={close}>
                关闭
              </Button>
            </div>
            {archived && (
              <p className="mt-3 text-sm text-muted-foreground">
                项目已归档，可以查看已有清理记录。
              </p>
            )}
            {error && (
              <div
                className="mt-3 flex flex-wrap items-center gap-2 text-sm text-destructive"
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
                      void request(() => service.latestCleanup(projectId));
                    }
                  }}
                >
                  重试请求
                </Button>
              </div>
            )}
            <div
              className="mt-3 text-sm text-muted-foreground"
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
              <ul className="mt-3 max-h-56 overflow-auto divide-y divide-border rounded-md border border-border">
                {job.candidates.map((candidate) => (
                  <li
                    key={candidate.assetId}
                    className="flex justify-between gap-3 px-3 py-2 text-sm"
                  >
                    <span className="min-w-0 break-all">{candidate.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {candidateLabels[candidate.state]}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {job && (page.length > 0 || job.nextAfter) && (
              <nav aria-label="清理候选分页" className="mt-2 flex gap-2">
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
              <p className="mt-4 rounded-md bg-warning-surface p-3 text-sm text-warning-surface-foreground">
                确认后，系统会复核这 {job?.candidateCount}{" "}
                项候选，永久删除仍无引用的素材及其全部版本和源文件。仅保存在浏览器中的草稿及外部直接链接可能需要重选素材。
              </p>
            )}
            {loaded && (!archived || job?.state === "failed") && (
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                {startAvailable && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={start}
                  >
                    开始扫描
                  </Button>
                )}
                {(job?.state === "scanning" ||
                  job?.state === "awaiting_confirmation") &&
                  !confirming && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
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
                        size="sm"
                        onClick={() => setConfirming(false)}
                      >
                        取消确认
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={busy}
                        onClick={() => act("confirm")}
                      >
                        确认永久清理
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => setConfirming(true)}
                    >
                      查看永久清理说明
                    </Button>
                  ))}
                {job?.state === "failed" && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => act("retry")}
                  >
                    重试回收
                  </Button>
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
