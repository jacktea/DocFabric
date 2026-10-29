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
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  issueLabel,
  manifestOutline,
  summaryRows,
} from "./sitePublications.ts";

const primaryClass =
  "rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed";
const buttonClass =
  "rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";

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

/** Publication snapshot seed page (P3-T005). This is the minimal driver for
 * the snapshot-generation contract: list snapshots, generate one from the
 * current draft under exact approved revisions and inspect the immutable
 * result. Build, preview, activation and rollback pages belong to later
 * issues and are explicitly not invented here. */
export function SitePublicationTab({ site }: { site: Tagged<Site> }) {
  const { connection } = useCoreConnection();
  const client: SiteService = useMemo(
    () => new HttpSiteService(coreBaseUrl(connection), coreHeaders(connection)),
    [connection],
  );
  const [activePublication, setActivePublication] = useState(
    site.value.currentPublicationId,
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [issues, setIssues] = useState<{ pointer: string; code: string }[]>([]);
  const [snapshots, setSnapshots] = useState<PublicationSnapshot[]>([]);
  const [selected, setSelected] = useState<PublicationSnapshotDetail | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [showManifest, setShowManifest] = useState(false);
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const siteId = site.value.siteId;
  useEffect(() => {
    setActivePublication(site.value.currentPublicationId);
  }, [siteId, site.value.currentPublicationId]);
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
  return (
    <section className="space-y-5" aria-labelledby="publication-heading">
      <PublicationHistoryPanel
        key={siteId}
        siteId={siteId}
        client={client}
        disabled={
          (site.value.authorization.role !== "administrator" &&
            site.value.ownerUserId !== site.value.authorization.principalId) ||
          site.value.lifecycle === "archived"
        }
        onChanged={() => {
          const n = seq.current;
          void client
            .get(siteId)
            .then((r) => {
              if (n === seq.current && r.value.siteId === siteId)
                setActivePublication(r.value.currentPublicationId);
            })
            .catch(() => {
              if (n === seq.current)
                setError(
                  new Error(
                    "回滚已完成，但无法刷新快照区的线上指针；请重新加载。",
                  ),
                );
            });
        }}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="publication-heading"
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold text-slate-900 outline-none"
          >
            发布快照
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            从当前草稿配置与精确已批准修订生成不可变 Publication 快照。
            生成不激活：当前 Publication 指针保持 {activePublication ?? "无"}；
            选择快照后可构建候选制品，核对结果后显式激活，或在排队前选择无告警自动激活。
          </p>
        </div>
        {confirming ? (
          <div
            className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2"
            role="group"
            aria-label="确认生成快照"
          >
            <p className="text-sm text-slate-700">
              将按当前来源、导航、主题与语言策略冻结一份不可变快照。继续？
            </p>
            <div className="flex gap-2">
              <button
                className={primaryClass}
                disabled={busy}
                onClick={() => void generate()}
              >
                {busy ? "生成中…" : "确认生成"}
              </button>
              <button
                className={buttonClass}
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <button
            className={primaryClass}
            onClick={() => {
              setIssues([]);
              setError(null);
              setConfirming(true);
            }}
          >
            生成快照
          </button>
        )}
      </div>
      {error ? (
        <div
          className="rounded-lg border border-rose-200 bg-rose-50 p-4 space-y-2"
          role="alert"
        >
          <p className="text-sm font-medium text-rose-800">{error.message}</p>
          {issues.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-xs text-rose-700">
              {issues.map((issue) => (
                <li key={`${issue.pointer}:${issue.code}`}>
                  {issueLabel(issue.pointer, issue.code)}
                </li>
              ))}
            </ul>
          ) : null}
          <button className={buttonClass} onClick={() => void load()}>
            重试
          </button>
        </div>
      ) : null}
      <div className="grid gap-5 xl:grid-cols-[1fr_2fr]">
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="font-semibold text-slate-800">快照列表</h3>
          {snapshots.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">
              尚无快照。生成第一份快照后在此列出。
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {snapshots.map((snapshot) => (
                <li key={snapshot.publicationId}>
                  <button
                    className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${selected?.publicationId === snapshot.publicationId ? "border-brand-400 bg-brand-50" : "border-slate-200 hover:bg-slate-50"}`}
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
                    <span className="block font-mono text-[11px] text-slate-500">
                      {snapshot.publicationId}
                    </span>
                    <span className="mt-1 block text-slate-600">
                      {new Date(snapshot.createdAt).toLocaleString("zh-CN")}
                      {" · "}
                      可见 {snapshot.summary.visible} · 隐藏{" "}
                      {snapshot.summary.hidden}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="space-y-4">
          {selected ? (
            <>
              <PublicationBuildPanel
                key={`${siteId}:${selected.publicationId}`}
                siteId={siteId}
                publicationId={selected.publicationId}
                client={client}
                onActivated={() => {
                  const n = seq.current;
                  void client
                    .get(siteId)
                    .then((r) => {
                      if (n === seq.current && r.value.siteId === siteId)
                        setActivePublication(r.value.currentPublicationId);
                    })
                    .catch(() => {
                      if (n === seq.current)
                        setError(
                          new Error("无法刷新当前线上指针，请重新加载。"),
                        );
                    });
                }}
                archived={
                  site.value.lifecycle === "archived" ||
                  (site.value.authorization.role !== "administrator" &&
                    site.value.ownerUserId !==
                      site.value.authorization.principalId)
                }
              />
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <h3 className="font-semibold text-slate-800">
                  快照摘要（不可变）
                </h3>
                <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
                  {summaryRows(selected.summary).map((row) => (
                    <div key={row.label} className="flex items-baseline gap-2">
                      <dt className="text-xs text-slate-500" title={row.hint}>
                        {row.label}
                      </dt>
                      <dd className="text-sm font-semibold text-slate-800">
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-4 rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <h4 className="text-xs font-semibold text-slate-600">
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
                            className="h-4 w-4 rounded border border-slate-300"
                            style={{ backgroundColor: value }}
                          />
                          {TOKEN_LABELS[token] ?? token}
                          <span className="font-mono text-[10px]">{value}</span>
                        </li>
                      ),
                    )}
                  </ul>
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-slate-800">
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
                <p className="mt-2 text-xs text-slate-500">
                  {manifestOutline(selected).documents} 篇文档 ·{" "}
                  {manifestOutline(selected).navigation} 棵导航树 · 语言{" "}
                  {manifestOutline(selected).locales.join("、") || "—"}
                </p>
                {manifestOutline(selected).routes.length > 0 ? (
                  <p className="mt-1 font-mono text-[10px] text-slate-400">
                    {manifestOutline(selected).routes.join("  ")}
                  </p>
                ) : null}
                {showManifest ? (
                  <pre className="mt-3 max-h-96 overflow-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100">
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
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">
              选择左侧快照查看详情。
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
