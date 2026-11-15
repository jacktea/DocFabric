import { useEffect, useRef, useState } from "react";
import type {
  ActivationComparison,
  PublicationBuild,
  SiteService,
} from "../../services/siteService.ts";
import { Icon } from "../common/Icon.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { activationChanges, ACTIVATION_WARNINGS } from "./siteActivation.ts";
import { summaryRows } from "./sitePublications.ts";
const button = "console-button text-xs";
const autoLabels: Record<string, string> = {
  not_requested: "排队时未选择自动激活",
  pending: "已勾选，等待构建成功后检查",
  activated: "已自动激活",
  warnings: "存在告警，保留候选等待显式确认",
  superseded: "线上基线已变化，需重新比较后显式激活",
  build_failed: "构建失败，未激活",
  unavailable: "激活准入或制品校验失败，当前线上版本保留",
};
function snapshotCard({
  label,
  tone,
  snapshot,
  candidate,
}: {
  label: string;
  tone: "live" | "candidate";
  snapshot: ActivationComparison["target"] | null;
  candidate: PublicationBuild | null;
}) {
  return (
    <article
      className={`min-w-0 rounded-lg border p-3 ${
        tone === "live"
          ? "border-emerald-200 bg-emerald-50/40"
          : "border-brand-200 bg-brand-50/40"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-slate-800">{label}</h4>
        <span
          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
            tone === "live"
              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
              : "border-brand-200 bg-brand-50 text-brand-700"
          }`}
        >
          <span
            className={`h-1 w-1 rounded-full ${
              tone === "live" ? "bg-emerald-500" : "bg-brand-600"
            }`}
          />
          {tone === "live" ? "当前线上" : "候选待核对"}
        </span>
      </div>
      {snapshot ? (
        <>
          <p className="mt-2 break-all font-mono text-[11px] font-medium text-slate-800">
            {snapshot.publicationId}
          </p>
          <p className="mt-0.5 break-all font-mono text-[10px] text-slate-500">
            {candidate?.buildId ?? "无精确构建"}
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
            {summaryRows(snapshot.summary).map((r) => (
              <div key={r.label} title={r.hint}>
                <dt className="text-slate-500">{r.label}</dt>
                <dd className="font-medium text-slate-800">{r.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 flex items-start gap-1.5 text-[11px] text-amber-800">
            <Icon name="warning" size={13} className="mt-0.5 shrink-0" />
            告警：
            {candidate?.warnings
              .map((w) => ACTIVATION_WARNINGS[w] ?? w)
              .join("、") || "无"}
          </p>
          <details className="mt-3 text-[11px] text-slate-600">
            <summary className="cursor-pointer font-medium">
              查看完整固定快照
            </summary>
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[#0B0F19] p-2.5 text-[10px] leading-relaxed text-slate-100">
              {JSON.stringify(snapshot.manifest, null, 2)}
            </pre>
          </details>
          <details className="mt-2 text-[11px] text-slate-600">
            <summary className="cursor-pointer font-medium">
              冻结主题与制品摘要
            </summary>
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[#0B0F19] p-2.5 text-[10px] leading-relaxed text-slate-100">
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
        <p className="mt-3 rounded-lg border border-dashed border-[var(--console-line)] p-3 text-xs text-slate-500">
          尚无线上 Publication；本次激活会成为第一个线上版本。
        </p>
      )}
    </article>
  );
}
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
      className="space-y-4 rounded-lg border border-[var(--console-line)] bg-white p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            <Icon name="compare_arrows" size={17} className="text-brand-700" />
            发布详情与激活
          </h3>
          <p className="mt-1 text-xs text-slate-600">
            核对成功候选的内容、导航、素材与主题；确认后原子切换至本
            Publication。
          </p>
        </div>
        <button
          className={button}
          disabled={loading || busy}
          onClick={() => void load()}
        >
          <Icon name="compare_arrows" size={14} />
          {loading ? "正在比较…" : "比较当前与候选"}
        </button>
      </div>
      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}。请重新比较；当前线上指针由服务端原子保护。
        </div>
      ) : null}
      {success ? (
        <p
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          <Icon name="check_circle" size={16} />
          激活成功，线上指针已切换至精确成功候选。
        </p>
      ) : null}
      {comparison ? (
        <>
          <p className="flex items-center gap-1.5 text-xs text-slate-600">
            <Icon name="flag" size={13} className="text-slate-400" />
            {autoLabels[comparison.autoActivationStatus]}
          </p>
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
            {snapshotCard({
              label: "当前线上",
              tone: "live",
              snapshot: comparison.current,
              candidate: comparison.currentBuild,
            })}
            <div
              aria-hidden="true"
              className="flex items-center justify-center text-slate-400"
            >
              <Icon name="arrow_forward" size={18} />
            </div>
            {snapshotCard({
              label: "目标候选",
              tone: "candidate",
              snapshot: comparison.target,
              candidate: comparison.targetBuild,
            })}
          </div>
          <div className="rounded-lg border border-brand-200 bg-brand-50/60 p-3 text-xs text-slate-700">
            <h4 className="text-xs font-semibold text-slate-800">
              冻结内容差异
            </h4>
            <p className="mt-1">
              {activationChanges(comparison.current, comparison.target)
                .map((change) => `· ${change}`)
                .join(" ") || "内容及完整主题一致，仅切换精确构建制品"}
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
            className={button + " console-button-primary text-sm"}
            disabled={
              busy ||
              disabled ||
              comparison.currentBuild?.buildId === build.buildId
            }
            title={disabled ? "仅项目管理员或站点负责人可激活" : undefined}
            onClick={() => setConfirm(true)}
          >
            <Icon name="bolt" size={15} />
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
            <h3 className="flex items-center gap-2 font-semibold text-slate-900">
              <Icon name="bolt" size={18} className="text-brand-700" />
              确认激活 Publication
            </h3>
            <div className="rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-3 text-xs">
              <p className="break-all font-mono text-slate-600">
                当前：{comparison.current?.publicationId ?? "无"}
              </p>
              <p className="mt-1 break-all font-mono font-semibold text-slate-900">
                目标：{comparison.target.publicationId}
              </p>
              <p className="mt-1 break-all font-mono text-slate-600">
                精确构建：{comparison.targetBuild.buildId}
              </p>
            </div>
            {comparison.targetBuild.warnings.length ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                本候选含告警，请确认已核对隐藏、回退、归档来源和导航排除。
              </p>
            ) : null}
            <p className="text-sm text-slate-600">
              此操作切换完整不可变制品；若权限或线上基线已变化，将拒绝本次确认。
            </p>
            <div className="flex justify-end gap-2">
              <button
                className={button}
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                取消
              </button>
              <button
                className={button + " console-button-primary"}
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
