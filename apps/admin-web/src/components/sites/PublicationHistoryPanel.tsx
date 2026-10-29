import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PublicationHistory,
  RollbackComparison,
  SiteService,
} from "../../services/siteService.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { activationChanges } from "./siteActivation.ts";
import { rollbackDocumentChanges } from "./siteRollback.ts";
import { summaryRows } from "./sitePublications.ts";
const button =
  "rounded-lg border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50 disabled:opacity-40";
const reasons: Record<string, string> = {
  current: "当前激活制品",
  no_current: "尚无当前激活制品",
  not_succeeded: "构建未成功，无可回滚制品",
  artifact_unavailable: "当前或目标制品缺失或损坏",
};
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
  return (
    <section
      aria-label="发布历史与回滚"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">发布历史与回滚</h3>
        <button
          className={button}
          disabled={loading || busy || comparing}
          onClick={() => void load()}
        >
          刷新发布历史
        </button>
      </div>
      <p className="text-sm text-slate-600">
        复用保留的完整历史制品，切换当前激活
        Publication；草稿、编校状态与历史记录保持独立。
      </p>
      {loading ? <p role="status">正在加载发布历史…</p> : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error}。请重新加载比较，核对当前激活制品。
        </p>
      ) : null}
      {success ? (
        <p
          role="status"
          className="rounded-lg bg-emerald-50 p-3 text-emerald-800"
        >
          回滚成功，已复用历史制品并追加切换记录。
        </p>
      ) : null}
      {!loading && history ? (
        <>
          <p className="break-all text-sm">
            当前激活 Publication：{history.currentPublicationId ?? "无"}
            ；精确构建：{history.currentBuildId ?? "无"}
          </p>
          {!history.items.length ? (
            <p>尚无构建发布历史。</p>
          ) : (
            <div className="max-h-96 space-y-3 overflow-y-auto pr-1">
              {history.items.map((item) => (
                <article
                  key={item.build.buildId}
                  aria-label={`历史制品 ${item.build.buildId}`}
                  className="min-w-0 space-y-2 rounded-lg border border-slate-200 p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-all font-mono text-xs">
                        {item.build.buildId}
                      </p>
                      <p className="break-all text-xs text-slate-500">
                        {item.snapshot.publicationId}
                      </p>
                    </div>
                    <span className="text-sm">
                      {item.isCurrent
                        ? "当前激活"
                        : item.build.state === "succeeded"
                          ? "历史成功候选"
                          : "构建未成功"}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    {summaryRows(item.snapshot.summary)
                      .filter((r) =>
                        ["可见文档", "导航树", "固定素材版本"].includes(
                          r.label,
                        ),
                      )
                      .map((r) => `${r.label} ${r.value}`)
                      .join(" · ")}
                  </p>
                  <p className="text-xs">
                    发起人：{item.build.createdByUserId} ·{" "}
                    {new Date(item.build.createdAt).toLocaleString()} · 制品
                    {item.artifactStatus === "available"
                      ? "保留完整"
                      : item.artifactStatus === "unavailable"
                        ? "缺失或损坏"
                        : "未生成"}
                  </p>
                  <p className="text-xs">
                    激活记录 {item.activations.length} · 回滚记录{" "}
                    {item.rollbacks.length}
                  </p>
                  <button
                    className={button}
                    disabled={
                      busy || comparing || disabled || !item.rollbackEligible
                    }
                    onClick={() => void compare(item.build.buildId)}
                  >
                    比较并回滚此制品
                  </button>
                  {item.disabledReason ? (
                    <p className="text-xs text-slate-500">
                      {reasons[item.disabledReason]}
                    </p>
                  ) : null}
                  <details className="text-xs">
                    <summary>查看精确制品与切换历史</summary>
                    <pre className="max-h-64 overflow-auto">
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
      {comparing ? <p role="status">正在核对双方历史制品…</p> : null}
      {comparison ? (
        <div className="space-y-4 rounded-lg border border-indigo-200 bg-indigo-50 p-4">
          <h4 className="font-semibold">回滚快照差异审查</h4>
          <div className="grid gap-3 md:grid-cols-2">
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
            ].map(({ label, p, b }) => (
              <article key={label} className="min-w-0 rounded-lg bg-white p-3">
                <h5>{label}</h5>
                <p className="break-all font-mono text-xs">{p.publicationId}</p>
                <p className="break-all font-mono text-xs">{b.buildId}</p>
                <p className="break-all text-xs">
                  SHA-256: {b.artifact?.sha256}
                </p>
                <p className="text-xs">
                  {summaryRows(p.summary)
                    .map((r) => `${r.label} ${r.value}`)
                    .join(" · ")}
                </p>
                <details className="text-xs">
                  <summary>查看完整冻结快照与主题</summary>
                  <pre className="max-h-64 overflow-auto">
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
            ))}
          </div>
          <p className="text-sm">
            内容、导航和完整主题差异：
            {activationChanges(comparison.current, comparison.target).join(
              "、",
            ) || "一致，仅切换精确制品"}
          </p>
          <div className="text-sm">
            <h5 className="font-semibold">文档修订与路由变化</h5>
            {rollbackDocumentChanges(comparison.current, comparison.target)
              .length ? (
              <ul className="mt-2 space-y-1 break-words">
                {rollbackDocumentChanges(
                  comparison.current,
                  comparison.target,
                ).map((change, i) => (
                  <li key={i}>{change}</li>
                ))}
              </ul>
            ) : (
              <p>文档固定修订与路由一致。</p>
            )}
          </div>
          <div className="space-y-2 text-sm">
            <h5>访问配置与 Audience 分类</h5>
            <p>
              当前：{JSON.stringify(comparison.currentPolicy)}；目标：
              {JSON.stringify(comparison.targetPolicy)}
            </p>
            <p>
              {comparison.policyChanged
                ? "访问配置或内容分类有变化，回滚前必须额外确认。"
                : "访问配置与内容分类一致。"}{" "}
              Audience 是分类标签；历史风险确认固定于快照。
            </p>
          </div>
          <button
            className={button + " bg-indigo-600 text-white"}
            disabled={busy || disabled}
            onClick={() => setConfirm(true)}
          >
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
            <h3 className="font-semibold">确认回滚历史制品</h3>
            <p className="break-all text-sm">
              从 {comparison.currentBuild.buildId} 切换至{" "}
              {comparison.targetBuild.buildId}。
            </p>
            <p className="text-sm">
              回滚复用完整历史包，不重新构建；源草稿与未发布审核保持独立。已移除历史
              URL 不保证自动重定向。
            </p>
            {comparison.policyChanged ? (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={policy}
                  disabled={busy || !!pendingBody.current}
                  onChange={(e) => setPolicy(e.target.checked)}
                />
                我已核对访问配置与 Audience 分类差异，确认回滚后的公开内容范围。
              </label>
            ) : null}
            <label className="block text-sm">
              回滚原因（选填，最多 500 字）
              <textarea
                className="mt-1 w-full rounded-lg border p-2"
                value={reason}
                maxLength={500}
                disabled={busy || !!pendingBody.current}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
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
