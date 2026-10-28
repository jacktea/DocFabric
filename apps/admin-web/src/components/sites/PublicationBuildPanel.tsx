import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PublicationBuild,
  SiteService,
} from "../../services/siteService.ts";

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
const button =
  "rounded-lg border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40";
function buildError(error: unknown, fallback: string): Error {
  return error instanceof TypeError
    ? new Error("无法连接服务，请检查网络后重试。")
    : error instanceof Error
      ? error
      : new Error(fallback);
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
    <section
      className="rounded-xl border border-indigo-200 bg-white p-4 space-y-4"
      aria-label="候选构建"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-slate-900">候选构建</h3>
          <p className="mt-1 text-sm text-slate-600">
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
            刷新构建
          </button>
          <button
            className={button + " text-indigo-700"}
            disabled={busy || archived || loading}
            onClick={() => void queue(null)}
          >
            {busy ? "处理中…" : "构建此快照"}
          </button>
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={autoActivate}
          disabled={busy || archived}
          onChange={(e) => setAutoActivate(e.target.checked)}
        />
        <span>
          本次构建成功且无告警时自动激活（须在排队前选择；含告警保留候选等待确认）
        </span>
      </label>
      {error ? (
        <div
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800"
        >
          {error.message}
          <button className={button + " ml-3"} onClick={() => void load()}>
            重新加载构建
          </button>
        </div>
      ) : null}
      {loading ? (
        <p role="status">正在加载构建…</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-slate-500">
          尚无构建。选择“构建此快照”生成候选制品。
        </p>
      ) : (
        <>
          <div className="max-h-48 overflow-auto">
            <ul className="space-y-2">
              {items.map((item) => (
                <li key={item.buildId}>
                  <button
                    className={
                      button +
                      " w-full text-left " +
                      (item.buildId === current?.buildId
                        ? "border-indigo-400 bg-indigo-50"
                        : "")
                    }
                    onClick={() => setSelected(item.buildId)}
                    aria-pressed={item.buildId === current?.buildId}
                  >
                    <span className="block break-all font-mono text-xs">
                      {item.buildId}
                    </span>
                    <span className="mt-1 block text-xs">
                      {labels[item.state]} ·{" "}
                      {new Date(item.createdAt).toLocaleString("zh-CN")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {current ? (
            <div className="space-y-3">
              <p
                role="status"
                className={
                  "font-semibold " +
                  (current.state === "failed"
                    ? "text-rose-700"
                    : "text-indigo-700")
                }
              >
                {labels[current.state]}
              </p>
              {current.retryOf ? (
                <p className="break-all text-xs text-slate-500">
                  重试来源：{current.retryOf}
                </p>
              ) : null}
              {current.warnings.length ? (
                <ul className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                  {current.warnings.map((w) => (
                    <li key={w}>{warnings[w] ?? w}</li>
                  ))}
                </ul>
              ) : null}
              <ol
                aria-label="构建阶段"
                className="space-y-1 border-l-2 border-indigo-100 pl-4 text-xs text-slate-600"
              >
                {current.history.map((step, i) => (
                  <li key={i}>
                    {labels[step.state]} ·{" "}
                    {new Date(step.at).toLocaleTimeString("zh-CN")}
                  </li>
                ))}
              </ol>
              {current.error ? (
                <div
                  role="alert"
                  className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800"
                >
                  {errors[current.error] ?? current.error}
                  <button
                    className={button + " mt-2 block"}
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
                <div className="space-y-2 rounded-lg bg-emerald-50 p-3">
                  <p className="text-sm text-emerald-800">
                    候选制品已保存 ·{" "}
                    {current.artifact.byteSize.toLocaleString()} 字节
                  </p>
                  <p className="break-all font-mono text-xs text-slate-600">
                    SHA-256 {current.artifact.sha256}
                  </p>
                  <button
                    className={button}
                    disabled={busy}
                    onClick={() => void download(current)}
                  >
                    下载候选制品
                  </button>
                  <p className="text-xs text-slate-500">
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
