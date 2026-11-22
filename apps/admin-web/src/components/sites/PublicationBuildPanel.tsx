import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  PublicationBuild,
  Site,
  SiteService,
} from "../../services/siteService.ts";
import { Button, Checkbox, ConsoleIcon, Label } from "@docfabric/ui";
import {
  AsyncState,
  CopyableId,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { PublicationActivationPanel } from "./PublicationActivationPanel.tsx";
import { buildSequenceMap, chronologicalIndexMap } from "./sitePublications.ts";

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
  document_link_text_only: "部分文档链接目标不在本站发布范围，已保留作者文字",
  anchor_missing: "部分页内锚点在发布正文中不存在，已保留作者文字",
  excerpt_outside_sources: "部分段落摘录来自本站内容来源之外，已冻结内容",
  excerpt_scope_restricted: "部分摘录目标位于受限空间且未列入来源，摘录不可用",
  excerpt_unavailable: "部分段落摘录不可用（缺少已批准修订、块缺失或不可读取）",
  excerpt_binding_unsupported: "部分摘录目标块含素材、片段或引用，无法冻结",
  excerpt_audience_risk: "公开站点摘录含非 Public 受众内容，需风险确认",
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
function buildError(error: unknown, fallback: string): Error {
  return error instanceof TypeError
    ? new Error("无法连接服务，请检查网络后重试。")
    : error instanceof Error
      ? error
      : new Error(fallback);
}
function StateBadge({ state }: { state: PublicationBuild["state"] }) {
  return (
    <StatusBadge
      tone={
        state === "failed"
          ? "danger"
          : state === "succeeded"
            ? "success"
            : "accent"
      }
      dot
    >
      {labels[state]}
    </StatusBadge>
  );
}
export function PublicationBuildPanel({
  siteId,
  publicationId,
  client,
  archived,
  liveSite,
  onOpenEntrypoints,
  onActivated,
}: {
  siteId: string;
  publicationId: string;
  client: SiteService;
  archived: boolean;
  /** Current Site read model, used by the activation success feedback. */
  liveSite?: Site;
  onOpenEntrypoints?: () => void;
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
  const fallbackBuildSeq = useMemo(
    () => chronologicalIndexMap(items, (item) => item.buildId),
    [items],
  );
  const buildSeq = useMemo(
    () => buildSequenceMap(items, fallbackBuildSeq),
    [items, fallbackBuildSeq],
  );
  const orderedItems = useMemo(
    () =>
      [...items].sort(
        (a, b) =>
          (b.buildNo ?? buildSeq.get(b.buildId) ?? 0) -
          (a.buildNo ?? buildSeq.get(a.buildId) ?? 0),
      ),
    [items, buildSeq],
  );
  const current =
    orderedItems.find((x) => x.buildId === selected) ?? orderedItems[0];
  const currentSeq = current
    ? (current.buildNo ?? buildSeq.get(current.buildId))
    : undefined;
  return (
    <Section
      title="候选构建"
      description="构建固定快照与资源；成功后等待激活，当前线上内容保持不变。"
      ariaLabel="候选构建"
      actions={
        <>
          <Button
            ref={refresh}
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void load()}
          >
            <ConsoleIcon name="refresh" size={14} />
            刷新构建
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || archived || loading}
            title={archived ? "站点已归档或当前账号无发布权限" : undefined}
            onClick={() => void queue(null)}
          >
            <ConsoleIcon name="build" size={14} />
            {busy ? "处理中…" : "构建此快照"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Label
          htmlFor="build-auto-activate"
          className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 p-3 text-xs leading-relaxed text-secondary-foreground"
        >
          <Checkbox
            id="build-auto-activate"
            className="mt-0.5"
            checked={autoActivate}
            disabled={busy || archived}
            onCheckedChange={(checked) => setAutoActivate(checked === true)}
          />
          <span>
            <span className="font-medium text-foreground">
              本次构建成功且无告警时自动激活
            </span>
            （须在排队前选择；含告警保留候选等待确认）
          </span>
        </Label>
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive-border bg-destructive-surface p-3 text-sm text-destructive-surface-foreground"
          >
            <ConsoleIcon name="error" size={16} className="shrink-0" />
            <span className="min-w-0 flex-1">{error.message}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void load()}
            >
              重新加载构建
            </Button>
          </div>
        ) : null}
        {loading ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在加载构建…"
          />
        ) : items.length === 0 ? (
          <AsyncState
            state="empty"
            variant="compact"
            title="尚无构建"
            description="选择“构建此快照”生成候选制品。"
          />
        ) : (
          <>
            <div
              role="region"
              aria-label="构建列表"
              tabIndex={0}
              className="max-h-56 space-y-2 overflow-auto pr-1 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
            >
              {orderedItems.map((item) => {
                const isCurrent = item.buildId === current?.buildId;
                const number = item.buildNo ?? buildSeq.get(item.buildId);
                return (
                  <div
                    key={item.buildId}
                    className={`rounded-xl border transition-colors ${
                      isCurrent
                        ? "border-primary/35 bg-accent"
                        : "border-border/70 hover:bg-muted/60"
                    }`}
                  >
                    <button
                      type="button"
                      data-build-id={item.buildId}
                      className="w-full rounded-t-xl px-3 pt-2.5 pb-1.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setSelected(item.buildId)}
                      aria-pressed={isCurrent}
                    >
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">
                          构建 #{number ?? "—"}
                        </span>
                        <StateBadge state={item.state} />
                      </span>
                      <span className="mt-1 block text-[11px] text-muted-foreground">
                        {new Date(item.createdAt).toLocaleString("zh-CN")}
                      </span>
                    </button>
                    <div className="border-t border-border/50 px-3 py-1.5">
                      <CopyableId
                        value={item.buildId}
                        label={`构建 #${number ?? ""} ID`}
                        truncate={{ head: 8, tail: 4 }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            {current ? (
              <div className="space-y-3">
                <div
                  role="status"
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm font-medium text-foreground"
                >
                  <span className="font-semibold">
                    {currentSeq ? `构建 #${currentSeq}` : "当前构建"}
                  </span>
                  <StateBadge state={current.state} />
                  <CopyableId
                    value={current.buildId}
                    label="构建 ID"
                    className="ml-auto"
                  />
                </div>
                {current.retryOf ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>重试来源：</span>
                    <CopyableId
                      value={current.retryOf}
                      label="重试来源构建 ID"
                    />
                  </div>
                ) : null}
                {current.warnings.length ? (
                  <ul className="space-y-1 rounded-xl border border-warning-border bg-warning-surface p-3 text-xs text-warning-surface-foreground">
                    {current.warnings.map((w) => (
                      <li key={w} className="flex items-start gap-2">
                        <ConsoleIcon
                          name="warning"
                          size={14}
                          className="mt-0.5 shrink-0"
                        />
                        {warnings[w] ?? w}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="rounded-xl border border-border p-3">
                  <h4 className="text-[11px] font-semibold text-secondary-foreground">
                    构建阶段
                  </h4>
                  <ol aria-label="构建阶段" className="mt-2 space-y-1.5">
                    {current.history.map((step, i) => {
                      const last = i === current.history.length - 1;
                      return (
                        <li
                          key={i}
                          className="flex items-center gap-2.5 text-xs text-secondary-foreground"
                        >
                          <span
                            className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${
                              last
                                ? step.state === "failed"
                                  ? "border-destructive-border bg-destructive-surface text-destructive-surface-foreground"
                                  : "border-success-border bg-success-surface text-success-surface-foreground"
                                : "border-border bg-surface text-muted-foreground"
                            }`}
                          >
                            {last && step.state !== "failed" ? (
                              <ConsoleIcon name="check" size={10} />
                            ) : last ? (
                              <ConsoleIcon name="close" size={10} />
                            ) : (
                              <span className="size-1 rounded-full bg-current" />
                            )}
                          </span>
                          <span
                            className={
                              last ? "font-medium text-foreground" : ""
                            }
                          >
                            {labels[step.state]}
                          </span>
                          <span className="ml-auto font-mono text-[10px] text-muted-foreground">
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
                    className="space-y-2 rounded-xl border border-destructive-border bg-destructive-surface p-3 text-sm text-destructive-surface-foreground"
                  >
                    <p className="flex items-start gap-2">
                      <ConsoleIcon
                        name="error"
                        size={16}
                        className="mt-0.5 shrink-0"
                      />
                      {errors[current.error] ?? current.error}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy || archived}
                      onClick={() => void queue(current.buildId)}
                    >
                      重试此构建
                    </Button>
                  </div>
                ) : null}
                {current.state === "succeeded" ? (
                  <PublicationActivationPanel
                    key={current.buildId}
                    siteId={siteId}
                    build={current}
                    client={client}
                    disabled={archived}
                    liveSite={liveSite}
                    onOpenEntrypoints={onOpenEntrypoints}
                    onActivated={onActivated}
                  />
                ) : null}
                {current.artifact ? (
                  <div className="space-y-2 rounded-xl border border-success-border bg-success-surface p-3">
                    <p className="flex items-center gap-2 text-sm font-medium text-success-surface-foreground">
                      <ConsoleIcon name="inventory_2" size={16} />
                      候选制品已保存 ·{" "}
                      {current.artifact.byteSize.toLocaleString()} 字节
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-secondary-foreground">
                      <span className="font-medium">SHA-256</span>
                      <CopyableId
                        value={current.artifact.sha256}
                        label="制品 SHA-256"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void download(current)}
                    >
                      <ConsoleIcon name="download" size={14} />
                      下载候选制品
                    </Button>
                    <p className="text-[11px] text-secondary-foreground">
                      制品包含固定快照与依赖资源；可在下方比较后显式激活。
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </Section>
  );
}
