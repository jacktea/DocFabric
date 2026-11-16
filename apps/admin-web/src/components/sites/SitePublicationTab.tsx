import { PublicationReferenceDiagnostics } from "./PublicationReferenceDiagnostics.tsx";
import type { SiteRequestError } from "../../services/siteService.ts";
import { PublicationHistoryPanel } from "./PublicationHistoryPanel.tsx";
import { PublicationBuildPanel } from "./PublicationBuildPanel.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type PublicationSnapshot,
  type PublicationSnapshotDetail,
  type Site,
  type SiteService,
} from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import { Icon } from "../common/Icon.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import {
  issueLabel,
  manifestOutline,
  summaryRows,
} from "./sitePublications.ts";

const primaryClass =
  "console-button console-button-primary text-sm disabled:cursor-not-allowed";
const buttonClass = "console-button text-xs";

const TOKEN_LABELS: Record<string, string> = {
  brandPrimary: "品牌主色",
  pageBackground: "页面背景",
  bodyText: "正文文字",
  bodyLink: "正文链接",
  sidebarBackground: "侧栏背景",
  mutedText: "弱化文字",
  borderDivider: "分割线",
  containerBackground: "容器背景",
};

function shortId(value: string, keep = 18): string {
  return value.length > keep ? `${value.slice(0, keep)}…` : value;
}

/** Publication workspace (P3-T005/P3-T006/P3-T008/P3-T009). Snapshots are
 * immutable release inputs; builds are candidates; only explicit activation
 * switches the live pointer, and rollback reuses a retained artifact. */
export function SitePublicationTab({ site }: { site: Tagged<Site> }) {
  const client: SiteService = useMemo(
    () => new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [],
  );
  const [activePublication, setActivePublication] = useState(
    site.value.currentPublicationId,
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SiteRequestError | null>(null);
  const [issues, setIssues] = useState<{ pointer: string; code: string }[]>([]);
  const [snapshots, setSnapshots] = useState<PublicationSnapshot[]>([]);
  const [selected, setSelected] = useState<PublicationSnapshotDetail | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [historyNonce, setHistoryNonce] = useState(0);
  const [showManifest, setShowManifest] = useState(false);
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const activeRef = useRef(activePublication);
  const siteId = site.value.siteId;
  const canPublish =
    site.value.authorization.role === "administrator" ||
    site.value.ownerUserId === site.value.authorization.principalId;
  const archived = site.value.lifecycle === "archived";
  useEffect(() => {
    setActivePublication(site.value.currentPublicationId);
  }, [siteId, site.value.currentPublicationId]);
  useEffect(() => {
    activeRef.current = activePublication;
  }, [activePublication]);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const [items, current] = await Promise.all([
        client.publications(siteId),
        client.get(siteId),
      ]);
      if (n !== seq.current) return;
      setActivePublication(current.value.currentPublicationId);
      setSnapshots(items);
      if (items.length > 0) {
        const detail = await client.publication(siteId, items[0].publicationId);
        if (n !== seq.current) return;
        setSelected(detail.value);
      } else {
        setSelected(null);
      }
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("加载失败"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [client, siteId]);
  // Refresh the live pointer after activation or rollback. Activation also
  // remounts the history panel so its "当前激活" strip is never stale; rollback
  // reloads history itself and keeps its success message.
  const syncActive = useCallback(
    (bumpHistory: boolean) => {
      const n = seq.current;
      void client
        .get(siteId)
        .then((r) => {
          if (n !== seq.current || r.value.siteId !== siteId) return;
          const next = r.value.currentPublicationId;
          if (next === activeRef.current) return;
          activeRef.current = next;
          setActivePublication(next);
          if (bumpHistory) setHistoryNonce((value) => value + 1);
        })
        .catch(() => {
          if (n === seq.current)
            setError(new Error("无法刷新当前线上指针，请重新加载。"));
        });
    },
    [client, siteId],
  );
  useEffect(() => {
    heading.current?.focus();
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const generate = useCallback(async () => {
    setBusy(true);
    setError(null);
    setIssues([]);
    try {
      const next = nonce + 1;
      setNonce(next);
      const created = await client.createPublication(
        siteId,
        `pb-snap-${siteId}-${next}`
          .replace(/[^A-Za-z0-9_-]/g, "")
          .slice(0, 128),
      );
      const detail = await client.publication(
        siteId,
        created.value.publicationId,
      );
      setSelected(detail.value);
      setConfirming(false);
      setShowManifest(false);
      await load();
    } catch (e) {
      const err = e as Error & { issues?: { pointer: string; code: string }[] };
      setIssues(err.issues ?? []);
      if (e instanceof Error) setError(e);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }, [client, load, nonce, siteId]);
  const status = (error as (Error & { status?: number }) | null)?.status;
  if (loading) return <ViewSkeleton label="正在加载发布快照…" />;
  if (status === 403)
    return (
      <ViewErrorState
        title="无权查看发布快照"
        error={viewErrorFrom(error ?? new Error("无权"))}
        onRetry={() => void load()}
      />
    );
  const activeSnapshot = snapshots.find(
    (item) => item.publicationId === activePublication,
  );
  return (
    <section className="space-y-5" aria-labelledby="publication-heading">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="publication-heading"
            ref={heading}
            tabIndex={-1}
            className="console-section-title outline-none"
          >
            发布记录
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            从当前草稿配置与精确已批准修订生成不可变 Publication
            快照。生成不激活；选择快照后可构建候选制品，核对结果后显式激活，或在排队前选择无告警自动激活。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className={buttonClass}
            disabled={busy || loading}
            onClick={() => void load()}
          >
            <Icon name="refresh" size={14} />
            刷新发布记录
          </button>
          <button
            className={primaryClass}
            disabled={busy || archived || !canPublish}
            title={
              !canPublish
                ? "仅项目管理员或站点负责人可生成发布快照"
                : archived
                  ? "站点已归档"
                  : undefined
            }
            onClick={() => {
              setIssues([]);
              setError(null);
              setConfirming(true);
            }}
          >
            <Icon name="add_photo_alternate" size={15} />
            生成快照
          </button>
        </div>
      </header>

      {!canPublish && (
        <p className="flex items-start gap-2 rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-3 text-xs text-slate-600">
          <Icon name="lock" size={14} className="mt-0.5 shrink-0" />
          当前账号可查看发布记录；生成快照、构建、激活与回滚限项目管理员或站点负责人。
        </p>
      )}
      {archived && (
        <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          <Icon name="archive" size={14} className="mt-0.5 shrink-0" />
          站点已归档：快照、构建与切换记录保持只读，不能新建或激活。
        </p>
      )}

      {/* Current live pointer and the frozen head it refers to. */}
      <section
        className="console-panel flex flex-wrap items-center justify-between gap-3 p-4"
        aria-label="当前线上发布"
      >
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
            <Icon name="cloud_done" size={18} />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500">当前线上</p>
            <p className="mt-0.5 break-all font-mono text-sm font-semibold text-slate-900">
              {activePublication ?? "尚无激活的 Publication"}
            </p>
            {activeSnapshot && (
              <p className="mt-1 text-xs text-slate-600">
                {new Date(activeSnapshot.createdAt).toLocaleString("zh-CN")} ·
                可见 {activeSnapshot.summary.visible} · 隐藏{" "}
                {activeSnapshot.summary.hidden}
              </p>
            )}
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium ${
            activePublication
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-[var(--console-line)] bg-[var(--console-hover)] text-slate-600"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              activePublication ? "bg-emerald-500" : "bg-slate-400"
            }`}
          />
          {activePublication ? "线上服务使用此快照" : "尚未上线"}
        </span>
      </section>

      {error ? (
        <div
          className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-4"
          role="alert"
        >
          {!error.referenceProblem && (
            <p className="text-sm font-medium text-rose-800">{error.message}</p>
          )}
          {error.referenceProblem ? (
            <PublicationReferenceDiagnostics
              projectId={site.value.projectId}
              report={error.referenceProblem}
            />
          ) : issues.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-xs text-rose-700">
              {issues.map((issue) => (
                <li key={`${issue.pointer}:${issue.code}`}>
                  {issueLabel(issue.pointer, issue.code)}
                </li>
              ))}
            </ul>
          ) : null}
          <button
            className={buttonClass}
            onClick={() => void (error.referenceProblem ? generate() : load())}
          >
            重试
          </button>
        </div>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <section className="console-panel h-fit p-4">
          <div className="flex items-center justify-between border-b border-[var(--console-line)] pb-2.5">
            <h3 className="console-section-title text-sm">不可变快照</h3>
            <span className="text-xs text-slate-500">
              {snapshots.length} 份
            </span>
          </div>
          {snapshots.length === 0 ? (
            <p className="mt-3 rounded-lg border border-dashed border-[var(--console-line)] p-4 text-center text-xs text-slate-500">
              尚无快照。生成第一份快照后在此列出。
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {snapshots.map((snapshot) => {
                const isSelected =
                  selected?.publicationId === snapshot.publicationId;
                const isActive = snapshot.publicationId === activePublication;
                return (
                  <li key={snapshot.publicationId}>
                    <button
                      className={`w-full rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        isSelected
                          ? "border-brand-300 bg-brand-50"
                          : "border-transparent hover:bg-[var(--console-hover)]"
                      }`}
                      aria-pressed={isSelected}
                      onClick={() => {
                        void client
                          .publication(siteId, snapshot.publicationId)
                          .then((detail) => {
                            setSelected(detail.value);
                            setShowManifest(false);
                          })
                          .catch((e: unknown) => {
                            setError(
                              e instanceof Error ? e : new Error("加载失败"),
                            );
                          });
                      }}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="block truncate font-mono text-[11px] font-medium text-slate-700">
                          {shortId(snapshot.publicationId, 22)}
                        </span>
                        {isActive && (
                          <span className="shrink-0 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                            线上
                          </span>
                        )}
                      </span>
                      <span className="mt-1 block text-[11px] text-slate-500">
                        {new Date(snapshot.createdAt).toLocaleString("zh-CN")}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-slate-600">
                        可见 {snapshot.summary.visible} · 隐藏{" "}
                        {snapshot.summary.hidden}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="min-w-0 space-y-4">
          {selected ? (
            <>
              <PublicationBuildPanel
                key={`${siteId}:${selected.publicationId}`}
                siteId={siteId}
                publicationId={selected.publicationId}
                client={client}
                onActivated={() => syncActive(true)}
                archived={archived || !canPublish}
              />
              <div className="console-panel p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--console-line)] pb-2.5">
                  <h3 className="console-section-title text-sm">
                    快照摘要（不可变）
                  </h3>
                  <span className="font-mono text-[11px] text-slate-500">
                    {shortId(selected.publicationId, 28)}
                  </span>
                </div>
                <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                  {summaryRows(selected.summary).map((row) => (
                    <div key={row.label} className="min-w-0">
                      <dt
                        className="text-[11px] text-slate-500"
                        title={row.hint}
                      >
                        {row.label}
                      </dt>
                      <dd className="mt-0.5 text-sm font-semibold text-slate-800">
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-4 rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-3">
                  <h4 className="text-xs font-semibold text-slate-700">
                    冻结的有效主题令牌（激活基线数据源）
                  </h4>
                  <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {Object.entries(selected.effectiveTheme).map(
                      ([token, value]) => (
                        <li
                          key={token}
                          className="flex items-center gap-2 text-xs text-slate-600"
                        >
                          <span
                            aria-hidden="true"
                            className="h-4 w-4 rounded border border-[var(--console-control-line)]"
                            style={{ backgroundColor: value }}
                          />
                          {TOKEN_LABELS[token] ?? token}
                          <span className="font-mono text-[10px] text-slate-500">
                            {value}
                          </span>
                        </li>
                      ),
                    )}
                  </ul>
                </div>
              </div>
              <div className="console-panel p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="console-section-title text-sm">
                    Manifest（Publication V1）
                  </h3>
                  <button
                    className={buttonClass}
                    aria-expanded={showManifest}
                    onClick={() => setShowManifest(!showManifest)}
                  >
                    {showManifest ? "收起 JSON" : "展开只读 JSON"}
                  </button>
                </div>
                <p className="mt-2 text-xs text-slate-600">
                  {manifestOutline(selected).documents} 篇文档 ·{" "}
                  {manifestOutline(selected).navigation} 棵导航树 · 语言{" "}
                  {manifestOutline(selected).locales.join("、") || "—"}
                </p>
                {manifestOutline(selected).routes.length > 0 ? (
                  <p className="mt-1 break-all font-mono text-[10px] text-slate-500">
                    {manifestOutline(selected).routes.join("  ")}
                  </p>
                ) : null}
                {showManifest ? (
                  <pre className="mt-3 max-h-96 overflow-auto rounded-lg bg-[#0B0F19] p-3 text-[11px] leading-relaxed text-slate-100">
                    {JSON.stringify(selected.manifest, null, 2)}
                  </pre>
                ) : null}
                <p className="mt-3 text-xs text-slate-500">
                  快照写后不可变：新的批准、素材替换或草稿修改不会改写本记录。
                  候选制品保存本快照与固定版本资源。
                </p>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--console-line)] bg-white p-10 text-center text-sm text-slate-500">
              <Icon name="inventory_2" size={28} className="text-slate-400" />
              <p className="mt-2">选择左侧快照查看构建与激活状态。</p>
            </div>
          )}
        </section>
      </div>

      <PublicationHistoryPanel
        key={`${siteId}:${historyNonce}`}
        siteId={siteId}
        client={client}
        disabled={!canPublish || archived}
        onChanged={() => syncActive(false)}
      />

      {confirming ? (
        <OverlayDialog
          label="确认生成发布快照"
          onClose={() => {
            if (!busy) setConfirming(false);
          }}
        >
          <div className="space-y-4 p-5">
            <h3 className="flex items-center gap-2 font-semibold text-slate-900">
              <Icon name="photo_camera" size={18} className="text-brand-700" />
              确认生成发布快照
            </h3>
            <p className="text-sm leading-relaxed text-slate-600">
              将按当前来源、导航、主题与语言策略冻结一份不可变
              Publication，并固定精确已批准修订。生成不会激活，线上指针保持{" "}
              <span className="font-mono">{activePublication ?? "无"}</span>。
            </p>
            <div className="flex justify-end gap-2">
              <button
                className={buttonClass}
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                取消
              </button>
              <button
                className={primaryClass}
                disabled={busy}
                onClick={() => void generate()}
              >
                {busy ? "生成中…" : "确认生成"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      ) : null}
    </section>
  );
}
