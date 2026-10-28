import { useEffect, useRef, useState } from "react";
import type {
  ActivationComparison,
  PublicationBuild,
  SiteService,
} from "../../services/siteService.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { activationChanges, ACTIVATION_WARNINGS } from "./siteActivation.ts";
import { summaryRows } from "./sitePublications.ts";
const button =
  "rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-40 hover:bg-slate-50";
const autoLabels: Record<string, string> = {
  not_requested: "排队时未选择自动激活",
  pending: "已勾选，等待构建成功后检查",
  activated: "已自动激活",
  warnings: "存在告警，保留候选等待显式确认",
  superseded: "线上基线已变化，需重新比较后显式激活",
  build_failed: "构建失败，未激活",
  unavailable: "激活准入或制品校验失败，当前线上版本保留",
};
export function PublicationActivationPanel({
  siteId,
  build,
  client,
  disabled,
  onActivated,
}: {
  siteId: string;
  build: PublicationBuild;
  client: SiteService;
  disabled: boolean;
  onActivated: () => void;
}) {
  const [comparison, setComparison] = useState<ActivationComparison | null>(
      null,
    ),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [confirm, setConfirm] = useState(false),
    [success, setSuccess] = useState(false);
  const generation = useRef(0),
    key = useRef<string | null>(null),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);
  useEffect(() => {
    setComparison(null);
    setError(null);
    setSuccess(false);
    key.current = null;
    generation.current++;
  }, [build.buildId]);
  const load = async () => {
    const n = ++generation.current;
    setLoading(true);
    setComparison(null);
    setError(null);
    setSuccess(false);
    key.current = null;
    try {
      const r = await client.activationComparison(siteId, build.buildId);
      if (alive.current && n === generation.current) setComparison(r.value);
    } catch (e) {
      if (alive.current && n === generation.current)
        setError(e instanceof Error ? e.message : "比较加载失败");
    } finally {
      if (alive.current && n === generation.current) setLoading(false);
    }
  };
  const activate = async () => {
    if (!comparison) return;
    setBusy(true);
    setError(null);
    key.current ??= `activate-${crypto.randomUUID()}`;
    try {
      await client.activate(
        siteId,
        build.buildId,
        comparison.comparisonToken,
        key.current,
      );
      if (!alive.current) return;
      setConfirm(false);
      setComparison(null);
      setSuccess(true);
      onActivated();
    } catch (e) {
      if (!alive.current) return;
      setConfirm(false);
      setError(e instanceof Error ? e.message : "激活失败");
      const status = (e as Error & { status?: number }).status;
      if (status && status < 500) {
        setComparison(null);
        key.current = null;
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return (
    <section
      aria-label="发布详情与激活"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold text-slate-900">发布详情与激活</h3>
        <button
          className={button}
          disabled={loading || busy}
          onClick={() => void load()}
        >
          {loading ? "正在比较…" : "比较当前与候选"}
        </button>
      </div>
      <p className="text-sm text-slate-600">
        核对成功候选的内容、导航、素材与主题；确认后原子切换至本 Publication。
      </p>
      {error ? (
        <div
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}。请重新比较；当前线上指针由服务端原子保护。
        </div>
      ) : null}
      {success ? (
        <p
          role="status"
          className="rounded-lg bg-emerald-50 p-3 text-emerald-800"
        >
          激活成功，线上指针已切换至精确成功候选。
        </p>
      ) : null}
      {comparison ? (
        <>
          <p className="text-sm text-slate-600">
            {autoLabels[comparison.autoActivationStatus]}
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            {[
              {
                label: "当前线上",
                snapshot: comparison.current,
                candidate: comparison.currentBuild,
              },
              {
                label: "目标候选",
                snapshot: comparison.target,
                candidate: comparison.targetBuild,
              },
            ].map(({ label, snapshot, candidate }) => (
              <article
                key={label}
                className="min-w-0 rounded-lg border border-slate-200 p-3"
              >
                <h4 className="font-semibold">{label}</h4>
                {snapshot ? (
                  <>
                    <p className="mt-2 break-all font-mono text-xs">
                      {snapshot.publicationId}
                    </p>
                    <p className="mt-1 break-all font-mono text-xs text-slate-500">
                      {candidate?.buildId}
                    </p>
                    <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                      {summaryRows(snapshot.summary).map((r) => (
                        <div key={r.label}>
                          <dt className="text-slate-500">{r.label}</dt>
                          <dd>{r.value}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-3 text-xs text-amber-800">
                      告警：
                      {candidate?.warnings
                        .map((w) => ACTIVATION_WARNINGS[w] ?? w)
                        .join("、") || "无"}
                    </p>
                    <details className="mt-3 text-xs">
                      <summary>查看完整固定快照</summary>
                      <pre className="mt-2 max-h-64 overflow-auto">
                        {JSON.stringify(snapshot.manifest, null, 2)}
                      </pre>
                    </details>
                    <details className="mt-3 text-xs">
                      <summary>冻结主题与制品摘要</summary>
                      <pre className="overflow-auto">
                        {JSON.stringify(
                          {
                            effectiveTheme: snapshot.effectiveTheme,
                            artifact: candidate?.artifact,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-slate-500">
                    尚无线上 Publication
                  </p>
                )}
              </article>
            ))}
          </div>
          <div className="rounded-lg bg-indigo-50 p-3 text-sm text-indigo-900">
            <h4 className="font-semibold">冻结内容差异</h4>
            <p className="mt-1">
              {activationChanges(comparison.current, comparison.target).join(
                "、",
              ) || "内容及完整主题一致，仅切换精确构建制品"}
            </p>
            <p className="mt-2 text-amber-900">
              新增告警：
              {comparison.targetBuild.warnings
                .filter((w) => !comparison.currentBuild?.warnings.includes(w))
                .map((w) => ACTIVATION_WARNINGS[w] ?? w)
                .join("、") || "无"}
              ；已消除告警：
              {comparison.currentBuild?.warnings
                .filter((w) => !comparison.targetBuild.warnings.includes(w))
                .map((w) => ACTIVATION_WARNINGS[w] ?? w)
                .join("、") || "无"}
            </p>
          </div>
          <button
            className={button + " bg-indigo-600 text-white"}
            disabled={
              busy ||
              disabled ||
              comparison.currentBuild?.buildId === build.buildId
            }
            onClick={() => setConfirm(true)}
          >
            激活此候选
          </button>
        </>
      ) : !loading && !success ? (
        <p className="text-sm text-slate-500">
          加载比较后核对差异，再确认激活。
        </p>
      ) : null}
      {confirm && comparison ? (
        <OverlayDialog
          label="确认激活 Publication"
          onClose={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <div className="space-y-4 p-5">
            <h3 className="font-semibold">确认激活 Publication</h3>
            <p className="break-all text-sm">
              将当前线上 {comparison.current?.publicationId ?? "无"} 切换为{" "}
              {comparison.target.publicationId}。
            </p>
            {comparison.targetBuild.warnings.length ? (
              <p className="text-sm text-amber-800">
                本候选含告警，请确认已核对隐藏、回退、归档来源和导航排除。
              </p>
            ) : null}
            <p className="text-sm text-slate-600">
              此操作切换完整不可变制品；若权限或线上基线已变化，将拒绝本次确认。
            </p>
            <div className="flex gap-2">
              <button
                className={button}
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                取消
              </button>
              <button
                className={button + " bg-indigo-600 text-white"}
                disabled={busy}
                onClick={() => void activate()}
              >
                {busy ? "激活中…" : "确认激活"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      ) : null}
    </section>
  );
}
