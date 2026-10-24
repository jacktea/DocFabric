import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteService,
  type SiteSource,
  type SiteSourceResolution,
} from "../../services/siteService.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  CLOSED_SOURCE_KINDS,
  SOURCE_KINDS,
  sourceRowSummary,
  funnelRows,
  sourcesEqual,
} from "./siteSources.ts";

const buttonClass =
  "rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed";
const primaryClass =
  "rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed";

type Row = {
  kind: SiteSource["kind"];
  label: string;
  spaceId: string;
  collectionId: string | null;
};

/** Draft content sources (ADR-021): configuration plus a read-only resolution
 * preview. Saving never touches the current Publication or source content. */
export function SiteSourcesTab({
  projectId,
  site,
}: {
  projectId: string;
  site: Tagged<Site>;
}) {
  const { connection } = useCoreConnection();
  const client: SiteService = useMemo(
    () => new HttpSiteService(coreBaseUrl(connection), coreHeaders(connection)),
    [connection],
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [saved, setSaved] = useState<SiteSource[]>([]);
  const [etag, setEtag] = useState("");
  const [resolution, setResolution] = useState<SiteSourceResolution | null>(
    null,
  );
  const [spaces, setSpaces] = useState<
    { id: string; name: string; lifecycle: string }[]
  >([]);
  const [collections, setCollections] = useState<
    Record<string, { id: string; name: string }[]>
  >({});
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const [saved, preview, spaceList] = await Promise.all([
        client.sources(site.value.siteId),
        client.resolution(site.value.siteId),
        client.spaces(projectId),
      ]);
      const needed = new Set(saved.value.sources.map((s) => s.spaceId));
      const perSpace = await Promise.all(
        [...needed].map(
          async (id) => [id, await client.collections(id)] as const,
        ),
      );
      if (n !== seq.current) return;
      setSaved(saved.value.sources);
      setRows(
        saved.value.sources.map((s) => ({
          kind: s.kind,
          label: s.label,
          spaceId: s.spaceId,
          collectionId: s.collectionId ?? null,
        })),
      );
      setEtag(saved.etag);
      setResolution(preview.value);
      setSpaces(
        spaceList.map((s) => ({
          id: s.spaceId,
          name: s.name,
          lifecycle: s.lifecycle,
        })),
      );
      setCollections(
        Object.fromEntries(
          perSpace.map(([id, list]) => [
            id,
            list.map((c) => ({ id: c.collectionId, name: c.name })),
          ]),
        ),
      );
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("加载失败"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [client, projectId, site.value.siteId]);
  useEffect(() => {
    heading.current?.focus();
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const spaceName = useCallback(
    (id: string) => spaces.find((s) => s.id === id)?.name,
    [spaces],
  );
  const patch = (index: number, next: Partial<Row>) =>
    setRows((list) =>
      list.map((r, i) => (i === index ? { ...r, ...next } : r)),
    );
  const onSpaceChange = (index: number, spaceId: string) => {
    patch(index, { spaceId, collectionId: null });
    ensureCollections(spaceId);
  };
  // A row can turn into a collection source before any saved source named its
  // Space, so the lazy fetch is keyed by demand, not just by initial loads.
  const ensureCollections = (spaceId: string) => {
    if (!collections[spaceId])
      void client
        .collections(spaceId)
        .then((list) =>
          setCollections((map) => ({
            ...map,
            [spaceId]: list.map((c) => ({ id: c.collectionId, name: c.name })),
          })),
        )
        .catch(() => undefined);
  };
  const payload = (list: Row[]): SiteSource[] =>
    list.map((r) => ({
      kind: r.kind,
      label: r.label,
      spaceId: r.spaceId,
      collectionId: r.collectionId,
    }));

  const dirty = useMemo(
    () => !sourcesEqual(payload(rows), saved),
    [rows, saved],
  );
  const conflict =
    (error as (Error & { status?: number }) | null)?.status === 412;
  const status = (error as (Error & { status?: number }) | null)?.status;
  if (loading) return <ViewSkeleton label="正在加载内容来源…" />;
  if (status === 403)
    return (
      <ViewErrorState
        title="无权查看内容来源"
        error={viewErrorFrom(error ?? new Error("无权"))}
        onRetry={() => void load()}
      />
    );
  if (!resolution)
    return (
      <ViewErrorState
        title="无法加载内容来源"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        onRetry={() => void load()}
      />
    );
  const save = () =>
    (async () => {
      setBusy(true);
      setError(null);
      setMessage("");
      try {
        const result = await client.replaceSources(
          site.value.siteId,
          payload(rows),
          etag,
        );
        const preview = await client.resolution(site.value.siteId);
        setEtag(result.etag);
        setSaved(result.value.sources);
        setRows(
          result.value.sources.map((s) => ({
            kind: s.kind,
            label: s.label,
            spaceId: s.spaceId,
            collectionId: s.collectionId ?? null,
          })),
        );
        setResolution(preview.value);
        setMessage("内容来源已保存到站点草稿；当前 Publication 保持不变。");
      } catch (e) {
        setError(e instanceof Error ? e : new Error("保存失败"));
      } finally {
        setBusy(false);
      }
    })();
  return (
    <div className="space-y-5">
      <div className="rounded-lg bg-brand-50 p-3 text-xs leading-relaxed text-brand-800">
        来源配置属于站点草稿。解析预览按当前状态重算：同实体跨来源去重，归档
        Space 默认排除并提示；解析只消费精确已批准修订，不修改源内容、不发布。
      </div>
      {message && (
        <p
          role="status"
          className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {message}
        </p>
      )}
      {error && !conflict && (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700"
        >
          {(error as Error & { status?: number }).status === 409
            ? "项目或站点已归档，来源配置已冻结；读取仍可用。"
            : (error as Error).message}
        </p>
      )}
      {conflict && (
        <div
          role="alert"
          className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
        >
          服务器上的来源配置已变化，本地输入已保留。请先重新加载核对，再保存。
          <button
            className={`${buttonClass} ml-3`}
            disabled={busy}
            onClick={() => void load()}
          >
            重新加载
          </button>
        </div>
      )}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold text-slate-800 outline-none"
          >
            内容来源
          </h2>
          <div className="flex gap-2">
            <button
              className={buttonClass}
              disabled={busy || spaces.length === 0 || rows.length >= 20}
              onClick={() =>
                setRows((list) => [
                  ...list,
                  {
                    kind: "space",
                    label: spaces[0]?.name ?? "来源",
                    spaceId: spaces[0]?.id ?? "",
                    collectionId: null,
                  },
                ])
              }
            >
              ＋ 添加内容来源
            </button>
            <button
              className={primaryClass}
              disabled={busy || (!dirty && etag !== "")}
              onClick={() => void save()}
            >
              保存来源草稿
            </button>
          </div>
        </div>
        <table className="mt-4 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-400">
              <th className="py-2 pr-3">来源名称</th>
              <th className="py-2 pr-3">类型</th>
              <th className="py-2 pr-3">范围</th>
              <th className="py-2 pr-3">本次草稿解析结果</th>
              <th className="py-2">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="py-6 text-center text-slate-400">
                  尚未配置内容来源。添加知识空间或空间内集合后可查看解析预览。
                </td>
              </tr>
            )}
            {rows.map((row, i) => (
              <tr key={i} className="border-b border-slate-100 align-top">
                <td className="py-3 pr-3">
                  <label className="sr-only" htmlFor={`source-label-${i}`}>
                    来源名称
                  </label>
                  <input
                    id={`source-label-${i}`}
                    className="w-40 rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                    value={row.label}
                    disabled={busy}
                    onChange={(e) => patch(i, { label: e.target.value })}
                  />
                </td>
                <td className="py-3 pr-3">
                  <label className="sr-only" htmlFor={`source-kind-${i}`}>
                    类型
                  </label>
                  <select
                    id={`source-kind-${i}`}
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                    value={row.kind}
                    disabled={busy}
                    onChange={(e) => {
                      const kind = e.target.value as SiteSource["kind"];
                      if (kind === "collection") ensureCollections(row.spaceId);
                      patch(i, {
                        kind,
                        collectionId:
                          kind === "space" ? null : row.collectionId,
                      });
                    }}
                  >
                    {SOURCE_KINDS.map((k) => (
                      <option key={k.kind} value={k.kind}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-3 pr-3">
                  <label className="sr-only" htmlFor={`source-space-${i}`}>
                    空间
                  </label>
                  <select
                    id={`source-space-${i}`}
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                    value={row.spaceId}
                    disabled={busy}
                    onChange={(e) => onSpaceChange(i, e.target.value)}
                  >
                    {spaces.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.lifecycle === "archived" ? "（已归档）" : ""}
                      </option>
                    ))}
                  </select>
                  {row.kind === "collection" && (
                    <>
                      <label
                        className="sr-only"
                        htmlFor={`source-collection-${i}`}
                      >
                        集合
                      </label>
                      <select
                        id={`source-collection-${i}`}
                        className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                        value={row.collectionId ?? ""}
                        disabled={busy}
                        onChange={(e) =>
                          patch(i, {
                            collectionId: e.target.value || null,
                          })
                        }
                      >
                        <option value="">选择集合…</option>
                        {(collections[row.spaceId] ?? []).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                </td>
                <td className="py-3 pr-3 text-slate-600">
                  {resolution.sources[i]
                    ? sourceRowSummary(resolution.sources[i])
                    : "保存后更新"}
                </td>
                <td className="py-3">
                  <button
                    className={buttonClass}
                    disabled={busy}
                    onClick={() =>
                      setRows((list) => list.filter((_, j) => j !== i))
                    }
                  >
                    移除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-slate-400">
          未开放来源：
          {CLOSED_SOURCE_KINDS.map((k) => `${k.label}（${k.note}）`).join("、")}
          ，均为独立来源，不在本页模拟。
        </p>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-800">
          本次草稿解析预览
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          统计随当前内容状态重算，属于草稿；发布需后续构建并显式激活。
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <span className="rounded-lg bg-slate-50 px-3 py-2">
            原始引用 {resolution.rawReferences}
          </span>
          <span aria-hidden>→</span>
          <span className="rounded-lg bg-slate-50 px-3 py-2">
            去重后的候选 {resolution.dedupedCandidates}
          </span>
          <span aria-hidden>→</span>
          <span className="rounded-lg bg-slate-50 px-3 py-2">
            按语言统计可用与排除（下表）
          </span>
        </div>
        {resolution.archivedSpaces.length > 0 && (
          <p
            role="status"
            className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
          >
            已归档知识空间默认从解析排除：
            {resolution.archivedSpaces
              .map((id) => spaceName(id) ?? id)
              .join("、")}
          </p>
        )}
        <table className="mt-4 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-400">
              <th className="py-2 pr-3">目标语言</th>
              <th className="py-2 pr-3">可用</th>
              <th className="py-2 pr-3">其中显式回退</th>
              <th className="py-2 pr-3">缺失目标语言（隐藏）</th>
              <th className="py-2 pr-3">尚无已批准修订</th>
              <th className="py-2 pr-3">版本不符</th>
              <th className="py-2">已归档变体</th>
            </tr>
          </thead>
          <tbody>
            {funnelRows(resolution).map((row) => (
              <tr key={row.target} className="border-b border-slate-100">
                <td className="py-2 pr-3 font-medium text-slate-700">
                  {row.target}
                </td>
                <td className="py-2 pr-3">{row.usable}</td>
                <td className="py-2 pr-3">
                  {row.fallback > 0 ? (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-800">
                      {row.fallback}（标注未翻译）
                    </span>
                  ) : (
                    row.fallback
                  )}
                </td>
                <td className="py-2 pr-3">{row.hiddenMissingLocale}</td>
                <td className="py-2 pr-3">{row.hiddenNoApprovedRevision}</td>
                <td className="py-2 pr-3">{row.excludedVersionMismatch}</td>
                <td className="py-2">{row.excludedArchivedVariant}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-slate-500">
          {resolution.missingLocalePolicy === "hide"
            ? "缺失策略：默认告警并隐藏缺失目标语言的已批准变体。"
            : "缺失策略：显式回退展示默认语言，并始终标注未翻译提示。"}
          {resolution.productVersionId
            ? ` 版本上下文：${resolution.productVersionId}。`
            : " 未设置版本上下文，不过滤产品版本。"}
        </p>
      </section>
    </div>
  );
}
