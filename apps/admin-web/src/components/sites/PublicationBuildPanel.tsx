import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PublicationBuild,
  SiteService,
} from "../../services/siteService.ts";

import { Icon } from "../common/Icon.tsx";
import { PublicationActivationPanel } from "./PublicationActivationPanel.tsx";

const labels: Record<PublicationBuild["state"], string> = {
  queued: "排队中",
  resolving: "解析固定快照",
  validating: "验证固定资源",
  building: "构建候选制品",
  succeeded: "构建成功 · 请核对激活状态",
  failed: "构建失败",
};
const warnings: Record<string, string> = {
  hidden_content: "部分内容因缺少可用语言版本而隐藏",
  locale_fallback: "部分内容使用默认语言回退",
  archived_sources: "快照已排除归档来源",
  navigation_dropped: "部分导航页面已排除",
  cross_site_text_only: "部分跨站点引用仅保留文字，未生成跳转入口",
};
const errors: Record<string, string> = {
  SOURCE_ARCHIVED: "项目、站点或快照来源已归档，请重新检查来源。",
  AUTHORIZATION_CHANGED: "发起人的构建权限已变更。",
  RESOURCE_UNAVAILABLE: "固定版本资源暂时不可读取，恢复后可重试。",
  RESOURCE_INTEGRITY: "资源字节与快照摘要不一致，请检查资源。",
  SNAPSHOT_INVALID: "快照不符合候选构建要求。",
  BUILD_INTERRUPTED: "构建处理多次失败，已停止。服务恢复后可重试。",
  ARTIFACT_STORAGE: "候选制品保存或校验失败，恢复存储后可重试。",
};
const button = "console-button text-xs";
function buildError(error: unknown, fallback: string): Error {
  return error instanceof TypeError
    ? new Error("无法连接服务，请检查网络后重试。")
    : error instanceof Error
      ? error
      : new Error(fallback);
}
function shortId(value: string, keep = 22): string {
  return value.length > keep ? `${value.slice(0, keep)}…` : value;
}
function stateTone(state: PublicationBuild["state"]): string {
  if (state === "failed") return "border-rose-200 bg-rose-50 text-rose-800";
  if (state === "succeeded")
    return "border-emerald-200 bg-emerald-50 text-emerald-800";
  return "border-brand-200 bg-brand-50 text-brand-700";
}
function stateDot(state: PublicationBuild["state"]): string {
  if (state === "failed") return "bg-rose-500";
  if (state === "succeeded") return "bg-emerald-500";
  return "bg-brand-600";
}
export function PublicationBuildPanel({
  siteId,
  publicationId,
  client,
  archived,
  onActivated,
}: {
  siteId: string;
  publicationId: string;
  client: SiteService;
  archived: boolean;
  onActivated: () => void;
}) {
  const [items, setItems] = useState<PublicationBuild[]>([]),
    [selected, setSelected] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<Error | null>(null);
  const [autoActivate, setAutoActivate] = useState(false);
  const alive = useRef(true),
    generation = useRef(0),
    requestKey = useRef<{
      retryOf: string | null;
      autoActivate: boolean;
      key: string;
    } | null>(null),
    refresh = useRef<HTMLButtonElement>(null);
  const load = useCallback(async () => {
    const n = ++generation.current;
    try {
      const next = await client.builds(siteId, publicationId);
      if (alive.current && n === generation.current) {
        setItems(next);
        setError(null);
        if (next.some((x) => x.state === "succeeded")) onActivated();
      }
    } catch (e) {
      if (alive.current && n === generation.current)
        setError(buildError(e, "构建加载失败"));
    } finally {
      if (alive.current && n === generation.current) setLoading(false);
    }
  }, [client, siteId, publicationId]);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, [load]);
  const pending = items.some((x) => !["succeeded", "failed"].includes(x.state));
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => void load(), 1500);
    return () => window.clearInterval(timer);
  }, [pending, load]);
  const queue = async (retryOf: string | null) => {
    setBusy(true);
    setError(null);
    if (
      !requestKey.current ||
      requestKey.current.retryOf !== retryOf ||
      requestKey.current.autoActivate !== autoActivate
    )
      requestKey.current = {
        retryOf,
        autoActivate,
        key: `build-${crypto.randomUUID()}`,
      };
    try {
      const result = await client.createActivationBuild(
        siteId,
        publicationId,
        requestKey.current.key,
        retryOf,
        autoActivate,
      );
      if (!alive.current) return;
      requestKey.current = null;
      setSelected(result.value.buildId);
      await load();
    } catch (e) {
      if (alive.current) setError(buildError(e, "构建排队失败"));
    } finally {
      if (alive.current) {
        setBusy(false);
        requestAnimationFrame(() => {
          if (alive.current) refresh.current?.focus();
        });
      }
    }
  };
  const download = async (build: PublicationBuild) => {
    setBusy(true);
    try {
      const result = await client.buildContent(siteId, build.buildId);
      if (!alive.current) return;
      const bytes = Uint8Array.from(atob(result.value.contentBase64), (c) =>
        c.charCodeAt(0),
      );
      const url = URL.createObjectURL(
        new Blob([bytes], { type: result.value.mediaType }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `${build.buildId}.zip`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (alive.current) setError(buildError(e, "制品下载失败"));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const current = items.find((x) => x.buildId === selected) ?? items.at(-1);
  return (
    <section className="console-panel space-y-4 p-4" aria-label="候选构建">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--console-line)] pb-3">
        <div>
          <h3 className="console-section-title text-sm">候选构建</h3>
          <p className="mt-1 text-xs text-slate-600">
            构建固定快照与资源；成功后等待激活，当前线上内容保持不变。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            ref={refresh}
            className={button}
            disabled={busy}
            onClick={() => void load()}
          >
            <Icon name="refresh" size={14} />
            刷新构建
          </button>
          <button
            className={button + " console-button-primary"}
            disabled={busy || archived || loading}
            title={archived ? "站点已归档或当前账号无发布权限" : undefined}
            onClick={() => void queue(null)}
          >
            <Icon name="build" size={14} />
            {busy ? "处理中…" : "构建此快照"}
          </button>
        </div>
      </div>
      <label className="flex items-start gap-2.5 rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-3 text-xs leading-relaxed text-slate-700">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={autoActivate}
          disabled={busy || archived}
          onChange={(e) => setAutoActivate(e.target.checked)}
        />
        <span>
          <span className="font-medium text-slate-800">
            本次构建成功且无告警时自动激活
          </span>
          （须在排队前选择；含告警保留候选等待确认）
        </span>
      </label>
      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          <Icon name="error" size={16} className="shrink-0" />
          <span className="min-w-0 flex-1">{error.message}</span>
          <button className={button} onClick={() => void load()}>
            重新加载构建
          </button>
        </div>
      ) : null}
      {loading ? (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-slate-500"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-600" />
          正在加载构建…
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--console-line)] p-5 text-center text-sm text-slate-500">
          尚无构建。选择“构建此快照”生成候选制品。
        </p>
      ) : (
        <>
          <div className="max-h-48 space-y-1.5 overflow-auto pr-1">
            {items.map((item) => {
              const isCurrent = item.buildId === current?.buildId;
              return (
                <button
                  key={item.buildId}
                  className={`w-full rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                    isCurrent
                      ? "border-brand-300 bg-brand-50"
                      : "border-transparent hover:bg-[var(--console-hover)]"
                  }`}
                  onClick={() => setSelected(item.buildId)}
                  aria-pressed={isCurrent}
                >
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="break-all font-mono text-[11px] font-medium text-slate-700">
                      {shortId(item.buildId, 26)}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${stateTone(item.state)}`}
                    >
                      <span
                        className={`h-1 w-1 rounded-full ${stateDot(item.state)}`}
                      />
                      {labels[item.state]}
                    </span>
                  </span>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    {new Date(item.createdAt).toLocaleString("zh-CN")}
                  </span>
                </button>
              );
            })}
          </div>
          {current ? (
            <div className="space-y-3">
              <div
                role="status"
                className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium ${stateTone(current.state)}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${stateDot(current.state)}`}
                />
                {labels[current.state]}
                <span className="ml-auto font-mono text-[10px] font-normal opacity-70">
                  {current.buildId}
                </span>
              </div>
              {current.retryOf ? (
                <p className="break-all text-xs text-slate-500">
                  重试来源：{current.retryOf}
                </p>
              ) : null}
              {current.warnings.length ? (
                <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  {current.warnings.map((w) => (
                    <li key={w} className="flex items-start gap-2">
                      <Icon
                        name="warning"
                        size={14}
                        className="mt-0.5 shrink-0"
                      />
                      {warnings[w] ?? w}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="rounded-lg border border-[var(--console-line)] p-3">
                <h4 className="text-[11px] font-semibold text-slate-600">
                  构建阶段
                </h4>
                <ol aria-label="构建阶段" className="mt-2 space-y-1.5">
                  {current.history.map((step, i) => {
                    const last = i === current.history.length - 1;
                    return (
                      <li
                        key={i}
                        className="flex items-center gap-2.5 text-xs text-slate-600"
                      >
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                            last
                              ? stateTone(step.state)
                              : "border-[var(--console-line)] bg-white text-slate-400"
                          }`}
                        >
                          {last && step.state !== "failed" ? (
                            <Icon name="check" size={10} />
                          ) : last ? (
                            <Icon name="close" size={10} />
                          ) : (
                            <span className="h-1 w-1 rounded-full bg-current" />
                          )}
                        </span>
                        <span
                          className={last ? "font-medium text-slate-800" : ""}
                        >
                          {labels[step.state]}
                        </span>
                        <span className="ml-auto font-mono text-[10px] text-slate-500">
                          {new Date(step.at).toLocaleTimeString("zh-CN")}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </div>
              {current.error ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
                >
                  <p className="flex items-start gap-2">
                    <Icon name="error" size={16} className="mt-0.5 shrink-0" />
                    {errors[current.error] ?? current.error}
                  </p>
                  <button
                    className={button}
                    disabled={busy || archived}
                    onClick={() => void queue(current.buildId)}
                  >
                    重试此构建
                  </button>
                </div>
              ) : null}
              {current.state === "succeeded" ? (
                <PublicationActivationPanel
                  key={current.buildId}
                  siteId={siteId}
                  build={current}
                  client={client}
                  disabled={archived}
                  onActivated={onActivated}
                />
              ) : null}
              {current.artifact ? (
                <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                  <p className="flex items-center gap-2 text-sm font-medium text-emerald-800">
                    <Icon name="inventory_2" size={16} />
                    候选制品已保存 ·{" "}
                    {current.artifact.byteSize.toLocaleString()} 字节
                  </p>
                  <p className="break-all font-mono text-[11px] text-slate-600">
                    SHA-256 {current.artifact.sha256}
                  </p>
                  <button
                    className={button}
                    disabled={busy}
                    onClick={() => void download(current)}
                  >
                    <Icon name="download" size={14} />
                    下载候选制品
                  </button>
                  <p className="text-[11px] text-slate-600">
                    制品包含固定快照与依赖资源；可在下方比较后显式激活。
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
