import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PublicationHistory,
  RollbackComparison,
  SiteService,
} from "../../services/siteService.ts";
import { Icon } from "../common/Icon.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { activationChanges } from "./siteActivation.ts";
import { rollbackDocumentChanges } from "./siteRollback.ts";
import { summaryRows } from "./sitePublications.ts";
const button = "console-button text-xs";
const reasons: Record<string, string> = {
  current: "当前激活制品",
  no_current: "尚无当前激活制品",
  not_succeeded: "构建未成功，无可回滚制品",
  artifact_unavailable: "当前或目标制品缺失或损坏",
};
function shortId(value: string, keep = 26): string {
  return value.length > keep ? `${value.slice(0, keep)}…` : value;
}
/** History is independent of the mutable draft and the selected build panel. */
export function PublicationHistoryPanel({
  siteId,
  client,
  disabled,
  onChanged,
}: {
  siteId: string;
  client: SiteService;
  disabled: boolean;
  onChanged: () => void;
}) {
  const [history, setHistory] = useState<PublicationHistory | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState<string | null>(null),
    [comparison, setComparison] = useState<RollbackComparison | null>(null),
    [comparing, setComparing] = useState(false),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false),
    [policy, setPolicy] = useState(false),
    [reason, setReason] = useState(""),
    [success, setSuccess] = useState(false);
  const generation = useRef(0),
    alive = useRef(true),
    key = useRef<string | null>(null),
    pendingBody = useRef<{
      token: string;
      policy: boolean;
      reason: string;
    } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);
  const load = useCallback(
    async (cursor?: string) => {
      const n = ++generation.current;
      setLoading(true);
      setError(null);
      setComparison(null);
      setConfirm(false);
      key.current = null;
      pendingBody.current = null;
      try {
        const r = await client.history(siteId, cursor);
        if (alive.current && n === generation.current) setHistory(r.value);
      } catch (e) {
        if (alive.current && n === generation.current) {
          setHistory(null);
          setError(e instanceof Error ? e.message : "历史加载失败");
        }
      } finally {
        if (alive.current && n === generation.current) setLoading(false);
      }
    },
    [siteId, client],
  );
  useEffect(() => {
    setHistory(null);
    setBusy(false);
    setComparing(false);
    setSuccess(false);
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  const compare = async (build: string) => {
    const n = ++generation.current;
    setComparing(true);
    setComparison(null);
    setError(null);
    setSuccess(false);
    setPolicy(false);
    setReason("");
    key.current = null;
    pendingBody.current = null;
    try {
      const r = await client.rollbackComparison(siteId, build);
      if (alive.current && n === generation.current) setComparison(r.value);
    } catch (e) {
      if (alive.current && n === generation.current)
        setError(e instanceof Error ? e.message : "回滚比较失败");
    } finally {
      if (alive.current && n === generation.current) setComparing(false);
    }
  };
  const rollback = async () => {
    if (!comparison) return;
    const n = ++generation.current;
    setBusy(true);
    setError(null);
    key.current ??= `rollback-${crypto.randomUUID()}`;
    pendingBody.current ??= {
      token: comparison.comparisonToken,
      policy,
      reason,
    };
    const body = pendingBody.current;
    try {
      await client.rollback(
        siteId,
        comparison.targetBuild.buildId,
        body.token,
        body.policy,
        body.reason,
        key.current,
      );
      if (!alive.current || n !== generation.current) return;
      setConfirm(false);
      setSuccess(true);
      setBusy(false);
      await load();
      if (alive.current && generation.current === n + 1) onChanged();
    } catch (e) {
      if (!alive.current || n !== generation.current) return;
      setConfirm(false);
      setError(e instanceof Error ? e.message : "回滚失败");
      const status = (e as Error & { status?: number }).status;
      if (status && status < 500) {
        setComparison(null);
        key.current = null;
        pendingBody.current = null;
      }
    } finally {
      if (alive.current && n === generation.current) setBusy(false);
    }
  };
  const documentChanges = comparison
    ? rollbackDocumentChanges(comparison.current, comparison.target)
    : [];
  return (
    <section
      aria-label="发布历史与回滚"
      className="console-panel space-y-4 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--console-line)] pb-3">
        <div>
          <h3 className="console-section-title text-sm">发布历史与回滚</h3>
          <p className="mt-1 text-xs text-slate-600">
            复用保留的完整历史制品，切换当前激活
            Publication；草稿、编校状态与历史记录保持独立。
          </p>
        </div>
        <button
          className={button}
          disabled={loading || busy || comparing}
          onClick={() => void load()}
        >
          <Icon name="refresh" size={14} />
          刷新发布历史
        </button>
      </div>
      {loading ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-slate-500"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-600" />
          正在加载发布历史…
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}。请重新加载比较，核对当前激活制品。
        </p>
      ) : null}
      {success ? (
        <p
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          <Icon name="check_circle" size={16} />
          回滚成功，已复用历史制品并追加切换记录。
        </p>
      ) : null}
      {!loading && history ? (
        <>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-emerald-800">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              当前激活
            </span>
            <span className="break-all font-mono text-slate-700">
              Publication {history.currentPublicationId ?? "无"}
            </span>
            <span className="break-all font-mono text-slate-600">
              构建 {history.currentBuildId ?? "无"}
            </span>
          </div>
          {!history.items.length ? (
            <p className="rounded-lg border border-dashed border-[var(--console-line)] p-5 text-center text-sm text-slate-500">
              尚无构建发布历史。
            </p>
          ) : (
            <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
              {history.items.map((item) => (
                <article
                  key={item.build.buildId}
                  aria-label={`历史制品 ${item.build.buildId}`}
                  className={`min-w-0 space-y-2 rounded-lg border p-3 ${
                    item.isCurrent
                      ? "border-emerald-200 bg-emerald-50/40"
                      : "border-[var(--console-line)]"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-all font-mono text-[11px] font-medium text-slate-800">
                        {shortId(item.build.buildId, 30)}
                      </p>
                      <p className="break-all font-mono text-[10px] text-slate-500">
                        {item.snapshot.publicationId}
                      </p>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                        item.isCurrent
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : item.build.state === "succeeded"
                            ? "border-[var(--console-line)] bg-[var(--console-hover)] text-slate-600"
                            : "border-rose-200 bg-rose-50 text-rose-700"
                      }`}
                    >
                      <span
                        className={`h-1 w-1 rounded-full ${
                          item.isCurrent
                            ? "bg-emerald-500"
                            : item.build.state === "succeeded"
                              ? "bg-slate-400"
                              : "bg-rose-500"
                        }`}
                      />
                      {item.isCurrent
                        ? "当前激活"
                        : item.build.state === "succeeded"
                          ? "历史成功候选"
                          : "构建未成功"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    {summaryRows(item.snapshot.summary)
                      .filter((r) =>
                        ["可见文档", "导航树", "固定素材版本"].includes(
                          r.label,
                        ),
                      )
                      .map((r) => `${r.label} ${r.value}`)
                      .join(" · ")}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    发起人 {item.build.createdByUserId} ·{" "}
                    {new Date(item.build.createdAt).toLocaleString("zh-CN")} ·
                    制品
                    {item.artifactStatus === "available"
                      ? "保留完整"
                      : item.artifactStatus === "unavailable"
                        ? "缺失或损坏"
                        : "未生成"}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    激活记录 {item.activations.length} · 回滚记录{" "}
                    {item.rollbacks.length}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className={button}
                      disabled={
                        busy || comparing || disabled || !item.rollbackEligible
                      }
                      title={
                        disabled ? "仅项目管理员或站点负责人可回滚" : undefined
                      }
                      onClick={() => void compare(item.build.buildId)}
                    >
                      <Icon name="history" size={14} />
                      比较并回滚此制品
                    </button>
                    {item.disabledReason ? (
                      <span className="text-[11px] text-slate-500">
                        {reasons[item.disabledReason]}
                      </span>
                    ) : null}
                  </div>
                  <details className="text-[11px] text-slate-600">
                    <summary className="cursor-pointer font-medium">
                      查看精确制品与切换历史
                    </summary>
                    <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[#0B0F19] p-2.5 text-[10px] leading-relaxed text-slate-100">
                      {JSON.stringify(
                        {
                          artifact: item.build.artifact,
                          activations: item.activations,
                          rollbacks: item.rollbacks,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </article>
              ))}
            </div>
          )}
          {history.nextCursor ? (
            <button
              className={button}
              disabled={busy || comparing}
              onClick={() => void load(history.nextCursor!)}
            >
              下一页发布历史
            </button>
          ) : null}
        </>
      ) : null}
      {comparing ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-slate-500"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-600" />
          正在核对双方历史制品…
        </p>
      ) : null}
      {comparison ? (
        <div className="space-y-4 rounded-lg border border-brand-200 bg-brand-50/40 p-3 sm:p-4">
          <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            <Icon name="compare_arrows" size={16} className="text-brand-700" />
            回滚快照差异审查
          </h4>
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center">
            {[
              {
                label: "当前线上",
                p: comparison.current,
                b: comparison.currentBuild,
              },
              {
                label: "历史回滚目标",
                p: comparison.target,
                b: comparison.targetBuild,
              },
            ].map(({ label, p, b }, index) => (
              <div key={label} className="contents">
                {index === 1 ? (
                  <div
                    aria-hidden="true"
                    className="flex items-center justify-center text-slate-400"
                  >
                    <Icon name="arrow_forward" size={18} />
                  </div>
                ) : null}
                <article className="min-w-0 rounded-lg border border-[var(--console-line)] bg-white p-3">
                  <h5 className="text-xs font-semibold text-slate-800">
                    {label}
                  </h5>
                  <p className="mt-2 break-all font-mono text-[11px] font-medium text-slate-800">
                    {p.publicationId}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-[10px] text-slate-500">
                    {b.buildId}
                  </p>
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-500">
                    SHA-256 {b.artifact?.sha256 ?? "缺失"}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-600">
                    {summaryRows(p.summary)
                      .map((r) => `${r.label} ${r.value}`)
                      .join(" · ")}
                  </p>
                  <details className="mt-2 text-[11px] text-slate-600">
                    <summary className="cursor-pointer font-medium">
                      查看完整冻结快照与主题
                    </summary>
                    <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[#0B0F19] p-2.5 text-[10px] leading-relaxed text-slate-100">
                      {JSON.stringify(
                        {
                          manifest: p.manifest,
                          effectiveTheme: p.effectiveTheme,
                        },
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </article>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-700">
            内容、导航和完整主题差异：
            {activationChanges(comparison.current, comparison.target).join(
              "、",
            ) || "一致，仅切换精确制品"}
          </p>
          <div className="rounded-lg border border-[var(--console-line)] bg-white p-3 text-xs">
            <h5 className="text-xs font-semibold text-slate-800">
              文档修订与路由变化
            </h5>
            {documentChanges.length ? (
              <ul className="mt-2 space-y-1 break-words text-slate-700">
                {documentChanges.map((change, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-400" />
                    {change}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-slate-600">文档固定修订与路由一致。</p>
            )}
          </div>
          <div className="space-y-1.5 rounded-lg border border-[var(--console-line)] bg-white p-3 text-xs text-slate-700">
            <h5 className="text-xs font-semibold text-slate-800">
              访问配置与 Audience 分类
            </h5>
            <p className="break-all font-mono text-[10px] text-slate-600">
              当前：{JSON.stringify(comparison.currentPolicy)}
            </p>
            <p className="break-all font-mono text-[10px] text-slate-600">
              目标：{JSON.stringify(comparison.targetPolicy)}
            </p>
            <p
              className={
                comparison.policyChanged
                  ? "rounded-md border border-amber-200 bg-amber-50 p-2 text-amber-900"
                  : "text-slate-600"
              }
            >
              {comparison.policyChanged
                ? "访问配置或内容分类有变化，回滚前必须额外确认。"
                : "访问配置与内容分类一致。"}{" "}
              Audience 是分类标签；历史风险确认固定于快照。
            </p>
          </div>
          <button
            className={button + " console-button-primary text-sm"}
            disabled={busy || disabled}
            title={disabled ? "仅项目管理员或站点负责人可回滚" : undefined}
            onClick={() => setConfirm(true)}
          >
            <Icon name="restore" size={15} />
            重新激活历史制品
          </button>
        </div>
      ) : null}
      {confirm && comparison ? (
        <OverlayDialog
          label="确认回滚历史制品"
          onClose={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <div className="space-y-4 p-5">
            <h3 className="flex items-center gap-2 font-semibold text-slate-900">
              <Icon name="restore" size={18} className="text-brand-700" />
              确认回滚历史制品
            </h3>
            <div className="rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-3 text-xs">
              <p className="break-all font-mono text-slate-600">
                从 {comparison.currentBuild.buildId}
              </p>
              <p className="mt-1 break-all font-mono font-semibold text-slate-900">
                切换至 {comparison.targetBuild.buildId}
              </p>
            </div>
            <p className="text-sm leading-relaxed text-slate-600">
              回滚复用完整历史包，不重新构建；源草稿与未发布审核保持独立。已移除历史
              URL 不保证自动重定向。
            </p>
            {comparison.policyChanged ? (
              <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={policy}
                  disabled={busy || !!pendingBody.current}
                  onChange={(e) => setPolicy(e.target.checked)}
                />
                我已核对访问配置与 Audience 分类差异，确认回滚后的公开内容范围。
              </label>
            ) : null}
            <label className="block text-xs text-slate-700">
              回滚原因（选填，最多 500 字）
              <textarea
                className="console-input mt-1 w-full p-2 text-xs"
                value={reason}
                maxLength={500}
                disabled={busy || !!pendingBody.current}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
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
                disabled={busy || (comparison.policyChanged && !policy)}
                onClick={() => void rollback()}
              >
                {busy ? "回滚中…" : "确认回滚"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      ) : null}
    </section>
  );
}
