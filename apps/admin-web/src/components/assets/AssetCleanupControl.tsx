import { useEffect, useRef, useState } from "react";
import type {
  AssetCleanupAction,
  AssetCleanupJob,
  HttpAssetService,
} from "../../services/assetService.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";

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

const button =
  "min-h-8 rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const primary = `${button} border-indigo-600 text-indigo-700`;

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
      <button
        type="button"
        className={button}
        onClick={() => {
          setPage([]);
          setError("");
          setLoaded(false);
          setOpen(true);
        }}
      >
        清理未使用素材
      </button>
      {open && (
        <OverlayDialog
          label="清理未使用素材"
          onClose={close}
          panelClassName="w-full max-w-xl max-h-[85dvh] overflow-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl"
        >
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-lg font-semibold text-slate-900">
              清理未使用素材
            </h2>
            <button type="button" className={button} onClick={close}>
              关闭
            </button>
          </div>
          {archived && (
            <p className="mt-3 text-sm text-slate-600">
              项目已归档，可以查看已有清理记录。
            </p>
          )}
          {error && (
            <div
              className="mt-3 flex flex-wrap items-center gap-2 text-sm text-rose-700"
              role="alert"
            >
              {error}
              <button
                type="button"
                className={button}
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
              </button>
            </div>
          )}
          <div
            className="mt-3 text-sm text-slate-700"
            role="status"
            aria-live="polite"
          >
            {!loaded && !error && <p>正在读取清理任务…</p>}
            {loaded && !job && <p>扫描项目中未被服务端保存内容引用的素材。</p>}
            {job && (
              <>
                <p className="font-medium">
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
            <ul className="mt-3 max-h-56 overflow-auto divide-y divide-slate-100 rounded-md border border-slate-200">
              {job.candidates.map((candidate) => (
                <li
                  key={candidate.assetId}
                  className="flex justify-between gap-3 px-3 py-2 text-sm"
                >
                  <span className="min-w-0 break-all">{candidate.name}</span>
                  <span className="shrink-0 text-xs text-slate-600">
                    {candidateLabels[candidate.state]}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {job && (page.length > 0 || job.nextAfter) && (
            <nav aria-label="清理候选分页" className="mt-2 flex gap-2">
              <button
                type="button"
                className={button}
                disabled={busy || page.length === 0}
                onClick={() => changePage(page.slice(0, -1))}
              >
                上一页
              </button>
              <button
                type="button"
                className={button}
                disabled={busy || !job.nextAfter}
                onClick={() =>
                  job.nextAfter && changePage([...page, job.nextAfter])
                }
              >
                下一页
              </button>
            </nav>
          )}
          {confirming && (
            <p className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
              确认后，系统会复核这 {job?.candidateCount}{" "}
              项候选，永久删除仍无引用的素材及其全部版本和源文件。仅保存在浏览器中的草稿及外部直接链接可能需要重选素材。
            </p>
          )}
          {loaded && (!archived || job?.state === "failed") && (
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {startAvailable && (
                <button
                  type="button"
                  className={primary}
                  disabled={busy}
                  onClick={start}
                >
                  开始扫描
                </button>
              )}
              {(job?.state === "scanning" ||
                job?.state === "awaiting_confirmation") &&
                !confirming && (
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => act("cancel")}
                  >
                    放弃本次扫描
                  </button>
                )}
              {job?.state === "awaiting_confirmation" &&
                (confirming ? (
                  <>
                    <button
                      ref={cancelConfirmation}
                      type="button"
                      className={button}
                      onClick={() => setConfirming(false)}
                    >
                      取消确认
                    </button>
                    <button
                      type="button"
                      className="min-h-8 rounded-md bg-rose-700 px-3 py-1 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
                      disabled={busy}
                      onClick={() => act("confirm")}
                    >
                      确认永久清理
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className={primary}
                    disabled={busy}
                    onClick={() => setConfirming(true)}
                  >
                    查看永久清理说明
                  </button>
                ))}
              {job?.state === "failed" && (
                <button
                  type="button"
                  className={primary}
                  disabled={busy}
                  onClick={() => act("retry")}
                >
                  重试回收
                </button>
              )}
            </div>
          )}
        </OverlayDialog>
      )}
    </>
  );
}
